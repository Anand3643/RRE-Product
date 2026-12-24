/**
 * UAE VAT invoices: Sales, Purchase, Credit Note and Debit Note. Each posts an ordinary balanced voucher (so ledgers, Day Book, trial
 * balance and balance sheet need nothing special) and keeps its VAT detail in voucher_vat / voucher_vat_lines.
 */
const { all, get, run } = require('../db');
const money = require('../money');
const engine = require('./uaeVat');
const { postVoucher } = require('../voucherService');

const TYPES = ['Sales', 'Purchase', 'Credit Note', 'Debit Note'];
const EMIRATES = ['Abu Dhabi', 'Dubai', 'Sharjah', 'Ajman', 'Umm Al Quwain', 'Ras Al Khaimah', 'Fujairah'];
const SUPPLY = { sales: ['local', 'export'], purchase: ['local', 'import_goods', 'import_services'] };
const bad = (m, status = 422) => Object.assign(new Error(m), { status, statusCode: status });
const fils = (s) => money.parse(s, 2);
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d)) && !Number.isNaN(Date.parse(d));
const text = (v, n) => String(v == null ? '' : v).trim().slice(0, n);

const company = () => get('SELECT name, address, country_code, formal_currency_name, tax_reg_no, tax_system FROM company_info ORDER BY id LIMIT 1');
const isUae = async () => ((await company()) || {}).country_code === 'AE';
async function assertUae() { const c = await company(); if (!c || c.country_code !== 'AE') throw bad('VAT invoices are for companies in the United Arab Emirates.', 409); return c; }

async function ratesOn(date) {
  const rows = await all("SELECT category, rate FROM tax_rates WHERE country_code = 'AE' AND effective_from <= ? ORDER BY effective_from, id", [date]);
  const r = Object.fromEntries(rows.map((x) => [x.category, x.rate]));
  if (r.standard === undefined) throw bad(`No UAE VAT rate is configured for ${date}. VAT began on 2018-01-01.`);
  return r;
}
const rateHistory = () => all("SELECT category, rate, effective_from FROM tax_rates WHERE country_code = 'AE' ORDER BY effective_from DESC, id DESC");
async function addRate({ rate, effective_from }) {
  await assertUae();
  const r = money.parse(rate, 2, 'VAT rate');
  if (r < 0n || r > 10000n) throw bad('The rate must be between 0 and 100.');
  if (!isDate(effective_from)) throw bad('The date must be YYYY-MM-DD.');
  await run("INSERT INTO tax_rates (country_code, category, rate, effective_from) VALUES ('AE', 'standard', ?, ?)", [String(rate).trim(), effective_from]);
  return rateHistory();
}

async function settings() {
  const c = await company();
  return { applies: !!c && c.country_code === 'AE' && c.tax_system !== 'NONE', tax_system: (c && c.tax_system) || null, country_code: (c && c.country_code) || null, currency: (c && c.formal_currency_name) || 'INR', trn: (c && c.tax_reg_no) || '', emirates: EMIRATES };
}
async function setTrn(trn) {
  await assertUae();
  const t = text(trn, 20);
  if (t && !engine.validTrn(t)) throw bad('A UAE TRN is 15 digits.');
  await run('UPDATE company_info SET tax_reg_no = ?', [t || null]);
  return settings();
}

async function ledgerFor(name, groupName) {
  const found = await get('SELECT id FROM ledgers WHERE name = ?', [name]);
  if (found) return found.id;
  const g = await get('SELECT id FROM account_groups WHERE name = ?', [groupName]);
  if (!g) throw bad(`The account group "${groupName}" is missing.`, 500);
  await run("INSERT INTO ledgers (name, group_id, opening_balance, opening_balance_type) VALUES (?, ?, 0, 'Dr')", [name, g.id]);
  return (await get('SELECT id FROM ledgers WHERE name = ?', [name])).id;
}
async function tradeLedger(sales) {
  const groupName = sales ? 'Sales Accounts' : 'Purchase Accounts';
  const l = await get('SELECT l.id FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE g.name = ? ORDER BY l.id LIMIT 1', [groupName]);
  return l ? l.id : ledgerFor(sales ? 'Sales' : 'Purchase', groupName);
}

/** Validates an invoice and works out its figures, without saving anything. */
async function prepare(body) {
  const co = await assertUae();
  const b = body || {};
  const type = b.voucher_type;
  if (!TYPES.includes(type)) throw bad('Choose Sales, Purchase, Credit Note or Debit Note.');
  const sales = type === 'Sales' || type === 'Credit Note';
  if (!isDate(b.date)) throw bad('The date must be YYYY-MM-DD.');
  const supply = b.supply_type || 'local';
  if (!SUPPLY[sales ? 'sales' : 'purchase'].includes(supply)) throw bad('Choose the type of supply.');
  const emirate = sales ? b.emirate || 'Dubai' : '';
  if (sales && !EMIRATES.includes(emirate)) throw bad('Choose the Emirate of the supply.');
  const trn = text(b.party_trn, 20);
  if (trn && supply === 'local' && !engine.validTrn(trn)) throw bad('The party TRN must be 15 digits.');
  const lines = (Array.isArray(b.lines) ? b.lines : []).map((l) => ({ ...l }));
  lines.forEach((l, i) => {
    const category = l.category || 'standard';
    if (supply === 'export' && category === 'standard') throw bad(`Line ${i + 1}: an export is not standard rated. Choose Zero rated (or Out of scope).`);
    if (supply !== 'local' && !sales && category === 'standard') throw bad(`Line ${i + 1}: on an import the supplier charges no UAE VAT. Choose Reverse charge (or Zero rated / Exempt).`);
    if (!co.tax_reg_no) {
      if (sales && category === 'standard') throw bad('This company has no TRN, so it cannot charge VAT. Enter your TRN at the top, or use another category.');
      if (!sales) l.recoverable = false;
    }
  });
  const result = engine.calculate({ lines, inclusive: !!b.inclusive, rates: await ratesOn(b.date), purchase: !sales });
  return { result, sales, type, supply, emirate, trn, co, lines };
}

async function post(body, user) {
  const p = await prepare(body);
  const b = body;
  const note = p.type === 'Credit Note' || p.type === 'Debit Note';
  if (note && !text(b.reference_no, 60)) throw bad('Enter the number of the original invoice.');
  const party = await get('SELECT id, name FROM ledgers WHERE id = ?', [parseInt(b.party_ledger_id, 10) || 0]);
  if (!party) throw bad(`Choose the ${p.sales ? 'customer' : 'supplier'}.`);
  for (const l of p.lines) {
    if (l.stock_item_id && !(await get('SELECT id FROM stock_items WHERE id = ?', [l.stock_item_id]))) throw bad('A stock item on the invoice no longer exists.');
    if (!l.stock_item_id && !text(l.description, 200)) throw bad('Every line needs an item or a description.');
  }
  return require('../tx').withTransaction(async () => {
    const r = p.result;
    const trade = await tradeLedger(p.sales);
    const net = fils(r.net), vat = fils(r.vat), total = fils(r.total), rcm = fils(r.reverse_vat);
    const lost = fils(r.unrecoverable_vat), recoverable = fils(r.recoverable_vat);
    // Sales: Dr customer, Cr sales + output VAT. Purchase: Dr purchases + input VAT, Cr supplier (+ reverse charge). Notes are the mirror image.
    const goods = [[trade, net + (p.sales ? 0n : lost)]]; // VAT that cannot be recovered is part of the cost
    if (p.sales && vat) goods.push([await ledgerFor('Output VAT (UAE)', 'Duties & Taxes'), vat]);
    if (!p.sales && recoverable) goods.push([await ledgerFor('Input VAT (UAE)', 'Duties & Taxes'), recoverable]);
    const other = [[party.id, total]];
    if (rcm) other.push([await ledgerFor('Reverse Charge VAT (UAE)', 'Duties & Taxes'), rcm]);
    const goodsDebit = p.type === 'Purchase' || p.type === 'Credit Note';
    const line = ([ledger_id, amount], debit) => ({ ledger_id, debit_amount: debit ? Number(money.format(amount, 2)) : 0, credit_amount: debit ? 0 : Number(money.format(amount, 2)) });
    const entries = [...goods.map((x) => line(x, goodsDebit)), ...other.map((x) => line(x, !goodsDebit))].filter((e) => e.debit_amount || e.credit_amount);
    const inventory = p.lines.map((l, i) => (l.stock_item_id ? {
      stock_item_id: l.stock_item_id, quantity: Number(l.quantity), amount: Number(r.lines[i].net),
      rate: Math.round((Number(r.lines[i].net) / Number(l.quantity)) * 10000) / 10000, discount_pct: 0
    } : null)).filter(Boolean);
    const saved = await postVoucher({
      voucher_type: p.type, date: b.date, voucher_no: text(b.voucher_no, 40) || undefined, reference_no: text(b.reference_no, 60), narration: text(b.narration, 500),
      party_ledger_id: party.id, entries, inventory,
      ...(note ? {} : { bill_allocations: [{ ledger_id: party.id, bill_type: 'New Ref', amount: Number(r.total) }] })
    }, { inTransaction: true, vat: true, userId: user ? user.userId : null });
    if (!note) await run('UPDATE bill_allocations SET bill_ref = ? WHERE voucher_id = ?', [saved.voucher_no, saved.id]);
    await run(`INSERT INTO voucher_vat (voucher_id, party_name, party_trn, party_address, emirate, supply_type, inclusive, company_trn, net, vat, total, reverse_vat, recoverable_vat)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [saved.id, party.name, p.trn, text(b.party_address, 500), p.emirate, p.supply, b.inclusive ? 1 : 0, p.co.tax_reg_no || '', r.net, r.vat, r.total, r.reverse_vat, p.sales ? '0.00' : r.recoverable_vat]);
    for (let i = 0; i < r.lines.length; i++) {
      const l = p.lines[i], c = r.lines[i];
      const item = l.stock_item_id ? await get('SELECT name FROM stock_items WHERE id = ?', [l.stock_item_id]) : null;
      await run(`INSERT INTO voucher_vat_lines (voucher_id, line_no, description, stock_item_id, quantity, price, discount_pct, category, rate, net, vat, reverse_vat, recoverable)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [saved.id, i + 1, text(l.description, 200) || (item && item.name) || '', l.stock_item_id || null, String(l.quantity), String(l.price), String(l.discount_pct || 0), c.category, c.rate, c.net, c.vat, c.reverse_vat, c.recoverable ? 1 : 0]);
    }
    return { ...saved, net: r.net, vat: r.vat, total: r.total, reverse_vat: r.reverse_vat };
  });
}

async function load(id) {
  const h = await get('SELECT v.id, v.voucher_no, v.voucher_type, v.date, v.reference_no, v.narration, x.* FROM voucher_vat x JOIN vouchers v ON v.id = x.voucher_id WHERE x.voucher_id = ?', [id]);
  if (!h) throw bad('VAT invoice not found.', 404);
  return { ...h, lines: await all('SELECT * FROM voucher_vat_lines WHERE voucher_id = ? ORDER BY line_no', [id]) };
}
const list = () => all('SELECT v.id, v.voucher_no, v.voucher_type, v.date, x.party_name, x.net, x.vat, x.total FROM voucher_vat x JOIN vouchers v ON v.id = x.voucher_id ORDER BY v.date DESC, v.id DESC LIMIT 200');

/** VAT return figures for a period, laid out by the boxes of the VAT 201 return. Credit and debit notes reduce their box. */
async function report(from, to) {
  await assertUae();
  if (!isDate(from) || !isDate(to) || from > to) throw bad('Choose a valid period.');
  const rows = await all(`SELECT v.voucher_type, x.emirate, x.supply_type, l.category, l.net, l.vat, l.reverse_vat, l.recoverable
    FROM voucher_vat x JOIN vouchers v ON v.id = x.voucher_id JOIN voucher_vat_lines l ON l.voucher_id = v.id WHERE v.date BETWEEN ? AND ?`, [from, to]);
  const boxes = new Map();
  const add = (key, amount, tax) => { const c = boxes.get(key) || [0n, 0n]; boxes.set(key, [c[0] + amount, c[1] + tax]); };
  for (const r of rows) {
    const sign = r.voucher_type === 'Credit Note' || r.voucher_type === 'Debit Note' ? -1n : 1n;
    const net = sign * fils(r.net), vat = sign * fils(r.vat), self = sign * fils(r.reverse_vat);
    if (r.voucher_type === 'Sales' || r.voucher_type === 'Credit Note') {
      if (r.category === 'standard') add('1:' + r.emirate, net, vat);
      else if (r.category === 'zero') add('4', net, 0n);
      else if (r.category === 'exempt') add('5', net, 0n);
    } else if (r.category === 'reverse_charge') {
      add(r.supply_type === 'import_goods' ? '6' : '3', net, self);
      if (r.recoverable) add('10', net, self);
    } else if (r.category === 'standard' && r.recoverable) add('9', net, vat);
  }
  const f = (n) => money.format(n, 2);
  const row = (box, label, key = box) => { const [a, t] = boxes.get(key) || [0n, 0n]; return { box, label, amount: f(a), vat: f(t), t }; };
  const out = [...EMIRATES.map((e, i) => row('1' + 'abcdefg'[i], `Standard rated supplies in ${e}`, '1:' + e)),
    row('3', 'Supplies subject to reverse charge (imported services and local)'), row('4', 'Zero rated supplies'), row('5', 'Exempt supplies'), row('6', 'Goods imported into the UAE')];
  const inputs = [row('9', 'Standard rated expenses'), row('10', 'Supplies subject to reverse charge (recoverable)')];
  const total = (rs) => rs.reduce((s, r) => s + r.t, 0n);
  const due = total(out), recover = total(inputs);
  const adjustments = await all(`SELECT v.voucher_no, v.date, l.name AS ledger, e.debit_amount, e.credit_amount FROM ledger_entries e JOIN vouchers v ON v.id = e.voucher_id JOIN ledgers l ON l.id = e.ledger_id
    WHERE l.name IN ('Output VAT (UAE)', 'Input VAT (UAE)', 'Reverse Charge VAT (UAE)') AND v.voucher_type = 'Journal' AND v.date BETWEEN ? AND ? ORDER BY v.date, v.id`, [from, to]);
  const clean = (rs) => rs.map(({ t, ...r }) => r);
  return { from, to, outputs: clean(out), inputs: clean(inputs), output_vat: f(due), input_vat: f(recover), net_vat: f(due - recover), adjustments };
}

module.exports = { TYPES, EMIRATES, isUae, settings, setTrn, rateHistory, addRate, ratesOn, preview: async (b) => (await prepare(b)).result, post, load, list, report };
