// ========================================================
// Voucher printing API (presentation only: never changes a voucher)
//   GET  /api/print/voucher/:id            printable HTML (?template=&pageSize=&orientation=&narration=0)
//   POST /api/print/voucher/:id/preview    the same with unsaved template settings / addresses in the body
//   POST /api/print/voucher/:id/pdf        PDF (desktop app); the HTML otherwise
//   GET/PUT /api/print/voucher/:id/details Bill To / Ship To text of one invoice
//   GET/POST/PUT/DELETE /api/print/templates…  saved invoice templates of this company
//   GET/PUT /api/print/company-extra       country, phone, e-mail, website
// ========================================================
const express = require('express');
const vp = require('../../core/voucherPrint');
const { htmlToPdf, isPdfAvailable } = require('../../core/pdfEngine');
const { requireAuth } = require('../../core/auth');

const router = express.Router();
const canWrite = requireAuth('canCreateVouchers');

const handle = (fn) => async (req, res) => {
  try { const out = await fn(req, res); if (out !== undefined) res.json({ success: true, data: out }); }
  catch (err) {
    if (!err.status) console.error('[Voucher print]', req.method, req.originalUrl, err.stack || err.message);
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
};
const html = (res, text) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.send(text); };
const bodyOptions = (b = {}) => ({ template: b.template, config: b.config, details: b.details, pageSize: b.pageSize, orientation: b.orientation, narration: b.narration });

router.get('/voucher/:id', handle(async (req, res) => {
  const { template, pageSize, orientation, narration } = req.query;
  html(res, (await vp.renderVoucher(req.params.id, { template, pageSize, orientation, narration })).html);
}));
router.post('/voucher/:id/preview', handle(async (req, res) => { html(res, (await vp.renderVoucher(req.params.id, bodyOptions(req.body))).html); }));
router.post('/voucher/:id/pdf', handle(async (req, res) => {
  const doc = await vp.renderVoucher(req.params.id, bodyOptions(req.body));
  if (!isPdfAvailable()) return html(res, doc.html);
  const buf = await htmlToPdf(doc.html, { landscape: doc.landscape });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${doc.filename.replace(/[^A-Za-z0-9._-]+/g, '_')}.pdf"`);
  res.send(buf);
}));
router.get('/voucher/:id/details', handle((req) => vp.voucherDetails(req.params.id)));
router.put('/voucher/:id/details', canWrite, handle((req) => vp.saveVoucherDetails(req.params.id, req.body)));

router.get('/templates', handle(() => vp.listTemplates()));
router.post('/templates', canWrite, handle((req) => vp.createTemplate(req.body)));
router.put('/templates/:tid', canWrite, handle((req) => vp.updateTemplate(req.params.tid, req.body)));
router.delete('/templates/:tid', canWrite, handle((req) => vp.deleteTemplate(req.params.tid)));
router.post('/templates/:tid/default', canWrite, handle((req) => vp.setDefault(req.params.tid)));
router.post('/templates/:tid/restore', canWrite, handle((req) => vp.restoreTemplate(req.params.tid)));

router.get('/company-extra', handle(() => vp.companyExtra()));
router.put('/company-extra', requireAuth('canAlterCompany'), handle((req) => vp.saveCompanyExtra(req.body)));

module.exports = router;
