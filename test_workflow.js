process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * End to end: what a person enters goes where it belongs, and every screen shows the same, updated figures.
 *   masters -> purchase (stock in, input GST, payable) -> sale (stock out, output GST, receivable) -> receipt / payment against the
 *   bills -> sales return -> expense -> journal -> contra -> quotation (nothing posted) -> an imported PDF invoice
 * After each step: Day Book, the party's ledger, Stock Summary, GST (GSTR-1 / 3B), Outstandings, Profit & Loss, Balance Sheet and the
 * dashboard - by the exact change expected; at the end, every report agrees with every other one, and other screens are told.
 *   node test_workflow.js               on the seed company
 *   RRE_WORKFLOW_LIVE=1 node test_workflow.js   on a COPY of this computer's company (data/100000), never the original
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_workflow_'));
process.env.RRE_DATA_DIR = tmp;
if (process.env.RRE_WORKFLOW_LIVE === '1') {
  for (const f of ['company.db', 'company.db-wal', 'company.db-shm']) { const src = path.join(__dirname, 'data', '100000', f); if (fs.existsSync(src)) fs.copyFileSync(src, path.join(tmp, f)); }
}
const { startServer } = require('./server');
const { initDb, run, get } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');
const F = require('./test_helpers/docFixtures');

let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + String(d).slice(0, 400) + ')' : ''}`); failed++; } };
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const near = (a, b, tol = 0.02) => Math.abs(r2(a) - r2(b)) <= tol;

async function main() {
  await initDb(); await runMigrations();
  await run('DELETE FROM approval_rules').catch(() => {}); // entries post straight away in this test
  const srv = await startServer(16100 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  const token = createSessionToken({ id: 1, username: 'admin', role: 'Owner' });
  const req = (method, p, body, headers = {}) => new Promise((resolve, reject) => {
    const data = body ? Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body)) : null;
    const r = http.request(base + p, { method, headers: { Authorization: 'Bearer ' + token, 'X-RRE-Client': 'workflow-test', ...(data ? { 'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json', 'Content-Length': data.length } : {}), ...headers } }, (res) => {
      let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (e) { /* not JSON */ } resolve({ status: res.statusCode, json: j, headers: res.headers }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  const D = async (m, p, b) => { const r = await req(m, p, b); if (!r.json || r.json.success === false) throw new Error(`${m} ${p}: ${r.status} ${r.json && r.json.error}`); return r.json.data; };
  const FY = { from: '2026-04-01', to: '2027-03-31' }, DAY = '2026-11-28';
  const co = await get('SELECT name FROM company_info LIMIT 1');
  console.log(`Company: ${co && co.name} (${process.env.RRE_WORKFLOW_LIVE === '1' ? 'a copy of this computer\'s company' : 'the seed company'})`);

  // every figure a person sees, at one moment
  const snap = async () => {
    const [pl, bs, tb, gst, outs, stock, tiles, dbk] = await Promise.all([D('GET', `/api/reports/profit-loss?from=${FY.from}&date=${FY.to}`), D('GET', `/api/reports/balance-sheet?date=${FY.to}`), D('GET', `/api/reports/trial-balance?date=${FY.to}`),
      D('GET', '/api/reports/gst'), D('GET', '/api/reports/outstandings'), D('GET', '/api/reports/stock-summary'), D('GET', `/api/dashboard/tiles?from=${FY.from}&date=${FY.to}`), req('GET', `/api/reports/daybook?from_date=${FY.from}&to_date=${FY.to}&limit=1`)]);
    return { pl, bs, tb, gst, outs, stock, tiles, vouchers: Number(dbk.headers['x-total-count']) };
  };
  const ledgerBal = async (id) => { const l = await get('SELECT opening_balance ob, opening_balance_type t FROM ledgers WHERE id = ?', [id]); const x = await get('SELECT COALESCE(SUM(debit_amount - credit_amount), 0) b FROM ledger_entries WHERE ledger_id = ?', [id]); return r2((l.t === 'Cr' ? -1 : 1) * (Number(l.ob) || 0) + Number(x.b)); };
  const qtyOf = (s, id) => { const it = s.stock.items.find((i) => i.id === id); return it ? Number(it.closing_qty) : null; };
  const partyOut = (s, side, id) => r2(s.outs[side].filter((b) => Number(b.ledger_id) === id).reduce((t, b) => t + b.pending_amount, 0));
  const inDaybook = async (no) => (await D('GET', `/api/reports/daybook?from_date=${FY.from}&to_date=${FY.to}&q=${encodeURIComponent(no)}&limit=50`)).some((v) => v.voucher_no === no || v.reference_no === no);

  // the company's ledgers
  const groups = await D('GET', '/api/masters/groups'); const gid = (n) => (groups.find((g) => g.name === n) || {}).id;
  let ledgers = await D('GET', '/api/masters/ledgers');
  const find = (re, grp) => ledgers.find((l) => re.test(l.name) && (!grp || l.group_name === grp));
  const ensure = async (name, group) => { let l = ledgers.find((x) => x.name === name); if (!l) { await D('POST', '/api/masters/ledgers', { name, group_id: gid(group), opening_balance: 0, opening_balance_type: ['Sundry Creditors', 'Duties & Taxes', 'Capital Account'].includes(group) ? 'Cr' : 'Dr' }); ledgers = await D('GET', '/api/masters/ledgers'); l = ledgers.find((x) => x.name === name); } return l; };
  const SALES = find(/^sales$/i, 'Sales Accounts') || find(/./, 'Sales Accounts'), PURCH = find(/^purchase$/i, 'Purchase Accounts') || ledgers.find((l) => l.group_name === 'Purchase Accounts' && !/return/i.test(l.name));
  const SRET = ledgers.find((l) => l.group_name === 'Sales Accounts' && /return/i.test(l.name)) || await ensure('Sales Return', 'Sales Accounts');
  const OC = await ensure('Output CGST 9%', 'Duties & Taxes'), OS = await ensure('Output SGST 9%', 'Duties & Taxes'), IC = await ensure('Input CGST 9%', 'Duties & Taxes'), IS = await ensure('Input SGST 9%', 'Duties & Taxes');
  const BANK = ledgers.find((l) => l.group_name === 'Bank Accounts'), CASH = ledgers.find((l) => l.group_name === 'Cash-in-hand');
  const RENT = await ensure('Office Rent', 'Indirect Expenses'), DEP = await ensure('Depreciation', 'Indirect Expenses'), MACH = await ensure('Machinery', 'Fixed Assets');
  assert(SALES && PURCH && BANK && CASH, 'The company has its sales, purchase, bank and cash ledgers', JSON.stringify([SALES && SALES.name, PURCH && PURCH.name, BANK && BANK.name, CASH && CASH.name]));
  const post = (body) => D('POST', '/api/vouchers', { ...body, entries: body.entries.map((e) => ({ debit_amount: 0, credit_amount: 0, particulars: (ledgers.find((l) => l.id === e.ledger_id) || {}).name, ...e })) });

  const s0 = await snap();
  console.log('\n--- 1. Masters: a customer, a supplier and a stock item ---');
  await D('POST', '/api/masters/ledgers', { name: 'WF Customer Pvt Ltd', group_id: gid('Sundry Debtors'), opening_balance: 0, opening_balance_type: 'Dr', gstin: '33AAGCW1234Q1ZJ', state_code: '33' });
  await D('POST', '/api/masters/ledgers', { name: 'WF Supplier Ltd', group_id: gid('Sundry Creditors'), opening_balance: 0, opening_balance_type: 'Cr', state_code: '33' });
  ledgers = await D('GET', '/api/masters/ledgers');
  const CUST = ledgers.find((l) => l.name === 'WF Customer Pvt Ltd'), SUPP = ledgers.find((l) => l.name === 'WF Supplier Ltd');
  assert(CUST && CUST.group_name === 'Sundry Debtors' && SUPP && SUPP.group_name === 'Sundry Creditors', 'They appear in the ledger list under Sundry Debtors / Sundry Creditors');
  const sg = (await D('GET', '/api/masters/stock-groups'))[0], uom = (await D('GET', '/api/masters/uom'))[0];
  await D('POST', '/api/masters/stock-items', { name: 'WF Test Pump', stock_group_id: sg.id, uom_id: uom.id, hsn_code: '84137010', gst_rate: 18, opening_qty: 0, opening_rate: 0 });
  const ITEM = (await D('GET', '/api/masters/stock-items')).find((i) => i.name === 'WF Test Pump');
  const sA = await snap();
  assert(ITEM && qtyOf(sA, ITEM.id) === 0, 'The stock item is in the Stock Summary with 0 in stock');

  console.log('\n--- 2. Purchase: 10 pumps @ ₹1,000 + 18% GST from the supplier ---');
  await post({ voucher_type: 'Purchase', voucher_no: 'WF/PUR/1', date: DAY, reference_no: 'WF-PB-1', party_ledger_id: SUPP.id, narration: 'workflow purchase',
    entries: [{ ledger_id: PURCH.id, debit_amount: 10000 }, { ledger_id: IC.id, debit_amount: 900 }, { ledger_id: IS.id, debit_amount: 900 }, { ledger_id: SUPP.id, credit_amount: 11800 }],
    inventory: [{ stock_item_id: ITEM.id, quantity: 10, rate: 1000 }], bill_allocations: [{ ledger_id: SUPP.id, bill_type: 'New Ref', bill_ref: 'WF-PB-1', amount: 11800 }] });
  const sB = await snap();
  assert(await inDaybook('WF/PUR/1'), 'Day Book: the purchase is there');
  assert(qtyOf(sB, ITEM.id) === 10, 'Stock Summary: +10 pumps', qtyOf(sB, ITEM.id));
  assert(await ledgerBal(SUPP.id) === -11800, 'Supplier ledger: we owe ₹11,800 (Cr)');
  assert(partyOut(sB, 'payables', SUPP.id) === 11800 && sB.outs.payables.some((b) => b.bill_ref === 'WF-PB-1' && b.pending_amount === 11800), 'Outstandings: bill WF-PB-1 ₹11,800 payable');
  assert(near(sB.gst.gstr3b.table_4_itc.cgst - s0.gst.gstr3b.table_4_itc.cgst, 900) && near(sB.gst.gstr3b.table_4_itc.sgst - s0.gst.gstr3b.table_4_itc.sgst, 900), 'GSTR-3B: input tax credit +₹900 CGST, +₹900 SGST');
  assert(near(sB.pl.trading.purchases - s0.pl.trading.purchases, 10000), 'Profit & Loss: purchases +₹10,000');
  assert(near(sB.tiles.financials.payables - s0.tiles.financials.payables, 11800), 'Dashboard: payables +₹11,800');

  console.log('\n--- 3. Sale: 4 pumps @ ₹2,000 + 18% GST to the customer ---');
  await post({ voucher_type: 'Sales', voucher_no: 'WF/SAL/1', date: DAY, reference_no: 'WF-SI-1', party_ledger_id: CUST.id, narration: 'workflow sale',
    entries: [{ ledger_id: CUST.id, debit_amount: 9440 }, { ledger_id: SALES.id, credit_amount: 8000 }, { ledger_id: OC.id, credit_amount: 720 }, { ledger_id: OS.id, credit_amount: 720 }],
    inventory: [{ stock_item_id: ITEM.id, quantity: 4, rate: 2000 }], bill_allocations: [{ ledger_id: CUST.id, bill_type: 'New Ref', bill_ref: 'WF-SI-1', amount: 9440 }] });
  const sC = await snap();
  assert(await inDaybook('WF/SAL/1'), 'Day Book: the sale is there');
  assert(qtyOf(sC, ITEM.id) === 6, 'Stock Summary: −4 pumps (6 left)', qtyOf(sC, ITEM.id));
  assert(await ledgerBal(CUST.id) === 9440 && partyOut(sC, 'receivables', CUST.id) === 9440, 'Customer ledger and Outstandings: the customer owes ₹9,440 (bill WF-SI-1)');
  assert(near(sC.gst.gstr1.total_taxable - sB.gst.gstr1.total_taxable, 8000) && near(sC.gst.gstr1.total_cgst - sB.gst.gstr1.total_cgst, 720), 'GSTR-1: +₹8,000 taxable, +₹720 CGST');
  assert(JSON.stringify(sC.gst.gstr1).includes('WF Customer Pvt Ltd'), 'GSTR-1 lists the invoice to the customer');
  assert(near(sC.pl.trading.sales - sB.pl.trading.sales, 8000) && near(sC.tiles.profit_loss_tile.sales - sB.tiles.profit_loss_tile.sales, 8000), 'Profit & Loss and the dashboard: sales +₹8,000');
  assert(near(sC.tiles.financials.receivables - sB.tiles.financials.receivables, 9440) && near(sC.tiles.debtors_tile.total - sB.tiles.debtors_tile.total, 9440), 'Dashboard: receivables +₹9,440');

  console.log('\n--- 4. Receipt and payment against the bills ---');
  await post({ voucher_type: 'Receipt', voucher_no: 'WF/REC/1', date: DAY, party_ledger_id: CUST.id, narration: 'workflow receipt', entries: [{ ledger_id: BANK.id, debit_amount: 9440 }, { ledger_id: CUST.id, credit_amount: 9440 }],
    bill_allocations: [{ ledger_id: CUST.id, bill_type: 'Agst Ref', bill_ref: 'WF-SI-1', amount: 9440 }] });
  await post({ voucher_type: 'Payment', voucher_no: 'WF/PAY/1', date: DAY, party_ledger_id: SUPP.id, narration: 'workflow payment', entries: [{ ledger_id: SUPP.id, debit_amount: 5000 }, { ledger_id: BANK.id, credit_amount: 5000 }],
    bill_allocations: [{ ledger_id: SUPP.id, bill_type: 'Agst Ref', bill_ref: 'WF-PB-1', amount: 5000 }] });
  const sD = await snap();
  assert(await ledgerBal(CUST.id) === 0 && partyOut(sD, 'receivables', CUST.id) === 0 && !sD.outs.receivables.some((b) => b.bill_ref === 'WF-SI-1'), 'Receipt: the customer owes nothing; bill WF-SI-1 is cleared');
  assert(await ledgerBal(SUPP.id) === -6800 && sD.outs.payables.some((b) => b.bill_ref === 'WF-PB-1' && b.pending_amount === 6800), 'Payment: ₹6,800 still owed on bill WF-PB-1');
  assert(near(sD.tiles.financials.bank_balance - sC.tiles.financials.bank_balance, 4440), 'Dashboard: bank +₹9,440 − ₹5,000');
  assert(near(sD.pl.indirect.net_profit, sC.pl.indirect.net_profit), 'Profit & Loss unchanged by money moving');

  console.log('\n--- 5. Sales return: the customer returns 1 pump ---');
  await post({ voucher_type: 'Credit Note', voucher_no: 'WF/CN/1', date: DAY, party_ledger_id: CUST.id, narration: 'workflow return',
    entries: [{ ledger_id: SRET.id, debit_amount: 2000 }, { ledger_id: OC.id, debit_amount: 180 }, { ledger_id: OS.id, debit_amount: 180 }, { ledger_id: CUST.id, credit_amount: 2360 }],
    inventory: [{ stock_item_id: ITEM.id, quantity: 1, rate: 2000 }], bill_allocations: [{ ledger_id: CUST.id, bill_type: 'Agst Ref', bill_ref: 'WF-SI-1', amount: 2360 }] });
  const sE = await snap();
  assert(qtyOf(sE, ITEM.id) === 7, 'Stock Summary: +1 returned (7)', qtyOf(sE, ITEM.id));
  assert(await ledgerBal(CUST.id) === -2360, 'Customer ledger: we owe the customer ₹2,360 (Cr)');
  assert(near(sE.gst.gstr1.total_cgst - sD.gst.gstr1.total_cgst, -180), 'GSTR-1: output CGST −₹180');
  assert(near(sE.pl.trading.sales - sD.pl.trading.sales, -2000), 'Profit & Loss: net sales −₹2,000');
  assert(near(sE.tiles.financials.customer_advances - sD.tiles.financials.customer_advances, 2360) && near(sE.tiles.financials.receivables, sD.tiles.financials.receivables), 'Dashboard: shown as owed to the customer, not as a negative receivable');

  console.log('\n--- 6. Expense, journal, contra ---');
  await post({ voucher_type: 'Payment', voucher_no: 'WF/PAY/2', date: DAY, narration: 'rent', entries: [{ ledger_id: RENT.id, debit_amount: 3000 }, { ledger_id: BANK.id, credit_amount: 3000 }] });
  await post({ voucher_type: 'Journal', voucher_no: 'WF/JV/1', date: DAY, narration: 'depreciation', entries: [{ ledger_id: DEP.id, debit_amount: 500 }, { ledger_id: MACH.id, credit_amount: 500 }] });
  await post({ voucher_type: 'Contra', voucher_no: 'WF/CON/1', date: DAY, narration: 'cash withdrawn', entries: [{ ledger_id: CASH.id, debit_amount: 1000 }, { ledger_id: BANK.id, credit_amount: 1000 }] });
  const sF = await snap();
  assert(near(sF.pl.indirect.indirect_expenses - sE.pl.indirect.indirect_expenses, 3500), 'Profit & Loss: expenses +₹3,000 rent +₹500 depreciation');
  assert(near(sF.bs.assets.fixed_assets_total - sE.bs.assets.fixed_assets_total, -500), 'Balance Sheet: fixed assets −₹500');
  assert(near(sF.tiles.financials.cash_balance - sE.tiles.financials.cash_balance, 1000) && near(sF.tiles.financials.bank_balance - sE.tiles.financials.bank_balance, -4000), 'Dashboard: cash +₹1,000, bank −₹4,000 (rent + withdrawal)');
  // the whole period: sales 8,000 − 2,000; cost of the 3 pumps sold net (10 bought, 7 left) 3,000; expenses 3,500 = −500
  assert(near(sF.pl.indirect.net_profit - s0.pl.indirect.net_profit, -500, 1), 'Net profit for all of it: ₹6,000 sales − ₹3,000 cost of goods − ₹3,500 expenses = −₹500', r2(sF.pl.indirect.net_profit - s0.pl.indirect.net_profit));

  console.log('\n--- 7. A quotation changes nothing in the books ---');
  const qBefore = await snap();
  const qt = await req('POST', '/api/quotations', { date: DAY, customer_name: 'WF Customer Pvt Ltd', party_ledger_id: CUST.id, items: [{ stock_item_id: ITEM.id, item_name: 'WF Test Pump', quantity: 2, rate: 2000, gst_rate: 18 }] });
  const qAfter = await snap();
  assert(qt.status === 200 && qAfter.vouchers === qBefore.vouchers && near(qAfter.pl.indirect.net_profit, qBefore.pl.indirect.net_profit) && qtyOf(qAfter, ITEM.id) === 7, 'Saved to Quotations; no voucher, stock or profit change', qt.status);

  console.log('\n--- 8. An imported PDF sales invoice goes to the same places ---');
  const pdf = F.makePdf([['TAX INVOICE', 'Invoice No: WF-IMP-1', 'Invoice Date: 28-11-2026', 'Bill To: WF Customer Pvt Ltd', 'GSTIN: 33AAGCW1234Q1ZJ', 'Taxable Value  5000.00', 'CGST @ 9%  450.00', 'SGST @ 9%  450.00', 'Grand Total  5900.00'].map((t, i) => ({ x: 40, y: 770 - i * 16, text: t }))]);
  const up = (await req('POST', '/api/doc-import/upload', pdf, { 'X-File-Name': 'WF_Sales_Invoice.pdf' })).json.data;
  const pv = (await req('POST', `/api/doc-import/${up.id}/preview`, { settings: {} })).json.data;
  const cm = await req('POST', `/api/doc-import/${up.id}/commit`, { settings: { category: 'sales_invoice' } });
  const sG = await snap();
  assert(cm.status === 200 && cm.json.data.imported === 1, 'Imported (the preview read it as a ' + (pv && pv.category) + ')', JSON.stringify(cm.json).slice(0, 200));
  assert(await inDaybook('WF-IMP-1'), 'Day Book: the imported invoice is there');
  assert(await ledgerBal(CUST.id) === r2(-2360 + 5900), 'Customer ledger: +₹5,900');
  assert(near(sG.gst.gstr1.total_taxable - sF.gst.gstr1.total_taxable, 5000) && near(sG.pl.trading.sales - sF.pl.trading.sales, 5000) && near(sG.tiles.profit_loss_tile.sales - sF.tiles.profit_loss_tile.sales, 5000), 'GSTR-1, Profit & Loss and the dashboard: +₹5,000 sales');

  console.log('\n--- 9. Every screen agrees with every other ---');
  const s = await snap();
  assert(s.vouchers - s0.vouchers === 9, 'Day Book: exactly the 9 vouchers entered (8 + the import; no duplicates; the quotation is not one)', s.vouchers - s0.vouchers);
  assert(near(s.tb.difference, s0.tb.difference) && near(s.bs.opening_difference ? s.bs.opening_difference.amount : 0, s0.bs.opening_difference ? s0.bs.opening_difference.amount : 0), 'Trial Balance / Balance Sheet: no new difference (every voucher balanced)', `TB ${s0.tb.difference} -> ${s.tb.difference}`);
  assert(near(s.bs.assets.total, s.bs.liabilities.total, 1), 'Balance Sheet: assets = liabilities', `${s.bs.assets.total} / ${s.bs.liabilities.total}`);
  assert(near(s.tiles.profit_loss_tile.sales, s.pl.trading.sales) && near(s.tiles.profit_loss_tile.net_profit, s.pl.indirect.net_profit) && near(s.tiles.financials.net_profit, s.pl.indirect.net_profit), 'Dashboard sales and net profit = Profit & Loss');
  assert(near(s.tiles.balance_sheet_tile.total_assets, s.bs.assets.total) && near(s.tiles.balance_sheet_tile.total_liabilities, s.bs.liabilities.total), 'Dashboard Balance Sheet = Balance Sheet');
  assert(near(s.tiles.financials.receivables, s.outs.total_receivable) && near(s.tiles.debtors_tile.total, s.outs.total_receivable), 'Receivables: dashboard summary = debtors tile = Outstandings', `${s.tiles.financials.receivables} / ${s.tiles.debtors_tile.total} / ${s.outs.total_receivable}`);
  assert(near(s.tiles.financials.payables, s.outs.total_payable) && near(s.tiles.creditors_tile.total, s.outs.total_payable), 'Payables: dashboard summary = creditors tile = Outstandings', `${s.tiles.financials.payables} / ${s.tiles.creditors_tile.total} / ${s.outs.total_payable}`);
  assert(near(s.tiles.financials.inventory_value, s.stock.total_valuation) && near(s.pl.trading.closing_stock, s.stock.total_valuation), 'Stock value: dashboard = Profit & Loss closing stock = Stock Summary');
  const perParty = new Map(); for (const b of s.outs.receivables.concat(s.outs.payables)) perParty.set(Number(b.ledger_id), r2((perParty.get(Number(b.ledger_id)) || 0) + b.pending_amount));
  let off = []; for (const [id, amt] of perParty) { const l = ledgers.find((x) => x.id === id) || await get('SELECT l.id, g.name group_name FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE l.id = ?', [id]); const bal = await ledgerBal(id); const owed = (l.group_name === 'Sundry Debtors' ? 1 : -1) * bal; if (!near(owed, amt)) off.push(`${id}: ${amt} vs ${owed}`); }
  assert(off.length === 0, `Outstandings: each party's bills + "On account" = its ledger balance (${perParty.size} parties)`, off.slice(0, 5).join('; '));
  const refs = new Map(); for (const b of s.outs.receivables.concat(s.outs.payables).filter((x) => !x.on_account)) { const k = `${b.ledger_id}|${b.bill_ref}`; refs.set(k, (refs.get(k) || 0) + 1); }
  assert([...refs.values()].every((n) => n === 1), 'Outstandings: a bill belongs to one party (the same bill number of two parties is two bills)');

  console.log('\n--- 10. Other screens are told when something is saved ---');
  const events = []; let resEv = null;
  const evReq = http.request(base + '/api/events', { headers: { Authorization: 'Bearer ' + token, 'X-RRE-Client': 'other-screen' } }, (res) => { resEv = res; res.on('data', (c) => events.push(String(c))); });
  evReq.end(); await new Promise((r) => setTimeout(r, 500));
  await post({ voucher_type: 'Journal', voucher_no: 'WF/JV/2', date: DAY, narration: 'live', entries: [{ ledger_id: DEP.id, debit_amount: 1 }, { ledger_id: MACH.id, credit_amount: 1 }] });
  await new Promise((r) => setTimeout(r, 600));
  assert(events.join('').includes('event: changed') && /"area":"vouchers"/.test(events.join('')), 'Another open screen is told the vouchers changed (and reloads its figures)', events.join('').slice(0, 200));
  try { evReq.destroy(); if (resEv) resEv.destroy(); } catch (e) { /* closed */ }

  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
