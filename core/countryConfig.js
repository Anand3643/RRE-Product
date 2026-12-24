'use strict';
/**
 * RRE Tally — the central country configuration: for every country, the tax system on file, its registration field, address format,
 * number and date formats. One place, not scattered through the screens.
 *
 * HONESTY RULES (these protect the people who use the books):
 *  - Tax CALCULATION is built for India (GST) and the United Arab Emirates (VAT) only. For every other country the status is
 *    "pending": the screen says "Tax Configuration Pending", tax calculation stays off, and nothing claims compliance.
 *  - A country is "none" (No applicable tax) only when this file says so explicitly. A country with no entry is "pending",
 *    never "none": missing configuration is never read as "no tax".
 *  - Rates listed for pending countries are REFERENCE data (verified:false) with their effective dates; they are shown as "on file" and
 *    are not used to calculate anything until an administrator marks the rule verified and the calculation exists.
 *  - Rules are versioned by effective date. The platform administrator can add a new version (see platformRegistry country_tax_versions);
 *    the version in force on a date is what applies on that date, so history is never rewritten.
 */
const countries = require('./countries');

// ---------------------------------------------------------------------------------------------------- tax on file
// status: 'implemented' (calculation exists) | 'none' (no general tax on business transactions) | 'pending' (anything else)
const REF = (...rows) => rows.map(([category, rate, from, note]) => ({ category, rate, effective_from: from, note: note || '' }));
const TAX_DB = {
  IN: { status: 'implemented', regime: 'GST', name: 'Goods and Services Tax (GST)' },
  AE: { status: 'implemented', regime: 'VAT', name: 'Value Added Tax (VAT)' },
  SA: { status: 'pending', regime: 'VAT', name: 'Value Added Tax (VAT)', as_of: '2026', rates: REF(['standard', 5, '2018-01-01'], ['standard', 15, '2020-07-01', 'raised from 5%'], ['zero-rated', 0, '2018-01-01', 'exports, specified supplies']),
    note: 'ZATCA e-invoicing (phased FATOORAH requirements) is not implemented.', reg: { label: 'VAT registration number', pattern: '^3\\d{13}3$', example: '300000000000003', help: '15 digits, starting and ending with 3.' } },
  GB: { status: 'pending', regime: 'VAT', name: 'Value Added Tax (VAT)', as_of: '2026', rates: REF(['standard', 20, '2011-01-04'], ['reduced', 5, '2011-01-04'], ['zero-rated', 0, '2011-01-04']),
    note: 'Making Tax Digital filing is not implemented.', reg: { label: 'VAT registration number', pattern: '^(GB)?(\\d{9}|\\d{12})$', example: 'GB123456789', help: 'GB followed by 9 digits.' } },
  US: { status: 'pending', regime: 'Sales tax', name: 'Sales and use tax (state, county and city)', as_of: '2026', jurisdictions: true, rates: [],
    note: 'There is no federal sales tax. The rate depends on the state, county and city and must be configured per jurisdiction.', reg: { label: 'EIN / sales-tax permit number', pattern: '^[A-Za-z0-9 -]{5,20}$', example: '12-3456789', help: '' } },
  CA: { status: 'pending', regime: 'GST/HST/PST/QST', name: 'GST, HST, PST and QST (federal and provincial)', as_of: '2026', jurisdictions: true, rates: REF(['GST (federal)', 5, '2008-01-01']),
    note: 'HST, PST and QST rates differ by province and are not loaded.', reg: { label: 'Business number (GST/HST)', pattern: '^\\d{9}(RT\\d{4})?$', example: '123456789RT0001', help: '9 digits, optionally followed by RT and 4 digits.' } },
  AU: { status: 'pending', regime: 'GST', name: 'Goods and Services Tax (GST)', as_of: '2026', rates: REF(['standard', 10, '2000-07-01'], ['GST-free', 0, '2000-07-01']),
    note: 'Business Activity Statement (BAS) reporting is not implemented.', reg: { label: 'ABN', pattern: '^\\d{11}$', example: '51824753556', help: '11 digits.' } },
  SG: { status: 'pending', regime: 'GST', name: 'Goods and Services Tax (GST)', as_of: '2026', rates: REF(['standard', 7, '2007-07-01'], ['standard', 8, '2023-01-01'], ['standard', 9, '2024-01-01'], ['zero-rated', 0, '1994-04-01', 'exports and international services']),
    note: 'InvoiceNow / GST F5 filing is not implemented.', reg: { label: 'GST registration number', pattern: '^[A-Za-z0-9-]{8,12}$', example: 'M12345678X', help: '' } },
  DE: { status: 'pending', regime: 'VAT', name: 'Umsatzsteuer (VAT)', as_of: '2026', rates: REF(['standard', 19, '2007-01-01'], ['reduced', 7, '1983-07-01']),
    note: 'E-invoicing rules and the VAT return are not implemented.', reg: { label: 'VAT ID (USt-IdNr.)', pattern: '^DE\\d{9}$', example: 'DE123456789', help: 'DE followed by 9 digits.' } },
  FR: { status: 'pending', regime: 'VAT', name: 'Taxe sur la valeur ajoutée (TVA)', as_of: '2026', rates: REF(['standard', 20, '2014-01-01'], ['intermediate', 10, '2014-01-01'], ['reduced', 5.5, '2014-01-01'], ['super-reduced', 2.1, '1986-01-01']),
    note: 'E-invoicing and the TVA return are not implemented.', reg: { label: 'VAT number (n° TVA)', pattern: '^FR[0-9A-Z]{2}\\d{9}$', example: 'FR12345678901', help: 'FR, two characters and the 9-digit SIREN.' } },
  JP: { status: 'pending', regime: 'Consumption tax', name: 'Consumption tax', as_of: '2026', rates: REF(['standard', 8, '2014-04-01'], ['standard', 10, '2019-10-01'], ['reduced', 8, '2019-10-01', 'food and newspapers']),
    note: 'The qualified invoice system is not implemented.', reg: { label: 'Invoice registration number', pattern: '^T\\d{13}$', example: 'T1234567890123', help: 'T followed by 13 digits.' } },
  MY: { status: 'pending', regime: 'SST', name: 'Sales tax and service tax (SST)', as_of: '2026', rates: REF(['sales tax', 10, '2018-09-01'], ['sales tax (reduced)', 5, '2018-09-01'], ['service tax', 6, '2018-09-01'], ['service tax', 8, '2024-03-01']),
    note: 'Which goods and services are taxable varies and is not loaded.', reg: { label: 'SST registration number', pattern: '^[A-Za-z0-9-]{8,20}$', example: 'W10-1234-12345678', help: '' } },
  ZA: { status: 'pending', regime: 'VAT', name: 'Value-Added Tax (VAT)', as_of: '2026', rates: REF(['standard', 14, '1993-01-01'], ['standard', 15, '2018-04-01'], ['zero-rated', 0, '1991-09-30']),
    note: 'SARS e-filing is not implemented.', reg: { label: 'VAT registration number', pattern: '^4\\d{9}$', example: '4123456789', help: '10 digits, starting with 4.' } },
  NZ: { status: 'pending', regime: 'GST', name: 'Goods and Services Tax (GST)', as_of: '2026', rates: REF(['standard', 15, '2010-10-01'], ['zero-rated', 0, '1986-10-01']), reg: { label: 'GST number', pattern: '^\\d{8,9}$', example: '123456789', help: '8 or 9 digits.' } },
  IT: { status: 'pending', regime: 'VAT', name: 'Imposta sul valore aggiunto (IVA)', as_of: '2026', rates: REF(['standard', 22, '2013-10-01']), reg: { label: 'Partita IVA', pattern: '^(IT)?\\d{11}$', example: 'IT12345678901', help: '11 digits.' } },
  ES: { status: 'pending', regime: 'VAT', name: 'Impuesto sobre el Valor Añadido (IVA)', as_of: '2026', rates: REF(['standard', 21, '2012-09-01']), reg: { label: 'NIF-IVA', pattern: '^(ES)?[A-Z0-9]\\d{7}[A-Z0-9]$', example: 'ESA12345678', help: '' } },
  NL: { status: 'pending', regime: 'VAT', name: 'Omzetbelasting (BTW)', as_of: '2026', rates: REF(['standard', 21, '2012-10-01'], ['reduced', 9, '2019-01-01']), reg: { label: 'BTW-nummer', pattern: '^(NL)?\\d{9}B\\d{2}$', example: 'NL123456789B01', help: '' } },
  // No general tax on business transactions. A short, explicit list: anything not here is "pending", not "none".
  KW: { status: 'none', regime: '', name: 'No applicable tax', as_of: '2026', note: 'No VAT, GST or sales tax is in force. Confirm with a local adviser before relying on this.' },
  QA: { status: 'none', regime: '', name: 'No applicable tax', as_of: '2026', note: 'No VAT, GST or sales tax is in force (excise only). Confirm with a local adviser.' },
  HK: { status: 'none', regime: '', name: 'No applicable tax', as_of: '2026', note: 'No VAT, GST or sales tax. Profits tax is outside transaction accounting.' },
  MO: { status: 'none', regime: '', name: 'No applicable tax', as_of: '2026', note: 'No VAT, GST or sales tax.' },
  BN: { status: 'none', regime: '', name: 'No applicable tax', as_of: '2026', note: 'No VAT, GST or sales tax.' },
  BM: { status: 'none', regime: '', name: 'No applicable tax', as_of: '2026', note: 'No VAT, GST or sales tax (payroll and customs taxes only).' },
  KY: { status: 'none', regime: '', name: 'No applicable tax', as_of: '2026', note: 'No VAT, GST or sales tax.' },
  VG: { status: 'none', regime: '', name: 'No applicable tax', as_of: '2026', note: 'No VAT, GST or sales tax.' },
  TC: { status: 'none', regime: '', name: 'No applicable tax', as_of: '2026', note: 'No VAT, GST or sales tax (a hotel and restaurant tax exists).' }
};
// Countries known to have some transaction tax whose rules are not loaded: the name is shown, the status is pending.
const TAX_NAME = { OM: 'VAT', BH: 'VAT', EG: 'VAT', TR: 'VAT (KDV)', KR: 'VAT', PK: 'Sales tax', BD: 'VAT', LK: 'VAT', NP: 'VAT', ID: 'VAT (PPN)', TH: 'VAT', PH: 'VAT', VN: 'VAT', CN: 'VAT', BR: 'ICMS / ISS / PIS / COFINS', MX: 'IVA', AR: 'IVA', CL: 'IVA', CO: 'IVA', RU: 'VAT (NDS)', CH: 'VAT (MWST/TVA)', AT: 'VAT (USt)', BE: 'VAT (BTW/TVA)', SE: 'VAT (moms)', DK: 'VAT (moms)', NO: 'VAT (MVA)', FI: 'VAT (ALV)', PL: 'VAT (PTU)', IE: 'VAT', PT: 'VAT (IVA)', GR: 'VAT (FPA)', KE: 'VAT', NG: 'VAT', GH: 'VAT' };

// A registration field for countries that have none on file: free text, never invented validation.
const GENERIC_REG = { label: 'Tax registration number (VAT / TIN / other)', pattern: '^[A-Za-z0-9 ./-]{3,30}$', example: '', help: 'Letters, digits, spaces and - . /' };

// ---------------------------------------------------------------------------------------------------- addresses
const POSTAL = {
  US: ['ZIP code', '^\\d{5}(-\\d{4})?$', true, '5 digits (ZIP+4 allowed)'], CA: ['Postal code', '^[A-Za-z]\\d[A-Za-z] ?\\d[A-Za-z]\\d$', true, 'e.g. K1A 0B1'],
  GB: ['Postcode', '^[A-Za-z]{1,2}\\d[A-Za-z\\d]? ?\\d[A-Za-z]{2}$', true, 'e.g. SW1A 1AA'], AU: ['Postcode', '^\\d{4}$', true, '4 digits'], SG: ['Postal code', '^\\d{6}$', true, '6 digits'],
  DE: ['Postleitzahl (PLZ)', '^\\d{5}$', true, '5 digits'], FR: ['Code postal', '^\\d{5}$', true, '5 digits'], IT: ['CAP', '^\\d{5}$', false, '5 digits'], ES: ['Código postal', '^\\d{5}$', false, '5 digits'],
  NL: ['Postcode', '^\\d{4} ?[A-Za-z]{2}$', false, 'e.g. 1011 AB'], JP: ['Postal code', '^\\d{3}-?\\d{4}$', false, 'e.g. 100-0001'], SA: ['Postal code', '^\\d{5}(-\\d{4})?$', false, '5 digits'],
  MY: ['Postcode', '^\\d{5}$', false, '5 digits'], ZA: ['Postal code', '^\\d{4}$', false, '4 digits'], NZ: ['Postcode', '^\\d{4}$', false, '4 digits'], CH: ['Postleitzahl', '^\\d{4}$', false, '4 digits'],
  AT: ['Postleitzahl', '^\\d{4}$', false, '4 digits'], BE: ['Postal code', '^\\d{4}$', false, '4 digits'], DK: ['Postnummer', '^\\d{4}$', false, '4 digits'], NO: ['Postnummer', '^\\d{4}$', false, '4 digits'],
  SE: ['Postnummer', '^\\d{3} ?\\d{2}$', false, '5 digits'], BR: ['CEP', '^\\d{5}-?\\d{3}$', false, '8 digits'], CN: ['Postal code', '^\\d{6}$', false, '6 digits'], RU: ['Postal code', '^\\d{6}$', false, '6 digits'],
  PK: ['Postal code', '^\\d{5}$', false, '5 digits'], BD: ['Postal code', '^\\d{4}$', false, '4 digits'], LK: ['Postal code', '^\\d{5}$', false, '5 digits'], NP: ['Postal code', '^\\d{5}$', false, '5 digits'],
  MX: ['Código postal', '^\\d{5}$', false, '5 digits'], KR: ['Postal code', '^\\d{5}$', false, '5 digits'], ID: ['Postal code', '^\\d{5}$', false, '5 digits'], TH: ['Postal code', '^\\d{5}$', false, '5 digits'],
  PL: ['Kod pocztowy', '^\\d{2}-?\\d{3}$', false, 'e.g. 00-950'], PT: ['Código postal', '^\\d{4}-?\\d{3}$', false, 'e.g. 1000-001'], IE: ['Eircode', '^[A-Za-z0-9]{3} ?[A-Za-z0-9]{4}$', false, 'e.g. D02 AF30'], AE: ['P.O. Box', '^\\d{1,7}$', false, 'Optional']
};
POSTAL.IN = ['PIN code', '^[1-9]\\d{5}$', true, '6 digits'];
const GENERIC_POSTAL = ['Postal code', '^[A-Za-z0-9][A-Za-z0-9 -]{1,9}$', false, 'Optional'];

const STATES = {
  US: { label: 'State', names: ['Alabama', 'Alaska', 'Arizona', 'Arkansas', 'California', 'Colorado', 'Connecticut', 'Delaware', 'District of Columbia', 'Florida', 'Georgia', 'Hawaii', 'Idaho', 'Illinois', 'Indiana', 'Iowa', 'Kansas', 'Kentucky', 'Louisiana', 'Maine', 'Maryland', 'Massachusetts', 'Michigan', 'Minnesota', 'Mississippi', 'Missouri', 'Montana', 'Nebraska', 'Nevada', 'New Hampshire', 'New Jersey', 'New Mexico', 'New York', 'North Carolina', 'North Dakota', 'Ohio', 'Oklahoma', 'Oregon', 'Pennsylvania', 'Rhode Island', 'South Carolina', 'South Dakota', 'Tennessee', 'Texas', 'Utah', 'Vermont', 'Virginia', 'Washington', 'West Virginia', 'Wisconsin', 'Wyoming'] },
  CA: { label: 'Province / territory', names: ['Alberta', 'British Columbia', 'Manitoba', 'New Brunswick', 'Newfoundland and Labrador', 'Northwest Territories', 'Nova Scotia', 'Nunavut', 'Ontario', 'Prince Edward Island', 'Quebec', 'Saskatchewan', 'Yukon'] },
  AU: { label: 'State / territory', names: ['Australian Capital Territory', 'New South Wales', 'Northern Territory', 'Queensland', 'South Australia', 'Tasmania', 'Victoria', 'Western Australia'] },
  MY: { label: 'State / federal territory', names: ['Johor', 'Kedah', 'Kelantan', 'Kuala Lumpur', 'Labuan', 'Melaka', 'Negeri Sembilan', 'Pahang', 'Penang', 'Perak', 'Perlis', 'Putrajaya', 'Sabah', 'Sarawak', 'Selangor', 'Terengganu'] },
  DE: { label: 'State (Bundesland)', names: ['Baden-Württemberg', 'Bavaria', 'Berlin', 'Brandenburg', 'Bremen', 'Hamburg', 'Hesse', 'Lower Saxony', 'Mecklenburg-Vorpommern', 'North Rhine-Westphalia', 'Rhineland-Palatinate', 'Saarland', 'Saxony', 'Saxony-Anhalt', 'Schleswig-Holstein', 'Thuringia'] }
};

// ---------------------------------------------------------------------------------------------------- number and date formats
const INDIAN_GROUPING = new Set(['IN', 'PK', 'BD', 'NP', 'LK']);
const COMMA_DEC = new Set(['DE', 'ES', 'IT', 'NL', 'BR', 'AR', 'CL', 'CO', 'ID', 'TR', 'GR', 'DK', 'VN', 'RO', 'PT', 'SI', 'HR', 'RS']);
const SPACE_THOUSAND = new Set(['FR', 'RU', 'PL', 'CZ', 'SK', 'SE', 'NO', 'FI', 'UA', 'BG', 'HU', 'LT', 'LV', 'EE', 'BY']);
const APOSTROPHE = new Set(['CH', 'LI']);
const DATE_FMT = { IN: 'DD-MMM-YYYY', US: 'MM/DD/YYYY', PH: 'MM/DD/YYYY', JP: 'YYYY-MM-DD', CN: 'YYYY-MM-DD', KR: 'YYYY-MM-DD', TW: 'YYYY-MM-DD', CA: 'YYYY-MM-DD', SE: 'YYYY-MM-DD', HU: 'YYYY-MM-DD', LT: 'YYYY-MM-DD',
  DE: 'DD.MM.YYYY', RU: 'DD.MM.YYYY', PL: 'DD.MM.YYYY', CH: 'DD.MM.YYYY', AT: 'DD.MM.YYYY', CZ: 'DD.MM.YYYY', FI: 'DD.MM.YYYY', NO: 'DD.MM.YYYY', TR: 'DD.MM.YYYY', UA: 'DD.MM.YYYY', RO: 'DD.MM.YYYY', DK: 'DD.MM.YYYY' };
const DATE_FORMATS = ['DD-MMM-YYYY', 'DD-MM-YYYY', 'DD/MM/YYYY', 'DD.MM.YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD'];

function numberFormat(code) {
  const grouping = INDIAN_GROUPING.has(code) ? 'indian' : 'standard';
  let decimal = '.', thousand = ',';
  if (COMMA_DEC.has(code)) { decimal = ','; thousand = '.'; } else if (SPACE_THOUSAND.has(code)) { decimal = ','; thousand = ' '; } else if (APOSTROPHE.has(code)) { decimal = '.'; thousand = '\''; }
  return { decimal, thousand, grouping, example: formatNumber(1234567.89, { decimal, thousand, grouping }) };
}
function formatNumber(n, f, decimals = 2) {
  const neg = n < 0, [i, d] = Math.abs(n).toFixed(decimals).split('.');
  let head;
  if (f.grouping === 'indian' && i.length > 3) { const last3 = i.slice(-3), rest = i.slice(0, -3); head = rest.replace(/\B(?=(\d{2})+(?!\d))/g, f.thousand) + f.thousand + last3; }
  else head = i.replace(/\B(?=(\d{3})+(?!\d))/g, f.thousand);
  return (neg ? '-' : '') + head + (decimals ? f.decimal + d : '');
}

// ---------------------------------------------------------------------------------------------------- versions set by the platform administrator
// code -> [{ effective_from, config }] sorted ascending. Loaded from the platform registry (see reload()); empty when there is none.
let versions = new Map();
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function setVersions(rows) {
  const m = new Map();
  for (const r of rows || []) { let cfg = {}; try { cfg = typeof r.config === 'string' ? JSON.parse(r.config) : r.config || {}; } catch (e) { continue; } if (!m.has(r.country_code)) m.set(r.country_code, []); m.get(r.country_code).push({ effective_from: r.effective_from, config: cfg, id: r.id }); }
  for (const l of m.values()) l.sort((a, b) => a.effective_from.localeCompare(b.effective_from) || (a.id || 0) - (b.id || 0));
  versions = m;
}
async function reload() { try { setVersions(await require('./platformRegistry').listCountryTaxVersions()); } catch (e) { /* no platform registry: built-in configuration only */ } }
const versionOn = (code, date) => { const l = versions.get(code) || []; let v = null; for (const x of l) if (x.effective_from <= date) v = x; return v; };

/** The tax configuration of a country on a date: built-in entry, overridden by the platform administrator's version in force. */
function taxOn(code, date = today()) {
  const base = TAX_DB[code] || null;
  const v = versionOn(code, date);
  const cfg = { ...(base || { status: 'pending', regime: TAX_NAME[code] || '', name: TAX_NAME[code] || 'Local tax', rates: [] }) };
  if (TAX_NAME[code] && !base) cfg.name = TAX_NAME[code];
  if (v) Object.assign(cfg, v.config, { effective_from: v.effective_from, source: 'administrator' });
  // the calculation exists only for these two, whatever any version says; "none" can only be said explicitly
  if (!['IN', 'AE'].includes(code) && cfg.status === 'implemented') cfg.status = 'pending';
  if (!['implemented', 'none', 'pending'].includes(cfg.status)) cfg.status = 'pending';
  if (cfg.status === 'implemented' && !['IN', 'AE'].includes(code)) cfg.status = 'pending';
  return cfg;
}
/** The reference rates in force on a date: for each category the latest rate whose effective date has come. */
function ratesOn(code, date = today()) {
  const cfg = taxOn(code, date), out = new Map();
  for (const r of (cfg.rates || []).slice().sort((a, b) => a.effective_from.localeCompare(b.effective_from))) if (r.effective_from <= date) out.set(r.category, r);
  return [...out.values()];
}
const registrationFor = (code) => { const c = TAX_DB[code]; return (c && c.reg) || GENERIC_REG; };
const postalFor = (code) => { const [label, pattern, required, help] = POSTAL[code] || GENERIC_POSTAL; return { label, pattern, required, help }; };
const statesFor = (code) => STATES[code] || null;

module.exports = { TAX_DB, taxOn, ratesOn, registrationFor, postalFor, statesFor, numberFormat, formatNumber, DATE_FMT, DATE_FORMATS, reload, setVersions, GENERIC_REG, GENERIC_POSTAL, today };
