/**
 * RRE Tally — the central registry of the platform: who may approve companies, which companies have been requested / approved /
 * rejected / suspended, and the history of every decision.
 *
 * ONE registry per server (<data root>/platform.db, a file of its own, separate from every company's books). The website and the desktop
 * application connected to that server both read and write the same registry, so a request made on one is seen on the other and a decision
 * applies to both. Company books are never touched here.
 *
 * APPROVAL IS ONLY ON WHEN A PLATFORM ADMIN EXISTS. A computer used on its own (no platform admin) behaves exactly as before:
 * companies are created and usable at once. A company that has no row here (every company that existed before) counts as APPROVED.
 *
 * Statuses: PENDING_APPROVAL, MORE_INFO, APPROVED, REJECTED, SUSPENDED. Only APPROVED companies can do normal accounting work.
 * Passwords are Argon2id hashes (core/security.js), never stored in the clear.
 */
const path = require('path');
const crypto = require('crypto');
const sqlite3 = require('sqlite3');
const paths = require('./paths');
const { hashPassword, verifyPasswordAsync, createSessionToken, verifySessionToken } = require('./security');
const { checkPassword } = require('./passwordPolicy');

const STATUS = { PENDING: 'PENDING_APPROVAL', MORE_INFO: 'MORE_INFO', APPROVED: 'APPROVED', REJECTED: 'REJECTED', SUSPENDED: 'SUSPENDED' };
const bad = (m, s = 400, code) => { const e = new Error(m); e.status = s; if (code) e.code = code; return e; };
const now = () => new Date().toISOString();

let dbp = null, dbFile = null;
function open() {
  const file = path.join(paths.ROOT, 'platform.db');
  if (dbp && dbFile === file) return dbp;
  dbFile = file;
  dbp = new Promise((resolve, reject) => {
    const d = new sqlite3.Database(file, (err) => (err ? reject(err) : resolve(d)));
  }).then(async (d) => {
    const exec = (sql) => new Promise((res, rej) => d.exec(sql, (e) => (e ? rej(e) : res())));
    await exec(`PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS platform_admins (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL,
        full_name TEXT, email TEXT, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS company_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, request_no TEXT NOT NULL UNIQUE, company_number TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL, country_code TEXT, state TEXT, address TEXT, tax_id TEXT, contact_email TEXT, contact_phone TEXT, financial_year_from TEXT, base_currency TEXT,
        accounting_config TEXT, requested_users INTEGER NOT NULL DEFAULT 5, approved_users INTEGER, requested_by TEXT, requested_email TEXT, source TEXT,
        status TEXT NOT NULL, admin_note TEXT, can_resubmit INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, decided_by TEXT, decided_at TEXT);
      CREATE TABLE IF NOT EXISTS company_status (company_number TEXT PRIMARY KEY, status TEXT NOT NULL, user_limit INTEGER, reason TEXT, updated_at TEXT NOT NULL, updated_by TEXT);
      CREATE TABLE IF NOT EXISTS approval_history (id INTEGER PRIMARY KEY AUTOINCREMENT, request_id INTEGER, company_number TEXT NOT NULL, action TEXT NOT NULL,
        from_status TEXT, to_status TEXT, by_admin TEXT, note TEXT, at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS country_tax_versions (id INTEGER PRIMARY KEY AUTOINCREMENT, country_code TEXT NOT NULL, effective_from TEXT NOT NULL, config TEXT NOT NULL, note TEXT, created_by TEXT, created_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_ctv_country ON country_tax_versions(country_code, effective_from);
      CREATE INDEX IF NOT EXISTS idx_requests_status ON company_requests(status);
      CREATE INDEX IF NOT EXISTS idx_history_company ON approval_history(company_number);`);
    return d;
  });
  return dbp;
}
const run = async (sql, p = []) => { const d = await open(); return new Promise((res, rej) => d.run(sql, p, function (e) { return e ? rej(e) : res({ lastID: this.lastID, changes: this.changes }); })); };
const get = async (sql, p = []) => { const d = await open(); return new Promise((res, rej) => d.get(sql, p, (e, r) => (e ? rej(e) : res(r || null)))); };
const all = async (sql, p = []) => { const d = await open(); return new Promise((res, rej) => d.all(sql, p, (e, r) => (e ? rej(e) : res(r || [])))); };

// ------------------------------------------------------------------------------------------------ is approval switched on?
let managedCache = { at: 0, v: false, file: null };
async function enabled() {
  if (managedCache.file === paths.ROOT && Date.now() - managedCache.at < 3000) return managedCache.v;
  const v = !!(await get('SELECT 1 x FROM platform_admins WHERE active = 1 LIMIT 1'));
  managedCache = { at: Date.now(), v, file: paths.ROOT };
  return v;
}
const forget = () => { managedCache.at = 0; statusCache.clear(); };

// ------------------------------------------------------------------------------------------------ platform admins
async function createAdmin({ username, password, full_name, email } = {}) {
  const u = String(username || '').trim();
  if (!/^[A-Za-z0-9_.@-]{3,40}$/.test(u)) throw bad('The platform admin username must be 3-40 characters (letters, digits, . _ - @).');
  const weak = checkPassword(String(password || ''), { username: u });
  if (weak) throw bad('Password: ' + weak);
  if (await get('SELECT id FROM platform_admins WHERE username = ?', [u])) throw bad('That platform admin already exists.', 409);
  const r = await run('INSERT INTO platform_admins (username, password_hash, full_name, email, active, created_at) VALUES (?, ?, ?, ?, 1, ?)', [u, hashPassword(String(password)), String(full_name || u).slice(0, 80), String(email || '').slice(0, 120), now()]);
  forget();
  return { id: r.lastID, username: u };
}
/** Creates the first platform admin from the environment (RRE_PLATFORM_ADMIN_USER / RRE_PLATFORM_ADMIN_PASSWORD) when there is none. Called at server start. */
async function bootstrapFromEnv() {
  const u = process.env.RRE_PLATFORM_ADMIN_USER, p = process.env.RRE_PLATFORM_ADMIN_PASSWORD;
  if (!u || !p) return false;
  if (await get('SELECT 1 x FROM platform_admins LIMIT 1')) return false;
  await createAdmin({ username: u, password: p, full_name: 'Platform Administrator', email: process.env.RRE_PLATFORM_ADMIN_EMAIL || '' });
  return true;
}
const fails = new Map(); // username -> { n, until }
async function login(username, password) {
  const u = String(username || '').trim().toLowerCase();
  const f = fails.get(u);
  if (f && f.until > Date.now()) throw bad('Too many failed attempts. Try again in a few minutes.', 429);
  const a = await get('SELECT * FROM platform_admins WHERE username = ?', [u]);
  const ok = !!(a && a.active && ((await verifyPasswordAsync(String(password || ''), a.password_hash)) || {}).valid === true); // the verifier answers { valid }, never a bare true
  if (!ok) {
    const n = ((f && f.n) || 0) + 1; fails.set(u, { n, until: n >= 5 ? Date.now() + 10 * 60 * 1000 : 0 });
    throw bad('We could not sign you in. Check the username and password.', 401);
  }
  fails.delete(u);
  const token = createSessionToken({ id: a.id, username: a.username, role: 'PlatformAdmin' }, 8);
  return { token, admin: { id: a.id, username: a.username, full_name: a.full_name } };
}
/** the platform admin behind a token (or null): signed by this server, role PlatformAdmin, and still active */
async function adminFromToken(token) {
  const r = token ? verifySessionToken(token) : { valid: false };
  if (!r.valid || !r.user || r.user.role !== 'PlatformAdmin') return null;
  const a = await get('SELECT id, username, full_name FROM platform_admins WHERE id = ? AND active = 1', [r.user.userId]);
  return a && a.username.toLowerCase() === String(r.user.username).toLowerCase() ? a : null;
}

// ------------------------------------------------------------------------------------------------ company status (the gate)
const statusCache = new Map(); // company -> { at, row }
async function statusOf(number) {
  const key = String(number);
  const c = statusCache.get(key);
  if (c && Date.now() - c.at < 2000) return c.row;
  const row = (await enabled()) ? await get('SELECT * FROM company_status WHERE company_number = ?', [key]) : null;
  statusCache.set(key, { at: Date.now(), row });
  return row;
}
/** APPROVED unless the registry says otherwise (no platform admin, or a company from before approval existed) */
async function effectiveStatus(number) { const r = await statusOf(number); return r ? r.status : STATUS.APPROVED; }

const MESSAGES = {
  PENDING_APPROVAL: 'This company is waiting for approval by the RRE administrator. You can use it as soon as it is approved.',
  MORE_INFO: 'The RRE administrator needs more information about this company before approving it.',
  REJECTED: 'This company request was rejected.',
  SUSPENDED: 'This company has been suspended by the RRE administrator.'
};
async function describe(number) {
  const st = await effectiveStatus(number);
  const row = await statusOf(number);
  const req = await get('SELECT request_no, name, requested_by, created_at, admin_note, can_resubmit, requested_users, approved_users FROM company_requests WHERE company_number = ?', [String(number)]);
  return { number: String(number), status: st, approval_managed: await enabled(), message: st === STATUS.APPROVED ? '' : MESSAGES[st] || '', reason: (row && row.reason) || (req && req.admin_note) || '', user_limit: row ? row.user_limit : null, request: req };
}

// ------------------------------------------------------------------------------------------------ requests
const tidy = (s, n) => String(s == null ? '' : s).trim().slice(0, n);
async function nextRequestNo() { const r = await get('SELECT COUNT(*) c FROM company_requests'); return 'CR-' + String(1000 + r.c + 1); }

/** Records a company request. The company (its own folder and books) already exists but stays closed until approved. */
async function recordRequest({ number, name, user, body = {}, source }) {
  const email = tidy(body.contact_email || (user && user.email), 120).toLowerCase();
  const dup = await get("SELECT request_no FROM company_requests WHERE lower(name) = lower(?) AND status IN ('PENDING_APPROVAL', 'MORE_INFO')", [tidy(name, 80)]);
  if (dup) throw bad(`A request for "${name}" (${dup.request_no}) is already waiting.`, 409);
  const reqNo = await nextRequestNo();
  const users = Math.max(1, Math.min(500, parseInt(body.requested_users, 10) || 5));
  const t = now();
  const r = await run(`INSERT INTO company_requests (request_no, company_number, name, country_code, state, address, tax_id, contact_email, contact_phone, financial_year_from, base_currency, accounting_config,
      requested_users, requested_by, requested_email, source, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?)`,
  [reqNo, String(number), tidy(name, 80), tidy(body.country_code, 2).toUpperCase(), tidy(body.state, 40), tidy(body.address, 200), tidy(body.gstin || body.tax_id, 40), email, tidy(body.contact_phone, 30),
    tidy(body.financial_year_from, 10), tidy(body.base_currency, 3).toUpperCase(), body.accounting_config ? JSON.stringify(body.accounting_config).slice(0, 2000) : null,
    users, tidy(user && user.username, 60), tidy(user && user.email, 120).toLowerCase(), source === 'desktop' ? 'desktop' : 'website', t, t]);
  await run("INSERT OR REPLACE INTO company_status (company_number, status, user_limit, reason, updated_at, updated_by) VALUES (?, 'PENDING_APPROVAL', NULL, NULL, ?, NULL)", [String(number), t]);
  await run("INSERT INTO approval_history (request_id, company_number, action, from_status, to_status, by_admin, note, at) VALUES (?, ?, 'REQUESTED', NULL, 'PENDING_APPROVAL', ?, ?, ?)", [r.lastID, String(number), tidy(user && user.username, 60), `from the ${source === 'desktop' ? 'desktop application' : 'website'}`, t]);
  forget();
  return { request_no: reqNo, number: String(number), status: STATUS.PENDING, requested_users: users };
}

// ------------------------------------------------------------------------------------------------ country tax rules, versioned by effective date
// Versions are only ever added: the version in force on a date applies on that date, so earlier documents keep their original rules.
async function listCountryTaxVersions(code) {
  return all(`SELECT id, country_code, effective_from, config, note, created_by, created_at FROM country_tax_versions ${code ? 'WHERE country_code = ?' : ''} ORDER BY country_code, effective_from, id`, code ? [code] : []);
}
async function addCountryTaxVersion({ country_code, effective_from, config, note, by }) {
  const r = await run('INSERT INTO country_tax_versions (country_code, effective_from, config, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [String(country_code).toUpperCase(), effective_from, JSON.stringify(config), tidy(note, 300), tidy(by, 60), now()]);
  return r.lastID;
}

const STATS_STATUSES = ['PENDING_APPROVAL', 'MORE_INFO', 'APPROVED', 'REJECTED', 'SUSPENDED'];
async function listRequests(filter) {
  const where = filter && STATS_STATUSES.includes(filter) ? 'WHERE status = ?' : '';
  return all(`SELECT * FROM company_requests ${where} ORDER BY id DESC LIMIT 500`, where ? [filter] : []);
}
async function history(number) { return all(`SELECT * FROM approval_history ${number ? 'WHERE company_number = ?' : ''} ORDER BY id DESC LIMIT 500`, number ? [String(number)] : []); }

// A decision changes the request, the gate and the history in one transaction, and only from a status it is allowed from, so pressing twice cannot decide twice.
const ALLOWED = {
  approve: { from: ['PENDING_APPROVAL', 'MORE_INFO'], to: 'APPROVED' },
  reject: { from: ['PENDING_APPROVAL', 'MORE_INFO'], to: 'REJECTED' },
  more_info: { from: ['PENDING_APPROVAL'], to: 'MORE_INFO' },
  suspend: { from: ['APPROVED'], to: 'SUSPENDED' },
  reactivate: { from: ['SUSPENDED'], to: 'APPROVED' },
  reopen: { from: ['REJECTED'], to: 'PENDING_APPROVAL' }
};
let queue = Promise.resolve(); // decisions run one at a time (one connection, one transaction at once)
function decide(number, action, admin, opts) { const p = queue.then(() => decideNow(number, action, admin, opts)); queue = p.catch(() => {}); return p; }
async function decideNow(number, action, admin, { note, user_limit, can_resubmit } = {}) {
  const rule = ALLOWED[action];
  if (!rule) throw bad('Unknown action.');
  const n = String(number);
  if (['reject', 'more_info', 'suspend'].includes(action) && !tidy(note, 500)) throw bad('Write the reason: the company is told what it is.');
  const d = await open();
  const exec = (sql, p = []) => new Promise((res, rej) => d.run(sql, p, function (e) { return e ? rej(e) : res(this.changes); }));
  await exec('BEGIN IMMEDIATE');
  try {
    const cur = await get('SELECT * FROM company_status WHERE company_number = ?', [n]);
    if (!cur) throw bad('This company is not under approval control.', 404);
    if (!rule.from.includes(cur.status)) throw bad(`This company is ${cur.status.replace('_', ' ').toLowerCase()}; "${action.replace('_', ' ')}" is not possible now.`, 409, 'BAD_STATE');
    const req = await get('SELECT * FROM company_requests WHERE company_number = ?', [n]);
    const t = now();
    let limit = cur.user_limit;
    if (action === 'approve') { limit = Math.max(1, Math.min(500, parseInt(user_limit, 10) || (req && req.requested_users) || 5)); }
    const changed = await exec('UPDATE company_status SET status = ?, user_limit = ?, reason = ?, updated_at = ?, updated_by = ? WHERE company_number = ? AND status = ?',
      [rule.to, limit, ['approve', 'reactivate'].includes(action) ? null : tidy(note, 500), t, admin.username, n, cur.status]);
    if (changed !== 1) throw bad('Someone else decided this at the same moment. Refresh and look again.', 409, 'BAD_STATE');
    if (req) await exec('UPDATE company_requests SET status = ?, admin_note = ?, approved_users = ?, can_resubmit = ?, decided_by = ?, decided_at = ?, updated_at = ? WHERE id = ?',
      [rule.to === 'SUSPENDED' ? 'APPROVED' : rule.to, tidy(note, 500) || null, action === 'approve' ? limit : req.approved_users, action === 'reject' && can_resubmit ? 1 : 0, admin.username, t, t, req.id]);
    await exec('INSERT INTO approval_history (request_id, company_number, action, from_status, to_status, by_admin, note, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [req ? req.id : null, n, action.toUpperCase(), cur.status, rule.to, admin.username, tidy(note, 500) || null, t]);
    await exec('COMMIT');
    forget();
    return { number: n, status: rule.to, user_limit: limit, request_no: req ? req.request_no : null, requested_email: req ? req.requested_email || req.contact_email : null, name: req ? req.name : null };
  } catch (e) { try { await exec('ROLLBACK'); } catch (x) { /* nothing to undo */ } throw e; }
}

async function stats() {
  const by = Object.fromEntries((await all('SELECT status, COUNT(*) c FROM company_status GROUP BY status')).map((r) => [r.status, r.c]));
  const registered = (require('./paths').readRegistry() || { companies: [] }).companies.length;
  return { total_companies: registered, approved: (by.APPROVED || 0) + Math.max(0, registered - Object.values(by).reduce((a, b) => a + b, 0)), pending: (by.PENDING_APPROVAL || 0) + (by.MORE_INFO || 0), rejected: by.REJECTED || 0, suspended: by.SUSPENDED || 0 };
}

module.exports = { listCountryTaxVersions, addCountryTaxVersion, STATUS, enabled, createAdmin, bootstrapFromEnv, login, adminFromToken, effectiveStatus, describe, recordRequest, listRequests, history, decide, stats, statusOf, forget, open, _close: async () => { try { const d = await dbp; dbp = null; d.close(); } catch (e) { /* closed */ } } };
