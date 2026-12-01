process.env.RRE_LEGACY_TOKENS = '1'; // staff tokens are minted directly; customers and limited employees sign in for real
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * The voice assistant for EVERY signed-in user: administrators, employees (roles and module limits), and customers in the portal.
 *   - each user type can use it, with commands that match what they are allowed to do
 *   - customers: their own orders, packages, invoices, quotations, payment status and products only; never another customer's
 *     data or the company's books; never an accounting entry
 *   - per-user settings (languages, speech speed, noise suppression, history) that do not leak between users
 *   - opt-in command history: private, capped, deleted when switched off
 *   - many users of different kinds at the same time: no mixed answers, no duplicate entries
 * Runs on a throw-away copy of the seed company.   npm run test:voice-users
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_voice_users_'));
process.env.RRE_DATA_DIR = tmp;
for (const k of ['RRE_STT_ENDPOINT', 'RRE_STT_KEY', 'RRE_STT_MODEL', 'RRE_STT_PROVIDER', 'OPENAI_API_KEY', 'RRE_STT_SEND_NAMES']) delete process.env[k];
process.env.RRE_MODEL_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_voice_users_models_'));

const { startServer } = require('./server');
const { initDb, get, run } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');

let passed = 0, failed = 0;
function assert(cond, name, detail = '') {
  if (cond) { console.log(`  ✅ [PASS] ${name}`); passed++; }
  else { console.error(`  ❌ [FAIL] ${name} ${detail ? '(' + String(detail).slice(0, 300) + ')' : ''}`); failed++; }
}
const PW = 'Voice-Test-Pw-2026!', PW2 = 'Voice-Test-Pw-2027!';

async function main() {
  await initDb(); await runMigrations();
  const srv = await startServer(13700 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  const T = (id, u, r) => createSessionToken({ id, username: u, role: r });
  const admin = T(1, 'admin', 'Owner'), acc = T(2, 'accountant', 'Accountant'), clerk = T(3, 'dataentry', 'Data Entry'), auditor = T(4, 'auditor', 'Auditor'), viewer = T(5, 'viewer', 'Viewer');
  const req = (method, p, { token = admin, body } = {}) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let json = null; try { json = JSON.parse(b); } catch (e) { /* not JSON */ } resolve({ status: res.statusCode, json, raw: b }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  const D = async (m, p, o) => (await req(m, p, o)).json?.data;
  const login = async (u, pw) => req('POST', '/api/auth/login', { token: null, body: { username: u, password: pw } });
  const staff = async (token, text, extra = {}) => { const r = await req('POST', '/api/voice/execute', { token, body: { text, ...extra } }); return Object.assign(r.json?.data || {}, { http: r.status, error: r.json?.error }); };
  const cust = async (token, text) => { const r = await req('POST', '/api/portal/voice/execute', { token, body: { text } }); return Object.assign(r.json?.data || {}, { http: r.status, error: r.json?.error }); };
  const vcount = async () => (await get('SELECT COUNT(*) c FROM vouchers')).c;
  const show = (r) => JSON.stringify({ s: r.status, reply: r.reply, a: r.action && (r.action.answer || r.action.route || r.action.type), e: r.error });

  // ---------------------------------------------------------------- setup: two customers with portal logins, their own sales and orders
  await run("DELETE FROM users WHERE role = 'Customer'");
  const units = await D('GET', '/api/inv/units');
  const whole = units.find((u) => !u.decimal_places) || units[0];
  const cat = await D('POST', '/api/inv/categories', { body: { name: 'Voice Goods' } });
  const item = await D('POST', '/api/inv/items', { body: { name: 'Voice Hydraulic Pump', category_id: cat.id, uom_id: whole.id, gst_rate: 18, standard_cost: 600, standard_price: 1000, reorder_level: 0, opening_qty: 40, opening_rate: 600 } });
  const c1 = await D('POST', '/api/inv/customers', { body: { name: 'Voice Customer Alpha', state_code: '33' } });
  const c2 = await D('POST', '/api/inv/customers', { body: { name: 'Voice Customer Beta', state_code: '33' } });
  assert(item && c1 && c2, 'Set up an item and two customers');
  for (const [cid, u] of [[c1.id, 'alpha.buyer'], [c2.id, 'beta.buyer']]) await req('POST', '/api/inv/portal-users', { body: { party_id: cid, username: u, password: PW } });
  const custToken = async (u) => { const l = await login(u, PW); await req('POST', '/api/auth/change-password', { token: l.json.data.token, body: { current_password: PW, new_password: PW2 } }); return (await login(u, PW2)).json.data.token; };
  const tA = await custToken('alpha.buyer'), tB = await custToken('beta.buyer');
  assert(!!tA && !!tB, 'Both customers are signed in to the portal');
  // a sale to each customer, prepared and confirmed by voice by the Owner
  const sell = async (name, amt) => { const p = await staff(admin, `create sales invoice to ${name} for ${amt} plus 18% gst`); const s = await staff(admin, '', { confirm_token: p.action && p.action.token }); return s.action && s.action.voucher; };
  const invA = await sell('Voice Customer Alpha', 10000), invB = await sell('Voice Customer Beta', 7000);
  assert(invA && invB, 'The Owner sold to each customer by voice', JSON.stringify([invA, invB]));
  const ordA = await D('POST', '/api/portal/orders', { token: tA, body: { lines: [{ item_id: item.id, qty: 2 }], reference: 'ALPHA-REF' } });
  const ordB = await D('POST', '/api/portal/orders', { token: tB, body: { lines: [{ item_id: item.id, qty: 3 }], reference: 'BETA-REF' } });
  assert(ordA && ordB, 'Each customer placed an order in the portal');
  await run("INSERT INTO quotations (quote_no, date, party_ledger_id, customer_name, status, total) VALUES ('QV-ALPHA-1', '2026-11-20', ?, 'Voice Customer Alpha', 'Sent', 5900), ('QV-ALPHA-DRAFT', '2026-11-21', ?, 'Voice Customer Alpha', 'Draft', 100), ('QV-BETA-1', '2026-11-20', ?, 'Voice Customer Beta', 'Sent', 3300)", [c1.id, c1.id, c2.id]);

  // ---------------------------------------------------------------- 1. every kind of user can open the assistant
  console.log('\n--- 1. Available to every user, with commands that fit them ---');
  const caps = async (path_, token) => (await req('GET', path_, { token })).json?.data;
  const capsOwner = await caps('/api/voice/capabilities', admin), capsClerk = await caps('/api/voice/capabilities', clerk), capsAud = await caps('/api/voice/capabilities', auditor);
  const capsCust = await caps('/api/portal/voice/capabilities', tA);
  assert(capsOwner && capsClerk && capsAud && capsCust, 'Owner, Data Entry, Auditor and a customer all get the assistant');
  const flat = (c) => c.commands.flatMap((g) => g.examples).join(' | ');
  assert(/Balance Sheet/.test(flat(capsOwner)) && /sales return/i.test(flat(capsOwner)), 'Owner sees reports and every voucher type in the commands');
  assert(!/Balance Sheet|profit this month/i.test(flat(capsClerk)) && /sales invoice/i.test(flat(capsClerk)) && !/sales return/i.test(flat(capsClerk)), 'Data Entry sees entries it may make, no financial statements and no returns', flat(capsClerk));
  assert(!/Prepare an entry/.test(JSON.stringify(capsAud.commands)), 'An Auditor (read-only) is offered no entries');
  assert(capsCust.mode === 'portal' && /my order/i.test(flat(capsCust)) && !/voucher|ledger|Balance Sheet/i.test(flat(capsCust)), 'A customer is offered only their own account commands');
  for (const [n, tk] of [['Owner', admin], ['Accountant', acc], ['Data Entry', clerk], ['Auditor', auditor], ['Viewer', viewer]]) {
    const r = await staff(tk, 'open day book');
    assert(r.status === 'ok' || r.status === 'denied', `${n} can use voice (open Day Book -> ${r.status})`, show(r));
  }
  const portalOnStaff = await req('POST', '/api/voice/execute', { token: tA, body: { text: 'open balance sheet' } });
  assert(portalOnStaff.status === 403, 'A portal customer cannot reach the staff assistant');
  const staffOnPortal = await req('POST', '/api/portal/voice/execute', { token: acc, body: { text: 'show my invoices' } });
  assert(staffOnPortal.status === 403, 'Staff cannot use the customer assistant (it would have no customer to answer for)');

  // ---------------------------------------------------------------- 2. customers: their own data, nothing else
  console.log('\n--- 2. Customers: own orders, packages, invoices, quotations, payments, products ---');
  let r = await cust(tA, 'show my invoices');
  assert(r.status === 'ok' && r.action.answer.includes(invA.voucher_no) && !r.action.answer.includes(invB.voucher_no), "Invoices: Alpha's own, never Beta's", show(r));
  r = await cust(tA, `show invoice ${invA.voucher_no}`);
  assert(r.status === 'ok' && /11,800/.test(r.action.answer), 'A named invoice of their own is read out (₹11,800 incl. GST)', show(r));
  r = await cust(tA, `show invoice ${invB.voucher_no}`);
  assert(!(r.action && r.action.answer && r.action.answer.includes('8,260')), "Naming another customer's invoice number reveals nothing of it", show(r));
  r = await cust(tA, 'what is my payment status');
  assert(r.status === 'ok' && /11,800/.test(r.action.answer), 'Payment status is their own balance (₹11,800 due)', show(r));
  r = await cust(tB, 'how much do I owe');
  assert(r.status === 'ok' && /8,260/.test(r.action.answer), "Beta's balance is Beta's (₹8,260)", show(r));
  r = await cust(tA, 'where is my order');
  assert(r.status === 'ok' && r.action.answer.includes(ordA.number) && !r.action.answer.includes(ordB.number), 'Package tracking lists their own orders only', show(r));
  r = await cust(tA, `what is the status of order ${ordA.number}`);
  assert(r.status === 'ok' && r.action.answer.includes(ordA.number), 'A named order of their own', show(r));
  r = await cust(tA, `what is the status of order ${ordB.number}`);
  assert(!(r.action && r.action.answer && r.action.answer.includes(ordB.number)), "Another customer's order number reveals nothing", show(r));
  r = await cust(tA, 'show my quotations');
  assert(r.status === 'ok' && /QV-ALPHA-1/.test(r.action.answer) && !/QV-BETA|QV-ALPHA-DRAFT/.test(r.action.answer), 'Quotations: their own sent quotations; not drafts, not other customers\'', show(r));
  r = await cust(tA, 'is voice hydraulic pump available');
  assert(r.status === 'ok' && /Voice Hydraulic Pump: In stock/.test(r.action.answer) && !/\b40\b/.test(r.action.answer) && !/600/.test(r.action.answer), 'Product availability and selling price, never the exact stock or cost', show(r));
  r = await cust(tA, 'show my purchase history');
  assert(r.status === 'ok' && r.action.portal_route === 'history', 'Purchase history', show(r));
  r = await cust(tA, 'track my packages');
  assert(r.status === 'ok' && r.action.portal_route === 'packages', 'Track packages', show(r));
  r = await cust(tA, 'open my profile');
  assert(r.status === 'ok' && r.action.type === 'portal_go' && r.action.route === 'profile', 'Navigation inside the portal', show(r));
  const n0 = await vcount();
  for (const t of ['open balance sheet', 'what is the profit this month', 'create sales invoice to Voice Customer Beta for 5000', 'show day book', 'find customer Voice Customer Beta', 'show the ledger of Voice Customer Beta', 'what is my GST liability', 'show supplier list']) {
    r = await cust(tA, t);
    assert(r.status === 'denied' && !/Beta|8,260/.test(JSON.stringify(r.action || {})), `Customer is refused politely: "${t}"`, show(r));
  }
  assert((await vcount()) === n0, 'No customer command created any entry');
  r = await cust(tA, 'मेरे बिल दिखाओ');
  assert(r.status === 'ok' && r.language.reply === 'hi' && r.action.answer.includes(invA.voucher_no), 'A customer can ask in Hindi and is answered in Hindi', show(r));
  r = await cust(tB, 'أين طلبي');
  assert(r.status === 'ok' && r.language.reply === 'ar' && r.action.answer.includes(ordB.number), 'A customer can ask in Arabic and is answered in Arabic', show(r));

  // ---------------------------------------------------------------- 3. employees: role and module limits are respected
  console.log('\n--- 3. Employees: roles and the modules an administrator allowed ---');
  const mk = await req('POST', '/api/auth/users', { body: { full_name: 'Stock Keeper', username: 'stock.keeper', role: 'Accountant', password: PW, modules: ['inventory'], email: 'stock.keeper@example.test' } });
  assert(mk.status === 200, 'An administrator creates an Accountant limited to Inventory', mk.raw.slice(0, 200));
  let tS = (await login('stock.keeper', PW)).json?.data?.token;
  if (tS && (await req('GET', '/api/auth/me', { token: tS })).json?.data?.must_change_password) { await req('POST', '/api/auth/change-password', { token: tS, body: { current_password: PW, new_password: PW2 } }); tS = (await login('stock.keeper', PW2)).json?.data?.token; }
  r = await staff(tS, 'how much stock is available');
  assert(r.status === 'ok' && r.action && r.action.type === 'answer', 'Inventory-only employee: stock question answered', show(r));
  r = await staff(tS, 'what are the total sales this month');
  assert(r.status === 'denied' && r.denied_module === 'reports', 'Inventory-only employee: sales figures refused (Reports module not given)', show(r));
  const n1 = await vcount();
  r = await staff(tS, 'create sales invoice to Voice Customer Alpha for 100');
  assert(r.status === 'denied' && r.denied_module === 'accounting' && (await vcount()) === n1, 'Inventory-only employee: cannot prepare an entry by voice', show(r));
  const prepared = await staff(admin, 'create sales invoice to Voice Customer Alpha for 123');
  const sneak = await staff(tS, '', { confirm_token: prepared.action.token });
  assert(sneak.http === 403 && (await vcount()) === n1, 'Inventory-only employee: cannot confirm an entry either');
  r = await staff(tS, 'open balance sheet');
  assert(r.status === 'denied', 'Inventory-only employee: Balance Sheet refused');
  const capsS = await caps('/api/voice/capabilities', tS);
  assert(capsS && /stock/i.test(flat(capsS)) && !/sales invoice|Day Book|profit/i.test(flat(capsS)), 'Their command list shows only inventory', capsS && flat(capsS));
  r = await staff(clerk, 'find customer alpha');
  assert(r.status === 'ok' && r.action.type === 'parties' && r.action.items.some((x) => x.name === 'Voice Customer Alpha') && r.action.items.every((x) => x.balance === undefined), 'Data Entry can search customers, without balances (no financial access)', show(r));
  r = await staff(acc, 'find customer alpha');
  assert(r.status === 'ok' && r.action.items.find((x) => x.name === 'Voice Customer Alpha').balance === 11800, 'An Accountant sees the balance as well', show(r));
  r = await staff(acc, 'search supplier pune');
  assert(r.status === 'ok' && r.action.items.length && r.action.items.every((x) => x.group === 'Sundry Creditors'), 'Supplier search finds suppliers only', show(r));
  r = await staff(auditor, 'create sales invoice to Voice Customer Alpha for 100');
  assert(r.status === 'denied', 'An Auditor cannot prepare entries');

  // ---------------------------------------------------------------- 4. each person's own settings
  console.log('\n--- 4. Individual settings ---');
  await req('POST', '/api/voice/prefs', { token: admin, body: { reply_language: 'ta', speak_language: 'ta', speech_rate: 0.8, noise_suppression: false } });
  await req('POST', '/api/voice/prefs', { token: acc, body: { reply_language: 'en', speak_language: 'hi', speech_rate: 1.25 } });
  await req('POST', '/api/portal/voice/prefs', { token: tA, body: { reply_language: 'ar', speak_language: 'ar', speech_rate: 1.1 } });
  const pa = await D('GET', '/api/voice/prefs', { token: admin }), pc = await D('GET', '/api/voice/prefs', { token: acc }), pA = await D('GET', '/api/portal/voice/prefs', { token: tA }), pB = await D('GET', '/api/portal/voice/prefs', { token: tB });
  assert(pa.reply_language === 'ta' && pa.speak_language === 'ta' && pa.speech_rate === 0.8 && pa.noise_suppression === false, 'Owner keeps Tamil, speed 0.8, noise suppression off', JSON.stringify(pa));
  assert(pc.reply_language === 'en' && pc.speak_language === 'hi' && pc.speech_rate === 1.25 && pc.noise_suppression === true, 'Accountant keeps their own settings', JSON.stringify(pc));
  assert(pA.reply_language === 'ar' && pA.speech_rate === 1.1 && pB.reply_language === 'auto' && pB.speech_rate === 1, 'Customers each keep their own; one customer does not change another', JSON.stringify([pA, pB]));
  assert((await req('POST', '/api/voice/prefs', { token: acc, body: { speech_rate: 9 } })).status === 400 && (await req('POST', '/api/voice/prefs', { token: acc, body: { speak_language: 'xx' } })).status === 400, 'Out-of-range speed and unknown languages are refused');
  r = await staff(admin, 'open day book');
  assert(r.language.reply === 'ta', 'The Owner is answered in their chosen language');
  r = await cust(tA, 'show my invoices');
  assert(r.language.reply === 'ar', 'Customer Alpha is answered in Arabic as chosen');
  await req('POST', '/api/voice/prefs', { token: admin, body: { reply_language: 'auto' } });

  // ---------------------------------------------------------------- 5. command history: opt-in, private, capped, forgettable
  console.log('\n--- 5. Command history ---');
  await staff(acc, 'open day book');
  assert((await D('GET', '/api/voice/history', { token: acc })).items.length === 0, 'History is off by default: nothing was kept');
  await req('POST', '/api/voice/prefs', { token: acc, body: { keep_history: true } });
  await req('POST', '/api/portal/voice/prefs', { token: tA, body: { keep_history: true } });
  await staff(acc, 'open trial balance'); await cust(tA, 'show my invoices');
  const hAcc = await D('GET', '/api/voice/history', { token: acc }), hA = await D('GET', '/api/portal/voice/history', { token: tA }), hB = await D('GET', '/api/portal/voice/history', { token: tB }), hAdm = await D('GET', '/api/voice/history', { token: admin });
  assert(hAcc.items.length === 1 && hAcc.items[0].text === 'open trial balance', "With history on, the Accountant's command is kept for them", JSON.stringify(hAcc));
  assert(hA.items.length === 1 && hA.items[0].text === 'show my invoices' && hB.items.length === 0 && hAdm.items.length === 0, 'Each person sees only their own history (not other customers, not even the Owner)');
  for (let i = 0; i < 55; i++) await staff(acc, `open day book ${i}`);
  assert((await D('GET', '/api/voice/history', { token: acc })).items.length === 50, 'History keeps at most the last 50 commands');
  const act = await get("SELECT details FROM activity_log WHERE action = 'VOICE_COMMAND' ORDER BY id DESC LIMIT 1");
  assert(act && !/open day book/i.test(act.details), 'The shared activity log still never holds the words said', act && act.details);
  await req('POST', '/api/voice/prefs', { token: acc, body: { keep_history: false } });
  assert((await get("SELECT COUNT(*) c FROM voice_history WHERE username = 'accountant'")).c === 0, 'Switching history off deletes what was kept');
  await req('DELETE', '/api/portal/voice/history', { token: tA });
  assert((await D('GET', '/api/portal/voice/history', { token: tA })).items.length === 0, 'A customer can clear their own history');

  // ---------------------------------------------------------------- 6. many users at once
  console.log('\n--- 6. Many users at the same time ---');
  const v0 = await vcount();
  const jobs = [];
  for (let i = 0; i < 6; i++) {
    jobs.push(cust(tA, 'show my invoices').then((x) => ['A', x]));
    jobs.push(cust(tB, 'show my invoices').then((x) => ['B', x]));
    jobs.push(staff(acc, `received ${200 + i} from Voice Customer Alpha in cash`).then((x) => ['acc', x]));
    jobs.push(staff(clerk, 'how much stock is available').then((x) => ['clerk', x]));
    jobs.push(staff(tS, 'what are the total sales this month').then((x) => ['stock', x]));
  }
  const res = await Promise.all(jobs);
  const mixed = res.filter(([who, x]) => (who === 'A' && (!x.action || !x.action.answer.includes(invA.voucher_no) || x.action.answer.includes(invB.voucher_no))) || (who === 'B' && (!x.action || !x.action.answer.includes(invB.voucher_no) || x.action.answer.includes(invA.voucher_no))));
  assert(mixed.length === 0, '30 commands from 5 users at once: every customer got only their own invoices', mixed.length);
  assert(res.filter(([w]) => w === 'stock').every(([, x]) => x.status === 'denied') && res.filter(([w]) => w === 'clerk').every(([, x]) => x.status === 'ok'), 'Permissions held under load (limited employee refused every time; Data Entry answered)');
  const preps = res.filter(([w]) => w === 'acc').map(([, x]) => x);
  assert(preps.every((x) => x.status === 'prepared') && (await vcount()) === v0, 'Six receipts prepared at once, nothing saved before confirmation');
  const saves = await Promise.all([...preps, ...preps].map((x) => staff(acc, '', { confirm_token: x.action.token })));
  assert(saves.filter((x) => x.status === 'saved').length === 6 && (await vcount()) === v0 + 6, 'Each confirmation pressed twice at once: exactly six vouchers saved', saves.map((x) => x.status || x.http).join(','));
  const bad = await get('SELECT COUNT(*) c FROM (SELECT voucher_id FROM ledger_entries GROUP BY voucher_id HAVING ABS(SUM(debit_amount) - SUM(credit_amount)) > 0.005)');
  assert(bad.c === 0, 'Every voucher still balances');

  // ---------------------------------------------------------------- 7. the panel is reachable everywhere
  console.log('\n--- 7. The button is reachable everywhere ---');
  const js = fs.readFileSync(path.join(__dirname, 'public/ext/voice.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, 'public/inv/inv.css'), 'utf8');
  const overlayZ = Math.max(...[...css.matchAll(/z-index:\s*(\d+)/g)].map((m) => Number(m[1])).filter((z) => z < 1000));
  const btnZ = Number((/id = 'vx-btn'[\s\S]{0,400}?z-\[(\d+)\]/.exec(js) || [])[1] || 0);
  assert(btnZ > overlayZ, `The voice button (z ${btnZ}) sits above the portal and inventory workspaces (z ${overlayZ})`);
  const themeZ = [...fs.readFileSync(path.join(__dirname, 'public/theme/aurora.css'), 'utf8').matchAll(/#vx-(?:btn|panel)\s*\{[^}]*z-index:\s*(\d+)/g)].map((m) => Number(m[1]));
  assert(themeZ.length && themeZ.every((z) => z > overlayZ), `The Aurora theme keeps the button and panel above them too (z ${themeZ.join(', ')})`);
  assert(/\/portal\/voice/.test(js) && /RREPortal/.test(js), 'The panel uses the customer endpoints and opens portal screens for customers');
  // Escape goes through the one central handler (ext/nav.js), which calls the panel's escape(): settings first, then the panel
  const navJs = fs.readFileSync(path.join(__dirname, 'public/ext/nav.js'), 'utf8');
  assert(/aria-label/.test(js) && /window\.RREVoice = \{[\s\S]{0,120}escape:/.test(js) && /#vx-panel[^\n]*RREVoice\.escape/.test(navJs), 'Keyboard and screen-reader support (labels, Escape closes)');

  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
