/**
 * RRE Tally — keeps a company that is not APPROVED closed for normal work (see core/platformRegistry.js).
 * It works for every way in (the website and the connected desktop application) because it sits in the server, in front of the API.
 * Signing in, the list of companies, the company's own status and the platform administration stay open so the person can see why.
 */
const db = require('./db');
const reg = require('./platformRegistry');

const OPEN = /^\/api\/(auth(\/|$)|companies(\/|$)|company-admin(\/|$)|company-status\/?$|platform-admin(\/|$)|events\/?$|health\/?$|gateway\/info\/?$|settings(\/storage)?\/?$|system\/update-status\/?$)/;

// A company whose owner has not finished "Create company" (a new account) stays closed too. Companies that existed before carry no such mark.
const pending = new Map(); // company number -> { at, value }
const forget = (number) => { if (number == null) pending.clear(); else pending.delete(String(number)); };
async function setupPending(number) {
  const k = String(number), c = pending.get(k);
  if (c && Date.now() - c.at < 5000) return c.value;
  let value = false;
  try { const r = await db.get("SELECT value FROM app_settings WHERE key = 'company_setup_pending'"); value = !!(r && r.value === '1'); } catch (e) { value = false; /* no settings table: nothing is pending */ }
  pending.set(k, { at: Date.now(), value });
  return value;
}

async function middleware(req, res, next) {
  try {
    if (!req.originalUrl.startsWith('/api/') || OPEN.test(req.originalUrl.split('?')[0]) || req.method === 'OPTIONS') return next();
    const number = db.getCompanyNumber();
    if (await setupPending(number)) return res.status(403).json({ success: false, error: 'Create your company first: enter the company details to continue.', code: 'COMPANY_SETUP_REQUIRED' });
    const st = await reg.effectiveStatus(number);
    if (st === 'APPROVED') return next();
    const d = await reg.describe(number);
    return res.status(403).json({ success: false, error: d.message, code: 'COMPANY_NOT_APPROVED', company_status: st, reason: d.reason });
  } catch (e) { return next(e); }
}
module.exports = { middleware, forget, setupPending };
