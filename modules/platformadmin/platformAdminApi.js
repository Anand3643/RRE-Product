/**
 * RRE Tally — Platform administration API. Mounted at /api/platform-admin.
 *
 * Only a PLATFORM ADMIN (an account in the central registry, core/platformRegistry.js) can use it: company administrators and every other
 * user of a company are refused, so nobody can approve their own company. Authorisation is checked here on the server for every call.
 * Every decision is recorded with who made it and when.
 */
const express = require('express');
const router = express.Router();
const reg = require('../../core/platformRegistry');
const db = require('../../core/db');
const paths = require('../../core/paths');
const liveEvents = require('../../core/liveEvents');
const mailer = require('../../core/mailer');

const wrap = (fn) => async (req, res) => {
  try { res.json({ success: true, data: await fn(req) }); }
  catch (err) { res.status(err.status || 500).json({ success: false, error: err.message, code: err.code }); }
};
const bearer = (req) => { const h = req.get('Authorization') || ''; return h.startsWith('Bearer ') ? h.slice(7) : ''; };
async function admin(req, res, next) {
  const a = await reg.adminFromToken(bearer(req)).catch(() => null);
  if (!a) return res.status(401).json({ success: false, error: 'Platform administrator sign-in required.', code: 'PLATFORM_AUTH' });
  req.pa = a; next();
}

router.post('/login', wrap((req) => reg.login(req.body && req.body.username, req.body && req.body.password)));

router.use(admin);
router.get('/me', wrap((req) => ({ username: req.pa.username, full_name: req.pa.full_name })));

router.get('/overview', wrap(async () => ({ stats: await reg.stats(), recent: (await reg.history()).slice(0, 10), pending: (await reg.listRequests('PENDING_APPROVAL')).length })));

// ---- country tax configuration: versioned by effective date, never rewritten
const cc = require('../../core/countryConfig'), countryList = require('../../core/countries');
const bad = (m, st = 422) => Object.assign(new Error(m), { status: st });
router.get('/country-config', wrap(async () => countryList.list().map((k) => { const t = cc.taxOn(k.code); return { code: k.code, name: k.name, currency: k.currency.code, status: t.status, regime: t.regime || '', source: t.source || 'built-in', effective_from: t.effective_from || null }; })));
router.get('/country-config/:code', wrap(async (req) => {
  const code = String(req.params.code).toUpperCase(); if (!countryList.country(code)) throw bad('Unknown country.', 404);
  const versions = (await reg.listCountryTaxVersions(code)).map((v) => ({ ...v, config: JSON.parse(v.config) }));
  return { code, today: cc.taxOn(code), rates_today: cc.ratesOn(code), versions };
}));
router.put('/country-config/:code', wrap(async (req) => {
  const code = String(req.params.code).toUpperCase(); if (!countryList.country(code)) throw bad('Unknown country.', 404);
  const b = req.body || {}, from = String(b.effective_from || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || Number.isNaN(Date.parse(from))) throw bad('Enter the date from which this version applies (YYYY-MM-DD).');
  if (['IN', 'AE'].includes(code)) throw bad('India GST and UAE VAT are built into the program; their rates are managed inside each company.', 409);
  const status = b.status === 'none' ? 'none' : 'pending'; // "implemented" can never be set here: it needs program code
  const rates = (Array.isArray(b.rates) ? b.rates : []).map((r) => ({ category: String(r.category || '').trim().slice(0, 40), rate: Number(r.rate), effective_from: String(r.effective_from || from), note: String(r.note || '').slice(0, 120) }));
  for (const r of rates) { if (!r.category || !(r.rate >= 0 && r.rate <= 100) || !/^\d{4}-\d{2}-\d{2}$/.test(r.effective_from)) throw bad('Each rate needs a category, a rate between 0 and 100 and an effective date.'); }
  if (status === 'none' && rates.length) throw bad('A country with "no applicable tax" cannot have rates.');
  const config = { status, regime: String(b.regime || '').trim().slice(0, 60), name: String(b.name || (status === 'none' ? 'No applicable tax' : b.regime || 'Local tax')).trim().slice(0, 100), rates, note: String(b.note || '').slice(0, 300), verified: !!b.verified, as_of: from.slice(0, 4) };
  const id = await reg.addCountryTaxVersion({ country_code: code, effective_from: from, config, note: b.change_note, by: req.pa.username });
  await cc.reload();
  return { id, code, config };
}));
router.get('/requests', wrap((req) => reg.listRequests(String(req.query.status || '').toUpperCase())));
router.get('/history', wrap((req) => reg.history(req.query.company)));
router.get('/companies', wrap(async () => {
  const rows = await reg.listRequests();
  const byNo = new Map(rows.map((r) => [r.company_number, r]));
  const local = (paths.readRegistry() || { companies: [] }).companies;
  const out = [];
  for (const c of local) {
    const st = await reg.effectiveStatus(c.number), r = byNo.get(String(c.number));
    out.push({ number: String(c.number), name: c.name, status: st, created_at: c.created_at || null, request_no: r ? r.request_no : null, requested_by: r ? r.requested_by : null, user_limit: (await reg.statusOf(c.number) || {}).user_limit || null, country_code: r ? r.country_code : null, source: r ? r.source : null });
  }
  return out;
}));
router.get('/companies/:number', wrap(async (req) => ({ ...(await reg.describe(req.params.number)), history: await reg.history(req.params.number), request_full: (await reg.listRequests()).find((r) => r.company_number === String(req.params.number)) || null })));

const ACTIONS = { approve: 'approve', reject: 'reject', 'more-info': 'more_info', suspend: 'suspend', reactivate: 'reactivate', reopen: 'reopen' };
const SUBJECT = { approve: 'approved', reject: 'rejected', more_info: 'needs more information', suspend: 'suspended', reactivate: 'reactivated', reopen: 'reopened for review' };
router.post('/companies/:number/:action', wrap(async (req) => {
  const action = ACTIONS[req.params.action];
  if (!action) { const e = new Error('Unknown action.'); e.status = 404; throw e; }
  const r = await reg.decide(req.params.number, action, req.pa, { note: req.body && req.body.note, user_limit: req.body && req.body.user_limit, can_resubmit: req.body && req.body.can_resubmit });
  if (action === 'approve') { // the approved number of users applies inside that company's own books
    await db.withCompany(r.number, async () => { await require('../../core/companyLogin').setUserLimit(r.user_limit); });
  }
  liveEvents.publish(r.number, 'company-status'); // screens of that company refresh at once; the others notice at their next check
  if (r.requested_email && mailer.isConfigured()) { // the person who asked is told; the decision stands even if e-mail fails
    mailer.send({ to: r.requested_email, subject: `RRE Entries: ${r.name || 'your company'} ${SUBJECT[action]}`,
      text: `Your company "${r.name}" (${r.number}) was ${SUBJECT[action]}${req.body && req.body.note ? `.\n\nNote from the administrator: ${req.body.note}` : '.'}` }).catch(() => {});
  }
  return r;
}));

module.exports = router;
