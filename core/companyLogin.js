/**
 * RRE Tally — sign-in, company by company.
 *
 * A company either opens directly (as before) or asks for a user name and password. New companies ask; an existing company
 * starts asking only when its owner turns it on. The choice, the custom roles and the user limit are kept in that company's
 * own database, under keys the general settings API refuses to read or write.
 * RRE_ENFORCE_AUTH=1 requires sign-in everywhere; RRE_ENFORCE_AUTH=0 switches it off everywhere (for recovery).
 */
const crypto = require('crypto');
const db = require('./db');
const { hashPassword } = require('./security');
const { checkPassword } = require('./passwordPolicy');

const KEYS = { required: 'company_login', roles: 'custom_roles', limit: 'user_limit' };
const DEFAULT_LIMIT = 25;
const BUILT_IN = ['Owner', 'Administrator', 'Accountant', 'Data Entry', 'Auditor', 'Viewer', 'Customer', 'Guest', 'Company Admin', 'Data Entry Operator'];
const FLAGS = ['canCreateVouchers', 'canEditVouchers', 'canDeleteVouchers', 'canViewFinancials', 'canViewAuditTrail', 'canManageUsers'];
const VOUCHER_TYPES = ['Contra', 'Payment', 'Receipt', 'Journal', 'Sales', 'Purchase', 'Debit Note', 'Credit Note'];
const bad = (m, s = 400) => Object.assign(new Error(m), { status: s });

let flag = false; // of the open company
const env = () => process.env.RRE_ENFORCE_AUTH;
// A copy of the server running on its own (node server.js: the website) always asks for sign-in; the desktop application and the tests do not set this.
// Older switches left in the server's .env (RRE_SKIP_LOGIN=1, RRE_ENFORCE_AUTH=0) no longer open it to everybody. Emergency override: RRE_WEB_OPEN=1.
const webServer = () => process.env.RRE_WEB_SERVER === '1' && process.env.RRE_WEB_OPEN !== '1';
const required = () => (webServer() ? true : env() === '1' ? true : env() === '0' ? false : flag);
/** This company itself asks for sign-in (its people are then kept away from the other companies' data). */
const isolated = () => webServer() || (flag && env() !== '0');

async function table() { await db.run('CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT)'); }
async function read(key) { await table(); const r = await db.get('SELECT value FROM app_settings WHERE key = ?', [key]); return r ? r.value : null; }
async function write(key, value) { await table(); await db.run('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, String(value)]); }

async function roles() { try { return JSON.parse((await read(KEYS.roles)) || '{}'); } catch (e) { return {}; } }
const permissionsFor = (name, r) => ({
  role: name, ...Object.fromEntries(FLAGS.map((f) => [f, !!r[f]])), canAlterCompany: false, canCleanSlate: false, badgeColor: 'slate',
  allowedVoucherTypes: r.canCreateVouchers ? VOUCHER_TYPES.filter((t) => (r.voucherTypes || []).includes(t)) : []
});
function apply(map) { db.setCustomRoles(Object.fromEntries(Object.entries(map).map(([n, r]) => [n, permissionsFor(n, r)]))); }

/** Reads the open company's choices: at start-up and after every change of company. */
async function load() {
  try { flag = (await read(KEYS.required)) === '1'; apply(await roles()); } catch (e) { flag = false; apply({}); }
}
/** Writes the choice into whichever company the current database is; load() makes it current. */
const setRequired = (on) => write(KEYS.required, on ? '1' : '0');

async function userLimit() { const n = parseInt(await read(KEYS.limit), 10); return n > 0 ? n : DEFAULT_LIMIT; }
async function setUserLimit(n) {
  const v = parseInt(n, 10);
  if (!(v >= 1 && v <= 500)) throw bad('The user limit must be between 1 and 500.');
  await write(KEYS.limit, v);
  return v;
}

async function saveRole(name, body) {
  const n = String(name || '').trim();
  if (!/^[A-Za-z0-9 _.-]{3,30}$/.test(n)) throw bad('A role name is 3 to 30 letters, digits or spaces.');
  if (BUILT_IN.some((b) => b.toLowerCase() === n.toLowerCase())) throw bad('That is the name of a standard role. Choose another.', 409);
  const all = await roles();
  all[n] = { ...Object.fromEntries(FLAGS.map((f) => [f, !!(body || {})[f]])), voucherTypes: VOUCHER_TYPES.filter((t) => ((body || {}).voucherTypes || []).includes(t)) };
  await write(KEYS.roles, JSON.stringify(all)); apply(all);
  return { name: n, ...all[n] };
}
async function deleteRole(name) {
  const all = await roles();
  if (!all[name]) throw bad('No such custom role.', 404);
  const used = (await db.get('SELECT COUNT(*) AS c FROM users WHERE role = ?', [name])).c;
  if (used) throw bad(`${used} user(s) have this role. Give them another role first.`, 409);
  delete all[name];
  await write(KEYS.roles, JSON.stringify(all)); apply(all);
  return { deleted: name };
}

function generatePassword() {
  const letters = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ', digits = '23456789', all = letters + digits;
  const pick = (s) => s[crypto.randomInt(s.length)];
  const chars = [pick(letters), pick(digits), ...Array.from({ length: 10 }, () => pick(all))];
  for (let i = chars.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return chars.join('').replace(/(.{4})(?=.)/g, '$1-');
}
/** "ABC Traders" -> "abcadmin" */
function suggestUsername(companyName) {
  const word = String(companyName || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)[0] || 'company';
  return `${word.slice(0, 20)}admin`;
}

/**
 * The administrator of the company the current database belongs to. Without a password one is generated, and it must be changed at
 * the first sign-in. The plain password is returned to the caller once and is never stored.
 */
async function createAdmin({ companyName, username, password, fullName } = {}) {
  const name = String(username || '').trim() || suggestUsername(companyName);
  if (!/^[A-Za-z0-9_.-]{3,30}$/.test(name)) throw bad('The username must be 3–30 characters (letters, digits, . _ -).');
  const given = String(password || '').trim();
  if (given) { const weak = checkPassword(given, { username: name }); if (weak) throw bad('Password: ' + weak); }
  const secret = given || generatePassword();
  const full = String(fullName || '').trim().slice(0, 80) || 'Company Administrator';
  const existing = await db.get('SELECT id FROM users WHERE username = ? COLLATE NOCASE', [name]);
  if (existing) {
    await db.run("UPDATE users SET password = ?, full_name = ?, role = 'Owner', status = 'Active', must_change_password = ?, failed_logins = 0, locked_until = NULL WHERE id = ?", [hashPassword(secret), full, given ? 0 : 1, existing.id]);
  } else {
    await db.run("INSERT INTO users (username, password, full_name, role, email, status, allow_backdated_entries, must_change_password) VALUES (?, ?, ?, 'Owner', '', 'Active', 1, ?)", [name, hashPassword(secret), full, given ? 0 : 1]);
  }
  // the placeholder account of a new installation must not be left for someone else to claim from the sign-in page
  await db.run('DELETE FROM users WHERE password = ? AND username <> ? COLLATE NOCASE', [db.SETUP_MARKER, name]);
  return { username: name, password: secret, generated: !given };
}

module.exports = { load, required, isolated, setRequired, userLimit, setUserLimit, roles, saveRole, deleteRole, createAdmin, generatePassword, suggestUsername, FLAGS, VOUCHER_TYPES };
