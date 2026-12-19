/** RRE Tally — currencies, exchange rates and the country list. Mounted at /api/currency. Changes need company-alteration permission. */
const router = require('express').Router();
const currency = require('../../core/currency');
const countries = require('../../core/countries');
const { requireAuth } = require('../../core/auth');

const handle = (fn) => async (req, res) => {
  try { res.json({ success: true, data: await fn(req) }); }
  catch (err) { res.status(err.status || 500).json({ success: false, error: err.message }); }
};
router.get('/countries', requireAuth(), handle(() => countries.list()));
router.get('/settings', requireAuth(), handle(() => currency.settings()));
router.put('/settings', requireAuth('canAlterCompany'), handle((req) => currency.setEnabled((req.body || {}).enabled === true)));
router.put('/base', requireAuth('canAlterCompany'), handle((req) => currency.setBase((req.body || {}).code)));
router.put('/country', requireAuth('canAlterCompany'), handle((req) => currency.setCountry((req.body || {}).country_code)));
router.post('/currencies', requireAuth('canAlterCompany'), handle((req) => currency.addCurrency((req.body || {}).code)));
router.get('/rates/:code', requireAuth(), handle((req) => currency.history(req.params.code)));
router.post('/rates', requireAuth('canAlterCompany'), handle((req) => currency.addRate(req.body || {}, req.user)));
router.post('/convert', requireAuth(), handle((req) => currency.convert(req.body || {})));
module.exports = router;
