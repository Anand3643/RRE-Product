process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * No window opens by itself: not Stock Item on a company without stock items, not Backup & Restore at start-up.
 *   node test_startup_popups_browser.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_popups_'));
process.env.RRE_DATA_ROOT = tmp;
delete process.env.RRE_DATA_DIR;
delete process.env.RRE_BACKUP_DIR;
for (const k of ['RRE_STT_ENDPOINT', 'RRE_STT_KEY', 'RRE_STT_PROVIDER', 'OPENAI_API_KEY']) delete process.env[k];
const { startServer } = require('./server');
const { initDb, get, run: sql } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');

let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + String(d).slice(0, 500) + ')' : ''}`); failed++; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));

async function main() {
  await initDb(); await runMigrations();
  const srv = await startServer(15600 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  const admin = createSessionToken({ id: 1, username: 'admin', role: 'Owner' });
  const api = (method, p, body, token = admin) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let json = {}; try { json = JSON.parse(b || '{}'); } catch (e) { /* not JSON */ } resolve({ status: res.statusCode, json, raw: b }); }); });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  await api('POST', '/api/auth/setup', { password: 'Setup-Pw-2026!x' }, null);
  await api('POST', '/api/auth/users', { full_name: 'Bk Admin', username: 'bk.admin', role: 'Owner', password: 'Bk-Pw-2026!x', email: 'bk@example.test' });
  let la = (await api('POST', '/api/auth/login', { username: 'bk.admin', password: 'Bk-Pw-2026!x' }, null)).json.data;
  if (la.must_change_password) { await api('POST', '/api/auth/change-password', { current_password: 'Bk-Pw-2026!x', new_password: 'Bk-Pw-2027!x' }, la.token); la = (await api('POST', '/api/auth/login', { username: 'bk.admin', password: 'Bk-Pw-2027!x' }, null)).json.data; }
  await sql("UPDATE company_info SET name = 'UI Test Traders'");
  // one stock item and one voucher, so that the reports have something in them
  const uom = (await get('SELECT id FROM units_of_measure ORDER BY id LIMIT 1')) || { id: (await sql("INSERT INTO units_of_measure (symbol, formal_name) VALUES ('NOS', 'Numbers')")).lastID };
  const grp = (await get('SELECT id FROM stock_groups ORDER BY id LIMIT 1')) || { id: (await sql("INSERT INTO stock_groups (name) VALUES ('Primary')")).lastID };
  await sql("INSERT INTO stock_items (name, stock_group_id, uom_id, opening_qty, opening_rate, opening_val) VALUES ('Test Compressor', ?, ?, 5, 100, 500)", [grp.id, uom.id]);
  const two = [await get("SELECT id FROM ledgers WHERE name = 'Cash' LIMIT 1"), await get("SELECT id FROM ledgers WHERE name <> 'Cash' ORDER BY id LIMIT 1")];
  const posted = await api('POST', '/api/vouchers', { voucher_type: 'Journal', date: '2026-12-01', narration: 'menu test', entries: [{ ledger_id: two[0].id, debit_amount: 10, credit_amount: 0 }, { ledger_id: two[1].id, debit_amount: 0, credit_amount: 10 }] }, la.token);
  assert(posted.status < 300, 'The test company has a voucher and a stock item', posted.raw);

  const port = 9300 + Math.floor(Math.random() * 500);
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_popups_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
  let target = null;
  for (let i = 0; i < 50 && !target; i++) { try { target = (await getJson(`http://127.0.0.1:${port}/json/list`)).find((t) => t.type === 'page'); } catch (e) { /* starting */ } if (!target) await wait(200); }
  if (!target) { edge.kill(); console.log('Edge did not start: screen tests skipped.'); process.exit(0); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0; const waiting = new Map(); const dialogs = []; let accept = true; const errors = [];
  ws.addEventListener('message', (m) => {
    const j = JSON.parse(m.data);
    if (j.id && waiting.has(j.id)) { waiting.get(j.id)(j); waiting.delete(j.id); }
    if (j.method === 'Runtime.exceptionThrown') errors.push((j.params.exceptionDetails.exception || {}).description || j.params.exceptionDetails.text);
    if (j.method === 'Page.javascriptDialogOpening') { dialogs.push(j.params.message); ws.send(JSON.stringify({ id: ++id, method: 'Page.handleJavaScriptDialog', params: { accept } })); }
  });
  const cdp = (method, params = {}) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); return r.result && r.result.result ? r.result.result.value : undefined; };
  const until = async (expr, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await wait(150); } return false; };
  const act = async (expr, ms = 500) => { await ev(`(${expr}), true`); await wait(ms); };
  const click = (sel, ms = 500) => act(`document.querySelector(${JSON.stringify(sel)}).click()`, ms);
  const type = (sel, v) => act(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`, 100);
  const text = (sel) => ev(`(document.querySelector(${JSON.stringify(sel)}) || {}).textContent || ''`);
  const has = (re, sel = '#cb-msg') => until(`${re}.test((document.querySelector(${JSON.stringify(sel)}) || {}).textContent || '')`);
  const isOpen = () => ev("(() => { const m = document.getElementById('companyBackupModal'); return !!m && !m.classList.contains('hidden'); })()");
  await cdp('Runtime.enable'); await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  const load = async () => {
    await cdp('Page.navigate', { url: base + '/index.html' });
    await until("!!window.RREBackup && typeof appState !== 'undefined' && !!appState.ledgers && appState.ledgers.length > 0", 25000);
    await wait(2500);
  };
  await cdp('Page.navigate', { url: base + '/login.html' }); await wait(700);
  await ev(`localStorage.setItem('tally_user_session', ${JSON.stringify(JSON.stringify({ user: la.user, permissions: la.permissions, token: la.token, remember: true, login_type: la.login_type, home: la.home }))}); sessionStorage.setItem('rre_alive', '1'); true`);
  await load();

  const press = async (k, code, vk, modifiers = 0, ms = 500) => {
    await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers }); await wait(ms);
  };
  const ESC = () => press('Escape', 'Escape', 27);
  const home = () => act("document.getElementById('fk-cancel') && document.getElementById('fk-cancel').click(), document.getElementById('calculator-drawer') && document.getElementById('calculator-drawer').classList.add('hidden'), document.querySelectorAll('.modal-backdrop').forEach((m) => m.classList.add('hidden')), document.getElementById('um-root') && window.RREUsers.close(), window.RREInventory && window.RREInventory.close(), window.RRESupport && window.RRESupport.close(), showGateway()", 350);
  const shown = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && e.getClientRects().length > 0; })()`);
  // what is on the screen: the view, its heading and every window that is open
  const where = () => ev(`(() => { const vis = (e) => e && e.getClientRects().length > 0; const v = appState.currentView; const s = document.getElementById(v); const h = s && [...s.querySelectorAll('h1,h2,h3')].find(vis);
    const open = [...document.querySelectorAll('.modal-backdrop:not(.hidden), #um-root, #sp-view, #ai-copilot-drawer:not(.hidden), #calculator-panel:not(.hidden), [id*=calc i]:not(.hidden), #sp-panel:not([hidden])')].filter(vis).map((e) => e.id);
    return JSON.stringify({ v, h: h ? h.textContent.trim().replace(/\\s+/g, ' ') : '', open, inv: !!(window.RREInventory && window.RREInventory.isOpen && window.RREInventory.isOpen()) }); })()`);
  const top = (name) => act(`[...document.querySelectorAll('#rre-topmenu .tm-top')].find((b) => b.querySelector('span').textContent === ${JSON.stringify(name)}).click()`, 300);
  const rows = (box) => ev(`[...document.querySelectorAll('${box} .tm-item')].map((b) => b.querySelector('span').textContent + (b.disabled ? ' (off)' : ''))`);
  const item = (box, label, ms = 900) => act(`[...document.querySelectorAll('${box} .tm-item')].find((b) => b.querySelector('span').textContent === ${JSON.stringify(label)}).click()`, ms);


  // more books, so that every screen has something in it
  const lg = async (name, group) => { const g = await get('SELECT id FROM account_groups WHERE name = ?', [group]); return (await api('POST', '/api/masters/ledgers', { name, group_id: g && g.id }, la.token)).json.id; };
  const cust = await lg('Audit Customer', 'Sundry Debtors'), supp = await lg('Audit Supplier', 'Sundry Creditors'); await lg('Audit Bank', 'Bank Accounts'); await lg('Audit Rent', 'Indirect Expenses');
  const cash = (await get("SELECT id FROM ledgers WHERE name = 'Cash'")).id;
  const rent = (await get("SELECT id FROM ledgers WHERE name = 'Audit Rent'")).id;
  for (const [type, dr, cr] of [['Payment', rent, cash], ['Receipt', cash, cust], ['Journal', rent, supp]]) await api('POST', '/api/vouchers', { voucher_type: type, date: '2026-12-02', narration: 'audit ' + type, entries: [{ ledger_id: dr, debit_amount: 50, credit_amount: 0 }, { ledger_id: cr, debit_amount: 0, credit_amount: 50 }] }, la.token);
  await load();


  const open = () => ev("JSON.stringify([...document.querySelectorAll('.modal-backdrop:not(.hidden)')].filter((e) => e.getClientRects().length).map((e) => e.id))");
  await sql('DELETE FROM stock_items');
  // as after an unclean shutdown
  const cf = path.join(tmp, 'backup-catalog.json');
  const cat = fs.existsSync(cf) ? JSON.parse(fs.readFileSync(cf, 'utf8')) : {};
  cat.recovery = { at: new Date().toISOString(), last_seen: new Date().toISOString(), companies: [{ number: '100000', name: 'UI Test Traders', ok: true }] };
  fs.writeFileSync(cf, JSON.stringify(cat));
  await load(); await wait(3000);
  assert(await open() === '[]', 'Nothing pops up at start-up', await open());
  for (const t of ['Sales', 'Purchase', 'Payment', 'Receipt', 'Contra', 'Journal', 'Credit Note', 'Debit Note']) {
    await act(`openVoucherScreen('${t}')`, 900); await act('loadMasters()', 900); // a list refresh, as after any change to the books
    assert(await open() === '[]', `${t}: no window opens by itself`, await open());
  }
  for (const v of ['daybook', 'chart-accounts', 'balance-sheet', 'trial-balance', 'stock-summary', 'gst']) {
    await act(`openReport('${v}')`, 900); await act('loadMasters()', 700);
    assert(await open() === '[]', `${v}: no window opens by itself`, await open());
  }
  await act("openVoucherScreen('Sales')", 900); await act("document.querySelector('#invoice-items-tbody tr') || addInvoiceItemRow()", 500);
  const pick = "document.querySelector('#invoice-items-tbody .item-select')";
  assert(await ev(`${pick}.value === ''`) && await open() === '[]', 'An invoice line starts with no item chosen', await ev(`${pick}.value`));
  await act(`(() => { const s = ${pick}; s.value = '__new__'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`, 900);
  assert(/createStockModal/.test(await open()), 'Choosing "+ Create New Stock Item" opens the item form', await open());
  await ESC();
  await sql("INSERT INTO stock_items (name, stock_group_id, uom_id, opening_qty, opening_rate, opening_val, standard_price) VALUES ('Popup Item', ?, ?, 5, 100, 500, 120)", [grp.id, uom.id]);
  await act('loadMasters()', 900);
  assert(await ev(`${pick}.selectedOptions[0].textContent === 'Popup Item' || [...${pick}.options].some((o) => o.textContent === 'Popup Item')`) && await open() === '[]', 'A new item appears in the line without any window', await open());
  assert((await api('GET', '/api/masters/cost-centres', null, la.token)).json.data.length >= 0, 'cost centres can be read', '');
  await home(); await act("openModal('createCostCentreModal')", 500); await type('#m-cc-name', 'Audit Centre'); accept = true;
  await act("document.querySelector('#createCostCentreModal button[type=submit]').click()", 1500);
  assert(!!(await get("SELECT 1 AS x FROM cost_centres WHERE name = 'Audit Centre'")) && !/createCostCentreModal/.test(await open()), 'A cost centre is saved from its new form', await open());
  assert(errors.length === 0, 'No script errors', errors.join(' | '));

  console.log(`\n${passed} passed, ${failed} failed`);
  ws.close(); edge.kill(); process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
