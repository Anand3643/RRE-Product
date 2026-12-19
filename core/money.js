/** Exact decimal money arithmetic (BigInt): no floating point in currency conversion. Values travel as decimal strings. */
const RATE_DP = 10;
const bad = (m) => Object.assign(new Error(m), { status: 422 });

/** "123.45" -> BigInt scaled by 10^dp. More decimals than dp are refused, never silently dropped. */
function parse(value, dp, what = 'amount') {
  const m = /^(-)?(\d{1,15})(?:\.(\d+))?$/.exec(String(value).trim());
  if (!m) throw bad(`Not a valid ${what}: ${value}`);
  const frac = (m[3] || '').replace(/0+$/, '');
  if (frac.length > dp) throw bad(`The ${what} ${value} has more than ${dp} decimal places.`);
  const n = BigInt(m[2] + frac.padEnd(dp, '0'));
  return m[1] ? -n : n;
}
function format(n, dp) {
  const neg = n < 0n, s = String(neg ? -n : n).padStart(dp + 1, '0');
  return (neg ? '-' : '') + (dp ? `${s.slice(0, -dp)}.${s.slice(-dp)}` : s);
}
/** Divide rounding half away from zero. */
const divRound = (n, d) => { const q = (n < 0n ? -n : n), r = (q + d / 2n) / d; return n < 0n ? -r : r; };

/** amount (foreign) x rate (base per 1 foreign unit), rounded to the base currency's precision. */
function convert(amount, rate, fromDp, toDp) {
  const r = parse(rate, RATE_DP, 'exchange rate');
  if (r <= 0n) throw bad('The exchange rate must be greater than zero.');
  return format(divRound(parse(amount, fromDp) * r * 10n ** BigInt(toDp), 10n ** BigInt(fromDp + RATE_DP)), toDp);
}

/** Exchange difference on an open foreign balance: its value at the new rate minus the value it is carried at. Positive = the base value rose. */
function difference(foreignAmount, carriedBase, newRate, foreignDp, baseDp) {
  return format(parse(convert(foreignAmount, newRate, foreignDp, baseDp), baseDp) - parse(carriedBase, baseDp), baseDp);
}

module.exports = { RATE_DP, parse, format, convert, difference };
