process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * Import Documents in a real browser (headless Microsoft Edge over the DevTools protocol; no extra packages):
 *   - the top bar's Import button and Alt+O open the import screen (the button used to call a function that did not exist)
 *   - every onclick in the page calls a function that exists
 *   - a GSTR-2B Excel is chosen in the file picker -> previewed as a reconciliation -> saved -> opened in the GST Portal
 *   - a sales register with GST -> imported -> "Open the GST Portal" offered; its invoices are in GSTR-1
 * Runs on a throw-away company. Skips (exit 0) when Edge is not installed.   npm run test:import-browser
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_impb_'));
process.env.RRE_DATA_DIR = tmp;
const { startServer } = require('./server');
const { initDb, run, get } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');
const F = require('./test_helpers/docFixtures');
const { gstinCheckChar } = require('./core/gstTools');
const gstin = (state, pan) => { const b = `${state}${pan}1Z`; return b + gstinCheckChar(b); };

let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + String(d).slice(0, 300) + ')' : ''}`); failed++; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));

async function main() {
  await initDb(); await runMigrations();
  await run('UPDATE company_info SET gstin = ?, state_code = ?', [gstin('33', 'AABCR1234F'), '33']);
  const srv = await startServer(14700 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  const api = (method, p, token, body) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve(JSON.parse(b || '{}'))); });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  const admin = createSessionToken({ id: 1, username: 'admin', role: 'Owner' });
  await api('POST', '/api/auth/setup', null, { password: 'Setup-Pw-2026!x' }); // the first-run step a person does on a new installation (the fixed test company is one)
  await api('POST', '/api/auth/users', admin, { full_name: 'Import Admin', username: 'import.admin', role: 'Owner', password: 'Import-Pw-2026!', email: 'imp@example.test' });
  let la = (await api('POST', '/api/auth/login', null, { username: 'import.admin', password: 'Import-Pw-2026!' })).data;
  if (la.must_change_password) { await api('POST', '/api/auth/change-password', la.token, { current_password: 'Import-Pw-2026!', new_password: 'Import-Pw-2027!' }); la = (await api('POST', '/api/auth/login', null, { username: 'import.admin', password: 'Import-Pw-2027!' })).data; }

  // the documents, as files on disk (the browser's file picker takes paths)
  const S1 = gstin('29', 'AAHCS3333R'), C1 = gstin('33', 'AAGCC2222Q');
  const files = {
    purchase: path.join(tmp, 'purchase-register.xlsx'), gstr2b: path.join(tmp, 'gstr2b-may.xlsx'), sales: path.join(tmp, 'sales-register.xlsx')
  };
  fs.writeFileSync(files.purchase, F.workbook({ Purchases: [['Purchase Register May 2026'], ['Bill No', 'Bill Date', 'Supplier', 'GSTIN', 'Taxable Value', 'IGST', 'Total'], ['SB-77', '06-05-2026', 'Bangalore Steel Works', S1, '20000', '3600', '23600']] }));
  fs.writeFileSync(files.gstr2b, F.workbook({ B2B: [['GSTR-2B May 2026'], ['GSTIN of supplier', 'Trade/Legal name', 'Invoice number', 'Invoice Date', 'Invoice Value', 'Taxable Value', 'Integrated Tax', 'Central Tax', 'State/UT Tax'], [S1, 'Bangalore Steel Works', 'SB-77', '06-05-2026', '23600', '20000', '3600', '0', '0'], [gstin('27', 'AAJCM4444S'), 'Mumbai Valves', 'MV-12', '09-05-2026', '11800', '10000', '1800', '0', '0']] }));
  fs.writeFileSync(files.sales, F.workbook({ Sales: [['Sales Register May 2026'], ['Invoice No', 'Date', 'Customer', 'GSTIN', 'Taxable Value', 'CGST', 'SGST', 'Total'], ['INV-901', '05-05-2026', 'Coimbatore Pumps', C1, '10000', '900', '900', '11800']] }));

  // ---------------------------------------------------------------- the browser
  const port = 9300 + Math.floor(Math.random() * 500);
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_impb_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
  let target = null;
  for (let i = 0; i < 50 && !target; i++) { try { target = (await getJson(`http://127.0.0.1:${port}/json/list`)).find((t) => t.type === 'page'); } catch (e) { /* starting */ } if (!target) await wait(200); }
  if (!target) { edge.kill(); console.log('Edge did not start: browser test skipped.'); process.exit(0); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0; const waiting = new Map(); const errors = []; const dialogs = [];
  ws.addEventListener('message', (m) => { const j = JSON.parse(m.data); if (j.id && waiting.has(j.id)) { waiting.get(j.id)(j); waiting.delete(j.id); } if (j.method === 'Page.javascriptDialogOpening') { dialogs.push(j.params.message); ws.send(JSON.stringify({ id: ++id, method: 'Page.handleJavaScriptDialog', params: { accept: true } })); } if (j.method === 'Runtime.exceptionThrown') errors.push(j.params.exceptionDetails.exception ? j.params.exceptionDetails.exception.description : j.params.exceptionDetails.text); });
  const cdp = (method, params = {}) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); return r.result && r.result.result ? r.result.result.value : undefined; };
  const until = async (expr, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (typeof expr === 'function' ? await expr() : await ev(expr)) return true; await wait(200); } return false; };
  await cdp('Runtime.enable'); await cdp('Page.enable'); await cdp('DOM.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: base + '/login.html' }); await wait(700);
  await ev(`localStorage.setItem('tally_user_session', ${JSON.stringify(JSON.stringify({ user: la.user, permissions: la.permissions, token: la.token, remember: true, login_type: la.login_type, home: la.home }))}); sessionStorage.setItem('rre_alive', '1'); true`);
  await cdp('Page.navigate', { url: base + '/index.html' });
  await until("typeof openReport === 'function' && typeof openDocImport === 'function'", 20000);
  await wait(2000);
  const view = () => ev("(() => { const v = [...document.querySelectorAll('section[id^=view-]')].find((s) => !s.classList.contains('hidden')); return v ? v.id : null; })()");
  const importOpen = async () => (await view()) === 'view-doc-import';
  const choose = async (file) => {
    const doc = await cdp('DOM.getDocument', { depth: 1 });
    const q = await cdp('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: '#di-input' });
    await cdp('DOM.setFileInputFiles', { nodeId: q.result.nodeId, files: [file] });
    await ev("document.getElementById('di-input').dispatchEvent(new Event('change', { bubbles: true })), true");
  };
  const reviewText = () => ev("(document.getElementById('di-review') || {}).innerText || ''");

  console.log('\n--- Opening Import ---');
  const missing = await ev("JSON.stringify([...new Set([...document.querySelectorAll('[onclick]')].map((e) => (/^\\s*([A-Za-z_$][\\w$]*)\\s*\\(/.exec(e.getAttribute('onclick')) || [])[1]).filter(Boolean))].filter((n) => !['alert', 'confirm', 'event', 'this', 'if', 'return'].includes(n) && typeof window[n] !== 'function'))");
  assert(missing === '[]', 'Every onclick in the page calls a function that exists', missing);
  await ev("(() => { const b = [...document.querySelectorAll('button[onclick]')].find((x) => /openImportModal/.test(x.getAttribute('onclick'))); b.click(); return !!b; })()");
  assert(await until(importOpen), 'The top bar’s Import button opens Import Documents');
  await ev("showGateway(), true"); await wait(800);
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'o', code: 'KeyO', modifiers: 1, windowsVirtualKeyCode: 79 });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'o', code: 'KeyO', modifiers: 1, windowsVirtualKeyCode: 79 });
  assert(await until(importOpen), 'Alt+O opens Import Documents');

  console.log('\n--- A purchase register, then its GSTR-2B ---');
  await choose(files.purchase);
  assert(await until("/Purchase register/i.test((document.getElementById('di-review') || {}).innerText || '') && !!document.getElementById('di-import') && !document.getElementById('di-import').disabled", 30000), 'A purchase register is read and ready to import', (await reviewText()).slice(0, 200));
  await ev("document.getElementById('di-import').click(), true");
  assert(await until("/record\\(s\\) imported/i.test((document.getElementById('di-review') || {}).innerText || '')", 30000), 'It is imported', (await reviewText()).slice(0, 300));
  assert(await ev("!!document.getElementById('di-go-gst')"), 'After importing bills with GST, "Open the GST Portal" is offered');
  await choose(files.gstr2b);
  assert(await until("/GSTR-2B goes to the GST Portal/.test((document.getElementById('di-review') || {}).innerText || '')", 30000), 'A GSTR-2B Excel is recognised and shown as a reconciliation, not as vouchers', (await reviewText()).slice(0, 300));
  const card = await reviewText();
  assert(/Matched\s*1/i.test(card) && /In 2B, not in your books\s*1/i.test(card), 'The preview shows 1 matched (SB-77) and 1 not in your books (MV-12)', card.slice(0, 600));
  assert(/Save reconciliation to the GST Portal/.test(card), 'The button says what happens: save the reconciliation to the GST Portal');
  const before = (await get('SELECT COUNT(*) c FROM vouchers')).c;
  await ev("document.getElementById('di-import').click(), true");
  assert(await until("!!document.getElementById('di-gst-run')", 30000), 'Saved: "Open it in the GST Portal" is offered', (await reviewText()).slice(0, 300));
  assert((await get('SELECT COUNT(*) c FROM vouchers')).c === before, 'No voucher was posted from the GSTR-2B');
  await ev("document.getElementById('di-gst-run').click(), true");
  assert(await until("!document.getElementById('view-gst').classList.contains('hidden') && /Matched/.test((document.getElementById('gst-tools-out') || {}).innerText || '')", 20000), 'It opens the GST Portal with that reconciliation shown', await view());
  assert(await until("!!(document.getElementById('gst-2b-history') || {}).value", 10000), 'and the run is selected in the GST Portal’s saved runs'); // the saved-runs list loads just after the run is shown

  console.log('\n--- A sales register: its GST is in GSTR-1 ---');
  await ev("openDocImport(), true"); await until(importOpen);
  await choose(files.sales);
  assert(await until("/Sales register/i.test((document.getElementById('di-review') || {}).innerText || '') && !!document.getElementById('di-import') && !document.getElementById('di-import').disabled", 30000), 'A sales register is read');
  await ev("document.getElementById('di-import').click(), true");
  assert(await until("!!document.getElementById('di-go-gst')", 30000), 'Imported; "Open the GST Portal" offered');
  // the dashboard shows the imported sale (the figures come from the same posted vouchers)
  const tiles = async () => (await api('GET', '/api/dashboard/tiles?from=2026-04-01&date=2027-03-31', la.token)).data.profit_loss_tile.sales;
  assert(await ev("!!document.getElementById('di-go-dash')"), 'and "Open the Dashboard"');
  await ev("document.getElementById('di-go-dash').click(), true");
  const salesNow = await tiles();
  assert(await until(`(() => { const v = [...document.querySelectorAll('section[id^=view-]')].find((s) => !s.classList.contains('hidden')); const t = (document.getElementById('dash-pl-sales') || {}).textContent || ''; return v && v.id === 'view-dashboard' && t.replace(/[^0-9.]/g, '') !== '' && Math.abs(Number(t.replace(/[^0-9.]/g, '')) - ${salesNow}) < 1; })()`, 15000),
    'The Dashboard opens and its sales figure includes the imported invoice', await ev("(document.getElementById('dash-pl-sales') || {}).textContent") + ' vs ' + salesNow);
  assert(salesNow >= 10000, 'the sales total counts the ₹10,000 imported', salesNow);
  await ev("openDocImport(), true"); await until(importOpen);
  assert(await until("!!document.getElementById('di-go-gst')", 8000), 'Back in Import Documents, the result is still shown');
  await ev("document.getElementById('di-go-gst').click(), true");
  assert(await until("!document.getElementById('view-gst').classList.contains('hidden') && /Coimbatore Pumps/.test(document.getElementById('gst-b2b-tbody').innerText)", 20000), 'The GST Portal’s GSTR-1 lists the imported invoice (Coimbatore Pumps)');

  console.log('\n--- A purchase invoice PDF with no date: Needs review, then a date chosen, then posted ---');
  const undated = path.join(tmp, 'undated-bill.pdf');
  fs.writeFileSync(undated, F.makePdf([['Thangam Traders', `GSTIN: ${gstin('33', 'AAJCT4444S')}`, 'TAX INVOICE', 'Invoice No: TT-555', `Buyer: RRE ENTRIES  GSTIN ${gstin('33', 'AABCR1234F')}`, 'Taxable Value  1000.00', 'CGST @ 2.5%  25.00', 'SGST @ 2.5%  25.00', 'Grand Total  1050.00'].map((t, i) => ({ x: 40, y: 770 - i * 16, text: t }))]));
  await ev("openDocImport(), true"); await until(importOpen);
  await choose(undated);
  assert(await until("/Needs review/.test(reviewText0()) && /Date is missing/.test(reviewText0()) && !!document.querySelector('#di-review input[data-k=missing_date]')".replace(/reviewText0\(\)/g, "((document.getElementById('di-review') || {}).innerText || '')"), 30000), 'An undated bill shows "Needs review", why ("Date is missing"), and a date chooser', (await reviewText()).slice(0, 300));
  assert(/Goes to:/.test(await reviewText()) && /Input CGST 2\.5%/.test(await reviewText()), 'It says where it goes and that the 2.5% GST ledgers will be created');
  await ev("(() => { const i = document.querySelector('#di-review input[data-k=missing_date]'); i.value = '2026-11-19'; document.getElementById('di-recheck').click(); return true; })()");
  assert(await until("/Draft/.test((document.getElementById('di-review') || {}).innerText || '') && !document.getElementById('di-import').disabled", 20000), 'After choosing a date: Draft, ready to import');
  await ev("document.getElementById('di-import').click(), true");
  assert(await until("/record\\(s\\) imported/i.test((document.getElementById('di-review') || {}).innerText || '')", 30000), 'Posted');
  assert((await get("SELECT date FROM vouchers WHERE reference_no = 'TT-555'") || {}).date === '2026-11-19', 'on the chosen date');

  console.log('\n--- A draft left from earlier (read as the wrong type): Continue from Import History, Import, the Dashboard ---');
  {
    const OURS = gstin('33', 'AABCR1234F'), CUST = gstin('33', 'AAKCS5555T');
    const lines = ['RRE ENTRIES', `GSTIN: ${OURS}`, 'TAX INVOICE', 'Invoice No: RRE-TEST-INV-001', 'Invoice Date: 30-11-2026', 'Bill To: Sample Technologies', `GSTIN: ${CUST}`, 'GST Summary', 'Taxable Value  7300.00', 'CGST @ 9%  657.00', 'SGST @ 9%  657.00', 'Grand Total  8614.00', 'IFSC: DEMO0000123'];
    const buf = F.makePdf([lines.map((t, i) => ({ x: 40, y: 770 - i * 16, text: t }))]);
    const up = await new Promise((resolve, reject) => { const r = http.request(base + '/api/doc-import/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + la.token, 'Content-Type': 'application/octet-stream', 'Content-Length': buf.length, 'X-File-Name': 'RRE_Tally_Test_Sales_Invoice.pdf' } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve(JSON.parse(b))); }); r.on('error', reject); r.write(buf); r.end(); });
    const did = up.data.id;
    await api('POST', `/api/doc-import/${did}/preview`, la.token, { settings: { category: 'gst_report' } }); // as an older version left it: saved as a GST report, never imported
    const salesBefore = (await api('GET', '/api/dashboard/tiles?from=2026-04-01&date=2027-03-31', la.token)).data.profit_loss_tile.sales;
    await ev("(() => { const b = [...document.querySelectorAll('#view-doc-import button')].find((x) => /^History$/.test(x.textContent.trim())); if (b) b.click(); return !!b; })()");
    assert(await until(`!!document.querySelector('.di-cont[data-id="${did}"]')`, 10000), 'Import History offers Continue for the draft');
    await ev(`document.querySelector('.di-cont[data-id="${did}"]').click(), true`);
    assert(await until("/Sales invoice/i.test((document.getElementById('di-review') || {}).innerText || '') && !!document.getElementById('di-import') && !document.getElementById('di-import').disabled", 20000), 'Continue reads it again: a sales invoice, ready to import', (await reviewText()).slice(0, 300));
    await ev("document.getElementById('di-import').click(), true");
    assert(await until("/record\\(s\\) imported/i.test((document.getElementById('di-review') || {}).innerText || '')", 30000), 'Imported');
    const salesAfter = (await api('GET', '/api/dashboard/tiles?from=2026-04-01&date=2027-03-31', la.token)).data.profit_loss_tile.sales;
    assert(Math.abs(salesAfter - salesBefore - 7300) < 0.01, 'The dashboard\'s sales grow by the invoice\'s ₹7,300', `${salesBefore} -> ${salesAfter}`);
    await ev("document.getElementById('di-go-dash').click(), true");
    assert(await until(`(() => { const t = (document.getElementById('dash-pl-sales') || {}).textContent || ''; return Math.abs(Number(t.replace(/[^0-9.]/g, '')) - ${salesAfter}) < 1; })()`, 15000), 'and the Dashboard on screen shows it', await ev("(document.getElementById('dash-pl-sales') || {}).textContent"));
  }

  assert(errors.length === 0, 'No script errors in the page', errors.slice(0, 3).join(' | '));
  ws.close(); edge.kill();
  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
