process.env.RRE_ENFORCE_AUTH = '1';
/** Free trial on the real screens (Edge, headless): sign-up choice, countdown, expiry redirect, license key, admin tab. node test_trial_browser.js */
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), { spawn } = require('child_process');
const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Edge not found: skipped.'); process.exit(0); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_trialui_')); process.env.RRE_DATA_DIR = tmp; process.env.RRE_INVENTORY_SEED = '0'; process.env.RRE_BRIDGE_AUTO = '0';
const { startServer } = require('./server'); const { initDb, run } = require('./core/db'); const { runMigrations } = require('./core/migrations');
let passed = 0, failed = 0; const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d}`); failed++; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));
const PW = 'Winter#Garden-2026', CUS = 'Customer#Pass2026x';
async function main() {
  await initDb(); await runMigrations();
  for (const t of ['user_logins', 'auth_sessions', 'password_resets', 'users']) await run(`DELETE FROM ${t}`);
  await require('./core/db').hardenAccounts(true);
  const srv = await startServer(15300 + Math.floor(Math.random() * 90), '127.0.0.1'); const base = `http://${srv.host}:${srv.port}`;
  const post = (p, body, token) => new Promise((resolve, reject) => { const d = JSON.stringify(body); const r = http.request(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(d), ...(token ? { Authorization: 'Bearer ' + token } : {}) } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve(JSON.parse(b))); }); r.on('error', reject); r.write(d); r.end(); });
  const admin = (await post('/api/auth/setup', { password: PW })).data.token;
  const keyJ = await post('/api/auth/users/licenses', { count: 1, label: 'ui' }, admin); const KEY = keyJ.data.keys[0];
  const port = 9800 + Math.floor(Math.random() * 300);
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_trialui_edge_'))}`, '--no-first-run', '--window-size=1440,1000', 'about:blank'], { stdio: 'ignore' });
  let target = null; for (let i = 0; i < 50 && !target; i++) { try { target = (await getJson(`http://127.0.0.1:${port}/json/list`)).find((t) => t.type === 'page'); } catch (e) {} if (!target) await wait(300); }
  if (!target) { edge.kill(); console.log('Edge did not start.'); process.exit(0); }
  const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0; const waiting = new Map();
  ws.addEventListener('message', (m) => { const j = JSON.parse(m.data); if (j.id && waiting.has(j.id)) { waiting.get(j.id)(j); waiting.delete(j.id); } if (j.method === 'Page.javascriptDialogOpening') ws.send(JSON.stringify({ id: ++id, method: 'Page.handleJavaScriptDialog', params: { accept: true, promptText: '1' } })); });
  const cdp = (method, params = {}) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (e) => { const r = await cdp('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return r.result && r.result.result ? r.result.result.value : undefined; };
  const until = async (e, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(e)) return true; await wait(150); } return false; };
  const type = (sel, v) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const shot = async (n) => { const r = await cdp('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(__dirname, 'trial-ui-' + n + '.png'), Buffer.from(r.result.data, 'base64')); };
  await cdp('Runtime.enable'); await cdp('Page.enable'); await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  const go = async (u) => { await cdp('Page.navigate', { url: base + u }); await wait(900); };

  console.log('\n--- Sign-up screen ---');
  await go('/login.html#signup');
  assert(await until("!!document.querySelector('input[name=sg-plan][value=trial]')"), 'the sign-up form shows the trial / license-key choice');
  assert(await ev("document.querySelector('input[name=sg-plan][value=trial]').checked && document.getElementById('sg-key-w').hidden"), 'free trial is selected by default; the key field is hidden');
  await ev("document.querySelector('input[name=sg-plan][value=license]').click()");
  assert(await ev("!document.getElementById('sg-key-w').hidden"), 'choosing "Enter License Key" shows the key field');
  await ev("document.querySelector('input[name=sg-plan][value=trial]').click()");
  await type('#sg-company', 'UI Test Traders'); await type('#sg-name', 'Uma Tester'); await type('#sg-email', 'uma@example.com'); await type('#sg-phone', '+91 98765 43210'); await type('#sg-pw', CUS); await type('#sg-pw2', CUS);
  await shot('1-signup'); await ev("document.getElementById('sg-go').click()");
  assert(await until("!document.getElementById('v-mycompany').hidden", 15000), 'a new account is first asked to create its company'); await until("!!document.querySelector('#mc-form [data-f=state] option[value=Goa]')", 10000); await type('#mc-form [data-f=business_type]', 'Partnership'); await type('#mc-form [data-f=state]', 'Goa'); await type('#mc-form [data-f=address_line1]', 'Beach Road'); await type('#mc-form [data-f=address_line2]', 'Near the church'); await type('#mc-form [data-f=city]', 'Panaji'); await type('#mc-form [data-f=pin_code]', '403001'); await ev("document.getElementById('mc-go').click()"); await until("/Review the company/.test(document.querySelector('#mc-form [data-f=review]').textContent)", 8000); await ev("document.querySelector('#mc-form [data-f=ok]').click()");

  console.log('\n--- Inside the application on a trial ---');
  assert(await until("location.pathname.endsWith('index.html')", 20000), 'registering with the trial opens the application');
  assert(await until("!!document.getElementById('rre-trial-pill')", 25000), 'the countdown badge appears');
  await ev("document.body.style.setProperty('--au-rail-w','224px'); true"); await wait(600);
  assert(await ev("document.getElementById('rre-trial-pill').getBoundingClientRect().left >= 224"), 'with the side bar fully open the countdown badge sits beside it, not behind it');
  await ev("document.body.style.removeProperty('--au-rail-w'); true");
  for (const mode of ['dark', 'light']) {
    await ev(`document.documentElement.setAttribute('data-au', '${mode}'); true`); await wait(500);
    assert(await ev("(function(){var p=document.getElementById('rre-trial-pill');p.style.pointerEvents='auto';var r=p.getBoundingClientRect(),e=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return !!e&&(e===p||p.contains(e))&&r.width>60&&getComputedStyle(p).visibility==='visible'&&getComputedStyle(p).display!=='none'&&getComputedStyle(p).borderTopColor!==getComputedStyle(document.body).backgroundColor})()"), `the countdown badge is on top and visible in ${mode} mode`);
    await shot('dark-' + mode);
  }
  const pill = await ev("document.getElementById('rre-trial-pill').textContent"); assert(/Free trial · 1d 2\dh left|Free trial · 2d/.test(pill) || /left/.test(pill), 'it shows the time left: ' + pill);
  await wait(1500); await shot('2-app');

  console.log('\n--- Trial ends ---');
  const uid = JSON.parse(await ev("localStorage.getItem('tally_user_session')")).user.id;
  const trial = require('./core/trial');
  await run('UPDATE trial_accounts SET trial_expiry = ? WHERE user_id = ?', [new Date(trial.now() + 4000).toISOString(), uid]); await trial.reload(uid);
  assert(await until("location.pathname.endsWith('trial-expired.html')", 60000), 'when the server time runs out the customer is sent to the Trial Expired page');
  assert(await ev("document.body.innerText.includes('Your Free Trial Has Expired!') && document.body.innerText.includes('Contact Administrator') && document.body.innerText.includes('Enter License Key') && document.body.innerText.includes('Login Again')"), 'the page shows the message and the three buttons');
  assert(await ev("localStorage.getItem('tally_user_session') === null"), 'the customer is logged out');
  await shot('3-expired');
  await go('/index.html'); await wait(1500);
  assert(!(await ev("location.pathname")).endsWith('index.html') || await ev("document.body.innerText.length < 5"), 'opening the app again does not get in');

  console.log('\n--- Enter License Key ---');
  await go('/trial-expired.html'); await ev("document.getElementById('show-key').click()");
  await type('#k-id', 'uma@example.com'); await type('#k-pw', CUS); await type('#k-key', KEY); await shot('4-key'); await ev("document.getElementById('k-go').click()");
  assert(await until("location.pathname.endsWith('index.html')", 20000), 'a valid license key signs the customer back in');
  await wait(2500); assert(!(await ev("!!document.getElementById('rre-trial-pill')")), 'no trial countdown any more');

  console.log('\n--- Administrator screen ---');
  await ev("localStorage.clear()"); await go('/login.html');
  await ev("document.querySelector('#seg button[data-type=admin]').click()"); await type('#si-id', 'admin'); await type('#si-pw', PW); await ev("document.getElementById('si-go').click()");
  await until("location.pathname.endsWith('index.html')", 20000); await wait(3000);
  await ev("window.openUserManagement()"); await until("!!document.getElementById('um')");
  await ev("document.querySelector('#um .tabs button[data-t=trials]').click()");
  assert(await until("document.getElementById('um').innerText.includes('Extend Trial') && document.getElementById('um').innerText.includes('uma@example.com') && document.getElementById('um').innerText.includes('Paid')", 10000), 'User Management has a Trial users tab with the customer (Paid) and Extend Trial');
  await shot('5-admin');
  console.log(`\n${passed} passed, ${failed} failed`); edge.kill(); process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
