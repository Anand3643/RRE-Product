// ========================================================
// Voucher Posting Service — single double-entry write path
// Used by the Vouchers API and by Quotation -> Invoice conversion.
// ========================================================
const { get, all, run } = require('./db');

class VoucherValidationError extends Error {}
/** The voucher number is already used (HTTP 409). */
class VoucherConflictError extends Error {}

const PAYMENT_MODES = ['Cash', 'Bank Transfer', 'UPI', 'Cheque', 'Card', 'Other'];
// Contra (a transfer between the company's own cash and bank accounts): its transaction types, and the number each one needs
const CONTRA_TYPES = ['Cash', 'Cheque', 'Demand Draft', 'NEFT', 'RTGS', 'IMPS', 'UPI', 'Electronic Fund Transfer', 'Bank Transfer', 'Other'];
const CONTRA_NEEDS = { Cheque: 'Cheque number', 'Demand Draft': 'Demand draft number', NEFT: 'UTR / transaction reference', RTGS: 'UTR / transaction reference', IMPS: 'UTR / transaction reference',
  UPI: 'UPI transaction ID', 'Electronic Fund Transfer': 'Transaction reference', 'Bank Transfer': 'Transaction reference' };
const CASH_BANK_GROUPS = ['Cash-in-hand', 'Bank Accounts', 'Bank OD A/c'];
/**
 * How a Payment / Receipt was made, or the transaction type of a Contra (empty for every other voucher type and for older vouchers).
 * A name outside the list of that voucher type is refused.
 */
function normalizePaymentMode(voucherType, mode) {
  const list = voucherType === 'Contra' ? CONTRA_TYPES : ['Payment', 'Receipt'].includes(voucherType) ? PAYMENT_MODES : null;
  if (!list || mode == null || mode === '') return null;
  const m = list.find((x) => x.toLowerCase() === String(mode).trim().toLowerCase());
  if (!m) throw new VoucherValidationError(`${voucherType === 'Contra' ? 'Transaction type' : 'Payment mode'} must be one of: ${list.join(', ')}.`);
  return m;
}
/** The instrument of a Contra (date, bank, branch) and the number its transaction type needs; nothing for any other voucher type. */
function contraDetails(voucherType, { mode, reference, instrument_date, bank_name, bank_branch }) {
  if (voucherType !== 'Contra') return { instrument_date: null, bank_name: null, bank_branch: null };
  const need = CONTRA_NEEDS[mode];
  if (need && !String(reference || '').trim()) throw new VoucherValidationError(`${need} is required for a ${mode} transfer.`);
  const d = instrument_date == null || instrument_date === '' ? null : String(instrument_date);
  if (d && (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d)))) throw new VoucherValidationError('The instrument / transaction date must be YYYY-MM-DD.');
  if (['Cheque', 'Demand Draft'].includes(mode) && !d) throw new VoucherValidationError(`The ${mode === 'Cheque' ? 'cheque' : 'demand draft'} date is required.`);
  const t = (x) => (x == null || String(x).trim() === '' ? null : String(x).trim().slice(0, 120));
  return { instrument_date: d, bank_name: t(bank_name), bank_branch: ['Cheque', 'Demand Draft'].includes(mode) ? t(bank_branch) : null };
}

const round2 = (n) => Math.round((parseFloat(n) || 0) * 100) / 100;
const paise = (n) => Math.round((parseFloat(n) || 0) * 100); // exact integer arithmetic for the balance check

// Voucher numbers come from the company's numbering settings (core/numbering.js). A posting without a number takes the next one inside
// its transaction, which the company's transaction queue runs one at a time, so two vouchers can never get the same number (the
// UNIQUE constraint on voucher_no is the final guard).
const numbering = require('./numbering');
const { nextVoucherNo } = numbering;

/** 'allow' (default) or 'block': may a sale / purchase return take an item below zero? */
async function negativeStockPolicy() {
  const r = await get("SELECT value FROM app_settings WHERE key = 'negative_stock'").catch(() => null);
  return r && r.value === 'block' ? 'block' : 'allow';
}
/**
 * Accounting period: the books can be locked up to a date (after a period is audited / GST is filed). Nothing dated on or before it
 * can be posted, altered, reversed into it or deleted. Every voucher date must also be a real calendar date.
 */
async function periodLock() {
  const r = await get("SELECT value FROM app_settings WHERE key = 'books_locked_upto'").catch(() => null);
  return r && /^\d{4}-\d{2}-\d{2}$/.test(r.value || '') ? r.value : null;
}
async function setPeriodLock(value) {
  const v = value ? String(value).trim() : '';
  if (v && !isRealDate(v)) throw new VoucherValidationError('The lock date must be a date (YYYY-MM-DD).');
  await run('CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT)');
  await run("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('books_locked_upto', ?)", [v]);
  return v || null;
}
function isRealDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] && +m[1] >= 2000 && +m[1] <= 2100;
}
async function checkPeriod(date, what = 'A voucher') {
  if (!isRealDate(date)) throw new VoucherValidationError(`${what} date "${date}" is not a valid date (YYYY-MM-DD).`);
  const lock = await periodLock();
  if (lock && date <= lock) throw Object.assign(new VoucherValidationError(`The books are locked up to ${lock}: ${what.toLowerCase()} dated ${date} cannot be posted or changed. An administrator can change the lock date.`), { status: 409, code: 'PERIOD_LOCKED' });
}

async function setNegativeStockPolicy(value) {
  if (!['allow', 'block'].includes(value)) throw new VoucherValidationError("negative_stock must be 'allow' or 'block'.");
  await run('CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT)');
  await run("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('negative_stock', ?)", [value]);
  return value;
}

/**
 * Posts a balanced voucher inside a transaction.
 * When `options.inTransaction` is true, the caller owns the transaction (withTransaction).
 * `options.idempotencyKey` (the Idempotency-Key header, per user): the same key always returns the first result and never posts twice.
 */
/** The double-entry checks every voucher passes, new or altered: at least 2 lines, a ledger on each, Dr or Cr (not both), Dr = Cr to the paisa. */
function validateLines(payload) {
  const { voucher_type, date, entries } = payload;
  if (!voucher_type || !entries || !Array.isArray(entries) || entries.length < 2) {
    throw new VoucherValidationError('Voucher type and at least 2 double-entry lines are required');
  }
  if (date != null && date !== '' && (!/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || Number.isNaN(Date.parse(date)))) throw new VoucherValidationError('Voucher date must be YYYY-MM-DD.');

  // Mathematical Double-Entry Invariant Guard: Sum(Dr) == Sum(Cr), to the paisa
  let drPaise = 0;
  let crPaise = 0;

  const validatedEntries = entries.map((e, i) => {
    const dr = round2(e.debit_amount);
    const cr = round2(e.credit_amount);
    const ledgerId = parseInt(e.ledger_id, 10);
    if (!Number.isInteger(ledgerId) || ledgerId <= 0) throw new VoucherValidationError(`Line ${i + 1}: choose a ledger.`);
    if (!Number.isFinite(dr) || !Number.isFinite(cr) || dr < 0 || cr < 0) throw new VoucherValidationError(`Line ${i + 1}: amounts cannot be negative.`);
    if ((dr > 0) === (cr > 0)) throw new VoucherValidationError(`Line ${i + 1}: enter either a debit or a credit amount (not both, not neither).`);
    drPaise += paise(dr);
    crPaise += paise(cr);
    return {
      ledger_id: ledgerId,
      entry_type: dr > 0 ? 'Dr' : 'Cr',
      debit_amount: dr,
      credit_amount: cr,
      particulars: e.particulars || '',
      cost_centre_id: e.cost_centre_id ? parseInt(e.cost_centre_id, 10) : null
    };
  });

  if (drPaise !== crPaise) {
    throw new VoucherValidationError(
      `Tally Invariant Violation: Total Debits (₹${(drPaise / 100).toFixed(2)}) != Total Credits (₹${(crPaise / 100).toFixed(2)}). Diff: ₹${(Math.abs(drPaise - crPaise) / 100).toFixed(2)}`
    );
  }
  return { validatedEntries, totalDebit: drPaise / 100 };
}

/** Every ledger on the voucher exists. */
async function checkLedgers(validatedEntries) {
  const ids = [...new Set(validatedEntries.map((e) => e.ledger_id))];
  const found = await get(`SELECT COUNT(*) AS n FROM ledgers WHERE id IN (${ids.map(() => '?').join(', ')})`, ids);
  if (Number(found.n) !== ids.length) throw new VoucherValidationError('One or more ledgers on this voucher do not exist.');
}

/**
 * A Contra voucher (as in TallyPrime) moves money between the company's OWN cash and bank accounts and nothing else: every ledger on it
 * is a Cash-in-hand or Bank (Bank Accounts / Bank OD A/c, and their sub-groups) ledger - never a customer, supplier, sales, purchase,
 * income or expense ledger; no party; no stock lines or bills; and the account the money leaves is not the account it arrives in.
 * Enforced here, where every voucher is posted or altered (the screen, the API, imports, voice), not only on the screen.
 */
async function checkContra(voucherType, payload, validatedEntries) {
  if (voucherType !== 'Contra') return;
  if ((Array.isArray(payload.inventory) && payload.inventory.length) || (Array.isArray(payload.bill_allocations) && payload.bill_allocations.length)) {
    throw new VoucherValidationError('A contra voucher moves money between your own cash and bank accounts: it has no stock lines or bills.');
  }
  const party = payload.party_ledger_id ? parseInt(payload.party_ledger_id, 10) : null;
  const ids = [...new Set([...validatedEntries.map((e) => e.ledger_id), ...(party ? [party] : [])])];
  const ok = new Set((await all(`WITH RECURSIVE cb(id) AS (
      SELECT id FROM account_groups WHERE name IN (${CASH_BANK_GROUPS.map(() => '?').join(', ')})
      UNION SELECT g.id FROM account_groups g JOIN cb ON g.parent_id = cb.id)
    SELECT l.id FROM ledgers l WHERE l.id IN (${ids.map(() => '?').join(', ')}) AND l.group_id IN (SELECT id FROM cb)`, [...CASH_BANK_GROUPS, ...ids])).map((r) => Number(r.id)));
  const bad = ids.filter((i) => !ok.has(Number(i)));
  if (bad.length) {
    const names = (await all(`SELECT l.name, g.name AS grp FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE l.id IN (${bad.map(() => '?').join(', ')})`, bad)).map((r) => `${r.name} (${r.grp})`);
    throw new VoucherValidationError(`A contra voucher is only for your own Cash and Bank accounts - customers, suppliers, sales, purchases, income and expenses cannot be used. Not allowed: ${names.join(', ')}.`);
  }
  const dr = new Set(validatedEntries.filter((e) => e.debit_amount > 0).map((e) => e.ledger_id));
  if (validatedEntries.some((e) => e.credit_amount > 0 && dr.has(e.ledger_id))) throw new VoucherValidationError('Transfer From and Transfer To must be different accounts.');
}

/**
 * Bill-wise allocation of a Payment voucher (Against Ref / Advance / On Account): a payment can settle at most what is outstanding on each
 * bill of the party, and what it allocates cannot be more than the amount it pays to that party. Checked where every voucher is posted or
 * altered (screen, API, imports, voice). `excludeId` = the voucher being altered: its own old allocations do not count as paid.
 */
async function checkPaymentBills(voucherType, bills, validatedEntries, excludeId = null) {
  if (voucherType !== 'Payment' || !Array.isArray(bills) || !bills.length) return;
  const { getPartyBills } = require('./analytics');
  const rows = bills.filter((b) => b && b.ledger_id && b.amount);
  const byLedger = new Map();
  for (const b of rows) {
    const amt = round2(b.amount), lid = parseInt(b.ledger_id, 10);
    if (!(amt > 0)) throw new VoucherValidationError('A bill allocation must be more than zero.');
    const type = b.bill_type || 'New Ref';
    if (!['New Ref', 'Agst Ref', 'Advance', 'On Account'].includes(type)) throw new VoucherValidationError(`Unknown bill allocation type "${type}".`);
    if (!byLedger.has(lid)) byLedger.set(lid, []);
    byLedger.get(lid).push({ ...b, amount: amt, bill_type: type });
  }
  for (const [lid, list] of byLedger) {
    const debit = round2(validatedEntries.filter((e) => e.ledger_id === lid).reduce((s, e) => s + e.debit_amount, 0));
    const name = (await get('SELECT name FROM ledgers WHERE id = ?', [lid]) || {}).name || `#${lid}`;
    if (!(debit > 0)) throw new VoucherValidationError(`${name} is not paid on this voucher, so bills cannot be allocated to it.`);
    const total = round2(list.reduce((s, b) => s + b.amount, 0));
    if (total > debit + 0.005) throw new VoucherValidationError(`Bill allocations of ${name} (₹${total.toFixed(2)}) are more than the payment to it (₹${debit.toFixed(2)}).`);
    const open = new Map((await getPartyBills(lid, { excludeVoucherId: excludeId })).map((b) => [String(b.bill_ref), b]));
    const asked = new Map();
    for (const b of list.filter((x) => x.bill_type === 'Agst Ref')) asked.set(String(b.bill_ref), round2((asked.get(String(b.bill_ref)) || 0) + b.amount));
    for (const [ref, amt] of asked) {
      const bill = open.get(ref);
      if (!bill) throw new VoucherValidationError(`${ref} is not an outstanding bill of ${name}. Use Advance or On Account for a payment that is not against a bill.`);
      if (amt > bill.pending_amount + 0.005) throw new VoucherValidationError(`Bill ${ref} of ${name} has only ₹${bill.pending_amount.toFixed(2)} outstanding; ₹${amt.toFixed(2)} cannot be allocated to it.`);
    }
  }
}

/**
 * Company setting "negative stock": 'allow' (default, as Tally) or 'block'. Checked inside the posting transaction, with a lock per item,
 * so two sales at the same moment can never both take the last unit. (For an alteration it runs after the voucher's own old stock lines
 * were removed, so the voucher's previous quantity is available again.)
 */
async function checkStock(voucher_type, inventory, extraItemIds = []) {
  const { lockKeys } = require('./tx');
  const outward = ['Sales', 'Debit Note'].includes(voucher_type) && Array.isArray(inventory) ? inventory.filter((i) => i.stock_item_id && (parseFloat(i.quantity) || 0) > 0) : [];
  const inward = ['Purchase', 'Credit Note'].includes(voucher_type) && Array.isArray(inventory) ? inventory.filter((i) => i.stock_item_id && (parseFloat(i.quantity) || 0) > 0) : [];
  const want = new Map();
  for (const i of outward) want.set(parseInt(i.stock_item_id, 10), (want.get(parseInt(i.stock_item_id, 10)) || 0) + parseFloat(i.quantity));
  const add = new Map();
  for (const i of inward) add.set(parseInt(i.stock_item_id, 10), (add.get(parseInt(i.stock_item_id, 10)) || 0) + parseFloat(i.quantity));
  const checkIds = new Set([...want.keys(), ...add.keys(), ...extraItemIds.map((x) => parseInt(x, 10)).filter(Boolean)]);
  if (!checkIds.size || (await negativeStockPolicy()) !== 'block') return;
  await lockKeys([...checkIds].map((id) => 'stock:' + id)); // sales/purchases of the same item take turns; other items do not wait
  for (const itemId of checkIds) {
    const qtyOut = want.get(itemId) || 0;
    const qtyIn = add.get(itemId) || 0;
    const s = await get(`SELECT s.name, s.opening_qty + COALESCE((SELECT SUM(CASE WHEN e.direction = 'IN' THEN e.quantity ELSE -e.quantity END) FROM inventory_entries e WHERE e.stock_item_id = s.id), 0) AS on_hand FROM stock_items s WHERE s.id = ?`, [itemId]);
    if (!s) throw new VoucherValidationError(`Stock item #${itemId} does not exist.`);
    const projected = Number(s.on_hand) + qtyIn - qtyOut;
    if (projected < -1e-9) throw Object.assign(new VoucherValidationError(`Not enough stock of ${s.name}: ${Number(s.on_hand) + qtyIn} available after change, ${qtyOut} outward needed. (Negative stock is blocked for this company.)`), { status: 409 });
  }
}

/**
 * Writes a voucher's lines: ledger lines (+ bank reconciliation queue), stock lines, bill allocations. The ONE place this happens, for
 * new and for altered vouchers. `inventory` / `bill_allocations` undefined = not written (an alteration that keeps the existing ones).
 */
/**
 * A SEZ or overseas party is always inter-state: CGST / SGST (and their reverse-charge twins) are never right, whatever was typed.
 * A SEZ supply taken as zero-rated (no tax, under LUT / bond) needs the SEZ party's valid GSTIN.
 */
async function checkZeroRatedParty(voucherType, entries, gst) {
  if (!['SEZ', 'Overseas'].includes(gst.reg_type)) return;
  const ids = [...new Set(entries.filter((e) => (Number(e.debit_amount) || 0) + (Number(e.credit_amount) || 0) > 0).map((e) => e.ledger_id))];
  if (ids.length) {
    const taxes = await all(`SELECT l.name FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE l.id IN (${ids.map(() => '?').join(', ')}) AND g.name = 'Duties & Taxes'`, ids);
    const bad = taxes.find((t) => /\b(CGST|SGST|UTGST)\b/i.test(t.name));
    if (bad) throw new VoucherValidationError(`${bad.name} cannot be used on a supply to or from a ${gst.reg_type === 'SEZ' ? 'SEZ party' : 'overseas party'}: it is an inter-state supply, so only IGST applies (or no tax under LUT / bond).`);
  }
  if (gst.reg_type === 'SEZ' && ['Sales', 'Credit Note'].includes(voucherType) && gst.treatment === 'none' && !gst.reverse_charge) {
    const g = String(gst.gstin || '').trim().toUpperCase();
    if (!g) throw new VoucherValidationError('A supply to a SEZ unit / developer without tax (under LUT / bond) needs the SEZ party\'s GSTIN.');
    const check = require('./gstTools').validateGstin(g);
    if (!check.valid) throw new VoucherValidationError(`The SEZ party's GSTIN ${g} is not valid (${(check.checks.find((c) => !c.ok) || {}).detail || 'check the number'}). A zero-rated supply needs a valid GSTIN.`);
  }
}
const pct = (v) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) || Number(v) < 0 || Number(v) > 400 ? null : Number(v));
async function writeLines(voucherId, { voucher_type, voucher_no: vNo, reference_no, validatedEntries, inventory, bill_allocations, gst }) {
    // 1. Double-Entry Ledger Lines
    for (const en of validatedEntries) {
      const enResult = await run(
        `INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount, particulars, cost_centre_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [voucherId, en.ledger_id, en.entry_type, en.debit_amount, en.credit_amount, en.particulars, en.cost_centre_id]
      );

      // Auto-queue for Bank Reconciliation if ledger belongs to Bank Accounts
      const lInfo = await get('SELECT group_id FROM ledgers WHERE id = ?', [en.ledger_id]);
      if (lInfo && (lInfo.group_id === 18 || lInfo.group_id === 22)) {
        await run(
          `INSERT INTO bank_reconciliation (ledger_entry_id, bank_clearing_date, instrument_no, status)
           VALUES (?, NULL, ?, 'Pending')`,
          [enResult.lastID, reference_no || '']
        );
      }
    }

    // the GST details typed on the invoice (undefined = keep what the voucher has)
    if (gst) await checkZeroRatedParty(voucher_type, validatedEntries, gst);
    if (gst !== undefined) await require('./voucherGst').save(voucherId, gst);

    // 2. Inventory Movements
    if (inventory && Array.isArray(inventory)) {
      // a line that names no warehouse goes to the company's first one (a company made here has no warehouse number 1)
      const mainGodown = ((await get('SELECT id FROM godowns ORDER BY id LIMIT 1')) || {}).id || null;
      for (const item of inventory) {
        const qty = parseFloat(item.quantity) || 0;
        const rate = parseFloat(item.rate) || 0;
        const amt = item.amount !== undefined ? round2(item.amount) : qty * rate;
        // Purchase and Credit Note (sales return) bring stock IN; Sales and Debit Note (purchase return) send it OUT
        const direction = ['Purchase', 'Credit Note'].includes(voucher_type) ? 'IN' : 'OUT';
        if (item.stock_item_id && qty > 0) {
          await run(
            `INSERT INTO inventory_entries (voucher_id, stock_item_id, direction, quantity, rate, amount, discount_pct, godown_id, entry_uom, entry_qty, entry_rate, line_gst_rate, line_cess_rate)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, (SELECT u.symbol FROM stock_items s JOIN units_of_measure u ON u.id = s.uom_id WHERE s.id = ?)), ?, ?, ?, ?)`,
            [voucherId, item.stock_item_id, direction, qty, rate, amt, parseFloat(item.discount_pct) || 0, item.godown_id || mainGodown,
              item.entry_uom || null, item.stock_item_id, item.entry_qty != null ? item.entry_qty : qty, item.entry_rate != null ? item.entry_rate : rate, pct(item.line_gst_rate), pct(item.line_cess_rate)]
          );
        }
      }
    }

    // 3. Bill-by-Bill Allocations
    if (bill_allocations && Array.isArray(bill_allocations)) {
      for (const b of bill_allocations) {
        if (b.ledger_id && b.amount) {
          // A Credit/Debit Note settles an existing bill; it can never open a new receivable/payable
          const isReturnNote = ['Credit Note', 'Debit Note'].includes(voucher_type);
          const billType = isReturnNote && (!b.bill_type || b.bill_type === 'New Ref') ? 'Agst Ref' : (b.bill_type || 'New Ref');
          await run(
            `INSERT INTO bill_allocations (voucher_id, ledger_id, bill_type, bill_ref, amount, due_date)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [voucherId, b.ledger_id, billType, b.bill_ref || vNo, parseFloat(b.amount) || 0, b.due_date || null]
          );
        }
      }
    }
}

async function postVoucher(payload, options = {}) {
  const { voucher_type, voucher_no, date, reference_no, narration, party_ledger_id, bill_allocations } = payload;
  let { inventory } = payload;
  const { validatedEntries, totalDebit } = validateLines(payload);
  const payMode = normalizePaymentMode(voucher_type, payload.payment_mode);
  const instrument = contraDetails(voucher_type, { mode: payMode, reference: reference_no, instrument_date: payload.instrument_date, bank_name: payload.bank_name, bank_branch: payload.bank_branch });
  const vDate = date || new Date().toISOString().split('T')[0];
  const idemKey = options.idempotencyKey ? `voucher:${options.userId == null ? '-' : options.userId}:${String(options.idempotencyKey).slice(0, 120)}` : null;

  const work = async () => {
    // a UAE company's trade invoices carry VAT and go through core/tax/vatService; other postings (payments, journals ...) are unchanged
    if (!options.vat && ['Sales', 'Purchase', 'Credit Note', 'Debit Note'].includes(voucher_type) && (await require('./tax/vatService').isUae())) {
      throw new VoucherValidationError(`This company uses UAE VAT: enter the ${voucher_type} in the VAT invoice screen.`);
    }
    // the same request again (double click, network retry): the first result, nothing posted twice
    const { lockKeys } = require('./tx');
    if (idemKey) {
      await lockKeys(['idem:' + idemKey]); // the same request sent twice at once: the second waits here and then finds the first's result
      const prev = await get('SELECT result FROM idempotency_keys WHERE scope_key = ?', [idemKey]);
      if (prev) return { ...JSON.parse(prev.result), replayed: true };
    }
    await checkPeriod(vDate);
    await checkLedgers(validatedEntries);
    await checkContra(voucher_type, payload, validatedEntries);
    await checkPaymentBills(voucher_type, bill_allocations, validatedEntries, null);
    inventory = await require('./units').normalizeLines(inventory); // lines typed in another unit become base quantities
    await checkStock(voucher_type, inventory);

    if (!voucher_no) await lockKeys(['voucher-no:' + (await numbering.seriesFor(voucher_type, vDate)).key]); // one number series at a time; other series do not wait
    const vNo = String(voucher_no || '').trim() || await nextVoucherNo(voucher_type, vDate);
    if (await get('SELECT id FROM vouchers WHERE voucher_no = ?', [vNo])) throw new VoucherConflictError(`Voucher number ${vNo} is already used. Choose another number.`);

    const vResult = await run(
      `INSERT INTO vouchers (voucher_type, voucher_no, date, reference_no, narration, party_ledger_id, total_amount, payment_mode, instrument_date, bank_name, bank_branch)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [voucher_type, vNo, vDate, reference_no || '', narration || '', party_ledger_id || null, totalDebit, payMode, instrument.instrument_date, instrument.bank_name, instrument.bank_branch]
    );
    const voucherId = vResult.lastID;
    // the screen showed preview_no; if another posting took it first, a bill named after the voucher follows the number actually given
    const bills = payload.preview_no && payload.preview_no !== vNo && Array.isArray(bill_allocations)
      ? bill_allocations.map((b) => (b.bill_ref === payload.preview_no && b.bill_type !== 'Agst Ref' ? { ...b, bill_ref: vNo } : b)) : bill_allocations;
    await writeLines(voucherId, { voucher_type, voucher_no: vNo, reference_no, validatedEntries, inventory, bill_allocations: bills, gst: payload.gst });
    await numbering.remember(voucher_type, vDate, vNo);

    const result = { id: voucherId, voucher_no: vNo, voucher_type, total_amount: totalDebit };
    if (idemKey) await run('INSERT INTO idempotency_keys (scope_key, result) VALUES (?, ?)', [idemKey, JSON.stringify(result)]);
    return result;
  };

  // the company's transaction queue: postings never overlap (a second BEGIN on the same connection used to fail under load)
  if (options.inTransaction) return work();
  return require('./tx').withTransaction(work, { concurrent: true }); // PostgreSQL: runs alongside other postings (locks above where they compete)
}

/** A voucher's complete content, as kept in the audit log (before / after an alteration, before a delete). */
async function snapshotOf(id) {
  return {
    voucher: await get('SELECT * FROM vouchers WHERE id = ?', [id]),
    entries: await all('SELECT ledger_id, entry_type, debit_amount, credit_amount, particulars, cost_centre_id FROM ledger_entries WHERE voucher_id = ? ORDER BY id', [id]),
    inventory: await all('SELECT stock_item_id, direction, quantity, rate, amount, discount_pct, godown_id, entry_uom, entry_qty, entry_rate, line_gst_rate, line_cess_rate FROM inventory_entries WHERE voucher_id = ? ORDER BY id', [id]),
    bill_allocations: await all('SELECT ledger_id, bill_type, bill_ref, amount, due_date FROM bill_allocations WHERE voucher_id = ? ORDER BY id', [id])
  };
}

/** Why an existing voucher may not be altered (null = it may). Each case keeps other records consistent. */
async function alterationBlocker(v, newPartyAmount, newBills) {
  if (String(v.reference_no || '').startsWith('Reversal of ')) return `${v.voucher_no} is a cancellation (reversal) entry. Reversal entries are not altered.`;
  const rev = await get('SELECT voucher_no FROM vouchers WHERE reference_no = ?', [`Reversal of ${v.voucher_no}`]);
  if (rev) return `${v.voucher_no} was cancelled by ${rev.voucher_no}, so it cannot be altered any more.`;
  const order = await get('SELECT o.number AS order_no FROM inv_order_docs d JOIN inv_orders o ON o.id = d.order_id WHERE d.voucher_id = ?', [v.id]).catch(() => null);
  if (order) return `${v.voucher_no} was created from order ${order.order_no}. Change it through the order (or cancel it with a ${v.voucher_type === 'Purchase' ? 'Debit' : 'Credit'} Note).`;
  const cleared = await get("SELECT COUNT(*) AS n FROM bank_reconciliation b JOIN ledger_entries e ON e.id = b.ledger_entry_id WHERE e.voucher_id = ? AND (b.bank_clearing_date IS NOT NULL OR b.status <> 'Pending')", [v.id]);
  if (Number(cleared.n)) return `A bank line of ${v.voucher_no} is already reconciled with the bank statement. Undo the reconciliation first, or cancel the voucher with a reversal.`;
  for (const t of ['batch_allocations', 'serial_numbers']) {
    const n = await get(`SELECT COUNT(*) AS n FROM ${t} WHERE inventory_entry_id IN (SELECT id FROM inventory_entries WHERE voucher_id = ?)`, [v.id]).catch(() => ({ n: 0 }));
    if (Number(n.n)) return `${v.voucher_no} has batch or serial numbers recorded. Cancel it with a reversal and enter it again.`;
  }
  // a bill of this voucher that a receipt / payment has already settled: its amount must stay and cannot be deleted
  const own = await all("SELECT ledger_id, bill_ref, amount FROM bill_allocations WHERE voucher_id = ? AND bill_type = 'New Ref'", [v.id]);
  for (const b of own) {
    const settled = await get("SELECT v.voucher_no FROM bill_allocations a JOIN vouchers v ON v.id = a.voucher_id WHERE a.bill_type = 'Agst Ref' AND a.ledger_id = ? AND a.bill_ref = ? AND a.voucher_id <> ? LIMIT 1", [b.ledger_id, b.bill_ref, v.id]);
    if (!settled) continue;
    if (newPartyAmount != null && Math.abs(Number(b.amount) - newPartyAmount) > 0.004) return `Bill ${b.bill_ref} of ${v.voucher_no} is already settled by ${settled.voucher_no}, so its amount cannot change. Cancel it with a reversal instead.`;
    if (Array.isArray(newBills)) {
      const kept = newBills.find((nb) => nb.bill_type === 'New Ref' && Number(nb.ledger_id) === Number(b.ledger_id) && String(nb.bill_ref) === String(b.bill_ref));
      if (!kept || Math.abs(Number(kept.amount) - Number(b.amount)) > 0.004) return `Bill ${b.bill_ref} of ${v.voucher_no} is already settled by ${settled.voucher_no}, so that bill cannot be removed or changed. Cancel it with a reversal instead.`;
    }
  }
  return null;
}

/**
 * Alters a posted voucher (Tally "Alter"): the voucher keeps its id and type; its date, number, reference, narration, party and lines are
 * replaced, in ONE transaction, through exactly the same checks and the same line-writing code as a new voucher. The Day Book, ledgers,
 * stock, GST and every report read these same rows, so they all show the change at once. The complete voucher before AND after goes to
 * the audit log in the same transaction (no audit record = no change).
 *   payload.inventory / payload.bill_allocations undefined = keep the voucher's existing stock lines / bills.
 */
async function alterVoucher(id, payload, { user = null, ip = null } = {}) {
  const { validatedEntries, totalDebit } = validateLines(payload);
  return require('./tx').withTransaction(async () => {
    const { lockKeys } = require('./tx');
    await lockKeys(['voucher:' + id]);
    const v = await get('SELECT * FROM vouchers WHERE id = ?', [id]);
    if (!v) throw Object.assign(new VoucherValidationError('Voucher not found.'), { status: 404 });
    if (payload.voucher_type !== v.voucher_type) throw new VoucherValidationError(`A ${v.voucher_type} voucher cannot be turned into a ${payload.voucher_type}. Cancel it (reversal) and enter a new voucher.`);
    const partyId = payload.party_ledger_id ? parseInt(payload.party_ledger_id, 10) : null;
    const effectivePartyId = partyId || v.party_ledger_id;
    const partyAmount = effectivePartyId ? validatedEntries.filter((e) => e.ledger_id === effectivePartyId).reduce((s, e) => s + e.debit_amount + e.credit_amount, 0) : null;
    const bills = payload.bill_allocations === undefined ? undefined : (Array.isArray(payload.bill_allocations) ? payload.bill_allocations : []);
    const blocked = await alterationBlocker(v, partyAmount, bills);
    if (blocked) throw new VoucherConflictError(blocked);
    await checkPeriod(v.date, 'This voucher'); // a voucher in a locked period stays as it is
    if (await get('SELECT voucher_id FROM voucher_vat WHERE voucher_id = ?', [id])) throw new VoucherConflictError('A VAT invoice cannot be altered. Delete it and enter it again, or raise a credit or debit note.');
    if (payload.date && payload.date !== v.date) await checkPeriod(payload.date, 'The new');
    await checkLedgers(validatedEntries);
    await checkContra(v.voucher_type, payload, validatedEntries);
    if (bills !== undefined) await checkPaymentBills(v.voucher_type, bills, validatedEntries, id);

    const vNo = payload.voucher_no ? String(payload.voucher_no).trim() : v.voucher_no;
    if (vNo !== v.voucher_no && await get('SELECT id FROM vouchers WHERE voucher_no = ? AND id <> ?', [vNo, id])) throw new VoucherConflictError(`Voucher number ${vNo} is already used. Choose another number.`);
    const before = await snapshotOf(id);
    const oldItemIds = (before.inventory || []).map((i) => i.stock_item_id).filter(Boolean);

    // out with the old lines (and their pending bank-reconciliation items) ...
    await run('DELETE FROM bank_reconciliation WHERE ledger_entry_id IN (SELECT id FROM ledger_entries WHERE voucher_id = ?)', [id]);
    await run('DELETE FROM ledger_entries WHERE voucher_id = ?', [id]);
    const inventory = payload.inventory === undefined ? undefined : await require('./units').normalizeLines(Array.isArray(payload.inventory) ? payload.inventory : []);
    if (inventory !== undefined) await run('DELETE FROM inventory_entries WHERE voucher_id = ?', [id]);
    if (bills !== undefined) await run('DELETE FROM bill_allocations WHERE voucher_id = ?', [id]);
    await checkStock(v.voucher_type, inventory, inventory !== undefined ? oldItemIds : []); // check both removed inward stock and new outward stock

    // ... in with the new ones, through the same code as a new voucher
    const date = payload.date || v.date;
    const payMode = payload.payment_mode !== undefined ? normalizePaymentMode(v.voucher_type, payload.payment_mode) : v.payment_mode;
    const keep = (k) => (payload[k] !== undefined ? payload[k] : v[k]);
    const instrument = contraDetails(v.voucher_type, { mode: payMode, reference: payload.reference_no != null ? payload.reference_no : v.reference_no, instrument_date: keep('instrument_date'), bank_name: keep('bank_name'), bank_branch: keep('bank_branch') });
    await run('UPDATE vouchers SET voucher_no = ?, date = ?, reference_no = ?, narration = ?, party_ledger_id = ?, total_amount = ?, payment_mode = ?, instrument_date = ?, bank_name = ?, bank_branch = ? WHERE id = ?',
      [vNo, date, payload.reference_no != null ? payload.reference_no : v.reference_no, payload.narration != null ? payload.narration : v.narration, partyId || v.party_ledger_id, totalDebit, payMode, instrument.instrument_date, instrument.bank_name, instrument.bank_branch, id]);
    await writeLines(id, { voucher_type: v.voucher_type, voucher_no: vNo, reference_no: payload.reference_no != null ? payload.reference_no : v.reference_no, gst: payload.gst, validatedEntries, inventory, bill_allocations: bills });
    // bills kept: the voucher's own single bill follows the new party amount
    if (bills === undefined && partyAmount != null) {
      const own = await all("SELECT id FROM bill_allocations WHERE voucher_id = ? AND bill_type = 'New Ref' AND ledger_id = ?", [id, partyId]);
      if (own.length === 1) await run('UPDATE bill_allocations SET amount = ? WHERE id = ?', [Math.round(partyAmount * 100) / 100, own[0].id]);
    }
    await run("UPDATE quotations SET updated_at = CURRENT_TIMESTAMP WHERE converted_voucher_id = ?", [id]).catch(() => {});

    const after = await snapshotOf(id);
    const u = user || {};
    await run('INSERT INTO activity_log (user_id, username, role, action, entity, entity_id, details, ip_address) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [u.userId || null, u.username || 'system', u.role || null, 'VOUCHER_ALTER', 'voucher', String(id), JSON.stringify({ before, after }), ip || null]);
    return { id, voucher_no: vNo, voucher_type: v.voucher_type, total_amount: totalDebit, row_version: Number(after.voucher.row_version), altered: true };
  }, { concurrent: true });
}

/**
 * Reverses a posted voucher by posting its mirror image (debits and credits swapped; stock moved back), instead of deleting it.
 * Sales <-> Credit Note and Purchase <-> Debit Note keep the stock right; other vouchers are reversed by a Journal.
 * A voucher can be reversed once.
 */
const REVERSE_TYPE = { Sales: 'Credit Note', 'Credit Note': 'Sales', Purchase: 'Debit Note', 'Debit Note': 'Purchase' };
async function reverseVoucher(id, { date, narration, userId } = {}) {
  return require('./tx').withTransaction(async () => {
    const v = await get('SELECT * FROM vouchers WHERE id = ?', [id]);
    if (!v) throw Object.assign(new VoucherValidationError('Voucher not found.'), { status: 404 });
    if (await get('SELECT voucher_id FROM voucher_vat WHERE voucher_id = ?', [id])) throw new VoucherValidationError('A VAT invoice is corrected with a credit or debit note, or deleted.');
    const ref = `Reversal of ${v.voucher_no}`;
    const done = await get('SELECT voucher_no FROM vouchers WHERE reference_no = ?', [ref]);
    if (done) throw new VoucherConflictError(`Voucher ${v.voucher_no} was already reversed by ${done.voucher_no}.`);
    const entries = (await all('SELECT ledger_id, debit_amount, credit_amount, particulars, cost_centre_id FROM ledger_entries WHERE voucher_id = ? ORDER BY id', [id]))
      .map((e) => ({ ledger_id: e.ledger_id, debit_amount: e.credit_amount, credit_amount: e.debit_amount, particulars: e.particulars, cost_centre_id: e.cost_centre_id }));
    const type = REVERSE_TYPE[v.voucher_type] || 'Journal';
    const inventory = REVERSE_TYPE[v.voucher_type]
      ? (await all('SELECT stock_item_id, quantity, rate, amount, discount_pct, godown_id, entry_uom, entry_qty, entry_rate, line_gst_rate, line_cess_rate FROM inventory_entries WHERE voucher_id = ? ORDER BY id', [id]))
      : [];
    if (!REVERSE_TYPE[v.voucher_type] && (await get('SELECT COUNT(*) AS n FROM inventory_entries WHERE voucher_id = ?', [id])).n > 0) {
      throw new VoucherValidationError(`A ${v.voucher_type} voucher with stock lines cannot be reversed automatically. Post a correcting stock journal.`);
    }
    // a cancelled Payment / Receipt gives back what it settled: its "Against Ref" amounts come off again (negative), so the bills are outstanding again
    const unsettle = ['Payment', 'Receipt'].includes(v.voucher_type)
      ? (await all("SELECT ledger_id, bill_ref, amount FROM bill_allocations WHERE voucher_id = ? AND bill_type = 'Agst Ref'", [id])).map((b) => ({ ledger_id: b.ledger_id, bill_type: 'Agst Ref', bill_ref: b.bill_ref, amount: -Number(b.amount) }))
      : [];
    return postVoucher({ voucher_type: type, date: date || new Date().toISOString().slice(0, 10), reference_no: ref, narration: narration || `Reversal of ${v.voucher_type} ${v.voucher_no}`,
      party_ledger_id: v.party_ledger_id, entries, inventory, ...(unsettle.length ? { bill_allocations: unsettle } : {}), gst: (await require('./voucherGst').load(id)) || undefined }, { inTransaction: true, userId });
  });
}

/** Why a voucher may not be deleted (null = it may): deleting it would leave another record describing something that no longer exists. */
async function deletionBlocker(v) {
  const order = await get('SELECT o.number AS order_no, d.number AS doc_no FROM inv_order_docs d JOIN inv_orders o ON o.id = d.order_id WHERE d.voucher_id = ?', [v.id]).catch(() => null);
  if (order) return `Voucher ${v.voucher_no} was created from order ${order.order_no} (${order.doc_no}), so it cannot be deleted. Reverse it with a ${v.voucher_type === 'Purchase' ? 'Debit' : 'Credit'} Note instead.`;
  const rev = await get('SELECT voucher_no FROM vouchers WHERE reference_no = ? AND id <> ?', [`Reversal of ${v.voucher_no}`, v.id]);
  if (rev) return `${v.voucher_no} was cancelled by ${rev.voucher_no}. Delete ${rev.voucher_no} first, otherwise the cancellation would stay in the books on its own.`;
  const settled = await get(`SELECT o.voucher_no, o.voucher_type, b.bill_ref FROM bill_allocations b
      JOIN bill_allocations a ON a.ledger_id = b.ledger_id AND a.bill_ref = b.bill_ref AND a.bill_type = 'Agst Ref' AND a.voucher_id <> b.voucher_id
      JOIN vouchers o ON o.id = a.voucher_id
      WHERE b.voucher_id = ? AND b.bill_type = 'New Ref' LIMIT 1`, [v.id]);
  if (settled) return `Bill ${settled.bill_ref} of ${v.voucher_no} is already settled by ${settled.voucher_type} ${settled.voucher_no}. Delete ${settled.voucher_no} first.`;
  // (a bank match is not a reason to refuse: the statement line simply returns to "unmatched")
  const sold = await get('SELECT s.serial_no FROM serial_numbers s JOIN inventory_entries i ON i.id = s.in_entry_id WHERE i.voucher_id = ? AND s.out_entry_id IS NOT NULL LIMIT 1', [v.id]).catch(() => null);
  if (sold) return `Serial number ${sold.serial_no}, received by ${v.voucher_no}, has since been sold. Delete that sale first.`;
  return null;
}

/**
 * Deletes ONE voucher with its ledger lines, stock lines and bills, in one transaction. Every report reads those same rows, so
 * balances, cash / bank, stock, GST and the financial statements are correct at once. The complete voucher, who deleted it and when go
 * to the audit log in the SAME transaction (no audit record = nothing is deleted).
 * `expectNo` is the number the person confirmed: a screen showing out-of-date data can never delete a different voucher.
 */
async function deleteVoucher(id, { user = null, ip = null, expectNo = null } = {}) {
  return require('./tx').withTransaction(async () => {
    const { lockKeys } = require('./tx');
    await lockKeys(['voucher:' + id]);
    const v = await get('SELECT * FROM vouchers WHERE id = ?', [id]);
    if (!v) throw Object.assign(new VoucherValidationError('Voucher not found. It may already have been deleted.'), { status: 404 });
    if (expectNo != null && String(expectNo) !== String(v.voucher_no)) throw new VoucherConflictError('This voucher has changed since the list was shown. Nothing was deleted: refresh and try again.');
    await checkPeriod(v.date, 'This voucher');
    const blocked = await deletionBlocker(v);
    if (blocked) throw new VoucherConflictError(blocked);

    const snapshot = await snapshotOf(v.id);
    const u = user || {};
    await run('INSERT INTO activity_log (user_id, username, role, action, entity, entity_id, details, ip_address) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [u.userId || null, u.username || 'system', u.role || null, 'VOUCHER_DELETE', 'voucher', String(v.id), JSON.stringify(snapshot), ip || null]);
    await run('DELETE FROM bank_reconciliation WHERE ledger_entry_id IN (SELECT id FROM ledger_entries WHERE voucher_id = ?)', [v.id]);
    await run('DELETE FROM ledger_entries WHERE voucher_id = ?', [v.id]);
    await run('DELETE FROM inventory_entries WHERE voucher_id = ?', [v.id]);
    await run('DELETE FROM voucher_vat_lines WHERE voucher_id = ?', [v.id]);
    await run('DELETE FROM voucher_vat WHERE voucher_id = ?', [v.id]);
    await run('DELETE FROM bill_allocations WHERE voucher_id = ?', [v.id]);
    await run("UPDATE quotations SET converted_voucher_id = NULL, status = 'Accepted' WHERE converted_voucher_id = ?", [v.id]).catch(() => {});
    await run('DELETE FROM vouchers WHERE id = ?', [v.id]);
    // with negative stock blocked, goods that came in on this voucher and have already gone out again cannot be taken back
    await checkStock(v.voucher_type, [], snapshot.inventory.filter((i) => i.direction === 'IN').map((i) => i.stock_item_id));
    return { id: v.id, voucher_no: v.voucher_no, voucher_type: v.voucher_type, date: v.date };
  });
}

module.exports = { deleteVoucher, postVoucher, alterVoucher, snapshotOf, reverseVoucher, nextVoucherNo, negativeStockPolicy, setNegativeStockPolicy, periodLock, setPeriodLock, checkPeriod, VoucherValidationError, VoucherConflictError, round2 };
