process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * Every shortcut of public/ext/shortcuts.js is pressed with real key events in headless Edge, on the screen it belongs to,
 * and what it must do is checked. A shortcut added to the list without a check here fails this test.
 *   node test_shortcuts_browser.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_keys_'));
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
  const srv = await startServer(15500 + Math.floor(Math.random() * 90), '127.0.0.1');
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
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_keys_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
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


  const MOD = { Alt: 1, Ctrl: 2, Shift: 8 };
  const hit = async (combo, ms = 800) => {
    const parts = combo.split('+'); const k = parts.pop(); const mods = parts.reduce((n, p) => n | MOD[p], 0);
    const f = /^F(\d+)$/.exec(k);
    const key = f ? k : (mods & 8 ? k.toUpperCase() : k.toLowerCase()), code = f ? k : 'Key' + k.toUpperCase(), vk = f ? 111 + Number(f[1]) : k.toUpperCase().charCodeAt(0);
    await press(key, code, vk, mods, ms);
  };
  // what is on the screen now: view, voucher type, and every window, drawer or panel that is open
  const STATE = `(() => { const vis = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    const open = [...document.querySelectorAll('.modal-backdrop:not(.hidden), #calculator-drawer:not(.hidden), #ai-copilot-drawer:not(.hidden), #um-root, #sp-panel:not([hidden]), #vx-panel:not(.hidden), #daybookDialog:not(.hidden), #db-dialog')].filter(vis).map((e) => e.id);
    return appState.currentView + ' ' + (appState.currentView === 'view-voucher' ? appState.currentVoucherType : '') + ' [' + open.join(' ') + ']'; })()`;
  // [scope key]: what must be true afterwards, as a pattern of the state above
  const open = (id) => new RegExp('\\[[^\\]]*' + id), view = (v) => new RegExp('^view-' + v + ' '), voucher = (t) => new RegExp('^view-voucher ' + t + ' ');
  const EXPECT = {
    'anywhere F1': open('helpMenuModal'), 'anywhere Shift+F1': open('sp-panel'), 'anywhere F2': open('changeDateModal'), 'anywhere Alt+F2': open('changeDateModal'), 'anywhere F3': open('alterCompanyModal'),
    'anywhere F4': voucher('Contra'), 'anywhere F5': voucher('Payment'), 'anywhere F6': voucher('Receipt'), 'anywhere F7': voucher('Journal'), 'anywhere F8': voucher('Sales'), 'anywhere F9': voucher('Purchase'), 'anywhere F10': open('otherVouchersModal'),
    'anywhere F11': open('companyFeaturesModal'), 'anywhere F12': open('(fk-panel|f12ConfigModal)'), 'anywhere Alt+F5': voucher('Debit Note'), 'anywhere Alt+F6': voucher('Credit Note'), 'anywhere Alt+F7': /./,
    'anywhere Ctrl+K': open('(rreUsModal|omniSearchModal)'), 'anywhere Ctrl+N': open('calculator-drawer'), 'anywhere Alt+A': open('ai-copilot-drawer'), 'anywhere Alt+W': view('ai-workspace'), 'anywhere Alt+G': open('goToModal'), 'anywhere Alt+D': view('dashboard'),
    'anywhere Alt+C': open('createLedgerModal'), 'anywhere Alt+K': /\[\]/, 'anywhere Alt+O': /\[\]/, 'anywhere Alt+E': /\[\]/, 'anywhere Alt+M': /\[\]/, 'anywhere Alt+P': /\[\]/, 'anywhere Alt+T': open('themeSelectorModal'), 'anywhere Alt+Y': /\[\]/, 'anywhere Alt+Z': /\[\]/, 'anywhere Shift+Alt+V': open('vx-panel'),
    'gateway W': view('ai-workspace'), 'gateway O': open('ai-copilot-drawer'), 'gateway I': open('aiDocParserModal'), 'gateway C': open('masterCreateModal'), 'gateway A': open('masterAlterModal'), 'gateway H': view('chart-accounts'), 'gateway V': voucher('Sales'),
    'gateway K': view('daybook'), 'gateway N': open('bankingUtilitiesModal'), 'gateway B': view('balance-sheet'), 'gateway P': view('profit-loss'), 'gateway S': view('stock-summary'), 'gateway R': view('ratio-analysis'), 'gateway D': view('display-more'),
    'display-more T': view('trial-balance'), 'display-more D': view('daybook'), 'display-more C': view('bank-recon'), 'display-more A': /./, 'display-more S': view('outstandings'), 'display-more I': view('stock-summary'), 'display-more O': view('gst'),
    'display-more R': view('ratio-analysis'), 'display-more B': view('bank-recon'), 'display-more Q': view('gateway')
  };
  // checks that look at more than which window opened
  const EXTRA = {
    'anywhere Alt+K': "(document.querySelector('#rre-topmenu .tm-top.on span') || {}).textContent === 'Company'", 'anywhere Alt+Z': "(document.querySelector('#rre-topmenu .tm-top.on span') || {}).textContent === 'Exchange'", 'anywhere Alt+O': "(document.querySelector('#rre-topmenu .tm-top.on span') || {}).textContent === 'Import'", 'anywhere Alt+E': "(document.querySelector('#rre-topmenu .tm-top.on span') || {}).textContent === 'Export'", 'anywhere Alt+M': "(document.querySelector('#rre-topmenu .tm-top.on span') || {}).textContent === 'Share'", 'anywhere Alt+P': "(document.querySelector('#rre-topmenu .tm-top.on span') || {}).textContent === 'Print'",
    'anywhere Alt+F7': '!!(window.RREInventory && window.RREInventory.isOpen())',
    'anywhere Alt+Y': "!!document.querySelector('#rre-topmenu-drop') && document.querySelector('#rre-topmenu-drop').getClientRects().length > 0",
    'display-more A': "/Account Books/i.test(document.body.innerText) && !!document.querySelector('[role=tree]')"
  };
  const clear = async () => { await home(); await act("document.querySelectorAll('#calculator-drawer, #ai-copilot-drawer').forEach((e) => e.classList.add('hidden')), document.getElementById('sp-panel') && (document.getElementById('sp-panel').hidden = true), document.getElementById('vx-panel') && document.getElementById('vx-panel').classList.add('hidden'), document.getElementById('um-root') && document.getElementById('um-root').remove(), document.activeElement && document.activeElement.blur()", 150); if (await ev("!document.getElementById('rre-topmenu-drop') || document.getElementById('rre-topmenu-drop').getClientRects().length === 0") !== true) await ESC(); };
  const list = JSON.parse(await ev("JSON.stringify(window.RREShortcuts.list)"));
  assert(JSON.parse(await ev("JSON.stringify(window.RREShortcuts.conflicts())")).length === 0, 'No key is claimed twice on one screen');
  const START = { anywhere: null, gateway: null, 'display-more': 'showDisplayMoreMenu()' };
  console.log('\n--- anywhere, Gateway, Display More ---');
  for (const s of list.filter((x) => x.scope in START)) {
    const id = `${s.scope} ${s.keys}`, want = EXPECT[id];
    if (!want) { assert(false, `${id} (${s.does}) has a check`); continue; }
    await clear(); if (START[s.scope]) await act(START[s.scope], 400);
    errors.length = 0;
    await hit(s.keys, 1000);
    const got = await ev(STATE);
    assert(want.test(got) && (!EXTRA[id] || await ev(EXTRA[id])) && !errors.length, `${id}: ${s.does}`, got + ' ' + errors.join(' | '));
  }

  console.log('\n--- A toggle after leaving by another way ---');
  for (const [k, pat, name] of [['Alt+W', view('ai-workspace'), 'AI Workspace'], ['Alt+A', open('ai-copilot-drawer'), 'Ask AI']]) {
    await clear(); await hit(k); await clear(); await hit(k);
    assert(pat.test(await ev(STATE)), `${k} opens ${name} again at the first press`, await ev(STATE));
  }

  console.log('\n--- Voucher ---');
  await clear(); await act("openVoucherScreen('Payment')", 1200);
  await act("document.querySelector('#view-voucher .entry-ledger, #v-party-ledger').focus()", 200);
  await hit('Alt+C'); assert(/createLedgerModal/.test(await ev(STATE)), 'voucher Alt+C opens the ledger form over the voucher', await ev(STATE));
  await ESC(); assert(/^view-voucher Payment \[\]/.test(await ev(STATE)), 'and Esc goes back one level, to the voucher', await ev(STATE));
  for (const k of ['Ctrl+A', 'Alt+S']) {
    await clear(); await act("openVoucherScreen('Journal')", 1200);
    const n0 = (await get('SELECT COUNT(*) AS n FROM vouchers')).n;
    await act(`(() => { document.querySelectorAll('#voucher-entries-tbody tr').forEach((tr, i) => { const s = tr.querySelector('.entry-ledger'); s.selectedIndex = i + 1; s.dispatchEvent(new Event('change', { bubbles: true })); const t = tr.querySelector('.entry-type'); if (t) { t.value = i ? 'Cr' : 'Dr'; t.dispatchEvent(new Event('change', { bubbles: true })); } const inputs = [...tr.querySelectorAll('input[type=number]')].filter((x) => !x.disabled && !x.readOnly); const x = inputs.length > 1 ? inputs[i ? 1 : 0] : inputs[0]; x.value = 25; x.dispatchEvent(new Event('input', { bubbles: true })); }); document.activeElement.blur(); })()`, 300);
    dialogs.length = 0; accept = true;
    await hit(k, 1800);
    const n1 = (await get('SELECT COUNT(*) AS n FROM vouchers')).n;
    assert(n1 === n0 + 1, `voucher ${k} saves the voucher once`, `${n0} -> ${n1}; ${dialogs.join(' / ')}`);
  }

  console.log('\n--- Day Book ---');
  const dbDone = list.filter((x) => x.scope === 'daybook').map((x) => x.keys);
  assert(dbDone.length === (await ev("[...document.querySelectorAll('#db-panel [data-db]:not(:disabled), #db-top [data-db], #db-bottom [data-db]')].map((b) => b.dataset.db).filter((k, i, a) => a.indexOf(k) === i && k !== 'F12').length")), 'The list has every key the Day Book shows (each is pressed by test_daybook_panel_browser.js)');
  assert(errors.length === 0, 'No script errors', errors.join(' | '));

  console.log(`\n${passed} passed, ${failed} failed`);
  ws.close(); edge.kill(); process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
