/**
 * RRE Tally — the voice assistant for a CUSTOMER signed in to the customer portal.
 *
 * Same understanding (nlu.js), languages, replies and settings as the staff assistant, but it can only answer from the portal's own
 * functions (core/portal.js, core/portalExtra.js), which are scoped to the customer account tied to this login IN THE DATABASE.
 * Nothing in the command can name another customer: every query below uses portal.partyId and nothing else. It never prepares or
 * saves an accounting entry and never opens a staff screen; such requests get a polite "not available in your customer account".
 */
const { get, all } = require('../db');
const { logActivity } = require('../auth');
const portal = require('../portal');
const extra = require('../portalExtra');
const { interpret } = require('./nlu');
const { registry } = require('./lexicon');
const { phrase, pickLanguage } = require('./responses');
const { matchLedgers } = require('./txn');
const voice = require('./index');

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const inr = (n) => '₹' + r2(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const STOP = new Set(['the', 'and', 'for', 'with', 'what', 'whats', 'how', 'much', 'many', 'is', 'are', 'my', 'me', 'show', 'open', 'tell', 'give', 'available', 'availability', 'stock', 'price', 'prices', 'rate', 'cost', 'product', 'products', 'item', 'items', 'in', 'of', 'do', 'you', 'have', 'there', 'any', 'left', 'can', 'buy', 'order', 'a', 'an']);

// screens of the customer portal (public/inv/portal.js TABS); voice only ever opens these
const ROUTES = { home: 'Dashboard', catalogue: 'Browse Products', orders: 'My Orders', packages: 'Track Packages', history: 'Purchase History', invoices: 'My Invoices', profile: 'My Profile' };
// anything about the company's own books is staff-only
const STAFF_ONLY = ['BALANCE_SHEET', 'TRIAL_BALANCE', 'DAYBOOK', 'LEDGER', 'PROFIT', 'LOSS', 'EXPENSE', 'GST', 'VAT', 'BANK', 'GROUP', 'JOURNAL', 'CONTRA', 'STOCK_ITEM', 'WAREHOUSE', 'CALCULATOR', 'SUPPLIER', 'RETURN'];

/** What this customer owes: the balance of THEIR account (opening + entries). Positive = due from them. */
async function balanceOf(partyId) {
  const l = await get('SELECT opening_balance, opening_balance_type FROM ledgers WHERE id = ?', [partyId]);
  const e = await get('SELECT COALESCE(SUM(debit_amount - credit_amount), 0) AS b FROM ledger_entries WHERE ledger_id = ?', [partyId]);
  return r2((Number(e.b) || 0) + (l && l.opening_balance_type === 'Cr' ? -1 : 1) * (Number(l && l.opening_balance) || 0));
}

/** the catalogue items named in the command (selling price and availability label only, as on the portal) */
async function itemsNamed(text) {
  const words = [...new Set(String(text).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !STOP.has(w)))].slice(0, 6);
  const seen = new Map();
  for (const w of words) for (const it of (await portal.catalogue({ q: w, page_size: 50 })).items) seen.set(it.id, it);
  const cands = [...seen.values()];
  const m = matchLedgers(text, cands, 0.6);
  return m.length ? m : cands.filter((c) => words.filter((w) => c.name.toLowerCase().includes(w)).length >= Math.min(2, words.length));
}

/** The command, run for this customer. Returns the same shape as the staff assistant (status, reply, action, language ...). */
async function handle(text, context, p, user, { asrConfidence = null } = {}) {
  const n = interpret(text, voice.cleanContext(context));
  const prefs = await voice.getPrefs(user);
  const detected = n.primary && n.primary.code;
  const rl = pickLanguage(detected, prefs.reply_language);
  const lang = rl.code;
  const say = (k, v) => phrase(lang, k, v);
  const out = {
    status: 'not_understood', recognised: n.text,
    language: { detected: detected || null, detected_name: n.primary ? n.primary.name : null, mixed: n.mixed, reply: lang, fell_back_from: rl.fellBackFrom, all: n.languages },
    interpretation: { intent: { kind: 'portal' }, concepts: n.concepts, period: n.period, confidence: n.confidence, corrections: n.corrections || [] },
    reply: '', speak: prefs.speak_replies, action: null, context: { ...(voice.cleanContext(context) || {}), language: detected || (voice.cleanContext(context) || {}).language }
  };
  // "how do I …" / "why …": the Support Centre's answer for customers (portal topics only)
  if (n.supported && require('../support/engine').isHelpQuestion(text)) {
    const a = await require('../support').ask({ text }, { username: p.username, userId: p.userId, role: 'Customer' }, true);
    if (['answer', 'restricted', 'refused'].includes(a.status)) { out.status = 'help'; out.reply = a.status === 'answer' ? `${a.article.title} ${a.answer}` : a.answer; out.action = { type: 'help', help: a }; return out; }
  }
  const has = (k) => !!(n.matched && n.matched[k]);
  const lower = String(text).toLowerCase();
  const answer = (route, md, table = null) => {
    out.status = 'ok';
    out.action = { type: 'answer', portal_route: route, answer: md, table };
    const first = md.replace(/\*\*/g, '').split('\n')[0];
    const fig = (/(?:₹)\s?-?[\d,]+(?:\.\d+)?/.exec(first) || [])[0];
    out.reply = say('answer') + ' ' + (lang === 'en' ? first.slice(0, 240) : (fig ? fig + '. ' : '') + say('screen'));
  };
  const go = (route) => { out.status = 'ok'; out.action = { type: 'portal_go', route, title: ROUTES[route] }; out.reply = say('opening', { target: ROUTES[route] }); };
  const kind = (k) => { out.interpretation.intent = { kind: k }; };

  // this customer's own order / invoice numbers that were said (never a pattern guessed from the words)
  const myOrders = (await portal.listOrders(p, { page_size: 50 })).items;
  const myInvoices = (await portal.listInvoices(p, { page_size: 50 })).items;
  const saidOrder = myOrders.find((o) => o.number && lower.includes(String(o.number).toLowerCase()));
  const saidInvoice = myInvoices.find((i) => i.number && lower.includes(String(i.number).toLowerCase()));
  const voucherWords = has('VOUCHER') || ((has('CREATE')) && (has('SALES') || has('PURCHASE') || has('PAYMENT') || has('RECEIPT') || has('INVOICE')));

  if (!n.supported) {
    out.status = 'unsupported_language'; out.reply = phrase('en', 'unsupported', { script: (n.unsupported_scripts[0] || 'that').replace(/^./, (c) => c.toUpperCase()) });
  } else if (voucherWords || (has('SEARCH') && (has('CUSTOMER') || has('SUPPLIER'))) || (STAFF_ONLY.some(has) && !has('TRACK') && !has('ORDER') && !has('INVOICE') && !has('QUOTATION'))) {
    // the company's books, other customers, creating entries: not part of a customer account
    kind('staff_only'); out.status = 'denied'; out.reply = say('portalOnly');
  } else if (has('TRACK') || (saidOrder && /where|status|track|deliver|ship|कहाँ|எங்கே|أين/.test(lower))) {
    kind('packages');
    const pk = await extra.packages(p);
    const one = saidOrder ? pk.items.find((x) => x.order_number === saidOrder.number) : null;
    if (one) answer('packages', `**Order ${one.order_number}: ${one.status_label}**${one.expected_delivery ? `, expected ${one.expected_delivery}` : ''}${one.carrier ? ` · ${one.carrier}${one.tracking_number ? ' ' + one.tracking_number : ''}` : ''}.`);
    else if (!pk.items.length) { answer('packages', say('none')); }
    else answer('packages', `**${pk.counts.in_transit} on the way, ${pk.counts.pending} being prepared, ${pk.counts.delivered} delivered.**\n` + pk.items.slice(0, 5).map((x) => `• ${x.order_number}: ${x.status_label}${x.expected_delivery ? ` (expected ${x.expected_delivery})` : ''}`).join('\n'));
  } else if (has('QUOTATION')) {
    kind('quotations');
    // quotations the company has sent to THIS customer (an internal draft is not shown)
    const q = await all("SELECT quote_no, date, expiry_date, status, total FROM quotations WHERE party_ledger_id = ? AND status <> 'Draft' ORDER BY id DESC LIMIT 10", [p.partyId]).catch(() => []);
    answer('home', q.length ? `**You have ${q.length} quotation(s).**\n` + q.map((x) => `• ${x.quote_no} (${x.date}): ${x.status}, ${inr(x.total)}${x.expiry_date ? `, valid until ${x.expiry_date}` : ''}`).join('\n') : say('none'),
      q.length ? { columns: ['Quotation', 'Date', 'Status', 'Total (₹)'], rows: q.map((x) => [x.quote_no, x.date, x.status, r2(x.total)]) } : null);
  } else if (has('OUTSTANDING') || has('PAYMENT') || /\b(balance|due|dues|owe|pay|paid|payment status)\b|बकाया|भुगतान|நிலுவை|பாக்கி|مستحق|رصيد/.test(lower)) {
    kind('payment_status');
    const b = await balanceOf(p.partyId);
    const last = await get("SELECT voucher_no, date, total_amount FROM vouchers WHERE party_ledger_id = ? AND voucher_type = 'Receipt' ORDER BY date DESC, id DESC LIMIT 1", [p.partyId]);
    const head = b > 0.004 ? `**Amount due from you: ${inr(b)}**` : b < -0.004 ? `**You have a credit of ${inr(-b)}** with us.` : '**Nothing is due. Your account is fully paid.**';
    answer('invoices', head + (last ? `\nLast payment received: ${inr(last.total_amount)} on ${last.date} (${last.voucher_no}).` : ''));
  } else if (has('INVOICE') || (has('SALES') && !has('CREATE')) || saidInvoice) {
    kind('invoices');
    if (saidInvoice) {
      const inv = await portal.getInvoice(p, saidInvoice.id);
      answer('invoices', `**${inv.type === 'Credit Note' ? 'Credit note' : 'Invoice'} ${inv.number} of ${inv.date}: ${inr(inv.total)}**` + (inv.order ? ` (order ${inv.order.number})` : '') + (inv.items.length ? '\n' + inv.items.map((x) => `• ${x.item}: ${x.qty} ${x.uom} × ${inr(x.rate)}`).join('\n') : ''));
    } else {
      const all_ = await portal.listInvoices(p, { page_size: 5 });
      answer('invoices', all_.total ? `**You have ${all_.total} invoice(s).** The latest:\n` + all_.items.map((i) => `• ${i.number} (${i.date}): ${inr(i.total)}${i.type === 'Credit Note' ? ' — credit note' : ''}`).join('\n') : say('none'));
    }
  } else if (has('ORDER') && has('CREATE')) {
    kind('order_new'); go('catalogue'); out.reply += ' ' + (lang === 'en' ? 'Add items to your order request there.' : '');
  } else if (has('ORDER') || saidOrder) {
    kind('orders');
    if (saidOrder) { const o = await portal.getOrder(p, saidOrder.id); answer('orders', `**Order ${o.number}: ${o.status_label}**, ${inr(o.total)}, ${o.lines.length} item(s)${o.expected_date ? `, expected ${o.expected_date}` : ''}.` + (o.invoices && o.invoices.length ? `\nInvoiced: ${o.invoices.map((i) => i.number).join(', ')}.` : '')); }
    else {
      const s = await portal.summary(p);
      answer('orders', myOrders.length ? `**${s.awaiting} awaiting confirmation, ${s.confirmed} confirmed, ${s.invoiced} invoiced.**\n` + myOrders.slice(0, 5).map((o) => `• ${o.number} (${o.order_date}): ${o.status_label}, ${inr(o.total)}`).join('\n') : say('none'));
    }
  } else if (has('HISTORY') || has('PURCHASE')) {
    kind('history');
    const d = await extra.dashboard(p);
    answer('history', `**You have spent ${inr(d.orders.spent)} on ${d.orders.total} order(s)** (${d.orders.completed} completed, ${d.orders.pending} in progress).\n` + d.recent_purchases.map((r) => `• ${r.number} (${r.date}): ${r.status_label}, ${inr(r.total)}`).join('\n'));
  } else if (has('PRODUCTS') || has('STOCK') || has('AVAILABLE') || has('PRICE') || has('INVENTORY')) {
    kind('products');
    const items = await itemsNamed(text);
    if (items.length) answer('catalogue', items.slice(0, 5).map((it, i) => `${i ? '• ' : '**'}${it.name}: ${it.availability_label}${it.price ? `, ${inr(it.price)} per ${it.uom}` : ', price on request'}${i ? '' : '**'}`).join('\n'));
    else go('catalogue');
  } else if (has('PROFILE')) { kind('navigate'); go('profile'); }
  else if (has('DASHBOARD')) { kind('navigate'); go('home'); }
  else if (has('OPEN') && has('CUSTOMER')) { kind('navigate'); go('home'); }
  else { out.status = 'not_understood'; out.reply = say('notUnderstood'); }

  if (rl.fellBackFrom && registry.languages[rl.fellBackFrom] && out.reply) out.reply += ' ' + phrase('en', 'fallback', { language: registry.languages[rl.fellBackFrom].name });
  if (asrConfidence != null) out.asr_confidence = asrConfidence;
  await voice.remember(user, prefs, text, out);
  await logActivity({ user: { username: `portal:${p.username}`, userId: p.userId, role: 'Customer' }, action: 'VOICE_COMMAND', entity: 'voice', entityId: p.username, details: { status: out.status, intent: out.interpretation.intent.kind, language: detected || null, reply_language: lang, chars: String(text || '').length, portal: true } });
  return out;
}

/** Example commands a customer can use (shown in the panel). */
function commandsFor() {
  return [
    { group: 'Ask about your account', examples: ['Where is my order?', 'Show my invoices', 'What is my payment status?', 'Show my quotations', 'What did I buy? (purchase history)', 'Is <product> available?'] },
    { group: 'Open', examples: ['Open my orders', 'Track my packages', 'Browse products', 'Open my profile'] }
  ];
}

module.exports = { handle, commandsFor, balanceOf, ROUTES };
