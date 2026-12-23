/**
 * RRE Tally — companies API. Mounted at /api/companies.
 * Listing: any logged-in user. Creating or switching a company: Owner (company-alteration permission) only.
 * Nothing here deletes a company.
 */
const express = require('express');
const router = express.Router();
const companies = require('../../core/companies');
const { requireAuth } = require('../../core/auth');

const handle = (fn) => async (req, res) => {
  try { res.json({ success: true, data: await fn(req) }); }
  catch (err) { res.status(err.status || 500).json({ success: false, error: err.message }); }
};

router.get('/', requireAuth(), handle(() => companies.list()));
router.post('/', requireAuth('canAlterCompany'), handle(async (req) => {
  const reg = require('../../core/platformRegistry');
  const managed = await reg.enabled(); // a platform admin exists: a new company is a REQUEST that waits for approval
  if (managed) { // refuse a second open request for the same name before any company is built
    const dup = (await reg.listRequests()).find((r) => ['PENDING_APPROVAL', 'MORE_INFO'].includes(r.status) && r.name.toLowerCase() === String((req.body || {}).name || '').trim().toLowerCase());
    if (dup) { const e = new Error(`A request for "${dup.name}" (${dup.request_no}) is already waiting.`); e.status = 409; throw e; }
  }
  const made = await companies.create(req.body || {}, req.user);
  if (!managed) return made;
  const source = /Electron/i.test(req.get('User-Agent') || '') ? 'desktop' : 'website';
  const r = await reg.recordRequest({ number: made.number, name: made.name, user: req.user, body: req.body || {}, source });
  require('../../core/liveEvents').publish(made.number, 'company-status');
  return { ...made, ...r, message: 'The company was created and is waiting for approval by the RRE administrator.' };
}));
router.post('/switch', requireAuth('canAlterCompany'), handle((req) => companies.switchTo(String(req.body?.number || ''), req.user)));

router.put('/:number/features', requireAuth('canAlterCompany'), handle((req) => companies.setFeatures(String(req.params.number), req.body?.features)));

module.exports = router;
