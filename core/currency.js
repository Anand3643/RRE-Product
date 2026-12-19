/**
 * Multi-currency (stage 1): the company's additional currencies and their exchange rates.
 * The books stay in the base currency; nothing here reads or changes vouchers, ledgers or reports.
 * Rates are history: a new rate is added with its effective date, old rows are never changed or removed.
 */
const { all, get, run } = require('./db');
const countries = require('./countries');
const money = require('./money');

const bad = (m, status = 422) => Object.assign(new Error(m), { status });
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d);
const need = (code) => { const c = countries.currency(String(code || '').toUpperCase()); if (!c) throw bad(`Unknown currency code: ${code}`); return c; };
const info = () => get('SELECT formal_currency_name, multi_currency, country_code FROM company_info ORDER BY id LIMIT 1');
async function base() { const i = await info(); return countries.currency(i && i.formal_currency_name) || countries.currency('INR'); }

async function settings() {
  const i = await info();
  const rows = await all('SELECT code FROM company_currencies ORDER BY code');
  return { enabled: !!(i && i.multi_currency), country_code: (i && i.country_code) || null, can_change_base: await untouched(), base: await base(), currencies: rows.map((r) => countries.currency(r.code)).filter(Boolean) };
}
async function setEnabled(on) { await run('UPDATE company_info SET multi_currency = ?', [on ? 1 : 0]); return settings(); }
// Country and base currency may only be set while nothing has been entered: existing figures are never re-labelled into another currency.
async function untouched() {
  const n = async (sql) => (await get(sql)).n;
  return !(await n('SELECT COUNT(*) AS n FROM vouchers')) && !(await n('SELECT COUNT(*) AS n FROM ledgers WHERE opening_balance <> 0')) && !(await n('SELECT COUNT(*) AS n FROM exchange_rates'));
}
async function setBase(code) {
  const c = need(code);
  if (c.code !== (await base()).code) {
    if (!(await untouched())) throw bad('The base currency cannot be changed once vouchers, opening balances or exchange rates exist.', 409);
    await run('UPDATE company_info SET formal_currency_name = ?, currency_symbol = ?', [c.code, c.symbol]);
    await run('DELETE FROM company_currencies WHERE code = ?', [c.code]);
  }
  return settings();
}
/** Country of the company that is open: records it and takes its currency as the base currency. */
async function setCountry(code) {
  const k = countries.country(String(code || '').toUpperCase());
  if (!k) throw bad(`Unknown country code: ${code}`);
  await setBase(k.currency.code);
  await run('UPDATE company_info SET country_code = ?', [k.code]);
  return k;
}

async function addCurrency(code) {
  const c = need(code);
  if (c.code === (await base()).code) throw bad(`${c.code} is already the company's base currency.`);
  await run('INSERT OR IGNORE INTO company_currencies (code) VALUES (?)', [c.code]);
  return settings();
}
async function foreign(code) {
  const c = need(code);
  if (!(await get('SELECT code FROM company_currencies WHERE code = ?', [c.code]))) throw bad(`Add ${c.code} to the company's currencies first.`);
  return c;
}

/** rate = how many units of the base currency one unit of the foreign currency is worth. */
async function addRate({ currency, rate, date }, user) {
  const c = await foreign(currency);
  const scaled = money.parse(rate, money.RATE_DP, 'exchange rate');
  if (scaled <= 0n) throw bad('The exchange rate must be greater than zero.');
  if (!isDate(date)) throw bad('The effective date must be YYYY-MM-DD.');
  await run("INSERT INTO exchange_rates (currency, rate, effective_date, source, created_by) VALUES (?, ?, ?, 'manual', ?)", [c.code, String(rate).trim(), date, user ? user.username : null]);
  return rateOn(c.code, date);
}
const history = async (code) => all('SELECT currency, rate, effective_date, source, created_by, created_at FROM exchange_rates WHERE currency = ? ORDER BY effective_date DESC, id DESC', [(await foreign(code)).code]);
async function rateOn(code, date) {
  const c = await foreign(code);
  if (!isDate(date)) throw bad('The date must be YYYY-MM-DD.');
  const r = await get('SELECT currency, rate, effective_date FROM exchange_rates WHERE currency = ? AND effective_date <= ? ORDER BY effective_date DESC, id DESC LIMIT 1', [c.code, date]);
  if (!r) throw bad(`No ${c.code} exchange rate on or before ${date}.`, 404);
  return r;
}
/** A preview: uses the agreed rate when given, otherwise the rate in force on the date. */
async function convert({ currency, amount, date, rate }) {
  const c = await foreign(currency), b = await base();
  const used = rate ? String(rate).trim() : (await rateOn(c.code, date)).rate;
  return { currency: c.code, amount: String(amount), rate: used, base_currency: b.code, base_amount: money.convert(amount, used, c.decimals, b.decimals) };
}

module.exports = { setBase, setCountry, settings, setEnabled, addCurrency, addRate, history, rateOn, convert };
