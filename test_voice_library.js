process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * Voice assistant: the "Try asking" library. Every suggested question is asked as a person would (clicked or spoken, the same text),
 * and the figures of the main ones are compared with numbers worked out by hand from the vouchers below. Throw-away books only.
 *   npm run test:voice-library
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_vlib_'));
process.env.RRE_DATA_ROOT = path.join(tmp, 'data');
process.env.RRE_MODEL_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_vlib_models_'));

const { startServer } = require('./server');
const db = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');

let passed = 0, failed = 0;
const assert = (c, name, detail = '') => { if (c) { passed++; console.log(`  ✅ [PASS] ${name}`); } else { failed++; console.error(`  ❌ [FAIL] ${name} ${detail ? '(' + detail + ')' : ''}`); } };
let base, token = '';
const req = (method, p, body, tk = token) => new Promise((resolve, reject) => {
  const data = body ? Buffer.from(JSON.stringify(body)) : null;
  const r = http.request(base + p, { method, headers: { Authorization: 'Bearer ' + tk, 'X-RRE-Client': 'test', ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}) } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (e) { /* ignore */ } resolve({ status: res.statusCode, json: j }); }); });
  r.on('error', reject); if (data) r.write(data); r.end();
});
const D = async (m, p, b) => { const r = await req(m, p, b); if (!r.json || r.json.success === false) throw new Error(`${m} ${p}: ${r.status} ${r.json && r.json.error}`); return r.json.data !== undefined ? r.json.data : r.json; };

const pad = (n) => String(n).padStart(2, '0'), NOW = new Date();
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const TODAY = iso(NOW), FY0 = NOW.getMonth() >= 3 ? NOW.getFullYear() : NOW.getFullYear() - 1;
const PREV = iso(new Date(NOW.getFullYear(), NOW.getMonth() - 1, 10)), SOON = iso(new Date(NOW.getTime() + 3 * 864e5)), PAST = iso(new Date(NOW.getTime() - 20 * 864e5));
const ask = async (text, o = {}) => ((await req('POST', '/api/voice/execute', { text, ...o }, o.token)).json || {}).data || {};
const say = (r) => `${r.reply || ''}\n${(r.action && r.action.answer) || ''}`.replace(/\*\*/g, '');
const has = (r, ...parts) => parts.every((p) => (p instanceof RegExp ? p.test(say(r)) : say(r).includes(p)));
const fmt = (n) => '₹' + n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

async function seed() {
  await db.resetCleanCompany({ backup: false, fresh: true });
  await db.run("UPDATE company_info SET state = 'Tamil Nadu', state_code = '33', financial_year_from = ?, books_beginning_from = ?, country_code = 'IN'", [`${FY0}-04-01`, `${FY0}-04-01`]);
  await db.run("INSERT INTO godowns (name, location) VALUES ('Main Location', 'Primary Godown')").catch(() => {});
  let groups = await D('GET', '/api/masters/groups'), ledgers = await D('GET', '/api/masters/ledgers');
  const L = async (name, group, opening = 0, type = 'Dr', extra = {}) => { let l = ledgers.find((x) => x.name === name); if (!l) { await D('POST', '/api/masters/ledgers', { name, group_id: groups.find((g) => g.name === group).id, opening_balance: opening, opening_balance_type: type, ...extra }); ledgers = await D('GET', '/api/masters/ledgers'); l = ledgers.find((x) => x.name === name); } return l; };
  const A = {
    cash: ledgers.find((l) => l.group_name === 'Cash-in-hand') || await L('Cash', 'Cash-in-hand'), axis: await L('Axis Bank', 'Bank Accounts', 100000), sales: await L('Sales Account', 'Sales Accounts', 0, 'Cr'), purch: await L('Purchase Account', 'Purchase Accounts'),
    kumar: await L('Kumar Traders', 'Sundry Debtors', 0, 'Dr', { credit_limit: 10000 }), laks: await L('Lakshmi Stores', 'Sundry Debtors'), murugan: await L('Sri Murugan Stores', 'Sundry Creditors', 0, 'Cr'),
    rent: await L('Office Rent', 'Indirect Expenses'), capital: await L('Capital', 'Capital Account', 0, 'Cr'),
    ocgst: await L('Output CGST 9%', 'Duties & Taxes', 0, 'Cr'), osgst: await L('Output SGST 9%', 'Duties & Taxes', 0, 'Cr'), icgst: await L('Input CGST 9%', 'Duties & Taxes'), isgst: await L('Input SGST 9%', 'Duties & Taxes')
  };
  const sg = (await D('GET', '/api/masters/stock-groups'))[0], uom = (await D('GET', '/api/masters/uom'))[0];
  const mk = async (name, q, rate) => { await D('POST', '/api/masters/stock-items', { name, stock_group_id: sg.id, uom_id: uom.id, gst_rate: 18, opening_qty: q, opening_rate: rate, reorder_level: 0 }); return (await D('GET', '/api/masters/stock-items')).find((i) => i.name === name); };
  const widget = await mk('Widget', 10, 100), gadget = await mk('Gadget', 0, 0), idle = await mk('Idle Part', 4, 50);
  const inv = (it, quantity, rate) => [{ stock_item_id: it.id, quantity, rate, amount: quantity * rate }];
  const V = (type, date, lines, extra = {}) => D('POST', '/api/vouchers', { voucher_type: type, date, ...extra, entries: lines.map(([l, dr, cr]) => ({ ledger_id: l.id, debit_amount: dr || 0, credit_amount: cr || 0, particulars: l.name })) });
  await V('Receipt', PREV, [[A.cash, 200000, 0], [A.capital, 0, 200000]]);
  await V('Sales', PREV, [[A.cash, 30000, 0], [A.sales, 0, 30000]]);
  await V('Purchase', PREV, [[A.purch, 1000, 0], [A.murugan, 0, 1000]], { party_ledger_id: A.murugan.id, inventory: inv(gadget, 5, 200) });
  await V('Sales', TODAY, [[A.cash, 29500, 0], [A.sales, 0, 25000], [A.ocgst, 0, 2250], [A.osgst, 0, 2250]]);
  await V('Sales', TODAY, [[A.kumar, 20000, 0], [A.sales, 0, 20000]], { party_ledger_id: A.kumar.id, bill_allocations: [{ ledger_id: A.kumar.id, bill_type: 'New Ref', bill_ref: 'K1', amount: 20000, due_date: PAST }] });
  await V('Purchase', TODAY, [[A.purch, 18000, 0], [A.icgst, 1620, 0], [A.isgst, 1620, 0], [A.murugan, 0, 21240]], { party_ledger_id: A.murugan.id, bill_allocations: [{ ledger_id: A.murugan.id, bill_type: 'New Ref', bill_ref: 'M1', amount: 21240, due_date: SOON }] });
  await V('Payment', TODAY, [[A.rent, 7000, 0], [A.cash, 0, 7000]]);
  await V('Receipt', TODAY, [[A.axis, 5000, 0], [A.kumar, 0, 5000]], { party_ledger_id: A.kumar.id, payment_mode: 'Bank Transfer', bill_allocations: [{ ledger_id: A.kumar.id, bill_type: 'Agst Ref', bill_ref: 'K1', amount: 5000 }] });
  await V('Sales', TODAY, [[A.laks, 1000, 0], [A.sales, 0, 1000]], { party_ledger_id: A.laks.id, inventory: inv(widget, 2, 500) });
  await V('Journal', TODAY, [[A.rent, 500, 0], [A.capital, 0, 500]]);
  for (let i = 0; i < 2; i++) await V('Receipt', TODAY, [[A.cash, 300, 0], [A.laks, 0, 300]], { party_ledger_id: A.laks.id });
  return A;
}

async function main() {
  await db.initDb(); await runMigrations();
  const srv = await startServer(13100 + Math.floor(Math.random() * 90), '127.0.0.1');
  base = `http://${srv.host}:${srv.port}`; token = createSessionToken({ id: 1, username: 'admin', role: 'Owner' });
  await seed(); await db.run("UPDATE ledgers SET credit_limit = 10000 WHERE name = 'Kumar Traders'");
  const lib = require('./core/voice/library');

  console.log('\n--- 1. The catalogue ---');
  const cap = (await D('GET', '/api/voice/capabilities')).library;
  assert(cap && cap.questions.length >= 100, `The assistant offers ${cap && cap.questions.length} suggested questions`);
  const wanted = ['Business Overview', 'Sales & Revenue', 'Purchase & Expenses', 'Profit & Loss', 'Cash & Bank', 'Customers & Outstanding', 'Suppliers & Creditors', 'GST & Tax', 'Inventory & Stock', 'Vouchers & Accounting', 'Smart Business Insights'];
  assert(wanted.every((c) => cap.categories.includes(c)), 'All eleven categories are present');
  assert(cap.questions.some((q) => q.text.includes('Axis Bank')) && cap.questions.some((q) => /Kumar Traders|Lakshmi Stores/.test(q.text)) && !cap.questions.some((q) => /\{\w+\}/.test(q.text)), 'Names in suggestions come from this company (its bank, customer), with no blanks left');
  const ids = cap.questions.map((q) => q.id);
  assert(new Set(ids).size === ids.length, 'No question is listed twice');

  console.log('\n--- 2. Every suggested question is understood and answered from the books ---');
  const bad = [];
  for (const q of cap.questions) {
    const r = await ask(q.text);
    const ok = (r.status === 'ok' || r.status === 'needs_details') && r.action && r.action.type === 'answer' && r.action.answer && !/^Opening /.test(r.reply);
    if (!ok) bad.push(`${q.id}: "${q.text}" -> ${r.status}: ${String(say(r)).replace(/\s+/g, ' ').slice(0, 90)}`);
  }
  assert(!bad.length, `All ${cap.questions.length} suggested questions are answered, none just opens a screen or fails`, '\n    ' + bad.join('\n    '));

  console.log('\n--- 3. Figures against the vouchers (worked out by hand) ---');
  // today: sales 25,000 + 20,000 + 1,000 = 46,000; purchases 18,000; receipts 5,000 + 600; payments 7,000; expenses 7,000 + 500; 9 vouchers
  let r = await ask("Give me today's summary.");
  assert(has(r, 'sales ₹46,000.00', 'purchases ₹18,000.00', 'receipts ₹5,600.00', 'payments ₹7,000.00', 'expenses ₹7,500.00', '9 voucher'), "Today's summary: sales, purchases, receipts, payments, expenses and voucher count", say(r).slice(0, 400));
  // cash 200000 + 30000 + 29500 - 7000 + 600 = 253,100; bank 100,000 + 5,000; customers 15,000 + 400; suppliers 21,240 + 1,000
  assert(has(r, `Cash ${fmt(253100)}`, `bank ${fmt(105000)}`, 'Customers owe ₹15,000.00', 'you owe suppliers ₹21,240.00'), 'The summary includes cash, bank, collections and supplier dues', say(r).slice(0, 400));
  assert(r.speak === true && /Today \(/.test(r.reply) && r.reply.includes('9 voucher') && r.reply.includes('suppliers'), 'The spoken reply carries the whole summary, the same words as shown');
  for (const [t, kind] of [['Give me this week\'s summary', 'This week'], ['Give me this month\'s summary', 'This month'], ['Give me this quarter\'s summary', 'This quarter'], ['Give me this financial year summary', 'This financial year']]) { r = await ask(t); assert(has(r, kind) && has(r, /sales ₹/), `${kind} summary`, say(r).slice(0, 120)); }
  r = await ask('What are today\'s sales?'); assert(has(r, '₹46,000.00'), "Today's sales ₹46,000");
  r = await ask('How many sales invoices were created today?'); assert(has(r, '3 sales invoice'), 'Sales invoices today: 3');
  r = await ask('Which customer has the highest sales?'); assert(has(r, 'Kumar Traders') && has(r, '₹20,000.00'), 'Highest-sales customer is Kumar Traders (₹20,000)', say(r).slice(0, 200));
  r = await ask('Show my top 10 customers by sales.'); assert(has(r, 'Kumar Traders', 'Lakshmi Stores'), 'Top customers list');
  r = await ask('Who is our biggest supplier?'); assert(has(r, 'Sri Murugan Stores'), 'Biggest supplier');
  r = await ask('Show pending purchase bills.'); assert(has(r, 'Sri Murugan Stores', '₹21,240.00'), 'Pending purchase bill ₹21,240');
  r = await ask('What is the current cash balance?'); assert(has(r, fmt(253100)), 'Cash balance ₹2,53,100');
  r = await ask('What is the total bank balance across all accounts?'); assert(has(r, fmt(105000)), 'Bank balance ₹1,05,000');
  r = await ask('What is the closing balance of Axis Bank?'); assert(has(r, fmt(105000)), 'Axis Bank ₹1,05,000');
  r = await ask("Show today's cash receipts."); assert(has(r, fmt(30100), '3 entr'), "Today's cash receipts: ₹30,100 (the ₹29,500 cash sale and two ₹300 receipts)", say(r).slice(0, 200));
  r = await ask('How much cash was paid today?'); assert(has(r, '₹7,000.00'), 'Cash paid today ₹7,000');
  r = await ask('How much money was received through NEFT?'); assert(has(r, '₹5,000.00', 'NEFT'), 'NEFT receipts ₹5,000');
  r = await ask('Who owes us the most money?'); assert(has(r, 'Kumar Traders', '₹15,000.00'), 'Kumar owes the most (₹15,000)');
  r = await ask('What is the total Sundry Debtors balance?'); assert(has(r, '₹15,400.00'), 'Sundry Debtors ₹15,400 (Kumar 15,000 + Lakshmi 400)', say(r).slice(0, 200));
  r = await ask('What is our total Sundry Creditors balance?'); assert(has(r, '₹22,240.00'), 'Sundry Creditors ₹22,240');
  r = await ask('How much do we owe our suppliers?'); assert(has(r, '₹22,240.00'), 'We owe ₹22,240');
  r = await ask('Which customers have overdue payments?'); assert(has(r, 'Kumar Traders'), 'Kumar is overdue');
  r = await ask("Show customers who haven't paid for 30 days."); assert(has(r, /No customer|0 customer/) || has(r, 'Kumar'), 'Unpaid 30 days answered', say(r).slice(0, 160));
  r = await ask('Which customers have exceeded their credit limits?'); assert(has(r, 'Kumar Traders', '₹10,000.00'), 'Kumar (₹15,000) is over the ₹10,000 credit limit');
  r = await ask('How much does Kumar Traders owe us?'); assert(has(r, '₹15,000.00'), 'Kumar owes ₹15,000');
  r = await ask('What payments are due this week?'); assert(has(r, '₹21,240.00'), 'Supplier payment due this week ₹21,240');
  r = await ask('Show overdue supplier bills.'); assert(has(r, /No supplier bill is past/), 'No supplier bill is overdue');
  r = await ask('What is the gross profit this month?'); assert(/₹/.test(say(r)) && r.status === 'ok', 'Gross profit answered');
  r = await ask('What is our current net profit?'); assert(has(r, /Net profit|Net loss/), 'Net profit answered');
  r = await ask('Are we running in profit or loss?'); assert(has(r, /Profit:|Loss:/), 'Profit or loss answered');
  r = await ask('How many vouchers were entered today?'); assert(has(r, '9 voucher'), '9 vouchers today');
  r = await ask("Show today's journal entries."); assert(has(r, '1 journal voucher', '₹500.00'), 'One journal ₹500 today');
  r = await ask('Show all receipt vouchers today.'); assert(has(r, '3 receipt voucher'), 'Three receipts today');
  r = await ask('Find transactions above ₹50,000.'); assert(has(r, /No voucher above|voucher\(s\) above/), 'Transactions above ₹50,000 answered');
  r = await ask('Are there any possible duplicate entries?'); assert(has(r, 'possible duplicate', 'Lakshmi Stores', '₹300.00'), 'The two identical ₹300 receipts are flagged as a possible duplicate', say(r).slice(0, 200));
  r = await ask('How much CGST did we collect?'); assert(has(r, '₹2,250.00'), 'CGST collected ₹2,250');
  r = await ask("Show this month's input tax credit."); assert(has(r, '₹3,240.00'), 'Input tax credit ₹3,240 (1,620 + 1,620)');
  r = await ask('Show GST collected versus GST paid.'); assert(has(r, '₹4,500.00', '₹3,240.00'), 'Collected ₹4,500 vs paid ₹3,240');
  r = await ask('Show products with zero stock.'); assert(has(r, 'No product has zero stock'), 'No product has zero stock (Gadget was bought, Widget and Idle Part have opening stock)', say(r).slice(0, 160));
  r = await ask("Show today's stock movements."); assert(has(r, 'Widget'), 'Widget moved today');
  r = await ask('Which products have not sold in 90 days?'); assert(has(r, 'Idle Part'), 'Idle Part has not sold');
  r = await ask('What is our expected cash position next month?'); assert(has(r, /Estimate|not enough history/i), 'A cash forecast is labelled an estimate, or refused for lack of history', say(r).slice(0, 160));
  r = await ask('Why did sales decrease this month?'); assert(r.status === 'ok' && has(r, /Sales (have not decreased|are down)/), 'Why-sales answered from the books');
  r = await ask('Show cancelled sales invoices.'); assert(has(r, /No sales invoice was reversed|reversed/), 'Cancelled invoices answered honestly');
  r = await ask('Find voucher XX-99999'); assert(has(r, 'No voucher numbered XX-99999'), 'An unknown voucher number is reported, not invented');
  r = await ask('What is the closing balance of Zenith Bank?'); assert(has(r, 'could not find that account') && !/₹\d/.test(say(r)), 'An account that does not exist gets no figure');

  console.log('\n--- 4. Spoken in other languages ---');
  for (const [t, re, what] of [['aaj ka summary batao', /sales ₹46,000/, 'Hinglish summary'], ['innaiku summary sollu', /sales ₹46,000/, 'Tanglish summary'], ['இன்றைய விற்பனை எவ்வளவு?', /46,000/, 'Tamil sales'], ['cash kitna hai', new RegExp(fmt(253100).replace('.', '\\.')), 'Hinglish cash']]) {
    r = await ask(t); assert(r.status === 'ok' && re.test(say(r)), what, say(r).replace(/\s+/g, ' ').slice(0, 120));
  }

  console.log('\n--- 5. Roles, tax systems, other companies ---');
  const clerk = createSessionToken({ id: 3, username: 'dataentry', role: 'Data Entry' });
  const ccap = (await req('GET', '/api/voice/capabilities', null, clerk)).json.data.library;
  assert(!ccap.categories.includes('Profit & Loss') && !ccap.categories.includes('Cash & Bank') && ccap.categories.includes('Inventory & Stock'), 'A role without financial access is offered no financial questions');
  r = await ask('What is our current net profit?', { token: clerk }); assert(/not permitted|can't answer/i.test(say(r)), 'and is refused one if it asks anyway');
  r = await ask('What is the closing balance of Axis Bank?', { token: clerk }); assert(!/₹105,000/.test(say(r)), 'No balance is given to that role');
  await db.run("UPDATE company_info SET country_code = 'AE', formal_currency_name = 'AED'");
  const vcap = (await D('GET', '/api/voice/capabilities')).library;
  assert(vcap.tax === 'VAT' && !vcap.questions.some((q) => /CGST|SGST|IGST/.test(q.text)) && vcap.categories.includes('VAT & Tax') && vcap.questions.some((q) => /VAT liability/.test(q.text)), 'A VAT company is offered VAT questions, not CGST/SGST/IGST');
  r = await ask('How much CGST did we collect?'); assert(has(r, 'does not apply'), 'Asking about CGST there says it does not apply');
  r = await ask('What is our total VAT liability this month?'); assert(r.status === 'ok' && has(r, /VAT/), 'The VAT liability question is answered');
  await db.run("UPDATE company_info SET country_code = 'IN', formal_currency_name = 'INR'");

  console.log('\n--- 6. Nothing is changed ---');
  const before = await db.get('SELECT COUNT(*) AS n, COALESCE(SUM(total_amount), 0) AS t FROM vouchers');
  for (const q of cap.questions.slice(0, 60)) await ask(q.text);
  const after = await db.get('SELECT COUNT(*) AS n, COALESCE(SUM(total_amount), 0) AS t FROM vouchers');
  assert(before.n === after.n && before.t === after.t, 'Asking questions never changes the books');
  void lib; void fmt;

  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error('FATAL', e); process.exit(1); });
