process.env.RRE_LEGACY_TOKENS = '1'; // this suite mints tokens directly
process.env.RRE_ENFORCE_AUTH = process.env.RRE_ENFORCE_AUTH || '1';
/**
 * Voice assistant upgrade: multilingual amounts and currencies, misheard accounting words, paraphrases, sales / purchase returns
 * (Credit / Debit Notes) prepared and saved by voice, navigation only to screens that exist, roles, duplicates and concurrency.
 * Runs on a throw-away copy of the seed company (never the live books).   npm run test:voice-upgrade
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_voice_up_'));
process.env.RRE_DATA_DIR = tmp;
for (const k of ['RRE_STT_ENDPOINT', 'RRE_STT_KEY', 'RRE_STT_MODEL', 'RRE_STT_PROVIDER', 'OPENAI_API_KEY', 'RRE_STT_SEND_NAMES']) delete process.env[k];
process.env.RRE_MODEL_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_voice_up_models_'));

const { startServer } = require('./server');
const { initDb, get, all, run } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');
const { parseMoney, parseTax, parseCurrency } = require('./core/voice/extract');
const { interpret } = require('./core/voice/nlu');

let passed = 0, failed = 0;
function assert(cond, name, detail = '') {
  if (cond) { console.log(`  ✅ [PASS] ${name}`); passed++; }
  else { console.error(`  ❌ [FAIL] ${name} ${detail ? '(' + detail + ')' : ''}`); failed++; }
}
const metrics = {};
function score(label, rows) {
  const ok = rows.filter((r) => r.ok).length;
  metrics[label] = { total: rows.length, correct: ok, accuracy: rows.length ? Math.round((ok / rows.length) * 1000) / 10 : 0 };
  console.log(`  ${label}: ${ok}/${rows.length} = ${metrics[label].accuracy}%`);
  for (const r of rows.filter((x) => !x.ok).slice(0, 12)) console.log('     miss: ' + r.miss);
  return ok === rows.length;
}
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;
const sum = (lines, k) => Math.round(lines.reduce((s, l) => s + (l[k] || 0), 0) * 100) / 100;

async function main() {
  await initDb(); await runMigrations();
  const info = await startServer(12500 + Math.floor(Math.random() * 100), '127.0.0.1');
  const base = `http://${info.host}:${info.port}`;
  const T = (id, u, r) => createSessionToken({ id, username: u, role: r });
  const admin = T(1, 'admin', 'Owner'), acc = T(2, 'accountant', 'Accountant'), clerk = T(3, 'dataentry', 'Data Entry'), viewer = T(5, 'viewer', 'Viewer');
  const req = (method, p, { token = admin, body } = {}) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const headers = { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) };
    const r = http.request(base + p, { method, headers }, (res) => {
      let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let json = null; try { json = JSON.parse(b); } catch (e) { /* not JSON */ } resolve({ status: res.statusCode, json }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  const exec = async (text, o = {}) => {
    const r = await req('POST', '/api/voice/execute', { token: o.token || admin, body: { text, overrides: o.overrides, asr_confidence: o.asr, confirm_token: o.confirm, allow_duplicate: o.dup } });
    return Object.assign(r.json && r.json.data ? r.json.data : {}, { http: r.status, error: r.json && r.json.error });
  };
  const vcount = async () => (await get('SELECT COUNT(*) c FROM vouchers')).c;
  const ledger = async (name) => get('SELECT l.id, l.name FROM ledgers l WHERE l.name = ?', [name]);
  const bal = async (id) => { const b = await get('SELECT COALESCE(SUM(debit_amount),0) d, COALESCE(SUM(credit_amount),0) c FROM ledger_entries WHERE ledger_id = ?', [id]); return Math.round((b.d - b.c) * 100) / 100; };
  const PARTY = 'Chennai Auto Components', SUPPLIER = 'Pune Pneumatics';
  assert(!!(await get("SELECT id FROM ledgers WHERE name LIKE 'Chennai Auto Components%'")) && !!(await get("SELECT id FROM ledgers WHERE name LIKE 'Pune Pneumatics%'")), 'Seed company has the customer and supplier used below');

  // ================================================================== 1. amounts, currencies and tax in many languages
  console.log('\n--- 1. Transaction extraction: amounts, currencies, tax (multilingual) ---');
  const MONEY = [
    ['15 हज़ार की बिक्री', [15000]], ['15 हजार', [15000]], ['1.5 लाख', [150000]], ['2 लाख 50 हज़ार', [250000]], ['3 करोड़', [30000000]],
    ['15 ஆயிரம் விற்பனை', [15000]], ['2 லட்சம்', [200000]], ['15 వేలు', [15000]], ['15 ആയിരം', [15000]], ['15 ಸಾವಿರ', [15000]],
    ['فاتورة 15 ألف درهم', [15000]], ['١٥٬٠٠٠٫٥٠ درهم', [15000.5]], ['15 ألف و 500', [15500]], ['٥٠٠٠ ريال', [5000]],
    ['2 lakh 50 thousand', [250000]], ['15,000.75', [15000.75]], ['12 kg for 5000', [5000]], ['sold 2 items for 900', [900]],
    ['18 प्रतिशत जीएसटी के साथ 10000', [10000]], ['5٪ ضريبة على 2000', [2000]], ['pandrah hazaar nahi, 15000', [15000]], ['5k', [5000]]
  ];
  const mrows = MONEY.map(([t, want]) => { const got = parseMoney(t).map((m) => m.value); return { ok: got.length === want.length && got.every((v, i) => near(v, want[i])), miss: `${t} -> ${JSON.stringify(got)} (want ${JSON.stringify(want)})` }; });
  const TAX = [
    ['18 प्रतिशत जीएसटी', { rate: 18, kind: 'GST' }], ['5% ضريبة القيمة المضافة', { rate: 5, kind: 'VAT' }], ['5٪ ضريبة القيمة المضافة', { rate: 5, kind: 'VAT' }],
    ['12 சதவீதம் ஜிஎஸ்டி', { rate: 12, kind: 'GST' }], ['18% IGST', { rate: 18, kind: 'IGST' }], ['5 percent vat', { rate: 5, kind: 'VAT' }],
    ['18% जीएसटी सहित', { rate: 18, kind: 'GST', inclusive: true }], ['شامل ضريبة القيمة المضافة 5%', { rate: 5, kind: 'VAT', inclusive: true }], ['5% ضريبة', { rate: 5, kind: null }],
    ['बिना जीएसटी', { rate: 0, none: true }], ['بدون ضريبة', { rate: 0, none: true }]
  ];
  const trows = TAX.map(([t, w]) => { const g = parseTax(t) || {}; return { ok: g.rate === w.rate && (w.kind === undefined || g.kind === w.kind) && (w.inclusive === undefined || g.inclusive === w.inclusive) && (w.none === undefined || g.none === w.none), miss: `${t} -> ${JSON.stringify(g)}` }; });
  const CUR = [['sale 15000 aed', 'AED'], ['15000 dirhams', 'AED'], ['٥٠٠٠ ريال', 'SAR'], ['5000 ريال قطري', 'QAR'], ['₹500', 'INR'], ['rs 500', 'INR'], ['500 रुपये', 'INR'], ['$200', 'USD'],
    ['SR Traders 5000', null], ['KD Motors 400', null], ['sale to Ravi 5000', null]];
  const crows = CUR.map(([t, w]) => ({ ok: parseCurrency(t) === w, miss: `${t} -> ${JSON.stringify(parseCurrency(t))} (want ${w})` }));
  assert(score('amount extraction (multilingual)', mrows), 'Amounts in Indian-language and Arabic number words, Arabic digits and separators, compound amounts; quantities and rates are not amounts');
  assert(score('tax extraction (multilingual)', trows), 'Tax rate, kind and inclusive / none in Hindi, Tamil, Arabic and English; a bare "tax" names no kind');
  assert(score('currency recognition', crows), 'Currencies recognised; short codes inside party names are not currencies');

  // ================================================================== 2. misheard words and paraphrases
  console.log('\n--- 2. Similar-sounding accounting terms and paraphrases ---');
  const SLIPS = [
    ['open trail balance', 'Trial Balance'], ['show the balance seat', 'Balance Sheet'], ['open dey book', 'Day Book'], ['show p and l', 'Profit & Loss A/c'],
    ['open stock summery', 'Stock Summary'], ['open cotation list', 'Quotations & Follow-ups'], ['open dash board', 'Live Business Dashboard'], ['show out standing bills', 'Bills Outstandings']
  ];
  const srows = SLIPS.map(([t, title]) => { const n = interpret(t); return { ok: n.intent.title === title && n.corrections.length >= 1, miss: `${t} -> ${n.intent.title} corrections=${n.corrections.length}` }; });
  assert(score('misheard-term command accuracy', srows), 'Commonly misheard accounting words are corrected, and each correction is reported');
  const kept = interpret(`create sales invoice to ${PARTY} for 1000`);
  assert(kept.corrections.length === 0 && kept.text.includes(PARTY), 'Correct commands and party names are left untouched');
  const PARA = ["Show today's sales", 'How much did I sell today?', 'Display my sales for today.', 'what are today\'s sales', 'aaj ki bikri kitni hai', 'இன்று விற்பனை எவ்வளவு', 'كم المبيعات اليوم'];
  const prow = PARA.map((t) => { const n = interpret(t); return { ok: n.intent.kind === 'query' && n.intent.topic === 'sales' && n.period && n.period.key === 'today', miss: `${t} -> ${n.intent.kind}/${n.intent.topic}/${n.period && n.period.key}` }; });
  assert(score('paraphrase accuracy (same operation)', prow), "Different ways of asking for today's sales lead to the same answer");
  const NAV = [
    ['open stock groups', 'Stock Summary'], ['open groups', 'Chart of Accounts'], ['create stock item', 'Create Stock Item'], ['create account group', 'Create Account Group'],
    ['create ledger', 'Create Ledger Account'], ['open credit notes', 'Day Book'], ['show journal', 'Day Book'], ['open warehouses', 'Stock Summary'], ['open GST returns', 'GST Portal'],
    ['open dashboard', 'Live Business Dashboard'], ['open day book', 'Day Book'], ['open sales', 'Sales Register Report'], ['open purchase', 'Purchase Register Report'],
    ['open profit and loss', 'Profit & Loss A/c'], ['open balance sheet', 'Balance Sheet'], ['open inventory', 'Stock Summary'], ['open quotations', 'Quotations & Follow-ups'],
    ['show outstanding payments', 'Bills Outstandings'], ['open GST calculator', 'Calculator'], ['open trial balance', 'Trial Balance']
  ];
  // every screen voice can open must exist in the application's own navigation (no invented routes)
  const registry = [...(fs.readFileSync(path.join(__dirname, 'public/app.js'), 'utf8') + fs.readFileSync(path.join(__dirname, 'public/quotations.js'), 'utf8')).matchAll(/\{\s*title:\s*'([^']+)',\s*category:/g)].map((m) => m[1].toLowerCase());
  const nrows = NAV.map(([t, title]) => { const n = interpret(t); const exists = registry.some((r) => r.includes(String(n.intent.title || '').toLowerCase())); return { ok: n.intent.kind === 'navigate' && n.intent.title === title && exists, miss: `${t} -> ${n.intent.kind} ${n.intent.title} (exists in app: ${exists})` }; });
  assert(score('navigation accuracy', nrows), 'Navigation opens the intended screen, and every target is an existing screen of the application');
  const ex = interpret('which expenses increased this month');
  assert(ex.intent.kind === 'query' && /why did expenses increase/.test(ex.intent.query), '"Which expenses increased?" uses the existing expense comparison', ex.intent.query);

  // ================================================================== 3. a sales return (Credit Note) by voice, end to end
  console.log('\n--- 3. Credit Note (sales return) by voice ---');
  let r = await exec(`create sales invoice to ${PARTY} for 10000 plus 18% gst`);
  assert(r.status === 'prepared', 'A sale to return against is prepared', r.reply || r.error);
  r = await exec('', { confirm: r.action.token });
  assert(r.status === 'saved' && r.action.voucher, 'The sale is saved', r.error);
  const invNo = r.action.voucher.voucher_no;
  const party = await get("SELECT id, name FROM ledgers WHERE name LIKE 'Chennai Auto Components%'");
  const before = await bal(party.id), n0 = await vcount();
  r = await exec(`sales return from ${PARTY} 2000 plus 18% gst against invoice ${invNo}`);
  assert(r.status === 'prepared' && r.action.preview.type === 'Credit Note', 'A sales return is prepared as a Credit Note', r.reply);
  const L = r.action.preview.lines;
  assert(near(sum(L, 'debit'), sum(L, 'credit')) && near(r.action.preview.total, 2360), 'Credit Note preview balances: 2000 + 18% = 2360', JSON.stringify(L));
  assert(L.some((l) => l.ledger_id === party.id && near(l.credit, 2360)) && L.some((l) => /return/i.test(l.name) && near(l.debit, 2000)), 'The customer is credited 2360 and the Sales Return ledger debited 2000');
  assert(near(L.filter((l) => /gst/i.test(l.name)).reduce((s, l) => s + l.debit, 0), 360), 'Output GST of 360 is reversed (debited)');
  assert(r.action.preview.against === invNo, 'Linked to the original invoice', r.action.preview.against);
  assert((await vcount()) === n0, 'Nothing is saved before confirmation');
  const s1 = await exec('', { confirm: r.action.token });
  assert(s1.status === 'saved' && s1.action.voucher, 'Saved after confirmation', s1.error);
  assert(near(await bal(party.id), before - 2360), 'The customer now owes 2360 less');
  const v = await get('SELECT id, voucher_type FROM vouchers WHERE id = ?', [s1.action.voucher.id]);
  assert(v && v.voucher_type === 'Credit Note', 'Recorded as a Credit Note (it appears in the Day Book and returns)');
  const ba = await get('SELECT bill_type, bill_ref FROM bill_allocations WHERE voucher_id = ?', [v.id]);
  assert(ba && ba.bill_type === 'Agst Ref' && ba.bill_ref === invNo, 'It settles the original bill (Agst Ref)', JSON.stringify(ba));
  r = await exec(`sales return from ${PARTY} 500 against invoice NOPE-999`);
  assert(r.status === 'needs_details' && r.action.questions.some((q) => q.field === 'against'), 'An invoice number that is not this customer\'s bill is questioned, never guessed');
  r = await exec(`sales return from ${PARTY} 99000 against invoice ${invNo}`);
  assert(r.status === 'needs_details' && r.action.questions.some((q) => q.field === 'amount'), 'A return larger than the invoice is questioned');
  r = await exec('returned goods 2000');
  assert(r.status === 'clarify' && /credit note|debit note/i.test(r.reply), 'A return that does not say sales or purchase asks which one', r.reply);

  // ================================================================== 4. a purchase return (Debit Note)
  console.log('\n--- 4. Debit Note (purchase return) by voice ---');
  const sup = await get("SELECT id FROM ledgers WHERE name LIKE 'Pune Pneumatics%'");
  const sb = await bal(sup.id);
  r = await exec(`purchase return to ${SUPPLIER} 1000 no gst`);
  assert(r.status === 'prepared' && r.action.preview.type === 'Debit Note', 'A purchase return is prepared as a Debit Note', r.reply);
  assert(r.action.preview.lines.some((l) => l.ledger_id === sup.id && near(l.debit, 1000)) && r.action.preview.lines.some((l) => /return/i.test(l.name) && near(l.credit, 1000)), 'The supplier is debited and the Purchase Return ledger credited');
  r = await exec('', { confirm: r.action.token });
  assert(r.status === 'saved' && near(await bal(sup.id), sb + 1000), 'Saved: the company owes the supplier 1000 less');

  // ================================================================== 5. other languages, end to end
  console.log('\n--- 5. Hindi, Tamil and Arabic transactions ---');
  const LANG = [
    [`${PARTY} को 15 हज़ार की बिक्री`, 'hi', 15000], [`${PARTY} க்கு 15 ஆயிரம் விற்பனை`, 'ta', 15000], [`فاتورة مبيعات إلى ${PARTY} بمبلغ 15 ألف`, 'ar', 15000],
    [`${PARTY} se 2 लाख 50 हज़ार की बिक्री`, 'hi', 250000]
  ];
  const lrows = [];
  for (const [t, lang, total] of LANG) { const x = await exec(t); lrows.push({ ok: x.status === 'prepared' && near(x.action.preview.total, total) && x.language.detected === lang && x.language.reply === lang, miss: `${t} -> ${x.status} total=${x.action && x.action.preview && x.action.preview.total} lang=${x.language && x.language.detected}/${x.language && x.language.reply} ${x.reply}` }); }
  assert(score('multilingual transaction extraction', lrows), 'Sales said in Hindi, Tamil and Arabic are prepared with the right party and amount, and replied to in that language');
  r = await exec(`فاتورة مبيعات إلى ${PARTY} بمبلغ 15000 مع ضريبة القيمة المضافة 5%`);
  assert(r.status === 'needs_details' && /VAT/.test(r.action.questions[0].question), 'Arabic VAT is recognised as VAT (and without a VAT ledger it asks instead of using GST)', r.action && r.action.questions && r.action.questions[0].question);

  // ================================================================== 6. currency: never converted, never posted in the wrong currency
  console.log('\n--- 6. Currency ---');
  const nc = await vcount();
  r = await exec(`create sales invoice to ${PARTY} for 500 dirhams`);
  assert(r.status === 'needs_details' && r.action.questions.some((q) => q.field === 'currency'), 'An amount in dirhams on rupee books is questioned, not converted', r.reply);
  r = await exec(`create sales invoice to ${PARTY} for ₹500`);
  assert(r.status === 'prepared', 'The books\' own currency is accepted');
  assert((await vcount()) === nc, 'Nothing was saved');

  // ================================================================== 7. roles and permissions
  console.log('\n--- 7. Unauthorised voice operations ---');
  r = await exec(`sales return from ${PARTY} 100`, { token: clerk });
  assert(r.status === 'denied', 'Data Entry (not allowed Credit Notes) cannot prepare one by voice');
  r = await exec(`purchase return to ${SUPPLIER} 100`, { token: viewer });
  assert(r.status === 'denied', 'A Viewer cannot prepare a Debit Note');
  r = await exec('what is my profit this month', { token: clerk });
  assert(r.action && r.action.restricted === true, 'Data Entry cannot hear profit figures by voice (role has no financial access)');
  r = await exec('open balance sheet', { token: clerk });
  assert(r.status === 'denied', 'Data Entry cannot open the Balance Sheet by voice');
  const prep = await exec(`sales return from ${PARTY} 100`, { token: acc });
  const steal = await exec('', { token: admin, confirm: prep.action.token });
  assert(steal.http === 403, "Even the Owner cannot confirm another user's prepared entry");
  const noAuth = await req('POST', '/api/voice/execute', { token: null, body: { text: 'open balance sheet' } });
  assert(noAuth.status === 401 || noAuth.status === 403, 'Voice needs a signed-in user', noAuth.status);

  // ================================================================== 8. duplicate commands and concurrency
  console.log('\n--- 8. Duplicate commands, concurrent users ---');
  const d0 = await vcount();
  const p1 = await exec(`purchase return to ${SUPPLIER} 77`);
  const both = await Promise.all([exec('', { confirm: p1.action.token }), exec('', { confirm: p1.action.token }), exec('', { confirm: p1.action.token })]);
  assert(both.filter((x) => x.status === 'saved').length === 1 && (await vcount()) === d0 + 1, 'The same confirmation pressed three times at once saves exactly one voucher', JSON.stringify(both.map((x) => x.status || x.http)));
  const again = await exec(`purchase return to ${SUPPLIER} 77`);
  assert(again.status === 'prepared' && again.action.preview.duplicate_of, 'Saying the same return again is flagged as a possible duplicate');
  const blocked = await exec('', { confirm: again.action.token });
  assert(blocked.http === 409 && (await vcount()) === d0 + 1, 'A possible duplicate is not saved without the explicit second confirmation');
  const c0 = await vcount();
  const users = [admin, acc, admin, acc, admin, acc];
  const preps = await Promise.all(users.map((tk, i) => exec(`sales return from ${PARTY} ${101 + i}`, { token: tk })));
  const saves = await Promise.all(preps.map((x, i) => exec('', { token: users[i], confirm: x.action.token })));
  assert(saves.every((x) => x.status === 'saved') && (await vcount()) === c0 + users.length, 'Two users preparing and saving returns at the same time: each saved once');
  const unbalanced = await all('SELECT voucher_id FROM ledger_entries GROUP BY voucher_id HAVING ABS(SUM(debit_amount) - SUM(credit_amount)) > 0.005');
  assert(unbalanced.length === 0, 'Every voucher in the books still balances (debits = credits)');

  // ================================================================== 9. replies
  console.log('\n--- 9. Replies ---');
  r = await exec('كم المبيعات هذا الشهر');
  assert(r.status === 'ok' && r.language.reply === 'ar' && /₹/.test(r.reply), 'An Arabic question is answered in Arabic and the reply reads the figure from the books', r.reply);
  r = await exec('open trail balance');
  assert(r.status === 'ok' && r.interpretation.corrections.length === 1, 'The reply tells the screen which word was corrected');

  console.log('\n=== Accuracy summary ===');
  console.log(JSON.stringify(metrics, null, 1));
  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
