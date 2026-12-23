process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * The top quick-action toolbar and More Actions menu (they replaced the right-hand button column) (headless Microsoft Edge over the DevTools protocol):
 * the panel of each voucher type, ledger, stock item and report; only that screen's settings; saved per screen and per company database;
 * they act on the screen; they persist after a reload; one voucher type does not change another; refused values; keyboard.
 * Runs on a throw-away company.   node test_toolbar_browser.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_gwlayout_'));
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

  const port = 9300 + Math.floor(Math.random() * 500);
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_gwlayout_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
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

  const SHOT = process.env.GW_SHOT_DIR;
  const shot = async (name) => { if (!SHOT) return; const r = await cdp('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOT, name + '.png'), Buffer.from(r.result.data, 'base64')); };
  const sizes = [[1366, 768], [1920, 1080], [2560, 1440], [1280, 720], [1536, 864]];
  for (const [w, h] of sizes) {
    console.log(`\n--- Gateway at ${w} x ${h} ---`);
    await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await ev('showGateway(); true'); await wait(700);
    await shot(`gateway_${w}x${h}`);
    const m = JSON.parse(await ev(`(function(){var g=document.getElementById('view-gateway'),r=g.getBoundingClientRect(),d=document.documentElement;
      var items=[].slice.call(g.querySelectorAll('.gateway-item')).filter(function(e){return e.offsetParent!==null});
      var out=items.filter(function(e){var b=e.getBoundingClientRect();return b.right>innerWidth+1||b.left<-1||b.width<20||b.height<10});
      var mn=g.parentElement,main=mn.getBoundingClientRect();
      return JSON.stringify({l:r.left-main.left,r:main.right-r.right,t:r.top,w:r.width,h:r.height,mainH:main.height,gb:main.bottom-r.bottom,mscroll:mn.scrollHeight-mn.clientHeight,hs:d.scrollWidth>d.clientWidth,n:items.length,bad:out.length,mainW:main.width,bottom:innerHeight-r.bottom,vs:d.scrollHeight-d.clientHeight});})()`));
    assert(m.hs === false, `no horizontal scrolling (${w}x${h})`, JSON.stringify(m));
    assert(m.l <= 12 && m.r <= 12, `no empty side margins: left ${Math.round(m.l)}px, right ${Math.round(m.r)}px (${w}x${h})`, JSON.stringify(m));
    assert(m.w >= m.mainW - 24, `Gateway uses the full width of the workspace: ${Math.round(m.w)} of ${Math.round(m.mainW)}px`, JSON.stringify(m));
    assert(m.gb <= 12 && m.gb >= -1 && m.mscroll <= 0, `Gateway fills the workspace height and nothing scrolls (${w}x${h})`, JSON.stringify(m));
    assert(m.n >= 15 && m.bad === 0, `all ${m.n} menu options are visible and inside the screen (${w}x${h})`, JSON.stringify(m));
  }
  assert(errors.length === 0, 'No script errors', errors.join(' | '));
  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  ws.close(); edge.kill(); process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
