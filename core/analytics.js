/**
 * RRE Tally — read-only analytics helpers shared by the new modules.
 * Pure SELECTs: nothing here writes to accounting tables.
 */
const { all, get } = require('./db');

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** Current quantity per active stock item = opening + IN - OUT (all godowns). */
async function getStockPositions() {
  const rows = await all(`
    SELECT s.id, s.name, s.hsn_code, s.reorder_level, s.opening_qty,
           COALESCE(SUM(CASE WHEN i.direction = 'IN'  THEN i.quantity END), 0) AS qty_in,
           COALESCE(SUM(CASE WHEN i.direction = 'OUT' THEN i.quantity END), 0) AS qty_out
    FROM stock_items s
    LEFT JOIN inventory_entries i ON i.stock_item_id = s.id
    WHERE s.is_active = 1
    GROUP BY s.id
    ORDER BY s.name
  `);
  return rows.map((r) => ({
    ...r,
    current_qty: round2(r.opening_qty + r.qty_in - r.qty_out)
  }));
}

/**
 * Open (pending) bills - the one calculation behind the Outstandings report, the dashboard, the assistants and the exports.
 * A bill is one party's bill: the same bill number of two different parties is two bills (they were merged before).
 * withOnAccount: also each party's amount NOT matched to a bill ("On account": an advance, a payment recorded without a bill, an
 * opening balance), so every party's lines add up to its ledger balance and the totals agree with the ledgers and the dashboard.
 */
async function getOpenBills({ withOnAccount = false } = {}) {
  const allocations = await all(`
    SELECT b.*, v.date, l.name AS ledger_name, g.name AS group_name
    FROM bill_allocations b
    JOIN vouchers v ON b.voucher_id = v.id
    JOIN ledgers l ON b.ledger_id = l.id
    JOIN account_groups g ON l.group_id = g.id
    ORDER BY b.bill_ref, b.id ASC
  `);

  const bills = {};
  for (const a of allocations) {
    const key = `${a.ledger_id}|${a.bill_ref}`;
    if (!bills[key]) {
      bills[key] = {
        bill_ref: a.bill_ref,
        ledger_id: a.ledger_id,
        ledger_name: a.ledger_name,
        group_name: a.group_name,
        bill_date: a.date,
        due_date: null,
        original_amount: 0,
        cleared_amount: 0
      };
    }
    const b = bills[key];
    if (a.bill_type === 'New Ref') {
      b.original_amount += a.amount;
      b.bill_date = a.date;
      if (a.due_date) b.due_date = a.due_date;
      if (!b.voucher_id) b.voucher_id = a.voucher_id;
    } else if (a.bill_type === 'Agst Ref') {
      b.cleared_amount += a.amount;
    }
  }

  const receivables = [];
  const payables = [];
  for (const b of Object.values(bills)) {
    b.pending_amount = round2(b.original_amount - b.cleared_amount);
    if (!b.due_date) b.due_date = b.bill_date;
    if (b.pending_amount > 0.005) {
      (b.group_name === 'Sundry Debtors' ? receivables : payables).push(b);
    }
  }
  if (!withOnAccount) return { receivables, payables };

  // every customer / supplier: its ledger balance (what is owed: + = they owe us / we owe them) against its open bills
  const parties = await all(`
    SELECT l.id, l.name, g.name AS group_name,
      (CASE WHEN l.opening_balance_type = 'Cr' THEN -COALESCE(l.opening_balance, 0) ELSE COALESCE(l.opening_balance, 0) END)
        + COALESCE((SELECT SUM(e.debit_amount - e.credit_amount) FROM ledger_entries e WHERE e.ledger_id = l.id), 0) AS dr
    FROM ledgers l JOIN account_groups g ON g.id = l.group_id
    WHERE g.name IN ('Sundry Debtors', 'Sundry Creditors')`);
  const billed = new Map();
  for (const b of receivables.concat(payables)) billed.set(Number(b.ledger_id), round2((billed.get(Number(b.ledger_id)) || 0) + b.pending_amount));
  const totals = { receivable: 0, payable: 0, customer_advances: 0, supplier_advances: 0 };
  for (const p of parties) {
    const debtor = p.group_name === 'Sundry Debtors';
    const owed = round2(debtor ? Number(p.dr) : -Number(p.dr));
    const onAccount = round2(owed - (billed.get(Number(p.id)) || 0));
    if (Math.abs(onAccount) >= 0.01) {
      (debtor ? receivables : payables).push({ bill_ref: 'On account', on_account: true, ledger_id: p.id, ledger_name: p.name, group_name: p.group_name, bill_date: null, due_date: null,
        original_amount: onAccount > 0 ? onAccount : 0, cleared_amount: onAccount < 0 ? -onAccount : 0, pending_amount: onAccount });
    }
    if (owed > 0) totals[debtor ? 'receivable' : 'payable'] += owed; else totals[debtor ? 'customer_advances' : 'supplier_advances'] += -owed;
  }
  const byParty = (x, y) => String(x.ledger_name).localeCompare(String(y.ledger_name)) || (x.on_account ? 1 : 0) - (y.on_account ? 1 : 0) || String(x.bill_date || '').localeCompare(String(y.bill_date || ''));
  receivables.sort(byParty); payables.sort(byParty);
  for (const k of Object.keys(totals)) totals[k] = round2(totals[k]);
  return { receivables, payables, totals };
}

/**
 * One party's bills with what has been paid against each (the same bill_allocations rows the Outstandings report reads).
 * excludeVoucherId: leave one voucher's own allocations out (the payment being altered sees the bills as they stood before it).
 * Returns every bill with original > 0; `pending_amount` > 0 = outstanding; status Unpaid / Partially Paid / Fully Paid.
 */
async function getPartyBills(ledgerId, { excludeVoucherId = null } = {}) {
  const ex = excludeVoucherId ? Number(excludeVoucherId) : null;
  const rows = await all(`
    SELECT b.bill_ref,
      SUM(CASE WHEN b.bill_type = 'New Ref' THEN b.amount ELSE 0 END) AS original_amount,
      SUM(CASE WHEN b.bill_type = 'Agst Ref' THEN b.amount ELSE 0 END) AS paid_amount,
      MAX(CASE WHEN b.bill_type = 'New Ref' THEN v.date END) AS bill_date,
      MAX(CASE WHEN b.bill_type = 'New Ref' THEN b.due_date END) AS due_date,
      MAX(CASE WHEN b.bill_type = 'New Ref' THEN v.voucher_no END) AS voucher_no
    FROM bill_allocations b JOIN vouchers v ON v.id = b.voucher_id
    WHERE b.ledger_id = ? AND (? IS NULL OR b.voucher_id <> ?)
    GROUP BY b.bill_ref`, [Number(ledgerId), ex, ex]);
  return rows.filter((r) => Number(r.original_amount) > 0.005).map((r) => {
    const original = round2(r.original_amount), paid = round2(r.paid_amount), pending = round2(original - paid);
    return { bill_ref: r.bill_ref, bill_date: r.bill_date, due_date: r.due_date || r.bill_date, voucher_no: r.voucher_no, original_amount: original, paid_amount: paid, pending_amount: pending,
      status: pending <= 0.005 ? 'Fully Paid' : paid > 0.005 ? 'Partially Paid' : 'Unpaid' };
  }).sort((a, b) => String(a.bill_date || '').localeCompare(String(b.bill_date || '')) || String(a.bill_ref).localeCompare(String(b.bill_ref), undefined, { numeric: true }));
}

/** A ledger's balance as at a date (opening balance + every entry dated on or before it). Signed: + = debit balance. */
async function getLedgerBalanceAsOf(ledgerId, date, { excludeVoucherId = null } = {}) {
  const ex = excludeVoucherId ? Number(excludeVoucherId) : null;
  const l = await get(`SELECT l.id, l.name, g.name AS group_name,
      (CASE WHEN l.opening_balance_type = 'Cr' THEN -COALESCE(l.opening_balance, 0) ELSE COALESCE(l.opening_balance, 0) END) AS opening
    FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE l.id = ?`, [Number(ledgerId)]);
  if (!l) return null;
  const mv = await get(`SELECT COALESCE(SUM(e.debit_amount - e.credit_amount), 0) AS net FROM ledger_entries e JOIN vouchers v ON v.id = e.voucher_id
    WHERE e.ledger_id = ? AND (? IS NULL OR v.date <= ?) AND (? IS NULL OR v.id <> ?)`, [Number(ledgerId), date || null, date || null, ex, ex]);
  const balance = round2(Number(l.opening) + Number(mv.net));
  return { ledger_id: l.id, name: l.name, group_name: l.group_name, as_of: date || null, opening: round2(l.opening), balance, amount: Math.abs(balance), side: balance < 0 ? 'Cr' : 'Dr' };
}

function daysBetween(fromIso, toIso) {
  const a = Date.parse(fromIso + 'T00:00:00Z');
  const b = Date.parse(toIso + 'T00:00:00Z');
  return Math.round((b - a) / 86400000);
}

async function getUnbalancedVouchers() {
  return all(`
    SELECT v.id, v.voucher_no, v.voucher_type,
           ROUND(SUM(le.debit_amount), 2) AS total_dr, ROUND(SUM(le.credit_amount), 2) AS total_cr
    FROM vouchers v JOIN ledger_entries le ON v.id = le.voucher_id
    GROUP BY v.id
    HAVING ABS(SUM(le.debit_amount) - SUM(le.credit_amount)) > 0.01
  `);
}

module.exports = { round2, getStockPositions, getOpenBills, getPartyBills, getLedgerBalanceAsOf, daysBetween, getUnbalancedVouchers, get, all };
