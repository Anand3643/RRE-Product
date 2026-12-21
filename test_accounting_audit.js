process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * Accounting audit: real vouchers posted through the API into empty throw-away books, each report compared with figures worked out by hand.
 *   node test_accounting_audit.js            (never touches the program's own data folder)
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_audit_'));
process.env.RRE_DATA_ROOT = path.join(tmp, 'data');

const { startServer } = require('./server');
const db = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');

let passed = 0, failed = 0, section = '';
const fails = [];
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const S = (name) => { section = name; console.log(`\n--- ${name} ---`); };
const is = (name, actual, expected) => {
  const ok = typeof expected === 'number' ? typeof actual === 'number' && Math.abs(r2(actual) - r2(expected)) < 0.011 : JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { passed++; console.log(`  PASS ${name}`); } else { failed++; fails.push({ section, name, expected, actual }); console.log(`  FAIL ${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); }
};

let base, token;
function req(method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const r = http.request(base + p, { method, headers: { Authorization: 'Bearer ' + token, 'X-RRE-Client': 'audit', ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...headers } }, (res) => {
      let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (e) { /* not JSON */ } resolve({ status: res.statusCode, json: j, headers: res.headers }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
const D = async (m, p, b, h) => { const r = await req(m, p, b, h); if (!r.json || r.json.success === false) throw new Error(`${m} ${p}: ${r.status} ${r.json && r.json.error}`); return r.json.data !== undefined ? r.json.data : r.json; };

const FY = { from: '2026-04-01', to: '2027-03-31' }, DAY = '2026-06-15';
let groups = [], ledgers = [];
const refresh = async () => { groups = await D('GET', '/api/masters/groups'); ledgers = await D('GET', '/api/masters/ledgers'); };
const gid = (n) => { const g = groups.find((x) => x.name === n); if (!g) throw new Error('No group ' + n); return g.id; };
async function L(name, group, opening = 0, type = 'Dr', extra = {}) {
  let l = ledgers.find((x) => x.name === name);
  if (!l) { await D('POST', '/api/masters/ledgers', { name, group_id: gid(group), opening_balance: opening, opening_balance_type: type, ...extra }); await refresh(); l = ledgers.find((x) => x.name === name); }
  return l;
}
/** lines: [[ledger, debit, credit]] */
const body = (type, lines, extra = {}) => ({ voucher_type: type, date: DAY, ...extra, entries: lines.map(([l, dr, cr]) => ({ ledger_id: l.id, debit_amount: dr || 0, credit_amount: cr || 0, particulars: l.name })) });
const V = (type, lines, extra, headers) => D('POST', '/api/vouchers', body(type, lines, extra), headers);

let A = {}; // the company's everyday ledgers
async function fresh(country = 'IN') {
  await db.resetCleanCompany({ backup: false, fresh: true });
  for (const t of ['voucher_vat_lines', 'voucher_vat', 'voucher_gst', 'exchange_rates', 'company_currencies']) await db.run(`DELETE FROM ${t}`).catch(() => {});
  await db.run("UPDATE company_info SET state = 'Tamil Nadu', state_code = '33', financial_year_from = ?, books_beginning_from = ?, country_code = ?, formal_currency_name = ?, tax_reg_no = NULL",
    [FY.from, FY.from, country, country === 'AE' ? 'AED' : 'INR']);
  await db.run("INSERT INTO godowns (name, location) VALUES ('Main Location', 'Primary Godown')").catch(() => {});
  await refresh();
  const cash = ledgers.find((l) => l.group_name === 'Cash-in-hand') || await L('Cash', 'Cash-in-hand');
  A = {
    cash, bank: await L('Audit Bank A', 'Bank Accounts'), bank2: await L('Audit Bank B', 'Bank Accounts'), capital: await L('Audit Capital', 'Capital Account', 0, 'Cr'),
    sales: await L('Audit Sales', 'Sales Accounts', 0, 'Cr'), purch: await L('Audit Purchase', 'Purchase Accounts'), cust: await L('Audit Customer', 'Sundry Debtors'), supp: await L('Audit Supplier', 'Sundry Creditors', 0, 'Cr'),
    ocgst: await L('Output CGST 9%', 'Duties & Taxes', 0, 'Cr'), osgst: await L('Output SGST 9%', 'Duties & Taxes', 0, 'Cr'), oigst: await L('Output IGST 18%', 'Duties & Taxes', 0, 'Cr'),
    icgst: await L('Input CGST 9%', 'Duties & Taxes'), isgst: await L('Input SGST 9%', 'Duties & Taxes'), rent: await L('Audit Rent', 'Indirect Expenses')
  };
}

/** every figure the reports show, plus each ledger's closing balance from the Trial Balance (+ = debit) */
async function figures(to = FY.to, from = FY.from) {
  const [tb, pl, bs] = await Promise.all([D('GET', `/api/reports/trial-balance/tree?from=${from}&date=${to}`), D('GET', `/api/reports/profit-loss?date=${to}`), D('GET', `/api/reports/balance-sheet?date=${to}`)]);
  const bal = {};
  const walk = (g) => { g.ledgers.forEach((l) => { bal[l.name] = r2(l.v.cd - l.v.cc); }); g.groups.forEach(walk); };
  tb.roots.forEach(walk); tb.orphans.forEach((l) => { bal[l.name] = r2(l.v.cd - l.v.cc); });
  return { tb, pl, bs, bal, b: (l) => bal[l.name] || 0, sales: pl.trading.sales, gp: pl.trading.gross_profit, np: pl.indirect.net_profit, cogs: pl.cogs };
}
/** the checks every scenario ends with: the books balance */
async function balanced(f, label) {
  is(`${label}: trial balance debit = credit (or differs only by opening stock/balances)`, r2(f.tb.totals.d), r2(f.tb.totals.c));
  is(`${label}: balance sheet assets = liabilities`, r2(f.bs.assets.total), r2(f.bs.liabilities.total));
  const uneven = await db.all('SELECT voucher_id FROM ledger_entries GROUP BY voucher_id HAVING ABS(SUM(debit_amount) - SUM(credit_amount)) > 0.004');
  is(`${label}: every voucher balances`, uneven.length, 0);
}
const count = async (t) => Number((await db.get(`SELECT COUNT(*) AS n FROM ${t}`)).n);
async function item(name, opening_qty = 0, opening_rate = 0) {
  const sg = (await D('GET', '/api/masters/stock-groups'))[0], uom = (await D('GET', '/api/masters/uom'))[0];
  await D('POST', '/api/masters/stock-items', { name, stock_group_id: sg.id, uom_id: uom.id, gst_rate: 18, opening_qty, opening_rate });
  return (await D('GET', '/api/masters/stock-items')).find((i) => i.name === name);
}
const inv = (it, quantity, rate) => [{ stock_item_id: it.id, quantity, rate, amount: r2(quantity * rate) }];
const stock = async (it) => (await D('GET', '/api/reports/stock-summary')).items.find((i) => i.id === it.id);

async function scenarios() {
  S('TEST A - cash sale 10,000 + GST 18%');
  await fresh();
  await V('Sales', [[A.cash, 11800, 0], [A.sales, 0, 10000], [A.ocgst, 0, 900], [A.osgst, 0, 900]], { party_ledger_id: A.cash.id });
  let f = await figures();
  is('Cash debit', f.b(A.cash), 11800); is('Sales credit', f.b(A.sales), -10000); is('Output GST credit', f.b(A.ocgst) + f.b(A.osgst), -1800);
  is('P&L sales', f.sales, 10000); is('Net profit', f.np, 10000);
  let gst = await D('GET', '/api/reports/gst');
  is('GSTR-1 taxable value', gst.gstr1.total_taxable, 10000); is('GSTR-1 tax', gst.gstr1.total_outward_tax, 1800);
  is('Day Book has one voucher', (await D('GET', `/api/reports/daybook?from_date=${FY.from}&to_date=${FY.to}`)).length, 1);
  await balanced(f, 'A');
  await V('Sales', [[A.cash, 1180, 0], [A.sales, 0, 1000], [A.ocgst, 0, 90], [A.osgst, 0, 90]]);
  gst = await D('GET', '/api/reports/gst');
  is('A sale saved without a party still appears in GSTR-1', gst.gstr1.total_taxable, 11000);

  S('TEST B - credit sale 20,000 + GST 18%');
  await fresh();
  await V('Sales', [[A.cust, 23600, 0], [A.sales, 0, 20000], [A.ocgst, 0, 1800], [A.osgst, 0, 1800]], { party_ledger_id: A.cust.id, bill_allocations: [{ ledger_id: A.cust.id, bill_type: 'New Ref', bill_ref: 'B1', amount: 23600 }] });
  f = await figures();
  is('Customer debit', f.b(A.cust), 23600); is('Sales credit', f.b(A.sales), -20000); is('Output GST credit', f.b(A.ocgst) + f.b(A.osgst), -3600);
  let outs = await D('GET', '/api/reports/outstandings');
  is('Receivable outstanding', r2(outs.receivables.reduce((s, b) => s + b.pending_amount, 0)), 23600);
  await V('Receipt', [[A.bank, 10000, 0], [A.cust, 0, 10000]], { party_ledger_id: A.cust.id, bill_allocations: [{ ledger_id: A.cust.id, bill_type: 'Agst Ref', bill_ref: 'B1', amount: 10000 }] });
  f = await figures(); outs = await D('GET', '/api/reports/outstandings');
  is('Partial receipt: customer now owes', f.b(A.cust), 13600); is('Partial receipt: bill outstanding', r2(outs.receivables.reduce((s, b) => s + b.pending_amount, 0)), 13600);
  is('Receipt is not counted as sales again', f.sales, 20000);
  await V('Receipt', [[A.cash, 5000, 0], [A.cust, 0, 5000]], { party_ledger_id: A.cust.id, bill_allocations: [{ ledger_id: A.cust.id, bill_type: 'Advance', bill_ref: 'ADV1', amount: 5000 }] });
  f = await figures(); is('Advance receipt is not income', f.np, 20000); is('Advance reduces what the customer owes', f.b(A.cust), 8600);
  await balanced(f, 'B');

  S('TEST C, D, E - expense, capital, bank transfer');
  await fresh();
  await V('Receipt', [[A.cash, 50000, 0], [A.capital, 0, 50000]]);
  f = await figures(); is('D: capital introduced is not income', f.np, 0); is('D: cash', f.b(A.cash), 50000); is('D: capital credit', f.b(A.capital), -50000); is('D: balance sheet capital', f.bs.liabilities.capital_total, 50000);
  await V('Payment', [[A.rent, 5000, 0], [A.cash, 0, 5000]]);
  f = await figures(); is('C: expense debit', f.b(A.rent), 5000); is('C: cash', f.b(A.cash), 45000); is('C: net loss', f.np, -5000);
  await V('Contra', [[A.bank, 20000, 0], [A.cash, 0, 20000]]);
  await V('Contra', [[A.bank2, 10000, 0], [A.bank, 0, 10000]], { payment_mode: 'Cash' });
  f = await figures(); is('E: receiving bank', f.b(A.bank2), 10000); is('E: sending bank', f.b(A.bank), 10000); is('E: cash', f.b(A.cash), 25000); is('E: profit unchanged', f.np, -5000);
  let r = await req('POST', '/api/vouchers', body('Contra', [[A.rent, 100, 0], [A.cash, 0, 100]]));
  is('Contra to an expense ledger is refused', r.status, 400);
  const st = await D('GET', `/api/reports/ledger-statement/${A.cash.id}?from=${FY.from}&to=${FY.to}`);
  const stRows = st.statement || st.entries || [];
  is('Cash Book lists the three cash entries', stRows.length, 3);
  await balanced(f, 'C-E');

  S('TEST F - inventory sale: opening stock 6,000, sold for 10,000');
  await fresh();
  let it = await item('Audit Pump', 1, 6000);
  await D('PUT', `/api/masters/ledgers/${A.capital.id}`, { name: A.capital.name, group_id: gid('Capital Account'), opening_balance: 6000, opening_balance_type: 'Cr' });
  await V('Sales', [[A.cust, 11800, 0], [A.sales, 0, 10000], [A.ocgst, 0, 900], [A.osgst, 0, 900]], { party_ledger_id: A.cust.id, inventory: inv(it, 1, 10000) });
  f = await figures();
  is('Sales revenue', f.sales, 10000); is('Cost of goods sold', f.cogs, 6000); is('Gross profit', f.gp, 4000); is('Output GST', -(f.b(A.ocgst) + f.b(A.osgst)), 1800); is('Receivable', f.b(A.cust), 11800);
  is('Closing stock quantity', (await stock(it)).closing_qty, 0); is('Closing stock value', f.pl.trading.closing_stock, 0); is('Balance sheet total', f.bs.assets.total, 11800);
  await balanced(f, 'F');

  S('Purchases, weighted average, returns, GST set-off');
  await fresh();
  it = await item('Audit Valve');
  const buy = (q, rate) => V('Purchase', [[A.purch, q * rate, 0], [A.icgst, q * rate * 0.09, 0], [A.isgst, q * rate * 0.09, 0], [A.supp, 0, q * rate * 1.18]], { party_ledger_id: A.supp.id, inventory: inv(it, q, rate) });
  await buy(10, 100); await buy(10, 200);
  await V('Sales', [[A.cust, 1770, 0], [A.sales, 0, 1500], [A.ocgst, 0, 135], [A.osgst, 0, 135]], { party_ledger_id: A.cust.id, inventory: inv(it, 5, 300) });
  f = await figures(); let s = await stock(it);
  is('Stock quantity', s.closing_qty, 15); is('Average cost', s.valuation_rate, 150); is('Closing stock value', f.pl.trading.closing_stock, 2250); is('Cost of goods sold', f.cogs, 750); is('Gross profit', f.gp, 750);
  await V('Credit Note', [[A.sales, 300, 0], [A.ocgst, 27, 0], [A.osgst, 27, 0], [A.cust, 0, 354]], { party_ledger_id: A.cust.id, inventory: inv(it, 1, 300) });
  f = await figures(); s = await stock(it);
  is('Sales return: net sales', f.sales, 1200); is('Sales return: stock back', s.closing_qty, 16); is('Sales return: at cost, average unchanged', s.valuation_rate, 150); is('Sales return: gross profit', f.gp, 600); is('Sales return: customer', f.b(A.cust), 1416);
  await V('Debit Note', [[A.supp, 236, 0], [A.purch, 0, 200], [A.icgst, 0, 18], [A.isgst, 0, 18]], { party_ledger_id: A.supp.id, inventory: inv(it, 1, 200) });
  f = await figures(); s = await stock(it);
  is('Purchase return: stock', s.closing_qty, 15); is('Purchase return: supplier owed', -f.b(A.supp), 3304); is('Purchase return: net purchases', f.pl.trading.purchases, 2800);
  is('Purchase return: average cost of the 19 units kept', s.valuation_rate, r2(2800 / 19));
  gst = await D('GET', '/api/reports/gst');
  is('GSTR-3B outward tax after sales return', gst.gstr3b.table_3_1_outward.cgst + gst.gstr3b.table_3_1_outward.sgst, 216);
  is('GSTR-3B input credit after purchase return', gst.gstr3b.table_4_itc.total_itc, 504);
  await V('Payment', [[A.supp, 1000, 0], [A.bank, 0, 1000]], { party_ledger_id: A.supp.id });
  f = await figures(); is('Supplier payment is not a second purchase', f.pl.trading.purchases, 2800);
  await balanced(f, 'Inventory');

  S('Adjustments and ledger mapping');
  await fresh();
  const dep = await L('Audit Depreciation', 'Indirect Expenses'), mach = await L('Audit Machine', 'Fixed Assets'), salary = await L('Audit Salary', 'Indirect Expenses'), osSal = await L('Salary Payable', 'Provisions', 0, 'Cr');
  const prepaid = await L('Prepaid Insurance', 'Loans & Advances (Asset)'), ins = await L('Audit Insurance', 'Indirect Expenses'), accrued = await L('Accrued Commission', 'Current Assets'), comm = await L('Commission Received', 'Indirect Incomes', 0, 'Cr');
  const loan = await L('Audit Loan', 'Secured Loans', 0, 'Cr'), interest = await L('Loan Interest', 'Indirect Expenses'), drawings = await L('Audit Drawings', 'Capital Account');
  const freight = await L('Freight Inward', 'Direct Expenses'), discA = await L('Discount Allowed', 'Indirect Expenses'), discR = await L('Discount Received', 'Indirect Incomes', 0, 'Cr');
  await V('Receipt', [[A.bank, 100000, 0], [loan, 0, 100000]]);
  f = await figures(); is('Loan received is not income', f.np, 0); is('Loan shown under Loans', f.bs.liabilities.loans_total, 100000);
  await V('Payment', [[loan, 10000, 0], [interest, 1000, 0], [A.bank, 0, 11000]]);
  await V('Payment', [[mach, 50000, 0], [A.bank, 0, 50000]]);
  await V('Journal', [[dep, 5000, 0], [mach, 0, 5000]]);
  await V('Journal', [[salary, 8000, 0], [osSal, 0, 8000]]);
  await V('Payment', [[ins, 12000, 0], [A.bank, 0, 12000]]);
  await V('Journal', [[prepaid, 3000, 0], [ins, 0, 3000]]);
  await V('Journal', [[accrued, 2000, 0], [comm, 0, 2000]]);
  await V('Payment', [[drawings, 4000, 0], [A.bank, 0, 4000]]);
  await V('Payment', [[freight, 700, 0], [A.bank, 0, 700]]);
  await V('Journal', [[discA, 300, 0], [A.cust, 0, 300]]);
  await V('Journal', [[A.supp, 500, 0], [discR, 0, 500]]);
  f = await figures();
  // expenses 1000 + 5000 + 8000 + 9000 + 700 + 300 = 24000; incomes 2000 + 500 = 2500
  is('Gross profit (freight inward is a direct expense)', f.gp, -700); is('Net profit (drawings and loan principal excluded)', f.np, -21500);
  is('Fixed assets after depreciation', f.bs.assets.fixed_assets_total, 45000); is('Loan after principal repayment', f.bs.liabilities.loans_total, 90000);
  is('Drawings reduce capital', f.bs.liabilities.capital_total, -4000); is('Outstanding salary is a liability', -f.b(osSal), 8000); is('Prepaid insurance is an asset', f.b(prepaid), 3000);
  await balanced(f, 'Adjustments');
  const rentGroup = (g) => D('PUT', `/api/masters/ledgers/${dep.id}`, { name: dep.name, group_id: gid(g), opening_balance: 0, opening_balance_type: 'Dr' });
  await rentGroup('Direct Expenses'); f = await figures(); is('Moving a ledger to Direct Expenses moves it into gross profit', f.gp, -5700); is('... net profit unchanged', f.np, -21500);
  await D('POST', '/api/masters/groups', { name: 'Audit Factory Costs', parent_id: gid('Direct Expenses') }); await refresh();
  await rentGroup('Audit Factory Costs'); f = await figures(); is('A sub-group of Direct Expenses counts in gross profit', f.gp, -5700);
  const gb = await D('GET', `/api/reports/group-balances?groups=Direct%20Expenses&from=${FY.from}&to=${FY.to}`);
  is('Group Summary includes sub-group ledgers', (gb.ledgers || gb.rows || gb).map((l) => l.name).sort(), ['Audit Depreciation', 'Freight Charges', 'Freight Inward']);

  S('Alter, cancel, delete, duplicate posting, atomicity');
  await fresh();
  it = await item('Audit Motor', 10, 100);
  const sale = body('Sales', [[A.cash, 1000, 0], [A.sales, 0, 1000]], { party_ledger_id: A.cash.id, inventory: inv(it, 2, 500) });
  const first = await D('POST', '/api/vouchers', sale, { 'Idempotency-Key': 'audit-1' }), second = await D('POST', '/api/vouchers', sale, { 'Idempotency-Key': 'audit-1' });
  is('Same save sent twice posts once', [await count('vouchers'), first.id === second.id, (await stock(it)).closing_qty], [1, true, 8]);
  await Promise.all([1, 2, 3].map(() => req('POST', '/api/vouchers', sale, { 'Idempotency-Key': 'audit-2' })));
  is('Three simultaneous clicks post once', await count('vouchers'), 2);
  const seen = await D('GET', `/api/vouchers/${first.id}`);
  const altered = body('Sales', [[A.cash, 1500, 0], [A.sales, 0, 1500]], { voucher_no: seen.voucher_no, party_ledger_id: A.cash.id, inventory: inv(it, 3, 500) });
  await D('PUT', `/api/vouchers/${first.id}`, altered, { 'X-Row-Version': String(seen.row_version) });
  f = await figures(); is('Alter: sales replaced, not added', f.sales, 2500); is('Alter: stock', (await stock(it)).closing_qty, 5); is('Alter: no extra voucher', await count('vouchers'), 2);
  r = await req('PUT', `/api/vouchers/${first.id}`, altered, { 'X-Row-Version': String(seen.row_version) });
  is('A second person saving an older copy is refused', r.status, 409);
  await D('DELETE', `/api/vouchers/${first.id}`);
  f = await figures(); is('Delete: sales removed', f.sales, 1000); is('Delete: stock restored', (await stock(it)).closing_qty, 8); is('Delete: cash', f.b(A.cash), 1000);
  const rv = await D('POST', `/api/vouchers/${second.id === first.id ? (await db.get('SELECT MAX(id) AS id FROM vouchers')).id : second.id}/reverse`, { date: DAY });
  f = await figures(); is('Cancel by reversal: sales back to nil', f.sales, 0); is('Cancel: cash back to nil', f.b(A.cash), 0); is('Cancel: stock back', (await stock(it)).closing_qty, 10);
  is('Cancel keeps both vouchers', [await count('vouchers'), !!rv.voucher_no], [2, true]);
  const before = [await count('vouchers'), await count('ledger_entries'), await count('inventory_entries')];
  r = await req('POST', '/api/vouchers', body('Sales', [[A.cash, 100, 0], [A.sales, 0, 90]])); is('Unbalanced voucher is refused', r.status, 400);
  r = await req('POST', '/api/vouchers', { ...sale, inventory: [{ stock_item_id: 999999, quantity: 1, rate: 1000, amount: 1000 }] }); is('A voucher with a missing stock item is refused', r.status >= 400, true);
  r = await req('POST', '/api/vouchers', { ...sale, voucher_no: rv.voucher_no, voucher_type: rv.voucher_type || 'Sales' }); is('A used voucher number is refused', r.status >= 400, true);
  is('Refused vouchers leave nothing behind', [await count('vouchers'), await count('ledger_entries'), await count('inventory_entries')], before);
  r = await req('POST', '/api/vouchers', body('Sales', [[A.cash, 100, 0], [A.sales, 0, 100]], { date: '2026-02-30' })); is('An impossible date (30 February) is refused', r.status, 400);
  await balanced(await figures(), 'Integrity');

  S('Dates: periods and opening stock');
  await fresh();
  it = await item('Audit Gear', 10, 100);
  await D('PUT', `/api/masters/ledgers/${A.capital.id}`, { name: A.capital.name, group_id: gid('Capital Account'), opening_balance: 1000, opening_balance_type: 'Cr' });
  await V('Sales', [[A.cash, 800, 0], [A.sales, 0, 800]], { date: '2026-05-10', inventory: inv(it, 4, 200) });
  await V('Sales', [[A.cash, 600, 0], [A.sales, 0, 600]], { date: '2026-07-10', inventory: inv(it, 2, 300) });
  const may = await D('GET', '/api/reports/profit-loss?from=2026-05-01&date=2026-05-31'), jul = await D('GET', '/api/reports/profit-loss?from=2026-07-01&date=2026-07-31');
  is('May gross profit (800 - 400)', may.trading.gross_profit, 400); is('July gross profit (600 - 200)', jul.trading.gross_profit, 400); is('July opening stock', jul.trading.opening_stock, 600);
  f = await figures('2026-05-31'); is('Balance sheet as at May: stock', f.pl.trading.closing_stock, 600); is('Balance sheet as at May: balances', r2(f.bs.assets.total), r2(f.bs.liabilities.total));

  S('India GST: inter-state, SEZ, exempt, reverse charge');
  await fresh();
  const other = await L('Audit Kerala Customer', 'Sundry Debtors', 0, 'Dr', { state: 'Kerala', state_code: '32', gstin: '32AAGCW1234Q1ZK' });
  await V('Sales', [[other, 1180, 0], [A.sales, 0, 1000], [A.oigst, 0, 180]], { party_ledger_id: other.id });
  const exempt = await L('Exempt Sales', 'Sales Accounts', 0, 'Cr');
  await V('Sales', [[A.cust, 500, 0], [exempt, 0, 500]], { party_ledger_id: A.cust.id });
  gst = await D('GET', '/api/reports/gst');
  is('IGST on the inter-state sale', gst.gstr1.total_igst, 180); is('No CGST/SGST on it', gst.gstr1.total_cgst + gst.gstr1.total_sgst, 0); is('Outward value includes the exempt supply', gst.gstr1.total_taxable, 1500);
  r = await req('POST', '/api/vouchers', body('Sales', [[A.cust, 1180, 0], [A.sales, 0, 1000], [A.ocgst, 0, 90], [A.osgst, 0, 90]], { party_ledger_id: A.cust.id, gst: { reg_type: 'SEZ', gstin: '33AAGCW1234Q1ZJ' } }));
  is('CGST/SGST on a SEZ supply is refused', r.status, 400);
  const rcmC = await L('RCM CGST 9%', 'Duties & Taxes', 0, 'Cr'), rcmS = await L('RCM SGST 9%', 'Duties & Taxes', 0, 'Cr');
  await V('Purchase', [[A.purch, 1000, 0], [A.icgst, 90, 0], [A.isgst, 90, 0], [A.supp, 0, 1000], [rcmC, 0, 90], [rcmS, 0, 90]], { party_ledger_id: A.supp.id });
  gst = await D('GET', '/api/reports/gst');
  is('Reverse charge liability', gst.gstr3b.table_3_1_d_reverse_charge.total, 180); is('Reverse charge input credit', gst.gstr3b.table_4_itc.total_itc, 180);
  const julyGst = await D('GET', '/api/reports/gst?from=2026-07-01&to=2026-07-31');
  is('GST report can be limited to a period (July has no vouchers)', julyGst.gstr1.total_taxable, 0);

  S('UAE VAT');
  await fresh('AE');
  is('A UAE company is offered VAT', (await D('GET', '/api/vat/settings')).applies, true);
  await D('PUT', '/api/vat/settings', { trn: '100123456700003' });
  const vat = (voucher_type, party, lines, extra = {}) => D('POST', '/api/vat/invoices', { voucher_type, date: DAY, party_ledger_id: party.id, emirate: 'Dubai', supply_type: 'local', lines: lines.map((l) => ({ quantity: 1, category: 'standard', description: 'Audit line', ...l })), ...extra });
  const g = await vat('Sales', A.cust, [{ price: 1000 }]);
  is('TEST G: net / VAT / total', [g.net, g.vat, g.total], ['1000.00', '50.00', '1050.00']);
  f = await figures();
  const outv = () => f.bal['Output VAT (UAE)'] || 0, inv_ = () => f.bal['Input VAT (UAE)'] || 0;
  is('Customer debit', f.b(A.cust), 1050); is('Sales credit', f.sales, 1000); is('Output VAT credit', -outv(), 50);
  const inc = await D('POST', '/api/vat/preview', { voucher_type: 'Sales', date: DAY, inclusive: true, emirate: 'Dubai', lines: [{ quantity: 1, price: 1050, category: 'standard' }] });
  is('VAT-inclusive price 1,050', [inc.net, inc.vat], ['1000.00', '50.00']);
  await vat('Purchase', A.supp, [{ price: 500 }], { reference_no: 'SUP-1' });
  await vat('Credit Note', A.cust, [{ price: 100 }], { reference_no: g.voucher_no });
  await vat('Sales', A.cust, [{ price: 300, category: 'zero' }], { supply_type: 'export' });
  await vat('Sales', A.cust, [{ price: 80, category: 'exempt' }]);
  await vat('Purchase', A.supp, [{ price: 200, category: 'reverse_charge' }], { supply_type: 'import_services', reference_no: 'IMP-1' });
  let rep = await D('GET', `/api/vat/report?from=${FY.from}&to=${FY.to}`);
  const box = (rows, b) => rows.find((x) => x.box === b);
  is('Dubai standard rated (after credit note)', [box(rep.outputs, '1b').amount, box(rep.outputs, '1b').vat], ['900.00', '45.00']);
  is('Zero rated / exempt boxes', [box(rep.outputs, '4').amount, box(rep.outputs, '5').amount], ['300.00', '80.00']);
  is('Reverse charge: output and recoverable', [box(rep.outputs, '3').vat, box(rep.inputs, '10').vat], ['10.00', '10.00']);
  is('VAT due / recoverable / net', [rep.output_vat, rep.input_vat, rep.net_vat], ['55.00', '35.00', '20.00']);
  f = await figures(); is('Input VAT ledger', inv_(), 35); is('UAE: net profit (900+300+80 - 500 - 200)', f.np, 580);
  await balanced(f, 'UAE');
  gst = await D('GET', '/api/reports/gst');
  is('No Indian GST figures for the UAE company', gst.gstr1.total_outward_tax + gst.gstr3b.table_4_itc.total_itc, 0);

  S('Multi-currency');
  await fresh();
  await D('PUT', '/api/currency/settings', { enabled: true });
  await D('POST', '/api/currency/currencies', { code: 'USD' });
  await D('POST', '/api/currency/rates', { currency: 'USD', rate: '83.25', date: '2026-04-01' });
  await D('POST', '/api/currency/rates', { currency: 'USD', rate: '84.10', date: '2026-07-01' });
  is('Rate in force on 15 June stays the April rate', (await D('POST', '/api/currency/convert', { currency: 'USD', amount: '100', date: DAY })).base_amount, '8325.00');
  is('Rate history keeps both rates', (await D('GET', '/api/currency/rates/USD')).length, 2);

  S('Company isolation');
  const mk = (name, owner_username) => D('POST', '/api/companies', { name, owner_username, owner_password: 'Audit#Pass2026x', financial_year_from: FY.from });
  await fresh(); await V('Payment', [[A.rent, 111, 0], [A.cash, 0, 111]]);
  const c2 = await mk('Audit Second Co', 'second.owner'), c3 = await mk('Audit Third Co', 'third.owner');
  const look = (n) => db.withCompany(n, async () => [await count('vouchers'), await count('stock_items'), Number((await db.get('SELECT COALESCE(SUM(opening_balance), 0) AS n FROM ledgers')).n)]);
  is('A new company starts empty', await look(c2.number), [0, 0, 0]);
  const vs = require('./core/voucherService');
  await db.withCompany(c2.number, async () => {
    const id = async (n) => (await db.get('SELECT l.id FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE g.name = ? ORDER BY l.id LIMIT 1', [n])).id;
    await vs.postVoucher({ voucher_type: 'Receipt', date: DAY, entries: [{ ledger_id: await id('Cash-in-hand'), debit_amount: 999 }, { ledger_id: await id('Capital Account'), credit_amount: 999 }] });
  });
  await db.withCompany(c3.number, async () => {
    const one = async (n) => (await db.get('SELECT l.id FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE g.name = ? ORDER BY l.id LIMIT 1', [n])).id;
    const added = await db.run('INSERT INTO stock_items (name, stock_group_id, uom_id) VALUES (\'New Company Item\', (SELECT MIN(id) FROM stock_groups), (SELECT MIN(id) FROM units_of_measure))');
    let problem = '';
    try { await vs.postVoucher({ voucher_type: 'Purchase', date: DAY, entries: [{ ledger_id: await one('Purchase Accounts'), debit_amount: 10 }, { ledger_id: await one('Cash-in-hand'), credit_amount: 10 }], inventory: [{ stock_item_id: added.lastID, quantity: 1, rate: 10 }] }); } catch (e) { problem = e.message; }
    is('A newly created company can save a stock entry that names no warehouse', problem, '');
  });
  is('A voucher posted in one company is only there', [(await look(c2.number))[0], (await look(c3.number))[0], await count('vouchers')], [1, 1, 1]);

  S('Large books');
  await fresh();
  const t0 = Date.now();
  await db.run('BEGIN');
  for (let i = 1; i <= 20000; i++) {
    const v = await db.run("INSERT INTO vouchers (voucher_type, voucher_no, date, total_amount) VALUES ('Payment', ?, ?, 10)", ['P' + i, DAY]);
    await db.run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount) VALUES (?, ?, 'Dr', 10, 0), (?, ?, 'Cr', 0, 10)", [v.lastID, A.rent.id, v.lastID, A.cash.id]);
  }
  await db.run('COMMIT');
  console.log(`  (20,000 vouchers written in ${Date.now() - t0} ms)`);
  const t1 = Date.now(); f = await figures(); const ms = Date.now() - t1;
  console.log(`  (Trial Balance + P&L + Balance Sheet: ${ms} ms)`);
  is('20,000 vouchers: expense total', f.b(A.rent), 200000); is('20,000 vouchers: the three reports within 5 seconds', ms < 5000, true);

  S('After a restart');
  const script = "const db=require('./core/db');(async()=>{await db.initDb();const p=await require('./core/accountingEngine').calculateProfitLoss();process.stdout.write('NP='+p.indirect.net_profit);process.exit(0)})()";
  const out = require('child_process').execFileSync(process.execPath, ['-e', script], { cwd: __dirname, env: process.env }).toString();
  is('A new process reads the same profit from the books', Number((/NP=(-?[\d.]+)/.exec(out) || [])[1]), -200000);
}

async function main() {
  await db.initDb(); await runMigrations();
  await db.run('DELETE FROM approval_rules').catch(() => {}); // entries post straight away in this test
  const srv = await startServer(16200 + Math.floor(Math.random() * 90), '127.0.0.1');
  base = `http://${srv.host}:${srv.port}`;
  token = createSessionToken({ id: 1, username: 'admin', role: 'Owner' });
  const quiet = console.log;
  console.log = (...a) => { if (typeof a[0] === 'string' && /^(\s+(PASS|FAIL|\()|\n---|\n===)/.test(a[0])) quiet(...a); };
  try { await scenarios(); } catch (e) { failed++; fails.push({ section, name: 'scenario stopped', actual: e.message }); console.log(`  FAIL scenario stopped in "${section}": ${e.message}`); }
  console.log(`\n=== AUDIT: ${passed} passed, ${failed} failed ===`);
  fs.writeFileSync(path.join(tmp, 'failures.json'), JSON.stringify(fails, null, 2));
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
