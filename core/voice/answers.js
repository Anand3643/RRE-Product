/**
 * RRE Tally — voice: answers that need the words themselves (which account, how many vouchers, what amount).
 *
 * Every figure is read from the books of the open company at the moment of asking; nothing is cached. When the account meant
 * is not clear the person is asked, and when there is no such account that is what they are told: a figure is never guessed.
 */
const { all } = require('../db');
const { getOpenBills, daysBetween } = require('../analytics');
const ins = require('../insightsEngine');
const { matchLedgers } = require('./txn');
const { parseMoney, parseTax } = require('./extract');

const { inr, r2 } = ins;
const norm = (s) => String(s || '').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{M}\p{N}%.']+/gu, ' ').replace(/\s+/g, ' ').trim();
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// ------------------------------------------------------------------ which question is this?
const COUNT_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twenty: 20 };
const RECENT = /\b(?:last|latest|recent)\s+(?:(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|twenty)\s+)?(?:(sales|purchase|payment|receipt|journal|contra|credit note|debit note)\s+)?(vouchers?|invoices?|bills?|entries|transactions|sales|purchases|payments|receipts)\b/;
const CALC = /\b(calculate|compute|work out|how much is)\b|கணக்கிடு|गणना|निकालो/;
const BALANCE = /\bbalance\b|\bबैलेंस\b|बकाया राशि|இருப்புத் தொகை|மீதி/;
const NOT_A_BALANCE = /balance\s+(general|de)\b|balance\s*sheet|trial\s*balance|இருப்புநிலை|बैलेंस शीट/;
const OWE = /\bwe owe\b|\bowe to\b|\bdoes\b.+\bowe\b|\bdo i owe\b|\btharanum\b|தரணும்|தர வேண்டும்|देना है/;
const BANK = /\bbanks?\b|வங்கி|बैंक/;
const HOW_MUCH = /\bhow much\b|\bmoney\b|\bkitna\b|\bkitni\b|\bpaisa\b|\bevlo\b|\bevvalavu\b|எவ்வளவு|எவ்ளோ|कितना|कितनी/;
const STOCK_WORD = /\bstock\b|சரக்கு|स्टॉक/;
/** "who still has to pay us", in the ways it is said */
const WHO_PAYS = /\b(who|customers?)\b.*\b(have|has|need|needs|yet|still) to pay\b|(^| )யார்.*(தர வேண்டும்|தரணும்|பாக்கி)|\b(yaar|yar)\b.*\b(tharanum|kudukkanum|baaki)\b|\bkis(ne|ko|se)?\b.*\b(dena|baki|bakaya)\b|(^| )(किस|कौन).*(देना|बकाया)/;
const CASH = /\b(cash|petty cash)\b|பணம்|ரொக்கம்|नकद|कैश|पैसा|पैसे/;
const ASKING = /\b(how much|what|available|in hand|on hand|kitna|kitni|evlo|evvalavu|irukku|iruku|balance|position|current|show|tell)\b|எவ்வளவு|எவ்ளோ|இருக்கு|உள்ளது|कितना|कितनी|उपलब्ध|है/;

/** -> the intent for one of these questions, or null. `intent` is what the general reading made of the words. */
function detect(text, intent) {
  const t = norm(text);
  if (!t || intent.kind === 'create_ledger') return null;
  const money = parseMoney(text);
  const tax = parseTax(text);
  const lib = require('./library').detect(text);
  if (lib) return { kind: 'query', topic: 'lib', lib, query: t, concept: 'LIBRARY' };
  if (CALC.test(t) && tax && !tax.none && money.length && /\b(gst|vat|tax|igst|cgst|sgst)\b|ஜிஎஸ்டி|जीएसटी/.test(t)) return { kind: 'query', topic: 'gst_calc', query: t, concept: 'GST' };
  if (RECENT.test(t) && !/\blast (month|year|week|quarter)\b/.test(t)) return { kind: 'query', topic: 'recent_vouchers', query: t, concept: 'VOUCHER' };
  if (intent.kind === 'create_voucher' || money.length) return null; // an entry with an amount stays an entry
  if (NOT_A_BALANCE.test(t)) return null;
  if (WHO_PAYS.test(t)) return { kind: 'query', topic: 'receivables', query: t, concept: 'OUTSTANDING' };
  if (BALANCE.test(t) || OWE.test(t) || (/இருப்பு/.test(t) && !STOCK_WORD.test(t)) || (CASH.test(t) && ASKING.test(t)) || (BANK.test(t) && HOW_MUCH.test(t))) {
    if (/\bopen\b.*\bbank reconciliation\b/.test(t)) return null;
    return { kind: 'query', topic: 'balance', query: t, concept: 'BALANCE' };
  }
  return null;
}

// ------------------------------------------------------------------ balances
/** words that do not name a particular account */
const GENERIC = new Set(('what is the whats a of in on at for to do we i my our us you me how much many does did have has has owe owes owed closing current opening total balance available amount money funds position status show tell give please now today and or are there left with from this company ' +
  'cash bank banks hand right just currently exactly still there in-hand much money paisa paid total hai tharanum தர வேண்டும் தரணும் ஆகும் ka batao kitna kitni kitne hai hain mein ka ki ke evlo evvalavu irukku irukka iruku enna sollu kattu ' +
  'பணம் ரொக்கம் எவ்வளவு எவ்ளோ இருக்கு உள்ளது கையில் வங்கி வங்கியில் இருப்பு மீதி காட்டு சொல்லு என்ன என் நமது இப்போ ' +
  'नकद कैश पैसा पैसे कितना कितनी कितने है हैं में का की के बैंक बैलेंस बताओ दिखाओ हमारे पास अभी उपलब्ध').split(' '));
const meaningful = (t) => t.split(' ').filter((w) => w && !GENERIC.has(w) && w.replace(/'s$/, '').length > 1 && !GENERIC.has(w.replace(/'s$/, '')));

async function balances() {
  const rows = await all(`SELECT l.id, l.name, l.group_id, l.credit_limit, g.name AS group_name, l.opening_balance, l.opening_balance_type,
      COALESCE((SELECT SUM(e.debit_amount - e.credit_amount) FROM ledger_entries e WHERE e.ledger_id = l.id), 0) AS mv
    FROM ledgers l JOIN account_groups g ON g.id = l.group_id`);
  return rows.map((r) => ({ ...r, balance: r2((r.opening_balance_type === 'Cr' ? -1 : 1) * (Number(r.opening_balance) || 0) + (Number(r.mv) || 0)) }));
}
const side = (n) => (n < 0 ? 'Cr' : 'Dr');
const amountDr = (n) => `${inr(Math.abs(n))} ${side(n)}`;
const table = (columns, rows) => ({ columns, rows });

function oneLedger(l) {
  const n = l.balance;
  let line;
  if (l.group_name === 'Sundry Debtors') line = n >= 0 ? `**${l.name} owes you ${inr(n)}.**` : `**${l.name} has paid ${inr(-n)} in advance.**`;
  else if (l.group_name === 'Sundry Creditors') line = n <= 0 ? `**You owe ${l.name} ${inr(-n)}.**` : `**${l.name} holds ${inr(n)} paid in advance.**`;
  else line = `**Balance of ${l.name}: ${amountDr(n)}.**`;
  return { answer: line, table: table(['Account', 'Group', 'Balance (₹)'], [[l.name, l.group_name, amountDr(n)]]), assumptions: ['Opening balance plus every posted voucher of this company.'] };
}

function totalOf(label, list) {
  const total = r2(list.reduce((s, l) => s + l.balance, 0));
  const lines = list.length > 1 ? '\n' + list.map((l) => `• **${l.name}** · ${amountDr(l.balance)}`).join('\n') : '';
  return { answer: `**${label}: ${total < 0 ? inr(-total) + ' overdrawn' : inr(total)}.**${lines}`, table: table(['Account', 'Balance (₹)'], list.map((l) => [l.name, amountDr(l.balance)])), assumptions: ['Opening balance plus every posted voucher of this company.'] };
}

async function balance(t) {
  const L = await balances();
  const cash = L.filter((l) => l.group_name === 'Cash-in-hand');
  const banks = L.filter((l) => ['Bank Accounts', 'Bank OD A/c'].includes(l.group_name));
  const words = meaningful(t);
  if (words.length) {
    const found = matchLedgers(t, L);
    // a name is meant only when one of its own words was said, not merely "bank" or "cash"
    const named = found.filter((c) => norm(c.name).split(' ').some((w) => words.some((x) => x === w || x === w + 's' || x === w + "'s" || (w.length >= 5 && x.length >= 5 && w.slice(0, 5) === x.slice(0, 5)))));
    if (named.length === 1 || (named.length > 1 && named[0].score - named[1].score >= 0.15)) return oneLedger(named[0]);
    if (named.length > 1) return { answer: `**Which account do you mean?**\n${named.slice(0, 5).map((l) => `• ${l.name} (${l.group_name})`).join('\n')}\nSay the full name.`, table: null, assumptions: [], clarify: true };
    return { answer: `**I could not find that account** in this company's books. Say the exact ledger name (I heard "${words.join(' ')}").`, table: null, assumptions: [], notFound: true };
  }
  const wantsBank = BANK.test(t), wantsCash = CASH.test(t) && !/\bbank balance\b/.test(t);
  if (wantsBank && wantsCash) return totalOf('Cash and bank', cash.concat(banks));
  if (wantsBank) return banks.length ? totalOf('Bank balance', banks) : { answer: '**There is no bank account** in this company\'s books.', table: null, assumptions: [] };
  if (wantsCash) return totalOf('Cash in hand', cash);
  return { answer: '**Which account\'s balance do you want?** Say the ledger name, "cash" or "bank".', table: null, assumptions: [], clarify: true };
}

// ------------------------------------------------------------------ everyone who has not paid (due or not)
async function receivables() {
  const asOf = today();
  const open = (await getOpenBills()).receivables;
  const by = new Map();
  for (const b of open) {
    const c = by.get(b.ledger_id) || { name: b.ledger_name, total: 0, overdue: 0, bills: 0 };
    c.total += b.pending_amount; c.bills++;
    if (b.due_date && daysBetween(b.due_date, asOf) > 0) c.overdue += b.pending_amount;
    by.set(b.ledger_id, c);
  }
  const rows = [...by.values()].filter((c) => c.total > 0.004).sort((a, b) => b.total - a.total);
  const total = r2(rows.reduce((s, c) => s + c.total, 0)), late = r2(rows.reduce((s, c) => s + c.overdue, 0));
  return {
    answer: rows.length ? `**${rows.length} customer(s) have payments pending, totalling ${inr(total)}** (${late ? inr(late) + ' overdue' : 'none overdue'}):\n${rows.slice(0, 6).map((c) => `• **${c.name}** · ${inr(r2(c.total))}${c.overdue ? ` · ${inr(r2(c.overdue))} overdue` : ''}`).join('\n')}` : 'No customer has a payment pending on a bill.',
    table: table(['Customer', 'Pending (₹)', 'Overdue (₹)', 'Bills'], rows.map((c) => [c.name, r2(c.total), r2(c.overdue), c.bills])),
    assumptions: ['Open bills (bill-by-bill). Amounts kept on account, without a bill, are in the ledger balance instead.']
  };
}

// ------------------------------------------------------------------ the last few vouchers
async function recentVouchers(t) {
  const m = RECENT.exec(t) || [];
  const n = Math.min(20, Math.max(1, m[1] ? (COUNT_WORDS[m[1]] || Number(m[1])) : 5));
  const word = `${m[2] || ''} ${m[3] || ''}`;
  const type = [['credit note', 'Credit Note'], ['debit note', 'Debit Note'], ['sales', 'Sales'], ['purchase', 'Purchase'], ['payment', 'Payment'], ['receipt', 'Receipt'], ['journal', 'Journal'], ['contra', 'Contra']].find(([k]) => word.includes(k));
  const rows = await all(`SELECT v.voucher_no, v.voucher_type, v.date, v.total_amount, p.name AS party FROM vouchers v LEFT JOIN ledgers p ON p.id = v.party_ledger_id
    ${type ? 'WHERE v.voucher_type = ?' : ''} ORDER BY v.date DESC, v.id DESC LIMIT ${n}`, type ? [type[1]] : []);
  const what = type ? type[1].toLowerCase() + ' ' : '';
  if (!rows.length) return { answer: `There are no ${what}vouchers in this company's books.`, table: null, assumptions: [] };
  return {
    answer: `**Last ${rows.length} ${what}voucher(s), newest first:** latest ${rows[0].voucher_no} for ${inr(rows[0].total_amount)} on ${rows[0].date}.\n${rows.map((r) => `• **${r.voucher_no}** · ${r.date}${r.party ? ' · ' + r.party : ''} · ${inr(r.total_amount)}`).join('\n')}`,
    table: table(['Voucher', 'Type', 'Date', 'Party', 'Amount (₹)'], rows.map((r) => [r.voucher_no, r.voucher_type, r.date, r.party || '', r2(r.total_amount)])),
    assumptions: ['Newest by voucher date.']
  };
}

// ------------------------------------------------------------------ GST on an amount (a sum, nothing is posted)
function gstCalc(text) {
  const tax = parseTax(text), money = parseMoney(text);
  const amounts = money.filter((m) => !(tax && m.value === tax.rate));
  if (!tax || amounts.length !== 1) return { answer: '**Say one amount and one rate**, for example "calculate GST at 18 percent on 25,000".', table: null, assumptions: [], clarify: true };
  const amt = amounts[0].value, rate = tax.rate, kind = tax.kind || (/\bvat\b/i.test(text) ? 'VAT' : 'GST');
  const taxable = tax.inclusive ? r2(amt * 100 / (100 + rate)) : amt;
  const value = tax.inclusive ? r2(amt - taxable) : r2(amt * rate / 100);
  const split = kind === 'GST' ? ` (CGST ${inr(r2(value / 2))} + SGST ${inr(r2(value - r2(value / 2)))} within the state, or IGST ${inr(value)} between states)` : '';
  return {
    answer: `**${kind} at ${rate}%: ${inr(value)}**${split}. ${tax.inclusive ? `Taxable value ${inr(taxable)} within ${inr(amt)}.` : `On ${inr(amt)}, total ${inr(r2(amt + value))}.`}`,
    table: table(['', 'Amount (₹)'], [['Taxable value', taxable], [`${kind} ${rate}%`, value], ['Total', r2(taxable + value)]]),
    assumptions: [tax.inclusive ? 'The amount was read as including the tax.' : 'The amount was read as before tax; say "inclusive" if it includes the tax.', 'A calculation only: nothing was saved.']
  };
}

const RESTRICTED = new Set(['balance']); // ledger balances are financial figures
const TOPICS = new Set(['balance', 'receivables', 'recent_vouchers', 'gst_calc']);

/** The answer to one of these topics for a signed-in person. `text` is exactly what was said or typed. */
async function answer(topic, text, { perms = null } = {}) {
  if (!TOPICS.has(topic)) return null;
  if (RESTRICTED.has(topic) && perms && !perms.canViewFinancials) return { answer: `Your role (${perms.role}) is not permitted to view financial results, so I can't answer that.`, table: null, assumptions: [], restricted: true };
  const t = norm(text);
  if (topic === 'balance') return balance(t);
  if (topic === 'receivables') return receivables();
  if (topic === 'recent_vouchers') return recentVouchers(t);
  return gstCalc(text);
}

module.exports = { detect, answer, balances, TOPICS };
