/**
 * RRE Tally — voice transactions: "Create a sales invoice for ABC Traders for 15,000 plus 5 percent VAT".
 *
 *  1. read the command: party, amount, tax (rate, GST / VAT / IGST, added or included), date, cash / bank;
 *  2. match it against THIS company's ledgers (exact, or close enough for a mis-heard letter); nothing is guessed:
 *     no match, several matches, a missing amount, a tax rate without a ledger, cash-or-bank not said -> a question, never a default;
 *  3. prepare the voucher and show every line (Dr / Cr, tax, total) with a one-time token;
 *  4. save ONLY when the person confirms that token: through the one posting engine (postVoucher), in one transaction, once
 *     (the token is single-use and is also the idempotency key), with the same permission checks as the voucher screen.
 * A possible duplicate (same type, party, amount and date already in the books) needs a second, explicit confirmation.
 * Nothing here writes anything before the confirmation.
 */
const crypto = require('crypto');
const { get, all, run, getRolePermissions, getCompanyNumber } = require('../db');
const { logActivity } = require('../auth');

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const bad = (m, s = 400) => Object.assign(new Error(m), { status: s });
const norm = (s) => String(s == null ? '' : s).toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}%.]+/gu, ' ').replace(/\s+/g, ' ').trim();

const { parseMoney, parseTax, parseDate, parseCurrency, iso } = require('./extract');

// ------------------------------------------------------------------ names
const STOP = new Set(['the', 'a', 'an', 'and', 'of', 'for', 'to', 'from', 'with', 'by', 'in', 'on', 'at', 'pvt', 'private', 'ltd', 'limited', 'co', 'company', 'm', 's', 'ms', 'llp', 'a c', 'account']);
const sig = (s) => norm(s).split(' ').filter((w) => w && !STOP.has(w));
function lev(a, b) {
  if (a === b) return 0; if (!a.length) return b.length; if (!b.length) return a.length;
  const v = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { let prev = v[0]; v[0] = i; for (let j = 1; j <= b.length; j++) { const tmp = v[j]; v[j] = Math.min(v[j] + 1, v[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = tmp; } }
  return v[b.length];
}
/** how well a ledger name is found in the utterance: 1 = every word of the name present; less for mis-heard words; 0 = not there */
function nameScore(name, words) {
  const nw = sig(name); if (!nw.length) return 0;
  let total = 0;
  const per = [];
  for (const w of nw) {
    let best = 0;
    for (const u of words) {
      if (u === w) { best = 1; break; }
      if (w.length >= 4 && u.length >= 4) { const d = lev(w, u); const s = 1 - d / Math.max(w.length, u.length); if (d <= (w.length >= 7 ? 2 : 1) && s > best) best = s; }
    }
    per.push(best); total += best;
  }
  const score = total / nw.length;
  if (nw.length === 1 && nw[0].length < 4) return score === 1 ? 0.9 : 0;
  // the start of the name, as people say it ("Chennai" for "Chennai Auto Components Pvt Ltd", "Pune Pneumatics"):
  // a distinctive first word (5+ letters) or the first two words heard. Callers still ask when two ledgers fit equally.
  let lead = 0; while (lead < per.length && per[lead] >= 0.8) lead++;
  if (lead < nw.length && (lead >= 2 || (lead === 1 && nw[0].length >= 5 && per[0] === 1))) return Math.max(score, 0.85);
  return score;
}
function matchLedgers(text, ledgers, minScore = 0.8) {
  const words = sig(text);
  return ledgers.map((l) => ({ ...l, score: r2(nameScore(l.name, words)) })).filter((l) => l.score >= minScore).sort((a, b) => b.score - a.score || b.name.length - a.name.length);
}
/** the name as said, when it is not a ledger yet: the words after "for / to / from / of / customer / supplier" up to the amount */
function heardName(text) {
  const s = String(text || '');
  const m = /\b(?:for|to|from|of|customer|supplier|party|named|called)\s+((?:m\/s\.?\s*)?[\p{L}][\p{L}\p{N}&.'-]*(?:\s+[\p{L}\p{N}&.'-]+){0,5}?)(?=\s+(?:for|of|with|worth|amount|amounting|at|by|on|dated|plus|including|rs\.?|₹|inr|rupees|\d)|[,.]?\s*$|,)/iu.exec(s);
  if (!m) return null;
  const name = m[1].replace(/\b(a|an|the|sales|purchase|invoice|voucher|bill|receipt|payment|new|ledger|customer|supplier)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  if (!name || /^\d/.test(name) || name.length < 2) return null;
  return name.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
}

// ------------------------------------------------------------------ ledgers of this company
async function ledgerIndex() {
  return all(`SELECT l.id, l.name, l.gstin, l.state_code, g.name AS group_name,
      (SELECT COUNT(*) FROM ledger_entries e WHERE e.ledger_id = l.id) AS used
    FROM ledgers l JOIN account_groups g ON g.id = l.group_id`);
}
const inGroups = (L, groups) => L.filter((l) => groups.includes(l.group_name));
const mostUsed = (list) => list.slice().sort((a, b) => b.used - a.used || a.id - b.id)[0] || null;
function taxLedgers(L, sales, kind, rate, interState) {
  const pre = sales ? 'output' : 'input';
  const dt = inGroups(L, ['Duties & Taxes']);
  const named = (re) => dt.filter((l) => re.test(l.name.toLowerCase()));
  const withRate = (list, r) => list.find((l) => new RegExp(`(^|\\D)${String(r).replace('.', '\\.')}\\s*%`).test(l.name)) || list.find((l) => !/\d\s*%/.test(l.name)) || null;
  if (kind === 'VAT') {
    const v = named(/\bvat\b/); const pick = withRate(v.filter((l) => l.name.toLowerCase().includes(pre)), rate) || withRate(v, rate);
    return pick ? [{ ledger: pick, share: 1 }] : null;
  }
  if (interState || kind === 'IGST') { const l = withRate(named(new RegExp(`^${pre}\\s+igst`)), rate); return l ? [{ ledger: l, share: 1 }] : null; }
  const c = withRate(named(new RegExp(`^${pre}\\s+cgst`)), rate / 2), s = withRate(named(new RegExp(`^${pre}\\s+sgst`)), rate / 2);
  return c && s ? [{ ledger: c, share: 0.5 }, { ledger: s, share: 0.5 }] : null;
}

// ------------------------------------------------------------------ pending confirmations (single use, 10 minutes, per user + company)
const PENDING = new Map();
const TTL = 10 * 60 * 1000;
function keep(entry) {
  for (const [k, v] of PENDING) if (v.expires < Date.now()) PENDING.delete(k);
  const token = crypto.randomBytes(18).toString('base64url');
  PENDING.set(token, { ...entry, expires: Date.now() + TTL });
  return token;
}

/**
 * Prepare (never save) the voucher a command describes. nlu = interpret(text). overrides: choices the person made on the screen
 * after a question ({ party_id, money_ledger_id, debit_id, credit_id }).
 */
async function prepare(text, nlu, user, overrides = {}) {
  const intent = nlu.intent || {};
  const type = intent.voucherType;
  const perms = getRolePermissions((user && user.role) || 'Owner');
  if (!perms.canCreateVouchers || !(perms.allowedVoucherTypes || []).includes(type)) return { status: 'denied', message: `Your role may not create ${type} vouchers.` };
  const L = await ledgerIndex();
  const co = (await get('SELECT * FROM company_info LIMIT 1')) || {};
  const money = parseMoney(text);
  const tax = parseTax(text);
  const date = parseDate(text) || null;
  const questions = [], warnings = [];
  const ask = (field, question, options) => questions.push({ field, question, options: options || null });

  // amount: exactly one, never guessed
  // (an amount the person already chose on the screen settles it: never asked again)
  if (overrides.amount != null) { /* chosen */ }
  else if (!money.length) ask('amount', 'What is the amount?');
  else if (new Set(money.map((m) => m.value)).size > 1 && !['Sales', 'Purchase'].includes(type)) ask('amount', `I heard more than one amount (${money.map((m) => m.raw).join(', ')}). Which is it?`, money.map((m) => ({ label: `₹${m.value}`, set: { amount: m.value } })));
  else if (new Set(money.map((m) => m.value)).size > 1) ask('amount', `I heard more than one amount (${money.map((m) => m.raw).join(', ')}). Say the invoice amount once.`);
  const amount = overrides.amount != null ? r2(overrides.amount) : money.length && !questions.some((q) => q.field === 'amount') ? money[0].value : null;
  if (amount != null && !(amount > 0)) ask('amount', 'The amount must be more than zero.');
  // the books are kept in one currency: an amount said in another one is never converted or posted as if it were the books' currency
  const baseCur = String(co.formal_currency_name || 'INR').toUpperCase();
  const said = parseCurrency(text);
  if (said && said.ambiguous) ask('currency', `I heard more than one currency (${said.ambiguous.join(', ')}). Say the amount once, in ${baseCur}.`);
  else if (said && said !== baseCur) ask('currency', `You said the amount in ${said}, but this company keeps its books in ${baseCur}. I do not convert currencies: say the amount in ${baseCur}.`);

  // the party / the ledgers
  const partyGroups = type === 'Sales' || type === 'Receipt' || type === 'Credit Note' ? ['Sundry Debtors'] : type === 'Purchase' || type === 'Debit Note' ? ['Sundry Creditors'] : ['Sundry Debtors', 'Sundry Creditors', 'Indirect Expenses', 'Direct Expenses', 'Indirect Incomes', 'Direct Incomes', 'Fixed Assets', 'Current Assets', 'Current Liabilities', 'Loans (Liability)', 'Capital Account', 'Duties & Taxes', 'Loans & Advances (Asset)'];
  let party = null, newParty = null;
  if (type !== 'Journal' && type !== 'Contra') {
    if (overrides.party_id) party = L.find((l) => l.id === Number(overrides.party_id)) || null;
    else if (overrides.new_party) newParty = String(overrides.new_party).slice(0, 120);
    else {
      const cands = matchLedgers(text, inGroups(L, partyGroups));
      const exact = cands.filter((c) => c.score === 1);
      const top = exact.length ? exact : cands;
      if (top.length === 1 || (top.length > 1 && top[0].score - top[1].score >= 0.15)) party = top[0];
      else if (top.length > 1) ask('party', `Which one did you mean?`, top.slice(0, 5).map((c) => ({ label: `${c.name} (${c.group_name})`, set: { party_id: c.id } })));
      else {
        const heard = heardName(text);
        const groupName = partyGroups[0] === 'Sundry Debtors' ? 'customer' : 'supplier';
        if (heard && ['Sales', 'Purchase', 'Receipt', 'Payment'].includes(type) && (type === 'Sales' || type === 'Purchase')) ask('party', `There is no ${groupName} called "${heard}". Create it, or say the exact name of an existing ${groupName}.`, [{ label: `Create ${groupName} "${heard}"`, set: { new_party: heard } }]);
        else ask('party', heard ? `I could not find a ledger called "${heard}". Say the exact ledger name.` : `Which ${type === 'Payment' ? 'ledger was it paid to' : type === 'Receipt' ? 'party was it received from' : groupName}?`);
      }
    }
  }

  const lines = [];
  let total = null, taxAmt = 0, taxable = null, newLedger = null, againstBill = null;
  if (!questions.length) {
    if (['Sales', 'Purchase', 'Credit Note', 'Debit Note'].includes(type)) {
      // a Credit Note (sales return) reverses a sale, a Debit Note (purchase return) reverses a purchase
      const sales = type === 'Sales' || type === 'Credit Note';
      const isReturn = type === 'Credit Note' || type === 'Debit Note';
      const accts = inGroups(L, [sales ? 'Sales Accounts' : 'Purchase Accounts']);
      const main = (isReturn && mostUsed(accts.filter((l) => /return/i.test(l.name)))) || mostUsed(accts.filter((l) => !/return/i.test(l.name)));
      if (!main) ask('ledger', `There is no ${sales ? 'Sales' : 'Purchase'} account ledger. Create one first.`);
      // "against invoice SAL/12": the original bill this return settles; it must be this party's bill of the matching type
      if (isReturn && party) {
        const ref = /\bagainst\s+(?:the\s+)?(?:invoice|bill|inv|voucher)\s*(?:no\.?|number|#)?\s*([A-Za-z0-9][A-Za-z0-9/\-]*)/i.exec(text);
        if (ref) {
          const orig = await get('SELECT voucher_no, date, total_amount FROM vouchers WHERE LOWER(voucher_no) = LOWER(?) AND voucher_type = ? AND party_ledger_id = ?', [ref[1], sales ? 'Sales' : 'Purchase', party.id]);
          if (!orig) ask('against', `There is no ${sales ? 'sales invoice' : 'purchase bill'} "${ref[1]}" for ${party.name}. Say the exact bill number, or leave it out.`);
          else againstBill = orig;
        } else warnings.push(`Not linked to a ${sales ? 'sales invoice' : 'purchase bill'}. Say "against invoice <number>" to settle a particular bill.`);
      }
      let taxLines = [];
      if (tax && !tax.none && tax.rate > 0) {
        if (!tax.kind) ask('tax', `${tax.rate}% of which tax: GST or VAT?`, [{ label: `GST ${tax.rate}%`, set: { tax_kind: 'GST' } }, { label: `VAT ${tax.rate}%`, set: { tax_kind: 'VAT' } }]);
        const kind = overrides.tax_kind || tax.kind;
        const pState = party && party.state_code ? String(party.state_code) : null;
        const inter = kind === 'IGST' || (kind === 'GST' && pState && co.state_code && pState !== String(co.state_code));
        if (kind) {
          const tl = taxLedgers(L, sales, kind, tax.rate, inter);
          if (!tl) ask('tax', kind === 'VAT' ? `There is no ${sales ? 'output' : 'input'} VAT ledger for ${tax.rate}%. Create it under Duties & Taxes first (this company is set up for GST).` : `There is no ${sales ? 'Output' : 'Input'} ${inter ? 'IGST ' + tax.rate : 'CGST / SGST ' + tax.rate / 2}% ledger. Create it under Duties & Taxes first.`);
          else {
            taxable = tax.inclusive ? r2(amount / (1 + tax.rate / 100)) : amount;
            taxAmt = r2(taxable * tax.rate / 100);
            taxLines = tl.map((t, i) => ({ ledger: t.ledger, amt: i === tl.length - 1 ? r2(taxAmt - tl.slice(0, -1).reduce((s, x) => s + r2(taxAmt * x.share), 0)) : r2(taxAmt * t.share) }));
            if (tax.inclusive) taxable = r2((tax.inclusive ? amount : taxable + taxAmt) - taxAmt);
            if (!tax.inclusive) warnings.push(`${tax.rate}% ${kind} is added on top of ₹${amount}. Say "including ${kind}" if ₹${amount} already includes it.`);
          }
        }
      } else { taxable = amount; if (!tax) warnings.push('No tax was mentioned: no tax is charged. Say the rate (for example "plus 18% GST") if it applies.'); }
      if (!questions.length) {
        total = r2(taxable + taxAmt);
        const partyLine = { ledger_id: party ? party.id : null, name: party ? party.name : newParty };
        if (againstBill && total > Number(againstBill.total_amount) + 0.005) ask('amount', `The return (₹${total}) is more than bill ${againstBill.voucher_no} (₹${againstBill.total_amount}). Check the amount.`);
        // Sales and Debit Note: the party is debited; Purchase and Credit Note: the party is credited
        const partyDebit = type === 'Sales' || type === 'Debit Note';
        if (partyDebit) { lines.push({ ...partyLine, debit: total, credit: 0 }, { ledger_id: main.id, name: main.name, debit: 0, credit: taxable }); taxLines.forEach((t) => lines.push({ ledger_id: t.ledger.id, name: t.ledger.name, debit: 0, credit: t.amt })); }
        else { lines.push({ ledger_id: main.id, name: main.name, debit: taxable, credit: 0 }); taxLines.forEach((t) => lines.push({ ledger_id: t.ledger.id, name: t.ledger.name, debit: t.amt, credit: 0 })); lines.push({ ...partyLine, debit: 0, credit: total }); }
        if (newParty) newLedger = { name: newParty, group: sales ? 'Sundry Debtors' : 'Sundry Creditors' };
      }
    } else if (type === 'Payment' || type === 'Receipt') {
      // cash or bank: said, or chosen on the screen; never assumed
      let via = overrides.money_ledger_id ? L.find((l) => l.id === Number(overrides.money_ledger_id)) : null;
      const cashL = inGroups(L, ['Cash-in-hand']), bankL = inGroups(L, ['Bank Accounts', 'Bank OD A/c']);
      if (!via) {
        const said = matchLedgers(text, [...cashL, ...bankL], 0.99);
        if (said.length === 1) via = said[0];
        else if (/\b(cash|nakad|nagad|ரொக்கம்|نقد)/i.test(text) && cashL.length === 1) via = cashL[0];
        else if (/\b(bank|upi|neft|rtgs|imps|cheque|check|transfer|online|gpay|phonepe|paytm)\b/i.test(text) && bankL.length === 1) via = bankL[0];
      }
      if (!via) ask('money', type === 'Payment' ? 'Paid from cash or which bank?' : 'Received in cash or which bank?', [...cashL, ...bankL].map((l) => ({ label: l.name, set: { money_ledger_id: l.id } })));
      if (tax && tax.rate > 0) warnings.push('A tax rate was mentioned; a payment / receipt carries no tax, so it is ignored.');
      if (!questions.length) {
        total = amount;
        if (type === 'Payment') lines.push({ ledger_id: party.id, name: party.name, debit: total, credit: 0 }, { ledger_id: via.id, name: via.name, debit: 0, credit: total });
        else lines.push({ ledger_id: via.id, name: via.name, debit: total, credit: 0 }, { ledger_id: party.id, name: party.name, debit: 0, credit: total });
      }
    } else if (type === 'Journal' || type === 'Contra') {
      // "debit <ledger> credit <ledger>" (or "from <ledger> to <ledger>" for a contra)
      const dm = /\b(?:debit|dr)\s+(.+?)\s+(?:credit|cr)\s+(.+?)(?:\s+(?:for|of|rs|₹|\d).*)?$/i.exec(text) || (type === 'Contra' ? /\bfrom\s+(.+?)\s+to\s+(.+?)(?:\s+(?:for|of|rs|₹|\d).*)?$/i.exec(text) : null);
      const pool = type === 'Contra' ? inGroups(L, ['Cash-in-hand', 'Bank Accounts', 'Bank OD A/c']) : L;
      const pick = (s, which) => { if (overrides[which]) return L.find((l) => l.id === Number(overrides[which])); const c = matchLedgers(s, pool, 0.85); if (c.length === 1 || (c.length > 1 && c[0].score - c[1].score >= 0.15)) return c[0]; if (c.length > 1) ask(which, `Which ledger to ${which === 'debit_id' ? 'debit' : 'credit'}?`, c.slice(0, 5).map((x) => ({ label: x.name, set: { [which]: x.id } }))); else ask(which, `Which ledger to ${which === 'debit_id' ? 'debit' : 'credit'}? Say "debit <ledger> credit <ledger>".`); return null; };
      if (!dm && !(overrides.debit_id && overrides.credit_id)) ask('debit_id', type === 'Contra' ? 'Say "from <cash or bank> to <cash or bank>", or "debit <ledger> credit <ledger>".' : 'Say "debit <ledger> credit <ledger>".');
      else {
        const dr = pick(dm ? dm[1] : '', 'debit_id'), cr = pick(dm ? dm[2] : '', 'credit_id');
        const contraFrom = type === 'Contra' && dm && !/\b(?:debit|dr)\b/i.test(text); // "from X to Y": money leaves X (credit), arrives in Y (debit)
        const D = contraFrom ? cr : dr, C = contraFrom ? dr : cr;
        if (D && C && D.id === C.id) ask('credit_id', 'The debit and credit ledgers are the same.');
        if (D && C && !questions.length) { total = amount; lines.push({ ledger_id: D.id, name: D.name, debit: total, credit: 0 }, { ledger_id: C.id, name: C.name, debit: 0, credit: total }); }
      }
    } else ask('type', `Preparing a ${type} by voice is not supported yet. Open the ${type} screen instead.`);
  }

  if (questions.length) return { status: 'needs_details', type, questions, heard: { amounts: money.map((m) => m.raw), tax, date, party: party && party.name }, warnings };

  // a possible duplicate: same type, party, amount and date already in the books
  const vDate = date || iso(new Date());
  const partyId = party ? party.id : null;
  const dup = partyId ? await get('SELECT voucher_no, date FROM vouchers WHERE voucher_type = ? AND party_ledger_id = ? AND ABS(total_amount - ?) < 0.01 AND date = ? ORDER BY id DESC LIMIT 1', [type, partyId, total, vDate])
    : await get('SELECT v.voucher_no, v.date FROM vouchers v WHERE v.voucher_type = ? AND ABS(v.total_amount - ?) < 0.01 AND v.date = ? ORDER BY v.id DESC LIMIT 1', [type, total, vDate]);
  const narration = `${type} by voice: ${String(text).slice(0, 180)}`;
  const preview = { type, date: vDate, date_said: !!date, party: party ? party.name : newParty, new_ledger: newLedger, lines, total, taxable, tax: taxAmt ? { rate: tax.rate, kind: overrides.tax_kind || tax.kind, inclusive: !!tax.inclusive, amount: taxAmt } : null, narration, duplicate_of: dup ? `${dup.voucher_no} (${dup.date})` : null, against: againstBill ? againstBill.voucher_no : null };
  if (dup) warnings.push(`A ${type} for the same party and amount on ${dup.date} is already in the books: ${dup.voucher_no}. Confirm only if this is a separate transaction.`);
  const token = keep({ user: user && (user.userId || user.username), company: String(getCompanyNumber()), text: String(text), preview, duplicate: !!dup });
  return { status: 'prepared', type, token, preview, warnings, expires_in_s: TTL / 1000 };
}

/** "create customer ledger ABC Traders" / "new supplier XYZ Spares": prepared, created only on confirmation */
async function prepareLedger(text, group, user) {
  const perms = getRolePermissions((user && user.role) || 'Owner');
  if (!perms.canCreateVouchers) return { status: 'denied', message: 'Your role may not create ledgers.' };
  const name = heardName(text) || (/\b(?:ledger|customer|supplier|vendor|client)\s+(?:account\s+)?(?:for\s+|named\s+|called\s+)?(.+)$/i.exec(String(text).trim()) || [])[1];
  const clean = name ? String(name).replace(/\b(ledger|account|customer|supplier|vendor|client|new|create|a|an)\b/gi, ' ').replace(/\s+/g, ' ').trim() : '';
  if (!clean || clean.length < 2) return { status: 'needs_details', type: 'Ledger', questions: [{ field: 'name', question: `What is the ${group === 'Sundry Creditors' ? 'supplier' : 'customer'}'s name?`, options: null }], warnings: [] };
  const display = clean.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
  const L = await ledgerIndex();
  const same = L.find((l) => l.name.toLowerCase() === display.toLowerCase());
  if (same) return { status: 'exists', message: `A ledger called "${same.name}" already exists (${same.group_name}).` };
  const close = matchLedgers(display, inGroups(L, [group]), 0.85);
  const warnings = close.length ? [`A similar ledger already exists: ${close.slice(0, 3).map((c) => c.name).join(', ')}. Create a new one only if this is a different party.`] : [];
  const preview = { kind: 'ledger', type: 'Ledger', name: display, group, lines: [], total: null };
  const token = keep({ user: user && (user.userId || user.username), company: String(getCompanyNumber()), text: String(text), preview, duplicate: false });
  return { status: 'prepared', type: 'Ledger', token, preview, warnings, expires_in_s: TTL / 1000 };
}

/** Save a prepared voucher: only with its token, only once, by the same person, through postVoucher (one transaction). */
async function confirm(token, user, { allowDuplicate = false } = {}) {
  const p = PENDING.get(String(token || ''));
  if (!p || p.expires < Date.now()) throw bad('This confirmation has expired or was already used. Say the command again.', 410);
  if (p.user !== (user && (user.userId || user.username)) || p.company !== String(getCompanyNumber())) throw bad('This confirmation belongs to someone else.', 403);
  if (p.preview.kind === 'ledger') {
    const perms0 = getRolePermissions((user && user.role) || 'Owner');
    if (!perms0.canCreateVouchers) throw bad('Your role may not create ledgers.', 403);
    PENDING.delete(token);
    const v = p.preview;
    const id = await require('../tx').withTransaction(async () => {
      if (await get('SELECT id FROM ledgers WHERE LOWER(name) = LOWER(?)', [v.name])) throw bad(`A ledger called "${v.name}" already exists.`, 409);
      const g = await get('SELECT id FROM account_groups WHERE name = ?', [v.group]);
      return (await run('INSERT INTO ledgers (name, group_id, opening_balance, opening_balance_type) VALUES (?, ?, 0, ?)', [v.name, g.id, v.group === 'Sundry Creditors' ? 'Cr' : 'Dr'])).lastID;
    });
    await logActivity({ user, action: 'VOICE_LEDGER', entity: 'ledger', entityId: id, details: { name: v.name, group: v.group, heard: p.text.slice(0, 200) } });
    return { ledger: { id, name: v.name, group: v.group }, preview: v };
  }
  if (p.duplicate && !allowDuplicate) throw Object.assign(bad('This looks like a duplicate of a voucher already in the books. Confirm the duplicate explicitly to save it.', 409), { code: 'DUPLICATE' });
  const perms = getRolePermissions((user && user.role) || 'Owner');
  const v = p.preview;
  if (!perms.canCreateVouchers || !(perms.allowedVoucherTypes || []).includes(v.type)) throw bad(`Your role may not create ${v.type} vouchers.`, 403);
  PENDING.delete(token); // single use, before anything else can run it again
  const { postVoucher } = require('../voucherService');
  const res = await require('../tx').withTransaction(async () => {
    let partyId = null;
    if (v.new_ledger) {
      const g = await get('SELECT id FROM account_groups WHERE name = ?', [v.new_ledger.group]);
      const ex = await get('SELECT id FROM ledgers WHERE LOWER(name) = LOWER(?)', [v.new_ledger.name]);
      partyId = ex ? ex.id : (await run("INSERT INTO ledgers (name, group_id, opening_balance, opening_balance_type) VALUES (?, ?, 0, ?)", [v.new_ledger.name, g.id, v.new_ledger.group === 'Sundry Creditors' ? 'Cr' : 'Dr'])).lastID;
    }
    const entries = v.lines.map((l) => ({ ledger_id: l.ledger_id || partyId, debit_amount: l.debit, credit_amount: l.credit, particulars: l.name }));
    const pLine = v.lines.find((l) => !l.ledger_id) || v.lines.find((l) => l.name === v.party);
    const party = pLine ? (pLine.ledger_id || partyId) : null;
    const bills = party && ['Sales', 'Purchase'].includes(v.type) ? [{ ledger_id: party, bill_type: 'New Ref', amount: v.total }]
      : party && v.against ? [{ ledger_id: party, bill_type: 'Agst Ref', bill_ref: v.against, amount: v.total }] : undefined;
    return postVoucher({ voucher_type: v.type, date: v.date, narration: v.narration, party_ledger_id: party, entries, bill_allocations: bills },
      { inTransaction: true, userId: user && user.userId, idempotencyKey: 'voice:' + token });
  });
  await logActivity({ user, action: 'VOICE_VOUCHER', entity: 'voucher', entityId: res.id, details: { voucher_no: res.voucher_no, type: v.type, total: v.total, heard: p.text.slice(0, 200), new_ledger: v.new_ledger ? v.new_ledger.name : null, duplicate_confirmed: !!(p.duplicate && allowDuplicate) } });
  return { voucher: res, preview: v };
}

module.exports = { prepare, prepareLedger, confirm, parseMoney, parseTax, parseDate, matchLedgers, heardName, nameScore, _pending: PENDING };
