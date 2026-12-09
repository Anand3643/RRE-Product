process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * Ledger selection, voucher workflow, stock creation inside a voucher, categorised Display More and bank ledger drill-down:
 * only real ledgers in voucher lists (new ones at once); the voucher screen stays open after saving with the next number and a clean form;
 * "+ Create New Stock Item" inside a Sales / Purchase line; Display More categories; Bank Accounts -> Axis -> only Axis's vouchers -> the voucher.
 * Skips (exit 0) when Edge is not installed.   node test_workflow_browser.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_workflowb_'));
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

  const group = async (name) => (await api('GET', '/api/masters/groups', admin)).data.find((g) => g.name === name);
  const bankG = await group('Bank Accounts'), debtG = await group('Sundry Debtors'), expG = await group('Indirect Expenses');
  const mkLedger = async (name, g, ob) => (await api('POST', '/api/masters/ledgers', admin, { name, group_id: g.id, opening_balance: ob || 0, opening_balance_type: 'Dr' }));
  const axis = await mkLedger('Axis Bank Test A/c', bankG, 1000), sbi = await mkLedger('SBI Test A/c', bankG, 500), cust = await mkLedger('Wf Customer', debtG), exp = await mkLedger('Wf Expense', expG);
  const axisId = axis.id || axis.ledger_id, sbiId = sbi.id || sbi.ledger_id, custId = cust.id || cust.ledger_id, expId = exp.id || exp.ledger_id;
  const post = async (voucher_type, date, dr, cr, amt, party) => (await api('POST', '/api/vouchers', admin, { voucher_type, date, party_ledger_id: party || undefined, entries: [{ ledger_id: dr, debit_amount: amt, credit_amount: 0 }, { ledger_id: cr, debit_amount: 0, credit_amount: amt }] })).json || {};
  const vA = [];
  for (const [t, d, dr, cr, a] of [['Receipt', '2026-05-05', axisId, custId, 700], ['Payment', '2026-06-10', expId, axisId, 200], ['Contra', '2026-07-15', sbiId, axisId, 100], ['Journal', '2026-08-01', axisId, expId, 50], ['Receipt', '2026-08-20', sbiId, custId, 300]]) {
    const r = await api('POST', '/api/vouchers', admin, { voucher_type: t, date: d, entries: [{ ledger_id: dr, debit_amount: a, credit_amount: 0 }, { ledger_id: cr, debit_amount: 0, credit_amount: a }] });
    assert(r && (r.id || (r.data && r.data.id) || r.success), 'seed ' + t + ' posted', JSON.stringify(r).slice(0, 200)); vA.push(r);
  }

  console.log('\n--- 1. Only real ledgers in voucher lists ---');
  await ev("loadMasters()"); await wait(800);
  await ev("openVoucherScreen('Payment')"); await until("document.querySelectorAll('#voucher-entries-tbody .entry-ledger').length > 0"); await wait(600);
  const groupNames = JSON.parse(await ev("JSON.stringify(appState.groups.map((g) => g.name.toLowerCase()))"));
  const optTexts = async () => JSON.parse(await ev("JSON.stringify([...document.querySelectorAll('#voucher-entries-tbody .entry-ledger option, #v-party-ledger option')].map((o) => o.textContent.trim()))"));
  let opts = await optTexts();
  assert(opts.length > 5 && !opts.some((t) => groupNames.includes(t.toLowerCase())), 'no group name (Bank Accounts, Sundry Debtors ...) is offered as an account', opts.filter((t) => groupNames.includes(t.toLowerCase())).join(','));
  assert(opts.includes('Axis Bank Test A/c') && !opts.some((t) => /\(.+\)$/.test(t) && /Axis|Wf /.test(t)), 'ledgers are listed by name (without the group)');
  const lateG = await mkLedger('Wf Late Ledger', expG);
  await ev("loadMasters().then(() => refreshVoucherSelects())"); await wait(900);
  assert((await optTexts()).includes('Wf Late Ledger'), 'a ledger created meanwhile is in the voucher lists at once');
  await ev("openVoucherScreen('Contra')"); await wait(800);
  const contra = JSON.parse(await ev("JSON.stringify([...document.querySelectorAll('#c-from option, #c-to option')].map((o) => o.textContent.trim()))"));
  assert(contra.includes('Axis Bank Test A/c') && !contra.some((t) => groupNames.includes(t.toLowerCase())) && !contra.some((t) => /\(Bank Accounts\)/.test(t)), 'Contra lists only bank / cash ledgers by name');

  console.log('\n--- 2. The voucher screen stays open after saving ---');
  await ev("openVoucherScreen('Payment')"); await until("document.querySelectorAll('#voucher-entries-tbody tr').length >= 2"); await wait(500);
  const fillPay = (amt, note) => ev(`(() => {
    const rows = [...document.querySelectorAll('#voucher-entries-tbody tr')];
    const dr = rows.find((r) => r.querySelector('.entry-type').value === 'Dr'), cr = rows.find((r) => r.querySelector('.entry-type').value === 'Cr');
    const setSel = (el, v) => { el.value = String(v); el.dispatchEvent(new Event('change', { bubbles: true })); };
    setSel(dr.querySelector('.entry-ledger'), ${expId}); setSel(cr.querySelector('.entry-ledger'), ${axisId});
    const f = (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
    f(dr.querySelector('.entry-dr'), ${amt}); f(cr.querySelector('.entry-cr'), ${amt}); document.getElementById('v-narration').value = '${note}'; return true; })()`);
  const saveNow = async () => { const n0 = await ev('window.__alerts.length'); await ev("document.getElementById('form-voucher').requestSubmit(), true"); await until('window.__alerts.length > ' + n0, 8000); await wait(900); };
  const no1 = await ev("document.getElementById('v-no').value");
  await fillPay(11, 'first'); await saveNow();
  assert(/ACCEPTED/.test(await lastAlert()), 'the first Payment is accepted', await lastAlert());
  assert((await ev('appState.currentView')) === 'view-voucher', 'the voucher screen stays open after saving');
  const no2 = await ev("document.getElementById('v-no').value");
  assert(no1 && no2 && no1 !== no2, 'the next voucher number is already on screen (' + no1 + ' -> ' + no2 + ')');
  assert((await ev("document.getElementById('v-narration').value")) === '' && (await ev("[...document.querySelectorAll('#voucher-entries-tbody .entry-dr, #voucher-entries-tbody .entry-cr')].every((i) => !Number(i.value))")), 'the previous narration and amounts are cleared');
  assert(await ev("!!document.getElementById('btn-new-voucher') && /New Voucher/.test(document.getElementById('btn-new-voucher').textContent) && /Exit/.test(document.querySelector('#form-voucher button[onclick=\"showGateway()\"]').textContent)"), 'the screen has a "+ New Voucher" button and a separate Exit button');
  await fillPay(22, 'second'); await saveNow();
  const no3 = await ev("document.getElementById('v-no').value");
  const pays = (await api('GET', '/api/reports/daybook?type=Payment', admin)).data;
  const mine = pays.filter((v) => ['first', 'second'].includes(v.narration));
  assert(mine.length === 2 && mine.map((v) => Number(v.total_amount)).sort().join() === '11,22' && new Set(mine.map((v) => v.voucher_no)).size === 2, 'two consecutive vouchers were saved separately (11 and 22), not duplicated', JSON.stringify(mine.map((v) => [v.voucher_no, v.total_amount])));
  assert(no3 !== no2 && no3 !== no1, 'the number moves on again after the second save (' + no3 + ')');
  await fillPay(33, 'typed'); await ev("window.confirm = () => true; document.getElementById('btn-new-voucher').click()"); await wait(700);
  assert((await ev("document.getElementById('v-narration').value")) === '' && (await ev('appState.currentView')) === 'view-voucher', '"+ New Voucher" clears the form');

  console.log('\n--- 3. + Create New Stock Item inside a Sales voucher ---');
  const stockBefore = (await api('GET', '/api/masters/stock-items', admin)).data.length;
  await ev("openVoucherScreen('Sales')"); await until("document.querySelectorAll('#invoice-items-tbody tr').length > 0"); await wait(600);
  assert(await shown('#btn-create-stock-item') && /Create New Stock Item/.test(await ev("document.getElementById('btn-create-stock-item').textContent")), 'Sales shows "+ Create New Stock Item"');
  assert(await ev("[...document.querySelectorAll('#invoice-items-tbody .item-select')[0].options].some((o) => /Create New Stock Item/.test(o.textContent))"), 'the item list has a "+ Create New Stock Item" choice');
  await ev("(() => { const s = document.querySelector('#invoice-items-tbody .item-select'); s.value = '__new__'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
  assert(await until("!document.getElementById('createStockModal').classList.contains('hidden')"), 'choosing it opens the stock item window over the voucher');
  assert((await ev('appState.currentView')) === 'view-voucher', 'the voucher is still the screen behind it');
  assert(await ev("['m-item-name','m-item-group','m-item-uom','m-item-opqty','m-item-oprate','m-item-gst','m-item-hsn','m-item-cost','m-item-price'].every((i) => !!document.getElementById(i))"), 'the window has name, group, UoM, opening qty / rate, GST, HSN, purchase and sales rate');
  await type('#m-item-name', 'Wf Valve Kit'); await type('#m-item-price', '250'); await type('#m-item-cost', '180'); await type('#m-item-gst', '12'); await type('#m-item-hsn', '84814000'); await type('#m-item-opqty', '10'); await type('#m-item-oprate', '170');
  await click('#createStockModal button[type=submit]');
  assert(await until("document.getElementById('createStockModal').classList.contains('hidden')"), 'saving closes the window');
  const made = (await api('GET', '/api/masters/stock-items', admin)).data.find((i) => i.name === 'Wf Valve Kit');
  assert(made && (await api('GET', '/api/masters/stock-items', admin)).data.length === stockBefore + 1 && made.standard_price === 250 && made.standard_cost === 180, 'the item is saved permanently in the stock master', JSON.stringify(made));
  assert(await ev("(() => { const s = document.querySelector('#invoice-items-tbody .item-select'); return s.value === '" + (made && made.id) + "' && Number(document.querySelector('#invoice-items-tbody .item-rate').value) === 250; })()"), 'it is on the voucher line with its sales rate (250)');
  await ev("(() => { const q = document.querySelector('#invoice-items-tbody .item-qty'); q.value = '3'; q.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
  assert(/750/.test(await ev("document.querySelector('#invoice-items-tbody .item-amount').textContent")), 'quantity 3 x 250 updates the line amount (750)');
  await ev("(() => { const s = document.getElementById('v-party-ledger'); s.value = '" + custId + "'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
  await saveNow();
  assert(/ACCEPTED/.test(await lastAlert()) && (await ev('appState.currentView')) === 'view-voucher', 'the Sales voucher with the new item is accepted and the screen stays open', await lastAlert());
  const inv = (await api('GET', '/api/inv/items', admin)); 
  assert(JSON.stringify(inv).includes('Wf Valve Kit'), 'the item is in the Inventory item list');
  await ev("openVoucherScreen('Purchase')"); await until("document.querySelectorAll('#invoice-items-tbody tr').length > 0"); await wait(700);
  assert(await ev("[...document.querySelector('#invoice-items-tbody .item-select').options].some((o) => o.textContent === 'Wf Valve Kit')"), 'the new item is in a Purchase voucher too');
  await click('#btn-create-stock-item'); await until("!document.getElementById('createStockModal').classList.contains('hidden')");
  await type('#m-item-name', 'Wf Gasket'); await type('#m-item-price', '90'); await type('#m-item-cost', '60');
  await click('#createStockModal button[type=submit]'); await until("document.getElementById('createStockModal').classList.contains('hidden')"); await wait(700);
  assert(await ev("(() => { const rows = [...document.querySelectorAll('#invoice-items-tbody tr')]; const r = rows[rows.length - 1]; const s = r.querySelector('.item-select'); return s.options[s.selectedIndex].textContent === 'Wf Gasket' && Number(r.querySelector('.item-rate').value) === 60; })()"), 'from the button, the new item gets its own line, with the purchase rate (60) in a Purchase');
  const sum = (await api('GET', '/api/reports/stock-summary', admin));
  assert(JSON.stringify(sum).includes('Wf Valve Kit'), 'the item shows in the stock report');

  console.log('\n--- 4. Display More categories ---');
  await ev('showDisplayMoreMenu()'); await until("document.querySelectorAll('#dm-cats .dm-cat-head').length > 0"); await wait(300);
  const heads = JSON.parse(await ev("JSON.stringify([...document.querySelectorAll('#dm-cats .dm-cat-head')].map((b) => b.textContent.replace(/[▸▾]/g, '').trim()))"));
  assert(heads.slice(0, 6).join('|') === 'AFinancial Statements|BLedgers|CGroup Reports|DSales Reports|EPurchase Reports|FAccounting Vouchers', 'the menu lists the categories', heads.join('|'));
  assert(await ev("[...document.querySelectorAll('#dm-cats .dm-item')].every((i) => i.getClientRects().length === 0)"), 'only the categories show at first (no reports)');
  await click('#dm-cats [data-cat=B] .dm-cat-head');
  const bItems = JSON.parse(await ev("JSON.stringify([...document.querySelectorAll('#dm-cats [data-cat=B] .dm-item')].filter((i) => i.getClientRects().length).map((i) => i.textContent.trim()))"));
  assert(bItems.join('|') === 'Ledger|Ledger Vouchers|Ledger Monthly Summary|Ledger Outstanding', 'clicking Ledgers expands its reports', bItems.join('|'));
  await click('#dm-cats [data-cat=F] .dm-cat-head');
  assert(await ev("[...document.querySelectorAll('#dm-cats [data-cat=B] .dm-item')].every((i) => i.getClientRects().length === 0) && document.querySelectorAll('#dm-cats [data-cat=F] .dm-item').length === 6"), 'opening another category closes the first; Accounting Vouchers lists six registers');
  await click('#dm-cats [data-cat=A] .dm-cat-head'); await click('#dm-cats [data-cat=A] .dm-item[data-i="0"]');
  assert(await until("appState.currentView === 'view-trial-balance'"), 'a report opens from the menu (Trial Balance)');
  assert(await shown('#dm-back'), 'a "← Display More" button is there');
  await click('#dm-back');
  assert(await until("appState.currentView === 'view-display-more'") && !(await shown('#dm-back')), 'it goes back to the category menu');
  await click('#dm-cats [data-cat=F] .dm-cat-head'); await click('#dm-cats [data-cat=F] .dm-item[data-i="0"]');
  assert(await until("appState.currentView === 'view-daybook' && document.getElementById('daybook-type-filter').value === 'Payment'"), 'Payment Register opens the Day Book for Payment vouchers');
  await ev('showDisplayMoreMenu()'); await wait(300); await click('#dm-cats [data-cat=D] .dm-cat-head'); await click('#dm-cats [data-cat=D] .dm-item[data-i="1"]');
  assert(await until("appState.currentView === 'view-ledger-books' && /Sales Summary/.test(document.getElementById('lb-title').textContent) && !/Loading/.test(document.getElementById('lb-body').innerText)"), 'Sales Summary opens');

  console.log('\n--- 5. Bank Accounts -> Axis -> its vouchers only ---');
  await ev('showDisplayMoreMenu()'); await wait(300); await click('#dm-cats [data-cat=C] .dm-cat-head'); await click('#dm-cats [data-cat=C] .dm-item[data-i="0"]');
  assert(await until("appState.currentView === 'view-ledger-books' && document.querySelectorAll('#lb-body tr[data-gid]').length > 3"), 'Group Summary lists the groups');
  const chain = []; for (let g = bankG; g; g = g.parent_id ? (await api('GET', '/api/masters/groups', admin)).data.find((x) => x.id === g.parent_id) : null) chain.unshift(g.id);
  for (const gid of chain) { assert(await until("!!document.querySelector('#lb-body tr[data-gid=\"" + gid + "\"]')"), 'group ' + gid + ' is listed'); await click('#lb-body tr[data-gid="' + gid + '"]'); await wait(500); }
  await until("document.querySelector('#lb-body tr[data-lid]')");
  const bankRows = JSON.parse(await ev("JSON.stringify([...document.querySelectorAll('#lb-body tr[data-lid]')].map((r) => r.cells[0].innerText.trim()))"));
  assert(bankRows.includes('Axis Bank Test A/c') && bankRows.includes('SBI Test A/c') && !bankRows.includes('Wf Customer'), 'under Bank Accounts: the individual banks, no other ledger', bankRows.join(','));
  await ev("[...document.querySelectorAll('#lb-body tr[data-lid]')].find((r) => r.cells[0].innerText.includes('Axis')).click()");
  assert(await until("appState.currentView === 'view-ledger-books' && /Monthly Summary/.test(document.getElementById('lb-title').textContent) && /Axis/.test(document.getElementById('lb-title').textContent) && document.querySelectorAll('#lb-body tr[data-month]').length === 12", 10000), 'clicking Axis opens its ledger month by month (12 months)');
  const monthRow = await ev("(() => { const r = [...document.querySelectorAll('#lb-body tr[data-month]')].find((x) => /May 2026/.test(x.cells[0].innerText)); return r ? r.cells[0].innerText + '|' + r.cells[1].innerText : ''; })()");
  assert(/(1)/.test(monthRow) && /700/.test(monthRow), 'May 2026 shows its one voucher and the 700 received', monthRow);
  await click('#lb-body tr[data-month]:nth-child(3)');
  assert(await until("appState.currentView === 'view-ledger-vouchers' && !/Loading/.test(document.getElementById('lv-body').innerText)", 8000), 'clicking a month opens the vouchers of that month');
  await click('#lv-back'); await until("appState.currentView === 'view-ledger-books' && document.querySelectorAll('#lb-body tr[data-month]').length === 12");
  await click('#lb-all');
  assert(await until("appState.currentView === 'view-ledger-vouchers' && !/Loading/.test(document.getElementById('lv-body').innerText)", 10000), '"All transactions" opens the whole period');
  const stmt = (await api('GET', '/api/reports/ledger-statement/' + axisId + '?from=' + (await ev('reportPeriod().from')) + '&to=' + (await ev('reportPeriod().to')), admin)).data;
  const shownNos = JSON.parse(await ev("JSON.stringify([...document.querySelectorAll('#lv-body tr[data-vid]')].map((r) => r.cells[1].innerText.split('\\n')[0].trim()))"));
  assert(stmt.statement.length >= 4 && shownNos.join() === stmt.statement.map((s) => s.voucher_no).join(), 'only Axis transactions: ' + shownNos.length + ' lines, the same as its statement', shownNos.join() + ' vs ' + stmt.statement.map((s) => s.voucher_no).join());
  const types = JSON.parse(await ev("JSON.stringify([...document.querySelectorAll('#lv-body tr[data-vid]')].map((r) => r.cells[1].innerText.split('\\n')[1] || ''))"));
  assert(['Receipt', 'Payment', 'Contra', 'Journal'].every((t) => types.some((x) => x.startsWith(t))) && !shownNos.some((n) => /SBI/.test(n)), 'Receipt, Payment, Contra and Journal lines of that bank are all there');
  const heads2 = JSON.parse(await ev("JSON.stringify([...document.querySelectorAll('#view-ledger-vouchers thead th')].map((t) => t.textContent.trim()))"));
  assert(heads2[0] === 'Date' && heads2[1] === 'Voucher No' && heads2[2] === 'Particulars' && heads2.slice(-3).join() === 'Debit,Credit,Balance', 'columns: Date, Voucher No, Particulars ... Debit, Credit, Balance', heads2.join());
  let run = Number(stmt.opening_balance) * (stmt.opening_type === 'Cr' ? -1 : 1), okRun = true;
  stmt.statement.forEach((s) => { run += (Number(s.debit_amount) || 0) - (Number(s.credit_amount) || 0); if (Math.abs(Math.abs(run) - Number(s.balance)) > 0.01) okRun = false; });
  assert(okRun && Math.abs(Math.abs(run) - Number(stmt.closing_balance)) < 0.01, 'the running balance is right on every line and ends at the closing balance (' + stmt.closing_balance + ' ' + stmt.closing_type + ')');
  assert(await shown('#lv-csv') && await shown('#lv-print'), 'Export CSV and Print are available');
  await ev("window.__csv = null; (function(){ const c = window.RREBooksUtil.csv; window.RREBooksUtil.csv = (n, r) => { window.__csv = { n, r }; }; })(); true");
  await click('#lv-csv');
  assert(await ev("!!window.__csv && window.__csv.r[0].join() === 'Date,Voucher No,Voucher Type,Particulars,Narration,Debit,Credit,Balance' && window.__csv.r.length === " + (stmt.statement.length + 4)), 'the export has the same lines');
  await ev("(() => { const tr = document.querySelector('#lv-body tr[data-vid]'); window.__vno = tr.cells[1].innerText.split('\\n')[0].trim(); tr.click(); return true; })()");
  assert(await until("!document.getElementById('voucherDetailModal').classList.contains('hidden') && document.getElementById('voucherDetailModal').innerText.includes(window.__vno)"), 'clicking a transaction opens its original voucher');
  await ev("document.getElementById('voucherDetailModal').classList.add('hidden')");
  await ev("(() => { document.getElementById('lv-from').value = '2026-07-01'; document.getElementById('lv-to').value = '2026-08-31'; document.getElementById('lv-apply').click(); return true; })()");
  await until("document.querySelectorAll('#lv-body tr[data-vid]').length === " + stmt.statement.filter((s) => s.date >= '2026-07-01' && s.date <= '2026-08-31').length);
  assert(await ev("document.querySelectorAll('#lv-body tr[data-vid]').length") === stmt.statement.filter((s) => s.date >= '2026-07-01' && s.date <= '2026-08-31').length, 'the date range filters the lines');
  await click('#lv-back'); await wait(1500); await until("document.querySelectorAll('#lb-body tr[data-month]').length === 12"); await click('#lb-pick');
  assert(await until("appState.currentView === 'view-ledger-books' && /Total of/.test(document.getElementById('lb-body').innerText)"), 'Back (twice) returns to the Bank Accounts list');
  await until("/Total of/.test(document.getElementById('lb-body').innerText)"); const bankSum = await ev("(() => { const c = document.querySelector('#lb-body tbody tr:last-child').cells; return c[1].innerText + c[2].innerText; })()");
  const tb = (await api('GET', '/api/reports/trial-balance', admin)).data;
  const netOf = (ids) => tb.items.filter((i) => ids.includes(i.id)).reduce((a, i) => a + i.debit - i.credit, 0);
  const bankIds = (await api('GET', '/api/masters/ledgers', admin)).data.filter((l) => l.group_id === bankG.id).map((l) => l.id);
  assert(Math.abs(num(bankSum) - Math.abs(netOf(bankIds))) < 0.01, 'the Bank Accounts total equals its ledgers in the Trial Balance', bankSum + ' vs ' + netOf(bankIds));
  assert(Math.abs(tb.difference - 1500) < 0.01, 'the vouchers keep the Trial Balance in step (only the 1,500 of opening balances added by the test is a difference)', String(tb.difference));
  await ev("RREBooks.openGroup(" + bankG.id + ", 'vouchers')"); await until("document.querySelectorAll('#lb-body tr[data-vid]').length > 0");
  assert(await ev("document.querySelectorAll('#lb-body tr[data-vid]').length") >= 6, 'Group Vouchers lists the vouchers of all the banks');
  await ev("RREBooks.openPicker('monthly')"); await until("document.querySelector('#lb-body tr[data-lid]')");
  await ev("[...document.querySelectorAll('#lb-body tr[data-lid]')].find((r) => r.cells[0].innerText.includes('Axis')).click()");
  assert(await until("/Monthly Summary/.test(document.getElementById('lb-title').textContent) && document.querySelectorAll('#lb-body tr[data-month]').length === 12"), 'Ledger Monthly Summary shows the twelve months');
  await ev("openReport('chart-accounts')"); await until("document.querySelector('#coa-tree-container [onclick*=RREBooks]')");
  assert(await ev("!!document.querySelector('#coa-tree-container [onclick*=\"RREBooks.openLedger\"]')"), 'the Chart of Accounts ledgers open month by month too');
  console.log('\n--- 6. Every group is clickable ---');
  await ev("openReport('trial-balance')"); await wait(1500); await ev("rreDrill('group:Bank Accounts')");
  assert(await until("!!document.querySelector('#ddModal button[onclick*=\"openGroup\"]') && !document.getElementById('ddModal').classList.contains('hidden')"), 'a group opened from a report offers "Open full group view"');
  await ev("document.querySelector('#ddModal button[onclick*=\"openGroup\"]').click()");
  assert(await until("appState.currentView === 'view-ledger-books' && /Bank Accounts/.test(document.getElementById('lb-sub').textContent) && document.querySelector('#lb-body tr[data-lid]')"), 'it opens the group with its ledgers');
  const gi = await ev("document.getElementById('lb-help').innerText"); assert(/Group info:[\s\S]*Bank Accounts[\s\S]*under[\s\S]*\d+ ledgers?/i.test(gi), 'the group shows its info (nature, parent, ledger count)', gi);
  await ev("RREBooks.openGroup(" + chain[0] + ", 'summary')"); await until("document.querySelector('#lb-body tr[data-gid] [data-vgid]')");
  assert(await ev("document.querySelectorAll('#lb-body tr[data-gid] [data-vgid]').length") > 0, 'every sub-group row has an "Entries" button');
  await ev("document.querySelector('#lb-body tr[data-gid] [data-vgid]').click()");
  assert(await until("document.querySelector('#lb-body tr[data-vid]') && document.querySelector('#lb-bar [data-tab=vouchers]')"), 'it lists that group\'s voucher entries (click one to open the voucher)');
  await ev("RREBooks.openPicker('vouchers')"); await until("document.querySelector('#lb-body tr[data-lid] [data-gid]')");
  await ev("[...document.querySelectorAll('#lb-body tr[data-lid] [data-gid]')].find((x) => x.textContent === 'Bank Accounts').click()");
  assert(await until("appState.currentView === 'view-ledger-books' && /Bank Accounts/.test(document.getElementById('lb-sub').textContent) && document.querySelector('#lb-body tr[data-lid]')"), 'the group name in the ledger list opens that group');
  await ev("openLedgerStatement(" + axisId + ")"); await until("appState.currentView === 'view-ledger-vouchers' && !/Loading/.test(document.getElementById('lv-body').innerText)");
  await ev("document.querySelector('#lv-sub button').click()");
  assert(await until("appState.currentView === 'view-ledger-books' && /Bank Accounts/.test(document.getElementById('lb-sub').textContent)"), 'the group name on a ledger opens the group');
  console.log('\n--- 7. Foldable groups ---');
  await ev("localStorage.removeItem('rre_coa_open'); localStorage.removeItem('rre_books_open'); openReport('chart-accounts')"); await until("document.querySelector('[data-coa-toggle]')"); await wait(400);
  assert(await ev("[...document.querySelectorAll('[data-coa-body]')].every((b) => b.classList.contains('hidden'))"), 'the Chart of Accounts starts folded: group names only');
  const cur = await group('Current Assets');
  await ev("document.querySelector('[data-coa-toggle=\"" + cur.id + "\"]').click()");
  assert(await ev("(() => { const b = document.querySelector('[data-coa-body=\"" + cur.id + "\"]'); return !b.classList.contains('hidden') && b.getClientRects().length > 0; })()"), 'clicking ▸ unfolds the group');
  assert(await ev("(() => { const b = document.querySelector('[data-coa-body=\"" + bankG.id + "\"]'); return !!b && b.classList.contains('hidden'); })()"), 'its sub-groups are still folded');
  await ev("document.querySelector('[data-coa-toggle=\"" + bankG.id + "\"]').click()");
  assert(await ev("document.querySelector('[data-coa-body=\"" + bankG.id + "\"]').innerText.includes('Axis Bank Test A/c')"), 'unfolding a sub-group shows its ledgers');
  await ev("openReport('trial-balance')"); await wait(600); await ev("openReport('chart-accounts')"); await until("document.querySelector('[data-coa-toggle]')"); await wait(400);
  assert(await ev("!document.querySelector('[data-coa-body=\"" + cur.id + "\"]').classList.contains('hidden') && !document.querySelector('[data-coa-body=\"" + bankG.id + "\"]').classList.contains('hidden')"), 'what was unfolded stays unfolded when you come back');
  await ev("coaAll(false)");
  assert(await ev("[...document.querySelectorAll('[data-coa-body]')].every((b) => b.classList.contains('hidden'))"), '"Collapse all" folds everything');
  await ev("RREBooks.openGroup(" + chain[0] + ", 'summary')"); await until("document.querySelector('#lb-body [data-fold]')");
  const rows0 = await ev("document.querySelectorAll('#lb-body tbody tr').length");
  await ev("document.querySelector('#lb-body [data-fold]').click()"); await wait(1200);
  assert(await ev("document.querySelectorAll('#lb-body tbody tr').length") > rows0 && /▾/.test(await ev("document.querySelector('#lb-body [data-fold]').textContent")), 'in the group view, ▸ unfolds a sub-group in place (rows appear under it)');
  await ev("document.querySelector('#lb-body [data-fold]').click()"); await wait(1200);
  assert(await ev("document.querySelectorAll('#lb-body tbody tr').length") === rows0, 'and ▾ folds it again');
  assert(!errors.length, 'no script errors', errors.join(' | '));

  console.log(`\n${passed} passed, ${failed} failed`);
  ws.close(); edge.kill();
}

main().catch((e) => { console.error(e); failed++; }).finally(() => process.exit(failed ? 1 : 0));
