process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * Voucher numbers after a deletion: every voucher type, the three "deleted numbers" choices, financial-year series, manual numbering,
 * numbers still named by another record, simultaneous postings and separate companies. Existing vouchers are never renumbered.
 * Runs on a DISPOSABLE data directory.   node test_vouchernumber.js
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_vnum_test_'));
process.env.RRE_DATA_ROOT = tmp; // data root (not a single folder), so a second company can be made
delete process.env.RRE_DATA_DIR;

const { startServer } = require('./server');
const { initDb, get, all, run } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const security = require('./core/security');

let passed = 0, failed = 0;
function assert(cond, name, detail = '') { if (cond) { console.log(`  ✅ [PASS] ${name}`); passed++; } else { console.error(`  ❌ [FAIL] ${name} ${detail ? '(' + detail + ')' : ''}`); failed++; } }

async function main() {
  await initDb(); await runMigrations();
  await run('DELETE FROM approval_rules').catch(() => {});
  for (const t of ['bank_reconciliation', 'bill_allocations', 'ledger_entries', 'inventory_entries', 'vouchers']) await run(`DELETE FROM ${t}`); // no sample vouchers
  const PW = 'Admin#Test-2026a';
  await run('UPDATE users SET password = ?, must_change_password = 0, password_changed_at = ? WHERE username = ?', [security.hashPassword(PW), new Date().toISOString(), 'admin']);
  const srv = await startServer(14400 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  let token = null;
  const req = (method, p, { body } = {}) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const rq = http.request(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let json = null; try { json = JSON.parse(b); } catch (e) { /* ignore */ } resolve({ status: res.statusCode, json, raw: b }); });
    });
    rq.on('error', reject); if (data) rq.write(data); rq.end();
  });
  const login = async (u, p) => (await req('POST', '/api/auth/login', { body: { username: u, password: p } })).json.data.token;
  token = await login('admin', PW);

  const grp = async (n) => (await get('SELECT id FROM account_groups WHERE name = ?', [n])).id;
  const ledger = async (name, group) => (await req('POST', '/api/masters/ledgers', { body: { name, group_id: await grp(group) } })).json.id;
  const cust = await ledger('Num Customer', 'Sundry Debtors'), supp = await ledger('Num Supplier', 'Sundry Creditors');
  const cash = await ledger('Num Cash', 'Cash-in-hand'), bank = await ledger('Num Bank', 'Bank Accounts');
  const sales = await ledger('Num Sales', 'Sales Accounts'), purch = await ledger('Num Purchases', 'Purchase Accounts');
  const exp = await ledger('Num Expense', 'Indirect Expenses'), prov = await ledger('Num Provision', 'Current Liabilities');
  const dr = (ledger_id, a) => ({ ledger_id, debit_amount: a, credit_amount: 0 });
  const cr = (ledger_id, a) => ({ ledger_id, debit_amount: 0, credit_amount: a });
  const V = {
    Contra: { entries: [dr(cash, 10), cr(bank, 10)], payment_mode: 'Cash' },
    Payment: { entries: [dr(exp, 10), cr(bank, 10)] },
    Receipt: { entries: [dr(cash, 10), cr(cust, 10)] },
    Journal: { entries: [dr(exp, 10), cr(prov, 10)] },
    Sales: { party_ledger_id: cust, entries: [dr(cust, 10), cr(sales, 10)] },
    Purchase: { party_ledger_id: supp, entries: [dr(purch, 10), cr(supp, 10)] },
    'Credit Note': { party_ledger_id: cust, entries: [dr(sales, 10), cr(cust, 10)] },
    'Debit Note': { party_ledger_id: supp, entries: [dr(supp, 10), cr(purch, 10)] }
  };
  const TYPES = Object.keys(V);
  const send = (type, extra = {}) => req('POST', '/api/vouchers', { body: { voucher_type: type, date: '2026-08-10', ...V[type], ...extra } });
  const post = async (type, extra) => { const r = await send(type, extra); if (!r.json || !r.json.id) throw new Error(`could not post ${type}: ${r.raw}`); return r.json; };
  const del = async (v) => { const r = await req('DELETE', `/api/vouchers/${v.id}?voucher_no=${encodeURIComponent(v.voucher_no)}`); if (!r.json || !r.json.success) throw new Error(`could not delete ${v.voucher_no}: ${r.raw}`); };
  const settings = async (date = '2026-08-10') => (await req('GET', `/api/vouchers/settings/numbering?date=${date}`)).json.data;
  const next = async (type, date) => (await settings(date)).find((s) => s.voucher_type === type).next;
  const configure = async (type, extra) => { const s = (await settings()).find((x) => x.voucher_type === type); const r = await req('PUT', '/api/vouchers/settings/numbering', { body: { series: [{ ...s, ...extra }] } }); if (!r.json.success) throw new Error(r.raw); };
  const others = async (type) => JSON.stringify(await all('SELECT id, voucher_no, date, total_amount FROM vouchers WHERE voucher_type <> ? ORDER BY id', [type]));

  console.log('\n--- 1. Every voucher type, default setting (reuse the last number) ---');
  for (const type of TYPES) {
    const first = await next(type), list = [];
    for (let i = 0; i < 4; i++) list.push(await post(type));
    const [a, b, c, d] = list, e = d.voucher_no.replace(/4$/, '5');
    const untouched = await others(type);
    assert(a.voucher_no === first && new Set(list.map((v) => v.voucher_no)).size === 4, `${type}: four vouchers numbered ${a.voucher_no} .. ${d.voucher_no}`);
    await del(d);
    assert(await next(type) === d.voucher_no, `${type}: after deleting the latest, the screen offers ${d.voucher_no} again`, await next(type));
    const again = await post(type);
    assert(again.voucher_no === d.voucher_no && again.id !== d.id, `${type}: the next voucher takes ${d.voucher_no} (as a new record)`, again.voucher_no);
    await del(a);
    const kept = await all('SELECT id, voucher_no FROM vouchers WHERE voucher_type = ? ORDER BY id', [type]);
    assert(JSON.stringify(kept) === JSON.stringify([b, c, again].map((v) => ({ id: v.id, voucher_no: v.voucher_no }))), `${type}: deleting the first one renumbers nothing`, JSON.stringify(kept));
    const after = await post(type);
    assert(after.voucher_no === e, `${type}: the next number is ${e}, no duplicate`, after.voucher_no);
    await del(after); await del(again); await del(c);
    assert(await next(type) === c.voucher_no, `${type}: deleting the latest three goes back to ${c.voucher_no}`, await next(type));
    await del(b);
    assert(await next(type) === first, `${type}: with none left, numbering starts at ${first} again`, await next(type));
    assert(await others(type) === untouched, `${type}: no voucher of another type changed`);
  }
  const audit = await all("SELECT entity_id, details FROM activity_log WHERE action = 'VOUCHER_DELETE'");
  assert(audit.length === TYPES.length * 6 && new Set(audit.map((x) => x.entity_id)).size === audit.length, 'The audit log keeps every deleted voucher, also those that had the same number', String(audit.length));

  console.log('\n--- 2. Fill gaps / never reuse / saved settings ---');
  const p = [await post('Payment'), await post('Payment'), await post('Payment'), await post('Payment')];
  await del(p[0]); await del(p[2]);
  assert(await next('Payment') === 'PAY-0005', 'Default: gaps in the middle stay, next is PAY-0005', await next('Payment'));
  await configure('Payment', { reuse: 'fill' });
  const f1 = await post('Payment'), f2 = await post('Payment'), f3 = await post('Payment');
  assert(f1.voucher_no === 'PAY-0001' && f2.voucher_no === 'PAY-0003' && f3.voucher_no === 'PAY-0005', 'Fill gaps: PAY-0001, then PAY-0003, then PAY-0005', [f1, f2, f3].map((v) => v.voucher_no).join());
  await configure('Payment', { reuse: 'never' });
  await del(f3);
  assert((await post('Payment')).voucher_no === 'PAY-0006', 'Never reuse: PAY-0005 is not given out again');
  await configure('Payment', { reuse: undefined });
  assert((await settings()).find((s) => s.voucher_type === 'Payment').reuse === 'never', 'Saving without the choice keeps it');
  const badSave = await req('PUT', '/api/vouchers/settings/numbering', { body: { series: [{ voucher_type: 'Payment', method: 'auto', prefix: 'PAY-', suffix: '', start_number: 1, padding: 4, reuse: 'always' }] } });
  assert(badSave.status === 400, 'An unknown choice is refused', String(badSave.status));
  await configure('Journal', { start_number: 101 });
  const j1 = await post('Journal'); await del(j1);
  assert(j1.voucher_no === 'JRN-0101' && await next('Journal') === 'JRN-0101', 'The starting number is respected', j1.voucher_no);

  console.log('\n--- 3. A series per financial year ---');
  await configure('Receipt', { prefix: 'R/{FY}/' });
  const y1 = await post('Receipt', { date: '2026-05-01' }), y2 = await post('Receipt', { date: '2026-05-02' }), z1 = await post('Receipt', { date: '2027-05-01' });
  await del(y2);
  assert(y1.voucher_no === 'R/26-27/0001' && z1.voucher_no === 'R/27-28/0001', 'Each year has its own series', `${y1.voucher_no} ${z1.voucher_no}`);
  assert(await next('Receipt', '2026-06-01') === 'R/26-27/0002' && await next('Receipt', '2027-06-01') === 'R/27-28/0002', 'Deleting in one year changes only that year');

  console.log('\n--- 4. Manual numbering ---');
  await configure('Contra', { method: 'manual' });
  const m = await post('Contra', { voucher_no: 'C-77' });
  const dup = await send('Contra', { voucher_no: 'C-77' });
  assert(dup.status === 409, 'A number in use is refused', String(dup.status));
  await del(m);
  assert((await post('Contra', { voucher_no: 'C-77' })).voucher_no === 'C-77', 'After deletion the typed number may be used again');

  console.log('\n--- 5. A number another record still names is not given out ---');
  const s1 = await post('Sales'), s2 = await post('Sales');
  const note = await post('Credit Note', { reference_no: s2.voucher_no });
  await del(s2);
  const s3 = await post('Sales');
  assert(s3.voucher_no === 'INV-0003', `A credit note still refers to ${s2.voucher_no}, so the next invoice is INV-0003`, s3.voucher_no);
  await del(note); await del(s3);
  assert(await next('Sales') === s2.voucher_no, `With the credit note gone, ${s2.voucher_no} is free again`, await next('Sales'));
  assert(s1.voucher_no === 'INV-0001', 'The first invoice is as it was');

  console.log('\n--- 6. Simultaneous postings ---');
  const d = []; for (let i = 0; i < 3; i++) d.push(await post('Purchase'));
  await del(d[2]);
  const many = await Promise.all(Array.from({ length: 12 }, () => post('Purchase')));
  const numbers = many.map((v) => Number(v.voucher_no.slice(-4))).sort((a, b) => a - b);
  assert(JSON.stringify(numbers) === JSON.stringify(Array.from({ length: 12 }, (_, i) => i + 3)), '12 at once get 3..14: the freed number once, no duplicates, no gaps', numbers.join());
  await configure('Debit Note', { reuse: 'fill' });
  const g = []; for (let i = 0; i < 5; i++) g.push(await post('Debit Note'));
  await del(g[1]); await del(g[3]);
  const filled = (await Promise.all(Array.from({ length: 4 }, () => post('Debit Note')))).map((v) => v.voucher_no).sort();
  assert(filled.join() === 'DBN-0002,DBN-0004,DBN-0006,DBN-0007', 'Fill gaps stays correct with simultaneous postings', filled.join());
  const twice = await all('SELECT voucher_no FROM vouchers GROUP BY voucher_no HAVING COUNT(*) > 1');
  assert(twice.length === 0, 'No voucher number exists twice');

  console.log('\n--- 7. Each company has its own numbering ---');
  const before = await next('Purchase');
  const mk = await req('POST', '/api/companies', { body: { name: 'Numbering Test Two', owner_username: 'owner2', owner_password: 'Secret#12345', owner_full_name: 'Second Owner', financial_year_from: '2026-04-01', state: 'Karnataka', state_code: '29' } });
  assert(mk.status === 200, 'A second company is created', mk.raw.slice(0, 150));
  await req('POST', '/api/companies/switch', { body: { number: mk.json.data.number } });
  token = await login('owner2', 'Secret#12345');
  const cashB = (await get("SELECT id FROM ledgers WHERE name = 'Cash'")).id, expB = await ledger('B Expense', 'Indirect Expenses');
  const postB = () => req('POST', '/api/vouchers', { body: { voucher_type: 'Payment', date: '2026-08-10', entries: [dr(expB, 5), cr(cashB, 5)] } });
  const b1 = (await postB()).json;
  assert(b1.voucher_no === 'PAY-0001' && (await settings()).find((s) => s.voucher_type === 'Payment').reuse === 'last', 'The new company starts at PAY-0001 with the default setting', b1.voucher_no);
  await del(b1);
  assert((await postB()).json.voucher_no === 'PAY-0001', 'Its deleted number is reused there');
  await req('POST', '/api/companies/switch', { body: { number: '100000' } });
  token = await login('admin', PW);
  assert(await next('Purchase') === before && (await settings()).find((s) => s.voucher_type === 'Payment').reuse === 'never', "The first company's numbering is unaffected");

  console.log(`\n${passed} passed, ${failed} failed`);
  srv.server && srv.server.close && srv.server.close();
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
