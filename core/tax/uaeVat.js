/**
 * UAE VAT calculation (pure; exact decimal arithmetic through core/money). Rates are NOT written here: they come from the tax_rates table
 * with their effective dates, so a change of law is a data change.
 *
 * Categories: standard, zero, exempt, out_of_scope, reverse_charge. Prices may include VAT or not. VAT is worked out line by line and
 * rounded half up to fils (2 decimals).
 */
const money = require('../money');

const CATEGORIES = ['standard', 'zero', 'exempt', 'out_of_scope', 'reverse_charge'];
const LABELS = { standard: 'Standard rated', zero: 'Zero rated', exempt: 'Exempt', out_of_scope: 'Out of scope', reverse_charge: 'Reverse charge' };
const bad = (m) => Object.assign(new Error(m), { status: 422, statusCode: 422 });
const half = (n, d) => (n + d / 2n) / d; // n, d positive

/** lines: [{ quantity, price, category, discount_pct?, recoverable? }], rates: { standard: '5' } */
function calculate({ lines, inclusive, rates, purchase }) {
  if (!Array.isArray(lines) || !lines.length) throw bad('Enter at least one line.');
  const out = lines.map((l, i) => {
    const at = `Line ${i + 1}: `;
    const category = l.category || 'standard';
    if (!CATEGORIES.includes(category)) throw bad(at + 'choose a VAT category.');
    let qty, price, disc;
    try { qty = money.parse(l.quantity, 3, 'quantity'); price = money.parse(l.price, 4, 'price'); disc = money.parse(l.discount_pct || '0', 2, 'discount'); } catch (e) { throw bad(at + e.message); }
    if (qty <= 0n || price < 0n) throw bad(at + 'quantity must be above zero and the price cannot be negative.');
    if (disc < 0n || disc > 10000n) throw bad(at + 'the discount must be between 0 and 100 %.');
    const amount = half(qty * price * (10000n - disc), 1000n * 10000n * 100n); // fils
    if (amount <= 0n) throw bad(at + 'the amount is zero.');
    const taxable = category === 'standard' || category === 'reverse_charge';
    const rate = taxable ? money.parse(rates.standard, 2, 'VAT rate') : 0n; // hundredths of a percent
    const charged = category === 'standard'; // reverse charge: the supplier charges nothing, the buyer accounts for it
    let net = amount, vat = 0n;
    if (charged && inclusive) { net = half(amount * 10000n, 10000n + rate); vat = amount - net; }
    else if (taxable) vat = half(net * rate, 10000n);
    return { category, rate: money.format(rate, 2), net, vat: charged ? vat : 0n, self: category === 'reverse_charge' && purchase ? vat : 0n, recoverable: purchase ? l.recoverable !== false : true };
  });
  const sum = (f) => out.reduce((s, l) => s + f(l), 0n);
  const f = (n) => money.format(n, 2);
  return {
    lines: out.map((l) => ({ category: l.category, rate: l.rate, net: f(l.net), vat: f(l.vat), reverse_vat: f(l.self), gross: f(l.net + l.vat), recoverable: l.recoverable })),
    net: f(sum((l) => l.net)), vat: f(sum((l) => l.vat)), total: f(sum((l) => l.net + l.vat)),
    reverse_vat: f(sum((l) => l.self)),
    recoverable_vat: f(sum((l) => (l.recoverable ? l.vat + l.self : 0n))),
    unrecoverable_vat: f(sum((l) => (l.recoverable ? 0n : l.vat + l.self)))
  };
}
const validTrn = (t) => /^\d{15}$/.test(String(t || ''));

module.exports = { calculate, validTrn, CATEGORIES, LABELS };
