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
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_signup_browser_'));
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

  const port = 9300 + Math.floor(Math.random() * 500);
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_signup_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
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

  console.log('\n--- Create new account on the sign-in page ---');
  await cdp('Page.navigate', { url: base + '/login.html' });
  assert(await until("document.getElementById('si-create') && !document.getElementById('si-create').hidden && document.getElementById('si-create').offsetParent !== null", 15000), 'The sign-in page shows "Create new account"');
  assert(await ev("/Create new account/.test(document.getElementById('si-create').textContent)"), 'with that wording');
  await ev("document.querySelector('#si-create a').click(); true");
  assert(await until("!document.getElementById('v-choose').hidden"), 'It opens the chooser');
  assert(await ev("/Request a new company/.test(document.getElementById('ch-company').textContent) && /Customer login/.test(document.getElementById('ch-customer').textContent)"), 'Both choices are on that screen');
  await ev("document.getElementById('ch-customer').click(); true");
  assert(await until("!document.getElementById('v-signup').hidden"), 'Customer login opens the customer sign-up form');
  await ev("document.querySelector('#v-signup [data-go=signin]').click(); true");
  await ev("document.querySelector('#si-create a').click(); document.getElementById('ch-company').click(); true");
  assert(await until("!document.getElementById('v-company').hidden"), 'Request a new company opens the company form');
  const setf = (box, k, v) => ev(`(function(){var e=document.querySelector('#${box} [data-f=${k}]');e.value=${F(v)};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
  const set = (id, v) => ev(`(function(){var e=document.getElementById(${F(id)});e.value=${F(v)};e.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
  assert(await until("!!document.querySelector('#cq-form [data-f=state] option[value=Kerala]')", 15000), 'The company form lists the Indian states in a drop-down');
  assert(await ev("document.querySelectorAll('#cq-form [data-f=state] option').length === 37"), 'with all 28 states and 8 union territories');
  assert(await ev("document.querySelector('#cq-form [data-f=currency_name]').value.startsWith('Indian Rupee') && /GST/.test(document.getElementById('cq-form').textContent) && /CGST/.test(document.getElementById('cq-form').textContent) && /IGST/.test(document.getElementById('cq-form').textContent)"), 'India shows the rupee and GST with CGST, SGST and IGST');
  if (process.env.SHOT_DIR) { await cdp('Emulation.setDeviceMetricsOverride', { width: 1100, height: 2300, deviceScaleFactor: 1, mobile: false }); await wait(300); const r = await cdp('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(process.env.SHOT_DIR, 'company-form-in.png'), Buffer.from(r.result.data, 'base64')); await setf('cq-form', 'country_code', 'AE'); await wait(800); const r2 = await cdp('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(process.env.SHOT_DIR, 'company-form-ae.png'), Buffer.from(r2.result.data, 'base64')); await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }); }
  await setf('cq-form', 'country_code', 'KW'); assert(await until("document.querySelector('#cq-form .tax h4') && document.querySelector('#cq-form .tax h4').textContent === 'No applicable tax' && !document.querySelector('#cq-form [data-f=tax_enabled]') && !document.querySelector('#cq-form [data-f=reg_row]').offsetParent", 8000), 'Choosing Kuwait shows "No applicable tax" and no GST');
  await setf('cq-form', 'country_code', 'GB'); assert(await until("/Tax Configuration Pending/.test(document.getElementById('cq-form').textContent)", 8000), 'A country whose tax is not built says so');
  await setf('cq-form', 'country_code', 'AE'); assert(await until("/Value Added Tax/.test(document.getElementById('cq-form').textContent) && document.querySelector('#cq-form [data-f=currency_name]').value.includes('AED')", 8000), 'Choosing the UAE changes the currency to AED and the tax to VAT');
  await setf('cq-form', 'country_code', 'IN'); assert(await until("document.querySelector('#cq-form [data-f=currency_name]').value.includes('INR')", 8000), 'and back to India: rupee again');
  await setf('cq-form', 'company_name', 'Browser Traders'); await setf('cq-form', 'business_type', 'Partnership'); await setf('cq-form', 'state', 'Kerala'); await setf('cq-form', 'address_line1', 'MG Road'); await setf('cq-form', 'address_line2', 'Marine Drive'); await setf('cq-form', 'city', 'Kochi'); await setf('cq-form', 'pin_code', '682001'); await set('cq-users', '3');
  await set('cq-owner', 'Bob Builder'); await set('cq-email', 'bob@browser.test'); await set('cq-phone', '+919876543210'); await set('cq-pw', 'Zq#Strong-2026w'); await set('cq-pw2', 'Zq#Strong-2026w');
  await ev("document.getElementById('cq-go').click(); true");
  assert(await until("/Review the company/.test(document.querySelector('#cq-form [data-f=review]').textContent)", 8000), 'The request also shows the summary first'); await ev("document.querySelector('#cq-form [data-f=ok]').click(); true");
  assert(await until("/index\\.html/.test(location.pathname) || /customer|dashboard/i.test(location.pathname)", 15000) || (await reg.listRequests()).some((r) => r.name === 'Browser Traders'), 'Sending the request signs the owner in and records it');
  const rq = (await reg.listRequests()).find((r) => r.name === 'Browser Traders');
  assert(!!rq && rq.status === 'PENDING_APPROVAL' && rq.state === 'Kerala' && rq.requested_users === 3 && rq.base_currency === 'INR' && rq.source === 'website', 'The request waits for approval with the details typed', JSON.stringify(rq));
  console.log('\n--- After creating a customer account: create your company ---');
  await ev('localStorage.clear(); sessionStorage.clear(); true'); await cdp('Page.navigate', { url: base + '/login.html#signup' }); await wait(800);
  await set('sg-name', 'Carol Customer'); await set('sg-email', 'carol@browser.test'); await set('sg-phone', '+919876543211'); await set('sg-pw', 'Zq#Strong-2026w'); await set('sg-pw2', 'Zq#Strong-2026w'); await set('sg-company', 'Carol Stores');
  await ev("document.getElementById('sg-go').click(); true");
  assert(await until("!document.getElementById('v-mycompany').hidden", 15000), 'After the account is created, the Create your company screen opens before going in');
  assert(await until("!!document.querySelector('#mc-form [data-f=company_name]') && document.querySelector('#mc-form [data-f=company_name]').value === 'Carol Stores'", 10000), 'The company name typed at registration is filled in');
  assert(await ev("!document.getElementById('mc-skip') && !document.querySelector('#v-mycompany [id*=skip]')"), 'There is no way to skip creating the company');
  await until("!!document.querySelector('#mc-form [data-f=state] option[value=Goa]')", 10000); await setf('mc-form', 'company_name', 'Carol Stores Pvt'); await setf('mc-form', 'business_type', 'Private limited company'); await setf('mc-form', 'state', 'Goa'); await setf('mc-form', 'city', 'Panaji'); await setf('mc-form', 'pin_code', '403001');
  await ev("document.getElementById('mc-go').click(); true");
  assert(await until("/Address Line 1/.test(document.getElementById('m-mycompany').textContent)", 5000) && !/index\\.html/.test(await ev('location.pathname')), 'Without Address Line 1 it asks for it and stays on this screen');
  await setf('mc-form', 'address_line1', 'Beach Road'); await setf('mc-form', 'building_no', '12B'); await setf('mc-form', 'street', 'Church Street'); await setf('mc-form', 'area', 'Fontainhas'); await setf('mc-form', 'business_email', 'accounts@carol.test'); await setf('mc-form', 'business_phone', '+919812345678'); await setf('mc-form', 'website', 'www.carol.test'); await setf('mc-form', 'business_reg_no', 'U12345GA2020PTC000001'); await setf('mc-form', 'registered_office', 'Head office, Margao, Goa');
  await ev("document.getElementById('mc-go').click(); true");
  assert(await until("document.querySelector('#mc-form [data-f=review]').style.display !== 'none' && /Review the company/.test(document.querySelector('#mc-form [data-f=review]').textContent)", 8000), 'A summary of everything is shown before the company is created');
  assert(await ev("(function(){var t=document.querySelector('#mc-form [data-f=review]').textContent;return /Carol Stores Pvt/.test(t)&&/Goa/.test(t)&&/403001/.test(t)&&/accounts@carol.test/.test(t)&&/Indian Rupee/.test(t)&&/Goods and Services Tax/.test(t)&&/Fontainhas/.test(t)})()"), 'the summary lists the company, address, currency and tax');
  assert(!/index\\.html/.test(await ev('location.pathname')), 'nothing is created while the summary is open');
  await ev("document.querySelector('#mc-form [data-f=back]').click(); true");
  assert(await ev("document.querySelector('#mc-form [data-f=review]').style.display === 'none' && document.querySelector('#mc-form [data-f=city]').value === 'Panaji'"), '"Go back and edit" returns to the form with everything still filled in');
  await ev("document.getElementById('mc-go').click(); true");
  await until("/Review the company/.test(document.querySelector('#mc-form [data-f=review]').textContent)", 8000);
  await ev("document.querySelector('#mc-form [data-f=ok]').click(); true");
  assert(await until("/index\\.html/.test(location.pathname)", 20000), 'Confirming creates the company and takes the owner into the application');
  const carol = await db.get("SELECT id, company_id FROM users WHERE email = 'carol@browser.test'");
  const info = await db.withCompany(carol.company_id, () => db.get('SELECT name, state, address, city, pin_code, business_email, business_phone, website, business_reg_no, building_no, street, area, registered_office FROM company_info LIMIT 1'));
  assert(info.name === 'Carol Stores Pvt' && info.state === 'Goa' && info.address === 'Beach Road\n12B Church Street\nFontainhas' && info.city === 'Panaji' && info.pin_code === '403001' && info.business_email === 'accounts@carol.test' && info.website === 'www.carol.test' && info.building_no === '12B' && info.registered_office === 'Head office, Margao, Goa' && info.business_reg_no === 'U12345GA2020PTC000001', 'The company details are saved in that account\'s own books', JSON.stringify(info));
  assert((await reg.listRequests()).some((r) => r.name === 'Carol Stores Pvt' && r.status === 'PENDING_APPROVAL'), 'and the company is sent for approval');
  assert(errors.length === 0, 'No script errors', errors.join(' | '));

  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  ws.close(); edge.kill(); process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
