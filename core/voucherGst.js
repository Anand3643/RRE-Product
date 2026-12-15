/**
 * RRE Tally — the GST details of an invoice: what was on the screen when it was saved (party name, GSTIN, state, addresses,
 * place of supply, tax treatment). Kept with the VOUCHER, so editing them on an invoice never changes the ledger, and a later
 * change of the ledger never rewrites an old invoice. Vouchers without a row use the ledger's details, as before.
 */
const { get, run } = require('./db');

const bad = (m) => { const e = new Error(m); e.status = 400; e.statusCode = 400; return e; };
const FIELDS = ['party_name', 'gstin', 'state', 'state_code', 'billing_address', 'shipping_address', 'pos_code', 'reg_type', 'treatment', 'manual_tax', 'supply_option', 'reverse_charge'];
const TREATMENTS = ['intra', 'inter', 'none'];

function clean(g) {
  if (!g || typeof g !== 'object') return null;
  const t = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  const code = (v) => { const s = t(v, 2); if (s && !/^\d{1,2}$/.test(s)) throw bad('A state code is two digits.'); return s ? s.padStart(2, '0') : ''; };
  const out = {
    party_name: t(g.party_name, 200), gstin: t(g.gstin, 15).toUpperCase(), state: t(g.state, 60), state_code: code(g.state_code),
    billing_address: t(g.billing_address, 500), shipping_address: t(g.shipping_address, 500), pos_code: code(g.pos_code),
    reg_type: t(g.reg_type, 20), treatment: t(g.treatment, 10), manual_tax: g.manual_tax ? 1 : 0,
    supply_option: ['LUT', 'PAY'].includes(g.supply_option) ? g.supply_option : '', reverse_charge: g.reverse_charge ? 1 : 0
  };
  if (out.gstin && !/^[0-9A-Z]{2,15}$/.test(out.gstin)) throw bad('A GSTIN is 15 letters and digits.');
  if (out.treatment && !TREATMENTS.includes(out.treatment)) throw bad('Tax treatment must be intrastate, interstate or none.');
  return out;
}

/** Replaces the invoice GST details of a voucher (inside the voucher's own transaction). */
async function save(voucherId, gst) {
  const g = clean(gst);
  await run('DELETE FROM voucher_gst WHERE voucher_id = ?', [voucherId]);
  if (!g) return;
  await run(`INSERT INTO voucher_gst (voucher_id, ${FIELDS.join(', ')}) VALUES (?, ${FIELDS.map(() => '?').join(', ')})`, [voucherId, ...FIELDS.map((f) => g[f])]);
}
const load = async (voucherId) => (await get(`SELECT ${FIELDS.join(', ')} FROM voucher_gst WHERE voucher_id = ?`, [voucherId])) || null;

/** SQL for a party column as the invoice shows it: the voucher's own detail when it has one, else the ledger's. */
const col = (own, ledger) => `CASE WHEN vg.voucher_id IS NULL THEN ${ledger} ELSE vg.${own} END`;
const JOIN = 'LEFT JOIN voucher_gst vg ON vg.voucher_id = v.id';

module.exports = { save, load, clean, col, JOIN };
