process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = process.env.RRE_ENFORCE_AUTH || '1';
/**
 * Payment mode on Payment and Receipt vouchers (Cash, Bank Transfer, UPI, Cheque, Card, Other): saved with the voucher, returned when it
 * is opened and in the Day Book, kept when the voucher is altered, refused when it is not one of those, ignored on other voucher types.
 * Runs against a DISPOSABLE data directory.   npm run test:paymentmode
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_paymode_test_'));
process.env.RRE_DATA_DIR = tmp;
const { startServer } = require('./server');
const { initDb, get } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');

let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + String(d).slice(0, 300) + ')' : ''}`); failed++; } };

async function main() {
  await initDb(); await runMigrations();
  const info = await startServer(7700 + Math.floor(Math.random() * 200), '127.0.0.1');
  const base = `http://${info.host}:${info.port}`;
  const admin = createSessionToken({ id: 1, username: 'admin', role: 'Owner' });
  const req = (method, p, body) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(base + p, { method, headers: { Authorization: 'Bearer ' + admin, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let json = null; try { json = JSON.parse(b); } catch (e) { /* not JSON */ } resolve({ status: res.statusCode, json, raw: b }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  const ledgers = (await req('GET', '/api/masters/ledgers')).json.data;
  const byGroup = (g) => ledgers.find((l) => l.group_name === g);
  const bank = ledgers.find((l) => l.name === 'HDFC Bank Current A/c') || byGroup('Bank Accounts');
  const cash = ledgers.find((l) => l.name === 'Cash') || byGroup('Cash-in-hand');
  const cust = byGroup('Sundry Debtors'), supp = byGroup('Sundry Creditors');
  const open = async (id) => (await req('GET', `/api/vouchers/${id}`)).json.data;
  const receipt = (no, mode) => req('POST', '/api/vouchers', { voucher_type: 'Receipt', voucher_no: no, date: '2026-06-10', party_ledger_id: cust.id, payment_mode: mode,
    entries: [{ ledger_id: bank.id, debit_amount: 1000, credit_amount: 0 }, { ledger_id: cust.id, debit_amount: 0, credit_amount: 1000 }] });
  const payment = (no, mode) => req('POST', '/api/vouchers', { voucher_type: 'Payment', voucher_no: no, date: '2026-06-10', party_ledger_id: supp.id, payment_mode: mode,
    entries: [{ ledger_id: supp.id, debit_amount: 500, credit_amount: 0 }, { ledger_id: cash.id, debit_amount: 0, credit_amount: 500 }] });

  console.log('\n--- Payment mode on Receipt and Payment ---');
  assert((await get("SELECT COUNT(*) c FROM pragma_table_info('vouchers') WHERE name = 'payment_mode'")).c === 1, 'The vouchers table has the payment_mode column (migration 030)');
  const r1 = await receipt('PM/REC/1', 'UPI');
  assert(r1.status === 200 && r1.json.success, 'A Receipt with payment mode UPI is saved', r1.raw.slice(0, 200));
  assert((await open(r1.json.id)).payment_mode === 'UPI', 'Opening the Receipt returns payment mode UPI');
  const p1 = await payment('PM/PAY/1', 'cash');
  assert(p1.status === 200 && (await open(p1.json.id)).payment_mode === 'Cash', 'A Payment with mode "cash" (any letter case) is saved as Cash');
  for (const m of ['Bank Transfer', 'Cheque', 'Card', 'Other']) {
    const r = await receipt('PM/REC/' + m.replace(/\W/g, ''), m);
    assert(r.status === 200 && (await open(r.json.id)).payment_mode === m, `Receipt mode ${m} is saved`);
  }
  const bad = await receipt('PM/REC/BAD', 'Bitcoin');
  assert(bad.status === 400 && /Payment mode must be one of/.test(bad.raw) && !(await get("SELECT id FROM vouchers WHERE voucher_no = 'PM/REC/BAD'")), 'A mode outside the list is refused (400) and nothing is saved', bad.raw.slice(0, 200));
  const none = await payment('PM/PAY/NONE');
  assert(none.status === 200 && (await open(none.json.id)).payment_mode == null, 'Without a mode the voucher is saved as before (empty) — older clients keep working');
  const sale = await req('POST', '/api/vouchers', { voucher_type: 'Journal', voucher_no: 'PM/JNL/1', date: '2026-06-10', payment_mode: 'UPI', entries: [{ ledger_id: bank.id, debit_amount: 10, credit_amount: 0 }, { ledger_id: cash.id, debit_amount: 0, credit_amount: 10 }] });
  assert(sale.status === 200 && (await open(sale.json.id)).payment_mode == null, 'A voucher type that has no payment mode (Journal) ignores one');

  console.log('\n--- Altering, the Day Book ---');
  const v = await open(r1.json.id);
  const alter = (body) => req('PUT', `/api/vouchers/${r1.json.id}`, { ...body });
  const keep = await alter({ voucher_type: 'Receipt', date: '2026-06-10', party_ledger_id: cust.id, entries: [{ ledger_id: bank.id, debit_amount: 1200, credit_amount: 0 }, { ledger_id: cust.id, debit_amount: 0, credit_amount: 1200 }] });
  assert(keep.status === 200 && (await open(r1.json.id)).payment_mode === 'UPI', 'Altering the amount without mentioning the mode keeps it (UPI)', keep.raw.slice(0, 200));
  const change = await alter({ voucher_type: 'Receipt', date: '2026-06-10', payment_mode: 'Cheque', party_ledger_id: cust.id, entries: [{ ledger_id: bank.id, debit_amount: 1200, credit_amount: 0 }, { ledger_id: cust.id, debit_amount: 0, credit_amount: 1200 }] });
  assert(change.status === 200 && (await open(r1.json.id)).payment_mode === 'Cheque' && v.row_version !== undefined, 'Altering with a new mode changes it (UPI → Cheque)', change.raw.slice(0, 200));
  const day = (await req('GET', '/api/reports/daybook?from_date=2026-06-10&to_date=2026-06-10&limit=500')).json.data;
  const row = day.find((x) => x.id === r1.json.id);
  assert(row && row.payment_mode === 'Cheque', 'The Day Book lists the payment mode');
  assert((await get('SELECT ROUND(SUM(debit_amount) - SUM(credit_amount), 2) d FROM ledger_entries')).d == 0, 'The books still balance');

  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* the database may still be open */ }
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error('Test run crashed:', e); process.exit(2); });
