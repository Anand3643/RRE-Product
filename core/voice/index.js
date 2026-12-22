/**
 * RRE Tally — multilingual voice assistant: the service that joins understanding (nlu.js), permissions, the existing assistant
 * and replies. Voice opens screens and reads answers. A voucher or ledger said by voice is PREPARED (every line shown) and saved only
 * when the person confirms it (txn.js: one-time token, the one posting engine, the same permission checks); nothing is ever guessed.
 */
const { run, get, all, getRolePermissions } = require('../db');
const txn = require('./txn');
const { logActivity } = require('../auth');
const { interpret } = require('./nlu');
const { registry } = require('./lexicon');
const { phrase, pickLanguage, targetName, supportedReplyLanguages } = require('./responses');
const assistant = require('../assistant');

const bad = (m, s = 400) => { const e = new Error(m); e.status = s; return e; };
const FINANCIAL = new Set(['Balance Sheet', 'Profit & Loss A/c', 'Trial Balance']);

// ------------------------------------------------------------------ preferences
async function getPrefs(user) {
  const r = await get('SELECT * FROM voice_prefs WHERE username = ?', [user.username]);
  return {
    speak_replies: r ? !!r.speak_replies : true,
    reply_language: r ? r.reply_language : 'auto',
    confirm_all: r ? !!r.confirm_all : false,
    browser_consent: !!(r && r.browser_consent_at),
    cloud_consent: !!(r && r.cloud_consent_at),
    speak_language: (r && r.speak_language) || '',
    speech_rate: r && Number(r.speech_rate) > 0 ? Number(r.speech_rate) : 1,
    noise_suppression: r && r.noise_suppression != null ? !!r.noise_suppression : true,
    keep_history: !!(r && r.keep_history)
  };
}

async function setPrefs(user, b = {}) {
  const cur = await getPrefs(user);
  const next = { ...cur };
  if (b.speak_replies !== undefined) next.speak_replies = !!b.speak_replies;
  if (b.confirm_all !== undefined) next.confirm_all = !!b.confirm_all;
  if (b.reply_language !== undefined) {
    if (b.reply_language !== 'auto' && !supportedReplyLanguages().includes(b.reply_language)) throw bad(`Replies are available in: auto, ${supportedReplyLanguages().join(', ')}.`);
    next.reply_language = b.reply_language;
  }
  if (b.speak_language !== undefined) {
    const v = String(b.speak_language || '');
    if (v && !registry.languages[v]) throw bad('Choose one of the listed languages, or automatic detection.');
    next.speak_language = v;
  }
  if (b.speech_rate !== undefined) {
    const v = Number(b.speech_rate);
    if (!(v >= 0.5 && v <= 2)) throw bad('Speech speed must be between 0.5 and 2.');
    next.speech_rate = Math.round(v * 100) / 100;
  }
  if (b.noise_suppression !== undefined) next.noise_suppression = !!b.noise_suppression;
  if (b.keep_history !== undefined) next.keep_history = !!b.keep_history;
  if (b.browser_consent !== undefined) next.browser_consent = !!b.browser_consent;
  if (b.cloud_consent !== undefined) next.cloud_consent = !!b.cloud_consent;
  await run(`INSERT INTO voice_prefs (username, speak_replies, reply_language, confirm_all, browser_consent_at, cloud_consent_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
             ON CONFLICT(username) DO UPDATE SET speak_replies = excluded.speak_replies, reply_language = excluded.reply_language, confirm_all = excluded.confirm_all,
               browser_consent_at = CASE WHEN excluded.browser_consent_at IS NULL THEN NULL ELSE COALESCE(voice_prefs.browser_consent_at, excluded.browser_consent_at) END,
               cloud_consent_at = CASE WHEN excluded.cloud_consent_at IS NULL THEN NULL ELSE COALESCE(voice_prefs.cloud_consent_at, excluded.cloud_consent_at) END,
               updated_at = CURRENT_TIMESTAMP`,
    [user.username, next.speak_replies ? 1 : 0, next.reply_language, next.confirm_all ? 1 : 0, next.browser_consent ? new Date().toISOString() : null, next.cloud_consent ? new Date().toISOString() : null]);
  await run('UPDATE voice_prefs SET speak_language = ?, speech_rate = ?, noise_suppression = ?, keep_history = ? WHERE username = ?',
    [next.speak_language, next.speech_rate, next.noise_suppression ? 1 : 0, next.keep_history ? 1 : 0, user.username]);
  if (cur.keep_history && !next.keep_history) await clearHistory(user); // switching history off also forgets what was kept
  if (next.browser_consent !== cur.browser_consent) await logActivity({ user, action: next.browser_consent ? 'VOICE_CONSENT_BROWSER_GIVEN' : 'VOICE_CONSENT_BROWSER_WITHDRAWN', entity: 'voice', entityId: user.username });
  if (next.cloud_consent !== cur.cloud_consent) await logActivity({ user, action: next.cloud_consent ? 'VOICE_CONSENT_CLOUD_GIVEN' : 'VOICE_CONSENT_CLOUD_WITHDRAWN', entity: 'voice', entityId: user.username });
  return getPrefs(user);
}

// ------------------------------------------------------------------ command history (opt-in, per person, 30 days, last 50)
// The activity log never holds the words that were said. Only a person who switched history on keeps their own recent commands,
// so they can repeat one; nobody else can read them, and switching it off deletes them.
const HISTORY_DAYS = 30, HISTORY_MAX = 50;
async function remember(user, prefs, text, out) {
  if (!prefs.keep_history || !text) return;
  try {
    await run('INSERT INTO voice_history (username, text, status, intent, language) VALUES (?, ?, ?, ?, ?)',
      [user.username, String(text).slice(0, 400), out.status, (out.interpretation && out.interpretation.intent && out.interpretation.intent.kind) || null, (out.language && out.language.detected) || null]);
    const cutoff = new Date(Date.now() - HISTORY_DAYS * 864e5).toISOString().replace('T', ' ').slice(0, 19);
    await run(`DELETE FROM voice_history WHERE username = ? AND (created_at < ? OR id NOT IN (SELECT id FROM voice_history WHERE username = ? ORDER BY id DESC LIMIT ${HISTORY_MAX}))`, [user.username, cutoff, user.username]);
  } catch (e) { /* history is a convenience: it never stops a command */ }
}
async function history(user) {
  const prefs = await getPrefs(user);
  if (!prefs.keep_history) return { enabled: false, items: [], retention_days: HISTORY_DAYS, max: HISTORY_MAX };
  const items = await all('SELECT id, text, status, intent, language, created_at FROM voice_history WHERE username = ? ORDER BY id DESC LIMIT ?', [user.username, HISTORY_MAX]);
  return { enabled: true, items, retention_days: HISTORY_DAYS, max: HISTORY_MAX };
}
async function clearHistory(user) { await run('DELETE FROM voice_history WHERE username = ?', [user.username]); return { cleared: true }; }

// ------------------------------------------------------------------ modules an administrator gave an employee
// The same module keys and limits as the screens (identity.MODULES / routeGuard): voice is never a way round them.
const MODULE_LABEL = { accounting: 'Accounting & vouchers', reports: 'Reports & financial statements', inventory: 'Inventory', banking: 'Banking & GST', quotations: 'Quotations & documents' };
function moduleFor(intent) {
  const k = intent.kind, t = intent.title || '';
  if (k === 'create_voucher' || k === 'create_ledger' || k === 'find_party') return 'accounting';
  if (k === 'history') return 'reports';
  if (k === 'query') return ['stock', 'low_stock'].includes(intent.topic) || (intent.topic === 'lib' && /^i_/.test(intent.lib || '')) ? 'inventory' : 'reports';
  if (k === 'navigate') {
    if (/^Create .*(Voucher|Note)|Chart of Accounts|Create Ledger|Create Account Group/.test(t)) return 'accounting';
    if (/Stock|Inventory/.test(t)) return 'inventory';
    if (/GST|Bank/.test(t)) return 'banking';
    if (/Quotation/.test(t)) return 'quotations';
    if (t === 'Calculator') return null;
    return 'reports';
  }
  return null;
}
const limitedTo = (user) => (Array.isArray(user.modules) && !['Owner', 'Administrator'].includes(user.role) ? user.modules : null);

/** Example commands for THIS person: only what their role and modules allow (shown in the panel, and in capabilities). */
function commandsFor(user) {
  const perms = getRolePermissions(user.role);
  const mods = limitedTo(user);
  const can = (m) => !mods || mods.includes(m);
  const out = [];
  const add = (group, list) => { if (list.length) out.push({ group, examples: list }); };
  add('Open a screen', [can('reports') && 'Open Day Book', can('reports') && perms.canViewFinancials && 'Open Balance Sheet', can('reports') && perms.canViewFinancials && 'Show profit and loss', can('inventory') && 'Open stock summary', can('quotations') && 'Open quotations', can('reports') && 'Show outstanding bills', 'Open calculator'].filter(Boolean));
  add('Ask', [can('reports') && "What are today's sales?", can('reports') && perms.canViewFinancials && 'What is my profit this month?', can('reports') && 'Which customers have pending payments?', can('inventory') && 'How much stock is available?', can('reports') && 'What is my GST liability this month?', can('reports') && 'Which expenses increased?'].filter(Boolean));
  const types = perms.canCreateVouchers && can('accounting') ? perms.allowedVoucherTypes || [] : [];
  const ex = { Sales: 'Create a sales invoice for <customer> for 15,000 plus 18% GST', Purchase: 'Record purchase from <supplier> 20,000 plus 18% GST', Receipt: 'Received 5,000 from <customer> in cash', Payment: 'Paid 3,000 to <supplier> by bank', Contra: 'Contra from cash to <bank> 10,000', Journal: 'Journal debit <ledger> credit <ledger> 2,000', 'Credit Note': 'Sales return from <customer> 2,000 against invoice <number>', 'Debit Note': 'Purchase return to <supplier> 1,000' };
  add('Prepare an entry (saved only after you confirm)', [...types.map((t) => ex[t]).filter(Boolean), ...(types.length ? ['Create customer ledger <name>'] : [])]);
  if (can('accounting')) add('Find', ['Find customer <name>', 'Search supplier <name>']);
  return out;
}

// ------------------------------------------------------------------ helpers
const cleanContext = (c) => {
  if (!c || typeof c !== 'object') return null;
  const out = {};
  if (typeof c.language === 'string' && registry.languages[c.language]) out.language = c.language;
  if (c.lastQuery && typeof c.lastQuery === 'object' && ['sales', 'profit', 'expenses'].includes(c.lastQuery.topic)) out.lastQuery = { topic: c.lastQuery.topic, concept: String(c.lastQuery.concept || '').slice(0, 20) };
  return out;
};

/** the first amount in an answer ("₹1,23,456.00"), read out in any language exactly as the books show it; never re-computed */
const headlineFigure = (md) => { const m = /(?:₹|Rs\.?)\s?-?[\d,]+(?:\.\d+)?/.exec(plainFirstLine(md)); return m ? m[0] + '. ' : ''; };
const FIND_STOP = new Set(['find', 'search', 'look', 'lookup', 'show', 'customer', 'customers', 'supplier', 'suppliers', 'vendor', 'vendors', 'party', 'parties', 'for', 'the', 'named', 'called', 'with', 'name']);
const plainFirstLine = (md) => String(md || '').replace(/\*\*/g, '').replace(/^[•\-]\s*/gm, '').split(/\n/).map((s) => s.trim()).filter(Boolean)[0] || '';

/** Understand a command without doing anything. Used to show "what I heard / what I understood" before running it. */
function understand(text, context) {
  const n = interpret(text, cleanContext(context));
  return n;
}

/**
 * Run a command for a signed-in user. `confirmed` is the person's explicit go-ahead for a sensitive step; the text is understood
 * again here, so a changed or tampered interpretation cannot be smuggled in.
 */
async function handle(text, context, user, { confirmed = false, confirmToken = null, allowDuplicate = false, overrides = null, asrConfidence = null } = {}) {
  // saving a prepared transaction: the token decides what is saved (the text cannot be changed on the way)
  if (confirmToken) {
    if (limitedTo(user) && !limitedTo(user).includes('accounting')) throw bad('Your account does not include Accounting & vouchers. Ask your administrator.', 403);
    const prefs0 = await getPrefs(user);
    const lang0 = pickLanguage(cleanContext(context) && cleanContext(context).language, prefs0.reply_language).code;
    const r = await txn.confirm(confirmToken, user, { allowDuplicate });
    const what = r.voucher ? `${r.voucher.voucher_type} ${r.voucher.voucher_no}` : `ledger ${r.ledger.name}`;
    return { status: 'saved', reply: phrase(lang0, 'saved', { voucher: what }), speak: prefs0.speak_replies, action: { type: 'saved', voucher: r.voucher || null, ledger: r.ledger || null, preview: r.preview }, context: cleanContext(context) || {} };
  }
  const n = interpret(text, cleanContext(context));
  const prefs = await getPrefs(user);
  const detected = n.primary && n.primary.code;
  const rl = pickLanguage(detected, prefs.reply_language);
  const lang = rl.code;
  const perms = getRolePermissions(user.role);
  const intent = n.intent;
  const out = {
    status: 'not_understood', recognised: n.text,
    language: { detected: detected || null, detected_name: n.primary ? n.primary.name : null, mixed: n.mixed, reply: lang, fell_back_from: rl.fellBackFrom, all: n.languages },
    interpretation: { intent, concepts: n.concepts, period: n.period, amounts: n.amounts, confidence: n.confidence, corrections: n.corrections || [] },
    reply: '', speak: prefs.speak_replies, action: null,
    context: { ...(cleanContext(context) || {}), language: detected || (cleanContext(context) || {}).language }
  };
  const say = (k, v) => phrase(lang, k, v);
  const withFallback = (s) => (rl.fellBackFrom && registry.languages[rl.fellBackFrom] ? `${s} ${phrase('en', 'fallback', { language: registry.languages[rl.fellBackFrom].name })}` : s);

  // "how do I …", "why is … not …": a help question, answered by the Support Centre (the same answers as the Help button)
  const helpQ = n.supported && require('../support/engine').isHelpQuestion(text) && !['create_voucher', 'query', 'history', 'find_party'].includes(intent.kind);
  if (helpQ) {
    const a = await require('../support').ask({ text, context: { view: (cleanContext(context) || {}).view } }, user);
    if (['answer', 'restricted', 'refused'].includes(a.status)) {
      out.status = 'help'; out.reply = a.status === 'answer' ? `${a.article.title} ${a.answer}` : a.answer; out.action = { type: 'help', help: a };
      return out;
    }
  }
  if (!n.supported) {
    out.status = 'unsupported_language'; out.language.reply = 'en';
    out.reply = phrase('en', 'unsupported', { script: (n.unsupported_scripts[0] || 'that').replace(/^./, (c) => c.toUpperCase()) });
  } else if (intent.kind === 'unknown') {
    out.status = 'not_understood'; out.reply = withFallback(say('notUnderstood'));
  } else if (intent.kind === 'clarify') {
    out.status = 'clarify'; out.reply = withFallback(say(intent.question === 'return_type' ? 'clarifyReturn' : 'clarify'));
  } else if (intent.kind === 'create_voucher' && !perms.canCreateVouchers) {
    out.status = 'denied'; out.reply = withFallback(say('denied'));
  } else if (intent.kind === 'create_voucher' && !(perms.allowedVoucherTypes || []).includes(intent.voucherType)) {
    out.status = 'denied'; out.reply = withFallback(say('denied'));
  } else if (intent.kind === 'navigate' && FINANCIAL.has(intent.title) && !perms.canViewFinancials) {
    out.status = 'denied'; out.reply = withFallback(say('denied'));
  } else if (limitedTo(user) && moduleFor(intent) && !limitedTo(user).includes(moduleFor(intent))) {
    out.status = 'denied'; out.denied_module = moduleFor(intent);
    out.reply = withFallback(say('deniedModule', { module: MODULE_LABEL[moduleFor(intent)] || moduleFor(intent) }));
  } else if (intent.kind === 'find_party') {
    // "find customer ABC": this company's customers / suppliers whose name matches; balances only for a role that may see figures
    const groups = intent.group ? [intent.group] : ['Sundry Debtors', 'Sundry Creditors'];
    const L = await all(`SELECT l.id, l.name, l.opening_balance, l.opening_balance_type, g.name AS group_name FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE g.name IN (${groups.map(() => '?').join(',')})`, groups);
    let m = txn.matchLedgers(n.text, L, 0.6);
    if (!m.length) {
      const words = n.text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !FIND_STOP.has(w));
      m = L.filter((l) => words.some((w) => l.name.toLowerCase().includes(w)));
    }
    m = m.slice(0, 8);
    const items = [];
    for (const x of m) {
      const row = { id: x.id, name: x.name, group: x.group_name };
      if (perms.canViewFinancials) {
        const b = await get('SELECT COALESCE(SUM(debit_amount - credit_amount), 0) AS b FROM ledger_entries WHERE ledger_id = ?', [x.id]);
        row.balance = Math.round(((Number(b.b) || 0) + (x.opening_balance_type === 'Cr' ? -1 : 1) * (Number(x.opening_balance) || 0)) * 100) / 100;
      }
      items.push(row);
    }
    out.status = items.length ? 'ok' : 'needs_details';
    out.action = { type: 'parties', items };
    out.reply = withFallback(items.length ? say('found', { count: items.length }) : say('notFound'));
  } else if ((intent.kind === 'create_voucher' || intent.kind === 'create_ledger') && asrConfidence != null && asrConfidence < 0.6) {
    // a transaction from speech the recogniser itself was unsure of: never prepared from it; the person checks the words first
    out.status = 'low_confidence'; out.reply = withFallback(say('lowConfidence')); out.asr_confidence = asrConfidence;
  } else if (intent.kind === 'create_voucher' || intent.kind === 'create_ledger') {
    // prepared (nothing saved): every line shown; saved only when the person confirms the token
    const r = intent.kind === 'create_ledger' ? await txn.prepareLedger(n.text, intent.group, user) : await txn.prepare(n.text, n, user, overrides || {});
    out.status = r.status;
    if (r.status === 'prepared') { out.reply = withFallback(say('prepared')); out.action = { type: 'prepared', token: r.token, preview: r.preview, warnings: r.warnings, expires_in_s: r.expires_in_s }; }
    else if (r.status === 'needs_details') { out.reply = withFallback(say('needDetails')) + ' ' + r.questions[0].question; out.action = { type: 'questions', questions: r.questions, heard: r.heard || null, warnings: r.warnings || [] }; }
    else if (r.status === 'exists') { out.reply = r.message; }
    else { out.status = 'denied'; out.reply = withFallback(say('denied')); }
  } else if (intent.kind === 'unavailable') {
    out.status = 'unavailable'; out.reply = withFallback(say('notAvailable')) + (intent.topic === 'vat_reports' ? ' This company records GST, not VAT: say "open GST returns".' : '');
  } else if (intent.kind === 'history') {
    // a party's account: the ledger named in the command (never a guess between several)
    const L = await all('SELECT l.id, l.name, g.name AS group_name FROM ledgers l JOIN account_groups g ON g.id = l.group_id');
    const pool = L.filter((l) => ['Sundry Debtors', 'Sundry Creditors'].includes(l.group_name));
    let m = txn.matchLedgers(n.text, pool); if (!m.length) m = txn.matchLedgers(n.text, L, 0.9);
    const pick = overrides && overrides.party_id ? L.find((l) => l.id === Number(overrides.party_id)) : (m.length === 1 || (m.length > 1 && m[0].score - m[1].score >= 0.15) ? m[0] : null);
    if (pick) { out.status = 'ok'; out.action = { type: 'ledger', id: pick.id, name: pick.name }; out.reply = withFallback(say('history', { name: pick.name })); }
    else if (m.length > 1) { out.status = 'needs_details'; out.reply = withFallback(say('needDetails')) + ' Which one?'; out.action = { type: 'questions', questions: [{ field: 'party', question: 'Which one?', options: m.slice(0, 5).map((x) => ({ label: `${x.name} (${x.group_name})`, set: { party_id: x.id } })) }] }; }
    else { out.status = 'needs_details'; out.reply = withFallback(say('needDetails')) + ' Whose history? Say the customer or supplier name.'; }
  } else if ((intent.sensitive || prefs.confirm_all) && !confirmed) {
    out.status = 'needs_confirmation'; out.reply = withFallback(say('confirm'));
  } else if (intent.kind === 'navigate' || intent.kind === 'create_voucher') {
    out.status = 'ok'; out.action = { type: 'navigate', title: intent.title };
    out.reply = withFallback(intent.title === 'Calculator' && /\b(gst|vat|tax)\b/i.test(n.text) ? say('calculator') : say('opening', { target: targetName(intent, lang) }));
    if (intent.amount) out.action.amount_heard = intent.amount;
  } else if (intent.kind === 'query') {
    // "pending payments" / "who owes" means everyone who has not paid; only "overdue" means past the due date
    const topic = intent.topic === 'overdue' && !/overdue|late|past due|defaulter/i.test(n.text) ? 'receivables' : intent.topic;
    const answers = require('./answers');
    const r = topic === 'lib' ? await require('./library').answer(intent.lib, n.text, { perms, hint: n.period && n.period.phrase })
      : answers.TOPICS.has(topic) ? await answers.answer(topic, n.normalized, { perms }) : await assistant.ask(intent.query, { perms });
    if (!r) { out.status = 'not_understood'; out.reply = withFallback(say('notUnderstood')); }
    else {
      out.status = 'ok'; out.action = { type: 'answer', topic: intent.topic, question_english: intent.query, answer: r.answer, table: r.table || null, restricted: !!r.restricted };
      out.reply = withFallback(say('answer') + ' ' + (lang === 'en' ? plainFirstLine(r.answer).slice(0, 700) : headlineFigure(r.answer) + say('screen')));
      if (['sales', 'profit', 'expenses'].includes(intent.topic)) out.context.lastQuery = { topic: intent.topic, concept: intent.concept };
    }
  }
  await remember(user, prefs, text, out);
  await logActivity({ user, action: 'VOICE_COMMAND', entity: 'voice', entityId: user.username, details: { status: out.status, intent: intent.kind, target: intent.title || intent.topic || null, language: detected || null, reply_language: lang, chars: n.text.length } });
  return out;
}

module.exports = { handle, understand, getPrefs, setPrefs, history, clearHistory, remember, commandsFor, cleanContext, MODULE_LABEL };
