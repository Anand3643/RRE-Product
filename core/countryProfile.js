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
const cc = require('./countryConfig');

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

const DATE_FORMATS = cc.DATE_FORMATS;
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
  if (!tax) {
    const c = cc.taxOn(k.code), reg = c.status === 'none' ? null : cc.registrationFor(k.code);
    if (c.status === 'none') tax = { system: 'NONE', status: 'none', name: 'No applicable tax', supported: true, components: [], rates: [], registration: null, method: 'No tax is added to sales or purchases.', note: c.note || '', source: c.source || 'built-in' };
    else tax = {
      system: 'PENDING', status: 'pending', supported: false, name: 'Tax Configuration Pending', regime: c.name || c.regime || 'Local tax', components: [], rates: [], registration: reg,
      reference_rates: cc.ratesOn(k.code), as_of: c.as_of || '', jurisdictions: !!c.jurisdictions, note: c.note || '', source: c.source || 'built-in',
      method: `Tax Configuration Pending for ${k.name}${c.name ? ' (' + c.name + ')' : ''}. RRE Tally does not calculate this tax yet and does not claim tax compliance for this country. The company is created with tax calculation off; accounting, currency, ledgers and reports work normally.`
    };
  }
  tax = { status: tax.status || 'implemented', ...tax };
  const st = cc.statesFor(k.code), post = cc.postalFor(k.code);
  return {
    code: k.code, name: k.name,
    currency: k.currency,
    tax,
    state_required: !!(k.code === 'IN' || k.code === 'AE' || cc.statesFor(k.code)),
    states: k.code === 'IN' ? INDIA_STATES : k.code === 'AE' ? UAE_EMIRATES.map((n) => ({ code: '', name: n })) : st ? st.names.map((n) => ({ code: '', name: n })) : null,
    state_label: k.code === 'IN' ? 'State / union territory' : k.code === 'AE' ? 'Emirate' : st ? st.label : 'State / province / region',
    postal: post,
    number_format: cc.numberFormat(k.code),
    fy_month: k.fy_month, fy_start: today(),
    date_format: cc.DATE_FMT[k.code] || 'DD/MM/YYYY'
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
  const building = t(b.building_no, 40), street = t(b.street, 80), area = t(b.area, 80), regOffice = String(b.registered_office == null ? '' : b.registered_office).replace(/[ \t]+/g, ' ').trim().slice(0, 250);
  const email = t(b.business_email, 120).toLowerCase(), phone = t(b.business_phone, 30), website = t(b.website, 120), regNo = t(b.business_reg_no, 30);
  let state = t(b.state, 60), stateCode = '';
  if (required) {
    if (name.length < 2) throw bad('Enter the company name.');
    if (!t(b.business_type, 60)) throw bad('Choose the business type.');
    if (l1.length < 3) throw bad('Enter Address Line 1.');
    if (city.length < 2) throw bad('Enter the city.');
    if (!state && p.states) throw bad(`Choose the ${p.state_label.toLowerCase()}.`);
    if (p.postal.required && !pin) throw bad(`Enter the ${p.postal.label}.`);
  }
  if (p.code === 'IN' && state) {
    const s = INDIA_STATES.find((x) => x.name.toLowerCase() === state.toLowerCase() || x.code === state);
    if (!s) throw bad('Choose the state from the list.');
    state = s.name; stateCode = s.code;
  }
  if (p.code !== 'IN' && p.states && state) { const hit = p.states.find((x) => x.name.toLowerCase() === state.toLowerCase()); if (!hit) throw bad(`Choose the ${p.state_label.toLowerCase()} from the list.`); state = hit.name; }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw bad('Enter a valid business e-mail address.');
  if (phone && !/^\+?[0-9][0-9 ()-]{5,18}[0-9]$/.test(phone)) throw bad('Enter a valid contact number (digits, optionally with + and a country code).');
  if (website && !/^(https?:\/\/)?[^\s./]+(\.[^\s./]+)+(\/\S*)?$/i.test(website)) throw bad('Enter a valid website address, or leave it empty.');
  if (regNo && !/^[A-Za-z0-9 ./-]{3,30}$/.test(regNo)) throw bad('The business registration number may contain letters, digits, spaces and - . / only.');
  if (pin && !new RegExp(p.postal.pattern).test(pin)) throw bad(`${p.postal.label} is not valid${p.postal.help ? ' (' + p.postal.help + ')' : ''}.`);
  // tax registration: only for the supported systems, checked against that country's format
  const reg = t(b.tax_reg_no || b.gstin, 20).toUpperCase().replace(/\s/g, '');
  let gstin = '', taxRegNo = '';
  if (reg) {
    if (!p.tax.registration) throw bad(`${p.name} has no tax registration (no applicable tax). Leave it empty.`);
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
  const taxSystem = p.tax.status === 'pending' ? 'PENDING' : p.tax.status === 'none' ? 'NONE' : b.tax_enabled === false || b.tax_enabled === 'false' || b.tax_enabled === '0' ? 'NONE' : p.tax.system;
  return {
    name, business_type: t(b.business_type, 60), address: [l1, l2, [building, street].filter(Boolean).join(' '), area].filter(Boolean).join('\n'),
    business_email: email, business_phone: phone, website, business_reg_no: regNo, building_no: building, street, area, registered_office: regOffice, city, state, state_code: stateCode, pin_code: pin,
    country_code: p.code, currency_code: p.currency.code, currency_symbol: symbol, gstin, pan: t(b.pan, 10).toUpperCase(), tax_reg_no: taxRegNo,
    tax_system: taxSystem, financial_year_from: fy, date_format: dateFormat
  };
}

/** Writes normalized details into the company_info of the company in the current database context. */
async function save(d, db) {
  await db.run(`UPDATE company_info SET name = ?, formal_name = ?, business_type = ?, address = ?, city = ?, state = ?, state_code = COALESCE(NULLIF(?, ''), state_code), pin_code = ?,
    country_code = ?, formal_currency_name = ?, currency_symbol = ?, gstin = ?, pan = COALESCE(NULLIF(?, ''), pan), tax_reg_no = ?, tax_system = ?, financial_year_from = ?, books_beginning_from = ?, date_format = ?,
    business_email = ?, business_phone = ?, website = ?, business_reg_no = ?, building_no = ?, street = ?, area = ?, registered_office = ?
    WHERE id = (SELECT MIN(id) FROM company_info)`,
  [d.name, d.name, d.business_type, d.address, d.city, d.state, d.state_code, d.pin_code, d.country_code, d.currency_code, d.currency_symbol, d.gstin || null, d.pan, d.tax_reg_no || null, d.tax_system, d.financial_year_from, d.financial_year_from, d.date_format,
    d.business_email || null, d.business_phone || null, d.website || null, d.business_reg_no || null, d.building_no || null, d.street || null, d.area || null, d.registered_office || null]);
  // the books follow the country: this company's state on the ledgers; outside India there are no GST ledgers (unused ones are removed)
  await db.run('UPDATE ledgers SET state = ?, state_code = ?', [d.state, d.state_code || '']);
  if (d.country_code !== 'IN' || d.tax_system === 'NONE') {
    try { await db.run("DELETE FROM ledgers WHERE (name LIKE 'Input %GST%' OR name LIKE 'Output %GST%') AND id NOT IN (SELECT ledger_id FROM ledger_entries)"); } catch (e) { /* a ledger that is in use stays */ }
  }
}

const list = () => countries.list().map((k) => ({ code: k.code, name: k.name }));

module.exports = { profile, normalize, save, list, INDIA_STATES, UAE_EMIRATES, BUSINESS_TYPES, DATE_FORMATS };
