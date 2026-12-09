process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * Items on a quotation: one and several lines, item master items and typed (service) lines, a new item created for the quotation,
 * edit / remove / reorder, the saved lines read back, totals, refused bad lines, the printed quotation, duplicate / revise, and a second
 * company that sees none of it. Runs on a DISPOSABLE data directory.   node test_quoteitems.js
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_qitems_test_'));
process.env.RRE_DATA_ROOT = tmp;
delete process.env.RRE_DATA_DIR;

const { startServer } = require('./server');
const { initDb, get, all, run } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const security = require('./core/security');

let passed = 0, failed = 0;
function assert(cond, name, detail = '') { if (cond) { console.log(`  ✅ [PASS] ${name}`); passed++; } else { console.error(`  ❌ [FAIL] ${name} ${detail ? '(' + String(detail).slice(0, 300) + ')' : ''}`); failed++; } }

async function main() {
  await initDb(); await runMigrations();
  const PW = 'Admin#Test-2026a';
  await run('UPDATE users SET password = ?, must_change_password = 0, password_changed_at = ? WHERE username = ?', [security.hashPassword(PW), new Date().toISOString(), 'admin']);
  const srv = await startServer(14500 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  let token = null;
  const req = (method, p, body) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const rq = http.request(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let json = null; try { json = JSON.parse(b); } catch (e) { /* html */ } resolve({ status: res.statusCode, json, raw: b }); });
    });
    rq.on('error', reject); if (data) rq.write(data); rq.end();
  });
  const login = async (u, p) => (await req('POST', '/api/auth/login', { username: u, password: p })).json.data.token;
  token = await login('admin', PW);

  const same = (a, b) => Math.abs(a - b) < 0.005;
  const co = await get('SELECT state_code FROM company_info LIMIT 1');
  const CUST = { customer_name: 'Quote Items Customer', place_of_supply_code: String(co.state_code || '33') };
  const quote = (items, extra = {}) => ({ ...CUST, date: '2026-08-10', items, ...extra });

  console.log('\n--- 1. The database ---');
  const cols = (await all('PRAGMA table_info(quotation_items)')).map((c) => c.name);
  assert(cols.includes('item_code'), 'quotation_items has the item_code column');

  console.log('\n--- 2. Item master: create, search data, company data ---');
  const cats = (await req('GET', '/api/inv/categories')).json.data, units = (await req('GET', '/api/inv/units')).json.data;
  assert(cats.length > 0 && units.length > 0, 'Categories and units exist to create an item with', `${cats.length}/${units.length}`);
  const made = await req('POST', '/api/inv/items', { name: 'Quote Test Valve', sku: 'QV-100', description: 'Brass valve', hsn_code: '8481', uom_id: units[0].id, category_id: cats[0].id, gst_rate: 12, standard_price: 250 });
  assert(made.status === 200 && made.json.data.sku === 'QV-100', 'A new item is saved in the item master with its code', made.raw.slice(0, 200));
  const list = (await req('GET', '/api/masters/stock-items')).json.data;
  const valve = list.find((s) => s.name === 'Quote Test Valve');
  assert(valve && valve.sku === 'QV-100' && valve.standard_price === 250 && valve.gst_rate === 12 && valve.uom_symbol === units[0].symbol, 'It is in the stock-item list used by quotations and vouchers (code, price, GST, unit)');
  assert((await req('POST', '/api/inv/items', { name: 'quote test valve', uom_id: units[0].id, category_id: cats[0].id })).status === 409, 'The same item name again is refused');
  assert((await req('POST', '/api/inv/items', { name: 'Other', sku: 'QV-100', uom_id: units[0].id, category_id: cats[0].id })).status === 409, 'The same item code again is refused');
  const auto = (await req('POST', '/api/inv/items', { name: 'Quote Auto Code Item', uom_id: units[0].id, category_id: cats[0].id })).json.data;
  assert(/^SKU-\d{5}$/.test(auto.sku), 'An item created without a code gets an automatic one', auto.sku);

  console.log('\n--- 3. One item, then several ---');
  const one = await req('POST', '/api/quotations', quote([{ stock_item_id: valve.id, item_name: valve.name, item_code: valve.sku, uom: valve.uom_symbol, hsn_code: '8481', quantity: 4, rate: 250, discount_pct: 10, gst_rate: 12 }]));
  const q1 = one.json && one.json.data;
  assert(one.status === 200 && q1.items.length === 1, 'A quotation with one item is saved', one.raw.slice(0, 200));
  const l = q1.items[0];
  assert(l.item_code === 'QV-100' && l.uom === valve.uom_symbol && l.quantity === 4 && l.rate === 250 && l.discount_pct === 10 && l.gst_rate === 12 && same(l.amount, 900), 'Code, unit, quantity, rate, discount, GST and line amount are stored', JSON.stringify(l));
  assert(same(q1.subtotal, 900) && same(q1.cgst + q1.sgst, 108) && q1.total === 1008, 'Subtotal 900 + GST 108 = total 1,008', JSON.stringify([q1.subtotal, q1.cgst, q1.sgst, q1.total]));

  const many = await req('POST', '/api/quotations', quote([
    { stock_item_id: valve.id, item_name: 'Quote Test Valve', quantity: 2, rate: 250, gst_rate: 12 },
    { item_name: 'Installation service', description: 'On site', item_code: 'SRV-1', uom: 'Job', hsn_code: '9987', quantity: 1, rate: 1000, discount_pct: 0, gst_rate: 18 },
    { stock_item_id: auto.id, item_name: auto.name, quantity: 3.5, rate: 100, discount_pct: 20, gst_rate: 5 }
  ], { discount_pct: 5, shipping_charges: 50 }));
  const q2 = many.json.data;
  assert(q2.items.length === 3 && q2.items.map((i) => i.sort_order).join() === '0,1,2' && q2.items[1].item_code === 'SRV-1' && q2.items[1].stock_item_id === null, 'Three lines (stock and typed service) are stored in order');
  assert(q2.items[0].item_code === 'QV-100' && q2.items[2].item_code === auto.sku, 'A line sent without a code takes the item\'s code from the item master');
  // 500 + 1000 + 280 = 1780; 5% off -> 1691; GST 60*.95 + 180*.95 + 14*.95 = 241.30 ... (computed by hand below)
  const taxable = 1780 * 0.95, tax = (500 * 0.12 + 1000 * 0.18 + 280 * 0.05) * 0.95;
  assert(same(q2.subtotal, 1780) && same(q2.taxable_amount, taxable) && same(q2.cgst + q2.sgst, tax) && q2.total === Math.round(taxable + tax + 50), 'Subtotal, discount, GST, shipping and rounded total are right', JSON.stringify([q2.subtotal, q2.taxable_amount, q2.cgst + q2.sgst, q2.total]));

  console.log('\n--- 4. Reopen, edit, reorder, remove ---');
  const back = (await req('GET', `/api/quotations/${q2.id}`)).json.data;
  assert(back.items.length === 3 && back.items[0].item_name === 'Quote Test Valve' && back.items[2].quantity === 3.5, 'The saved quotation reopens with every line');
  const edited = await req('PUT', `/api/quotations/${q2.id}`, quote([
    { ...back.items[2], quantity: 10 }, { ...back.items[0], rate: 300 }, { item_name: 'Freight', quantity: 1, rate: 75, gst_rate: 0 }
  ], { discount_pct: 0, shipping_charges: 0 }));
  const e = edited.json.data;
  assert(edited.status === 200 && e.items.map((i) => i.item_name).join() === `${auto.name},Quote Test Valve,Freight`, 'Edited: lines reordered, one removed, one added', edited.raw.slice(0, 200));
  assert(e.items[0].quantity === 10 && e.items[1].rate === 300 && e.items[1].item_code === 'QV-100' && e.items[2].gst_rate === 0, 'Changed quantity / rate stored, codes kept');
  assert(same(e.subtotal, 10 * 100 * 0.8 + 600 + 75) && e.total === Math.round(800 + 600 + 75 + 800 * 0.05 + 600 * 0.12), 'Totals follow the edit', JSON.stringify([e.subtotal, e.total]));
  assert((await all('SELECT id FROM quotation_items WHERE quotation_id = ?', [q2.id])).length === 3, 'No old lines are left behind');
  const dup = (await req('POST', `/api/quotations/${q2.id}/duplicate`)).json.data;
  assert(dup.items.length === 3 && dup.items[1].item_code === 'QV-100', 'Duplicate keeps every line and code');
  const rev = (await req('POST', `/api/quotations/${q2.id}/revise`)).json.data;
  assert(rev.items.length === 3 && rev.quote_no.endsWith('-R1'), 'Revise keeps every line');

  console.log('\n--- 5. Bad lines are refused, nothing is silently dropped ---');
  const before = (await get('SELECT COUNT(*) n FROM quotations')).n;
  const refuse = async (label, item, expect) => { const r = await req('POST', '/api/quotations', quote([{ item_name: 'Good', quantity: 1, rate: 10 }, item])); assert(r.status === 400 && (!expect || expect.test(r.json.error)), `Refused: ${label}`, `${r.status} ${r.raw.slice(0, 160)}`); };
  await refuse('zero quantity', { item_name: 'Bad', quantity: 0, rate: 10 }, /quantity/);
  await refuse('negative quantity', { item_name: 'Bad', quantity: -2, rate: 10 }, /quantity/);
  await refuse('missing quantity', { item_name: 'Bad', rate: 10 }, /quantity/);
  await refuse('negative rate', { item_name: 'Bad', quantity: 1, rate: -5 }, /rate/);
  await refuse('text rate', { item_name: 'Bad', quantity: 1, rate: 'abc' }, /rate/);
  await refuse('discount over 100', { item_name: 'Bad', quantity: 1, rate: 5, discount_pct: 150 }, /discount/);
  await refuse('negative discount', { item_name: 'Bad', quantity: 1, rate: 5, discount_pct: -1 }, /discount/);
  await refuse('GST over 100', { item_name: 'Bad', quantity: 1, rate: 5, gst_rate: 300 }, /GST/);
  await refuse('a rate with no item name', { quantity: 1, rate: 99 }, /name/);
  assert((await req('POST', '/api/quotations', quote([{ item_name: 'Good', quantity: 1, rate: 10 }, { quantity: 1, rate: 0 }]))).status === 200, 'An empty blank line is simply ignored');
  assert((await req('POST', '/api/quotations', quote([]))).status === 400, 'A quotation with no line is refused');
  const badEdit = await req('PUT', `/api/quotations/${q2.id}`, quote([{ item_name: 'Bad', quantity: 0, rate: 1 }]));
  assert(badEdit.status === 400 && (await all('SELECT id FROM quotation_items WHERE quotation_id = ?', [q2.id])).length === 3, 'A refused edit changes nothing');
  assert((await get('SELECT COUNT(*) n FROM quotations')).n === before + 1, 'Refused quotations were not saved');

  console.log('\n--- 6. Printing ---');
  const doc = await req('GET', `/api/documents/quotation/${q1.id}`);
  assert(doc.status === 200 && /QV-100/.test(doc.raw) && /Quote Test Valve/.test(doc.raw) && /HSN\/SAC: 8481/.test(doc.raw), 'The printed quotation shows the item, its code and HSN', doc.raw.length);
  assert(/>4<|>4\.00</.test(doc.raw) && /250\.00/.test(doc.raw) && /12%/.test(doc.raw) && /108\.00/.test(doc.raw) && /1,008\.00/.test(doc.raw), 'It shows the quantity, rate, GST %, GST amount and the total');
  const doc2 = (await req('GET', `/api/documents/quotation/${e.id}`)).raw;
  assert(['Freight', auto.name, 'Quote Test Valve', auto.sku].every((t) => doc2.includes(t)), 'A multi-line quotation prints every line');
  const pdf = await req('GET', `/api/documents/quotation/${q1.id}/pdf`);
  assert(pdf.status === 200, 'The PDF view opens', String(pdf.status));

  console.log('\n--- 7. Deleting ---');
  assert((await req('DELETE', `/api/quotations/${dup.id}`)).json.success && (await all('SELECT id FROM quotation_items WHERE quotation_id = ?', [dup.id])).length === 0, 'Deleting a quotation removes its lines');
  assert((await req('GET', `/api/quotations/${dup.id}`)).status === 404, 'It is gone');

  console.log('\n--- 8. Another company ---');
  const mk = await req('POST', '/api/companies', { name: 'Quote Items Two', owner_username: 'owner2', owner_password: 'Secret#12345', owner_full_name: 'Second Owner', financial_year_from: '2026-04-01', state: 'Karnataka', state_code: '29' });
  assert(mk.status === 200, 'A second company is created', mk.raw.slice(0, 150));
  await req('POST', '/api/companies/switch', { number: mk.json.data.number });
  token = await login('owner2', 'Secret#12345');
  assert((await req('GET', '/api/masters/stock-items')).json.data.every((s) => s.name !== 'Quote Test Valve') && (await req('GET', '/api/quotations')).json.data.length === 0, 'The second company has none of the first company\'s items or quotations');
  const cats2 = (await req('GET', '/api/inv/categories')).json.data, units2 = (await req('GET', '/api/inv/units')).json.data;
  const own = await req('POST', '/api/inv/items', { name: 'Quote Test Valve', sku: 'QV-100', uom_id: units2[0].id, category_id: cats2[0].id });
  assert(own.status === 200, 'It can create an item of the same name and code (separate books)', own.raw.slice(0, 150));
  await req('POST', '/api/companies/switch', { number: '100000' });
  token = await login('admin', PW);
  assert((await req('GET', `/api/quotations/${q1.id}`)).json.data.items[0].item_code === 'QV-100', 'The first company\'s quotation is unchanged');

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
