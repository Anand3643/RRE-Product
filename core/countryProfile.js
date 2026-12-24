'use strict';
/**
 * RRE Tally — what choosing a country sets up for a new company: currency, tax system, tax registration, rates and how tax is worked
 * out, financial year and date format. Used by every company-creation screen and by the server when it saves the company.
 *
 * Tax calculation is implemented for India (GST) and the United Arab Emirates (VAT) only. Countries with no business-transaction tax
 * show "No applicable tax". Every other country shows its tax name as NOT available here: the company is created without tax
 * calculation, so nothing unsupported is ever offered as if it worked.
 */
const countries = require('./countries');

// India: the 28 states and 8 union territories with their GST state codes.
const INDIA_STATES = [
  ['01', 'Jammu and Kashmir'], ['02', 'Himachal Pradesh'], ['03', 'Punjab'], ['04', 'Chandigarh'], ['05', 'Uttarakhand'], ['06', 'Haryana'],
  ['07', 'Delhi'], ['08', 'Rajasthan'], ['09', 'Uttar Pradesh'], ['10', 'Bihar'], ['11', 'Sikkim'], ['12', 'Arunachal Pradesh'],
  ['13', 'Nagaland'], ['14', 'Manipur'], ['15', 'Mizoram'], ['16', 'Tripura'], ['17', 'Meghalaya'], ['18', 'Assam'], ['19', 'West Bengal'],
  ['20', 'Jharkhand'], ['21', 'Odisha'], ['22', 'Chhattisgarh'], ['23', 'Madhya Pradesh'], ['24', 'Gujarat'],
  ['26', 'Dadra and Nagar Haveli and Daman and Diu'], ['27', 'Maharashtra'], ['29', 'Karnataka'], ['30', 'Goa'], ['31', 'Lakshadweep'],
  ['32', 'Kerala'], ['33', 'Tamil Nadu'], ['34', 'Puducherry'], ['35', 'Andaman and Nicobar Islands'], ['36', 'Telangana'],
  ['37', 'Andhra Pradesh'], ['38', 'Ladakh']
].map(([code, name]) => ({ code, name }));
const UAE_EMIRATES = ['Abu Dhabi', 'Dubai', 'Sharjah', 'Ajman', 'Umm Al Quwain', 'Ras Al Khaimah', 'Fujairah'];

// No general tax on business transactions (no VAT, GST or sales tax).
const NO_TAX = new Set(['KW', 'QA', 'HK', 'MO', 'BN', 'BM', 'KY', 'VG', 'TC']);
// Name of the tax where it exists but is not calculated here (information only).
const OTHER_TAX = { US: 'Sales tax', CA: 'GST/HST/PST', AU: 'GST', NZ: 'GST', SG: 'GST', MY: 'SST', GB: 'VAT', SA: 'VAT', OM: 'VAT', BH: 'VAT', EG: 'VAT', ZA: 'VAT', JP: 'Consumption tax' };
const DATE_FORMATS = ['DD-MMM-YYYY', 'DD-MM-YYYY', 'DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD'];
const DATE_FORMAT = { IN: 'DD-MMM-YYYY', US: 'MM/DD/YYYY', PH: 'MM/DD/YYYY', JP: 'YYYY-MM-DD', CN: 'YYYY-MM-DD', KR: 'YYYY-MM-DD', TW: 'YYYY-MM-DD', CA: 'YYYY-MM-DD', SE: 'YYYY-MM-DD' };
const BUSINESS_TYPES = ['Sole proprietorship', 'Partnership', 'Limited liability partnership (LLP)', 'Private limited company', 'Public limited company', 'One person company (OPC)', 'Trust / society / NGO', 'Other'];

const TAX = {
  IN: {
    system: 'GST', name: 'Goods and Services Tax (GST)', supported: true,
    components: [
      { code: 'CGST', name: 'Central GST', when: 'Sale within your own state (half of the rate)' },
      { code: 'SGST', name: 'State GST (UTGST in union territories)', when: 'Sale within your own state (the other half)' },
      { code: 'IGST', name: 'Integrated GST', when: 'Sale to another state or an export (the full rate)' }
    ],
    rates: [0, 0.25, 3, 5, 18, 40], rates_note: 'Main slabs 5% and 18%; 0% for exempt goods; 40% for specified goods; 0.25% and 3% for specific items. Older slabs (12%, 28%) stay available for past entries.',
    method: 'Tax = taxable value × rate. Within your state it is split equally into CGST + SGST; to another state it is IGST. Input GST on purchases is set off against output GST.',
    registration: { field: 'gstin', label: 'GSTIN', required: false, pattern: '^\\d{2}[A-Z]{5}\\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$', example: '33ABCDE1234F1Z5', help: '15 characters. The first two digits must be your state code.' },
    pan: true
  },
  AE: {
    system: 'VAT', name: 'Value Added Tax (VAT)', supported: true,
    components: [
      { code: 'VAT', name: 'VAT at the standard rate', when: 'Most supplies (5%)' },
      { code: 'ZERO', name: 'Zero-rated', when: 'Exports and specified supplies (0%, still reported)' },
      { code: 'EXEMPT', name: 'Exempt', when: 'Specified supplies with no VAT' }
    ],
    rates: [5, 0], rates_note: 'Standard rate 5%. Zero-rated 0%. Exempt supplies carry no VAT.',
    method: 'VAT = taxable value × 5%, by line; prices can be entered inclusive or exclusive of VAT. Input VAT on purchases is recovered against output VAT in the VAT return.',
    registration: { field: 'tax_reg_no', label: 'TRN (Tax Registration Number)', required: false, pattern: '^\\d{15}$', example: '100123456700003', help: '15 digits, issued by the Federal Tax Authority.' }
  }
};

// A new company's period starts on the day it is created (the person can change it); fy_month tells the country's usual first month.
const today = (now = new Date()) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

function profile(code) {
  const k = countries.country(String(code || '').toUpperCase());
  if (!k) return null;
  let tax = TAX[k.code];
  if (!tax && NO_TAX.has(k.code)) tax = { system: 'NONE', name: 'No applicable tax', supported: true, components: [], rates: [], method: 'No tax is added to sales or purchases.', registration: null };
  if (!tax) {
    const nm = OTHER_TAX[k.code] || k.tax_regime || 'Local tax';
    tax = { system: 'UNSUPPORTED', name: nm, supported: false, components: [], rates: [], registration: null,
      method: `${nm} for ${k.name} is not calculated in RRE Tally yet. The company is created without tax calculation; tax features (GST, VAT) stay off.` };
  }
  return {
    code: k.code, name: k.name,
    currency: k.currency,
    tax,
    states: k.code === 'IN' ? INDIA_STATES : k.code === 'AE' ? UAE_EMIRATES.map((n) => ({ code: '', name: n })) : null,
    state_label: k.code === 'IN' ? 'State / union territory' : k.code === 'AE' ? 'Emirate' : 'State / province / region',
    postal: k.code === 'IN' ? { label: 'PIN code', pattern: '^[1-9]\\d{5}$', help: '6 digits', required: true } : k.code === 'AE' ? { label: 'P.O. Box', pattern: '^\\d{1,7}$', help: 'Optional', required: false } : { label: 'Postal code', pattern: '^[A-Za-z0-9][A-Za-z0-9 -]{1,9}$', help: '', required: false },
    fy_month: k.fy_month, fy_start: today(),
    date_format: DATE_FORMAT[k.code] || 'DD/MM/YYYY'
  };
}

/**
 * Checks and tidies the details typed on a company-creation screen. Throws a 422 error naming the first missing or wrong field.
 * Returns what is stored in company_info.
 */
function normalize(b = {}, { required = true } = {}) {
  const bad = (m) => Object.assign(new Error(m), { status: 422, code: 'COMPANY_DETAILS' });
  const t = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
  const p = profile(b.country_code || 'IN');
  if (!p) throw bad('Choose a country from the list.');
  const name = t(b.company_name != null ? b.company_name : b.name, 80);
  const l1 = t(b.address_line1, 100), l2 = t(b.address_line2, 100), city = t(b.city, 60), pin = t(b.pin_code, 12).toUpperCase();
  let state = t(b.state, 60), stateCode = '';
  if (required) {
    if (name.length < 2) throw bad('Enter the company name.');
    if (!t(b.business_type, 60)) throw bad('Choose the business type.');
    if (l1.length < 3) throw bad('Enter Address Line 1.');
    if (l2.length < 3) throw bad('Enter Address Line 2.');
    if (city.length < 2) throw bad('Enter the city.');
    if (!state) throw bad(`Choose the ${p.state_label.toLowerCase()}.`);
    if (p.postal.required && !pin) throw bad(`Enter the ${p.postal.label}.`);
  }
  if (p.code === 'IN' && state) {
    const s = INDIA_STATES.find((x) => x.name.toLowerCase() === state.toLowerCase() || x.code === state);
    if (!s) throw bad('Choose the state from the list.');
    state = s.name; stateCode = s.code;
  }
  if (p.code === 'AE' && state && !UAE_EMIRATES.some((e) => e.toLowerCase() === state.toLowerCase())) throw bad('Choose the emirate from the list.');
  if (pin && !new RegExp(p.postal.pattern).test(pin)) throw bad(`${p.postal.label} is not valid${p.postal.help ? ' (' + p.postal.help + ')' : ''}.`);
  // tax registration: only for the supported systems, checked against that country's format
  const reg = t(b.tax_reg_no || b.gstin, 20).toUpperCase().replace(/\s/g, '');
  let gstin = '', taxRegNo = '';
  if (reg) {
    if (!p.tax.registration) throw bad(`${p.name} has no tax registration in RRE Tally. Leave it empty.`);
    if (!new RegExp(p.tax.registration.pattern).test(reg)) throw bad(`${p.tax.registration.label} is not valid (${p.tax.registration.help}).`);
    if (p.code === 'IN' && stateCode && reg.slice(0, 2) !== stateCode) throw bad(`The GSTIN starts with ${reg.slice(0, 2)}, but ${state} has state code ${stateCode}.`);
    if (p.tax.registration.field === 'gstin') gstin = reg; else taxRegNo = reg;
  }
  // currency: the country's, the symbol may be changed
  const symbol = t(b.currency_symbol, 6) || p.currency.symbol;
  const fy = t(b.financial_year_from, 10) || p.fy_start;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fy) || Number.isNaN(Date.parse(fy))) throw bad('The financial year start must be a date.');
  const dateFormat = DATE_FORMATS.includes(b.date_format) ? b.date_format : p.date_format;
  // tax switched off by the person, or not available for the country
  const taxSystem = !p.tax.supported ? 'NONE' : b.tax_enabled === false || b.tax_enabled === 'false' || b.tax_enabled === '0' ? 'NONE' : p.tax.system;
  return {
    name, business_type: t(b.business_type, 60), address: [l1, l2].filter(Boolean).join('\n'), city, state, state_code: stateCode, pin_code: pin,
    country_code: p.code, currency_code: p.currency.code, currency_symbol: symbol, gstin, pan: t(b.pan, 10).toUpperCase(), tax_reg_no: taxRegNo,
    tax_system: taxSystem, financial_year_from: fy, date_format: dateFormat
  };
}

/** Writes normalized details into the company_info of the company in the current database context. */
async function save(d, db) {
  await db.run(`UPDATE company_info SET name = ?, formal_name = ?, business_type = ?, address = ?, city = ?, state = ?, state_code = COALESCE(NULLIF(?, ''), state_code), pin_code = ?,
    country_code = ?, formal_currency_name = ?, currency_symbol = ?, gstin = ?, pan = COALESCE(NULLIF(?, ''), pan), tax_reg_no = ?, tax_system = ?, financial_year_from = ?, books_beginning_from = ?, date_format = ?
    WHERE id = (SELECT MIN(id) FROM company_info)`,
  [d.name, d.name, d.business_type, d.address, d.city, d.state, d.state_code, d.pin_code, d.country_code, d.currency_code, d.currency_symbol, d.gstin || null, d.pan, d.tax_reg_no || null, d.tax_system, d.financial_year_from, d.financial_year_from, d.date_format]);
  // the books follow the country: this company's state on the ledgers; outside India there are no GST ledgers (unused ones are removed)
  await db.run('UPDATE ledgers SET state = ?, state_code = ?', [d.state, d.state_code || '']);
  if (d.country_code !== 'IN' || d.tax_system === 'NONE') {
    try { await db.run("DELETE FROM ledgers WHERE (name LIKE 'Input %GST%' OR name LIKE 'Output %GST%') AND id NOT IN (SELECT ledger_id FROM ledger_entries)"); } catch (e) { /* a ledger that is in use stays */ }
  }
}

const list = () => countries.list().map((k) => ({ code: k.code, name: k.name }));

module.exports = { profile, normalize, save, list, INDIA_STATES, UAE_EMIRATES, BUSINESS_TYPES, DATE_FORMATS };
