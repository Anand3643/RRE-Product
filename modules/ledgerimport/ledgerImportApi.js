/**
 * RRE Tally — /api/ledger-import: bulk ledger creation from Excel / CSV (see core/ledgerImport.js).
 * Reading and checking save nothing; only commit does, in one transaction. Creating ledgers needs the same role as creating one by hand;
 * filling in the details of an existing ledger additionally needs the role that may alter ledgers.
 */
const express = require('express');
const router = express.Router();
const { requireAuth } = require('../../core/auth');
const { getRolePermissions } = require('../../core/db');
const imp = require('../../core/ledgerImport');

const read = requireAuth();
const write = requireAuth('canCreateVouchers');
const handle = (fn) => async (req, res) => {
  try { res.json({ success: true, data: await fn(req) }); }
  catch (err) { res.status(err.status || 500).json({ success: false, error: err.message }); }
};
const xlsx = (res, name, buf) => {
  res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });
  res.send(buf);
};

router.get('/template', read, async (req, res) => {
  try { xlsx(res, 'RRE-Ledger-Import-Template.xlsx', await imp.templateBuffer()); }
  catch (err) { res.status(500).json({ success: false, error: err.message }); }
});
router.get('/gstin-sheet', read, async (req, res) => {
  try { xlsx(res, 'RRE-Parties-Without-GSTIN.xlsx', await imp.gstinSheetBuffer()); }
  catch (err) { res.status(500).json({ success: false, error: err.message }); }
});
router.post('/parse', write, handle((req) => {
  const b64 = String((req.body && req.body.content_base64) || '');
  if (!b64) { const e = new Error('No file was received.'); e.status = 400; throw e; }
  return imp.parse(Buffer.from(b64, 'base64'), req.body.filename);
}));
router.post('/validate', write, handle((req) => imp.validate(req.body && req.body.rows)));
router.post('/commit', write, handle((req) => {
  const u = req.user || {};
  const canUpdate = !!(getRolePermissions(u.role || 'Owner') || {}).canEditVouchers;
  return imp.commit(req.body && req.body.rows, u, req.ip, { canUpdate });
}));
router.post('/report', read, (req, res) => {
  try { xlsx(res, 'RRE-Ledger-Import-Report.xlsx', imp.reportBuffer(req.body && req.body.report)); }
  catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

module.exports = router;
