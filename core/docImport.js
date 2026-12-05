/**
 * RRE Tally — import accounting documents (PDF, Excel, CSV, scans) into the right place, through the SAME engines as manual entry.
 *
 *   upload  -> the original file is kept (import_document_data) and read (core/docRead.js)
 *   classify-> what kind of document is it: sales / purchase invoice or register, payments, receipts, day book / journal list,
 *              bank statement, customer / supplier list, stock statement - or a REPORT (trial balance, balance sheet, P&L, ledger,
 *              GST report) that is compared with the books and never turned into vouchers
 *   preview -> every record with its checks (dates, amounts, Dr = Cr, invoice total = taxable + GST, GST split, ledgers, duplicates in
 *              the file and in the books). NOTHING is written to the books. The person can change the type, the columns, the
 *              default ledgers, map or create missing ledgers, and fix individual values.
 *   commit  -> the valid records the person kept, in ONE transaction (all or nothing). Vouchers go through postVoucher (the one posting
 *              engine), so ledgers, Day Book, stock, GST and reports all follow. A document is imported once: retrying returns the
 *              first result; a re-uploaded copy of an imported file is flagged, and every voucher already in the books is a duplicate.
 *
 * Nothing uncertain is posted: a record with an error is rejected with the reason; it is never "fixed" by guessing.
 * The "intelligence" is offline: OCR + rules for document types and column names (no document leaves this server).
 */
const crypto = require('crypto');
const { get, all, run } = require('./db');
const { readDocument } = require('./docRead');
const { itemsFromRows, stockIndex, quotationHeader, QUOTE_STATUS, PAYMENT_STATUS } = require('./docItems');
const { parseAmount: csvAmount, parseDate: csvDate } = require('./csv');

const bad = (status, msg, extra = {}) => Object.assign(new Error(msg), { status, ...extra });
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const norm = (s) => String(s == null ? '' : s).toLowerCase().replace(/\ba\/c\b/g, 'account').replace(/[^a-z0-9%]+/g, ' ').trim();

// ------------------------------------------------------------------------------------------------ document types
const CATEGORIES = {
  sales_invoice: { label: 'Sales invoice', kind: 'post' },
  purchase_invoice: { label: 'Purchase invoice', kind: 'post' },
  expense_bill: { label: 'Expense bill (courier, rent, electricity, repairs ...: posted to the expense ledger, input GST claimed)', kind: 'post' },
  credit_note: { label: 'Credit note (yours: a sales return; a supplier’s: a purchase return)', kind: 'post' },
  debit_note: { label: 'Debit note (yours: a purchase return; a supplier’s: an extra charge on a purchase)', kind: 'post' },
  sales_order: { label: 'Sales order (saved to Orders as a draft, not posted)', kind: 'order' },
  purchase_order: { label: 'Purchase order (saved to Orders as a draft, not posted)', kind: 'order' },
  sales_register: { label: 'Sales register / sales statement', kind: 'post' },
  purchase_register: { label: 'Purchase register / purchase statement', kind: 'post' },
  payments: { label: 'Payment records', kind: 'post' },
  receipts: { label: 'Receipt records', kind: 'post' },
  transactions: { label: 'Day Book / journal / voucher list', kind: 'post' },
  quotation: { label: 'Quotation / estimate (saved to Quotations, never posted)', kind: 'quotation' },
  bank_statement: { label: 'Bank statement', kind: 'bank' },
  party_list: { label: 'Customer / supplier list', kind: 'master' },
  stock_statement: { label: 'Stock / inventory statement', kind: 'master' },
  trial_balance: { label: 'Trial balance (report: compared, not posted)', kind: 'report' },
  balance_sheet: { label: 'Balance sheet (report: compared, not posted)', kind: 'report' },
  profit_loss: { label: 'Profit & loss (report: compared, not posted)', kind: 'report' },
  ledger_report: { label: 'Ledger report (report: compared, not posted)', kind: 'report' },
  gst_report: { label: 'GST return summary - GSTR-1 / GSTR-3B (compared with the GST in your books, not posted)', kind: 'report' },
  gstr2b: { label: 'GSTR-2B / GSTR-2A (reconciled with your purchases in the GST Portal)', kind: 'gst2b' }
};

// column names people use, per field (lower case, punctuation removed by norm())
const FIELDS = {
  date: ['date', 'txn date', 'transaction date', 'value date', 'voucher date', 'invoice date', 'bill date', 'posting date', 'dt', 'tran date', 'doc date'],
  voucher_no: ['voucher no', 'vch no', 'voucher number', 'voucher', 'entry no', 'journal no', 'voucher ref', 'vch number', 'jv no'],
  invoice_no: ['invoice no', 'invoice number', 'inv no', 'bill no', 'bill number', 'invoice', 'document no', 'doc no', 'supplier invoice no', 'invoice ref'],
  voucher_type: ['voucher type', 'vch type', 'type', 'transaction type', 'entry type'],
  party: ['party', 'party name', 'customer', 'customer name', 'supplier', 'supplier name', 'vendor', 'vendor name', 'name of party', 'trade legal name', 'trade name', 'legal name', 'trade name of supplier', 'buyer', 'buyer name', 'seller', 'paid to', 'received from', 'name', 'billed to', 'party account'],
  ledger: ['ledger', 'ledger name', 'expense account', 'expense head', 'expense type', 'account', 'account head', 'particulars', 'head of account', 'gl account', 'account name', 'ledger account'],
  debit: ['debit', 'dr', 'debit amount', 'dr amount', 'withdrawal', 'withdrawals', 'withdrawal amt', 'withdrawal amount', 'paid out', 'debit rs', 'debits'],
  credit: ['credit', 'cr', 'credit amount', 'cr amount', 'deposit', 'deposits', 'deposit amt', 'deposit amount', 'paid in', 'credit rs', 'credits'],
  amount: ['amount', 'net amount', 'amt', 'amount rs', 'paid amount', 'received amount', 'payment amount', 'receipt amount'],
  taxable: ['taxable', 'taxable value', 'taxable amount', 'assessable value', 'basic amount', 'sub total', 'subtotal', 'net value', 'value before tax'],
  cgst: ['cgst', 'cgst amount', 'central tax', 'cgst amt'],
  sgst: ['sgst', 'sgst amount', 'state tax', 'sgst amt', 'utgst', 'sgst utgst', 'state ut tax', 'state tax ut tax', 'state ut tax rs'],
  cess: ['cess', 'cess amount', 'cess rs'],
  tax_total: ['tax amount', 'tax', 'total tax', 'gst amount', 'tax amt', 'tax value', 'total gst', 'gst amt', 'tax total'],
  igst: ['igst', 'igst amount', 'integrated tax', 'igst amt'],
  gst_rate: ['gst rate', 'gst %', 'tax rate', 'rate of tax', 'gst', 'tax %', 'gst rate %'],
  total: ['total', 'invoice total', 'invoice value', 'grand total', 'total amount', 'bill amount', 'net payable', 'total value', 'invoice amount'],
  narration: ['narration', 'description', 'remarks', 'details', 'memo', 'notes', 'note', 'transaction details', 'narrative', 'transaction remarks'],
  reference: ['reference', 'ref', 'cheque no', 'chq no', 'utr', 'reference no', 'chq ref no', 'instrument no', 'ref no', 'cheque number'],
  balance: ['balance', 'closing balance', 'running balance', 'balance rs'],
  gstin: ['gstin', 'gst no', 'gstin uin', 'gst number', 'gstin of supplier', 'supplier gstin', 'customer gstin', 'gstin of customer'],
  item: ['item', 'item name', 'product', 'product name', 'stock item', 'description of goods', 'goods', 'item description', 'name of item'],
  qty: ['qty', 'quantity', 'closing qty', 'closing quantity', 'stock qty', 'qty in hand', 'quantity in hand', 'stock'],
  unit: ['unit', 'uom', 'units', 'per'],
  rate: ['rate', 'price', 'unit price', 'unit rate', 'cost', 'rate per unit', 'purchase rate', 'selling price'],
  value: ['value', 'stock value', 'closing value'],
  hsn: ['hsn', 'hsn sac', 'hsn code', 'sac'],
  phone: ['phone', 'mobile', 'contact no', 'phone no', 'mobile no', 'contact', 'mobile number', 'phone number'],
  email: ['email', 'e mail', 'email id', 'email address'],
  city: ['city', 'town', 'place'],
  address: ['address', 'billing address'],
  state: ['state', 'place of supply', 'state name'],
  group: ['group', 'under', 'account group', 'ledger group', 'category', 'group name'],
  mode: ['mode', 'payment mode', 'paid by', 'received in', 'bank', 'cash bank', 'paid through', 'mode of payment', 'bank cash'],
  quote_no: ['quotation no', 'quote no', 'quotation number', 'quote number', 'estimate no', 'estimate number', 'qtn no', 'quotation ref', 'quote ref'],
  status: ['status', 'payment status', 'paid status', 'quotation status', 'paid unpaid', 'quote status'],
  discount_pct: ['disc %', 'discount %', 'disc', 'disc pct', 'discount pct', 'disc percent', 'discount percent'],
  discount: ['discount', 'discount amount', 'disc amount', 'disc amt', 'discount rs'],
  code: ['item code', 'product code', 'sku', 'part no', 'part number', 'code', 'item no'],
  expiry: ['valid till', 'valid until', 'expiry date', 'expiry', 'validity', 'valid upto']
};
const FIELD_LOOKUP = new Map();
for (const [f, names] of Object.entries(FIELDS)) for (const n of names) if (!FIELD_LOOKUP.has(norm(n))) FIELD_LOOKUP.set(norm(n), f);
// a word that means different things in different documents
const CONTEXT_FIELD = {
  particulars: { bank_statement: 'narration', stock_statement: 'item', quotation: 'item', sales_register: 'party', purchase_register: 'party', default: 'ledger' },
  description: { stock_statement: 'item', quotation: 'item', default: 'narration' },
  name: { party_list: 'party', stock_statement: 'item', default: 'party' },
  amount: { trial_balance: 'amount', default: 'amount' },
  value: { stock_statement: 'value', default: 'amount' },
  type: { party_list: 'kind', default: 'voucher_type' },
  rate: { sales_register: 'gst_rate', purchase_register: 'gst_rate', default: 'rate' }
};
function fieldOf(header, category) {
  const h = norm(header);
  if (!h) return null;
  if (CONTEXT_FIELD[h]) return CONTEXT_FIELD[h][category] || CONTEXT_FIELD[h].default;
  if (FIELD_LOOKUP.has(h)) return FIELD_LOOKUP.get(h);
  const noUnit = h.replace(/\b(rs|inr|in rs)\b/g, '').replace(/\s+/g, ' ').trim();
  if (FIELD_LOOKUP.has(noUnit)) return FIELD_LOOKUP.get(noUnit);
  return fuzzyField(noUnit, category);
}
/** a column name no list has ("Inv #", "Inv Dt", "Client GST No", "Basic Value", "Tax @9% CGST"): recognised by its words */
function fuzzyField(h, category) {
  const w = new Set(h.split(' '));
  const has = (...xs) => xs.some((x) => w.has(x));
  if (!h || h.length > 40) return null;
  if (has('due', 'valid', 'expiry')) return null;
  if (has('gstin', 'gstn') || (/\bgst\b/.test(h) && has('no', 'number', 'in', 'uin', 'reg', 'registration'))) return 'gstin';
  if (has('cgst')) return 'cgst'; if (has('sgst', 'utgst')) return 'sgst'; if (has('igst')) return 'igst'; if (has('cess')) return 'cess';
  if (has('hsn', 'sac')) return 'hsn';
  if (has('dt', 'date', 'dated')) return 'date';
  if (has('inv', 'invoice', 'bill') && (w.size === 1 || has('no', 'num', 'number', 'ref', 'id'))) return 'invoice_no';
  if (has('vch', 'voucher') && has('no', 'num', 'number')) return 'voucher_no';
  if (has('client', 'customer', 'buyer', 'party', 'supplier', 'vendor', 'seller', 'payee', 'consignee')) return 'party';
  if (has('basic', 'taxable', 'assessable')) return 'taxable';
  if (has('qty', 'quantity', 'nos', 'pcs')) return 'qty';
  if (has('uom', 'unit')) return 'unit';
  if (has('grand', 'payable') || (has('total') && has('invoice', 'bill', 'net', 'gross'))) return 'total';
  if (has('discount', 'disc')) return 'discount';
  if (has('narration', 'remarks', 'memo')) return 'narration';
  if (has('item', 'product', 'goods', 'material')) return 'item';
  if (has('cheque', 'chq', 'utr', 'ref')) return 'reference';
  if (has('withdrawal', 'withdrawals')) return 'debit'; if (has('deposit', 'deposits')) return 'credit';
  if (has('rate', 'price') && !/%|gst|tax/.test(h)) return category === 'sales_register' || category === 'purchase_register' ? null : 'rate';
  if (has('total') && w.size <= 2) return 'total';
  return null;
}

const amount = (v) => {
  if (typeof v === 'number') return v;
  const s = String(v == null ? '' : v).trim();
  if (!s || s === '-' ) return null;
  const n = csvAmount(s.replace(/\b(dr|cr)\b\.?/ig, '').replace(/^(?:n|`|₨)\s*(?=[\d(])/i, '').replace(/\s*%$/, '').trim()); // csv.parseAmount: ₹ / Rs / commas removed; (500) = -500; "n2,500.00" = a ₹ glyph read as "n"
  return Number.isNaN(n) ? NaN : n;
};
const drcrOf = (v) => (/\bcr\b/i.test(String(v)) ? 'Cr' : /\bdr\b/i.test(String(v)) ? 'Dr' : null);
function toDate(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number' && v > 20000 && v < 80000) { const d = require('xlsx').SSF.parse_date_code(v); return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`; }
  const s = String(v).trim().replace(/\s+/g, ' ');
  let m;
  if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2})$/.exec(s))) return csvDate(`${m[1]}-${m[2]}-20${m[3]}`);
  return csvDate(s) || require('./invoiceExtract').looseDate(s); // "5th November 2026", "Nov 5, 2026", "05.11.2026"
}

// ------------------------------------------------------------------------------------------------ classification
const KEYWORDS = [
  ['trial_balance', /\btrial balance\b/], ['balance_sheet', /\bbalance sheet\b/], ['profit_loss', /\bprofit\s*(&|and)\s*loss\b|\bincome statement\b|\bp\s*&\s*l\b/],
  ['gstr2b', /\bgstr[- ]?2\s?[ab]\b/],
  ['gst_report', /\bgstr[- ]?(1|3b|9)\b|\bgst (summary|report|return)\b/], ['bank_statement', /\b(bank statement|statement of account|account statement)\b|\bifsc\b/],
  ['transactions', /\bday ?book\b|\bjournal (register|book|report)\b|\bvoucher register\b/], ['ledger_report', /\bledger (account|statement|report)\b|\bledger:/],
  ['stock_statement', /\bstock (summary|statement|report|register)\b|\binventory (statement|report|summary)\b|\bclosing stock\b/],
  ['party_list', /\b(customer|supplier|vendor|party|debtor|creditor)s? (list|master|details|directory)\b/],
  ['sales_register', /\bsales (register|report|book|statement|summary)\b/], ['purchase_register', /\bpurchase (register|report|book|statement|summary)\b/],
  ['payments', /\bpayments? (register|made|report|list|records?)\b/], ['receipts', /\breceipts? (register|report|list|records?)\b|\bcollections? (report|register)\b/]
];

/** Finds the header row of each sheet: the row with the most recognised column names (at least 2). */
function findTable(rows, category) {
  let best = null;
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const fields = rows[i].map((h) => (typeof h === 'string' ? fieldOf(h, category) : null));
    const n = new Set(fields.filter(Boolean)).size;
    if (n >= 2 && (!best || n > best.n)) best = { row: i, n, fields, headers: rows[i].map((h) => String(h)) };
  }
  return best;
}

function classify(doc, company) {
  const head = `${doc.sheets.map((s) => s.name).join(' ')}\n${doc.text.slice(0, 4000)}`.toLowerCase();
  const reasons = [];
  let category = null;
  // a quotation / estimate / proforma says so in its title (the first lines, or the sheet name): never an invoice to post
  const top = `${doc.sheets.map((s) => s.name).join(' ')}\n${doc.text.slice(0, 400)}`.toLowerCase();
  const qm = /\b(quotation|estimate|pro ?forma invoice|price quote)s?\b/.exec(top);
  if (qm) { category = 'quotation'; reasons.push(`title / words: "${qm[0]}"`); }
  const invoiceTitled = doc.text.split(/\r?\n/).slice(0, 8).flatMap((l) => l.split(/\s{2,}/)).some((x) => /^\s*(gst\s+|tax\s+|retail\s+|proforma\s+)?(invoice|bill\s+of\s+supply|tax\s+invoice\s*cum\s*bill)\s*$/i.test(x));
  if (!category && !invoiceTitled) for (const [c, re] of KEYWORDS) if (re.test(head)) { category = c; reasons.push(`title / words: "${(head.match(re) || [''])[0]}"`); break; }
  const t = doc.sheets.map((s) => findTable(s.rows, category)).find(Boolean);
  const f = new Set(t ? t.fields.filter(Boolean) : []);
  if (!category) {
    if (f.has('quote_no')) category = 'quotation';
    else if (f.has('debit') && f.has('credit') && (f.has('balance') && (f.has('narration') || f.has('reference')))) category = 'bank_statement';
    else if (f.has('ledger') && f.has('debit') && f.has('credit')) category = f.has('date') ? 'transactions' : 'trial_balance';
    else if ((f.has('taxable') || f.has('cgst') || f.has('igst')) && (f.has('invoice_no') || f.has('party'))) category = /purchase|supplier|vendor|bill/.test(head) ? 'purchase_register' : 'sales_register';
    else if (f.has('item') && f.has('qty')) category = 'stock_statement';
    else if (f.has('ledger') && (f.has('amount') || f.has('total')) && f.has('date') && !f.has('debit') && !f.has('credit')) category = /receipt|received|income|collection/.test(head) ? 'receipts' : 'payments';
    else if (f.has('party') && (f.has('gstin') || f.has('phone') || f.has('email')) && !f.has('amount') && !f.has('total')) category = 'party_list';
    else if (f.has('party') && (f.has('amount') || f.has('total')) && f.has('date')) category = /receipt|received|collection/.test(head) ? 'receipts' : /payment|paid/.test(head) ? 'payments' : (/purchase|supplier|vendor/.test(head) ? 'purchase_register' : 'sales_register');
    if (category) reasons.push(`columns: ${[...f].join(', ')}`);
  }
  // a single invoice (not a register): an invoice title, invoice fields in the text, and no register-style table of many invoices.
  // Its item table (item / qty / rate / amount) must not make it a "stock statement"; a titled report (trial balance ...) stays a report.
  const titled = reasons.length && reasons[0].startsWith('title') && !['sales_register', 'purchase_register'].includes(category);
  const single = (invoiceTitled || /\b(tax invoice|invoice no|bill of supply|invoice number|invoice #)\b/.test(head)) && (!t || !(t.fields.includes('invoice_no') && t.fields.includes('party')));
  const register = t && t.fields.includes('invoice_no') && t.fields.includes('party');
  const g = (head.match(/\b\d{2}[a-z]{5}\d{4}[a-z][1-9a-z]z[0-9a-z]\b/g) || []).map((x) => x.toUpperCase());
  const ours = company && company.gstin ? String(company.gstin).toUpperCase() : null;
  // our own letterhead: our GSTIN is the first one printed, or our name is the first line
  const firstText = (doc.text.split(/\r?\n/).map((l) => l.trim()).find((l) => /[a-z]{3}/i.test(l) && !/^(tax\s+)?invoice\b|^(credit|debit)\s*note\b|^gstin|^original|^duplicate|^page/i.test(l)) || '');
  const ourKey = company && company.name ? require('./invoiceExtract').companyKey(company.name) : '';
  const ourPaper = (ours && g[0] === ours) || (!!ourKey && require('./invoiceExtract').companyKey(firstText.split(/\s{3,}/)[0]) === ourKey);
  // a single document's title says what it is (a credit note, an order, a receipt): not a register, not a report
  // only a line (or a block of a line) that IS the title: "Purchase Order No: PO-7" on an invoice is a reference, not its title
  const titles = doc.text.split(/\r?\n/).slice(0, 14).flatMap((l) => l.split(/\s{3,}/)).map((s) => s.trim().toLowerCase().replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (!register && !(reasons[0] && reasons[0].startsWith('title') && CATEGORIES[category] && CATEGORIES[category].kind === 'report')) {
    const T = [['credit_note', /^(gst\s*)?credit\s*note$/], ['debit_note', /^(gst\s*)?debit\s*note$/], ['purchase_order', /^purchase\s*order$/], ['sales_order', /^(sales\s*order|order\s*confirmation)$/],
      ['payments', /^payment\s*voucher$/], ['receipts', /^(receipt|receipt\s*voucher|money\s*receipt|cash\s*receipt|payment\s*receipt|official\s*receipt)$/]];
    let hit = null;
    for (const s of titles) { for (const [c, re] of T) if (re.test(s)) { hit = [c, s]; break; } if (hit) break; }
    if (hit) { category = hit[0]; reasons.length = 0; reasons.push(`title: "${hit[1]}"`); }
    if (category === 'payments' || category === 'receipts') {
      // a receipt we issued is money received; a payment voucher is money paid
      reasons.push('a single receipt / payment document');
    }
  }
  const singleDoc = ['credit_note', 'debit_note', 'purchase_order', 'sales_order'].includes(category);
  if (!titled && single && !singleDoc && !(['payments', 'receipts'].includes(category) && reasons[0] && reasons[0].startsWith('title: '))) {
    reasons.length = 0;
    const fname = String(doc.file_name || '').toLowerCase();
    const ourBuyer = (ours && g.includes(ours)) || (!!ourKey && new RegExp(`(bill(ed)?\\s*to|buyer|customer|sold\\s*to)[^\\n]{0,8}${ourKey.split(' ')[0]}`, 'i').test(doc.text.toLowerCase()));
    const nameSays = /sale|sales|outward|tax[_ -]?invoice[_ -]?(out|issued)/.test(fname) ? 'sales' : /purchase|bill|inward|supplier|vendor/.test(fname) ? 'purchase' : null;
    category = ourPaper ? 'sales_invoice' : ourBuyer ? 'purchase_invoice' : nameSays === 'sales' ? 'sales_invoice' : 'purchase_invoice';
    reasons.push(ourPaper ? 'the invoice is on your letterhead (your GSTIN / name is the seller\'s)' : ourBuyer ? 'your company is the buyer'
      : `your company is neither the seller nor the buyer on it${ours ? '' : ' (your GSTIN is not set in Company Info)'}: ${nameSays === 'sales' ? 'taken as a sales invoice from the file name' : 'taken as a purchase'} - change the type above if that is wrong`);
    // a bill for a service you used (courier, rent, electricity ...) with no goods on it: an expense, not a purchase of stock
    const goods = t && t.fields.includes('item') && t.fields.includes('qty');
    const exp = category === 'purchase_invoice' && !goods ? expenseKind(doc.text) : null;
    if (exp) { category = 'expense_bill'; reasons.push(`an expense: "${exp.word}"`); }
  }
  if (category === 'purchase_order' && ourPaper) reasons.push('your purchase order to a supplier');
  if (category === 'sales_order' && !ourPaper) reasons.push('an order from a customer');
  const confidence = category ? (reasons.length > 1 || (reasons[0] && reasons[0].startsWith('title')) ? 'high' : 'medium') : 'low';
  return { category, confidence, reasons, our_paper: ourPaper };
}

// ------------------------------------------------------------------------------------------------ expenses
// what a bill is for -> the expense ledger it goes to (an existing ledger whose name has one of `find`, else a new one named `name`)
const EXPENSES = [
  { re: /\bcourier|\bpostage|speed\s*post|\bparcel\s*service/i, name: 'Courier & Postage', find: ['courier', 'postage'], group: 'Indirect Expenses' },
  { re: /\belectricity|\bpower\s*bill|\beb\s*bill|\btneb|tangedco|energy\s*charges/i, name: 'Electricity Charges', find: ['electricity', 'power', 'lighting'], group: 'Indirect Expenses' },
  { re: /\b(office\s*|shop\s*|godown\s*|lease\s*)?rent\b(?!\s*a\s*car)/i, name: 'Rent', find: ['rent'], group: 'Indirect Expenses' },
  { re: /\btelephone|\bmobile\s*bill|\binternet|\bbroadband|\bpostpaid|\bairtel|\bjio\b|\bbsnl/i, name: 'Telephone & Internet Charges', find: ['telephone', 'internet'], group: 'Indirect Expenses' },
  { re: /\bprofessional\s*(fees|charges)|\bconsultancy|\blegal\s*(fees|charges)|\badvocate/i, name: 'Professional Fees', find: ['professional', 'legal', 'consult'], group: 'Indirect Expenses' },
  { re: /\baudit\s*fees/i, name: 'Audit Fees', find: ['audit'], group: 'Indirect Expenses' },
  { re: /\badvertis|\bpublicity|\bmarketing\s*services/i, name: 'Advertisement', find: ['advertis'], group: 'Indirect Expenses' },
  { re: /\brepairs?\b|\bmaintenance\s*charges|\bservicing\s*charges|\bamc\s*charges/i, name: 'Repairs & Maintenance', find: ['repair'], group: 'Indirect Expenses' },
  { re: /\bhotel|\blodging|\bair\s*ticket|\btrain\s*ticket|\bbus\s*ticket|\btravel(l)?ing/i, name: 'Travelling Expenses', find: ['travel'], group: 'Indirect Expenses' },
  { re: /\bfuel\b|\bpetrol|\bdiesel/i, name: 'Fuel Expenses', find: ['fuel', 'petrol', 'conveyance'], group: 'Indirect Expenses' },
  { re: /\bstationery|\bstationary|\bprinting\s*charges/i, name: 'Printing & Stationery', find: ['stationar', 'printing'], group: 'Indirect Expenses' },
  { re: /\binsurance\s*premium|\bpolicy\s*premium/i, name: 'Insurance', find: ['insurance'], group: 'Indirect Expenses' },
  { re: /\b(transport(ers)?|roadways|logistics|lorry\s*freight|freight\s*bill|goods\s*transport|carriers)\b/i, name: 'Freight Inward', find: ['freight inward', 'carriage inward', 'freight'], group: 'Direct Expenses' },
  { re: /\bsecurity\s*services|\bhousekeeping|\bmanpower\s*services/i, name: 'Security & Housekeeping', find: ['security', 'housekeeping'], group: 'Indirect Expenses' }
];
/**
 * The group a NEW ledger belongs to, when its name says so plainly ("HDFC Bank", "Petty Cash", "Courier Charges", "Output CGST").
 * Anything else returns null: the person chooses the group (or parks it in Suspense A/c) - a classification is never invented.
 */
function suggestGroup(name) {
  const n = String(name || '').toLowerCase().trim();
  if (!n) return null;
  if (/\b(tds|tcs)\s*receivable\b/.test(n)) return { group: 'Loans & Advances (Asset)', reason: 'tax deducted, to be recovered' };
  if (/\b(cgst|sgst|igst|utgst|gst|tds|tcs|cess)\b/.test(n)) return { group: 'Duties & Taxes', reason: 'a tax' };
  if (/\bmutual\s*funds?\b|\binvestments?\b|\bfixed\s*deposit\b|\bshares\b/.test(n)) return { group: 'Investments', reason: 'an investment' };
  if (/\bdrawings?\b/.test(n)) return { group: 'Capital Account', reason: 'the owner’s drawings' };
  if (/\bbank\b.*\b(od|overdraft|cc|cash\s*credit)\b|\b(od|overdraft)\b.*\bbank\b/.test(n)) return { group: 'Bank OD A/c', reason: 'a bank overdraft' };
  if (/\badvance\b/.test(n) && !/received|from\s*customer/.test(n)) return { group: 'Loans & Advances (Asset)', reason: 'an advance paid' };
  if (/\b(bank|hdfc|icici|sbi|axis|kotak|canara|iob|idbi|indusind|federal|karur vysya|kvb|city union|cub|tmb)\b/.test(n) && !/charges|interest|commission|loan|\bod\b|overdraft/.test(n)) return { group: 'Bank Accounts', reason: 'a bank account' };
  if (/^(petty\s*)?cash(\s*(in\s*hand|account|a\s*c|book))?$/.test(n.replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' '))) return { group: 'Cash-in-hand', reason: 'cash' };
  if (/\b(interest|commission|discount|rent)\s*(received|earned|income)\b|\bother\s*income\b/.test(n)) return { group: 'Indirect Incomes', reason: 'an income' };
  const e = EXPENSES.find((x) => x.re.test(n)); if (e) return { group: e.group, reason: 'an expense' };
  if (/\bsalar(y|ies)\b/.test(n)) return { group: 'Indirect Expenses', reason: 'salaries' };
  if (/welfare|\bcommission\b(?!\s*(received|earned|income))|\bcomm\b/.test(n)) return { group: 'Indirect Expenses', reason: 'an expense' };
  if (/\b(wages|freight\s*-?\s*inward|carriage\s*inward|power\s*and\s*fuel|job\s*work|cost\s*of\s*goods)\b/.test(n)) return { group: 'Direct Expenses', reason: 'a direct expense' };
  if (/\b(expenses?|exp|charges?|salary|salaries|bonus|fees|allowance|conveyance|welfare|donations?|promotion|renewal|maintenance|supplies|subscription|software|freight\s*-?\s*outward)\b/.test(n)) return { group: 'Indirect Expenses', reason: 'an expense' };
  if (/\bsales?\b/.test(n) && !/return/.test(n)) return { group: 'Sales Accounts', reason: 'sales' };
  if (/\bpurchases?\b/.test(n) && !/return/.test(n)) return { group: 'Purchase Accounts', reason: 'purchases' };
  return null;
}
/** an expense bill's kind, from its words (lines that carry an amount are charges on an invoice, not what it is for) */
function expenseKind(text) {
  const lines = String(text || '').split(/\r?\n/).filter((l) => !/\d[\d,]*\.\d{2}\b/.test(l));
  const body = lines.join('\n');
  for (const e of EXPENSES) { const m = e.re.exec(body); if (m) return { ...e, word: m[0].trim() }; }
  return null;
}

// ------------------------------------------------------------------------------------------------ rows -> records
function tableRows(doc, category, mapping) {
  const out = []; let headers = null, fields = null;
  for (const s of doc.sheets) {
    const t = findTable(s.rows, category);
    if (!t) continue;
    if (!headers) { headers = t.headers; fields = t.fields.map((f, i) => (mapping && mapping[i] !== undefined ? mapping[i] || null : f)); }
    const sig = norm(t.headers.join('|'));
    const hx = s.xpos && s.xpos[t.row];
    for (let i = t.row + 1; i < s.rows.length; i++) {
      let row = s.rows[i];
      if (norm(row.join('|')) === sig) continue; // the header repeated on the next page
      // PDF / scan: put every value under the column header it lines up with (numbers are right-aligned under their header,
      // text left-aligned), so an empty cell does not shift the next value into the wrong column
      if (hx && s.xpos[i] && row.length !== t.headers.length) {
        const aligned = new Array(t.headers.length).fill('');
        row.forEach((v, c) => {
          const [l, r] = s.xpos[i][c] || [0, 0];
          const numeric = /^[-(]?[₹\d][\d,.]*\)?\s*(dr|cr)?$/i.test(String(v).trim());
          let best = 0, bestD = Infinity;
          hx.forEach(([hl, hr], j) => { const dd = numeric ? Math.abs(r - hr) : Math.abs(l - hl); if (dd < bestD) { bestD = dd; best = j; } });
          aligned[best] = aligned[best] === '' ? v : `${aligned[best]} ${v}`;
        });
        row = aligned;
      }
      const rec = { _sheet: s.name, _row: i + 1, _cells: row };
      t.fields.forEach((_, c) => { const f = fields[c]; if (f && row[c] !== '' && row[c] != null && rec[f] === undefined) rec[f] = row[c]; });
      out.push(rec);
    }
  }
  return { rows: out, headers: headers || [], fields: fields || [] };
}

const isTotalRow = (r) => /^(grand )?total\b|^sub ?total\b|^closing balance\b|^opening balance\b|^balance (b\/f|c\/f|carried|brought)/i.test(String(r.ledger || r.party || r.narration || r.item || r._cells.find((c) => typeof c === 'string' && c) || '').trim());
const TYPE_ALIASES = { sale: 'Sales', sales: 'Sales', 'sales invoice': 'Sales', purchase: 'Purchase', purchases: 'Purchase', payment: 'Payment', pymt: 'Payment', pmt: 'Payment', receipt: 'Receipt', rcpt: 'Receipt', contra: 'Contra', journal: 'Journal', jrnl: 'Journal', jv: 'Journal', 'credit note': 'Credit Note', 'debit note': 'Debit Note', cn: 'Credit Note', dn: 'Debit Note' };
const voucherType = (v) => TYPE_ALIASES[norm(v)] || null;

const numOrNull = (v) => (v == null || v === '' ? null : amount(v));
/** a register with one row per ITEM: the rows of the same invoice (number + party) become one invoice with its item lines */
function groupItemRows(records) {
  if (!records.some((r) => r.data.items && r.data.items.length)) return;
  const byKey = new Map(), keep = [];
  for (const r of records) {
    const d = r.data;
    const key = d.invoice_no ? `${norm(d.invoice_no)}|${norm(d.party)}` : null;
    const first = key && byKey.get(key);
    if (!first) { if (key) byKey.set(key, r); keep.push(r); continue; }
    const f = first.data;
    for (const k of ['taxable', 'cgst', 'sgst', 'igst', 'total']) f[k] = d[k] == null && f[k] == null ? null : r2((f[k] || 0) + (d[k] || 0));
    f.items = (f.items || []).concat(d.items || []);
    if (!f.payment_status) f.payment_status = d.payment_status;
    first.problems = first.problems.concat(r.problems.map((pr) => `Row ${r.row}: ${pr}`));
    first.rows = (first.rows || [first.row]).concat(r.row);
  }
  records.length = 0; keep.forEach((r, i) => { r.n = i + 1; records.push(r); });
}

/**
 * A journal exported as blocks (Zoho Books "Journal Report" and similar): one block per entry,
 *   "01/04/2026 - Invoice 00001/2026-2027 (M/s.Example Traders) | Debit | Credit"
 *   then a row per account (account, debit, credit), then a total row with no account.
 * Returns the entries, or null when the document is not laid out like that.
 */
const ENTRY_TYPES = ['Invoice Payment', 'Customer Payment', 'Vendor Payment', 'Payments Made', 'Bill Payment', 'Owners Drawings', 'Owner Contribution', 'Transfer Fund', 'Credit Note', 'Vendor Credits', 'Vendor Credit', 'Sales Receipt', 'Inventory Adjustment', 'Opening Balance', 'Refund', 'Deposit', 'Expense', 'Invoice', 'Bill', 'Journal'];
const cleanPartyName = (s) => String(s || '').replace(/^\s*(m\/s\.?|messrs\.?)\s*/i, '').replace(/[\s,.;]+$/, '').trim();
function journalBlocks(doc) {
  const HEAD = /^(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})\s*-\s*(.+)$/;
  const out = [];
  for (const sh of doc.sheets || []) {
    const rows = sh.rows || [];
    const isHead = (r) => r && HEAD.test(String(r[0] || '').trim()) && r.some((c) => norm(c) === 'debit') && r.some((c) => norm(c) === 'credit');
    if (rows.filter(isHead).length < 2) continue;
    let cur = null, di = 1, ci = 2;
    const flush = () => { if (cur) out.push(cur); cur = null; };
    rows.forEach((r, i) => {
      if (isHead(r)) {
        flush();
        di = r.findIndex((c) => norm(c) === 'debit'); ci = r.findIndex((c) => norm(c) === 'credit');
        const m = HEAD.exec(String(r[0]).trim());
        const title = m[2].trim();
        const type = ENTRY_TYPES.find((t) => title.toLowerCase().startsWith(t.toLowerCase())) || title.split(/\s+/)[0];
        let rest = title.slice(type.length).trim(), number = '', party = '';
        if (rest && !rest.startsWith('(')) { number = rest.split(/\s+/)[0]; rest = rest.slice(number.length).trim(); }
        if (rest.startsWith('(') && rest.endsWith(')')) party = rest.slice(1, -1); else if (rest) party = rest.replace(/^\(/, '');
        const date = toDate(m[1]);
        cur = { src: { _sheet: sh.name, _row: i + 1 }, data: { voucher_type: null, zoho: { type, number, party: cleanPartyName(party), title }, date, voucher_no: number || null, reference: number || '', narration: title, lines: [] }, problems: date ? [] : [`Invalid date "${m[1]}"`] };
        return;
      }
      if (!cur) return;
      const name = String(r[0] == null ? '' : r[0]).trim();
      const dr = amount(r[di]), cr = amount(r[ci]);
      if (!name) return; // the block's total row
      if (Number.isNaN(dr) || Number.isNaN(cr)) { cur.problems.push(`Row ${i + 1}: amount is not a number`); return; }
      cur.data.lines.push({ ledger: name, debit: r2(dr || 0), credit: r2(cr || 0), row: i + 1 });
    });
    flush();
  }
  return out.length ? out : null;
}

function buildRecords(doc, category, mapping) {
  if (category === 'transactions' && !mapping) {
    const blocks = journalBlocks(doc);
    if (blocks) return { records: blocks.map((b, i) => ({ n: i + 1, sheet: b.src._sheet, row: b.src._row, data: b.data, problems: b.problems })), meta: { headers: [], fields: [], totals_in_file: [], journal_blocks: blocks.length } };
  }
  const { rows, headers, fields } = tableRows(doc, category, mapping);
  const records = [];
  const meta = { headers, fields, totals_in_file: [] };
  const push = (r, data, problems = []) => records.push({ n: records.length + 1, sheet: r ? r._sheet : null, row: r ? r._row : null, data, problems });

  if (category === 'transactions') {
    let cur = null;
    const flush = () => { if (cur) { push(cur.src, { voucher_type: cur.type, voucher_no: cur.no, date: cur.date, narration: cur.narration, lines: cur.lines }, cur.problems); cur = null; } };
    for (const r of rows) {
      if (isTotalRow(r)) { meta.totals_in_file.push({ row: r._row, debit: amount(r.debit), credit: amount(r.credit) }); continue; }
      const date = r.date != null ? toDate(r.date) : null;
      const no = r.voucher_no != null ? String(r.voucher_no).trim() : null;
      const starts = !cur || (no && no !== cur.no) || (!no && date && cur.balanced);
      if (starts) { flush(); cur = { src: r, date, no, type: r.voucher_type ? voucherType(r.voucher_type) : null, narration: r.narration ? String(r.narration) : '', lines: [], problems: [], dr: 0, cr: 0, balanced: false }; if (r.voucher_type && !cur.type) cur.problems.push(`Unknown voucher type "${r.voucher_type}"`); if (r.date != null && !date) cur.problems.push(`Invalid date "${r.date}"`); }
      if (!cur.narration && r.narration) cur.narration = String(r.narration);
      const dr = r.debit != null ? amount(r.debit) : null, cr = r.credit != null ? amount(r.credit) : null;
      if (!r.ledger) { if (dr || cr) cur.problems.push(`Row ${r._row}: an amount without a ledger name`); continue; }
      if (Number.isNaN(dr) || Number.isNaN(cr)) { cur.problems.push(`Row ${r._row}: amount is not a number`); continue; }
      cur.lines.push({ ledger: String(r.ledger).trim(), debit: r2(dr || 0), credit: r2(cr || 0), row: r._row });
      cur.dr += dr || 0; cur.cr += cr || 0; cur.balanced = Math.round(cur.dr * 100) === Math.round(cur.cr * 100) && cur.dr > 0;
    }
    flush();
  } else if (['sales_register', 'purchase_register'].includes(category)) {
    for (const r of rows) {
      if (isTotalRow(r)) { meta.totals_in_file.push({ row: r._row, total: amount(r.total) }); continue; }
      const p = [];
      const date = toDate(r.date); if (!date) p.push(r.date ? `Invalid date "${r.date}"` : 'Date is missing');
      const party = r.party ? String(r.party).trim() : ''; if (!party) p.push('Party name is missing');
      const num = (k) => (r[k] == null || r[k] === '' ? null : amount(r[k]));
      // one row per item: a "Rate" column is the unit price when qty × it gives the row's amount (not a GST rate)
      if (r.item && r.qty != null && r.rate == null && r.gst_rate != null) {
        const q = num('qty'), g = num('gst_rate'), base = num('taxable') ?? num('amount');
        if (q && g != null && base != null && !Number.isNaN(q) && !Number.isNaN(g) && Math.abs(q * g - base) <= Math.max(1, base * 0.2) && (g > 28 || !GST_RATES.includes(g))) { r.rate = r.gst_rate; delete r.gst_rate; }
      }
      let taxable = num('taxable'), cgst = num('cgst'), sgst = num('sgst'), igst = num('igst'), total = num('total'), rate = num('gst_rate'), amt = num('amount');
      const taxTotal = num('tax_total'); // one GST figure (split by state when the voucher is built)
      if (taxable == null && total != null && taxTotal != null && !Number.isNaN(taxTotal) && cgst == null && igst == null) taxable = r2(total - taxTotal);
      for (const [k, v] of Object.entries({ taxable, cgst, sgst, igst, total, rate, amount: amt })) if (Number.isNaN(v)) p.push(`${k} is not a number ("${r[k]}")`);
      if (taxable == null && amt != null && !Number.isNaN(amt)) {
        // "Amount" next to "Total": the amount before tax when amount + GST = total; the total itself when it already includes GST
        const t = (cgst || 0) + (sgst || 0) + (igst || 0);
        if (total == null || Math.abs(amt + t - total) <= 1) taxable = amt;
        else if (t && Math.abs(amt - total) <= 1) taxable = r2(total - t);
      }
      if (taxable == null && total != null && rate != null && cgst == null && igst == null) { taxable = r2(total / (1 + rate / 100)); }
      if (cgst == null && sgst == null && igst == null && rate != null && taxable != null && taxTotal == null) { taxTotal = r2(taxable * rate / 100); }
      if (total == null && taxable != null) total = r2(taxable + (cgst || 0) + (sgst || 0) + (igst || 0) + (cgst == null && sgst == null && igst == null ? (taxTotal || 0) : 0));
      if (taxable == null && total != null && cgst == null && sgst == null && igst == null && taxTotal == null) { taxable = total; }
      if (taxable == null) p.push('Taxable value / amount is missing');
      const items = r.item && r.qty != null ? itemsFromRows([{ ...r, gst_rate: rate, amount: r.amount != null ? r.amount : r.taxable }], numOrNull) : [];
      push(r, { date, invoice_no: r.invoice_no != null ? String(r.invoice_no).trim() : (r.voucher_no != null ? String(r.voucher_no).trim() : ''), party, gstin: r.gstin ? String(r.gstin).trim().toUpperCase() : '', taxable, cgst: cgst || 0, sgst: sgst || 0, igst: igst || 0, total, gst_rate: rate, tax_total: taxTotal != null && !Number.isNaN(taxTotal) && cgst == null && sgst == null && igst == null ? taxTotal : null, narration: r.narration ? String(r.narration) : '', items, payment_status: PAYMENT_STATUS(r.status) }, p);
    }
    groupItemRows(records);
  } else if (category === 'quotation') {
    // a register of quotations (one row per quotation, or one row per item of a quotation)
    const byNo = new Map();
    for (const r of rows) {
      if (isTotalRow(r)) continue;
      const no = String(r.quote_no ?? r.invoice_no ?? r.voucher_no ?? '').trim();
      const customer = String(r.party || '').trim();
      const item = r.item && r.qty != null ? itemsFromRows([r], numOrNull)[0] : null;
      const prev = no && byNo.get(no);
      if (prev) { if (item) prev.data.items.push(item); continue; }
      const p = [];
      const date = toDate(r.date); if (!date) p.push(r.date ? `Invalid date "${r.date}"` : 'Date is missing');
      if (!customer) p.push('Customer name is missing');
      const num = (k) => numOrNull(r[k]);
      const taxable = item ? null : (num('taxable') ?? num('amount')), total = num('total');
      for (const [k, v] of Object.entries({ taxable, total })) if (Number.isNaN(v)) p.push(`${k} is not a number ("${r[k]}")`);
      push(r, { date, quote_no: no, party: customer, gstin: r.gstin ? String(r.gstin).trim().toUpperCase() : '', expiry: r.expiry ? toDate(r.expiry) : null, status: QUOTE_STATUS(r.status), taxable, cgst: num('cgst') || 0, sgst: num('sgst') || 0, igst: num('igst') || 0, total, gst_rate: num('gst_rate'), items: item ? [item] : [], narration: r.narration ? String(r.narration) : '' }, p);
      if (no) byNo.set(no, records[records.length - 1]);
    }
  } else if (['payments', 'receipts'].includes(category)) {
    for (const r of rows) {
      if (isTotalRow(r)) continue;
      const p = [];
      const date = toDate(r.date); if (!date) p.push(r.date ? `Invalid date "${r.date}"` : 'Date is missing');
      const party = String(r.party || r.ledger || '').trim(); if (!party) p.push('Party / ledger is missing');
      let amt = r.amount != null ? amount(r.amount) : r.debit != null || r.credit != null ? (amount(r.debit) || 0) + (amount(r.credit) || 0) : r.total != null ? amount(r.total) : null;
      if (amt == null) p.push('Amount is missing'); else if (Number.isNaN(amt) || amt <= 0) p.push(`Amount is not a positive number ("${r.amount ?? r.total ?? r.debit ?? r.credit}")`);
      push(r, { date, party, amount: amt != null && !Number.isNaN(amt) ? r2(amt) : null, mode: r.mode ? String(r.mode).trim() : '', reference: r.reference != null ? String(r.reference) : '', narration: r.narration ? String(r.narration) : '' }, p);
    }
  } else if (category === 'bank_statement') {
    for (const r of rows) {
      if (isTotalRow(r)) continue;
      const p = [];
      const date = toDate(r.date); if (!date) { if (!r.date && !r.debit && !r.credit) continue; p.push(r.date ? `Invalid date "${r.date}"` : 'Date is missing'); }
      const wd = r.debit != null && r.debit !== '' ? amount(r.debit) : null, dep = r.credit != null && r.credit !== '' ? amount(r.credit) : null;
      if (Number.isNaN(wd) || Number.isNaN(dep)) p.push('Withdrawal / deposit is not a number');
      if (!wd && !dep && !Number.isNaN(wd) && !Number.isNaN(dep)) p.push('No withdrawal or deposit amount');
      push(r, { date, description: String(r.narration || r.ledger || '').trim(), withdrawal: wd && !Number.isNaN(wd) ? r2(wd) : 0, deposit: dep && !Number.isNaN(dep) ? r2(dep) : 0, reference: r.reference != null ? String(r.reference) : '', balance: r.balance != null ? amount(r.balance) : null }, p);
    }
  } else if (category === 'party_list') {
    for (const r of rows) {
      const p = [];
      const name = String(r.party || r.ledger || '').trim(); if (!name) { if (r._cells.some((c) => c !== '')) p.push('Name is missing'); else continue; }
      const gstin = r.gstin ? String(r.gstin).trim().toUpperCase() : '';
      if (gstin && !/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin)) p.push(`GSTIN "${gstin}" is not valid`);
      const kind = /supplier|vendor|creditor/i.test(String(r.kind || r.group || '')) ? 'supplier' : /customer|debtor|buyer/i.test(String(r.kind || r.group || '')) ? 'customer' : null;
      push(r, { name, kind, gstin, phone: r.phone ? String(r.phone).trim() : '', email: r.email ? String(r.email).trim() : '', city: r.city ? String(r.city).trim() : '', address: r.address ? String(r.address).trim() : '', state: r.state ? String(r.state).trim() : '' }, p);
    }
  } else if (category === 'stock_statement') {
    for (const r of rows) {
      if (isTotalRow(r)) continue;
      const p = [];
      const name = String(r.item || r.party || r.ledger || '').trim(); if (!name) continue;
      const qty = r.qty != null && r.qty !== '' ? amount(r.qty) : null; if (qty == null) p.push('Quantity is missing'); else if (Number.isNaN(qty) || qty < 0) p.push(`Quantity "${r.qty}" is not valid`);
      let rate = r.rate != null && r.rate !== '' ? amount(r.rate) : null; const value = r.value != null && r.value !== '' ? amount(r.value) : r.amount != null ? amount(r.amount) : null;
      if (rate == null && value != null && qty) rate = r2(value / qty);
      push(r, { name, qty: qty != null && !Number.isNaN(qty) ? qty : null, unit: r.unit ? String(r.unit).trim() : '', rate: rate != null && !Number.isNaN(rate) ? rate : null, value, hsn: r.hsn ? String(r.hsn).trim() : '', gst_rate: r.gst_rate != null ? amount(r.gst_rate) : null }, p);
    }
  } else if (category === 'gstr2b') {
    for (const r of rows) {
      if (isTotalRow(r)) continue;
      const p = [];
      const date = r.date != null && r.date !== '' ? toDate(r.date) : null; if (r.date && !date) p.push(`Invalid date "${r.date}"`);
      const num = (k) => numOrNull(r[k]);
      const vals = { taxable: num('taxable'), igst: num('igst'), cgst: num('cgst'), sgst: num('sgst'), cess: num('cess'), total: num('total') };
      for (const [k, v] of Object.entries(vals)) if (Number.isNaN(v)) p.push(`${k} is not a number ("${r[k]}")`);
      if (!r.gstin && !r.invoice_no && vals.taxable == null) continue; // a heading or an empty line
      push(r, { gstin: r.gstin ? String(r.gstin).trim().toUpperCase() : '', party: r.party ? String(r.party).trim() : '', invoice_no: r.invoice_no != null ? String(r.invoice_no).trim() : '', date,
        taxable: vals.taxable, igst: vals.igst || 0, cgst: vals.cgst || 0, sgst: vals.sgst || 0, cess: vals.cess || 0, total: vals.total }, p);
    }
  } else if (category === 'gst_report') {
    for (const r of rows) {
      const name = String(r.ledger || r.party || r.narration || r._cells.find((c) => typeof c === 'string' && c && !/^\d/.test(c)) || '').trim();
      if (!name) continue;
      const n = (k) => { const v = numOrNull(r[k]); return v == null || Number.isNaN(v) ? 0 : r2(v); };
      push(r, { name, taxable: n('taxable'), igst: n('igst'), cgst: n('cgst'), sgst: n('sgst'), cess: n('cess'), total_row: isTotalRow(r) }, []);
    }
  } else if (CATEGORIES[category] && CATEGORIES[category].kind === 'report') {
    for (const r of rows) {
      const name = String(r.ledger || r.party || r.item || r._cells.find((c) => typeof c === 'string' && c && !/^\d/.test(c)) || '').trim();
      if (!name) continue;
      let dr = r.debit != null && r.debit !== '' ? amount(r.debit) : null, cr = r.credit != null && r.credit !== '' ? amount(r.credit) : null;
      if (dr == null && cr == null && (r.amount != null || r.balance != null)) { const v = r.amount ?? r.balance; const a = amount(v); const side = drcrOf(v); if (side === 'Cr') cr = a; else dr = a; }
      push(r, { name, debit: dr != null && !Number.isNaN(dr) ? r2(dr) : 0, credit: cr != null && !Number.isNaN(cr) ? r2(cr) : 0, total_row: isTotalRow(r) }, []);
    }
  }
  return { records, meta };
}

/**
 * Which side of the books a single document is on, and the voucher it becomes.
 *   sales invoice -> Sales (the customer is the BUYER on it)          purchase invoice / expense bill -> Purchase (the supplier is the SELLER)
 *   credit note we issued -> Credit Note (sales return, customer)     credit note from a supplier -> Debit Note (purchase return, that supplier)
 *   debit note we issued -> Debit Note (purchase return, supplier)    debit note from a supplier -> Purchase (an extra charge from that supplier)
 */
function documentSide(category, issuedByUs) {
  if (category === 'sales_invoice') return { side: 'sales', voucher_type: 'Sales', party_is: 'buyer' };
  if (category === 'credit_note') return issuedByUs ? { side: 'sales', voucher_type: 'Credit Note', party_is: 'buyer', ret: true } : { side: 'purchase', voucher_type: 'Debit Note', party_is: 'seller', ret: true };
  if (category === 'debit_note') return issuedByUs ? { side: 'purchase', voucher_type: 'Debit Note', party_is: 'buyer', ret: true } : { side: 'purchase', voucher_type: 'Purchase', party_is: 'seller' };
  return { side: 'purchase', voucher_type: 'Purchase', party_is: 'seller' };
}

// a single invoice / bill / credit or debit note (PDF / scan): header fields from the invoice reader, amounts from it.
// Every value is only what is printed: a missing one stays missing (the record waits for the person), never a guess.
async function singleInvoice(doc, category, company = {}, ourPaper = false) {
  const IE = require('./invoiceExtract');
  const ex = await IE.extractInvoice(doc.text, { ocrConfidence: doc.ocr_confidence });
  const f = ex.fields || {};
  const val = (k) => (f[k] && typeof f[k] === 'object' && 'value' in f[k] ? f[k].value : null);
  const conf = (k) => (f[k] && f[k].confidence) || null;
  const p = [], w = [];
  const tax = f.tax || {};
  const P = ex.parties || { seller: {}, buyer: {} };
  const issuedByUs = P.we_are ? P.we_are === 'seller' : !!ourPaper;
  const sd = documentSide(category, issuedByUs);
  const other = (sd.party_is === 'buyer' ? P.buyer : P.seller) || {};
  const ours = String(company.gstin || '').toUpperCase(), ourKey = IE.companyKey(company.name);
  let party = other.name || '', gstin = other.gstin || '';
  if (sd.party_is === 'seller') { // a supplier already in the ledgers (matched by GSTIN or name) keeps its ledger name
    if (ex.supplier && ex.supplier.name && (!gstin || ex.supplier.method === 'gstin' || !party)) party = ex.supplier.name;
    if (!party) party = ex.detected_supplier_name || '';
    if (!gstin) gstin = val('supplier_gstin') || '';
  }
  // never our own company as the customer / supplier
  if (gstin && gstin === ours) gstin = '';
  if (party && ourKey && IE.companyKey(party) === ourKey) party = '';
  const who = sd.party_is === 'buyer' ? 'customer' : 'supplier';
  if (!party && !gstin) p.push(`The ${who} is not on the document (no name, no GSTIN): type the ${who}`);
  let taxable = val('taxable_value');
  const total = val('total');
  const taxes = r2((tax.cgst || 0) + (tax.sgst || 0) + (tax.igst || 0));
  if (taxable == null && total != null && !taxes) { taxable = total; w.push('No GST is charged on the document: the total is posted without GST'); }
  if (taxable == null) p.push('Taxable value is missing: type it');
  const date = val('date') || null;
  if (!date) p.push('Date is missing: type the date printed on the document');
  const items = itemsFromRows(tableRows(doc, 'stock_statement').rows, numOrNull); // the item table, if the invoice has one
  // only a labelled status ("Payment status: Paid") or an explicit stamp ("PAID IN FULL", "UNPAID"): the word "paid" alone says nothing
  const status = PAYMENT_STATUS((/\bpayment\s*status\s*[:\-]\s*([a-z ]+)/i.exec(doc.text) || [])[1] || (/\b(fully paid|paid in full|unpaid)\b/i.exec(doc.text) || [])[1] || '');
  const number = (sd.ret || category === 'debit_note' ? val('note_no') : null) || val('invoice_no') || '';
  const data = { date, invoice_no: number, party, gstin, taxable: taxable != null ? r2(taxable) : null, cgst: r2(tax.cgst || 0), sgst: r2(tax.sgst || 0), igst: r2(tax.igst || 0),
    total: total != null ? r2(total) : null, narration: '', items, payment_status: status,
    side: sd.side, voucher_type: sd.voucher_type, against: val('against_invoice') || null,
    taxes: (tax.by_rate || []).map((t) => ({ ...t })), freight: val('freight'), discount: val('discount'),
    confidence: { date: conf('date'), invoice_no: conf(number === val('note_no') ? 'note_no' : 'invoice_no'), party: party ? (ex.supplier && sd.party_is === 'seller' ? ex.supplier.confidence : 'medium') : null, gstin: gstin ? (sd.party_is === 'seller' ? conf('supplier_gstin') || 'medium' : 'medium') : null, taxable: conf('taxable_value'), total: conf('total') } };
  if (category === 'expense_bill') data.expense = (expenseKind(doc.text) || {}).name || null;
  // the reader's notes about a purchase (supplier not in the ledgers ...) are said better by the checks that follow
  const notes = (ex.warnings || []).filter((x) => !/^The supplier is not in your ledgers|^No GSTIN found for the supplier|^Invoice date not found|^Invoice number not found/.test(x));
  if (sd.side === 'sales') for (let i = notes.length - 1; i >= 0; i--) if (/supplier GSTIN|input tax credit|addressed to GSTIN/i.test(notes[i])) notes.splice(i, 1);
  return { records: [{ n: 1, sheet: 'Document', row: null, data, problems: p, warnings: notes.concat(w) }], meta: { headers: [], fields: [], invoice_reader: { warnings: ex.warnings || [], parties: P } } };
}

/** a single receipt or payment voucher (PDF / scan): who, how much, how (cash / cheque / UPI ...) */
async function singleReceipt(doc, category, company = {}) {
  const IE = require('./invoiceExtract');
  const text = String(doc.text || '');
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const p = [];
  const pay = category === 'payments';
  const NAME_AT = /\b(received\s*(with\s*thanks\s*)?from|paid\s*to|payee|pay\s*to|name\s*of\s*(the\s*)?(payee|party|customer)|party\s*name|from|to)\s*[:\-]?\s*(m\/s\.?\s*)?(.+)$/i;
  let party = '';
  for (const l of lines) {
    const m = NAME_AT.exec(l); if (!m) continue;
    const n = m[6].split(/\s{2,}|\bthe\s+sum\b|\ba\s+sum\b|\brs\.?\s|₹|\binr\b|,|\bgstin\b/i)[0].replace(/[\s:.-]+$/, '').trim();
    if (/[a-z]{3}/i.test(n) && !/^(the|a)\b/i.test(n)) { party = n; break; }
  }
  if (party && company.name && IE.companyKey(party) === IE.companyKey(company.name)) party = '';
  // the amount: a labelled one ("Amount: 25,000", "Rs. 25,000/-", "the sum of ₹ 25,000") - the largest such figure
  let amt = null;
  for (const l of lines) {
    if (!/\b(amount|sum\s*of|rs\.?|inr|total|received|paid)\b|₹/i.test(l) || /\b(gstin|date|no\.?|number)\b\s*[:\-]?\s*\S*\d{4,}/i.test(l) && !/\b(amount|rs|₹|sum)\b/i.test(l)) continue;
    for (const s of (l.replace(/\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}/g, ' ').match(/\d[\d,]*(?:\.\d{1,2})?/g) || [])) { const n = csvAmount(s); if (Number.isFinite(n) && n > 0 && (amt == null || n > amt)) amt = n; }
  }
  const modeM = /\b(cash|cheque|chq|neft|rtgs|imps|upi|demand\s*draft|bank\s*transfer|online)\b/i.exec(text);
  const refM = /\b(?:cheque|chq|utr|txn|transaction|ref(?:erence)?|upi\s*ref)\s*(?:no\.?|number|id|#)?\s*[:\-]?\s*([A-Z0-9]{5,})/i.exec(text);
  const noM = /\b(?:receipt|voucher)\s*(?:no\.?|number|#)\s*[:\-]?\s*([A-Z0-9][A-Z0-9\/\-]{0,20})/i.exec(text);
  let date = null;
  for (const l of lines) if (/\b(date|dated|dt)\b/i.test(l)) { date = IE.dateIn(l); if (date) break; }
  if (!date) for (const l of lines) { date = IE.dateIn(l); if (date) break; }
  if (!date) p.push('Date is missing: type the date printed on the document');
  if (!party) p.push(`The ${pay ? 'payee' : 'payer'} is not on the document: type the party`);
  if (amt == null) p.push('Amount is missing: type it');
  const mode = modeM ? (/cash/i.test(modeM[1]) ? 'Cash' : modeM[1].toUpperCase()) : '';
  return { records: [{ n: 1, sheet: 'Document', row: null, data: { date, party, amount: amt != null ? r2(amt) : null, mode, reference: refM ? refM[1] : (noM ? noM[1] : ''), narration: `${pay ? 'Payment voucher' : 'Receipt'} ${noM ? noM[1] : ''}`.trim() }, problems: p, warnings: [] }], meta: { headers: [], fields: [] } };
}

/** a single sales / purchase order: the party, the order number and date, and its item lines */
async function singleOrder(doc, category, company = {}, ourPaper = false) {
  const IE = require('./invoiceExtract');
  const ex = await IE.extractInvoice(doc.text, {});
  const f = ex.fields || {}; const val = (k) => (f[k] && typeof f[k] === 'object' && 'value' in f[k] ? f[k].value : null);
  const P = ex.parties || { seller: {}, buyer: {} };
  // our purchase order is addressed to the supplier (the "To" block); a customer's order to us is on their letterhead
  const ourKey = IE.companyKey(company.name), ours = String(company.gstin || '').toUpperCase();
  const cands = category === 'purchase_order' ? [P.buyer, P.seller] : [P.seller, P.buyer];
  const other = cands.find((c) => c && (c.name || c.gstin) && !(c.gstin && c.gstin === ours) && !(c.name && IE.companyKey(c.name) === ourKey)) || {};
  const items = itemsFromRows(tableRows(doc, 'stock_statement').rows, numOrNull);
  const p = [];
  const date = val('date');
  if (!date) p.push('Date is missing: type the order date');
  if (!other.name && !other.gstin) p.push(`The ${category === 'purchase_order' ? 'supplier' : 'customer'} is not on the document: type it`);
  if (!items.length) p.push('No item lines could be read: an order needs its items');
  return { records: [{ n: 1, sheet: 'Document', row: null, data: { date, order_no: val('order_no') || '', party: other.name || '', gstin: other.gstin || '', items, total: val('total'), narration: '' }, problems: p, warnings: [] }], meta: { headers: [], fields: [] } };
}

/** a single quotation / estimate / proforma (PDF, scan, or a one-quotation sheet): header from the text, lines from its item table */
async function singleQuotation(doc, company) {
  const h = quotationHeader(doc.text);
  const items = itemsFromRows(tableRows(doc, 'stock_statement').rows, numOrNull);
  const { extractInvoice } = require('./invoiceExtract');
  const ex = await extractInvoice(doc.text, {}); const f = ex.fields || {}; const tax = f.tax || {};
  const val = (k) => (f[k] && typeof f[k] === 'object' && 'value' in f[k] ? f[k].value : null);
  const ours = company && company.gstin ? String(company.gstin).toUpperCase() : null;
  const p = [];
  const date = h.date ? toDate(h.date) : (val('date') || null);
  if (!date) p.push('Quotation date could not be read');
  if (!h.customer) p.push('The customer could not be read: type it');
  if (!items.length && val('taxable_value') == null) p.push('No item lines and no taxable value could be read');
  return { records: [{ n: 1, sheet: 'Document', row: null, data: { date, quote_no: h.quote_no || '', party: h.customer || '', gstin: h.gstins.find((g) => g !== ours) || '', expiry: h.valid_till ? toDate(h.valid_till) : null, status: QUOTE_STATUS(h.status), taxable: items.length ? null : val('taxable_value'), cgst: tax.cgst || 0, sgst: tax.sgst || 0, igst: tax.igst || 0, total: val('total'), gst_rate: null, items, narration: '' }, problems: p, warnings: [] }], meta: { headers: [], fields: [] } };
}

// ------------------------------------------------------------------------------------------------ ledgers
/**
 * The ledgers, found by GSTIN first, then by name - also when the name is written differently: "Kovai Pumps & Valves",
 * "M/s. Kovai Pumps and Valves Pvt. Ltd." and "KOVAI PUMPS AND VALVES" are one party (so an import never makes a near-duplicate).
 * Two different ledgers that only differ in "Pvt Ltd" are never merged: then only the exact name matches.
 */
async function ledgerIndex() {
  const rows = await all('SELECT l.id, l.name, l.gstin, l.state_code, g.name AS group_name, g.nature FROM ledgers l JOIN account_groups g ON g.id = l.group_id');
  const { companyKey } = require('./invoiceExtract');
  const byName = new Map(), byGstin = new Map(), byKey = new Map();
  for (const l of rows) {
    byName.set(norm(l.name), l); if (l.gstin) byGstin.set(String(l.gstin).toUpperCase().replace(/\s/g, ''), l);
    const k = companyKey(l.name); if (k) byKey.set(k, byKey.has(k) ? null : l); // null: two ledgers share the key - ambiguous
  }
  const find = (name, gstin) => (gstin && byGstin.get(String(gstin).toUpperCase().replace(/\s/g, ''))) || byName.get(norm(name)) || (name && byKey.get(companyKey(name))) || null;
  return { rows, byName, byGstin, byKey, find };
}
function taxLedger(idx, out, part, rate) {
  const pre = out ? 'output' : 'input';
  const want = rate != null ? `${pre} ${part} ${String(+(rate / 2).toFixed(2)).replace(/\.0+$/, '')}%` : null;
  const all0 = idx.rows.filter((l) => new RegExp(`^${pre}\\s+${part}\\b`, 'i').test(l.name));
  const exact = part === 'igst' ? all0.find((l) => norm(l.name) === norm(`${pre} igst ${rate}%`)) : all0.find((l) => want && norm(l.name) === norm(want));
  return exact || all0.find((l) => !/\d\s*%/.test(l.name)) || null; // never another rate's ledger (12% GST must not land in "9%")
}
/** the name a GST ledger of this rate gets when the company has none yet: "Input CGST 2.5%", "Output IGST 28%" (rate = the full GST rate) */
const taxLedgerName = (out, part, rate) => `${out ? 'Output' : 'Input'} ${part.toUpperCase()}${rate != null ? ' ' + String(+(part === 'igst' ? rate : rate / 2).toFixed(2)) + '%' : ''}`;
// a voucher of a single document never posts to a single-document category's "_register" builder
const SINGLE_DOC = /_invoice$|^expense_bill$|_note$|_order$/;

const GST_RATES = [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28];

/** Builds the voucher for each record and checks it. Returns the preview (nothing written). */
async function evaluate(docRow, extraction, settings = {}) {
  const category = settings.category || extraction.classification.category;
  if (!category || !CATEGORIES[category]) return { category: null, needs_category: true, records: [], summary: {} };
  const company0 = (await get('SELECT gstin, name FROM company_info LIMIT 1')) || {};
  const quoteRegister = category === 'quotation' && extraction.doc.sheets.some((s) => { const t = findTable(s.rows || [], 'quotation'); return t && (t.fields.includes('quote_no') || t.fields.includes('invoice_no')) && t.fields.includes('party'); });
  const ourPaper = !!(extraction.classification && extraction.classification.our_paper);
  const hasTable = (c) => extraction.doc.sheets.some((s) => findTable(s.rows || [], c));
  const built = category === 'quotation' ? (quoteRegister ? buildRecords(extraction.doc, 'quotation', settings.mapping) : await singleQuotation(extraction.doc, company0))
    : CATEGORIES[category].kind === 'order' ? await singleOrder(extraction.doc, category, company0, ourPaper)
      : (category.endsWith('_invoice') || category === 'expense_bill' || category.endsWith('_note')) && !extraction.tableLike ? await singleInvoice(extraction.doc, category, company0, ourPaper)
        : ['payments', 'receipts'].includes(category) && !hasTable(category) ? await singleReceipt(extraction.doc, category, company0)
          : buildRecords(extraction.doc, category.replace(/_invoice$/, '_register'), settings.mapping);
  // a register's rows: what each row is (a sales register is all Sales; the "Type" column of a mixed register is not read here)
  const docSide = (d) => d.side || (category.startsWith('sales') ? 'sales' : 'purchase');
  // the person's corrections to individual values (record number -> fields)
  // a corrected value replaces the one read from the file, and the problems that value caused are re-checked from scratch
  const FIELD_PROBLEM = { date: /date/i, party: /party|name|customer|supplier|payee|payer/i, gstin: /customer|supplier|gstin/i, taxable: /taxable/i, total: /total/i, cgst: /cgst/i, sgst: /sgst/i, igst: /igst/i, amount: /amount/i, invoice_no: /invoice/i, qty: /quantity/i, gst_rate: /rate/i };
  for (const [n, patch] of Object.entries(settings.edits || {})) {
    const rec = built.records.find((x) => String(x.n) === String(n));
    if (!rec || !patch || typeof patch !== 'object') continue;
    for (const [k, v] of Object.entries(patch)) {
      let val = v;
      if (k === 'date' || k === 'expiry') { val = toDate(v); if (!val) { rec.problems.push(`Invalid date "${v}"`); continue; } }
      else if (['taxable', 'cgst', 'sgst', 'igst', 'total', 'amount', 'qty', 'rate', 'gst_rate', 'withdrawal', 'deposit'].includes(k)) { val = v === '' || v == null ? null : amount(v); if (Number.isNaN(val)) { rec.problems.push(`${k} is not a number ("${v}")`); continue; } }
      else val = v == null ? '' : String(v).trim();
      rec.data[k] = val;
      if (FIELD_PROBLEM[k]) rec.problems = rec.problems.filter((pr) => !FIELD_PROBLEM[k].test(pr));
    }
    rec.edited = true;
  }
  const idx = await ledgerIndex();
  const company = (await get('SELECT gstin, state_code, financial_year_from, books_beginning_from FROM company_info LIMIT 1')) || {};
  const groups = await all('SELECT id, name, nature FROM account_groups');
  const gid = (n) => (groups.find((g) => g.name === n) || {}).id;
  const map = settings.ledger_map || {};               // "name as in the file" -> ledger id | 'create:<group id>'
  const unknown = new Map();                            // name -> { suggested group, used by }
  const { companyKey } = require('./invoiceExtract');
  const pendingByKey = new Map();                       // one new ledger for every spelling of the same new name in this file
  const resolve = (name, gstin, suggest) => {
    const m = map[name];
    // "create it" chosen earlier, but the ledger exists by now (created by an earlier import of this file): it is that ledger
    if (m && /^create:\d+$/.test(String(m))) return idx.find(name, gstin) || { create: true, group_id: parseInt(String(m).slice(7), 10), name };
    if (m && /^\d+$/.test(String(m))) { const l = idx.rows.find((x) => x.id === parseInt(m, 10)); if (l) return l; }
    const l = idx.find(name, gstin);
    if (l) return l;
    if (!name) return null; // a GSTIN that is in no ledger, and no name: nothing to create from
    const k = companyKey(name) || norm(name);
    const same = pendingByKey.get(k);
    if (same && same.name !== name && map[same.name] === undefined) { unknown.get(same.name).records++; unknown.get(same.name).spellings = [...new Set([...(unknown.get(same.name).spellings || []), name])]; return same.result; }
    // a customer / supplier on an invoice, payment or receipt is created when missing (unless switched off); another ledger under the
    // group its name says plainly (a bank, cash, an expense ...). A name that says nothing about what it is goes to Suspense A/c - the
    // accepted place for an account not yet classified - so the entry is posted and the ledger is moved to its group later.
    const sug = suggest || suggestGroup(name) || (gid('Suspense A/c') ? { group: 'Suspense A/c', reason: 'not clear what it is: parked in Suspense A/c - move it to its group in Masters' } : null);
    const willCreate = !!(sug && gid(sug.group || sug) && (suggest ? settings.create_missing_parties !== false : settings.create_missing_ledgers !== false));
    const group = sug ? (sug.group || sug) : null;
    if (!unknown.has(name)) unknown.set(name, { name, suggest: group, reason: sug && sug.reason, records: 0, will_create: willCreate, gstin: gstin || null }); unknown.get(name).records++;
    const result = willCreate ? { create: true, group_id: gid(group), name } : null;
    pendingByKey.set(k, { name, result });
    return result;
  };
  const today = new Date().toISOString().slice(0, 10);
  const fyStart = company.books_beginning_from || company.financial_year_from || null;
  const seen = new Set();
  const out = [];
  const pickDefault = (id, nature) => (id && idx.rows.find((l) => l.id === parseInt(id, 10))) || null;
  // the ledgers every invoice needs: the company's own (never a returns ledger for a sale); missing ones are created with the import,
  // under the group their name says, and the preview says so - never "create it in Masters first"
  const made = new Map();
  const needLedger = (name, group, why) => {
    const ex = idx.find(name); if (ex) return ex;
    const k = norm(name);
    if (!made.has(k)) made.set(k, { create: true, group_id: gid(group), name, group, why, records: 0 });
    made.get(k).records++;
    return made.get(k);
  };
  // the ledger of the group this company uses most (then the plain "Sales" / "Purchase"), never a returns ledger for a sale
  const used = new Map((await all("SELECT e.ledger_id, COUNT(*) AS n FROM ledger_entries e JOIN ledgers l ON l.id = e.ledger_id JOIN account_groups g ON g.id = l.group_id WHERE g.name IN ('Sales Accounts', 'Purchase Accounts') GROUP BY e.ledger_id")).map((r) => [Number(r.ledger_id), Number(r.n)]));
  const inGroup = (g, re) => idx.rows.filter((l) => l.group_name === g && (re ? re.test(l.name) : !/return/i.test(l.name)))
    .sort((a, b) => (used.get(b.id) || 0) - (used.get(a.id) || 0) || (/^(sales|purchases?)$/i.test(b.name) ? 1 : 0) - (/^(sales|purchases?)$/i.test(a.name) ? 1 : 0));
  const salesL = pickDefault(settings.sales_ledger_id) || inGroup('Sales Accounts')[0] || null;
  const purchL = pickDefault(settings.purchase_ledger_id) || inGroup('Purchase Accounts')[0] || null;
  const salesRetL = inGroup('Sales Accounts', /return/i)[0] || null, purchRetL = inGroup('Purchase Accounts', /return/i)[0] || null;
  const bankL = pickDefault(settings.bank_ledger_id) || idx.rows.find((l) => l.group_name === 'Bank Accounts') || idx.rows.find((l) => l.group_name === 'Cash-in-hand');
  const roundL = idx.rows.find((l) => /^round off/i.test(l.name));
  // an expense / income account written differently from the one in the books: "Telephone Expense" is "Telephone Exp",
  // "Bank Fees and Charges" is "Bank Charges", "Salaries and Employee Wages" is "Staff Salaries & Wages". Only within the group the name
  // belongs to, and only when ONE ledger is clearly the closest (a tie is left to the person).
  const STOP = new Set(['and', 'the', 'a', 'c', 'ac', 'of', 'on', 'for', 'to', 'account', 'accounts', 'expense', 'expenses', 'exp', 'charges', 'charge', 'other', 'misc', 'general']);
  const toks = (x) => [...new Set(norm(x).split(' ').filter((t) => t && !STOP.has(t) && !/^\d+$/.test(t)).map((t) => t.replace(/ies$/, 'y').replace(/s$/, '')))];
  const same = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && a.slice(0, Math.min(6, a.length, b.length)) === b.slice(0, Math.min(6, a.length, b.length)));
  const PL_GROUPS = ['Indirect Expenses', 'Direct Expenses', 'Indirect Incomes', 'Direct Incomes'];
  const semanticFind = (name, group) => {
    const t = toks(name); if (!t.length) return null;
    const pool = idx.rows.filter((l) => (group ? l.group_name === group : PL_GROUPS.includes(l.group_name)) && (!group || PL_GROUPS.includes(group) || group === 'Duties & Taxes'));
    let best = [], bestO = 0, bestJ = 0;
    for (const l of pool) {
      const u = toks(l.name); if (!u.length) continue;
      const o = t.filter((x) => u.some((y) => same(x, y))).length; if (!o) continue;
      const j = o / (t.length + u.length - o);
      // close enough: half the words agree, or every word of the ledger is in the name ("Conveyance Expenses" in "Local Conveyance (Fuel)")
      if (j < 0.5 && !u.every((y) => t.some((x) => same(x, y)))) continue;
      if (o > bestO || (o === bestO && j > bestJ + 1e-9)) { best = [l]; bestO = o; bestJ = j; } else if (o === bestO && Math.abs(j - bestJ) < 1e-9) best.push(l);
    }
    return best.length === 1 ? best[0] : null;
  };
  const findLedger = (name) => {
    const ex = idx.find(name); if (ex) return ex;
    const sug = suggestGroup(name);
    const sem = sug && (PL_GROUPS.includes(sug.group) || sug.group === 'Duties & Taxes') ? semanticFind(name, sug.group) : null;
    if (sem) return sem;
    return resolve(name, null, null);
  };
  // a date the person chose for documents that have none printed (never taken silently: only when they choose it)
  const fallbackDate = settings.missing_date ? toDate(settings.missing_date) : null;
  // stock items of invoice / quotation lines
  let sidx = null;
  const unknownItems = new Map(), stockOut = new Map();
  const stockPolicy = await require('./voucherService').negativeStockPolicy();
  const resolveItems = async (items, { sales, gstRate, errors, warnings, create = true }) => {
    if (!items || !items.length) return [];
    if (!sidx) sidx = await stockIndex();
    const out = [];
    for (const it of items) {
      const s = sidx.find(it.name, it.code);
      let make = null;
      const service = /^99/.test(String(it.hsn || '')); // SAC 99xxxx: a service, never stock
      if (!s && create && (sales || service)) {
        // selling something that is not a stock item (a service, or an item never bought in): the sale is posted, no stock moves
        warnings.push(`"${it.name}" is not a stock item${service ? ' (service)' : ''}: posted without a stock movement${service ? '' : '. Create the item first to track its stock.'}`);
        continue;
      }
      if (!s && create) {
        if (settings.create_missing_items === false) { errors.push(`Stock item "${it.name}" does not exist (creating missing items is switched off)`); continue; }
        make = { name: it.name, unit: it.unit, hsn: it.hsn, gst_rate: it.gst_rate != null ? it.gst_rate : gstRate, rate: it.rate };
        const k = norm(it.name); if (!unknownItems.has(k)) unknownItems.set(k, { name: it.name, unit: it.unit, records: 0 }); unknownItems.get(k).records++;
      }
      if (sales && stockPolicy === 'block' && create) {
        const k = s ? `id:${s.id}` : `new:${norm(it.name)}`;
        const have = (s ? Number(s.on_hand) : 0) - (stockOut.get(k) || 0);
        if (have - it.qty < -1e-9) errors.push(`Not enough stock of ${s ? s.name : it.name}: ${r2(have)} on hand, ${it.qty} on this invoice (negative stock is blocked for this company)`);
        else stockOut.set(k, (stockOut.get(k) || 0) + it.qty);
      }
      out.push({ item: s ? s.name : it.name, stock_item_id: s ? s.id : null, create: make, quantity: it.qty, unit: it.unit, rate: it.rate, discount_pct: it.discount_pct, amount: it.amount, hsn: it.hsn, gst_rate: it.gst_rate });
    }
    return out;
  };

  for (const rec of built.records) {
    const d = rec.data;
    const errors = [...rec.problems], warnings = [...(rec.warnings || [])];
    let voucher = null, action = null;
    try { // one record that cannot be understood never stops the others
    const checkDate = (date) => {
      if (!date) return;
      if (date > today) errors.push(`Date ${date} is in the future`);
      else if (date < '2000-01-01') errors.push(`Date ${date} is not plausible`);
      else if (fyStart && date < fyStart) warnings.push(`Date ${date} is before the books begin (${fyStart})`);
    };
    // no date printed: the date the person chose for undated documents is used (and said), otherwise the record waits as a draft
    if (!d.date && fallbackDate && ('date' in d) && errors.some((e) => /^date is missing|date could not be read/i.test(e))) {
      d.date = fallbackDate;
      for (let k = errors.length - 1; k >= 0; k--) if (/^date is missing|date could not be read/i.test(errors[k])) errors.splice(k, 1);
      warnings.push(`No date on the document: the date you chose (${fallbackDate}) is used`);
    }
    if (['sales_register', 'purchase_register', 'sales_invoice', 'purchase_invoice', 'expense_bill', 'credit_note', 'debit_note'].includes(category)) {
      const sales = docSide(d) === 'sales';
      const vtype = d.voucher_type || (sales ? 'Sales' : 'Purchase');
      if (d.tax_total && !d.cgst && !d.sgst && !d.igst) {
        const known = idx.find(d.party, d.gstin);
        const st = (d.gstin || (known && known.gstin) || '').slice(0, 2) || (known && known.state_code) || '';
        const inter = !!(st && company.state_code && st !== String(company.state_code));
        if (inter) d.igst = r2(d.tax_total); else { d.cgst = r2(d.tax_total / 2); d.sgst = r2(d.tax_total - d.cgst); }
        warnings.push(`The file has one tax figure (₹${d.tax_total}): ${inter ? 'IGST (the party is in another state)' : st ? 'CGST + SGST (the party is in your state)' : 'CGST + SGST (no GSTIN / state: taken as within your state)'}`);
      }
      const isReturn = vtype === 'Credit Note' || vtype === 'Debit Note';
      checkDate(d.date);
      const taxes = r2((d.cgst || 0) + (d.sgst || 0) + (d.igst || 0));
      if (d.taxable != null && d.taxable <= 0) errors.push('Taxable value must be more than zero');
      if (d.cgst && d.igst) errors.push('An invoice has either CGST + SGST or IGST, not both');
      if (Math.abs((d.cgst || 0) - (d.sgst || 0)) > 0.011) errors.push(`CGST (${d.cgst}) and SGST (${d.sgst}) must be equal`);
      const calc = d.taxable != null ? r2(d.taxable + taxes) : null;
      // GST at several rates on one invoice: one tax line per rate (5% and 18% items must not average to "11.5%")
      const perRate = (d.taxes || []).filter((t) => t.rate != null && t.amount);
      const fullRate = (t) => (t.kind === 'igst' ? t.rate : t.rate * 2);
      const perRateOk = perRate.length > 0 && ['cgst', 'sgst', 'igst'].every((k) => Math.abs(r2(perRate.filter((t) => t.kind === k).reduce((a, t) => a + t.amount, 0)) - (d[k] || 0)) < 0.02);
      const multi = perRateOk && new Set(perRate.map(fullRate)).size > 1;
      const rate = d.taxable ? r2(taxes / d.taxable * 100) : 0;
      if (!multi && d.taxable && taxes && !GST_RATES.some((g) => Math.abs(g - rate) <= 0.15)) warnings.push(`GST works out to ${rate}% of the taxable value, which is not a standard rate`);
      if (!multi && d.gst_rate != null && d.taxable && Math.abs(d.gst_rate - rate) > 0.15 && taxes) errors.push(`GST rate ${d.gst_rate}% does not match the tax amounts (${rate}%)`);
      if (multi) warnings.push(`GST at ${[...new Set(perRate.map(fullRate))].sort((a, b) => a - b).join('% and ')}%: posted to the ledger of each rate`);
      if (!d.invoice_no) warnings.push(`No ${isReturn ? 'note' : 'invoice'} number: duplicates of this document cannot be detected`);
      // the customer / supplier: by GSTIN, then by name (any spelling), else created under Sundry Debtors / Creditors
      const who = sales ? 'customer' : 'supplier';
      const party = d.party || d.gstin ? resolve(d.party, d.gstin, sales ? 'Sundry Debtors' : 'Sundry Creditors') : null;
      if (party && party.id && !d.party) { d.party = party.name; warnings.push(`The ${who} was found by GSTIN ${d.gstin}: ${party.name}`); }
      if (!party && !d.party && d.gstin) errors.push(`No ${who} name on the document, and GSTIN ${d.gstin} is in none of your ledgers: type the ${who}'s name`);
      // the account the amount goes to
      let main = null;
      if (category === 'expense_bill') {
        const rule = EXPENSES.find((e) => e.name === d.expense);
        const chosen = pickDefault(settings.expense_ledger_id);
        main = chosen || (rule && (idx.rows.find((l) => ['Indirect Expenses', 'Direct Expenses'].includes(l.group_name) && rule.find.some((w) => norm(l.name).includes(w))) || needLedger(rule.name, rule.group, `the bill is for ${rule.name.toLowerCase()}`))) || null;
        if (!main) errors.push('Choose the expense ledger this bill goes to ("Expense ledger" above)');
      } else if (vtype === 'Credit Note') main = salesRetL || needLedger('Sales Return', 'Sales Accounts', 'a sales return');
      else if (vtype === 'Debit Note') main = purchRetL || needLedger('Purchase Return', 'Purchase Accounts', 'a purchase return');
      else main = (sales ? salesL : purchL) || needLedger(sales ? 'Sales' : 'Purchase', sales ? 'Sales Accounts' : 'Purchase Accounts', `the company has no ${sales ? 'sales' : 'purchase'} ledger yet`);
      // GST ledgers: the rate's own ledger; a company without one gets it (a standard rate), or one ledger without a rate
      const taxOut = sales; // Output tax on the sales side (a sales return reverses it); Input tax on the purchase side
      const taxLine = (part, full, amt) => {
        if (!amt) return null;
        const std = full != null ? GST_RATES.find((g) => Math.abs(g - full) <= 0.15) : undefined;
        const l = taxLedger(idx, taxOut, part, std != null ? std : null);
        if (l) return { l, amt };
        return { l: needLedger(taxLedgerName(taxOut, part, std != null ? std : null), 'Duties & Taxes', `${part.toUpperCase()}${std != null ? ' at ' + std + '% GST' : ''} is on this document`), amt };
      };
      const taxParts = (multi ? perRate.map((t) => taxLine(t.kind, fullRate(t), t.amount)) : [taxLine('cgst', rate, d.cgst), taxLine('sgst', rate, d.sgst), taxLine('igst', rate, d.igst)]).filter(Boolean);
      // freight / discount printed outside the taxable value: their own ledger (never hidden in a round off)
      let diff = d.total != null && calc != null ? r2(d.total - calc) : 0;
      const charges = [];
      if (d.freight && Math.abs(diff - d.freight) <= 1) {
        const fl = sales ? (idx.rows.find((l) => l.group_name === 'Indirect Incomes' && /freight|transport/i.test(l.name)) || needLedger('Freight Charged', 'Indirect Incomes', 'freight charged on the invoice'))
          : (idx.rows.find((l) => ['Direct Expenses', 'Indirect Expenses'].includes(l.group_name) && /freight inward|carriage inward/i.test(l.name)) || idx.rows.find((l) => ['Direct Expenses', 'Indirect Expenses'].includes(l.group_name) && /freight/i.test(l.name) && !/outward/i.test(l.name)) || needLedger('Freight Inward', 'Direct Expenses', 'freight on the bill'));
        charges.push({ l: fl, amt: r2(d.freight), withMain: true }); diff = r2(diff - d.freight);
      } else if (d.discount && Math.abs(diff + d.discount) <= 1) {
        const dl = sales ? (idx.rows.find((l) => l.group_name === 'Indirect Expenses' && /discount/i.test(l.name) && !/debtors/i.test(l.name)) || needLedger('Discount Allowed', 'Indirect Expenses', 'a discount after tax'))
          : (idx.rows.find((l) => l.group_name === 'Indirect Incomes' && /discount/i.test(l.name)) || needLedger('Discount Received', 'Indirect Incomes', 'a discount after tax'));
        charges.push({ l: dl, amt: r2(d.discount), withMain: false }); diff = r2(diff + d.discount);
      }
      if (Math.abs(diff) > 1) errors.push(`Total ₹${d.total} does not equal taxable ₹${d.taxable} + GST ₹${taxes}${charges.length ? ' + charges' : ''} = ₹${r2(d.total - diff)}: correct the figure that was misread`);
      const ro = Math.abs(diff) > 0.004 ? (roundL || needLedger('Round Off A/c', 'Indirect Expenses', 'the paise difference')) : null;
      for (const x of [main, ro, ...taxParts.map((t) => t.l), ...charges.map((c) => c.l)]) if (x && x.create && !x.group_id) errors.push(`The ledger "${x.name}" is needed, and its group "${x.group}" does not exist: create the ledger in Masters`);
      // item lines -> stock lines of the voucher (stock quantity, valuation and cost of goods sold follow from them)
      const stockGoesOut = vtype === 'Sales' || vtype === 'Debit Note';
      const inventory = category === 'expense_bill' ? [] : await resolveItems(d.items, { sales: stockGoesOut, gstRate: rate, errors, warnings });
      if (inventory.length && inventory.length === d.items.length && d.taxable != null) {
        const itemsTotal = r2(inventory.reduce((t, i) => t + (i.amount || 0), 0));
        if (Math.abs(itemsTotal - d.taxable) > 1) warnings.push(`The item lines add up to ₹${itemsTotal}, the taxable value is ₹${d.taxable}: stock is valued at the item amounts`);
      }
      // "Paid" on the invoice: also record the receipt / payment (only when the person asks for it)
      const recordPaid = !isReturn && settings.record_payments === true && d.payment_status === 'paid';
      if (recordPaid && !bankL) errors.push('Choose the bank / cash ledger to record the payment through');
      if (d.payment_status === 'partial') warnings.push('Partly paid: record the amount received / paid as a separate receipt / payment');
      if (!errors.length && main && d.party && (party || map[d.party])) {
        const lines = [];
        const total = d.total != null ? d.total : calc;
        const pName = party ? party.name : d.party;
        // the party is debited on a sale and on a purchase return; credited on a purchase and on a sales return
        const partyDr = (sales && !isReturn) || (!sales && isReturn);
        const L = (led, amt, dr) => ({ ledger: led.name, ledger_id: led.id, create: led.create ? led : null, debit: dr ? amt : 0, credit: dr ? 0 : amt });
        const partyLine = { ledger: pName, ledger_id: party && party.id, debit: partyDr ? total : 0, credit: partyDr ? 0 : total };
        if (partyDr) lines.push(partyLine);
        lines.push(L(main, d.taxable, !partyDr));
        for (const t of taxParts) lines.push(L(t.l, t.amt, !partyDr));
        for (const c of charges) lines.push(L(c.l, c.amt, c.withMain ? !partyDr : partyDr));
        if (ro) lines.push(L(ro, Math.abs(diff), diff > 0 ? !partyDr : partyDr));
        if (!partyDr) lines.push(partyLine);
        const what = { Sales: 'Sales invoice', Purchase: category === 'expense_bill' ? 'Expense bill' : category === 'debit_note' ? 'Supplier debit note' : 'Purchase invoice', 'Credit Note': 'Credit note (sales return)', 'Debit Note': category === 'credit_note' ? 'Supplier credit note (purchase return)' : 'Debit note (purchase return)' }[vtype];
        voucher = { voucher_type: vtype, date: d.date, reference_no: d.invoice_no || '', narration: d.narration || `${what} ${d.invoice_no || ''}${d.against ? ' against invoice ' + d.against : ''} (imported from ${docRow.file_name})`.replace(/\s+/g, ' ').trim(), party: pName, party_create: party && party.create ? party : null, party_gstin: d.gstin, lines,
          bill: { ref: (isReturn && d.against) || d.invoice_no || null, amount: total },
          inventory: inventory.length ? inventory : undefined,
          payment: recordPaid ? { voucher_type: sales ? 'Receipt' : 'Payment', ledger: bankL.name, ledger_id: bankL.id, amount: total, date: d.date } : undefined };
      } else if (!errors.length && d.party && !party) errors.push(`"${d.party}" is not in your ledgers: under "New ledgers" choose the existing ledger, or let it be created under ${sales ? 'Sundry Debtors' : 'Sundry Creditors'}`);
      // duplicates: in this file, and in the books (same document number for the same party and voucher type)
      const key = `${vtype}|${norm(d.party)}|${norm(d.invoice_no)}`;
      if (d.invoice_no) {
        if (seen.has(key)) { action = 'duplicate'; warnings.push(`${isReturn ? 'Note' : 'Invoice'} ${d.invoice_no} of ${d.party} appears twice in this file: only the first is imported`); }
        seen.add(key);
        const inBooks = party && party.id ? await get('SELECT voucher_no FROM vouchers WHERE voucher_type = ? AND reference_no = ? AND party_ledger_id = ? LIMIT 1', [vtype, d.invoice_no, party.id]) : null;
        if (inBooks) { action = 'duplicate'; warnings.push(`Already in the books as ${inBooks.voucher_no}`); }
      }
    } else if (CATEGORIES[category].kind === 'order') {
      // saved to Orders as a DRAFT (Inventory > Orders): never a voucher; it becomes one when the goods are received / invoiced there
      checkDate(d.date);
      const salesOrder = category === 'sales_order';
      const party = d.party || d.gstin ? resolve(d.party, d.gstin, salesOrder ? 'Sundry Debtors' : 'Sundry Creditors') : null;
      if (party && party.id && !d.party) d.party = party.name;
      if (!party && (d.party || d.gstin) && !errors.length) errors.push(`"${d.party || d.gstin}" is not in your ledgers: choose the existing ledger, or let it be created`);
      const wh = await get('SELECT id, name FROM godowns WHERE is_active = 1 ORDER BY id LIMIT 1');
      if (!wh) errors.push('There is no warehouse (godown) to order into: create one in Inventory first');
      const lines = await resolveItems(d.items, { sales: false, errors, warnings, create: true });
      // the GST of the order is what the document shows: none when its items already add up to the total, or the standard rate that
      // makes them add up; otherwise each item's own rate (and the person is told)
      const sub = r2(lines.reduce((t, l) => t + (l.amount != null ? l.amount : (l.quantity || 0) * (l.rate || 0)), 0));
      const docRate = d.total != null && sub ? GST_RATES.find((g) => Math.abs(sub * (1 + g / 100) - d.total) <= 1) : undefined;
      for (const l of lines) if (l.gst_rate == null && docRate != null) l.gst_rate = docRate;
      if (lines.some((l) => l.gst_rate == null)) warnings.push('The GST rate is not on the order: each item’s own GST rate is used');
      if (!errors.length && party) rec.order = { kind: salesOrder ? 'sales' : 'purchase', party: party.name, party_id: party.id || null, party_create: party.create ? party : null, party_gstin: d.gstin || null, warehouse_id: wh.id, warehouse: wh.name, order_date: d.date, reference: d.order_no || null,
        lines: lines.map((l) => ({ stock_item_id: l.stock_item_id, create: l.create, item: l.item, qty: l.quantity, rate: l.rate, discount_pct: l.discount_pct || 0, gst_rate: l.gst_rate })) };
      if (d.order_no) {
        if (await get('SELECT number FROM inv_orders WHERE reference = ? AND kind = ? LIMIT 1', [d.order_no, salesOrder ? 'sales' : 'purchase']).catch(() => null)) { action = 'duplicate'; warnings.push(`Order ${d.order_no} is already in Orders`); }
      }
    } else if (category === 'quotation') {
      // saved into Quotations (status Draft / Sent / Accepted ...): never a voucher, never revenue until it is converted to an invoice
      checkDate(d.date);
      if (!d.party) errors.push('Customer name is missing');
      const taxes = r2((d.cgst || 0) + (d.sgst || 0) + (d.igst || 0));
      let lines = d.items || [];
      let rate = d.gst_rate;
      if (rate == null && taxes && d.taxable) rate = GST_RATES.find((g) => Math.abs(g - taxes / d.taxable * 100) <= 0.15) ?? r2(taxes / d.taxable * 100);
      if (!lines.length && d.taxable != null && !Number.isNaN(d.taxable)) lines = [{ name: `As per quotation ${d.quote_no || ''}`.trim(), qty: 1, rate: d.taxable, discount_pct: 0, amount: d.taxable, gst_rate: rate, unit: '' }];
      if (!lines.length) errors.push('No item lines to quote');
      if (rate == null && lines.some((l) => l.gst_rate == null)) {
        if (d.total != null && d.taxable != null && Math.abs(d.total - d.taxable) < 0.01) rate = 0;
        else if (lines.length) {
          // the lines' total vs the document's total tells the rate when it is not printed
          const sub = lines.reduce((t, l) => t + (l.amount || 0), 0);
          const g = d.total && sub ? GST_RATES.find((x) => Math.abs(sub * (1 + x / 100) - d.total) <= 1) : null;
          if (g != null) rate = g; else { rate = 18; warnings.push('GST rate is not in the document: 18% assumed. Correct it if it is different.'); }
        }
      }
      const party = d.party ? idx.find(d.party, d.gstin) : null;
      const matched = await resolveItems(lines, { sales: true, errors, warnings, create: false }); // linked to stock items when they exist (for the later invoice)
      const body = { date: d.date, expiry_date: d.expiry || undefined, customer_name: d.party, party_ledger_id: party && party.group_name === 'Sundry Debtors' ? party.id : undefined, customer_gstin: d.gstin || '',
        quote_no: d.quote_no || '', status: d.status || 'Draft', reference_no: '', subject: d.narration || '',
        items: lines.map((l, i) => ({ stock_item_id: matched[i] && matched[i].stock_item_id ? matched[i].stock_item_id : undefined, item_name: l.name, hsn_code: l.hsn || '', uom: l.unit || '', quantity: l.qty, rate: l.rate, discount_pct: l.discount_pct || 0, gst_rate: l.gst_rate != null ? l.gst_rate : rate })) };
      if (!errors.length) {
        try {
          const { row } = await require('../modules/quotations/quotationsApi').buildQuotePayload({ ...body, items: body.items.map((x) => ({ ...x })) });
          if (d.total != null && Math.abs(row.total - d.total) > 1) warnings.push(`Worked out total ₹${row.total} differs from the document's ₹${d.total}`);
          rec.quotation = { ...body, total: row.total, taxable: row.taxable_amount, gst: r2(row.cgst + row.sgst + row.igst) };
        } catch (e) { errors.push(e.message); }
      }
      if (d.quote_no) {
        if (seen.has('q|' + d.quote_no)) { action = 'duplicate'; warnings.push(`Quotation ${d.quote_no} appears twice in this file`); }
        seen.add('q|' + d.quote_no);
        const ex = await get('SELECT id, status FROM quotations WHERE quote_no = ?', [d.quote_no]);
        if (ex) { action = 'duplicate'; warnings.push(`Quotation ${d.quote_no} is already in Quotations (${ex.status})`); }
      }
    } else if (['payments', 'receipts'].includes(category)) {
      checkDate(d.date);
      const pay = category === 'payments';
      const named = d.party && !idx.find(d.party) && suggestGroup(d.party);
      const party = d.party ? (named ? findLedger(d.party) : resolve(d.party, null, pay ? 'Sundry Creditors' : 'Sundry Debtors')) : null;
      let via = d.mode ? (idx.find(d.mode) || null) : null;
      const modeGroup = d.mode && !via ? suggestGroup(d.mode) : null;
      if (!via && modeGroup && ['Bank Accounts', 'Cash-in-hand', 'Bank OD A/c'].includes(modeGroup.group)) via = resolve(d.mode, null, null);
      const cashbank = via && (['Bank Accounts', 'Cash-in-hand', 'Bank OD A/c'].includes(via.group_name) || via.create) ? via : /cash/i.test(d.mode || '') ? idx.rows.find((l) => l.group_name === 'Cash-in-hand') : bankL;
      if (!cashbank) errors.push('Choose the bank / cash ledger the money went through');
      if (!errors.length && party) {
        const pName = party.name;
        const cb = { ledger: cashbank.name, ledger_id: cashbank.id, create: cashbank.create ? cashbank : null }, pl = { ledger: pName, ledger_id: party.id, create: party.create ? party : null };
        const lines = pay ? [{ ...pl, debit: d.amount, credit: 0 }, { ...cb, debit: 0, credit: d.amount }] : [{ ...cb, debit: d.amount, credit: 0 }, { ...pl, debit: 0, credit: d.amount }];
        voucher = { voucher_type: pay ? 'Payment' : 'Receipt', date: d.date, reference_no: d.reference || '', narration: d.narration || `${pay ? 'Payment to' : 'Receipt from'} ${pName} (imported from ${docRow.file_name})`, party: pName, party_create: party.create ? party : null, lines };
      } else if (!errors.length && !party) errors.push(`"${d.party}" is not a ledger yet: choose an existing ledger or let it be created`);
      const key = `${category}|${d.date}|${norm(d.party)}|${d.amount}|${norm(d.reference)}`;
      if (seen.has(key)) { action = 'duplicate'; warnings.push('The same payment / receipt appears twice in this file: only the first is imported'); }
      seen.add(key);
      if (party && party.id && d.reference) {
        const inBooks = await get('SELECT v.voucher_no FROM vouchers v WHERE v.voucher_type = ? AND v.reference_no = ? AND v.date = ? AND ABS(v.total_amount - ?) < 0.01 LIMIT 1', [pay ? 'Payment' : 'Receipt', d.reference, d.date, d.amount]);
        if (inBooks) { action = 'duplicate'; warnings.push(`Already in the books as ${inBooks.voucher_no}`); }
      }
    } else if (category === 'transactions' && d.zoho) {
      // an entry of an exported journal (Zoho Books): its accounts mapped to RRE's ledgers, and the voucher it really is
      checkDate(d.date);
      if (!d.date) errors.push('Date is missing');
      const z = d.zoho, T = z.type.toLowerCase();
      const PARTY_ACC = { 'accounts receivable': 'Sundry Debtors', 'unearned revenue': 'Sundry Debtors', 'accounts payable': 'Sundry Creditors', 'prepaid expenses': 'Sundry Creditors' };
      let party = null;
      const mapped = [];
      for (const l of d.lines) {
        const n = norm(l.ledger), net = r2(l.debit - l.credit);
        if (!net) continue;
        let t = null, role = 'other';
        if (PARTY_ACC[n] && z.party && (n !== 'prepaid expenses' || /vendor|payments made|bill/.test(T))) {
          party = party || resolve(z.party, null, PARTY_ACC[n]);
          t = party; role = 'party';
          if (!party) errors.push(`"${z.party}" is not in your ledgers: choose it, or let it be created`);
        } else if (PARTY_ACC[n] && !z.party && n !== 'prepaid expenses') { errors.push(`"${l.ledger}" without a party name in the heading: choose the party ledger`); continue; }
        else if (n === 'cost of goods sold' || n === 'inventory asset') role = 'stock';
        else if (n === 'sales' || n === 'sales income') { t = T === 'credit note' ? (salesRetL || needLedger('Sales Return', 'Sales Accounts', 'a sales return')) : (idx.find('Sales') || salesL || needLedger('Sales', 'Sales Accounts', 'sales')); role = 'base'; }
        else if (/^(output|input)\s+(cgst|sgst|igst|utgst)$/.test(n)) role = 'tax';
        else if ((n === 'other charges' || n === 'other expenses' || n === 'rounding' || n === 'round off') && Math.abs(net) <= 1) { t = roundL || needLedger('Round Off A/c', 'Indirect Expenses', 'rounding'); role = 'round'; }
        else if (/^shipping charges?$/.test(n) && net < 0) { t = idx.find(l.ledger) || idx.rows.find((x) => x.group_name === 'Indirect Incomes' && /shipping|freight|delivery/i.test(x.name)) || needLedger('Shipping Charges', 'Indirect Incomes', 'shipping charged to customers'); role = 'base'; }
        else { t = findLedger(l.ledger); role = 'base'; if (!t) errors.push(`Ledger "${l.ledger}": choose an existing ledger, or the group to create it under ("New ledgers" above)`); }
        mapped.push({ l, t, role, net });
      }
      // Zoho's own stock valuation on a sale (Dr Cost of Goods Sold / Cr Inventory Asset) is left out: RRE values stock itself.
      // On a bill, those accounts are the purchase.
      const stock = mapped.filter((m) => m.role === 'stock');
      if (stock.length && Math.abs(r2(stock.reduce((a, m) => a + m.net, 0))) < 0.01) { for (const m of stock) mapped.splice(mapped.indexOf(m), 1); if (T === 'invoice') warnings.push('Zoho’s cost of goods sold entry is left out: RRE values the stock itself'); }
      else for (const m of stock) { m.t = idx.find('Purchase') || purchL || needLedger('Purchase', 'Purchase Accounts', 'purchases'); m.role = 'base'; }
      // GST: the rate's own ledger, worked out from the amounts in the entry
      const base = Math.abs(r2(mapped.filter((m) => m.role === 'base' && m.t && !['Bank Accounts', 'Cash-in-hand', 'Bank OD A/c'].includes(m.t.group_name)).reduce((a, m) => a + m.net, 0)));
      for (const m of mapped.filter((x) => x.role === 'tax')) {
        const [, io, part0] = /^(output|input)\s+(cgst|sgst|igst|utgst)$/.exec(norm(m.l.ledger)); const part = part0 === 'utgst' ? 'sgst' : part0;
        const full = base ? Math.abs(m.net) / base * 100 * (part === 'igst' ? 1 : 2) : null;
        const std = full != null ? GST_RATES.find((g) => g > 0 && Math.abs(g - full) <= 0.15) : undefined;
        const out = io === 'output';
        m.t = taxLedger(idx, out, part, std != null ? std : null) || needLedger(taxLedgerName(out, part, std != null ? std : null), 'Duties & Taxes', `${part.toUpperCase()}${std != null ? ' at ' + std + '% GST' : ''} in the journal`);
      }
      // one line per ledger (an advance applied to an invoice is the same party on both sides: no entry is needed)
      const key = (t) => (t.id ? 'id:' + t.id : 'new:' + norm(t.name));
      const merged = new Map();
      for (const m of mapped) { if (!m.t) continue; const k = key(m.t); const e = merged.get(k) || { t: m.t, net: 0 }; e.net = r2(e.net + m.net); merged.set(k, e); }
      const linesZ = [...merged.values()].filter((e) => Math.abs(e.net) >= 0.005).map((e) => ({ ledger: e.t.name, ledger_id: e.t.id, create: e.t.create ? e.t : null, debit: e.net > 0 ? e.net : 0, credit: e.net < 0 ? -e.net : 0 }));
      const isCash = (t) => t && (['Bank Accounts', 'Cash-in-hand', 'Bank OD A/c'].includes(t.group_name) || (t.create && [gid('Bank Accounts'), gid('Cash-in-hand'), gid('Bank OD A/c')].includes(t.group_id)));
      const cashNet = r2([...merged.values()].filter((e) => isCash(e.t)).reduce((a, e) => a + e.net, 0));
      const allCash = merged.size > 0 && [...merged.values()].every((e) => isCash(e.t) || Math.abs(e.net) < 0.005);
      const vtype = T === 'invoice' ? 'Sales' : T === 'bill' ? 'Purchase' : T === 'credit note' ? 'Credit Note' : /vendor credit/.test(T) ? 'Debit Note'
        : allCash ? 'Contra' : cashNet > 0 ? 'Receipt' : cashNet < 0 ? 'Payment' : 'Journal';
      d.voucher_type = vtype;
      if (!errors.length && !linesZ.length) { action = 'exists'; warnings.push(`${z.title}: ${party ? 'an amount already received / paid applied to an invoice' : 'nothing to post'} - no entry is needed (the balance is already right)`); }
      else if (!errors.length) {
        const dr = r2(linesZ.reduce((a, l) => a + l.debit, 0)), cr = r2(linesZ.reduce((a, l) => a + l.credit, 0));
        if (dr !== cr) errors.push(`Debits ₹${dr} and credits ₹${cr} are not equal`);
        else {
          const pLine = party && linesZ.find((l) => (party.id ? l.ledger_id === party.id : norm(l.ledger) === norm(party.name)));
          voucher = { voucher_type: vtype, voucher_no: null, date: d.date, reference_no: z.number || '', narration: `${z.title} (imported from ${docRow.file_name})`, lines: linesZ,
            party: party ? party.name : undefined, party_create: party && party.create ? party : null,
            bill: ['Sales', 'Purchase', 'Credit Note', 'Debit Note'].includes(vtype) && pLine && z.number ? { ref: z.number, amount: pLine.debit || pLine.credit } : undefined,
            bill_against: ['Receipt', 'Payment'].includes(vtype) && pLine && z.number && /invoice payment|payments made|bill payment/.test(T) ? { ref: z.number, amount: pLine.debit || pLine.credit } : undefined };
        }
      }
      if (z.number || d.date) {
        const k = `${vtype}|${d.date}|${z.number}|${norm(z.party)}|${r2(d.lines.reduce((a, l) => a + l.debit, 0))}`;
        if (seen.has(k)) { action = 'duplicate'; warnings.push('The same entry appears twice in this file: only the first is imported'); }
        seen.add(k);
        if (z.number && voucher && await get('SELECT id FROM vouchers WHERE voucher_type = ? AND reference_no = ? AND date = ? LIMIT 1', [vtype, z.number, d.date])) { action = 'duplicate'; warnings.push(`Already in the books (${vtype} ${z.number} of ${d.date})`); }
      }
    } else if (category === 'transactions') {
      checkDate(d.date);
      if (!d.date) errors.push('Date is missing');
      if (!d.lines.length) errors.push('No ledger lines');
      const type = d.voucher_type || settings.default_voucher_type || 'Journal';
      if (!d.voucher_type) warnings.push(`No voucher type in the file: posted as ${type}`);
      // a Day Book exported one line per voucher (Tally): the party / account and its amount; the other side is what the type says
      const COUNTER = { Sales: () => salesL || needLedger('Sales', 'Sales Accounts', 'sales'), Purchase: () => purchL || needLedger('Purchase', 'Purchase Accounts', 'purchases'),
        Receipt: () => bankL, Payment: () => bankL, 'Credit Note': () => salesRetL || needLedger('Sales Return', 'Sales Accounts', 'a sales return'), 'Debit Note': () => purchRetL || needLedger('Purchase Return', 'Purchase Accounts', 'a purchase return') };
      let partyOf = null;
      if (d.lines.length === 1 && COUNTER[type] && (d.lines[0].debit || d.lines[0].credit)) {
        const one = d.lines[0], other = COUNTER[type]();
        if (!other) errors.push(`Choose the bank / cash ledger for this ${type.toLowerCase()} ("Bank / cash ledger" above)`);
        else {
          const amt = one.debit || one.credit;
          d.lines = [one, { ledger: other.name, debit: one.debit ? 0 : amt, credit: one.debit ? amt : 0, _counter: other }];
          partyOf = ['Sales', 'Receipt', 'Credit Note'].includes(type) ? 'Sundry Debtors' : 'Sundry Creditors';
          if (type === 'Sales' || type === 'Purchase') warnings.push(`A Day Book line has no GST break-up: the full ₹${amt} is posted to ${other.name}. Import the ${type} Register for GST.`);
          if ((type === 'Receipt' || type === 'Payment') && !settings.bank_ledger_id) warnings.push(`Through ${other.name} (the file does not say the bank / cash): change it above if different`);
        }
      }
      const dr = r2(d.lines.reduce((t, l) => t + l.debit, 0)), cr = r2(d.lines.reduce((t, l) => t + l.credit, 0));
      if (dr !== cr) errors.push(`Debits ₹${dr} and credits ₹${cr} are not equal`);
      if (d.lines.length < 2) errors.push('A voucher needs at least two ledger lines');
      const lines = d.lines.map((l, i) => { const led = l._counter || (i === 0 && partyOf ? resolve(l.ledger, null, suggestGroup(l.ledger) ? null : partyOf) : resolve(l.ledger, null, null)); return { ledger: led ? led.name : l.ledger, ledger_id: led && led.id, create: led && led.create ? led : null, debit: l.debit, credit: l.credit, missing: !led }; });
      for (const l of lines) if (l.missing) errors.push(`Ledger "${l.ledger}" does not exist: choose an existing ledger or create it`);
      if (!errors.length) voucher = { voucher_type: type, voucher_no: d.voucher_no || null, date: d.date, reference_no: d.voucher_no || '', narration: d.narration || `Imported from ${docRow.file_name}`, lines };
      if (d.voucher_no) {
        if (seen.has(d.voucher_no)) { action = 'duplicate'; warnings.push(`Voucher ${d.voucher_no} appears twice in this file`); }
        seen.add(d.voucher_no);
        if (await get('SELECT id FROM vouchers WHERE voucher_no = ?', [d.voucher_no])) { action = 'duplicate'; warnings.push(`Voucher number ${d.voucher_no} is already in the books`); }
      }
    } else if (category === 'party_list') {
      const kind = d.kind || settings.party_kind || 'customer';
      const ex = idx.find(d.name, d.gstin);
      if (ex) { action = 'exists'; warnings.push(`Already a ledger (${ex.name}, ${ex.group_name}): left unchanged`); }
      if (seen.has(norm(d.name))) { action = 'duplicate'; warnings.push('Appears twice in this file'); }
      seen.add(norm(d.name));
      voucher = null; rec.master = { kind, ...d };
    } else if (category === 'stock_statement') {
      const ex = await get('SELECT id, name, opening_qty FROM stock_items WHERE LOWER(name) = LOWER(?)', [d.name]);
      if (ex) { action = 'exists'; warnings.push(`Already a stock item (${ex.name}): quantity not changed. Use a stock adjustment to correct stock.`); }
      if (d.rate == null && !errors.length) warnings.push('No rate: opening value is 0');
      if (seen.has(norm(d.name))) { action = 'duplicate'; warnings.push('Appears twice in this file'); }
      seen.add(norm(d.name));
      rec.master = d;
    } else if (category === 'bank_statement') {
      checkDate(d.date);
    } else if (category === 'gstr2b') {
      // a supplier's invoice as the GST portal shows it: matched with your purchase vouchers (see the summary), never posted
      if (d.date) checkDate(d.date);
      if (!d.gstin) errors.push('Supplier GSTIN is missing');
      if (!d.invoice_no) errors.push('Invoice number is missing');
      if (d.taxable == null) errors.push('Taxable value is missing');
    } else if (category === 'gst_report') {
      // compared as a whole with the GST in the books for the same month (summary.gst_compare)
    } else if (CATEGORIES[category].kind === 'report') {
      // compared with the books (closing balance of the ledger of the same name), never posted
      const l = idx.find(d.name);
      if (!d.total_row && l) {
        const b = await get("SELECT (CASE WHEN l.opening_balance_type = 'Cr' THEN -1 ELSE 1 END) * COALESCE(l.opening_balance, 0) + COALESCE((SELECT SUM(debit_amount - credit_amount) FROM ledger_entries e WHERE e.ledger_id = l.id), 0) AS b FROM ledgers l WHERE l.id = ?", [l.id]);
        const mine = r2(b.b), theirs = r2((d.debit || 0) - (d.credit || 0));
        rec.compare = { ledger: l.name, in_books: mine, in_file: theirs, difference: r2(theirs - mine) };
      } else if (!d.total_row) rec.compare = { ledger: null, in_file: r2((d.debit || 0) - (d.credit || 0)), note: 'no ledger of this name in the books' };
    }
    } catch (e) { errors.push(`This row could not be read (${e.message}): correct it or leave it out`); voucher = null; }
    const status = errors.length ? 'error' : action === 'duplicate' ? 'duplicate' : action === 'exists' ? 'exists' : CATEGORIES[category].kind === 'report' ? 'reference' : 'ok';
    out.push({ n: rec.n, sheet: rec.sheet, row: rec.row, data: d, edited: !!rec.edited, status, errors, warnings, voucher, master: rec.master || null, quotation: rec.quotation || null, order: rec.order || null, compare: rec.compare || null });
  }

  // summary for the preview
  const kind = CATEGORIES[category].kind;
  const ok = out.filter((r) => r.status === 'ok');
  const sumLines = (rs, k) => r2(rs.reduce((t, r) => t + (r.voucher ? r.voucher.lines.reduce((s, l) => s + (l[k] || 0), 0) : 0), 0));
  const inv = out.filter((r) => r.data && r.data.total != null);
  const summary = {
    records: out.length, valid: ok.length, errors: out.filter((r) => r.status === 'error').length, duplicates: out.filter((r) => r.status === 'duplicate').length, existing: out.filter((r) => r.status === 'exists').length,
    total_debit: sumLines(ok, 'debit'), total_credit: sumLines(ok, 'credit'),
    gst: r2(out.reduce((t, r) => t + (r.data ? (r.data.cgst || 0) + (r.data.sgst || 0) + (r.data.igst || 0) : 0), 0)),
    sales_total: r2(ok.filter((r) => r.voucher && r.voucher.voucher_type === 'Sales').reduce((t, r) => t + (r.voucher.bill ? r.voucher.bill.amount : 0), 0)),
    purchase_total: r2(ok.filter((r) => r.voucher && r.voucher.voucher_type === 'Purchase').reduce((t, r) => t + (r.voucher.bill ? r.voucher.bill.amount : 0), 0)),
    quotation_total: r2(ok.reduce((t, r) => t + (r.quotation ? r.quotation.total : 0), 0)),
    item_lines: ok.reduce((t, r) => t + (r.voucher && r.voucher.inventory ? r.voucher.inventory.length : 0), 0),
    payments_to_record: ok.filter((r) => r.voucher && r.voucher.payment).length,
    invoice_total: r2(inv.reduce((t, r) => t + (r.data.total || 0), 0)),
    missing_fields: [...new Set(out.flatMap((r) => r.errors.filter((e) => /missing|could not be read|not on the document/i.test(e)).map((e) => e.replace(/ \(.*$/, '').replace(/:.*$/, ''))))],
    missing_date: out.filter((r) => r.data && ('date' in r.data) && !r.data.date).length,
    needs_review: out.filter((r) => r.status === 'error').length,
    destinations: destinationsOf(category, out),
    report_debit: kind === 'report' ? r2(out.filter((r) => !r.data.total_row).reduce((t, r) => t + (r.data.debit || 0), 0)) : undefined,
    report_credit: kind === 'report' ? r2(out.filter((r) => !r.data.total_row).reduce((t, r) => t + (r.data.credit || 0), 0)) : undefined,
    differences: kind === 'report' ? out.filter((r) => r.compare && r.compare.difference && Math.abs(r.compare.difference) >= 0.01).length : undefined
  };
  if (category === 'gstr2b') {
    const g = await gstr2bRun(out.filter((r) => r.status === 'ok'), settings.period);
    summary.gst2b = g ? { period: g.period, ...g.result.summary } : null;
  }
  if (category === 'gst_report') {
    summary.gst_compare = await gstCompare(out, extraction.doc, settings.period);
    summary.differences = summary.gst_compare.sides.reduce((t, s) => t + Object.values(s.difference).filter((x) => Math.abs(x) >= 1).length, 0);
  }
  if (kind === 'bank_statement' || category === 'bank_statement') { summary.withdrawals = r2(out.reduce((t, r) => t + (r.data.withdrawal || 0), 0)); summary.deposits = r2(out.reduce((t, r) => t + (r.data.deposit || 0), 0)); }
  return {
    category, category_label: CATEGORIES[category].label, kind, summary, records: out,
    unknown_items: [...unknownItems.values()],
    unknown_ledgers: [...unknown.values()].map((u) => ({ ...u, suggest_group_id: gid(u.suggest) || null })),
    new_ledgers: [...made.values()].filter((m) => m.group_id).map((m) => ({ name: m.name, group: m.group, why: m.why, records: m.records })),
    columns: built.meta.headers.map((h, i) => ({ index: i, header: h, field: built.meta.fields[i] || null })),
    totals_in_file: built.meta.totals_in_file || [],
    defaults: { sales_ledger: salesL ? { id: salesL.id, name: salesL.name } : null, purchase_ledger: purchL ? { id: purchL.id, name: purchL.name } : null, bank_ledger: bankL ? { id: bankL.id, name: bankL.name } : null,
      expense_ledger: category === 'expense_bill' ? (() => { const l = out.map((r) => r.voucher && r.voucher.lines[0]).find(Boolean); const x = l && idx.rows.find((y) => y.id === l.ledger_id); return x ? { id: x.id, name: x.name } : null; })() : undefined,
      expense_ledgers: category === 'expense_bill' ? idx.rows.filter((l) => ['Indirect Expenses', 'Direct Expenses'].includes(l.group_name)).map((l) => ({ id: l.id, name: l.name })) : undefined }
  };
}

/** the parts of RRE a document's records end up in (all from the same posted vouchers: nothing is a separate copy) */
function destinationsOf(category, out) {
  // the vouchers the records become - also those still waiting for a correction (the person sees where they will go)
  const DEFAULT_TYPE = { sales_register: 'Sales', sales_invoice: 'Sales', purchase_register: 'Purchase', purchase_invoice: 'Purchase', expense_bill: 'Purchase', payments: 'Payment', receipts: 'Receipt' };
  const vt = new Set(out.map((r) => (r.voucher && r.voucher.voucher_type) || (r.data && r.data.voucher_type) || DEFAULT_TYPE[category]).filter(Boolean));
  const stock = out.some((r) => r.voucher && r.voucher.inventory && r.voucher.inventory.length);
  const gst = out.some((r) => (r.data && ((r.data.cgst || 0) + (r.data.sgst || 0) + (r.data.igst || 0)) > 0) || (r.voucher && r.voucher.lines.some((l) => /^(output|input)\s+(cgst|sgst|igst)/i.test(l.ledger))));
  const D = [];
  if (vt.has('Sales')) D.push('Sales vouchers', 'Customer ledgers', 'Outstanding receivables');
  if (vt.has('Purchase')) D.push(category === 'expense_bill' ? 'Expense ledger' : 'Purchase vouchers', 'Supplier ledgers', 'Outstanding payables');
  if (vt.has('Credit Note')) D.push('Credit notes (sales returns)', 'Customer ledgers');
  if (vt.has('Debit Note')) D.push('Debit notes (purchase returns)', 'Supplier ledgers');
  if (vt.has('Receipt') || vt.has('Payment')) D.push(vt.has('Receipt') ? 'Receipts' : 'Payments', 'Party ledgers', 'Cash / bank book');
  if (vt.has('Journal') || vt.has('Contra')) D.push('Journal / contra vouchers');
  if (vt.size) D.push('Day Book');
  if (stock) D.push('Stock (inventory) records');
  if (gst && vt.size) D.push(['Sales', 'Credit Note'].some((t) => vt.has(t)) ? 'GST reports (GSTR-1, GSTR-3B output tax)' : 'GST reports (input tax credit, GSTR-3B)');
  if ([...vt].some((t) => ['Sales', 'Purchase', 'Credit Note', 'Debit Note'].includes(t)) || (category === 'transactions' && vt.size)) D.push('Profit & Loss', 'Balance Sheet');
  const kind = CATEGORIES[category] && CATEGORIES[category].kind;
  if (kind === 'order') D.push(category === 'sales_order' ? 'Sales orders (draft)' : 'Purchase orders (draft)');
  if (category === 'quotation') D.push('Quotations');
  if (category === 'bank_statement') D.push('Bank reconciliation');
  if (category === 'party_list') D.push('Customer / supplier ledgers');
  if (category === 'stock_statement') D.push('Stock items');
  if (category === 'gstr2b') D.push('GST Portal (GSTR-2B reconciliation)');
  if (kind === 'report') D.push('Compared with your books (nothing posted)');
  return [...new Set(D)];
}

// ------------------------------------------------------------------------------------------------ GST files go to GST
/** the month a set of invoice dates belongs to, when they are all in one month */
const oneMonth = (dates) => { const m = [...new Set(dates.filter(Boolean).map((x) => String(x).slice(0, 7)))]; return m.length === 1 ? m[0] : null; };
const MONTH_NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
/** "GSTR-1 Summary April 2026", "Return period: 04-2026", "042026" -> 2026-04 */
function periodFromText(text) {
  const t = String(text || '').slice(0, 1500).toLowerCase();
  let m = new RegExp(`\\b(${MONTH_NAMES.map((x) => x.slice(0, 3)).join('|')})[a-z]*[\\s,'-]*(20\\d\\d)\\b`).exec(t);
  if (m) return `${m[2]}-${String(MONTH_NAMES.findIndex((x) => x.startsWith(m[1])) + 1).padStart(2, '0')}`;
  m = /\b(?:period|month)[^0-9]{0,20}(0[1-9]|1[0-2])[-/ ]?(20\d\d)\b/.exec(t);
  return m ? `${m[2]}-${m[1]}` : null;
}
/** GSTR-2B lines -> the GST Portal's reconciliation with the purchase vouchers (reads only) */
async function gstr2bRun(records, period) {
  if (!records.length) return null;
  const q = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
  const csv = ['gstin,invoice_no,date,supplier,taxable,igst,cgst,sgst,cess']
    .concat(records.map((r) => [r.data.gstin, r.data.invoice_no, r.data.date || '', r.data.party || '', r.data.taxable || 0, r.data.igst || 0, r.data.cgst || 0, r.data.sgst || 0, r.data.cess || 0].map(q).join(','))).join('\n');
  const per = period || oneMonth(records.map((r) => r.data.date));
  const result = await require('./gstTools').reconcileGstr2b(csv, 'csv', { period: per || undefined });
  return { period: per, result };
}
async function commitGstr2b(d, p, settings, user) {
  const take = p.records.filter((r) => r.status === 'ok');
  if (!take.length) throw bad(400, 'Nothing to reconcile: no valid invoice line in this file.', { preview: p });
  const g = await gstr2bRun(take, settings.period);
  const saved = await run('INSERT INTO gst_recon_runs (created_by, period, source_name, summary, result) VALUES (?, ?, ?, ?, ?)',
    [userName(user), g.period || null, d.file_name.slice(0, 120), JSON.stringify(g.result.summary), JSON.stringify(g.result)]);
  await require('./auth').logActivity({ user, action: 'GSTR2B_RECONCILE', entity: 'gst', entityId: saved.lastID, details: { ...g.result.summary, from_import: d.id } });
  const ex = JSON.parse(d.extraction);
  const rejected = p.records.filter((r) => r.status !== 'ok').map((r) => ({ n: r.n, row: r.row, status: r.status, reason: r.errors.concat(r.warnings).join('; ') || r.status }));
  const result = { id: d.id, file_name: d.file_name, file_info: fileInfo(d, ex), category: p.category, category_label: p.category_label, kind: p.kind,
    records: p.records.length, valid: take.length, duplicates: 0, imported: take.length, imported_ns: take.map((r) => String(r.n)), rejected: rejected.length, rejected_records: rejected,
    created: { gst_run: { id: saved.lastID, period: g.period, summary: g.result.summary } }, totals: { debit: 0, credit: 0, gst: r2(take.reduce((t, r) => t + (r.data.igst || 0) + (r.data.cgst || 0) + (r.data.sgst || 0), 0)) }, summary: p.summary };
  await run('UPDATE import_documents SET status = ?, imported = ?, rejected = ?, result = ?, imported_by = ?, imported_at = CURRENT_TIMESTAMP, error = NULL WHERE id = ?',
    ['imported', take.length, rejected.length, JSON.stringify(result), userName(user), d.id]);
  return result;
}
/** a GSTR-1 / GSTR-3B summary against the GST in the books for the same month: outward supplies and input tax credit */
async function gstCompare(records, doc, period) {
  const per = period || periodFromText(`${doc.sheets.map((s) => s.name).join(' ')}\n${doc.text}`);
  const { taxKind } = require('./gstTools');
  const blank = () => ({ taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 });
  const file = { outward: blank(), input: blank() }, seen = { outward: false, input: false };
  for (const r of records) {
    const d = r.data; if (!d || d.total_row) continue;
    const side = /\b(itc|input|inward|purchases?|eligible|2b|2a|reverse charge|rcm)\b/i.test(d.name) ? 'input' : 'outward';
    seen[side] = true;
    for (const k of Object.keys(file[side])) file[side][k] = r2(file[side][k] + (d[k] || 0));
  }
  const where = per ? ' AND substr(v.date, 1, 7) = ?' : '', args = per ? [per] : [];
  const books = { outward: blank(), input: blank() };
  for (const x of await all(`SELECT l.name, SUM(e.credit_amount - e.debit_amount) s FROM ledger_entries e JOIN vouchers v ON v.id = e.voucher_id JOIN ledgers l ON l.id = e.ledger_id
      JOIN account_groups g ON g.id = l.group_id WHERE g.name = 'Duties & Taxes'${where} GROUP BY l.name`, args)) {
    const k = taxKind(x.name); if (!k) continue;
    if (/^output/i.test(x.name)) books.outward[k] = r2(books.outward[k] + Number(x.s || 0));
    else if (/^input/i.test(x.name)) books.input[k] = r2(books.input[k] - Number(x.s || 0));
  }
  const taxable = async (group, sign) => r2(Number((await get(`SELECT COALESCE(SUM(e.credit_amount - e.debit_amount), 0) s FROM ledger_entries e JOIN vouchers v ON v.id = e.voucher_id JOIN ledgers l ON l.id = e.ledger_id
      JOIN account_groups g ON g.id = l.group_id WHERE g.name = ?${where}`, [group, ...args])).s) * sign);
  books.outward.taxable = await taxable('Sales Accounts', 1);
  books.input.taxable = await taxable('Purchase Accounts', -1);
  const LABEL = { outward: 'Outward supplies (GSTR-1 / GSTR-3B table 3.1)', input: 'Input tax credit (GSTR-3B table 4)' };
  const sides = ['outward', 'input'].filter((s) => seen[s]).map((s) => ({ side: s, label: LABEL[s], in_file: file[s], in_books: books[s],
    difference: Object.fromEntries(Object.keys(file[s]).map((k) => [k, r2(file[s][k] - books[s][k])])) }));
  return { period: per, sides, note: per ? null : 'The return period was not found in the file: compared with all dates in the books. Choose the month to compare one month.' };
}

// ------------------------------------------------------------------------------------------------ storage, preview, commit
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const userName = (u) => (u && (u.username || u.full_name)) || 'unknown';

/**
 * A GSTR-2B / 2A JSON downloaded from the GST portal, laid out as the same table as its Excel version (so it is read, previewed and
 * reconciled the same way). Any other JSON file is refused with a clear reason. Not JSON -> null (the normal reader takes it).
 */
function portalJson(buffer, name) {
  const looksJson = /\.json$/i.test(name) || buffer[0] === 0x7b;
  if (!looksJson) return null;
  let j;
  try { j = JSON.parse(buffer.toString('utf8').replace(/^﻿/, '')); } catch (e) { if (/\.json$/i.test(name)) throw bad(415, 'This JSON file could not be read.'); return null; }
  let parsed;
  try { parsed = require('./gstTools').parseGstr2b(j, 'json'); } catch (e) { throw bad(415, `Only a GSTR-2B / GSTR-2A JSON downloaded from the GST portal can be imported as JSON (${e.message}).`); }
  const header = ['GSTIN of supplier', 'Trade/Legal name', 'Invoice number', 'Invoice date', 'Taxable value', 'Integrated tax', 'Central tax', 'State/UT tax', 'Cess'];
  const rows = parsed.rows.map((r) => [r.gstin, r.supplier || '', r.invoice_no, r.date || '', r.taxable, r.igst, r.cgst, r.sgst, r.cess]);
  const period = (j && (j.data && j.data.rtnprd || j.rtnprd)) || '';
  return { kind: 'json', sheets: [{ name: 'GSTR-2B (GST portal JSON)', rows: [header, ...rows] }], text: `GSTR-2B downloaded from the GST portal${period ? ' for return period ' + period : ''}`,
    pages: 1, needs_ocr: false, truncated: false, ocr_confidence: null,
    warnings: parsed.skipped && parsed.skipped.cdnr ? [`${parsed.skipped.cdnr} supplier(s) with credit / debit notes in the file: only invoices are reconciled.`] : [] };
}

async function upload({ buffer, fileName, mime }, user) {
  if (!buffer || !buffer.length) throw bad(400, 'The file is empty.');
  const name = String(fileName || 'document').replace(/[\\/\x00-\x1f]/g, '_').slice(0, 180);
  const doc = portalJson(buffer, name) || await readDocument(buffer, name); // throws a readable error for an unsupported / damaged file
  const company = (await get('SELECT gstin, name FROM company_info LIMIT 1')) || {};
  doc.file_name = name;
  const classification = classify(doc, company);
  const hash = sha256(buffer);
  const prior = await get("SELECT id, status, imported_at FROM import_documents WHERE sha256 = ? ORDER BY id DESC LIMIT 1", [hash]);
  doc.file_name = name;
  const extraction = { doc, classification, tableLike: !!doc.sheets.find((s) => findTable(s.rows, classification.category)) && !SINGLE_DOC.test(classification.category || '') };
  const status = doc.needs_ocr ? 'needs_ocr' : 'read';
  const id = await require('./tx').withTransaction(async () => {
    const r = await run(`INSERT INTO import_documents (file_name, mime, kind, size, sha256, category, status, extraction, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [name, String(mime || '').slice(0, 100) || null, doc.kind, buffer.length, hash, classification.category, status, JSON.stringify(extraction), userName(user)]);
    await run('INSERT INTO import_document_data (document_id, data) VALUES (?, ?)', [r.lastID, buffer]);
    return r.lastID;
  });
  return { id, file_name: name, kind: doc.kind, pages: doc.pages, needs_ocr: doc.needs_ocr, status, classification, warnings: doc.warnings, already_imported: prior && prior.status === 'imported' ? { id: prior.id, at: prior.imported_at } : null };
}

async function loadDoc(id) {
  const d = await get('SELECT * FROM import_documents WHERE id = ?', [id]);
  if (!d) throw bad(404, 'Import document not found.');
  return d;
}

/** Scanned PDF: the text of one page, read by the OCR (the browser renders the page; core/ocr.js reads the image). */
async function addOcrPage(id, page, imageBuffer) {
  const d = await loadDoc(id);
  if (d.status === 'imported') throw bad(409, 'This document was already imported.');
  const ocr = require('./ocr');
  const r = await ocr.recognise(imageBuffer);
  const ex = JSON.parse(d.extraction);
  if (page > ex.doc.pages) throw bad(400, `This document has ${ex.doc.pages} page(s).`);
  ex.doc.sheets[page - 1] = require('./docRead').ocrSheet(`Page ${page} (OCR)`, r);
  ex.doc.ocr_pages = Object.assign(ex.doc.ocr_pages || {}, { [page]: Math.round(r.confidence || 0) });
  const done = Object.keys(ex.doc.ocr_pages).length;
  if (done >= ex.doc.pages) {
    ex.doc.text = ex.doc.sheets.map((s) => (s.rows || []).map((rw) => rw.join('  ')).join('\n')).join('\n');
    ex.doc.ocr_confidence = Math.round(Object.values(ex.doc.ocr_pages).reduce((a, b) => a + b, 0) / done);
    const company = (await get('SELECT gstin, name FROM company_info LIMIT 1')) || {};
    ex.classification = classify(ex.doc, company);
    ex.tableLike = !!ex.doc.sheets.find((s) => findTable(s.rows || [], ex.classification.category)) && !SINGLE_DOC.test(ex.classification.category || '');
    ex.doc.warnings = (ex.doc.warnings || []).concat(`Read with OCR (average confidence ${ex.doc.ocr_confidence}%). Check every figure in the preview.`);
  }
  await run('UPDATE import_documents SET extraction = ?, status = ?, category = ? WHERE id = ?', [JSON.stringify(ex), done >= ex.doc.pages ? 'read' : 'needs_ocr', ex.classification.category, id]);
  return { page, pages: ex.doc.pages, done, confidence: Math.round(r.confidence || 0), classification: done >= ex.doc.pages ? ex.classification : null };
}

/** what was read from the file: type, pages / sheets, rows */
function fileInfo(d, ex) {
  const sheets = (ex.doc.sheets || []).filter(Boolean);
  return { kind: d.kind, size: d.size, pages: ex.doc.pages || null, sheets: d.kind === 'pdf' || d.kind === 'image' ? [] : sheets.map((s) => s.name),
    rows: sheets.reduce((t, s) => t + (s.rows || []).filter((r) => (r || []).some((c) => c !== '' && c != null)).length, 0), ocr_confidence: ex.doc.ocr_confidence || null, truncated: !!ex.doc.truncated };
}

async function preview(id, settings = {}) {
  const d = await loadDoc(id);
  if (d.status === 'needs_ocr') throw bad(409, 'The scanned pages are still being read (OCR).');
  const ex = JSON.parse(d.extraction);
  const merged = { ...(d.settings ? JSON.parse(d.settings) : {}), ...settings };
  // read again with today's rules (a file uploaded before a layout was understood is recognised now); the person's own choice of type wins
  if (ex.doc && ex.doc.sheets && !ex.doc.needs_ocr) {
    try {
      ex.doc.file_name = ex.doc.file_name || d.file_name;
      const again = classify(ex.doc, (await get('SELECT gstin, name FROM company_info LIMIT 1')) || {});
      if (again.category && again.category !== (ex.classification || {}).category) { ex.classification = again; ex.tableLike = !!ex.doc.sheets.find((s) => findTable(s.rows || [], again.category)) && !SINGLE_DOC.test(again.category); }
    } catch (e) { /* keep what was read at upload */ }
  }
  const p = await evaluate(d, ex, merged);
  const review = p.records.filter((r) => r.status === 'error').length;
  const st = ['read', 'draft', 'needs_review'].includes(d.status) ? (!p.category || review ? 'needs_review' : 'draft') : d.status;
  await run('UPDATE import_documents SET settings = ?, category = ?, detected = ?, status = ? WHERE id = ?', [JSON.stringify(merged), p.category, p.records.length, st, id]);
  d.status = st;
  const prior = await get("SELECT id, imported_at FROM import_documents WHERE sha256 = ? AND status = 'imported' AND id <> ? ORDER BY id DESC LIMIT 1", [d.sha256, id]);
  return { id: d.id, file_name: d.file_name, kind: d.kind, status: d.status, file_info: fileInfo(d, ex), classification: ex.classification, warnings: ex.doc.warnings || [], already_imported: prior ? { id: prior.id, at: prior.imported_at } : null,
    categories: Object.entries(CATEGORIES).map(([k, v]) => ({ id: k, label: v.label, kind: v.kind })), settings: merged, ...p };
}

const committing = new Set(); // one import at a time per document (a double click waits for nothing: it is refused)
async function commit(id, settings = {}, user) {
  const key = `${require('./db').getCompanyNumber()}:${id}`;
  if (committing.has(key)) throw bad(409, 'This document is being imported right now.');
  committing.add(key);
  try { return await commitOnce(id, settings, user); } finally { committing.delete(key); }
}
async function commitOnce(id, settings = {}, user) {
  const d = await loadDoc(id);
  const before = d.status === 'imported' ? JSON.parse(d.result || '{}') : null;
  // a retry / second click returns the first result; "continue" imports the rows corrected after the first import
  if (before && !settings.continue) return { ...before, replayed: true };
  const done = new Set((before && before.imported_ns || []).map(String));
  const p = await preview(id, settings);
  if (!p.category) throw bad(400, 'Choose what kind of document this is.');
  if (p.kind === 'report') throw bad(400, `A ${p.category_label.split(' (')[0].toLowerCase()} is a report: it is compared with the books and never turned into vouchers.`);
  if (p.kind === 'gst2b') return commitGstr2b(d, p, settings, user);
  // an order is created by whoever may post the sales / purchase it leads to
  if (p.kind === 'order' && !(require('./db').getRolePermissions((user && user.role) || 'Owner').allowedVoucherTypes || []).includes(p.category === 'sales_order' ? 'Sales' : 'Purchase')) throw bad(403, 'Your role may not create orders.');
  const only = Array.isArray(settings.only) ? new Set(settings.only.map(String)) : null; // the records the person kept (default: every valid one)
  const take = p.records.filter((r) => r.status === 'ok' && !done.has(String(r.n)) && (!only || only.has(String(r.n))));
  // records that need no entry (already in the books, or an advance applied to an invoice) are not "rejected"
  const notTaken = p.records.filter((r) => !take.includes(r) && !done.has(String(r.n)));
  const noEntry = notTaken.filter((r) => r.status === 'exists').length;
  const rejected = notTaken.filter((r) => r.status !== 'exists').map((r) => ({ n: r.n, row: r.row, status: r.status, reason: r.errors.concat(r.warnings).join('; ') || (only && !only.has(String(r.n)) ? 'left out by you' : '') }));
  if (!take.length) throw bad(400, 'Nothing to import: no valid record is selected.', { preview: p });
  // the role may post these voucher types?
  const perms = require('./db').getRolePermissions((user && user.role) || 'Owner');
  for (const r of take) for (const t of [r.voucher && r.voucher.voucher_type, r.voucher && r.voucher.payment && r.voucher.payment.voucher_type].filter(Boolean)) if (!(perms.allowedVoucherTypes || []).includes(t)) throw bad(403, `Your role may not post ${t} vouchers.`);

  const { postVoucher } = require('./voucherService');
  const created = { vouchers: [], ledgers: [], parties: [], items: [], quotations: [], payments: [], orders: [], bank_import: null };
  const groupId = async (name) => (await get('SELECT id FROM account_groups WHERE name = ?', [name]) || {}).id;
  if (p.category === 'bank_statement') {
    // the statement goes to bank reconciliation (it never posts vouchers): bankTools reads it as CSV
    const bankId = parseInt(settings.bank_ledger_id || (p.defaults.bank_ledger && p.defaults.bank_ledger.id), 10);
    const q = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const csv = ['Date,Description,Reference,Withdrawal,Deposit,Balance'].concat(take.map((r) => [r.data.date, r.data.description, r.data.reference, r.data.withdrawal || '', r.data.deposit || '', r.data.balance ?? ''].map(q).join(','))).join('\n');
    const bank = require('./bankTools');
    const imp = await bank.importStatement({ bank_ledger_id: bankId, content: csv, filename: d.file_name }, user);
    created.bank_import = imp;
    // match against the vouchers already in the books: only suggestions; nothing is cleared or posted until the person confirms in Banking
    try { const m = await bank.suggestMatches(imp.import_id); created.bank_matching = { import_id: imp.import_id, bank_ledger_id: bankId, suggested: m.suggestions.length, high_confidence: m.suggestions.filter((x) => x.confidence === 'high').length, new_lines: m.unmatched_bank_lines.length }; } catch (e) { created.bank_matching = { import_id: imp.import_id, bank_ledger_id: bankId, error: e.message }; }
  } else {
    await require('./tx').withTransaction(async () => {
      const made = new Map(); // ledger names created in this import -> id
      const ensureLedger = async (name, group_id, extra = {}) => {
        const k = require('./invoiceExtract').companyKey(name) || norm(name); if (made.has(k)) return made.get(k);
        const ex = await get('SELECT id FROM ledgers WHERE LOWER(name) = LOWER(?)', [name]) || (extra.gstin ? await get("SELECT id FROM ledgers WHERE UPPER(REPLACE(gstin, ' ', '')) = ?", [String(extra.gstin).toUpperCase()]) : null)
          || (await all('SELECT id, name FROM ledgers')).filter((l) => (require('./invoiceExtract').companyKey(l.name) || norm(l.name)) === k).reduce((a, l, i, arr) => (arr.length === 1 ? l : a), null);
        if (ex) { made.set(k, ex.id); return ex.id; }
        const g = await get('SELECT id, name FROM account_groups WHERE id = ?', [group_id]); if (!g) throw bad(400, `Choose a valid group for the new ledger "${name}".`);
        const r = await run('INSERT INTO ledgers (name, group_id, opening_balance, opening_balance_type, gstin, state, state_code) VALUES (?, ?, 0, ?, ?, ?, ?)',
          [name, g.id, ['Sundry Creditors', 'Duties & Taxes'].includes(g.name) || /income|sales/i.test(g.name) ? 'Cr' : 'Dr', extra.gstin || null, extra.state || null, extra.gstin ? String(extra.gstin).slice(0, 2) : null]);
        made.set(k, r.lastID); created.ledgers.push({ id: r.lastID, name, group: g.name }); return r.lastID;
      };
      const madeItems = new Map();
      // a stock item: the existing one of that name, or a new one (group "Imported Items"; an opening quantity only from a stock statement)
      const ensureItem = async (m, { qty = 0, rate = 0 } = {}) => {
        const k = norm(m.name); if (madeItems.has(k)) return madeItems.get(k);
        const ex = await get('SELECT id FROM stock_items WHERE LOWER(name) = LOWER(?)', [m.name]); if (ex) { madeItems.set(k, ex.id); return ex.id; }
        let uom = m.unit ? await get('SELECT id FROM units_of_measure WHERE LOWER(symbol) = LOWER(?) OR LOWER(formal_name) = LOWER(?)', [m.unit, m.unit]) : null;
        if (!uom && m.unit) { const u = await run('INSERT INTO units_of_measure (symbol, formal_name, decimal_places) VALUES (?, ?, 2)', [m.unit.toUpperCase().slice(0, 10), m.unit]); uom = { id: u.lastID }; }
        if (!uom) uom = (await get("SELECT id FROM units_of_measure WHERE UPPER(symbol) IN ('NOS', 'PCS') ORDER BY id LIMIT 1")) || (await get('SELECT id FROM units_of_measure ORDER BY id LIMIT 1'));
        const grp = (await get("SELECT id FROM stock_groups WHERE name = 'Imported Items'")) || { id: (await run("INSERT INTO stock_groups (name) VALUES ('Imported Items')")).lastID };
        const gst = m.gst_rate != null && !Number.isNaN(Number(m.gst_rate)) ? Number(m.gst_rate) : 18;
        const ins = await run('INSERT INTO stock_items (name, stock_group_id, uom_id, hsn_code, gst_rate, opening_qty, opening_rate, opening_val, standard_cost, standard_price, reorder_level, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 1)',
          [m.name, grp.id, uom.id, /^\d{4,8}$/.test(m.hsn || '') ? m.hsn : null, gst, qty, rate, r2(qty * rate), m.rate || rate || 0]);
        await run('UPDATE stock_items SET sku = ? WHERE id = ?', [`SKU-${String(ins.lastID).padStart(5, '0')}`, ins.lastID]);
        madeItems.set(k, ins.lastID); return ins.lastID;
      };
      if (p.category === 'quotation') {
        const Q = require('../modules/quotations/quotationsApi');
        for (const r of take) {
          const { row, lines } = await Q.buildQuotePayload({ ...r.quotation, items: r.quotation.items.map((x) => ({ ...x })) });
          const no = r.quotation.quote_no || await Q.nextQuoteNo();
          if (await get('SELECT id FROM quotations WHERE quote_no = ?', [no])) throw bad(409, `Quotation ${no} is already in Quotations.`);
          const status = ['Draft', 'Sent', 'Accepted', 'Declined', 'Expired'].includes(r.quotation.status) ? r.quotation.status : 'Draft';
          const qid = await Q.insertQuotationRows(row, lines, { quote_no: no, status, created_by: userName(user) });
          created.quotations.push({ n: r.n, id: qid, quote_no: no, customer: row.customer_name, status, total: row.total });
        }
      } else if (p.kind === 'order') {
        // a DRAFT order in Orders (Inventory): the party and items exist (or are created now), nothing is posted
        const O = require('./invOrders');
        for (const r of take) {
          const o = r.order;
          const partyId = o.party_id || await ensureLedger(o.party, o.party_create.group_id, { gstin: o.party_gstin });
          const lines = [];
          for (const l of o.lines) {
            const sid = l.stock_item_id || await ensureItem(l.create || { name: l.item, rate: l.rate, gst_rate: l.gst_rate });
            if (!l.stock_item_id && !created.items.some((x) => x.id === sid)) created.items.push({ id: sid, name: l.item, qty: 0 });
            lines.push({ item_id: sid, qty: l.qty, rate: l.rate, discount_pct: l.discount_pct || 0, gst_rate: l.gst_rate != null ? l.gst_rate : undefined });
          }
          const c = await O.cleanOrder(o.kind, { party_id: partyId, warehouse_id: o.warehouse_id, order_date: o.order_date, lines, reference: o.reference, notes: `Imported from ${d.file_name}` });
          const t = O.compute(c.lines, await O.isIntra(c.party.id));
          const number = await O.nextNumber('inv_orders', 'number', o.kind === 'sales' ? 'SO' : 'PO');
          const ins = await run(`INSERT INTO inv_orders (kind, number, party_ledger_id, status, order_date, expected_date, warehouse_id, reference, notes, subtotal, tax, total, created_by) VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [o.kind, number, c.party.id, c.order_date, c.expected, c.wh.id, c.reference, c.notes, t.taxable, t.tax, t.total, userName(user)]);
          await O.writeLines(ins.lastID, c.lines);
          created.orders.push({ n: r.n, id: ins.lastID, number, kind: o.kind, party: c.party.name, total: t.total, reference: o.reference });
        }
      } else if (['party_list', 'stock_statement'].includes(p.category)) {
        for (const r of take) {
          if (p.category === 'party_list') {
            const m = r.master; const id = await ensureLedger(m.name, await groupId(m.kind === 'supplier' ? 'Sundry Creditors' : 'Sundry Debtors'), m);
            await run('INSERT OR IGNORE INTO party_profiles (ledger_id) VALUES (?)', [id]);
            await run('UPDATE party_profiles SET email = ?, phone = ?, city = ? WHERE ledger_id = ?', [m.email || null, m.phone || null, m.city || null, id]);
            if (m.address) await run('UPDATE ledgers SET address = ? WHERE id = ?', [m.address, id]);
            created.parties.push({ id, name: m.name, kind: m.kind });
          } else {
            const m = r.master;
            const id = await ensureItem(m, { qty: m.qty || 0, rate: m.rate || 0 });
            created.items.push({ id, name: m.name, qty: m.qty || 0 });
          }
        }
      } else {
        for (const r of take) {
          const v = r.voucher;
          let partyId = null;
          for (const l of v.lines) {
            if (!l.ledger_id) {
              const m = settings.ledger_map && settings.ledger_map[l.ledger];
              const create = l.create || (v.party_create && norm(v.party_create.name) === norm(l.ledger) ? v.party_create : null) || (m && /^create:/.test(m) ? { group_id: parseInt(String(m).slice(7), 10) } : null);
              if (!create) throw bad(400, `Record ${r.n}: ledger "${l.ledger}" does not exist.`);
              l.ledger_id = await ensureLedger(l.ledger, create.group_id, l.ledger === v.party ? { gstin: v.party_gstin } : {});
            }
            if (norm(l.ledger) === norm(v.party)) partyId = l.ledger_id;
          }
          let inventory;
          if (v.inventory && v.inventory.length) {
            inventory = [];
            for (const it of v.inventory) {
              const sid = it.stock_item_id || await ensureItem(it.create || { name: it.item, unit: it.unit, hsn: it.hsn, gst_rate: it.gst_rate, rate: it.rate });
              if (!it.stock_item_id && !created.items.some((x) => x.id === sid)) created.items.push({ id: sid, name: it.item, qty: 0 });
              inventory.push({ stock_item_id: sid, quantity: it.quantity, rate: it.rate, amount: it.amount, discount_pct: it.discount_pct || 0 });
            }
          }
          const payload = { voucher_type: v.voucher_type, voucher_no: v.voucher_no || undefined, date: v.date, reference_no: v.reference_no, narration: v.narration, party_ledger_id: partyId, inventory,
            entries: v.lines.map((l) => ({ ledger_id: l.ledger_id, debit_amount: l.debit, credit_amount: l.credit, particulars: l.ledger })),
            bill_allocations: v.bill && partyId ? [{ ledger_id: partyId, bill_type: 'New Ref', bill_ref: v.bill.ref || undefined, amount: v.bill.amount }]
              : v.bill_against && partyId && await get("SELECT id FROM bill_allocations WHERE ledger_id = ? AND bill_ref = ? AND bill_type = 'New Ref' LIMIT 1", [partyId, v.bill_against.ref]) ? [{ ledger_id: partyId, bill_type: 'Agst Ref', bill_ref: v.bill_against.ref, amount: v.bill_against.amount }] : undefined };
          const res = await postVoucher(payload, { inTransaction: true, userId: user && user.userId });
          created.vouchers.push({ n: r.n, id: res.id, voucher_no: res.voucher_no, voucher_type: res.voucher_type, total: res.total_amount, items: inventory ? inventory.length : 0 });
          if (v.payment && partyId) { // the invoice says Paid: the receipt / payment that settles it (against this bill)
            const pay = v.payment, inflow = pay.voucher_type === 'Receipt';
            const pr = await postVoucher({ voucher_type: pay.voucher_type, date: pay.date, reference_no: v.reference_no, party_ledger_id: partyId,
              narration: `${inflow ? 'Received against' : 'Paid against'} invoice ${v.reference_no || res.voucher_no} (marked Paid in ${d.file_name})`,
              entries: inflow ? [{ ledger_id: pay.ledger_id, debit_amount: pay.amount, credit_amount: 0, particulars: pay.ledger }, { ledger_id: partyId, debit_amount: 0, credit_amount: pay.amount, particulars: v.party }]
                : [{ ledger_id: partyId, debit_amount: pay.amount, credit_amount: 0, particulars: v.party }, { ledger_id: pay.ledger_id, debit_amount: 0, credit_amount: pay.amount, particulars: pay.ledger }],
              bill_allocations: [{ ledger_id: partyId, bill_type: 'Agst Ref', bill_ref: (v.bill && v.bill.ref) || res.voucher_no, amount: pay.amount }] }, { inTransaction: true, userId: user && user.userId });
            created.payments.push({ n: r.n, id: pr.id, voucher_no: pr.voucher_no, voucher_type: pr.voucher_type, total: pr.total_amount, against: res.voucher_no });
          }
        }
      }
      await run('INSERT INTO activity_log (user_id, username, role, action, entity, entity_id, details) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [user && user.userId || null, userName(user), user && user.role || null, 'DOCUMENT_IMPORT', 'import_document', String(id),
          JSON.stringify({ file: d.file_name, category: p.category, vouchers: created.vouchers.map((x) => x.voucher_no), quotations: created.quotations.map((x) => x.quote_no), orders: created.orders.map((x) => x.number), payments: created.payments.map((x) => x.voucher_no), ledgers: created.ledgers.map((x) => x.name), parties: created.parties.length, items: created.items.length })]);
    });
  }
  if (before) { // merge with the first import
    for (const k of ['vouchers', 'ledgers', 'parties', 'items', 'orders']) created[k] = (before.created && before.created[k] || []).concat(created[k] || []);
    if (!created.bank_import && before.created) created.bank_import = before.created.bank_import;
  }
  const importedNs = [...done, ...take.map((r) => String(r.n))];
  const t = (k) => r2(take.reduce((s, r) => s + (r.voucher ? r.voucher.lines.reduce((a, l) => a + (l[k] || 0), 0) : 0), 0));
  const totals = { debit: r2(((before && before.totals || {}).debit || 0) + t('debit')), credit: r2(((before && before.totals || {}).credit || 0) + t('credit')),
    gst: r2(((before && before.totals || {}).gst || 0) + take.reduce((s, r) => s + (r.data && !r.quotation ? (r.data.cgst || 0) + (r.data.sgst || 0) + (r.data.igst || 0) : 0), 0)),
    quotations: r2(((before && before.totals || {}).quotations || 0) + take.reduce((s, r) => s + (r.quotation ? r.quotation.total : 0), 0)) };
  const ex = JSON.parse(d.extraction);
  const result = { id, file_name: d.file_name, file_info: fileInfo(d, ex), category: p.category, category_label: p.category_label, kind: p.kind,
    records: p.records.length, valid: done.size + p.records.filter((r) => r.status === 'ok' && !done.has(String(r.n))).length, duplicates: p.records.filter((r) => r.status === 'duplicate' && !done.has(String(r.n))).length, imported: importedNs.length, imported_now: take.length, imported_ns: importedNs,
    rejected: rejected.length, rejected_records: rejected, no_entry: noEntry, created, totals, summary: p.summary, verification: await verifySaved({ vouchers: (created.vouchers || []).concat(created.payments || []) }) };
  await run('UPDATE import_documents SET status = ?, imported = ?, rejected = ?, result = ?, imported_by = ?, imported_at = CURRENT_TIMESTAMP, error = NULL WHERE id = ?',
    ['imported', importedNs.length, rejected.length, JSON.stringify(result), userName(user), id]);
  return result;
}

/** read back what the import saved: every voucher is in the books (and so in the Day Book), Dr = Cr, the closing balance of each ledger it touched */
async function verifySaved(created) {
  const ids = (created.vouchers || []).map((v) => v.id);
  const out = { vouchers_expected: ids.length, vouchers_found: 0, balanced: true, dates: [], ledgers: [] };
  if (!ids.length) return out;
  const touched = new Set();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200), q = chunk.map(() => '?').join(',');
    const vs = await all(`SELECT v.id, v.date, COALESCE(SUM(e.debit_amount), 0) AS dr, COALESCE(SUM(e.credit_amount), 0) AS cr FROM vouchers v LEFT JOIN ledger_entries e ON e.voucher_id = v.id WHERE v.id IN (${q}) GROUP BY v.id, v.date`, chunk);
    out.vouchers_found += vs.length;
    for (const v of vs) { if (Math.abs(Number(v.dr) - Number(v.cr)) > 0.005) out.balanced = false; if (!out.dates.includes(v.date)) out.dates.push(v.date); }
    for (const e of await all(`SELECT DISTINCT ledger_id FROM ledger_entries WHERE voucher_id IN (${q})`, chunk)) touched.add(Number(e.ledger_id));
  }
  out.dates.sort();
  for (const lid of [...touched].slice(0, 60)) {
    const l = await get(`SELECT l.id, l.name, l.opening_balance, l.opening_balance_type, COALESCE((SELECT SUM(debit_amount) - SUM(credit_amount) FROM ledger_entries WHERE ledger_id = l.id), 0) AS net FROM ledgers l WHERE l.id = ?`, [lid]);
    if (!l) continue;
    const bal = r2((l.opening_balance_type === 'Cr' ? -1 : 1) * (Number(l.opening_balance) || 0) + Number(l.net));
    out.ledgers.push({ id: l.id, name: l.name, closing: Math.abs(bal), type: bal < 0 ? 'Cr' : 'Dr' });
  }
  out.ledgers.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

async function history({ limit = 200 } = {}) {
  return all(`SELECT id, file_name, kind, size, category, status, detected, imported, rejected, error, uploaded_by, uploaded_at, imported_by, imported_at FROM import_documents ORDER BY id DESC LIMIT ?`, [Math.min(500, limit)]);
}
async function detail(id) {
  const d = await loadDoc(id);
  return { id: d.id, file_name: d.file_name, kind: d.kind, size: d.size, category: d.category, category_label: d.category && CATEGORIES[d.category] ? CATEGORIES[d.category].label : null, status: d.status, detected: d.detected, imported: d.imported, rejected: d.rejected, error: d.error, uploaded_by: d.uploaded_by, uploaded_at: d.uploaded_at, imported_by: d.imported_by, imported_at: d.imported_at, result: d.result ? JSON.parse(d.result) : null };
}
async function original(id) {
  const d = await loadDoc(id);
  const b = await get('SELECT data FROM import_document_data WHERE document_id = ?', [id]);
  if (!b) throw bad(404, 'The original file is not stored.');
  return { file_name: d.file_name, mime: d.mime, data: Buffer.isBuffer(b.data) ? b.data : Buffer.from(b.data) };
}
async function markFailed(id, message) { await run("UPDATE import_documents SET status = CASE WHEN status = 'imported' THEN status ELSE 'failed' END, error = ? WHERE id = ?", [String(message).slice(0, 1000), id]).catch(() => {}); }

module.exports = { upload, addOcrPage, preview, commit, history, detail, original, markFailed, classify, buildRecords, evaluate, CATEGORIES, findTable, fieldOf };
