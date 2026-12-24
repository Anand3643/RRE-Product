// ========================================================
// Print customisation API
//   GET /api/print-design        the company default, each document's own design, and the company's name / address
//   PUT /api/print-design        { scope: 'global' | <document type>, settings }  (settings: null removes a document's own design)
// ========================================================
const express = require('express');
const pd = require('../../core/printDesign');
const { requireAuth } = require('../../core/auth');

const router = express.Router();
const handle = (fn) => async (req, res) => {
  try { res.json({ success: true, data: await fn(req) }); }
  catch (err) { if (!err.status) console.error('[Print design]', err.stack || err.message); res.status(err.status || 500).json({ success: false, error: err.message }); }
};
router.get('/', handle(() => pd.state()));
router.put('/', requireAuth('canAlterCompany'), handle((req) => pd.save(req.body)));
// The page exactly as the designer shows it (design already applied) as a PDF; 501 when this computer cannot make PDFs (the browser then prints)
router.post('/pdf', async (req, res) => {
  try {
    const { htmlToPdf, isPdfAvailable } = require('../../core/pdfEngine');
    if (!isPdfAvailable()) return res.status(501).json({ success: false, error: 'PDF export is not available here.' });
    const html = String((req.body && req.body.html) || '');
    if (!html || html.length > 9000000) return res.status(400).json({ success: false, error: 'There is nothing to make a PDF from.' });
    const buf = await htmlToPdf(html);
    res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', 'attachment; filename="document.pdf"'); res.send(buf);
  } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});
module.exports = router;
