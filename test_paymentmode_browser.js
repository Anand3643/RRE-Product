process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * The Payment mode choice on the Payment and Receipt screens, in a real browser (headless Microsoft Edge over the DevTools protocol):
 * both screens offer it; it picks the cash or bank ledger on the money side and changes what the reference asks for; choosing the ledger
 * by hand sets the mode; it is saved, shown on the voucher and when the voucher is altered; other voucher types do not show it.
 * Runs on a throw-away company. Skips (exit 0) when Edge is not installed.   npm run test:paymentmode-browser
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_paymodeb_'));
process.env.RRE_DATA_DIR = tmp;
for (const k of ['RRE_STT_ENDPOINT', 'RRE_STT_KEY', 'RRE_STT_PROVIDER', 'OPENAI_API_KEY']) delete process.env[k];
const { startServer } = require('./server');
const { initDb } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');

let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + String(d).slice(0, 300) + ')' : ''}`); failed++; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));

async function main() {
  await initDb(); await runMigrations();
  const srv = await startServer(14500 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  const api = (method, p, token, body) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve(JSON.parse(b || '{}'))); });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  const admin = createSessionToken({ id: 1, username: 'admin', role: 'Owner' });
  await api('POST', '/api/auth/setup', null, { password: 'Setup-Pw-2026!x' }); // the first-run step a person does on a new installation (the fixed test company is one)
  await api('POST', '/api/auth/users', admin, { full_name: 'Mode Admin', username: 'mode.admin', role: 'Owner', password: 'Mode-Pw-2026!x', email: 'mode@example.test' });
  let la = (await api('POST', '/api/auth/login', null, { username: 'mode.admin', password: 'Mode-Pw-2026!x' })).data;
  if (la.must_change_password) { await api('POST', '/api/auth/change-password', la.token, { current_password: 'Mode-Pw-2026!x', new_password: 'Mode-Pw-2027!x' }); la = (await api('POST', '/api/auth/login', null, { username: 'mode.admin', password: 'Mode-Pw-2027!x' })).data; }

  const port = 9300 + Math.floor(Math.random() * 500);
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_paymodeb_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
  let target = null;
  for (let i = 0; i < 50 && !target; i++) { try { target = (await getJson(`http://127.0.0.1:${port}/json/list`)).find((t) => t.type === 'page'); } catch (e) { /* starting */ } if (!target) await wait(200); }
  if (!target) { edge.kill(); console.log('Edge did not start: browser test skipped.'); process.exit(0); }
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
  await cdp('Runtime.enable'); await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: base + '/login.html' }); await wait(700);
  await ev(`localStorage.setItem('tally_user_session', ${JSON.stringify(JSON.stringify({ user: la.user, permissions: la.permissions, token: la.token, remember: true, login_type: la.login_type, home: la.home }))}); sessionStorage.setItem('rre_alive', '1'); true`);
  await cdp('Page.navigate', { url: base + '/index.html' });
  await until("typeof openVoucherScreen === 'function' && !!appState.ledgers && appState.ledgers.length > 0", 25000);
  await wait(2000);

  const run = async (expr, ms = 800) => { await ev(`(${expr}), true`); await wait(ms); };
  const shown = () => ev("!document.getElementById('v-paymode-wrap').classList.contains('hidden')");
  const mode = () => ev("document.getElementById('v-paymode').value");
  const refLabel = () => ev("document.getElementById('v-ref-label').textContent");
  // the ledger of the money side: Cr row of a Payment, Dr row of a Receipt (name + group)
  const money = (side) => ev(`(() => { const tr = [...document.querySelectorAll('#voucher-entries-tbody tr')].find((r) => r.querySelector('.entry-type').value === '${side}'); const l = appState.ledgers.find((x) => String(x.id) === tr.querySelector('.entry-ledger').value); return l ? l.name + '|' + l.group_name : ''; })()`);
  const pick = (v) => run(`(() => { const s = document.getElementById('v-paymode'); s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`, 300);
  const cashName = await ev("(appState.ledgers.find((l) => l.name === 'Cash') || appState.ledgers.find((l) => l.group_name === 'Cash-in-hand')).name");

  console.log('\n--- Payment screen ---');
  await run("openVoucherScreen('Payment')", 1500);
  assert(await shown(), 'The Payment screen offers a Payment mode');
  assert((await mode()) === 'Bank Transfer' && /Bank Accounts/.test(await money('Cr')), 'It starts as Bank Transfer, matching the bank ledger already chosen', `${await mode()} ${await money('Cr')}`);
  await pick('Cash');
  assert(/Cash-in-hand/.test(await money('Cr')) && (await refLabel()) === 'Reference / Bill No', 'Cash: the money ledger becomes the cash ledger', await money('Cr'));
  await pick('Cheque');
  assert(/Bank Accounts/.test(await money('Cr')) && (await refLabel()) === 'Cheque No.', 'Cheque: the bank ledger again, and the reference asks for the Cheque No.', `${await money('Cr')} ${await refLabel()}`);
  await pick('UPI');
  assert((await refLabel()) === 'UPI Transaction ID' && /Bank Accounts/.test(await money('Cr')), 'UPI: the reference asks for the UPI Transaction ID');
  await run(`(() => { const tr = [...document.querySelectorAll('#voucher-entries-tbody tr')].find((r) => r.querySelector('.entry-type').value === 'Cr'); const s = tr.querySelector('.entry-ledger'); s.value = String(appState.ledgers.find((l) => l.name === ${JSON.stringify(cashName)}).id); s.dispatchEvent(new Event('change', { bubbles: true })); })()`, 300);
  assert((await mode()) === 'Cash', 'Choosing the cash ledger by hand sets the mode to Cash', await mode());

  console.log('\n--- Saving a Payment with a mode ---');
  await pick('Cheque');
  await run(`(() => {
    const rows = [...document.querySelectorAll('#voucher-entries-tbody tr')];
    const dr = rows.find((r) => r.querySelector('.entry-type').value === 'Dr'), cr = rows.find((r) => r.querySelector('.entry-type').value === 'Cr');
    const f = (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
    f(dr.querySelector('.entry-dr'), 750); f(cr.querySelector('.entry-cr'), 750);
    document.getElementById('v-ref').value = 'CHQ-000123'; document.getElementById('v-narration').value = 'paid by cheque';
  })()`, 400);
  await ev("document.getElementById('form-voucher').requestSubmit(), true");
  await until("document.getElementById('v-ref').value === '' && appState.currentView === 'view-voucher'", 8000);
  const list = await ev("fetch(API_BASE + '/reports/daybook?limit=5').then((r) => r.json()).then((j) => JSON.stringify((j.data || []).map((v) => ({ id: v.id, t: v.voucher_type, m: v.payment_mode, r: v.reference_no }))))");
  const first = JSON.parse(list || '[]').find((v) => v.t === 'Payment');
  assert(first && first.m === 'Cheque' && first.r === 'CHQ-000123', 'The saved Payment carries mode Cheque and its cheque number', list);
  assert((await ev('appState.currentView')) === 'view-voucher' && !(await ev('appState.editingVoucher')), 'The screen stays on a clean new voucher after saving');

  console.log('\n--- The voucher and altering it ---');
  await run("openReport('daybook')", 1800);
  assert(/Cheque/.test(await ev("document.getElementById('daybook-tbody').innerText")), 'The Day Book shows the mode (Cheque) under the voucher type');
  await ev(`viewVoucherInApp(${first.id}), true`); await wait(1200);
  assert(/Payment mode:\s*Cheque/.test(await ev("document.getElementById('voucherDetailModal').innerText")), 'The voucher window shows "Payment mode: Cheque"');
  await run(`document.getElementById('voucherDetailModal').classList.add('hidden')`, 200);
  await run(`openVoucherForAlter(${first.id})`, 2000);
  assert((await shown()) && (await mode()) === 'Cheque' && (await refLabel()) === 'Cheque No.', 'Altering it opens with mode Cheque and the Cheque No. label', `${await mode()} ${await refLabel()}`);
  await run("showGateway()", 500);

  console.log('\n--- Receipt screen and the others ---');
  await run("openVoucherScreen('Receipt')", 1500);
  assert(await shown(), 'The Receipt screen offers a Payment mode too');
  assert((await mode()) === 'Bank Transfer' && /Bank Accounts/.test(await money('Dr')), 'Receipt starts as Bank Transfer on the Dr (money) side', `${await mode()} ${await money('Dr')}`);
  await pick('Cash');
  assert(/Cash-in-hand/.test(await money('Dr')), 'Cash: the Dr side becomes the cash ledger', await money('Dr'));
  await pick('Card');
  assert(/Bank Accounts/.test(await money('Dr')) && (await refLabel()) === 'Card Slip / Txn No.', 'Card: the bank ledger, and the reference asks for the card slip / transaction number');
  await run("openVoucherScreen('Sales')", 1200);
  assert(!(await shown()), 'A Sales screen does not show Payment mode');
  await run("openVoucherScreen('Journal')", 1200);
  assert(!(await shown()) && (await refLabel()) === 'Reference / Bill No', 'A Journal does not show it, and the reference label is back to normal');
  await run("openVoucherScreen('Payment')", 1200);
  assert(await shown(), 'Coming back to Payment shows it again');
  assert(errors.length === 0, 'No script errors in the page', errors.join(' | '));

  ws.close(); edge.kill();
  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
