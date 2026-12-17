/**
 * RRE Tally TRIAL DEMO edition only (RRE_DEMO_TRIAL=1, set by the "Trial Demo" installer; the regular RRE Tally never loads this).
 *
 *  - No sign-up and no sign-in: the demo opens straight away and runs for exactly 48 hours from the first start.
 *  - After 48 hours every /api route and the Tally XML gateway refuse with TRIAL_EXPIRED and the screen goes to the "Trial Expired" page.
 *  - Nothing is deleted: the books stay and open again once a license key bought from the administrator is entered.
 *  - The start / expiry live in a SIGNED state file outside the books folder (and a copy inside it), so clearing the books or restarting the
 *    program does not restart the demo; editing the file invalidates its signature (= expired). The time is the program's own trusted clock,
 *    which never runs backwards, not the date shown by Windows. (A program on the customer's own PC cannot be made fully tamper-proof.)
 *  - License keys are checked offline (HMAC): scripts/make-license-keys.js makes them. Set RRE_LICENSE_SECRET to your own secret in production.
 */
const fs = require('fs'), path = require('path'), crypto = require('crypto');

const enabled = process.env.RRE_DEMO_TRIAL === '1';
const MINUTES = Math.max(1, parseFloat(process.env.RRE_DEMO_TRIAL_MINUTES) || 48 * 60), HOURS = MINUTES / 60, HOUR = 3600e3, SWEEP = 15e3; // 48 hours unless the edition sets another length
const SECRET = () => process.env.RRE_LICENSE_SECRET || 'rre-tally-trial-demo-license-secret-v1';
const hmac = (s) => crypto.createHmac('sha256', SECRET()).update(s).digest('hex');
const appData = process.env.APPDATA || path.join(process.env.USERPROFILE || '.', 'AppData', 'Roaming');
const stateFile = () => process.env.RRE_DEMO_STATE || path.join(process.env.LOCALAPPDATA || appData, 'RRETallyTrialDemo', 'trial-state.json');
const copyFile = () => path.join(process.env.RRE_DATA_DIR ? path.resolve(process.env.RRE_DATA_DIR, '..') : path.dirname(require('./paths').ROOT), 'trial-state.copy.json'); // beside the books folder, never inside it

// trusted clock: moves forward only (a Windows clock set back adds nothing); restarts resume from the saved value
let trusted = 0, lastWall = 0;
function now() { const w = Date.now(); trusted = trusted ? trusted + Math.max(0, w - lastWall) : w; lastWall = w; return trusted; }

const sign = (s) => hmac(`${s.start}|${s.expiry}|${s.paid ? 1 : 0}|${s.key || ''}|${s.seen}`);
function read(f) {
  try { const s = JSON.parse(fs.readFileSync(f, 'utf8')); return s && s.sig === sign(s) ? s : { bad: true }; } catch (e) { return fs.existsSync(f) ? { bad: true } : null; }
}
function write(s) {
  s.sig = sign(s); const txt = JSON.stringify(s);
  for (const f of [stateFile(), copyFile()]) { try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, txt); } catch (e) { /* best effort */ } }
}
let state = null;
function load() {
  const a = read(stateFile()), b = read(copyFile());
  const cands = [a, b].filter(Boolean);
  if (cands.some((c) => c.bad) && !cands.some((c) => !c.bad && c.paid)) state = { bad: true };   // tampered: locked until a license key is entered
  else if (cands.length) state = cands.filter((c) => !c.bad).sort((x, y) => x.start - y.start)[0] || state; // the earliest start wins (a deleted copy cannot restart the demo)
  else { const t = now(); state = { start: t, expiry: t + HOURS * HOUR, paid: false, key: '', seen: t }; write(state); }
  if (state && !state.bad) { if (state.seen > trusted) { now(); trusted = Math.max(trusted, state.seen); } if (!a || !b || a.bad || b.bad) write(state); }
  return state;
}
let timer = null;
function start() {
  if (!enabled) return; load();
  if (!timer) timer = setInterval(() => { try { const t = now(); const s = load(); if (s && !s.bad) { s.seen = Math.max(s.seen || 0, t); write(s); } } catch (e) { /* keep running */ } }, SWEEP);
  if (timer && timer.unref) timer.unref();
}
function status() {
  if (!state) load(); const t = now();
  if (state.bad) return { state: 'expired', tampered: true, remaining_ms: 0, hours: HOURS, minutes: MINUTES, server_time: new Date(t).toISOString() };
  if (state.paid) return { state: 'paid', remaining_ms: 0, hours: HOURS, server_time: new Date(t).toISOString() };
  const left = state.expiry - Math.max(t, state.seen || 0);
  return { state: left > 0 ? 'active' : 'expired', start: new Date(state.start).toISOString(), expiry: new Date(state.expiry).toISOString(), remaining_ms: Math.max(0, left), hours: HOURS, minutes: MINUTES, server_time: new Date(t).toISOString() };
}
const locked = () => enabled && status().state === 'expired';

const norm = (k) => String(k || '').trim().toUpperCase().replace(/\s+/g, '');
const keyOk = (key) => { const m = /^RRE-([0-9A-F]{5})-([0-9A-F]{5})-([0-9A-F]{5})-([0-9A-F]{5})$/.exec(norm(key)); if (!m) return false; const id = m[1] + m[2], mac = hmac('license:' + id).slice(0, 10).toUpperCase(); return mac === m[3] + m[4]; };
function makeKey() { const id = crypto.randomBytes(5).toString('hex').toUpperCase(), mac = hmac('license:' + id).slice(0, 10).toUpperCase(); const k = id + mac; return `RRE-${k.slice(0, 5)}-${k.slice(5, 10)}-${k.slice(10, 15)}-${k.slice(15, 20)}`; }
function activate(key) {
  if (!keyOk(key)) { const e = new Error('That license key is not valid.'); e.status = 422; e.code = 'LICENSE_INVALID'; throw e; }
  const t = now(); const s = { start: (state && state.start) || t, expiry: (state && state.expiry) || t, paid: true, key: norm(key), seen: t };
  state = s; write(s); return status();
}

/** Express middleware: closes every API route once the demo is over (only the status / activation / health routes stay open). */
function gate(req, res, next) {
  if (!locked()) return next();
  const u = (req.originalUrl || req.url).split('?')[0];
  if (!u.startsWith('/api/')) return next(); // the pages themselves (incl. the "Trial expired" page) stay reachable; their data does not
  if (/^\/api\/(demo\/|health\/?$|gateway\/info\/?$|auth\/mode\.js$)/.test(u)) return next();
  return res.status(403).json({ success: false, code: 'TRIAL_EXPIRED', error: 'Your Free Trial Has Expired! Contact the administrator to activate your license. Your data is safe.', trial: { state: 'expired' } });
}
function router() {
  const r = require('express').Router();
  r.get('/status', (req, res) => res.json({ success: true, data: status() }));
  r.get('/contact', (req, res) => res.json({ success: true, data: { email: process.env.RRE_ADMIN_EMAIL || null, phone: process.env.RRE_ADMIN_PHONE || null } }));
  r.post('/activate', (req, res) => { try { res.json({ success: true, data: activate((req.body || {}).key), message: 'License activated.' }); } catch (e) { res.status(e.status || 400).json({ success: false, error: e.message, code: e.code }); } });
  return r;
}
module.exports = { copyFile, enabled, start, status, locked, gate, router, activate, makeKey, keyOk, now, _reload: load };
