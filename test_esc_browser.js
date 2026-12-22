process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * Esc / Back in a real browser (headless Microsoft Edge over the DevTools protocol; no extra packages): every press goes back exactly
 * one level - the top window first (only that one; a window that replaced a menu brings the menu back), then the previous screen,
 * and at the Gateway nothing. A form with something typed asks before discarding; Cancel keeps it. Holding the key is one level.
 * The browser's Back does the same. Runs on a throw-away company. Skips (exit 0) when Edge is not installed.   npm run test:esc
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_esc_'));
process.env.RRE_DATA_DIR = tmp;
for (const k of ['RRE_STT_ENDPOINT', 'RRE_STT_KEY', 'RRE_STT_PROVIDER', 'OPENAI_API_KEY']) delete process.env[k];
const { startServer } = require('./server');
const { initDb, get } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');

let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + String(d).slice(0, 300) + ')' : ''}`); failed++; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));

async function main() {
  await initDb(); await runMigrations();
  const srv = await startServer(14400 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  const api = (method, p, token, body) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve(JSON.parse(b || '{}'))); });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  const admin = createSessionToken({ id: 1, username: 'admin', role: 'Owner' });
  await api('POST', '/api/auth/setup', null, { password: 'Setup-Pw-2026!x' }); // the first-run step a person does on a new installation (the fixed test company is one)
  const cust = await get("SELECT l.name FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE g.name = 'Sundry Debtors' ORDER BY l.id LIMIT 1");
  const p1 = await api('POST', '/api/voice/execute', admin, { text: `create sales invoice to ${cust.name} for 10000 plus 18% gst` });
  const s1 = await api('POST', '/api/voice/execute', admin, { confirm_token: p1.data.action.token });
  assert(s1.data && s1.data.status === 'saved', 'Set up: a sale saved', JSON.stringify(s1).slice(0, 200));
  await api('POST', '/api/auth/users', admin, { full_name: 'Esc Admin', username: 'esc.admin', role: 'Owner', password: 'Esc-Pw-2026!x', email: 'esc@example.test' });
  let la = (await api('POST', '/api/auth/login', null, { username: 'esc.admin', password: 'Esc-Pw-2026!x' })).data;
  if (la.must_change_password) { await api('POST', '/api/auth/change-password', la.token, { current_password: 'Esc-Pw-2026!x', new_password: 'Esc-Pw-2027!x' }); la = (await api('POST', '/api/auth/login', null, { username: 'esc.admin', password: 'Esc-Pw-2027!x' })).data; }

  // ---------------------------------------------------------------- the browser
  const port = 9300 + Math.floor(Math.random() * 500);
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_esc_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
  let target = null;
  for (let i = 0; i < 50 && !target; i++) { try { target = (await getJson(`http://127.0.0.1:${port}/json/list`)).find((t) => t.type === 'page'); } catch (e) { /* starting */ } if (!target) await wait(200); }
  if (!target) { edge.kill(); console.log('Edge did not start: browser test skipped.'); process.exit(0); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0; const waiting = new Map(); const errors = [];
  const dialogs = []; let answer = true; // what the next "unsaved changes" question is answered (OK / Cancel)
  ws.addEventListener('message', (m) => {
    const j = JSON.parse(m.data);
    if (j.id && waiting.has(j.id)) { waiting.get(j.id)(j); waiting.delete(j.id); }
    if (j.method === 'Runtime.exceptionThrown') errors.push(j.params.exceptionDetails.exception ? j.params.exceptionDetails.exception.description : j.params.exceptionDetails.text);
    if (j.method === 'Page.javascriptDialogOpening') { dialogs.push(j.params.message); ws.send(JSON.stringify({ id: ++id, method: 'Page.handleJavaScriptDialog', params: { accept: j.params.type === 'confirm' ? answer : true } })); }
  });
  const cdp = (method, params = {}) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); return r.result && r.result.result ? r.result.result.value : undefined; };
  const until = async (expr, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await wait(150); } return false; };
  await cdp('Runtime.enable'); await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: base + '/login.html' }); await wait(700);
  await ev(`localStorage.setItem('tally_user_session', ${JSON.stringify(JSON.stringify({ user: la.user, permissions: la.permissions, token: la.token, remember: true, login_type: la.login_type, home: la.home }))}); sessionStorage.setItem('rre_alive', '1'); true`);
  await cdp('Page.navigate', { url: base + '/index.html' });
  await until("typeof openReport === 'function' && !!window.RRENav", 20000);
  await wait(2500);

  // a real key press (trusted), like the keyboard
  const key = async (repeat = false) => {
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27, autoRepeat: repeat });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await wait(900);
  };
  const type = async (sel, text) => { await ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.scrollIntoView({ block: 'center' }); el.focus(); return true; })()`); await cdp('Input.insertText', { text }); await wait(200); };
  const view = () => ev('appState.currentView');
  const shownModal = (mid) => ev(`!!document.getElementById('${mid}') && !document.getElementById('${mid}').classList.contains('hidden')`);
  const openModals = () => ev("[...document.querySelectorAll('.modal-backdrop:not(.hidden)')].map((m) => m.id).join(',')");
  const run = async (expr, ms = 1500) => { await ev(`(${expr}), true`); await wait(ms); };
  const home = async () => { await ev("document.querySelectorAll('.modal-backdrop:not(.hidden)').forEach((m) => m.classList.add('hidden')); showGateway(); true"); await wait(800); };

  console.log('\n--- Screens: one level per press ---');
  await home();
  await run('showDisplayMoreMenu()', 600);
  await run("openReport('trial-balance')");
  await until("!!document.querySelector('#tb-tbody tr.fr-ledger button')");
  await ev("document.querySelector('#tb-tbody tr.fr-ledger td:first-child button').click(), true");
  await until("appState.currentView === 'view-ledger-vouchers' && !/Loading/.test(document.getElementById('lv-body').innerText)");
  assert((await view()) === 'view-ledger-vouchers', 'Gateway → Display More → Trial Balance → a ledger', await ev('JSON.stringify(RRENav.trail())'));
  await key(); assert((await view()) === 'view-trial-balance', '1st Esc: the ledger → Trial Balance', await view());
  await key(); assert((await view()) === 'view-display-more', '2nd Esc: Trial Balance → Display More', await view());
  await key(); assert((await view()) === 'view-gateway', '3rd Esc: Display More → Gateway', await view());
  await key(); assert((await view()) === 'view-gateway' && (await ev("!!document.getElementById('rre-exit')")), 'Esc at the Gateway asks whether to exit (Yes / No)');
  await key(); assert((await view()) === 'view-gateway' && !(await ev("!!document.getElementById('rre-exit')")) && (await ev("!!(JSON.parse(localStorage.getItem('tally_user_session') || 'null') || {}).token")), 'Esc again means No: still signed in, still at the Gateway');
  await key(); await ev("document.querySelector('#rre-exit [data-a=no]').click(), true");
  assert(!(await ev("!!document.getElementById('rre-exit')")), 'the No button closes the question');

  // a browser where sign-in is not switched on (the web copy before its password is set): Esc still asks, and Yes does not leave the page dead
  await run('showGateway()', 400);
  const wasAuth = await ev('window.__RRE_AUTH_ENABLED');
  await ev('window.__RRE_AUTH_ENABLED = false; true');
  await key();
  assert(await ev("!!document.getElementById('rre-exit') && /^Exit RRE Entries\\?$/.test(document.getElementById('rre-exit-q').textContent.trim())"), 'Web without sign-in: Esc at the Gateway asks "Exit RRE Entries?"');
  await key(); // Esc = No
  await ev('window.__RRE_AUTH_ENABLED = ' + JSON.stringify(wasAuth) + '; true');

  console.log('\n--- From the Dashboard ---');
  await run('toggleDashboard()', 1200);
  await run("openReport('daybook')");
  await run("openReport('profit-loss')");
  await key(); assert((await view()) === 'view-daybook', 'Profit & Loss → Day Book (not the Dashboard, not the Gateway)', await view());
  await key(); assert((await view()) === 'view-dashboard', 'Day Book → Dashboard', await view());
  await key(); assert((await view()) === 'view-gateway', 'Dashboard → Gateway', await view());

  console.log('\n--- Windows: only the top one closes ---');
  await home();
  await run("openModal('masterCreateModal')", 500);
  await ev("document.querySelector('#masterCreateModal button[onclick*=\"createLedgerModal\"]').click(), true"); await wait(500);
  assert((await openModals()) === 'createLedgerModal', 'Create → Ledger replaces the Create menu', await openModals());
  await key(); assert((await openModals()) === 'masterCreateModal', 'Esc on Ledger Creation goes back to the Create menu (one level)', await openModals());
  await key(); assert((await openModals()) === '' && (await view()) === 'view-gateway', 'Esc on the Create menu closes it; the screen stays', await openModals());
  await run("openModal('masterCreateModal')", 300); await run("openModal('createLedgerModal')", 300);
  assert((await openModals()).split(',').length === 2, 'Two windows open, one over the other', await openModals());
  await key(); assert((await openModals()) === 'masterCreateModal', 'Esc closes only the top window', await openModals());
  await key(); assert((await openModals()) === '', 'The next Esc closes the one below');

  console.log('\n--- Unsaved changes ---');
  await run("openModal('createLedgerModal')", 500);
  dialogs.length = 0; await key();
  assert(dialogs.length === 0 && (await openModals()) === '', 'An untouched form closes without asking');
  await run("openModal('createLedgerModal')", 500);
  await type('#m-ledger-name', 'Esc Test Ledger');
  dialogs.length = 0; answer = false; await key();
  assert(dialogs[0] === 'You have unsaved changes. Do you want to discard them?', 'Typed into a form: Esc asks first', dialogs.join(' | '));
  assert((await shownModal('createLedgerModal')) && (await ev("document.getElementById('m-ledger-name').value")) === 'Esc Test Ledger', 'Cancel keeps the form and what was typed');
  dialogs.length = 0; answer = true; await key();
  assert(dialogs.length === 1 && !(await shownModal('createLedgerModal')), 'OK discards and closes it');
  const saved = await ev("fetch(API_BASE + '/masters/ledgers').then((r) => r.json()).then((j) => (j.data || []).some((l) => l.name === 'Esc Test Ledger'))");
  assert(saved === false, 'Nothing was saved by discarding');

  await home();
  await run("openVoucherScreen('Payment')", 1500);
  await key(); assert((await view()) === 'view-gateway' && dialogs.length === 1, 'An untouched voucher goes back without asking', `${await view()} ${dialogs.length}`);
  await run("openVoucherScreen('Payment')", 1500);
  await type('#v-narration', 'Paid for stationery');
  dialogs.length = 0; answer = false; await key();
  assert(dialogs.length === 1 && (await view()) === 'view-voucher' && (await ev("document.getElementById('v-narration').value")) === 'Paid for stationery', 'Voucher with typing: Cancel stays on the voucher with the entry intact', `${dialogs.join('|')} ${await view()}`);
  answer = true; await key();
  assert((await view()) === 'view-gateway', 'OK goes back one level (to where the voucher was opened from)', await view());

  console.log('\n--- A voucher opened from a report ---');
  await run("openReport('daybook')");
  await ev("document.querySelector('#daybook-tbody tr.db-line[data-drill]').click(), true");
  await until("!!document.getElementById('voucherDetailModal') && !document.getElementById('voucherDetailModal').classList.contains('hidden') && /Voucher/.test(document.getElementById('voucherDetailModal').innerText)");
  await ev("document.querySelector('#voucherDetailModal tr[data-drill^=\"ledger:\"]').click(), true");
  await until("appState.currentView === 'view-ledger-vouchers' && !/Loading/.test(document.getElementById('lv-body').innerText)");
  assert((await view()) === 'view-ledger-vouchers' && !(await shownModal('voucherDetailModal')), 'Day Book → voucher → a ledger line opens the ledger');
  await key(); assert((await view()) === 'view-daybook' && (await shownModal('voucherDetailModal')), 'Esc: back to the voucher it was opened from (on the Day Book)', `${await view()} ${await openModals()}`);
  await key(); assert((await view()) === 'view-daybook' && !(await shownModal('voucherDetailModal')), 'Esc: the voucher closes, the Day Book stays');
  await key(); assert((await view()) === 'view-gateway', 'Esc: Day Book → Gateway');

  console.log('\n--- Group windows inside each other ---');
  await run("openReport('balance-sheet')");
  await ev("rreDrill('group:Current Liabilities'), true");
  await until("/Group: Current Liabilities/.test((document.querySelector('#ddModal #dd-head') || {}).innerText || '') && !!document.querySelector('#ddModal tfoot')");
  const sub = await ev("(() => { const e = document.querySelector('#ddModal [data-drill^=\"group:\"]'); return e ? e.getAttribute('data-drill') : null; })()");
  if (sub) {
    await ev(`document.querySelector('#ddModal [data-drill=${JSON.stringify(sub)}]').click(), true`);
    await until(`/Group: ${sub.slice(6).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/.test((document.querySelector('#ddModal #dd-head') || {}).innerText || '')`);
    await key(); await until("/Group: Current Liabilities/.test((document.querySelector('#ddModal #dd-head') || {}).innerText || '')", 4000);
    assert(/Group: Current Liabilities/.test(await ev("document.querySelector('#ddModal #dd-head').innerText")), 'Esc in a sub-group goes back to its group', sub);
  } else assert(true, '(no sub-group to open in this company)');
  await key(); assert(!(await shownModal('ddModal')) && (await view()) === 'view-balance-sheet', 'Esc closes the group window; the Balance Sheet stays');
  await key(); assert((await view()) === 'view-gateway', 'Esc: Balance Sheet → Gateway');

  console.log('\n--- Holding the key, the browser Back button ---');
  await run("openReport('trial-balance')"); await run("openReport('stock-summary')");
  await key(); await key(true); await key(true);
  assert((await view()) === 'view-trial-balance', 'Holding Esc down (key repeats) is still one level', await view());
  await run("openReport('gst')", 1200);
  await ev('history.back(), true'); await wait(1200);
  assert((await view()) === 'view-trial-balance', 'The browser Back button goes back one level too', await view());
  await key(); assert((await view()) === 'view-gateway', 'Esc: back to the Gateway');

  console.log('\n--- Quotations, import, users, inventory ---');
  await run('openQuotations()'); await run('openQuotationEditor()');
  await type('#qe-customer-name', 'Walk-in prospect');
  dialogs.length = 0; answer = true; await key();
  assert(dialogs.length === 1 && (await view()) === 'view-quotations', 'Quotation entry with typing: asks, then back to the quotation list', `${dialogs.length} ${await view()}`);
  await key(); assert((await view()) === 'view-gateway', 'Quotation list → Gateway');
  await run('openDocImport()', 1500);
  assert((await view()) === 'view-doc-import', 'PDF / Excel import opens');
  await key(); assert((await view()) === 'view-gateway', 'Esc: import → Gateway');
  if (await ev("typeof openUserManagement === 'function'")) {
    await run('openUserManagement()', 1500);
    assert(await ev("!!document.getElementById('um-root')"), 'User management opens');
    await key(); assert(await ev("!document.getElementById('um-root')") && (await view()) === 'view-gateway', 'Esc closes user management; the screen behind stays');
  }
  if (await ev('!!window.RREInventory')) {
    await run("RREInventory.open('/products')", 1500); await run("StockPilotInv.go('stock')", 1200); await run("StockPilotInv.go('warehouses')", 1200);
    await key(); assert((await ev('StockPilotInv._state.route')) === 'stock', 'Inventory: Esc goes back one page (Warehouses → Stock levels)', await ev('StockPilotInv._state.route'));
    await key(); assert((await ev('StockPilotInv._state.route')) === 'items', 'Inventory: Stock levels → Items', await ev('StockPilotInv._state.route'));
    await key(); assert((await ev("!document.getElementById('sp-app').classList.contains('open')")) && (await view()) === 'view-gateway', 'Inventory: Esc on its first page returns to RRE (the Gateway it was opened from)');
  }
  assert(errors.length === 0, 'No script errors in the page', errors.join(' | '));

  ws.close(); edge.kill();
  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
