/**
 * Company administration and users, end to end in headless Microsoft Edge on throw-away data, with sign-in NOT forced by the
 * environment (as in the installed application): each company decides for itself.
 *   node test_companyusers_browser.js
 */
delete process.env.RRE_ENFORCE_AUTH;
delete process.env.RRE_LEGACY_TOKENS;
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_cousers_'));
process.env.RRE_DATA_ROOT = tmp;
delete process.env.RRE_DATA_DIR;
delete process.env.RRE_BACKUP_DIR;
for (const k of ['RRE_STT_ENDPOINT', 'RRE_STT_KEY', 'RRE_STT_PROVIDER', 'OPENAI_API_KEY']) delete process.env[k];
const { startServer } = require('./server');
const { initDb, get, run: sql } = require('./core/db');
const { runMigrations } = require('./core/migrations');

let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + String(d).slice(0, 500) + ')' : ''}`); failed++; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));

let base;
const api = (method, p, body, token) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : null;
  const r = http.request(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let json = {}; try { json = JSON.parse(b || '{}'); } catch (e) { /* not JSON */ } resolve({ status: res.statusCode, json, d: json.data, raw: b }); }); });
  r.on('error', reject); if (data) r.write(data); r.end();
});
const login = (username, password) => api('POST', '/api/auth/login', { identifier: username, password });
/** sign in, replacing a temporary password */
async function signIn(username, temp, next) {
  let r = await login(username, temp);
  if (r.d && r.d.must_change_password) r = await api('POST', '/api/auth/change-password', { current_password: temp, new_password: next }, r.d.token);
  if (!(r.d || {}).token) console.log("SIGNIN", username, r.status, r.raw.slice(0, 300));
  return (r.d || {}).token;
}

async function main() {
  await initDb(); await runMigrations();
  let srv = await startServer(15300 + Math.floor(Math.random() * 90), '127.0.0.1');
  base = `http://${srv.host}:${srv.port}`;
  await sql("UPDATE company_info SET name = 'First Books'");
  const first = (await api('GET', '/api/company-admin/summary')).d;
  assert(first && first.sign_in_required === false, 'An existing company still opens without sign-in', JSON.stringify(first));

  console.log('\n--- A new company gets its own administrator ---');
  const made = await api('POST', '/api/companies', { name: 'ABC Traders' });
  const abc = made.d || {};
  assert(made.status < 300 && abc.credentials && abc.credentials.username === 'abcadmin' && abc.credentials.generated && abc.credentials.password.length >= 12, 'ABC Traders gets abcadmin with a temporary password', made.raw);
  const xyz = (await api('POST', '/api/companies', { name: 'XYZ Stores', owner_username: 'xyzboss', owner_password: 'Xyz-Secret-2026' })).d || {};
  assert(xyz.credentials && xyz.credentials.username === 'xyzboss' && !xyz.credentials.generated, 'The creator may choose the username and password', JSON.stringify(xyz));
  assert((await api('GET', '/api/companies')).status === 200, 'Creating a company does not lock the one that is open');
  assert((await api('POST', '/api/companies/switch', { number: abc.number })).status === 200, 'The new company opens');
  assert((await api('GET', '/api/masters/ledgers')).status === 401, 'ABC Traders gives nothing without sign-in');
  assert((await api('POST', '/', null)).status === 401, 'Its Tally XML gateway gives nothing either');
  const stored = await get('SELECT password FROM users WHERE username = ?', ['abcadmin']);
  assert(stored && !stored.password.includes(abc.credentials.password), 'The password is stored hashed, not as text');

  const temp = (await login('abcadmin', abc.credentials.password)).d;
  assert(temp && temp.must_change_password, 'The temporary password must be changed at the first sign-in');
  assert((await api('GET', '/api/masters/ledgers', null, temp.token)).status === 403, 'Nothing works until it is changed');
  const admin = await signIn('abcadmin', abc.credentials.password, 'Abc-Owner-2026');
  assert((await api('GET', '/api/masters/ledgers', null, admin)).status === 200, 'Signed in, the administrator sees the books');

  console.log('\n--- Users and roles ---');
  const add = (b) => api('POST', '/api/auth/users', b, admin);
  const acc = await add({ full_name: 'Asha Accountant', username: 'asha', role: 'Accountant', password: 'Temp-Pass-2026' });
  const deo = await add({ full_name: 'Deepak Entry', username: 'deepak', role: 'Data Entry', password: 'Temp-Pass-2026' });
  const view = await add({ full_name: 'Vimal Viewer', username: 'vimal', role: 'Viewer', password: 'Temp-Pass-2026' });
  assert(acc.status < 300 && deo.status < 300 && view.status < 300, 'Users are created', acc.raw + deo.raw + view.raw);
  assert((await login('asha', 'Temp-Pass-2026')).d.must_change_password === false, 'The ID and password given by the administrator work as they are');
  const t = { a: await signIn('asha', 'Temp-Pass-2026', 'Quartz-Pass-2027'), d: await signIn('deepak', 'Temp-Pass-2026', 'Copper-Pass-2027'), v: await signIn('vimal', 'Temp-Pass-2026', 'Marble-Pass-2027') };
  assert(t.a && t.d && t.v, 'Each signs in and chooses a password', (await login('asha', 'Temp-Pass-2026')).raw + (await login('asha', 'Quartz-Pass-2027')).raw);
  const cash = await get("SELECT id FROM ledgers WHERE name = 'Cash'"), other = await get("SELECT id FROM ledgers WHERE name <> 'Cash' ORDER BY id LIMIT 1");
  const journal = () => ({ voucher_type: 'Journal', date: new Date().toISOString().slice(0, 10), narration: 't', entries: [{ ledger_id: cash.id, debit_amount: 5, credit_amount: 0 }, { ledger_id: other.id, debit_amount: 0, credit_amount: 5 }] });
  const va = await api('POST', '/api/vouchers', journal(), t.a);
  assert(va.status < 300, 'Accountant posts a voucher', va.raw);
  assert((await api('GET', '/api/reports/trial-balance', null, t.a)).status === 200, 'Accountant reads the Trial Balance');
  assert((await api('GET', '/api/auth/users', null, t.a)).status === 403, 'Accountant cannot manage users');
  assert((await api('GET', '/api/reports/trial-balance', null, t.d)).status === 403, 'Data Entry Operator cannot see financial statements');
  assert((await api('PUT', '/api/settings', { 'fk:company': '{}' }, t.d)).status === 403, 'Data Entry Operator cannot change company features');
  assert((await api('POST', '/api/vouchers', journal(), t.v)).status === 403, 'Viewer cannot post');
  assert((await api('PUT', '/api/settings', { anything: '1' }, t.v)).status === 403, 'Viewer cannot change anything');
  assert((await api('GET', '/api/masters/ledgers', null, t.v)).status === 200, 'Viewer can read');
  for (const [who, tok] of Object.entries(t)) {
    const r = await api('PUT', `/api/auth/users/${(who === 'a' ? acc : who === 'd' ? deo : view).d.id}`, { role: 'Owner' }, tok);
    assert(r.status === 403, `User ${who} cannot make themselves Company Admin`, r.raw);
  }
  await api('PUT', '/api/settings', { company_login: '0' }, admin);
  assert((await api('GET', '/api/masters/ledgers')).status === 401, 'The sign-in switch cannot be written through the settings');
  const me = (await get("SELECT id FROM users WHERE username = 'abcadmin'")).id;
  assert((await api('DELETE', `/api/auth/users/${me}`, null, admin)).status === 400, 'The administrator cannot delete their own account');
  assert((await api('PUT', `/api/auth/users/${me}`, { status: 'Inactive' }, admin)).status === 400, 'Nor deactivate it');

  const role = await api('PUT', '/api/company-admin/roles/Cashier', { canCreateVouchers: true, canManageUsers: true, voucherTypes: ['Receipt'] }, admin);
  assert(role.status === 200, 'A custom role is saved', role.raw);
  assert((await api('PUT', '/api/company-admin/roles/Cashier', { canManageUsers: true }, t.a)).status === 403, 'Only the Company Admin changes roles');
  const cz = await add({ full_name: 'Chitra Cashier', username: 'chitra', role: 'Cashier', password: 'Temp-Pass-2026' });
  const c = await signIn('chitra', 'Temp-Pass-2026', 'Silver-Pass-2027');
  assert(cz.status < 300 && c, 'A user with the custom role signs in', cz.raw);
  assert((await api('POST', '/api/vouchers', journal(), c)).status === 403, 'The custom role posts only its own voucher types');
  assert((await api('PUT', `/api/auth/users/${me}`, { password: 'Taken-Over-2026' }, c)).status === 403, 'Someone who may manage users cannot reset the administrator');
  assert((await api('DELETE', `/api/auth/users/${me}`, null, c)).status === 403, 'Nor delete them');
  assert((await api('DELETE', '/api/company-admin/roles/Cashier', null, admin)).status === 409, 'A role in use is not deleted');

  await api('PUT', '/api/company-admin/limit', { limit: 5 }, admin);
  assert((await add({ full_name: 'One Too Many', username: 'extra', role: 'Viewer', password: 'Temp-Pass-2026' })).status === 409, 'The user limit is enforced');
  await api('PUT', `/api/auth/users/${view.d.id}`, { status: 'Inactive' }, admin);
  assert((await login('vimal', 'Marble-Pass-2027')).status >= 400, 'A deactivated user cannot sign in');
  assert((await api('PUT', `/api/auth/users/${deo.d.id}`, { password: 'Reset-Pass-2026' }, admin)).status === 200 && (await login('deepak', 'Reset-Pass-2026')).d.must_change_password === false, 'A password reset by the administrator is used as given');
  const del = await api('DELETE', `/api/auth/users/${view.d.id}`, null, admin);
  assert(del.status === 200, 'A user is deleted', del.raw);
  const sum = (await api('GET', '/api/company-admin/summary', null, admin)).d;
  assert(sum && sum.name === 'ABC Traders' && sum.total === 4 && sum.admins.join() === 'abcadmin' && sum.recent.length > 0 && !sum.users.some((u) => u.username === 'xyzboss'), 'The dashboard shows this company only', JSON.stringify(sum));

  console.log('\n--- Keeping companies apart ---');
  const backups = (await api('GET', '/api/backup/company', null, admin)).d;
  assert(backups && backups.companies.length === 1 && backups.companies[0].name === 'ABC Traders' && backups.backups.every((b) => b.company_number === abc.number), 'Backup & Restore lists this company only', JSON.stringify(backups.backups.map((b) => [b.company_name, b.company_number])));
  assert((await api('POST', '/api/backup/company/create', { company: xyz.number }, admin)).status === 403, "Another company cannot be backed up from here");
  assert((await api('PUT', `/api/companies/${xyz.number}/features`, { features: {} }, admin)).status === 403, "Nor its features changed");
  assert((await api('POST', '/api/companies/switch', { number: xyz.number }, t.a)).status === 403, 'An employee cannot switch companies');
  assert((await api('POST', '/api/companies/switch', { number: xyz.number }, admin)).status === 200, 'The administrator can open another company...');
  assert((await api('GET', '/api/masters/ledgers', null, admin)).status === 401, '...which does not accept the first company\'s session');
  assert((await login('abcadmin', 'Abc-Owner-2026')).status >= 400, 'ABC\'s administrator does not exist in XYZ');
  assert((await login('xyzboss', 'Xyz-Secret-2026')).status === 200, 'XYZ has its own administrator');

  console.log('\n--- After a restart ---');
  await api('POST', '/api/company-admin/open', { number: abc.number });
  await require('./core/identity').preload();
  assert((await api('GET', '/api/masters/ledgers')).status === 401, 'ABC still asks for sign-in');
  const again = (await login('asha', 'Temp-Pass-2026')).d;
  assert(again && (await api('GET', '/api/masters/ledgers', null, again.token)).status === 200, 'Users and passwords are kept');

  console.log('\n--- Screens ---');
  const port = 9300 + Math.floor(Math.random() * 500);
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_cousers_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
  let target = null;
  for (let i = 0; i < 50 && !target; i++) { try { target = (await getJson(`http://127.0.0.1:${port}/json/list`)).find((x) => x.type === 'page'); } catch (e) { /* starting */ } if (!target) await wait(200); }
  if (!target) { edge.kill(); throw new Error('Edge did not start'); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0; const waiting = new Map(); const errors = [];
  ws.addEventListener('message', (m) => {
    const j = JSON.parse(m.data);
    if (j.id && waiting.has(j.id)) { waiting.get(j.id)(j); waiting.delete(j.id); }
    if (j.method === 'Runtime.exceptionThrown') errors.push((j.params.exceptionDetails.exception || {}).description || j.params.exceptionDetails.text);
    if (j.method === 'Page.javascriptDialogOpening') ws.send(JSON.stringify({ id: ++id, method: 'Page.handleJavaScriptDialog', params: { accept: true } }));
  });
  const cdp = (method, params = {}) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); return r.result && r.result.result ? r.result.result.value : undefined; };
  const until = async (expr, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await wait(150); } return false; };
  const fill = (sel, v) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const click = (sel) => ev(`(document.querySelector(${JSON.stringify(sel)}).click(), true)`);
  const text = (sel) => ev(`(document.querySelector(${JSON.stringify(sel)}) || {}).textContent || ''`);
  await cdp('Runtime.enable'); await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  const loaded = "typeof appState !== 'undefined' && !!appState.ledgers && appState.ledgers.length > 0 && !!window.RRECompanyAdmin";

  await cdp('Page.navigate', { url: base + '/index.html' });
  assert(await until("location.pathname.endsWith('login.html') && !!document.getElementById('si-company')"), 'A protected company shows its sign-in page, with a way to another company', await ev('location.href'));
  const h2 = await text('#v-signin h2');
  assert(['ABC Traders', 'Sign in'].includes(h2) && (await ev("['#seg', '#v-signin [data-go=forgot]'].every((q) => !document.querySelector(q).getClientRects().length)")), 'A plain username and password screen (no login types, no e-mail links)', h2);
  assert(await ev("!!document.getElementById('si-create').getClientRects().length"), 'with the "Create new account" link (company request / customer login)');
  await fill('#si-id', 'abcadmin'); await fill('#si-pw', 'Abc-Owner-2026'); await click('#si-go');
  assert(await until(loaded), 'The administrator signs in on screen');
  await wait(2000);
  const menu = async (label) => { await ev("([...document.querySelectorAll('#rre-topmenu .tm-top')].find((b) => b.querySelector('span').textContent === 'Company').click(), true)"); await wait(300); await ev(`([...document.querySelectorAll('#rre-topmenu-drop .tm-item')].find((b) => b.querySelector('span').textContent === ${JSON.stringify(label)}).click(), true)`); await wait(700); };
  await menu('Change User');
  assert(/ABC Traders/.test(await text('#companyAdminModal')) && /abcadmin/.test(await text('#companyAdminModal')), 'Change User shows the company and who is signed in', await text('#companyAdminModal'));
  await click('#ca-cancel');
  await menu('Change Password');
  assert(await until("!!document.getElementById('acct-cancel')"), 'Change Password can be cancelled');
  await click('#acct-cancel');
  await ev('(window.openUserManagement(), true)');
  assert(await until("!!document.getElementById('um-new')"), 'Users and Passwords opens');
  await click('#um-new'); await wait(300);
  await fill('#f-name', 'Screen User'); await fill('#f-user', 'screenuser'); await fill('#f-temp', 'Temp-Pass-2026'); await fill('#f-temp2', 'Temp-Pass-2027'); await click('#f-save'); await wait(400);
  assert(/not the same/.test(await text('#f-err')), 'Different passwords are refused', await text('#f-err'));
  await fill('#f-temp2', 'Temp-Pass-2026'); await click('#f-save');
  assert(await until("!document.getElementById('um-dlg') && /screenuser/.test(document.getElementById('um-rows').textContent)"), 'The user is added on screen', await text('#f-err'));
  assert(/Company Admin/.test(await text('#um-rows')) && /Data Entry Operator/.test(await text('#um-rows')), 'Roles carry the names asked for');
  await ev('(window.RREUsers.close(), window.RRECompanyAdmin.dashboard(), true)');
  assert(await until("/ABC Traders/.test((document.getElementById('companyAdminModal') || {}).textContent || '')"), 'Admin Dashboard opens');
  await ev('(window.RRECompanyAdmin.roles(), true)');
  assert(await until("!!document.querySelector('#ca-form [data-f]')"), 'User Roles opens');
  await fill('#ca-name', 'Stock Clerk'); await click('#ca-form [data-f=canCreateVouchers]'); await click('#ca-form button');
  assert(await until("/Stock Clerk/.test(document.querySelector('#ca-body table:nth-of-type(2)').textContent)"), 'A role is added on screen');

  // turn sign-in on for the company that had none
  await ev('(window.RRECompanyAdmin.close(), true)');
  await api('POST', '/api/company-admin/open', { number: first.number });
  await ev("(localStorage.clear(), sessionStorage.clear(), true)");
  await cdp('Page.navigate', { url: base + '/index.html' });
  assert(await until(loaded + " && window.__RRE_AUTH_ENABLED === false"), 'The older company still opens directly');
  await wait(2500);
  await ev("(window.RRECompanyAdmin.withSignIn(window.openUserManagement)(), true)");
  assert(await until("!!document.getElementById('ca-name')"), 'Users and Passwords offers to turn sign-in on');
  await fill('#ca-pw', 'First-Owner-2026'); await fill('#ca-pw2', 'First-Owner-2026'); await click('#ca-go');
  assert(await until("location.pathname.endsWith('login.html') && /First Books/.test(document.querySelector('#v-signin h2').textContent)"), 'Then the company asks for sign-in', await ev('location.href'));
  assert((await api('GET', '/api/auth/config')).d.setup_required !== true, 'No unclaimed placeholder account is left');
  await fill('#si-id', 'firstadmin'); await fill('#si-pw', 'First-Owner-2026'); await click('#si-go');
  assert(await until(loaded), 'The chosen ID and password sign straight in', await ev('location.href'));
  console.log('\n--- The desktop program is closed and opened again ---');
  await cdp('Network.enable'); await cdp('Network.setUserAgentOverride', { userAgent: 'Mozilla/5.0 Chrome/140 Electron/45 Safari/537.36' });
  await ev("(sessionStorage.clear(), true)"); // what closing the program does; the stored session stays behind
  await cdp('Page.navigate', { url: base + '/index.html' });
  assert(await until("location.pathname.endsWith('login.html') && !!document.getElementById('si-pw')"), 'It asks for the password again', await ev('location.href'));
  await wait(1000);
  assert((await ev("getComputedStyle(document.getElementById('si-rem').closest('label')).visibility")) === 'hidden', 'No "Remember me" in the desktop program');
  await fill('#si-id', 'firstadmin'); await fill('#si-pw', 'First-Owner-2026'); await click('#si-go');
  assert(await until(loaded), 'Signing in opens it', await ev('location.href'));
  await cdp('Page.reload'); await wait(1500);
  assert(await until(loaded), 'Refreshing the open program does not ask again', await ev('location.href'));
  assert(errors.length === 0, 'No script errors', errors.join(' | '));
  ws.close(); edge.kill();
}

main().catch((e) => { console.error(e); failed++; }).then(() => { console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); });
