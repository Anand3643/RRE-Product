/**
 * RRE Tally — keeps a company that is not APPROVED closed for normal work (see core/platformRegistry.js).
 * It works for every way in (the website and the connected desktop application) because it sits in the server, in front of the API.
 * Signing in, the list of companies, the company's own status and the platform administration stay open so the person can see why.
 */
const db = require('./db');
const reg = require('./platformRegistry');

const OPEN = /^\/api\/(auth(\/|$)|companies(\/|$)|company-admin(\/|$)|company-status\/?$|platform-admin(\/|$)|events\/?$|health\/?$|gateway\/info\/?$|settings(\/storage)?\/?$|system\/update-status\/?$)/;

async function middleware(req, res, next) {
  try {
    if (!req.originalUrl.startsWith('/api/') || OPEN.test(req.originalUrl.split('?')[0]) || req.method === 'OPTIONS') return next();
    const number = db.getCompanyNumber();
    const st = await reg.effectiveStatus(number);
    if (st === 'APPROVED') return next();
    const d = await reg.describe(number);
    return res.status(403).json({ success: false, error: d.message, code: 'COMPANY_NOT_APPROVED', company_status: st, reason: d.reason });
  } catch (e) { return next(e); }
}
module.exports = { middleware };
