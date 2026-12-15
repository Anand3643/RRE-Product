const express = require('express');
const router = express.Router();
const { all, get, run } = require('../../core/db');
const { postVoucher, alterVoucher, snapshotOf, reverseVoucher, deleteVoucher, negativeStockPolicy, setNegativeStockPolicy, periodLock, setPeriodLock, VoucherValidationError, VoucherConflictError } = require('../../core/voucherService');
const { logActivity, requireAuth } = require('../../core/auth');
const numbering = require('../../core/numbering');

// List vouchers with filters
router.get('/', async (req, res) => {
  try {
    const { type, from_date, to_date } = req.query;
    let sql = `
      SELECT v.*, p.name as party_name
      FROM vouchers v
      LEFT JOIN ledgers p ON v.party_ledger_id = p.id
      WHERE 1=1
    `;
    const params = [];

    if (type) {
      sql += ' AND v.voucher_type = ?';
      params.push(type);
    }
    if (from_date) {
      sql += ' AND v.date >= ?';
      params.push(from_date);
    }
    if (to_date) {
      sql += ' AND v.date <= ?';
      params.push(to_date);
    }

    sql += ' ORDER BY v.date DESC, v.id DESC';
    // ?limit=&offset= return one page (the dashboard asks for limit=500 and used to receive every voucher); total in X-Total-Count
    const limit = parseInt(req.query.limit, 10), offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
    if (limit > 0) {
      res.set('X-Total-Count', String((await get(`SELECT COUNT(*) AS n FROM (${sql}) AS t`, params)).n));
      sql += ' LIMIT ? OFFSET ?'; params.push(Math.min(limit, 1000), offset);
    }
    const vouchers = await all(sql, params);
    res.json({ success: true, data: vouchers });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Previous / next voucher of the SAME type in this company (arrow keys on the voucher screen): by date, then voucher number, then entry order.
// ?type=Sales&id=12 -> { total, position (1-based; 0 when id is not given: a new voucher), prev_id, next_id }
const natural = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
router.get('/navigation', async (req, res) => {
  try {
    const type = String(req.query.type || '');
    if (!type) return res.status(400).json({ success: false, error: 'Voucher type is required' });
    const rows = await all('SELECT id, date, voucher_no FROM vouchers WHERE voucher_type = ?', [type]);
    rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : natural(a.voucher_no, b.voucher_no) || a.id - b.id));
    const id = req.query.id === undefined || req.query.id === '' ? null : parseInt(req.query.id, 10);
    const at = id == null ? -1 : rows.findIndex((r) => r.id === id);
    if (id != null && at < 0) return res.status(404).json({ success: false, error: 'Voucher not found in ' + type + ' vouchers' });
    res.json({ success: true, data: { type, total: rows.length, position: at + 1, prev_id: at < 0 ? (rows.length ? rows[rows.length - 1].id : null) : at > 0 ? rows[at - 1].id : null, next_id: at >= 0 && at < rows.length - 1 ? rows[at + 1].id : null } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Payment voucher helpers --------------------------------------------------------------------------------------------------------
// Bank / cash balance of one ledger as at the voucher date (this company only: every company has its own database).
// ?ledger_id=&date=YYYY-MM-DD&exclude_voucher_id= (the voucher being altered is left out, so its old amount is not counted twice)
router.get('/bank-balance', async (req, res) => {
  try {
    const analytics = require('../../core/analytics');
    const b = await analytics.getLedgerBalanceAsOf(parseInt(req.query.ledger_id, 10), /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? req.query.date : null, { excludeVoucherId: req.query.exclude_voucher_id });
    if (!b) return res.status(404).json({ success: false, error: 'Ledger not found' });
    res.json({ success: true, data: b });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Outstanding bills of one party (supplier) with the amount paid so far; fully paid bills are not listed.
// ?ledger_id=&exclude_voucher_id=&q=(invoice no)&from=&to=(invoice date)
router.get('/party-bills', async (req, res) => {
  try {
    const analytics = require('../../core/analytics');
    const ledgerId = parseInt(req.query.ledger_id, 10);
    const ex = req.query.exclude_voucher_id || null;
    const ledger = await get('SELECT l.id, l.name, g.name AS group_name FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE l.id = ?', [ledgerId]);
    if (!ledger) return res.status(404).json({ success: false, error: 'Ledger not found' });
    const bills = (await analytics.getPartyBills(ledgerId, { excludeVoucherId: ex })).filter((b) => b.pending_amount > 0.005);
    const q = String(req.query.q || '').trim().toLowerCase(), from = req.query.from || '', to = req.query.to || '';
    const shown = bills.filter((b) => (!q || String(b.bill_ref).toLowerCase().includes(q)) && (!from || String(b.bill_date || '') >= from) && (!to || String(b.bill_date || '') <= to));
    const bal = await analytics.getLedgerBalanceAsOf(ledgerId, null, { excludeVoucherId: ex });
    const owed = analytics.round2(-bal.balance); // what we owe this party (+) or what it owes us / an advance paid (-)
    const billed = analytics.round2(bills.reduce((s, b) => s + b.pending_amount, 0));
    res.json({ success: true, data: { ledger_id: ledger.id, name: ledger.name, bills: shown, total_outstanding: analytics.round2(shown.reduce((s, b) => s + b.pending_amount, 0)),
      party_total_outstanding: billed, ledger_balance_owed: owed, on_account: analytics.round2(owed - billed) } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Single voucher detail
router.get('/:id', async (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) return next(); // /settings/... is another route (it was answered here as "voucher not found")
  try {
    const voucher = await get(`
      SELECT v.*, p.name as party_name, p.gstin as party_gstin, p.state as party_state
      FROM vouchers v
      LEFT JOIN ledgers p ON v.party_ledger_id = p.id
      WHERE v.id = ?
    `, [req.params.id]);

    if (!voucher) return res.status(404).json({ success: false, error: 'Voucher not found' });

    const entries = await all(`
      SELECT e.*, l.name as ledger_name, g.name as group_name, g.nature as ledger_nature, c.name as cost_centre_name
      FROM ledger_entries e
      JOIN ledgers l ON e.ledger_id = l.id
      JOIN account_groups g ON l.group_id = g.id
      LEFT JOIN cost_centres c ON e.cost_centre_id = c.id
      WHERE e.voucher_id = ?
      ORDER BY e.entry_type DESC, e.id ASC
    `, [voucher.id]);

    const inventory = await all(`
      SELECT i.*, s.name as item_name, s.hsn_code, u.symbol as uom_symbol, g.name as godown_name
      FROM inventory_entries i
      JOIN stock_items s ON i.stock_item_id = s.id
      JOIN units_of_measure u ON s.uom_id = u.id
      LEFT JOIN godowns g ON i.godown_id = g.id
      WHERE i.voucher_id = ?
    `, [voucher.id]);

    const billAllocations = await all(`
      SELECT b.*, l.name as ledger_name
      FROM bill_allocations b
      JOIN ledgers l ON b.ledger_id = l.id
      WHERE b.voucher_id = ?
    `, [voucher.id]);

    res.json({ success: true, data: { ...voucher, entries, inventory, bill_allocations: billAllocations, gst: await require('../../core/voucherGst').load(voucher.id) } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Changing GST rates or typing tax amounts is for roles that may alter vouchers; others post each item at its own rate.
const GST_DENIED = 'Your role cannot change GST rates or tax amounts on an invoice.';
async function gstNotAllowed(req, body, voucherId) {
  const { getRolePermissions } = require('../../core/db');
  if (!req.user || getRolePermissions(req.user.role).canEditVouchers) return false;
  if (body.gst && body.gst.manual_tax) return true;
  for (const l of Array.isArray(body.inventory) ? body.inventory : []) {
    const item = l && (await get('SELECT gst_rate FROM stock_items WHERE id = ?', [l.stock_item_id]));
    if (item && ((l.line_gst_rate != null && Number(l.line_gst_rate) !== Number(item.gst_rate)) || Number(l.line_cess_rate) > 0)) return true;
  }
  return false;
}

// Post Master Double-Entry Voucher
router.post('/', async (req, res) => {
  try {
    // Idempotency-Key: a retried or double-clicked request with the same key returns the first voucher instead of posting again
    const idem = req.get('Idempotency-Key');
    const body = req.body || {};
    // the voucher screen sends manual_entry: with Manual numbering for this type the person has to type the number
    if (body.manual_entry && !String(body.voucher_no || '').trim() && (await numbering.settingFor(body.voucher_type)).method === 'manual') {
      return res.status(400).json({ success: false, error: `Enter the voucher number: ${body.voucher_type} vouchers are numbered manually.` });
    }
    if (await gstNotAllowed(req, body)) return res.status(403).json({ success: false, error: GST_DENIED });
    const result = await postVoucher(req.body || {}, { idempotencyKey: idem || null, userId: req.user ? req.user.userId : null });
    res.json({
      success: true,
      ...result,
      message: result.replayed ? `${result.voucher_type} Voucher ${result.voucher_no} was already recorded (same request)` : `${result.voucher_type} Voucher ${result.voucher_no} recorded successfully`
    });
  } catch (err) {
    const status = err instanceof VoucherValidationError ? (err.status || 400) : err instanceof VoucherConflictError ? 409 : /UNIQUE/.test(String(err.message)) ? 409 : 500;
    res.status(status).json({ success: false, error: status === 409 && !(err instanceof VoucherConflictError) && !(err instanceof VoucherValidationError) ? 'That voucher number is already used. Choose another number.' : err.message });
  }
});

// Alter a posted voucher (Tally "Alter"). Same checks as posting; the Day Book, ledgers, stock and reports change with it in one transaction;
// the voucher before and after is kept in the audit log. A save made from an older copy is refused (409, X-Row-Version: core/rowVersion.js).
router.put('/:id', async (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) return next(); // e.g. /settings/... is another route
  try {
    const id = parseInt(req.params.id, 10);
    const body = req.body || {};
    if (await gstNotAllowed(req, body, id)) return res.status(403).json({ success: false, error: GST_DENIED });
    // an alteration is not a way around the approval rules: if the altered voucher would need approval, it is refused here
    const needs = await require('../../core/approvals').evaluate(body, req.user || {}).catch(() => []);
    if (needs && needs.length) {
      return res.status(409).json({ success: false, code: 'NEEDS_APPROVAL', error: `This change would need approval (${needs.map((m) => m.reason).join('; ')}). Cancel the voucher (reversal) and enter it again: the new voucher goes for approval.` });
    }
    const r = await alterVoucher(id, body, { user: req.user, ip: req.ip });
    res.json({ success: true, ...r, message: `${r.voucher_type} Voucher ${r.voucher_no} altered` });
  } catch (err) {
    const status = err instanceof VoucherValidationError ? (err.status || 400) : err instanceof VoucherConflictError ? 409 : /UNIQUE/.test(String(err.message)) ? 409 : 500;
    res.status(status).json({ success: false, error: err.message });
  }
});

// Company setting: voucher numbering per voucher type (automatic / manual, prefix, suffix, starting number, digits). ?date= picks the
// financial year of the "next number" preview. Changing it needs company-alteration permission; posted vouchers keep their numbers.
router.get('/settings/numbering', async (req, res) => {
  try { res.json({ success: true, data: await numbering.list(String(req.query.date || '')) }); } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});
router.put('/settings/numbering', requireAuth('canAlterCompany'), async (req, res) => {
  try {
    await numbering.save((req.body || {}).series);
    await logActivity({ user: req.user, action: 'SETTING_VOUCHER_NUMBERING', entity: 'setting', entityId: 'voucher_numbering', details: { series: req.body.series } });
    res.json({ success: true, data: await numbering.list() });
  } catch (err) { res.status(err.status || 500).json({ success: false, error: err.message }); }
});

// Company setting: may sales take stock below zero? ('allow' as Tally does by default, or 'block')
router.get('/settings/negative-stock', async (req, res) => {
  try { res.json({ success: true, data: { negative_stock: await negativeStockPolicy() } }); } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});
router.put('/settings/negative-stock', async (req, res) => {
  try {
    const v = await setNegativeStockPolicy(String((req.body || {}).negative_stock || ''));
    await logActivity({ user: req.user, action: 'SETTING_NEGATIVE_STOCK', entity: 'setting', entityId: 'negative_stock', details: { value: v } });
    res.json({ success: true, data: { negative_stock: v } });
  } catch (err) { res.status(err instanceof VoucherValidationError ? 400 : 500).json({ success: false, error: err.message }); }
});

// Company setting: the books are locked up to this date (nothing on or before it can be posted, altered or deleted). Administrators.
router.get('/settings/period-lock', async (req, res) => {
  try { res.json({ success: true, data: { books_locked_upto: await periodLock() } }); } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});
router.put('/settings/period-lock', async (req, res) => {
  try {
    const before = await periodLock();
    const v = await setPeriodLock((req.body || {}).books_locked_upto);
    await logActivity({ user: req.user, action: 'SETTING_PERIOD_LOCK', entity: 'setting', entityId: 'books_locked_upto', details: { before, after: v } });
    res.json({ success: true, data: { books_locked_upto: v } });
  } catch (err) { res.status(err instanceof VoucherValidationError ? 400 : 500).json({ success: false, error: err.message }); }
});

// Reverse a posted voucher: posts its mirror image (Credit/Debit Note or Journal) and keeps the original - the accounting way to
// correct a posted voucher, with both visible in the books.
router.post('/:id/reverse', async (req, res) => {
  try {
    const b = req.body || {};
    const r = await reverseVoucher(parseInt(req.params.id, 10), { date: b.date, narration: b.narration, userId: req.user ? req.user.userId : null });
    await logActivity({ user: req.user, action: 'VOUCHER_REVERSE', entity: 'voucher', entityId: req.params.id, details: { reversal_voucher: r.voucher_no } });
    res.json({ success: true, ...r, message: `Reversed by ${r.voucher_type} ${r.voucher_no}` });
  } catch (err) {
    const status = err instanceof VoucherValidationError ? (err.status || 400) : err instanceof VoucherConflictError ? 409 : 500;
    res.status(status).json({ success: false, error: err.message });
  }
});

// Delete one voucher (permission canDeleteVouchers: core/routeGuard.js). ?voucher_no= is the number the person confirmed.
router.delete('/:id', async (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) return next();
  try {
    const r = await deleteVoucher(parseInt(req.params.id, 10), { user: req.user, ip: req.ip, expectNo: req.query.voucher_no === undefined ? null : req.query.voucher_no });
    res.json({ success: true, ...r, message: `Voucher ${r.voucher_no} deleted successfully (a full copy is kept in the audit log)` });
  } catch (err) {
    const status = err instanceof VoucherValidationError ? (err.status || 400) : err instanceof VoucherConflictError ? 409 : 500;
    res.status(status).json({ success: false, code: err.code, error: err.message });
  }
});

module.exports = router;
