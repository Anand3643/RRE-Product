/** The company address on invoices, bills and quotations (core/addressFormat.js).   node test_address_format.js */
const { addressLines, addressHtml, addressText } = require('./core/addressFormat');
let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d}`); failed++; } };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

assert(eq(addressLines({ address: '12 Main Road\n2nd Floor', state: 'Kerala', pin_code: '682001' }), ['12 Main Road', '2nd Floor', 'Kerala - 682001']), 'each typed line stays on its own line, then State - PIN');
assert(eq(addressLines({ address: '  No. 12 ,  Anna Salai,Teynampet ' }), ['No. 12, Anna Salai, Teynampet']), 'spaces and commas are tidied');
const long = addressLines({ address: 'Plot 45, Industrial Estate, Phase 2, Ambattur, Chennai, Tamil Nadu 600058' });
assert(long.length >= 2 && long.every((l) => l.length <= 50), 'a long one-line address is broken at its commas', JSON.stringify(long));
assert(eq(addressLines({ address: 'Shop 1, Beach Road, Goa', state: 'Goa', pin_code: '403001' }), ['Shop 1, Beach Road, Goa', '403001']), 'a state already in the address is not repeated');
assert(eq(addressLines({ address: 'Deira', state: 'Dubai' }, { country: 'United Arab Emirates' }), ['Deira', 'Dubai', 'United Arab Emirates']), 'the country goes last');
assert(eq(addressLines({}), []) && addressHtml({}) === '', 'no address gives nothing, not "undefined"');
assert(addressHtml({ address: 'A <b>&</b>' }) === 'A &lt;b&gt;&amp;&lt;/b&gt;', 'text is escaped');
assert(addressHtml({ address: 'L1\nL2' }) === 'L1<br>L2', 'lines are joined with line breaks in HTML');
assert(addressText({ address: 'L1\nL2', state: 'X', pin_code: '600001' }) === 'L1, L2, X - 600001', 'one-line version for narrow headers');
console.log(`\n=== ${passed} passed, ${failed} failed ===`); process.exit(failed ? 1 : 0);
