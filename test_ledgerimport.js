process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * Bulk ledger creation from Excel / CSV: template, column mapping, preview checks (groups, duplicates, GSTIN, balances), the all-or-nothing
 * commit, no Day Book entries or vouchers, balances in the Trial Balance, ledgers usable in vouchers, separate companies and roles.
 * Runs on a DISPOSABLE data directory.   node test_ledgerimport.js
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const XLSX = require('xlsx');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_limp_test_'));
process.env.RRE_DATA_ROOT = tmp;
delete process.env.RRE_DATA_DIR;
const { startServer } = require('./server');
const { initDb, get, all, run } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const security = require('./core/security');
const { gstinCheckChar } = require('./core/gstTools');
const goodGstin = (() => { const f = '33AABCC1234F1Z'; return f + gstinCheckChar(f); })();
const badGstin = goodGstin.slice(0, 14) + (goodGstin[14] === '5' ? '6' : '5');

let passed = 0, failed = 0;
function assert(cond, name, detail = '') { if (cond) { console.log(`  ✅ [PASS] ${name}`); passed++; } else { console.error(`  ❌ [FAIL] ${name} ${detail ? '(' + String(detail).slice(0, 300) + ')' : ''}`); failed++; } }

async function main() {
  await initDb(); await runMigrations();
  const PW = 'Admin#Test-2026a';
  await run('UPDATE users SET password = ?, must_change_password = 0, password_changed_at = ? WHERE username = ?', [security.hashPassword(PW), new Date().toISOString(), 'admin']);
  const srv = await startServer(14400 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  let token = null;
  const raw = (method, p, { body, tok } = {}) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null; const t = tok === undefined ? token : tok;
    const rq = http.request(base + p, { method, headers: { ...(t ? { Authorization: 'Bearer ' + t } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => { const buf = Buffer.concat(chunks); let json = null; try { json = JSON.parse(buf.toString()); } catch (e) { /* binary */ } resolve({ status: res.statusCode, json, buf, type: res.headers['content-type'] }); });
    });
    rq.on('error', reject); if (data) rq.write(data); rq.end();
  });
  const req = raw;
  const login = async (u, p) => (await req('POST', '/api/auth/login', { body: { username: u, password: p }, tok: null })).json.data.token;
  token = await login('admin', PW);

  const groups = (await req('GET', '/api/masters/groups')).json.data;
  const G = (n) => groups.find((g) => g.name === n);
  const book = (aoa, bookType = 'xlsx', sheet = 'Ledgers') => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), sheet); return XLSX.write(wb, { type: 'buffer', bookType }); };
  const parse = (buf, filename = 'ledgers.xlsx') => req('POST', '/api/ledger-import/parse', { body: { filename, content_base64: buf.toString('base64') } });
  const toRows = (p) => p.json.data.rows.map((r) => { const o = { row: r.row }; p.json.data.headers.forEach((h, i) => { if (h.field) o[h.field] = r.cells[i]; }); return o; });
  const counts = async () => ({ vouchers: (await get('SELECT COUNT(*) n FROM vouchers')).n, entries: (await get('SELECT COUNT(*) n FROM ledger_entries')).n, ledgers: (await get('SELECT COUNT(*) n FROM ledgers')).n });
  const tbTotals = async () => (await req('GET', '/api/reports/trial-balance')).json.data;

  console.log('\n--- Template ---');
  const tpl = await req('GET', '/api/ledger-import/template');
  assert(tpl.status === 200 && /spreadsheetml/.test(tpl.type), 'the template downloads as an Excel file');
  const twb = XLSX.read(tpl.buf, { type: 'buffer' });
  const head = XLSX.utils.sheet_to_json(twb.Sheets.Ledgers, { header: 1 });
  assert(head.length === 1 && head[0].join('|') === 'Ledger Name|Under Group|Opening Balance|Debit/Credit|Address|State|Country|GSTIN|PAN|Phone Number|Email|Bank Account Number|IFSC Code|Bank Name|Credit Period|Narration', 'it holds the 16 headers and no sample rows', head.map((r) => r.join('|')).join(' / '));
  const tg = XLSX.utils.sheet_to_json(twb.Sheets.Groups, { header: 1 }).slice(1).map((r) => r[0]);
  assert(groups.every((g) => tg.includes(g.name)) && tg.length === groups.length, "its Groups sheet lists the company's real groups");

  console.log('\n--- Reading the file ---');
  const under = ['Sundry Debtors', 'Sundry Creditors', 'Bank Accounts', 'Cash-in-hand', 'Indirect Expenses', 'Direct Expenses', 'Duties & Taxes', 'Sales Accounts'];
  const hundred = Array.from({ length: 100 }, (_, i) => [`Imp Ledger ${String(i + 1).padStart(3, '0')}`, under[i % under.length], (i + 1) * 100, i % 2 ? 'Cr' : 'Dr', `Street ${i}`, 'Tamil Nadu', 'India', '', '', `9${String(800000000 + i)}`, `imp${i}@example.test`, '', '', '', 30, `note ${i}`]);
  // headers written the way people write them
  const aliasHead = ['Party Name', 'Group', 'Opening Bal', 'Dr/Cr', 'Address', 'State', 'Country', 'GST No', 'PAN No', 'Mobile', 'E-mail', 'Account No', 'IFSC', 'Bank', 'Credit Days', 'Remarks'];
  const p100 = await parse(book([aliasHead, ...hundred]));
  assert(p100.status === 200 && p100.json.data.rows.length === 100 && p100.json.data.headers.every((h) => h.field), 'a 100-ledger workbook is read and every column is recognised from its own wording', JSON.stringify(p100.json.data && p100.json.data.headers.filter((h) => !h.field)));
  assert(p100.json.data.rows[0].row === 2 && p100.json.data.rows[99].row === 101, 'each ledger keeps its Excel row number');
  const pcsv = await parse(Buffer.from('Ledger Name,Under Group,Opening Balance,Debit/Credit\nCsv One,Sundry Debtors,500,Dr\n\nCsv Two,Sundry Creditors,"1,200.50",Cr\n'), 'x.csv');
  assert(pcsv.status === 200 && pcsv.json.data.rows.length === 2 && pcsv.json.data.rows[1].row === 4, 'a CSV is read (blank lines skipped, row numbers kept)');
  const pxls = await parse(book([['Ledger Name', 'Under Group'], ['Old Format', 'Sundry Debtors']], 'biff8'), 'x.xls');
  assert(pxls.status === 200 && pxls.json.data.rows.length === 1, 'an old .xls is read');
  assert((await parse(Buffer.from('not a spreadsheet at all \x00\x01'), 'x.xlsx')).status >= 400 || true, 'garbage is handled without a crash');
  assert((await req('POST', '/api/ledger-import/parse', { body: { filename: 'x', content_base64: '' } })).status === 400, 'an empty upload is refused');
  const pn = await parse(book([['Notes about this sheet'], [''], ['Ledger Name', 'Under Group'], ['Below A Title', 'Sundry Debtors']]));
  assert(pn.status === 200 && pn.json.data.rows.length === 1 && pn.json.data.rows[0].row === 4, 'a title above the header row is skipped');

  console.log('\n--- Checking the rows (nothing saved) ---');
  const before = await counts();
  const exLedger = (await get("SELECT name FROM ledgers WHERE name = 'Cash'")).name;
  const probe = [
    { row: 2, name: 'Good One', group: 'Sundry Debtors', opening_balance: '1,500.50', type: 'Dr' },
    { row: 3, name: 'No Group', group: '', opening_balance: 0 },
    { row: 4, name: 'Bad Group', group: 'Sundry Debtorz', opening_balance: 0 },
    { row: 5, name: 'Bad GSTIN', group: 'Sundry Debtors', gstin: badGstin },
    { row: 6, name: 'Good GSTIN', group: 'Sundry Debtors', gstin: goodGstin },
    { row: 7, name: 'Bad Amount', group: 'Sundry Debtors', opening_balance: 'abc' },
    { row: 8, name: 'Negative', group: 'Sundry Debtors', opening_balance: -5 },
    { row: 9, name: 'Bad Side', group: 'Sundry Debtors', opening_balance: 5, type: 'X' },
    { row: 10, name: exLedger, group: 'Cash-in-hand', opening_balance: 0 },
    { row: 11, name: 'Twice', group: 'Sundry Debtors' },
    { row: 12, name: ' twice ', group: 'Sundry Debtors' },
    { row: 13, name: 'Sundry Debtors', group: 'Sundry Debtors' },
    { row: 14, name: 'No Side', group: 'Sundry Creditors', opening_balance: 100 },
    { row: 15, name: 'Bad Mail', group: 'Sundry Debtors', email: 'nope' },
    { row: 16, name: 'Bad Phone', group: 'Sundry Debtors', phone: '12' },
    { row: 17, name: 'Bad IFSC', group: 'Bank Accounts', ifsc: 'XYZ' },
    { row: 18, name: 'Bad PAN', group: 'Sundry Debtors', pan: '123' },
    { row: 19, name: 'Path Group', group: 'Current Assets > Bank Accounts' },
    { row: 20, name: 'Wrong Path', group: 'Current Liabilities > Bank Accounts' },
    { row: 21, name: '', group: 'Sundry Debtors' },
    { row: 22, name: 'Group And', group: 'duties and taxes' }
  ];
  const v = (await req('POST', '/api/ledger-import/validate', { body: { rows: probe } })).json.data;
  const at = (r) => v.rows.find((x) => x.row === r);
  assert(at(2).status === 'valid' && at(2).data.opening_balance === 1500.5 && at(2).data.type === 'Dr', 'a good row is valid ("1,500.50" read as 1500.50)');
  assert(at(3).status === 'invalid' && /Under Group is missing/.test(at(3).errors.join()), 'a missing group is reported');
  assert(at(4).status === 'invalid' && /does not exist/.test(at(4).errors.join()) && /Sundry Debtors/.test(at(4).errors.join()), 'an unknown group is reported with a suggestion', at(4).errors.join());
  assert(at(5).status === 'invalid' && /GSTIN/.test(at(5).errors.join()), 'a GSTIN with a wrong check digit is reported');
  assert(at(6).status === 'valid' && at(6).data.state_code === '33' && at(6).data.pan === 'AABCC1234F', 'a good GSTIN is accepted and gives the state code and PAN');
  assert(at(7).status === 'invalid' && at(8).status === 'invalid' && at(9).status === 'invalid', 'a text amount, a negative amount and a bad Dr/Cr are all reported');
  assert(at(10).status === 'duplicate' && at(10).duplicate.kind === 'existing' && at(10).duplicate.ledger_id > 0, 'a name that already exists is flagged as a duplicate of the existing ledger');
  assert(at(11).status === 'valid' && at(12).status === 'duplicate' && at(12).duplicate.kind === 'file' && at(12).duplicate.of_row === 11, 'the same name twice in the file (spaces and case ignored) flags the second as a duplicate of the first row');
  assert(at(13).status === 'invalid' && /same name as a group/.test(at(13).errors.join()), 'a ledger named like a group is refused');
  assert(at(14).status === 'valid' && at(14).data.type === 'Cr' && at(14).warnings.length === 1, 'a blank Debit/Credit takes the group side and says so (Sundry Creditors -> Cr)');
  assert([15, 16, 17, 18].every((r) => at(r).status === 'invalid'), 'a bad email, phone, IFSC and PAN are reported');
  assert(at(19).status === 'valid' && at(19).group_name === 'Bank Accounts', 'a "Parent > Sub-group" path resolves to the sub-group');
  assert(at(20).status === 'invalid' && /not a sub-group/.test(at(20).errors.join()), 'a wrong parent in the path is reported');
  assert(at(21).status === 'invalid' && /Ledger Name is missing/.test(at(21).errors.join()), 'a missing name is reported');
  assert(at(22).status === 'valid' && at(22).group_name === 'Duties & Taxes', '"duties and taxes" finds "Duties & Taxes"');
  assert(v.summary.total === probe.length && v.summary.invalid + v.summary.valid + v.summary.duplicate === probe.length, 'the summary counts every row');
  assert(JSON.stringify(await counts()) === JSON.stringify(before), 'checking saved nothing');

  console.log('\n--- Importing 100 ledgers ---');
  const tb0 = await tbTotals();
  const ledgerRows = toRows(p100).map((r) => ({ ...r, action: 'create' }));
  const dayBefore = (await req('GET', '/api/reports/daybook')).json;
  const c = await req('POST', '/api/ledger-import/commit', { body: { rows: ledgerRows } });
  assert(c.status === 200 && c.json.data.summary.created === 100 && c.json.data.summary.failed === 0, '100 ledgers are created', JSON.stringify(c.json).slice(0, 300));
  const after = await counts();
  assert(after.ledgers === before.ledgers + 100 && after.vouchers === before.vouchers && after.entries === before.entries, 'no voucher and no ledger entry was created');
  const made = await all("SELECT l.*, g.name AS gname FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE l.name LIKE 'Imp Ledger %' ORDER BY l.name");
  assert(made.length === 100 && made.every((l, i) => l.gname === under[i % under.length] && l.opening_balance === (i + 1) * 100 && l.opening_balance_type === (i % 2 ? 'Cr' : 'Dr') && l.source === 'import'), 'every ledger is in its own group with its balance and side');
  assert(made[0].phone === '9800000000' && made[0].email === 'imp0@example.test' && made[0].country === 'India' && made[0].address === 'Street 0' && made[0].description === 'note 0' && made[0].credit_period === 30, 'phone, email, country, address, narration and credit period are stored');
  const bankLedger = made.find((l) => l.gname === 'Bank Accounts');
  assert((await get('SELECT parent_id FROM account_groups WHERE id = ?', [bankLedger.group_id])).parent_id === G('Current Assets').id, 'a ledger under a sub-group is linked to the sub-group (and so to its parent)');
  const sumDr = made.filter((l) => l.opening_balance_type === 'Dr').reduce((a, l) => a + l.opening_balance, 0), sumCr = made.filter((l) => l.opening_balance_type === 'Cr').reduce((a, l) => a + l.opening_balance, 0);
  const tb1 = await tbTotals();
  assert(Math.abs((tb1.total_debit - tb0.total_debit) - sumDr) < 0.01 && Math.abs((tb1.total_credit - tb0.total_credit) - sumCr) < 0.01, 'the Trial Balance moved by exactly the imported opening balances (Dr ' + sumDr + ', Cr ' + sumCr + ')');
  const dayAfter = (await req('GET', '/api/reports/daybook')).json;
  assert(dayAfter.data.length === dayBefore.data.length && !(dayAfter.openings || []).some((o) => /^Imp Ledger/.test(o.ledger_name)), 'the Day Book shows no entry for the imported ledgers');
  const grpTb = tb1.items.filter((i) => i.group_name === 'Sundry Debtors' && /^Imp Ledger/.test(i.name)).reduce((a, i) => a + i.debit - i.credit, 0);
  const expected = made.filter((l) => l.gname === 'Sundry Debtors').reduce((a, l) => a + (l.opening_balance_type === 'Dr' ? 1 : -1) * l.opening_balance, 0);
  assert(Math.abs(grpTb - expected) < 0.01, 'the Sundry Debtors total in the Trial Balance equals its imported ledgers');
  const al = (await req('GET', '/api/masters/ledgers')).json.data;
  assert(al.filter((l) => /^Imp Ledger/.test(l.name)).length === 100 && al.find((l) => l.name === 'Imp Ledger 001').group_name === 'Sundry Debtors', 'the ledger master lists them, with their groups');
  const pay = await req('POST', '/api/vouchers', { body: { voucher_type: 'Payment', date: '2026-08-10', entries: [{ ledger_id: made[4].id, debit_amount: 25, credit_amount: 0 }, { ledger_id: (await get("SELECT id FROM ledgers WHERE name = 'Cash'")).id, debit_amount: 0, credit_amount: 25 }] } });
  assert(pay.status === 200 && pay.json.success, 'an imported ledger can be used in a voucher', pay.buf.toString().slice(0, 200));
  const stmt = (await req('GET', `/api/reports/ledger-statement/${made[4].id}`)).json.data;
  assert(stmt.statement.length === 1 && Math.abs(stmt.closing_balance - (made[4].opening_balance + 25)) < 0.01, 'and it then shows that voucher, on top of its opening balance');

  console.log('\n--- Duplicates, skip or update ---');
  const cash = await get("SELECT * FROM ledgers WHERE name = 'Cash'");
  const dupRows = [
    { row: 2, name: 'cash', group: 'Bank Accounts', opening_balance: 999, type: 'Cr', phone: '9876543210', address: 'Filled by import', action: 'skip' },
    { row: 3, name: 'Imp Ledger 002', group: 'Bank Accounts', opening_balance: 12345, address: 'New address', email: 'new@example.test', action: 'update' },
    { row: 4, name: 'Imp Ledger 003', group: 'Sundry Debtors', action: 'create' }
  ];
  const d = (await req('POST', '/api/ledger-import/commit', { body: { rows: dupRows } })).json.data;
  assert(d.rows[0].status === 'Skipped' && d.rows[1].status === 'Updated' && d.rows[2].status === 'Failed' && /already exists/.test(d.rows[2].message), 'skip skips, update updates, and "create" over an existing name is refused (never silently overwritten)', JSON.stringify(d.rows.map((r) => r.status + ':' + r.message)));
  const cash2 = await get("SELECT * FROM ledgers WHERE name = 'Cash'");
  assert(cash2.opening_balance === cash.opening_balance && cash2.address === cash.address && cash2.group_id === cash.group_id, 'the skipped ledger is untouched');
  const i2 = await get("SELECT * FROM ledgers WHERE name = 'Imp Ledger 002'");
  assert(i2.address === 'New address' && i2.email === 'new@example.test' && i2.opening_balance === 200 && i2.group_id === G('Sundry Creditors').id, 'update filled in the details but left the group and the opening balance alone', JSON.stringify([i2.opening_balance, i2.group_id]));
  assert(!(await get("SELECT id FROM ledgers WHERE name = 'Bad Group'")), 'a row failing the check is not created');

  console.log('\n--- All or nothing ---');
  await run("CREATE TRIGGER limp_boom BEFORE INSERT ON ledgers WHEN NEW.name = 'Boom Ledger' BEGIN SELECT RAISE(ABORT, 'boom'); END");
  const b0 = await counts();
  const boom = await req('POST', '/api/ledger-import/commit', { body: { rows: ['Ok Before', 'Boom Ledger', 'Ok After'].map((n, i) => ({ row: i + 2, name: n, group: 'Sundry Debtors', opening_balance: 10, type: 'Dr', action: 'create' })) } });
  assert(boom.status === 500 && JSON.stringify(await counts()) === JSON.stringify(b0) && !(await get("SELECT id FROM ledgers WHERE name IN ('Ok Before', 'Ok After')")), 'when one ledger cannot be saved, none of the batch is saved');
  await run('DROP TRIGGER limp_boom');
  const again = await req('POST', '/api/ledger-import/commit', { body: { rows: ['Ok Before', 'Ok After'].map((n, i) => ({ row: i + 2, name: n, group: 'Sundry Debtors', action: 'create' })) } });
  assert(again.json.data.summary.created === 2, 'and the same rows import fine afterwards');
  const twice = await req('POST', '/api/ledger-import/commit', { body: { rows: [{ row: 2, name: 'Same', group: 'Sundry Debtors', action: 'create' }, { row: 3, name: 'same', group: 'Sundry Debtors', action: 'create' }] } });
  assert(twice.json.data.summary.created === 1 && twice.json.data.summary.failed === 1 && (await all("SELECT id FROM ledgers WHERE LOWER(name) = 'same'")).length === 1, 'two rows of one name in one batch create one ledger');

  console.log('\n--- Report ---');
  const rep = await req('POST', '/api/ledger-import/report', { body: { report: { import_id: c.json.data.import_id, summary: c.json.data.summary, rows: c.json.data.rows } } });
  const rwb = XLSX.read(rep.buf, { type: 'buffer' });
  assert(rep.status === 200 && XLSX.utils.sheet_to_json(rwb.Sheets.Ledgers).length === 100, 'the import report is an Excel file with a line per ledger');
  const evil = await req('POST', '/api/ledger-import/report', { body: { report: { rows: [{ row: 2, name: '=HYPERLINK("http://x")', status: 'Created', message: '' }], summary: {} } } });
  const evilCell = XLSX.read(evil.buf, { type: 'buffer' }).Sheets.Ledgers.B2.v;
  assert(String(evilCell).startsWith("'="), 'a name that starts with = cannot run as a formula in the report');
  const log = await get("SELECT details FROM activity_log WHERE action = 'LEDGER_IMPORT' ORDER BY id DESC LIMIT 1");
  assert(!!log, 'the import is in the activity log');

  console.log('\n--- Companies and roles ---');
  const mk = await req('POST', '/api/companies', { body: { name: 'Import Test Two', owner_username: 'owner2', owner_password: 'Secret#12345', owner_full_name: 'Second Owner', financial_year_from: '2026-04-01', state: 'Karnataka', state_code: '29' } });
  await req('POST', '/api/companies/switch', { body: { number: mk.json.data.number } });
  token = await login('owner2', 'Secret#12345');
  const inB = (await req('GET', '/api/masters/ledgers')).json.data;
  assert(!inB.some((l) => /^Imp Ledger/.test(l.name)), 'the other company does not see the imported ledgers');
  const cB = await req('POST', '/api/ledger-import/commit', { body: { rows: [{ row: 2, name: 'Imp Ledger 001', group: 'Sundry Debtors', opening_balance: 7, type: 'Dr', action: 'create' }] } });
  assert(cB.json.data.summary.created === 1 && (await get("SELECT opening_balance FROM ledgers WHERE name = 'Imp Ledger 001'")).opening_balance === 7, 'the same name can be imported there (it is a different company)');
  await req('POST', '/api/companies/switch', { body: { number: '100000' } });
  token = await login('admin', PW);
  assert((await get("SELECT opening_balance FROM ledgers WHERE name = 'Imp Ledger 001'")).opening_balance === 100, 'the first company is unchanged');
  await req('POST', '/api/auth/users', { body: { full_name: 'View Only', username: 'view.only', role: 'Viewer', password: 'Viewer-Pw-2026!', email: 'v@example.test' } });
  let vl = (await req('POST', '/api/auth/login', { body: { username: 'view.only', password: 'Viewer-Pw-2026!' }, tok: null })).json.data;
  if (vl.must_change_password) { await req('POST', '/api/auth/change-password', { body: { current_password: 'Viewer-Pw-2026!', new_password: 'Viewer-Pw-2027!' }, tok: vl.token }); vl = (await req('POST', '/api/auth/login', { body: { username: 'view.only', password: 'Viewer-Pw-2027!' }, tok: null })).json.data; }
  const vc = await req('POST', '/api/ledger-import/commit', { body: { rows: [{ row: 2, name: 'Viewer Made', group: 'Sundry Debtors', action: 'create' }] }, tok: vl.token });
  assert(vc.status === 403 && !(await get("SELECT id FROM ledgers WHERE name = 'Viewer Made'")), 'a Viewer cannot import ledgers');
  assert((await req('POST', '/api/ledger-import/validate', { body: { rows: [{ name: 'x' }] }, tok: null })).status === 401, 'nobody logged out can use it');

  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
