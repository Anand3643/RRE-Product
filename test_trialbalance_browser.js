process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * The Trial Balance and Balance Sheet screens, and their Print / PDF / Excel, in headless Microsoft Edge, on a throw-away company: every group and ledger shown on opening, the five columns
 * checked against the ledger entries in the database, everything that can be clicked, the date filters, and a company with 5,000 ledgers.
 *   node test_trialbalance_browser.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_tb_'));
process.env.RRE_DATA_DIR = tmp;
for (const k of ['RRE_STT_ENDPOINT', 'RRE_STT_KEY', 'RRE_STT_PROVIDER', 'OPENAI_API_KEY']) delete process.env[k];
const { startServer } = require('./server');
const { initDb, get, all, run } = require('./core/db');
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
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_tb_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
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

  const shown = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && e.getClientRects().length > 0; })()`);
  const txt = (sel) => ev(`((document.querySelector(${JSON.stringify(sel)}) || {}).innerText || '').replace(/\\s+/g, ' ').trim()`);
  const key = async (k, code, vk, modifiers = 0, ms = 700) => {
    await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers }); await wait(ms);
  };
  const esc = () => key('Escape', 'Escape', 27);
  const group = async (n) => (await get('SELECT id FROM account_groups WHERE name = ?', [n])).id;
  const ledger = async (name, grp) => (await run('INSERT INTO ledgers (name, group_id, opening_balance, opening_balance_type) VALUES (?, ?, 0, ?)', [name, await group(grp), 'Dr'])).lastID;
  const bank = await ledger('TB Test Bank', 'Bank Accounts'), rent = await ledger('TB Test Rent', 'Indirect Expenses'), sales = await ledger('TB Test Sales', 'Sales Accounts');
  await ledger('TB Test Unused', 'Indirect Expenses');
  const post = async (no, date, dr, cr, amt) => {
    const v = (await run("INSERT INTO vouchers (voucher_type, voucher_no, date, narration, total_amount) VALUES ('Journal', ?, ?, ?, ?)", [no, date, 'narration of ' + no, amt])).lastID;
    await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount) VALUES (?, ?, 'Dr', ?, 0)", [v, dr, amt]);
    await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount) VALUES (?, ?, 'Cr', 0, ?)", [v, cr, amt]);
  };
  await post('TBT-1', '2025-12-10', bank, sales, 5000);
  await post('TBT-2', '2026-06-10', rent, bank, 1200);
  await post('TBT-3', '2026-08-05', bank, sales, 3000);
  const snapshot = async () => JSON.stringify([await all('SELECT * FROM vouchers ORDER BY id'), await all('SELECT * FROM ledger_entries ORDER BY id'), await all('SELECT * FROM ledgers ORDER BY id')]);
  const booksBefore = await snapshot();
  const cells = (id) => ev(`[...document.querySelectorAll('#tb-tbody tr[data-ledger="${id}"] td')].slice(1).map((c) => c.innerText.trim())`);
  const money = (n) => ev(`formatCurrency(${n})`);
  const bal = async (n) => (n === 0 ? '' : `${await money(Math.abs(n))} ${n > 0 ? 'Dr' : 'Cr'}`);
  const two = async (n) => [n > 0 ? await money(n) : '', n < 0 ? await money(-n) : ''];
  const expect = async (id, o, d, c, z) => JSON.stringify(await cells(id)) === JSON.stringify([...(await two(o)), d ? await money(d) : '', c ? await money(c) : '', ...(await two(z))]);
  const loaded = () => until(`!!document.querySelector('#tb-tbody tr[data-ledger="${bank}"]')`);
  const setPeriod = async (from, to) => { await ev(`document.getElementById('tb-from').value = '${from}', document.getElementById('tb-to').value = '${to}', document.querySelector('[data-fr="tb:apply"]').click(), true`); await wait(1800); };

  console.log('\n--- On opening ---');
  await open("openReport('trial-balance')");
  await loaded();
  await setPeriod('2026-04-01', '2027-03-31');
  assert((await ev("[...document.querySelectorAll('#tb-table thead th')].map((t) => t.textContent.trim()).join('|')")) === 'Particulars|Opening Debit|Opening Credit|Period Debit|Period Credit|Closing Debit|Closing Credit', 'The seven columns: Particulars, then Debit and Credit for Opening, Period and Closing');
  const nLedgers = (await get('SELECT COUNT(*) AS n FROM ledgers l JOIN account_groups g ON g.id = l.group_id')).n;
  assert((await ev("document.querySelectorAll('#tb-tbody tr.fr-ledger').length")) === nLedgers, `Every ledger of the company is listed (${nLedgers})`);
  assert((await ev("document.querySelectorAll('#tb-tbody tr.hidden').length")) === 0, 'Everything is expanded: no row is hidden');
  assert(await shown(`#tb-tbody tr[data-ledger="${bank}"]`) && (await ev(`document.querySelector('#tb-tbody tr[data-ledger="${bank}"]').previousElementSibling !== null`)), 'A ledger in a sub-group is visible without any click');
  const emptyGroups = await ev("appState.groups ? [...document.querySelectorAll('#tb-tbody tr.fr-group')].map((r) => Number(r.dataset.group)) : []");
  const groupsAll = await all('SELECT id, parent_id FROM account_groups');
  const used = new Set();
  for (const l of await all('SELECT DISTINCT group_id AS g FROM ledgers')) { let g = groupsAll.find((x) => x.id === l.g); while (g) { used.add(g.id); g = groupsAll.find((x) => x.id === g.parent_id); } }
  assert(emptyGroups.length === used.size && emptyGroups.every((g) => used.has(g)), 'Exactly the groups that have ledgers are shown', `${emptyGroups.length} vs ${used.size}`);

  console.log('\n--- The figures ---');
  assert(await expect(bank, 5000, 3000, 1200, 6800), 'Bank: opening 5,000 Dr, debit 3,000, credit 1,200, closing 6,800 Dr', JSON.stringify(await cells(bank)));
  assert(await expect(rent, 0, 1200, 0, 1200), 'Rent: no opening, debit 1,200, closing 1,200 Dr', JSON.stringify(await cells(rent)));
  assert(await expect(sales, -5000, 0, 3000, -8000), 'Sales: opening 5,000 Cr, credit 3,000, closing 8,000 Cr', JSON.stringify(await cells(sales)));
  const T = (await api('GET', '/api/reports/trial-balance/tree?from=2026-04-01&date=2027-03-31', admin)).data;
  const flat = []; const walk = (g) => { g.groups.forEach(walk); flat.push(...g.ledgers); }; T.roots.forEach(walk); flat.push(...T.orphans);
  assert(flat.length === nLedgers && new Set(flat.map((l) => l.id)).size === nLedgers, 'Every ledger is in the report once, none twice');
  assert(flat.every((l) => Math.abs((l.v.od - l.v.oc) + l.v.d - l.v.c - (l.v.cd - l.v.cc)) < 0.01), 'For every ledger: opening + debit - credit = closing');
  const db_ = await get("SELECT SUM(e.debit_amount) AS d, SUM(e.credit_amount) AS c FROM ledger_entries e JOIN vouchers v ON v.id = e.voucher_id JOIN ledgers l ON l.id = e.ledger_id WHERE v.date BETWEEN '2026-04-01' AND '2027-03-31'");
  assert(Math.abs(T.totals.d - db_.d) < 0.01 && Math.abs(T.totals.c - db_.c) < 0.01, 'Total debit and credit for the period equal the ledger entries in the database');
  assert((await txt('#tb-period-dr')) === (await money(T.totals.d)) && (await txt('#tb-period-cr')) === (await money(T.totals.c)), 'The Grand Total row shows them');
  const plain = (await api('GET', '/api/reports/trial-balance?date=2027-03-31', admin)).data;
  assert(Math.abs(plain.total_debit - T.totals.cd) < 0.01 && Math.abs(plain.total_credit - T.totals.cc) < 0.01, 'Closing Debit and Closing Credit totals are what the Trial Balance calculation always gave');
  const ca = await group('Current Assets');
  const caNode = T.roots.find((g) => g.id === ca);
  const caFlat = []; (function w(g) { g.groups.forEach(w); caFlat.push(...g.ledgers); })(caNode);
  assert(Math.abs(caNode.v.cd - caFlat.reduce((s, l) => s + l.v.cd, 0)) < 0.01 && (await txt(`#tb-tbody tr[data-group="${ca}"] td:nth-child(6)`)) === (await money(caNode.v.cd)), 'A group row is the total of its ledgers and sub-groups (Current Assets)');
  const all_ = await all('SELECT id, parent_id FROM account_groups');

  console.log('\n--- Expand and collapse ---');
  const bankGroup = await group('Bank Accounts');
  await click(`#tb-tbody [data-fr-act="toggle:tb:${bankGroup}"]`); await wait(300);
  assert(!(await shown(`#tb-tbody tr[data-ledger="${bank}"]`)) && await shown(`#tb-tbody tr[data-ledger="${rent}"]`), 'The arrow collapses that one group');
  assert((await view()) === 'view-trial-balance', 'without leaving the report');
  await click(`#tb-tbody [data-fr-act="toggle:tb:${bankGroup}"]`); await wait(300);
  assert(await shown(`#tb-tbody tr[data-ledger="${bank}"]`), 'and expands it again');
  await click('[data-fr="tb:collapse"]'); await wait(300);
  assert((await ev("[...document.querySelectorAll('#tb-tbody tr.fr-ledger')].filter((r) => r.getClientRects().length).length")) === 0, 'Collapse All leaves only the main groups');
  await click('[data-fr="tb:expand"]'); await wait(300);
  assert((await ev("document.querySelectorAll('#tb-tbody tr.hidden').length")) === 0, 'Expand All shows everything');
  await key('F1', 'F1', 112, 1, 400);
  assert((await ev("document.querySelectorAll('#tb-tbody tr.hidden').length")) > 0, 'Alt+F1 still toggles');
  await click('[data-fr="tb:expand"]'); await wait(300);

  console.log('\n--- A group name ---');
  await click(`#tb-tbody tr[data-group="${bankGroup}"] td:first-child [data-fr-act^="group:"]`); await wait(500);
  assert(await modalOpen('frModal') && /Group: Bank Accounts/.test(await txt('#frm-title')) && (await txt('#frm-body')).includes('TB Test Bank'), 'shows the ledgers belonging to that group');
  assert((await view()) === 'view-trial-balance', 'and the Trial Balance stays open behind it');
  await esc();
  assert(!(await modalOpen('frModal')) && (await view()) === 'view-trial-balance', 'Esc closes it, back on the Trial Balance');

  console.log('\n--- Debit and credit amounts ---');
  await click(`#tb-tbody tr[data-ledger="${bank}"] [data-fr-act="dr:l:${bank}"]`);
  assert(await until("/Total of 1 entry/.test(document.querySelector('#frm-body').innerText)"), 'A ledger’s Debit opens the one entry in the period (not the one before it)', await txt('#frm-body'));
  assert((await txt('#frm-total')) === (await money(3000)) && /TBT-3/.test(await txt('#frm-body')) && !/TBT-1/.test(await txt('#frm-body')), 'and it adds up to the amount clicked');
  await click('#frm-body tr[data-vid]');
  assert(await until("!!document.getElementById('voucherDetailModal') && !document.getElementById('voucherDetailModal').classList.contains('hidden') && /TBT-3/.test(document.getElementById('voucherDetailModal').innerText)"), 'Clicking the transaction opens its original voucher');
  assert(await ev("(() => { const m = document.getElementById('voucherDetailModal'); const e = document.elementFromPoint(innerWidth / 2, innerHeight / 2); return m.contains(e); })()"), 'on top of the list');
  await esc();
  assert(!(await modalOpen('voucherDetailModal')) && await modalOpen('frModal'), 'Esc: back to the list of entries');
  await esc();
  assert(!(await modalOpen('frModal')) && (await view()) === 'view-trial-balance', 'Esc again: back to the Trial Balance');
  await click(`#tb-tbody tr[data-ledger="${bank}"] [data-fr-act="cr:l:${bank}"]`);
  assert(await until("/TBT-2/.test(document.querySelector('#frm-body').innerText)") && (await txt('#frm-total')) === (await money(1200)), 'A ledger’s Credit opens its credit entries');
  await closeAll();
  await click(`#tb-tbody [data-fr-act="dr:g:${ca}"]`);
  assert(await until(`(document.querySelector('#frm-total') || {}).innerText === ${JSON.stringify(await money(caNode.v.d))}`), 'A group’s Debit opens the entries of all its ledgers, sub-groups included', await txt('#frm-body'));
  await closeAll();
  await click('#tb-period-cr');
  assert(await until(`(document.querySelector('#frm-total') || {}).innerText === ${JSON.stringify(await money(T.totals.c))}`), 'The Grand Total Credit opens every credit entry of the period');
  await closeAll();

  console.log('\n--- A ledger, and the way back ---');
  await click(`#tb-tbody [data-fr-act="toggle:tb:${bankGroup}"]`); await wait(200);
  await click(`#tb-tbody tr[data-ledger="${rent}"] td:first-child button`);
  assert(await until("!document.getElementById('view-ledger-vouchers').classList.contains('hidden') && /TB Test Rent/.test(document.getElementById('lv-title').textContent)"), 'A ledger name opens its ledger account');
  assert((await ev("document.getElementById('lv-from').value + '|' + document.getElementById('lv-to').value")) === '2026-04-01|2027-03-31', 'for the Trial Balance’s dates');
  assert(await until("!!document.querySelector('#lv-body tr[data-vid]')"), 'with its transactions');
  await click('#lv-body tr[data-vid]');
  assert(await until("!document.getElementById('voucherDetailModal').classList.contains('hidden') && /TBT-2/.test(document.getElementById('voucherDetailModal').innerText)"), 'and a transaction there opens its voucher');
  await closeAll();
  assert(/Back to Trial Balance/.test(await txt('#lv-back')), '"Back to Trial Balance" is offered');
  await click('#lv-back'); await wait(1800);
  assert((await view()) === 'view-trial-balance', 'Back returns to the Trial Balance');
  assert(!(await shown(`#tb-tbody tr[data-ledger="${bank}"]`)), 'as it was left (the group that was collapsed still is)');
  await click('[data-fr="tb:expand"]'); await wait(300);
  await click(`#tb-tbody tr[data-ledger="${bank}"] [data-fr-act="closing:l:${bank}"]`);
  assert(await until(`(document.querySelector('#frm-total') || {}).innerText === ${JSON.stringify(await bal(6800))}`), 'A closing balance opens the transactions that make it up, adding up to it', await txt('#frm-body'));
  assert(/TBT-1/.test(await txt('#frm-body')) && /TBT-2/.test(await txt('#frm-body')) && /TBT-3/.test(await txt('#frm-body')), 'all three of them');
  await esc();
  assert(!(await modalOpen('frModal')) && (await view()) === 'view-trial-balance', 'Esc: back on the Trial Balance');
  await click(`#tb-tbody tr[data-ledger="${bank}"] [data-fr-act="opening:l:${bank}"]`);
  assert(await until(`(document.querySelector('#frm-total') || {}).innerText === ${JSON.stringify(await bal(5000))}`) && !/TBT-2/.test(await txt('#frm-body')), 'An opening balance opens only the transactions from before the period', await txt('#frm-body'));
  await closeAll();
  await click(`#tb-tbody tr[data-ledger="${rent}"] td:first-child button`);
  await until("!document.getElementById('view-ledger-vouchers').classList.contains('hidden')"); await wait(800);
  await esc(); await wait(1500);
  assert((await view()) === 'view-trial-balance', 'Esc from a ledger account also returns to the Trial Balance');

  console.log('\n--- Dates and financial year ---');
  await setPeriod('2026-07-01', '2026-07-31');
  assert(await expect(bank, 3800, 0, 0, 3800), 'July only: opening 3,800 Dr, no movement, closing 3,800 Dr', JSON.stringify(await cells(bank)));
  await click(`#tb-tbody tr[data-ledger="${rent}"] td:first-child button`);
  await until("!document.getElementById('view-ledger-vouchers').classList.contains('hidden')"); await wait(800);
  await click('#lv-back'); await wait(1800);
  assert((await ev("document.getElementById('tb-from').value + '|' + document.getElementById('tb-to').value")) === '2026-07-01|2026-07-31', 'The selected date range is kept after drilling in and coming back');
  await ev("(() => { const s = document.getElementById('tb-fy'); s.value = [...s.options].find((o) => o.value.startsWith('2025-04-01')).value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()"); await wait(1800);
  assert(await expect(bank, 0, 5000, 0, 5000), 'Choosing financial year 2025-26 shows that year', JSON.stringify(await cells(bank)));
  await setPeriod('2026-04-01', '2027-03-31');

  console.log('\n--- Balance Sheet ---');
  await open("openReport('balance-sheet')");
  assert(await until(`!!document.querySelector('#view-balance-sheet .fr-ledger[data-ledger="${bank}"]')`), 'It opens with ledgers already on the screen');
  const B = (await api('GET', '/api/reports/balance-sheet/tree?date=2027-03-31', admin)).data;
  const nBS = (await get("SELECT COUNT(*) AS n FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE g.nature IN ('Assets', 'Liabilities')")).n;
  const ids = await ev("[...document.querySelectorAll('#view-balance-sheet .fr-ledger[data-ledger]:not([data-ledger=\"\"])')].map((e) => Number(e.dataset.ledger))");
  assert(ids.length === nBS && new Set(ids).size === nBS, `Every asset and liability ledger is listed once (${nBS})`, `${ids.length}`);
  assert((await ev("[...document.querySelectorAll('#view-balance-sheet .fr-row')].filter((e) => !e.getClientRects().length).length")) === 0, 'Nothing is collapsed');
  assert(await shown(`#view-balance-sheet .fr-ledger[data-ledger="${bank}"]`), 'including ledgers inside sub-groups');
  const sum = (t) => t.roots.reduce((s, g) => s + g.v.amt, 0) + t.orphans.reduce((s, l) => s + l.v.amt, 0);
  const od = B.opening_difference.amount ? B.opening_difference : { amount: 0 };
  assert(Math.abs(sum(B.liabilities) + B.net_profit + (od.side === 'liabilities' ? od.amount : 0) - B.liabilities.total) < 0.05, 'The liability groups, profit and opening difference add up to Total Liabilities');
  assert(Math.abs(sum(B.assets) + (od.side === 'assets' ? od.amount : 0) - B.assets.total) < 0.05, 'The asset groups add up to Total Assets');
  const old = (await api('GET', '/api/reports/balance-sheet?date=2027-03-31', admin)).data;
  assert(Math.abs(old.liabilities.total - B.liabilities.total) < 0.01 && Math.abs(old.assets.total - B.assets.total) < 0.01, 'The totals are what the Balance Sheet calculation always gave');
  assert((await txt('#bs-total-assets')) === (await money(B.assets.total)) && (await txt('#bs-total-liabilities')) === (await money(B.liabilities.total)), 'and are shown at the bottom of each side');
  assert((await txt(`#view-balance-sheet .fr-ledger[data-ledger="${bank}"] .fr-amt`)) === (await money(6800)), 'The amount beside a ledger is its balance');
  await click(`#view-balance-sheet [data-fr-act="toggle:bs:${bankGroup}"]`); await wait(300);
  assert(!(await shown(`#view-balance-sheet .fr-ledger[data-ledger="${bank}"]`)) && (await txt('#bs-total-assets')) === (await money(B.assets.total)), 'Collapsing a group hides its ledgers and changes no total');
  await click('[data-fr="bs:collapse"]'); await wait(300);
  assert((await ev("[...document.querySelectorAll('#view-balance-sheet .fr-ledger')].filter((e) => e.getClientRects().length).length")) === 0, 'Collapse All');
  await click('[data-fr="bs:expand"]'); await wait(300);
  assert(await shown(`#view-balance-sheet .fr-ledger[data-ledger="${bank}"]`), 'Expand All');
  await click('[data-fr="bs:collapse"]'); await wait(300);
  await open('showGateway()'); await open("openReport('balance-sheet')");
  assert(await shown(`#view-balance-sheet .fr-ledger[data-ledger="${bank}"]`), 'Reopening the report shows it fully expanded again');
  await click(`#view-balance-sheet .fr-group[data-group="${bankGroup}"] .fr-label`); await wait(500);
  assert(await modalOpen('frModal') && /Group: Bank Accounts/.test(await txt('#frm-title')) && (await txt('#frm-body')).includes('TB Test Bank'), 'A sub-group opens its ledgers');
  await esc();
  await click(`#view-balance-sheet .fr-ledger[data-ledger="${bank}"] .fr-amt`);
  assert(await until(`(document.querySelector('#frm-total') || {}).innerText === ${JSON.stringify(await bal(6800))}`), 'A balance opens the transactions that make it up');
  await click('#frm-body tr[data-vid]');
  assert(await until("!document.getElementById('voucherDetailModal').classList.contains('hidden') && /TBT-1/.test(document.getElementById('voucherDetailModal').innerText)"), 'and a transaction opens its voucher');
  await esc(); await esc();
  await click(`#view-balance-sheet .fr-ledger[data-ledger="${bank}"] .fr-label`);
  assert(await until("!document.getElementById('view-ledger-vouchers').classList.contains('hidden') && /TB Test Bank/.test(document.getElementById('lv-title').textContent)"), 'A ledger name opens its account');
  assert(/Back to Balance Sheet/.test(await txt('#lv-back')), 'with "Back to Balance Sheet"');
  await click('#lv-back'); await wait(1800);
  assert((await view()) === 'view-balance-sheet', 'which returns to the Balance Sheet');
  await ev("(() => { const s = document.getElementById('bs-fy'); s.value = [...s.options].find((o) => o.value.startsWith('2025-04-01')).value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()"); await wait(1800);
  assert((await txt(`#view-balance-sheet .fr-ledger[data-ledger="${bank}"] .fr-amt`)) === (await money(5000)), 'Financial year 2025-26 shows the Balance Sheet as on 31 March 2026');
  await ev(`(() => { const s = document.getElementById('bs-fy'); s.value = [...s.options].find((o) => o.value.startsWith('2026-04-01')).value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); await wait(1800);

  console.log('\n--- Print, PDF, Excel ---');
  const raw = (p) => new Promise((resolve, reject) => http.get(base + p, { headers: { Authorization: 'Bearer ' + admin } }, (r) => { const b = []; r.on('data', (c) => b.push(c)); r.on('end', () => resolve({ status: r.statusCode, body: Buffer.concat(b) })); }).on('error', reject));
  await run("UPDATE company_info SET name = 'Print Test Traders'");
  for (const [kind, q, title, period, names] of [['trial-balance', 'from=2026-04-01&date=2027-03-31', 'Trial Balance', '1-Apr-2026 to 31-Mar-2027', flat.map((l) => l.name)], ['balance-sheet', 'date=2027-03-31', 'Balance Sheet', 'As on 31-Mar-2027', ['TB Test Bank', 'Bank Accounts', 'Current Assets', 'Total Assets', 'Total Liabilities']]]) {
    const h = (await raw(`/api/reports/${kind}/export?${q}&format=print`)).body.toString();
    assert(h.includes('Print Test Traders') && h.includes(title) && h.includes(period), `${title} print: company name, title and period`);
    assert(/thead \{ display: table-header-group/.test(h) && /break-inside: avoid/.test(h) && /counter\(page\)/.test(h), `${title} print: headings repeat, rows are not cut, pages are numbered`);
    const esc_ = (x) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    const missing = names.filter((n) => !h.includes(esc_(n)));
    assert(!missing.length, `${title} print: nothing is missing`, missing.slice(0, 5).join(', '));
    const x = await raw(`/api/reports/${kind}/export?${q}&format=xlsx`);
    const book = require('xlsx').read(x.body);
    const rows = require('xlsx').utils.sheet_to_json(book.Sheets[title], { header: 1 });
    const col = new Set(rows.map((r) => String(r[0] || '').trim()));
    assert(x.status === 200 && rows[0][0] === 'Print Test Traders' && rows[2][0] === period && names.every((n) => col.has(n)), `${title} Excel: a real workbook with the company, the period and every line`);
  }
  assert((await raw('/api/reports/trial-balance/export?from=nope&date=2027-03-31')).status === 400, 'A bad date is refused');
  await ev("window.__dl = [], HTMLAnchorElement.prototype.__click = HTMLAnchorElement.prototype.click, HTMLAnchorElement.prototype.click = function () { if (this.download) window.__dl.push(this.download); else this.__click(); }, true");
  await click('[data-fr="bs:xlsx"]');
  assert(await until("window.__dl.includes('Balance-Sheet_2027-03-31.xlsx')"), 'The Excel button downloads the Balance Sheet');
  await open("openReport('trial-balance')");
  await click('[data-fr="tb:collapse"]'); await wait(300);
  await click('[data-fr="tb:xlsx"]');
  assert(await until("window.__dl.includes('Trial-Balance_2026-04-01_to_2027-03-31.xlsx')"), 'The Excel button downloads the Trial Balance');
  await click('[data-fr="tb:print"]');
  assert(await until("(() => { const f = document.getElementById('fr-print-frame'); return !!f && f.srcdoc.includes('TB Test Bank'); })()"), 'Print with everything collapsed on the screen still prints every ledger');
  await click('[data-fr="tb:expand"]');

  console.log('\n--- Nothing was changed ---');
  assert((await snapshot()) === booksBefore, 'After all of that, not one voucher, entry or ledger has changed');

  console.log('\n--- A large company ---');
  const debtors = await group('Sundry Debtors');
  await run('BEGIN');
  for (let i = 0; i < 5000; i++) await run("INSERT INTO ledgers (name, group_id, opening_balance, opening_balance_type) VALUES (?, ?, ?, 'Dr')", [`TB Bulk ${String(i).padStart(5, '0')}`, debtors, i + 1]);
  await run('COMMIT');
  let t0 = Date.now();
  await ev('loadTrialBalance()');
  assert((await ev("document.querySelectorAll('#tb-tbody tr.fr-ledger').length")) === nLedgers + 5000, `5,000 more ledgers: all listed (${Date.now() - t0} ms)`);
  assert(Date.now() - t0 < 8000, 'loaded and drawn in a few seconds');
  t0 = Date.now();
  await ev(`document.querySelector('#tb-tbody [data-fr-act="toggle:tb:${debtors}"]').click(), document.body.offsetHeight`);
  const tms = Date.now() - t0;
  assert(tms < 2500, `collapsing the large group takes ${tms} ms`);

  assert(errors.length === 0, 'No script errors in the page', errors.slice(0, 3).join(' | '));
  ws.close(); edge.kill();
  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
