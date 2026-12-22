/**
 * RRE Tally — multilingual voice API. Mounted at /api/voice. Every route needs a signed-in user.
 *   GET  /capabilities         what is understood, what can be recognised, providers, the user's own settings
 *   GET/POST /prefs            speak replies, reply language, confirm-before-run, consent for sending audio
 *   POST /interpret            understand text only (nothing runs)
 *   POST /execute              understand and run (read-only answers, open screens; sensitive steps need confirmed:true)
 *   POST /transcribe           audio -> text via the Owner-configured online service; needs the user's consent; audio is never stored
 */
const express = require('express');
const router = express.Router();
const voice = require('../../core/voice');
const stt = require('../../core/voice/stt');
const asr = require('../../core/voice/asr');
const { registry } = require('../../core/voice/lexicon');
const { supportedReplyLanguages } = require('../../core/voice/responses');
const { requireAuth } = require('../../core/auth');
const { logActivity } = require('../../core/auth');

const any = requireAuth();
const handle = (fn) => async (req, res) => {
  try { res.json({ success: true, data: await fn(req) }); }
  catch (err) { res.status(err.status || 500).json({ success: false, error: err.message }); }
};

router.get('/capabilities', any, handle(async (req) => ({
  understands: stt.languageList(),
  reply_languages: supportedReplyLanguages(),
  providers: stt.describeProviders({ local: asr.status() }),
  speech_models: asr.status(),
  prefs: await voice.getPrefs(req.user),
  mode: 'staff',
  user: { username: req.user.username, role: req.user.role, modules: Array.isArray(req.user.modules) ? req.user.modules : null },
  commands: voice.commandsFor(req.user),
  library: await require('../../core/voice/library').suggestions({ canViewFinancials: require('../../core/db').getRolePermissions(req.user.role).canViewFinancials, modules: Array.isArray(req.user.modules) && !['Owner', 'Administrator'].includes(req.user.role) ? req.user.modules : null }),
  notes: [
    'The assistant understands the languages listed under "understands". Recognising speech from audio depends on the speech provider you use; it can recognise only what that provider supports.',
    'Replies are fixed sentences in each language plus figures shown on screen. Detailed answers are not machine-translated.',
    'Voice saves an entry only after it has shown you every line and you press Confirm. It never guesses an amount, a party or a tax rate: it asks.'
  ]
})));

// On-device speech model: anyone signed in can see its status; only the Owner can install one (it downloads once).
router.get('/model', any, handle(async () => asr.status()));
router.post('/model/warm', any, handle(() => asr.warm()));
router.post('/model/install', requireAuth('canAlterCompany'), handle(async (req) => {
  const r = await asr.install(String((req.body && req.body.model) || 'small'));
  await logActivity({ user: req.user, action: 'VOICE_MODEL_INSTALL', entity: 'voice', entityId: r.model, details: { model: r.model } });
  return r;
}));

router.get('/prefs', any, handle((req) => voice.getPrefs(req.user)));
router.post('/prefs', any, handle((req) => voice.setPrefs(req.user, req.body || {})));

router.get('/history', any, handle((req) => voice.history(req.user)));
router.delete('/history', any, handle((req) => voice.clearHistory(req.user)));

router.post('/interpret', any, handle(async (req) => voice.understand(req.body && req.body.text, req.body && req.body.context)));
router.post('/execute', any, handle((req) => {
  const b = req.body || {};
  const ov = b.overrides && typeof b.overrides === 'object' ? b.overrides : null;
  const overrides = ov ? Object.fromEntries(Object.entries(ov).filter(([k, v]) => ['party_id', 'money_ledger_id', 'debit_id', 'credit_id', 'amount', 'tax_kind', 'new_party'].includes(k) && (typeof v === 'number' || (typeof v === 'string' && v.length <= 120)))) : null;
  const conf = Number(b.asr_confidence);
  return voice.handle(b.text, b.context, req.user, { confirmed: b.confirmed === true, confirmToken: typeof b.confirm_token === 'string' ? b.confirm_token : null, allowDuplicate: b.allow_duplicate === true, overrides, asrConfidence: Number.isFinite(conf) ? conf : null });
}));

/**
 * Audio -> text for the signed-in person. Shared by staff (/api/voice/transcribe) and the customer portal
 * (/api/portal/voice/transcribe). `withNames`: ledger names may be sent as hints only for staff (a customer's recording never
 * carries other customers' names to the speech service).
 */
const rawAudio = express.raw({ type: () => true, limit: stt.MAX_AUDIO_BYTES + 1024 });
const transcribeHandler = ({ withNames = true } = {}) => async (req, res) => {
  try {
    // On-device recognition: audio stays on this computer, so no consent step is needed. Used whenever a model is installed
    // (or when asked for explicitly with ?provider=local); otherwise the Owner-configured online service, which needs consent.
    // which recogniser: the one asked for; otherwise the online service when it is configured and this person consented (it is the
    // accurate one for Indian languages and Arabic), else the on-device model. A failure is REPORTED, never silently retried elsewhere.
    const asked = String(req.query.provider || 'auto');
    const cloudReady = (() => { const c = stt.cloudConfig(); return !!(c && !c.error); })();
    const prefs0 = await voice.getPrefs(req.user);
    const provider = asked !== 'auto' ? asked : cloudReady && prefs0.cloud_consent ? 'cloud' : asr.status().active ? 'local' : cloudReady ? 'cloud' : 'none';
    if (provider === 'none') { const c = stt.cloudConfig(); return res.status(409).json({ success: false, error: c && c.error ? c.error : 'No speech recognition is set up on this server. Type the command, or ask the Owner to set up OpenAI (OPENAI_API_KEY) or the on-device model.' }); }
    if (provider === 'local') {
      const audio = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const r = await asr.transcribe(audio, String(req.headers['content-type'] || ''), { hint: req.query.language ? String(req.query.language) : null });
      await logActivity({ user: req.user, action: 'VOICE_TRANSCRIBE', entity: 'voice', entityId: req.user.username, details: { provider: 'local', model: r.model, bytes: audio.length, seconds: r.seconds, language: r.language || null } });
      return res.json({ success: true, data: { ...r, provider: 'local', understood_language: !!(r.language && registry.languages[r.language]) } });
    }
    const prefs = await voice.getPrefs(req.user);
    if (!prefs.cloud_consent) return res.status(403).json({ success: false, error: 'Sending audio to an online transcription service needs your consent first. Nothing was sent.' });
    const audio = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    // ledger / party names help the recogniser with names, but they are business data: sent only if the Owner allowed it
    const names = withNames && process.env.RRE_STT_SEND_NAMES === '1' ? (await require('../../core/db').all("SELECT l.name FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE g.name IN ('Sundry Debtors', 'Sundry Creditors') ORDER BY l.name LIMIT 60")).map((x) => x.name) : [];
    const r = await stt.transcribeCloud(audio, String(req.headers['content-type'] || ''), { language: req.query.language ? String(req.query.language) : null, names });
    await logActivity({ user: req.user, action: 'VOICE_TRANSCRIBE', entity: 'voice', entityId: req.user.username, details: { provider: 'cloud', host: stt.cloudConfig()?.host, bytes: audio.length, language: r.language || r.language_reported || null } });
    res.json({ success: true, data: { text: r.text, language: r.language, language_reported: r.language_reported, confidence: r.confidence, provider: 'cloud', model: r.model, languages_known: Object.keys(registry.languages).length } });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.type === 'entity.too.large' ? 'That recording is too long. Please keep it under about a minute.' : err.message });
  }
};
router.post('/transcribe', any, rawAudio, transcribeHandler());

module.exports = router;
module.exports.transcribeHandler = transcribeHandler;
module.exports.rawAudio = rawAudio;
