/** UAE VAT through the real API: company, invoices, notes, ledgers, trial balance, balance sheet, return figures, print; India unchanged. node test_vat.js */
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_vat_test_')); process.env.RRE_DATA_ROOT = path.join(tmp, 'data'); delete process.env.RRE_DATA_DIR;
process.env.RRE_INVENTORY_SEED = '0'; process.env.RRE_BRIDGE_AUTO = '0'; process.env.RRE_ENFORCE_AUTH = '0'; process.env.RRE_DEMO_TRIAL = '0'; process.env.RRE_DEMO_DATA = '0';
const vatEngine = require('./core/tax/uaeVat');
const { startServer } = require('./server'); const { initDb } = require('./core/db'); const { runMigrations } = require('./core/migrations');
let ok = 0, bad = 0; const A = (c, n, d = '') => { if (c) { console.log('  ✅', n); ok++; } else { console.log('  ❌', n, d); bad++; } };
const calc = (price, inclusive, category = 'standard', purchase = false) => vatEngine.calculate({ lines: [{ quantity: '1', price, category }], inclusive, rates: { standard: '5' }, purchase });

(async () => {
  let r = calc('1000', false); A(r.net === '1000.00' && r.vat === '50.00' && r.total === '1050.00', 'AED 1,000 excluding VAT = VAT 50, total 1,050');
  r = calc('1050', true); A(r.net === '1000.00' && r.vat === '50.00' && r.total === '1050.00', 'AED 1,050 including VAT = net 1,000, VAT 50');
  A(calc('1000', false, 'zero').vat === '0.00' && calc('1000', false, 'exempt').vat === '0.00' && calc('1000', false, 'out_of_scope').vat === '0.00', 'zero rated, exempt and out of scope carry no VAT');
  r = calc('1000', false, 'reverse_charge', true); A(r.vat === '0.00' && r.total === '1000.00' && r.reverse_vat === '50.00' && r.recoverable_vat === '50.00', 'reverse charge: supplier paid 1,000, buyer accounts 50');
  A(calc('0.10', false).vat === '0.01' && calc('100', true).net === '95.24', 'rounded half up to fils');

  await initDb(); await runMigrations();
  const srv = await startServer(14300 + Math.floor(Math.random() * 40), '127.0.0.1'); const base = `http://${srv.host}:${srv.port}`;
  const req = (m, p, b) => new Promise((rs, rj) => { const d = b ? JSON.stringify(b) : null; const q = http.request(base + p, { method: m, headers: d ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(d) } : {} }, (x) => { let s = ''; x.on('data', (c) => (s += c)); x.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) {} rs({ status: x.statusCode, json: j, text: s }); }); }); q.on('error', rj); if (d) q.write(d); q.end(); });
  const data = async (p) => (await req('GET', p)).json.data;

  A((await req('POST', '/api/vat/preview', { voucher_type: 'Sales', date: '2026-05-01', lines: [] })).status === 409, 'an Indian company cannot use VAT invoices');
  const made = await req('POST', '/api/companies', { name: 'Dubai Test LLC', country_code: 'AE', state: 'Dubai' });
  A(made.status === 200, 'a UAE company is created', made.text);
  await req('POST', '/api/companies/switch', { number: made.json.data.number });
  const s = await data('/api/vat/settings');
  A(s.applies && s.currency === 'AED', 'it uses AED and UAE VAT', JSON.stringify(s));

  const groups = await data('/api/masters/groups');
  const party = async (name, group) => { await req('POST', '/api/masters/ledgers', { name, group_id: groups.find((g) => g.name === group).id }); return (await data('/api/masters/ledgers')).find((l) => l.name === name); };
  const cust = await party('Gulf Customer FZE', 'Sundry Debtors'), supp = await party('Sharjah Supplier LLC', 'Sundry Creditors');
  const line = (price, category = 'standard', extra = {}) => ({ description: 'Service', quantity: '1', price, category, ...extra });
  const inv = (voucher_type, lines, extra = {}) => ({ voucher_type, date: '2026-05-10', party_ledger_id: /Sales|Credit/.test(voucher_type) ? cust.id : supp.id, emirate: 'Dubai', lines, ...extra });
  const post = (b) => req('POST', '/api/vat/invoices', b);

  A((await post(inv('Sales', [line('1000')]))).status === 422, 'without a TRN the company cannot charge VAT');
  A((await req('PUT', '/api/vat/settings', { trn: '123' })).status === 422 && (await req('PUT', '/api/vat/settings', { trn: '100123456700003' })).status === 200, 'the TRN must be 15 digits');

  const sale = await post(inv('Sales', [line('1000'), line('200', 'zero'), line('300', 'exempt')]));
  A(sale.status === 200 && sale.json.data.vat === '50.00' && sale.json.data.total === '1550.00', 'sales invoice: VAT 50, total 1,550', sale.text);
  const buy = await post(inv('Purchase', [line('420')], { inclusive: true }));
  A(buy.status === 200 && buy.json.data.net === '400.00' && buy.json.data.vat === '20.00', 'purchase including VAT: net 400, input VAT 20', buy.text);
  const imp = await post(inv('Purchase', [line('600', 'reverse_charge')], { supply_type: 'import_services' }));
  A(imp.status === 200 && imp.json.data.total === '600.00' && imp.json.data.reverse_vat === '30.00', 'imported service: reverse charge 30', imp.text);
  const lost = await post(inv('Purchase', [line('100', 'standard', { recoverable: false })]));
  A(lost.status === 200 && lost.json.data.total === '105.00', 'purchase with VAT that cannot be recovered', lost.text);
  A((await post(inv('Credit Note', [line('100')]))).status === 422, 'a credit note needs the original invoice number');
  const cn = await post(inv('Credit Note', [line('100')], { reference_no: sale.json.data.voucher_no }));
  A(cn.status === 200 && cn.json.data.total === '105.00', 'credit note: 105', cn.text);
  const dn = await post(inv('Debit Note', [line('40')], { reference_no: buy.json.data.voucher_no }));
  A(dn.status === 200 && dn.json.data.total === '42.00', 'debit note: 42', dn.text);
  A((await post(inv('Sales', [line('10')], { supply_type: 'export' }))).status === 422, 'an export cannot be standard rated');

  const v = await data(`/api/vouchers/${sale.json.data.id}`);
  const dr = v.entries.reduce((t, e) => t + Math.round(e.debit_amount * 100), 0), cr = v.entries.reduce((t, e) => t + Math.round(e.credit_amount * 100), 0);
  A(dr === cr && dr === 155000, 'the sales voucher balances', `${dr} ${cr}`);
  const tb = await data('/api/reports/trial-balance');
  A(Math.abs(Number(tb.total_debit ?? tb.totalDebit) - Number(tb.total_credit ?? tb.totalCredit)) < 0.005, 'trial balance agrees', JSON.stringify(Object.keys(tb)));
  const ledgers = await data('/api/masters/ledgers');
  A((await req('GET', '/api/reports/balance-sheet')).status === 200 && ['Output VAT (UAE)', 'Input VAT (UAE)', 'Reverse Charge VAT (UAE)'].every((n) => ledgers.some((l) => l.name === n)), 'VAT ledgers exist and the balance sheet opens');

  const rep = await data('/api/vat/report?from=2026-05-01&to=2026-05-31');
  const box = (n) => [...rep.outputs, ...rep.inputs].find((x) => x.box === n);
  A(box('1b').amount === '900.00' && box('1b').vat === '45.00', 'box 1b (Dubai): sales less credit note', JSON.stringify(box('1b')));
  A(box('4').amount === '200.00' && box('5').amount === '300.00' && box('3').vat === '30.00', 'zero rated, exempt and reverse charge boxes');
  A(box('9').amount === '360.00' && box('9').vat === '18.00' && box('10').vat === '30.00', 'recoverable input boxes', JSON.stringify(box('9')));
  A(rep.output_vat === '75.00' && rep.input_vat === '48.00' && rep.net_vat === '27.00', 'net VAT payable 27.00', `${rep.output_vat} ${rep.input_vat} ${rep.net_vat}`);

  const html = (await data(`/api/vat/invoices/${sale.json.data.id}/print`)).html;
  A(/TAX INVOICE/.test(html) && /100123456700003/.test(html) && /AED 1,550\.00/.test(html) && !html.includes('₹'), 'the printed tax invoice shows TRN, AED totals and no rupee sign');
  const gst = await req('POST', '/api/vouchers', { voucher_type: 'Sales', date: '2026-05-10', party_ledger_id: cust.id, entries: [{ ledger_id: cust.id, debit_amount: 1 }, { ledger_id: supp.id, credit_amount: 1 }] });
  A(gst.status === 400 && /VAT invoice/.test(gst.json.error), 'the GST screen cannot post a UAE sales invoice', gst.text);
  A((await req('PUT', `/api/vouchers/${sale.json.data.id}`, { voucher_type: 'Sales', entries: v.entries })).status === 409, 'a VAT invoice cannot be altered behind its VAT detail');
  await req('POST', '/api/vat/rates', { rate: '7.5', effective_from: '2030-01-01' });
  const at = async (date) => (await req('POST', '/api/vat/preview', inv('Sales', [line('1000')], { date }))).json.data.vat;
  A((await at('2029-12-31')) === '50.00' && (await at('2030-01-01')) === '75.00', 'a rate change applies from its date only');
  A((await req('DELETE', `/api/vouchers/${lost.json.data.id}`)).status === 200 && !(await data('/api/vat/invoices')).some((x) => x.id === lost.json.data.id), 'deleting a VAT voucher removes its VAT detail');

  await req('POST', '/api/companies/switch', { number: '100000' });
  A((await data('/api/vat/settings')).applies === false && (await data('/api/vat/invoices')).length === 0, 'the Indian company is separate and unchanged');
  console.log(`\n${ok} passed, ${bad} failed`); process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
