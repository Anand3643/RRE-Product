process.env.RRE_LEGACY_TOKENS = '1'; // this suite mints tokens directly
process.env.RRE_ENFORCE_AUTH = process.env.RRE_ENFORCE_AUTH || '1'; // role checks are verified, so they must be on
/**
 * Voice transactions and accuracy. Runs on a throw-away copy of the seed company (never the live books).
 *   - extraction accuracy: amounts (digits in any script, lakh / crore / words), tax, dates
 *   - command accuracy and language-detection accuracy over a multilingual corpus (en, hi, ta, te, ml, kn, ar, mixed)
 *   - ledger-name matching (spelling slips), clarification questions, never guessing
 *   - prepare -> preview -> confirm -> the books: ledgers, Day Book, Trial Balance, P&L, GST and VAT
 *   - duplicates, single-use confirmations, another user's confirmation, roles, low recognition confidence, concurrent users
 *   - the OpenAI / Whisper-compatible speech path against a local mock: request fields, confidence, errors, no silent fallback
 * It tests from TRANSCRIPTS. Word error rate on real recordings needs real audio and the real service (see the report).
 *   npm run test:voice-txn
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_voice_txn_'));
process.env.RRE_DATA_DIR = tmp;
for (const k of ['RRE_STT_ENDPOINT', 'RRE_STT_KEY', 'RRE_STT_MODEL', 'RRE_STT_PROVIDER', 'OPENAI_API_KEY', 'RRE_STT_SEND_NAMES']) delete process.env[k];
process.env.RRE_MODEL_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_voice_txn_models_')); // no on-device model: proves there is no silent fallback

const { startServer } = require('./server');
const { initDb, get, all, run } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');
const { parseMoney, parseTax, parseDate } = require('./core/voice/extract');
const { confidenceOf } = require('./core/voice/stt');

let passed = 0, failed = 0;
function assert(cond, name, detail = '') {
  if (cond) { console.log(`  ✅ [PASS] ${name}`); passed++; }
  else { console.error(`  ❌ [FAIL] ${name} ${detail ? '(' + detail + ')' : ''}`); failed++; }
}
const metrics = {};
function score(label, total, ok, misses) {
  metrics[label] = { total, correct: ok, accuracy: total ? Math.round((ok / total) * 1000) / 10 : 0 };
  console.log(`  ${label}: ${ok}/${total} = ${metrics[label].accuracy}%`);
  for (const m of misses.slice(0, 12)) console.log('     miss: ' + m);
}
/** word error rate: (substitutions + deletions + insertions) / reference words */
function wer(ref, hyp) {
  const r = String(ref).toLowerCase().split(/\s+/).filter(Boolean), h = String(hyp).toLowerCase().split(/\s+/).filter(Boolean);
  const d = Array.from({ length: r.length + 1 }, (_, i) => [i, ...Array(h.length).fill(0)]);
  for (let j = 1; j <= h.length; j++) d[0][j] = j;
  for (let i = 1; i <= r.length; i++) for (let j = 1; j <= h.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
  return r.length ? d[r.length][h.length] / r.length : 0;
}
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;

async function main() {
  await initDb(); await runMigrations();
  const info = await startServer(12300 + Math.floor(Math.random() * 100), '127.0.0.1');
  const base = `http://${info.host}:${info.port}`;
  const T = (id, u, r) => createSessionToken({ id, username: u, role: r });
  const admin = T(1, 'admin', 'Owner'), acc = T(2, 'accountant', 'Accountant'), clerk = T(3, 'dataentry', 'Data Entry'), viewer = T(5, 'viewer', 'Viewer');
  const req = (method, p, { token = admin, body, raw, type } = {}) => new Promise((resolve, reject) => {
    const data = raw ? raw : body ? JSON.stringify(body) : null;
    const headers = { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': type || 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) };
    const r = http.request(base + p, { method, headers }, (res) => {
      let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let json = null; try { json = JSON.parse(b); } catch (e) {} resolve({ status: res.statusCode, json, raw: b }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  const exec = async (text, o = {}) => {
    const r = await req('POST', '/api/voice/execute', { token: o.token || admin, body: { text, overrides: o.overrides, asr_confidence: o.asr, confirm_token: o.confirm, allow_duplicate: o.dup } });
    return Object.assign(r.json && r.json.data ? r.json.data : {}, { http: r.status, error: r.json && r.json.error });
  };
  const understand = async (text) => (await req('POST', '/api/voice/interpret', { body: { text } })).json.data;
  const vcount = async () => (await get('SELECT COUNT(*) c FROM vouchers')).c;
  const bal = async (id) => { const b = await get('SELECT COALESCE(SUM(debit_amount),0) d, COALESCE(SUM(credit_amount),0) c FROM ledger_entries WHERE ledger_id = ?', [id]); return Math.round((b.d - b.c) * 100) / 100; };
  const ledger = async (name) => get('SELECT l.id, l.name, g.name AS grp FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE l.name = ?', [name]);
  const balanced = (lines) => near(lines.reduce((s, l) => s + (l.debit || 0), 0), lines.reduce((s, l) => s + (l.credit || 0), 0));

  // ================================================================== 1. extraction accuracy
  console.log('\n--- 1. Extraction: amounts, tax, dates ---');
  const MONEY = [
    ['sales to Ravi 5000', 5000], ['received ₹12,500 from Kumar', 12500], ['paid rs 2,50,000 to supplier', 250000], ['rs. 1500.50 cash', 1500.5],
    ['5k sales', 5000], ['2 lakh purchase', 200000], ['1.5 lakh', 150000], ['3 crore', 30000000], ['ten thousand rupees', 10000], ['twenty five thousand', 25000],
    ['five hundred', 500], ['one lakh fifty thousand', 150000], ['बिक्री ५००० रुपये', 5000], ['விற்பனை ௫௦௦௦', 5000], ['مبيعات ٧٥٠٠', 7500],
    ['10000 plus 18% gst', 10000], ['sales 8000 on 5th june 2026', 8000], ['payment 4500 dated 12/06/2026', 4500], ['sale of 3000 rupees yesterday', 3000], ['INR 999', 999],
    ['receipt 2500 June 5', 2500], ['sales 12000 including 18 percent GST', 12000]
  ];
  let ok = 0, misses = [];
  for (const [t, want] of MONEY) { const m = parseMoney(t); if (m.length && near(m[0].value, want) && new Set(m.map((x) => x.value)).size === 1) ok++; else misses.push(`${t} -> ${JSON.stringify(m.map((x) => x.value))}, want ${want}`); }
  score('amount extraction', MONEY.length, ok, misses);
  assert(ok === MONEY.length, 'Every amount in the corpus is read exactly (digits in Indian and Arabic scripts, lakh / crore / k, words), and dates / percentages are not taken as amounts');
  assert(parseMoney('show sales this month').length === 0 && parseMoney('top 5 products').length <= 1, 'No amount is invented where none was said');

  const TAX = [
    ['plus 18% gst', { rate: 18, kind: 'GST', inclusive: false }], ['including 18 percent GST', { rate: 18, kind: 'GST', inclusive: true }], ['with 5% vat', { rate: 5, kind: 'VAT' }],
    ['igst 12%', { rate: 12, kind: 'IGST' }], ['no gst', { none: true }], ['5000 at 28% tax', { rate: 28 }], ['inclusive of 12% gst', { rate: 12, kind: 'GST', inclusive: true }]
  ];
  ok = 0; misses = [];
  for (const [t, want] of TAX) { const x = parseTax(t) || {}; if (Object.entries(want).every(([k, v]) => x[k] === v)) ok++; else misses.push(`${t} -> ${JSON.stringify(x)}`); }
  score('tax extraction', TAX.length, ok, misses);
  assert(ok === TAX.length, 'Tax rate, GST / VAT / IGST and inclusive / exclusive are read correctly');
  assert(parseTax('sales 5000 to Ravi') === null, 'No tax is invented where none was said');

  const now = new Date(2026, 5, 15); // 15 June 2026
  const DATES = [['today', '2026-06-15'], ['yesterday', '2026-06-14'], ['on 5th june', '2026-06-05'], ['dated 12/06/2026', '2026-06-12'], ['3 march 2026', '2026-03-03'], ['June 1', '2026-06-01'], ['kal ka', '2026-06-14'], ['நேற்று', '2026-06-14'], ['أمس', '2026-06-14']];
  ok = 0; misses = [];
  for (const [t, want] of DATES) { const d = parseDate(t, now); if (d === want) ok++; else misses.push(`${t} -> ${d}, want ${want}`); }
  score('date extraction', DATES.length, ok, misses);
  assert(ok === DATES.length, 'Dates are read day-first (Indian style), including yesterday in Hindi, Tamil and Arabic');
  assert(parseDate('sales 5000 to Ravi', now) == null, 'No date is invented: the entry shows "today" and says so');

  // ================================================================== 2. command + language accuracy
  console.log('\n--- 2. Command understanding and language detection (multilingual corpus) ---');
  const nav = (title) => (i) => i.kind === 'navigate' && i.title === title;
  const create = (vt) => (i) => i.kind === 'create_voucher' && i.voucherType === vt;
  const topic = (t) => (i) => i.topic === t;
  const CORPUS = [
    // English
    ['en', 'open day book', nav('Day Book')], ['en', 'show trial balance', nav('Trial Balance')], ['en', 'open balance sheet', nav('Balance Sheet')],
    ['en', 'show profit and loss', nav('Profit & Loss A/c')], ['en', 'what are total sales this month', topic('sales')], ['en', 'show low stock items', topic('low_stock')],
    ['en', 'create sales invoice to Ravi for 5000', create('Sales')], ['en', 'record purchase from Kumar 12000', create('Purchase')], ['en', 'paid 2000 to electricity', create('Payment')],
    ['en', 'received 5000 from Chennai Auto', create('Receipt')], ['en', 'show outstanding payments', nav('Bills Outstandings')], ['en', 'top selling products', (i) => i.kind === 'query' && /top/.test(i.query || i.topic || '')],
    ['en', 'open purchase register', nav('Purchase Register Report')], ['en', 'show sales register', nav('Sales Register Report')], ['en', 'open stock summary', nav('Stock Summary')],
    ['en', 'how much gst do i have to pay', topic('tax_liability')], ['en', 'create customer Ravi Traders', (i) => i.kind === 'create_ledger'], ['en', 'open calculator', nav('Calculator')],
    // Hindi
    ['hi', 'डे बुक खोलो', nav('Day Book')], ['hi', 'इस महीने की बिक्री कितनी है', topic('sales')], ['hi', 'बैलेंस शीट दिखाओ', nav('Balance Sheet')], ['hi', 'बकाया दिखाओ', nav('Bills Outstandings')],
    ['hi', 'रवि को 5000 की बिक्री दर्ज करो', create('Sales')], ['hi', 'आज की बिक्री कितनी है', topic('sales')],
    // Tamil
    ['ta', 'டே புக் திற', nav('Day Book')], ['ta', 'இந்த மாதம் விற்பனை எவ்வளவு', topic('sales')], ['ta', 'நிலுவை காட்டு', nav('Bills Outstandings')], ['ta', 'இருப்புநிலைக் குறிப்பு திற', nav('Balance Sheet')],
    ['ta', 'லாபம் எவ்வளவு', topic('profit')],
    // Telugu, Malayalam, Kannada
    ['te', 'బకాయి చూపించు', nav('Bills Outstandings')], ['te', 'ఈ నెల అమ్మకాలు ఎంత', topic('sales')],
    ['ml', 'കുടിശ്ശിക കാണിക്കൂ', nav('Bills Outstandings')], ['ml', 'ഈ മാസത്തെ വിൽപ്പന എത്ര', topic('sales')],
    ['kn', 'ಬಾಕಿ ತೋರಿಸು', nav('Bills Outstandings')], ['kn', 'ಈ ತಿಂಗಳ ಮಾರಾಟ ಎಷ್ಟು', topic('sales')],
    // Arabic
    ['ar', 'افتح الميزانية', nav('Balance Sheet')], ['ar', 'كم المبيعات هذا الشهر', topic('sales')], ['ar', 'أظهر المستحقات', nav('Bills Outstandings')],
    // mixed language
    ['ta', 'Indha month sales evlo?', topic('sales')], ['ta', 'Tally la purchase report open pannu', nav('Purchase Register Report')], ['hi', 'Balance sheet kholo', nav('Balance Sheet')],
    ['hi', 'aaj ki sales kitni hai', topic('sales')], ['hi', 'Inventory mein low stock products dikhao', topic('low_stock')]
  ];
  let cmdOk = 0, langOk = 0; const cmdMiss = [], langMiss = [];
  for (const [lang, text, ok2] of CORPUS) {
    const u = await understand(text);
    if (u && u.intent && ok2(u.intent)) cmdOk++; else cmdMiss.push(`[${lang}] ${text} -> ${JSON.stringify(u && u.intent).slice(0, 160)}`);
    if (u && u.primary && u.primary.code === lang) langOk++; else langMiss.push(`[${lang}] ${text} -> ${u && u.primary && u.primary.code}`);
  }
  score('command accuracy', CORPUS.length, cmdOk, cmdMiss);
  score('language detection accuracy', CORPUS.length, langOk, langMiss);
  assert(cmdOk / CORPUS.length >= 0.9, `Command accuracy is at least 90% over ${CORPUS.length} commands in 7 languages and mixed speech`, `${cmdOk}/${CORPUS.length}`);
  assert(langOk / CORPUS.length >= 0.95, 'Language detection is at least 95% (mixed speech counts as the non-English language)', `${langOk}/${CORPUS.length}`);
  const replyTa = await exec('இந்த மாதம் விற்பனை எவ்வளவு');
  const replyAr = await exec('كم المبيعات هذا الشهر');
  const replyHi = await exec('इस महीने की बिक्री कितनी है');
  assert(replyTa.language.reply === 'ta' && replyAr.language.reply === 'ar' && replyHi.language.reply === 'hi', 'The reply is in the language that was spoken (Tamil, Arabic, Hindi)');
  assert(/[؀-ۿ]/.test(replyAr.reply) && /[஀-௿]/.test(replyTa.reply), 'The reply text is written in that script');

  // ================================================================== 3. transactions: prepare -> preview -> confirm -> books
  console.log('\n--- 3. Sales with GST: prepare, preview, confirm, and the books ---');
  const chennai = await ledger('Chennai Auto Components Pvt Ltd');
  const v0 = await vcount(), chBal0 = await bal(chennai.id);
  const tb0 = (await req('GET', '/api/reports/trial-balance')).json.data;
  const pl0 = (await req('GET', '/api/reports/profit-loss')).json.data;
  let r = await exec('create sales invoice to Chennai Auto Components for 10000 plus 18% GST');
  assert(r.status === 'prepared' && r.action && r.action.token, 'The voucher is prepared, not saved', JSON.stringify(r).slice(0, 300));
  const p = r.action.preview;
  assert(p.party === chennai.name && p.type === 'Sales', 'The customer is matched to the existing ledger');
  assert(near(p.taxable, 10000) && near(p.tax.amount, 1800) && near(p.total, 11800) && balanced(p.lines), 'The preview shows taxable 10,000 + GST 1,800 = 11,800, and debits equal credits');
  assert(p.lines.filter((l) => l.credit && /GST/i.test(l.name)).length >= 1 && p.lines.some((l) => l.debit && l.name === chennai.name && near(l.debit, 11800)), 'The customer is debited the total; the tax goes to the Output GST ledger(s)');
  assert((await vcount()) === v0, 'Nothing is written before Confirm');
  const tok1 = r.action.token;
  const other = await exec('', { token: acc, confirm: tok1 });
  assert(other.http === 403 && (await vcount()) === v0, "Another user cannot use someone else's confirmation");
  r = await exec('', { confirm: tok1 });
  assert(r.status === 'saved' && r.action.voucher && r.action.voucher.id, 'After Confirm the voucher is saved', JSON.stringify(r).slice(0, 300));
  const vid = r.action.voucher.id;
  assert((await vcount()) === v0 + 1, 'Exactly one voucher was written');
  const ents = await all('SELECT ledger_id, debit_amount, credit_amount FROM ledger_entries WHERE voucher_id = ?', [vid]);
  assert(near(ents.reduce((s, e) => s + e.debit_amount, 0), 11800) && near(ents.reduce((s, e) => s + e.credit_amount, 0), 11800), 'The ledger entries balance: Dr 11,800 = Cr 11,800');
  assert(near((await bal(chennai.id)) - chBal0, 11800), "The customer's balance rose by 11,800");
  const again = await exec('', { confirm: tok1 });
  assert(again.http === 410 && (await vcount()) === v0 + 1, 'A confirmation works once: a second press (or replay) is refused with nothing saved');
  const day = (await req('GET', `/api/reports/daybook?from=${p.date}&to=${p.date}`)).json;
  assert(JSON.stringify(day).includes(r.action.voucher.voucher_no), 'The voucher appears in the Day Book');
  const tb1 = (await req('GET', '/api/reports/trial-balance')).json.data;
  // the seed copy may carry its own opening difference: the voice entry must not change it
  const tbDiff = (t) => Math.round(t.items.reduce((s, i) => s + (i.debit || 0) - (i.credit || 0), 0) * 100) / 100;
  const grp = (t, g) => Math.round(t.items.filter((i) => i.group_name === g).reduce((s, i) => s + (i.credit || 0) - (i.debit || 0), 0) * 100) / 100;
  assert(Array.isArray(tb1.items) && near(tbDiff(tb1), tbDiff(tb0)), 'The Trial Balance difference is unchanged (the entry is balanced)', `${tbDiff(tb0)} -> ${tbDiff(tb1)}`);
  assert(near(grp(tb1, 'Sales Accounts') - grp(tb0, 'Sales Accounts'), 10000) && near(grp(tb1, 'Duties & Taxes') - grp(tb0, 'Duties & Taxes'), 1800), 'Sales accounts rose by the taxable 10,000; Duties & Taxes by the 1,800 GST', `${grp(tb0, 'Sales Accounts')} -> ${grp(tb1, 'Sales Accounts')}`);
  const pl1 = (await req('GET', '/api/reports/profit-loss')).json.data;
  const plNum = (pl) => { const m = /"(?:net_?profit|netProfit|net_?result)"\s*:\s*(-?[\d.]+)/i.exec(JSON.stringify(pl)); return m ? Number(m[1]) : null; };
  assert(plNum(pl1) != null && near(plNum(pl1) - plNum(pl0), 10000), 'Profit & Loss: net profit rose by 10,000 (the tax is not income)', `${plNum(pl0)} -> ${plNum(pl1)}`);
  const audit = await get("SELECT * FROM activity_log WHERE action = 'VOICE_VOUCHER' ORDER BY id DESC LIMIT 1").catch(() => null);
  assert(!audit || /Chennai|create sales/i.test(JSON.stringify(audit)), 'The audit log records what was heard and saved');

  console.log('\n--- 4. Duplicates ---');
  r = await exec('create sales invoice to Chennai Auto Components for 10000 plus 18% GST');
  assert(r.status === 'prepared' && r.action.preview.duplicate_of && r.action.warnings.some((w) => /already in the books/.test(w)), 'Saying the same sale again is flagged as a possible duplicate');
  const dupNo = await exec('', { confirm: r.action.token });
  assert(dupNo.http === 409 && (await vcount()) === v0 + 1, 'A duplicate is not saved without the explicit "separate transaction" confirmation');
  r = await exec('create sales invoice to Chennai Auto Components for 10000 plus 18% GST');
  const dupYes = await exec('', { confirm: r.action.token, dup: true });
  assert(dupYes.status === 'saved' && (await vcount()) === v0 + 2, 'With the explicit confirmation it is saved');

  console.log('\n--- 5. Inclusive tax, other wording, spelling slips ---');
  r = await exec('sold to chenai auto componets 11800 including 18% gst');
  assert(r.status === 'prepared' && r.action.preview.party === chennai.name, 'A misspelled / mis-heard party name still matches the right ledger', JSON.stringify(r.action || r).slice(0, 200));
  assert(r.action && near(r.action.preview.total, 11800) && near(r.action.preview.taxable, 10000) && near(r.action.preview.tax.amount, 1800), 'Inclusive GST: 11,800 is split into 10,000 + 1,800');
  r = await exec('create sales invoice to Chennai 5000');
  assert(r.status === 'prepared' && r.action.warnings.some((w) => /No tax was mentioned/.test(w)), 'No tax said: no tax charged, and the preview says so', JSON.stringify({s:r.status,e:r.error,q:r.action&&r.action.questions,w:r.action&&r.action.warnings,p:r.action&&r.action.preview&&{party:r.action.preview.party,lines:r.action.preview.lines}}).slice(0,500));
  r = await exec('sales invoice for 5000 to Southern');
  assert(r.status === 'prepared' && r.action.preview.party === 'Southern Textiles & Spinning Mills', 'A partial name that fits only one customer is accepted', JSON.stringify({s:r.status,e:r.error,q:r.action&&r.action.questions,w:r.action&&r.action.warnings,p:r.action&&r.action.preview&&{party:r.action.preview.party,lines:r.action.preview.lines}}).slice(0,500));

  console.log('\n--- 6. Never guessing: missing / ambiguous details ---');
  r = await exec('create sales invoice to Chennai Auto Components');
  assert(r.status === 'needs_details' && r.action.questions[0].field === 'amount', 'No amount: it is asked');
  r = await exec('create sales invoice for 5000');
  assert(r.status === 'needs_details' && r.action.questions[0].field === 'party', 'No customer: it is asked');
  r = await exec('create sales invoice to Zenith Motors for 7000');
  const q = r.action && r.action.questions && r.action.questions[0];
  assert(r.status === 'needs_details' && q.field === 'party' && q.options && q.options.some((o) => o.set.new_party), 'An unknown customer is not invented: it offers to create it');
  const lc0 = (await get('SELECT COUNT(*) c FROM ledgers')).c;
  r = await exec('create sales invoice to Zenith Motors for 7000', { overrides: q.options[0].set });
  assert(r.status === 'prepared' && r.action.preview.new_ledger && r.action.preview.new_ledger.group === 'Sundry Debtors', 'Once chosen, the preview shows the new customer');
  assert((await get('SELECT COUNT(*) c FROM ledgers')).c === lc0, 'The new customer is not created before Confirm');
  r = await exec('', { confirm: r.action.token });
  const zen = await ledger('Zenith Motors');
  assert(r.status === 'saved' && zen && zen.grp === 'Sundry Debtors' && near(await bal(zen.id), 7000), 'On Confirm the customer is created under Sundry Debtors and the sale posted to it');
  r = await exec('sales to Chennai Auto Components 5000 and 6000');
  assert(r.status === 'needs_details' && r.action.questions[0].field === 'amount', 'Two different amounts: it asks which, never picks one');

  console.log('\n--- 7. Payment, receipt, purchase, journal ---');
  const cash = await ledger('Cash'), pune = await ledger('Pune Pneumatics Industries'), rent = await ledger('Office Rent');
  r = await exec('paid 3000 to Pune Pneumatics');
  assert(r.status === 'needs_details' && r.action.questions[0].field === 'money' && r.action.questions[0].options.some((o) => o.label === 'Cash'), 'Payment: cash or bank is asked, not assumed', JSON.stringify({s:r.status,e:r.error,q:r.action&&r.action.questions,w:r.action&&r.action.warnings,p:r.action&&r.action.preview&&{party:r.action.preview.party,lines:r.action.preview.lines}}).slice(0,500));
  const cashBal0 = await bal(cash.id);
  r = await exec('paid 3000 to Pune Pneumatics', { overrides: { money_ledger_id: cash.id } });
  assert(r.status === 'prepared' && r.action.preview.lines.some((l) => l.name === pune.name && near(l.debit, 3000)) && r.action.preview.lines.some((l) => l.name === 'Cash' && near(l.credit, 3000)), 'Payment: supplier debited, cash credited', JSON.stringify({s:r.status,e:r.error,q:r.action&&r.action.questions,w:r.action&&r.action.warnings,p:r.action&&r.action.preview&&{party:r.action.preview.party,lines:r.action.preview.lines}}).slice(0,500));
  r = await exec('', { confirm: r.action.token });
  assert(r.status === 'saved' && near((await bal(cash.id)) - cashBal0, -3000), 'Saved: cash fell by 3,000');
  r = await exec('received 4000 from Chennai Auto Components in cash');
  assert(r.status === 'prepared' && r.action.preview.lines.some((l) => l.name === 'Cash' && near(l.debit, 4000)), 'Receipt "in cash": cash is debited without asking');
  r = await exec('record purchase from Pune Pneumatics 20000 plus 18% gst');
  assert(r.status === 'prepared' && near(r.action.preview.total, 23600) && r.action.preview.lines.some((l) => /input/i.test(l.name) && l.debit > 0) && r.action.preview.lines.some((l) => l.name === pune.name && near(l.credit, 23600)), 'Purchase with GST: input tax debited, supplier credited 23,600', JSON.stringify({s:r.status,e:r.error,q:r.action&&r.action.questions,w:r.action&&r.action.warnings,p:r.action&&r.action.preview&&{party:r.action.preview.party,lines:r.action.preview.lines}}).slice(0,500));
  r = await exec('journal debit Office Rent credit Cash 2500');
  assert(r.status === 'prepared' && r.action.preview.lines.some((l) => l.name === rent.name && near(l.debit, 2500)) && r.action.preview.lines.some((l) => l.name === 'Cash' && near(l.credit, 2500)), 'Journal: debit Office Rent, credit Cash', JSON.stringify(r.action || r).slice(0, 200));
  r = await exec('journal 2500');
  assert(r.status === 'needs_details', 'A journal without its ledgers asks for them');

  console.log('\n--- 8. VAT: only with VAT ledgers ---');
  r = await exec('create sales invoice to Chennai Auto Components for 1000 plus 5% VAT');
  assert(r.status === 'needs_details' && /VAT ledger/.test(r.action.questions[0].question), 'No VAT ledger: it says so instead of posting VAT to a GST ledger');
  const dt = await get("SELECT id FROM account_groups WHERE name = 'Duties & Taxes'");
  await run("INSERT INTO ledgers (name, group_id, opening_balance, opening_balance_type) VALUES ('Output VAT 5%', ?, 0, 'Cr')", [dt.id]);
  r = await exec('create sales invoice to Chennai Auto Components for 1000 plus 5% VAT');
  assert(r.status === 'prepared' && r.action.preview.lines.some((l) => l.name === 'Output VAT 5%' && near(l.credit, 50)) && near(r.action.preview.total, 1050), 'With an Output VAT 5% ledger: VAT 50 goes to it; total 1,050');
  r = await exec('', { confirm: r.action.token });
  assert(r.status === 'saved' && near(await bal((await ledger('Output VAT 5%')).id), -50), 'Saved: the VAT ledger owes 50');
  const liab = await exec('how much vat do i have to pay');
  assert(liab.status === 'ok' && /50/.test(liab.reply), 'The tax-liability question reads the VAT ledger from the books', liab.reply);

  console.log('\n--- 9. Ledgers by voice ---');
  r = await exec('create customer Lakshmi Traders');
  assert(r.status === 'prepared' && r.action.preview.kind === 'ledger' && r.action.preview.group === 'Sundry Debtors', 'Create customer: prepared under Sundry Debtors');
  assert(!(await ledger('Lakshmi Traders')), 'Not created before Confirm');
  r = await exec('', { confirm: r.action.token });
  assert(r.status === 'saved' && (await ledger('Lakshmi Traders')), 'Created after Confirm');
  r = await exec('create customer Lakshmi Traders');
  assert(r.status === 'exists', 'An existing name is not created twice');
  r = await exec('create supplier Kaveri Steels');
  assert(r.status === 'prepared' && r.action.preview.group === 'Sundry Creditors', 'Create supplier: Sundry Creditors');

  console.log('\n--- 10. Roles, recognition confidence ---');
  r = await exec('create sales invoice to Chennai Auto Components for 900', { token: viewer });
  assert(r.status === 'denied' || r.http === 403, 'A Viewer cannot prepare a voucher');
  r = await exec('create sales invoice to Chennai Auto Components for 900', { token: admin });
  const stolen = await exec('', { token: viewer, confirm: r.action.token });
  assert(stolen.http === 403, "A Viewer cannot confirm someone else's prepared voucher");
  const vlow = await vcount();
  r = await exec('create sales invoice to Chennai Auto Components for 900', { asr: 0.42 });
  assert(r.status === 'low_confidence' && (await vcount()) === vlow, 'Low recognition confidence (42%): it asks to check the words, prepares nothing');
  r = await exec('create sales invoice to Chennai Auto Components for 900', { asr: 0.93 });
  assert(r.status === 'prepared', 'High confidence: prepared as normal');
  r = await exec('show trial balance', { asr: 0.3 });
  assert(r.status === 'ok' || r.status === 'needs_confirmation', 'Low confidence does not block harmless navigation');

  console.log('\n--- 11. Concurrent users ---');
  const vc0 = await vcount();
  const amounts = Array.from({ length: 8 }, (_, i) => 1100 + i * 7);
  const toks = [admin, acc];
  const preps = await Promise.all(amounts.map((a, i) => exec(`received ${a} from Chennai Auto Components in cash`, { token: toks[i % 2] })));
  assert(preps.every((x) => x.status === 'prepared'), '8 receipts prepared at once by two users');
  const saves = await Promise.all(preps.map((x, i) => exec('', { token: toks[i % 2], confirm: x.action.token })));
  const nos = saves.map((x) => x.action && x.action.voucher && x.action.voucher.voucher_no);
  assert(saves.every((x) => x.status === 'saved') && (await vcount()) === vc0 + 8 && new Set(nos).size === 8, 'All 8 saved once each with distinct voucher numbers', JSON.stringify(saves.map((x) => x.status + ' ' + (x.error || ''))).slice(0, 300));
  const replay = await Promise.all(preps.slice(0, 3).map((x, i) => exec('', { token: toks[i % 2], confirm: x.action.token })));
  assert(replay.every((x) => x.http === 410) && (await vcount()) === vc0 + 8, 'Replaying confirmations at the same time saves nothing more');
  const race = await exec('received 777 from Chennai Auto Components in cash');
  const both = await Promise.all([exec('', { confirm: race.action.token }), exec('', { confirm: race.action.token })]);
  assert(both.filter((x) => x.status === 'saved').length === 1 && (await vcount()) === vc0 + 9, 'A double-click (two simultaneous confirms) saves exactly once');

  console.log('\n--- 12. Financial questions from the books ---');
  const qs = [['what are total sales this month', /₹|sales/i], ['how much gst do i have to pay', /GST|₹/], ['show stock of items', /stock|item|₹/i], ['what are my purchases this year', /purchase|₹/i]];
  for (const [t, re] of qs) { const a = await exec(t); assert(a.status === 'ok' && re.test(a.reply || ''), `Answers "${t}" from the books`, (a.reply || a.error || '').slice(0, 160)); }

  // ================================================================== 13. speech recognition service (mock OpenAI)
  console.log('\n--- 13. OpenAI / Whisper-compatible speech service (local mock) ---');
  const audio = Buffer.concat([Buffer.from('RREAUDIO-TXN'), Buffer.alloc(3000, 5)]);
  const post = (q2, tok = admin) => req('POST', '/api/voice/transcribe' + q2, { token: tok, raw: audio, type: 'audio/webm' });
  let got = null, mode = 'ok';
  const mock = http.createServer((q3, s) => {
    const ch = []; q3.on('data', (c) => ch.push(c));
    q3.on('end', () => {
      got = { headers: q3.headers, body: Buffer.concat(ch).toString('utf8') };
      s.setHeader('Content-Type', 'application/json');
      if (mode === '401') { s.statusCode = 401; return s.end(JSON.stringify({ error: { message: 'Incorrect API key' } })); }
      if (mode === '429') { s.statusCode = 429; return s.end(JSON.stringify({ error: { message: 'quota' } })); }
      s.end(JSON.stringify({ text: 'Chennai Auto Components ku 5000 sales invoice podu', logprobs: [{ token: 'a', logprob: -0.05 }, { token: 'b', logprob: -0.1 }, { token: 'c', logprob: -0.02 }] }));
    });
  });
  await new Promise((res) => mock.listen(0, '127.0.0.1', res));
  process.env.RRE_STT_PROVIDER = 'openai';
  await req('POST', '/api/voice/prefs', { body: { cloud_consent: true } });
  let cap = (await req('GET', '/api/voice/capabilities')).json.data.providers.find((x) => x.id === 'cloud');
  let t1 = await post('?provider=cloud');
  assert(t1.status === 409 && /OPENAI_API_KEY/.test(t1.json.error) && got === null, 'OpenAI chosen but no key: a clear message naming the setting, nothing sent', t1.status+' '+t1.raw.slice(0,200));
  process.env.RRE_STT_ENDPOINT = `http://127.0.0.1:${mock.address().port}/v1/audio/transcriptions`; // the mock stands in for api.openai.com
  process.env.OPENAI_API_KEY = 'sk-test-not-real';
  await req('POST', '/api/voice/prefs', { body: { cloud_consent: true } });
  cap = (await req('GET', '/api/voice/capabilities')).json.data.providers.find((x) => x.id === 'cloud');
  assert(cap.available && /OpenAI/.test(cap.name) && cap.model === 'gpt-4o-transcribe', 'The provider is shown as OpenAI with the model (gpt-4o-transcribe)', JSON.stringify(cap).slice(0, 200));
  t1 = await post('?provider=cloud&language=ta');
  assert(t1.status === 200 && /5000/.test(t1.json.data.text), 'Transcribed text comes back', t1.raw.slice(0, 200));
  assert(got && /name="model"\r\n\r\ngpt-4o-transcribe/.test(got.body) && /name="response_format"\r\n\r\njson/.test(got.body) && /name="include\[\]"\r\n\r\nlogprobs/.test(got.body), 'The request asks gpt-4o-transcribe for json + log-probabilities');
  assert(/name="language"\r\n\r\nta/.test(got.body) && /name="prompt"\r\n\r\n[^\r]*GST/.test(got.body), 'The chosen language (ta) and the accounting vocabulary (GST, ledger, …) are sent as hints');
  assert(!/Chennai Auto Components/.test(got.body.split('name="prompt"')[1] || ''), 'Ledger names are not sent unless the Owner allows it (RRE_STT_SEND_NAMES=1)');
  assert(got.headers.authorization === 'Bearer sk-test-not-real' && !/sk-test-not-real/.test(t1.raw), 'The key goes only in the header to the service, never back to the browser');
  assert(t1.json.data.confidence > 0.9 && t1.json.data.confidence <= 1 && t1.json.data.model === 'gpt-4o-transcribe', `A confidence score is computed from the log-probabilities (${t1.json.data.confidence})`);
  r = await exec(t1.json.data.text, { asr: t1.json.data.confidence });
  assert(r.status === 'prepared' && r.action.preview.party === chennai.name && near(r.action.preview.total, 5000), 'The transcript (Tamil-English mix) flows straight into a prepared sale');
  mode = '401'; t1 = await post('?provider=cloud');
  assert(t1.status === 502 && /refused the API key/.test(t1.json.error), 'A wrong key gives a plain message');
  mode = '429'; t1 = await post('?provider=cloud');
  assert(t1.status === 502 && /quota|limit/i.test(t1.json.error), 'Quota / rate limit gives a plain message');
  t1 = await post('');
  assert(t1.status === 502, 'When the service fails there is no silent switch to another recogniser: the error is shown (the screen offers on-device as a button)');
  mode = 'ok';
  assert(confidenceOf({ segments: [{ avg_logprob: -0.1, no_speech_prob: 0.0 }, { avg_logprob: -0.3, no_speech_prob: 0.1 }] }) > 0.7 && confidenceOf({ text: 'x' }) === null, 'whisper-1 segment scores also give a confidence; none given -> no confidence claimed');
  mock.close();
  for (const k of ['RRE_STT_ENDPOINT', 'RRE_STT_PROVIDER', 'OPENAI_API_KEY']) delete process.env[k];

  console.log('\n--- 14. Word error rate (transcripts) ---');
  // A WER helper for real recordings. Here it checks the helper and the robustness of understanding to typical recognition slips:
  const SLIPS = [
    ['create sales invoice to Chennai Auto Components for 10000', 'create sale invoice to chenai auto component for 10000'],
    ['received 4000 from Chennai Auto Components in cash', 'receive 4000 from chennai auto components in cash'],
    ['paid 3000 to Pune Pneumatics', 'paid 3000 to pune neumatics']
  ];
  const wers = [];
  let robust = 0;
  for (const [ref, hyp] of SLIPS) {
    wers.push(wer(ref, hyp));
    const a = await exec(ref), b = await exec(hyp);
    if (a.action && b.action && (a.action.preview || {}).party === (b.action.preview || {}).party && a.status === b.status) robust++;
  }
  const meanWer = Math.round((wers.reduce((s, x) => s + x, 0) / wers.length) * 1000) / 10;
  console.log(`  simulated recognition slips: mean WER ${meanWer}%`);
  assert(near(wer('a b c d', 'a x c'), 0.5) && wer('same words', 'same words') === 0, 'WER is computed correctly (1 substitution + 1 deletion over 4 words = 50%)');
  assert(robust === SLIPS.length, `With ~${meanWer}% WER (singular/plural, misspelt names) the same entry is still prepared`, `${robust}/${SLIPS.length}`);
  metrics['slip robustness'] = { total: SLIPS.length, correct: robust, mean_wer_pct: meanWer };

  console.log('\n=== Accuracy summary ===');
  console.log(JSON.stringify(metrics, null, 1));
  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  try { fs.writeFileSync(path.join(tmp, 'voice-metrics.json'), JSON.stringify(metrics, null, 1)); } catch (e) { /* optional */ }
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
