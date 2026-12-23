const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { hashPassword, verifyPassword, verifyPasswordAsync, createSessionToken } = require('./security');
const { checkPassword } = require('./passwordPolicy');

// Determine the active company's data directory (see core/paths.js). One folder + database per company.
const paths = require('./paths');
let activeCompany = paths.DEFAULT_COMPANY;
let dataDir;
let dbPath;

// Single-folder override (used by tests): the folder IS the company; no other companies can be created.
const singleFolderMode = !!process.env.RRE_DATA_DIR;
if (singleFolderMode) {
  dataDir = path.resolve(process.env.RRE_DATA_DIR);
} else {
  const reg = paths.readRegistry();
  if (reg && reg.active && fs.existsSync(paths.companyDir(reg.active))) activeCompany = String(reg.active);
  dataDir = paths.companyDir(activeCompany);
}

try {
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
} catch (mErr) {
  console.warn('[Tally Core DB] Could not create dataDir, falling back to temp:', mErr.message);
  dataDir = path.join(process.env.TEMP || '.', 'TallyPrimeGold', 'data', activeCompany);
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
}

dbPath = path.resolve(dataDir, 'company.db');

// If the original company's database is missing or empty, copy a pre-seeded one from candidate resources
// (not with the central database: there, no SQLite file is ever used, so none is made on the server's disk - except in the
// PostgreSQL TEST mode RRE_PG_IMPORT_SQLITE=1, which loads this prepared copy into the test database)
// A NEW installation starts with an empty company of its own: an existing database is copied in ONLY when RRE_SEED_DB names one
// explicitly. (The installed app used to copy whatever database was bundled next to it: the business data and user accounts of the
// computer the installer was built on.)
// The automated tests (RRE_DATA_DIR = a throwaway test folder, never in the installed app) start from the FIXED TEST COMPANY: the
// built-in demo company that seedTallyMasters() creates - the same masters and sample vouchers every time, whatever the developer has
// entered in his own books. They never copy data/100000 (that is real business data, and it grows). RRE_DEMO_DATA=0 gives an empty one.
if (singleFolderMode && !paths.isPackaged && !process.env.RRE_SEED_DB && process.env.RRE_DEMO_DATA === undefined) process.env.RRE_DEMO_DATA = '1';
const seedAllowed = !!process.env.RRE_SEED_DB;
const needsSeed = seedAllowed && (process.env.RRE_DB !== 'postgres' || process.env.RRE_PG_IMPORT_SQLITE === '1') && activeCompany === paths.DEFAULT_COMPANY && (!fs.existsSync(dbPath) || (fs.existsSync(dbPath) && fs.statSync(dbPath).size < 1000));
if (needsSeed) {
  const candidateSeeds = process.env.RRE_SEED_DB
    ? [path.resolve(process.env.RRE_SEED_DB)]
    : [];

  for (const seedCandidate of candidateSeeds) {
    if (fs.existsSync(seedCandidate) && path.resolve(seedCandidate) !== dbPath) {
      try {
        fs.copyFileSync(seedCandidate, dbPath);
        console.log(`[Tally Core DB] Pre-seeded company database copied from ${seedCandidate} to: ${dbPath}`);
        break;
      } catch (e) {
        console.warn(`[Tally Core DB] Could not copy from ${seedCandidate}:`, e.message);
      }
    }
  }
}

// Session tokens are bound to the company they were issued in (see core/security.js)
require('./security').setCompanyProvider(() => activeCompany);

let db = null;

// ---------------------------------------------------------------------------------------------------- PostgreSQL (Supabase) mode
// RRE_DB=postgres + DATABASE_URL: every company lives in one shared PostgreSQL database instead of a SQLite file (core/pgAdapter.js).
const PG = process.env.RRE_DB === 'postgres';
const pgAdapter = PG ? require('./pgAdapter') : null;
let pgReady = null; const pgCompanies = new Set();
function ensurePg() {
  if (!pgReady) {
    if (!process.env.DATABASE_URL) return Promise.reject(new Error('RRE_DB=postgres needs DATABASE_URL in .env (see docs/CLOUD_DATABASE.md).'));
    pgReady = (async () => {
      await pgAdapter.init(process.env.DATABASE_URL);
      await pgAdapter.withClient(async (c) => { await c.query('SET ROLE rre_app'); for (const r of (await c.query('SELECT company_no FROM rre_meta.companies')).rows) pgCompanies.add(r.company_no); });
      if (!pgCompanies.has(activeCompany)) await registerPgCompany(activeCompany, 'company');
      // test suites only: an empty company is filled from the SQLite copy the test prepared, so every suite runs unchanged on PostgreSQL
      if (process.env.RRE_PG_IMPORT_SQLITE === '1' && fs.existsSync(dbPath)) {
        const empty = await pgAdapter.withClient(async (c) => { await c.query('SET ROLE rre_app; SET search_path = rre, public'); await c.query("SELECT set_config('rre.company_id', $1, false)", [activeCompany]); const n = (await c.query('SELECT count(*)::int n FROM company_info')).rows[0].n; await c.query('RESET ROLE'); await c.query("SELECT set_config('rre.company_id', '', false)"); return n === 0; });
        if (empty) await require('./pgImport').importCompany({ sqliteFile: dbPath, company: activeCompany, log: (m) => console.log('[Tally Core DB] ' + m) });
      }
      console.log(`[Tally Core DB] Connected to PostgreSQL (company ${activeCompany}; ${pgCompanies.size} compan${pgCompanies.size === 1 ? 'y' : 'ies'} in the database)`);
    })();
    pgReady.catch((e) => {
      const cert = /certificate|self[- ]signed|CERT_|UNABLE_TO_VERIFY/i.test(String(e.code || '') + ' ' + e.message);
      console.error('[Tally Core DB] PostgreSQL connection failed:', e.message + (cert ? '\n  The database certificate could not be verified. Download the CA certificate from Supabase (Project Settings > Database > SSL) and set RRE_PG_CA_FILE to its path in .env.' : ''));
      pgReady = null;
    });
  }
  return pgReady;
}
/** PostgreSQL mode: the companies in the database (not customers' own books), for the company list. */
async function pgCompanyRows() {
  await ensurePg();
  return pgAdapter.withClient(async (c) => { await c.query('SET ROLE rre_app'); return (await c.query("SELECT company_no, name, created_at FROM rre_meta.companies WHERE kind = 'company' ORDER BY company_no")).rows; });
}
async function setPgCompanyName(number, name) {
  await ensurePg();
  await pgAdapter.withClient(async (c) => { await c.query('SET ROLE rre_app'); await c.query('UPDATE rre_meta.companies SET name = $2 WHERE company_no = $1', [String(number), name]); });
}
/** PostgreSQL mode: the company's rows go to a checksummed file (npm run db:restore can load it) before a destructive reset. */
async function pgSafetySnapshot(reason) {
  const co = getCompanyNumber();
  const out = path.join(getDataDir(), 'backups', `cloud-${co}-${reason}-${new Date().toISOString().replace(/[:.]/g, '-')}.json.gz`);
  await require('../scripts/pg-backup').backup(null, { shared: true, companies: [co], out, log: (m) => console.log('[Disaster Recovery] ' + m) });
}
async function registerPgCompany(number, kind = 'company', name = null) {
  await pgAdapter.withClient(async (c) => { await c.query('SET ROLE rre_app'); await c.query('INSERT INTO rre_meta.companies (company_no, kind, name) VALUES ($1, $2, $3) ON CONFLICT (company_no) DO NOTHING', [String(number), kind, name]); });
  pgCompanies.add(String(number));
}

function connectDb() {
  if (PG) return null;
  if (db) return db;
  db = new sqlite3.Database(dbPath, (err) => {
    if (err) {
      console.error('Failed to open Tally company database:', err.message);
    } else {
      console.log(`[Tally Core DB] Connected to Company 100000 database at: ${dbPath}`);
    }
  });
  return db;
}

// Initial connection
connectDb();

function closeDb() {
  if (PG) return Promise.resolve();
  return new Promise((resolve) => {
    if (!db) return resolve();
    db.close((err) => {
      if (err) console.warn('[Tally Core DB] Close warning:', err.message);
      db = null;
      resolve();
    });
  });
}

function reopenDb() {
  return new Promise((resolve) => {
    connectDb();
    resolve();
  });
}

/** Points this process at another company's database. Callers (core/companies.js) coordinate the rest. */
async function switchDatabase(number) {
  if (singleFolderMode) throw new Error('Company switching is unavailable when RRE_DATA_DIR is set.');
  const dir = paths.companyDir(number);
  fs.mkdirSync(dir, { recursive: true });
  if (PG) await ensurePg().then(() => registerPgCompany(number));
  await closeDb();
  activeCompany = String(number);
  dataDir = dir;
  dbPath = path.resolve(dir, 'company.db');
  connectDb();
}
// ---------------------------------------------------------------------------------------------------- per-request company
// The application has one "active" company (the one the owner works in). In addition, any request can run INSIDE another company
// (withCompany): every query, file path and company number then belongs to that company, on its own database connection, without
// touching the active one. This is how each self-registered customer gets private books of their own, side by side with everyone else.
const { AsyncLocalStorage } = require('async_hooks');
const als = new AsyncLocalStorage();
const conns = new Map(); // company number -> { db, dir, path }
const otherRoot = singleFolderMode ? path.join(path.resolve(process.env.RRE_DATA_DIR), '_companies') : null;
const companyDirOf = (number) => (singleFolderMode ? path.join(otherRoot, String(number)) : paths.companyDir(number));
const ctxCompany = () => { const st = als.getStore(); return st && st.company && String(st.company) !== activeCompany ? String(st.company) : null; };
function handleFor(number) {
  let h = conns.get(number);
  if (!h) {
    const dir = companyDirOf(number); fs.mkdirSync(dir, { recursive: true });
    const p = path.resolve(dir, 'company.db');
    h = { dir, path: p, db: PG ? null : new sqlite3.Database(p, (err) => { if (err) console.error('Failed to open company ' + number + ':', err.message); }) };
    conns.set(number, h);
  }
  return h;
}
const curDb = () => { const c = ctxCompany(); if (c) return handleFor(c).db; if (!db) connectDb(); return db; };
/** Runs fn with everything (queries, data folder, company number) belonging to the given company. */
const withCompany = (number, fn) => als.run({ ...(als.getStore() || {}), company: number == null ? null : String(number) }, fn);
/** Runs fn knowing who is signed in (PostgreSQL: the _created_by audit column of every row written). */
const withRequestUser = (user, fn) => als.run({ ...(als.getStore() || {}), user: user ? user.userId : null }, fn);
const companyExists = (number) => (PG ? pgCompanies.has(String(number)) : fs.existsSync(path.join(companyDirOf(number), 'company.db')));
function closeCompany(number) { if (PG) { conns.delete(String(number)); return Promise.resolve(); } const h = conns.get(String(number)); if (!h) return Promise.resolve(); conns.delete(String(number)); return new Promise((r) => h.db.close(() => r())); }
const getDbPath = () => { const c = ctxCompany(); return c ? handleFor(c).path : dbPath; };
const getDataDir = () => { const c = ctxCompany(); return c ? handleFor(c).dir : dataDir; };
const getCompanyNumber = () => ctxCompany() || activeCompany;
const getActiveCompanyNumber = () => activeCompany; // the owner's company, whatever company the current request runs in

// Promisified query wrappers
const pgCtx = (system) => { const st = als.getStore() || {}; return { company: system ? activeCompany : getCompanyNumber(), user: st.user == null ? null : st.user, txId: st.txId || null }; };
/** Runs fn as one transaction's work (core/tx.js): on PostgreSQL its statements, and only those, use the transaction's connection. */
const withTxContext = (fn) => als.run({ ...(als.getStore() || {}), txId: crypto.randomUUID() }, fn);
const refreshUsersAfter = (sql) => { if (/^\s*(UPDATE|DELETE)\s+(FROM\s+)?users\b/i.test(sql) && !/^\s*UPDATE users SET (last_login|failed_logins)/i.test(sql)) setImmediate(() => { try { require('./identity').refreshAll(); } catch (e) { /* identity not loaded yet */ } }); };
const pgCall = async (fn, sql, params, system) => {
  await ensurePg();
  const ctx = pgCtx(system);
  if (!system && !pgCompanies.has(String(ctx.company))) await registerPgCompany(ctx.company, /^U\d+$/.test(ctx.company) ? 'customer' : 'company');
  const out = await pgAdapter[fn](sql, params, ctx);
  if (fn === 'run') refreshUsersAfter(sql);
  return out;
};
const run = (sql, params = []) => {
  if (PG) return pgCall('run', sql, params, false);
  return new Promise((resolve, reject) => {
    curDb().run(sql, params, function (err) {
      if (err) reject(err);
      else {
        const out = { lastID: this.lastID, changes: this.changes };
        // any change to accounts made outside the identity service (portal, legacy routes) must reach the live session cache
        if (/^\s*(UPDATE|DELETE)\s+(FROM\s+)?users\b/i.test(sql) && !/^\s*UPDATE users SET (last_login|failed_logins)/i.test(sql)) setImmediate(() => { try { require('./identity').refreshAll(); } catch (e) { /* identity not loaded yet */ } });
        resolve(out);
      }
    });
  });
};

const get =(sql, params = []) => {
  if (PG) return pgCall('get', sql, params, false);
  return new Promise((resolve, reject) => {
    curDb().get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
};

const all = (sql, params = []) => {
  if (PG) return pgCall('all', sql, params, false);
  return new Promise((resolve, reject) => {
    curDb().all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows);
    });
  });
};

// Account data (users, sessions, reset tokens) always lives in the active company's database, even while a request runs inside a customer's own company.
const sys = PG ? {
  run: (sql, params = []) => pgCall('run', sql, params, true),
  get: (sql, params = []) => pgCall('get', sql, params, true),
  all: (sql, params = []) => pgCall('all', sql, params, true)
} : {
  run: (sql, params = []) => new Promise((res, rej) => { if (!db) connectDb(); db.run(sql, params, function (e) { if (e) rej(e); else res({ lastID: this.lastID, changes: this.changes }); }); }),
  get: (sql, params = []) => new Promise((res, rej) => { if (!db) connectDb(); db.get(sql, params, (e, r) => (e ? rej(e) : res(r))); }),
  all: (sql, params = []) => new Promise((res, rej) => { if (!db) connectDb(); db.all(sql, params, (e, r) => (e ? rej(e) : res(r))); })
};

async function initDb() {
  await run('PRAGMA foreign_keys = ON');
  try {
    await run('PRAGMA journal_mode = WAL');
    await run('PRAGMA synchronous = NORMAL');
    await run('PRAGMA busy_timeout = 5000');
  } catch (pErr) {}

  // 1. Company Information Master
  await run(`
    CREATE TABLE IF NOT EXISTS company_info (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_number TEXT DEFAULT '100000',
      name TEXT NOT NULL,
      formal_name TEXT,
      financial_year_from TEXT NOT NULL,
      books_beginning_from TEXT NOT NULL,
      gstin TEXT,
      pan TEXT,
      address TEXT,
      state TEXT,
      state_code TEXT,
      pin_code TEXT,
      currency_symbol TEXT DEFAULT '₹',
      formal_currency_name TEXT DEFAULT 'INR'
    )
  `);

  // 2. Account Groups (Statutory Tally 28 Groups)
  await run(`
    CREATE TABLE IF NOT EXISTS account_groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      nature TEXT NOT NULL, -- 'Assets', 'Liabilities', 'Income', 'Expenses'
      parent_id INTEGER,
      affects_gross_profit INTEGER DEFAULT 0,
      is_primary INTEGER DEFAULT 0,
      FOREIGN KEY(parent_id) REFERENCES account_groups(id)
    )
  `);

  // 3. Ledger Accounts Master
  await run(`
    CREATE TABLE IF NOT EXISTS ledgers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      group_id INTEGER NOT NULL,
      opening_balance REAL DEFAULT 0,
      opening_balance_type TEXT DEFAULT 'Dr', -- 'Dr' or 'Cr'
      gstin TEXT,
      pan TEXT,
      address TEXT,
      state TEXT DEFAULT 'Tamil Nadu',
      state_code TEXT DEFAULT '33',
      credit_period INTEGER DEFAULT 30,
      bank_account_no TEXT,
      bank_ifsc TEXT,
      maintain_bill_by_bill INTEGER DEFAULT 1,
      is_active INTEGER DEFAULT 1,
      description TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(group_id) REFERENCES account_groups(id)
    )
  `);

  // 4. Units of Measure (UoM)
  await run(`
    CREATE TABLE IF NOT EXISTS units_of_measure (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT UNIQUE NOT NULL,
      formal_name TEXT NOT NULL,
      decimal_places INTEGER DEFAULT 0
    )
  `);

  // 5. Stock Groups
  await run(`
    CREATE TABLE IF NOT EXISTS stock_groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      parent_id INTEGER,
      FOREIGN KEY(parent_id) REFERENCES stock_groups(id)
    )
  `);

  // 6. Godowns / Locations
  await run(`
    CREATE TABLE IF NOT EXISTS godowns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      location TEXT,
      is_active INTEGER DEFAULT 1
    )
  `);

  // 7. Cost Centres Master
  await run(`
    CREATE TABLE IF NOT EXISTS cost_centres (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      category TEXT DEFAULT 'Primary'
    )
  `);

  // 8. Stock Items Master
  await run(`
    CREATE TABLE IF NOT EXISTS stock_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      stock_group_id INTEGER NOT NULL,
      uom_id INTEGER NOT NULL,
      hsn_code TEXT,
      gst_rate REAL DEFAULT 18.0,
      opening_qty REAL DEFAULT 0,
      opening_rate REAL DEFAULT 0,
      opening_val REAL DEFAULT 0,
      standard_cost REAL DEFAULT 0,
      standard_price REAL DEFAULT 0,
      is_active INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(stock_group_id) REFERENCES stock_groups(id),
      FOREIGN KEY(uom_id) REFERENCES units_of_measure(id)
    )
  `);

  // 9. Vouchers Header (Double-Entry Envelope)
  await run(`
    CREATE TABLE IF NOT EXISTS vouchers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      voucher_type TEXT NOT NULL, -- 'Contra', 'Payment', 'Receipt', 'Journal', 'Sales', 'Purchase', 'Credit Note', 'Debit Note', 'Stock Journal'
      voucher_no TEXT NOT NULL UNIQUE,
      date TEXT NOT NULL,
      effective_date TEXT,
      reference_no TEXT,
      narration TEXT,
      party_ledger_id INTEGER,
      total_amount REAL NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(party_ledger_id) REFERENCES ledgers(id)
    )
  `);

  // 10. General Ledger Entries (Strict Double Entry: Sum(Dr) = Sum(Cr))
  await run(`
    CREATE TABLE IF NOT EXISTS ledger_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      voucher_id INTEGER NOT NULL,
      ledger_id INTEGER NOT NULL,
      entry_type TEXT NOT NULL, -- 'Dr' or 'Cr'
      debit_amount REAL DEFAULT 0,
      credit_amount REAL DEFAULT 0,
      particulars TEXT,
      cost_centre_id INTEGER,
      sort_order INTEGER DEFAULT 0,
      FOREIGN KEY(voucher_id) REFERENCES vouchers(id) ON DELETE CASCADE,
      FOREIGN KEY(ledger_id) REFERENCES ledgers(id),
      FOREIGN KEY(cost_centre_id) REFERENCES cost_centres(id)
    )
  `);

  // 11. Inventory Movements (Item Allocation in Vouchers)
  await run(`
    CREATE TABLE IF NOT EXISTS inventory_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      voucher_id INTEGER NOT NULL,
      stock_item_id INTEGER NOT NULL,
      direction TEXT NOT NULL, -- 'IN' (Purchase/Inward) or 'OUT' (Sales/Outward)
      quantity REAL NOT NULL,
      rate REAL NOT NULL,
      amount REAL NOT NULL,
      discount_pct REAL DEFAULT 0,
      godown_id INTEGER,
      FOREIGN KEY(voucher_id) REFERENCES vouchers(id) ON DELETE CASCADE,
      FOREIGN KEY(stock_item_id) REFERENCES stock_items(id),
      FOREIGN KEY(godown_id) REFERENCES godowns(id)
    )
  `);

  // 12. Bill-by-Bill Allocation Master (For Outstandings & Ageing)
  await run(`
    CREATE TABLE IF NOT EXISTS bill_allocations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      voucher_id INTEGER NOT NULL,
      ledger_id INTEGER NOT NULL,
      bill_type TEXT NOT NULL, -- 'New Ref', 'Agst Ref', 'Advance', 'On Account'
      bill_ref TEXT NOT NULL,
      amount REAL NOT NULL,
      due_date TEXT,
      FOREIGN KEY(voucher_id) REFERENCES vouchers(id) ON DELETE CASCADE,
      FOREIGN KEY(ledger_id) REFERENCES ledgers(id)
    )
  `);

  // 13. Bank Reconciliation Master
  await run(`
    CREATE TABLE IF NOT EXISTS bank_reconciliation (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_entry_id INTEGER NOT NULL UNIQUE,
      bank_clearing_date TEXT,
      instrument_no TEXT,
      status TEXT DEFAULT 'Pending', -- 'Pending' or 'Cleared'
      FOREIGN KEY(ledger_entry_id) REFERENCES ledger_entries(id) ON DELETE CASCADE
    )
  `);

  // 14. Tally Security Control & Multi-User Accounts
  await run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL COLLATE NOCASE,
      password TEXT NOT NULL,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'Data Entry',
      email TEXT,
      phone TEXT,
      status TEXT DEFAULT 'Active',
      allow_backdated_entries INTEGER DEFAULT 1,
      disallowed_vouchers TEXT DEFAULT '',
      auth_provider TEXT DEFAULT 'local',
      google_id TEXT,
      avatar_url TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      last_login DATETIME
    )
  `);

  // Column migrations for Google and Email Authentication
  try { await run("ALTER TABLE users ADD COLUMN auth_provider TEXT DEFAULT 'local'"); } catch (e) {}
  try { await run("ALTER TABLE users ADD COLUMN google_id TEXT"); } catch (e) {}
  try { await run("ALTER TABLE users ADD COLUMN avatar_url TEXT"); } catch (e) {}

  // 15. User Login Audit Trail
  await run(`
    CREATE TABLE IF NOT EXISTS user_logins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      username TEXT NOT NULL,
      role TEXT NOT NULL,
      ip_address TEXT,
      user_agent TEXT,
      login_time DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE SET NULL
    )
  `);

  // 16. Sales Quotations / Estimates (Zoho Books-style)
  await run(`
    CREATE TABLE IF NOT EXISTS quotations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quote_no TEXT NOT NULL UNIQUE,
      revision INTEGER DEFAULT 0,
      parent_quote_id INTEGER,
      date TEXT NOT NULL,
      expiry_date TEXT,
      party_ledger_id INTEGER,
      customer_name TEXT,
      customer_email TEXT,
      customer_phone TEXT,
      customer_gstin TEXT,
      billing_address TEXT,
      place_of_supply TEXT,
      place_of_supply_code TEXT,
      reference_no TEXT,
      salesperson TEXT,
      subject TEXT,
      status TEXT NOT NULL DEFAULT 'Draft', -- Draft, Sent, Accepted, Declined, Expired, Invoiced
      discount_pct REAL DEFAULT 0,
      shipping_charges REAL DEFAULT 0,
      subtotal REAL DEFAULT 0,
      discount_amount REAL DEFAULT 0,
      taxable_amount REAL DEFAULT 0,
      cgst REAL DEFAULT 0,
      sgst REAL DEFAULT 0,
      igst REAL DEFAULT 0,
      round_off REAL DEFAULT 0,
      total REAL DEFAULT 0,
      customer_notes TEXT,
      terms TEXT,
      next_followup_date TEXT,
      converted_voucher_id INTEGER,
      created_by TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(party_ledger_id) REFERENCES ledgers(id),
      FOREIGN KEY(converted_voucher_id) REFERENCES vouchers(id) ON DELETE SET NULL
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS quotation_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quotation_id INTEGER NOT NULL,
      stock_item_id INTEGER,
      item_name TEXT NOT NULL,
      description TEXT,
      hsn_code TEXT,
      uom TEXT,
      quantity REAL NOT NULL DEFAULT 1,
      rate REAL NOT NULL DEFAULT 0,
      discount_pct REAL DEFAULT 0,
      gst_rate REAL DEFAULT 18,
      amount REAL NOT NULL DEFAULT 0,
      sort_order INTEGER DEFAULT 0,
      FOREIGN KEY(quotation_id) REFERENCES quotations(id) ON DELETE CASCADE,
      FOREIGN KEY(stock_item_id) REFERENCES stock_items(id)
    )
  `);

  // 17. Quote Follow-up Activity Log
  await run(`
    CREATE TABLE IF NOT EXISTS quotation_followups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quotation_id INTEGER NOT NULL,
      followup_date TEXT NOT NULL,
      mode TEXT DEFAULT 'Call', -- Call, Email, WhatsApp, Visit, Meeting
      notes TEXT,
      outcome TEXT, -- Interested, Negotiating, No Response, Revised, Won, Lost
      next_followup_date TEXT,
      done_by TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(quotation_id) REFERENCES quotations(id) ON DELETE CASCADE
    )
  `);

  // Performance Indexes for High-Throughput Queries & Scalability
  await run('CREATE INDEX IF NOT EXISTS idx_quotations_date ON quotations(date)');
  await run('CREATE INDEX IF NOT EXISTS idx_quotations_status ON quotations(status)');
  await run('CREATE INDEX IF NOT EXISTS idx_quotations_followup ON quotations(next_followup_date)');
  await run('CREATE INDEX IF NOT EXISTS idx_quotation_items_q ON quotation_items(quotation_id)');
  await run('CREATE INDEX IF NOT EXISTS idx_quotation_followups_q ON quotation_followups(quotation_id)');
  await run('CREATE INDEX IF NOT EXISTS idx_vouchers_date ON vouchers(date)');
  await run('CREATE INDEX IF NOT EXISTS idx_vouchers_type ON vouchers(voucher_type)');
  await run('CREATE INDEX IF NOT EXISTS idx_vouchers_no ON vouchers(voucher_no)');
  await run('CREATE INDEX IF NOT EXISTS idx_ledger_entries_vch ON ledger_entries(voucher_id)');
  await run('CREATE INDEX IF NOT EXISTS idx_ledger_entries_ldg ON ledger_entries(ledger_id)');
  await run('CREATE INDEX IF NOT EXISTS idx_inventory_entries_vch ON inventory_entries(voucher_id)');
  await run('CREATE INDEX IF NOT EXISTS idx_inventory_entries_item ON inventory_entries(stock_item_id)');
  await run('CREATE INDEX IF NOT EXISTS idx_bill_allocations_vch ON bill_allocations(voucher_id)');
  await run('CREATE INDEX IF NOT EXISTS idx_bill_allocations_ldg ON bill_allocations(ledger_id)');
  await run('CREATE INDEX IF NOT EXISTS idx_user_logins_user ON user_logins(user_id)');
  await run('CREATE INDEX IF NOT EXISTS idx_user_logins_time ON user_logins(login_time)');

  // a brand-new installation: an EMPTY company of its own (standard groups and core ledgers, no sample customers, stock or vouchers);
  // the sample data is still one click away (Load demo data). RRE_DEMO_DATA=1 starts with the samples instead.
  const freshInstall = !Number((await get('SELECT COUNT(*) AS c FROM company_info')).c);
  if (freshInstall && process.env.RRE_DEMO_DATA !== '1') {
    // standard groups and core ledgers only. The company row is written LAST: a start that stops half way is simply done again.
    await ensureDefaultGroups();
    await resetCleanCompany({ backup: false, fresh: true });
    const now = new Date();
    const fy = `${now.getFullYear() - (now.getMonth() < 3 ? 1 : 0)}-04-01`;
    await run(`INSERT INTO company_info (company_number, name, formal_name, financial_year_from, books_beginning_from, gstin, pan, address, state, state_code, pin_code)
      VALUES ('100000', 'My Company', 'My Company', ?, ?, '', '', '', 'Tamil Nadu', '33', '')`, [fy, fy]);
    console.log('[Tally Core DB] New installation: an empty company was created (its details are asked on the welcome screen).');
  } else {
    await seedTallyMasters();
    await ensureDefaultGroups();
  }
  await seedStandardTallyLedgers();
  await seedDefaultUsers(); // security columns, first-run administrator, and account hardening for existing databases
}

// ========================================================
// 96 STANDARD TALLY ERP 9 LEDGER-GROUP DICTIONARY
// ========================================================
const STANDARD_TALLY_LEDGERS = [
  // Page 1: Direct Expenses (1-14)
  { sno: 1, name: 'Carriage', group: 'Direct Expenses', side: 'Dr' },
  { sno: 2, name: 'Carriage Inward / Carriage on Purchase', group: 'Direct Expenses', side: 'Dr' },
  { sno: 3, name: 'Custom Duty Of Import', group: 'Direct Expenses', side: 'Dr' },
  { sno: 4, name: 'Dock Charge (Inward)', group: 'Direct Expenses', side: 'Dr' },
  { sno: 5, name: 'Factory Duty', group: 'Direct Expenses', side: 'Dr' },
  { sno: 6, name: 'Factory Expenses & Insurance', group: 'Direct Expenses', side: 'Dr' },
  { sno: 7, name: 'Freight Inward', group: 'Direct Expenses', side: 'Dr' },
  { sno: 8, name: 'Fuel, Heating & Lighting', group: 'Direct Expenses', side: 'Dr' },
  { sno: 9, name: 'Gas, Water & Oil', group: 'Direct Expenses', side: 'Dr' },
  { sno: 10, name: 'Grease', group: 'Direct Expenses', side: 'Dr' },
  { sno: 11, name: 'Manufacturing Exp.', group: 'Direct Expenses', side: 'Dr' },
  { sno: 12, name: 'Motive Power, Coal', group: 'Direct Expenses', side: 'Dr' },
  { sno: 13, name: 'Royalty Based On Product', group: 'Direct Expenses', side: 'Dr' },
  { sno: 14, name: 'Wages', group: 'Direct Expenses', side: 'Dr' },

  // Page 1 & 2: Indirect Expenses (15-52)
  { sno: 15, name: 'Advertisement', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 16, name: 'Audit Fees', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 17, name: 'Bad Debts', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 18, name: 'Bank Charges', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 19, name: 'Boxes & Labels', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 20, name: 'Brokerage', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 21, name: 'Carriage Outward / Carriage on sales', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 22, name: 'Commission', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 23, name: 'Conveyance Expenses', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 24, name: 'Depreciation', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 25, name: 'Discount', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 26, name: 'Discount On Debtors', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 27, name: 'Distributive Expenses', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 28, name: 'Entertainment Expenses', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 29, name: 'Establishment Expenses', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 30, name: 'Export Duty', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 31, name: 'Freight Outward', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 32, name: 'General Expenses', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 33, name: 'Insurance', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 34, name: 'Interest', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 35, name: 'Interest on Capital', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 36, name: 'Legal Charge & Law fess', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 37, name: 'License Fess', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 38, name: 'Loss Theft By Fire', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 39, name: 'Office Expenses', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 40, name: 'Office Lighting', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 41, name: 'Packing Expense', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 42, name: 'Postage & Telegram', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 43, name: 'Printing', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 44, name: 'Provisional for Bad debts(New/Old)', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 45, name: 'Rent, Rates & Taxes', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 46, name: 'Repair & Renewals', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 47, name: 'Salary', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 48, name: 'Stationary', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 49, name: 'Sundry Expenses', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 50, name: 'Telephone Exp', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 51, name: 'Trade Exp', group: 'Indirect Expenses', side: 'Dr' },
  { sno: 52, name: 'Travelling Expenses', group: 'Indirect Expenses', side: 'Dr' },

  // Page 2: Indirect Income (53-60)
  { sno: 53, name: 'Bad Debts Received', group: 'Indirect Incomes', side: 'Cr' },
  { sno: 54, name: 'Commission (Cr)', group: 'Indirect Incomes', side: 'Cr' },
  { sno: 55, name: 'Discount (Cr)', group: 'Indirect Incomes', side: 'Cr' },
  { sno: 56, name: 'Discount On creditors', group: 'Indirect Incomes', side: 'Cr' },
  { sno: 57, name: 'Interest (Cr)', group: 'Indirect Incomes', side: 'Cr' },
  { sno: 58, name: 'Interest on drawing', group: 'Indirect Incomes', side: 'Cr' },
  { sno: 59, name: 'Interest Received', group: 'Indirect Incomes', side: 'Cr' },
  { sno: 60, name: 'Rent Received', group: 'Indirect Incomes', side: 'Cr' },

  // Page 2: Fixed Assets (61-71)
  { sno: 61, name: 'Brand', group: 'Fixed Assets', side: 'Dr' },
  { sno: 62, name: 'Building', group: 'Fixed Assets', side: 'Dr' },
  { sno: 63, name: 'Business Premises', group: 'Fixed Assets', side: 'Dr' },
  { sno: 64, name: 'Freehold / lease Hold Hand', group: 'Fixed Assets', side: 'Dr' },
  { sno: 65, name: 'Land', group: 'Fixed Assets', side: 'Dr' },
  { sno: 66, name: 'Machinery', group: 'Fixed Assets', side: 'Dr' },
  { sno: 67, name: 'Motor Vehicle', group: 'Fixed Assets', side: 'Dr' },
  { sno: 68, name: 'Office Furniture & Fitting', group: 'Fixed Assets', side: 'Dr' },
  { sno: 69, name: 'Patents', group: 'Fixed Assets', side: 'Dr' },
  { sno: 70, name: 'Plant', group: 'Fixed Assets', side: 'Dr' },
  { sno: 71, name: "Tools/ Office Equipment's", group: 'Fixed Assets', side: 'Dr' },

  // Page 2: Bank & Cash (72-73)
  { sno: 72, name: 'Bank / Cash at Bank', group: 'Bank Accounts', side: 'Dr' },
  { sno: 73, name: 'Cash / Cash In Hand', group: 'Cash-in-hand', side: 'Dr' },

  // Page 3: Bank OD & Capital (74-76)
  { sno: 74, name: 'Bank Overdraft', group: 'Bank OD A/c', side: 'Cr' },
  { sno: 75, name: 'Capital', group: 'Capital Account', side: 'Cr' },
  { sno: 76, name: 'Drawings', group: 'Capital Account', side: 'Dr' },

  // Page 3: Purchase & Sales (77-80)
  { sno: 77, name: 'Purchase', group: 'Purchase Accounts', side: 'Dr' },
  { sno: 78, name: 'Purchase Return /Return Outward', group: 'Purchase Accounts', side: 'Cr' },
  { sno: 79, name: 'Sales', group: 'Sales Accounts', side: 'Cr' },
  { sno: 80, name: 'Sales Return / Return Inward', group: 'Sales Accounts', side: 'Dr' },

  // Page 3: Stock & Current Assets (81-86)
  { sno: 81, name: 'Stock Opening', group: 'Stock-in-hand', side: 'Dr' },
  { sno: 82, name: 'Stock Closing', group: 'Stock-in-hand', side: 'Dr' },
  { sno: 83, name: 'Bills Receivable (BR)', group: 'Current Assets', side: 'Dr' },
  { sno: 84, name: 'Goodwill', group: 'Current Assets', side: 'Dr' },
  { sno: 85, name: 'Outstanding Income', group: 'Current Assets', side: 'Dr' },
  { sno: 86, name: 'Prepaid Expenses', group: 'Current Assets', side: 'Dr' },

  // Page 3: Current Liabilities & Loans (87-91)
  { sno: 87, name: 'Outstanding Expenses', group: 'Current Liabilities', side: 'Cr' },
  { sno: 88, name: 'Bills Payable (BP)', group: 'Current Liabilities', side: 'Cr' },
  { sno: 89, name: 'Prepaid Income', group: 'Current Liabilities', side: 'Cr' },
  { sno: 90, name: 'Loans (Dr.)', group: 'Loans & Advances (Asset)', side: 'Dr' },
  { sno: 91, name: 'Loans (Cr)', group: 'Loans (Liability)', side: 'Cr' },

  // Page 3: Duties, Reserve, Investment, Debtors/Creditors (92-96)
  { sno: 92, name: 'GST (CGST – SGST – IGST)', group: 'Duties & Taxes', side: 'Cr' },
  { sno: 93, name: 'Reserve Fund', group: 'Reserves & Surplus', side: 'Cr' },
  { sno: 94, name: 'Investment', group: 'Investments', side: 'Dr' },
  { sno: 95, name: 'Sundry Creditors', group: 'Sundry Creditors', side: 'Cr' },
  { sno: 96, name: 'Sundry Debtors', group: 'Sundry Debtors', side: 'Dr' }
];

async function seedStandardTallyLedgers(opts = {}) {
  try {
    const cols = (await all('PRAGMA table_info(ledgers)')).map(c => c.name);
    if (!cols.includes('description')) {
      await run('ALTER TABLE ledgers ADD COLUMN description TEXT');
    }
  } catch (err) {}

  // Clear any existing Hindi descriptions from ledgers
  try {
    await run("UPDATE ledgers SET description = NULL WHERE description IS NOT NULL");
  } catch (err) {}

  // The standard Tally groups and ledgers are added ONCE per company, then the company is marked: they used to be re-added at every
  // start and after every migration, which turned a new company's clean 20 ledgers into 115 the first time it was reopened.
  // 'clean' = a company created (or reset) with the clean set on purpose: it never receives them automatically.
  await ensureSettingsTable();
  const mark = await get("SELECT value FROM app_settings WHERE key = 'standard_masters'");
  if (mark && !opts.force) return { total: STANDARD_TALLY_LEDGERS.length, newlySeeded: 0, skipped: mark.value };
  let seeded = 0;
  await require('./tx').withTransaction(async () => { // all or nothing
  // No alias groups: "Bank Account", "Cash In Hand", "Sales Account" ... used to be created as extra EMPTY groups inside the real
  // ones (Bank Accounts, Cash-in-hand, Sales Accounts ...), so every group list showed them twice. resolveGroupId() below already
  // maps those spellings to the real groups.
  const grps = await all('SELECT id, name FROM account_groups');
  const gMap = {};
  grps.forEach(g => {
    gMap[g.name.toLowerCase().trim()] = g.id;
  });

  const resolveGroupId = (groupName) => {
    const k = (groupName || '').toLowerCase().trim();
    if (gMap[k]) return gMap[k];
    if (k.includes('direct exp')) return gMap['direct expenses'];
    if (k.includes('indirect exp')) return gMap['indirect expenses'];
    if (k.includes('indirect inc')) return gMap['indirect incomes'] || gMap['indirect income'];
    if (k.includes('fixed asset')) return gMap['fixed assets'];
    if (k.includes('bank account') || k.includes('bank a/c')) return gMap['bank accounts'] || gMap['bank account'];
    if (k.includes('cash')) return gMap['cash-in-hand'] || gMap['cash in hand'];
    if (k.includes('bank od') || k.includes('overdraft')) return gMap['bank od a/c'] || gMap['bank o/d account'];
    if (k.includes('capital')) return gMap['capital account'];
    if (k.includes('purchase')) return gMap['purchase accounts'] || gMap['purchase account'];
    if (k.includes('sales')) return gMap['sales accounts'] || gMap['sales account'];
    if (k.includes('stock')) return gMap['stock-in-hand'];
    if (k.includes('current asset')) return gMap['current assets'];
    if (k.includes('current liab')) return gMap['current liabilities'] || gMap['current liability'];
    if (k.includes('loan') && k.includes('advance')) return gMap['loans & advances (asset)'] || gMap['loans (advance assets)'];
    if (k.includes('loan')) return gMap['loans (liability)'];
    if (k.includes('tax') || k.includes('dut')) return gMap['duties & taxes'];
    if (k.includes('reserve') || k.includes('surplus')) return gMap['reserves & surplus'] || gMap['reserve & surplus'];
    if (k.includes('invest')) return gMap['investments'] || gMap['investment'];
    if (k.includes('creditor')) return gMap['sundry creditors'];
    if (k.includes('debtor')) return gMap['sundry debtors'];
    return gMap['current assets'] || 6;
  };

  for (const it of STANDARD_TALLY_LEDGERS) {
    const targetGid = resolveGroupId(it.group);
    const existing = await get('SELECT id FROM ledgers WHERE LOWER(name) = LOWER(?)', [it.name]);
    if (!existing) {
      await run(
        `INSERT INTO ledgers (name, group_id, opening_balance, opening_balance_type, description, state, state_code)
         VALUES (?, ?, 0, ?, NULL, 'Tamil Nadu', '33')`,
        [it.name, targetGid, it.side || 'Dr']
      );
      seeded++;
    }
  }
  await run("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('standard_masters', 'seeded')");
  });

  return { total: STANDARD_TALLY_LEDGERS.length, newlySeeded: seeded };
}
/** This company keeps its clean set of masters: the standard Tally groups / ledgers are never added to it automatically. */
async function markCleanMasters() {
  await ensureSettingsTable();
  await run("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('standard_masters', 'clean')");
}

/** The 28 standard accounting groups: [id, name, nature, parent id, affects gross profit]. Parents come before their sub-groups. */
const DEFAULT_GROUPS = [
  [1, 'Capital Account', 'Liabilities', null, 0],
  [2, 'Loans (Liability)', 'Liabilities', null, 0],
  [3, 'Current Liabilities', 'Liabilities', null, 0],
  [4, 'Fixed Assets', 'Assets', null, 0],
  [5, 'Investments', 'Assets', null, 0],
  [6, 'Current Assets', 'Assets', null, 0],
  [7, 'Sales Accounts', 'Income', null, 1],
  [8, 'Purchase Accounts', 'Expenses', null, 1],
  [9, 'Direct Incomes', 'Income', null, 1],
  [10, 'Direct Expenses', 'Expenses', null, 1],
  [11, 'Indirect Incomes', 'Income', null, 0],
  [12, 'Indirect Expenses', 'Expenses', null, 0],
  [13, 'Suspense A/c', 'Liabilities', null, 0],
  [14, 'Misc. Expenses (ASSET)', 'Assets', null, 0],
  [15, 'Branch / Divisions', 'Liabilities', null, 0],
  [16, 'Sundry Debtors', 'Assets', 6, 0],
  [17, 'Sundry Creditors', 'Liabilities', 3, 0],
  [18, 'Bank Accounts', 'Assets', 6, 0],
  [19, 'Cash-in-hand', 'Assets', 6, 0],
  [20, 'Duties & Taxes', 'Liabilities', 3, 0],
  [21, 'Stock-in-hand', 'Assets', 6, 0],
  [22, 'Bank OD A/c', 'Liabilities', 2, 0],
  [23, 'Secured Loans', 'Liabilities', 2, 0],
  [24, 'Unsecured Loans', 'Liabilities', 2, 0],
  [25, 'Deposits (Asset)', 'Assets', 6, 0],
  [26, 'Loans & Advances (Asset)', 'Assets', 6, 0],
  [27, 'Provisions', 'Liabilities', 3, 0],
  [28, 'Reserves & Surplus', 'Liabilities', 1, 0]
];
/**
 * Makes sure this company has every standard group. Runs each time a company is opened and only ADDS what is missing (matched by name,
 * whatever the capitals): nothing is changed, renamed or deleted, and the person's own groups are left alone. (The groups used to be
 * created only together with the company row, so a first start that stopped half way left the company without them for good.)
 * A group keeps its usual id when that id is free (the standard ledgers refer to it); otherwise it takes a new one.
 */
async function ensureDefaultGroups() {
  const have = await all('SELECT id, name FROM account_groups');
  const byName = new Map(have.map((g) => [String(g.name).trim().toLowerCase(), Number(g.id)]));
  const used = new Set(have.map((g) => Number(g.id)));
  const added = [];
  for (const [id, name, nature, parent, affects] of DEFAULT_GROUPS) {
    if (byName.has(name.toLowerCase())) continue;
    const parentId = parent ? byName.get(DEFAULT_GROUPS.find((g) => g[0] === parent)[1].toLowerCase()) : null;
    const cols = ['name', 'nature', 'parent_id', 'affects_gross_profit', 'is_primary'];
    const values = [name, nature, parentId, affects, parent ? 0 : 1];
    if (!used.has(id)) { cols.unshift('id'); values.unshift(id); }
    const r = await run(`INSERT INTO account_groups (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, values);
    const newId = used.has(id) ? Number(r.lastID || r.id) : id;
    byName.set(name.toLowerCase(), newId); used.add(newId); added.push(name);
  }
  if (added.length && have.length) console.warn(`[Tally Core DB] Restored ${added.length} missing standard group(s) in company ${activeCompany}: ${added.join(', ')}`);
  return added;
}

/**
 * Further standard sub-groups, given to every NEW company (a fresh installation, Create Company, Reset to clean books) - never added
 * to books that already exist. [name, nature, parent group].
 */
const EXTRA_GROUPS = [
  ["Owner's Capital", 'Liabilities', 'Capital Account'],
  ['Tangible Assets', 'Assets', 'Fixed Assets'], ['Intangible Assets', 'Assets', 'Fixed Assets'],
  ['Long-term Investments', 'Assets', 'Investments'], ['Other Investments', 'Assets', 'Investments'],
  ['Other Current Assets', 'Assets', 'Current Assets'], ['Other Current Liabilities', 'Liabilities', 'Current Liabilities']
];
async function ensureExtraGroups() {
  const byName = new Map((await all('SELECT id, name FROM account_groups')).map((g) => [String(g.name).trim().toLowerCase(), Number(g.id)]));
  for (const [name, nature, parent] of EXTRA_GROUPS) {
    const parentId = byName.get(parent.toLowerCase());
    if (byName.has(name.toLowerCase()) || !parentId) continue;
    const r = await run('INSERT INTO account_groups (name, nature, parent_id, affects_gross_profit, is_primary) VALUES (?, ?, ?, 0, 0)', [name, nature, parentId]);
    byName.set(name.toLowerCase(), Number(r.lastID || r.id));
  }
}
/** The standard groups cannot be renamed, moved or deleted (the reports and invoices rely on them). */
const STANDARD_GROUP_NAMES = new Set([...DEFAULT_GROUPS.map((g) => g[1]), ...EXTRA_GROUPS.map((g) => g[0])].map((n) => n.toLowerCase()));
const isStandardGroup = (name) => STANDARD_GROUP_NAMES.has(String(name || '').trim().toLowerCase());

async function seedTallyMasters(force = false) {
  const comp = await get('SELECT COUNT(*) as count FROM company_info');
  if (comp.count > 0 && !force) return;

  if (force) {
    console.log('[Tally Core DB] Force re-seeding Statutory Indian Masters and Demo Vouchers...');
  } else {
    console.log('[Tally Core DB] Seeding Statutory Indian Masters for Company 100000...');
  }

  // 1. Company Information
  if (comp.count === 0) {
    await run(`
      INSERT INTO company_info (company_number, name, formal_name, financial_year_from, books_beginning_from, gstin, pan, address, state, state_code, pin_code)
      VALUES ('100000', 'RRE Entries', 'M/s. RRE ENTRIES', '2026-04-01', '2026-04-01', '', '', '', 'Tamil Nadu', '33', '')
    `);
  }

  // 2. Standard Tally 28 Groups (15 Primary + 13 Secondary)
  await ensureDefaultGroups();

  // 3. Units of Measure
  const uCount = await get('SELECT COUNT(*) as count FROM units_of_measure');
  if (uCount.count === 0) {
    const units = [
      { symbol: 'NOS', formal: 'Numbers', dec: 0 },
      { symbol: 'SET', formal: 'Sets', dec: 0 },
      { symbol: 'PCS', formal: 'Pieces', dec: 0 },
      { symbol: 'DRUM', formal: 'Drums', dec: 0 },
      { symbol: 'KGS', formal: 'Kilograms', dec: 2 },
      { symbol: 'MTR', formal: 'Metres', dec: 2 }
    ];
    for (const u of units) {
      await run('INSERT INTO units_of_measure (symbol, formal_name, decimal_places) VALUES (?, ?, ?)', [u.symbol, u.formal, u.dec]);
    }
  }

  // 4. Godowns / Locations
  const gCount = await get('SELECT COUNT(*) as count FROM godowns');
  if (gCount.count === 0) {
    await run("INSERT INTO godowns (id, name, location) VALUES (1, 'Main Godown (Ambattur)', 'Ambattur Industrial Estate')");
    await run("INSERT INTO godowns (id, name, location) VALUES (2, 'Warehouse Guindy', 'Guindy SIDCO, Chennai')");
    await run("INSERT INTO godowns (id, name, location) VALUES (3, 'Plant Assembly Floor', 'Shop Floor Unit 2')");
  }

  // 5. Cost Centres
  const ccCount = await get('SELECT COUNT(*) as count FROM cost_centres');
  if (ccCount.count === 0) {
    await run("INSERT INTO cost_centres (id, name, category) VALUES (1, 'Compressor Manufacturing Unit', 'Manufacturing')");
    await run("INSERT INTO cost_centres (id, name, category) VALUES (2, 'Customer Service & AMC Division', 'Service')");
    await run("INSERT INTO cost_centres (id, name, category) VALUES (3, 'General Administration', 'Admin')");
  }

  // 6. Stock Groups
  const sgCount = await get('SELECT COUNT(*) as count FROM stock_groups');
  if (sgCount.count === 0) {
    await run("INSERT INTO stock_groups (id, name) VALUES (1, 'Screw Compressors')");
    await run("INSERT INTO stock_groups (id, name) VALUES (2, 'Spare Parts & Consumables')");
    await run("INSERT INTO stock_groups (id, name) VALUES (3, 'Service Kits & Lubes')");
  }

  // 7. Stock Items Master
  const sgRows = await all('SELECT id, name FROM stock_groups');
  const sgMap = {};
  sgRows.forEach(r => { sgMap[r.name] = r.id; });

  const uomRows = await all('SELECT id, symbol FROM units_of_measure');
  const uomMap = {};
  uomRows.forEach(r => { uomMap[r.symbol] = r.id; });

  const gRows = await all('SELECT id, name FROM godowns');
  const defaultGodownId = gRows[0]?.id || 1;

  const stockItems = [
    { name: 'RRE Screw Compressor 15 HP (Air-Cooled)', group: sgMap['Screw Compressors'] || sgRows[0]?.id, uom: uomMap['SET'] || uomRows[0]?.id, hsn: '84148011', gst: 18, cost: 230000, price: 345000, oQty: 4, oRate: 230000 },
    { name: 'RRE Screw Compressor 30 HP (VFD Speed)', group: sgMap['Screw Compressors'] || sgRows[0]?.id, uom: uomMap['SET'] || uomRows[0]?.id, hsn: '84148011', gst: 18, cost: 395000, price: 580000, oQty: 2, oRate: 395000 },
    { name: 'Airend Assembly Rotor 15HP', group: sgMap['Spare Parts & Consumables'] || sgRows[1]?.id, uom: uomMap['NOS'] || uomRows[0]?.id, hsn: '84149090', gst: 18, cost: 78000, price: 110000, oQty: 8, oRate: 78000 },
    { name: 'Air-Oil Separator Element 15/30HP', group: sgMap['Spare Parts & Consumables'] || sgRows[1]?.id, uom: uomMap['NOS'] || uomRows[0]?.id, hsn: '84213920', gst: 18, cost: 2600, price: 4800, oQty: 25, oRate: 2600 },
    { name: 'Screw Compressor Oil Filter Spin-On', group: sgMap['Spare Parts & Consumables'] || sgRows[1]?.id, uom: uomMap['NOS'] || uomRows[0]?.id, hsn: '84212900', gst: 18, cost: 850, price: 1650, oQty: 30, oRate: 850 },
    { name: 'RRE Ultra-Lube Synthetic Compressor Oil 20L', group: sgMap['Service Kits & Lubes'] || sgRows[2]?.id, uom: uomMap['DRUM'] || uomRows[3]?.id, hsn: '27101990', gst: 18, cost: 6100, price: 9200, oQty: 18, oRate: 6100 }
  ];

  for (const it of stockItems) {
    const oVal = it.oQty * it.oRate;
    await run(
      `INSERT INTO stock_items (name, stock_group_id, uom_id, hsn_code, gst_rate, standard_cost, standard_price, opening_qty, opening_rate, opening_val)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [it.name, it.group, it.uom, it.hsn, it.gst, it.cost, it.price, it.oQty, it.oRate, oVal]
    );
  }

  const totalStockVal = stockItems.reduce((acc, cur) => acc + (cur.oQty * cur.oRate), 0); // 25,34,300

  // Stock items lookup map
  const itemRows = await all('SELECT id, name FROM stock_items');
  const itMap = {};
  itemRows.forEach(r => { itMap[r.name] = r.id; });

  // 8. Standard Ledgers with Equilibrium Opening Balances:
  // Total Assets = Cash(75k) + Bank(1250k) + Fixed Assets(770k) + Debtors(250k) + Stock(2534300) = 48,79,300 Dr
  // Total Creditors = 250,000 Cr
  // Capital = 48,79,300 - 250,000 = 46,29,300 Cr
  const ledgers = [
    { name: 'Cash', group: 19, opBal: 75000, opType: 'Dr' },
    { name: 'HDFC Bank Current A/c', group: 18, opBal: 1250000, opType: 'Dr', state: 'Tamil Nadu', stateCode: '33', accNo: '50200012345678', ifsc: 'HDFC0000123' },
    { name: 'State Bank of India (OD A/c)', group: 22, opBal: 0, opType: 'Cr', state: 'Tamil Nadu', stateCode: '33', accNo: '30495811223', ifsc: 'SBIN0001122' },

    { name: 'Plant & Machinery', group: 4, opBal: 650000, opType: 'Dr' },
    { name: 'Computers & IT Equipment', group: 4, opBal: 120000, opType: 'Dr' },

    { name: 'Proprietor Capital A/c', group: 1, opBal: 4629300, opType: 'Cr' },
    { name: 'General Reserve', group: 28, opBal: 0, opType: 'Cr' },

    { name: 'Stock-in-hand', group: 21, opBal: totalStockVal, opType: 'Dr' },

    { name: 'Input CGST 9%', group: 20, opBal: 0, opType: 'Dr' },
    { name: 'Input SGST 9%', group: 20, opBal: 0, opType: 'Dr' },
    { name: 'Input IGST 18%', group: 20, opBal: 0, opType: 'Dr' },
    { name: 'Output CGST 9%', group: 20, opBal: 0, opType: 'Cr' },
    { name: 'Output SGST 9%', group: 20, opBal: 0, opType: 'Cr' },
    { name: 'Output IGST 18%', group: 20, opBal: 0, opType: 'Cr' },
    { name: 'Round Off A/c', group: 12, opBal: 0, opType: 'Dr' },
    { name: 'TDS Payable', group: 20, opBal: 0, opType: 'Cr' },

    { name: 'Chennai Auto Components Pvt Ltd', group: 16, opBal: 120000, opType: 'Dr', gstin: '33AABCC1234F1Z1', state: 'Tamil Nadu', stateCode: '33' },
    { name: 'Southern Textiles & Spinning Mills', group: 16, opBal: 85000, opType: 'Dr', gstin: '33AAECS5678M1Z8', state: 'Tamil Nadu', stateCode: '33' },
    { name: 'Precision Engineering & Toolings', group: 16, opBal: 45000, opType: 'Dr', gstin: '33AABCP9988K1Z5', state: 'Tamil Nadu', stateCode: '33' },
    { name: 'Bangalore Machine Tools Ltd', group: 16, opBal: 0, opType: 'Dr', gstin: '29AAACB1234F1Z3', state: 'Karnataka', stateCode: '29' },

    { name: 'Elgi Equipments Spares Ltd', group: 17, opBal: 210000, opType: 'Cr', gstin: '33AABCE4455P1Z2', state: 'Tamil Nadu', stateCode: '33' },
    { name: 'Bharat Electric Motors Vendor', group: 17, opBal: 40000, opType: 'Cr', gstin: '33AABCB1122M1Z9', state: 'Tamil Nadu', stateCode: '33' },
    { name: 'Pune Pneumatics Industries', group: 17, opBal: 0, opType: 'Cr', gstin: '27AABCP5678Q1Z9', state: 'Maharashtra', stateCode: '27' },

    { name: 'Sales Account - Compressors', group: 7, opBal: 0, opType: 'Cr' },
    { name: 'Sales Account - Spares & Lubes', group: 7, opBal: 0, opType: 'Cr' },
    { name: 'Interstate Sales (IGST)', group: 7, opBal: 0, opType: 'Cr' },
    { name: 'Service & Maintenance AMC Charges', group: 7, opBal: 0, opType: 'Cr' },

    { name: 'Purchase Account - Spares & Machines', group: 8, opBal: 0, opType: 'Dr' },
    { name: 'Interstate Purchases (IGST)', group: 8, opBal: 0, opType: 'Dr' },

    { name: 'Factory Electricity Charges', group: 10, opBal: 0, opType: 'Dr' },
    { name: 'Factory Direct Wages', group: 10, opBal: 0, opType: 'Dr' },
    { name: 'Freight & Transportation Inward', group: 10, opBal: 0, opType: 'Dr' },

    { name: 'Office Rent', group: 12, opBal: 0, opType: 'Dr' },
    { name: 'Staff Salaries & Wages', group: 12, opBal: 0, opType: 'Dr' },
    { name: 'Telephone & Internet Charges', group: 12, opBal: 0, opType: 'Dr' },
    { name: 'Bank Charges', group: 12, opBal: 0, opType: 'Dr' },
    { name: 'Depreciation on Assets', group: 12, opBal: 0, opType: 'Dr' },

    { name: 'Discount Received', group: 11, opBal: 0, opType: 'Cr' },
    { name: 'Interest on Bank Deposits', group: 11, opBal: 0, opType: 'Cr' }
  ];

  for (const l of ledgers) {
    await run(
      `INSERT INTO ledgers (name, group_id, opening_balance, opening_balance_type, gstin, state, state_code, bank_account_no, bank_ifsc)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [l.name, l.group, l.opBal || 0, l.opType || 'Dr', l.gstin || '', l.state || 'Tamil Nadu', l.stateCode || '33', l.accNo || null, l.ifsc || null]
    );
  }

  // ID lookup map
  const allLedgers = await all('SELECT id, name FROM ledgers');
  const lMap = {};
  allLedgers.forEach(r => { lMap[r.name] = r.id; });

  // 9. Balanced Vouchers & Allocations
  // V1: F8 Sales (Local Intra-State with CGST & SGST)
  const v1 = await run(
    `INSERT INTO vouchers (voucher_type, voucher_no, date, reference_no, narration, party_ledger_id, total_amount)
     VALUES ('Sales', 'RRE/SALES/001', '2026-05-10', 'PO-8842', 'Being 15HP Screw Compressor sold to Chennai Auto with 18% GST', ?, 407100)`,
    [lMap['Chennai Auto Components Pvt Ltd']]
  );
  await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount, particulars) VALUES (?, ?, 'Dr', 407100, 0, 'Chennai Auto Components Pvt Ltd')", [v1.lastID, lMap['Chennai Auto Components Pvt Ltd']]);
  await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount, particulars) VALUES (?, ?, 'Cr', 0, 345000, 'Sales Account - Compressors')", [v1.lastID, lMap['Sales Account - Compressors']]);
  await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount, particulars) VALUES (?, ?, 'Cr', 0, 31050, 'Output CGST 9%')", [v1.lastID, lMap['Output CGST 9%']]);
  await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount, particulars) VALUES (?, ?, 'Cr', 0, 31050, 'Output SGST 9%')", [v1.lastID, lMap['Output SGST 9%']]);
  await run("INSERT INTO inventory_entries (voucher_id, stock_item_id, direction, quantity, rate, amount, godown_id) VALUES (?, ?, 'OUT', 1, 345000, 345000, ?)", [v1.lastID, itMap['RRE Screw Compressor 15 HP (Air-Cooled)'], defaultGodownId]);
  await run("INSERT INTO bill_allocations (voucher_id, ledger_id, bill_type, bill_ref, amount, due_date) VALUES (?, ?, 'New Ref', 'RRE/SALES/001', 407100, '2026-06-10')", [v1.lastID, lMap['Chennai Auto Components Pvt Ltd']]);

  // V2: F8 Sales (Inter-State with IGST)
  const v2 = await run(
    `INSERT INTO vouchers (voucher_type, voucher_no, date, reference_no, narration, party_ledger_id, total_amount)
     VALUES ('Sales', 'RRE/SALES/002', '2026-05-12', 'PO-BMT-101', 'Sale of Airend Assembly Rotor to Bangalore with 18% IGST', ?, 129800)`,
    [lMap['Bangalore Machine Tools Ltd']]
  );
  await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount, particulars) VALUES (?, ?, 'Dr', 129800, 0, 'Bangalore Machine Tools Ltd')", [v2.lastID, lMap['Bangalore Machine Tools Ltd']]);
  await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount, particulars) VALUES (?, ?, 'Cr', 0, 110000, 'Interstate Sales (IGST)')", [v2.lastID, lMap['Interstate Sales (IGST)']]);
  await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount, particulars) VALUES (?, ?, 'Cr', 0, 19800, 'Output IGST 18%')", [v2.lastID, lMap['Output IGST 18%']]);
  await run("INSERT INTO inventory_entries (voucher_id, stock_item_id, direction, quantity, rate, amount, godown_id) VALUES (?, ?, 'OUT', 1, 110000, 110000, ?)", [v2.lastID, itMap['Airend Assembly Rotor 15HP'], defaultGodownId]);
  await run("INSERT INTO bill_allocations (voucher_id, ledger_id, bill_type, bill_ref, amount, due_date) VALUES (?, ?, 'New Ref', 'RRE/SALES/002', 129800, '2026-06-12')", [v2.lastID, lMap['Bangalore Machine Tools Ltd']]);

  // V3: F9 Purchase (Inward Purchase with Input Tax Credit)
  const v3 = await run(
    `INSERT INTO vouchers (voucher_type, voucher_no, date, reference_no, narration, party_ledger_id, total_amount)
     VALUES ('Purchase', 'RRE/PUR/001', '2026-05-18', 'INV-ELGI-9921', 'Purchase of 2 Airend Rotors with Input Tax Credit', ?, 184080)`,
    [lMap['Elgi Equipments Spares Ltd']]
  );
  await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount, particulars) VALUES (?, ?, 'Dr', 156000, 0, 'Purchase Account - Spares & Machines')", [v3.lastID, lMap['Purchase Account - Spares & Machines']]);
  await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount, particulars) VALUES (?, ?, 'Dr', 14040, 0, 'Input CGST 9%')", [v3.lastID, lMap['Input CGST 9%']]);
  await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount, particulars) VALUES (?, ?, 'Dr', 14040, 0, 'Input SGST 9%')", [v3.lastID, lMap['Input SGST 9%']]);
  await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount, particulars) VALUES (?, ?, 'Cr', 0, 184080, 'Elgi Equipments Spares Ltd')", [v3.lastID, lMap['Elgi Equipments Spares Ltd']]);
  await run("INSERT INTO inventory_entries (voucher_id, stock_item_id, direction, quantity, rate, amount, godown_id) VALUES (?, ?, 'IN', 2, 78000, 156000, ?)", [v3.lastID, itMap['Airend Assembly Rotor 15HP'], defaultGodownId]);
  await run("INSERT INTO bill_allocations (voucher_id, ledger_id, bill_type, bill_ref, amount, due_date) VALUES (?, ?, 'New Ref', 'INV-ELGI-9921', 184080, '2026-06-18')", [v3.lastID, lMap['Elgi Equipments Spares Ltd']]);

  // V4: F6 Receipt (Bank Collection)
  const v4 = await run(
    `INSERT INTO vouchers (voucher_type, voucher_no, date, reference_no, narration, party_ledger_id, total_amount)
     VALUES ('Receipt', 'RRE/REC/001', '2026-05-20', 'RTGS-109283', 'Payment received in full against Invoice RRE/SALES/001', ?, 407100)`,
    [lMap['Chennai Auto Components Pvt Ltd']]
  );
  const v4DrEntry = await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount, particulars) VALUES (?, ?, 'Dr', 407100, 0, 'HDFC Bank Current A/c')", [v4.lastID, lMap['HDFC Bank Current A/c']]);
  await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount, particulars) VALUES (?, ?, 'Cr', 0, 407100, 'Chennai Auto Components Pvt Ltd')", [v4.lastID, lMap['Chennai Auto Components Pvt Ltd']]);
  await run("INSERT INTO bill_allocations (voucher_id, ledger_id, bill_type, bill_ref, amount) VALUES (?, ?, 'Agst Ref', 'RRE/SALES/001', 407100)", [v4.lastID, lMap['Chennai Auto Components Pvt Ltd']]);
  await run("INSERT INTO bank_reconciliation (ledger_entry_id, bank_clearing_date, instrument_no, status) VALUES (?, '2026-05-21', 'RTGS-109283', 'Cleared')", [v4DrEntry.lastID]);

  // V5: F5 Payment (Vendor Payment)
  const v5 = await run(
    `INSERT INTO vouchers (voucher_type, voucher_no, date, reference_no, narration, party_ledger_id, total_amount)
     VALUES ('Payment', 'RRE/PMT/001', '2026-05-25', 'NEFT-88391', 'Payment made against Invoice INV-ELGI-9921', ?, 184080)`,
    [lMap['Elgi Equipments Spares Ltd']]
  );
  await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount, particulars) VALUES (?, ?, 'Dr', 184080, 0, 'Elgi Equipments Spares Ltd')", [v5.lastID, lMap['Elgi Equipments Spares Ltd']]);
  const v5CrEntry = await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount, particulars) VALUES (?, ?, 'Cr', 0, 184080, 'HDFC Bank Current A/c')", [v5.lastID, lMap['HDFC Bank Current A/c']]);
  await run("INSERT INTO bill_allocations (voucher_id, ledger_id, bill_type, bill_ref, amount) VALUES (?, ?, 'Agst Ref', 'INV-ELGI-9921', 184080)", [v5.lastID, lMap['Elgi Equipments Spares Ltd']]);
  await run("INSERT INTO bank_reconciliation (ledger_entry_id, bank_clearing_date, instrument_no, status) VALUES (?, '2026-05-26', 'NEFT-88391', 'Cleared')", [v5CrEntry.lastID]);

  // V6: F5 Payment (Office Rent)
  const v6 = await run(
    `INSERT INTO vouchers (voucher_type, voucher_no, date, reference_no, narration, party_ledger_id, total_amount)
     VALUES ('Payment', 'RRE/PMT/002', '2026-05-31', 'CHQ-44021', 'Office premises rent paid for May 2026', ?, 45000)`,
    [lMap['Office Rent']]
  );
  await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount, particulars) VALUES (?, ?, 'Dr', 45000, 0, 'Office Rent')", [v6.lastID, lMap['Office Rent']]);
  const v6CrEntry = await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount, particulars) VALUES (?, ?, 'Cr', 0, 45000, 'HDFC Bank Current A/c')", [v6.lastID, lMap['HDFC Bank Current A/c']]);
  await run("INSERT INTO bank_reconciliation (ledger_entry_id, bank_clearing_date, instrument_no, status) VALUES (?, NULL, 'CHQ-44021', 'Pending')", [v6CrEntry.lastID]);

  // V7: F4 Contra (Cash Withdrawal)
  const v7 = await run(
    `INSERT INTO vouchers (voucher_type, voucher_no, date, reference_no, narration, party_ledger_id, total_amount)
     VALUES ('Contra', 'RRE/CON/001', '2026-06-01', 'SELF-CHQ-102', 'Self cheque cash withdrawal for office petty expenses', ?, 25000)`,
    [lMap['Cash']]
  );
  await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount, particulars) VALUES (?, ?, 'Dr', 25000, 0, 'Cash')", [v7.lastID, lMap['Cash']]);
  await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount, particulars) VALUES (?, ?, 'Cr', 0, 25000, 'HDFC Bank Current A/c')", [v7.lastID, lMap['HDFC Bank Current A/c']]);

  // V8: F7 Journal (Monthly Depreciation)
  const v8 = await run(
    `INSERT INTO vouchers (voucher_type, voucher_no, date, reference_no, narration, party_ledger_id, total_amount)
     VALUES ('Journal', 'RRE/JRN/001', '2026-06-01', 'DEP-MAY-26', 'Being monthly depreciation provided on Plant & Machinery @ 15% p.a.', ?, 15000)`,
    [lMap['Plant & Machinery']]
  );
  await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount, particulars) VALUES (?, ?, 'Dr', 15000, 0, 'Depreciation on Assets')", [v8.lastID, lMap['Depreciation on Assets']]);
  await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount, particulars) VALUES (?, ?, 'Cr', 0, 15000, 'Plant & Machinery')", [v8.lastID, lMap['Plant & Machinery']]);

  console.log('[Tally Core DB] Company 100000 seeded with verified mathematical equilibrium!');
  await seedStandardTallyLedgers();
  await seedDefaultUsers();
}

// ========================================================
// TALLY SECURITY CONTROL & MULTI-USER FUNCTIONS
// ========================================================

// Marker stored in place of a password while the first administrator has not chosen one yet. It is never a valid password:
// authenticateUser() checks for it before comparing anything.
const SETUP_MARKER = '!setup-required!';

// Passwords that earlier versions shipped for the demo accounts. They are listed ONLY so existing installations can be
// detected and forced to choose a new password; no new account is ever created with any of them.
const LEGACY_DEMO_PASSWORDS = {
  admin: ['admin123', 'admin'], accountant: ['acc123', 'acc'], dataentry: ['data123', 'data'],
  auditor: ['audit123', 'audit'], viewer: ['view123', 'view'], guest: ['guest', 'guest123']
};

async function ensureSecurityColumns() {
  const cols = (await all('PRAGMA table_info(users)')).map((c) => c.name);
  if (!cols.length) return;
  if (!cols.includes('must_change_password')) await run('ALTER TABLE users ADD COLUMN must_change_password INTEGER DEFAULT 0');
  if (!cols.includes('password_changed_at')) await run('ALTER TABLE users ADD COLUMN password_changed_at TEXT');
}

let hardenedFor = null;
/**
 * Brings existing accounts up to the current security rules WITHOUT deleting or renaming anything:
 *  - the Guest account is switched off (its history and records stay);
 *  - any account still using a shipped demo password must choose a new one at next login.
 * Runs once per company database per process.
 */
async function hardenAccounts(force = false) {
  if (!force && hardenedFor === getDbPath()) return;
  await ensureSecurityColumns();
  const users = await all('SELECT id, username, role, password, status, must_change_password, password_changed_at FROM users');
  for (const u of users) {
    if (u.role === 'Guest' || String(u.username).toLowerCase() === 'guest') {
      // The guest account never has a password anyone could type: entry is only through the Guest button, and only while
      // the administrator allows it. An old shipped guest password is replaced by an unusable random one (records are kept).
      const guestOn = await guestAccessEnabled();
      let known = false;
      for (const d of (LEGACY_DEMO_PASSWORDS.guest || [])) {
        if ((await verifyPasswordAsync(d, u.password)).valid) { known = true; break; }
      }
      if (known) await run('UPDATE users SET password = ? WHERE id = ?', [hashPassword(crypto.randomBytes(24).toString('hex')), u.id]);
      const want = guestOn ? 'Active' : 'Inactive';
      if (u.status !== want) await run('UPDATE users SET status = ? WHERE id = ?', [want, u.id]);
      continue;
    }
    if (u.password === SETUP_MARKER || u.must_change_password || u.password_changed_at) continue;
    const defaults = LEGACY_DEMO_PASSWORDS[String(u.username).toLowerCase()] || [];
    let isDefault = false;
    for (const d of defaults) {
      if ((await verifyPasswordAsync(d, u.password)).valid) { isDefault = true; break; }
    }
    if (isDefault) {
      await run('UPDATE users SET must_change_password = 1 WHERE id = ?', [u.id]);
      console.log(`[Security] Account "${u.username}" still uses a shipped demo password: a new password will be required at next login.`);
    }
  }
  await refreshGuestFlag(); // the guest account itself is only created when someone first uses the Guest button
  hardenedFor = getDbPath();
}

// ---- guest access (one-click, read-only, no password). The Owner can switch it off; it is on by default.
let guestFlag = false;
async function ensureSettingsTable() {
  await run('CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT)');
}
async function guestAccessEnabled() {
  await ensureSettingsTable();
  const r = await get("SELECT value FROM app_settings WHERE key = 'guest_access'");
  return !r || r.value !== '0';
}
async function refreshGuestFlag() { if (ctxCompany()) return guestFlag; guestFlag = await guestAccessEnabled(); return guestFlag; } // a customer's own company never changes the application-wide guest switch
/** Synchronous answer for the request path; kept current by refreshGuestFlag(). */
function isGuestAccessOn() { return guestFlag; }

async function ensureGuestAccount() {
  let g = await get("SELECT * FROM users WHERE role = 'Guest' OR username = 'guest' COLLATE NOCASE ORDER BY id LIMIT 1");
  if (!g) {
    await run(`INSERT INTO users (username, password, full_name, role, email, phone, status, allow_backdated_entries)
               VALUES ('guest', ?, 'Guest (read-only)', 'Guest', '', '', 'Active', 0)`, [hashPassword(crypto.randomBytes(24).toString('hex'))]);
    g = await get("SELECT * FROM users WHERE username = 'guest' COLLATE NOCASE");
  } else if (g.status !== 'Active') {
    await run("UPDATE users SET status = 'Active' WHERE id = ?", [g.id]);
    g.status = 'Active';
  }
  return g;
}

/** The Owner turns one-click guest entry on or off. Existing guest sessions stop working immediately when it is off. */
async function setGuestAccess(enabled) {
  await ensureSettingsTable();
  await run("INSERT INTO app_settings (key, value) VALUES ('guest_access', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [enabled ? '1' : '0']);
  if (enabled) await ensureGuestAccount();
  else await run("UPDATE users SET status = 'Inactive' WHERE role = 'Guest'");
  await refreshGuestFlag();
  return { guest_access: guestFlag };
}

/** One-click guest entry: a read-only session with no password. */
async function startGuestSession(clientMeta = {}) {
  await seedDefaultUsers();
  if (!(await guestAccessEnabled())) { const e = new Error('Guest access is turned off by the administrator.'); e.status = 403; throw e; }
  return handleLoginSuccess(await ensureGuestAccount(), clientMeta);
}

async function seedDefaultUsers() {
  const userTableExists = await get("SELECT count(*) as c FROM sqlite_master WHERE type='table' AND name='users'");
  if (userTableExists.c === 0) return;
  await ensureSecurityColumns();

  const userCount = await get('SELECT COUNT(*) as count FROM users');
  if (userCount.count === 0) {
    // A fresh installation gets ONE administrator account with no password. The person installing the application chooses
    // its password on first start (see isSetupRequired / setupAdmin). No demo accounts, no default passwords.
    await run(
      `INSERT INTO users (username, password, full_name, role, email, phone, status, allow_backdated_entries, must_change_password)
       VALUES ('admin', ?, 'Administrator', 'Owner', '', '', 'Active', 1, 1)`, [SETUP_MARKER]);
    console.log('[Security] First start: the administrator password must be chosen in the application before anyone can log in.');
  }
  await hardenAccounts();
}

async function isSetupRequired() {
  await seedDefaultUsers();
  const r = await get('SELECT COUNT(*) AS c FROM users WHERE password = ? AND role = ?', [SETUP_MARKER, 'Owner']);
  return r.c > 0;
}

/** Sets the first administrator's password. Only possible while setup is still pending. */
async function setupAdmin(password, clientMeta = {}) {
  await seedDefaultUsers();
  const owner = await get('SELECT * FROM users WHERE password = ? AND role = ? ORDER BY id LIMIT 1', [SETUP_MARKER, 'Owner']);
  if (!owner) { const e = new Error('Setup has already been completed.'); e.status = 409; throw e; }
  const weak = checkPassword(password, { username: owner.username });
  if (weak) { const e = new Error(weak); e.status = 400; throw e; }
  const r = await run('UPDATE users SET password = ?, must_change_password = 0, password_changed_at = ? WHERE id = ? AND password = ?',
    [hashPassword(password.trim()), new Date().toISOString(), owner.id, SETUP_MARKER]);
  if (!r.changes) { const e = new Error('Setup has already been completed.'); e.status = 409; throw e; }
  try { require('./googleSheets').scheduleSync(); } catch (e) { /* optional */ }
  return handleLoginSuccess(await get('SELECT * FROM users WHERE id = ?', [owner.id]), clientMeta);
}

/** A signed-in person changes their own password (also the way out of "must change password"). */
async function changePassword(userId, currentPassword, newPassword, clientMeta = {}) {
  const user = await get('SELECT * FROM users WHERE id = ?', [userId]);
  if (!user || user.status !== 'Active') { const e = new Error('Account not available.'); e.status = 403; throw e; }
  if (user.password === SETUP_MARKER || !(await verifyPasswordAsync(currentPassword || '', user.password)).valid) { const e = new Error('The current password is not correct.'); e.status = 400; throw e; }
  const weak = checkPassword(newPassword, { username: user.username });
  if (weak) { const e = new Error(weak); e.status = 400; throw e; }
  if ((await verifyPasswordAsync(newPassword || '', user.password)).valid) { const e = new Error('The new password must be different from the current one.'); e.status = 400; throw e; }
  await run('UPDATE users SET password = ?, must_change_password = 0, password_changed_at = ? WHERE id = ?', [hashPassword(newPassword.trim()), new Date().toISOString(), user.id]);
  return handleLoginSuccess(await get('SELECT * FROM users WHERE id = ?', [user.id]), clientMeta);
}

async function authenticateUser(username, password, clientMeta = {}, opts = {}) {
  await seedDefaultUsers();
  return require('./identity').authenticate(username, password, clientMeta, opts);
}

/** Every successful sign-in (password, setup, guest, password change) goes through the one identity service. */
async function handleLoginSuccess(user, clientMeta = {}) {
  return require('./identity').issueLogin(user, clientMeta);
}

let customRoles = {}; // the open company's own roles (core/companyLogin.js)
const setCustomRoles = (map) => { customRoles = map || {}; };
function getRolePermissions(role) {
  if (Object.prototype.hasOwnProperty.call(customRoles, role)) return customRoles[role];
  switch (role) {
    case 'Owner':
    case 'Administrator':
      return {
        role: 'Owner',
        canCreateVouchers: true,
        canEditVouchers: true,
        canDeleteVouchers: true,
        canViewFinancials: true,
        canViewAuditTrail: true,
        canManageUsers: true,
        canAlterCompany: true,
        canCleanSlate: true,
        badgeColor: 'purple',
        allowedVoucherTypes: ['Contra', 'Payment', 'Receipt', 'Journal', 'Sales', 'Purchase', 'Debit Note', 'Credit Note']
      };
    case 'Accountant':
      return {
        role: 'Accountant',
        canCreateVouchers: true,
        canEditVouchers: true,
        canDeleteVouchers: false,
        canViewFinancials: true,
        canViewAuditTrail: true,
        canManageUsers: false,
        canAlterCompany: false,
        canCleanSlate: false,
        badgeColor: 'blue',
        allowedVoucherTypes: ['Contra', 'Payment', 'Receipt', 'Journal', 'Sales', 'Purchase', 'Debit Note', 'Credit Note']
      };
    case 'Data Entry':
      return {
        role: 'Data Entry',
        canCreateVouchers: true,
        canEditVouchers: false,
        canDeleteVouchers: false,
        canViewFinancials: false,
        canViewAuditTrail: false,
        canManageUsers: false,
        canAlterCompany: false,
        canCleanSlate: false,
        badgeColor: 'amber',
        allowedVoucherTypes: ['Sales', 'Purchase', 'Payment', 'Receipt', 'Contra']
      };
    case 'Auditor':
      return {
        role: 'Auditor',
        canCreateVouchers: false,
        canEditVouchers: false,
        canDeleteVouchers: false,
        canViewFinancials: true,
        canViewAuditTrail: true,
        canManageUsers: false,
        canAlterCompany: false,
        canCleanSlate: false,
        badgeColor: 'emerald',
        allowedVoucherTypes: []
      };
    case 'Customer':
      // A self-registered customer works in a company of their own: full accounting rights THERE, never user management.
      // (A customer who is only linked to the owner's customer account has no company of their own and is confined to /api/portal,
      // see routeGuard.js and core/portal.js.)
      return {
        role: 'Customer',
        canCreateVouchers: true,
        canEditVouchers: true,
        canDeleteVouchers: true,
        canViewFinancials: true,
        canViewAuditTrail: true,
        canManageUsers: false,
        canAlterCompany: true,
        canCleanSlate: true,
        badgeColor: 'sky',
        allowedVoucherTypes: ['Contra', 'Payment', 'Receipt', 'Journal', 'Sales', 'Purchase', 'Debit Note', 'Credit Note']
      };
    case 'Guest':
      return {
        role: 'Guest',
        canCreateVouchers: false,
        canEditVouchers: false,
        canDeleteVouchers: false,
        canViewFinancials: true,
        canViewAuditTrail: false,
        canManageUsers: false,
        canAlterCompany: false,
        canCleanSlate: false,
        badgeColor: 'teal',
        allowedVoucherTypes: []
      };
    case 'Viewer':
    default:
      return {
        role: 'Viewer',
        canCreateVouchers: false,
        canEditVouchers: false,
        canDeleteVouchers: false,
        canViewFinancials: true,
        canViewAuditTrail: false,
        canManageUsers: false,
        canAlterCompany: false,
        canCleanSlate: false,
        badgeColor: 'slate',
        allowedVoucherTypes: []
      };
  }
}

async function getAllUsers() {
  await seedDefaultUsers();
  return await all('SELECT id, username, full_name, role, email, phone, status, allow_backdated_entries, auth_provider, google_id, created_at, last_login FROM users ORDER BY id ASC');
}

const ASSIGNABLE_ROLES = ['Owner', 'Accountant', 'Data Entry', 'Auditor', 'Viewer'];

async function createUser(userData) {
  await seedDefaultUsers();
  const { username, password, full_name, role, email, phone, allow_backdated_entries } = userData;
  if (!username || !password || !full_name) {
    throw new Error('Username, password, and full name are required.');
  }
  const assigned = role || 'Data Entry';
  if (!ASSIGNABLE_ROLES.includes(assigned)) throw new Error(`Role must be one of: ${ASSIGNABLE_ROLES.join(', ')}.`);
  const weak = checkPassword(password, { username });
  if (weak) throw new Error(weak);
  const existing = await get('SELECT id FROM users WHERE username = ? COLLATE NOCASE', [username.trim()]);
  if (existing) {
    throw new Error(`Username "${username}" already exists.`);
  }
  const hashedPassword = hashPassword(password.trim());
  // the password an administrator types is temporary: the person must choose their own at first login
  const res = await run(
    `INSERT INTO users (username, password, full_name, role, email, phone, allow_backdated_entries, status, must_change_password)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'Active', 1)`,
    [username.trim(), hashedPassword, full_name.trim(), assigned, email || '', phone || '', allow_backdated_entries ? 1 : 0]
  );
  return { success: true, id: res.lastID, message: `User "${username}" created successfully. They must choose a new password at first login.` };
}

async function updateUser(id, userData) {
  const { full_name, role, password, email, phone, status, allow_backdated_entries } = userData;
  const user = await get('SELECT * FROM users WHERE id = ?', [id]);
  if (!user) throw new Error('User not found.');

  if (user.role === 'Customer' && role && role !== 'Customer') throw new Error('A customer portal login cannot be turned into a staff account. Create a separate staff user instead.');
  if (role && role !== 'Customer' && !ASSIGNABLE_ROLES.includes(role)) throw new Error(`Role must be one of: ${ASSIGNABLE_ROLES.join(', ')}.`);
  if (role === 'Customer' && user.role !== 'Customer') throw new Error('Portal logins are created from the customer\'s page in Inventory > Portal users.');
  if (user.role === 'Owner' && role && role !== 'Owner') {
    const ownerCount = await get("SELECT COUNT(*) as c FROM users WHERE role = 'Owner' AND status = 'Active'");
    if (ownerCount.c <= 1) {
      throw new Error('Cannot change role of the sole active Owner.');
    }
  }

  let sql = 'UPDATE users SET full_name = COALESCE(?, full_name), role = COALESCE(?, role), email = COALESCE(?, email), phone = COALESCE(?, phone), status = COALESCE(?, status)';
  const params = [full_name, role, email, phone, status];

  if (allow_backdated_entries !== undefined && allow_backdated_entries !== null) {
    sql += ', allow_backdated_entries = ?';
    params.push(allow_backdated_entries ? 1 : 0);
  }

  if (password && password.trim()) {
    const weak = checkPassword(password.trim(), { username: user.username });
    if (weak) throw new Error(weak);
    sql += ', password = ?, must_change_password = 1, password_changed_at = NULL';
    params.push(hashPassword(password.trim()));
  }
  sql += ' WHERE id = ?';
  params.push(id);

  await run(sql, params);
  return { success: true, message: `User "${user.username}" updated successfully.` };
}

async function deleteUser(id) {
  const user = await get('SELECT * FROM users WHERE id = ?', [id]);
  if (!user) throw new Error('User not found.');
  if (user.role === 'Customer') {
    const used = await get('SELECT COUNT(*) AS c FROM inv_orders WHERE portal_user_id = ?', [id]).catch(() => ({ c: 0 }));
    if (used.c) throw new Error(`"${user.username}" has placed ${used.c} order(s) through the portal, so the login cannot be deleted. Deactivate it instead.`);
  }
  if (user.role === 'Owner') {
    const ownerCount = await get("SELECT COUNT(*) as c FROM users WHERE role = 'Owner' AND status = 'Active'");
    if (ownerCount.c <= 1) {
      throw new Error('Cannot delete the sole Owner / Administrator of the company.');
    }
  }
  await run('DELETE FROM users WHERE id = ?', [id]);
  return { success: true, message: `User "${user.username}" removed.` };
}

async function getLoginAuditTrail(limit = 50) {
  return await all('SELECT * FROM user_logins ORDER BY login_time DESC LIMIT ?', [limit]);
}

async function resetCleanCompany(opts = {}) {
  if (opts.backup !== false) {
  console.log('[Tally Core DB] Creating pre-reset safety backup...');
  try {
    if (PG) await pgSafetySnapshot('before-reset');
    else {
    const { createBackup } = require('./backupEngine');
    await createBackup({ notes: 'Automated Disaster Recovery snapshot before Resetting to Clean Slate' });
    }
  } catch (bErr) {
    console.warn('[Disaster Recovery] Auto-backup notice:', bErr.message);
  }
  }

  console.log('[Tally Core DB] Resetting Company to Clean Production Slate...');
  await run('PRAGMA foreign_keys = OFF');
  await run('DELETE FROM quotation_followups').catch(() => {});
  await run('DELETE FROM quotation_items').catch(() => {});
  await run('DELETE FROM quotations').catch(() => {});
  await run('DELETE FROM bank_reconciliation');
  await run('DELETE FROM bill_allocations');
  await run('DELETE FROM inventory_entries');
  await run('DELETE FROM ledger_entries');
  await run('DELETE FROM vouchers');
  await run('DELETE FROM voucher_number_counters').catch(() => {}); // empty books start their numbering again
  await run('DELETE FROM stock_items');
  await run('DELETE FROM ledgers');
  if (opts.fresh) { // a new installation: no sample warehouses, cost centres or stock groups either
    await run('DELETE FROM godowns'); await run('DELETE FROM cost_centres'); await run('DELETE FROM stock_groups');
    await run("INSERT INTO stock_groups (id, name) VALUES (1, 'Primary')");
  }
  await run('PRAGMA foreign_keys = ON');

  // Insert standard units if missing
  const unitCount = await get('SELECT COUNT(*) as c FROM units_of_measure');
  if (unitCount.c === 0) {
    const units = [
      { symbol: 'NOS', formal: 'Numbers', dec: 0 },
      { symbol: 'SET', formal: 'Sets', dec: 0 },
      { symbol: 'PCS', formal: 'Pieces', dec: 0 },
      { symbol: 'DRUM', formal: 'Drums', dec: 0 },
      { symbol: 'KGS', formal: 'Kilograms', dec: 2 },
      { symbol: 'MTR', formal: 'Metres', dec: 2 }
    ];
    for (const u of units) {
      await run('INSERT INTO units_of_measure (symbol, formal_name, decimal_places) VALUES (?, ?, ?)', [u.symbol, u.formal, u.dec]);
    }
  }

  // Insert standard godown if missing
  const godownCount = await get('SELECT COUNT(*) as c FROM godowns');
  if (godownCount.c === 0) {
    await run("INSERT INTO godowns (name, location) VALUES ('Main Location', 'Primary Godown')");
  }

  // Insert standard cost centre if missing
  const ccCount = await get('SELECT COUNT(*) as c FROM cost_centres');
  if (ccCount.c === 0) {
    await run("INSERT INTO cost_centres (name, category) VALUES ('Primary Cost Centre', 'Default')");
  }

  // Create clean core statutory ledgers with 0 balances
  const cleanLedgers = [
    { name: 'Cash', group: 19, opBal: 0, opType: 'Dr' },
    { name: 'Bank Account', group: 18, opBal: 0, opType: 'Dr' },
    { name: 'Proprietor Capital A/c', group: 1, opBal: 0, opType: 'Cr' },
    { name: 'Sales Account', group: 7, opBal: 0, opType: 'Cr' },
    { name: 'Purchase Account', group: 8, opBal: 0, opType: 'Dr' },
    { name: 'Input CGST', group: 20, opBal: 0, opType: 'Dr' },
    { name: 'Input SGST', group: 20, opBal: 0, opType: 'Dr' },
    { name: 'Input IGST', group: 20, opBal: 0, opType: 'Dr' },
    { name: 'Output CGST', group: 20, opBal: 0, opType: 'Cr' },
    { name: 'Output SGST', group: 20, opBal: 0, opType: 'Cr' },
    { name: 'Output IGST', group: 20, opBal: 0, opType: 'Cr' },
    { name: 'Round Off A/c', group: 12, opBal: 0, opType: 'Dr' },
    { name: 'Office Expenses', group: 12, opBal: 0, opType: 'Dr' },
    { name: 'Freight Charges', group: 10, opBal: 0, opType: 'Dr' }
  ];

  for (const l of cleanLedgers) {
    await run(
      `INSERT INTO ledgers (name, group_id, opening_balance, opening_balance_type, state, state_code)
       VALUES (?, ?, ?, ?, 'Tamil Nadu', '33')`,
      [l.name, l.group, l.opBal, l.opType]
    );
  }

  await markCleanMasters(); // the clean set stays clean: no standard groups / ledgers are added when it is reopened
  await ensureExtraGroups(); // a new company starts with the full set of standard sub-groups
  console.log('[Tally Core DB] Clean Production Slate active (0 vouchers, 0 stock items, ₹0 Dr/Cr)!');
  return { success: true, message: 'Company reset to clean production state successfully.' };
}

async function loadDemoCompany() {
  console.log('[Tally Core DB] Creating pre-reload safety backup...');
  try {
    if (PG) await pgSafetySnapshot('before-demo-reload');
    else {
    const { createBackup } = require('./backupEngine');
    await createBackup({ notes: 'Automated Disaster Recovery snapshot before Reloading Demo Data' });
    }
  } catch (bErr) {
    console.warn('[Disaster Recovery] Auto-backup notice:', bErr.message);
  }

  console.log('[Tally Core DB] Reloading Demo Sample Data...');
  await run('PRAGMA foreign_keys = OFF');
  await run('DELETE FROM quotation_followups').catch(() => {});
  await run('DELETE FROM quotation_items').catch(() => {});
  await run('DELETE FROM quotations').catch(() => {});
  await run('DELETE FROM bank_reconciliation');
  await run('DELETE FROM bill_allocations');
  await run('DELETE FROM inventory_entries');
  await run('DELETE FROM ledger_entries');
  await run('DELETE FROM vouchers');
  await run('DELETE FROM voucher_number_counters').catch(() => {}); // empty books start their numbering again
  await run('DELETE FROM stock_items');
  await run('DELETE FROM ledgers');
  await run('PRAGMA foreign_keys = ON');
  await run("DELETE FROM app_settings WHERE key = 'standard_masters'").catch(() => {}); // the demo company gets the full standard set again
  await seedTallyMasters(true);
  return { success: true, message: 'Demo sample data reloaded successfully.' };
}

async function updateCompanyInfo(info) {
  const { name, formal_name, gstin, pan, address, state, state_code, pin_code, financial_year_from, books_beginning_from } = info;
  await run(
    `UPDATE company_info SET
       name = COALESCE(?, name),
       formal_name = COALESCE(?, formal_name),
       gstin = COALESCE(?, gstin),
       pan = COALESCE(?, pan),
       address = COALESCE(?, address),
       state = COALESCE(?, state),
       state_code = COALESCE(?, state_code),
       pin_code = COALESCE(?, pin_code),
       financial_year_from = COALESCE(?, financial_year_from),
       books_beginning_from = COALESCE(?, books_beginning_from)
     WHERE id = 1`,
    [name, formal_name, gstin, pan, address, state, state_code, pin_code, financial_year_from, books_beginning_from]
  );
  return { success: true, message: 'Company profile updated successfully.' };
}

async function registerUser(userData, clientMeta = {}) {
  await seedDefaultUsers();
  // Public self-registration is OFF unless the administrator turns it on for this computer (RRE_ALLOW_SELF_REGISTRATION=1).
  // Even then, the person cannot choose a role and cannot sign in until an administrator approves the account.
  if (process.env.RRE_ALLOW_SELF_REGISTRATION !== '1') {
    const e = new Error('Self-registration is turned off. Please ask the administrator to create your account.'); e.status = 403; throw e;
  }
  const { full_name, email, username, password } = userData;
  if (!full_name || !email || !password) throw new Error('Full name, email address, and password are required.');

  const cleanEmail = email.trim().toLowerCase();
  const cleanName = full_name.trim();
  let cleanUsername = (username || cleanEmail.split('@')[0] || 'user').trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
  if (!cleanUsername) cleanUsername = 'user_' + Date.now().toString().slice(-4);
  const weak = checkPassword(password, { username: cleanUsername });
  if (weak) throw new Error(weak);

  const existing = await get("SELECT id, username, email FROM users WHERE username = ? COLLATE NOCASE OR (email != '' AND email = ? COLLATE NOCASE)", [cleanUsername, cleanEmail]);
  if (existing) {
    if (existing.email && existing.email.toLowerCase() === cleanEmail) throw new Error(`An account with email "${cleanEmail}" already exists. Please log in.`);
    cleanUsername = `${cleanUsername}_${Date.now().toString().slice(-3)}`;
  }
  await run(
    `INSERT INTO users (username, password, full_name, role, email, phone, status, allow_backdated_entries, auth_provider, password_changed_at)
     VALUES (?, ?, ?, 'Viewer', ?, '', 'Inactive', 0, 'email', ?)`,
    [cleanUsername, hashPassword(password.trim()), cleanName, cleanEmail, new Date().toISOString()]);
  console.log(`[Authenticator] Self-registration received from "${cleanUsername}": waiting for administrator approval.`);
  try { require('./googleSheets').scheduleSync(); } catch (e) { /* optional */ }
  return { success: true, data: { pending: true, message: 'Your account request was received. An administrator must approve it and assign a role before you can sign in.' } };
}

async function loginWithGoogle() {
  // The application runs offline and cannot verify a Google identity, so a client-supplied email must never be trusted:
  // it would let anyone claim any account, including the administrator's.
  const e = new Error('Google sign-in is turned off: an offline installation cannot verify a Google account.'); e.status = 403; throw e;
}

module.exports = {
  closeDb,
  switchDatabase,
  getDbPath,
  getDataDir,
  getCompanyNumber,
  getActiveCompanyNumber,
  setCustomRoles,
  withCompany,
  withRequestUser,
  withTxContext,
  isPostgres: () => PG,
  pgCompanyRows,
  setPgCompanyName,
  ensurePg,
  companyExists,
  closeCompany,
  sys,
  singleFolderMode,
  reopenDb,
  run,
  get,
  all,
  initDb,
  resetCleanCompany,
  loadDemoCompany,
  updateCompanyInfo,
  authenticateUser,
  registerUser,
  loginWithGoogle,
  hardenAccounts,
  SETUP_MARKER,
  isGuestAccessOn,
  guestAccessEnabled,
  setGuestAccess,
  startGuestSession,
  isSetupRequired,
  setupAdmin,
  changePassword,
  getAllUsers,
  createUser,
  updateUser,
  deleteUser,
  getLoginAuditTrail,
  getRolePermissions,
  seedStandardTallyLedgers,
  markCleanMasters,
  ensureExtraGroups,
  isStandardGroup,
  STANDARD_TALLY_LEDGERS
};

// Values that depend on the active company are exposed as live getters so existing code that reads them keeps working after a switch.
Object.defineProperty(module.exports, 'db', { enumerable: true, get: () => db });
Object.defineProperty(module.exports, 'dbPath', { enumerable: true, get: () => dbPath });
Object.defineProperty(module.exports, 'dataDir', { enumerable: true, get: () => dataDir });
