/**
 * Company administration and users, end to end in headless Microsoft Edge on throw-away data, with sign-in NOT forced by the
 * environment (as in the installed application): each company decides for itself.
 *   node test_companyusers_browser.js
 */
delete process.env.RRE_ENFORCE_AUTH;
delete process.env.RRE_LEGACY_TOKENS;
process.env.RRE_DEMO_TRIAL = '1';
process.env.RRE_DEMO_TRIAL_MINUTES = '1';
process.env.RRE_DEMO_STATE = require('path').join(require('os').tmpdir(), 'rre-trial-' + process.pid + '.json');
require('fs').rmSync(process.env.RRE_DEMO_STATE, { force: true }); // process numbers get reused: never inherit an old run's clock
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rre_tx_')), 'data');
process.env.RRE_DATA_ROOT = tmp;
delete process.env.RRE_DATA_DIR;
delete process.env.RRE_BACKUP_DIR;
for (const k of ['RRE_STT_ENDPOINT', 'RRE_STT_KEY', 'RRE_STT_PROVIDER', 'OPENAI_API_KEY']) delete process.env[k];
const keys = require('crypto').generateKeyPairSync('ed25519'); // a throw-away vendor key pair for this run
process.env.RRE_LICENSE_PUBLIC_KEY = keys.publicKey.export({ type: 'spki', format: 'pem' });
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
  const srv = await startServer(15400 + Math.floor(Math.random() * 90), '127.0.0.1');
  base = `http://${srv.host}:${srv.port}`;
  const abc = (await api('POST', '/api/companies', { name: 'ABC Traders', owner_username: 'abcadmin', owner_password: 'Abc-Owner-2026' })).d;
  await api('POST', '/api/companies/switch', { number: abc.number });
  assert((await login('abcadmin', 'Abc-Owner-2026')).status === 200, 'Inside the trial the company signs in');
  await wait(65000);
  assert((await login('abcadmin', 'Abc-Owner-2026')).status === 403 && (await api('GET', '/api/company-admin/companies')).status === 403, 'After the trial nothing opens');
  const port = 9300 + Math.floor(Math.random() * 500);
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_tx_'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  let target = null;
  for (let i = 0; i < 50 && !target; i++) { try { target = (await getJson(`http://127.0.0.1:${port}/json/list`)).find((x) => x.type === 'page'); } catch (e) { /* starting */ } if (!target) await wait(200); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0; const waiting = new Map();
  ws.addEventListener('message', (m) => { const j = JSON.parse(m.data); if (j.id && waiting.has(j.id)) { waiting.get(j.id)(j); waiting.delete(j.id); } });
  const cdp = (method, params = {}) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (expression) => { const r = await cdp('Runtime.evaluate', { expression, returnByValue: true }); return r.result && r.result.result ? r.result.result.value : undefined; };
  await cdp('Page.enable'); await cdp('Page.navigate', { url: base + '/index.html' }); await wait(6000);
  const where = await ev('location.pathname');
  assert(/trial-expired/.test(where) || (await ev("!!document.getElementById('rre-trial-over')")), 'The expired screen is shown, with the way to enter a key', where);
  await wait(1500);
  assert(await ev("!!document.getElementById('k-key') && document.getElementById('k-key').getClientRects().length > 0"), 'It asks for the license key', await ev('location.href'));
  const key = require('./core/demoTrial').makeKey(keys.privateKey);
  await ev(`(document.getElementById('k-key').value = ${JSON.stringify(key)}, document.getElementById('k-go').click(), true)`);
  await wait(6000);
  assert((await ev('location.pathname')).endsWith('login.html') && (await login('abcadmin', 'Abc-Owner-2026')).status === 200, 'With a key it opens again, at the sign-in', await ev('location.href'));
  ws.close(); edge.kill();
}

main().catch((e) => { console.error(e); failed++; }).then(() => { console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); });
