process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * F11 Features / F12 Configure, context-sensitive, on the real screens (headless Microsoft Edge over the DevTools protocol):
 * the panel of each voucher type, ledger, stock item and report; only that screen's settings; saved per screen and per company database;
 * they act on the screen; they persist after a reload; one voucher type does not change another; refused values; keyboard.
 * Runs on a throw-away company.   node test_fkeys_browser.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_fkeys_'));
process.env.RRE_DATA_DIR = tmp;
for (const k of ['RRE_STT_ENDPOINT', 'RRE_STT_KEY', 'RRE_STT_PROVIDER', 'OPENAI_API_KEY']) delete process.env[k];
const { startServer } = require('./server');
const { initDb, get, all } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');

let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + String(d).slice(0, 400) + ')' : ''}`); failed++; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));

async function main() {
  await initDb(); await runMigrations();
  const srv = await startServer(14700 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  const admin = createSessionToken({ id: 1, username: 'admin', role: 'Owner' });
  const api = (method, p, body, token = admin) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let json = {}; try { json = JSON.parse(b || '{}'); } catch (e) { /* not JSON */ } resolve({ status: res.statusCode, json, raw: b }); }); });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  await api('POST', '/api/auth/setup', { password: 'Setup-Pw-2026!x' }, null);
  await api('POST', '/api/auth/users', { full_name: 'Fk Admin', username: 'fk.admin', role: 'Owner', password: 'Fk-Pw-2026!x', email: 'fk@example.test' });
  let la = (await api('POST', '/api/auth/login', { username: 'fk.admin', password: 'Fk-Pw-2026!x' }, null)).json.data;
  if (la.must_change_password) { await api('POST', '/api/auth/change-password', { current_password: 'Fk-Pw-2026!x', new_password: 'Fk-Pw-2027!x' }, la.token); la = (await api('POST', '/api/auth/login', { username: 'fk.admin', password: 'Fk-Pw-2027!x' }, null)).json.data; }

  console.log('\n--- Server: storing and refusing settings ---');
  const okPut = await api('PUT', '/api/settings', { 'fk:voucher:Sales': JSON.stringify({ f: { discount: true }, c: {} }) });
  assert(okPut.status === 200 && okPut.json.success, 'A valid F11 setting is stored (in the company database)', okPut.raw);
  for (const [name, body] of [['not JSON', { 'fk:x': 'nope' }], ['an unknown part', { 'fk:x': JSON.stringify({ z: {} }) }], ['a bad value', { 'fk:x': JSON.stringify({ f: { a: { b: 1 } } }) }], ['a bad setting name', { 'fk:x': JSON.stringify({ f: { 'A-b': true } }) }], ['a bad key', { 'fk:': JSON.stringify({ f: {} }) }]]) {
    const r = await api('PUT', '/api/settings', body);
    assert(r.status === 400, `Refused (400): ${name}`, r.raw);
  }
  assert(!(await get("SELECT 1 FROM app_settings WHERE key = 'fk:x'")), 'Nothing of the refused values was stored');
  await api('PUT', '/api/settings', { 'fk:voucher:Sales': null });

  // masters for the screen tests
  const groups = (await api('GET', '/api/masters/groups')).json.data; const gid = (n) => groups.find((g) => g.name === n).id;
  const mk = async (name, group) => { await api('POST', '/api/masters/ledgers', { name, group_id: gid(group), opening_balance: 0, opening_balance_type: 'Dr' }); return (await get('SELECT id FROM ledgers WHERE name = ?', [name])).id; };
  await mk('FK Bank', 'Bank Accounts'); const sup = await mk('FK Supplier', 'Sundry Creditors'); await mk('FK Customer', 'Sundry Debtors');

  const port = 9300 + Math.floor(Math.random() * 500);
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_fkeys_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
  let target = null;
  for (let i = 0; i < 50 && !target; i++) { try { target = (await getJson(`http://127.0.0.1:${port}/json/list`)).find((t) => t.type === 'page'); } catch (e) { /* starting */ } if (!target) await wait(200); }
  if (!target) { edge.kill(); console.log('Edge did not start: screen tests skipped.'); process.exit(failed ? 1 : 0); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0; const waiting = new Map(); const errors = []; const alerts = [];
  ws.addEventListener('message', (m) => {
    const j = JSON.parse(m.data);
    if (j.id && waiting.has(j.id)) { waiting.get(j.id)(j); waiting.delete(j.id); }
    if (j.method === 'Runtime.exceptionThrown') errors.push(j.params.exceptionDetails.exception ? j.params.exceptionDetails.exception.description : j.params.exceptionDetails.text);
    if (j.method === 'Page.javascriptDialogOpening') { alerts.push(j.params.message); ws.send(JSON.stringify({ id: ++id, method: 'Page.handleJavaScriptDialog', params: { accept: true } })); }
  });
  const cdp = (method, params = {}) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); return r.result && r.result.result ? r.result.result.value : undefined; };
  const until = async (expr, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await wait(150); } return false; };
  const key = async (k, vk, mods = 0) => { await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: vk, modifiers: mods }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: vk, modifiers: mods }); await wait(450); };
  const F11 = () => key('F11', 122), F12 = () => key('F12', 123), ESC = () => key('Escape', 27);
  await cdp('Runtime.enable'); await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  const login = async () => {
    await cdp('Page.navigate', { url: base + '/login.html' }); await wait(700);
    await ev(`localStorage.setItem('tally_user_session', ${JSON.stringify(JSON.stringify({ user: la.user, permissions: la.permissions, token: la.token, remember: true, login_type: la.login_type, home: la.home }))}); sessionStorage.setItem('rre_alive', '1'); true`);
    await cdp('Page.navigate', { url: base + '/index.html' });
    await until("typeof openVoucherScreen === 'function' && !!appState.ledgers && appState.ledgers.length > 0 && !!window.RREFeatures", 25000);
    await wait(1500);
  };
  await login();
  const run = async (expr, ms = 500) => { const r = await ev(`(${expr}), true`); await wait(ms); return r; };
  const rows = () => ev("JSON.stringify([...document.querySelectorAll('#fk-panel .fk-row')].map((r) => r.querySelector('.font-semibold').textContent))").then((s) => JSON.parse(s || '[]'));
  const title = () => ev("(document.querySelector('#fk-panel .bg-\\\\[\\\\#1f3a52\\\\] span') || {}).textContent || ''");
  const panelOpen = () => ev("!!document.getElementById('fk-panel')");
  const flip = (label) => run(`(() => { const r = [...document.querySelectorAll('#fk-panel .fk-row')].find((x) => x.querySelector('.font-semibold').textContent === ${JSON.stringify(label)}); r.querySelector('.fk-sw').click(); })()`, 200);
  const choose = (label, value) => run(`(() => { const r = [...document.querySelectorAll('#fk-panel .fk-row')].find((x) => x.querySelector('.font-semibold').textContent === ${JSON.stringify(label)}); const s = r.querySelector('.fk-sel'); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`, 200);
  const save = async () => { await run("document.getElementById('fk-save').click()", 900); };
  const shown = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && getComputedStyle(e).display !== 'none' && e.getClientRects().length > 0; })()`);
  const SC = JSON.parse(await ev('JSON.stringify(Object.fromEntries(Object.entries(RREFeatures.SCOPES).map(([k, v]) => [k, { t: v.title, f: v.features.map((s) => s.label), c: v.config.map((s) => s.label) }])))'));

  console.log('\n--- 1. The key opens the panel of the screen that is open (every voucher type) ---');
  const types = ['Sales', 'Purchase', 'Payment', 'Receipt', 'Contra', 'Journal', 'Credit Note', 'Debit Note'];
  const seen = {};
  for (const t of types) {
    await run(`openVoucherScreen('${t}')`, 1400);
    await F11(); const f = await rows(), tf = await title(); await ESC();
    await F12(); const c = await rows(), tc = await title(); await ESC();
    seen[t] = { f, c };
    const sc = SC['voucher:' + t];
    assert(JSON.stringify(f) === JSON.stringify(sc.f) && tf.includes(sc.t) && /Features \(F11\)/.test(tf), `${t}: F11 shows ${sc.t} Features - ${f.length} settings of its own`, `${tf} ${JSON.stringify(f)}`);
    assert(JSON.stringify(c.filter((x) => x)) === JSON.stringify(sc.c) && tc.includes(sc.t) && /Configure \(F12\)/.test(tc), `${t}: F12 shows ${sc.t} Configure - ${c.length} settings of its own`, `${tc} ${JSON.stringify(c)}`);
  }
  assert(!seen.Payment.f.includes('Discounts') && !seen.Payment.f.includes('Item-wise invoicing') && !seen.Sales.f.includes('Cheque details') && !seen.Sales.c.includes('Bank balance'), 'Unrelated settings never appear (no Discounts on a Payment, no Cheque or Bank balance on a Sales voucher)');
  assert(seen.Contra.f.includes('Bank-to-bank transfer details') && seen.Journal.f.includes('Additional accounting details') && seen.Receipt.f.includes('Advance receipts') && seen['Credit Note'].f.includes('Original invoice / bill-wise reference') && seen.Purchase.f.includes('Reverse charge'), 'Each type has its own: Contra transfer details, Journal accounting details, Receipt advances, Credit Note original invoice, Purchase reverse charge');
  assert(JSON.stringify(seen.Sales.f) !== JSON.stringify(seen.Purchase.f) && JSON.stringify(seen.Sales.c) !== JSON.stringify(seen.Purchase.c), 'Sales and Purchase have different lists');

  console.log('\n--- 2. Ledger, stock item, Day Book and other screens ---');
  await run("openMasterCreateModal && 0, openModal('createLedgerModal')", 900);
  await F11(); let r = await rows(); let ti = await title(); await ESC();
  assert(ti.includes('Ledger') && /Features/.test(ti) && JSON.stringify(r) === JSON.stringify(SC.ledger.f) && r.includes('GSTIN / UIN') && r.includes('Credit period'), 'Ledger creation: F11 shows Ledger Features (GST registration, GSTIN, GST applicability, opening balance, credit period)', `${ti} ${r}`);
  await F12(); r = await rows(); await ESC();
  assert(JSON.stringify(r) === JSON.stringify(SC.ledger.c) && r.includes('Mailing details'), 'Ledger creation: F12 shows Ledger Configure (mailing details, state/country, PAN, notes)', JSON.stringify(r));
  await run("closeModal('createLedgerModal')", 300);
  await run("createStockItemForVoucher(null)", 800);
  await F11(); r = await rows(); ti = await title(); await ESC();
  assert(ti.includes('Stock Item') && JSON.stringify(r) === JSON.stringify(SC.stock.f), 'Stock item creation: F11 shows Stock Item Features', `${ti} ${r}`);
  await F12(); r = await rows(); await ESC();
  assert(JSON.stringify(r) === JSON.stringify(SC.stock.c), 'Stock item creation: F12 shows Stock Item Configure', JSON.stringify(r));
  await run("closeModal('createStockModal')", 300);
  await run("openReport('daybook')", 1500);
  await F11(); r = await rows(); ti = await title(); await ESC();
  assert(ti.includes('Day Book') && r.includes('Ledger filter') && !r.includes('Discounts'), 'Day Book: F11 shows its filters and summary', `${ti} ${r}`);
  await F12(); r = await rows(); await ESC();
  assert(r.includes('Columns shown') && r.includes('Date range when opened') && r.includes('View') && r.includes('Decimal places for amounts'), 'Day Book: F12 shows columns, view, date range, formats', JSON.stringify(r));
  for (const v of ['profit-loss', 'balance-sheet', 'trial-balance', 'stock-summary']) {
    await run(`openReport('${v}')`, 2600); await F12(); const t = await title(); r = await rows(); await ESC();
    assert(t.includes(SC['report:' + v].t) && r.includes('Columns shown'), `${SC['report:' + v].t}: F12 shows its own Configure panel`, `${t} ${r}`);
  }
  await run("openReport('daybook')", 800);
  await run('showGateway()', 600);
  await F11();
  const cfOpen = await ev("(() => { const m = document.getElementById('companyFeaturesModal'); return !!m && !m.classList.contains('hidden') && /Narration in vouchers/.test(m.textContent); })()");
  await ESC();
  assert(cfOpen, 'On the Gateway, F11 shows Company Features');

  console.log('\n--- 3. A setting acts on its screen, only on that screen ---');
  await run("openVoucherScreen('Sales')", 1300);
  const disc = '#section-item-invoice thead th:nth-child(5)';
  assert(await shown(disc), 'Sales: the Disc % column is shown to begin with');
  await F11(); await flip('Discounts'); await save();
  await wait(400);
  assert(!(await shown(disc)) && !(await panelOpen()), 'Sales F11: Discounts off - the column goes away and the panel closes', `${await shown(disc)} ${await panelOpen()} ${await ev("(document.getElementById('fk-msg')||{}).textContent")}`);
  await run("openVoucherScreen('Purchase')", 1300);
  assert(await shown(disc), 'Purchase still shows its Disc % column (Sales\' setting did not touch it)');
  await run("openVoucherScreen('Debit Note')", 1300); await run("setVoucherMode('invoice')", 400);
  assert(await shown(disc), 'Debit Note is untouched too');
  await run("openVoucherScreen('Sales')", 1300);
  assert(!(await shown(disc)), 'Back on Sales it is still off');
  const stored = await get("SELECT value FROM app_settings WHERE key = 'fk:voucher:Sales'");
  assert(stored && JSON.parse(stored.value).f.discount === false, 'It is stored in the company database under the Sales Voucher only', stored && stored.value);
  assert(!(await get("SELECT 1 FROM app_settings WHERE key = 'fk:voucher:Purchase'")), 'Nothing was stored for Purchase');

  await run("openVoucherScreen('Payment')", 1400);
  await F11(); await flip('Bill-wise allocation'); await flip('Cheque details'); await save();
  const optOff = await ev("[...document.querySelectorAll('#v-paymode option')].find((o) => o.value === 'Cheque').disabled");
  assert(optOff === true, 'Payment F11: Cheque details off - Cheque is no longer a payment mode');
  assert((await ev("RREPayAssist.collect([]).active")) === false, 'Payment F11: Bill-wise allocation off - the screen no longer allocates bills');
  await run("openVoucherScreen('Receipt')", 1400);
  assert((await ev("[...document.querySelectorAll('#v-paymode option')].find((o) => o.value === 'Cheque').disabled")) === false, 'Receipt still offers Cheque');
  assert(await shown('#bill-alloc-section'), 'Receipt still has its bill-wise box (Payment\'s setting did not change it)');
  await run("openVoucherScreen('Sales')", 1300);
  assert(await shown('#bill-alloc-section'), 'Sales still has its bill-wise box');

  await run("openVoucherScreen('Contra')", 1300);
  await F11(); await flip('Cheque / demand draft details'); await save();
  assert((await ev("[...document.querySelectorAll('#c-type option')].filter((o) => o.disabled).map((o) => o.value).join(',')")) === 'Cheque,Demand Draft', 'Contra F11: Cheque and Demand Draft are taken out of the transaction types');
  await run("openVoucherScreen('Journal')", 1300);
  assert(await shown('#section-accounting-voucher thead th:nth-child(3)'), 'Journal still shows its Cost Centre column');
  await F11(); await flip('Cost centre allocation'); await save();
  assert(!(await shown('#section-accounting-voucher thead th:nth-child(3)')), 'Journal F11: Cost centre allocation off - the column goes away');
  await run("openVoucherScreen('Payment')", 1400);
  assert(await shown('#section-accounting-voucher thead th:nth-child(3)'), 'Payment keeps its Cost Centre column');

  console.log('\n--- 4. Configure: display, formats, compulsory narration ---');
  await run("openVoucherScreen('Sales')", 1300);
  await F12(); await choose('Row density', 'compact'); await choose('Decimal places for amounts', '0'); await save();
  assert((await ev("typeof formatCurrency === 'function' && formatCurrency(1234.56)")) === '₹1,235', 'Sales F12: 0 decimals - amounts on this screen are shown in whole rupees', await ev("formatCurrency(1234.56)"));
  await run("openVoucherScreen('Purchase')", 1300);
  assert((await ev("formatCurrency(1234.56)")) === '₹1,234.56', 'Purchase keeps 2 decimals');
  await run("openVoucherScreen('Sales')", 1300);
  await F12(); await choose('Decimal places for amounts', '2'); await choose('Row density', 'comfortable'); await flip('Narration is compulsory'); await save();
  const before = (await get('SELECT COUNT(*) n FROM vouchers')).n;
  await run("(() => { const t = document.getElementById('v-narration'); t.value = ''; })()", 100);
  alerts.length = 0;
  await run("saveVoucherNow(new Event('submit'))", 900);
  assert(alerts.some((a) => /Narration is compulsory/.test(a)) && (await get('SELECT COUNT(*) n FROM vouchers')).n === before, 'Sales F12: narration compulsory - saving without one is refused with a message');
  await run("openVoucherScreen('Purchase')", 1300);
  alerts.length = 0;
  assert(!(await ev("RREFeatures.saveProblem('Purchase')")), 'Purchase does not require a narration');
  await run("openVoucherScreen('Sales')", 1300);
  await F12(); await flip('Narration is compulsory'); await save();

  await run("openReport('daybook')", 1600);
  await F12();
  await run("(() => { const c = [...document.querySelectorAll('#fk-panel .fk-col')].find((x) => x.dataset.col === 'Narration'); c.checked = false; })()", 200);
  await save();
  assert(!(await shown('#daybook-table thead th:nth-child(8)')) && (await shown('#daybook-table thead th:nth-child(4)')), 'Day Book F12: the Narration column is hidden, the others stay');
  await run("openReport('trial-balance')", 1200);
  await run("openReport('daybook')", 1500);
  assert(!(await shown('#daybook-table thead th:nth-child(8)')), 'and it stays hidden when the Day Book is opened again');
  await F12(); await choose('Date range when opened', 'month'); await choose('View', 'condensed'); await save();
  await run("openReport('trial-balance')", 800); await run("openReport('daybook')", 1500);
  const from = await ev("document.getElementById('daybook-from').value");
  assert(/^\d{4}-\d{2}-01$/.test(from) && (await ev("document.getElementById('daybook-detailed').checked")) === false, 'Day Book F12: opens on this month, condensed', from);

  console.log('\n--- 5. Ledger form ---');
  await run("openModal('createLedgerModal')", 900);
  assert(await shown('#m-ledger-creditdays'), 'The Credit period box is shown');
  await F11(); await flip('Credit period'); await save();
  assert(!(await shown('#m-ledger-creditdays')) && (await shown('#m-ledger-gstin')), 'Ledger F11: Credit period off - only that box goes away');
  await F12(); await flip('PAN'); await save();
  assert(!(await shown('#m-ledger-pan')), 'Ledger F12: PAN hidden');
  await run("closeModal('createLedgerModal')", 300);

  console.log('\n--- 6. Rules: at least one mode, Reset, my own settings ---');
  await run("openVoucherScreen('Credit Note')", 1300);
  await F11(); await flip('Item-wise details'); await flip('Accounting mode'); await save();
  const msg = await ev("document.getElementById('fk-msg').textContent");
  assert(/cannot both be off/.test(msg) && await panelOpen(), 'Item-wise and Accounting mode cannot both be turned off (a message, nothing saved)', msg);
  assert(!(await get("SELECT 1 FROM app_settings WHERE key = 'fk:voucher:Credit_Note'")), 'Nothing was stored');
  await ESC();
  await F12(); await flip('GST breakup'); await run("document.getElementById('fk-mine').checked = true", 100); await save();
  assert(!!(await get("SELECT 1 FROM app_settings WHERE key LIKE 'fk:voucher:Credit_Note:u%'")), 'F12 "for my login only" is kept apart from the company setting');
  await F12(); await run("document.getElementById('fk-reset').click()", 900);
  assert(!(await get("SELECT 1 FROM app_settings WHERE key LIKE 'fk:voucher:Credit_Note:u%'")), 'Reset clears the screen\'s configuration (and my own copy of it)');

  console.log('\n--- 7. Keyboard ---');
  await run("openVoucherScreen('Sales')", 1300);
  await F12();
  assert(await panelOpen(), 'F12 opens Configure');
  await F12();
  assert(!(await panelOpen()), 'F12 again closes it');
  await F11();
  const f0 = await ev("document.activeElement.querySelector && (document.activeElement.querySelector('.font-semibold') || {}).textContent");
  await key('ArrowDown', 40);
  const f1 = await ev("document.activeElement.querySelector && (document.activeElement.querySelector('.font-semibold') || {}).textContent");
  assert(f0 && f1 && f0 !== f1, 'Arrow keys move through the options', `${f0} -> ${f1}`);
  const sw0 = await ev("document.activeElement.querySelector('.fk-sw').textContent");
  await key('Enter', 13);
  assert((await ev("document.activeElement.querySelector('.fk-sw').textContent")) !== sw0, 'Enter changes the option under the cursor');
  await ESC();
  assert(!(await panelOpen()) && (await ev("appState.currentView")) === 'view-voucher', 'Esc closes the panel and returns to the voucher');
  await key('F11', 122); await key('Enter', 13, 2); // Ctrl+Enter saves
  assert(!(await panelOpen()), 'Ctrl+Enter saves and closes');
  await ESC(); await key('F9', 120);
  assert((await ev('appState.currentVoucherType')) === 'Purchase', 'Other function keys still work (F9 opens a Purchase voucher)');
  await key('F5', 116);
  assert((await ev('appState.currentVoucherType')) === 'Payment', 'F5 opens a Payment voucher');

  console.log('\n--- 8. Persistence: a reload (like a restart) keeps everything ---');
  await login();
  await run("openVoucherScreen('Sales')", 1500);
  assert(!(await shown(disc)), 'After a reload Sales still has no Disc % column');
  await run("openVoucherScreen('Purchase')", 1500);
  assert(await shown(disc), 'and Purchase still has it');
  await run("openVoucherScreen('Payment')", 1500);
  assert((await ev("[...document.querySelectorAll('#v-paymode option')].find((o) => o.value === 'Cheque').disabled")) === true && (await ev("RREPayAssist.collect([]).active")) === false, 'Payment keeps Cheque off and bill-wise off');
  await run("openVoucherScreen('Journal')", 1500);
  assert(!(await shown('#section-accounting-voucher thead th:nth-child(3)')), 'Journal keeps its cost-centre setting');

  assert(!errors.length, 'No script errors during the whole test', errors.join(' | ').slice(0, 300));
  edge.kill();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
