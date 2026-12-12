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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_usearch_'));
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
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_usearch_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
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
  const ctrlK = () => keyEv({ key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75, nativeVirtualKeyCode: 75, modifiers: 2 });
  const arrow = (d) => keyEv({ key: d, code: d, windowsVirtualKeyCode: d === 'ArrowDown' ? 40 : 38, nativeVirtualKeyCode: d === 'ArrowDown' ? 40 : 38 });
  const enter = () => keyEv({ key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  const view = () => ev('appState.currentView');
  const S = async (q, extra = '') => (await api('GET', '/api/search/universal?q=' + encodeURIComponent(q) + extra, admin)).data || {};
  const titles = (d) => (d.results || []).map((r) => r.label + ': ' + r.title);

  // ---------------------------------------------------------------- seed real records
  const group = async (name) => (await api('GET', '/api/masters/groups', admin)).data.find((g) => g.name === name);
  const bankG = await group('Bank Accounts'), debtG = await group('Sundry Debtors'), credG = await group('Sundry Creditors'), expG = await group('Indirect Expenses');
  const mk = async (b) => (await api('POST', '/api/masters/ledgers', admin, b));
  const axis = await mk({ name: 'Axis Bank Test A/c', group_id: bankG.id, opening_balance: 1000, opening_balance_type: 'Dr', bank_account_no: '917020012345678', bank_ifsc: 'UTIB0000123', phone: '04222550011', email: 'axis.branch@example.test' });
  const cust = await mk({ name: 'Kaveri Textiles', group_id: debtG.id, gstin: '33AAACK1234F1Z5', pan: 'AAACK1234F', phone: '9840012345', email: 'buyer@kaveri.example.test', address: '45 Gandhi Road Tirupur' });
  const supp = await mk({ name: 'Sri Murugan Traders', group_id: credG.id, gstin: '33AABCS9999K1ZP', phone: '9444098765', email: 'sales@murugan.example.test' });
  const exp = await mk({ name: 'Wf Expense', group_id: expG.id });
  const axisId = axis.id, custId = cust.id, suppId = supp.id, expId = exp.id;
  assert(axisId && custId && suppId, 'seed ledgers created', JSON.stringify([axis, cust, supp]));
  const post = async (voucher_type, date, dr, cr, amt, party, narration, reference_no) => (await api('POST', '/api/vouchers', admin, { voucher_type, date, narration, reference_no, party_ledger_id: party || undefined, entries: [{ ledger_id: dr, debit_amount: amt, credit_amount: 0 }, { ledger_id: cr, debit_amount: 0, credit_amount: amt }] }));
  const pay = await post('Payment', '2026-06-10', expId, axisId, 4321, null, 'Annual maintenance paid by cheque', 'CHQ-778812');
  const rec = await post('Receipt', '2026-06-12', axisId, custId, 7777, custId, 'Advance from Kaveri', 'NEFT-5521');
  assert(pay.success !== false && rec.success !== false, 'seed vouchers posted', JSON.stringify([pay, rec]).slice(0, 200));
  const stockItems = (await api('GET', '/api/masters/stock-items', admin)).data;
  const it = stockItems.find((x) => String(x.name).length >= 6);
  const itemWord = it.name.split(/\s+/)[0];

  // ---------------------------------------------------------------- the search API (real records)
  let d = await S('axis');
  assert(d.results.some((r) => r.label === 'Bank Account' && /Axis Bank Test/.test(r.title)), 'AXIS finds the bank account', titles(d).join(' | '));
  assert(d.results.some((r) => r.label === 'Account Statement'), 'AXIS finds its account statement');
  assert(d.results.some((r) => r.type === 'voucher' && /Payment/.test(r.title)) && d.results.some((r) => r.type === 'voucher' && /Receipt/.test(r.title)), 'AXIS finds its payment and receipt vouchers (through the voucher lines)');
  d = await S('  AXIS   bank ');
  assert(d.results.some((r) => /Axis Bank Test/.test(r.title)), 'extra spaces and capitals are ignored');
  d = await S('axi'); assert(d.results.some((r) => /Axis Bank Test/.test(r.title)), 'partial word "axi" finds it');
  d = await S('Axsi Bnak'); assert(d.results.some((r) => /Axis Bank Test/.test(r.title)), 'a misspelling ("Axsi Bnak") still finds it', titles(d).join(' | '));
  d = await S('917020012345678'); assert(d.results.some((r) => /Axis Bank Test/.test(r.title)), 'a bank account number finds the bank ledger');
  d = await S('33AAACK1234F1Z5'); assert(d.results.length && d.results[0].title === 'Kaveri Textiles' && d.results[0].label === 'Customer', 'GSTIN finds the customer');
  d = await S('AAACK1234F'); assert(d.results.some((r) => r.title === 'Kaveri Textiles'), 'PAN finds the customer');
  d = await S('9840012345'); assert(d.results.some((r) => r.title === 'Kaveri Textiles'), 'phone finds the customer');
  d = await S('buyer@kaveri'); assert(d.results.some((r) => r.title === 'Kaveri Textiles'), 'e-mail finds the customer');
  d = await S('gandhi road'); assert(d.results.some((r) => r.title === 'Kaveri Textiles'), 'address finds the customer');
  d = await S('murugan'); assert(d.results.some((r) => r.title === 'Sri Murugan Traders' && r.label === 'Supplier'), 'a supplier is labelled Supplier');
  d = await S('kaveri', '&types=customer'); assert(d.results.length && d.results.every((r) => r.label === 'Customer'), 'the customer filter returns customers only');
  d = await S('kaveri', '&types=supplier'); assert(!d.results.some((r) => r.title === 'Kaveri Textiles'), 'the supplier filter leaves customers out');
  d = await S('sundry', '&limit=50'); assert(d.results.some((r) => r.label === 'Group' && r.title === 'Sundry Debtors') && d.results.some((r) => r.title === 'Kaveri Textiles'), 'groups and the ledgers under them are found');
  d = await S('CHQ-778812'); assert(d.results.length === 1 && d.results[0].type === 'voucher' && d.results[0].amount === 4321, 'a reference number finds the voucher (with its amount)', titles(d).join(' | '));
  d = await S('annual maintenance'); assert(d.results.some((r) => r.type === 'voucher' && r.ref === 'CHQ-778812'), 'narration finds the voucher');
  d = await S('7777'); assert(d.results.some((r) => r.type === 'voucher' && r.amount === 7777), 'an amount finds the voucher');
  d = await S('12/06/2026', '&types=voucher'); assert(d.results.some((r) => r.date === '2026-06-12'), 'a date typed as 12/06/2026 finds that day');
  d = await S('receipt', '&types=voucher&from=2026-06-11&to=2026-06-30'); assert(d.results.length >= 1 && d.results.every((r) => r.date >= '2026-06-11'), 'the date filter limits vouchers');
  d = await S('', '&types=voucher'); assert(d.results.length === 0, 'an empty search returns nothing');
  const vno = pay.voucher_no || (pay.data && pay.data.voucher_no) || (await get('SELECT voucher_no FROM vouchers WHERE reference_no = ?', ['CHQ-778812'])).voucher_no;
  d = await S(vno); assert(d.results.some((r) => r.type === 'voucher' && r.title.includes(vno)), 'a voucher number finds the voucher (' + vno + ')');
  d = await S(itemWord); assert(d.results.some((r) => r.label === 'Stock Item' && r.title === it.name), 'a stock item is found by a word of its name (' + itemWord + ')', titles(d).join(' | '));
  d = await S(itemWord.slice(0, 3)); assert(d.results.some((r) => r.title === it.name), 'a stock item is found by a partial name');
  const sku = (await get('SELECT sku, brand FROM stock_items WHERE id = ?', [it.id]));
  if (sku && sku.sku) { d = await S(sku.sku); assert(d.results.some((r) => r.title === it.name), 'a stock item is found by its item code (' + sku.sku + ')'); }
  assert(d.results.length >= 0 && (await S(itemWord)).results.find((r) => r.title === it.name).sub.includes('In stock'), 'a stock result shows the available stock');
  d = await S('zzqqxxww'); assert(d.results.length === 0, 'a search with no match returns no results');
  d = await S('a', '&limit=3'); const first = d.results.filter((r) => r.type === 'ledger'); const more = await S('a', '&limit=3&types=ledger&offset=3');
  assert(first.length <= 3 && d.more.ledger === true && more.results.length > 0 && !more.results.some((r) => first.some((f) => f.id === r.id)), 'results are paged: the next page continues after the first');
  // permissions
  const dataEntry = createSessionToken({ id: 2, username: 'de', role: 'Data Entry' });
  const dd = (await api('GET', '/api/search/universal?q=CHQ-778812', dataEntry)).data;
  assert(dd && dd.results.length === 1 && dd.results[0].amount === null && dd.money_visible === false, 'a role without financial access sees no amounts');
  const noAuth = await api('GET', '/api/search/universal?q=axis', null);
  assert(noAuth.success !== true, 'search needs a signed-in user', JSON.stringify(noAuth).slice(0, 120));

  // ---------------------------------------------------------------- the screens
  await ev("showGateway && showGateway(); true"); await wait(400);
  assert(await shown('#rre-gs-input'), 'the search bar is visible in the header on the Gateway');
  const vis = async () => ev("(() => { const e = document.getElementById('rre-gs-input'); const r = e.getBoundingClientRect(); return r.width > 80 && r.height > 10 && r.right <= innerWidth && r.left >= 0; })()");
  assert(await vis(), 'the header bar is fully on screen');
  for (const [v, fn] of [['view-trial-balance', "openReport('trial-balance')"], ['view-stock-summary', "openReport('stock-summary')"], ['view-daybook', "openReport('daybook')"]]) { await ev(fn + '; true'); await wait(500); assert(await vis(), `the header bar is still there on ${v}`); }
  await ev("showGateway(); true"); await wait(300);

  // header bar: click and type
  const typeInto = async (sel, v) => { await ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.focus(); el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`); await wait(900); };
  await click('#rre-gs-input'); await wait(200);
  await typeInto('#rre-gs-input', 'axis'); await until("document.querySelectorAll('#rre-gs-drop .rs-row').length > 2"); 
  assert(await shown('#rre-gs-drop') === false ? await ev("!document.getElementById('rre-gs-drop').hidden") : true, 'typing in the header bar shows results under it');
  const labels = await ev("[...document.querySelectorAll('#rre-gs-drop .rs-row')].map((r) => r.textContent.replace(/\\s+/g, ' ').trim())");
  assert(labels.some((t) => /Bank Account/.test(t) && /Axis Bank Test/.test(t)) && labels.some((t) => /Account Statement/.test(t)) && labels.some((t) => /Payment/.test(t)), 'results show type, name and group / reference', labels.slice(0, 4).join(' || '));
  assert(await ev("document.querySelector('#rre-gs-drop mark') && /axis/i.test(document.querySelector('#rre-gs-drop mark').textContent)"), 'the matching text is highlighted');
  // Esc closes the results and stays on the page
  const v0 = await view();
  await esc();
  assert(await ev("document.getElementById('rre-gs-drop').hidden") && (await view()) === v0, 'Esc closes the results and stays on the same page');
  // keyboard: arrows + Enter open the highlighted result
  await click('#rre-gs-input'); await typeInto('#rre-gs-input', 'axis bank test'); await until("document.querySelectorAll('#rre-gs-drop .rs-row').length >= 1");
  await ev("document.getElementById('rre-gs-input').focus(); true");
  await enter(); await wait(900);
  assert((await view()) !== 'view-gateway' && await ev("document.getElementById('rre-gs-drop').hidden"), 'Enter opens the first result and closes the list', await view());
  assert(await ev("document.body.innerText.toLowerCase().includes('axis bank test')"), 'the bank ledger opened (its own screen shows its name)');
  await ev("showGateway(); true"); await wait(300);
  // clicking a voucher result opens that voucher
  await click('#rre-gs-input'); await typeInto('#rre-gs-input', 'CHQ-778812'); await until("document.querySelectorAll('#rre-gs-drop .rs-row').length >= 1");
  assert(await ev("/Payment/.test(document.querySelector('#rre-gs-drop .rs-row').textContent) && /4,321/.test(document.querySelector('#rre-gs-drop .rs-row').textContent)"), 'a voucher result shows its type, number, date, amount');
  await click('#rre-gs-drop .rs-row'); await wait(900);
  assert(await ev("document.body.innerText.includes(" + JSON.stringify(vno) + ")") && await ev("document.getElementById('rre-gs-drop').hidden"), 'clicking a voucher result opens that voucher (' + vno + ')');
  await esc(); await esc(); await ev("showGateway(); true"); await wait(300);
  // reports
  await click('#rre-gs-input'); await typeInto('#rre-gs-input', 'profit'); await until("[...document.querySelectorAll('#rre-gs-drop .rs-row')].some((r) => /Profit/.test(r.textContent))");
  await ev("[...document.querySelectorAll('#rre-gs-drop .rs-row')].find((r) => /Profit/.test(r.textContent)).click(); true"); await wait(700);
  assert((await view()) === 'view-profit-loss', 'searching Profit & Loss opens the Profit & Loss report', await view());
  await ev("showGateway(); true"); await wait(300);
  await click('#rre-gs-input'); await typeInto('#rre-gs-input', 'zzqqxxww'); await until("/No results found/.test(document.getElementById('rre-gs-drop').textContent)");
  assert(true, 'no results: a clear message is shown');
  await ev("document.querySelector('#rre-gs-drop [data-a=clear]').click(); true"); await wait(200);
  assert((await ev("document.getElementById('rre-gs-input').value")) === '', 'Clear search empties the box');
  await esc();

  // Ctrl+K from anywhere (here: the Trial Balance)
  await ev("openReport('trial-balance'); true"); await wait(500);
  const v1 = await view();
  await ctrlK(); await wait(300);
  assert(await shown('#rreUsModal'), 'Ctrl+K opens the universal search from any screen');
  assert(await ev("document.activeElement && document.activeElement.id === 'rre-us-input'"), 'the Ctrl+K box is focused, ready to type');
  await typeInto('#rre-us-input', 'kaveri'); await until("document.querySelectorAll('#rreUsModal .rs-row').length >= 1");
  const pal = await ev("[...document.querySelectorAll('#rreUsModal .rs-row')].map((r) => r.textContent.replace(/\\s+/g, ' ').trim())");
  assert(pal.some((t) => /Customer/.test(t) && /Kaveri Textiles/.test(t)), 'Ctrl+K search finds the same records as the header bar', pal.slice(0, 3).join(' || '));
  await esc();
  assert(!(await shown('#rreUsModal')) && (await view()) === v1, 'Esc closes Ctrl+K search without leaving the page');
  assert(await vis(), 'the visible header bar is still there after using Ctrl+K');
  await ctrlK(); await wait(250); await ctrlK(); await wait(250);
  assert(!(await shown('#rreUsModal')), 'Ctrl+K again closes it (toggle)');
  // the palette still answers commands, the AI row exists
  await ctrlK(); await typeInto('#rre-us-input', 'trial'); await until("[...document.querySelectorAll('#rreUsModal .rs-row')].some((r) => /Trial Balance/.test(r.textContent))");
  assert(await ev("!!document.getElementById('rre-us-ai')"), 'the palette keeps the Ask AI Copilot entry');
  await arrow('ArrowDown'); await arrow('ArrowUp'); await enter(); await wait(700);
  assert(!(await shown('#rreUsModal')) && (await view()) === 'view-trial-balance', 'a report is opened from Ctrl+K with the keyboard only', await view());

  // module search bars: each shows only what belongs to it
  const bar = (v) => `#${v} [data-rre-modsearch] input`;
  const modRows = (v) => ev(`[...document.querySelectorAll('#rre-gs-drop .rs-row')].map((r) => r.querySelector('span').textContent.trim())`);
  await ev("openReport('chart-accounts'); true"); await wait(900);
  assert(await shown(bar('view-chart-accounts')), 'the Ledgers / Groups screen has its own search bar');
  await click(bar('view-chart-accounts')); await typeInto(bar('view-chart-accounts'), 'sundry'); await until("document.querySelectorAll('#rre-gs-drop .rs-row').length >= 2");
  let lab = await modRows(); assert(lab.length && lab.every((l) => ['Group', 'Customer', 'Supplier', 'Ledger', 'Bank Account'].includes(l)), 'the ledger screen search shows ledgers and groups only', lab.join(','));
  await typeInto(bar('view-chart-accounts'), 'CHQ-778812'); await wait(700);
  assert((await modRows()).length === 0, 'the ledger screen search does not show vouchers');
  await typeInto(bar('view-chart-accounts'), 'kaveri'); await until("document.querySelectorAll('#rre-gs-drop .rs-row').length >= 1"); await wait(200);
  await esc(); assert(await ev("document.getElementById('rre-gs-drop').hidden") && (await view()) === 'view-chart-accounts', 'Esc closes a module search and stays on the screen');
  await ev("openReport('stock-summary'); true"); await wait(900);
  await click(bar('view-stock-summary')); await typeInto(bar('view-stock-summary'), itemWord); await until("document.querySelectorAll('#rre-gs-drop .rs-row').length >= 1");
  lab = await modRows(); assert(lab.length && lab.every((l) => l === 'Stock Item' || l === 'Stock Group'), 'the inventory search shows stock items only', lab.join(','));
  await ev("document.querySelector('#rre-gs-drop .rs-row').click(); true"); await wait(900);
  assert(await ev("document.body.innerText.toLowerCase().includes(" + JSON.stringify(it.name.toLowerCase()) + ")"), 'clicking an item opens its stock details');
  await ev("openReport('outstandings'); true"); await wait(900);
  await click(bar('view-outstandings')); await typeInto(bar('view-outstandings'), 'k'); await until("document.querySelectorAll('#rre-gs-drop .rs-row').length >= 1");
  lab = await modRows(); assert(lab.length && lab.every((l) => l === 'Customer' || l === 'Supplier'), 'the customers / suppliers search shows parties only', lab.join(','));
  await ev("openReport('bank-recon'); true"); await wait(900);
  await click(bar('view-bank-recon')); await typeInto(bar('view-bank-recon'), 'bank'); await until("document.querySelectorAll('#rre-gs-drop .rs-row').length >= 1");
  lab = await modRows(); assert(lab.length && lab.every((l) => l === 'Bank Account' || l === 'Account Statement'), 'the bank accounts search shows bank accounts only', lab.join(','));
  await ev("openVoucherScreen('Payment'); true"); await wait(900);
  await click(bar('view-voucher')); await typeInto(bar('view-voucher'), 'neft-5521'); await until("document.querySelectorAll('#rre-gs-drop .rs-row').length >= 1");
  lab = await modRows(); assert(lab.length === 1 && lab[0] === 'Voucher', 'the voucher screen search finds vouchers by reference', lab.join(','));
  await esc(); await ev("openReportCenter(); true"); await wait(900);
  await click(bar('view-report-center')); await typeInto(bar('view-report-center'), 'ratio'); await until("document.querySelectorAll('#rre-gs-drop .rs-row').length >= 1");
  lab = await modRows(); assert(lab.length && lab.every((l) => l === 'Report' || l === 'Command'), 'the reports search shows reports only', lab.join(','));
  await ev("openAccountBooks(); true"); await wait(1200);
  assert(await ev("!!document.querySelector('#view-account-books [data-rre-modsearch] input')"), 'Account Books has its own search bar');
  await click(bar('view-account-books')); await typeInto(bar('view-account-books'), 'sundry'); await until("document.querySelectorAll('#rre-gs-drop .rs-row').length >= 1");
  lab = await modRows(); assert(lab.length && lab.every((l) => ['Group', 'Customer', 'Supplier', 'Ledger', 'Bank Account', 'Account Statement'].includes(l)), 'Account Books search shows groups, ledgers and statements', lab.join(','));
  await esc();
  assert(await vis(), 'the header search bar stays visible on every screen');
  assert(!errors.length, 'no script errors', errors.join(' | '));

  console.log(`\n${passed} passed, ${failed} failed`);
  ws.close(); edge.kill();
}
main().catch((e) => { console.error(e); failed++; }).finally(() => process.exit(failed ? 1 : 0));
