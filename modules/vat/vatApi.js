/** RRE Tally — UAE VAT. Mounted at /api/vat. */
const router = require('express').Router();
const vat = require('../../core/tax/vatService');
const print = require('../../core/tax/vatPrint');
const { requireAuth } = require('../../core/auth');
const { getRolePermissions } = require('../../core/db');

const handle = (fn) => async (req, res) => {
  try { res.json({ success: true, data: await fn(req) }); }
  catch (err) { res.status(err.status || (err.name === 'VoucherConflictError' ? 409 : 500)).json({ success: false, error: err.message }); }
};
router.get('/settings', requireAuth(), handle(() => vat.settings()));
router.put('/settings', requireAuth('canAlterCompany'), handle((req) => vat.setTrn((req.body || {}).trn)));
router.get('/rates', requireAuth(), handle(() => vat.rateHistory()));
router.post('/rates', requireAuth('canAlterCompany'), handle((req) => vat.addRate(req.body || {})));
router.post('/preview', requireAuth('canCreateVouchers'), handle((req) => vat.preview(req.body)));
router.post('/invoices', requireAuth('canCreateVouchers'), handle((req) => {
  const type = (req.body || {}).voucher_type;
  if (req.user && !(getRolePermissions(req.user.role).allowedVoucherTypes || []).includes(type)) throw Object.assign(new Error(`Your role may not post ${type} vouchers.`), { status: 403 });
  return vat.post(req.body || {}, req.user);
}));
router.get('/invoices', requireAuth(), handle(() => vat.list()));
router.get('/invoices/:id', requireAuth(), handle((req) => vat.load(Number(req.params.id))));
router.get('/invoices/:id/print', requireAuth(), handle(async (req) => ({ html: await print.html(await vat.load(Number(req.params.id))) })));
router.get('/report', requireAuth('canViewFinancials'), handle((req) => vat.report(String(req.query.from || ''), String(req.query.to || ''))));
module.exports = router;
