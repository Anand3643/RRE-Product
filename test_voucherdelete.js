process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * Deleting vouchers: every type leaves NO trace in any report (Day Book, ledgers, cash/bank, Trial Balance, Profit & Loss, Balance
 * Sheet, stock, GST, outstandings); other vouchers stay as they were; repeated, stale, unauthorised and locked-period deletions and
 * deletions that other records depend on are refused; the audit log keeps who, when and the whole voucher.
 * Runs on a DISPOSABLE data directory.   node test_voucherdelete.js
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_vdel_test_'));
process.env.RRE_DATA_DIR = tmp;

const { startServer } = require('./server');
const { initDb, get, all, run } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');

let passed = 0, failed = 0;
function assert(cond, name, detail = '') { if (cond) { console.log(`  ✅ [PASS] ${name}`); passed++; } else { console.error(`  ❌ [FAIL] ${name} ${detail ? '(' + detail + ')' : ''}`); failed++; } }

async function main() {
  await initDb(); await runMigrations();
  await run('DELETE FROM approval_rules').catch(() => {});
  const srv = await startServer(14200 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  const T = (id, u, r) => createSessionToken({ id, username: u, role: r });
  const owner = T(1, 'admin', 'Owner'), viewer = T(5, 'viewer', 'Viewer'), clerk = T(3, 'dataentry', 'Data Entry');
  const req = (method, p, { token = owner, body } = {}) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const rq = http.request(base + p, { method, headers: { Authorization: 'Bearer ' + token, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let json = null; try { json = JSON.parse(b); } catch (e) { /* ignore */ } resolve({ status: res.statusCode, json, raw: b }); });
    });
    rq.on('error', reject); if (data) rq.write(data); rq.end();
  });

  const grp = async (n) => (await get('SELECT id FROM account_groups WHERE name = ?', [n])).id;
  const ledger = async (name, group) => (await req('POST', '/api/masters/ledgers', { body: { name, group_id: await grp(group) } })).json.id;
  const cust = await ledger('Del Customer', 'Sundry Debtors'), supp = await ledger('Del Supplier', 'Sundry Creditors');
  const cash = await ledger('Del Cash', 'Cash-in-hand'), bank = await ledger('Del Bank', 'Bank Accounts');
  const sales = await ledger('Del Sales', 'Sales Accounts'), purch = await ledger('Del Purchases', 'Purchase Accounts');
  const exp = await ledger('Del Expense', 'Indirect Expenses'), prov = await ledger('Del Provision', 'Current Liabilities');
  const outC = await ledger('Del Output CGST', 'Duties & Taxes'), outS = await ledger('Del Output SGST', 'Duties & Taxes');
  const inC = await ledger('Del Input CGST', 'Duties & Taxes'), inS = await ledger('Del Input SGST', 'Duties & Taxes');
  const item = (await get('SELECT id FROM stock_items ORDER BY id LIMIT 1')).id;

  const dr = (ledger_id, a) => ({ ledger_id, debit_amount: a, credit_amount: 0 });
  const cr = (ledger_id, a) => ({ ledger_id, debit_amount: 0, credit_amount: a });
  const stock = (q, rate) => [{ stock_item_id: item, quantity: q, rate, amount: q * rate }];
  const bill = (l, type, ref, amount) => [{ ledger_id: l, bill_type: type, bill_ref: ref, amount }];
  const DATE = '2026-08-10';
  const VOUCHERS = {
    Sales: { voucher_type: 'Sales', party_ledger_id: cust, entries: [dr(cust, 1180), cr(sales, 1000), cr(outC, 90), cr(outS, 90)], inventory: stock(1, 1000), bill_allocations: bill(cust, 'New Ref', 'DEL-S1', 1180) },
    Purchase: { voucher_type: 'Purchase', party_ledger_id: supp, entries: [dr(purch, 2000), dr(inC, 180), dr(inS, 180), cr(supp, 2360)], inventory: stock(2, 1000), bill_allocations: bill(supp, 'New Ref', 'DEL-P1', 2360) },
    Payment: { voucher_type: 'Payment', entries: [dr(exp, 300), cr(bank, 300)] },
    Receipt: { voucher_type: 'Receipt', entries: [dr(cash, 400), cr(cust, 400)] },
    Contra: { voucher_type: 'Contra', entries: [dr(cash, 500), cr(bank, 500)], payment_mode: 'Cash' },
    Journal: { voucher_type: 'Journal', entries: [dr(exp, 750), cr(prov, 750)] },
    'Credit Note': { voucher_type: 'Credit Note', party_ledger_id: cust, entries: [dr(sales, 100), cr(cust, 100)], inventory: stock(1, 100) },
    'Debit Note': { voucher_type: 'Debit Note', party_ledger_id: supp, entries: [dr(supp, 200), cr(purch, 200)], inventory: stock(1, 200) }
  };
  const post = async (v) => { const r = await req('POST', '/api/vouchers', { body: { date: DATE, ...v } }); if (!r.json || !r.json.id) throw new Error('could not post ' + v.voucher_type + ': ' + r.raw); return r.json; };
  const del = (v, opts) => req('DELETE', `/api/vouchers/${v.id}?voucher_no=${encodeURIComponent(v.voucher_no)}`, opts);

  const REPORTS = ['daybook?summary=1&limit=1000', 'trial-balance', 'profit-loss', 'balance-sheet', 'stock-summary', 'gst', 'outstandings'];
  const books = async () => {
    const out = {};
    for (const p of REPORTS) { const r = await req('GET', '/api/reports/' + p); if (r.status !== 200) throw new Error(p + ' ' + r.raw); out[p.split('?')[0]] = JSON.stringify(r.json, (k, v) => (/_at$|^generated/.test(k) ? undefined : v)); }
    for (const l of [cust, supp, cash, bank, sales, purch, exp, prov, outC, inC]) out['ledger ' + l] = JSON.stringify((await req('GET', '/api/reports/ledger-statement/' + l)).json);
    return out;
  };
  const differs = (a, b) => Object.keys(a).filter((k) => a[k] !== b[k]);
  const rows = async () => Number((await get('SELECT (SELECT COUNT(*) FROM ledger_entries) + (SELECT COUNT(*) FROM inventory_entries) + (SELECT COUNT(*) FROM bill_allocations) + (SELECT COUNT(*) FROM bank_reconciliation) AS n')).n);

  console.log('\n--- each voucher type: post it, delete it, every report is as before ---');
  for (const [name, v] of Object.entries(VOUCHERS)) {
    const before = await books(), n = await rows();
    const p = await post(v);
    const mid = differs(before, await books());
    const r = await del(p);
    const left = differs(before, await books());
    assert(mid.includes('daybook') && mid.includes('trial-balance') && r.status === 200 && r.json.success && !left.length && await rows() === n,
      `${name}: reports changed when posted (${mid.length}) and are exactly as before after deletion`, `status ${r.status} ${r.json && r.json.error || ''} still different: ${left.join(', ')}`);
  }

  console.log('\n--- one of several is deleted: the others are untouched ---');
  const kept = [];
  for (const k of ['Sales', 'Purchase', 'Payment', 'Journal']) kept.push(await post(VOUCHERS[k]));
  const without = await books();
  const victim = await post(VOUCHERS.Receipt);
  const snap = async () => JSON.stringify(await all(`SELECT * FROM ledger_entries WHERE voucher_id IN (${kept.map(() => '?').join(',')}) ORDER BY id`, kept.map((k) => k.id)));
  const lines = await snap();
  assert((await del(victim)).status === 200 && await snap() === lines && !differs(without, await books()).length, 'only the selected Receipt went; the other four vouchers and every report are unchanged');
  const tb = (await req('GET', '/api/reports/trial-balance')).json;
  const tbd = tb.data || tb;
  assert(Number((await get('SELECT ROUND(SUM(debit_amount) - SUM(credit_amount), 2) AS d FROM ledger_entries')).d) === 0, 'debits still equal credits across the books', JSON.stringify(tbd.totals || ''));

  console.log('\n--- repeated, stale, unknown ---');
  assert((await del(victim)).status === 404, 'deleting the same voucher again is refused (404)');
  const j = await post(VOUCHERS.Journal);
  const stale = await req('DELETE', `/api/vouchers/${j.id}?voucher_no=SOMETHING-ELSE`);
  assert(stale.status === 409 && !!(await get('SELECT id FROM vouchers WHERE id = ?', [j.id])), 'a number that does not match the voucher deletes nothing (409)');
  const both = await Promise.all([del(j), del(j)]);
  assert(both.map((r) => r.status).sort().join() === '200,404', 'two deletions at the same moment: one deletes, one is refused', both.map((r) => r.status).join());
  assert((await req('DELETE', '/api/vouchers/99999999')).status === 404, 'a voucher that does not exist in this company cannot be deleted');

  console.log('\n--- permissions and the locked period ---');
  const j2 = await post(VOUCHERS.Journal);
  assert((await del(j2, { token: viewer })).status === 403 && (await del(j2, { token: clerk })).status === 403 && !!(await get('SELECT id FROM vouchers WHERE id = ?', [j2.id])), 'Viewer and Data Entry may not delete (403)');
  await req('PUT', '/api/vouchers/settings/period-lock', { body: { books_locked_upto: '2026-08-31' } });
  const locked = await del(j2);
  assert(locked.status === 409 && locked.json.code === 'PERIOD_LOCKED', 'a voucher in a locked period is not deleted', locked.raw);
  await req('PUT', '/api/vouchers/settings/period-lock', { body: { books_locked_upto: '' } });
  assert((await del(j2)).status === 200, 'after unlocking it is deleted');

  console.log('\n--- records that depend on the voucher ---');
  const inv = await post({ ...VOUCHERS.Sales, bill_allocations: bill(cust, 'New Ref', 'DEL-S2', 1180) });
  const rcpt = await post({ voucher_type: 'Receipt', party_ledger_id: cust, entries: [dr(cash, 1180), cr(cust, 1180)], bill_allocations: bill(cust, 'Agst Ref', 'DEL-S2', 1180) });
  const settled = await del(inv);
  assert(settled.status === 409 && settled.json.error.includes(rcpt.voucher_no), 'an invoice already settled by a receipt: refused, naming the receipt', settled.raw);
  assert((await del(rcpt)).status === 200 && (await del(inv)).status === 200, 'receipt first, then the invoice: both deleted');
  const pay = await post(VOUCHERS.Payment);
  await run("UPDATE bank_reconciliation SET status = 'Cleared', bank_clearing_date = ? WHERE ledger_entry_id IN (SELECT id FROM ledger_entries WHERE voucher_id = ?)", [DATE, pay.id]);
  const n0 = Number((await get('SELECT COUNT(*) AS n FROM bank_reconciliation')).n);
  assert((await del(pay)).status === 200 && Number((await get('SELECT COUNT(*) AS n FROM bank_reconciliation')).n) === n0 - 1, 'a bank-reconciled payment is deleted together with its reconciliation line');
  const orig = await post(VOUCHERS.Journal);
  const rv = (await req('POST', `/api/vouchers/${orig.id}/reverse`, { body: { date: DATE } })).json;
  const r1 = await del(orig);
  assert(r1.status === 409 && r1.json.error.includes(rv.voucher_no), 'a cancelled voucher is not deleted while its reversal is in the books', r1.raw);
  assert((await del(rv)).status === 200 && (await del(orig)).status === 200, 'reversal first, then the original: both deleted');
  await req('PUT', '/api/vouchers/settings/negative-stock', { body: { negative_stock: 'block' } });
  const onHand = Number((await get("SELECT s.opening_qty + COALESCE((SELECT SUM(CASE WHEN direction = 'IN' THEN quantity ELSE -quantity END) FROM inventory_entries WHERE stock_item_id = s.id), 0) AS q FROM stock_items s WHERE id = ?", [item])).q);
  const pin = await post({ ...VOUCHERS.Purchase, inventory: stock(5, 1000), bill_allocations: [] });
  await post({ ...VOUCHERS.Sales, inventory: stock(onHand + 5, 1000), bill_allocations: [] });
  const short = await del(pin);
  assert(short.status === 409 && !!(await get('SELECT id FROM vouchers WHERE id = ?', [pin.id])) && !!(await get('SELECT id FROM inventory_entries WHERE voucher_id = ?', [pin.id])),
    'negative stock blocked: a purchase whose goods are already sold is not deleted, and nothing of it is removed', short.raw);

  console.log('\n--- audit ---');
  const a = await get("SELECT * FROM activity_log WHERE action = 'VOUCHER_DELETE' AND entity_id = ?", [String(victim.id)]);
  const d = a && JSON.parse(a.details);
  assert(a && a.username === 'admin' && a.created_at !== null && d.voucher.voucher_no === victim.voucher_no && d.entries.length === 2, 'who, when and the complete voucher are in the audit log');
  assert(Number((await get("SELECT COUNT(*) AS n FROM activity_log WHERE action = 'VOUCHER_DELETE' AND entity_id = ?", [String(pin.id)])).n) === 0, 'a refused deletion leaves no "deleted" record');

  console.log(`\n${passed} passed, ${failed} failed`);
}

main().catch((e) => { console.error(e); failed++; }).finally(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* still open on Windows */ }
  process.exit(failed ? 1 : 0);
});
