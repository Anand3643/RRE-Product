process.env.RRE_ENFORCE_AUTH = '1';
delete process.env.RRE_LEGACY_TOKENS;
/**
 * The approval screens in a real browser (headless Microsoft Edge): the platform administration page (sign-in, request list, approve) and the
 * banner a company sees while it waits, which disappears by itself after approval (no sign-out, no restart).   node test_platform_browser.js
 * Skips when Edge is not installed.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_platform_browser_'));
process.env.RRE_DATA_ROOT = root; delete process.env.RRE_DATA_DIR; process.env.RRE_DEMO_DATA = '1';
const { startServer } = require('./server');
const db = require('./core/db');
const { runMigrations } = require('./core/migrations');
const security = require('./core/security');
const reg = require('./core/platformRegistry');
let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + String(d).slice(0, 300) + ')' : ''}`); failed++; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));

async function main() {
  await db.initDb(); await runMigrations();
  const PW = 'Admin#Test-2026a';
  await db.run('UPDATE users SET password = ?, must_change_password = 0, password_changed_at = ? WHERE username = ?', [security.hashPassword(PW), new Date().toISOString(), 'admin']);
  const srv = await startServer(14900 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  const api = (method, p, token, body) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let json = null; try { json = JSON.parse(b); } catch (e) { /* none */ } resolve({ status: res.statusCode, json }); }); });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  const loginApi = async (u, p) => (await api('POST', '/api/auth/login', null, { username: u, password: p })).json.data;
  await reg.createAdmin({ username: 'rre.root', password: 'Root#Platform-2026x' });
  const owner = await loginApi('admin', PW);
  const made = (await api('POST', '/api/companies', owner.token, { name: 'Browser Beta', owner_username: 'bb.admin', owner_password: 'Beta#Pass-2026x', country_code: 'IN', requested_users: 4 })).json.data;
  await api('POST', '/api/companies/switch', owner.token, { number: made.number });
  const la = await loginApi('bb.admin', 'Beta#Pass-2026x');

  const port = 9300 + Math.floor(Math.random() * 500);
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_platform_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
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
  const F = (s) => JSON.stringify(s);
  await cdp('Runtime.enable'); await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });

  console.log('\n--- A company waiting for approval shows a banner ---');
  await cdp('Page.navigate', { url: base + '/login.html' }); await wait(700);
  await ev(`localStorage.setItem('tally_user_session', ${F(JSON.stringify({ user: la.user, permissions: la.permissions, token: la.token, remember: true, login_type: la.login_type, home: la.home }))}); sessionStorage.setItem('rre_alive', '1'); true`);
  await cdp('Page.navigate', { url: base + '/index.html' });
  assert(await until("!!document.getElementById('co-status-banner') && /Waiting for approval/.test(document.getElementById('co-status-banner').textContent)", 25000), 'The page says the company is waiting for approval', await ev("document.body.innerText.slice(0, 200)"));

  console.log('\n--- The platform administration page ---');
  await cdp('Page.navigate', { url: base + '/platform-admin.html' }); await wait(800);
  assert(await ev("document.getElementById('login').style.display !== 'none' && document.getElementById('app').style.display === 'none'"), 'It asks for a platform administrator sign-in');
  await ev("document.getElementById('u').value = 'rre.root'; document.getElementById('p').value = 'wrong-password-1'; document.getElementById('lf').requestSubmit(); true");
  assert(await until("document.getElementById('le').textContent.length > 0", 8000), 'A wrong password shows an error');
  await ev("document.getElementById('u').value = 'rre.root'; document.getElementById('p').value = 'Root#Platform-2026x'; document.getElementById('lf').requestSubmit(); true");
  assert(await until("document.getElementById('app').style.display !== 'none' && document.querySelectorAll('#rq tr').length > 0", 10000), 'After signing in, the pending request is listed');
  const row = await ev("document.querySelector('#rq').innerText");
  assert(/Browser Beta/.test(row) && /PENDING|Pending/i.test(row) && /admin/.test(row) && /4/.test(row), 'It shows company, requester, status and user limit', row);
  assert(/Pending approval/.test(await ev("document.getElementById('stats').innerText")), 'The dashboard counts pending companies');
  await ev("document.querySelector('#rq [data-act=approve]').click(); true");
  assert(await until("document.getElementById('dlg').open", 4000), 'Approve asks to confirm (and the approved number of users)');
  await ev("document.getElementById('f-lim').value = '4'; document.getElementById('dok').click(); true");
  assert(await until("!document.querySelector('#rq [data-act=approve]')", 8000), 'The request leaves the pending list after approval');
  await ev("document.querySelector('#filters [data-f=APPROVED]').click(); true"); await wait(600);
  assert(/Browser Beta/.test(await ev("document.querySelector('#rq').innerText")) && /Approved/.test(await ev("document.querySelector('#rq').innerText")), 'It appears under Approved');
  await ev("document.querySelector('#tabs [data-t=history]').click(); true"); await wait(600);
  assert(/Approve/.test(await ev("document.querySelector('#hs').innerText")) && /rre\.root/.test(await ev("document.querySelector('#hs').innerText")), 'The history shows who approved it');

  console.log('\n--- The company follows the decision by itself ---');
  await cdp('Page.navigate', { url: base + '/index.html' }); await wait(2500);
  assert(!(await ev("!!document.getElementById('co-status-banner')")), 'After approval the banner is gone (same sign-in, nothing restarted)');
  const sus = await api('POST', '/api/platform-admin/login', null, { username: 'rre.root', password: 'Root#Platform-2026x' });
  const pat = sus.json.data.token;
  await api('POST', `/api/platform-admin/companies/${made.number}/suspend`, pat, { note: 'Subscription unpaid.' });
  assert(await until("!!document.getElementById('co-status-banner') && /suspended/i.test(document.getElementById('co-status-banner').textContent)", 30000), 'Suspending it from the platform shows a banner on the open screen without any action by the user');
  await api('POST', `/api/platform-admin/companies/${made.number}/reactivate`, pat, {});
  assert(await until("!document.getElementById('co-status-banner')", 40000), 'Reactivating clears it again by itself');

  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  ws.close(); edge.kill(); process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
