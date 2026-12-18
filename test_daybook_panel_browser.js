process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * The Day Book options panel (TallyPrime style): every button and key, on a throw-away company in headless Microsoft Edge.
 *   node test_daybook_panel_browser.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_daybook_'));
process.env.RRE_DATA_ROOT = tmp;
delete process.env.RRE_DATA_DIR;
delete process.env.RRE_BACKUP_DIR;
for (const k of ['RRE_STT_ENDPOINT', 'RRE_STT_KEY', 'RRE_STT_PROVIDER', 'OPENAI_API_KEY']) delete process.env[k];
const { startServer } = require('./server');
const { initDb, get, run: sql } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');

let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + String(d).slice(0, 500) + ')' : ''}`); failed++; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));

async function main() {
  await initDb(); await runMigrations();
  const srv = await startServer(15300 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  const admin = createSessionToken({ id: 1, username: 'admin', role: 'Owner' });
  const api = (method, p, body, token = admin) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let json = {}; try { json = JSON.parse(b || '{}'); } catch (e) { /* not JSON */ } resolve({ status: res.statusCode, json, raw: b }); }); });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  await api('POST', '/api/auth/setup', { password: 'Setup-Pw-2026!x' }, null);
  await api('POST', '/api/auth/users', { full_name: 'Bk Admin', username: 'bk.admin', role: 'Owner', password: 'Bk-Pw-2026!x', email: 'bk@example.test' });
  let la = (await api('POST', '/api/auth/login', { username: 'bk.admin', password: 'Bk-Pw-2026!x' }, null)).json.data;
  if (la.must_change_password) { await api('POST', '/api/auth/change-password', { current_password: 'Bk-Pw-2026!x', new_password: 'Bk-Pw-2027!x' }, la.token); la = (await api('POST', '/api/auth/login', { username: 'bk.admin', password: 'Bk-Pw-2027!x' }, null)).json.data; }
  await sql("UPDATE company_info SET name = 'UI Test Traders'");
  const lid = async (name, group) => { const g = await get('SELECT id FROM account_groups WHERE name = ?', [group]); const have = await get('SELECT id FROM ledgers WHERE name = ?', [name]); return have ? have.id : (await sql("INSERT INTO ledgers (name, group_id, opening_balance, opening_balance_type) VALUES (?, ?, 0, 'Dr')", [name, g.id])).lastID; };
  const cash = await lid('Cash', 'Cash-in-hand'), rent = await lid('Office Rent', 'Indirect Expenses'), sales = await lid('Local Sales', 'Sales Accounts'), tax = await lid('Output CGST 9%', 'Duties & Taxes');
  const post = async (voucher_type, date, narration, entries) => { const r = await api('POST', '/api/vouchers', { voucher_type, date, narration, entries: entries.map(([ledger_id, d, c]) => ({ ledger_id, debit_amount: d, credit_amount: c })) }, la.token); assert(r.status < 300, `Posted ${narration}`, r.raw); };
  await post('Journal', '2026-12-01', 'alpha rent', [[rent, 500, 0], [cash, 0, 500]]);
  await post('Journal', '2026-12-05', 'beta sale with tax', [[cash, 1180, 0], [sales, 0, 1000], [tax, 0, 180]]);
  await post('Payment', '2026-12-10', 'gamma payment', [[rent, 90, 0], [cash, 0, 90]]);

  const port = 9300 + Math.floor(Math.random() * 500);
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_daybook_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
  let target = null;
  for (let i = 0; i < 50 && !target; i++) { try { target = (await getJson(`http://127.0.0.1:${port}/json/list`)).find((t) => t.type === 'page'); } catch (e) { /* starting */ } if (!target) await wait(200); }
  if (!target) { edge.kill(); console.log('Edge did not start: screen tests skipped.'); process.exit(0); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0; const waiting = new Map(); const dialogs = []; let accept = true; const errors = [];
  ws.addEventListener('message', (m) => {
    const j = JSON.parse(m.data);
    if (j.id && waiting.has(j.id)) { waiting.get(j.id)(j); waiting.delete(j.id); }
    if (j.method === 'Runtime.exceptionThrown') errors.push((j.params.exceptionDetails.exception || {}).description || j.params.exceptionDetails.text);
    if (j.method === 'Page.javascriptDialogOpening') { dialogs.push(j.params.message); ws.send(JSON.stringify({ id: ++id, method: 'Page.handleJavaScriptDialog', params: { accept } })); }
  });
  const cdp = (method, params = {}) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); return r.result && r.result.result ? r.result.result.value : undefined; };
  const until = async (expr, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await wait(150); } return false; };
  const act = async (expr, ms = 500) => { await ev(`(${expr}), true`); await wait(ms); };
  const click = (sel, ms = 500) => act(`document.querySelector(${JSON.stringify(sel)}).click()`, ms);
  const type = (sel, v) => act(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`, 100);
  const text = (sel) => ev(`(document.querySelector(${JSON.stringify(sel)}) || {}).textContent || ''`);
  const has = (re, sel = '#cb-msg') => until(`${re}.test((document.querySelector(${JSON.stringify(sel)}) || {}).textContent || '')`);
  const isOpen = () => ev("(() => { const m = document.getElementById('companyBackupModal'); return !!m && !m.classList.contains('hidden'); })()");
  await cdp('Runtime.enable'); await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  const load = async () => {
    await cdp('Page.navigate', { url: base + '/index.html' });
    await until("!!window.RREBackup && typeof appState !== 'undefined' && !!appState.ledgers && appState.ledgers.length > 0", 25000);
    await wait(2500);
  };
  await cdp('Page.navigate', { url: base + '/login.html' }); await wait(700);
  await ev(`localStorage.setItem('tally_user_session', ${JSON.stringify(JSON.stringify({ user: la.user, permissions: la.permissions, token: la.token, remember: true, login_type: la.login_type, home: la.home }))}); sessionStorage.setItem('rre_alive', '1'); true`);
  await load();

  const press = async (k, code, vk, modifiers = 0, ms = 500) => {
    await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers }); await wait(ms);
  };
  const letter = (c, ms) => press(c.toLowerCase(), 'Key' + c, c.charCodeAt(0), 0, ms);
  const fkey = (n, modifiers = 0, ms = 600) => press('F' + n, 'F' + n, 111 + n, modifiers, ms);
  const ESC = () => press('Escape', 'Escape', 27);
  const shown = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && e.getClientRects().length > 0; })()`);
  const rows = () => ev("[...document.querySelectorAll('#daybook-tbody > tr[data-vid]')].length");
  const table = () => ev("document.getElementById('daybook-tbody').innerText");
  const title = () => ev("(() => { const m = document.getElementById('daybookDialog'); return m && !m.classList.contains('hidden') ? document.getElementById('dbd-title').textContent : ''; })()");
  const books = async () => JSON.stringify([await get('SELECT COUNT(*) n, SUM(total_amount) t FROM vouchers'), await get('SELECT COUNT(*) n, SUM(debit_amount) d, SUM(credit_amount) c FROM ledger_entries')]);
  const openDay = async () => { await act("document.querySelectorAll('.modal-backdrop').forEach((m) => m.classList.add('hidden')), openReport('daybook')", 900); await act("document.getElementById('daybook-from').value = '', document.getElementById('daybook-to').value = '', loadDaybook()", 900); await act('document.activeElement && document.activeElement.blur()', 100); };
  const before = await books();

  await openDay();
  console.log('\n--- Layout ---');
  assert(await rows() === 3, 'The Day Book lists the vouchers', await table());
  assert(await shown('#db-panel') && await shown('#db-top') && await shown('#db-bottom') && !(await shown('#tally-right-sidebar')), 'Top bar, right panel and bottom bar are shown; the panel takes the place of the voucher keys');
  const labels = await ev("[...document.querySelectorAll('#db-panel .db-key')].map((b) => b.innerText.replace(/\\s+/g, ' ').trim()).join('|')");
  assert(labels === 'F2 Date|F3 Company|F4 Voucher Type|F5|F6|F7 Show Profit|F8 Columnar|F9|F10|B Basis of Values|H Change View|J Exception Reports|L Save View|F Apply Filter|Alt+F Filter Details|F12 Configure', 'The panel has the options of the reference', labels);
  assert(await ev("(() => { window.scrollTo(0, 99999); const r = document.getElementById('db-panel').getBoundingClientRect(); window.scrollTo(0, 0); return r.top < innerHeight && r.bottom > 0 && r.height > 300; })()"), 'The panel stays in view while scrolling');

  const barSeen = () => ev("(() => { const b = document.getElementById('db-bottom'); const r = b.getBoundingClientRect(); return r.width > 200 && r.bottom <= innerHeight + 1 && b.contains(document.elementFromPoint(r.left + 40, r.top + r.height / 2)); })()");
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 560, deviceScaleFactor: 1, mobile: false }); await wait(600);
  assert(await barSeen(), 'On a short window the bottom bar is on the screen without scrolling');
  await act('window.scrollTo(0, 99999)', 500);
  assert(await barSeen() && await ev("(() => { const t = [...document.querySelectorAll('#daybook-tbody tr')].pop().getBoundingClientRect(); return t.bottom <= document.getElementById('db-bottom').getBoundingClientRect().top + 1; })()"), 'and at the end of the list it covers no line');
  await act('window.scrollTo(0, 0)', 200);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }); await wait(400);

  console.log('\n--- Keys ---');
  for (const [n, t] of [[2, 'Date / Period (F2)'], [4, 'Voucher Type (F4)'], [7, 'Show Profit (F7)'], [8, 'Columnar (F8)']]) { await fkey(n, 0, 900); assert(await title() === t, `F${n} opens ${t}`, await title()); await ESC(); }
  for (const [c, t] of [['B', 'Basis of Values (B)'], ['H', 'Change View (H)'], ['L', 'Save View (L)'], ['F', 'Apply Filter (F)'], ['M', 'Share (M)']]) { await letter(c, 700); assert(await title() === t, `${c} opens ${t}`, await title()); await ESC(); }
  await press('f', 'KeyF', 70, 1, 700); assert(await title() === 'Filter Details (Alt+F)', 'Alt+F opens Filter Details', await title()); await ESC();
  for (const n of [5, 6, 9, 10]) await fkey(n, 0, 300);
  assert(await ev("appState.currentView === 'view-daybook' && !document.querySelector('.modal-backdrop:not(.hidden)')"), 'F5, F6, F9 and F10 are reserved: nothing happens');
  await fkey(3, 0, 900); assert(await shown('#companiesModal #co-list'), 'F3 opens the list of companies'); await act("document.getElementById('companiesModal').classList.add('hidden')", 200);
  await letter('J', 1500); assert(await shown('#dt-body'), 'J opens Exception Reports'); await act("document.getElementById('dataToolsModal').classList.add('hidden')", 200);
  await fkey(12, 0, 900); assert(await ev("/Day Book - Configure/.test((document.getElementById('fk-panel') || {}).textContent || '')"), 'F12 opens the Day Book configuration'); await ESC();
  await click('#daybook-search', 100); await act("document.getElementById('daybook-search').focus()", 100);
  await letter('B', 300); assert(await title() === '', 'Letters typed in the search box are left alone');
  await act('document.activeElement.blur()', 100);

  console.log('\n--- Date, voucher type, profit ---');
  await fkey(2); await act("document.getElementById('dbd-from').value = '2026-12-05', document.getElementById('dbd-to').value = ''", 100); await click('#dbd-ok', 900);
  assert(await rows() === 1 && /beta/.test(await table()), 'F2: one day shows that day', await table());
  await fkey(2); await click('#dbd-body [data-q="all"]', 900); assert(await rows() === 3, 'F2: all dates');
  await fkey(4); await click('#dbd-body [data-k="Payment"]', 900); assert(await rows() === 1 && /gamma/.test(await table()), 'F4: only Payment vouchers');
  await fkey(4); await click('#dbd-body [data-k=""]', 900); assert(await rows() === 3, 'F4: all types again');
  await fkey(7, 0, 1500); const p = await text('#dbd-body');
  assert(/Net profit/.test(p) && /₹410\.00/.test(p), 'F7 shows the profit (sales 1000 less rent 590)', p); await ESC();

  console.log('\n--- Basis, views, columns ---');
  await letter('B'); await click('#dbd-body [data-k="tax"]', 900);
  assert(await rows() === 1 && /Output CGST/.test(await table()) && !/Local Sales/.test(await table()), 'B: tax lines only', await table());
  assert(/Basis: GST/.test(await text('#db-notes')), 'and says so above the table');
  await click('#db-clear', 900); assert(await rows() === 3, 'Show everything brings it back');
  await letter('H'); await click('#dbd-body [data-k="condensed"]', 900);
  assert(await ev("document.querySelectorAll('#daybook-tbody tr.db-line').length === 0"), 'H: condensed view');
  await letter('H'); await click('#dbd-body [data-k="types"]', 900);
  assert(await ev("[...document.querySelectorAll('#daybook-tbody tr.db-type')].map((r) => r.cells[0].textContent + r.cells[1].textContent).join() === 'Journal2,Payment1'"), 'H: summary by voucher type', await table());
  await click('#daybook-tbody tr.db-type[data-type="Payment"]', 900); assert(await rows() === 1, 'a type in the summary opens its vouchers');
  await fkey(4); await click('#dbd-body [data-k=""]', 900);
  await fkey(8); await act("document.querySelectorAll('#dbd-body [data-c]').forEach((c) => { c.checked = ['date', 'voucher_no', 'sales', 'tax', 'debit'].includes(c.dataset.c); })", 100); await click('#dbd-ok', 900);
  const head1 = await ev("[...document.querySelectorAll('#daybook-table thead th')].map((t) => t.textContent).join()");
  assert(head1 === 'Date,Voucher No,Sales,GST / Tax,Debit (₹)' && await rows() === 3, 'F8: the chosen columns, one line a voucher', head1);
  await act("window.__dl = [], window.__blobs = [], URL.__c = URL.createObjectURL, URL.createObjectURL = (b) => { window.__blobs.push(b); return URL.__c(b); }, HTMLAnchorElement.prototype.__click = HTMLAnchorElement.prototype.click, HTMLAnchorElement.prototype.click = function () { if (this.download) window.__dl.push(this.download); else this.__click(); }", 100);
  await letter('E', 1200);
  const out = await ev('window.__blobs.length ? window.__blobs[window.__blobs.length - 1].text() : ""');
  assert(/"Date","Voucher No","Sales","GST \/ Tax","Debit/.test(out) && /180\.00/.test(out) && !/alpha/.test(out), 'E exports the columnar layout', out);
  await act("window.__printed = '', window.open = () => ({ document: { write: (h) => { window.__printed += h; }, close() {} }, focus() {}, print() {} })", 100);
  await letter('P', 1200);
  assert(await ev("/GST \\/ Tax/.test(window.__printed) && !/Narration/.test(window.__printed)"), 'P prints the columnar layout');
  await letter('L'); await click('#dbd-ok', 500); await ESC();
  await load(); await openDay();
  assert(await ev("[...document.querySelectorAll('#daybook-table thead th')].map((t) => t.textContent).join() === 'Date,Voucher No,Sales,GST / Tax,Debit (₹)'"), 'L: the saved view is back after a restart', await table());
  await letter('L'); await click('#dbd-forget', 1200);
  assert(await ev("document.querySelectorAll('#daybook-table thead th').length === 9 && !Object.keys(localStorage).some((k) => k.startsWith('rre-daybook-view'))"), 'and can be forgotten');

  console.log('\n--- Filters ---');
  const filter = async (set) => { await letter('F'); await act(set, 100); await click('#dbd-ok', 1200); };
  const reset = async () => { await letter('F'); await click('#dbd-reset', 1200); };
  await filter("document.getElementById('dbd-narr').value = 'gamma'"); assert(await rows() === 1, 'F: by narration'); await reset();
  await filter("document.getElementById('dbd-min').value = '100', document.getElementById('dbd-max').value = '600'"); assert(await rows() === 1 && /alpha/.test(await table()), 'F: by amount', await table()); await reset();
  await filter(`document.getElementById('dbd-ledger').value = '${rent}'`); assert(await rows() === 2, 'F: by ledger'); await reset();
  await filter("document.getElementById('dbd-side').value = 'cr'"); assert(await rows() === 3 && await ev("![...document.querySelectorAll('#daybook-tbody tr.db-line')].some((r) => /^\\s*Dr/.test(r.cells[1].textContent))"), 'F: credit lines only', await table()); await reset();
  await filter("document.getElementById('dbd-from').value = '2026-12-02', document.getElementById('dbd-to').value = '2026-12-06'"); assert(await rows() === 1, 'F: by date'); await reset();
  await act("document.getElementById('daybook-from').value = '', document.getElementById('daybook-to').value = '', loadDaybook()", 900);
  await press('f', 'KeyF', 70, 1, 700);
  await act("document.querySelector('.r-f').value = 'ledger', document.querySelector('.r-o').value = 'not', document.querySelector('.r-v').value = 'rent'", 100); await click('#dbd-ok', 900);
  assert(await rows() === 1 && /beta/.test(await table()), 'Alt+F: ledger does not contain "rent"', await table()); await click('#db-clear', 900);

  console.log('\n--- Lines ---');
  await letter('R', 700); assert(/Select a line first/.test(await text('#dbd-body')), 'R with nothing selected says what to do'); await ESC();
  await press('ArrowDown', 'ArrowDown', 40);
  assert(await ev("document.querySelectorAll('#daybook-tbody tr.db-selected').length === 1"), 'The arrow keys select a line');
  await letter('R', 900); assert(await rows() === 2 && !/gamma/.test(await table()), 'R removes the line from view', await table());
  assert(/1 line\(s\) removed/.test(await text('#db-notes')) && await books() === before, 'and nothing in the books changed');
  await letter('U', 900); assert(await rows() === 3 && /gamma/.test(await table()), 'U restores it');
  accept = false; await press('x', 'KeyX', 88, 1, 900);
  assert(dialogs.some((d) => /Cancel voucher/.test(d)), 'Alt+X asks before cancelling', dialogs.join('|'));
  const n = dialogs.length; await click('#db-bottom [data-db="Alt+X"]', 900);
  assert(dialogs.length === n + 1, 'the Cancel Vch button asks too');
  await openDay();
  assert(await rows() === 3 && await books() === before, 'Declined: nothing is cancelled');
  accept = true; await press('ArrowDown', 'ArrowDown', 40); await press('x', 'KeyX', 88, 1, 2000);
  assert((await get("SELECT COUNT(*) n FROM vouchers WHERE reference_no LIKE 'Reversal of %'")).n === 1 && (await get('SELECT COUNT(*) n FROM vouchers')).n === 4, 'Confirmed: a reversal entry is posted and the original stays', await books());
  await click('#db-top [data-db="F1"]', 700); assert(await shown('#helpMenuModal'), 'F1 in the top bar opens Help'); await act("closeModal('helpMenuModal')", 300);
  await act("window.__dl = [], HTMLAnchorElement.prototype.click = function () { if (this.download) window.__dl.push(this.download); }", 100);
  await click('#db-top [data-db="M"]', 500); await click('#dbd-file', 1200);
  assert(await ev("window.__dl.includes('day-book.csv')"), 'Share: the CSV file is saved');
  await act('window.__shot = 1', 100);
  if (process.env.SHOT) { const r = await cdp('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(process.env.SHOT, Buffer.from(r.result.data, 'base64')); }
  await act("showGateway()", 700);
  assert(!(await shown('#db-panel')) && await shown('#tally-right-sidebar'), 'Leaving the Day Book brings the usual keys back');
  await fkey(8, 0, 900);
  assert(await ev("appState.currentView === 'view-voucher' && appState.currentVoucherType === 'Sales'"), 'and F8 is Sales again outside the Day Book');
  assert(errors.length === 0, 'No script errors', errors.join(' | '));

  console.log(`\n${passed} passed, ${failed} failed`);
  ws.close(); edge.kill(); process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
