process.env.RRE_ENFORCE_AUTH = '1';
delete process.env.RRE_LEGACY_TOKENS;
/**
 * Global country support: the central country / tax configuration (core/countryConfig.js + core/countryProfile.js).
 * Every country gets a complete configuration; unverified tax is "Tax Configuration Pending", never silently "no tax"; rates are versioned by
 * effective date; the platform administrator can add versions; companies in different countries keep their own settings and their books balance.
 *   node test_country_config.js
 */
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_cconfig_'));
process.env.RRE_DATA_ROOT = root; delete process.env.RRE_DATA_DIR; process.env.RRE_DEMO_DATA = '1';
for (const k of ['RRE_PLATFORM_ADMIN_USER', 'RRE_PLATFORM_ADMIN_PASSWORD']) delete process.env[k];

const { startServer } = require('./server');
const db = require('./core/db'); const { runMigrations } = require('./core/migrations');
const reg = require('./core/platformRegistry'), cc = require('./core/countryConfig'), cp = require('./core/countryProfile'), countries = require('./core/countries');
const companies = require('./core/companies'), { postVoucher } = require('./core/voucherService'), engine = require('./core/accountingEngine');
let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + String(d).slice(0, 300) + ')' : ''}`); failed++; } };

async function main() {
  await db.initDb(); await runMigrations();
  const all = countries.list();
  console.log(`\n--- Every country (${all.length}) has a complete configuration ---`);
  const must = ['IN', 'AE', 'SA', 'GB', 'US', 'CA', 'AU', 'SG', 'DE', 'FR', 'JP', 'MY', 'ZA', 'CN', 'BR', 'RU', 'NG', 'EG', 'KW', 'QA', 'PS', 'VA', 'KE', 'NZ', 'CH'];
  assert(all.length >= 193 && must.every((c) => all.some((k) => k.code === c)), 'the list covers all 193 United Nations members and more', all.length + ' missing: ' + must.filter((c) => !all.some((k) => k.code === c)).join());
  const NONE_OK = new Set(['KW', 'QA', 'HK', 'MO', 'BN', 'BM', 'KY', 'VG', 'TC']);
  const bad = [];
  for (const k of all) {
    const p = cp.profile(k.code);
    const probs = [];
    if (!p) { bad.push(k.code + ': no profile'); continue; }
    if (!/^[A-Z]{3}$/.test(p.currency.code) || !p.currency.symbol || !p.currency.name) probs.push('currency');
    if (!['implemented', 'none', 'pending'].includes(p.tax.status)) probs.push('tax status ' + p.tax.status);
    if (p.tax.status === 'none' && !NONE_OK.has(k.code)) probs.push('"no tax" without an explicit entry');
    if (['IN', 'AE'].includes(k.code) !== (p.tax.status === 'implemented')) probs.push('implemented only for IN and AE');
    if (p.tax.status === 'pending' && p.tax.name !== 'Tax Configuration Pending') probs.push('pending label');
    if (p.tax.status === 'pending' && p.tax.registration === null) probs.push('no registration field');
    if (!p.postal || !p.postal.pattern || !new RegExp(p.postal.pattern)) probs.push('postal');
    if (!p.number_format || !p.number_format.example || !p.date_format || !cc.DATE_FORMATS.includes(p.date_format)) probs.push('formats');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(p.fy_start)) probs.push('financial year');
    try {
      const st = p.states && p.states[0] ? p.states[0].name : 'Region';
      const d = cp.normalize({ company_name: 'T Co', business_type: 'Partnership', address_line1: '1 Main Street', address_line2: 'Centre', city: 'City', state: p.state_required ? st : '', pin_code: p.postal.required ? (k.code === 'IN' ? '600001' : k.code === 'US' ? '10001' : k.code === 'CA' ? 'K1A 0B1' : k.code === 'GB' ? 'SW1A 1AA' : k.code === 'AU' ? '2000' : k.code === 'SG' ? '123456' : '12345') : '', country_code: k.code });
      if (d.country_code !== k.code || d.currency_code !== p.currency.code) probs.push('saved values');
      if (['pending', 'none'].includes(p.tax.status) && !['PENDING', 'NONE'].includes(d.tax_system)) probs.push('tax system saved');
      if (p.tax.status === 'pending' && d.tax_system !== 'PENDING') probs.push('pending saved as something else');
    } catch (e) { probs.push('normalize: ' + e.message); }
    if (probs.length) bad.push(k.code + ': ' + probs.join(', '));
  }
  assert(!bad.length, `all ${all.length} countries: currency, tax status, registration, address, formats, financial year, saving`, bad.slice(0, 8).join(' | '));
  const counts = { implemented: 0, none: 0, pending: 0 }; for (const k of all) counts[cp.profile(k.code).tax.status]++;
  console.log(`      implemented ${counts.implemented}, no applicable tax ${counts.none}, Tax Configuration Pending ${counts.pending}`);
  const noneHere = [...NONE_OK].filter((c) => all.some((k) => k.code === c)).length;
  assert(counts.implemented === 2 && counts.none === noneHere && counts.pending === all.length - 2 - noneHere, 'only India and the UAE are calculated; the rest are explicit "no tax" or pending');

  console.log('\n--- The countries named in the requirement ---');
  const want = { IN: ['INR', 'GST', 'implemented'], AE: ['AED', 'VAT', 'implemented'], SA: ['SAR', 'VAT', 'pending'], GB: ['GBP', 'VAT', 'pending'], US: ['USD', 'Sales tax', 'pending'], CA: ['CAD', 'GST/HST/PST/QST', 'pending'], AU: ['AUD', 'GST', 'pending'], SG: ['SGD', 'GST', 'pending'], DE: ['EUR', 'VAT', 'pending'], FR: ['EUR', 'VAT', 'pending'], JP: ['JPY', 'Consumption tax', 'pending'], MY: ['MYR', 'SST', 'pending'], ZA: ['ZAR', 'VAT', 'pending'], KW: ['KWD', '', 'none'] };
  for (const [code, [cur, regime, status]] of Object.entries(want)) {
    const p = cp.profile(code), t = cc.taxOn(code);
    assert(p.currency.code === cur && p.tax.status === status && (status === 'none' || (t.regime || '') === regime), `${code}: ${cur}, ${regime || 'no tax'}, ${status}`, JSON.stringify({ cur: p.currency.code, st: p.tax.status, rg: t.regime }));
  }
  assert(cp.profile('SA').tax.note.includes('ZATCA'), 'Saudi Arabia: the ZATCA requirement is named and marked as not implemented');
  assert(cp.profile('US').tax.jurisdictions === true && cp.profile('US').states.length === 51 && cp.profile('CA').states.length === 13 && cp.profile('AU').states.length === 8, 'multi-jurisdiction countries: US (50 states and DC), Canada (13), Australia (8) have state lists');
  assert(cp.profile('IN').number_format.example === '12,34,567.89' && cp.profile('DE').number_format.example === '1.234.567,89' && cp.profile('FR').number_format.example === '1 234 567,89' && cp.profile('CH').number_format.example === "1'234'567.89", 'number formats follow the country (lakh grouping, German, French, Swiss)');
  assert(cp.profile('GB').postal.required && !new RegExp(cp.profile('GB').postal.pattern).test('12345') && new RegExp(cp.profile('GB').postal.pattern).test('SW1A 1AA') && new RegExp(cp.profile('US').postal.pattern).test('02108-1234'), 'postal codes are checked in the country\'s own format');

  console.log('\n--- Missing configuration is never read as "no tax" ---');
  assert(cc.taxOn('XX').status === 'pending' && cc.taxOn('FI').status === 'pending' && cc.taxOn('OM').status === 'pending', 'unknown and unconfigured countries are pending');
  assert(cc.taxOn('KW').status === 'none' && cc.taxOn('KW').note.length > 10, 'only countries listed explicitly are "No applicable tax", with a note to confirm locally');

  console.log('\n--- Rates are versioned by effective date ---');
  const rate = (code, date, cat) => (cc.ratesOn(code, date).find((r) => r.category === cat) || {}).rate;
  assert(rate('SA', '2019-06-01', 'standard') === 5 && rate('SA', '2026-01-01', 'standard') === 15, 'Saudi Arabia: 5% before 1 July 2020, 15% after');
  assert(rate('SG', '2023-06-01', 'standard') === 8 && rate('SG', '2024-06-01', 'standard') === 9 && rate('SG', '2020-01-01', 'standard') === 7, 'Singapore: 7%, 8% (2023), 9% (2024)');
  assert(rate('ZA', '2017-01-01', 'standard') === 14 && rate('ZA', '2019-01-01', 'standard') === 15, 'South Africa: 14% then 15% from April 2018');
  assert(rate('JP', '2018-01-01', 'standard') === 8 && rate('JP', '2020-01-01', 'standard') === 10, 'Japan: 8% then 10% from October 2019');

  console.log('\n--- The platform administrator updates rules without changing the program ---');
  await reg.createAdmin({ username: 'rre.root', password: 'Root#Platform-2026x' });
  const info = await startServer(11500 + Math.floor(Math.random() * 100), '127.0.0.1');
  const base = `http://${info.host}:${info.port}`;
  const req = (method, p, { token, body } = {}) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (e) { /* not JSON */ } resolve({ status: res.statusCode, json: j, raw: b }); }); });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  const pa = (await req('POST', '/api/platform-admin/login', { body: { username: 'rre.root', password: 'Root#Platform-2026x' } })).json.data.token;
  assert((await req('GET', '/api/platform-admin/country-config')).status === 401, 'without the administrator\'s sign-in the rules cannot be read or changed');
  assert((await req('PUT', '/api/platform-admin/country-config/GB', { body: { effective_from: '2027-01-01' } })).status === 401, 'nor updated');
  const list = (await req('GET', '/api/platform-admin/country-config', { token: pa })).json.data;
  assert(list.length === all.length && list.find((x) => x.code === 'GB').status === 'pending', 'the administrator sees every country with its status');
  const gbRates = (await req('GET', '/api/platform-admin/country-config/GB', { token: pa })).json.data.rates_today;
  assert(gbRates.find((r) => r.category === 'standard').rate === 20, 'United Kingdom today: standard 20%');
  const put = await req('PUT', '/api/platform-admin/country-config/GB', { token: pa, body: { effective_from: '2027-01-01', regime: 'VAT', rates: [{ category: 'standard', rate: 21, effective_from: '2027-01-01' }, { category: 'reduced', rate: 5, effective_from: '2011-01-04' }], change_note: 'test change' } });
  assert(put.status === 200, 'a new version is accepted', put.raw);
  assert(rate('GB', '2026-06-01', 'standard') === 20, 'documents dated before the change keep the old rate (20%)');
  assert(rate('GB', '2027-06-01', 'standard') === 21 && rate('GB', '2027-06-01', 'reduced') === 5, 'documents from the change date use the new rate (21%)');
  const hist = (await req('GET', '/api/platform-admin/country-config/GB', { token: pa })).json.data.versions;
  assert(hist.length === 1 && hist[0].created_by === 'rre.root' && hist[0].effective_from === '2027-01-01', 'the change is kept in the history with who made it and from when');
  assert((await req('PUT', '/api/platform-admin/country-config/IN', { token: pa, body: { effective_from: '2027-01-01', rates: [] } })).status === 409 && (await req('PUT', '/api/platform-admin/country-config/AE', { token: pa, body: { effective_from: '2027-01-01', rates: [] } })).status === 409, 'India GST and UAE VAT are not changed here');
  assert((await req('PUT', '/api/platform-admin/country-config/DE', { token: pa, body: { effective_from: '2027-01-01', status: 'implemented', rates: [] } })).json.data.config.status === 'pending', 'no administrator can mark a country "implemented": that needs program code');
  assert((await req('PUT', '/api/platform-admin/country-config/DE', { token: pa, body: { effective_from: '2027-01-01', rates: [{ category: 'standard', rate: 150 }] } })).status === 422 && (await req('PUT', '/api/platform-admin/country-config/DE', { token: pa, body: { effective_from: 'tomorrow', rates: [] } })).status === 422, 'impossible rates and dates are refused');
  assert((await req('PUT', '/api/platform-admin/country-config/NO', { token: pa, body: { effective_from: '2026-01-01', status: 'none', rates: [{ category: 'standard', rate: 5 }] } })).status === 422, '"No applicable tax" cannot carry rates');
  const afterRestart = (() => { cc.setVersions([]); return cc.ratesOn('GB', '2027-06-01').find((r) => r.category === 'standard').rate; })();
  assert(afterRestart === 20, '(sanity) without the stored versions the built-in rate applies');
  await cc.reload();
  assert(rate('GB', '2027-06-01', 'standard') === 21, 'the stored versions are read back from the registry on start');

  console.log('\n--- Companies in different countries keep their own settings, and their books work ---');
  const sample = ['IN', 'AE', 'SA', 'GB', 'US', 'CA', 'AU', 'SG', 'DE', 'FR', 'JP', 'MY', 'ZA', 'KW', 'FI', 'BR'];
  const made = {};
  for (const code of sample) {
    const p = cp.profile(code); const st = p.states && p.states[0] ? p.states[0].name : '';
    const pin = code === 'IN' ? '600001' : code === 'US' ? '10001' : code === 'CA' ? 'K1A 0B1' : code === 'GB' ? 'SW1A 1AA' : code === 'AU' ? '2000' : code === 'SG' ? '123456' : code === 'DE' || code === 'FR' ? '10115' : '';
    const body = { name: `Co ${code}`, owner_username: `own.${code.toLowerCase()}`, owner_password: 'Zq7-long-Pass-2026', country_code: code, company_name: `Co ${code}`, business_type: 'Partnership', address_line1: '1 Main Street', address_line2: 'Centre', city: 'Capital', state: p.state_required ? (code === 'IN' ? 'Tamil Nadu' : st) : '', pin_code: pin };
    made[code] = await companies.create(body, { username: 'admin' });
  }
  assert(Object.keys(made).length === sample.length, `${sample.length} companies in ${sample.length} countries were created`);
  const info1 = (n) => db.withCompany(n, () => db.get('SELECT * FROM company_info LIMIT 1'));
  let okAll = true; const details = [];
  for (const code of sample) {
    const i = await info1(made[code].number), p = cp.profile(code);
    const expectTax = p.tax.status === 'implemented' ? p.tax.system : p.tax.status === 'none' ? 'NONE' : 'PENDING';
    const good = i.country_code === code && i.formal_currency_name === p.currency.code && i.currency_symbol === p.currency.symbol && i.tax_system === expectTax && i.date_format === p.date_format && i.business_type === 'Partnership' && i.city === 'Capital';
    if (!good) { okAll = false; details.push(code + ':' + JSON.stringify({ c: i.country_code, cur: i.formal_currency_name, t: i.tax_system })); }
  }
  assert(okAll, 'each company saved its own country, currency, symbol, tax system, date format, business type and city', details.join(' | '));
  const names = new Set(); for (const code of sample) names.add((await info1(made[code].number)).name);
  assert(names.size === sample.length, 'no company\'s details leaked into another');
  // a posting, the profit and loss and the balance sheet in every company's own currency
  let booksOk = true; const bdetails = [];
  for (const code of sample) {
    await db.withCompany(made[code].number, async () => {
      const cash = await db.get("SELECT id FROM ledgers WHERE name = 'Cash'"), sales = await db.get("SELECT id FROM ledgers WHERE name = 'Sales Account'"), purch = await db.get("SELECT id FROM ledgers WHERE name = 'Purchase Account'");
      await postVoucher({ voucher_type: 'Journal', voucher_no: `J/${code}/1`, date: '2026-12-24', entries: [{ ledger_id: cash.id, debit_amount: 1000 }, { ledger_id: sales.id, credit_amount: 1000 }] });
      await postVoucher({ voucher_type: 'Journal', voucher_no: `J/${code}/2`, date: '2026-12-24', entries: [{ ledger_id: purch.id, debit_amount: 400 }, { ledger_id: cash.id, credit_amount: 400 }] });
      const pl = await engine.calculateProfitLoss(), bs = await engine.calculateBalanceSheet();
      const good = Math.abs(pl.trading.sales - 1000) < 0.01 && Math.abs(pl.trading.purchases - 400) < 0.01 && Math.abs(pl.indirect.net_profit - 600) < 0.01 && bs.difference < 0.01;
      if (!good) { booksOk = false; bdetails.push(code + ':' + JSON.stringify({ s: pl.trading.sales, p: pl.trading.purchases, np: pl.indirect.net_profit, d: bs.difference })); }
    });
  }
  assert(booksOk, 'in every one: vouchers post, the profit and loss shows sales 1000, purchases 400, profit 600, and the balance sheet balances', bdetails.join(' | '));
  const glCount = async (n) => (await db.withCompany(n, () => db.get("SELECT COUNT(*) c FROM ledgers WHERE name LIKE 'Input %GST%' OR name LIKE 'Output %GST%'"))).c;
  assert((await glCount(made.IN.number)) >= 6 && (await glCount(made.GB.number)) === 0 && (await glCount(made.SA.number)) === 0, 'India keeps its GST ledgers; no other country is given them');

  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
