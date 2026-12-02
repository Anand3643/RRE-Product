process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * Help & Support in a real browser (headless Microsoft Edge over the DevTools protocol; no extra packages):
 *   staff:    the "?" button opens the panel; a misspelt question gets the steps; "Open this screen" opens the real screen; the screen
 *             you are on is understood; Not helpful -> a support ticket; FAQs search; the administrator's Manage tab; the dashboard and
 *             F1 entry points; no script errors
 *   customer: the same button inside the customer portal answers portal questions, opens portal pages, and keeps staff topics out
 * Runs on a throw-away company. Skips (exit 0) when Edge is not installed.   npm run test:support-browser
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_supb_'));
process.env.RRE_DATA_DIR = tmp;
const { startServer } = require('./server');
const { initDb, run, get } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');

let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + String(d).slice(0, 300) + ')' : ''}`); failed++; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));

async function main() {
  await initDb(); await runMigrations();
  const srv = await startServer(15700 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  const api = (method, p, token, body) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve(JSON.parse(b || '{}'))); });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  const admin = createSessionToken({ id: 1, username: 'admin', role: 'Owner' });
  await api('POST', '/api/auth/setup', null, { password: 'Setup-Pw-2026!x' }); // the first-run step a person does on a new installation (the fixed test company is one)
  const signIn = async (u, pw, pw2) => { let l = (await api('POST', '/api/auth/login', null, { username: u, password: pw })).data; if (l.must_change_password) { await api('POST', '/api/auth/change-password', l.token, { current_password: pw, new_password: pw2 }); l = (await api('POST', '/api/auth/login', null, { username: u, password: pw2 })).data; } return l; };
  await api('POST', '/api/auth/users', admin, { full_name: 'Help Admin', username: 'help.admin', role: 'Owner', password: 'Help-Pw-2026!', email: 'help@example.test' });
  const la = await signIn('help.admin', 'Help-Pw-2026!', 'Help-Pw-2027!');
  await run("DELETE FROM users WHERE role = 'Customer'");
  const cust = (await api('POST', '/api/inv/customers', admin, { name: 'Help Customer', state_code: '33' })).data;
  await api('POST', '/api/inv/portal-users', admin, { party_id: cust.id, username: 'help.customer', password: 'Help-Cust-2026!' });
  const lc = await signIn('help.customer', 'Help-Cust-2026!', 'Help-Cust-2027!');

  // ---------------------------------------------------------------- the browser
  const port = 9300 + Math.floor(Math.random() * 500);
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_supb_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
  let target = null;
  for (let i = 0; i < 50 && !target; i++) { try { target = (await getJson(`http://127.0.0.1:${port}/json/list`)).find((t) => t.type === 'page'); } catch (e) { /* starting */ } if (!target) await wait(200); }
  if (!target) { edge.kill(); console.log('Edge did not start: browser test skipped.'); process.exit(0); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0; const waiting = new Map(); const errors = [];
  ws.addEventListener('message', (m) => { const j = JSON.parse(m.data); if (j.id && waiting.has(j.id)) { waiting.get(j.id)(j); waiting.delete(j.id); } if (j.method === 'Page.javascriptDialogOpening') ws.send(JSON.stringify({ id: ++id, method: 'Page.handleJavaScriptDialog', params: { accept: true } })); if (j.method === 'Runtime.exceptionThrown') errors.push(j.params.exceptionDetails.exception ? j.params.exceptionDetails.exception.description : j.params.exceptionDetails.text); });
  const cdp = (method, params = {}) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); return r.result && r.result.result ? r.result.result.value : undefined; };
  const until = async (expr, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (typeof expr === 'function' ? await expr() : await ev(expr)) return true; await wait(200); } return false; };
  await cdp('Runtime.enable'); await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  const signInBrowser = async (l, ready) => {
    await cdp('Page.navigate', { url: base + '/login.html' }); await wait(700);
    await ev(`localStorage.setItem('tally_user_session', ${JSON.stringify(JSON.stringify({ user: l.user, permissions: l.permissions, token: l.token, remember: true, login_type: l.login_type, home: l.home }))}); sessionStorage.setItem('rre_alive', '1'); true`);
    await cdp('Page.navigate', { url: base + '/index.html' });
    await until(ready, 20000); await wait(1500);
  };
  const thread = () => ev("(document.getElementById('sp-thread') || {}).innerText || ''");
  const lastBubble = () => ev("(() => { const b = [...document.querySelectorAll('#sp-thread .aic-msg:not(.me)')].pop(); return b ? b.innerText : ''; })()");
  const askUi = async (q) => { await ev(`(() => { document.getElementById('sp-q').value = ${JSON.stringify(q)}; document.getElementById('sp-form').requestSubmit(); return true; })()`); };
  const click = (sel) => ev(`(() => { const b = [...document.querySelectorAll('#sp-thread .aic-msg:not(.me)')].pop(); const x = b && b.querySelector(${JSON.stringify(sel)}); if (x) x.click(); return !!x; })()`);

  console.log('\n--- Staff: the Help & Support panel ---');
  await signInBrowser(la, "typeof openReport === 'function' && !!document.getElementById('sp-fab')");
  // with the sidebar on screen, Help & Support is its bottom item (and the floating ? is not shown); without it, the floating ?
  const rail = await ev("(() => { const r = document.getElementById('au-rail'); return !!(r && r.offsetWidth > 0 && getComputedStyle(r).display !== 'none'); })()");
  if (rail) {
    assert(await ev("(() => { const b = document.getElementById('au-help'), f = document.querySelector('#au-rail .foot'); if (!b || !f || !f.contains(b)) return false; const r = b.getBoundingClientRect(), rr = document.getElementById('au-rail').getBoundingClientRect(); return r.width > 20 && r.bottom <= innerHeight && r.top > rr.top + rr.height / 2; })()"), 'Help & Support is an item at the bottom of the sidebar');
    assert(await ev("!!document.getElementById('sp-fab').hidden"), 'and the floating ? is not shown on top of the page');
    await ev("document.getElementById('au-help').click(), true");
  } else {
    assert(await ev("(() => { const r = document.getElementById('sp-fab').getBoundingClientRect(); return r.width > 20 && r.bottom <= innerHeight; })()"), 'No sidebar here: the floating Help & Support button is on screen');
    await ev("document.getElementById('sp-fab').click(), true");
  }
  assert(await until("!document.getElementById('sp-panel').hidden && document.querySelectorAll('#sp-thread .sp-sug').length > 0"), 'It opens the panel with suggested questions');
  assert(await ev("(() => { const c = getComputedStyle(document.getElementById('sp-panel')).backgroundColor; const m = /rgba?\(([^)]+)\)/.exec(c); const a = m ? m[1].split(',').map(Number) : []; return c !== 'transparent' && (a.length === 3 || a[3] === 1); })()"), 'The panel is solid (not see-through)', await ev("getComputedStyle(document.getElementById('sp-panel')).backgroundColor"));
  assert(await until("[...document.querySelectorAll('#sp-tabs button')].some((b) => b.dataset.tab === 'manage')", 8000), 'An administrator gets the Manage tab');
  await askUi('how do i creat a ledgr');
  assert(await until(async () => /How do I create a ledger\?/.test(await lastBubble()) && /Ledger Name/.test(await lastBubble()), 15000), 'A misspelt question gets the ledger steps', (await lastBubble()).slice(0, 200));
  assert(/Where:\s*Go To \(Alt\+G\) > Create Ledger Account/.test(await lastBubble()) && /Related:/.test(await lastBubble()), 'It says where to find it, and suggests related questions');
  assert(await click('.sp-open'), 'with an "Open this screen" button');
  assert(await until("(() => { const m = document.getElementById('createLedgerModal'); return !!m && !m.classList.contains('hidden'); })()", 8000), 'which opens the real Ledger Creation screen; the panel closes', await ev("document.getElementById('sp-panel').hidden"));
  await ev("typeof closeModal === 'function' && closeModal('createLedgerModal'), true");

  await ev("openVoucherScreen('Sales'), true"); await wait(800);
  await ev("RRESupport.open('ask'), true"); await wait(600);
  await askUi('Why is this not saving?');
  assert(await until(async () => /Why is my voucher not saving\?/.test(await lastBubble()), 15000), 'On the voucher screen, "Why is this not saving?" is about the voucher', (await lastBubble()).slice(0, 200));
  assert(/Possible causes to check/.test(await lastBubble()), 'with possible causes listed separately');
  assert(await click('.sp-no'), 'Not helpful');
  assert(await until("!!document.querySelector('#sp-thread .sp-t2')", 8000), 'offers a support ticket');
  await click('.sp-t2');
  assert(await until("!!document.getElementById('sp-tform')", 5000), 'The ticket form opens (title filled in)');
  await ev("(() => { document.getElementById('sp-td').value = 'Accept does nothing on a sales voucher'; document.getElementById('sp-te').value = 'Not balanced: debits 100 vs credits 90'; document.getElementById('sp-tform').requestSubmit(); return true; })()");
  assert(await until("/Ticket #\\d+ is created/.test((document.getElementById('sp-body') || {}).innerText || '')", 10000), 'The ticket is created and shown');
  const tk = await get('SELECT * FROM support_tickets ORDER BY id DESC LIMIT 1');
  assert(tk && tk.username === 'help.admin' && /Why is this not saving/.test(tk.title) && /Assistant:/.test(tk.conversation || ''), 'It is saved with the question and the conversation summary', JSON.stringify(tk && { u: tk.username, t: tk.title }));

  await ev("(() => { [...document.querySelectorAll('#sp-tabs button')].find((b) => b.dataset.tab === 'faqs').click(); return true; })()");
  await until("!!document.getElementById('sp-fq')", 5000);
  await ev("(() => { const i = document.getElementById('sp-fq'); i.value = 'gst'; i.dispatchEvent(new Event('input')); return true; })()");
  assert(await until("/Why is GST not calculating\\?/.test((document.getElementById('sp-flist') || {}).innerText || '')", 8000), 'FAQs: searching "gst" lists the GST answers');
  await ev("(() => { [...document.querySelectorAll('#sp-tabs button')].find((b) => b.dataset.tab === 'manage').click(); return true; })()");
  assert(await until(`/#${tk.id} /.test((document.getElementById('sp-body') || {}).innerText || '')`, 8000), 'Manage: the administrator sees the ticket');
  await ev("(() => { const b = [...document.querySelectorAll('.sp-m')].find((x) => x.dataset.m === 'faqs'); b.click(); return true; })()");
  assert(await until("/Add FAQ/.test((document.getElementById('sp-body') || {}).innerText || '') && /prebuilt/.test((document.getElementById('sp-body') || {}).innerText || '')", 8000), 'Manage: the FAQs (prebuilt included), with Add FAQ');
  await ev("(() => { const i = document.getElementById('sp-ffq'); i.value = 'opening balance'; i.dispatchEvent(new Event('input')); return true; })()");
  assert(await until("/What is an opening balance\?/.test((document.getElementById('sp-mbody') || {}).innerText || '') && !/How do I create a quotation/.test((document.getElementById('sp-mbody') || {}).innerText || '')", 8000), 'Manage: searching the FAQs');
  await ev("(() => { const b = [...document.querySelectorAll('.sp-m')].find((x) => x.dataset.m === 'unanswered'); b.click(); return true; })()");
  assert(await until("/Questions without an answer/.test((document.getElementById('sp-mbody') || {}).innerText || '')", 8000), 'Manage: the unanswered questions to review');
  await ev("RRESupport.close(), true");

  await ev("toggleDashboard(), true"); await wait(800);
  assert(await until("!!document.getElementById('sp-dash')", 5000), 'The dashboard has a "Help & Support" button');
  await ev("openHelpModal(), true");
  assert(await until("!!document.getElementById('sp-f1')", 5000), 'The F1 help sheet links to the assistant');
  await ev("typeof closeModal === 'function' && closeModal('helpMenuModal'), true");
  assert(errors.length === 0, 'No script errors (staff)', errors.slice(0, 3).join(' | '));

  console.log('\n--- Customer: Help inside the customer portal ---');
  errors.length = 0;
  await signInBrowser(lc, "!!document.getElementById('pt-app') && !!document.getElementById('sp-fab')");
  assert(await ev("!!document.getElementById('pt-app')"), 'The customer is in the customer portal');
  await ev("document.getElementById('sp-fab').click(), true");
  await until("!document.getElementById('sp-panel').hidden", 5000);
  assert(!(await ev("[...document.querySelectorAll('#sp-tabs button')].some((b) => b.dataset.tab === 'manage')")), 'No Manage tab for a customer');
  await askUi('where are my invoices');
  assert(await until(async () => /Can I view my invoices\?/.test(await lastBubble()), 15000), 'Portal help: "where are my invoices"', (await lastBubble()).slice(0, 200));
  assert(await click('.sp-open'), 'with "Open this screen"');
  assert(await until("window.RREPortal && window.RREPortal._state && window.RREPortal._state.route === 'invoices'", 8000), 'which opens My Invoices in the portal');
  await ev("RRESupport.open('ask'), true"); await wait(500);
  await askUi('How do I check Profit and Loss?');
  assert(await until(async () => /Not available to you/.test(await lastBubble()) && /staff/.test(await lastBubble()), 15000), 'A staff topic is not explained to a customer', (await lastBubble()).slice(0, 200));
  assert(errors.length === 0, 'No script errors (customer)', errors.slice(0, 3).join(' | '));

  ws.close(); edge.kill();
  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
