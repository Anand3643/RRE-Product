process.env.RRE_ENFORCE_AUTH = '1';
/** Country-driven company setup (core/countryProfile.js): currency, tax system, registration, validation, and what is saved per company.   node test_country_profile.js */
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_cprofile_'));
process.env.RRE_DATA_ROOT = root; delete process.env.RRE_DATA_DIR; process.env.RRE_DEMO_DATA = '1';
const cp = require('./core/countryProfile');
let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + String(d).slice(0, 300) + ')' : ''}`); failed++; } };
const throws = (f) => { try { f(); return ''; } catch (e) { return e.message; } };
const base = { company_name: 'Test Co', business_type: 'Partnership', address_line1: '12 Main Road', address_line2: 'Anna Nagar', city: 'Chennai' };

console.log('\n--- What each country sets up ---');
const IN = cp.profile('IN'), AE = cp.profile('AE'), KW = cp.profile('KW'), US = cp.profile('US'), GB = cp.profile('GB');
assert(IN.currency.code === 'INR' && IN.currency.symbol === '₹' && IN.tax.system === 'GST' && IN.tax.components.map((c) => c.code).join() === 'CGST,SGST,IGST' && IN.tax.supported, 'India: INR ₹, GST with CGST, SGST and IGST');
assert(IN.states.length === 36 && IN.states.some((s) => s.name === 'Delhi') && IN.states.some((s) => s.name === 'Ladakh') && IN.states.some((s) => s.name === 'Lakshadweep'), 'India: all 28 states and 8 union territories are in the list');
assert(IN.postal.required && IN.postal.label === 'PIN code' && IN.tax.registration.field === 'gstin', 'India: PIN code is required and the registration is the GSTIN');
assert(AE.currency.code === 'AED' && AE.tax.system === 'VAT' && AE.tax.rates[0] === 5 && AE.tax.registration.label.startsWith('TRN') && AE.states.length === 7, 'UAE: AED, VAT at 5%, TRN, the seven emirates');
assert(KW.tax.system === 'NONE' && KW.tax.name === 'No applicable tax' && KW.tax.registration === null && KW.currency.code === 'KWD', 'Kuwait: "No applicable tax", no registration field');
assert(US.tax.supported === false && US.tax.name === 'Tax Configuration Pending' && /does not claim tax compliance/.test(US.tax.method) && GB.tax.status === 'pending', 'Countries whose tax is not implemented say "Tax Configuration Pending" and claim no compliance');
assert(IN.date_format === 'DD-MMM-YYYY' && US.date_format === 'MM/DD/YYYY' && /^\d{4}-\d{2}-\d{2}$/.test(IN.fy_start), 'date format follows the country; the financial year starts on the creation day');
assert(cp.profile('ZZ') === null, 'an unknown country is refused');

console.log('\n--- Checking what is typed ---');
const IN_OK = { ...base, state: 'Tamil Nadu', pin_code: '600040', country_code: 'IN', gstin: '33ABCDE1234F1Z5' };
const d = cp.normalize(IN_OK);
assert(d.state_code === '33' && d.tax_system === 'GST' && d.currency_code === 'INR' && d.gstin === '33ABCDE1234F1Z5' && d.address === '12 Main Road\nAnna Nagar', 'a complete Indian company is accepted and the state code is worked out');
for (const [k, msg] of [['company_name', /company name/i], ['business_type', /business type/i], ['address_line1', /Address Line 1/], ['city', /city/i], ['state', /state/i], ['pin_code', /PIN/]]) {
  assert(msg.test(throws(() => cp.normalize({ ...IN_OK, [k]: '' }))), `missing ${k} is refused`);
}
assert(/PIN/.test(throws(() => cp.normalize({ ...IN_OK, pin_code: '12345' }))) && /PIN/.test(throws(() => cp.normalize({ ...IN_OK, pin_code: '012345' }))), 'a PIN code must be 6 digits and not start with 0');
assert(/state code/.test(throws(() => cp.normalize({ ...IN_OK, state: 'Kerala' }))), 'a GSTIN of another state is refused');
assert(/GSTIN is not valid/.test(throws(() => cp.normalize({ ...IN_OK, gstin: '33ABCDE' }))), 'a malformed GSTIN is refused');
assert(/list/.test(throws(() => cp.normalize({ ...IN_OK, state: 'Atlantis' }))), 'a state that is not in the list is refused');
const ae = cp.normalize({ ...base, city: 'Dubai', state: 'Dubai', country_code: 'AE', tax_reg_no: '100123456700003' });
assert(ae.tax_system === 'VAT' && ae.tax_reg_no === '100123456700003' && ae.gstin === '' && ae.currency_code === 'AED' && ae.pin_code === '', 'UAE company: VAT, TRN kept in the TRN field, no GSTIN, PIN not needed');
assert(/TRN/.test(throws(() => cp.normalize({ ...base, state: 'Dubai', country_code: 'AE', tax_reg_no: '123' }))), 'a TRN must be 15 digits');
assert(/no tax registration/.test(throws(() => cp.normalize({ ...base, city: 'Doha', country_code: 'QA', tax_reg_no: '33ABCDE1234F1Z5' }))), 'a tax number is refused where there is no tax');
const us = cp.normalize({ ...base, city: 'Boston', state: 'Massachusetts', pin_code: '02108', country_code: 'US', tax_enabled: true });
assert(us.tax_system === 'PENDING' && us.currency_code === 'USD', 'an unsupported tax system is never switched on, and is recorded as pending (not as "no tax")');
assert(cp.normalize({ ...IN_OK, address_line2: '' }).address === '12 Main Road', 'Address Line 2 is optional');
assert(cp.normalize({ ...IN_OK, tax_enabled: false }).tax_system === 'NONE', 'the person can switch tax calculation off');
assert(cp.normalize({ ...IN_OK, currency_symbol: 'Rs.' }).currency_symbol === 'Rs.', 'the currency symbol can be changed before saving');

console.log('\n--- Saved per company, used by the books ---');
(async () => {
  const db = require('./core/db'); const { runMigrations } = require('./core/migrations'); const companies = require('./core/companies');
  await db.initDb(); await runMigrations();
  const mk = async (name, details, owner) => (await companies.create({ name, owner_username: owner, owner_password: 'Zq7-long-Pass-2026', ...details }, { username: 'admin' }));
  const a = await mk('India Test Co', { ...IN_OK, company_name: 'India Test Co' }, 'in.owner');
  const b = await mk('Dubai Test LLC', { ...base, city: 'Dubai', state: 'Dubai', country_code: 'AE', tax_reg_no: '100123456700003', company_name: 'Dubai Test LLC' }, 'ae.owner');
  const c = await mk('Doha Test WLL', { ...base, city: 'Doha', country_code: 'QA', company_name: 'Doha Test WLL' }, 'qa.owner');
  const info = (n) => db.withCompany(n, () => db.get('SELECT * FROM company_info LIMIT 1'));
  const gl = (n) => db.withCompany(n, () => db.get("SELECT COUNT(*) c FROM ledgers WHERE name LIKE 'Input %GST%' OR name LIKE 'Output %GST%'"));
  const ia = await info(a.number), ib = await info(b.number), ic = await info(c.number);
  assert(ia.tax_system === 'GST' && ia.currency_symbol === '₹' && ia.state_code === '33' && ia.city === 'Chennai' && ia.business_type === 'Partnership' && ia.pin_code === '600040' && ia.date_format === 'DD-MMM-YYYY', 'the Indian company keeps GST, ₹, state code, city, business type, PIN and date format', JSON.stringify(ia));
  assert(ib.tax_system === 'VAT' && ib.formal_currency_name === 'AED' && ib.tax_reg_no === '100123456700003' && ib.country_code === 'AE' && !ib.gstin, 'the Dubai company keeps VAT, AED and its TRN', JSON.stringify(ib));
  assert(ic.tax_system === 'NONE' && ic.formal_currency_name === 'QAR' && !ic.gstin && !ic.tax_reg_no, 'the Doha company keeps "no tax" and QAR');
  const ga = await gl(a.number), gb = await gl(b.number), gc = await gl(c.number); assert(ga.c >= 6 && gb.c === 0 && gc.c === 0, 'GST ledgers exist only in the Indian company', JSON.stringify([ga, gb, gc]));
  assert(ia.name !== ib.name && ib.name !== ic.name, 'every company keeps its own details');
  console.log(`\n=== ${passed} passed, ${failed} failed ===`); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
