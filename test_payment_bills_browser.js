process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * Payment voucher: bank balance and bill-wise allocation - the server rules (balance as at a date, a party's open bills, partial / full /
 * multi-bill payments, advance / on account, over-allocation refused, delete and cancel give the bills back, reports and Day Book, another
 * party untouched) and the real screen in headless Microsoft Edge. Runs on a throw-away company.   node test_payment_bills_browser.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_paybills_'));
process.env.RRE_DATA_DIR = tmp;
for (const k of ['RRE_STT_ENDPOINT', 'RRE_STT_KEY', 'RRE_STT_PROVIDER', 'OPENAI_API_KEY']) delete process.env[k];
const { startServer } = require('./server');
const { initDb, get, all } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');

let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + String(d).slice(0, 300) + ')' : ''}`); failed++; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));

async function main() {
  await initDb(); await runMigrations();
  const srv = await startServer(14600 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  const admin = createSessionToken({ id: 1, username: 'admin', role: 'Owner' });
  const api = (method, p, body, token = admin) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let json = {}; try { json = JSON.parse(b || '{}'); } catch (e) { /* not JSON */ } resolve({ status: res.statusCode, json, raw: b }); }); });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  await api('POST', '/api/auth/setup', { password: 'Setup-Pw-2026!x' }, null);
  await api('POST', '/api/auth/users', { full_name: 'Pay Admin', username: 'pay.admin', role: 'Owner', password: 'Pay-Pw-2026!x', email: 'pay@example.test' });
  let la = (await api('POST', '/api/auth/login', { username: 'pay.admin', password: 'Pay-Pw-2026!x' }, null)).json.data;
  if (la.must_change_password) { await api('POST', '/api/auth/change-password', { current_password: 'Pay-Pw-2026!x', new_password: 'Pay-Pw-2027!x' }, la.token); la = (await api('POST', '/api/auth/login', { username: 'pay.admin', password: 'Pay-Pw-2027!x' }, null)).json.data; }

  // ---- masters: two banks, two suppliers, a purchase ledger
  const groups = (await api('GET', '/api/masters/groups')).json.data;
  const gid = (n) => groups.find((g) => g.name === n).id;
  const mk = async (name, group, ob = 0, type = 'Dr') => { const r = await api('POST', '/api/masters/ledgers', { name, group_id: gid(group), opening_balance: ob, opening_balance_type: type }); if (!r.json.success) throw new Error(name + ': ' + r.raw); return (await get('SELECT id FROM ledgers WHERE name = ?', [name])).id; };
  const hdfc = await mk('HDFC Bank', 'Bank Accounts', 300000), sbi = await mk('SBI Bank', 'Bank Accounts', 100000);
  const abc = await mk('ABC Traders', 'Sundry Creditors'), xyz = await mk('XYZ Suppliers', 'Sundry Creditors'), purch = await mk('Test Purchases', 'Purchase Accounts');
  const rentL = await mk('Test Rent', 'Indirect Expenses'), debtor = await mk('Test Customer', 'Sundry Debtors');

  const purchase = (no, date, party, amount, ref) => api('POST', '/api/vouchers', { voucher_type: 'Purchase', voucher_no: no, date, party_ledger_id: party, reference_no: ref,
    entries: [{ ledger_id: purch, debit_amount: amount, credit_amount: 0 }, { ledger_id: party, debit_amount: 0, credit_amount: amount }],
    bill_allocations: [{ ledger_id: party, bill_type: 'New Ref', bill_ref: ref, amount, due_date: date }] });
  const payment = (no, date, bank, party, amount, bills) => api('POST', '/api/vouchers', { voucher_type: 'Payment', voucher_no: no, date, party_ledger_id: party, payment_mode: 'Bank Transfer',
    entries: [{ ledger_id: party, debit_amount: amount, credit_amount: 0 }, { ledger_id: bank, debit_amount: 0, credit_amount: amount }], bill_allocations: bills });
  const against = (party, ref, amount) => ({ ledger_id: party, bill_type: 'Agst Ref', bill_ref: ref, amount });
  const bills = async (party, q = '') => (await api('GET', `/api/vouchers/party-bills?ledger_id=${party}${q}`)).json.data;
  const bal = async (id, date, ex = '') => (await api('GET', `/api/vouchers/bank-balance?ledger_id=${id}&date=${date}&exclude_voucher_id=${ex}`)).json.data;
  const bill = async (party, ref) => (await bills(party)).bills.find((b) => b.bill_ref === ref);

  console.log('\n--- Server: setup (the example of the specification) ---');
  assert((await purchase('PB/P/1', '2026-12-01', abc, 50000, 'INV-001')).json.success && (await purchase('PB/P/2', '2026-12-05', abc, 30000, 'INV-002')).json.success && (await purchase('PB/P/3', '2026-12-10', abc, 20000, 'INV-003')).json.success, 'Three purchase bills of ABC Traders are posted (50,000 / 30,000 / 20,000)');
  assert((await purchase('PB/P/X', '2026-12-02', xyz, 9000, 'X-1')).json.success, 'A bill of another supplier (XYZ) is posted');
  const p1 = await payment('PB/PAY/1', '2026-12-12', hdfc, abc, 10000, [against(abc, 'INV-001', 10000)]);
  const p3 = await payment('PB/PAY/2', '2026-12-12', hdfc, abc, 5000, [against(abc, 'INV-003', 5000)]);
  assert(p1.json.success && p3.json.success, 'Earlier payments: 10,000 against INV-001 and 5,000 against INV-003', p1.raw + p3.raw);
  assert((await api('POST', '/api/vouchers', { voucher_type: 'Receipt', voucher_no: 'PB/REC/1', date: '2026-12-20', party_ledger_id: debtor, payment_mode: 'Bank Transfer', entries: [{ ledger_id: hdfc, debit_amount: 50000, credit_amount: 0 }, { ledger_id: debtor, debit_amount: 0, credit_amount: 50000 }] })).json.success, 'A receipt of 50,000 into HDFC on 20-12-2026 is posted');

  console.log('\n--- 1/2. Bank balance as at the voucher date ---');
  let b = await bal(hdfc, '2026-12-15');
  assert(b.balance === 285000 && b.side === 'Dr' && b.amount === 285000, 'HDFC Bank at 15-12-2026: opening 3,00,000 less the 15,000 paid = 2,85,000 Dr', JSON.stringify(b));
  assert((await bal(hdfc, '2026-12-31')).balance === 335000, 'HDFC Bank at 31-12-2026 includes the later receipt: 3,35,000', JSON.stringify(await bal(hdfc, '2026-12-31')));
  assert((await bal(hdfc, '2026-11-30')).balance === 300000, 'Before any voucher it is the opening balance: 3,00,000');
  assert((await bal(sbi, '2026-12-15')).balance === 100000, 'SBI Bank shows its own balance: 1,00,000 (no mixing with HDFC)');
  assert((await bal(hdfc, '2026-12-15', p1.json.id)).balance === 295000, 'Altering a payment: its own amount is left out (2,95,000)');
  assert((await api('GET', '/api/vouchers/bank-balance?ledger_id=99999&date=2026-12-15')).status === 404, 'An unknown ledger is a 404');

  console.log('\n--- 4. Outstanding bills of the supplier ---');
  let d = await bills(abc);
  const row = (ref) => d.bills.find((x) => x.bill_ref === ref);
  assert(d.bills.length === 3 && row('INV-001').pending_amount === 40000 && row('INV-001').paid_amount === 10000 && row('INV-001').original_amount === 50000, 'INV-001: original 50,000, paid 10,000, due 40,000', JSON.stringify(d));
  assert(row('INV-002').pending_amount === 30000 && row('INV-002').status === 'Unpaid' && row('INV-003').pending_amount === 15000 && row('INV-003').status === 'Partially Paid', 'INV-002 unpaid 30,000; INV-003 partly paid, 15,000 due');
  assert(d.total_outstanding === 85000 && d.party_total_outstanding === 85000, 'Total outstanding 85,000 (as in the specification)');
  assert(row('INV-001').bill_date === '2026-12-01', 'The invoice date is the purchase date');
  assert(!d.bills.some((x) => x.bill_ref === 'X-1'), 'Only this party\'s bills: the other supplier\'s bill is not listed');
  assert((await bills(abc, '&q=inv-002')).bills.length === 1 && (await bills(abc, '&from=2026-12-04&to=2026-12-06')).bills.length === 1 && (await bills(abc, '&q=zzz')).bills.length === 0, 'Filter by invoice number and by invoice date');
  assert((await bills(xyz)).total_outstanding === 9000, 'XYZ owes 9,000 on its own bill');

  console.log('\n--- 3/7. Allocation rules (server) ---');
  const tooMuch = await payment('PB/PAY/BAD1', '2026-12-13', hdfc, abc, 50000, [against(abc, 'INV-001', 45000)]);
  assert(tooMuch.status === 400 && /only .*outstanding/.test(tooMuch.raw), 'More than a bill\'s outstanding is refused', tooMuch.raw.slice(0, 200));
  const twice = await payment('PB/PAY/BAD2', '2026-12-13', hdfc, abc, 50000, [against(abc, 'INV-001', 25000), against(abc, 'INV-001', 25000)]);
  assert(twice.status === 400, 'The same bill listed twice cannot go over its outstanding either', twice.raw.slice(0, 200));
  const unknown = await payment('PB/PAY/BAD3', '2026-12-13', hdfc, abc, 1000, [against(abc, 'NOPE-1', 1000)]);
  assert(unknown.status === 400 && /not an outstanding bill/.test(unknown.raw), 'A reference that is not an outstanding bill is refused (use Advance / On Account)');
  const more = await payment('PB/PAY/BAD4', '2026-12-13', hdfc, abc, 1000, [against(abc, 'INV-001', 2000)]);
  assert(more.status === 400 && /more than the payment/.test(more.raw), 'Allocating more than the payment is refused');
  const other = await payment('PB/PAY/BAD5', '2026-12-13', hdfc, abc, 1000, [against(xyz, 'X-1', 1000)]);
  assert(other.status === 400, 'A bill of a ledger that is not paid on the voucher is refused');
  const neg = await payment('PB/PAY/BAD6', '2026-12-13', hdfc, abc, 1000, [against(abc, 'INV-001', -1000)]);
  assert(neg.status === 400, 'A negative allocation is refused');
  assert(!(await get("SELECT id FROM vouchers WHERE voucher_no LIKE 'PB/PAY/BAD%'")), 'Nothing of the refused vouchers was saved (voucher and allocations stay together)');

  console.log('\n--- 5. Partial and full payment ---');
  const part = await payment('PB/PAY/3', '2026-12-14', hdfc, abc, 25000, [against(abc, 'INV-001', 25000)]);
  assert(part.json.success, 'INV-001: 25,000 paid against 40,000 outstanding', part.raw);
  let x = await bill(abc, 'INV-001');
  assert(x.paid_amount === 35000 && x.pending_amount === 15000 && x.status === 'Partially Paid' && x.original_amount === 50000, 'INV-001: paid 35,000, remaining 15,000, Partially Paid; original amount unchanged', JSON.stringify(x));
  const full = await payment('PB/PAY/4', '2026-12-14', sbi, abc, 15000, [against(abc, 'INV-001', 15000)]);
  assert(full.json.success && !(await bill(abc, 'INV-001')), 'INV-001: the last 15,000 settles it - Fully Paid, no longer listed');
  const paidRow = await get("SELECT SUM(CASE WHEN bill_type='New Ref' THEN amount END) AS orig, SUM(CASE WHEN bill_type='Agst Ref' THEN amount END) AS paid FROM bill_allocations WHERE bill_ref = 'INV-001'");
  assert(paidRow.orig === 50000 && paidRow.paid === 50000, 'The purchase\'s own bill amount was never touched (50,000), payments sum to 50,000');
  const over = await payment('PB/PAY/BAD7', '2026-12-14', hdfc, abc, 1, [against(abc, 'INV-001', 1)]);
  assert(over.status === 400, 'A fully paid bill cannot be paid again');

  console.log('\n--- 6. One payment, several bills; 8/9. Advance and On Account ---');
  const multi = await payment('PB/PAY/5', '2026-12-15', hdfc, abc, 45000, [against(abc, 'INV-002', 30000), against(abc, 'INV-003', 15000)]);
  assert(multi.json.success && (await bills(abc)).bills.length === 0, 'One payment of 45,000 settles INV-002 (30,000) and INV-003 (15,000)', multi.raw);
  const adv = await payment('PB/PAY/6', '2026-12-15', hdfc, abc, 7000, [{ ledger_id: abc, bill_type: 'Advance', bill_ref: 'ADV-1', amount: 7000 }]);
  const onacc = await payment('PB/PAY/7', '2026-12-15', hdfc, abc, 3000, [{ ledger_id: abc, bill_type: 'On Account', bill_ref: 'On Account', amount: 3000 }]);
  assert(adv.json.success && onacc.json.success, 'An advance of 7,000 and an on-account payment of 3,000 are accepted');
  d = await bills(abc);
  assert(d.on_account === -10000 && d.party_total_outstanding === 0, 'The 10,000 shows as advance paid (on account), not against any bill', JSON.stringify(d));
  const mixed = await payment('PB/PAY/8', '2026-12-16', hdfc, xyz, 10000, [against(xyz, 'X-1', 9000), { ledger_id: xyz, bill_type: 'Advance', bill_ref: 'ADV-X', amount: 1000 }]);
  assert(mixed.json.success && (await bills(xyz)).bills.length === 0 && (await bills(xyz)).on_account === -1000, 'One payment can settle a bill and leave an advance (XYZ: 9,000 + 1,000 advance)', mixed.raw);

  console.log('\n--- 10. Delete, cancel (reverse) and alter ---');
  await purchase('PB/P/4', '2026-12-17', abc, 12000, 'INV-004');
  const pay9 = await payment('PB/PAY/9', '2026-12-18', hdfc, abc, 12000, [against(abc, 'INV-004', 12000)]);
  assert(pay9.json.success && !(await bill(abc, 'INV-004')), 'INV-004 is bought and paid');
  const balBefore = (await bal(hdfc, '2026-12-31')).balance;
  const del = await api('DELETE', `/api/vouchers/${pay9.json.id}?voucher_no=PB/PAY/9`);
  assert(del.json.success && (await bill(abc, 'INV-004')).pending_amount === 12000, 'Deleting the payment gives the bill back: INV-004 outstanding 12,000 again', del.raw);
  assert((await bal(hdfc, '2026-12-31')).balance === balBefore + 12000, 'and the bank balance is restored (+12,000)');
  const pay10 = await payment('PB/PAY/10', '2026-12-18', hdfc, abc, 12000, [against(abc, 'INV-004', 12000)]);
  const rev = await api('POST', `/api/vouchers/${pay10.json.id}/reverse`, {});
  assert(rev.json.success && (await bill(abc, 'INV-004')).pending_amount === 12000, 'Cancelling (reversing) a payment also gives the bill back', rev.raw);
  assert((await bal(hdfc, '2026-12-31')).balance === balBefore + 12000, 'and the bank balance is restored after the cancellation');
  const alt = await api('PUT', `/api/vouchers/${(await payment('PB/PAY/11', '2026-12-19', hdfc, abc, 12000, [against(abc, 'INV-004', 12000)])).json.id}`, { voucher_type: 'Payment', date: '2026-12-19', party_ledger_id: abc,
    entries: [{ ledger_id: abc, debit_amount: 8000, credit_amount: 0 }, { ledger_id: hdfc, debit_amount: 0, credit_amount: 8000 }], bill_allocations: [against(abc, 'INV-004', 8000)] });
  assert(alt.json.success && (await bill(abc, 'INV-004')).pending_amount === 4000, 'Altering the payment from 12,000 to 8,000 leaves 4,000 outstanding (its old allocation is not counted twice)', alt.raw);
  const altBad = await api('PUT', `/api/vouchers/${alt.json.id}`, { voucher_type: 'Payment', date: '2026-12-19', party_ledger_id: abc,
    entries: [{ ledger_id: abc, debit_amount: 20000, credit_amount: 0 }, { ledger_id: hdfc, debit_amount: 0, credit_amount: 20000 }], bill_allocations: [against(abc, 'INV-004', 20000)] });
  assert(altBad.status === 400 && (await bill(abc, 'INV-004')).pending_amount === 4000, 'An alteration over the outstanding is refused and the voucher is unchanged');

  console.log('\n--- 11/12. Reports, Day Book, books balance, other party untouched ---');
  const out = (await api('GET', '/api/reports/outstandings')).json.data;
  const abcPay = out.payables.filter((r) => r.ledger_id === abc);
  assert(abcPay.some((r) => r.bill_ref === 'INV-004' && r.pending_amount === 4000), 'The Outstandings report shows INV-004 with 4,000 pending', JSON.stringify(abcPay));
  assert(abcPay.some((r) => r.on_account && r.pending_amount === -10000), 'and the 10,000 advance as on account');
  const dayb = (await api('GET', '/api/reports/daybook?limit=500')).json.data || [];
  assert(dayb.some((v) => v.voucher_no === 'PB/PAY/3') && !dayb.some((v) => v.voucher_no === 'PB/PAY/9'), 'The Day Book lists the saved payments and not the deleted one');
  const tot = await get('SELECT ROUND(SUM(debit_amount),2) dr, ROUND(SUM(credit_amount),2) cr FROM ledger_entries');
  assert(tot.dr === tot.cr, 'Total debits equal total credits (trial balance balances)', JSON.stringify(tot));
  const ledgerBal = await get("SELECT COALESCE(SUM(credit_amount - debit_amount),0) AS owed FROM ledger_entries WHERE ledger_id = ?", [abc]);
  assert(ledgerBal.owed === 4000 - 10000, 'ABC Traders ledger: owes 4,000 on INV-004 less the 10,000 advance = -6,000', String(ledgerBal.owed));
  assert((await bills(xyz)).party_total_outstanding === 0 && (await bal(sbi, '2026-12-31')).balance === 85000, 'The other supplier and the other bank only changed by their own vouchers (SBI 1,00,000 - 15,000)');

  if (!EDGE) { console.log('Microsoft Edge not found: screen tests skipped.'); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); }

  // ============================================================= the screen
  const port = 9300 + Math.floor(Math.random() * 500);
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_paybills_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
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
  await cdp('Runtime.enable'); await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: base + '/login.html' }); await wait(700);
  await ev(`localStorage.setItem('tally_user_session', ${JSON.stringify(JSON.stringify({ user: la.user, permissions: la.permissions, token: la.token, remember: true, login_type: la.login_type, home: la.home }))}); sessionStorage.setItem('rre_alive', '1'); true`);
  await cdp('Page.navigate', { url: base + '/index.html' });
  await until("typeof openVoucherScreen === 'function' && !!appState.ledgers && appState.ledgers.length > 0", 25000);
  await wait(1500);

  const run = async (expr, ms = 500) => { const r = await ev(`(${expr}), true`); await wait(ms); return r; };
  const text = (sel) => ev(`(document.querySelector(${JSON.stringify(sel)}) || {}).textContent || ''`);
  const setVal = (sel, v, evt = 'input') => run(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(String(v))}; e.dispatchEvent(new Event(${JSON.stringify(evt)}, { bubbles: true })); })()`, 450);
  const rowSel = (side) => `[...document.querySelectorAll('#voucher-entries-tbody tr')].find((r) => r.querySelector('.entry-type').value === '${side}')`;
  const pickLedger = (side, ledgerId) => run(`(() => { const s = ${rowSel(side)}.querySelector('.entry-ledger'); s.value = '${ledgerId}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`, 700);
  const amount = (n) => run(`(() => { const f = (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }; f(${rowSel('Dr')}.querySelector('.entry-dr'), ${n}); f(${rowSel('Cr')}.querySelector('.entry-cr'), ${n}); })()`, 600);
  const rowsShown = () => ev("document.querySelectorAll('#pa-bills tbody tr').length");
  const save = async () => { await ev("document.getElementById('form-voucher').requestSubmit(), true"); await until("document.getElementById('v-narration').value === '' && appState.currentView === 'view-voucher' && !appState.editingVoucher", 8000); await wait(700); };
  const tick = (ref, on = true) => run(`(() => { const c = document.querySelector('.pa-tick[data-ref="${ref}"]'); c.checked = ${on}; c.dispatchEvent(new Event('change', { bubbles: true })); })()`, 500);
  const money = (n) => '₹' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const lastPayment = () => get("SELECT id, voucher_no FROM vouchers WHERE voucher_type = 'Payment' ORDER BY id DESC LIMIT 1");

  console.log('\n--- Screen: bank balance (tests 1-3) ---');
  await run("openVoucherScreen('Payment')", 1500);
  await setVal('#v-date', '2026-12-15', 'change');
  await pickLedger('Cr', hdfc);
  assert(!(await ev("document.getElementById('pa-bank').classList.contains('hidden')")), 'The bank balance card appears when a bank ledger is chosen');
  const hAt15 = (await bal(hdfc, '2026-12-15')).balance, hAt31 = (await bal(hdfc, '2026-12-31')).balance, sAt15 = (await bal(sbi, '2026-12-15')).balance;
  assert((await text('#pa-bal')).replace(/\s+/g, ' ').trim() === money(hAt15) + ' Dr', `HDFC Bank: the ledger balance at the voucher date (${money(hAt15)} Dr, as the server computes it)`, await text('#pa-bal'));
  await pickLedger('Cr', sbi);
  assert((await text('#pa-bal')).includes(money(sAt15)) && sAt15 !== hAt15, `Switching to SBI Bank changes it to ${money(sAt15)}`, await text('#pa-bal'));
  await pickLedger('Cr', hdfc);
  await setVal('#v-date', '2026-12-31', 'change');
  assert((await text('#pa-bal')).includes(money(hAt31)) && hAt31 !== hAt15, `Changing the voucher date to 31-12-2026 shows the balance on that date (${money(hAt31)}; it includes the receipt of 20-12)`, await text('#pa-bal'));
  await setVal('#v-date', '2026-12-15', 'change');
  await pickLedger('Dr', rentL);
  await amount(25000);
  assert((await text('#pa-pay')).includes('25,000.00') && (await text('#pa-after')).includes(money(hAt15 - 25000)), `Payment amount 25,000: balance after payment ${money(hAt15 - 25000)}`, `${await text('#pa-pay')} ${await text('#pa-after')}`);
  assert(!(await ev("!!document.getElementById('pa-warn')")), 'No warning while the balance is enough');
  await amount(400000);
  assert(await ev("!!document.getElementById('pa-warn')") && (await text('#pa-warn')).includes('more than the available'), 'A payment above the balance shows a clear warning', await text('#pa-warn'));
  assert(!(await ev("document.getElementById('btn-save-voucher').disabled")), 'The warning does not block saving');
  await amount(1000);
  assert(await ev("document.getElementById('pa-bills').classList.contains('hidden')"), 'No outstanding-bills list for an expense ledger');

  console.log('\n--- Screen: outstanding bills and allocation (tests 4-8) ---');
  // fresh facts for the screen: new bills of a new supplier
  const scr = await mk('Screen Supplier', 'Sundry Creditors');
  await purchase('SC/P/1', '2026-12-01', scr, 50000, 'S-001'); await purchase('SC/P/2', '2026-12-05', scr, 30000, 'S-002'); await purchase('SC/P/3', '2026-12-10', scr, 20000, 'S-003');
  await payment('SC/PAY/0', '2026-12-12', hdfc, scr, 10000, [against(scr, 'S-001', 10000)]);
  await run("openVoucherScreen('Payment')", 1200);
  await setVal('#v-date', '2026-12-15', 'change');
  await pickLedger('Cr', hdfc); await pickLedger('Dr', scr);
  await until("document.querySelectorAll('#pa-bills tbody tr').length === 3", 5000);
  assert((await rowsShown()) === 3, 'Choosing the supplier lists its 3 outstanding bills', String(await rowsShown()));
  const tbl = (await text('#pa-bills')).replace(/\s+/g, ' ');
  assert(/S-001.*₹50,000\.00.*₹10,000\.00.*₹40,000\.00.*Partially Paid/.test(tbl) && /S-002.*₹30,000\.00.*₹0\.00.*₹30,000\.00.*Unpaid/.test(tbl), 'Each bill shows invoice, date, original, paid, balance due and status', tbl.slice(0, 400));
  assert(/Total outstanding: ₹90,000\.00/.test(tbl) && /Party total outstanding: ₹90,000\.00/.test(tbl), 'Total outstanding is shown (₹90,000.00)', tbl.slice(-300));
  assert(!(await ev("!!document.getElementById('bill-alloc-section') && !document.getElementById('bill-alloc-section').classList.contains('hidden')")), 'The old one-bill box is replaced by this panel on a Payment (no second allocation system)');
  await setVal('#pa-fq', 'S-002');
  assert((await rowsShown()) === 1, 'Filter by invoice number: S-002 only');
  await setVal('#pa-fq', '');
  await setVal('#pa-ff', '2026-12-04', 'change'); await setVal('#pa-ft', '2026-12-06', 'change');
  assert((await rowsShown()) === 1, 'Filter by invoice date: only the bill of 05-12');
  await setVal('#pa-ff', '', 'change'); await setVal('#pa-ft', '', 'change');

  await amount(25000);
  await tick('S-001');
  assert((await ev("document.querySelector('.pa-amt[data-ref=\"S-001\"]').value")) === '25000', 'Tick a bill with the payment amount 25,000: it is allocated 25,000', await ev("document.querySelector('.pa-amt[data-ref=\"S-001\"]').value"));
  assert((await text('#pa-sel')).includes('25,000.00'), 'The selected total shows 25,000');
  await tick('S-002');
  assert(!(await ev("document.querySelector('.pa-tick[data-ref=\"S-002\"]').checked")) && alerts.some((a) => /already allocated/.test(a)), 'A second bill cannot be ticked when the whole payment is already allocated (a message says so)');
  await save();
  const pA = await lastPayment();
  const sA = await bill(scr, 'S-001');
  assert(sA.paid_amount === 35000 && sA.pending_amount === 15000 && sA.status === 'Partially Paid', 'Saved: S-001 paid 35,000, remaining 15,000, Partially Paid', JSON.stringify(sA));
  assert(!errors.length, 'No script errors so far', errors.join(' | '));

  // one voucher, several bills: the amount follows the ticks
  await setVal('#v-date', '2026-12-15', 'change'); // a saved form goes back to today's date
  await pickLedger('Cr', hdfc); await pickLedger('Dr', scr);
  await until("document.querySelectorAll('#pa-bills tbody tr').length === 3", 5000);
  await tick('S-001'); await tick('S-002');
  assert((await ev("document.querySelector('.pa-amt[data-ref=\"S-001\"]').value")) === '15000' && (await ev("document.querySelector('.pa-amt[data-ref=\"S-002\"]').value")) === '30000', 'With no amount typed, ticking bills allocates their full balance (15,000 and 30,000)');
  assert((await ev("document.querySelector('#voucher-entries-tbody .entry-dr').value + '|' + [...document.querySelectorAll('#voucher-entries-tbody .entry-cr')].map((e) => e.value).join(',')")).includes('45000'), 'and the payment amount becomes 45,000 on both sides of the voucher');
  const hNow = (await bal(hdfc, '2026-12-15')).balance; // after the 25,000 saved above
  assert((await text('#pa-after')).includes(money(hNow - 45000)), `and the bank balance after payment follows (${money(hNow)} - 45,000 = ${money(hNow - 45000)})`, await text('#pa-after'));
  await save();
  const sB = await bills(scr);
  assert(sB.bills.length === 1 && sB.bills[0].bill_ref === 'S-003' && sB.bills[0].pending_amount === 20000, 'Saved: S-001 and S-002 are Fully Paid; only S-003 (20,000) remains', JSON.stringify(sB.bills));

  // advance / on account / new reference for what is left over
  const treatPay = async (value, ref) => {
    await pickLedger('Cr', hdfc); await pickLedger('Dr', scr);
    await until("!!document.getElementById('pa-bills') && !document.getElementById('pa-bills').classList.contains('hidden')", 5000);
    await amount(2000);
    await until("!!document.getElementById('pa-treat')", 3000);
    await run(`(() => { const s = document.getElementById('pa-treat'); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`, 400);
    if (ref) await setVal('#pa-treatref', ref);
    await save();
    return all('SELECT bill_type, bill_ref, amount FROM bill_allocations WHERE voucher_id = ?', [(await lastPayment()).id]);
  };
  let al = await treatPay('Advance', 'ADV-77');
  assert(al.length === 1 && al[0].bill_type === 'Advance' && al[0].bill_ref === 'ADV-77' && al[0].amount === 2000, 'Advance with a reference name is recorded (Advance 2,000)', JSON.stringify(al));
  al = await treatPay('On Account');
  assert(al.length === 1 && al[0].bill_type === 'On Account' && al[0].amount === 2000, 'On Account payment is recorded', JSON.stringify(al));
  al = await treatPay('New Ref', 'NEWREF-1');
  assert(al.length === 1 && al[0].bill_type === 'Advance' && al[0].bill_ref === 'NEWREF-1', 'New Reference is recorded as a named advance reference', JSON.stringify(al));
  assert((await bills(scr)).on_account === -6000 && (await bills(scr)).bills[0].pending_amount === 20000, 'Bills unaffected; 6,000 shown as advance paid');

  // alter a saved payment: its bills come back selected
  const payAlter = await payment('SC/PAY/ALT', '2026-12-15', hdfc, scr, 12000, [against(scr, 'S-003', 12000)]);
  await run(`openVoucherForAlter(${payAlter.json.id})`, 1800);
  await until("!!document.querySelector('.pa-amt[data-ref=\"S-003\"]') && !document.querySelector('.pa-amt[data-ref=\"S-003\"]').disabled", 5000);
  assert((await ev("document.querySelector('.pa-amt[data-ref=\"S-003\"]').value")) === '12000' && (await text('#pa-bills')).includes('₹20,000.00'), 'Altering a payment shows its bill selected with its amount, and the bill\'s balance as before this payment (20,000)');
  assert((await text('#pa-bal')).length > 0 && !(await ev("document.getElementById('pa-bank').classList.contains('hidden')")), 'The bank balance is shown while altering');
  await amount(9000);
  await setVal('.pa-amt[data-ref="S-003"]', '9000');
  await save();
  const s3 = await bill(scr, 'S-003');
  assert(s3 && s3.pending_amount === 11000 && s3.paid_amount === 9000, 'Altered to 9,000: S-003 has 11,000 outstanding', JSON.stringify(s3));
  const altVoucher = await get('SELECT total_amount FROM vouchers WHERE id = ?', [payAlter.json.id]);
  assert(altVoucher.total_amount === 9000, 'The same voucher (number kept) now carries 9,000');

  console.log('\n--- Screen: validation and other voucher types ---');
  await run("openVoucherScreen('Payment')", 1200);
  await pickLedger('Cr', hdfc); await pickLedger('Dr', scr);
  await until("document.querySelectorAll('#pa-bills tbody tr').length === 1", 5000);
  await amount(5000); await tick('S-003');
  await setVal('.pa-amt[data-ref="S-003"]', '99999');
  assert((await ev("document.querySelector('.pa-amt[data-ref=\"S-003\"]').value")) === '5000', 'Typing more than the payment / the bill into an allocation is cut back to what is allowed', await ev("document.querySelector('.pa-amt[data-ref=\"S-003\"]').value"));
  if (process.env.PAY_SHOT) { await ev("document.getElementById('pay-assist').scrollIntoView({ block: 'center' }), true"); await wait(300); fs.writeFileSync(process.env.PAY_SHOT, Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).result.data, 'base64')); }
  await run("openVoucherScreen('Receipt')", 1000);
  assert(await ev("document.getElementById('pay-assist').classList.contains('hidden')") && !(await ev("document.getElementById('bill-alloc-section').classList.contains('hidden')")), 'The Receipt screen is as before: panel hidden, its own bill box shown');
  await run("openVoucherScreen('Purchase')", 1000);
  assert(await ev("document.getElementById('pay-assist').classList.contains('hidden')") && !(await ev("document.getElementById('bill-alloc-section').classList.contains('hidden')")), 'The Purchase screen is as before');
  await run("openVoucherScreen('Contra')", 1000);
  assert(await ev("document.getElementById('pay-assist').classList.contains('hidden')") && await ev("document.getElementById('bill-alloc-section').classList.contains('hidden')"), 'A Contra still has no bill box');
  assert(!errors.length, 'No script errors during the whole screen test', errors.join(' | '));

  edge.kill();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
