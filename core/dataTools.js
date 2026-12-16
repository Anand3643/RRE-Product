/**
 * RRE Tally — Data > Troubleshooting: All Exceptions, Repair and Migrate, for the company that is open.
 *
 *  - exceptions() only reads.
 *  - repair() keeps a copy of the books first, checks the database and rebuilds its indexes. It never deletes or changes an entry:
 *    anything that needs an accounting decision is reported for the person to correct.
 *  - prepareMigration() turns a company database from an older RRE Tally into a file the normal restore can take. The original is only read.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('./db');
const backup = require('./companyBackup');

const bad = (m, s = 400) => Object.assign(new Error(m), { status: s });
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
function sqliteOnly() {
  if (db.isPostgres()) throw bad('This installation keeps its books in a cloud database. These tools are for companies stored on this computer.', 409);
}

async function tables() {
  return new Set((await db.all("SELECT name FROM sqlite_master WHERE type = 'table'")).map((r) => r.name));
}

/** Everything in the open company that looks wrong, grouped. Nothing is changed. */
async function exceptions() {
  sqliteOnly();
  const have = await tables();
  const groups = [];
  const check = async (key, title, fix, needs, sql, label) => {
    if (!needs.every((t) => have.has(t))) return;
    const rows = await db.all(sql);
    if (rows.length) groups.push({ key, title, fix, count: rows.length, items: rows.slice(0, 100).map((r) => ({ text: label(r), voucher_id: r.voucher_id || null })) });
  };
  const money = (n) => `₹${(Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  await check('unbalanced', 'Vouchers where debit and credit are not equal', 'Open the voucher and correct the amounts.', ['vouchers', 'ledger_entries'],
    `SELECT v.id AS voucher_id, v.voucher_no, v.voucher_type, v.date, SUM(e.debit_amount) - SUM(e.credit_amount) AS diff
       FROM vouchers v JOIN ledger_entries e ON e.voucher_id = v.id GROUP BY v.id HAVING ABS(diff) > 0.01 ORDER BY v.date`,
    (r) => `${r.voucher_type} ${r.voucher_no} of ${r.date}: difference ${money(Math.abs(r.diff))}`);
  await check('no-lines', 'Vouchers with an amount but no ledger lines', 'Open the voucher and enter its ledgers, or delete it.', ['vouchers', 'ledger_entries'],
    `SELECT v.id AS voucher_id, v.voucher_no, v.voucher_type, v.date FROM vouchers v
      WHERE ABS(COALESCE(v.total_amount, 0)) > 0.01 AND NOT EXISTS (SELECT 1 FROM ledger_entries e WHERE e.voucher_id = v.id) ORDER BY v.date`,
    (r) => `${r.voucher_type} ${r.voucher_no} of ${r.date}`);
  await check('duplicate-numbers', 'Voucher numbers used more than once', 'Open the later voucher and give it its own number.', ['vouchers'],
    `SELECT MAX(id) AS voucher_id, voucher_type, voucher_no, COUNT(*) AS n FROM vouchers
      WHERE TRIM(COALESCE(voucher_no, '')) != '' GROUP BY voucher_type, voucher_no HAVING n > 1`,
    (r) => `${r.voucher_type} ${r.voucher_no}: used ${r.n} times`);
  await check('missing-ledger', 'Entries that point to a ledger which no longer exists', 'Restore a backup from before the ledger was lost.', ['ledger_entries', 'ledgers'],
    `SELECT e.voucher_id, e.ledger_id FROM ledger_entries e LEFT JOIN ledgers l ON l.id = e.ledger_id WHERE l.id IS NULL`,
    (r) => `Voucher record ${r.voucher_id} uses ledger record ${r.ledger_id}`);
  await check('missing-group', 'Ledgers that are not under any group', 'Alter the ledger and choose its group.', ['ledgers', 'account_groups'],
    `SELECT l.name FROM ledgers l LEFT JOIN account_groups g ON g.id = l.group_id WHERE g.id IS NULL`,
    (r) => r.name);
  await check('orphan-lines', 'Ledger lines that belong to no voucher', 'Run Repair, then restore a backup if figures look wrong.', ['ledger_entries', 'vouchers'],
    `SELECT e.id FROM ledger_entries e LEFT JOIN vouchers v ON v.id = e.voucher_id WHERE v.id IS NULL`,
    (r) => `Ledger line record ${r.id}`);
  await check('orphan-stock', 'Stock lines that belong to no voucher or item', 'Check the stock summary against your records.', ['inventory_entries', 'vouchers', 'stock_items'],
    `SELECT i.id FROM inventory_entries i LEFT JOIN vouchers v ON v.id = i.voucher_id LEFT JOIN stock_items s ON s.id = i.stock_item_id WHERE v.id IS NULL OR s.id IS NULL`,
    (r) => `Stock line record ${r.id}`);
  await check('orphan-bills', 'Bill references that belong to no voucher', 'Check Outstandings for the party.', ['bill_allocations', 'vouchers'],
    `SELECT b.bill_ref FROM bill_allocations b LEFT JOIN vouchers v ON v.id = b.voucher_id WHERE v.id IS NULL`,
    (r) => `Bill ${r.bill_ref}`);
  return { total: groups.reduce((s, g) => s + g.count, 0), groups };
}

async function integrity() {
  try {
    const rows = (await db.all('PRAGMA integrity_check')).map((r) => r.integrity_check);
    return rows.length === 1 && rows[0] === 'ok' ? [] : rows.slice(0, 20);
  } catch (e) { return [e.message]; }
}

/** Data > Repair. */
async function repair({ confirm = false } = {}) {
  sqliteOnly();
  if (confirm !== true) throw bad('The repair was not confirmed.');
  const number = db.getCompanyNumber();
  const file = db.getDbPath();

  // 1. a copy first. A healthy company gets an ordinary verified backup; one too damaged for that gets its files copied as they are.
  let safety;
  try {
    const b = await backup.createBackup({ company: number, type: 'pre-repair' });
    safety = { file: b.file, filename: b.filename, verified: true };
  } catch (e) {
    const kept = `${file}.before-repair-${stamp()}`;
    try {
      for (const x of ['', '-wal', '-shm']) if (fs.existsSync(file + x)) fs.copyFileSync(file + x, kept + x);
    } catch (copyErr) { throw bad(`Nothing was done: a copy of the books could not be made first (${copyErr.message}).`, 500); }
    safety = { file: kept, filename: path.basename(kept), verified: false };
  }

  // 2. check, rebuild the indexes, check again - with no other request running
  const steps = [];
  let before = [], after = [];
  await require('./companies').exclusive(async () => {
    before = await integrity();
    steps.push(before.length ? { ok: false, text: `The database check found problems: ${before.slice(0, 3).join('; ')}` } : { ok: true, text: 'The database structure is in order' });
    try { await db.run('REINDEX'); steps.push({ ok: true, text: 'All indexes rebuilt' }); } catch (e) { steps.push({ ok: false, text: `The indexes could not be rebuilt: ${e.message}` }); }
    try { await db.run('PRAGMA wal_checkpoint(TRUNCATE)'); steps.push({ ok: true, text: 'All saved entries written into the company file' }); } catch (e) { steps.push({ ok: false, text: `Pending entries could not be written into the company file: ${e.message}` }); }
    after = await integrity();
    steps.push(after.length ? { ok: false, text: `After the repair the database check still fails: ${after.slice(0, 3).join('; ')}` } : { ok: true, text: 'Checked again after the repair: no problems' });
  });
  let found = null;
  try { found = await exceptions(); } catch (e) { steps.push({ ok: false, text: `The entries could not be checked: ${e.message}` }); }
  if (found) steps.push(found.total ? { ok: false, text: `${found.total} ${found.total === 1 ? 'entry needs' : 'entries need'} your attention (see All Exceptions)` } : { ok: true, text: 'All vouchers balance and no entries are missing their ledger' });
  return { ok: !after.length, found_damage: !!before.length, safety, steps, exceptions: found ? found.total : null };
}

/** Data > Migrate: what version the open company's data is at. */
async function migrationStatus() {
  sqliteOnly();
  const all = require('./migrations').MIGRATIONS.map((m) => m.id);
  const done = new Set((await db.all('SELECT id FROM schema_migrations')).map((r) => r.id));
  return { total: all.length, applied: all.filter((id) => done.has(id)).length, pending: all.filter((id) => !done.has(id)).length };
}

/**
 * Data > Migrate: takes a company.db (or .sqlite.bak) from an older RRE Tally and writes a clean, checked copy of it that the
 * restore screen can open. The chosen file, and anything next to it, is not modified.
 */
async function prepareMigration(source) {
  sqliteOnly();
  if (!source || !path.isAbsolute(source) || !/\.(db|sqlite|bak)$/i.test(source)) throw bad('Choose the company.db file of the older company.');
  if (!fs.existsSync(source)) throw bad('That file does not exist.', 404);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rre-migrate-'));
  try {
    const copy = path.join(work, 'source.db');
    fs.copyFileSync(source, copy);
    if (fs.existsSync(`${source}-wal`)) fs.copyFileSync(`${source}-wal`, `${copy}-wal`); // entries the older program had not folded in yet
    const dir = path.join(backup.getSettings().localDir, '_migrate');
    fs.mkdirSync(dir, { recursive: true });
    const out = path.join(dir, `migrate-${stamp()}.sqlite.bak`);
    const sqlite3 = require('sqlite3');
    await new Promise((resolve, reject) => {
      const s = new sqlite3.Database(copy, sqlite3.OPEN_READWRITE, (err) => {
        if (err) return reject(err);
        s.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('company_info', 'ledgers', 'vouchers')", (e, rows) => {
          if (e || rows.length !== 3) return s.close(() => reject(e || new Error('it has no companies, ledgers or vouchers in it')));
          return s.run('VACUUM INTO ?', [out], (e2) => s.close(() => (e2 ? reject(e2) : resolve())));
        });
      });
    }).catch((e) => { throw bad(`This file is not the data of an RRE Tally company (${e.message}). Nothing has been changed.`, 422); });
    return { file: out };
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}

module.exports = { exceptions, repair, migrationStatus, prepareMigration };
