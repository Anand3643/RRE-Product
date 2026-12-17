/**
 * RRE Tally — the 48-hour free trial and license keys (RRE Tally customers only; RRE CRM and the owner / employee accounts are untouched).
 *
 *  - The trial lives in the main database (trial_accounts), never in the browser: every device that signs in to the same account sees the same clock.
 *  - Start and expiry are decided on the SERVER. now() is a "trusted" clock that only moves forward (a computer clock set back adds nothing)
 *    and is saved regularly, so a restart cannot win time back either. A hosted server is the authoritative clock; for a server running on the
 *    customer's own PC this is the best that can be done without a network time source.
 *  - Nothing is ever deleted when a trial ends: the customer's company, ledgers and vouchers stay, and work continues once a license is activated.
 *  - One trial per e-mail address (gmail dots / + tags ignored) and per company name (when one is given) — kept even if the account is removed.
 *  - gate(userId) is synchronous (cached) so it can run on every request, for every route.
 */
const crypto = require('crypto');
const db = require('./db');

const { get, all, run } = db.sys;
const TRIAL_HOURS = 48, HOUR = 3600e3, SWEEP_MS = 15e3, GRACE_MS = 90e3; // sessions of an expired trial are ended 90 s after expiry (the open page is told first)
const lc = (s) => String(s || '').trim().toLowerCase();
const iso = (ms) => new Date(ms).toISOString();
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const bad = (m, s = 400, code) => { const e = new Error(m); e.status = s; if (code) e.code = code; return e; };

// ---------------------------------------------------------------------------------------------------- trusted clock
let trusted = 0, lastWall = 0;
function now() {
  const w = Date.now();
  trusted = trusted ? trusted + Math.max(0, w - lastWall) : w; // a clock moved backwards adds nothing; time keeps running from there
  lastWall = w;
  return trusted;
}
async function saveClock() { try { await run('INSERT OR REPLACE INTO trial_clock (id, trusted_ms) VALUES (1, ?)', [now()]); } catch (e) { /* best effort */ } }

// ---------------------------------------------------------------------------------------------------- keys that identify "the same customer"
function emailKey(e) {
  const v = lc(e), at = v.lastIndexOf('@'); if (at < 1) return v || null;
  let l = v.slice(0, at).split('+')[0], d = v.slice(at + 1);
  if (d === 'gmail.com' || d === 'googlemail.com') { l = l.replace(/\./g, ''); d = 'gmail.com'; }
  return `${l}@${d}`;
}
const companyKey = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9]/g, '') || null;

// ---------------------------------------------------------------------------------------------------- cache (the gate runs on every request)
const cache = new Map(); // user_id -> row
const swept = new Set(); // user ids whose sessions were already ended after expiry
let timer = null;
const ms = (s) => (s ? Date.parse(s) : NaN);

async function load() {
  cache.clear(); swept.clear();
  try {
    const c = await get('SELECT trusted_ms FROM trial_clock WHERE id = 1');
    now(); if (c && c.trusted_ms > trusted) trusted = c.trusted_ms; // never earlier than what was seen before the restart
    for (const r of await all('SELECT * FROM trial_accounts')) cache.set(r.user_id, r);
  } catch (e) { /* tables are created by migration 040; nothing to load before it runs */ }
  await saveClock();
  if (!timer) { timer = setInterval(() => { sweep().catch(() => {}); }, SWEEP_MS); if (timer.unref) timer.unref(); }
}
async function reload(userId) { const r = await get('SELECT * FROM trial_accounts WHERE user_id = ?', [userId]); if (r) cache.set(userId, r); else cache.delete(userId); return r; }

/** Pure: the state of a trial row at a given trusted time. */
function stateOf(r, t = now()) {
  if (!r) return 'none';
  if (r.status === 'paid') return 'paid';
  if (r.status === 'revoked') return 'revoked';
  if (r.status === 'pending') return 'pending';
  const exp = ms(r.trial_expiry);
  return Number.isFinite(exp) && t < exp ? 'active' : 'expired';
}
function describe(r, t = now()) {
  const st = stateOf(r, t), exp = r ? ms(r.trial_expiry) : NaN;
  return { state: st, start: r ? r.trial_start : null, expiry: r ? r.trial_expiry : null, hours: TRIAL_HOURS + (r ? r.extended_hours || 0 : 0),
    remaining_ms: st === 'active' ? Math.max(0, exp - t) : 0, server_time: iso(t) };
}
/** Synchronous, for every request: null = allowed, otherwise the reason the account may not use RRE Tally. */
function gate(userId) {
  const r = cache.get(userId); if (!r) return null; // no trial on this account (owner, employees, customers added by an administrator, licensed customers)
  const st = stateOf(r);
  if (st === 'expired' || st === 'revoked') return { code: st === 'revoked' ? 'TRIAL_REVOKED' : 'TRIAL_EXPIRED', ...describe(r) };
  return null;
}
const statusOf = (userId) => describe(cache.get(userId));

async function sweep() {
  const t = now();
  for (const [uid, r] of [...cache]) {
    if (r.status === 'revoked') { const at = ms(r.revoked_at); if (Number.isFinite(at) && t >= at + GRACE_MS && !swept.has(uid)) { swept.add(uid); await require('./identity').revokeUserSessions(uid, 'trial_revoked').catch(() => {}); } continue; }
    if (r.status !== 'active') continue;
    const exp = ms(r.trial_expiry); if (!(t >= exp)) continue;
    if (!r.expired_at) { await run('UPDATE trial_accounts SET expired_at = ? WHERE user_id = ? AND expired_at IS NULL', [iso(t), uid]); await reload(uid); await audit('TRIAL_EXPIRED', uid); }
    if (t >= exp + GRACE_MS && !swept.has(uid)) { swept.add(uid); await require('./identity').revokeUserSessions(uid, 'trial_expired').catch(() => {}); }
  }
  await saveClock();
}
async function audit(action, userId, actor, details) {
  try { const u = await get('SELECT username, role FROM users WHERE id = ?', [userId]); await require('./identity').audit(action, { user: actor || null, username: u && u.username, role: u && u.role, details: { user_id: userId, ...(details || {}) } }); } catch (e) { /* never block */ }
}

// ---------------------------------------------------------------------------------------------------- eligibility, start, license keys
async function assertEligible({ email, companyName }) {
  const ek = emailKey(email), ck = companyKey(companyName);
  const hit = await get('SELECT id FROM trial_accounts WHERE email_key = ? OR (? IS NOT NULL AND company_key = ?)', [ek, ck, ck]);
  if (hit) throw bad('A free trial has already been used for this account or company. Please enter a license key, or contact the administrator.', 409, 'TRIAL_USED');
}
/** Records the (not yet started) trial of a new account. The unique keys make a second trial impossible even under a race. */
async function createPending(userId, { email, companyName }) {
  try {
    await run('INSERT INTO trial_accounts (user_id, email, email_key, company_key, company_name, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [userId, lc(email), emailKey(email), companyKey(companyName), companyName || null, 'pending', iso(now())]);
  } catch (e) { if (/UNIQUE|constraint/i.test(e.message)) throw bad('A free trial has already been used for this account or company. Please enter a license key, or contact the administrator.', 409, 'TRIAL_USED'); throw e; }
  await reload(userId);
}
/** Starts the 48 hours (once). Called when the registration is complete: at once, or when the e-mail address is confirmed. */
async function activate(userId) {
  const t = now(), r = await run("UPDATE trial_accounts SET status = 'active', trial_start = ?, trial_expiry = ?, updated_at = ? WHERE user_id = ? AND status = 'pending'", [iso(t), iso(t + TRIAL_HOURS * HOUR), iso(t), userId]);
  if (r.changes) { await reload(userId); await audit('TRIAL_STARTED', userId); await saveClock(); }
  return statusOf(userId);
}

const makeKey = () => { const a = crypto.randomBytes(10).toString('hex').toUpperCase(); return `RRE-${a.slice(0, 5)}-${a.slice(5, 10)}-${a.slice(10, 15)}-${a.slice(15, 20)}`; };
const normKey = (k) => String(k || '').trim().toUpperCase().replace(/\s+/g, '');
async function keyRow(key) { return get('SELECT * FROM license_keys WHERE key_hash = ?', [sha256(normKey(key))]); }
async function peekKey(key) {
  const k = await keyRow(key);
  if (!k || k.status !== 'unused') throw bad('That license key is not valid or has already been used.', 422, 'LICENSE_INVALID');
  return k;
}
async function redeemKey(key, userId) {
  const k = await peekKey(key);
  const r = await run("UPDATE license_keys SET status = 'used', used_by = ?, used_at = ? WHERE id = ? AND status = 'unused'", [userId, iso(now()), k.id]);
  if (!r.changes) throw bad('That license key is not valid or has already been used.', 422, 'LICENSE_INVALID');
  return k;
}
async function generateKeys(count, label, actor) {
  const n = Math.max(1, Math.min(50, parseInt(count, 10) || 1), 1), out = [];
  for (let i = 0; i < n; i++) {
    const key = makeKey();
    await run('INSERT INTO license_keys (key_hash, key_hint, label, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)', [sha256(key), key.slice(-4), String(label || '').slice(0, 80) || null, 'unused', actor ? actor.username : null, iso(now())]);
    out.push(key);
  }
  await audit('LICENSE_KEYS_CREATED', actor ? actor.userId : null, actor, { count: n });
  return out; // the only time the keys are visible: only their hashes are stored
}
const listKeys = () => all('SELECT k.id, k.key_hint, k.label, k.status, k.created_by, k.created_at, k.used_at, u.email AS used_by_email FROM license_keys k LEFT JOIN users u ON u.id = k.used_by ORDER BY k.id DESC LIMIT 200');

/** A trial customer activates a license key (expired or not): the account becomes a paid one; nothing else changes. */
async function activateLicense(userId, key) {
  const r = cache.get(userId); if (!r) throw bad('This account does not need a license key.', 409, 'NO_TRIAL');
  const k = await redeemKey(key, userId);
  await run("UPDATE trial_accounts SET status = 'paid', converted_at = ?, license_key_id = ?, updated_at = ? WHERE user_id = ?", [iso(now()), k.id, iso(now()), userId]);
  swept.delete(userId); await reload(userId); await audit('TRIAL_CONVERTED', userId, null, { via: 'license_key' });
  return statusOf(userId);
}

// ---------------------------------------------------------------------------------------------------- administrators
async function must(userId) { const r = await get('SELECT * FROM trial_accounts WHERE user_id = ?', [userId]); if (!r) throw bad('This account has no free trial.', 404); return r; }
async function extend(userId, hours, actor) {
  const r = await must(userId), h = Math.round(Number(hours));
  if (!(h >= 1 && h <= 24 * 365)) throw bad('Enter a number of hours or days between 1 hour and 1 year.', 422);
  if (r.status === 'paid') throw bad('This account already has a paid license.', 409);
  const t = now(), cur = ms(r.trial_expiry), base = r.status === 'active' && cur > t ? cur : t; // an expired or revoked trial is extended from now
  await run("UPDATE trial_accounts SET status = 'active', trial_start = COALESCE(trial_start, ?), trial_expiry = ?, extended_hours = COALESCE(extended_hours, 0) + ?, expired_at = NULL, revoked_at = NULL, updated_at = ? WHERE user_id = ?", [iso(t), iso(base + h * HOUR), h, iso(t), userId]);
  swept.delete(userId); await reload(userId); await audit('TRIAL_EXTENDED', userId, actor, { hours: h });
  return statusOf(userId);
}
async function convert(userId, actor) {
  await must(userId);
  await run("UPDATE trial_accounts SET status = 'paid', converted_at = ?, updated_at = ? WHERE user_id = ?", [iso(now()), iso(now()), userId]);
  swept.delete(userId); await reload(userId); await audit('TRIAL_CONVERTED', userId, actor, { via: 'administrator' });
  return statusOf(userId);
}
async function revoke(userId, actor) {
  const r = await must(userId); if (r.status === 'paid') throw bad('This account already has a paid license. Deactivate the account instead.', 409);
  await run("UPDATE trial_accounts SET status = 'revoked', revoked_at = ?, updated_at = ? WHERE user_id = ?", [iso(now()), iso(now()), userId]);
  await reload(userId); await audit('TRIAL_REVOKED', userId, actor);
  swept.delete(userId); // every route is refused at once (TRIAL_REVOKED); the open page is told and signs out, the server ends the session after a short grace. The data stays.
  return statusOf(userId);
}
async function list() {
  const rows = await all(`SELECT t.*, u.full_name, u.phone, u.status AS account_status FROM trial_accounts t LEFT JOIN users u ON u.id = t.user_id ORDER BY t.id DESC LIMIT 1000`), t = now();
  return rows.map((r) => { const d = describe(r, t); return { user_id: r.user_id, full_name: r.full_name, email: r.email, phone: r.phone, company_name: r.company_name, account_status: r.account_status,
    trial_status: d.state === 'active' ? 'Active' : d.state === 'paid' ? 'Paid' : d.state === 'pending' ? 'Not started' : d.state === 'revoked' ? 'Revoked' : 'Expired', state: d.state,
    trial_start: r.trial_start, trial_expiry: r.trial_expiry, remaining_ms: d.remaining_ms, extended_hours: r.extended_hours || 0, converted_at: r.converted_at }; });
}
/** Where an expired customer is told to turn to: the owner's e-mail address (public: it is on the "trial expired" page). */
async function contact() {
  const o = await get("SELECT email, phone FROM users WHERE role = 'Owner' AND status = 'Active' AND email IS NOT NULL AND email <> '' AND email NOT LIKE '%@rre-entries.app' ORDER BY id LIMIT 1");
  return { email: (o && o.email) || process.env.RRE_ADMIN_EMAIL || null, phone: (o && o.phone) || null };
}

module.exports = { TRIAL_HOURS, now, load, reload, gate, statusOf, describe, stateOf, assertEligible, createPending, activate, peekKey, redeemKey, generateKeys, listKeys, activateLicense, extend, convert, revoke, list, contact, sweep, emailKey, companyKey };
