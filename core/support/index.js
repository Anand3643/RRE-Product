/**
 * RRE Tally — Support Centre service: answers (engine.js), the administrators' FAQs, support tickets and feedback.
 *
 * Everything is stored in the company's own database (SQLite file per company; PostgreSQL rows isolated per company), so a ticket,
 * an FAQ or a piece of feedback is never seen by another company. Inside a company:
 *   - anyone signed in may ask, read the FAQs, create a ticket, and see / reply to THEIR OWN tickets
 *   - administrators (permission canManageUsers) see and manage every ticket, the FAQs and the feedback
 *   - a customer (portal) sees only portal topics and only their own tickets; internal notes of support staff are never shown to them
 * What is stored about a conversation is a summary with secrets removed (passwords, tokens, OTPs, card / bank account / Aadhaar / PAN numbers).
 */
const { get, all, run, getRolePermissions, getCompanyNumber } = require('../db');
const engine = require('./engine');
const { CATEGORIES, MODULES, ARTICLES } = require('./knowledge');

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const STATUSES = ['Open', 'In Progress', 'Waiting for User', 'Resolved', 'Closed'];
const PRIORITIES = ['Low', 'Normal', 'High', 'Urgent'];
const WHO = ['all', 'staff', 'admin', 'customer'];
const MAX_ATTACHMENT = 3 * 1024 * 1024;
const ATTACH_TYPES = /^(image\/(png|jpe?g|gif|webp)|application\/pdf|text\/plain)$/;
const company = () => String(getCompanyNumber() || '');
const isManager = (user, portal) => !portal && !!(getRolePermissions((user && user.role) || 'Viewer') || {}).canManageUsers;
const who = (user, portal) => ({ username: String((user && user.username) || 'unknown'), role: portal ? 'Customer' : String((user && user.role) || ''), id: user && (user.userId || user.id) ? String(user.userId || user.id) : null });

// ---------------------------------------------------------------- secrets never stored
function redact(text) {
  return String(text == null ? '' : text)
    .replace(/\b(password|passwd|pwd|pass|passcode|pin|otp|secret|token|api[_ -]?key|authorization)\b(\s*(is|=|:|-)?\s*)\S+/gi, '$1$2[removed]')
    .replace(/\bBearer\s+[\w.~+/-]+=*/gi, 'Bearer [removed]')
    .replace(/\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]+/g, '[token removed]')                // a JWT
    .replace(/\b[A-Za-z0-9+/_-]{32,}={0,2}\b/g, '[removed]')                            // long keys / hashes
    .replace(/\b(?:\d[ -]?){13,19}\b/g, '[number removed]')                             // card numbers
    .replace(/\b\d{4}\s?\d{4}\s?\d{4}\b/g, '[number removed]')                          // Aadhaar
    .replace(/\b\d{9,18}\b/g, '[number removed]')                                       // bank account numbers
    .replace(/\b[A-Z]{4}0[A-Z0-9]{6}\b/g, '[IFSC removed]')
    .replace(/\b[A-Z]{3}[ABCFGHLJPT][A-Z]\d{4}[A-Z]\b/g, '[PAN removed]');
}
const clip = (s, n) => String(s == null ? '' : s).slice(0, n);

// ---------------------------------------------------------------- answers
const PREBUILT = 'rre:prebuilt';
let seeding = null;
async function ensureFaqs() {
  const co = company();
  if (engine.loaded(co)) return;
  if (!seeding) seeding = seedPrebuilt().finally(() => { seeding = null; });
  await seeding;
  const rows = await all('SELECT * FROM support_faqs').catch(() => []);
  engine.setFaqs(rows.map(faqRow), co);
}
/** the prebuilt FAQ (faqSeed.js, merged into knowledge.js) into this company's support_faqs: only the ones it does not have yet */
async function seedPrebuilt() {
  let have;
  try { have = new Set((await all('SELECT slug FROM support_faqs')).map((r) => r.slug)); } catch (e) { return; } // the table is not there yet (before the migration)
  for (const a of ARTICLES.filter((x) => x.prebuilt && !have.has(x.id))) {
    try {
      await run('INSERT INTO support_faqs (slug, category, question, alt, answer, steps, module, who, related, status, removed, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)',
        [a.id, a.category, a.q, (a.alt || []).join('|'), a.a, JSON.stringify(a.steps || []), a.module, a.who || 'all', JSON.stringify(a.related || []), 'published', PREBUILT]);
    } catch (e) { /* another request installed it at the same moment */ }
  }
}
const parseJson = (s, d) => { try { const v = JSON.parse(s); return v == null ? d : v; } catch (e) { return d; } };
const faqRow = (r) => ({ ...r, alt: String(r.alt || '').split('|').map((x) => x.trim()).filter(Boolean), steps: parseJson(r.steps, []), related: parseJson(r.related, []), removed: !!Number(r.removed) });

async function ask({ text, context, history }, user, portal = false) {
  await ensureFaqs();
  const ctx = context && typeof context === 'object' ? { view: clip(context.view, 60) } : {};
  const hist = Array.isArray(history) ? history.slice(-6).map((h) => ({ article_id: h && h.article_id ? clip(h.article_id, 60) : null })) : [];
  try {
    const r = engine.ask(clip(text, 1000), { user, mode: portal ? 'portal' : 'staff', context: ctx, history: hist, company: company() });
    if (['no_match', 'clarify'].includes(r.status)) await recordUnanswered(text, r.status, user, portal);
    return r;
  } catch (e) {
    await recordUnanswered(text, 'assistant unavailable', user, portal);
    // the assistant is unavailable: the FAQs still answer, and a ticket can always be created
    return { status: 'fallback', answer: 'The support assistant is not available right now. Here are the most asked questions; you can also create a support ticket and a person will help.', steps: [],
      suggestions: engine.suggestions(user, portal ? 'portal' : 'staff', ctx, company()), offer_ticket: true, error: e.message };
  }
}
async function faqs(query, user, portal = false) { await ensureFaqs(); return engine.faqList(user, portal ? 'portal' : 'staff', { q: clip(query.q, 200), category: clip(query.category, 60) }, company()); }
async function articleById(id, user, portal = false) { await ensureFaqs(); const a = engine.article(clip(id, 60), user, portal ? 'portal' : 'staff', company()); if (!a) throw bad('Not found.', 404); return a; }
async function suggest(context, user, portal = false) { await ensureFaqs(); return engine.suggestions(user, portal ? 'portal' : 'staff', context && typeof context === 'object' ? { view: clip(context.view, 60) } : {}, company()); }

// ---------------------------------------------------------------- questions without a reliable answer
const normQ = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
async function recordUnanswered(text, outcome, user, portal) {
  const q = clip(redact(String(text || '').trim()), 500); if (q.length < 3) return;
  const u = who(user, portal);
  try { await run('INSERT INTO support_unanswered (question, normalized, username, user_role, portal, outcome) VALUES (?, ?, ?, ?, ?, ?)', [q, normQ(q), u.username, u.role, portal ? 1 : 0, outcome]); } catch (e) { /* best effort: never stops an answer */ }
}
/** the questions to review, grouped by their wording: how often, by whom (roles), last asked */
async function unansweredList(query = {}) {
  const status = ['open', 'answered', 'dismissed'].includes(query.status) ? query.status : 'open';
  const rows = await all('SELECT id, question, normalized, user_role, portal, outcome, status, faq_slug, created_at FROM support_unanswered WHERE status = ? ORDER BY id DESC LIMIT 2000', [status]);
  const groups = new Map();
  for (const r of rows) {
    const g = groups.get(r.normalized) || { normalized: r.normalized, question: r.question, count: 0, roles: new Set(), outcomes: new Set(), last: r.created_at, ids: [], faq_slug: r.faq_slug };
    g.count++; g.roles.add(r.portal ? 'Customer' : r.user_role || '?'); g.outcomes.add(r.outcome || ''); g.ids.push(r.id); if (r.created_at > g.last) g.last = r.created_at;
    groups.set(r.normalized, g);
  }
  return { status, items: [...groups.values()].sort((a, b) => b.count - a.count || String(b.last).localeCompare(String(a.last))).slice(0, 200).map((g) => ({ ...g, roles: [...g.roles], outcomes: [...g.outcomes].filter(Boolean), ids: g.ids.slice(0, 500) })) };
}
async function unansweredResolve(body, user) {
  const b = body || {};
  const status = ['answered', 'dismissed', 'open'].includes(b.status) ? b.status : null; if (!status) throw bad('Choose answered, dismissed or open.');
  const text = normQ(b.normalized || ''); if (!text) throw bad('Which question?');
  const slug = b.faq_slug ? clip(String(b.faq_slug), 60) : null;
  const r = await run('UPDATE support_unanswered SET status = ?, faq_slug = ?, updated_at = CURRENT_TIMESTAMP WHERE normalized = ?', [status, slug, text]);
  await log(user, 'SUPPORT_UNANSWERED_' + status.toUpperCase(), text.slice(0, 60), { faq: slug });
  return { updated: r.changes || 0 };
}

// ---------------------------------------------------------------- FAQs (administrators)
async function faqAdminList(query = {}) {
  await ensureFaqs();
  const rows = (await all('SELECT * FROM support_faqs ORDER BY updated_at DESC, id DESC')).map(faqRow);
  const own = new Map(rows.map((r) => [r.slug, r]));
  const sourceOf = (r) => (r.created_by === PREBUILT ? (r.updated_by ? 'prebuilt (edited)' : 'prebuilt') : ARTICLES.some((a) => a.id === r.slug) ? 'built-in (edited)' : 'added');
  const fromDb = rows.map((r) => ({ slug: r.slug, source: sourceOf(r), category: r.category, question: r.question, answer: r.answer, alt: r.alt, status: r.removed ? 'removed' : r.status, updated: r.updated_at, id: r.id }));
  const builtIn = ARTICLES.filter((a) => !own.has(a.id)).map((a) => ({ slug: a.id, source: 'built-in', category: a.category, question: a.q, answer: a.a, alt: a.alt || [], status: 'published', updated: a.updated, id: null }));
  let items = fromDb.concat(builtIn);
  const qq = normQ(query.q || '');
  if (qq) items = items.filter((f) => normQ(`${f.question} ${f.answer} ${(f.alt || []).join(' ')} ${f.category}`).includes(qq));
  if (query.category) items = items.filter((f) => f.category === query.category);
  if (query.status) items = items.filter((f) => f.status === query.status);
  const cats = [...new Set(CATEGORIES.concat(rows.map((r) => r.category).filter(Boolean)))];
  const open = Number(((await get("SELECT COUNT(DISTINCT normalized) AS n FROM support_unanswered WHERE status = 'open'").catch(() => null)) || {}).n) || 0;
  return { categories: cats, modules: Object.entries(MODULES).map(([k, m]) => ({ id: k, label: m.label })), who: WHO, items: items.map(({ alt, ...x }) => ({ ...x, phrasings: (alt || []).length })), total: fromDb.length + builtIn.length, unanswered_open: open };
}
async function faqGet(slug) {
  const r = await get('SELECT * FROM support_faqs WHERE slug = ?', [slug]);
  if (r) return faqRow(r);
  const a = ARTICLES.find((x) => x.id === slug); if (!a) throw bad('Not found.', 404);
  return { slug: a.id, category: a.category, question: a.q, alt: a.alt || [], answer: a.a, steps: a.steps || [], module: a.module, who: a.who, related: a.related || [], status: 'built-in', removed: false };
}
function cleanFaq(b) {
  const question = clip(String(b.question || '').trim(), 300), answer = clip(String(b.answer || '').trim(), 4000);
  if (question.length < 5) throw bad('Write the question (at least 5 characters).');
  if (answer.length < 5) throw bad('Write the answer.');
  const category = String(b.category || '').replace(/\s+/g, ' ').trim().slice(0, 60); if (category.length < 2) throw bad('Choose a category (or type a new one).');
  const module = b.module && MODULES[b.module] ? b.module : 'getting_started';
  const w = WHO.includes(b.who) ? b.who : 'all';
  const steps = (Array.isArray(b.steps) ? b.steps : String(b.steps || '').split(/\r?\n/)).map((x) => clip(String(x).replace(/^\s*\d+[.)]\s*/, '').trim(), 500)).filter(Boolean).slice(0, 20);
  const alt = (Array.isArray(b.alt) ? b.alt : String(b.alt || '').split(/\r?\n|\|/)).map((x) => clip(String(x).trim(), 200)).filter(Boolean).slice(0, 30);
  const related = (Array.isArray(b.related) ? b.related : String(b.related || '').split(/[,\s]+/)).map((x) => clip(String(x).trim(), 60)).filter(Boolean).slice(0, 10);
  const status = b.status === 'published' ? 'published' : 'draft';
  return { question, answer, category, module, who: w, steps, alt, related, status };
}
const slugOf = (q) => 'faq-' + String(q).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) + '-' + Date.now().toString(36).slice(-4);
async function faqSave(slug, body, user) {
  const f = cleanFaq(body || {});
  const s = slug || slugOf(f.question);
  if (!/^[a-z0-9-]{3,60}$/.test(s)) throw bad('Invalid FAQ id.');
  const ex = await get('SELECT id FROM support_faqs WHERE slug = ?', [s]);
  const vals = [f.category, f.question, f.alt.join('|'), f.answer, JSON.stringify(f.steps), f.module, f.who, JSON.stringify(f.related), f.status, who(user).username];
  if (ex) await run('UPDATE support_faqs SET category = ?, question = ?, alt = ?, answer = ?, steps = ?, module = ?, who = ?, related = ?, status = ?, removed = 0, updated_by = ?, updated_at = CURRENT_TIMESTAMP WHERE slug = ?', [...vals, s]);
  else await run('INSERT INTO support_faqs (category, question, alt, answer, steps, module, who, related, status, updated_by, created_by, slug) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [...vals, who(user).username, s]);
  await reloadFaqs(); await log(user, 'SUPPORT_FAQ_SAVE', s, { status: f.status });
  return faqGet(s);
}
async function faqSetStatus(slug, status, user) {
  if (!['published', 'draft'].includes(status)) throw bad('Status must be published or draft.');
  const ex = await get('SELECT id FROM support_faqs WHERE slug = ?', [slug]);
  if (!ex) { const a = ARTICLES.find((x) => x.id === slug); if (!a) throw bad('Not found.', 404); return faqSave(slug, { question: a.q, answer: a.a, category: a.category, module: a.module, who: a.who, steps: a.steps, alt: a.alt, related: a.related, status }, user); }
  await run('UPDATE support_faqs SET status = ?, removed = 0, updated_by = ?, updated_at = CURRENT_TIMESTAMP WHERE slug = ?', [status, who(user).username, slug]);
  await reloadFaqs(); await log(user, 'SUPPORT_FAQ_' + status.toUpperCase(), slug, {});
  return faqGet(slug);
}
async function faqRemove(slug, user) {
  const builtIn = ARTICLES.some((x) => x.id === slug);
  const ex = await get('SELECT id FROM support_faqs WHERE slug = ?', [slug]);
  if (!ex && !builtIn) throw bad('Not found.', 404);
  if (builtIn) { // a built-in answer is hidden (and can be restored), not deleted
    if (ex) await run('UPDATE support_faqs SET removed = 1, updated_by = ?, updated_at = CURRENT_TIMESTAMP WHERE slug = ?', [who(user).username, slug]);
    else { const a = ARTICLES.find((x) => x.id === slug); await run("INSERT INTO support_faqs (slug, category, question, answer, status, removed, created_by, updated_by) VALUES (?, ?, ?, ?, 'draft', 1, ?, ?)", [slug, a.category, a.q, a.a, who(user).username, who(user).username]); }
  } else await run('DELETE FROM support_faqs WHERE slug = ?', [slug]);
  await reloadFaqs(); await log(user, 'SUPPORT_FAQ_REMOVE', slug, {});
  return { removed: slug };
}
async function faqRestore(slug, user) {
  const r = await get('SELECT created_by FROM support_faqs WHERE slug = ? AND removed = 1', [slug]);
  if (r && r.created_by === PREBUILT) await run('UPDATE support_faqs SET removed = 0, updated_by = ?, updated_at = CURRENT_TIMESTAMP WHERE slug = ?', [who(user).username, slug]);
  else await run('DELETE FROM support_faqs WHERE slug = ? AND removed = 1', [slug]);
  await reloadFaqs(); await log(user, 'SUPPORT_FAQ_RESTORE', slug, {}); return faqGet(slug);
}
async function reloadFaqs() { engine.setFaqs((await all('SELECT * FROM support_faqs')).map(faqRow), company()); }

// ---------------------------------------------------------------- tickets
function summarise(conversation) {
  if (!Array.isArray(conversation)) return '';
  return conversation.slice(-12).map((m) => `${m && m.role === 'user' ? 'User' : 'Assistant'}: ${redact(clip(m && m.text, 400)).replace(/\s+/g, ' ')}`).join('\n').slice(0, 6000);
}
async function createTicket(body, user, portal = false) {
  const b = body || {};
  const title = clip(String(b.title || '').trim(), 150); if (title.length < 4) throw bad('Write a short title for the problem.');
  const description = clip(redact(String(b.description || '').trim()), 5000);
  const module = b.module && MODULES[b.module] ? b.module : (portal ? 'portal' : null);
  let att = null;
  if (b.attachment && b.attachment.data) {
    const mime = String(b.attachment.mime || '').toLowerCase(); if (!ATTACH_TYPES.test(mime)) throw bad('Attach a screenshot (PNG / JPG), a PDF or a text file.');
    const buf = Buffer.from(String(b.attachment.data).replace(/^data:[^,]*,/, ''), 'base64');
    if (!buf.length) throw bad('The attachment is empty.'); if (buf.length > MAX_ATTACHMENT) throw bad('The attachment is larger than 3 MB.');
    att = { name: clip(String(b.attachment.name || 'attachment').replace(/[\\/\x00-\x1f]/g, '_'), 120), mime, buf };
  }
  const u = who(user, portal);
  const r = await run(`INSERT INTO support_tickets (title, description, username, user_role, user_id, portal, module, error_message, conversation, status, priority, attachment_name, attachment_mime, attachment)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Open', ?, ?, ?, ?)`,
  [redact(title), description, u.username, u.role, u.id, portal ? 1 : 0, module, clip(redact(b.error_message || ''), 1000) || null, summarise(b.conversation) || null,
    PRIORITIES.includes(b.priority) ? b.priority : 'Normal', att ? att.name : null, att ? att.mime : null, att ? att.buf : null]);
  await log(user, 'SUPPORT_TICKET_CREATE', String(r.lastID), { module, portal: !!portal });
  return getTicket(r.lastID, user, portal);
}
const ticketCols = 'id, title, description, username, user_role, portal, module, error_message, conversation, status, priority, assigned_to, attachment_name, attachment_mime, created_at, updated_at, resolved_at';
async function mayOpen(t, user, portal) {
  if (!t) return false;
  if (isManager(user, portal)) return true;
  return t.username === who(user, portal).username && !!Number(t.portal) === !!portal;
}
async function getTicket(id, user, portal = false) {
  const t = await get(`SELECT ${ticketCols} FROM support_tickets WHERE id = ?`, [id]);
  if (!(await mayOpen(t, user, portal))) throw bad('Not found.', 404); // never "forbidden": another person's ticket does not exist for you
  const manager = isManager(user, portal);
  const msgs = await all(`SELECT id, author, author_role, body, internal, created_at FROM support_ticket_messages WHERE ticket_id = ? ${manager ? '' : 'AND internal = 0'} ORDER BY id`, [id]);
  return { ...t, portal: !!Number(t.portal), module_label: t.module && MODULES[t.module] ? MODULES[t.module].label : null, messages: msgs.map((m) => ({ ...m, internal: !!Number(m.internal) })), can_manage: manager, statuses: STATUSES };
}
async function listTickets(query, user, portal = false) {
  const manager = isManager(user, portal) && query.scope !== 'mine';
  const where = [], args = [];
  if (!manager) { where.push('username = ?', 'portal = ?'); args.push(who(user, portal).username, portal ? 1 : 0); }
  if (query.status && STATUSES.includes(query.status)) { where.push('status = ?'); args.push(query.status); }
  const rows = await all(`SELECT id, title, username, user_role, portal, module, status, priority, assigned_to, created_at, updated_at FROM support_tickets ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY CASE status WHEN 'Open' THEN 0 WHEN 'In Progress' THEN 1 WHEN 'Waiting for User' THEN 2 ELSE 3 END, id DESC LIMIT 200`, args);
  const counts = manager ? await all('SELECT status, COUNT(*) AS n FROM support_tickets GROUP BY status') : [];
  return { items: rows.map((r) => ({ ...r, portal: !!Number(r.portal) })), counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])), manager, statuses: STATUSES };
}
async function replyTicket(id, body, user, portal = false) {
  const t = await get(`SELECT ${ticketCols} FROM support_tickets WHERE id = ?`, [id]);
  if (!(await mayOpen(t, user, portal))) throw bad('Not found.', 404);
  const text = clip(redact(String((body && body.body) || '').trim()), 5000); if (!text) throw bad('Write a message.');
  const manager = isManager(user, portal);
  const internal = manager && body && body.internal === true ? 1 : 0;
  const u = who(user, portal);
  await run('INSERT INTO support_ticket_messages (ticket_id, author, author_role, body, internal) VALUES (?, ?, ?, ?, ?)', [id, u.username, u.role, text, internal]);
  // the person answered support's question: back to support; support answered: waiting for the person (unless they set it otherwise)
  let status = t.status;
  if (!manager && ['Waiting for User', 'Resolved'].includes(t.status)) status = 'Open';
  if (manager && !internal && body && STATUSES.includes(body.status)) status = body.status;
  else if (manager && !internal && t.status === 'Open') status = 'In Progress';
  await run(`UPDATE support_tickets SET status = ?, updated_at = CURRENT_TIMESTAMP${status === 'Resolved' ? ', resolved_at = CURRENT_TIMESTAMP' : ''} WHERE id = ?`, [status, id]);
  return getTicket(id, user, portal);
}
async function setTicketStatus(id, b, user, portal = false) {
  const t = await get(`SELECT ${ticketCols} FROM support_tickets WHERE id = ?`, [id]);
  if (!(await mayOpen(t, user, portal))) throw bad('Not found.', 404);
  const status = b && b.status;
  if (!STATUSES.includes(status)) throw bad('Unknown status.');
  const manager = isManager(user, portal);
  // the person who raised it may only close it (or reopen it); everything else is support's decision
  if (!manager && !(status === 'Closed' || (status === 'Open' && ['Resolved', 'Closed', 'Waiting for User'].includes(t.status)))) throw bad('Only support staff can set that status.', 403);
  const sets = ['status = ?', 'updated_at = CURRENT_TIMESTAMP'], args = [status];
  if (status === 'Resolved') sets.push('resolved_at = CURRENT_TIMESTAMP');
  if (manager && b.priority && PRIORITIES.includes(b.priority)) { sets.push('priority = ?'); args.push(b.priority); }
  if (manager && b.assigned_to !== undefined) { sets.push('assigned_to = ?'); args.push(clip(b.assigned_to, 60) || null); }
  await run(`UPDATE support_tickets SET ${sets.join(', ')} WHERE id = ?`, [...args, id]);
  await log(user, 'SUPPORT_TICKET_STATUS', String(id), { from: t.status, to: status });
  return getTicket(id, user, portal);
}
async function ticketAttachment(id, user, portal = false) {
  const t = await get('SELECT id, username, portal, attachment_name, attachment_mime, attachment FROM support_tickets WHERE id = ?', [id]);
  if (!(await mayOpen(t, user, portal)) || !t.attachment) throw bad('Not found.', 404);
  return { name: t.attachment_name, mime: t.attachment_mime, data: Buffer.isBuffer(t.attachment) ? t.attachment : Buffer.from(t.attachment) };
}

// ---------------------------------------------------------------- feedback
async function feedback(body, user, portal = false) {
  const b = body || {};
  if (typeof b.helpful !== 'boolean') throw bad('Say whether the answer helped.');
  const u = who(user, portal);
  await run('INSERT INTO support_feedback (username, user_role, question, article_id, helpful, comment) VALUES (?, ?, ?, ?, ?, ?)',
    [u.username, u.role, clip(redact(b.question || ''), 500) || null, clip(b.article_id, 60) || null, b.helpful ? 1 : 0, clip(redact(b.comment || ''), 1000) || null]);
  return { recorded: true, next: b.helpful ? null : 'Tell me more about what you need, try other words, or create a support ticket and a person will help.' };
}
async function feedbackReport() {
  await ensureFaqs();
  const rows = await all('SELECT article_id, SUM(helpful) AS yes, SUM(1 - helpful) AS no FROM support_feedback GROUP BY article_id ORDER BY SUM(1 - helpful) DESC, SUM(helpful) DESC LIMIT 100');
  const list = engine.articles(company());
  const recent = await all('SELECT article_id, question, comment, created_at FROM support_feedback WHERE helpful = 0 ORDER BY id DESC LIMIT 30');
  const name = (id) => (list.find((a) => a.id === id) || {}).q || (id ? id : '(no answer found)');
  return { articles: rows.map((r) => ({ article_id: r.article_id, question: name(r.article_id), helpful: Number(r.yes) || 0, not_helpful: Number(r.no) || 0 })), recent_not_helpful: recent.map((r) => ({ ...r, article: name(r.article_id) })) };
}

async function log(user, action, entityId, details) {
  try { await require('../auth').logActivity({ user, action, entity: 'support', entityId, details }); } catch (e) { /* the audit log is best effort here */ }
}

module.exports = { ask, faqs, articleById, suggest, unansweredList, unansweredResolve, seedPrebuilt, faqAdminList, faqGet, faqSave, faqSetStatus, faqRemove, faqRestore, createTicket, getTicket, listTickets, replyTicket, setTicketStatus, ticketAttachment, feedback, feedbackReport, redact, isManager, STATUSES };
