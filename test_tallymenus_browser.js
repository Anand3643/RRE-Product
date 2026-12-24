process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * The TallyPrime-style menus, Go To and Company Features, clicked through in headless Microsoft Edge on a throw-away company.
 *   node test_tallymenus_browser.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_menus_'));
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
  const srv = await startServer(15200 + Math.floor(Math.random() * 90), '127.0.0.1');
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
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_menus_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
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

  console.log('\n--- Company menu ---');
  await top('Company');
  const co = (await rows('#rre-topmenu-drop')) || [];
  const wantCo = ['Create', 'Alter', 'Change', 'Select', 'Shut (sign out of this company)', 'Change User', 'Change Password', 'Users and Passwords', 'User Roles', 'Password Policy', 'Admin Dashboard',
    'Connect', 'Disconnect', 'Connectivity Status', 'Remote Access', 'Browser Access', 'Features', 'Security', 'TallyVault (off)', 'Online Access'];
  assert(JSON.stringify(co) === JSON.stringify(wantCo), "Company has TallyPrime's options; what RRE Tally does not have is greyed", co.join(', '));
  await ESC();
  for (const [label, test] of [['Create', "document.activeElement.id === 'co-name'"], ['Alter', "!document.getElementById('alterCompanyModal').classList.contains('hidden')"],
    ['Change', "!document.getElementById('companiesModal').classList.contains('hidden')"], ['Select', "!document.getElementById('companiesModal').classList.contains('hidden')"],
    ['Change Password', "!!document.getElementById('acct-overlay')"], ['Users and Passwords', "!!document.getElementById('um-root')"], ['User Roles', "/Standard roles/.test((document.getElementById('companyAdminModal') || {}).textContent || '')"], ['Security', "/Recent login activity/.test((document.getElementById('companyAdminModal') || {}).textContent || '')"], ['Admin Dashboard', "/User limit/.test((document.getElementById('companyAdminModal') || {}).textContent || '')"],
    ['Connectivity Status', "/Answering/.test((document.getElementById('companyAdminModal') || {}).textContent || '')"], ['Remote Access', "/answers only this computer/.test((document.getElementById('companyAdminModal') || {}).textContent || '')"], ['Browser Access', "/Address of these books/.test((document.getElementById('companyAdminModal') || {}).textContent || '')"],
    ['Password Policy', "/10 to 100 characters/.test(document.getElementById('dt-body').textContent)"], ['Features', "!document.getElementById('companyFeaturesModal').classList.contains('hidden')"]]) {
    await home(); await act("document.getElementById('acct-overlay') && document.getElementById('acct-overlay').remove()", 50);
    await top('Company'); await item('#rre-topmenu-drop', label);
    assert(await until(test, 5000), `Company > ${label} opens`, await where());
  }
  await home(); await act("document.getElementById('acct-overlay') && document.getElementById('acct-overlay').remove()", 50);

  console.log('\n--- Data menu ---');
  await top('Data'); await item('#rre-topmenu-drop', 'Backup & Restore', 300);
  const bk = await rows('#rre-topmenu-fly');
  assert(JSON.stringify(bk) === JSON.stringify(['Backup', 'Schedule Backup', 'Restore', 'Manage TallyDrive (off)', 'TallyDrive Login & Logout (off)']), 'Backup & Restore opens a side list', String(bk));
  await ESC();
  assert(!(await shown('#rre-topmenu-fly')) && await shown('#rre-topmenu-drop'), 'Esc closes the side list first');
  await press('ArrowRight', 'ArrowRight', 39);
  assert(await shown('#rre-topmenu-fly'), 'The right arrow opens it');
  await press('ArrowDown', 'ArrowDown', 40); await press('Enter', 'Enter', 13, 0, 1500);
  assert(await ev("!document.getElementById('companyBackupModal').classList.contains('hidden') && document.getElementById('cb-auto').open"), 'Down + Enter: Schedule Backup opens the automatic backup settings');
  for (const [label, focus] of [['Backup', 'cb-company'], ['Restore', 'cb-restore-file']]) {
    await home(); await top('Data'); await item('#rre-topmenu-drop', 'Backup & Restore', 300); await item('#rre-topmenu-fly', label, 1500);
    assert(await ev(`document.activeElement.id === '${focus}'`), `Backup & Restore > ${label}`, await ev('document.activeElement.id'));
  }
  await home(); await top('Data'); await item('#rre-topmenu-drop', 'Split', 300); await item('#rre-topmenu-fly', 'Verify Data', 1500);
  assert(await until("/No exceptions found|need/.test(document.getElementById('dt-body').textContent)"), 'Split > Verify Data checks the books');
  await home(); await top('Data'); await item('#rre-topmenu-drop', 'Split', 300); await item('#rre-topmenu-fly', 'Split Data (year-end closing)', 1800);
  assert(await shown('#ye-check'), 'Split > Split Data opens year-end closing');

  console.log('\n--- Help menu ---');
  await home(); await top('Help');
  const hp = await rows('#rre-topmenu-drop');
  assert(JSON.stringify(hp) === JSON.stringify(['RRE Tally Help', "What's New", 'Upgrade', 'TallyShop (off)', 'Troubleshooting', 'Settings', 'TDLs & AddOns (off)', 'Profile (off)', 'About', 'My Subscriptions (off)', 'Get Started with AI Assistant']), "Help has TallyPrime's options", String(hp));
  await ESC();
  for (const [label, sub, test] of [['RRE Tally Help', null, "!document.getElementById('helpMenuModal').classList.contains('hidden')"], ['About', null, "/version \\d/.test(document.getElementById('dt-body').textContent)"],
    ['Get Started with AI Assistant', null, "!document.getElementById('ai-copilot-drawer').classList.contains('hidden')"], ['Troubleshooting', 'Repair', "/Back up and repair/.test(document.getElementById('dt-body').textContent)"],
    ['Settings', 'Theme and appearance', "!!document.querySelector('.modal-backdrop:not(.hidden)')"], ['Settings', 'Features', "!document.getElementById('companyFeaturesModal').classList.contains('hidden')"]]) {
    await home(); await top('Help'); await item('#rre-topmenu-drop', label);
    if (sub) await item('#rre-topmenu-fly', sub);
    assert(await until(test, 5000), `Help > ${label}${sub ? ' > ' + sub : ''}`, await where());
  }
  await act("typeof toggleAiCopilot === 'function' && toggleAiCopilot(false)", 200);

  console.log('\n--- Company Features ---');
  await home(); await press('F11', 'F11', 122, 0, 900);
  assert(await shown('#companyFeaturesModal .cf-sw'), 'F11 on the Gateway opens Company Features');
  const cf = await text('#cf-body');
  assert(['Accounting', 'Inventory', 'Taxation', 'Online Access', 'Payroll', 'Others', 'Maintain Accounts', 'Enable Bill-wise entry', 'Enable Cost Centres', 'Enable Interest Calculation', 'Maintain Inventory', 'Integrate Accounts with Inventory',
    'Enable multiple Price Levels', 'Enable Batches', 'Maintain Expiry Date for Batches', 'Enable Job Order Processing', 'Enable Cost Tracking', 'Enable Job Costing', 'Use Discount column in invoices', 'Actual and Billed Quantity',
    'Enable Goods and Services Tax (GST)', 'Set/Alter Company GST Rate', '(TDS)', '(TCS)', '(VAT)', 'Enable Excise', 'Enable Service Tax', 'Browser Access', 'Tally.NET', 'Maintain Payroll', 'Payroll Statutory', 'Payment Request', 'multiple addresses', 'Mark modified vouchers'].every((x) => cf.includes(x)), "with every option of TallyPrime's screen", cf);
  await ESC();
  assert(!(await shown('#companyFeaturesModal .cf-sw')), 'Esc closes it');
  await press('F11', 'F11', 122, 0, 900); await press('F11', 'F11', 122, 0, 500);
  assert(!(await shown('#companyFeaturesModal .cf-sw')), 'F11 again closes it');
  const voucher = async (t) => { await home(); await act(`openVoucherScreen('${t}')`, 1200); };
  const flip = (k) => act(`document.querySelector('.cf-sw[data-key="${k}"]').click()`, 150);
  const features = async (keys) => { await home(); await act('window.RRECompanyFeatures.open()', 900); for (const k of keys) await flip(k); await click('#cf-save', 1500); };
  const discountCol = '#section-item-invoice thead th:nth-child(5)', costCol = '#section-accounting-voucher thead th:nth-child(3)';
  await voucher('Sales'); await act("setVoucherMode('invoice')", 800);
  assert(await shown(discountCol) && await shown('#inv-gst-panel') && await shown('#btn-mode-invoice'), 'Before: discount column, GST details and item invoice are on the Sales voucher');
  await features(['discount', 'gstpanel']);
  await voucher('Sales'); await act("setVoucherMode('invoice')", 800);
  assert(!(await shown(discountCol)) && !(await shown('#inv-gst-panel')), 'Discount column No and GST No: both are gone');
  await features(['inventory']);
  await voucher('Sales');
  assert(!(await shown('#btn-mode-invoice')) && await ev("appState.voucherMode !== 'invoice'"), 'Maintain Inventory No: the voucher is entered as ledger lines');
  await features(['inventory', 'discount', 'gstpanel', 'costcentre']);
  await voucher('Journal');
  assert(!(await shown(costCol)), 'Cost Centres No: the column is gone');
  await features(['costcentre']);
  await voucher('Journal');
  assert(await shown(costCol), 'and back again');
  const vid = (await get('SELECT MIN(id) AS id FROM vouchers')).id;
  await sql("INSERT INTO activity_log (action, entity, entity_id) VALUES ('VOUCHER_ALTER', 'voucher', ?)", [String(vid)]);
  const day = async () => { await home(); await act("openReport('daybook')", 800); await act("document.getElementById('daybook-from').value = '2000-01-01', document.getElementById('daybook-to').value = '2099-12-31', loadDaybook()", 1500); };
  await day();
  assert(await shown('#daybook-tbody tr[data-vid]'), 'The Day Book lists the voucher');
  assert(!(await shown('#daybook-tbody .db-altered')), 'Mark modified vouchers is No by default');
  await features(['mark_modified']); await day();
  assert(await shown('#daybook-tbody .db-altered'), 'Yes: the altered voucher is marked in the Day Book', await ev("JSON.stringify({ n: document.querySelectorAll('.db-altered').length, css: document.getElementById('co-features-style').textContent.slice(-200), rows: document.querySelectorAll('#daybook-tbody tr[data-vid]').length, t: (document.getElementById('daybook-tbody')||{}).textContent.trim().slice(0,200), f: [(document.getElementById('daybook-from')||{}).value, (document.getElementById('daybook-to')||{}).value], view: appState.currentView })"));
  await home(); await act('window.RRECompanyFeatures.open()', 900);
  await flip('show_all');
  assert(!(await text('#cf-body')).includes('Payroll'), 'Show all features No hides what RRE Tally does not have');
  await flip('show_all'); await flip('show_more');
  assert(!(await text('#cf-body')).includes('Excise'), 'Show more features No hides the less used ones');
  await home();

  console.log('\n--- A new company ---');
  await top('Company'); await item('#rre-topmenu-drop', 'Create');
  await type('#co-name', 'Feature Traders'); await type('[data-f=business_type]', 'Partnership'); await type('[data-f=address_line1]', 'Office 1, Main Street'); await type('[data-f=address_line2]', 'City Centre'); await type('[data-f=city]', 'Chennai'); await type('[data-f=state]', 'Tamil Nadu'); await type('[data-f=pin_code]', '600001'); await type('#co-user', 'feat.owner'); await type('#co-pass', 'Zq7-long-Pass-2026'); await type('#co-pass2', 'Zq7-long-Pass-2026');
  await click('#co-create', 500); await until("!!document.querySelector('#co-form [data-f=ok]') && document.querySelector('#co-form [data-f=review]').style.display !== 'none'"); await click('#co-form [data-f=ok]', 300);
  assert(await until("/Company created successfully/.test((document.getElementById('cf-done') || {}).textContent || '') && !document.getElementById('cf-done').classList.contains('hidden')", 40000), 'After creating a company its features are offered', await text('#co-msg'));
  assert(await text('#cf-company') === 'Feature Traders', 'for that company');
  await click('#cf-default', 200);
  dialogs.length = 0; accept = false; // stay in this company: the question to open the new one is answered No
  await flip('costcentre'); await click('#cf-save', 2500);
  assert(dialogs.some((d) => /Open "Feature Traders"/.test(d)), 'Accept leads on to the new company (its Gateway)', dialogs.join(' / '));
  accept = true;
  const mine = JSON.parse((await get("SELECT value FROM app_settings WHERE key = 'fk:company'")).value).f;
  const theirs = await require('./core/db').withCompany('100001', async () => JSON.parse((await get("SELECT value FROM app_settings WHERE key = 'fk:company'")).value).f);
  assert(theirs.costcentre === false && mine.costcentre === true, 'They are saved in the new company only', JSON.stringify({ mine, theirs }));

  console.log('\n--- Go To ---');
  await home(); await press('g', 'KeyG', 71, 1, 700);
  assert(await shown('#goto-results-list .goto-item'), 'Alt+G opens Go To');
  const list = await text('#goto-results-list');
  const common = ['Dashboard', 'Balance Sheet', 'Profit & Loss A/c', 'Cash/Bank Book', 'Day Book', 'Ledger Vouchers', 'Stock Summary', 'Trial Balance', 'Bills Receivable', 'Bills Payable', 'Master and Voucher Statistics', 'Stock Query', 'Chart of Accounts'];
  const cats = ['Final Accounts Reports', 'Receivables & Payables Reports', 'Banking Utilities', 'Ledger Reports', 'Group Reports', 'Voucher Reports', 'Registers', 'Stock Item Reports', 'Data Analysis Reports', 'Verification Reports'];
  assert(['Saved Views', 'Purchase Dashboard', 'Sales Dashboard', 'Common Reports', 'List of Reports', ...common, ...cats].every((x) => list.includes(x)), "Go To lists what TallyPrime's does", list);
  await press('Escape', 'Escape', 27);
  assert(!(await shown('#goto-results-list .goto-item')), 'Esc closes it');
  await top('Go To');
  assert(await shown('#goto-results-list .goto-item'), 'and G on the menu bar opens it');
  // every entry, one by one: the list is read with every category open
  await act("[...document.querySelectorAll('#goto-results-list .goto-item')].map((r) => r.querySelector('span').textContent).forEach((t) => { const r = [...document.querySelectorAll('#goto-results-list .goto-item')].find((x) => x.querySelector('span').textContent === t); if (/[\\u25b8]/.test(r.textContent)) r.click(); })", 400);
  const entries = await ev(`(() => { let cat = ''; return [...document.querySelectorAll('#goto-results-list .goto-item')].map((r) => { const t = r.querySelector('span').textContent; const isCat = /[\\u25b8\\u25be]/.test(r.textContent); if (isCat) cat = t; return { t, cat: r.style.paddingLeft ? cat : '', isCat }; }).filter((x) => !x.isCat); })()`);
  assert(entries && entries.length > 60, 'There are over 60 entries to open', entries && entries.length);
  const dead = [];
  for (const en of entries || []) {
    await home(); const before = await where(); const nErr = errors.length, nDlg = dialogs.length;
    await act('openGoToModal()', 150);
    if (en.cat) await act(`[...document.querySelectorAll('#goto-results-list .goto-item')].find((r) => r.querySelector('span').textContent === ${JSON.stringify(en.cat)}).click()`, 100);
    await act(`[...document.querySelectorAll('#goto-results-list .goto-item')].filter((r) => r.querySelector('span').textContent === ${JSON.stringify(en.t)} && !!r.style.paddingLeft === ${!!en.cat}).pop().click()`, 900);
    let after = await where();
    if (after === before) { await wait(1500); after = await where(); }
    const name = `${en.cat ? en.cat + ' > ' : ''}${en.t}`;
    if (after === before || errors.length > nErr || dialogs.length > nDlg) dead.push(`${name} ${errors.slice(nErr).join(' ')} ${dialogs.slice(nDlg).join(' ')}`);
    console.log(`      ${name}  ->  ${after}`);
  }
  assert(dead.length === 0, 'Every entry of Go To opens something, with no error', dead.join(' | '));
  await home(); await act('openGoToModal()', 300);
  await type('#goto-search-input', 'stock query');
  await press('Enter', 'Enter', 13, 0, 1500);
  assert(await until("!document.getElementById('gotoReportModal').classList.contains('hidden') && /Closing quantity/.test(document.getElementById('gr-body').textContent)"), 'Typing and Enter opens Stock Query');
  assert(/Test Compressor/.test(await text('#gr-body')), 'listing the stock item');
  await click('#gr-body [data-drill]', 1500);
  assert(!(await shown('#gr-close')) && /Test Compressor/.test(await ev("[...document.querySelectorAll('.modal-backdrop:not(.hidden), section[id^=view-]:not(.hidden)')].map((e) => e.textContent).join(' ')")), 'and an item opens its movements', await where());
  await home(); await act('openGoToModal()', 300);
  await type('#goto-search-input', 'create ledger');
  assert((await text('#goto-results-list')).includes('Create Ledger Account'), 'The older entries are still found by typing');
  await ESC();
  await home();
  assert(errors.length === 0, 'No script errors anywhere', errors.join(' | '));

  console.log(`\n${passed} passed, ${failed} failed`);
  ws.close(); edge.kill(); process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
