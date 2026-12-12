/** Universal search on a large company (20,000 ledgers, 60,000 vouchers): every search type must answer quickly. node test_universalsearch_perf.js */
const fs = require('fs'), os = require('os'), path = require('path');
process.env.RRE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_usperf_'));
const { initDb, run, get } = require('./core/db');
const { runMigrations } = require('./core/migrations');
let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d}`); failed++; } };
(async () => {
  await initDb(); await runMigrations();
  const u = require('./core/universalSearch');
  const debt = await get("SELECT id FROM account_groups WHERE name = 'Sundry Debtors'");
  await run('BEGIN');
  for (let i = 0; i < 20000; i++) await run('INSERT INTO ledgers (name, group_id, phone, gstin) VALUES (?, ?, ?, ?)', [`Customer ${i} Enterprises ${i % 97}`, debt.id, `98${String(i).padStart(8, '0')}`, `33AAAAA${String(i).padStart(4, '0')}A1Z5`]);
  const l1 = (await get('SELECT MIN(id) a, MAX(id) b FROM ledgers')); 
  for (let i = 0; i < 60000; i++) await run('INSERT INTO vouchers (voucher_type, voucher_no, date, total_amount, party_ledger_id, narration, reference_no) VALUES (?, ?, ?, ?, ?, ?, ?)', ['Sales', `BIG/${i}`, `2026-0${1 + (i % 9)}-1${i % 9}`, 100 + i, l1.a + (i % 20000), `bulk narration ${i}`, `REF-${i}`]);
  await run('COMMIT');
  const owner = { role: 'Owner' };
  const time = async (q, o = {}) => { const t = Date.now(); const r = await u.universal({ q, ...o }, owner); return { ms: Date.now() - t, r }; };
  let x = await time('Customer 19999'); assert(x.r.results.some((r) => /Customer 19999 /.test(r.title)) && x.ms < 1500, `a ledger among 20,000 (${x.ms} ms)`);
  x = await time('BIG/59999', { types: 'voucher' }); assert(x.r.results.length === 1 && x.ms < 1500, `a voucher number among 60,000 (${x.ms} ms)`);
  x = await time('REF-4242', { types: 'voucher', limit: 20 }); assert(x.r.results.some((r) => r.ref === 'REF-4242') && x.ms < 1500, `a reference among 60,000 (${x.ms} ms)`);
  x = await time('customer enterprises', { limit: 6 }); assert(x.r.results.length <= 12 && x.r.more.ledger === true && x.ms < 1500, `a common phrase returns one page only (${x.r.results.length} rows, ${x.ms} ms)`);
  x = await time('Cusotmer 777'); assert(x.r.results.length > 0 && x.ms < 3000, `a misspelling on 20,000 ledgers (${x.ms} ms)`);
  x = await time('zzzzqqq'); assert(x.r.results.length === 0 && x.ms < 3000, `no match (${x.ms} ms)`);
  console.log(`\n${passed} passed, ${failed} failed`);
})().catch((e) => { console.error(e); failed++; }).finally(() => process.exit(failed ? 1 : 0));
