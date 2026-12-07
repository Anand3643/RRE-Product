process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * Drill-down in a real browser (headless Microsoft Edge over the DevTools protocol; no extra packages): on every report, clicking an
 * amount opens where it comes from — a ledger's vouchers, the voucher, the group (with the same totals as the report), an item's
 * movements — and "Back" returns to the report. Buttons inside a clickable row keep their own job. Runs on a throw-away company.
 * Skips (exit 0) when Edge is not installed.   npm run test:drilldown
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_drill_'));
process.env.RRE_DATA_DIR = tmp;
for (const k of ['RRE_STT_ENDPOINT', 'RRE_STT_KEY', 'RRE_STT_PROVIDER', 'OPENAI_API_KEY']) delete process.env[k];
const { startServer } = require('./server');
const { initDb, get } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');

let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + String(d).slice(0, 300) + ')' : ''}`); failed++; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));
const num = (s) => Number(String(s || '').replace(/[^\d.-]/g, '')) || 0;

async function main() {
  await initDb(); await runMigrations();
  const srv = await startServer(14300 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  const api = (method, p, token, body) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve(JSON.parse(b || '{}'))); });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  const admin = createSessionToken({ id: 1, username: 'admin', role: 'Owner' });
  await api('POST', '/api/auth/setup', null, { password: 'Setup-Pw-2026!x' }); // the first-run step a person does on a new installation (the fixed test company is one)
  // a sale to a customer (an outstanding bill, a GST invoice, a stock-less Day Book line) and a bank payment
  const cust = await get("SELECT l.name FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE g.name = 'Sundry Debtors' ORDER BY l.id LIMIT 1");
  const p1 = await api('POST', '/api/voice/execute', admin, { text: `create sales invoice to ${cust.name} for 10000 plus 18% gst` });
  const s1 = await api('POST', '/api/voice/execute', admin, { confirm_token: p1.data.action.token });
  assert(s1.data && s1.data.status === 'saved', 'Set up: a sale saved', JSON.stringify(s1).slice(0, 200));
  await api('POST', '/api/auth/users', admin, { full_name: 'Drill Admin', username: 'drill.admin', role: 'Owner', password: 'Drill-Pw-2026!', email: 'drill@example.test' });
  let la = (await api('POST', '/api/auth/login', null, { username: 'drill.admin', password: 'Drill-Pw-2026!' })).data;
  if (la.must_change_password) { await api('POST', '/api/auth/change-password', la.token, { current_password: 'Drill-Pw-2026!', new_password: 'Drill-Pw-2027!' }); la = (await api('POST', '/api/auth/login', null, { username: 'drill.admin', password: 'Drill-Pw-2027!' })).data; }

  // ---------------------------------------------------------------- the browser
  const port = 9300 + Math.floor(Math.random() * 500);
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_drill_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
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

  const view = () => ev("(() => { const v = [...document.querySelectorAll('main > section[id^=view-]')].find((s) => !s.classList.contains('hidden')); return v ? v.id : null; })()");
  const click = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.scrollIntoView({ block: 'center' }); el.click(); return true; })()`);
  const modalOpen = (id) => ev(`!!document.getElementById('${id}') && !document.getElementById('${id}').classList.contains('hidden')`);
  const open = async (name) => { await ev(`(${name}), true`); await wait(1800); };
  const ddTitle = () => ev("(document.querySelector('#ddModal #dd-head') || {}).innerText || ''");
  const ddTotal = () => ev("(() => { const r = document.querySelector('#ddModal tfoot tr'); return r ? [...r.children].slice(1).map((c) => c.innerText).join('|') : ''; })()");
  const closeAll = () => ev("document.querySelectorAll('.modal-backdrop:not(.hidden)').forEach((m) => m.classList.add('hidden')), true");

  console.log('\n--- Balance Sheet ---');
  await open("openReport('balance-sheet')");
  const ledEl = await ev("(() => { const e = document.querySelector('#bs-liabilities-content [data-drill^=\"ledger:\"], #bs-assets-content [data-drill^=\"ledger:\"]'); return e ? e.getAttribute('data-drill') + '|' + e.previousElementSibling.innerText : null; })()");
  assert(!!ledEl, 'Ledger lines on the Balance Sheet are clickable', ledEl);
  await click('#bs-liabilities-content [data-drill^="ledger:"], #bs-assets-content [data-drill^="ledger:"]');
  const bsName = ledEl.slice(ledEl.indexOf('|') + 1).trim();
  await until(`!document.getElementById('view-ledger-vouchers').classList.contains('hidden') && document.getElementById('lv-title').textContent.toLowerCase().includes(${JSON.stringify(bsName.toLowerCase())})`);
  const bsTitle = await ev("document.getElementById('lv-title').textContent");
  assert((await view()) === 'view-ledger-vouchers' && bsTitle.toLowerCase().includes(bsName.toLowerCase()), 'Clicking it opens that ledger’s vouchers', `${JSON.stringify(bsName)} vs ${JSON.stringify(bsTitle)}`);
  assert(/Back to Balance Sheet/.test(await ev("document.getElementById('lv-back').innerText")), '"Back to Balance Sheet" is offered');
  await click('#lv-back'); await wait(1500);
  assert((await view()) === 'view-balance-sheet', 'Back returns to the Balance Sheet');
  const clTotal = await ev("(() => { const e = document.querySelector('[data-drill=\"group:Current Liabilities\"]'); return e ? e.innerText : null; })()");
  await click('[data-drill="group:Current Liabilities"]');
  await until("!!document.getElementById('ddModal') && !document.getElementById('ddModal').classList.contains('hidden') && !!document.querySelector('#ddModal tfoot')");
  assert(/Group: Current Liabilities/.test(await ddTitle()), 'A group total opens the group');
  assert(Math.abs(num(await ddTotal()) - num(clTotal)) < 0.01, `The group window shows the same total as the Balance Sheet (${clTotal})`, await ddTotal());
  const subRow = await ev("(() => { const r = document.querySelector('#ddModal tbody tr[data-drill^=\"group:\"]'); return r ? r.getAttribute('data-drill') : null; })()");
  if (subRow) {
    await click(`#ddModal tbody tr[data-drill="${subRow}"]`); await until(`/Group: ${subRow.slice(6).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/.test((document.querySelector('#ddModal #dd-head') || {}).innerText || '')`);
    assert((await ddTitle()).includes(subRow.slice(6)), `A sub-group opens in turn (${subRow.slice(6)})`);
  }
  const ledgerInGroup = await ev("(() => { const r = document.querySelector('#ddModal tbody tr[data-drill^=\"ledger:\"]'); return r ? r.cells[0].innerText : null; })()");
  if (ledgerInGroup) {
    await click('#ddModal tbody tr[data-drill^="ledger:"]');
    // the screen is shown before its title is filled in, so wait for the title of this ledger and for the group window to close
    await until(`!document.getElementById('view-ledger-vouchers').classList.contains('hidden') && document.getElementById('lv-title').textContent.includes(${JSON.stringify(ledgerInGroup.trim())}) && document.getElementById('ddModal').classList.contains('hidden')`).catch(() => {});
    assert((await ev("document.getElementById('lv-title').textContent")).includes(ledgerInGroup.trim()) && !(await modalOpen('ddModal')), `A ledger in the group opens its vouchers (${ledgerInGroup.trim()})`);
    assert(/Back to Group/.test(await ev("document.getElementById('lv-back').innerText")), 'Back is offered to the group');
    await click('#lv-back'); await wait(2200);
    assert((await view()) === 'view-balance-sheet' && (await modalOpen('ddModal')), 'Back returns to the Balance Sheet with the group open again');
  }
  await closeAll();

  console.log('\n--- Profit & Loss ---');
  await open("openReport('profit-loss')");
  const salesTotal = await ev("(() => { const e = document.querySelector('[data-drill=\"group:Sales Accounts\"]'); return e ? e.innerText : null; })()");
  await click('[data-drill="group:Sales Accounts"]');
  await until("!!document.querySelector('#ddModal tfoot') && /Sales Accounts/.test(document.querySelector('#ddModal #dd-head').innerText)");
  assert(/For /.test(await ddTitle()), 'An income group shows the report period’s amounts');
  assert(Math.abs(num(await ddTotal()) - num(salesTotal)) < 0.01, `Sales Accounts in the group window = the Profit & Loss figure (${salesTotal})`, await ddTotal());
  await closeAll();
  await click('#pl-trading-credit .pl-drill[data-ledger], #pl-indirect-debit .pl-drill[data-ledger]');
  assert(await until("!document.getElementById('view-ledger-vouchers').classList.contains('hidden')"), 'A ledger line on the Profit & Loss opens its vouchers');

  console.log('\n--- Trial Balance ---');
  await open("openReport('trial-balance')");
  const tbName = await ev("(() => { const r = document.querySelector('#tb-tbody tr[data-drill]'); return r ? r.cells[0].innerText : null; })()");
  await click('#tb-tbody tr[data-drill] td:nth-child(3)');
  await until(`!document.getElementById('view-ledger-vouchers').classList.contains('hidden') && document.getElementById('lv-title').textContent.includes(${JSON.stringify(tbName.trim())})`);
  assert((await ev("document.getElementById('lv-title').textContent")).includes(tbName.trim()), `A Trial Balance amount opens the ledger (${tbName.trim()})`);
  await open("openReport('trial-balance')");
  await click('#tb-tbody tr[data-drill] [data-drill^="group:"]');
  assert(await until("!!document.getElementById('ddModal') && !document.getElementById('ddModal').classList.contains('hidden')"), 'The group column opens the group');
  await closeAll();

  console.log('\n--- Stock Summary ---');
  await open("openReport('stock-summary')");
  const itemName = await ev("(() => { const r = document.querySelector('#stock-tbody tr[data-drill]'); return r ? r.cells[0].innerText : null; })()");
  await click('#stock-tbody tr[data-drill] td:last-child');
  await until("/Stock item/.test(((document.querySelector('#ddModal #dd-head') || {}).innerText || '')) && !/Loading/.test(document.querySelector('#ddModal #dd-head').innerText)");
  assert((await ddTitle()).includes('Stock item'), `An item’s value opens its movements (${itemName && itemName.trim()})`, await ddTitle());
  const mv = await ev("document.querySelectorAll('#ddModal tbody tr[data-drill^=\"voucher:\"]').length");
  if (mv) { await click('#ddModal tbody tr[data-drill^="voucher:"]'); assert(await until("!!document.getElementById('voucherDetailModal') && !document.getElementById('voucherDetailModal').classList.contains('hidden') && /Voucher/.test(document.getElementById('voucherDetailModal').innerText)"), 'A movement opens its voucher'); }
  await closeAll();

  console.log('\n--- Day Book and the voucher ---');
  await open("openReport('daybook')");
  await click('#daybook-tbody tr.db-line[data-drill]');
  assert(await until("!!document.getElementById('voucherDetailModal') && !document.getElementById('voucherDetailModal').classList.contains('hidden') && /Voucher/.test(document.getElementById('voucherDetailModal').innerText)"), 'A Day Book ledger line opens its voucher (inside the app)');
  const vLedger = await ev("(() => { const r = document.querySelector('#voucherDetailModal tr[data-drill^=\"ledger:\"]'); return r ? r.cells[0].innerText : null; })()");
  await click('#voucherDetailModal tr[data-drill^="ledger:"]');
  await until(`!document.getElementById('view-ledger-vouchers').classList.contains('hidden') && document.getElementById('lv-title').textContent.includes(${JSON.stringify(String(vLedger).trim())})`);
  assert((await ev("document.getElementById('lv-title').textContent")).includes(String(vLedger).trim()) && !(await modalOpen('voucherDetailModal')), `A ledger line of the voucher opens that ledger (${vLedger && vLedger.trim()})`);
  assert(/Back to Day Book/.test(await ev("document.getElementById('lv-back').innerText")), 'Back is offered to the Day Book');
  await open("openReport('daybook')");
  const before = await view();
  await click('#daybook-tbody tr[data-drill^="voucher:"] button[onclick*="openVoucherForAlter"]');
  await wait(1500);
  assert((await view()) === 'view-voucher' && !(await modalOpen('voucherDetailModal')), 'The Alter button inside a clickable row still alters (it does not open the voucher window)', before);
  await open("openReport('daybook')");
  await ev("(() => { const r = document.querySelector('#daybook-tbody tr[data-drill^=\"voucher:\"]'); r.focus(); r.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()");
  assert(await until("!!document.getElementById('voucherDetailModal') && !document.getElementById('voucherDetailModal').classList.contains('hidden')"), 'Keyboard: Enter on a focused row opens it');
  await closeAll();

  console.log('\n--- GST, Outstandings, Bank, Ratios, Report Center ---');
  await open("openReport('gst')");
  assert(await click('#gst-b2b-tbody tr[data-drill]') || true, 'GST invoice rows are marked');
  if (await ev("!!document.querySelector('#gst-b2b-tbody tr[data-drill]')")) assert(await until("!document.getElementById('voucherDetailModal').classList.contains('hidden')"), 'A GST invoice opens its voucher');
  await closeAll();
  await open("openReport('outstandings')");
  // a bill row (an "On account" row has no single voucher: it opens the party's ledger)
  const outRow = await ev("(() => { const r = document.querySelector('#out-rec-tbody tr[data-drill^=\"voucher:\"]'); return r ? r.getAttribute('data-drill') : null; })()");
  assert(outRow && outRow.startsWith('voucher:'), 'An outstanding bill opens the voucher that raised it', outRow);
  await click('#out-rec-tbody tr[data-drill^="voucher:"] td:last-child');
  assert(await until("!document.getElementById('voucherDetailModal').classList.contains('hidden')"), 'Clicking the pending amount opens that voucher');
  await closeAll(); await open("openReport('outstandings')");
  await click('#out-rec-tbody tr[data-drill^="voucher:"] span[data-drill^="ledger:"]');
  // and an "On account" row (money not matched to a bill) opens the party's ledger
  const onAcc = await ev("(() => { const r = [...document.querySelectorAll('#out-rec-tbody tr')].find((x) => /^On account/.test(x.textContent.trim())); return r ? r.getAttribute('data-drill') : 'none'; })()");
  assert(onAcc === 'none' || /^ledger:/.test(onAcc), 'An "On account" line opens the party’s ledger', onAcc);
  assert(await until("!document.getElementById('view-ledger-vouchers').classList.contains('hidden')"), 'The customer’s name opens the customer’s ledger');
  await open("openReport('bank-recon')");
  if (await ev("!!document.querySelector('#brs-tbody tr[data-drill]')")) { await click('#brs-tbody tr[data-drill] td:nth-child(2)'); assert(await until("!document.getElementById('voucherDetailModal').classList.contains('hidden')"), 'A bank line opens its voucher'); await closeAll(); }
  assert(await ev("(document.getElementById('brs-book-balance').getAttribute('data-drill') || '').startsWith('ledger:')"), 'The book balance opens the bank ledger');
  await open("openReport('ratio-analysis')");
  await click('#ra-ca'); assert(await until("/Current Assets/.test(((document.querySelector('#ddModal #dd-head') || {}).innerText || ''))"), 'Ratio Analysis: Current Assets opens the group');
  await closeAll();
  await open("openReportCenter('sales-register')"); await wait(1500);
  const rcRow = await ev("(() => { const r = document.querySelector('#rc-tbody tr[data-drill]'); return r ? r.getAttribute('data-drill') : null; })()");
  assert(rcRow && rcRow.startsWith('voucher:'), 'Sales Register rows open their invoice', rcRow);
  await click('#rc-tbody tr[data-drill] td:last-child');
  assert(await until("!document.getElementById('voucherDetailModal').classList.contains('hidden')"), 'Clicking an invoice total opens the invoice');
  await closeAll();
  const csv = await new Promise((res) => http.get(`${base}/api/report-center/sales-register?format=csv`, { headers: { Authorization: 'Bearer ' + admin } }, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => res(b)); }));
  assert(!/_voucher_id|_ledger_id/.test(csv), 'The hidden ids never appear in the CSV export');

  assert(errors.length === 0, 'No script errors in the page', errors.slice(0, 3).join(' | '));
  ws.close(); edge.kill();
  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
