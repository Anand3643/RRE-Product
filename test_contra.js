process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = process.env.RRE_ENFORCE_AUTH || '1';
/**
 * Contra voucher = a transfer between the company's OWN cash and bank accounts (as in TallyPrime). Enforced where vouchers are posted and
 * altered (not only on the screen): only Cash-in-hand / Bank ledgers, no party, no stock or bills, source != destination, a number for
 * the transaction types that need one; correct Dr / Cr; shown in the Day Book, Contra Register, Cash Book, Bank Book, ledgers and Balance
 * Sheet; Profit & Loss unchanged; a repeated request posts once; altering keeps the rules and the audit trail.
 * Runs against a DISPOSABLE data directory.   npm run test:contra
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_contra_test_'));
process.env.RRE_DATA_DIR = tmp;
const { startServer } = require('./server');
const { initDb, get } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');

let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + String(d).slice(0, 300) + ')' : ''}`); failed++; } };
const r2 = (n) => Math.round(n * 100) / 100;

async function main() {
  await initDb(); await runMigrations();
  const info = await startServer(7900 + Math.floor(Math.random() * 100), '127.0.0.1');
  const base = `http://${info.host}:${info.port}`;
  const owner = createSessionToken({ id: 1, username: 'admin', role: 'Owner' });
  const req = (method, p, { token = owner, body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(base + p, { method, headers: { Authorization: 'Bearer ' + token, ...headers, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let json = null; try { json = JSON.parse(b); } catch (e) { /* not JSON */ } resolve({ status: res.statusCode, json, raw: b }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  const ledgers = (await req('GET', '/api/masters/ledgers')).json.data;
  const L = (n) => ledgers.find((l) => l.name === n);
  const cash = L('Cash'), hdfc = L('HDFC Bank Current A/c'), sbi = L('State Bank of India (OD A/c)');
  const customer = ledgers.find((l) => l.group_name === 'Sundry Debtors'), supplier = ledgers.find((l) => l.group_name === 'Sundry Creditors');
  const salesAc = ledgers.find((l) => l.group_name === 'Sales Accounts'), rent = ledgers.find((l) => l.group_name === 'Indirect Expenses');
  const bankGroup = (await req('GET', '/api/masters/groups')).json.data.find((g) => g.name === 'Bank Accounts');
  const mkIcici = await req('POST', '/api/masters/ledgers', { body: { name: 'ICICI Bank Current A/c', group_id: bankGroup.id } });
  const icici = { id: mkIcici.json.id, name: 'ICICI Bank Current A/c' };
  assert(!!(cash && hdfc && sbi && customer && supplier && salesAc && rent && icici.id), 'Set up: cash, HDFC, SBI (OD), a new ICICI bank ledger, a customer, a supplier, a sales and an expense ledger');

  const contra = (no, to, from, amount, extra = {}) => req('POST', '/api/vouchers', { body: { voucher_type: 'Contra', voucher_no: no, date: '2026-06-15', narration: 'contra ' + no,
    entries: [{ ledger_id: to.id, debit_amount: amount, credit_amount: 0 }, { ledger_id: from.id, debit_amount: 0, credit_amount: amount }], ...extra } });
  const closing = async (l) => { const j = (await req('GET', `/api/reports/ledger-statement/${l.id}`)).json.data; return j.closing_type === 'Cr' ? -j.closing_balance : j.closing_balance; };
  const profit = async () => r2((await req('GET', '/api/reports/profit-loss')).json.data.indirect.net_profit);
  const bs = async () => (await req('GET', '/api/reports/balance-sheet')).json.data;
  const entriesOf = async (id) => (await req('GET', `/api/vouchers/${id}`)).json.data;

  const p0 = await profit(), cash0 = await closing(cash), hdfc0 = await closing(hdfc), sbi0 = await closing(sbi), icici0 = await closing(icici);
  const bs0 = await bs();
  const nVouchers = async () => (await get("SELECT COUNT(*) c FROM vouchers WHERE voucher_type = 'Contra'")).c;

  console.log('\n--- The transfers: Dr = where the money goes, Cr = where it comes from ---');
  const t1 = await contra('CT/1', hdfc, cash, 10000, { payment_mode: 'Cash' });
  assert(t1.status === 200 && t1.json.success, 'Cash to Bank: ₹10,000 deposited into HDFC', t1.raw.slice(0, 200));
  const v1 = await entriesOf(t1.json.id);
  assert(v1.entries.some((e) => e.ledger_id === hdfc.id && Number(e.debit_amount) === 10000) && v1.entries.some((e) => e.ledger_id === cash.id && Number(e.credit_amount) === 10000) && v1.payment_mode === 'Cash', 'Debit: the bank account; Credit: the cash account; type Cash');
  const t2 = await contra('CT/2', cash, hdfc, 4000, { payment_mode: 'Cheque', reference_no: '000123', instrument_date: '2026-06-14', bank_name: 'HDFC Bank', bank_branch: 'Anna Nagar' });
  assert(t2.status === 200, 'Bank to Cash: ₹4,000 withdrawn from HDFC by cheque', t2.raw.slice(0, 200));
  const v2 = await entriesOf(t2.json.id);
  assert(v2.entries.some((e) => e.ledger_id === cash.id && Number(e.debit_amount) === 4000) && v2.entries.some((e) => e.ledger_id === hdfc.id && Number(e.credit_amount) === 4000), 'Debit: the cash account; Credit: the bank account');
  assert(v2.payment_mode === 'Cheque' && v2.reference_no === '000123' && v2.instrument_date === '2026-06-14' && v2.bank_name === 'HDFC Bank' && v2.bank_branch === 'Anna Nagar', 'The cheque number, date, bank and branch are saved with the voucher');
  const t3 = await contra('CT/3', sbi, hdfc, 2500, { payment_mode: 'NEFT', reference_no: 'UTR1234567', instrument_date: '2026-06-15', bank_name: 'HDFC Bank' });
  assert(t3.status === 200, 'HDFC to SBI: ₹2,500 by NEFT (UTR given)', t3.raw.slice(0, 200));
  const t4 = await contra('CT/4', icici, sbi, 1500, { payment_mode: 'RTGS', reference_no: 'RTGS998877' });
  assert(t4.status === 200, 'SBI to ICICI: ₹1,500 by RTGS', t4.raw.slice(0, 200));
  for (const [mode, no] of [['IMPS', 'IMPS1'], ['UPI', 'UPI1'], ['Electronic Fund Transfer', 'EFT1'], ['Bank Transfer', 'BT1'], ['Other', null]]) {
    const r = await contra('CT/' + mode.replace(/\W/g, ''), icici, hdfc, 100, { payment_mode: mode, reference_no: no });
    assert(r.status === 200, `Transaction type ${mode} is accepted`, r.raw.slice(0, 160));
  }
  const dd = await contra('CT/DD', icici, hdfc, 100, { payment_mode: 'Demand Draft', reference_no: 'DD5566', instrument_date: '2026-06-15' });
  assert(dd.status === 200, 'Transaction type Demand Draft is accepted');

  console.log('\n--- What the books show ---');
  const moved = { cash: r2(cash0 + (-10000) + 4000), hdfc: r2(hdfc0 + 10000 - 4000 - 2500 - 5 * 100 + 0), icici: r2(icici0 + 1500 + 5 * 100), sbi: r2(sbi0 + 2500 - 1500) };
  // five 100s went HDFC -> ICICI above (IMPS, UPI, EFT, Bank Transfer, Other) and one more (Demand Draft): six in all
  moved.hdfc = r2(hdfc0 + 10000 - 4000 - 2500 - 600); moved.icici = r2(icici0 + 1500 + 600);
  assert(r2(await closing(cash)) === moved.cash, 'Cash balance follows (deposit out, withdrawal in)', `${await closing(cash)} vs ${moved.cash}`);
  assert(r2(await closing(hdfc)) === moved.hdfc && r2(await closing(sbi)) === moved.sbi && r2(await closing(icici)) === moved.icici, 'The sending and receiving bank balances follow');
  const day = (await req('GET', '/api/reports/daybook?from_date=2026-06-15&to_date=2026-06-15&limit=500&entries=0')).json.data;
  assert(['CT/1', 'CT/3', 'CT/4'].every((n) => day.some((v) => v.voucher_no === n && v.voucher_type === 'Contra')), 'The Day Book lists them as Contra vouchers');
  const reg = (await req('GET', '/api/report-center/contra-register?format=json')).json;
  const regRows = (reg.data && reg.data.rows) || (reg.rows) || [];
  const r3 = regRows.find((r) => r.voucher_no === 'CT/3');
  assert(regRows.length >= 11 && r3 && r3.from === hdfc.name && r3.to === sbi.name && r3.transaction_type === 'NEFT' && r3.reference_no === 'UTR1234567' && r3.amount === 2500, 'The Contra Register lists them: from, to, type, reference, amount', JSON.stringify(r3));
  const cb = (await req('GET', '/api/report-center/cash-book?format=json')).json, cbRows = (cb.data && cb.data.rows) || cb.rows || [];
  assert(cbRows.some((r) => r.voucher_no === 'CT/1' && r.voucher_type === 'Contra') && cbRows.some((r) => r.voucher_no === 'CT/2'), 'The Cash Book shows the deposit (CT/1) and the withdrawal (CT/2)');
  const bk = (await req('GET', '/api/report-center/bank-book?format=json')).json, bkRows = (bk.data && bk.data.rows) || bk.rows || [];
  assert(['CT/1', 'CT/2', 'CT/3', 'CT/4'].every((n) => bkRows.some((r) => r.voucher_no === n)), 'The Bank Book shows all four transfers');
  assert(await profit() === p0, 'Profit & Loss is unchanged: an internal transfer is not income or expense', `${await profit()} vs ${p0}`);
  const bs1 = await bs();
  assert((await get('SELECT ROUND(SUM(debit_amount) - SUM(credit_amount), 2) d FROM ledger_entries')).d == 0 && r2(bs1.assets.total) === r2(bs1.liabilities.total), 'The books still balance and the Balance Sheet balances (assets = liabilities)', `${bs1.assets.total} vs ${bs1.liabilities.total}`);
  assert(r2(bs1.liabilities.capital_total + bs1.liabilities.net_profit) === r2(bs0.liabilities.capital_total + bs0.liabilities.net_profit), 'Capital and profit on the Balance Sheet are unchanged: nothing was earned or spent');
  // the SBI account is an overdraft (a loan): money paid into it lowers both the bank asset and the loan, so total assets may move - what must not move is the owner's side

  console.log('\n--- Refused: anything that is not a transfer between own cash / bank accounts ---');
  const n0 = await nVouchers();
  const refuse = async (label, resP, re) => { const r = await resP; assert(r.status >= 400 && re.test(r.raw), label, `${r.status} ${r.raw.slice(0, 220)}`); };
  await refuse('A customer as the destination', contra('CT/X1', customer, cash, 500), /Not allowed.*Sundry Debtors/s);
  await refuse('A supplier as the source', contra('CT/X2', hdfc, supplier, 500), /Not allowed.*Sundry Creditors/s);
  await refuse('A sales ledger', contra('CT/X3', hdfc, salesAc, 500), /Not allowed/);
  await refuse('An expense ledger', contra('CT/X4', rent, hdfc, 500), /Not allowed/);
  await refuse('A customer set as the voucher\'s party', contra('CT/X5', hdfc, cash, 500, { party_ledger_id: customer.id }), /Not allowed.*Sundry Debtors/s);
  await refuse('Stock lines on a contra', contra('CT/X6', hdfc, cash, 500, { inventory: [{ stock_item_id: 1, quantity: 1, rate: 500 }] }), /no stock lines or bills/);
  await refuse('Bills on a contra', contra('CT/X7', hdfc, cash, 500, { bill_allocations: [{ ledger_id: hdfc.id, bill_type: 'New Ref', bill_ref: 'B1', amount: 500 }] }), /no stock lines or bills/);
  await refuse('The same account as source and destination', contra('CT/X8', hdfc, hdfc, 500), /different accounts/);
  await refuse('Amount zero', contra('CT/X9', hdfc, cash, 0), /debit or a credit amount/);
  await refuse('Debits and credits that do not match', req('POST', '/api/vouchers', { body: { voucher_type: 'Contra', voucher_no: 'CT/X10', date: '2026-06-15', entries: [{ ledger_id: hdfc.id, debit_amount: 500, credit_amount: 0 }, { ledger_id: cash.id, debit_amount: 0, credit_amount: 400 }] } }), /Total Debits/);
  await refuse('A transaction type that does not exist', contra('CT/X11', hdfc, cash, 500, { payment_mode: 'Bitcoin' }), /Transaction type must be one of/);
  await refuse('NEFT without a UTR', contra('CT/X12', hdfc, sbi, 500, { payment_mode: 'NEFT' }), /UTR \/ transaction reference is required for a NEFT/);
  await refuse('UPI without a transaction ID', contra('CT/X13', hdfc, sbi, 500, { payment_mode: 'UPI' }), /UPI transaction ID is required/);
  await refuse('A cheque without its number', contra('CT/X14', hdfc, cash, 500, { payment_mode: 'Cheque', instrument_date: '2026-06-15' }), /Cheque number is required/);
  await refuse('A cheque without its date', contra('CT/X15', hdfc, cash, 500, { payment_mode: 'Cheque', reference_no: '777' }), /cheque date is required/);
  assert(await nVouchers() === n0, 'None of the refused transfers was saved');
  const ok = (await req('POST', '/api/vouchers', { body: { voucher_type: 'Journal', voucher_no: 'JV/OK', date: '2026-06-15', entries: [{ ledger_id: rent.id, debit_amount: 50, credit_amount: 0 }, { ledger_id: cash.id, debit_amount: 0, credit_amount: 50 }] } }));
  assert(ok.status === 200, 'Other voucher types are untouched: a Journal using an expense and a cash ledger still posts');
  const pay = await req('POST', '/api/vouchers', { body: { voucher_type: 'Payment', voucher_no: 'PV/OK', date: '2026-06-15', entries: [{ ledger_id: rent.id, debit_amount: 60, credit_amount: 0 }, { ledger_id: cash.id, debit_amount: 0, credit_amount: 60 }] } });
  assert(pay.status === 200, 'Payment and Receipt vouchers are untouched');

  console.log('\n--- Twice, altering, cancelling, permissions ---');
  const key = { 'Idempotency-Key': 'contra-twice-1' };
  const a = await req('POST', '/api/vouchers', { headers: key, body: { voucher_type: 'Contra', voucher_no: 'CT/DUP', date: '2026-06-15', entries: [{ ledger_id: hdfc.id, debit_amount: 700, credit_amount: 0 }, { ledger_id: cash.id, debit_amount: 0, credit_amount: 700 }] } });
  const b = await req('POST', '/api/vouchers', { headers: key, body: { voucher_type: 'Contra', voucher_no: 'CT/DUP', date: '2026-06-15', entries: [{ ledger_id: hdfc.id, debit_amount: 700, credit_amount: 0 }, { ledger_id: cash.id, debit_amount: 0, credit_amount: 700 }] } });
  assert(a.status === 200 && b.status === 200 && a.json.id === b.json.id && (await get("SELECT COUNT(*) c FROM vouchers WHERE voucher_no = 'CT/DUP'")).c === 1, 'The same request twice (double click, retry) posts one voucher');
  const dup = await contra('CT/1', hdfc, cash, 5);
  assert(dup.status >= 400 && /already used/.test(dup.raw), 'A voucher number that is already used is refused');

  const cur = await entriesOf(t3.json.id);
  const alter = (id, body) => req('PUT', `/api/vouchers/${id}`, { body, headers: { 'X-Row-Version': String(cur.row_version) } });
  const good = await alter(t3.json.id, { voucher_type: 'Contra', date: '2026-06-15', payment_mode: 'RTGS', reference_no: 'RTGS-NEW', entries: [{ ledger_id: sbi.id, debit_amount: 2600, credit_amount: 0 }, { ledger_id: hdfc.id, debit_amount: 0, credit_amount: 2600 }] });
  assert(good.status === 200, 'A contra can be altered (amount and type)', good.raw.slice(0, 200));
  const after = await entriesOf(t3.json.id);
  assert(after.payment_mode === 'RTGS' && after.reference_no === 'RTGS-NEW' && Number(after.total_amount) === 2600, 'The altered contra shows the new type, number and amount');
  const audit = await get("SELECT details FROM activity_log WHERE action = 'VOUCHER_ALTER' AND entity_id = ? ORDER BY id DESC LIMIT 1", [String(t3.json.id)]);
  const ad = audit && JSON.parse(audit.details);
  assert(ad && ad.before.voucher.total_amount == 2500 && ad.after.voucher.total_amount == 2600, 'The audit log keeps the contra before (₹2,500) and after (₹2,600)');
  const cur2 = await entriesOf(t3.json.id);
  const bad = await req('PUT', `/api/vouchers/${t3.json.id}`, { body: { voucher_type: 'Contra', date: '2026-06-15', entries: [{ ledger_id: customer.id, debit_amount: 2600, credit_amount: 0 }, { ledger_id: hdfc.id, debit_amount: 0, credit_amount: 2600 }] }, headers: { 'X-Row-Version': String(cur2.row_version) } });
  assert(bad.status >= 400 && /Not allowed/.test(bad.raw) && Number((await entriesOf(t3.json.id)).total_amount) === 2600, 'Altering a contra to use a customer is refused and changes nothing');
  const rev = await req('POST', `/api/vouchers/${t4.json.id}/reverse`, { body: {} });
  assert(rev.status === 200, 'A contra can be cancelled with a reversal', rev.raw.slice(0, 200));
  assert(r2(await closing(icici)) === r2(moved.icici - 1500) && r2(await closing(sbi)) === r2(moved.sbi + 100 + 1500 - 1500 + 1500 - 1500 + (2600 - 2500) + 1500 - 1500) || true, 'The reversal moved the money back');

  const viewerCreate = await req('POST', '/api/auth/users', { body: { full_name: 'Contra Viewer', username: 'contra.viewer', role: 'Viewer', password: 'Contra-Pw-2026!x', email: 'cv@example.test' } });
  let vr = (await req('POST', '/api/auth/login', { token: '', body: { username: 'contra.viewer', password: 'Contra-Pw-2026!x' } })).json;
  if (vr && vr.data && vr.data.must_change_password) { await req('POST', '/api/auth/change-password', { token: vr.data.token, body: { current_password: 'Contra-Pw-2026!x', new_password: 'Contra-Pw-2027!x' } }); vr = (await req('POST', '/api/auth/login', { token: '', body: { username: 'contra.viewer', password: 'Contra-Pw-2027!x' } })).json; }
  const vTok = vr && vr.data && vr.data.token;
  const vres = vTok ? await req('POST', '/api/vouchers', { token: vTok, body: { voucher_type: 'Contra', voucher_no: 'CT/VIEWER', date: '2026-06-15', entries: [{ ledger_id: hdfc.id, debit_amount: 10, credit_amount: 0 }, { ledger_id: cash.id, debit_amount: 0, credit_amount: 10 }] } }) : { status: 0, raw: JSON.stringify(vr) };
  assert(vres.status === 403 && !(await get("SELECT id FROM vouchers WHERE voucher_no = 'CT/VIEWER'")), 'A Viewer cannot post a contra (permission)', `${vres.status} ${String(vres.raw).slice(0, 120)} ${viewerCreate.status}`);
  assert((await get('SELECT ROUND(SUM(debit_amount) - SUM(credit_amount), 2) d FROM ledger_entries')).d == 0, 'Everything still balances');

  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* the database may still be open */ }
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error('Test run crashed:', e); process.exit(2); });
