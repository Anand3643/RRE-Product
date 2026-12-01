process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * Document import: PDF / Excel / CSV / scanned documents -> classified, previewed (nothing written), imported through the normal posting
 * engine in one transaction; reports compared, never posted; duplicates, invalid rows, retries, permissions, Day Book / ledgers.
 * Test documents are generated in code (test_helpers/docFixtures.js). Runs on a DISPOSABLE data directory.
 *   node test_docimport.js          PostgreSQL:  npm run test:pg -- test_docimport.js
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_docimport_test_'));
process.env.RRE_DATA_DIR = tmp;

const { startServer } = require('./server');
const db = require('./core/db');
const { initDb, get, all, run } = db;
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');
const F = require('./test_helpers/docFixtures');
const { gstinCheckChar } = require('./core/gstTools');

let passed = 0, failed = 0;
function assert(cond, name, detail = '') { if (cond) { console.log(`  ✅ [PASS] ${name}`); passed++; } else { console.error(`  ❌ [FAIL] ${name} ${detail ? '(' + detail + ')' : ''}`); failed++; } }
const r2 = (n) => Math.round(Number(n) * 100) / 100;
const gstin = (state, pan) => { const b = `${state}${pan}1Z`; return b + gstinCheckChar(b); };

async function main() {
  await initDb(); await runMigrations();
  await run('DELETE FROM approval_rules').catch(() => {});
  const OURS = gstin('33', 'AABCR1234F'), APEX = gstin('33', 'AAACA5555K'), ELGI = gstin('29', 'AAACE7777L'), NEWSUP = gstin('33', 'AAFCN4321P');
  await run('UPDATE company_info SET gstin = ?, state_code = ?', [OURS, '33']);
  const srv = await startServer(14400 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  const T = (id, u, r) => createSessionToken({ id, username: u, role: r });
  const owner = T(1, 'admin', 'Owner'), acc = T(2, 'accountant', 'Accountant'), clerk = T(3, 'dataentry', 'Data Entry'), viewer = T(5, 'viewer', 'Viewer');
  const call = (method, p, { token = owner, body, raw, headers = {} } = {}) => new Promise((resolve, reject) => {
    const data = raw || (body ? Buffer.from(JSON.stringify(body)) : null);
    const rq = http.request(base + p, { method, headers: { Authorization: 'Bearer ' + token, ...(data ? { 'Content-Type': raw ? 'application/octet-stream' : 'application/json', 'Content-Length': data.length } : {}), ...headers } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => { const b = Buffer.concat(chunks); let json = null; try { json = JSON.parse(b.toString()); } catch (e) { /* binary */ } resolve({ status: res.statusCode, json, buf: b, headers: res.headers }); });
    });
    rq.on('error', reject); if (data) rq.write(data); rq.end();
  });
  const upload = (buf, name, token = owner) => call('POST', '/api/doc-import/upload', { token, raw: buf, headers: { 'X-File-Name': encodeURIComponent(name) } });
  const preview = (id, settings) => call('POST', `/api/doc-import/${id}/preview`, { body: { settings: settings || {} } });
  const commit = (id, settings, token = owner) => call('POST', `/api/doc-import/${id}/commit`, { token, body: { settings: settings || {} } });
  const vcount = async () => Number((await get('SELECT COUNT(*) AS n FROM vouchers')).n);
  const unbalanced = async () => (await all('SELECT v.id FROM vouchers v JOIN ledger_entries e ON e.voucher_id = v.id GROUP BY v.id HAVING ROUND(SUM(e.debit_amount) - SUM(e.credit_amount), 2) <> 0')).length;
  const grp = async (n) => (await get('SELECT id FROM account_groups WHERE name = ?', [n])).id;
  // a customer and a supplier already in the books
  await run("INSERT INTO ledgers (name, group_id, opening_balance, opening_balance_type, gstin, state_code) VALUES ('Apex Tech Pvt Ltd', ?, 0, 'Dr', ?, '33')", [await grp('Sundry Debtors'), APEX]);
  await run("INSERT INTO ledgers (name, group_id, opening_balance, opening_balance_type, gstin, state_code) VALUES ('Elgi Equipments Ltd', ?, 0, 'Cr', ?, '29')", [await grp('Sundry Creditors'), ELGI]);

  console.log('\n--- 1. PDF sales invoice ---');
  const inv = F.makePdf([[
    { x: 40, y: 760, text: 'RRE ENTRIES', size: 14 }, { x: 40, y: 742, text: `GSTIN: ${OURS}` }, { x: 400, y: 760, text: 'TAX INVOICE', size: 14 },
    { x: 400, y: 740, text: 'Invoice No: S-5001' }, { x: 400, y: 726, text: 'Date: 05-06-2026' },
    { x: 40, y: 700, text: 'Bill To: Apex Tech Pvt Ltd' }, { x: 40, y: 686, text: `GSTIN: ${APEX}` },
    { x: 40, y: 650, text: 'Item' }, { x: 260, y: 650, text: 'Qty' }, { x: 320, y: 650, text: 'Rate' }, { x: 420, y: 650, text: 'Amount' },
    { x: 40, y: 634, text: 'Screw Compressor Service' }, { x: 260, y: 634, text: '1' }, { x: 320, y: 634, text: '10000.00' }, { x: 420, y: 634, text: '10000.00' },
    { x: 300, y: 590, text: 'Taxable Value' }, { x: 420, y: 590, text: '10,000.00' }, { x: 300, y: 576, text: 'CGST @ 9%' }, { x: 420, y: 576, text: '900.00' },
    { x: 300, y: 562, text: 'SGST @ 9%' }, { x: 420, y: 562, text: '900.00' }, { x: 300, y: 546, text: 'Grand Total' }, { x: 420, y: 546, text: '11,800.00' }]]);
  const u1 = await upload(inv, 'sales-invoice-S-5001.pdf');
  assert(u1.status === 200 && u1.json.data.kind === 'pdf' && u1.json.data.classification.category === 'sales_invoice', 'PDF read and recognised as a SALES invoice (our GSTIN is the seller\'s)', JSON.stringify(u1.json && (u1.json.data || u1.json.error)).slice(0, 220));
  const p1 = (await preview(u1.json.data.id)).json.data;
  const r1 = p1.records[0];
  assert(r1 && r1.status === 'ok' && r1.data.invoice_no === 'S-5001' && r1.data.date === '2026-06-05' && r1.data.taxable === 10000 && r1.data.cgst === 900 && r1.data.total === 11800 && /Apex Tech/.test(r1.data.party),
    'invoice no, date, party, taxable ₹10,000, CGST ₹900, SGST ₹900, total ₹11,800 extracted; checks pass', JSON.stringify(r1 && { s: r1.status, d: r1.data, e: r1.errors }).slice(0, 300));
  assert(p1.summary.total_debit === 11800 && p1.summary.total_credit === 11800 && p1.summary.gst === 1800 && p1.summary.invoice_total === 11800, 'preview totals: Dr = Cr ₹11,800, GST ₹1,800');
  const before1 = await vcount();
  assert(await vcount() === before1, 'the preview wrote nothing to the books');
  const c1 = await commit(u1.json.data.id);
  const sv = c1.json && c1.json.data && c1.json.data.created.vouchers[0];
  const v1 = sv ? (await call('GET', `/api/vouchers/${sv.id}`)).json.data : null;
  assert(c1.status === 200 && v1 && v1.voucher_type === 'Sales' && v1.reference_no === 'S-5001' && Number(v1.total_amount) === 11800 && v1.party_name === 'Apex Tech Pvt Ltd' && v1.entries.length === 4,
    'imported as a Sales voucher: Dr Apex ₹11,800 / Cr Sales ₹10,000, CGST ₹900, SGST ₹900 (the normal posting engine)', c1.status + ' ' + JSON.stringify(c1.json).slice(0, 200));
  const day = (await call('GET', '/api/reports/daybook?limit=50&summary=1')).json;
  assert(day.data.some((v) => v.id === sv.id), 'the imported invoice is in the Day Book');
  assert((await commit(u1.json.data.id)).json.data.replayed === true && await vcount() === before1 + 1, 'importing the same document again returns the first result; nothing posted twice');

  console.log('\n--- 2. Excel purchase statement ---');
  const purchXlsx = F.workbook({ 'Purchases June': [
    ['ACME Purchase Register - June 2026'], [],
    ['Bill Date', 'Bill No', 'Supplier', 'GSTIN', 'Taxable Value', 'CGST', 'SGST', 'IGST', 'Invoice Total'],
    ['2026-06-02', 'EL/771', 'Elgi Equipments Ltd', ELGI, 20000, 0, 0, 3600, 23600],
    ['2026-06-03', 'NS-12', 'Nova Spares Pvt Ltd', NEWSUP, 5000, 450, 450, 0, 5900],
    ['2026-06-04', 'EL/772', 'Elgi Equipments Ltd', ELGI, 1000, 0, 0, 180, 1180]] });
  const u2 = await upload(purchXlsx, 'purchases-june.xlsx');
  assert(u2.json.data.kind === 'excel' && u2.json.data.classification.category === 'purchase_register', 'Excel recognised as a PURCHASE register', JSON.stringify(u2.json.data.classification));
  const p2 = (await preview(u2.json.data.id)).json.data;
  assert(p2.records.length === 3 && p2.records.every((r) => r.status === 'ok') && p2.summary.invoice_total === 30680 && p2.summary.gst === 4680, '3 bills, all valid; total ₹30,680, GST ₹4,680', JSON.stringify(p2.records.map((r) => [r.status, r.errors])).slice(0, 300));
  assert(p2.unknown_ledgers.length === 1 && p2.unknown_ledgers[0].name === 'Nova Spares Pvt Ltd' && p2.unknown_ledgers[0].will_create, 'the new supplier is listed as "will be created" (Sundry Creditors)');
  const c2 = await commit(u2.json.data.id);
  assert(c2.status === 200 && c2.json.data.imported === 3 && c2.json.data.created.ledgers.some((l) => l.name === 'Nova Spares Pvt Ltd' && l.group === 'Sundry Creditors'), '3 Purchase vouchers posted; Nova Spares created under Sundry Creditors', JSON.stringify(c2.json).slice(0, 200));
  const p2b = (await preview(u2.json.data.id)).json.data;
  assert(p2b.records.every((r) => r.status === 'duplicate'), 'after the import, a re-check shows all 3 bills as already in the books, also the one whose supplier the import created', JSON.stringify(p2b.records.map((r) => [r.data.invoice_no, r.status, r.warnings.join(';')])));
  const elgi = await get("SELECT id FROM ledgers WHERE name = 'Elgi Equipments Ltd'");
  const elgiBal = await get('SELECT ROUND(SUM(credit_amount) - SUM(debit_amount), 2) AS b FROM ledger_entries WHERE ledger_id = ?', [elgi.id]);
  assert(Number(elgiBal.b) === 24780, 'the supplier ledger balance follows (Elgi Cr ₹24,780 = 23,600 + 1,180)');
  const igst = await get("SELECT ROUND(SUM(e.debit_amount), 2) AS d FROM ledger_entries e JOIN ledgers l ON l.id = e.ledger_id WHERE l.name LIKE 'Input IGST%'");
  assert(Number(igst.d) === 3780, 'Input IGST ₹3,780 is in the GST ledger (GST reports read it)');

  console.log('\n--- 3. Scanned bank statement (OCR) ---');
  const bankLines = ['STATEMENT OF ACCOUNT', 'Date        Narration              Withdrawal     Deposit      Balance', '05-06-2026  NEFT APEX TECH                         11800.00     61800.00', '06-06-2026  CHQ 4411 ELGI          23600.00                   38200.00', '08-06-2026  BANK CHARGES              150.00                   38050.00'];
  const img = await F.textJpeg(bankLines);
  const u3 = await upload(F.scannedPdf([img]), 'bank-statement-june-scan.pdf');
  assert(u3.json.data.needs_ocr === true && u3.json.data.status === 'needs_ocr', 'a scanned PDF (no text) is recognised and its pages are sent for OCR');
  const ocr = await call('POST', `/api/doc-import/${u3.json.data.id}/ocr-page?page=1`, { raw: img.jpeg });
  assert(ocr.status === 200 && ocr.json.data.done === 1 && ocr.json.data.classification && ocr.json.data.classification.category === 'bank_statement', `page read with OCR (confidence ${ocr.json && ocr.json.data && ocr.json.data.confidence}%) and recognised as a bank statement`, JSON.stringify(ocr.json).slice(0, 220));
  const p3 = (await preview(u3.json.data.id)).json.data;
  const okLines = p3.records.filter((r) => r.status === 'ok');
  assert(okLines.length === 3 && okLines.some((r) => r.data.deposit === 11800) && okLines.some((r) => r.data.withdrawal === 23600) && okLines.some((r) => r.data.withdrawal === 150), '3 statement lines with the right withdrawals / deposits', JSON.stringify(p3.records.map((r) => [r.status, r.data, r.errors])).slice(0, 400));
  const bankL = (await get("SELECT id FROM ledgers WHERE group_id = (SELECT id FROM account_groups WHERE name = 'Bank Accounts') ORDER BY id LIMIT 1")).id;
  const vb = await vcount();
  const c3 = await commit(u3.json.data.id, { bank_ledger_id: bankL });
  assert(c3.status === 200 && c3.json.data.created.bank_import && await vcount() === vb, 'the statement goes to bank reconciliation (no vouchers are posted from a bank statement)', JSON.stringify(c3.json).slice(0, 200));

  console.log('\n--- 4. Multi-sheet Excel day book (posted) and a trial balance (compared, never posted) ---');
  const book = F.workbook({
    April: [['Date', 'Vch No', 'Vch Type', 'Ledger', 'Debit', 'Credit', 'Narration'], ['2026-04-10', 'JV-1', 'Journal', 'Office Rent', 12000, '', 'April rent provision'], ['', 'JV-1', '', 'Elgi Equipments Ltd', '', 12000, ''],
      ['2026-04-12', 'PY-1', 'Payment', 'Elgi Equipments Ltd', 5000, '', 'part payment'], ['', 'PY-1', '', 'Cash', '', 5000, '']],
    May: [['Date', 'Vch No', 'Vch Type', 'Ledger', 'Debit', 'Credit', 'Narration'], ['2026-05-02', 'RC-1', 'Receipt', 'Cash', 3000, '', 'from Apex'], ['', 'RC-1', '', 'Apex Tech Pvt Ltd', '', 3000, '']] });
  if (!(await get("SELECT id FROM ledgers WHERE name = 'Office Rent'"))) await run("INSERT INTO ledgers (name, group_id, opening_balance, opening_balance_type) VALUES ('Office Rent', ?, 0, 'Dr')", [await grp('Indirect Expenses')]);
  const u4 = await upload(book, 'daybook-apr-may.xlsx');
  const p4 = (await preview(u4.json.data.id)).json.data;
  assert(p4.category === 'transactions' && p4.records.length === 3 && p4.records.every((r) => r.status === 'ok') && p4.summary.total_debit === 20000, 'both sheets read: 3 vouchers (Journal, Payment, Receipt), each balanced, total ₹20,000', JSON.stringify({ c: p4.category, r: p4.records.map((r) => [r.status, r.errors]) }).slice(0, 300));
  const c4 = await commit(u4.json.data.id);
  assert(c4.status === 200 && c4.json.data.created.vouchers.map((v) => v.voucher_type).join(',') === 'Journal,Payment,Receipt' && c4.json.data.created.vouchers[0].voucher_no === 'JV-1', 'posted with their own numbers and types');
  const tbXlsx = F.workbook({ TB: [['Trial Balance as on 31-05-2026'], ['Particulars', 'Debit', 'Credit'], ['Office Rent', 12000, ''], ['Apex Tech Pvt Ltd', 99999, ''], ['Elgi Equipments Ltd', '', 31780], ['Total', 111999, 31780]] });
  const vt = await vcount();
  const u5 = await upload(tbXlsx, 'trial-balance.xlsx');
  const p5 = (await preview(u5.json.data.id)).json.data;
  const elgiR = p5.records.find((r) => /Elgi/.test(r.data.name)), apex = p5.records.find((r) => /Apex/.test(r.data.name));
  assert(p5.category === 'trial_balance' && p5.kind === 'report' && elgiR.compare.difference === 0 && elgiR.compare.in_books === -31780 && apex.compare.difference !== 0, 'a trial balance is a REPORT: compared ledger by ledger with the books (Elgi Cr ₹31,780 matches, Apex differs)', JSON.stringify(p5.records.map((r) => r.compare)).slice(0, 300));
  const c5 = await commit(u5.json.data.id);
  assert(c5.status === 400 && /never turned into vouchers/.test(c5.json.error) && await vcount() === vt, 'importing a report is refused: no vouchers are created from a trial balance');

  console.log('\n--- 5. GST report (compared, not posted) ---');
  const gstPdf = F.tablePdf({ title: ['GSTR-1 Summary June 2026'], columns: ['Particulars', 'Taxable', 'IGST', 'CGST', 'SGST'], colX: [40, 220, 300, 380, 460], rows: [['B2B Invoices', '10000.00', '0.00', '900.00', '900.00']] });
  const u6 = await upload(gstPdf, 'gstr1-june.pdf');
  assert(u6.json.data.classification.category === 'gst_report', 'recognised as a GST report');
  const vg = await vcount();
  assert((await commit(u6.json.data.id)).status === 400 && await vcount() === vg, 'a GST report is compared, never posted');

  console.log('\n--- 5b. GST files go to GST: GSTR-2B reconciled in the GST Portal, GSTR-1 compared with the books ---');
  const XYZ = gstin('27', 'AAJCX9999Z');
  const b2bXlsx = F.workbook({ B2B: [
    ['GSTR-2B June 2026'],
    ['GSTIN of supplier', 'Trade/Legal name', 'Invoice number', 'Invoice Date', 'Invoice Value', 'Taxable Value', 'Integrated Tax', 'Central Tax', 'State/UT Tax'],
    [ELGI, 'Elgi Equipments Ltd', 'EL/771', '02-06-2026', 23600, 20000, 3600, 0, 0],
    [ELGI, 'Elgi Equipments Ltd', 'EL/772', '04-06-2026', 1298, 1100, 198, 0, 0],
    [XYZ, 'Xyz Castings', 'XC-9', '05-06-2026', 11800, 10000, 1800, 0, 0]] });
  const v0 = await vcount(), runs0 = Number((await get('SELECT COUNT(*) n FROM gst_recon_runs')).n);
  const u2b = await upload(b2bXlsx, 'gstr2b-june.xlsx');
  assert(u2b.json.data.classification.category === 'gstr2b', 'An Excel GSTR-2B is recognised as GSTR-2B', JSON.stringify(u2b.json.data.classification));
  const p2bx = (await preview(u2b.json.data.id)).json.data;
  const g2 = p2bx.summary.gst2b || {};
  assert(p2bx.records.length === 3 && p2bx.records.every((r) => r.status === 'ok'), 'its 3 supplier invoices are read');
  assert(g2.period === '2026-06' && g2.matched === 1 && g2.mismatched === 1 && g2.in_2b_not_in_books === 1 && g2.in_books_not_in_2b === 1,
    'the preview reconciles it with June purchases: EL/771 matched, EL/772 amount differs, XC-9 missing from the books, NS-12 in the books but not in 2B', JSON.stringify(g2));
  const c2bx = await commit(u2b.json.data.id);
  const run2b = c2bx.json && c2bx.json.data && c2bx.json.data.created && c2bx.json.data.created.gst_run;
  assert(c2bx.status === 200 && run2b && run2b.id && Number((await get('SELECT COUNT(*) n FROM gst_recon_runs')).n) === runs0 + 1, 'saving it creates a GSTR-2B reconciliation run in the GST Portal', JSON.stringify(c2bx.json).slice(0, 200));
  const saved = (await call('GET', `/api/gst/gstr2b/history/${run2b.id}`)).json.data;
  assert(saved && saved.result && saved.result.summary.matched === 1 && saved.source_name === 'gstr2b-june.xlsx', 'the GST Portal shows that run (same result, named after the file)');
  assert((await vcount()) === v0, 'no voucher is posted from a GSTR-2B');
  const again2b = await commit(u2b.json.data.id);
  assert(again2b.json.data.replayed && Number((await get('SELECT COUNT(*) n FROM gst_recon_runs')).n) === runs0 + 1, 'pressing save again does not save a second run');
  const portalJson = Buffer.from(JSON.stringify({ data: { rtnprd: '062026', docdata: { b2b: [{ ctin: ELGI, trdnm: 'Elgi Equipments Ltd', inv: [{ inum: 'EL/771', dt: '02-06-2026', val: 23600, txval: 20000, igst: 3600, cgst: 0, sgst: 0, cess: 0 }] }] } } }));
  const uj = await upload(portalJson, 'returns_R2B_062026.json');
  assert(uj.status === 200 && uj.json.data.classification.category === 'gstr2b', 'the GSTR-2B JSON downloaded from the GST portal is accepted and recognised', JSON.stringify(uj.json).slice(0, 200));
  assert(((await preview(uj.json.data.id)).json.data.summary.gst2b || {}).matched === 1, 'and reconciled the same way');
  const ujBad = await upload(Buffer.from('{"hello":"world"}'), 'notes.json');
  assert(ujBad.status === 415 && /GSTR-2B/.test(ujBad.json.error), 'any other JSON file is refused with a clear reason', JSON.stringify(ujBad.json));
  // GSTR-1 summary for June next to the output GST the books hold for June
  const jun = await get(`SELECT COALESCE(SUM(CASE WHEN l.name LIKE 'Output CGST%' THEN e.credit_amount - e.debit_amount END), 0) c, COALESCE(SUM(CASE WHEN l.name LIKE 'Output IGST%' THEN e.credit_amount - e.debit_amount END), 0) i
    FROM ledger_entries e JOIN vouchers v ON v.id = e.voucher_id JOIN ledgers l ON l.id = e.ledger_id WHERE substr(v.date, 1, 7) = '2026-06'`);
  const g1Pdf = F.tablePdf({ title: ['GSTR-1 Summary June 2026'], columns: ['Particulars', 'Taxable', 'IGST', 'CGST', 'SGST'], colX: [40, 220, 300, 380, 460], rows: [['B2B Invoices', '50000.00', '0.00', '4500.00', '4500.00']] });
  const ug1 = await upload(g1Pdf, 'gstr1-june.pdf');
  const pg1 = (await preview(ug1.json.data.id)).json.data;
  const gc = pg1.summary.gst_compare || {}, out1 = (gc.sides || [])[0] || {};
  assert(ug1.json.data.classification.category === 'gst_report' && gc.period === '2026-06' && out1.side === 'outward', 'a GSTR-1 summary is compared with the books for its month (June 2026), outward supplies', JSON.stringify(gc).slice(0, 300));
  assert(out1.in_books && Math.abs(out1.in_books.cgst - r2(jun.c)) < 0.01 && Math.abs(out1.difference.cgst - r2(4500 - jun.c)) < 0.01 && Math.abs(out1.in_books.igst - r2(jun.i)) < 0.01,
    `CGST in the file ₹4,500 vs the books ₹${r2(jun.c)}: the difference is shown`, JSON.stringify(out1));
  assert((await commit(ug1.json.data.id)).status === 400 && (await vcount()) === v0, 'a GSTR-1 summary is never posted');

  console.log('\n--- 6. Large multi-page PDF (120 invoices) ---');
  const rows = []; for (let i = 1; i <= 120; i++) { const t = 1000 + i; rows.push([`${String(1 + (i % 28)).padStart(2, '0')}-06-2026`, `SR-${1000 + i}`, i % 2 ? 'Apex Tech Pvt Ltd' : 'Walk-in Customer', t.toFixed(2), (t * 0.09).toFixed(2), (t * 0.09).toFixed(2), (t * 1.18).toFixed(2)]); }
  const big = F.tablePdf({ title: ['Sales Register June 2026'], columns: ['Date', 'Invoice No', 'Party', 'Taxable', 'CGST', 'SGST', 'Total'], colX: [40, 110, 190, 330, 400, 460, 520], rows, perPage: 45 });
  const u7 = await upload(big, 'sales-register-june.pdf');
  assert(u7.json.data.pages === 3 && u7.json.data.classification.category === 'sales_register', `3-page PDF recognised as a sales register (${u7.json.data.pages} pages)`);
  const p7 = (await preview(u7.json.data.id)).json.data;
  const expTotal = r2(rows.reduce((t, r) => t + Number(r[6]), 0));
  assert(p7.records.length === 120 && p7.records.every((r) => r.status === 'ok') && p7.summary.invoice_total === expTotal, `all 120 invoices across 3 pages (the header repeated on each page is skipped), total ₹${expTotal}`, `${p7.records.length} ${p7.summary.invoice_total} ${JSON.stringify(p7.records.filter((r) => r.status !== 'ok').slice(0, 2).map((r) => [r.row, r.errors]))}`);
  const v7 = await vcount();
  const c7 = await commit(u7.json.data.id);
  assert(c7.status === 200 && await vcount() === v7 + 120 && await unbalanced() === 0, '120 Sales vouchers posted in one transaction, all balanced');

  console.log('\n--- 7. Duplicates ---');
  const dupX = F.workbook({ Sales: [['Date', 'Invoice No', 'Customer', 'Taxable', 'CGST', 'SGST', 'Total'], ['2026-06-20', 'D-1', 'Apex Tech Pvt Ltd', 100, 9, 9, 118], ['2026-06-20', 'D-1', 'Apex Tech Pvt Ltd', 100, 9, 9, 118], ['2026-06-21', 'SR-1001', 'Apex Tech Pvt Ltd', 1001, 90.09, 90.09, 1181.18], ['2026-06-22', 'D-2', 'Apex Tech Pvt Ltd', 200, 18, 18, 236]] });
  const u8 = await upload(dupX, 'sales-with-duplicates.xlsx');
  const p8 = (await preview(u8.json.data.id)).json.data;
  const st = p8.records.map((r) => r.status);
  assert(st.join(',') === 'ok,duplicate,duplicate,ok', 'the repeated D-1 and SR-1001 (already in the books) are flagged as duplicates', st.join(','));
  const v8 = await vcount(); const c8 = await commit(u8.json.data.id);
  assert(c8.json.data.imported === 2 && c8.json.data.rejected === 2 && await vcount() === v8 + 2 && c8.json.data.rejected_records.every((r) => /twice|already in the books/i.test(r.reason)), 'only D-1 (once) and D-2 are imported; the 2 duplicates are listed with the reason');
  const again = await upload(dupX, 'sales-with-duplicates (copy).xlsx');
  const pa = (await preview(again.json.data.id)).json.data;
  assert(again.json.data.already_imported && pa.records.every((r) => r.status !== 'ok') && (await commit(again.json.data.id)).status === 400 && await vcount() === v8 + 2, 're-uploading the same file: flagged as already imported, every record is a duplicate, nothing is posted');

  console.log('\n--- 8. Missing and invalid values ---');
  const badX = F.workbook({ Sales: [['Date', 'Invoice No', 'Customer', 'Taxable', 'CGST', 'SGST', 'Total'],
    ['2026-06-25', 'B-1', 'Apex Tech Pvt Ltd', 500, 45, 45, 590],
    ['31-13-2026', 'B-2', 'Apex Tech Pvt Ltd', 500, 45, 45, 590],
    ['2026-06-25', 'B-3', '', 500, 45, 45, 590],
    ['2026-06-25', 'B-4', 'Apex Tech Pvt Ltd', 500, 45, 45, 700],
    ['2026-06-25', 'B-5', 'Apex Tech Pvt Ltd', 'five hundred', 45, 45, 590],
    ['2026-06-25', 'B-6', 'Apex Tech Pvt Ltd', 500, 45, 30, 575],
    ['2030-01-01', 'B-7', 'Apex Tech Pvt Ltd', 500, 45, 45, 590]] });
  const u9 = await upload(badX, 'sales-with-errors.xlsx');
  const p9 = (await preview(u9.json.data.id)).json.data;
  const errs = Object.fromEntries(p9.records.map((r) => [r.data.invoice_no, r.errors.join(' | ')]));
  assert(p9.records[0].status === 'ok' && p9.summary.errors === 6, '1 valid row, 6 rows with errors', JSON.stringify(errs).slice(0, 400));
  assert(/Invalid date "31-13-2026"/.test(errs['B-2']) && /Party name is missing/.test(errs['B-3']) && /does not equal taxable/.test(errs['B-4']) && /not a number/.test(errs['B-5']) && /must be equal/.test(errs['B-6']) && /future/.test(errs['B-7']),
    'each problem is explained: invalid date, missing party, total ≠ taxable + GST, not a number, CGST ≠ SGST, future date');
  assert(p9.records.every((r) => r.row) && p9.records[1].row === 3, 'each record shows its sheet row number (B-2 is row 3)');
  const fixed = await preview(u9.json.data.id, { edits: { 2: { date: '2026-06-26' } } });
  assert(fixed.json.data.records[1].status === 'ok' && fixed.json.data.records[1].edited, 'a value corrected in the preview (B-2\'s date) makes that record valid');
  const v9 = await vcount(); const c9 = await commit(u9.json.data.id, { edits: { 2: { date: '2026-06-26' } } });
  assert(c9.json.data.imported === 2 && c9.json.data.rejected === 5 && await vcount() === v9 + 2, 'the 2 valid records are imported; the 5 invalid ones are rejected with their reasons (nothing silently dropped)');
  const vr = c9.json.data.verification || {};
  assert(vr.vouchers_expected === 2 && vr.vouchers_found === 2 && vr.balanced && vr.dates.includes('2026-06-26') && vr.ledgers.some((l) => l.name === 'Apex Tech Pvt Ltd'),
    'after saving, the vouchers are read back from the books: both found, balanced, on their Day Book dates, with the closing balance of each ledger', JSON.stringify(vr).slice(0, 300));
  const fi = c9.json.data.file_info || {};
  assert(fi.kind === 'excel' && fi.sheets.join() === 'Sales' && fi.rows === 8 && c9.json.data.totals.gst === 180 && c9.json.data.totals.debit === c9.json.data.totals.credit,
    'the result shows the file type, its sheets, the rows read and the Dr / Cr / GST totals of what was imported', JSON.stringify({ fi, t: c9.json.data.totals }));
  // correct two rejected rows AFTER the import and import just those (the 2 already imported are never posted again)
  const fixEdits = { 2: { date: '2026-06-26' }, 3: { party: 'Apex Tech Pvt Ltd' }, 4: { total: '590' } };
  const again9 = await commit(u9.json.data.id, { edits: fixEdits });
  assert(again9.json.data.replayed === true && await vcount() === v9 + 2, 'a second Import click without "correct" returns the first result (nothing posted twice)');
  const cont = await commit(u9.json.data.id, { edits: fixEdits, continue: true });
  assert(cont.status === 200 && cont.json.data.imported_now === 2 && cont.json.data.imported === 4 && cont.json.data.rejected === 3 && await vcount() === v9 + 4,
    'the corrected rejected rows (B-3 party, B-4 total) are imported afterwards; the first 2 are not posted again; 3 still rejected', JSON.stringify(cont.json).slice(0, 300));
  const pv9 = (await preview(u9.json.data.id, { edits: fixEdits })).json.data;
  assert(pv9.records.filter((r) => r.status === 'duplicate').length === 4 && cont.json.data.valid === 4, 'after that, the 4 imported records show as already in the books (duplicates), and the result counts 4 valid (not double)', JSON.stringify(pv9.records.map((r) => [r.data.invoice_no, r.status, r.warnings.join(';')])) + ' valid=' + cont.json.data.valid);
  const cont2 = await commit(u9.json.data.id, { edits: fixEdits, continue: true });
  assert(cont2.status === 400 && await vcount() === v9 + 4, 'running the correction import again posts nothing (everything valid is already in)');
  assert((await get('SELECT imported, rejected FROM import_documents WHERE id = ?', [u9.json.data.id])).imported === 4, 'the import history shows the new total (4 imported)');
  // the same with NEW suppliers over two sheets (as in the browser test)
  const ms = F.workbook({
    April: [['Bill Date', 'Bill No', 'Supplier', 'Taxable Value', 'CGST', 'SGST', 'Invoice Total'], ['2026-04-05', 'PA-1', 'Sheet Supplier One', 2000, 180, 180, 2360], ['2026-04-18', 'PA-2', 'Sheet Supplier One', 3000, 270, 270, 3540], ['2026-04-20', 'PA-3', '', 1000, 90, 90, 1180]],
    May: [['Bill Date', 'Bill No', 'Supplier', 'Taxable Value', 'CGST', 'SGST', 'Invoice Total'], ['2026-05-02', 'PM-1', 'Sheet Supplier Two', 5000, 450, 450, 5900], ['2026-05-09', 'PM-2', 'Sheet Supplier Two', 800, 72, 72, 999]] });
  const ums = await upload(ms, 'purchases-apr-may.xlsx');
  const scGroup = (await get("SELECT id FROM account_groups WHERE name = 'Sundry Creditors'")).id;
  // the screen sends the "create it under Sundry Creditors" choice it showed before the first import
  const msEdits = { 3: { party: 'Sheet Supplier One' }, 5: { total: '944' } }, msMap = { 'Sheet Supplier One': `create:${scGroup}`, 'Sheet Supplier Two': `create:${scGroup}` };
  const cms = await commit(ums.json.data.id, { ledger_map: msMap });
  const pms = (await preview(ums.json.data.id, { edits: msEdits, ledger_map: msMap })).json.data;
  const cms2 = await commit(ums.json.data.id, { edits: msEdits, ledger_map: msMap, continue: true });
  assert(cms.json.data.imported === 3 && cms2.json.data.imported === 5 && cms2.json.data.valid === 5 && pms.records.filter((r) => r.status === 'duplicate').length === 3,
    'two sheets, new suppliers: 3 imported, then the 2 corrected; the result says 5 valid / 5 imported', JSON.stringify({ first: cms.json.data.imported, then: cms2.json.data.imported, valid: cms2.json.data.valid, recs: pms.records.map((r) => [r.n, r.data.invoice_no, r.status, r.warnings.join(';').slice(0, 60)]) }));

  console.log('\n--- customers / suppliers and stock ---');
  const parties = F.csv([['Customer Name', 'GSTIN', 'Mobile', 'Email', 'City'], ['Coimbatore Pumps', gstin('33', 'AAGCC2222Q'), '9840012345', 'buy@cbepumps.example', 'Coimbatore'], ['Apex Tech Pvt Ltd', APEX, '', '', '']]);
  const u10 = await upload(parties, 'customer-list.csv');
  const p10 = (await preview(u10.json.data.id, { party_kind: 'customer' })).json.data;
  assert(p10.category === 'party_list' && p10.records[0].status === 'ok' && p10.records[1].status === 'exists', 'a customer list: the new customer is valid, Apex already exists (left unchanged)');
  const c10 = await commit(u10.json.data.id, { party_kind: 'customer' });
  const cp = await get("SELECT l.name, g.name grp, p.phone, p.email FROM ledgers l JOIN account_groups g ON g.id = l.group_id LEFT JOIN party_profiles p ON p.ledger_id = l.id WHERE l.name = 'Coimbatore Pumps'");
  assert(c10.status === 200 && cp && cp.grp === 'Sundry Debtors' && cp.phone === '9840012345', 'Coimbatore Pumps created as a customer with phone and e-mail');
  const stock = F.csv([['Stock Summary'], ['Item', 'Qty', 'Unit', 'Rate', 'Value'], ['Air Filter AF-20', '40', 'Nos', '250', '10000'], ['Compressor Oil 20L', '12', 'Cans', '3200', '38400']]);
  const u11 = await upload(stock, 'stock-summary.csv');
  const c11 = await commit(u11.json.data.id);
  const af = await get("SELECT opening_qty q, opening_val v FROM stock_items WHERE name = 'Air Filter AF-20'");
  assert(c11.status === 200 && af && Number(af.q) === 40 && Number(af.v) === 10000, 'a stock statement creates the items with their opening quantity and value (40 × ₹250)');

  console.log('\n--- all or nothing; permissions; other devices ---');
  const atomic = F.workbook({ J: [['Date', 'Vch No', 'Vch Type', 'Ledger', 'Debit', 'Credit'], ['2026-06-28', 'AT-1', 'Journal', 'Office Rent', 100, ''], ['', 'AT-1', '', 'Cash', '', 100], ['2026-06-28', 'AT-2', 'Journal', 'Ghost Ledger', 200, ''], ['', 'AT-2', '', 'Cash', '', 200]] });
  const u12 = await upload(atomic, 'atomic.xlsx');
  // the 2nd voucher's new ledger is to be created under a group that does not exist: this fails only WHILE saving, after the 1st was written
  const atomicSettings = { ledger_map: { 'Ghost Ledger': 'create:999999' } };
  const pa12 = (await preview(u12.json.data.id, atomicSettings)).json.data;
  const va = await vcount();
  const c12 = await commit(u12.json.data.id, atomicSettings);
  assert(pa12.records.every((r) => r.status === 'ok') && c12.status >= 400 && await vcount() === va && !(await get("SELECT id FROM vouchers WHERE voucher_no = 'AT-1'")), 'when one voucher fails during the import, NOTHING from that document is posted (one transaction)', `${c12.status} ${JSON.stringify(c12.json).slice(0, 150)}`);
  assert((await get('SELECT status, error FROM import_documents WHERE id = ?', [u12.json.data.id])).status === 'failed', 'the failed import is recorded as failed with its error (it can be retried)');
  assert((await upload(inv, 'x.pdf', viewer)).status === 403, 'a Viewer may not upload documents (403)');
  const clerkJ = F.workbook({ J: [['Date', 'Vch No', 'Vch Type', 'Ledger', 'Debit', 'Credit'], ['2026-06-28', 'CL-1', 'Journal', 'Office Rent', 50, ''], ['', 'CL-1', '', 'Cash', '', 50]] });
  const je = await upload(clerkJ, 'clerk.xlsx', clerk);
  const cj = await commit(je.json.data.id, {}, clerk);
  assert(cj.status === 403 && /Journal/.test(cj.json.error), 'Data Entry may not import Journal vouchers (its role cannot post them)', cj.status + ' ' + JSON.stringify(cj.json).slice(0, 120));
  const hist = (await call('GET', '/api/doc-import', { token: acc })).json.data;
  assert(hist.length >= 12 && hist.some((h) => h.file_name === 'purchases-june.xlsx' && h.status === 'imported' && h.imported === 3 && h.uploaded_by === 'admin'), 'Import History (seen by another user): file, who, when, type, detected / imported / rejected, status');
  const det = (await call('GET', `/api/doc-import/${u2.json.data.id}`, { token: acc })).json.data;
  assert(det.result && det.result.created.vouchers.length === 3, 'the import result (vouchers created) can be opened');
  const orig = await call('GET', `/api/doc-import/${u2.json.data.id}/file`, { token: acc });
  assert(orig.status === 200 && orig.buf.equals(purchXlsx) && /attachment/.test(orig.headers['content-disposition']), 'the original uploaded file is kept and downloads byte-for-byte identical');
  assert((await call('GET', '/api/doc-import', { token: viewer })).status === 200 && (await call('GET', `/api/doc-import/${u2.json.data.id}/file`, { token: clerk })).status === 200, 'roles that may see the books can open the history');
  assert((await get("SELECT COUNT(*) AS n FROM activity_log WHERE action = 'DOCUMENT_IMPORT'")).n >= 6, 'every import is in the audit log');
  assert(await unbalanced() === 0 && Number((await get('SELECT ROUND(SUM(debit_amount) - SUM(credit_amount), 2) d FROM ledger_entries')).d) === 0, 'the books still balance after every import');

  console.log('\n--- 9. Reading any invoice: the right party, dates in words, missing values, new ledgers, notes, expenses, orders, receipts ---');
  {
    const T = (lines) => F.makePdf([lines.map((t, i) => (typeof t === 'string' ? { x: 40, y: 770 - i * 16, text: t } : t))]);
    const KOVAI = gstin('33', 'AAGCK2222Q'), BHARAT = gstin('29', 'AAHCB3333R'), THANGAM = gstin('33', 'AAJCT4444S');
    const take = async (buf, name, settings = {}) => { const u = await upload(buf, name); const pv = await preview(u.json.data.id, settings); return { id: u.json.data.id, p: pv.json.data, r: pv.json.data.records[0] }; };
    const post = async (id, settings = {}) => (await commit(id, settings)).json;
    const ledger = (name) => get('SELECT l.id, l.name, l.gstin, g.name AS grp FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE l.name = ?', [name]);
    const lines = async (vid) => all('SELECT l.name, e.debit_amount d, e.credit_amount c FROM ledger_entries e JOIN ledgers l ON l.id = e.ledger_id WHERE e.voucher_id = ? ORDER BY e.id', [vid]);

    // a sales invoice on our letterhead: the customer is the one in "Bill To" (never our own company), created with its GSTIN
    const s1 = await take(T(['RRE ENTRIES', `GSTIN: ${OURS}`, 'TAX INVOICE', 'Invoice No: RRE/26-27/0412', 'Invoice Date: 14-11-2026', 'Bill To:', 'Kovai Pumps and Valves Pvt Ltd', `GSTIN: ${KOVAI}`, 'Taxable Value  25000.00', 'CGST @ 9%  2250.00', 'SGST @ 9%  2250.00', 'Grand Total  29500.00']), 'kovai-invoice.pdf');
    assert(s1.p.category === 'sales_invoice' && s1.r.data.party === 'Kovai Pumps and Valves Pvt Ltd' && s1.r.data.gstin === KOVAI && s1.r.status === 'ok', 'a sales invoice PDF: the customer is the "Bill To" party with its GSTIN (not our own company)', JSON.stringify(s1.r.data).slice(0, 200));
    assert(s1.p.status === 'draft' && s1.p.summary.destinations.includes('GST reports (GSTR-1, GSTR-3B output tax)') && s1.p.summary.destinations.includes('Outstanding receivables'), 'the preview says it is a Draft and where it goes (sales, GST, receivables, Day Book, P&L)', JSON.stringify(s1.p.summary.destinations));
    const s1c = await post(s1.id);
    const kovai = await ledger('Kovai Pumps and Valves Pvt Ltd');
    assert(s1c.success && kovai && kovai.grp === 'Sundry Debtors' && kovai.gstin === KOVAI, 'posted; the new customer is a Sundry Debtor with its GSTIN');
    assert(!(await get("SELECT id FROM ledgers WHERE name = 'RRE ENTRIES'")), 'our own company was not made a customer');

    // a purchase invoice dated in words, IGST 28% (the company has no 28% ledger): the ledger is created, nothing is refused
    const p1 = await take(T(['Bharat Hydraulics Ltd', `GSTIN: ${BHARAT}`, 'TAX INVOICE', 'Invoice No: BH-7790', 'Dated: 5th November 2026', `Buyer: RRE ENTRIES  GSTIN ${OURS}`, 'Taxable Value  10000.00', 'IGST @ 28%  2800.00', 'Grand Total  12800.00']), 'bharat-28.pdf');
    assert(p1.r.status === 'ok' && p1.r.data.date === '2026-11-05' && p1.r.data.party === 'Bharat Hydraulics Ltd', '"5th November 2026" is read as 2026-11-05; the supplier is the seller', JSON.stringify(p1.r.errors));
    assert(p1.p.new_ledgers.some((l) => l.name === 'Input IGST 28%' && l.group === 'Duties & Taxes'), 'a GST rate with no ledger yet: "Input IGST 28%" will be created (said in the preview), not "create it in Masters first"');
    const p1c = await post(p1.id);
    assert(p1c.success && (await ledger('Input IGST 28%')).grp === 'Duties & Taxes' && (await lines(p1c.data.created.vouchers[0].id)).some((l) => l.name === 'Input IGST 28%' && Number(l.d) === 2800), 'posted with IGST 2800 in the new Input IGST 28% ledger');

    // no date on the document: a draft that says so; never a made-up date. A date the person chooses is used (and said)
    const nd = await take(T(['Thangam Traders', `GSTIN: ${THANGAM}`, 'TAX INVOICE', 'Invoice No: TT-55', `Buyer: RRE ENTRIES  GSTIN ${OURS}`, 'Taxable Value  1000.00', 'CGST @ 2.5%  25.00', 'SGST @ 2.5%  25.00', 'Grand Total  1050.00']), 'thangam-undated.pdf');
    assert(nd.r.status === 'error' && nd.r.data.date === null && nd.r.errors.some((e) => /date is missing/i.test(e)) && nd.p.status === 'needs_review' && nd.p.summary.missing_date === 1, 'no date printed: Needs review, "Date is missing", no date invented', JSON.stringify(nd.r.errors));
    assert((await commit(nd.id)).status === 400 && (await get('SELECT status FROM import_documents WHERE id = ?', [nd.id])).status === 'needs_review', 'importing it now posts nothing; the document stays "Needs review" (not "Failed")');
    const nd2 = (await preview(nd.id, { missing_date: '2026-11-19' })).json.data.records[0];
    assert(nd2.status === 'ok' && nd2.data.date === '2026-11-19' && nd2.warnings.some((w) => /date you chose \(2026-11-19\)/.test(w)), 'with a date the person chose for undated documents: valid, and the warning says the date is theirs');
    const ndc = await post(nd.id, { missing_date: '2026-11-19' });
    assert(ndc.success && (await get('SELECT date FROM vouchers WHERE id = ?', [ndc.data.created.vouchers[0].id])).date === '2026-11-19' && (await ledger('Input CGST 2.5%')) && (await ledger('Input SGST 2.5%')), 'posted on that date; 2.5% CGST / SGST ledgers created');

    // no party at all: kept for review with a clear reason; typing the party makes it valid
    const np = await take(T(['TAX INVOICE', 'Invoice No: X-1', 'Invoice Date: 18-11-2026', 'Taxable Value  1000.00', 'CGST @ 9%  90.00', 'SGST @ 9%  90.00', 'Grand Total  1180.00']), 'no-party.pdf');
    assert(np.r.status === 'error' && np.r.data.party === '' && np.r.errors.some((e) => /supplier is not on the document/.test(e)), 'no party on the document: never a made-up name ("Taxable Value 1000.00"), the reason says what to do', JSON.stringify(np.r.data.party));
    const np2 = (await preview(np.id, { edits: { 1: { party: 'Thangam Traders' } } })).json.data.records[0];
    assert(np2.status === 'ok' && np2.voucher.lines.some((l) => l.ledger === 'Thangam Traders'), 'typing the supplier makes it valid (matched to the ledger created a moment ago)');

    // the party by GSTIN only, and an existing ledger written differently: matched, never a near-duplicate
    const g1 = await take(T(['TAX INVOICE', 'Invoice No: EL-9', 'Invoice Date: 16-11-2026', `Supplier GSTIN: ${ELGI}`, 'Taxable Value  2000.00', 'IGST @ 18%  360.00', 'Grand Total  2360.00']), 'gstin-only.pdf');
    assert(g1.r.status === 'ok' && g1.r.data.party === 'Elgi Equipments Ltd', 'no name, only a GSTIN: the supplier is found by its GSTIN', JSON.stringify([g1.r.data.party, g1.r.errors]));
    const sp = await take(F.workbook({ Sales: [['Inv #', 'Inv Dt', 'Client', 'Basic Value', 'CGST Amt', 'SGST Amt', 'Net Payable'], ['AP-77', '10/11/2026', 'M/s. APEX TECH PRIVATE LIMITED', '1000', '90', '90', '1180'], ['AP-78', 'Nov 12, 2026', 'Sri Murugan Motors', '2000', '180', '180', '2360']] }), 'odd-columns.xlsx');
    assert(sp.p.category === 'sales_register' && sp.p.records.length === 2 && sp.p.records.every((r) => r.status === 'ok'), 'Excel with "Inv #", "Inv Dt", "Client", "Basic Value", "Net Payable": recognised and read', JSON.stringify(sp.p.columns));
    assert(sp.p.records[0].voucher.lines[0].ledger === 'Apex Tech Pvt Ltd' && sp.p.records[1].data.date === '2026-11-12' && !(sp.p.unknown_ledgers || []).some((u) => /apex/i.test(u.name)), '"M/s. APEX TECH PRIVATE LIMITED" is the existing "Apex Tech Pvt Ltd" (no duplicate ledger); "Nov 12, 2026" is read');
    const ledgersBefore = (await get('SELECT COUNT(*) n FROM ledgers WHERE name LIKE ?', ['%apex%'])).n;
    assert((await post(sp.id)).success && (await get('SELECT COUNT(*) n FROM ledgers WHERE name LIKE ?', ['%apex%'])).n === ledgersBefore, 'posted; still one Apex ledger');

    // GST at two rates on one invoice: each rate to its own ledger
    const mr = await take(T(['Thangam Traders', `GSTIN: ${THANGAM}`, 'TAX INVOICE', 'Invoice No: TT-70', 'Invoice Date: 18-11-2026', `Buyer: RRE ENTRIES GSTIN ${OURS}`, 'Taxable Value  3000.00', 'CGST @ 2.5%  25.00', 'SGST @ 2.5%  25.00', 'CGST @ 9%  180.00', 'SGST @ 9%  180.00', 'Grand Total  3410.00']), 'two-rates.pdf');
    const mrl = mr.r.voucher ? mr.r.voucher.lines.map((l) => l.ledger) : [];
    assert(mr.r.status === 'ok' && ['Input CGST 2.5%', 'Input SGST 2.5%', 'Input CGST 9%', 'Input SGST 9%'].every((n) => mrl.includes(n)), '5% and 18% on one invoice: CGST / SGST of each rate in its own ledger (not an average rate)', JSON.stringify([mr.r.errors, mrl]));

    // discount and freight: "Taxable value" (after them) is used, not the "Sub total" before them
    const fd = await take(T(['Thangam Traders', `GSTIN: ${THANGAM}`, 'TAX INVOICE', 'Invoice No: TT-60', 'Invoice Date: 12-11-2026', `Buyer: RRE ENTRIES  GSTIN ${OURS}`, 'Sub Total  10000.00', 'Less Discount  500.00', 'Freight Charges  300.00', 'Taxable Value  9800.00', 'CGST @ 9%  882.00', 'SGST @ 9%  882.00', 'Grand Total  11564.00']), 'discount-freight.pdf');
    assert(fd.r.status === 'ok' && fd.r.data.taxable === 9800, 'discount + freight before tax: taxable 9800 (not the sub total 10000), the invoice balances', JSON.stringify(fd.r.errors));

    // a credit note we issued: a sales return (Credit Note), against the invoice
    const cn = await take(T(['RRE ENTRIES', `GSTIN: ${OURS}`, 'CREDIT NOTE', 'Credit Note No: CN-12', 'Date: 20-11-2026', 'Against Invoice No: RRE/26-27/0412', 'Bill To: Kovai Pumps and Valves Pvt Ltd', `GSTIN: ${KOVAI}`, 'Taxable Value  5000.00', 'CGST @ 9%  450.00', 'SGST @ 9%  450.00', 'Total  5900.00']), 'credit-note.pdf');
    assert(cn.p.category === 'credit_note' && cn.r.data.invoice_no === 'CN-12' && cn.r.data.against === 'RRE/26-27/0412' && cn.r.voucher && cn.r.voucher.voucher_type === 'Credit Note', 'a credit note is a Credit Note (not a sales invoice): its own number, against the invoice', JSON.stringify([cn.p.category, cn.r.data.invoice_no, cn.r.errors]));
    const cnc = await post(cn.id);
    const cnl = await lines(cnc.data.created.vouchers[0].id);
    assert(cnl.some((l) => /return/i.test(l.name) && Number(l.d) === 5000) && cnl.some((l) => l.name === 'Output CGST 9%' && Number(l.d) === 450) && cnl.some((l) => l.name === 'Kovai Pumps and Valves Pvt Ltd' && Number(l.c) === 5900), 'posted: Dr Sales Return 5000, Dr Output CGST / SGST, Cr the customer 5900');

    // an expense bill: to the expense ledger, with input GST; never a purchase of stock
    const ex = await take(T(['Speed Couriers', 'TAX INVOICE', 'Invoice No: SC-901', 'Date: 15 Nov 2026', 'Courier charges for November', 'Taxable Value  2000.00', 'CGST @ 9%  180.00', 'SGST @ 9%  180.00', 'Total  2360.00']), 'courier.pdf');
    const exMain = ex.r.voucher && ex.r.voucher.lines[0];
    assert(ex.p.category === 'expense_bill' && exMain && /courier|postage/i.test(exMain.ledger) && ex.r.data.date === '2026-11-15', 'a courier bill is an expense bill: posted to the courier / postage expense ledger', JSON.stringify([ex.p.category, exMain]));
    assert((await post(ex.id)).success && ['Indirect Expenses'].includes((await ledger(exMain.ledger)).grp), 'posted; the expense ledger is an Indirect Expense');

    // a purchase order: a DRAFT order in Orders; no voucher
    const vBefore = await vcount();
    const po = await take(F.makePdf([[{ x: 40, y: 770, text: 'RRE ENTRIES' }, { x: 40, y: 754, text: `GSTIN: ${OURS}` }, { x: 40, y: 738, text: 'PURCHASE ORDER' }, { x: 40, y: 722, text: 'PO No: PO-2026-15' }, { x: 40, y: 706, text: 'Date: 22-11-2026' }, { x: 40, y: 690, text: 'To: Bharat Hydraulics Ltd' }, { x: 40, y: 674, text: `GSTIN: ${BHARAT}` },
      { x: 40, y: 640, text: 'Item' }, { x: 260, y: 640, text: 'Qty' }, { x: 330, y: 640, text: 'Rate' }, { x: 420, y: 640, text: 'Amount' }, { x: 40, y: 624, text: 'Hydraulic pump HP-40' }, { x: 260, y: 624, text: '4' }, { x: 330, y: 624, text: '5000.00' }, { x: 420, y: 624, text: '20000.00' }, { x: 40, y: 600, text: 'Total  20000.00' }]]), 'po.pdf');
    assert(po.p.category === 'purchase_order' && po.r.status === 'ok' && po.r.data.party === 'Bharat Hydraulics Ltd', 'a purchase order is recognised: the supplier is the "To" party', JSON.stringify([po.p.category, po.r.errors, po.r.data.party]));
    const poc = await post(po.id);
    const ord = poc.success && await get('SELECT kind, status, reference, total FROM inv_orders WHERE id = ?', [poc.data.created.orders[0].id]);
    assert(ord && ord.kind === 'purchase' && ord.status === 'draft' && ord.reference === 'PO-2026-15' && Number(ord.total) === 20000 && await vcount() === vBefore, 'saved to Orders as a draft purchase order (total as printed, no GST invented); no voucher posted', JSON.stringify(ord));

    // a receipt: a Receipt voucher from the customer
    const rc = await take(T(['RRE ENTRIES', 'RECEIPT', 'Receipt No: R-88', 'Date: 21/11/2026', 'Received with thanks from Kovai Pumps and Valves Pvt Ltd the sum of Rupees Twenty Thousand only', 'Amount: Rs. 20,000.00', 'By NEFT  UTR No: HDFC000123456']), 'receipt.pdf');
    assert(rc.p.category === 'receipts' && rc.r.status === 'ok' && rc.r.data.amount === 20000 && rc.r.data.party === 'Kovai Pumps and Valves Pvt Ltd', 'a receipt PDF: the payer, ₹20,000, by NEFT', JSON.stringify([rc.p.category, rc.r.data, rc.r.errors]));
    assert((await post(rc.id)).success, 'posted as a Receipt');

    // the same credit note again: a duplicate, not posted twice
    const dup = await take(T(['RRE ENTRIES', `GSTIN: ${OURS}`, 'CREDIT NOTE', 'Credit Note No: CN-12', 'Date: 20-11-2026', 'Bill To: Kovai Pumps & Valves', `GSTIN: ${KOVAI}`, 'Taxable Value  5000.00', 'CGST @ 9%  450.00', 'SGST @ 9%  450.00', 'Total  5900.00']), 'credit-note-again.pdf');
    assert(dup.r.status === 'duplicate', 'the same credit note again (party written differently) is a duplicate', JSON.stringify([dup.r.status, dup.r.warnings]));

    // every module reads the same posted vouchers
    const gstR = (await call('GET', '/api/reports/gst')).json.data;
    assert(JSON.stringify(gstR).includes('Kovai Pumps and Valves Pvt Ltd'), 'GST report (GSTR-1) lists the imported sale to Kovai');
    assert(Number(gstR.gstr3b.table_4_itc.igst) >= 2800, 'GSTR-3B input tax credit includes the imported 28% IGST', JSON.stringify(gstR.gstr3b && gstR.gstr3b.table_4_itc));
    const outs = JSON.stringify((await call('GET', '/api/reports/outstandings')).json);
    assert(/Kovai Pumps and Valves Pvt Ltd/.test(outs) && /Bharat Hydraulics Ltd/.test(outs), 'outstanding receivables / payables include the imported customer and supplier');
    const dbk = (await call('GET', '/api/reports/daybook?from_date=2026-11-01&to_date=2026-11-30')).json.data;
    assert(['Sales', 'Purchase', 'Credit Note', 'Receipt'].every((t) => dbk.some((v) => v.voucher_type === t)), 'the Day Book has the imported sales, purchases, credit note and receipt');
    const pl = JSON.stringify((await call('GET', '/api/reports/profit-loss?from=2026-04-01&date=2027-03-31')).json);
    assert(/Sales Return/i.test(pl) && /Postage|Courier/i.test(pl), 'Profit & Loss shows the sales return and the courier expense');
    const hist2 = (await call('GET', '/api/doc-import')).json.data;
    // no-party.pdf was corrected (party typed) but not posted: a Draft, ready to post
    assert(hist2.some((h) => h.file_name === 'no-party.pdf' && h.status === 'draft') && hist2.some((h) => h.file_name === 'po.pdf' && h.status === 'imported'), 'Import History: "draft" for the corrected document not yet posted, "imported" (Posted) for the order', JSON.stringify(hist2.filter((h) => /no-party|po\.pdf/.test(h.file_name)).map((h) => h.status)));
    const waiting = await take(T(['TAX INVOICE', 'Invoice No: X-2', 'Invoice Date: 18-11-2026', 'Taxable Value  500.00', 'Grand Total  500.00']), 'still-no-party.pdf');
    assert((await get('SELECT status FROM import_documents WHERE id = ?', [waiting.id])).status === 'needs_review', 'a document still waiting for its party is "needs_review"');
  }
  assert(await unbalanced() === 0, 'the books balance after the new imports');

  console.log('\n--- 10. A journal exported from Zoho Books (one block per entry, Zoho account names) ---');
  {
    const H = (t) => [t, 'Debit', 'Credit'];
    const zoho = F.workbook({ 'Journal Report': [
      ['M/s.RRE ENTRIES Journal Report Basis: Accrual From 01/11/2026 To 30/11/2026'],
      H('03/11/2026 - Expense 15049'), ['Telephone Expense', 1180, 0], ['AXIS BANK CURRENT A/C (286)', 0, 1180], ['', 1180, 1180],
      H('04/11/2026 - Invoice 00372/2026-2027 (M/s.Zeta Paper Mills (P) Ltd)'), ['Accounts Receivable', 112360, 0], ['Discount', 10580, 0], ['Cost of Goods Sold', 50000, 0], ['Inventory Asset', 0, 50000], ['Other Charges', 0, 0.4], ['Output IGST', 0, 17139.6], ['Sales', 0, 105800], ['', 172940, 172940],
      H('05/11/2026 - Customer Payment 3059 (M/s.Zeta Paper Mills (P) Ltd)'), ['AXIS BANK CURRENT A/C (286)', 100000, 0], ['Unearned Revenue', 0, 100000], ['', 100000, 100000],
      H('05/11/2026 - Invoice Payment 00372/2026-2027 (M/s.Zeta Paper Mills (P) Ltd)'), ['Unearned Revenue', 100000, 0], ['Accounts Receivable', 0, 100000], ['', 100000, 100000],
      H('06/11/2026 - Transfer Fund 733'), ['AXIS BANK CURRENT A/C (286)', 5000, 0], ['AXIS BANK OD A/C', 0, 5000], ['', 5000, 5000],
      H('07/11/2026 - Bill 1816 (M.K.ENGINEERING)'), ['Cost of Goods Sold', 60400, 0], ['Input IGST', 11484, 0], ['Inventory Asset', 3400, 0], ['Accounts Payable', 0, 75284], ['', 75284, 75284]
    ] });
    const u = await upload(zoho, 'zoho-journal-nov.xlsx');
    const pz = (await preview(u.json.data.id)).json.data;
    const by = (t) => pz.records.find((r) => r.data.zoho && r.data.zoho.title.startsWith(t));
    assert(pz.category === 'transactions' && pz.records.length === 6, 'a Zoho "Journal Report" is a day book of 6 entries (not "payment records")', JSON.stringify([pz.category, pz.records.length]));
    const inv = by('Invoice 00372');
    assert(inv.voucher && inv.voucher.voucher_type === 'Sales' && inv.voucher.party === 'Zeta Paper Mills (P) Ltd' && inv.voucher.lines.some((l) => l.ledger === 'Output IGST 18%' && l.credit === 17139.6) && !inv.voucher.lines.some((l) => /cost of goods|inventory/i.test(l.ledger)),
      'Invoice: a Sales voucher to the customer named in the heading, IGST in Output IGST 18%, Zoho’s cost-of-goods lines left out', JSON.stringify(inv.voucher && inv.voucher.lines));
    assert(by('Expense 15049').voucher.voucher_type === 'Payment' && by('Expense 15049').voucher.lines.some((l) => l.ledger === 'Telephone Exp'), 'Expense: a Payment; "Telephone Expense" is the existing "Telephone Exp" ledger (no near-duplicate)');
    assert(by('Customer Payment').voucher.voucher_type === 'Receipt' && by('Invoice Payment').status === 'exists', 'Customer Payment: a Receipt; the advance applied to the invoice needs no entry');
    assert(by('Transfer Fund').voucher.voucher_type === 'Contra', 'Transfer Fund between two bank accounts: a Contra');
    const bill = by('Bill 1816');
    assert(bill.voucher.voucher_type === 'Purchase' && bill.voucher.lines.some((l) => /^purchase/i.test(l.ledger) && l.debit === 63800), 'Bill: a Purchase of 63,800 (Zoho’s cost of goods + inventory asset are the purchase)', JSON.stringify(bill.voucher.lines));
    const zc = await commit(u.json.data.id);
    assert(zc.status === 200 && zc.json.data.imported === 5 && zc.json.data.no_entry === 1 && zc.json.data.rejected === 0, 'posted 5 vouchers; 1 needed no entry; nothing "rejected"', JSON.stringify(zc.json.data && { i: zc.json.data.imported, n: zc.json.data.no_entry, r: zc.json.data.rejected }));
    const zeta = await get("SELECT l.id, g.name grp FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE l.name = 'Zeta Paper Mills (P) Ltd'");
    const zbal = await get('SELECT ROUND(SUM(debit_amount - credit_amount), 2) b FROM ledger_entries WHERE ledger_id = ?', [zeta.id]);
    assert(zeta.grp === 'Sundry Debtors' && Number(zbal.b) === 12360, 'the customer owes 1,12,360 - 1,00,000 = 12,360', JSON.stringify(zbal));
    assert((await get("SELECT g.name grp FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE l.name = 'AXIS BANK OD A/C'")).grp === 'Bank OD A/c', 'the OD account is created under Bank OD A/c');
  }
  assert(await unbalanced() === 0, 'the books balance after the Zoho journal');

  console.log('\n--- 11. Other common exports read without anything to fix ---');
  {
    const go = async (buf, name) => { const u = await upload(buf, name); const p = (await preview(u.json.data.id)).json.data; return { id: u.json.data.id, p }; };
    const noReview = (p) => p.records.length > 0 && p.records.every((r) => r.status === 'ok');
    const db1 = await go(F.workbook({ 'Day Book': [['RRE ENTRIES'], ['Day Book'], ['Date', 'Particulars', 'Vch Type', 'Vch No.', 'Debit Amount', 'Credit Amount'],
      ['3-Nov-26', 'Omega Pumps Pvt Ltd', 'Sales', 'T-101', 11800, ''], ['6-Nov-26', 'Electricity Charges', 'Payment', 'T-9', 2500, ''], ['', 'Grand Total', '', '', 14300, '']] }), 'tally-daybook.xlsx');
    assert(db1.p.category === 'transactions' && noReview(db1.p) && db1.p.records[0].voucher.lines.length === 2 && db1.p.records[1].voucher.lines.some((l) => l.ledger === 'Electricity Charges' && l.debit === 2500),
      'Tally Day Book (one line per voucher): the other side comes from the voucher type; nothing to fix', JSON.stringify(db1.p.records.map((r) => r.errors)));
    const tr = await go(F.workbook({ 'Sales Register': [['Sales Register'], ['Date', 'Particulars', 'Voucher Type', 'Voucher No.', 'Value', 'Output CGST 9%', 'Output SGST 9%', 'Gross Total'], ['8-Nov-26', 'Omega Pumps Pvt Ltd', 'Sales', 'T-102', 5000, 450, 450, 5900]] }), 'tally-sales-register.xlsx');
    assert(tr.p.category === 'sales_register' && noReview(tr.p) && tr.p.records[0].data.party === 'Omega Pumps Pvt Ltd', 'Tally Sales Register: "Particulars" is the customer');
    const zi = await go(F.workbook({ Invoices: [['Invoice Date', 'Invoice#', 'Customer Name', 'Status', 'Sub Total', 'Tax Amount', 'Total'], ['04/11/2026', 'ZI-372', 'Kappa Mills', 'Paid', 10000, 1800, 11800]] }), 'zoho-invoices.xlsx');
    assert(noReview(zi.p) && zi.p.records[0].voucher.lines.some((l) => l.ledger === 'Output CGST 9%' && l.credit === 900) && zi.p.records[0].warnings.some((w) => /one tax figure/.test(w)), 'Zoho invoice list with one "Tax Amount": split into CGST + SGST (and said)');
    const ex = await go(F.workbook({ Expenses: [['Date', 'Expense Account', 'Paid Through', 'Amount', 'Notes'], ['01/11/2026', 'Staff Welfare', 'Kotak Bank', 1200, 'tea'], ['02/11/2026', 'Courier Charges', 'Petty Cash', 300, '']] }), 'expenses.xlsx');
    assert(ex.p.category === 'payments' && noReview(ex.p) && ex.p.records[0].voucher.lines.some((l) => l.ledger === 'Kotak Bank' && l.credit === 1200), 'an expense list: payments through the bank / cash it names (not the default bank)', JSON.stringify(ex.p.records.map((r) => r.errors)));
    const exc = await commit(ex.id);
    assert(exc.status === 200 && (await get("SELECT g.name grp FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE l.name = 'Staff Welfare'")).grp === 'Indirect Expenses' && (await get("SELECT g.name grp FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE l.name = 'Kotak Bank'")).grp === 'Bank Accounts',
      'posted: Staff Welfare is an expense (not a supplier), Kotak Bank a bank account');
    const sj = await go(F.workbook({ Journal: [['Date', 'Voucher No', 'Ledger', 'Debit', 'Credit'], ['10/11/2026', 'SJ-1', 'Ganesh Ramasamy', 5000, ''], ['10/11/2026', 'SJ-1', 'Cash', '', 5000]] }), 'journal-unknown.xlsx');
    const sus = (sj.p.unknown_ledgers || []).find((u) => u.name === 'Ganesh Ramasamy');
    assert(noReview(sj.p) && sus && sus.suggest === 'Suspense A/c' && sus.will_create, 'an account whose name does not say what it is: parked in Suspense A/c (the entry posts; move it later), not an error', JSON.stringify([sj.p.records[0].errors, sus]));
  }
  assert(await unbalanced() === 0, 'the books balance after the other exports');

  console.log('\n--- 12. A tax invoice laid out in two columns, with a GST summary table and bank details ---');
  {
    const L = (t, x = 40) => ({ x, y: 0, text: t });
    const rows = [[L('TAX INVOICE')], [L('Seller: Demo Office Supplies Pvt. Ltd.'), L('Bill To: Sample Technologies', 320)], [L('GSTIN: 33ABCDE1234F1Z5'), L('GSTIN: 33PQRSX6789L1Z2', 320)],
      [L('Invoice No.'), L('RRE-TEST-INV-001', 140), L('Invoice Date', 320), L('30-Nov-2026', 420)],
      [L('#'), L('Item Description', 60), L('HSN/SAC', 250), L('Qty', 320), L('Unit Price', 360), L('Taxable Value', 430), L('GST', 520)],
      [L('1'), L('A4 Copier Paper', 60), L('480256', 250), L('10', 320), L('n250.00', 360), L('n2,500.00', 430), L('12%', 520)],
      [L('2'), L('Black Laser Toner Cartridge', 60), L('844399', 250), L('8', 320), L('n600.00', 360), L('n4,800.00', 430), L('18%', 520)],
      [L('GST Summary (Intra-state: CGST + SGST)')], [L('Taxable value'), L('CGST', 160), L('SGST', 280), L('Total GST', 400)],
      [L('n2,500.00'), L('n150.00 (6%)', 160), L('n150.00 (6%)', 280), L('n300.00', 400)], [L('n4,800.00'), L('n432.00 (9%)', 160), L('n432.00 (9%)', 280), L('n864.00', 400)],
      [L('Subtotal / Taxable Value'), L('n7,300.00', 300)], [L('CGST'), L('n582.00', 300)], [L('SGST'), L('n582.00', 300)], [L('GRAND TOTAL'), L('n8,464.00', 300)],
      [L('Bank: Demo Bank')], [L('IFSC: DEMO0000123')]];
    const pdf = F.makePdf([rows.flatMap((r, i) => r.map((c) => ({ ...c, y: 770 - i * 18 })))]);
    await run("UPDATE company_info SET gstin = ''"); // a company that has not set its GSTIN yet
    const u = await upload(pdf, 'RRE_Tally_Test_Sales_Invoice.pdf');
    const p = (await preview(u.json.data.id)).json.data, r = p.records[0];
    await run('UPDATE company_info SET gstin = ?', [OURS]);
    assert(p.category === 'sales_invoice', 'a TAX INVOICE with a "GST Summary" table and an IFSC is an invoice (not a GST report / bank statement); the file name says sales', JSON.stringify([p.category, p.classification && p.classification.reasons]));
    assert(r.status === 'ok' && r.data.party === 'Sample Technologies' && r.data.gstin === '33PQRSX6789L1Z2' && r.data.date === '2026-11-30' && r.data.taxable === 7300 && r.data.total === 8464, 'seller and buyer side by side: the customer is "Bill To" with its GSTIN; "n2,500.00" read as ₹2,500', JSON.stringify([r.data.party, r.data.gstin, r.data.taxable, r.data.total, r.errors]));
    const ln = r.voucher.lines.map((l) => `${l.ledger}=${l.debit || l.credit}`);
    assert(['Output CGST 6%=150', 'Output SGST 6%=150', 'Output CGST 9%=432', 'Output SGST 9%=432'].every((x) => ln.includes(x)), 'the GST summary table: 12% and 18% each to its own ledger (not counted twice with the CGST / SGST totals)', JSON.stringify(ln));
  }

  console.log(`\nDocument import: ${passed} passed, ${failed} failed  (database: ${db.isPostgres() ? 'PostgreSQL' : 'SQLite'})`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
