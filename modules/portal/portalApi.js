/**
 * RRE Tally — customer portal API, mounted at /api/portal. Every route runs portalOnly first: only an active "Customer" login that is
 * tied to an active customer account gets in, and every query is scoped to THAT customer (read from the database, never the request).
 */
const express = require('express');
const router = express.Router();
const portal = require('../../core/portal');

const handle = (fn) => async (req, res) => {
  try { res.json({ success: true, data: await fn(req) }); }
  catch (err) { if (!err.status) console.error('[Portal] ' + err.message); res.status(err.status || 500).json({ success: false, error: err.status ? err.message : 'Something went wrong. Please try again.' }); }
};
const id = (req) => { const n = /^\d{1,12}$/.test(req.params.id) ? parseInt(req.params.id, 10) : 0; if (n < 1) { const e = new Error('Not found.'); e.status = 404; throw e; } return n; };

router.use((req, res, next) => require('../../core/db').withCompany(null, next)); // the owner's customers: always the active company
router.use(portal.portalOnly);
router.get('/me', handle((req) => portal.me(req.portal)));
const extra = require('../../core/portalExtra');
router.get('/dashboard', handle((req) => extra.dashboard(req.portal)));
router.get('/packages', handle((req) => extra.packages(req.portal)));
router.get('/history', handle((req) => extra.history(req.portal, req.query)));
router.get('/summary', handle((req) => portal.summary(req.portal)));
router.get('/catalogue', handle((req) => portal.catalogue(req.query)));
router.get('/orders', handle((req) => portal.listOrders(req.portal, req.query)));
router.post('/orders', handle((req) => portal.placeOrder(req.portal, req.body)));
router.get('/orders/:id', handle((req) => portal.getOrder(req.portal, id(req))));
router.post('/orders/:id/cancel', handle((req) => portal.cancelOrder(req.portal, id(req), req.body && req.body.reason)));
router.get('/invoices', handle((req) => portal.listInvoices(req.portal, req.query)));
router.get('/invoices/:id', handle((req) => portal.getInvoice(req.portal, id(req))));

// ---- the voice assistant for customers: the same assistant, limited to THIS customer's own account (core/voice/portalVoice.js)
const voice = require('../../core/voice');
const portalVoice = require('../../core/voice/portalVoice');
const stt = require('../../core/voice/stt');
const asr = require('../../core/voice/asr');
const { supportedReplyLanguages } = require('../../core/voice/responses');
const voiceApi = require('../voice/voiceApi');
router.get('/voice/capabilities', handle(async (req) => ({
  understands: stt.languageList(), reply_languages: supportedReplyLanguages(),
  providers: stt.describeProviders({ local: asr.status() }), speech_models: asr.status(),
  prefs: await voice.getPrefs(req.user), mode: 'portal',
  user: { username: req.user.username, role: 'Customer', customer: req.portal.party.name },
  commands: portalVoice.commandsFor(),
  notes: ['You can ask about your own orders, packages, invoices, quotations, payments and products. The assistant cannot see other customers or the company\'s accounts.']
})));
router.get('/voice/prefs', handle((req) => voice.getPrefs(req.user)));
router.post('/voice/prefs', handle((req) => voice.setPrefs(req.user, req.body || {})));
router.get('/voice/history', handle((req) => voice.history(req.user)));
router.delete('/voice/history', handle((req) => voice.clearHistory(req.user)));
router.post('/voice/execute', handle((req) => {
  const b = req.body || {}; const conf = Number(b.asr_confidence);
  return portalVoice.handle(b.text, b.context, req.portal, req.user, { asrConfidence: Number.isFinite(conf) ? conf : null });
}));
router.post('/voice/transcribe', voiceApi.rawAudio, voiceApi.transcribeHandler({ withNames: false }));

// ---- help for customers: the same Support Centre, portal topics only, and only THIS customer's own tickets
const support = require('../../core/support');
const me = (req) => ({ username: req.portal.username, userId: req.portal.userId, role: 'Customer' });
router.post('/support/ask', handle((req) => support.ask(req.body || {}, me(req), true)));
router.get('/support/suggest', handle((req) => support.suggest({ view: req.query.view }, me(req), true)));
router.get('/support/faqs', handle((req) => support.faqs(req.query || {}, me(req), true)));
router.get('/support/faqs/:aid', handle((req) => support.articleById(req.params.aid, me(req), true)));
router.post('/support/feedback', handle((req) => support.feedback(req.body, me(req), true)));
router.get('/support/tickets', handle((req) => support.listTickets(req.query || {}, me(req), true)));
router.post('/support/tickets', handle((req) => support.createTicket(req.body, me(req), true)));
router.get('/support/tickets/:id', handle((req) => support.getTicket(id(req), me(req), true)));
router.post('/support/tickets/:id/reply', handle((req) => support.replyTicket(id(req), req.body, me(req), true)));
router.post('/support/tickets/:id/status', handle((req) => support.setTicketStatus(id(req), req.body, me(req), true)));

module.exports = router;
