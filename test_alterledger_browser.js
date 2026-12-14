process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * Import Ledgers from Excel in the browser (upload by drag and drop, preview, edit / delete / select, confirm, report) and the Account Books
 * tree (lazy, keyboard, breadcrumb, back, every item opens something).
 * Skips (exit 0) when Edge is not installed.   node test_ledgerimport_browser.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_alter_'));
process.env.RRE_DATA_DIR = tmp;
for (const k of ['RRE_STT_ENDPOINT', 'RRE_STT_KEY', 'RRE_STT_PROVIDER', 'OPENAI_API_KEY']) delete process.env[k];
const { startServer } = require('./server');
const { initDb, get } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const XLSX = require('xlsx');
const { gstinCheckChar } = require('./core/gstTools');
const { createSessionToken } = require('./core/security');

let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + String(d).slice(0, 300) + ')' : ''}`); failed++; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));
const num = (s) => Number(String(s || '').replace(/[^\d.-]/g, '')) || 0;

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
  await api('POST', '/api/auth/users', admin, { full_name: 'Drill Admin', username: 'drill.admin', role: 'Owner', password: 'Drill-Pw-2026!', email: 'drill@example.test' });
  let la = (await api('POST', '/api/auth/login', null, { username: 'drill.admin', password: 'Drill-Pw-2026!' })).data;
  if (la.must_change_password) { await api('POST', '/api/auth/change-password', la.token, { current_password: 'Drill-Pw-2026!', new_password: 'Drill-Pw-2027!' }); la = (await api('POST', '/api/auth/login', null, { username: 'drill.admin', password: 'Drill-Pw-2027!' })).data; }

  // ---------------------------------------------------------------- the browser
  const port = 9300 + Math.floor(Math.random() * 500);
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_alter_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
  let target = null;
  for (let i = 0; i < 50 && !target; i++) { try { target = (await getJson(`http://127.0.0.1:${port}/json/list`)).find((t) => t.type === 'page'); } catch (e) { /* starting */ } if (!target) await wait(200); }
  if (!target) { edge.kill(); console.log('Edge did not start: browser test skipped.'); process.exit(0); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0; const waiting = new Map(); const errors = [];
  ws.addEventListener('message', (m) => { const j = JSON.parse(m.data); if (j.id && waiting.has(j.id)) { waiting.get(j.id)(j); waiting.delete(j.id); } if (j.method === 'Runtime.exceptionThrown') errors.push(j.params.exceptionDetails.exception ? j.params.exceptionDetails.exception.description : j.params.exceptionDetails.text); });
  const cdp = (method, params = {}) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); return r.result && r.result.result ? r.result.result.value : undefined; };
  const until = async (expr, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await wait(150); } return false; };
  await cdp('Runtime.enable'); await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: base + '/login.html' }); await wait(700);
  await ev(`localStorage.setItem('tally_user_session', ${JSON.stringify(JSON.stringify({ user: la.user, permissions: la.permissions, token: la.token, remember: true, login_type: la.login_type, home: la.home }))}); sessionStorage.setItem('rre_alive', '1'); true`);
  await cdp('Page.navigate', { url: base + '/index.html' });
  await until("typeof openReport === 'function' && typeof rreDrill === 'function'", 20000);
  await wait(2500);

  const click = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.scrollIntoView({ block: 'center' }); el.click(); return true; })()`);
  const type = (sel, v) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const shown = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); return !!el && !el.classList.contains('hidden') && el.getClientRects().length > 0; })()`);
  await ev("window.__alerts = []; window.alert = (m) => window.__alerts.push(String(m)); true");
  const lastAlert = () => ev('window.__alerts[window.__alerts.length - 1] || ""');
  const items = async () => (await api('GET', '/api/masters/stock-items', admin)).data;
  const listed = (name) => ev(`[...document.querySelectorAll('#stock-tbody tr')].some((r) => r.textContent.includes(${JSON.stringify(name)}))`);
  const keyEv = async (k) => { await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...k }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...k }); await wait(250); };
  const esc = () => keyEv({ key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  const altS = () => keyEv({ key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 1 });
  const val = (sel) => ev(`(document.querySelector(${JSON.stringify(sel)}) || {}).value`);
  const ledgers = async () => (await api('GET', '/api/masters/ledgers', admin)).data;

  // seed: a ledger used by a voucher-less master, plus a second one to test duplicates
  const grps = (await api('GET', '/api/masters/groups', admin)).data;
  const gSD = grps.find((g) => /sundry debtors/i.test(g.name)), gSC = grps.find((g) => /sundry creditors/i.test(g.name));
  const mk = await api('POST', '/api/masters/ledgers', admin, { name: 'Alter Test Customer', group_id: gSD.id, opening_balance: 1000, opening_balance_type: 'Dr' });
  assert(mk.success, 'seed ledger created', JSON.stringify(mk));
  await api('POST', '/api/masters/ledgers', admin, { name: 'Alter Other Ledger', group_id: gSD.id });
  const before = await ledgers();
  const seed = before.find((l) => l.name === 'Alter Test Customer');

  // Gateway -> Alter -> Ledgers
  await ev("showGateway && showGateway(); true"); await wait(300);
  await ev("openMasterAlterModal(); true"); await wait(300);
  assert(await shown('#masterAlterModal'), 'Gateway → Alter opens the Master Alteration hub');
  assert(await click('#alter-ledgers-btn') && await shown('#alterLedgersModal'), 'the hub has a "Ledgers" item that opens the Alter → Ledgers list');
  await until("document.querySelectorAll('#alter-ledgers-list .alter-ledger-row').length > 3");
  const total = await ev("document.querySelectorAll('#alter-ledgers-list .alter-ledger-row').length");
  assert(total === before.length, `the list shows every company ledger (${total} of ${before.length})`);
  await type('#alter-ledgers-search', 'alter test cust'); await wait(300);
  assert(await ev("document.querySelectorAll('#alter-ledgers-list .alter-ledger-row').length") === 1, 'search narrows the list to the typed ledger');
  await type('#alter-ledgers-search', 'sundry debtors'); await wait(300);
  assert(await ev("document.querySelectorAll('#alter-ledgers-list .alter-ledger-row').length") >= 2, 'search also matches the group name');
  await type('#alter-ledgers-search', 'alter test cust'); await wait(300);

  // select -> EDIT mode
  await keyEv({ key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 }); await wait(700);
  assert(await shown('#createLedgerModal') && !(await shown('#alterLedgersModal')), 'Enter on the highlighted ledger opens the ledger form');
  assert(/Ledger Alteration/.test(await ev("document.getElementById('m-ledger-title').textContent")), 'the form is in ALTERATION (edit) mode, not a view');
  assert((await val('#m-ledger-name')) === 'Alter Test Customer' && (await val('#m-ledger-opbal')) === '1000', 'it is filled with the stored ledger (name, opening balance)');
  assert(await ev("!document.getElementById('m-ledger-name').readOnly && !document.getElementById('m-ledger-name').disabled"), 'fields are editable');

  // Esc goes one screen back (the list), unchanged
  await esc();
  assert(await shown('#alterLedgersModal') && !(await shown('#createLedgerModal')), 'Esc returns one screen, to the Alter → Ledgers list');
  assert(JSON.stringify(await ledgers()) === JSON.stringify(before), 'cancelling changed nothing');

  // edit and save with Alt+S
  await type('#alter-ledgers-search', 'alter test cust'); await wait(300);
  await click('#alter-ledgers-list .alter-ledger-row'); await wait(700);
  assert(await shown('#createLedgerModal'), 'clicking a ledger row opens it for alteration');
  const setF = (sel, v) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await setF('#m-ledger-name', 'Alter Test Customer Renamed');
  await ev(`document.getElementById('m-ledger-group').value = String(${gSC.id}); true`);
  await setF('#m-ledger-opbal', '2500.50'); await ev("document.getElementById('m-ledger-optype').value = 'Cr'; true");
  assert(!(await ev("!!document.querySelector('#m-ledger-pan, #m-ledger-creditperiod, #m-ledger-phone, #m-ledger-email, #m-ledger-country, #m-ledger-bankname, #m-ledger-bankacc, #m-ledger-ifsc')")), 'the form has no PAN, credit period, contact or bank boxes');
  // details already on a ledger (imported, or saved earlier) must survive an alteration on the shorter form
  await api('PUT', '/api/masters/ledgers/' + seed.id, admin, { pan: 'ABCDE1234F', phone: '9876543210', email: 'accounts@example.test', bank_name: 'State Bank of India', bank_account_no: '123456789012', bank_ifsc: 'SBIN0001234', credit_period: 45, address: '12 Mill Road, Coimbatore 641001' });
  await esc(); await wait(300);
  await type('#alter-ledgers-search', 'alter test cust'); await wait(300);
  await click('#alter-ledgers-list .alter-ledger-row'); await wait(700);
  await setF('#m-ledger-name', 'Alter Test Customer Renamed');
  await ev(`document.getElementById('m-ledger-group').value = String(${gSC.id}); true`);
  await setF('#m-ledger-opbal', '2500.50'); await ev("document.getElementById('m-ledger-optype').value = 'Cr'; true");
  await setF('#m-ledger-gstin', '33AAAAA0000A1Z5'); await setF('#m-ledger-desc', 'edited note');
  await altS(); await wait(900);
  assert((await lastAlert()).includes('altered'), 'Alt+S saves the ledger', await lastAlert());
  const after = (await ledgers()).find((l) => l.id === seed.id);
  assert(after && after.name === 'Alter Test Customer Renamed' && after.group_id === gSC.id && after.opening_balance === 2500.5 && after.opening_balance_type === 'Cr', 'name, group, opening balance and Dr/Cr saved to the SAME record', JSON.stringify(after));
  assert(after.address === '12 Mill Road, Coimbatore 641001' && after.gstin === '33AAAAA0000A1Z5' && after.pan === 'ABCDE1234F' && after.phone === '9876543210' && after.email === 'accounts@example.test', 'GSTIN saved; address, PAN, phone and e-mail kept');
  assert(after.bank_name === 'State Bank of India' && after.bank_account_no === '123456789012' && after.bank_ifsc === 'SBIN0001234' && after.credit_period === 45 && after.description === 'edited note', 'note saved; bank details and credit period kept');
  const now = await ledgers();
  assert(now.length === before.length && !now.some((l) => l.name === 'Alter Test Customer'), 'no duplicate ledger: same count, old name gone');
  assert(await shown('#alterLedgersModal') && !(await shown('#createLedgerModal')), 'after saving, the Alter → Ledgers list is shown again');
  await until("[...document.querySelectorAll('#alter-ledgers-list .alter-ledger-row')].some((r) => r.textContent.includes('Alter Test Customer Renamed'))");
  assert(await ev("[...document.querySelectorAll('#alter-ledgers-list .alter-ledger-row')].some((r) => r.textContent.includes('Alter Test Customer Renamed'))") && !(await ev("[...document.querySelectorAll('#alter-ledgers-list .alter-ledger-row')].some((r) => r.textContent.includes('Alter Test Customer ') && !r.textContent.includes('Renamed'))")), 'the refreshed list shows the new name');

  // reopen
  await type('#alter-ledgers-search', 'renamed'); await wait(300);
  await click('#alter-ledgers-list .alter-ledger-row'); await wait(700);
  assert((await val('#m-ledger-name')) === 'Alter Test Customer Renamed' && (await val('#m-ledger-gstin')) === '33AAAAA0000A1Z5' && (await val('#m-ledger-desc')) === 'edited note', 'reopening the ledger shows the saved values');
  assert((await val('#m-ledger-group')) === String(gSC.id) && (await val('#m-ledger-optype')) === 'Cr', 'group and Dr/Cr are shown as saved');

  // validation: duplicate name, bad email, bad group (API + UI)
  await setF('#m-ledger-name', 'Alter Other Ledger'); await altS(); await wait(700);
  assert((await lastAlert()).includes('already exists') && await shown('#createLedgerModal'), 'a duplicate name is refused and the form stays open', await lastAlert());
  await setF('#m-ledger-name', 'Alter Test Customer Renamed');
  const badMail = await api('PUT', '/api/masters/ledgers/' + seed.id, admin, { email: 'not-an-email' });
  assert(badMail.success === false && /valid e-mail/.test(badMail.error), 'an invalid e-mail is refused');
  await esc(); await wait(300);
  const bad = await api('PUT', '/api/masters/ledgers/' + seed.id, admin, { group_id: 999999 });
  assert(bad.success === false && /valid group/.test(bad.error), 'an invalid group is refused by the server', JSON.stringify(bad).slice(0, 200));
  const badPan = await api('PUT', '/api/masters/ledgers/' + seed.id, admin, { pan: '123' });
  assert(badPan.success === false && /PAN/.test(badPan.error), 'an invalid PAN is refused');
  const fixed = (await ledgers()).find((l) => /^cash$/i.test(l.name));
  if (fixed) { const r = await api('PUT', '/api/masters/ledgers/' + fixed.id, admin, { name: 'Cash Box' }); assert(r.success === false && /cannot change/.test(r.error), 'the system "Cash" ledger cannot be renamed'); }

  // permissions + audit + persistence
  const unauth = await api('PUT', '/api/masters/ledgers/' + seed.id, null, { phone: '1111111' });
  assert(unauth.success !== true, 'altering without signing in is refused', JSON.stringify(unauth));
  const log = await get("SELECT details FROM activity_log WHERE action = 'LEDGER_ALTER' AND entity_id = ? ORDER BY id DESC LIMIT 1", [String(seed.id)]);
  assert(log && /bank_ifsc/.test(log.details) && /phone/.test(log.details), 'the alteration is written to the activity log with the changed fields');
  const persisted = await get('SELECT name, phone, credit_period FROM ledgers WHERE id = ?', [seed.id]);
  assert(persisted.name === 'Alter Test Customer Renamed' && persisted.phone === '9876543210' && persisted.credit_period === 45, 'the values are in the database (survive a restart)');
  assert(!errors.length, 'no script errors', errors.join(' | '));

  console.log(`\n${passed} passed, ${failed} failed`);
  ws.close(); edge.kill();
}

main().catch((e) => { console.error(e); failed++; }).finally(() => process.exit(failed ? 1 : 0));
