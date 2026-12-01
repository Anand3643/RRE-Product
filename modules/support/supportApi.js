/**
 * RRE Tally — Support Centre API for signed-in staff (and a self-registered customer in their own company). Mounted at /api/support.
 * Customer-portal accounts use the same service through /api/portal/support (modules/portal/portalApi.js): portal topics only, their own tickets.
 *   POST /ask                      a question -> an answer from the knowledge base (role- and module-aware; context = the screen)
 *   GET  /suggest  GET /faqs  GET /faqs/:id
 *   POST /feedback                 Helpful / Not helpful
 *   GET/POST /tickets  GET /tickets/:id  POST /tickets/:id/reply  POST /tickets/:id/status  GET /tickets/:id/attachment
 *   /admin/...                     FAQs (add / edit / publish / remove / restore, search, any category), the feedback report and the
 *                                  unanswered questions (review: answered by an FAQ / dismissed): administrators only
 * A ticket that is not yours answers 404 (it does not exist for you).
 */
const express = require('express');
const router = express.Router();
const support = require('../../core/support');
const { requireAuth } = require('../../core/auth');

const any = requireAuth(), admin = requireAuth('canManageUsers');
const handle = (fn) => async (req, res) => {
  try { res.json({ success: true, data: await fn(req) }); }
  catch (err) { if (!err.status) console.error('[Support] ' + err.message); res.status(err.status || 500).json({ success: false, error: err.status ? err.message : 'Something went wrong. Please try again.' }); }
};
const id = (req) => { const n = /^\d{1,12}$/.test(req.params.id) ? parseInt(req.params.id, 10) : 0; if (n < 1) throw Object.assign(new Error('Not found.'), { status: 404 }); return n; };
const slug = (req) => { const s = String(req.params.slug || ''); if (!/^[a-z0-9-]{3,60}$/.test(s)) throw Object.assign(new Error('Not found.'), { status: 404 }); return s; };

router.post('/ask', any, handle((req) => support.ask(req.body || {}, req.user)));
router.get('/suggest', any, handle((req) => support.suggest({ view: req.query.view }, req.user)));
router.get('/faqs', any, handle((req) => support.faqs(req.query || {}, req.user)));
router.get('/faqs/:id', any, handle((req) => support.articleById(req.params.id, req.user)));
router.post('/feedback', any, handle((req) => support.feedback(req.body, req.user)));

router.get('/tickets', any, handle((req) => support.listTickets(req.query || {}, req.user)));
router.post('/tickets', any, handle((req) => support.createTicket(req.body, req.user)));
router.get('/tickets/:id', any, handle((req) => support.getTicket(id(req), req.user)));
router.post('/tickets/:id/reply', any, handle((req) => support.replyTicket(id(req), req.body, req.user)));
router.post('/tickets/:id/status', any, handle((req) => support.setTicketStatus(id(req), req.body, req.user)));
router.get('/tickets/:id/attachment', any, async (req, res) => {
  try {
    const a = await support.ticketAttachment(id(req), req.user);
    res.setHeader('Content-Type', a.mime || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(a.name || 'attachment')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(a.data);
  } catch (err) { res.status(err.status || 500).json({ success: false, error: err.message }); }
});

router.get('/admin/faqs', admin, handle((req) => support.faqAdminList(req.query || {})));
router.get('/admin/faqs/:slug', admin, handle((req) => support.faqGet(slug(req))));
router.post('/admin/faqs', admin, handle((req) => support.faqSave(null, req.body, req.user)));
router.put('/admin/faqs/:slug', admin, handle((req) => support.faqSave(slug(req), req.body, req.user)));
router.post('/admin/faqs/:slug/status', admin, handle((req) => support.faqSetStatus(slug(req), req.body && req.body.status, req.user)));
router.delete('/admin/faqs/:slug', admin, handle((req) => support.faqRemove(slug(req), req.user)));
router.post('/admin/faqs/:slug/restore', admin, handle((req) => support.faqRestore(slug(req), req.user)));
router.get('/admin/feedback', admin, handle(() => support.feedbackReport()));
router.get('/admin/unanswered', admin, handle((req) => support.unansweredList(req.query || {})));
router.post('/admin/unanswered/resolve', admin, handle((req) => support.unansweredResolve(req.body, req.user)));

module.exports = router;
