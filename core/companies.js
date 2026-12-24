/**
 * RRE Tally — multiple companies on one PC.
 *
 * Each company has its own folder and database (core/paths.js), so companies cannot see each other's data.
 * Creating a company never touches the others; switching only changes which database this app has open.
 * Companies are never deleted by this module. Sessions are tied to a company (see core/auth.js), so after a switch
 * everyone must sign in again to the company they are now in.
 */
const fs = require('fs');
const path = require('path');
const db = require('./db');
const paths = require('./paths');
const { runMigrations } = require('./migrations');
const { withTransaction } = require('./tx');
const { logActivity } = require('./auth');

let switching = false;
const isSwitching = () => switching;
const bad = (m, s = 400) => { const e = new Error(m); e.status = s; return e; };
const now = () => new Date().toISOString();

/** Refuses API calls for the instant the database is being swapped, so no request can run against the wrong company. */
function gate(req, res, next) {
  if (switching && req.originalUrl.startsWith('/api/')) {
    return res.status(503).json({ success: false, error: 'Switching company. Please retry in a moment.', retry: true });
  }
  next();
}

async function liveName() {
  const r = await db.get('SELECT name FROM company_info LIMIT 1');
  return (r && r.name) || 'Company';
}

async function registry() {
  const active = db.getCompanyNumber();
  if (db.singleFolderMode) return { active, companies: [{ number: active, name: await liveName(), created_at: null }], single: true };
  if (db.isPostgres()) { // the companies live in the shared database: its registry is the list (the local file only remembers the active one)
    const rows = await db.pgCompanyRows();
    const companies = rows.map((r) => ({ number: r.company_no, name: r.name, created_at: r.created_at ? new Date(r.created_at).toISOString() : null }));
    for (const co of companies) if (!co.name) co.name = co.number === active ? await liveName() : 'Company ' + co.number;
    const local = paths.readRegistry();
    if (!local) paths.writeRegistry({ active, companies }); // this server remembers its active company across restarts, as on SQLite
    return { ...(local || {}), active, companies };
  }
  let reg = paths.readRegistry();
  if (!reg) {
    reg = { active, companies: [{ number: active, name: await liveName(), created_at: now() }] };
    paths.writeRegistry(reg);
  }
  return reg;
}

async function list() {
  const reg = await registry();
  const active = db.getCompanyNumber();
  const out = [];
  for (const c of reg.companies) {
    out.push({ number: c.number, name: c.number === active ? await liveName() : c.name, created_at: c.created_at || null, created_by: c.created_by || null, active: c.number === active, status: await require('./platformRegistry').effectiveStatus(c.number) });
  }
  return { active, can_create: !db.singleFolderMode, companies: out };
}

function validateNew(b) {
  const name = String(b.name || '').trim();
  if (name.length < 2 || name.length > 80) throw bad('Company name must be 2–80 characters.');
  const login = require('./companyLogin');
  const username = String(b.owner_username || '').trim() || login.suggestUsername(name);
  if (!/^[A-Za-z0-9_.-]{3,30}$/.test(username)) throw bad('Owner username must be 3–30 characters (letters, digits, . _ -).');
  const password = String(b.owner_password || ''); // none: a temporary one is generated
  const weak = password ? require('./passwordPolicy').checkPassword(password, { username }) : null;
  if (weak) throw bad('Owner password: ' + weak);
  // country is optional: without it (or for India) a company is created exactly as before
  const countries = require('./countries');
  const country = b.country_code ? countries.country(String(b.country_code).toUpperCase()) : null;
  if (b.country_code && !country) throw bad('Choose a country from the list.');
  const india = !country || country.code === 'IN';
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const fy = b.financial_year_from ? String(b.financial_year_from) : today(); // a new company's period starts on the day it is created
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fy) || Number.isNaN(Date.parse(fy))) throw bad('financial_year_from must be YYYY-MM-DD.');
  const gstin = String(b.gstin || '').trim().toUpperCase();
  if (gstin && !/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin)) throw bad('GSTIN format is invalid.');
  if (!india && gstin) throw bad('GSTIN applies to companies in India only.');
  // the screen sends Address Line 1 and 2 (both mandatory); the old single "address" still works for other callers
  const tl = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  let address = String(b.address || '').slice(0, 200);
  if (b.address_line1 !== undefined || b.address_line2 !== undefined) {
    const l1 = tl(b.address_line1), l2 = tl(b.address_line2);
    if (l1.length < 3) throw bad('Enter Address Line 1.', 422);
    if (l2.length < 3) throw bad('Enter Address Line 2.', 422);
    address = `${l1.slice(0, 100)}\n${l2.slice(0, 100)}`;
  }
  return { name, username, password, country, fy, gstin, pan: String(b.pan || '').trim().toUpperCase().slice(0, 10), state: String(b.state || (india ? 'Tamil Nadu' : '')).slice(0, 40),
    state_code: String(india ? b.state_code || '33' : '').slice(0, 2), full_name: String(b.owner_full_name || username).trim().slice(0, 80), address };
}

function nextNumber(reg) {
  let max = 100000;
  for (const c of reg.companies) max = Math.max(max, parseInt(c.number, 10) || 0);
  try { for (const f of fs.readdirSync(paths.ROOT)) if (/^\d{6}$/.test(f)) max = Math.max(max, parseInt(f, 10)); } catch (e) { /* ignore */ }
  return String(max + 1);
}

/** The Company Features chosen right after creating a company (which is not the open one). */
const justCreated = new Map(); // new company -> the company it was created from, which may still set its features
async function setFeatures(number, features) {
  if (require('./companyLogin').isolated() && number !== db.getCompanyNumber() && justCreated.get(number) !== db.getCompanyNumber()) throw bad('Open that company and sign in to it to change its features.', 403);
  const reg = await registry();
  if (!reg.companies.some((c) => c.number === number)) throw bad('No company with that number.', 404);
  const f = {};
  for (const [k, v] of Object.entries(features || {})) if (/^[a-z_]{1,40}$/.test(k) && typeof v === 'boolean') f[k] = v;
  await db.withCompany(number, async () => {
    const settings = require('./settings');
    let cur = {};
    try { cur = JSON.parse((await settings.get('fk:company')) || '{}'); } catch (e) { /* a damaged value is replaced */ }
    await settings.setMany({ 'fk:company': JSON.stringify({ f: { ...(cur.f || {}), ...f }, c: cur.c || {} }) });
  });
  return { number };
}

async function reopen(number) { await db.switchDatabase(number); await db.initDb(); await runMigrations(); await require('./identity').preload(); }

async function create(body, user) {
  if (db.singleFolderMode) throw bad('Creating companies is unavailable in single-folder mode.', 409);
  if (switching) throw bad('Another company operation is in progress. Try again in a moment.', 409);
  const v = validateNew(body);
  // the full company-creation screen sends every detail: checked here, before anything is created
  const details = body && body.address_line1 !== undefined ? require('./countryProfile').normalize({ ...body, company_name: v.name }, { required: true }) : null;
  if (details) { v.state = details.state || v.state; v.state_code = details.state_code || (details.country_code === 'IN' ? v.state_code : ''); }
  const reg = await registry();
  if (reg.companies.some((c) => c.name.trim().toLowerCase() === v.name.toLowerCase())) throw bad(`A company named "${v.name}" already exists.`, 409);
  const original = db.getCompanyNumber();
  const number = nextNumber(reg);

  switching = true;
  let credentials;
  try {
    await withTransaction(async () => {}); // let queued transactions finish before the database is swapped
    await reopen(number);
    await db.resetCleanCompany();           // clean books: no demo vouchers, ledgers or items (takes a safety snapshot of the empty file)
    // Start from a minimal, neutral set of masters (the invoice screens look up these exact ledger names)
    await db.run('DELETE FROM godowns'); await db.run('DELETE FROM cost_centres'); await db.run('DELETE FROM stock_groups');
    await db.run("INSERT INTO godowns (name, location) VALUES ('Main Location', 'Primary Godown')");
    await db.run("INSERT INTO cost_centres (name, category) VALUES ('Primary Cost Centre', 'Default')");
    await db.run("INSERT INTO stock_groups (name) VALUES ('Primary')");
    // resetCleanCompany() already created the standard ledgers (Cash, Bank, Capital, Sales, Purchase, Round Off, GST ...).
    // The invoice screens also look up GST ledgers by these exact names, so add them, and apply this company's state to all ledgers.
    const gstLedgers = v.country && v.country.code !== 'IN' ? [] : ['Input CGST 9%', 'Input SGST 9%', 'Input IGST 18%', 'Output CGST 9%', 'Output SGST 9%', 'Output IGST 18%'];
    for (const n of gstLedgers) await db.run('INSERT OR IGNORE INTO ledgers (name, group_id, opening_balance, opening_balance_type) VALUES (?, 20, 0, ?)', [n, n.startsWith('Output') ? 'Cr' : 'Dr']);
    await db.run('UPDATE ledgers SET state = ?, state_code = ?', [v.state, v.state_code]);
    await db.run(`UPDATE company_info SET company_number = ?, name = ?, formal_name = ?, financial_year_from = ?, books_beginning_from = ?, gstin = ?, pan = ?, address = ?, state = ?, state_code = ? WHERE id = 1`,
      [number, v.name, v.name, v.fy, v.fy, v.gstin, v.pan, v.address, v.state, v.state_code]);
    if (v.country) await db.run('UPDATE company_info SET country_code = ?, formal_currency_name = ?, currency_symbol = ?', [v.country.code, v.country.currency.code, v.country.currency.symbol]);
    if (details) await require('./countryProfile').save(details, db);
    // Only this company's own administrator can sign in to it (no demo accounts)
    const login = require('./companyLogin');
    await db.run('DELETE FROM user_logins'); await db.run('DELETE FROM users');
    credentials = await login.createAdmin({ companyName: v.name, username: v.username, password: v.password, fullName: v.full_name });
    await login.setRequired(true);
    await reopen(original);
    reg.companies.push({ number, name: v.name, created_at: now(), created_by: user ? user.username : null });
    if (db.isPostgres()) await db.setPgCompanyName(number, v.name);
    paths.writeRegistry({ ...reg, active: original });
  } catch (err) {
    try { await reopen(original); } catch (e) { /* best effort: original database stays untouched */ }
    throw err;
  } finally {
    switching = false;
  }
  await logActivity({ user, action: 'COMPANY_CREATE', entity: 'company', entityId: number, details: { name: v.name } });
  justCreated.set(number, original);
  return { number, name: v.name, credentials };
}

/**
 * A self-registered customer gets books of their own: a clean company with its own database file, created WITHOUT switching the
 * application away from the owner's company (the new company is initialised on its own connection). Nobody else can reach it.
 * The customer's user row is copied in under the same id so records can name who did the work.
 */
async function createForUser(u) {
  const number = 'U' + u.id; // never collides with the numbered companies the owner creates
  if (db.companyExists(number)) return number;
  await db.withCompany(number, async () => {
    await db.initDb(); await runMigrations();
    await db.resetCleanCompany();
    await db.run('DELETE FROM godowns'); await db.run('DELETE FROM cost_centres'); await db.run('DELETE FROM stock_groups');
    await db.run("INSERT INTO godowns (name, location) VALUES ('Main Location', 'Primary Godown')");
    await db.run("INSERT INTO cost_centres (name, category) VALUES ('Primary Cost Centre', 'Default')");
    await db.run("INSERT INTO stock_groups (name) VALUES ('Primary')");
    for (const n of ['Input CGST 9%', 'Input SGST 9%', 'Input IGST 18%', 'Output CGST 9%', 'Output SGST 9%', 'Output IGST 18%']) await db.run('INSERT OR IGNORE INTO ledgers (name, group_id, opening_balance, opening_balance_type) VALUES (?, 20, 0, ?)', [n, n.startsWith('Output') ? 'Cr' : 'Dr']);
    const fy = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })(); // the period starts on the day the company is created
    await db.run('UPDATE ledgers SET state = ?, state_code = ?', ['Tamil Nadu', '33']);
    await db.run("UPDATE company_info SET company_number = ?, name = ?, formal_name = ?, financial_year_from = ?, books_beginning_from = ?, state = 'Tamil Nadu', state_code = '33' WHERE id = (SELECT MIN(id) FROM company_info)", [number, u.company_name || `${u.full_name}'s Company`, u.company_name || `${u.full_name}'s Company`, fy, fy]);
    await db.run('DELETE FROM user_logins'); await db.run('DELETE FROM users');
    await db.run("INSERT INTO users (id, username, password, full_name, role, email, status, allow_backdated_entries) VALUES (?, ?, '!no-sign-in-here!', ?, 'Owner', ?, 'Active', 1)", [u.id, u.username, u.full_name, u.email || '']);
  });
  return number;
}

async function switchTo(number, user) {
  if (db.singleFolderMode) throw bad('Switching companies is unavailable in single-folder mode.', 409);
  if (switching) throw bad('Another company operation is in progress. Try again in a moment.', 409);
  const reg = await registry();
  const target = reg.companies.find((c) => c.number === String(number));
  if (!target) throw bad('Company not found.', 404);
  const original = db.getCompanyNumber();
  if (String(number) === original) return { active: original, name: await liveName(), changed: false };
  if (!db.companyExists(String(number))) throw bad('That company\'s data is missing.', 409);

  await logActivity({ user, action: 'COMPANY_SWITCH', entity: 'company', entityId: number, details: { from: original, to: String(number) } });
  switching = true;
  try {
    await withTransaction(async () => {});
    await reopen(String(number));
    paths.writeRegistry({ ...reg, active: String(number) });
  } catch (err) {
    try { await reopen(original); } catch (e) { /* ignore */ }
    throw err;
  } finally {
    switching = false;
  }
  const companyBackup = require('./companyBackup'); // the company that was open has just been closed
  if (companyBackup.enabled()) setImmediate(() => companyBackup.onCompanyClose(original).catch(() => {}));
  return { active: String(number), name: await liveName(), changed: true, note: 'Everyone is signed out and must sign in to this company.' };
}

/** Runs fn with API requests held off and queued postings finished (used while a company's database files are replaced by a restore). */
async function exclusive(fn) {
  if (switching) throw bad('Another company operation is in progress. Try again in a moment.', 409);
  switching = true;
  try {
    await withTransaction(async () => {});
    return await fn();
  } finally {
    switching = false;
  }
}

module.exports = {
  createForUser, list, create, switchTo, gate, isSwitching, exclusive, setFeatures };
