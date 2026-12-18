/**
 * RRE Tally — company administration. Mounted at /api/company-admin.
 * Everything here is about the company that is open now. The two "companies / open" routes serve the sign-in page, and only
 * on the computer RRE Tally runs on: they let someone leave a company's sign-in page for another company, never enter it.
 */
const express = require('express');
const router = express.Router();
const db = require('../../core/db');
const login = require('../../core/companyLogin');
const identity = require('../../core/identity');
const companies = require('../../core/companies');
const { requireAuth, logActivity } = require('../../core/auth');

const bad = (m, s = 400) => Object.assign(new Error(m), { status: s });
const handle = (fn) => async (req, res) => {
  try { res.json({ success: true, data: await fn(req) }); } catch (e) { res.status(e.status || 500).json({ success: false, error: e.message }); }
};
const audit = (req, action, details) => logActivity({ user: req.user, action, entity: 'auth', details }).catch(() => {});
const localOnly = (req) => {
  if (!/^(::1|127\.|::ffff:127\.)/.test(String(req.socket.remoteAddress || '')) || req.headers['x-forwarded-for']) throw bad('This can only be done on the computer RRE Tally is installed on.', 403);
};
const admin = requireAuth('canManageUsers');
const companyAdmin = requireAuth('canAlterCompany');

router.get('/summary', admin, handle(async () => {
  const info = (await db.get('SELECT name FROM company_info LIMIT 1')) || {};
  const users = await db.all(`SELECT u.id, u.username, u.full_name, u.role, u.status, u.last_login,
      (SELECT COUNT(*) FROM user_logins x WHERE x.user_id = u.id) AS logins FROM users u WHERE u.role NOT IN ('Guest', 'Customer') ORDER BY u.full_name COLLATE NOCASE`);
  const activity = await identity.loginActivity({ limit: 20 });
  return {
    name: info.name, number: String(db.getActiveCompanyNumber()), sign_in_required: login.required(), company_sign_in: login.isolated(),
    admins: users.filter((u) => u.role === 'Owner' && u.status === 'Active').map((u) => u.username),
    total: users.length, active: users.filter((u) => u.status === 'Active').length, inactive: users.filter((u) => u.status !== 'Active').length,
    limit: await login.userLimit(), users, recent: activity.logins,
    last_login: activity.logins[0] ? { username: activity.logins[0].username, at: activity.logins[0].login_time } : null
  };
}));

/** Turn sign-in on for the open company: its administrator's account is made (or its password set) and shown this once. */
router.post('/enable', companyAdmin, handle(async (req) => {
  if (login.isolated()) throw bad('Sign-in is already on for this company.', 409);
  const info = (await db.get('SELECT name FROM company_info LIMIT 1')) || {};
  const b = req.body || {};
  const credentials = await login.createAdmin({ companyName: info.name, username: b.username, password: b.password, fullName: b.full_name });
  await login.setRequired(true);
  await audit(req, 'COMPANY_SIGNIN_ON', { admin: credentials.username });
  await login.load(); await identity.preload();
  return { company: info.name, credentials };
}));
router.post('/disable', companyAdmin, handle(async (req) => {
  if ((req.body || {}).confirm !== true) throw bad('Turning sign-in off was not confirmed.');
  await login.setRequired(false); await login.load();
  await audit(req, 'COMPANY_SIGNIN_OFF', {});
  return { sign_in_required: login.required() };
}));
router.put('/limit', companyAdmin, handle(async (req) => {
  const limit = await login.setUserLimit((req.body || {}).limit);
  await audit(req, 'COMPANY_USER_LIMIT', { limit });
  return { limit };
}));

router.get('/roles', admin, handle(async () => ({ custom: await login.roles(), flags: login.FLAGS, voucher_types: login.VOUCHER_TYPES })));
router.put('/roles/:name', companyAdmin, handle(async (req) => {
  const r = await login.saveRole(req.params.name, req.body);
  await audit(req, 'ROLE_SAVED', { role: r.name });
  return r;
}));
router.delete('/roles/:name', companyAdmin, handle(async (req) => {
  const r = await login.deleteRole(req.params.name);
  await audit(req, 'ROLE_DELETED', { role: r.deleted });
  return r;
}));

router.get('/companies', handle(async (req) => { localOnly(req); return (await companies.list()).companies.map((c) => ({ number: c.number, name: c.name, active: c.active })); }));
router.post('/open', handle(async (req) => { localOnly(req); return companies.switchTo(String((req.body || {}).number || ''), req.user || null); }));

module.exports = router;
