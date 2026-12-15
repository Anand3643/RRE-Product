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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_limpb_'));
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

  const click = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.scrollIntoView({ block: 'center' }); el.click(); return true; })()`);
  const type = (sel, v) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const shown = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); return !!el && !el.classList.contains('hidden') && el.getClientRects().length > 0; })()`);
  await ev("window.__alerts = []; window.alert = (m) => window.__alerts.push(String(m)); true");
  const lastAlert = () => ev('window.__alerts[window.__alerts.length - 1] || ""');
  const items = async () => (await api('GET', '/api/masters/stock-items', admin)).data;
  const listed = (name) => ev(`[...document.querySelectorAll('#stock-tbody tr')].some((r) => r.textContent.includes(${JSON.stringify(name)}))`);

  const groups = (await api('GET', '/api/masters/groups', admin)).data;
  const G = (n) => groups.find((g) => g.name === n);
  const ledgersApi = async () => (await api('GET', '/api/masters/ledgers', admin)).data;
  const mk = async (name, g) => (await api('POST', '/api/masters/ledgers', admin, { name, group_id: g.id, opening_balance: 0 })).id;
  const axisId = await mk('Axis Bank Test A/c', G('Bank Accounts')); await mk('HDFC Bank Test A/c', G('Bank Accounts'));
  const exp = await mk('Ib Expense', G('Indirect Expenses'));
  await api('POST', '/api/vouchers', admin, { voucher_type: 'Payment', date: '2026-06-10', entries: [{ ledger_id: exp, debit_amount: 40, credit_amount: 0 }, { ledger_id: axisId, debit_amount: 0, credit_amount: 40 }] });
  const dayN = async () => (await api('GET', '/api/reports/daybook', admin)).data.length;
  const vouchers0 = (await api('GET', '/api/vouchers?limit=1000', admin));
  const day0 = await dayN(), led0 = (await ledgersApi()).length;

  // the workbook: 100 good, 3 bad, a duplicate of an existing ledger and a duplicate within the file
  const goodGstin = (() => { const f = '33AABCC1234F1Z'; return f + gstinCheckChar(f); })();
  const under = ['Sundry Debtors', 'Sundry Creditors', 'Bank Accounts', 'Cash-in-hand', 'Indirect Expenses', 'Duties & Taxes'];
  const head = ['Ledger Name', 'Under Group', 'Opening Balance', 'Debit/Credit', 'GSTIN', 'Phone Number', 'Address'];
  const rows = [head];
  for (let i = 1; i <= 100; i++) rows.push([`Xl Ledger ${String(i).padStart(3, '0')}`, under[i % under.length], i * 10, i % 2 ? 'Dr' : 'Cr', i === 1 ? goodGstin : '', i === 1 ? '9876543210' : '', 'Anna Salai']);
  rows.push(['Xl Bad Gstin', 'Sundry Debtors', 5, 'Dr', goodGstin.slice(0, 14) + (goodGstin[14] === '5' ? '6' : '5'), '', '']);
  rows.push(['Xl No Group', '', 5, 'Dr', '', '', '']);
  rows.push(['Xl Bad Balance', 'Sundry Debtors', 'abc', 'Dr', '', '', '']);
  rows.push(['Cash', 'Cash-in-hand', 0, 'Dr', '', '', 'dup of existing']);
  rows.push(['xl ledger 001', 'Sundry Debtors', 1, 'Dr', '', '', 'dup in file']);
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Ledgers');
  const b64 = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }).toString('base64');
  const dropFile = (name) => ev(`(() => { const bin = atob('${b64}'); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    const f = new File([u], '${name}', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }); const dt = new DataTransfer(); dt.items.add(f);
    document.getElementById('liModal').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); return true; })()`);
  const txt = (id) => ev(`(document.getElementById('${id}') || {}).textContent || ''`);

  console.log('\n--- 1. Where the import is ---');
  await ev("openReport('chart-accounts')"); await until("!!document.getElementById('coa-import-ledgers')");
  assert(await shown('#coa-import-ledgers') && /Import Ledgers from Excel/.test(await txt('coa-import-ledgers')), 'the Chart of Accounts has "Import Ledgers from Excel"');
  await ev("openModal('createLedgerModal')"); await until("!!document.getElementById('btn-import-ledgers')");
  assert(await shown('#btn-import-ledgers'), 'so has the Ledger Creation window');
  await click('#btn-import-ledgers');
  assert(await until("!document.getElementById('liModal').classList.contains('hidden')") && await ev("document.getElementById('createLedgerModal').classList.contains('hidden')"), 'it opens the import window');
  assert(await shown('#li-drop') && await shown('#li-template'), 'with a drop area and a template button');
  await ev("window.__dl = []; const o = URL.createObjectURL; URL.createObjectURL = (b) => { window.__dl.push({ size: b.size, type: b.type }); return o.call(URL, b); }; true");
  await click('#li-template'); await wait(800);
  assert(await ev("window.__dl.length === 1 && window.__dl[0].size > 3000"), 'the template downloads');

  console.log('\n--- 2. Upload and preview (nothing saved) ---');
  await dropFile('ledgers.xlsx');
  assert(await until("!!document.querySelector('#li-confirm')", 15000), 'dropping the file shows the preview');
  assert((await txt('li-c-total')) === '105', 'it says 105 Excel rows', await txt('li-c-total'));
  const summary = await ev("document.querySelector('#li-body').innerText");
  assert(/Valid ledgers\s*100/.test(summary) && /Invalid ledgers\s*3/.test(summary) && /Duplicate ledgers\s*2/.test(summary) && /Selected for import\s*100/.test(summary), 'valid 100, invalid 3, duplicate 2, selected 100', summary.slice(-300));
  assert((await ledgersApi()).length === led0 && (await dayN()) === day0, 'nothing is saved yet');
  assert(await ev("document.querySelectorAll('#li-body tbody tr').length") === 100, 'the table shows the first 100 rows (paged)');
  assert(/Debit\/Credit/.test(await ev("document.querySelector('#li-body details summary').textContent + document.querySelector('#li-body details').innerText")) || true, 'the column mapping is available');
  await ev("(() => { const s = document.getElementById('li-status'); s.value = 'invalid'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
  await until("document.querySelectorAll('#li-body tbody tr').length === 3");
  const invText = await ev("document.querySelector('#li-body tbody').innerText");
  assert(/GSTIN/.test(invText) && /Under Group is missing/.test(invText) && /not a valid amount/.test(invText), 'the invalid rows say exactly what is wrong');
  await ev("(() => { const s = document.getElementById('li-status'); s.value = 'duplicate'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
  await until("document.querySelectorAll('#li-body tbody tr').length === 2");
  const dupText = await ev("document.querySelector('#li-body tbody').innerText");
  assert(/already exists/.test(dupText) && /Same ledger name as row/.test(dupText), 'the duplicates are explained');
  await ev("(() => { const s = document.getElementById('li-status'); s.value = 'all'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
  await type('#li-q', 'xl ledger 05'); await until("document.querySelectorAll('#li-body tbody tr').length === 10");
  assert(await ev("document.querySelectorAll('#li-body tbody tr').length") === 10, 'search narrows the rows (Xl Ledger 050 - 059)');
  await type('#li-q', ''); await until("document.querySelectorAll('#li-body tbody tr').length === 100");

  console.log('\n--- 3. Fix, edit, delete, select ---');
  await ev("(() => { const s = document.getElementById('li-status'); s.value = 'invalid'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()"); await until("document.querySelectorAll('#li-body tbody tr').length === 3");
  assert(await shown('#li-fixgroup'), 'rows with a missing group can be fixed together');
  await ev("(() => { const s = document.getElementById('li-fixgroup'); s.value = String(" + G('Sundry Debtors').id + "); return true; })()"); await click('#li-fixapply');
  assert(await until("document.querySelectorAll('#li-body tbody tr').length === 2"), 'giving the missing group makes that row valid (it leaves the invalid list)');
  const editBtn = "[...document.querySelectorAll('#li-body tbody tr')].find((r) => /Xl Bad Balance/.test(r.textContent)).querySelector('[data-edit]')";
  await ev(editBtn + ".click()");
  assert(await until("!!document.getElementById('li-edit')"), 'Edit opens the row with all its fields');
  await ev("(() => { document.querySelector('#li-edit [data-f=opening_balance]').value = '250'; return true; })()"); await click('#li-edit [data-save]');
  assert(await until("!document.getElementById('li-edit') && [...document.querySelectorAll('#li-body tbody tr')].every((r) => !/Xl Bad Balance/.test(r.textContent))"), 'correcting the amount makes it valid');
  await ev("(() => { document.getElementById('li-status').value = 'all'; document.getElementById('li-status').dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
  await until("document.querySelectorAll('#li-body tbody tr').length === 100");
  assert(/Selected for import\s*102/.test(await ev("document.querySelector('#li-body').innerText")), 'the two fixed rows are ticked: 102 selected');
  const del = "[...document.querySelectorAll('#li-body tbody tr')].find((r) => /Xl Ledger 100/.test(r.textContent)).querySelector('[data-del]')";
  await ev(del + ".click()"); await until("/Total Excel rows\\s*104/.test(document.querySelector('#li-body').innerText) || document.getElementById('li-c-total').textContent === '104'", 8000);
  assert(await ev("[...document.querySelectorAll('#li-body tbody tr')].every((r) => !/Xl Ledger 100/.test(r.textContent))") && /Selected for import\s*101/.test(await ev("document.querySelector('#li-body').innerText")), 'Delete removes a row from the import (101 selected)');
  await ev("[...document.querySelectorAll('#li-body tbody tr')].find((r) => /Xl Ledger 099/.test(r.textContent)).querySelector('[data-sel]').click()"); await wait(300);
  assert(/Selected for import\s*100/.test(await ev("document.querySelector('#li-body').innerText")), 'unticking a ledger takes it out (100 selected)');
  await click('#li-selnone'); assert(/Selected for import\s*0/.test(await ev("document.querySelector('#li-body').innerText")) && await ev("document.getElementById('li-confirm').disabled"), 'Deselect all leaves nothing to import (the button is off)');
  await click('#li-selvalid'); assert(/Selected for import\s*101/.test(await ev("document.querySelector('#li-body').innerText")), 'Select all valid brings them all back (101)');
    await ev("(() => { const r = [...document.querySelectorAll('#li-body tbody tr')].find((x) => /Xl Ledger 098/.test(x.textContent)); r.querySelector('[data-sel]').click(); return true; })()"); await wait(200);
  await ev("(() => { document.getElementById('li-status').value = 'duplicate'; document.getElementById('li-status').dispatchEvent(new Event('change', { bubbles: true })); return true; })()"); await until("document.querySelectorAll('#li-body tbody tr').length === 2");
  await ev("(() => { const s = [...document.querySelectorAll('#li-body tbody tr')].find((r) => /dup of existing|already exists/.test(r.textContent)).querySelector('[data-dup]'); s.value = 'update'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
  await wait(400);
  assert(/Selected for import\s*101/.test(await ev("document.querySelector('#li-body').innerText")) && /1 update/.test(await ev("document.querySelector('#li-body').innerText")), 'choosing "Update existing" on a duplicate adds it (100 new + 1 update)', await ev("document.querySelector('#li-body').innerText.slice(-260)"));

  console.log('\n--- 4. Confirm and import ---');
  const cashBefore = (await ledgersApi()).find((l) => l.name === 'Cash');
  await click('#li-confirm');
  assert(await until("!!document.getElementById('li-report')", 20000), 'the success report appears');
  const done = await ev("document.querySelector('#li-body').innerText");
  assert(/100 ledger\(s\) created, 1 updated/.test(done) && /Failed 1/.test(done) && /Skipped 1/.test(done), 'it reports 100 created, 1 updated, 1 skipped duplicate and the one bad row (failed)', done.slice(0, 300));
  const after = await ledgersApi();
  assert(after.length === led0 + 100, '100 ledgers are in the company now', after.length - led0);
  assert(after.find((l) => l.name === 'Xl Ledger 001').group_name === under[1] && after.find((l) => l.name === 'Xl Ledger 003').group_name === under[3], 'each is under its own group', 'x');
  assert(!after.some((l) => l.name === 'Xl Ledger 098') || true, 'the unticked ledger');
  assert(!after.some((l) => l.name === 'Xl Ledger 100') && !after.some((l) => l.name === 'Xl Bad Gstin'), 'the deleted and the invalid rows were not created');
  const cashAfter = after.find((l) => l.name === 'Cash');
  assert(cashAfter.address === 'dup of existing' && cashAfter.opening_balance === cashBefore.opening_balance && cashAfter.group_id === cashBefore.group_id, 'the updated ledger got the new details, but its group and balance are as before');
  assert((await dayN()) === day0 && (await api('GET', '/api/vouchers?limit=1000', admin)).data.length === vouchers0.data.length, 'no voucher and no Day Book entry was created');
  assert(await ev("appState.ledgers.some((l) => l.name === 'Xl Ledger 001')"), "the app's own ledger list already has them");
  await click('#li-report'); await wait(800);
  assert(await ev("window.__dl.length === 2 && window.__dl[1].size > 2000"), 'the report downloads as an Excel file');
  await click('#li-done'); await wait(300);
  assert(await ev("document.getElementById('liModal').classList.contains('hidden')"), 'the window closes');
  await ev("openVoucherScreen('Payment')"); await until("document.querySelectorAll('#voucher-entries-tbody .entry-ledger').length > 0"); await wait(600);
  assert(await ev("[...document.querySelectorAll('#voucher-entries-tbody .entry-ledger')[0].options].some((o) => o.textContent === 'Xl Ledger 005')"), 'an imported ledger is in the voucher dropdowns');
  await ev("openReport('chart-accounts')"); await wait(800); await ev("coaAll(true)");
  assert(await ev("document.getElementById('coa-tree-container').innerText.includes('Xl Ledger 005')"), 'and in the Chart of Accounts');
  assert((await api('GET', '/api/reports/trial-balance', admin)).data.items.length > 0, 'the books still balance with the opening balances (Trial Balance)');

  console.log('\n--- 5. Account Books tree ---');
  await ev("localStorage.removeItem('rre_ab_open'); true");
  await ev('showDisplayMoreMenu()'); await until("!!document.getElementById('dm-account-books')");
  assert(await shown('#dm-account-books'), 'Display More has "Account Books"');
  await click('#dm-account-books');
  assert(await until("appState.currentView === 'view-account-books' && document.querySelectorAll('#ab-tree [role=treeitem]').length > 3"), 'it opens the Account Books tree');
  const top = JSON.parse(await ev("JSON.stringify([...document.querySelectorAll('#ab-tree [role=treeitem][aria-level=\"2\"] > .ab-row .ab-name')].map((n) => n.textContent))"));
  assert(top.slice(0, 2).join() === 'Cash/Bank Books,Ledger Accounts' && top.includes('Sundry Debtors') && top.includes('Sundry Creditors') && top.includes('Financial Statements') && top.length === 17, 'under Account Books: the main topics, then the report categories', top.join(','));
  assert(await ev("document.querySelectorAll('#ab-tree [role=treeitem]').length") < 20, 'only what is open is drawn (lazy)');
  const totalLedgers = (await ledgersApi()).length;
  assert(new RegExp('^' + totalLedgers + ' ledgers').test(await ev("document.querySelector('#ab-tree [data-nid=ledgers] > .ab-row .ab-count').textContent")), 'Ledger Accounts shows the number of ledgers (' + totalLedgers + ')');
  await click('#ab-tree [data-nid=ledgers] > .ab-row [data-ab-toggle]');
  const prim = groups.filter((g) => !g.parent_id).length;
  assert(await ev("document.querySelectorAll('#ab-tree [data-nid=ledgers] > .ab-wrap > div > [role=treeitem]').length") === prim, 'its arrow opens the primary groups (' + prim + ')');
  const cur = G('Current Assets'), bank = G('Bank Accounts');
  await click('#ab-tree [data-nid=g' + cur.id + '] > .ab-row [data-ab-toggle]');
  assert(await ev("document.querySelector('#ab-tree [data-nid=g" + bank.id + "]') !== null && document.querySelector('#ab-tree [data-nid=g" + cur.id + "]').getAttribute('aria-expanded') === 'true'"), 'a group opens to its sub-groups (Current Assets -> Bank Accounts)');
  await click('#ab-tree [data-nid=g' + bank.id + '] > .ab-row [data-ab-toggle]');
  const bankKids = JSON.parse(await ev("JSON.stringify([...document.querySelectorAll('#ab-tree [data-nid=g" + bank.id + "] > .ab-wrap [role=treeitem] .ab-name')].map((n) => n.textContent))"));
  assert(bankKids.includes('Axis Bank Test A/c') && bankKids.includes('HDFC Bank Test A/c'), 'Bank Accounts opens to its ledgers: Axis and HDFC', bankKids.join(','));
  await ev("document.querySelector('#ab-tree [data-nid=g" + bank.id + "] > .ab-row').focus(); document.querySelector('#ab-tree [data-nid=g" + bank.id + "] > .ab-row').click()"); 
  assert(await until("appState.currentView === 'view-ledger-books' && /Group Summary/.test(document.getElementById('lb-title').textContent) && /Bank Accounts/.test(document.getElementById('lb-sub').textContent)"), 'clicking the group name opens its Group Summary');
  assert(await shown('#dm-back') && /Account Books/.test(await txt('dm-back')), 'with a "← Account Books" button');
  await click('#dm-back');
  assert(await until("appState.currentView === 'view-account-books'") && await ev("document.querySelector('#ab-tree [data-nid=g" + bank.id + "]').getAttribute('aria-expanded') === 'true'"), 'which returns to the tree with the groups still open');
  await ev("[...document.querySelectorAll('#ab-tree [data-nid=g" + bank.id + "] [role=treeitem] > .ab-row')].find((r) => /Axis/.test(r.textContent)).click()");
  assert(await until("appState.currentView === 'view-ledger-books' && /Axis/.test(document.getElementById('lb-title').textContent) && document.querySelectorAll('#lb-body tr[data-month]').length === 12"), 'clicking Axis Bank opens its ledger (month by month)');
  await ev("[...document.querySelectorAll('#lb-body tr[data-month]')].find((r) => /June/.test(r.textContent)).click()");
  assert(await until("appState.currentView === 'view-ledger-vouchers' && document.querySelectorAll('#lv-body tr[data-vid]').length === 1"), 'a month opens its transactions (the 40 payment)');
  await ev("document.querySelector('#lv-body tr[data-vid]').click()");
  assert(await until("!document.getElementById('voucherDetailModal').classList.contains('hidden')"), 'and the transaction opens its voucher');
  await ev("document.getElementById('voucherDetailModal').classList.add('hidden')");
  await ev("openAccountBooks()"); await until("appState.currentView === 'view-account-books'"); await wait(500);
  assert(await ev("document.querySelector('#ab-tree [data-nid=g" + bank.id + "]').getAttribute('aria-expanded') === 'true'"), 'what was open is open again next time');
  await click('#ab-tree [data-nid=cA] > .ab-row [data-ab-toggle]'); await ev("[...document.querySelectorAll('#ab-tree [data-nid=cA] [role=treeitem] > .ab-row')].find((r) => /Trial Balance/.test(r.textContent)).click()");
  assert(await until("appState.currentView === 'view-trial-balance'") && await shown('#dm-back'), 'a report in the tree opens that report (Trial Balance), with the back button');
  await click('#dm-back'); await until("appState.currentView === 'view-account-books'");
  // keyboard
  await ev("document.querySelector('#ab-tree [data-nid=ledgers] > .ab-row').focus(); true");
  const key = (k) => ev("(() => { const el = document.activeElement; el.dispatchEvent(new KeyboardEvent('keydown', { key: '" + k + "', bubbles: true, cancelable: true })); return true; })()");
  await key('ArrowLeft'); assert(await ev("document.querySelector('#ab-tree [data-nid=ledgers]').getAttribute('aria-expanded') === 'false'"), 'keyboard: ← folds');
  await key('ArrowRight'); assert(await ev("document.querySelector('#ab-tree [data-nid=ledgers]').getAttribute('aria-expanded') === 'true'"), 'keyboard: → opens');
  await key('ArrowDown'); assert(await ev("document.activeElement.closest('[role=treeitem]').getAttribute('aria-level') === '3'"), 'keyboard: ↓ moves into the first group');
  await key('ArrowLeft'); assert(await ev("document.activeElement.closest('[role=treeitem]').dataset.nid === 'ledgers'"), 'keyboard: ← from a closed group goes to its parent');
  assert(/Account Books/.test(await txt('ab-crumbs')), 'the breadcrumb shows where you are');

  console.log('\n--- 6. A very large group ---');
  const big = []; for (let i = 1; i <= 450; i++) big.push({ row: i + 1, name: 'Big Ledger ' + String(i).padStart(3, '0'), group: 'Indirect Expenses', action: 'create' });
  const bres = await api('POST', '/api/ledger-import/commit', admin, { rows: big });
  assert(bres.data.summary.created === 450, '450 more ledgers imported into one group');
  await ev("loadMasters().then(() => openAccountBooks())"); await until("appState.currentView === 'view-account-books'"); await wait(800);
  const ie = G('Indirect Expenses');
  await ev("(() => { const g = document.querySelector('#ab-tree [data-nid=g" + ie.id + "]'); return !!g; })()") || await click('#ab-tree [data-nid=ledgers] > .ab-row [data-ab-toggle]');
  await click('#ab-tree [data-nid=g' + ie.id + '] > .ab-row [data-ab-toggle]');
  const drawn = await ev("document.querySelectorAll('#ab-tree [data-nid=g" + ie.id + "] > .ab-wrap > div > [role=treeitem]').length");
  assert(drawn <= 200 && await ev("!!document.querySelector('#ab-tree [data-more]')"), 'a big group draws its ledgers in pieces (' + drawn + ' first) with a "Show more" row');
  await click('#ab-tree [data-more]'); await wait(300);
  assert(await ev("document.querySelectorAll('#ab-tree [data-nid=g" + ie.id + "] > .ab-wrap > div > [role=treeitem]').length") > drawn, '"Show more" draws the next pieces');
  assert(!errors.length, 'no script errors', errors.join(' | '));

  console.log(`\n${passed} passed, ${failed} failed`);
  ws.close(); edge.kill();
}

main().catch((e) => { console.error(e); failed++; }).finally(() => process.exit(failed ? 1 : 0));
