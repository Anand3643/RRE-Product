/**
 * Company-wise backup, restore and disaster recovery, end to end, on throw-away companies in a temporary folder
 * (no real books are opened). Crash, failed update, another computer and repair run in separate processes, as they would in life.
 *   npm run test:backup
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const phase = process.argv[2] === '--phase' ? process.argv[3] : null;
const tmp = phase ? process.argv[4] : fs.mkdtempSync(path.join(os.tmpdir(), 'rre_company_backup_'));
const rootName = phase === 'transfer' ? 'computer-2' : 'computer-1';
const ROOT = path.join(tmp, rootName);
fs.mkdirSync(ROOT, { recursive: true });
delete process.env.RRE_DATA_DIR; delete process.env.RRE_BACKUP_DIR; delete process.env.RRE_SEED_DB;
process.env.RRE_DATA_ROOT = ROOT;
process.env.RRE_ENFORCE_AUTH = '0';
process.env.TALLY_PORT = String(19300 + Math.floor(Math.random() * 500));

let passed = 0, failed = 0;
function assert(cond, name, detail = '') {
  if (cond) { console.log(`  ✅ [PASS] ${name}`); passed++; } else { console.error(`  ❌ [FAIL] ${name} ${detail ? '(' + String(detail).slice(0, 500) + ')' : ''}`); failed++; }
}
const section = (t) => console.log(`\n--- ${t} ---`);

let base = null;
async function api(method, p, body) {
  const r = await fetch(base + p, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const raw = await r.text();
  let json = {}; try { json = JSON.parse(raw); } catch (e) { /* not JSON */ }
  return { status: r.status, json, raw, data: json.data };
}
const B = '/api/backup/company';
async function start() {
  const info = await require('./server').startServer(18300 + Math.floor(Math.random() * 500), '127.0.0.1');
  base = `http://${info.host}:${info.port}`;
  return info;
}
const REPORTS = ['trial-balance', 'balance-sheet', 'profit-loss', 'outstandings', 'stock-summary'];
async function reports() {
  const out = {};
  for (const r of REPORTS) { const x = await api('GET', `/api/reports/${r}`); out[r] = JSON.stringify(x.data); }
  return out;
}
const same = (a, b) => REPORTS.filter((r) => a[r] !== b[r]);
function sqlite(file, fn) {
  const sqlite3 = require('sqlite3');
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(file, async (err) => {
      if (err) return reject(err);
      db.configure('busyTimeout', 10000);
      const q = { run: (s, p = []) => new Promise((a, b) => db.run(s, p, (e) => (e ? b(e) : a()))), all: (s, p = []) => new Promise((a, b) => db.all(s, p, (e, r) => (e ? b(e) : a(r)))) };
      try { const out = await fn(q); db.close(() => resolve(out)); } catch (e) { db.close(() => reject(e)); }
    });
  });
}
const count = (file, table) => sqlite(file, async (q) => (await q.all(`SELECT COUNT(*) AS n FROM ${table}`))[0].n);
const dbOf = (n) => path.join(ROOT, n, 'company.db');

function child(name, { killOn = null } = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [__filename, '--phase', name, tmp], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', killed = false;
    const on = (c) => {
      out += c;
      if (killOn && !killed && out.includes(killOn)) { killed = true; p.kill('SIGKILL'); }
    };
    p.stdout.on('data', on); p.stderr.on('data', on);
    p.on('exit', (code) => {
      for (const l of out.split('\n')) if (/\[(PASS|FAIL)\]/.test(l)) { console.log(l); if (l.includes('[PASS]')) passed++; else failed++; }
      if (!killed && code !== 0 && !/\[FAIL\]/.test(out)) { console.error(out.slice(-2500)); assert(false, `the "${name}" process finished`, `exit ${code}`); }
      resolve({ out, killed, code });
    });
  });
}
const shared = () => JSON.parse(fs.readFileSync(path.join(tmp, 'shared.json'), 'utf8'));

// ------------------------------------------------------------------------------------------------ the main run
async function main() {
  await start();
  const db = require('./core/db');
  const backup = require('./core/companyBackup');
  const zip = require('./core/zip');
  await api('GET', '/api/companies');

  section('1-5. Test company: ledgers, sales and purchase, payment and receipt, inventory, bills');
  await db.run("UPDATE company_info SET name = 'ABC Traders'");
  const reg = require('./core/paths').readRegistry(); reg.companies[0].name = 'ABC Traders'; require('./core/paths').writeRegistry(reg);
  const groups = (await api('GET', '/api/masters/groups')).data;
  const gid = (n) => groups.find((g) => g.name === n).id;
  const mk = async (name, group, opening = 0, type = 'Dr') => {
    const r = await api('POST', '/api/masters/ledgers', { name, group_id: gid(group), opening_balance: opening, opening_balance_type: type });
    const row = await db.get('SELECT id FROM ledgers WHERE name = ?', [name]);
    assert(row, `Ledger created: ${name}`, r.raw);
    return row.id;
  };
  const cust = await mk('BK Customer', 'Sundry Debtors', 5000, 'Dr');
  const supp = await mk('BK Supplier', 'Sundry Creditors', 2500, 'Cr');
  const bank = await mk('BK Bank', 'Bank Accounts', 100000, 'Dr');
  const sales = await mk('BK Sales', 'Sales Accounts');
  const purch = await mk('BK Purchases', 'Purchase Accounts');
  await mk('BK Capital', 'Capital Account', 102500, 'Cr');
  const item = await api('POST', '/api/masters/stock-items', { name: 'BK Compressor Filter', gst_rate: 18, opening_qty: 25, opening_rate: 400 });
  assert(item.json.success, 'Stock item with opening stock created', item.raw);
  const itemId = item.json.id;
  const line = (id, dr, cr) => ({ ledger_id: id, debit_amount: dr, credit_amount: cr, particulars: '' });
  const post = async (name, body) => { const r = await api('POST', '/api/vouchers', body); assert(r.json.success, name, r.raw); return r; };
  await post('Purchase voucher with stock and a new bill', { voucher_type: 'Purchase', date: '2026-06-10', reference_no: 'SUP-1', party_ledger_id: supp,
    entries: [line(purch, 20000, 0), line(supp, 0, 20000)], inventory: [{ stock_item_id: itemId, quantity: 40, rate: 500 }],
    bill_allocations: [{ ledger_id: supp, bill_type: 'New Ref', bill_ref: 'PB-1', amount: 20000, due_date: '2026-07-10' }] });
  await post('Sales voucher with stock and a new bill', { voucher_type: 'Sales', date: '2026-06-15', party_ledger_id: cust,
    entries: [line(cust, 9000, 0), line(sales, 0, 9000)], inventory: [{ stock_item_id: itemId, quantity: 10, rate: 900 }],
    bill_allocations: [{ ledger_id: cust, bill_type: 'New Ref', bill_ref: 'SB-1', amount: 9000, due_date: '2026-07-15' }] });
  await post('Payment voucher against the purchase bill', { voucher_type: 'Payment', date: '2026-06-20', party_ledger_id: supp,
    entries: [line(supp, 8000, 0), line(bank, 0, 8000)], bill_allocations: [{ ledger_id: supp, bill_type: 'Agst Ref', bill_ref: 'PB-1', amount: 8000 }] });
  await post('Receipt voucher against the sales bill', { voucher_type: 'Receipt', date: '2026-06-25', party_ledger_id: cust,
    entries: [line(bank, 4000, 0), line(cust, 0, 4000)], bill_allocations: [{ ledger_id: cust, bill_type: 'Agst Ref', bill_ref: 'SB-1', amount: 4000 }] });
  const vid = (await db.get('SELECT MIN(id) AS id FROM vouchers')).id;
  const pdf = Buffer.from('%PDF-1.4\n% supporting document for the backup test\n%%EOF');
  const att = await api('POST', `/api/attachments/voucher/${vid}`, { filename: 'bill.pdf', content_base64: pdf.toString('base64') });
  assert(att.json.success, 'Supporting document attached to a voucher', att.raw);
  await api('PUT', '/api/settings', { 'fk:voucher:Sales': JSON.stringify({ f: { discount: true }, c: {} }) });
  assert(await db.get("SELECT 1 FROM app_settings WHERE key = 'fk:voucher:Sales'"), 'An F11 setting is saved for the company');
  // the separate inventory application's database and one of its uploaded files
  fs.mkdirSync(path.join(ROOT, '100000', 'inventory', 'uploads'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, '100000', 'inventory', 'stockpilot.db'), '');
  await new Promise((resolve, reject) => {
    const s = new (require('sqlite3').Database)(path.join(ROOT, '100000', 'inventory', 'stockpilot.db'));
    s.exec("CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT, batch TEXT); INSERT INTO products (name, batch) VALUES ('Air filter', 'B-001'), ('Oil', 'B-002');", (e) => (e ? reject(e) : s.close(resolve)));
  });
  fs.writeFileSync(path.join(ROOT, '100000', 'inventory', 'uploads', 'photo.txt'), 'product photo');
  fs.writeFileSync(path.join(ROOT, '100000', 'inventory', 'sidecar.log'), 'debug output, not books');

  section('9a. A second company, with its own private records');
  const made = await api('POST', '/api/companies', { name: 'XYZ Exports' });
  assert(made.json.success && made.data.number === '100001', 'Second company created', made.raw);
  await sqlite(dbOf('100001'), (q) => q.run("INSERT INTO ledgers (name, group_id) VALUES ('XYZ SECRET CUSTOMER', 26)"));

  const before = await reports();
  const n = { vouchers: await count(dbOf('100000'), 'vouchers'), ledgers: await count(dbOf('100000'), 'ledgers'), bills: await count(dbOf('100000'), 'bill_allocations') };
  assert(n.vouchers === 4 && n.bills === 4, 'The test company has 4 vouchers and 4 bill allocations', JSON.stringify(n));

  section('6. Manual backup');
  const chosen = path.join(tmp, 'usb', backup.suggestedName('ABC Traders', new Date(2026, 11, 16, 11, 0)));
  assert(path.basename(chosen) === 'RRE_Backup_ABC_Traders_2026-12-16_1100.zip', 'Suggested file name is RRE_Backup_ABC_Traders_2026-12-16_1100.zip');
  const man = await api('POST', `${B}/create`, { company: '100000', dest: chosen });
  assert(man.json.success && fs.existsSync(chosen), 'Manual backup is written where the person chose', man.raw);
  assert(man.data && man.data.filename && man.data.size > 0 && man.data.created_at && man.data.status === 'verified', 'The answer has the file name, date and time, size, and it is verified');
  const files = zip.read(fs.readFileSync(chosen));
  const manifest = JSON.parse(files.get('manifest.json').toString());
  assert(manifest.company.id === '100000' && manifest.company.name === 'ABC Traders' && manifest.company.uid, 'Manifest: company id, name and permanent id');
  assert(manifest.created_at && manifest.app.version && manifest.schema.migrations.length > 30 && manifest.format_version === 1 && /^[0-9a-f]{64}$/.test(manifest.checksum), 'Manifest: timestamp, app version, database schema version, format version, checksum');
  assert([...files.keys()].sort().join() === 'company.db,inventory/stockpilot.db,inventory/uploads/photo.txt,manifest.json', 'Contents: the company database, inventory database, inventory uploads, manifest — no logs or other files', [...files.keys()].join());
  assert(!files.get('company.db').includes(Buffer.from('XYZ SECRET CUSTOMER')), 'The other company\'s records are not in this backup');
  assert(files.get('company.db').includes(pdf), 'The attached supporting document is in the backup');
  assert(manifest.counts.voucher_gst !== undefined && manifest.counts.quotations !== undefined && manifest.counts.godowns !== undefined && manifest.counts.units_of_measure !== undefined && manifest.counts.account_groups > 0, 'GST, quotation, godown, unit and group tables are included');
  const again = await api('POST', `${B}/create`, { company: '100000', dest: chosen });
  assert(again.json.success && again.data.file !== chosen && fs.existsSync(chosen), 'Saving over an existing file name keeps the old file and writes a new one');
  fs.unlinkSync(again.data.file);

  const other = await api('POST', `${B}/create`, { company: '100001' });
  assert(other.json.success && other.data.company.name === 'XYZ Exports', 'A company that is NOT open can be backed up', other.raw);
  assert(other.data.company.uid !== manifest.company.uid && path.dirname(other.data.file) !== path.dirname(chosen), 'Each company has its own permanent id and its own backup folder');

  section('Encrypted backups');
  const secret = 'Correct-Horse-2026';
  const enc = await api('POST', `${B}/create`, { company: '100000', password: secret });
  assert(enc.json.success && enc.data.encrypted, 'Password-protected backup is created', enc.raw);
  const encBytes = fs.readFileSync(enc.data.file);
  assert(!zip.read(encBytes).has('company.db') && !encBytes.includes(Buffer.from('BK Customer')), 'Its contents cannot be read without the password');
  const everywhere = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? everywhere(path.join(dir, d.name)) : [path.join(dir, d.name)]));
  assert(!everywhere(ROOT).some((f) => fs.readFileSync(f).includes(Buffer.from(secret))), 'The password is not stored in plain text anywhere');
  let r = await api('POST', `${B}/inspect`, { file: enc.data.file });
  assert(r.json.success && r.data.needs_password, 'Opening it asks for the password');
  r = await api('POST', `${B}/inspect`, { file: enc.data.file, password: 'wrong-password' });
  assert(!r.json.success && r.json.code === 'PASSWORD_WRONG', 'A wrong password is refused', r.raw);
  r = await api('POST', `${B}/inspect`, { file: enc.data.file, password: secret });
  assert(r.json.success && r.data.contents.vouchers === 4, 'The right password opens it', r.raw);
  r = await api('POST', `${B}/create`, { company: '100000', password: '123' });
  assert(!r.json.success, 'A password shorter than 6 characters is refused');

  section('13. Damaged and wrong backup files are rejected before anything changes');
  const good = fs.readFileSync(chosen);
  const variants = {
    'cut off half way': good.subarray(0, Math.floor(good.length / 2)),
    'one byte changed': (() => { const b = Buffer.from(good); b[Math.floor(b.length / 3)] ^= 0xFF; return b; })(),
    'database swapped for another': zip.build([{ name: 'manifest.json', data: files.get('manifest.json') }, { name: 'company.db', data: fs.readFileSync(dbOf('100001')) }, { name: 'inventory/stockpilot.db', data: files.get('inventory/stockpilot.db') }, { name: 'inventory/uploads/photo.txt', data: files.get('inventory/uploads/photo.txt') }]),
    'a file missing': zip.build([...files].filter(([k]) => k !== 'company.db').map(([name, data]) => ({ name, data }))),
    'an extra file slipped in': zip.build([...[...files].map(([name, data]) => ({ name, data })), { name: 'inventory/extra.db', data: Buffer.from('x') }]),
    'made by a newer format': zip.build([{ name: 'manifest.json', data: Buffer.from(JSON.stringify({ ...manifest, format_version: 99 })) }]),
    'some other ZIP': zip.build([{ name: 'holiday.txt', data: Buffer.from('hello') }]),
    'not a ZIP at all': Buffer.from('this is not a backup'),
    'an empty file': Buffer.alloc(0)
  };
  const hashBefore = JSON.stringify(await reports());
  for (const [name, bytes] of Object.entries(variants)) {
    const f = path.join(tmp, `bad-${name.replace(/ /g, '-')}.zip`);
    fs.writeFileSync(f, bytes);
    r = await api('POST', `${B}/restore`, { file: f, target: '100000', confirm: true });
    assert(!r.json.success && r.status >= 400 && r.status < 500, `Refused: ${name}`, r.raw);
  }
  assert(JSON.stringify(await reports()) === hashBefore, 'After all those attempts the books are exactly as they were');
  assert(!fs.readdirSync(path.join(ROOT, '100000')).some((f) => /restore-staging|before-restore|restore-journal/.test(f)), 'No half-finished restore files were left behind');
  r = await api('POST', `${B}/restore`, { file: chosen, target: '100000' });
  assert(!r.json.success && /confirm/i.test(r.json.error), 'A restore without the confirmation is refused');

  section('10. A backup of one company cannot be restored over another');
  await sqlite(dbOf('100001'), (q) => q.run("INSERT INTO vouchers (voucher_no, voucher_type, date, total_amount) VALUES ('X-1', 'Journal', '2026-06-01', 1)"));
  r = await api('POST', `${B}/restore`, { file: chosen, target: '100001', confirm: true });
  assert(!r.json.success && r.json.code === 'WRONG_COMPANY' && r.status === 409, 'ABC Traders\' backup is refused for XYZ Exports', r.raw);
  r = await api('POST', `${B}/inspect`, { file: chosen });
  assert(r.json.success && r.data.company.name === 'ABC Traders' && r.data.created_at, 'The preview shows the company name and the backup date');
  assert(r.data.targets.find((t) => t.number === '100000').refused === null && r.data.targets.find((t) => t.number === '100001').refused, 'The preview marks which company it may go into');

  section('7-8. Change and delete data, then restore the backup');
  const salesV = await db.get("SELECT id FROM vouchers WHERE voucher_type = 'Sales'");
  await db.run('DELETE FROM bill_allocations WHERE voucher_id = ?', [salesV.id]);
  await db.run('DELETE FROM inventory_entries WHERE voucher_id = ?', [salesV.id]);
  await db.run('DELETE FROM ledger_entries WHERE voucher_id = ?', [salesV.id]);
  await db.run('DELETE FROM vouchers WHERE id = ?', [salesV.id]);
  await db.run("UPDATE ledgers SET opening_balance = 999999 WHERE name = 'BK Bank'");
  await db.run('DELETE FROM voucher_attachment_data'); await db.run('DELETE FROM voucher_attachments');
  await db.run("DELETE FROM app_settings WHERE key = 'fk:voucher:Sales'");
  fs.unlinkSync(path.join(ROOT, '100000', 'inventory', 'uploads', 'photo.txt'));
  fs.writeFileSync(path.join(ROOT, '100000', 'inventory', 'uploads', 'later.txt'), 'added after the backup');
  const changed = await reports();
  assert(same(before, changed).length > 0, 'The reports are different after the damage is done');
  const otherBefore = { v: await count(dbOf('100001'), 'vouchers'), l: await count(dbOf('100001'), 'ledgers') };
  r = await api('POST', `${B}/restore`, { file: chosen, target: '100000', confirm: true });
  assert(r.json.success, 'Restore succeeds', r.raw);
  assert(r.data && r.data.safety_backup && fs.existsSync(r.data.safety_backup.file), 'A safety backup of the books as they were was made first');
  const safety = zip.read(fs.readFileSync(r.data.safety_backup.file));
  assert(JSON.parse(safety.get('manifest.json').toString()).counts.vouchers === 3, 'The safety backup holds the 3 vouchers that existed just before the restore');
  const after = await reports();
  assert(same(before, after).length === 0, 'Trial balance, balance sheet, profit and loss, outstandings and stock summary all match the originals', same(before, after).join());
  assert(await count(dbOf('100000'), 'vouchers') === n.vouchers && await count(dbOf('100000'), 'ledgers') === n.ledgers && await count(dbOf('100000'), 'bill_allocations') === n.bills, 'Vouchers, ledgers and bill allocations are all back');
  assert((await db.get('SELECT data FROM voucher_attachment_data')).data.equals(pdf), 'The supporting document is back, byte for byte');
  assert(await db.get("SELECT 1 FROM app_settings WHERE key = 'fk:voucher:Sales'"), 'The F11 setting is back');
  assert(fs.readFileSync(path.join(ROOT, '100000', 'inventory', 'uploads', 'photo.txt'), 'utf8') === 'product photo' && !fs.existsSync(path.join(ROOT, '100000', 'inventory', 'uploads', 'later.txt')), 'Inventory uploads are as they were at the backup');
  assert(await count(path.join(ROOT, '100000', 'inventory', 'stockpilot.db'), 'products') === 2, 'The inventory database, with its batches, is back');
  assert(await count(dbOf('100001'), 'vouchers') === otherBefore.v && await count(dbOf('100001'), 'ledgers') === otherBefore.l, 'The other company was not touched');
  const newV = await api('POST', '/api/vouchers', { voucher_type: 'Journal', date: '2026-06-28', entries: [line(sales, 10, 0), line(purch, 0, 10)] });
  assert(newV.json.success, 'New vouchers can be entered straight after the restore', newV.raw);
  const nos = await db.all('SELECT id, COUNT(*) AS c FROM vouchers GROUP BY id HAVING c > 1');
  assert(nos.length === 0, 'No duplicate voucher ids');

  section('Restoring a company that is not open, and restoring as a new company');
  await sqlite(dbOf('100001'), (q) => q.run("DELETE FROM ledgers WHERE name = 'XYZ SECRET CUSTOMER'"));
  r = await api('POST', `${B}/restore`, { file: other.data.file, target: '100001', confirm: true });
  assert(r.json.success && r.data.company.active === false, 'A company that is not open is restored in place', r.raw);
  assert((await sqlite(dbOf('100001'), (q) => q.all("SELECT 1 FROM ledgers WHERE name = 'XYZ SECRET CUSTOMER'"))).length === 1, 'Its deleted ledger is back');
  assert(db.getActiveCompanyNumber() === '100000', 'The company that is open stays open');
  r = await api('POST', `${B}/restore`, { file: chosen, target: 'new', confirm: true });
  assert(r.json.success && r.data.company.number === '100002' && r.data.company.name === 'ABC Traders (restored)', 'Restored as a new company, under a new number and a distinct name', r.raw);
  const infos = await backup.companiesInfo();
  assert(new Set(infos.map((c) => c.uid)).size === infos.length && new Set(infos.map((c) => c.number)).size === infos.length, 'No two companies share a company id', JSON.stringify(infos));

  section('9b. Separate backups per company, and the management screen\'s list');
  r = await api('GET', B);
  assert(r.json.success && r.data.companies.length === 3, 'All companies are offered for backup', r.raw);
  const rows = r.data.backups;
  assert(rows.some((b) => b.file === chosen && b.type_label === 'Manual' && b.status === 'verified' && b.company === 'ABC Traders' && b.size > 0), 'The manual backup is listed with company, type, size, status and location');
  assert(rows.some((b) => b.type === 'pre-restore'), 'The safety backup is listed');
  assert(rows.filter((b) => b.company === 'XYZ Exports').every((b) => !b.folder.includes('ABC')), 'Each company\'s backups are in that company\'s own folder');
  const row = rows.find((b) => b.file === chosen);
  r = await api('POST', `${B}/verify`, { id: row.id });
  assert(r.json.success && r.data.status === 'verified', 'Verify backup');
  const exp = path.join(tmp, 'exported', 'copy.zip');
  r = await api('POST', `${B}/export`, { id: row.id, dest: exp });
  assert(r.json.success && fs.readFileSync(exp).equals(fs.readFileSync(chosen)), 'Export backup');
  const spoil = await api('POST', `${B}/create`, { company: '100000' });
  const spoilBytes = fs.readFileSync(spoil.data.file); spoilBytes[Math.floor(spoilBytes.length / 3)] ^= 0xFF; fs.writeFileSync(spoil.data.file, spoilBytes);
  let id = (await api('GET', B)).data.backups.find((b) => b.file === spoil.data.file).id;
  r = await api('POST', `${B}/verify`, { id });
  assert(r.json.success && r.data.status === 'failed', 'Verify marks a backup that has gone bad as Failed');
  assert((await api('GET', B)).data.backups.find((b) => b.id === id).status === 'failed', 'and the list shows it as Failed');
  r = await api('POST', `${B}/delete`, { id });
  assert(!r.json.success && fs.existsSync(spoil.data.file), 'Delete without confirmation is refused');
  r = await api('POST', `${B}/delete`, { id, confirm: true });
  assert(r.json.success && !fs.existsSync(spoil.data.file), 'Delete with confirmation removes that backup');
  r = await api('POST', `${B}/delete`, { id: 'not-a-backup', confirm: true });
  assert(r.status === 404, 'Only files in the list can be deleted');

  section('Automatic backups, their settings, and retention');
  let s = backup.getSettings();
  assert(s.auto.every30 && s.auto.onClose && s.auto.beforeUpdate && s.auto.beforeRepair && !s.auto.hourly && !s.auto.daily, 'Defaults: every 30 minutes, on close, before updates and repairs');
  assert(s.retention.daily === 7 && s.retention.weekly === 4 && s.retention.monthly === 3, 'Default retention: 7 daily, 4 weekly, 3 monthly');
  await backup.tick();
  let made2 = await backup.tick(new Date());
  assert(made2.length === 0, 'Nothing new is backed up when nothing has changed');
  await api('POST', '/api/vouchers', { voucher_type: 'Journal', date: '2026-06-29', entries: [line(sales, 11, 0), line(purch, 0, 11)] });
  made2 = await backup.tick(new Date(Date.now() + 10 * 60000));
  assert(!made2.some((b) => b.company.id === '100000'), 'A change 10 minutes after the last automatic backup waits');
  made2 = await backup.tick(new Date(Date.now() + 31 * 60000));
  assert(made2.filter((b) => b.company.id === '100000').length === 1 && made2.every((b) => b.type === 'automatic'), 'After 30 minutes the company that changed is backed up automatically', JSON.stringify(made2));
  await api('POST', '/api/vouchers', { voucher_type: 'Journal', date: '2026-06-29', entries: [line(sales, 12, 0), line(purch, 0, 12)] });
  let closed = await backup.onCompanyClose('100000');
  assert(closed && closed.type === 'on-close', 'Closing a company with new entries backs it up');
  r = await api('PUT', `${B}/settings`, { auto: { onClose: false, every30: false, hourly: false, daily: false } });
  await api('POST', '/api/vouchers', { voucher_type: 'Journal', date: '2026-06-29', entries: [line(sales, 13, 0), line(purch, 0, 13)] });
  assert(r.json.success && (await backup.onCompanyClose('100000')) === null && (await backup.tick(new Date(Date.now() + 3 * 3600000))).length === 0, 'Each automatic backup can be switched off');
  r = await api('PUT', `${B}/settings`, { auto: { hourly: true } });
  assert((await backup.tick(new Date(Date.now() + 40 * 60000))).length === 0, 'Hourly: not before an hour has passed');
  assert((await backup.tick(new Date(Date.now() + 3 * 3600000))).some((b) => b.company.id === '100000'), 'Hourly: made once an hour has passed');
  r = await api('PUT', `${B}/settings`, { auto: { hourly: false, daily: true } });
  await api('POST', '/api/vouchers', { voucher_type: 'Journal', date: '2026-06-29', entries: [line(sales, 14, 0), line(purch, 0, 14)] });
  assert((await backup.tick(new Date(Date.now() + 26 * 3600000))).some((b) => b.company.id === '100000'), 'Daily: made on the next day');
  r = await api('PUT', `${B}/settings`, { retention: { daily: 0 } });
  assert(!r.json.success, 'A retention of 0 is refused');

  // a second destination: another drive, a USB stick ...
  const ext = path.join(tmp, 'external-drive'); fs.mkdirSync(ext);
  r = await api('PUT', `${B}/settings`, { externalDir: ext, auto: { onClose: true } });
  await api('POST', '/api/vouchers', { voucher_type: 'Journal', date: '2026-06-29', entries: [line(sales, 15, 0), line(purch, 0, 15)] });
  closed = await backup.onCompanyClose('100000');
  const extFiles = everywhere(ext).filter((f) => f.endsWith('.zip'));
  assert(closed && extFiles.length === 1 && fs.readFileSync(extFiles[0]).equals(fs.readFileSync(closed.file)), 'With an external folder set, automatic backups are copied there too');
  fs.renameSync(ext, ext + '-unplugged');
  r = await api('GET', B);
  assert(r.data.warnings.some((w) => /not available/.test(w)), 'Unplugged drive: the screen shows a warning');
  await api('POST', '/api/vouchers', { voucher_type: 'Journal', date: '2026-06-29', entries: [line(sales, 16, 0), line(purch, 0, 16)] });
  closed = await backup.onCompanyClose('100000');
  assert(closed && fs.existsSync(closed.file) && closed.warnings.length === 1, 'Unplugged drive: the backup on this computer is still made');
  r = await api('PUT', `${B}/settings`, { externalDir: '' });

  const day = 86400000, t0 = new Date(2026, 11, 16, 18, 0).getTime();
  const many = [];
  for (let d = 0; d < 200; d++) for (const h of [0, 3]) many.push({ created_at: new Date(t0 - d * day - h * 3600000).toISOString() });
  const kept = backup.selectKept(many, { daily: 7, weekly: 4, monthly: 3 });
  const keptDays = new Set([...kept].map((x) => x.created_at.slice(0, 10)));
  assert(kept.has(many[0]) && [0, 2, 4, 6, 8, 10, 12].every((i) => kept.has(many[i])), 'Retention keeps the newest backup of each of the last 7 days');
  assert(kept.size >= 9 && kept.size <= 14 && keptDays.size === kept.size, 'plus one per week for 4 weeks and one per month for 3 months, and nothing else', kept.size);
  const folder = path.join(tmp, 'prune', 'ABC [abcdef12]'); fs.mkdirSync(folder, { recursive: true });
  const plant = (name, type, when) => {
    const data = Buffer.from('db'), list = [{ path: 'company.db', size: 2, sha256: require('crypto').createHash('sha256').update(data).digest('hex') }];
    const m = { format: 'rre-company-backup', format_version: 1, created_at: when.toISOString(), type, company: {}, files: list, checksum: require('crypto').createHash('sha256').update(JSON.stringify(list)).digest('hex') };
    const f = path.join(folder, name); fs.writeFileSync(f, zip.build([{ name: 'manifest.json', data: Buffer.from(JSON.stringify(m)) }, { name: 'company.db', data }]));
    return f;
  };
  const onlyOne = plant('RRE_only.zip', 'automatic', new Date(2020, 0, 1));
  const catFile = path.join(ROOT, 'backup-catalog.json');
  const mark = (f, status) => { const c = JSON.parse(fs.readFileSync(catFile, 'utf8')); const st = fs.statSync(f); c.files[path.resolve(f).toLowerCase()] = { status, size: st.size, mtime: Math.round(st.mtimeMs) }; fs.writeFileSync(catFile, JSON.stringify(c)); };
  mark(onlyOne, 'verified');
  backup.prune(folder);
  assert(fs.existsSync(onlyOne), 'The only valid backup of a company is never deleted automatically, however old it is');
  const manualOld = plant('RRE_manual.zip', 'manual', new Date(2019, 0, 1)); mark(manualOld, 'verified');
  for (let i = 0; i < 40; i++) mark(plant(`RRE_auto_${i}.zip`, 'automatic', new Date(t0 - i * 3600000)), 'verified');
  const dropped = backup.prune(folder);
  assert(dropped.length > 25 && fs.existsSync(path.join(folder, 'RRE_auto_0.zip')), 'Old automatic backups are thinned and the newest is kept', dropped.length);
  assert(fs.existsSync(manualOld), 'Manual backups are never deleted by retention');

  section('Before a reset (repair operations)');
  const preBefore = backup.listBackups().filter((b) => b.type === 'pre-repair').length;
  r = await api('POST', '/api/company/clean-slate', {});
  const pre = backup.listBackups().filter((b) => b.type === 'pre-repair');
  assert(pre.length === preBefore + 1, 'A safety backup is taken before a company is reset', r.raw);
  r = await api('POST', `${B}/restore`, { id: pre[0].id, target: '100000', confirm: true });
  assert(r.json.success && await count(dbOf('100000'), 'vouchers') === r.data.contents.vouchers && r.data.contents.vouchers >= 10, 'and restoring it brings the reset company back', r.raw);

  section('Older snapshots (.sqlite.bak) can still be restored');
  const oldSnap = await api('POST', '/api/backup/create', { notes: 'made with the existing Data menu' });
  assert(oldSnap.json.success, 'The existing Data menu snapshot still works', oldSnap.raw);
  const olderRow = (await api('GET', B)).data.backups.find((b) => b.filename === oldSnap.data.filename);
  assert(olderRow && olderRow.company_number === '100000', 'It appears in the new list, under its company');
  const vBefore = await count(dbOf('100000'), 'vouchers');
  await db.run('DELETE FROM bill_allocations'); await db.run('DELETE FROM inventory_entries'); await db.run('DELETE FROM ledger_entries'); await db.run('DELETE FROM voucher_attachment_data'); await db.run('DELETE FROM voucher_attachments'); await db.run('DELETE FROM vouchers');
  r = await api('POST', `${B}/restore`, { id: olderRow.id, target: '100000', confirm: true });
  assert(r.json.success && await count(dbOf('100000'), 'vouchers') === vBefore, 'and restores', r.raw);
  assert(await count(path.join(ROOT, '100000', 'inventory', 'stockpilot.db'), 'products') === 2, 'leaving the inventory database (which it does not contain) in place');

  section('Snapshots while vouchers are being entered');
  const posting = (async () => { for (let i = 0; i < 40; i++) { const x = await api('POST', '/api/vouchers', { voucher_type: 'Journal', date: '2026-06-30', entries: [line(sales, 100 + i, 0), line(purch, 0, 100 + i)] }); if (!x.json.success) return x.raw; } return null; })();
  const hot = [];
  for (let i = 0; i < 6; i++) { hot.push(await backup.createBackup({ company: '100000', type: 'manual' })); await new Promise((z) => setTimeout(z, 40)); }
  assert((await posting) === null, 'All 40 vouchers posted while 6 backups were being taken');
  for (const b of hot) {
    const m = zip.read(fs.readFileSync(b.file));
    const f = path.join(tmp, 'hot.db'); fs.writeFileSync(f, m.get('company.db'));
    const bal = (await sqlite(f, (q) => q.all('SELECT COUNT(*) AS n FROM vouchers v WHERE ABS((SELECT COALESCE(SUM(debit_amount) - SUM(credit_amount), 1) FROM ledger_entries WHERE voucher_id = v.id)) > 0.01')))[0].n;
    if (bal !== 0) { assert(false, 'Every snapshot holds only whole vouchers', `${bal} half-written`); break; }
    fs.unlinkSync(f);
  }
  assert(true, 'Every one of those backups opened and was checked for half-written vouchers');

  section('A restore interrupted by a power cut');
  const dir = path.join(ROOT, '100001');
  const xyzBefore = fs.readFileSync(dbOf('100001'));
  await db.closeCompany('100001');
  const staging = path.join(dir, '.restore-staging-test'); fs.mkdirSync(staging);
  fs.writeFileSync(path.join(staging, 'company.db'), 'half of some other file');
  await backup._test.swapIn(dir, staging, { keepInventory: true }); // and the power goes before commit
  assert(fs.readFileSync(dbOf('100001'), 'utf8') === 'half of some other file', 'Mid-restore, the new file is in place and not yet confirmed');
  const undone = await backup.recoverInterruptedRestores();
  assert(undone.includes('100001') && fs.readFileSync(dbOf('100001')).equals(xyzBefore), 'At the next start the previous books are put back, byte for byte');
  assert(!fs.readdirSync(dir).some((f) => /restore-staging|before-restore|restore-journal/.test(f)), 'and nothing is left behind');

  section('Damaged and missing company databases');
  const xyz = { number: '100001', name: 'XYZ Exports', registered: true };
  fs.writeFileSync(dbOf('100001'), 'disk error garbage');
  for (const x of ['-wal', '-shm']) fs.rmSync(dbOf('100001') + x, { force: true });
  let broken = backup.findBrokenBooks();
  assert(broken.length === 1 && broken[0].number === '100001' && broken[0].problem === 'damaged', 'A damaged company database is detected', JSON.stringify(broken));
  const rec = await backup.recoverBooks(xyz);
  assert(rec.from.company === 'XYZ Exports', 'It is restored from that company\'s own latest backup, not another company\'s');
  assert(rec.kept && fs.readFileSync(rec.kept, 'utf8') === 'disk error garbage', 'The damaged file is kept, unaltered');
  assert((await sqlite(dbOf('100001'), (q) => q.all("SELECT name FROM company_info")))[0].name === 'XYZ Exports', 'The company opens again');
  for (const x of ['', '-wal', '-shm']) fs.rmSync(dbOf('100001') + x, { force: true });
  broken = backup.findBrokenBooks();
  assert(broken.length === 1 && broken[0].problem === 'missing', 'A company database that has been deleted is detected, before an empty one can be made in its place');
  await backup.recoverBooks(xyz);
  assert((await sqlite(dbOf('100001'), (q) => q.all("SELECT 1 FROM ledgers WHERE name = 'XYZ SECRET CUSTOMER'"))).length === 1, 'and it comes back with its records');
  assert(backup.findBrokenBooks().length === 0, 'Healthy books raise nothing');

  section('Data > All Exceptions, Repair, Migrate');
  r = await api('GET', `${B}/tools/exceptions`);
  assert(r.json.success && r.data.total === 0, 'Healthy books: no exceptions', r.raw);
  const okV = (await db.get('SELECT MIN(id) AS id FROM vouchers')).id;
  await db.run('UPDATE ledger_entries SET debit_amount = debit_amount + 123 WHERE id = (SELECT MIN(id) FROM ledger_entries WHERE voucher_id = ? AND debit_amount > 0)', [okV]);
  r = await api('GET', `${B}/tools/exceptions`);
  const un = r.data.groups.find((g) => g.key === 'unbalanced');
  assert(un && un.count === 1 && un.items[0].voucher_id === okV && /123/.test(un.items[0].text), 'A voucher that does not balance is listed, with the difference and a link to it', r.raw);
  r = await api('POST', `${B}/tools/repair`, {});
  assert(!r.json.success, 'Repair without confirmation is refused');
  const lines = await db.all('SELECT * FROM ledger_entries ORDER BY id');
  const repairsBefore = backup.listBackups().filter((b) => b.type === 'pre-repair').length;
  r = await api('POST', `${B}/tools/repair`, { confirm: true });
  assert(r.json.success && r.data.ok && r.data.safety.verified && fs.existsSync(r.data.safety.file), 'Repair makes a verified backup first and finishes', r.raw);
  assert(backup.listBackups().filter((b) => b.type === 'pre-repair').length === repairsBefore + 1, 'That backup is in the list');
  assert(r.data.steps.some((s) => /indexes rebuilt/.test(s.text)) && r.data.exceptions === 1, 'It rebuilds the indexes and points out the voucher that needs a person', r.raw);
  assert(JSON.stringify(await db.all('SELECT * FROM ledger_entries ORDER BY id')) === JSON.stringify(lines), 'Repair changed no entry at all');
  r = await api('GET', `${B}/tools/migrate`);
  assert(r.json.success && r.data.pending === 0 && r.data.applied === r.data.total, 'Migrate reports the open company as up to date', r.raw);
  const oldDir = path.join(tmp, 'old-rre', '100000'); fs.mkdirSync(oldDir, { recursive: true });
  const oldDb = path.join(oldDir, 'company.db');
  await sqlite(dbOf('100001'), (q) => q.run('VACUUM INTO ?', [oldDb]));
  await sqlite(oldDb, async (q) => { await q.run("UPDATE company_info SET name = 'Old Shop'"); await q.run("DELETE FROM app_settings WHERE key = 'company_uid'"); });
  const oldBytes = fs.readFileSync(oldDb);
  r = await api('POST', `${B}/tools/migrate`, { file: oldDb });
  assert(r.json.success && fs.existsSync(r.data.file), 'A company.db from an older installation is prepared', r.raw);
  r = await api('POST', `${B}/restore`, { file: r.data.file, target: 'new', confirm: true });
  assert(r.json.success && r.data.company.name === 'Old Shop' && r.data.company.created, 'and comes in as a new company', r.raw);
  const migrated = r.data.company.number;
  assert(fs.readFileSync(oldDb).equals(oldBytes), 'The older file itself is not modified');
  const notDb = path.join(tmp, 'holiday.db'); fs.writeFileSync(notDb, 'not a database');
  r = await api('POST', `${B}/tools/migrate`, { file: notDb });
  assert(!r.json.success && /not the data of an RRE Tally company/.test(r.json.error), 'A file that is not company data is refused', r.raw);
  await db.closeCompany(migrated);
  fs.rmSync(path.join(ROOT, migrated), { recursive: true });
  const reg2 = require('./core/paths').readRegistry(); reg2.companies = reg2.companies.filter((c) => c.number !== migrated); require('./core/paths').writeRegistry(reg2);
  await db.run('UPDATE ledger_entries SET debit_amount = debit_amount - 123 WHERE id = (SELECT MIN(id) FROM ledger_entries WHERE voucher_id = ? AND debit_amount > 0)', [okV]);

  // ------------------------------------------------------------------ the scenarios that need a process of their own
  fs.writeFileSync(path.join(tmp, 'shared.json'), JSON.stringify({ file: chosen, reports: before }));
  require('./core/companyBackup').saveSettings({ auto: { every30: true, daily: false, onClose: true } });
  await db.closeDb(); await db.closeCompany('100001'); await db.closeCompany('100002');

  section('11. The program is killed while working');
  const crash = await child('crash', { killOn: 'READY-TO-DIE' });
  assert(crash.killed, 'The program was killed with a saved voucher and an unfinished one', crash.out.slice(-800));
  await child('after-crash');

  section('12. An update whose database change fails');
  await child('failed-update');
  await child('after-failed-update');

  section('15. After a repair or reinstall');
  await child('repair');

  section('14. Moving to another Windows computer');
  await child('transfer');
}

// ------------------------------------------------------------------------------------------------ phases run in their own process
const phases = {
  async crash() {
    await start();
    const db = require('./core/db');
    const ids = await db.all("SELECT id FROM ledgers WHERE name IN ('BK Sales', 'BK Purchases') ORDER BY name");
    const r = await api('POST', '/api/vouchers', { voucher_type: 'Journal', date: '2026-07-01', narration: 'saved just before the crash', entries: [{ ledger_id: ids[0].id, debit_amount: 77, credit_amount: 0 }, { ledger_id: ids[1].id, debit_amount: 0, credit_amount: 77 }] });
    if (!r.json.success) throw new Error(r.raw);
    await db.run('BEGIN IMMEDIATE');
    await db.run("INSERT INTO ledgers (name, group_id) VALUES ('NEVER SAVED', 26)");
    console.log('READY-TO-DIE');
    await new Promise(() => setInterval(() => {}, 1000));
  },
  async 'after-crash'() {
    await start();
    const db = require('./core/db');
    let r = await api('GET', B);
    assert(r.data.recovery && r.data.recovery.companies.length >= 2 && r.data.recovery.companies.every((c) => c.ok), 'At the next start the unclean shutdown is noticed and every company database is checked', r.raw);
    assert(await db.get("SELECT 1 FROM vouchers WHERE narration = 'saved just before the crash'"), 'The voucher that had been saved is there');
    assert(!(await db.get("SELECT 1 FROM ledgers WHERE name = 'NEVER SAVED'")), 'The entry that had not been saved is rolled back, not half-recorded');
    assert(r.data.backups.some((b) => b.status === 'verified'), 'Verified backups are offered');
    r = await api('POST', `${B}/recovery/dismiss`, {});
    assert((await api('GET', B)).data.recovery === null, 'The recovery message can be dismissed');
    await require('./core/companyBackup').endSession();
    assert(!fs.existsSync(path.join(ROOT, '.rre-session.json')), 'A normal close leaves no "not closed properly" marker');
    process.exit(0);
  },
  async 'failed-update'() {
    const n = await count(dbOf('100000'), 'vouchers');
    fs.writeFileSync(path.join(tmp, 'vouchers-before-update.txt'), String(n));
    require('./core/migrations').MIGRATIONS.push({ id: '999_update_that_fails', description: 'test', statements: ['CREATE TABLE half_done (id INTEGER)', 'UPDATE table_that_does_not_exist SET x = 1'] });
    const info = await start();
    assert(info.dbError && /999_update_that_fails/.test(info.dbError), 'The failing update is reported', info.dbError);
    const pre = require('./core/companyBackup').listBackups().find((b) => b.type === 'pre-migration' && b.company_number === '100000');
    assert(pre && pre.status === 'verified', 'A verified backup was taken before the update touched the company');
    assert(await count(dbOf('100000'), 'vouchers') === n, 'No accounting data was lost');
    const t = await sqlite(dbOf('100000'), (q) => q.all("SELECT 1 FROM sqlite_master WHERE name = 'half_done'"));
    assert(t.length === 0, 'The half-finished database change was rolled back');
    process.exit(failed ? 1 : 0);
  },
  async 'after-failed-update'() {
    const info = await start();
    assert(!info.dbError, 'With the previous version again, the company opens normally', info.dbError);
    assert(await count(dbOf('100000'), 'vouchers') === Number(fs.readFileSync(path.join(tmp, 'vouchers-before-update.txt'), 'utf8')), 'with all its vouchers');
    await require('./core/companyBackup').endSession();
    process.exit(0);
  },
  async repair() {
    // what a repair or reinstall can leave behind: the books, but no company list, and a different build of the program
    fs.unlinkSync(path.join(ROOT, 'companies.json'));
    const cf = path.join(ROOT, 'backup-catalog.json');
    const c = JSON.parse(fs.readFileSync(cf, 'utf8')); c.build = 'the-previous-build'; fs.writeFileSync(cf, JSON.stringify(c));
    const counts = {}; for (const x of ['100000', '100001', '100002']) counts[x] = await count(dbOf(x), 'ledgers');
    const had = require('./core/companyBackup').listBackups().filter((b) => b.type === 'pre-update').length;
    await start();
    const r = await api('GET', B);
    assert(r.data.companies.map((x) => x.number).sort().join() === '100000,100001,100002', 'Existing company databases are found again, even without the company list', r.raw);
    assert(r.data.backups.filter((b) => b.type === 'pre-update').length === had + 3, 'Every company was backed up before the new build touched it');
    for (const x of Object.keys(counts)) assert(await count(dbOf(x), 'ledgers') >= counts[x], `Company ${x} still has its records (nothing reset or recreated empty)`);
    await require('./core/companyBackup').endSession();
    process.exit(0);
  },
  async transfer() {
    const { file, reports: original } = shared();
    await start();
    const db = require('./core/db');
    assert((await db.get('SELECT COUNT(*) AS n FROM vouchers')).n === 0, 'The second computer starts with no accounting data');
    const usb = path.join(tmp, 'computer-2', 'from-usb.zip');
    fs.copyFileSync(file, usb);
    let r = await api('POST', `${B}/inspect`, { file: usb });
    assert(r.json.success && r.data.company.name === 'ABC Traders' && r.data.contents.vouchers === 4, 'The backup file from the first computer is recognised and verified', r.raw);
    assert(r.data.targets[0].refused === null, 'It may be restored into the new, empty company');
    r = await api('POST', `${B}/restore`, { file: usb, target: '100000', confirm: true });
    assert(r.json.success, 'Restore on the second computer succeeds', r.raw);
    const now = await reports();
    assert(same(original, now).length === 0, 'Trial balance, balance sheet, profit and loss, outstandings and stock are identical to the first computer', same(original, now).join());
    assert(await count(path.join(ROOT, '100000', 'inventory', 'stockpilot.db'), 'products') === 2, 'The inventory database came across');
    await require('./core/companyBackup').endSession();
    process.exit(0);
  }
};

(phase ? phases[phase]() : main()).then(() => {
  console.log(`\n${passed} passed, ${failed} failed`);
  if (!failed) fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
}).catch((e) => { console.error('  ❌ [FAIL] crashed:', e.stack); console.log(`kept for inspection: ${tmp}`); process.exit(1); });
