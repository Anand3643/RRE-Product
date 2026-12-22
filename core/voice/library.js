/**
 * RRE Tally — voice: the library of suggested questions ("Try asking") and the answers to the ones that need their own query.
 *
 * Every figure is read from the open company's books when the question is asked; nothing is stored or guessed. A question that
 * the books cannot answer says so. Estimates (forecasts) are labelled as estimates and only given when there is history to base them on.
 * Questions are matched on the words said, in the same way whether they were clicked, typed or spoken.
 */
const { all, get } = require('../db');
const ins = require('../insightsEngine');
const inventory = require('../inventoryTools');
const { getOpenBills, daysBetween } = require('../analytics');

const { inr, r2 } = ins;
const norm = (s) => String(s || '').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{M}\p{N}%.'\-/]+/gu, ' ').replace(/\s+/g, ' ').trim();
const calendarToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const table = (columns, rows) => ({ columns, rows });
const line = (rows, limit = 8) => rows.slice(0, limit).map((r) => '• ' + r.map((v, i) => (i === 0 ? `**${v}**` : v)).join(' · ')).join('\n');
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// ------------------------------------------------------------------ the catalogue
// id, category, text ({customer} {supplier} {bank} {item} {voucher} are filled with names from this company; no such name = not shown),
// screens it is offered on, whether it is a financial figure, whether it only makes sense for Indian GST.
const CATS = ['Business Overview', 'Sales & Revenue', 'Purchase & Expenses', 'Profit & Loss', 'Cash & Bank', 'Customers & Outstanding', 'Suppliers & Creditors', 'GST & Tax', 'Inventory & Stock', 'Vouchers & Accounting', 'Smart Business Insights'];
const Q = (id, cat, text, o = {}) => ({ id, cat, text, ...o });
const CATALOGUE = [
  Q('ov_today', 'Business Overview', "Give me today's summary.", { screens: ['view-gateway', 'view-dashboard'] }),
  Q('ov_week', 'Business Overview', "Give me this week's summary."),
  Q('ov_month', 'Business Overview', "Give me this month's summary."),
  Q('ov_quarter', 'Business Overview', "Give me this quarter's summary."),
  Q('ov_fy', 'Business Overview', 'Give me this financial year summary.'),
  Q('in_health', 'Business Overview', "Give me a summary of my company's financial health.", { screens: ['view-dashboard', 'view-ratio-analysis'] }),

  Q('s_month', 'Sales & Revenue', "What are this month's total sales?", { screens: ['view-quotations', 'view-dashboard'] }),
  Q('s_today', 'Sales & Revenue', "What are today's sales?", { screens: ['view-voucher', 'view-quotations'] }),
  Q('s_last_month', 'Sales & Revenue', "Show last month's sales."),
  Q('s_fy', 'Sales & Revenue', 'What is the total sales for this financial year?'),
  Q('s_top_customer', 'Sales & Revenue', 'Which customer has the highest sales?', { screens: ['view-voucher', 'view-quotations'] }),
  Q('s_top10', 'Sales & Revenue', 'Show my top 10 customers by sales.'),
  Q('s_count_today', 'Sales & Revenue', 'How many sales invoices were created today?'),
  Q('s_top_product', 'Sales & Revenue', 'Which product generated the highest revenue?'),
  Q('s_compare', 'Sales & Revenue', "Compare this month and last month's sales."),
  Q('s_cancelled', 'Sales & Revenue', 'Show cancelled sales invoices.'),
  Q('s_avg_daily', 'Sales & Revenue', 'What is the average daily sales?'),
  Q('s_weekly', 'Sales & Revenue', 'Show weekly sales performance.'),
  Q('s_last5', 'Sales & Revenue', 'Show the last five invoices.', { screens: ['view-voucher'], hide: true }),

  Q('p_month', 'Purchase & Expenses', "What are this month's total purchases?"),
  Q('p_spend_today', 'Purchase & Expenses', 'How much did we spend today?'),
  Q('p_biggest_supplier', 'Purchase & Expenses', 'Who is our biggest supplier?'),
  Q('p_pending', 'Purchase & Expenses', 'Show pending purchase bills.'),
  Q('p_exp_month', 'Purchase & Expenses', 'What are the total expenses this month?'),
  Q('p_exp_category', 'Purchase & Expenses', 'Which expense category has the highest spending?'),
  Q('p_compare', 'Purchase & Expenses', "Compare this month's purchases with last month."),
  Q('p_last5', 'Purchase & Expenses', 'Show the last five purchase vouchers.'),
  Q('p_opex', 'Purchase & Expenses', 'What are our total operating expenses?'),
  Q('p_indirect', 'Purchase & Expenses', 'Show all indirect expenses.'),

  Q('pl_net', 'Profit & Loss', 'What is our current net profit?', { screens: ['view-profit-loss', 'view-dashboard'] }),
  Q('pl_gross', 'Profit & Loss', 'What is the gross profit this month?', { screens: ['view-profit-loss'] }),
  Q('pl_yesno', 'Profit & Loss', 'Are we running in profit or loss?', { screens: ['view-profit-loss'] }),
  Q('pl_year', 'Profit & Loss', "Show this year's Profit and Loss.", { screens: ['view-profit-loss'] }),
  Q('pl_income', 'Profit & Loss', 'What is our total income?'),
  Q('pl_expenses', 'Profit & Loss', 'What are our biggest expenses?', { screens: ['view-profit-loss'] }),
  Q('pl_quarter', 'Profit & Loss', "Compare this quarter's profit with the previous quarter."),
  Q('pl_margin', 'Profit & Loss', 'What is our profit margin?', { screens: ['view-profit-loss', 'view-ratio-analysis'] }),
  Q('pl_trend', 'Profit & Loss', 'Show monthly profit trends.'),
  Q('pl_why', 'Profit & Loss', 'Why has our profit decreased this month?'),

  Q('c_cash', 'Cash & Bank', 'What is the current cash balance?', { screens: ['view-bank-recon', 'view-dashboard'] }),
  Q('c_bank', 'Cash & Bank', 'How much money is in our bank accounts?', { screens: ['view-bank-recon'] }),
  Q('c_one_bank', 'Cash & Bank', 'What is the closing balance of {bank}?', { screens: ['view-bank-recon'] }),
  Q('c_receipts_today', 'Cash & Bank', "Show today's cash receipts."),
  Q('c_paid_today', 'Cash & Bank', 'How much cash was paid today?'),
  Q('c_bank_tx', 'Cash & Bank', 'Show all bank transactions this month.', { screens: ['view-bank-recon'] }),
  Q('c_neft', 'Cash & Bank', 'How much money was received through NEFT?'),
  Q('c_total_bank', 'Cash & Bank', 'What is the total bank balance across all accounts?'),
  Q('c_cashflow', 'Cash & Bank', 'Show cash flow for this month.'),
  Q('c_last5_bank', 'Cash & Bank', 'Show the last five bank transactions.'),

  Q('cu_top_owes', 'Customers & Outstanding', 'Who owes us the most money?', { screens: ['view-outstandings'] }),
  Q('cu_pending', 'Customers & Outstanding', 'Show all pending customer payments.', { screens: ['view-outstandings'] }),
  Q('cu_debtors', 'Customers & Outstanding', 'What is the total Sundry Debtors balance?'),
  Q('cu_overdue', 'Customers & Outstanding', 'Which customers have overdue payments?', { screens: ['view-outstandings'] }),
  Q('cu_30', 'Customers & Outstanding', "Show customers who haven't paid for 30 days.", { screens: ['view-outstandings'] }),
  Q('cu_one', 'Customers & Outstanding', 'How much does {customer} owe us?'),
  Q('cu_top10', 'Customers & Outstanding', 'Who are our top 10 customers?'),
  Q('cu_total', 'Customers & Outstanding', 'Show the total outstanding amount.', { screens: ['view-outstandings'] }),
  Q('cu_credit', 'Customers & Outstanding', 'Which customers have exceeded their credit limits?'),
  Q('cu_history', 'Customers & Outstanding', 'Show payment history of {customer}.'),

  Q('su_total', 'Suppliers & Creditors', 'What is our total Sundry Creditors balance?'),
  Q('su_owe', 'Suppliers & Creditors', 'How much do we owe our suppliers?', { screens: ['view-outstandings'] }),
  Q('su_highest', 'Suppliers & Creditors', 'Which supplier has the highest outstanding?', { screens: ['view-outstandings'] }),
  Q('su_overdue', 'Suppliers & Creditors', 'Show overdue supplier bills.', { screens: ['view-outstandings'] }),
  Q('su_week', 'Suppliers & Creditors', 'What payments are due this week?'),
  Q('su_paid_month', 'Suppliers & Creditors', 'How much did we pay each supplier this month?'),
  Q('su_history', 'Suppliers & Creditors', 'Show payment history of {supplier}.'),
  Q('su_pending', 'Suppliers & Creditors', 'Which suppliers have pending invoices?'),

  Q('g_liab', 'GST & Tax', 'What is our total GST liability this month?', { screens: ['view-gst'], tax: true }),
  Q('g_cgst', 'GST & Tax', 'How much CGST did we collect?', { screens: ['view-gst'], gstOnly: true }),
  Q('g_sgst', 'GST & Tax', 'How much SGST did we collect?', { screens: ['view-gst'], gstOnly: true }),
  Q('g_igst', 'GST & Tax', 'What is the total IGST amount?', { screens: ['view-gst'], gstOnly: true }),
  Q('g_itc', 'GST & Tax', "Show this month's input tax credit.", { screens: ['view-gst'], tax: true }),
  Q('g_net', 'GST & Tax', 'Calculate our net GST payable.', { screens: ['view-gst'], tax: true }),
  Q('g_rates', 'GST & Tax', 'Show sales with different GST rates.', { gstOnly: true }),
  Q('g_missing', 'GST & Tax', 'Which invoices have missing GSTIN details?', { screens: ['view-gst'], gstOnly: true }),
  Q('g_cvp', 'GST & Tax', 'Show GST collected versus GST paid.', { screens: ['view-gst'], tax: true }),
  Q('g_fy', 'GST & Tax', 'What is the GST summary for this financial year?', { screens: ['view-gst'], tax: true }),

  Q('i_low', 'Inventory & Stock', 'Which products are running out of stock?', { screens: ['view-stock-summary'] }),
  Q('i_value', 'Inventory & Stock', 'What is our total stock value?', { screens: ['view-stock-summary'] }),
  Q('i_zero', 'Inventory & Stock', 'Show products with zero stock.', { screens: ['view-stock-summary'] }),
  Q('i_best', 'Inventory & Stock', 'Which product sells the most?'),
  Q('i_item', 'Inventory & Stock', 'What is the available quantity of {item}?', { screens: ['view-stock-summary'] }),
  Q('i_moves', 'Inventory & Stock', "Show today's stock movements.", { screens: ['view-stock-summary'] }),
  Q('i_notsold', 'Inventory & Stock', 'Which products have not sold in 90 days?', { screens: ['view-stock-summary'] }),
  Q('i_purchase_val', 'Inventory & Stock', 'What is the total purchase value of inventory?'),
  Q('i_reorder', 'Inventory & Stock', 'Which products need to be reordered?', { screens: ['view-stock-summary'] }),
  Q('i_fastslow', 'Inventory & Stock', 'Show fast-moving and slow-moving stock.', { screens: ['view-stock-summary'] }),

  Q('v_daybook', 'Vouchers & Accounting', "Show today's Day Book.", { screens: ['view-daybook', 'view-voucher'] }),
  Q('v_count', 'Vouchers & Accounting', 'How many vouchers were entered today?', { screens: ['view-daybook', 'view-voucher'] }),
  Q('v_last10', 'Vouchers & Accounting', 'Show the last 10 sales vouchers.', { screens: ['view-daybook'] }),
  Q('v_find', 'Vouchers & Accounting', 'Find voucher {voucher}.', { screens: ['view-daybook'] }),
  Q('v_payments', 'Vouchers & Accounting', 'Show all payment vouchers this month.'),
  Q('v_pending', 'Vouchers & Accounting', 'Which vouchers are pending?'),
  Q('v_ledgers', 'Vouchers & Accounting', 'Show recently modified ledgers.', { screens: ['view-chart-accounts'] }),
  Q('v_above', 'Vouchers & Accounting', 'Find transactions above ₹50,000.', { screens: ['view-daybook'] }),
  Q('v_receipts', 'Vouchers & Accounting', 'Show all receipt vouchers today.', { screens: ['view-daybook'] }),
  Q('v_journals', 'Vouchers & Accounting', "Show today's journal entries.", { screens: ['view-daybook'] }),

  Q('in_why_sales', 'Smart Business Insights', 'Why did sales decrease this month?'),
  Q('in_contrib', 'Smart Business Insights', 'Which customers are contributing the most revenue?'),
  Q('in_reduce', 'Smart Business Insights', 'Which expenses can we reduce?'),
  Q('in_reorder', 'Smart Business Insights', 'Which products should we reorder?'),
  Q('in_unusual', 'Smart Business Insights', 'Are there any unusual transactions?'),
  Q('in_delay', 'Smart Business Insights', 'Which customers regularly delay payments?'),
  Q('in_six', 'Smart Business Insights', 'Compare our business performance over the last six months.'),
  Q('in_cash_next', 'Smart Business Insights', 'What is our expected cash position next month?'),
  Q('in_dups', 'Smart Business Insights', 'Are there any possible duplicate entries?'),
  Q('in_unusual_exp', 'Smart Business Insights', 'Identify unusual changes in expenses.'),
  Q('in_profit_products', 'Smart Business Insights', 'Which products are generating the highest profit?'),
  Q('in_fy_compare', 'Smart Business Insights', 'Compare current and previous financial years.'),
  Q('in_risks', 'Smart Business Insights', 'What are the biggest financial risks for this company?')
];
const BY_ID = new Map(CATALOGUE.map((q) => [q.id, q]));
const NON_FINANCIAL = new Set(['Inventory & Stock', 'Vouchers & Accounting']);
const isFinancial = (q) => !NON_FINANCIAL.has(q.cat);

/** the questions, in the words for THIS company (names filled in), for a role that may or may not see figures */
async function suggestions({ canViewFinancials = true, modules = null } = {}) {
  const co = await get('SELECT country_code FROM company_info LIMIT 1').catch(() => null);
  const india = !co || !co.country_code || co.country_code === 'IN';
  const first = async (groups, orderUsed = true) => (await get(`SELECT l.name FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE g.name IN (${groups.map(() => '?').join(',')}) AND COALESCE(l.is_active, 1) = 1
      ORDER BY (SELECT COUNT(*) FROM ledger_entries e WHERE e.ledger_id = l.id) ${orderUsed ? 'DESC' : 'ASC'}, l.id LIMIT 1`, groups).catch(() => null)) || {};
  const names = {
    customer: (await first(['Sundry Debtors'])).name, supplier: (await first(['Sundry Creditors'])).name, bank: (await first(['Bank Accounts'])).name,
    item: ((await get('SELECT name FROM stock_items WHERE COALESCE(is_active, 1) = 1 ORDER BY id LIMIT 1').catch(() => null)) || {}).name,
    voucher: ((await get('SELECT voucher_no FROM vouchers ORDER BY date DESC, id DESC LIMIT 1').catch(() => null)) || {}).voucher_no
  };
  const can = (cat) => !modules || (NON_FINANCIAL.has(cat) ? true : modules.includes('reports') || (cat === 'Inventory & Stock' && modules.includes('inventory')));
  const out = [];
  for (const q of CATALOGUE) {
    if (q.hide) continue;
    if (!canViewFinancials && isFinancial(q)) continue;
    if (modules && q.cat === 'Inventory & Stock' && !modules.includes('inventory')) continue;
    if (modules && q.cat !== 'Inventory & Stock' && !modules.includes('reports') && !modules.includes('accounting')) continue;
    if (!india && q.gstOnly) continue;
    let text = q.text;
    const need = [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
    if (need.some((k) => !names[k])) continue;
    for (const k of need) text = text.replace(`{${k}}`, names[k]);
    // outside India the tax questions are about VAT (or the company's own tax), never Indian GST
    if (!india) text = text.replace(/\bGST\b/g, 'VAT');
    out.push({ id: q.id, cat: q.cat === 'GST & Tax' && !india ? 'VAT & Tax' : q.cat, text, screens: q.screens || [] });
  }
  void can;
  return { categories: [...new Set(out.map((q) => q.cat))], questions: out, tax: india ? 'GST' : 'VAT' };
}

// ------------------------------------------------------------------ recognising a question from the words
// Only questions with their own answer need a pattern here; the others are understood by the general reading (nlu.js).
const PATTERNS = [
  ['pl_year', /\b(this year'?s?|financial year|fiscal year)\b.*\bprofit (and|&|n) loss\b|\bprofit (and|&|n) loss\b.*\b(this year|financial year|fiscal year)\b/],
  ['cu_pending', /\bpending (customer )?payments?\b|\bpayments? pending\b|\bcustomers?\b.*\bpending\b/],
  ['cu_total', /\btotal outstanding\b|\boutstanding amount\b/],
  ['i_reorder', /\bre-?order(ed|ing)?\b/],
  ['in_health', /financial health|business health|health score|how (is|are) (my|the|our) (business|company|we)/],
  ['ov_today', /\b(today'?s?|daily)\b.*\b(summary|summarise|summarize|snapshot|briefing|report)\b|\b(summary|snapshot|briefing)\b.*\btoday\b|இன்றைய (சுருக்கம்|சுருக்கம)|आज का (सारांश|हाल|summary)|innaiku summary|aaj ka summary/],
  ['ov_week', /\b(this week'?s?|weekly)\b.*\b(summary|summarise|summarize|snapshot|briefing|report)\b|\b(summary)\b.*\bthis week\b/],
  ['ov_quarter', /\b(this quarter'?s?|quarterly)\b.*\b(summary|summarise|summarize|snapshot|briefing|report)\b|\bsummary\b.*\bthis quarter\b/],
  ['ov_fy', /\b(financial year|fiscal year|this year'?s?|yearly|annual)\b.*\b(summary|summarise|summarize|snapshot|briefing)\b|\bsummary\b.*\b(financial year|fiscal year|this year)\b/],
  ['ov_month', /\b(this month'?s?|monthly)\b.*\b(summary|summarise|summarize|snapshot|briefing|report)\b|\bsummary\b.*\bthis month\b|\b(give me|show me)\b.*\bsummary\b/],
  ['s_top_customer', /\b(which|who)\b.*\bcustomer\b.*\b(highest|most|biggest|largest|top)\b.*\b(sales|revenue)\b|\bcustomer with the (highest|most)\b/],
  ['s_top10', /\btop\s*(\d+|ten|five)?\s*customers\b|\bbest customers\b|\bwho are our top\b.*\bcustomers\b|\bcustomers?\b.*\b(contributing|contribute)\b/],
  ['s_count_today', /\bhow many\b.*\b(sales )?invoices\b|\bnumber of (sales )?invoices\b/],
  ['s_compare', /\bcompar\w*\b.*\bsales\b|\bsales\b.*\b(compared|versus|vs)\b/],
  ['s_cancelled', /\b(cancel+ed|reversed|void(ed)?)\b.*\b(sales|invoices?)\b|\b(sales|invoices?)\b.*\b(cancel+ed|reversed|void(ed)?)\b/],
  ['s_avg_daily', /\baverage daily sales\b|\bdaily average\b.*\bsales\b|\bsales per day\b/],
  ['s_weekly', /\bweekly sales\b|\bsales\b.*\bweek(ly)?\b.*\bperformance\b|\bweek by week\b/],
  ['p_spend_today', /\bhow much (did|have) (we|i) (spend|spent)\b|\bspent today\b/],
  ['p_biggest_supplier', /\b(biggest|largest|top|main)\b.*\bsupplier\b|\bsupplier\b.*\b(biggest|largest|most purchases)\b/],
  ['p_pending', /\bpending purchase bills?\b|\bunpaid purchase bills?\b|\bpurchase bills?\b.*\bpending\b/],
  ['p_exp_category', /\bexpense (category|ledger|head)\b.*\b(highest|most|biggest)\b|\bwhich expense\b.*\b(highest|most|biggest)\b|\bhighest spending\b/],
  ['p_compare', /\bcompar\w*\b.*\bpurchases?\b|\bpurchases?\b.*\b(compared|versus|vs)\b/],
  ['p_opex', /\boperating expenses\b/],
  ['p_indirect', /\bindirect expenses\b/],
  ['pl_gross', /\bgross profit\b/],
  ['pl_yesno', /\b(profit or (a )?loss|loss or (a )?profit)\b|\bare we (in|making|running)\b.*\b(profit|loss)\b/],
  ['pl_income', /\btotal income\b|\bhow much (income|revenue)\b|\btotal revenue\b/],
  ['pl_quarter', /\bcompar\w*\b.*\bquarter\b/],
  ['pl_margin', /\bprofit margin\b|\bmargin\b/],
  ['pl_trend', /\bprofit trends?\b|\bmonthly profit\b|\btrend\b.*\bprofit\b/],
  ['pl_why', /\bwhy\b.*\bprofit\b.*\b(decreas\w*|dropp\w*|fall\w*|fell|down|lower|reduc\w*)\b|\bprofit\b.*\b(decreas\w*|dropp\w*)\b.*\bwhy\b/],
  ['c_receipts_today', /\bcash receipts?\b|\breceived (in )?cash today\b|\bcash received today\b/],
  ['c_paid_today', /\bcash (was )?paid\b|\bpaid in cash\b|\bcash payments?\b/],
  ['c_last5_bank', /\b(last|latest|recent)\b.*\b(bank|banking)\b.*\btransactions?\b/],
  ['c_total_bank', /\b(total|all)\b.*\bbank\b.*\b(balance|accounts?)\b|\bbank (balance|accounts?)\b.*\b(total|all|across)\b|\bmoney (is )?in (our |the )?bank accounts\b/],
  ['c_bank_tx', /\bbank transactions?\b|\btransactions? in (the )?bank\b/],
  ['c_neft', /\bneft\b|\brtgs\b|\bimps\b|\bupi\b/],
  ['c_cashflow', /\bcash ?flow\b(?!.*\b(forecast|predict|next)\b)/],
  ['cu_top_owes', /\bwho owes (us|me) the most\b|\bbiggest debtor\b|\bowes? (us|me) the most\b/],
  ['cu_debtors', /\bsundry debtors\b|\btotal debtors\b/],
  ['cu_30', /\b(haven'?t|have not|not) paid\b.*\b(\d+) days\b|\b(\d+) days\b.*\b(unpaid|not paid|overdue)\b/],
  ['cu_credit', /\bcredit limits?\b/],
  ['cu_history', /\bpayment history\b.*\b(customer|of|for)\b|\bcustomer payment history\b|\breceipts? from\b.*\bhistory\b/],
  ['su_total', /\bsundry creditors\b|\btotal creditors\b/],
  ['su_highest', /\bsupplier\b.*\bhighest outstanding\b|\bwhich supplier\b.*\b(most|highest)\b.*\b(owe|outstanding)\b/],
  ['su_overdue', /\boverdue supplier\b|\bsupplier bills?\b.*\boverdue\b/],
  ['su_week', /\bpayments? (are )?due\b.*\b(this )?week\b|\bdue this week\b/],
  ['su_paid_month', /\bhow much did we pay (each )?supplier\b|\bpaid to (each )?supplier\b/],
  ['su_history', /\bsupplier payment history\b|\bpayment history\b.*\bsupplier\b/],
  ['su_pending', /\bsuppliers?\b.*\bpending (invoices?|bills?)\b|\bpending (invoices?|bills?)\b.*\bsuppliers?\b/],
  ['su_owe', /\bhow much do we owe\b|\bwhat do we owe\b|\bamount (we )?owe\b/],
  ['g_cgst', /\bcgst\b/], ['g_sgst', /\bsgst\b/], ['g_igst', /\bigst\b/],
  ['g_itc', /\binput tax credit\b|\bitc\b|\binput (gst|vat)\b/],
  ['g_rates', /\b(gst|tax) rates?\b.*\bsales\b|\bsales\b.*\bdifferent (gst|tax) rates?\b/],
  ['g_missing', /\bmissing gstin\b|\bwithout gstin\b|\bgstin\b.*\bmissing\b/],
  ['g_cvp', /\b(collected|output)\b.*\b(versus|vs|and|against)\b.*\b(paid|input)\b/],
  ['g_fy', /\b(gst|vat|tax) summary\b/],
  ['g_net', /\bnet (gst|vat|tax) payable\b/],
  ['i_zero', /\b(zero|no|nil) stock\b|\bout of stock products\b/],
  ['i_best', /\bwhich products?\b.*\bsells? (the )?most\b|\bbest selling product\b/],
  ['i_moves', /\bstock movements?\b/],
  ['i_notsold', /\b(not|haven'?t|have not)\b.*\bsold?\b.*\b(\d+) days\b|\b(\d+) days\b.*\bnot sold\b|\bdead stock\b/],
  ['i_purchase_val', /\bpurchase value\b.*\binventory\b|\binventory\b.*\bpurchase value\b/],
  ['i_fastslow', /\bfast[- ]moving\b|\bslow[- ]moving\b/],
  ['i_item', /\b(available )?(quantity|qty|stock)\b.*\b(of|for)\b\s+\S+/],
  ['v_daybook', /\bday ?book\b.*\btoday\b|\btoday'?s day ?book\b/],
  ['v_count', /\bhow many vouchers\b/],
  ['v_find', /\b(find|search|show|open)\b.*\bvoucher\b\s*(no\.?|number)?\s*[a-z0-9][\w\-/]*\d/],
  ['v_payments', /\bpayment vouchers\b/],
  ['v_pending', /\bvouchers?\b.*\bpending\b|\bpending vouchers?\b/],
  ['v_ledgers', /\b(recently|latest) (modified|changed|edited|created|added)\b.*\bledgers?\b/],
  ['v_above', /\b(transactions?|vouchers?|entries)\b.*\b(above|over|more than|greater than|exceeding)\b/],
  ['v_receipts', /\breceipt vouchers\b/],
  ['v_journals', /\bjournal entries\b|\bjournal vouchers\b/],
  ['in_why_sales', /\bwhy\b.*\bsales\b.*\b(decreas\w*|dropp\w*|fall\w*|fell|down|lower|reduc\w*)\b|\bsales\b.*\b(decreas\w*|dropp\w*)\b.*\bwhy\b/],
  ['in_reduce', /\b(which )?expenses?\b.*\b(reduce|cut|lower|save)\b|\bwhere can we (save|cut)\b/],
  ['in_unusual_exp', /\b(unusual|abnormal|strange)\b.*\bexpenses?\b/],
  ['in_unusual', /\b(unusual|abnormal|suspicious|strange)\b.*\b(transactions?|entries|vouchers?)\b/],
  ['in_delay', /\b(delay|late|slow)\b.*\bpay(ments?|ing)?\b|\bregularly\b.*\bdelay\b/],
  ['in_six', /\blast six months\b|\b6 months\b.*\b(performance|compare)\b|\bperformance\b.*\bmonths\b/],
  ['in_cash_next', /\b(expected|predicted|forecast)\b.*\bcash\b|\bcash position next\b/],
  ['in_dups', /\bduplicate\b/],
  ['in_profit_products', /\b(products?|items?)\b.*\b(highest|most|best)\b.*\bprofit\b|\bmost profitable (products?|items?)\b/],
  ['in_fy_compare', /\b(previous|last|prior) financial years?\b|\bcompar\w*\b.*\bfinancial years?\b|\byear (on|over) year\b/],
  ['in_risks', /\bfinancial risks?\b|\bbiggest risks?\b/]
];
function detect(text) {
  const q = norm(text);
  for (const [id, re] of PATTERNS) if (re.test(q) && H[id]) return id;
  return null;
}

// ------------------------------------------------------------------ queries
async function ctx(text, hint) {
  const q = norm(`${hint || ''} ${text}`);
  const asOf = /\b(today|yesterday|today's)\b/.test(q) ? calendarToday() : await ins.booksDate();
  return { q, asOf };
}
const period = (c, fb) => ins.parsePeriod(c.q, c.asOf, fb);
const sumNet = async (groups, from, to, credit = true) => r2(Number((await get(`SELECT COALESCE(SUM(${credit ? 'e.credit_amount - e.debit_amount' : 'e.debit_amount - e.credit_amount'}), 0) AS n FROM ledger_entries e JOIN vouchers v ON v.id = e.voucher_id
  JOIN ledgers l ON l.id = e.ledger_id JOIN account_groups g ON g.id = l.group_id WHERE g.name IN (${groups.map(() => '?').join(',')}) AND v.date >= ? AND v.date <= ?`, [...groups, from, to])).n));
const vTotals = async (types, from, to) => { const r = await get(`SELECT COUNT(*) AS n, COALESCE(SUM(total_amount), 0) AS t FROM vouchers WHERE voucher_type IN (${types.map(() => '?').join(',')}) AND date >= ? AND date <= ?`, [...types, from, to]); return { n: r.n, t: r2(r.t) }; };
const moneyLedgers = (groups) => all(`SELECT l.id, l.name FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE g.name IN (${groups.map(() => '?').join(',')})`, groups);
const CASH_G = ['Cash-in-hand'], BANK_G = ['Bank Accounts', 'Bank OD A/c'];
const weekStart = (iso) => { const d = new Date(iso + 'T00:00:00'); const k = (d.getDay() + 6) % 7; return ins.addDays(iso, -k); };
const sameDaysLastMonth = (asOf) => { const pm = ins.monthShift(Number(asOf.slice(0, 4)), Number(asOf.slice(5, 7)), -1), r = ins.monthRange(pm.y, pm.m); const day = Math.min(Number(asOf.slice(8)), Number(r.to.slice(8))); return { from: r.from, to: `${r.from.slice(0, 7)}-${String(day).padStart(2, '0')}`, month: r }; };
async function history() { const r = await get('SELECT COUNT(*) AS n, MIN(date) AS a, MAX(date) AS b FROM vouchers'); return { n: r.n, days: r.a ? daysBetween(r.a, r.b) : 0 }; }
async function enoughHistory(minVouchers = 20, minDays = 60) { const h = await history(); return h.n >= minVouchers && h.days >= minDays ? null : `There is not enough history yet (${h.n} voucher(s) over ${h.days} day(s); at least ${minVouchers} vouchers over ${minDays} days are needed), so I will not give an estimate.`; }
const need = (msg) => ({ answer: `**${msg}**`, table: null, assumptions: [], clarify: true });
const none = (msg, assumptions = []) => ({ answer: msg, table: null, assumptions });

async function fyRange(asOf) { const from = (await ins.parsePeriod('this financial year', asOf)).from; return { from, to: asOf, prevFrom: `${Number(from.slice(0, 4)) - 1}${from.slice(4)}`, prevTo: ins.addDays(from, -1) }; }

// the summary for a day, week, month, quarter or year: the ten figures a owner asks for first
async function summary(kind, c) {
  const asOf = kind === 'day' ? calendarToday() : c.asOf;
  let from = asOf, label = 'Today';
  if (kind === 'week') { from = weekStart(asOf); label = 'This week'; }
  else if (kind === 'month') { from = `${asOf.slice(0, 7)}-01`; label = 'This month'; }
  else if (kind === 'quarter') { const fy = await fyRange(asOf); const mo = (Number(asOf.slice(5, 7)) - Number(fy.from.slice(5, 7)) + 12) % 12; const q0 = ins.monthShift(Number(asOf.slice(0, 4)), Number(asOf.slice(5, 7)), -(mo % 3)); from = `${q0.y}-${String(q0.m).padStart(2, '0')}-01`; label = 'This quarter'; }
  else if (kind === 'fy') { from = (await fyRange(asOf)).from; label = 'This financial year'; }
  const sales = await sumNet(['Sales Accounts'], from, asOf), purchases = await sumNet(['Purchase Accounts'], from, asOf, false);
  const rec = await vTotals(['Receipt'], from, asOf), pay = await vTotals(['Payment'], from, asOf), all_ = await vTotals(['Sales', 'Purchase', 'Receipt', 'Payment', 'Journal', 'Contra', 'Credit Note', 'Debit Note'], from, asOf);
  const exp = await sumNet(['Direct Expenses', 'Indirect Expenses'], from, asOf, false);
  const pos = await ins.cashPosition(ins.addDays(asOf, 3650));
  const cash = pos.accounts.filter((a) => a.group === 'Cash-in-hand'), banks = pos.accounts.filter((a) => a.group !== 'Cash-in-hand');
  const open = await getOpenBills();
  const cust = r2(open.receivables.reduce((s, b) => s + b.pending_amount, 0)), supp = r2(open.payables.reduce((s, b) => s + b.pending_amount, 0));
  const sum = (l) => r2(l.reduce((s, a) => s + a.balance, 0));
  const range = from === asOf ? asOf : `${from} to ${asOf}`;
  const first = `${label} (${range}): sales ${inr(sales)}, purchases ${inr(purchases)}, receipts ${inr(rec.t)}, payments ${inr(pay.t)}, expenses ${inr(exp)}, ${all_.n} voucher(s) entered. Cash ${inr(sum(cash))}, bank ${inr(sum(banks))}. Customers owe ${inr(cust)}; you owe suppliers ${inr(supp)}.`;
  return {
    answer: `**${first}**\n${[['Sales (before tax)', inr(sales)], ['Purchases (before tax)', inr(purchases)], ['Receipts', inr(rec.t)], ['Payments', inr(pay.t)], ['Expenses', inr(exp)], ['Vouchers entered', all_.n], ['Cash balance now', inr(sum(cash))], ['Bank balance now', banks.length ? banks.map((b) => `${b.name} ${inr(b.balance)}`).join(', ') : inr(0)], ['Pending customer collections', inr(cust)], ['Outstanding supplier payments', inr(supp)]].map(([k, v]) => `• **${k}** · ${v}`).join('\n')}`,
    table: table(['Item', 'Amount'], [['Sales', sales], ['Purchases', purchases], ['Receipts', rec.t], ['Payments', pay.t], ['Expenses', exp], ['Vouchers', all_.n], ['Cash now', sum(cash)], ['Bank now', sum(banks)], ['Customers owe', cust], ['Owed to suppliers', supp]]),
    assumptions: ['Sales, purchases and expenses are posted ledger totals for the period, before tax. Receipts and payments are the totals of Receipt and Payment vouchers. Cash, bank and the pending amounts are as the books stand now, not on the last day of the period.'], speak_full: true
  };
}

async function topParties(kind, n, c) {
  const p = await period(c, kind === 'customer' ? 'this financial year' : 'this financial year');
  const rows = kind === 'customer'
    ? (await ins.salesBreakdown(p.from, p.to)).by_customer.map((r) => ({ name: r.name, amount: r.amount, n: r.vouchers }))
    : (await all(`SELECT p.name AS name, COUNT(*) AS n, COALESCE(SUM(CASE WHEN v.voucher_type = 'Purchase' THEN v.total_amount ELSE -v.total_amount END), 0) AS amount FROM vouchers v JOIN ledgers p ON p.id = v.party_ledger_id
        WHERE v.voucher_type IN ('Purchase', 'Debit Note') AND v.date >= ? AND v.date <= ? GROUP BY p.id ORDER BY amount DESC`, [p.from, p.to])).map((r) => ({ ...r, amount: r2(r.amount) }));
  if (!rows.length) return none(`There are no ${kind === 'customer' ? 'sales' : 'purchases'} in ${p.label}.`);
  const total = r2(rows.reduce((s, r) => s + r.amount, 0)), top = rows.slice(0, n);
  const head = n === 1 ? `**${top[0].name}: ${inr(top[0].amount)}** (${pct(top[0].amount, total)}% of ${kind === 'customer' ? 'sales' : 'purchases'} in ${p.label}).` : `**Top ${top.length} ${kind}s in ${p.label}:**`;
  return { answer: head + (n === 1 ? '' : '\n' + line(top.map((r, i) => [`${i + 1}. ${r.name}`, inr(r.amount), `${pct(r.amount, total)}%`]), n)), table: table(['Name', 'Amount incl. tax (₹)', 'Share %', 'Vouchers'], top.map((r) => [r.name, r.amount, pct(r.amount, total), r.n])), assumptions: ['Voucher totals including tax, net of credit/debit notes; share is of all parties in the period.'] };
}

async function periodCompare(metric, c) {
  const asOf = c.asOf, cur = { from: `${asOf.slice(0, 7)}-01`, to: asOf }, prev = sameDaysLastMonth(asOf);
  const get1 = (r) => (metric === 'sales' ? sumNet(['Sales Accounts'], r.from, r.to) : sumNet(['Purchase Accounts'], r.from, r.to, false));
  const a = await get1(cur), b = await get1(prev), d = r2(a - b);
  const word = metric === 'sales' ? 'sales' : 'purchases';
  return { answer: `**This month's ${word} so far: ${inr(a)}** against ${inr(b)} for the same days last month (${d >= 0 ? 'up' : 'down'} ${inr(Math.abs(d))}${b ? `, ${Math.abs(pct(d, b))}%` : ''}).`, table: table(['Period', `${cap(word)} (₹)`], [[`${cur.from} to ${cur.to}`, a], [`${prev.from} to ${prev.to}`, b]]), assumptions: [`Before tax. Last month is cut at the same day of the month so a part month is not compared with a whole one.`] };
}

async function openPayables() { return (await getOpenBills()).payables; }

async function movementsOn(groups, from, to, direction, limit = 15) {
  const L = (await moneyLedgers(groups)).map((l) => l.id);
  if (!L.length) return { rows: [], total: 0, n: 0 };
  const ph = L.map(() => '?').join(',');
  const rows = await all(`SELECT v.date, v.voucher_type, v.voucher_no, v.narration, l.name AS account, p.name AS party, e.debit_amount, e.credit_amount FROM ledger_entries e JOIN vouchers v ON v.id = e.voucher_id JOIN ledgers l ON l.id = e.ledger_id LEFT JOIN ledgers p ON p.id = v.party_ledger_id
    WHERE e.ledger_id IN (${ph}) AND v.date >= ? AND v.date <= ? ${direction === 'in' ? 'AND e.debit_amount > 0' : direction === 'out' ? 'AND e.credit_amount > 0' : ''} ORDER BY v.date DESC, v.id DESC`, [...L, from, to]);
  const amt = (r) => (direction === 'in' ? r.debit_amount : direction === 'out' ? r.credit_amount : r.debit_amount - r.credit_amount);
  return { rows: rows.slice(0, limit), total: r2(rows.reduce((s, r) => s + amt(r), 0)), n: rows.length, amt };
}
const txLine = (r) => [`${r.voucher_no}`, r.date, r.party || r.account, r.debit_amount ? `in ${inr(r.debit_amount)}` : `out ${inr(r.credit_amount)}`];

// ------------------------------------------------------------------ the answers
const H = {
  ov_today: (c) => summary('day', c), ov_week: (c) => summary('week', c), ov_month: (c) => summary('month', c), ov_quarter: (c) => summary('quarter', c), ov_fy: (c) => summary('fy', c),

  async s_top_customer(c) { return topParties('customer', 1, c); },
  async s_top10(c) { const m = /\btop\s*(\d+)/.exec(c.q); return topParties('customer', Math.min(50, Number(m && m[1]) || 10), c); },
  in_contrib: (c) => topParties('customer', 5, c),
  async p_biggest_supplier(c) { return topParties('supplier', 1, c); },
  async s_count_today(c) { const p = await period(c, 'today'); const r = await vTotals(['Sales'], p.from, p.to); return { answer: `**${r.n} sales invoice(s) for ${p.label}**, invoiced value ${inr(r.t)} including tax.`, table: null, assumptions: ['Counts Sales vouchers dated in the period.'] }; },
  s_compare: (c) => periodCompare('sales', c),
  p_compare: (c) => periodCompare('purchases', c),
  async s_cancelled(c) {
    const p = await period(c, 'this financial year');
    const rows = await all(`SELECT v.voucher_no, v.date, v.total_amount, a.details FROM activity_log a JOIN vouchers v ON v.id = CAST(a.entity_id AS INTEGER) WHERE a.action = 'VOUCHER_REVERSE' AND v.voucher_type = 'Sales' AND v.date >= ? AND v.date <= ? ORDER BY v.date DESC`, [p.from, p.to]).catch(() => []);
    const notes = await vTotals(['Credit Note'], p.from, p.to);
    return { answer: rows.length ? `**${rows.length} sales invoice(s) were reversed in ${p.label}:**\n${line(rows.map((r) => [r.voucher_no, r.date, inr(r.total_amount)]), 10)}` : `**No sales invoice was reversed in ${p.label}.** RRE does not mark an invoice "cancelled"; a mistake is corrected with a reversal or a Credit Note (${notes.n} Credit Note(s), ${inr(notes.t)} in this period).`, table: rows.length ? table(['Invoice', 'Date', 'Amount (₹)'], rows.map((r) => [r.voucher_no, r.date, r2(r.total_amount)])) : null, assumptions: ['Reversals are read from the activity log.'] };
  },
  async s_avg_daily(c) { const p = await period(c, 'this month'); const total = await sumNet(['Sales Accounts'], p.from, p.to); const days = Math.max(1, daysBetween(p.from, p.to) + 1); return { answer: `**Average daily sales for ${p.label}: ${inr(r2(total / days))}** (${inr(total)} over ${days} day(s)).`, table: null, assumptions: ['Net sales before tax divided by every calendar day in the period, including days with no sales.'] }; },
  async s_weekly() {
    const asOf = await ins.booksDate(), from = ins.addDays(weekStart(asOf), -49);
    const rows = await all(`SELECT strftime('%Y-%W', v.date) AS w, MIN(v.date) AS d0, SUM(e.credit_amount - e.debit_amount) AS net FROM ledger_entries e JOIN vouchers v ON v.id = e.voucher_id JOIN ledgers l ON l.id = e.ledger_id JOIN account_groups g ON g.id = l.group_id
      WHERE g.name = 'Sales Accounts' AND v.date >= ? AND v.date <= ? GROUP BY w ORDER BY w`, [from, asOf]);
    if (!rows.length) return none('There are no sales in the last eight weeks.');
    const last = rows[rows.length - 1], prev = rows[rows.length - 2];
    return { answer: `**Latest week (from ${weekStart(last.d0)}): ${inr(r2(last.net))}**${prev ? `, ${last.net >= prev.net ? 'up' : 'down'} ${inr(Math.abs(r2(last.net - prev.net)))} on the week before` : ''}.\n${line(rows.map((r) => [`Week of ${weekStart(r.d0)}`, inr(r2(r.net))]), 8)}`, table: table(['Week starting', 'Sales (₹)'], rows.map((r) => [weekStart(r.d0), r2(r.net)])), assumptions: ['Net sales before tax by calendar week (Monday to Sunday). The latest week may be part-way through.'] };
  },
  async p_spend_today(c) { const p = await period(c, 'today'); const pur = await sumNet(['Purchase Accounts'], p.from, p.to, false), ex = await sumNet(['Direct Expenses', 'Indirect Expenses'], p.from, p.to, false), paid = await vTotals(['Payment'], p.from, p.to); return { answer: `**Spent ${p.label}: ${inr(r2(pur + ex))}**: purchases ${inr(pur)} and expenses ${inr(ex)}. Payment vouchers (money actually paid out) total ${inr(paid.t)}.`, table: table(['', 'Amount (₹)'], [['Purchases', pur], ['Expenses', ex], ['Paid out (Payment vouchers)', paid.t]]), assumptions: ['"Spent" is what was booked as purchases and expenses; what was paid out in cash or bank is the Payment vouchers line.'] }; },
  async p_pending() { const b = await openPayables(); if (!b.length) return none('No purchase bill is pending: every bill is settled.'); const rows = b.sort((x, y) => y.pending_amount - x.pending_amount); const total = r2(rows.reduce((s, x) => s + x.pending_amount, 0)); return { answer: `**${rows.length} purchase bill(s) are pending, totalling ${inr(total)}:**\n${line(rows.map((x) => [x.ledger_name, `bill ${x.bill_ref}`, inr(x.pending_amount), x.due_date ? `due ${x.due_date}` : 'no due date']), 8)}`, table: table(['Supplier', 'Bill', 'Pending (₹)', 'Due'], rows.map((x) => [x.ledger_name, x.bill_ref, r2(x.pending_amount), x.due_date || ''])), assumptions: ['Open bills (bill-by-bill) of suppliers.'] }; },
  async p_exp_category(c) {
    const p = await period(c, 'this month');
    const rows = await all(`SELECT g.name AS grp, COALESCE(SUM(e.debit_amount - e.credit_amount), 0) AS n FROM ledger_entries e JOIN vouchers v ON v.id = e.voucher_id JOIN ledgers l ON l.id = e.ledger_id JOIN account_groups g ON g.id = l.group_id
      WHERE g.name IN ('Direct Expenses', 'Indirect Expenses') AND v.date >= ? AND v.date <= ? GROUP BY g.id`, [p.from, p.to]);
    const led = (await ins.expensesByLedger(p.from, p.to)).sort((a, b) => b.amount - a.amount);
    if (!led.length) return none(`No expenses were recorded for ${p.label}.`);
    const total = r2(led.reduce((s, r) => s + r.amount, 0));
    return { answer: `**Highest spending for ${p.label}: ${led[0].ledger}, ${inr(led[0].amount)}** (${pct(led[0].amount, total)}% of ${inr(total)}).\n${line(led.map((r) => [r.ledger, inr(r.amount), `${pct(r.amount, total)}%`]), 6)}`, table: table(['Expense ledger', 'Amount (₹)', 'Share %'], led.slice(0, 15).map((r) => [r.ledger, r.amount, pct(r.amount, total)])), assumptions: ['Categories are the expense ledgers in Direct and Indirect Expenses.', rows.length ? `Groups: ${rows.map((r) => `${r.grp} ${inr(r2(r.n))}`).join(', ')}.` : ''].filter(Boolean) };
  },
  async p_opex(c) { const p = await period(c, 'this month'); const t = await sumNet(['Indirect Expenses'], p.from, p.to, false); return { answer: `**Operating (indirect) expenses for ${p.label}: ${inr(t)}.**`, table: null, assumptions: ['Operating expenses = ledgers in the Indirect Expenses group. Direct expenses are in cost of goods.'] }; },
  async p_indirect(c) { const p = await period(c, 'this month'); const r = (await all(`SELECT l.name, COALESCE(SUM(e.debit_amount - e.credit_amount), 0) AS n FROM ledger_entries e JOIN vouchers v ON v.id = e.voucher_id JOIN ledgers l ON l.id = e.ledger_id JOIN account_groups g ON g.id = l.group_id WHERE g.name = 'Indirect Expenses' AND v.date >= ? AND v.date <= ? GROUP BY l.id HAVING ABS(n) > 0.004 ORDER BY n DESC`, [p.from, p.to])); if (!r.length) return none(`No indirect expenses were recorded for ${p.label}.`); return { answer: `**Indirect expenses for ${p.label}: ${inr(r2(r.reduce((s, x) => s + x.n, 0)))}** across ${r.length} ledger(s):\n${line(r.map((x) => [x.name, inr(r2(x.n))]), 10)}`, table: table(['Ledger', 'Amount (₹)'], r.map((x) => [x.name, r2(x.n)])), assumptions: [] }; },

  async pl_gross(c) { const p = await period(c, 'this month'); const r = await ins.periodProfit(p.from, p.to); return { answer: `**Gross profit for ${p.label}: ${inr(r.gross_profit)}** (sales ${inr(r.revenue)} less cost of goods ${inr(r.cogs)} and direct expenses ${inr(r.direct_expenses)}).`, table: null, assumptions: [ins.PROFIT_METHOD] }; },
  async pl_yesno(c) { const p = await period(c, 'this month'); const r = await ins.periodProfit(p.from, p.to); return { answer: r.net_profit >= 0 ? `**Profit: ${inr(r.net_profit)} for ${p.label}.**` : `**Loss: ${inr(-r.net_profit)} for ${p.label}.**`, table: null, assumptions: [ins.PROFIT_METHOD] }; },
  async pl_income(c) { const p = await period(c, 'this month'); const r = await ins.periodProfit(p.from, p.to); const t = r2(r.revenue + r.direct_incomes + r.indirect_incomes); return { answer: `**Total income for ${p.label}: ${inr(t)}** (sales ${inr(r.revenue)}, other direct income ${inr(r.direct_incomes)}, indirect income ${inr(r.indirect_incomes)}).`, table: null, assumptions: ['Income before tax: Sales Accounts plus Direct and Indirect Incomes.'] }; },
  async pl_margin(c) { const p = await period(c, 'this month'); const r = await ins.periodProfit(p.from, p.to); if (!r.revenue) return none(`There are no sales in ${p.label}, so a margin cannot be worked out.`); return { answer: `**Net profit margin for ${p.label}: ${r.net_margin_pct}%** (gross margin ${pct(r.gross_profit, r.revenue)}%), on sales of ${inr(r.revenue)}.`, table: null, assumptions: [ins.PROFIT_METHOD] }; },
  async pl_quarter(c) {
    const fy = await fyRange(c.asOf), mo = (Number(c.asOf.slice(5, 7)) - Number(fy.from.slice(5, 7)) + 12) % 12, q0 = ins.monthShift(Number(c.asOf.slice(0, 4)), Number(c.asOf.slice(5, 7)), -(mo % 3));
    const cur = { from: `${q0.y}-${String(q0.m).padStart(2, '0')}-01`, to: c.asOf }, pq = ins.monthShift(q0.y, q0.m, -3), pe = ins.monthShift(q0.y, q0.m, -1);
    const prev = { from: `${pq.y}-${String(pq.m).padStart(2, '0')}-01`, to: ins.monthRange(pe.y, pe.m).to };
    const a = await ins.periodProfit(cur.from, cur.to), b = await ins.periodProfit(prev.from, prev.to), d = r2(a.net_profit - b.net_profit);
    return { answer: `**Net profit this quarter so far: ${inr(a.net_profit)}** against ${inr(b.net_profit)} in the previous quarter (${d >= 0 ? 'up' : 'down'} ${inr(Math.abs(d))}).`, table: table(['Quarter', 'Sales (₹)', 'Net profit (₹)'], [[`${cur.from} to ${cur.to}`, a.revenue, a.net_profit], [`${prev.from} to ${prev.to}`, b.revenue, b.net_profit]]), assumptions: ['The current quarter is part-way through, so it is not a like-for-like comparison with a full quarter.', ins.PROFIT_METHOD] };
  },
  async pl_trend(c) { const s = (await ins.monthlySeries(c.asOf, 6)); return { answer: `**Net profit by month:**\n${line(s.map((m) => [m.month + (m.complete ? '' : ' (so far)'), inr(m.net_profit)]), 6)}`, table: table(['Month', 'Sales (₹)', 'Expenses (₹)', 'Net profit (₹)'], s.map((m) => [m.month, m.sales, m.expenses, m.net_profit])), assumptions: ['Net sales and expenses before tax; the latest month may be part-way through.'] }; },
  async pl_why(c) {
    const asOf = c.asOf, cur = { from: `${asOf.slice(0, 7)}-01`, to: asOf }, prev = sameDaysLastMonth(asOf);
    const a = await ins.periodProfit(cur.from, cur.to), b = await ins.periodProfit(prev.from, prev.to), d = r2(a.net_profit - b.net_profit);
    if (d >= 0) return { answer: `**Profit has not decreased:** ${inr(a.net_profit)} so far this month against ${inr(b.net_profit)} in the same days last month (up ${inr(d)}).`, table: null, assumptions: [ins.PROFIT_METHOD] };
    const e = await ins.compareExpenses(cur, prev);
    const parts = [['Sales', r2(a.revenue - b.revenue)], ['Cost of goods', r2(-(a.cogs - b.cogs))], ['Direct expenses', r2(-(a.direct_expenses - b.direct_expenses))], ['Indirect expenses', r2(-(a.indirect_expenses - b.indirect_expenses))], ['Other income', r2(a.direct_incomes + a.indirect_incomes - b.direct_incomes - b.indirect_incomes)]];
    return { answer: `**Profit is down ${inr(-d)}**: ${inr(a.net_profit)} so far this month against ${inr(b.net_profit)} in the same days last month.\n${line(parts.filter(([, v]) => Math.abs(v) > 0.004).map(([k, v]) => [k, `${v >= 0 ? '+' : '−'}${inr(Math.abs(v))} effect on profit`]), 6)}${e.drivers.length ? `\nLargest expense changes: ${e.drivers.slice(0, 3).map((x) => `${x.ledger} ${x.change > 0 ? '+' : '−'}${inr(Math.abs(x.change))}`).join(', ')}.` : ''}`, table: table(['Item', 'Effect on profit (₹)'], parts), assumptions: ['Compared with the same days last month. This shows where the money moved; it cannot say why a customer bought less or a bill was higher.', ins.PROFIT_METHOD] };
  },

  async c_receipts_today(c) { const p = await period(c, 'today'); const m = await movementsOn(CASH_G, p.from, p.to, 'in'); return { answer: m.n ? `**Cash received ${p.label}: ${inr(m.total)}** in ${m.n} entr${m.n === 1 ? 'y' : 'ies'}:\n${line(m.rows.map(txLine), 10)}` : `**No cash was received ${p.label}.**`, table: m.n ? table(['Voucher', 'Date', 'From', 'Amount'], m.rows.map((r) => [r.voucher_no, r.date, r.party || r.account, r2(r.debit_amount)])) : null, assumptions: ['Money debited to cash-in-hand ledgers. Bank receipts are under the bank questions.'] }; },
  async c_paid_today(c) { const p = await period(c, 'today'); const m = await movementsOn(CASH_G, p.from, p.to, 'out'); return { answer: m.n ? `**Cash paid ${p.label}: ${inr(m.total)}** in ${m.n} entr${m.n === 1 ? 'y' : 'ies'}:\n${line(m.rows.map(txLine), 10)}` : `**No cash was paid ${p.label}.**`, table: m.n ? table(['Voucher', 'Date', 'To', 'Amount'], m.rows.map((r) => [r.voucher_no, r.date, r.party || r.account, r2(r.credit_amount)])) : null, assumptions: ['Money credited to cash-in-hand ledgers.'] }; },
  async c_bank_tx(c) { const p = await period(c, 'this month'); const m = await movementsOn(BANK_G, p.from, p.to, 'all', 15); const inn = await movementsOn(BANK_G, p.from, p.to, 'in', 0), out = await movementsOn(BANK_G, p.from, p.to, 'out', 0); return { answer: m.n ? `**${m.n} bank transaction(s) in ${p.label}:** received ${inr(inn.total)}, paid ${inr(out.total)}.\n${line(m.rows.map(txLine), 10)}` : `**There are no bank transactions in ${p.label}.**`, table: m.n ? table(['Voucher', 'Date', 'Party', 'In (₹)', 'Out (₹)'], m.rows.map((r) => [r.voucher_no, r.date, r.party || r.account, r2(r.debit_amount), r2(r.credit_amount)])) : null, assumptions: ['Every entry on bank ledgers; the newest 15 are listed.'] }; },
  async c_last5_bank() { const asOf = await ins.booksDate(); const m = await movementsOn(BANK_G, '1900-01-01', asOf, 'all', 5); return { answer: m.n ? `**The last ${m.rows.length} bank transaction(s):**\n${line(m.rows.map(txLine), 5)}` : '**There are no bank transactions yet.**', table: m.n ? table(['Voucher', 'Date', 'Party', 'In (₹)', 'Out (₹)'], m.rows.map((r) => [r.voucher_no, r.date, r.party || r.account, r2(r.debit_amount), r2(r.credit_amount)])) : null, assumptions: [] }; },
  async c_neft(c) { const p = await period(c, 'this month'); const name = /\brtgs\b/.test(c.q) ? 'RTGS' : /\bimps\b/.test(c.q) ? 'IMPS' : /\bupi\b/.test(c.q) ? 'UPI' : 'NEFT'; const mode = name === 'UPI' ? 'UPI' : 'Bank Transfer'; const r = await get(`SELECT COUNT(*) AS n, COALESCE(SUM(total_amount), 0) AS t FROM vouchers WHERE voucher_type = 'Receipt' AND (payment_mode = ? OR UPPER(COALESCE(narration, '') || ' ' || COALESCE(reference_no, '')) LIKE ?) AND date >= ? AND date <= ?`, [mode, `%${name}%`, p.from, p.to]); return { answer: r.n ? `**Received through ${name} in ${p.label}: ${inr(r2(r.t))}** in ${r.n} receipt(s).` : `**No ${name} receipt was recorded in ${p.label}.**`, table: null, assumptions: [name === 'UPI' ? 'Receipt vouchers paid by UPI.' : 'RRE records NEFT, RTGS and IMPS as "Bank Transfer": Receipt vouchers with that payment mode, or with ' + name + ' in the narration or reference.'] }; },
  async c_cashflow(c) {
    const p = await period(c, 'this month'); const cb = await movementsOn(CASH_G.concat(BANK_G), p.from, p.to, 'all', 0);
    const inn = await movementsOn(CASH_G.concat(BANK_G), p.from, p.to, 'in', 0), out = await movementsOn(CASH_G.concat(BANK_G), p.from, p.to, 'out', 0);
    void cb;
    return { answer: `**Cash flow for ${p.label}: ${inr(r2(inn.total - out.total))} ${inn.total >= out.total ? 'net inflow' : 'net outflow'}**: received ${inr(inn.total)}, paid ${inr(out.total)} (cash and bank together; money moved between your own cash and bank accounts is in both).`, table: table(['', 'Amount (₹)'], [['Money in', inn.total], ['Money out', out.total], ['Net', r2(inn.total - out.total)]]), assumptions: ['Actual entries on cash and bank ledgers, not a forecast.'] };
  },

  async cu_top_owes() { const r = (await getOpenBills()).receivables; const by = new Map(); for (const b of r) by.set(b.ledger_name, (by.get(b.ledger_name) || 0) + b.pending_amount); const rows = [...by.entries()].filter(([, v]) => v > 0.004).sort((a, b) => b[1] - a[1]); if (!rows.length) return none('No customer owes you anything on an open bill.'); return { answer: `**${rows[0][0]} owes the most: ${inr(r2(rows[0][1]))}.**\n${line(rows.map(([n, v]) => [n, inr(r2(v))]), 5)}`, table: table(['Customer', 'Pending (₹)'], rows.map(([n, v]) => [n, r2(v)])), assumptions: ['Open bills (bill-by-bill).'] }; },
  async cu_debtors() { const B = await require('./answers').balances(); const ids = await descendants(['Sundry Debtors']); const L = B.filter((l) => ids.has(l.group_id)); const dr = r2(L.filter((l) => l.balance > 0).reduce((s, l) => s + l.balance, 0)), cr = r2(L.filter((l) => l.balance < 0).reduce((s, l) => s - l.balance, 0)); return { answer: `**Sundry Debtors balance: ${inr(r2(dr - cr))}**${cr ? ` (customers owe ${inr(dr)}; ${inr(cr)} is held as advance)` : ''} across ${L.length} customer(s).`, table: null, assumptions: ['Opening balances plus every posted voucher, for all ledgers under Sundry Debtors.'] }; },
  async cu_30(c) { const m = /(\d+)\s*days/.exec(c.q), d = m ? Number(m[1]) : 30; const r = (await getOpenBills()).receivables.filter((b) => b.bill_date && daysBetween(b.bill_date, c.asOf) >= d); const by = new Map(); for (const b of r) { const x = by.get(b.ledger_name) || { t: 0, old: 0 }; x.t += b.pending_amount; x.old = Math.max(x.old, daysBetween(b.bill_date, c.asOf)); by.set(b.ledger_name, x); } const rows = [...by.entries()].sort((a, b) => b[1].t - a[1].t); return { answer: rows.length ? `**${rows.length} customer(s) have bills unpaid for ${d} days or more, ${inr(r2(rows.reduce((s, [, x]) => s + x.t, 0)))} in all:**\n${line(rows.map(([n, x]) => [n, inr(r2(x.t)), `oldest ${x.old} days`]), 8)}` : `**No customer has a bill unpaid for ${d} days or more.**`, table: rows.length ? table(['Customer', 'Pending (₹)', 'Oldest bill (days)'], rows.map(([n, x]) => [n, r2(x.t), x.old])) : null, assumptions: [`Counted from each bill's date to ${c.asOf}.`] }; },
  async cu_credit() { const B = await require('./answers').balances(); const ids = await descendants(['Sundry Debtors']); const L = B.filter((l) => ids.has(l.group_id) && Number(l.credit_limit) > 0 && l.balance > Number(l.credit_limit)); const any = B.filter((l) => ids.has(l.group_id) && Number(l.credit_limit) > 0).length; if (!any) return none('No customer has a credit limit set, so none can be over one. Set limits on the customer ledgers.'); return { answer: L.length ? `**${L.length} customer(s) are over their credit limit:**\n${line(L.map((l) => [l.name, `owes ${inr(l.balance)}`, `limit ${inr(Number(l.credit_limit))}`]), 8)}` : `**No customer is over a credit limit** (${any} have one set).`, table: L.length ? table(['Customer', 'Balance (₹)', 'Limit (₹)'], L.map((l) => [l.name, l.balance, Number(l.credit_limit)])) : null, assumptions: ['The ledger balance against the credit limit on the customer ledger.'] }; },
  async cu_history(c) {
    const B = await require('./answers').balances(); const { matchLedgers } = require('./txn');
    const debtors = await descendants(['Sundry Debtors']), creditors = await descendants(['Sundry Creditors']);
    const pool = B.filter((l) => debtors.has(l.group_id) || creditors.has(l.group_id)), m = matchLedgers(c.q, pool);
    if (!m.length) return need(`Which customer or supplier? Say the name, for example "payment history of ${(pool[0] || { name: 'Name' }).name}".`);
    if (m.length > 1 && m[0].score - m[1].score < 0.15) return { answer: `**Which one do you mean?**\n${m.slice(0, 5).map((x) => '• ' + x.name).join('\n')}`, table: null, assumptions: [], clarify: true };
    const l = m[0], isCust = debtors.has(l.group_id);
    const rows = await all(`SELECT v.voucher_no, v.date, v.voucher_type, v.payment_mode, v.total_amount FROM vouchers v WHERE v.party_ledger_id = ? AND v.voucher_type = ? ORDER BY v.date DESC, v.id DESC LIMIT 20`, [l.id, isCust ? 'Receipt' : 'Payment']);
    const tot = await get(`SELECT COALESCE(SUM(total_amount), 0) AS t FROM vouchers WHERE party_ledger_id = ? AND voucher_type = ?`, [l.id, isCust ? 'Receipt' : 'Payment']);
    return { answer: rows.length ? `**${l.name}: ${isCust ? 'received' : 'paid'} ${inr(r2(tot.t))} in all**, latest ${rows[0].voucher_no} for ${inr(r2(rows[0].total_amount))} on ${rows[0].date}.\n${line(rows.map((r) => [r.voucher_no, r.date, inr(r2(r.total_amount)), r.payment_mode || '']), 10)}` : `**No ${isCust ? 'receipt from' : 'payment to'} ${l.name} has been recorded.**`, table: rows.length ? table(['Voucher', 'Date', 'Amount (₹)', 'Mode'], rows.map((r) => [r.voucher_no, r.date, r2(r.total_amount), r.payment_mode || ''])) : null, assumptions: [`${isCust ? 'Receipt' : 'Payment'} vouchers with ${l.name} as the party; the latest 20 are listed.`] };
  },

  async su_total() { const B = await require('./answers').balances(); const ids = await descendants(['Sundry Creditors']); const L = B.filter((l) => ids.has(l.group_id)); const cr = r2(L.filter((l) => l.balance < 0).reduce((s, l) => s - l.balance, 0)), dr = r2(L.filter((l) => l.balance > 0).reduce((s, l) => s + l.balance, 0)); return { answer: `**Sundry Creditors balance: ${inr(r2(cr - dr))} payable**${dr ? ` (you owe ${inr(cr)}; ${inr(dr)} is paid in advance)` : ''} across ${L.length} supplier(s).`, table: null, assumptions: ['Opening balances plus every posted voucher, for all ledgers under Sundry Creditors.'] }; },
  async su_highest() { const b = await openPayables(); const by = new Map(); for (const x of b) by.set(x.ledger_name, (by.get(x.ledger_name) || 0) + x.pending_amount); const rows = [...by.entries()].filter(([, v]) => v > 0.004).sort((a, c2) => c2[1] - a[1]); if (!rows.length) return none('You owe no supplier anything on an open bill.'); return { answer: `**${rows[0][0]}: ${inr(r2(rows[0][1]))} outstanding**, the highest.\n${line(rows.map(([n, v]) => [n, inr(r2(v))]), 5)}`, table: table(['Supplier', 'Outstanding (₹)'], rows.map(([n, v]) => [n, r2(v)])), assumptions: ['Open bills (bill-by-bill).'] }; },
  async su_overdue(c) { const b = (await openPayables()).filter((x) => x.due_date && daysBetween(x.due_date, c.asOf) > 0); if (!b.length) return none('No supplier bill is past its due date.'); const tot = r2(b.reduce((s, x) => s + x.pending_amount, 0)); return { answer: `**${b.length} supplier bill(s) are overdue, ${inr(tot)} in all:**\n${line(b.map((x) => [x.ledger_name, `bill ${x.bill_ref}`, inr(x.pending_amount), `${daysBetween(x.due_date, c.asOf)} days late`]), 8)}`, table: table(['Supplier', 'Bill', 'Pending (₹)', 'Days late'], b.map((x) => [x.ledger_name, x.bill_ref, r2(x.pending_amount), daysBetween(x.due_date, c.asOf)])), assumptions: [`Due date earlier than ${c.asOf}.`] }; },
  async su_week(c) { const end = ins.addDays(c.asOf, 7), b = (await openPayables()).filter((x) => x.due_date && x.due_date <= end); if (!b.length) return none(`No supplier payment is due by ${end}.`); const tot = r2(b.reduce((s, x) => s + x.pending_amount, 0)); return { answer: `**${inr(tot)} is due to suppliers by ${end}** (${b.length} bill(s), including any already overdue):\n${line(b.sort((x, y) => x.due_date.localeCompare(y.due_date)).map((x) => [x.ledger_name, inr(x.pending_amount), `due ${x.due_date}`]), 8)}`, table: table(['Supplier', 'Pending (₹)', 'Due'], b.map((x) => [x.ledger_name, r2(x.pending_amount), x.due_date])), assumptions: ['Open supplier bills due within the next 7 days or already past due.'] }; },
  async su_paid_month(c) { const p = await period(c, 'this month'); const rows = await all(`SELECT p.name, COUNT(*) AS n, SUM(v.total_amount) AS t FROM vouchers v JOIN ledgers p ON p.id = v.party_ledger_id WHERE v.voucher_type = 'Payment' AND v.date >= ? AND v.date <= ? GROUP BY p.id ORDER BY t DESC`, [p.from, p.to]); if (!rows.length) return none(`No payment to a party was recorded in ${p.label}.`); return { answer: `**Paid ${inr(r2(rows.reduce((s, r) => s + r.t, 0)))} in ${p.label}:**\n${line(rows.map((r) => [r.name, inr(r2(r.t)), `${r.n} payment(s)`]), 10)}`, table: table(['Party', 'Paid (₹)', 'Payments'], rows.map((r) => [r.name, r2(r.t), r.n])), assumptions: ['Payment vouchers by party. Payments with no party (expenses paid directly) are not listed.'] }; },
  su_history: (c) => H.cu_history({ ...c, q: c.q.includes('supplier') ? c.q : c.q + ' supplier' }),
  async su_pending() { const b = await openPayables(); const by = new Map(); for (const x of b) { const e = by.get(x.ledger_name) || { n: 0, t: 0 }; e.n++; e.t += x.pending_amount; by.set(x.ledger_name, e); } const rows = [...by.entries()].filter(([, e]) => e.t > 0.004).sort((a, c2) => c2[1].t - a[1].t); if (!rows.length) return none('No supplier invoice is pending.'); return { answer: `**${rows.length} supplier(s) have pending invoices:**\n${line(rows.map(([n, e]) => [n, inr(r2(e.t)), `${e.n} bill(s)`]), 8)}`, table: table(['Supplier', 'Pending (₹)', 'Bills'], rows.map(([n, e]) => [n, r2(e.t), e.n])), assumptions: [] }; },

  async i_zero() { const { calculateClosingStockValuation } = require('../accountingEngine'); const st = await calculateClosingStockValuation(); const z = st.items.filter((i) => i.closing_qty <= 0); return { answer: z.length ? `**${z.length} product(s) have zero stock:**\n${line(z.map((i) => [i.name, `${i.closing_qty} ${i.uom_symbol || ''}`.trim()]), 12)}` : '**No product has zero stock.**', table: z.length ? table(['Item', 'On hand'], z.map((i) => [i.name, i.closing_qty])) : null, assumptions: ['Opening quantity plus received less issued, from posted vouchers.'] }; },
  async i_moves(c) { const p = await period(c, 'today'); const rows = await all(`SELECT s.name, i.direction, SUM(i.quantity) AS q, v.voucher_type FROM inventory_entries i JOIN vouchers v ON v.id = i.voucher_id JOIN stock_items s ON s.id = i.stock_item_id WHERE v.date >= ? AND v.date <= ? GROUP BY s.id, i.direction ORDER BY s.name`, [p.from, p.to]); return { answer: rows.length ? `**Stock movements for ${p.label}:**\n${line(rows.map((r) => [r.name, r.direction === 'IN' ? `in ${r.q}` : `out ${r.q}`]), 12)}` : `**No stock moved ${p.label}.**`, table: rows.length ? table(['Item', 'Direction', 'Quantity'], rows.map((r) => [r.name, r.direction, r.q])) : null, assumptions: ['Quantities on voucher inventory lines dated in the period.'] }; },
  async i_notsold(c) { const m = /(\d+)\s*days/.exec(c.q), d = m ? Number(m[1]) : 90; const r = await inventory.deadStock({ days: d }); const z = r.items; return { answer: z.length ? `**${z.length} product(s) in stock have not sold in ${r.threshold_days} days, ${inr(r.total_value_locked)} tied up:**\n${line(z.map((i) => [i.name, `${i.current_qty} on hand`, i.last_sale_date ? `last sold ${i.last_sale_date}` : 'never sold']), 10)}` : `**Every product in stock has sold within ${r.threshold_days} days.**`, table: z.length ? table(['Item', 'On hand', 'Last sale', 'Value tied up (₹)'], z.map((i) => [i.name, i.current_qty, i.last_sale_date || 'never', i.value_locked])) : null, assumptions: r.assumptions }; },
  async i_purchase_val(c) { const p = await period(c, 'this financial year'); const r = await get(`SELECT COALESCE(SUM(i.amount), 0) AS t, COUNT(DISTINCT v.id) AS n FROM inventory_entries i JOIN vouchers v ON v.id = i.voucher_id WHERE v.voucher_type = 'Purchase' AND v.date >= ? AND v.date <= ?`, [p.from, p.to]); return { answer: `**Inventory purchased in ${p.label}: ${inr(r2(r.t))}** in ${r.n} purchase voucher(s), before tax.`, table: null, assumptions: ['Stock-item lines on Purchase vouchers.'] }; },
  async i_fastslow(c) { const p = await period(c, 'last 90 days'); const sold = (await ins.netSoldByItem(p.from, p.to)).sort((a, b) => b.qty - a.qty); if (!sold.length) return none(`No product was sold in ${p.label}.`); const fast = sold.filter((s) => s.qty > 0).slice(0, 5), slow = sold.filter((s) => s.qty > 0).slice(-5).reverse(); return { answer: `**Fast-moving (${p.label}):**\n${line(fast.map((s) => [s.name, `${s.qty} sold`]), 5)}\n**Slow-moving:**\n${line(slow.map((s) => [s.name, `${s.qty} sold`]), 5)}`, table: table(['Item', 'Units sold', 'Value (₹)'], sold.slice(0, 15).map((s) => [s.name, s.qty, r2(s.value)])), assumptions: ['Units sold net of sales returns. Products that did not sell at all are under "not sold in 90 days".'] }; },
  async i_best(c) { const p = await period(c, 'this financial year'); const s = (await ins.netSoldByItem(p.from, p.to)).filter((x) => x.qty > 0).sort((a, b) => b.qty - a.qty); if (!s.length) return none(`No product was sold in ${p.label}.`); return { answer: `**${s[0].name} sells the most in ${p.label}: ${s[0].qty} units** (${inr(r2(s[0].value))}).\n${line(s.map((x) => [x.name, `${x.qty} units`, inr(r2(x.value))]), 5)}`, table: table(['Item', 'Units', 'Value (₹)'], s.slice(0, 10).map((x) => [x.name, x.qty, r2(x.value)])), assumptions: ['By units sold, net of sales returns.'] }; },

  async v_daybook(c) { const p = await period(c, 'today'); const rows = await all(`SELECT v.voucher_no, v.voucher_type, v.date, v.total_amount, p.name AS party FROM vouchers v LEFT JOIN ledgers p ON p.id = v.party_ledger_id WHERE v.date >= ? AND v.date <= ? ORDER BY v.date DESC, v.id DESC`, [p.from, p.to]); return { answer: rows.length ? `**Day Book for ${p.label}: ${rows.length} voucher(s).**\n${line(rows.map((r) => [r.voucher_no, r.voucher_type, r.party || '', inr(r2(r.total_amount))]), 12)}` : `**There are no vouchers for ${p.label}.**`, table: rows.length ? table(['Voucher', 'Type', 'Party', 'Amount (₹)'], rows.slice(0, 50).map((r) => [r.voucher_no, r.voucher_type, r.party || '', r2(r.total_amount)])) : null, assumptions: ['Say "open Day Book" for the full register.'] }; },
  async v_count(c) { const p = await period(c, 'today'); const rows = await all(`SELECT voucher_type, COUNT(*) AS n FROM vouchers WHERE date >= ? AND date <= ? GROUP BY voucher_type ORDER BY n DESC`, [p.from, p.to]); const total = rows.reduce((s, r) => s + r.n, 0); return { answer: total ? `**${total} voucher(s) for ${p.label}:** ${rows.map((r) => `${r.n} ${r.voucher_type}`).join(', ')}.` : `**No voucher was entered for ${p.label}.**`, table: total ? table(['Type', 'Vouchers'], rows.map((r) => [r.voucher_type, r.n])) : null, assumptions: ['Vouchers dated in the period (the voucher date, not the day it was keyed in).'] }; },
  async v_find(c) { const m = /(?:voucher\s*(?:no\.?|number)?\s*)([a-z0-9][\w\-/]*\d)\b/i.exec(c.raw || c.q); const no = m ? m[1] : null; if (!no) return need('Say the voucher number, for example "find voucher SV-001".'); const rows = await all(`SELECT v.id, v.voucher_no, v.voucher_type, v.date, v.total_amount, v.narration, p.name AS party FROM vouchers v LEFT JOIN ledgers p ON p.id = v.party_ledger_id WHERE LOWER(v.voucher_no) = LOWER(?) OR LOWER(v.reference_no) = LOWER(?)`, [no, no]); return { answer: rows.length ? `**${rows.length} voucher(s) match ${no}:**\n${line(rows.map((r) => [r.voucher_no, r.voucher_type, r.date, r.party || '', inr(r2(r.total_amount))]), 5)}` : `**No voucher numbered ${no} was found** in this company.`, table: rows.length ? table(['Voucher', 'Type', 'Date', 'Party', 'Amount (₹)'], rows.map((r) => [r.voucher_no, r.voucher_type, r.date, r.party || '', r2(r.total_amount)])) : null, assumptions: ['Matches the voucher number or the reference number exactly.'] }; },
  async v_payments(c) { const p = await period(c, 'this month'); return listType('Payment', p); },
  async v_receipts(c) { const p = await period(c, 'today'); return listType('Receipt', p); },
  async v_journals(c) { const p = await period(c, 'today'); return listType('Journal', p); },
  async v_pending() { const n = (await get(`SELECT COUNT(*) AS c FROM recurring_drafts WHERE status = 'pending'`).catch(() => ({ c: 0 }))).c; return { answer: n ? `**${n} recurring voucher(s) are waiting for your confirmation.** They will not post until you confirm them.` : '**No voucher is waiting.** RRE posts a voucher as soon as it is saved; only recurring vouchers wait for confirmation, and none are pending.', table: null, assumptions: ['RRE has no draft or approval status on ordinary vouchers.'] }; },
  async v_ledgers() { const r = await all(`SELECT l.name, g.name AS grp, l.created_at FROM ledgers l JOIN account_groups g ON g.id = l.group_id ORDER BY l.id DESC LIMIT 8`); return { answer: `**RRE does not record when a ledger was edited**; these are the most recently created ledgers:\n${line(r.map((x) => [x.name, x.grp, String(x.created_at || '').slice(0, 10)]), 8)}`, table: table(['Ledger', 'Group', 'Created'], r.map((x) => [x.name, x.grp, String(x.created_at || '').slice(0, 10)])), assumptions: ['Newest by creation, not by last change.'] }; },
  async v_above(c) { const m = /(?:above|over|more than|greater than|exceeding)\s*(?:₹|rs\.?|inr)?\s*([\d,]+(?:\.\d+)?)\s*(lakh|lac|crore|thousand|k)?/.exec(c.q); if (!m) return need('Above what amount? For example "find transactions above 50000".'); const mult = { lakh: 1e5, lac: 1e5, crore: 1e7, thousand: 1e3, k: 1e3 }[m[2]] || 1, x = Number(m[1].replace(/,/g, '')) * mult; const p = await period(c, 'this month'); const rows = await all(`SELECT v.voucher_no, v.voucher_type, v.date, v.total_amount, pl.name AS party FROM vouchers v LEFT JOIN ledgers pl ON pl.id = v.party_ledger_id WHERE v.total_amount > ? AND v.date >= ? AND v.date <= ? ORDER BY v.total_amount DESC`, [x, p.from, p.to]); return { answer: rows.length ? `**${rows.length} voucher(s) above ${inr(x)} in ${p.label}:**\n${line(rows.map((r) => [r.voucher_no, r.voucher_type, r.party || '', inr(r2(r.total_amount))]), 10)}` : `**No voucher above ${inr(x)} in ${p.label}.**`, table: rows.length ? table(['Voucher', 'Type', 'Party', 'Amount (₹)'], rows.slice(0, 50).map((r) => [r.voucher_no, r.voucher_type, r.party || '', r2(r.total_amount)])) : null, assumptions: ['Voucher total, including tax.'] }; },

  async in_why_sales(c) {
    const cur = { from: `${c.asOf.slice(0, 7)}-01`, to: c.asOf }, prev = sameDaysLastMonth(c.asOf);
    const a = await ins.salesBreakdown(cur.from, cur.to), b = await ins.salesBreakdown(prev.from, prev.to), d = r2(a.net_sales_excl_tax - b.net_sales_excl_tax);
    if (d >= 0) return { answer: `**Sales have not decreased:** ${inr(a.net_sales_excl_tax)} so far this month against ${inr(b.net_sales_excl_tax)} in the same days last month (up ${inr(d)}).`, table: null, assumptions: [] };
    const prevBy = new Map(b.by_customer.map((x) => [x.name, x.amount])), curBy = new Map(a.by_customer.map((x) => [x.name, x.amount]));
    const ch = [...new Set([...prevBy.keys(), ...curBy.keys()])].map((n) => ({ name: n, d: r2((curBy.get(n) || 0) - (prevBy.get(n) || 0)) })).filter((x) => x.d < 0).sort((x, y) => x.d - y.d).slice(0, 5);
    return { answer: `**Sales are down ${inr(-d)}**: ${inr(a.net_sales_excl_tax)} so far this month against ${inr(b.net_sales_excl_tax)} in the same days last month (${a.invoices} invoice(s) against ${b.invoices}).${ch.length ? `\nBiggest falls by customer:\n${line(ch.map((x) => [x.name, `−${inr(-x.d)}`]), 5)}` : ''}`, table: ch.length ? table(['Customer', 'Change (₹)'], ch.map((x) => [x.name, x.d])) : null, assumptions: ['Same days last month. The books show where sales fell, not why a customer bought less.'] };
  },
  async in_reduce(c) { const asOf = c.asOf, cur = { from: `${asOf.slice(0, 7)}-01`, to: asOf }, prev = sameDaysLastMonth(asOf); const e = await ins.compareExpenses(cur, prev); const led = (await ins.expensesByLedger(cur.from, cur.to)).sort((a, b) => b.amount - a.amount).slice(0, 5); if (!led.length) return none('No expenses were recorded this month, so there is nothing to look at.'); return { answer: `**Where to look first (this month):**\n${line(led.map((r) => [r.ledger, inr(r.amount)]), 5)}${e.drivers.length ? `\n**Rising fastest compared with last month:**\n${line(e.drivers.filter((d) => d.change > 0).slice(0, 3).map((d) => [d.ledger, `+${inr(d.change)}`]), 3)}` : ''}`, table: table(['Expense ledger', 'This month (₹)'], led.map((r) => [r.ledger, r.amount])), assumptions: ['These are the largest and fastest-growing expenses. Whether any can be reduced is your decision; the books cannot tell.'] }; },
  async in_unusual() {
    const why = await enoughHistory(30, 30); if (why) return none(why);
    const types = await all(`SELECT voucher_type, COUNT(*) AS n, AVG(total_amount) AS m FROM vouchers GROUP BY voucher_type HAVING COUNT(*) >= 10`);
    const out = [];
    for (const t of types) {
      const sd = Math.sqrt((await get('SELECT AVG((total_amount - ?) * (total_amount - ?)) AS v FROM vouchers WHERE voucher_type = ?', [t.m, t.m, t.voucher_type])).v || 0);
      if (sd <= 0) continue;
      out.push(...await all(`SELECT v.voucher_no, v.voucher_type, v.date, v.total_amount, p.name AS party FROM vouchers v LEFT JOIN ledgers p ON p.id = v.party_ledger_id WHERE v.voucher_type = ? AND v.total_amount > ? ORDER BY v.total_amount DESC LIMIT 3`, [t.voucher_type, t.m + 3 * sd]));
    }
    return { answer: out.length ? `**${out.length} voucher(s) are far larger than usual for their type** (more than 3 standard deviations above the average):\n${line(out.map((r) => [r.voucher_no, r.voucher_type, r.party || '', inr(r2(r.total_amount))]), 8)}` : '**Nothing stands out:** no voucher is far larger than usual for its type.', table: out.length ? table(['Voucher', 'Type', 'Date', 'Party', 'Amount (₹)'], out.map((r) => [r.voucher_no, r.voucher_type, r.date, r.party || '', r2(r.total_amount)])) : null, assumptions: ['Statistical outliers by voucher type (types with at least 10 vouchers). Unusual does not mean wrong; check the entries.'] };
  },
  async in_delay() { const rows = await all(`SELECT l.name, AVG(julianday(v.date) - julianday(n.due_date)) AS delay, COUNT(*) AS n FROM bill_allocations b JOIN vouchers v ON v.id = b.voucher_id JOIN ledgers l ON l.id = b.ledger_id
      JOIN bill_allocations n ON n.bill_ref = b.bill_ref AND n.ledger_id = b.ledger_id AND n.bill_type = 'New Ref' AND n.due_date IS NOT NULL WHERE b.bill_type = 'Agst Ref' AND v.voucher_type = 'Receipt' GROUP BY l.id HAVING COUNT(*) >= 2 AND delay > 0 ORDER BY delay DESC`); if (!rows.length) return none('No customer has paid at least two bills after the due date, so no pattern of delay shows yet.'); return { answer: `**${rows.length} customer(s) usually pay after the due date:**\n${line(rows.map((r) => [r.name, `${Math.round(r.delay)} days late on average`, `${r.n} bills`]), 8)}`, table: table(['Customer', 'Average days late', 'Bills settled'], rows.map((r) => [r.name, Math.round(r.delay), r.n])), assumptions: ['From bills settled by Receipt vouchers: days between the due date and the receipt date. Only customers with at least two such bills.'] }; },
  async in_six(c) { const why = await enoughHistory(10, 30); const s = (await ins.monthlySeries(c.asOf, 6)).filter((m) => m.complete || true); if (why && s.filter((m) => m.sales || m.expenses).length < 2) return none(why); return { answer: `**The last six months:**\n${line(s.map((m) => [m.month + (m.complete ? '' : ' (so far)'), `sales ${inr(m.sales)}`, `profit ${inr(m.net_profit)}`]), 6)}`, table: table(['Month', 'Sales (₹)', 'Expenses (₹)', 'Net profit (₹)'], s.map((m) => [m.month, m.sales, m.expenses, m.net_profit])), assumptions: ['Net sales and expenses before tax; the latest month may be part-way through.'] }; },
  async in_cash_next(c) { const why = await enoughHistory(20, 60); if (why) return none(why); const f = await ins.cashflowForecast(c.asOf, { days: 30 }); return { answer: `**Estimate, not an accounting figure: cash and bank about ${inr(f.closing_balance)} in 30 days** (${inr(f.opening_balance)} today); lowest point ${inr(f.lowest_point.balance)} around ${f.lowest_point.date}.${f.warning ? `\n⚠️ ${f.warning}` : ''}`, table: table(['Week', 'Cash in (₹)', 'Cash out (₹)', 'Closing (₹)'], f.weeks.map((w) => [`${w.from} → ${w.to}`, w.inflow, w.outflow, w.closing])), assumptions: f.assumptions, estimate: true }; },
  async in_dups() { const rows = await all(`SELECT voucher_type, date, total_amount, p.name AS party, COUNT(*) AS n, GROUP_CONCAT(voucher_no) AS nos FROM vouchers v LEFT JOIN ledgers p ON p.id = v.party_ledger_id WHERE v.total_amount > 0 GROUP BY voucher_type, party_ledger_id, date, total_amount HAVING COUNT(*) > 1 ORDER BY total_amount DESC LIMIT 10`); return { answer: rows.length ? `**${rows.length} possible duplicate(s):** same type, party, date and amount.\n${line(rows.map((r) => [r.nos, r.voucher_type, r.party || '', inr(r2(r.total_amount))]), 8)}` : '**No possible duplicate found:** no two vouchers share the same type, party, date and amount.', table: rows.length ? table(['Vouchers', 'Type', 'Party', 'Date', 'Amount (₹)'], rows.map((r) => [r.nos, r.voucher_type, r.party || '', r.date, r2(r.total_amount)])) : null, assumptions: ['A match is only a lead: two genuine, identical transactions on one day look the same.'] }; },
  async in_unusual_exp(c) { const cur = { from: `${c.asOf.slice(0, 7)}-01`, to: c.asOf }, prev = sameDaysLastMonth(c.asOf); const e = await ins.compareExpenses(cur, prev); const big = e.rows.filter((r) => Math.abs(r.change) >= 1000 && (r.change_pct === null || Math.abs(r.change_pct) >= 50)); return { answer: big.length ? `**${big.length} expense ledger(s) changed sharply** against the same days last month:\n${line(big.map((r) => [r.ledger, `${inr(r.current)} now`, `${inr(r.previous)} before`, r.change_pct === null ? 'new' : `${r.change_pct > 0 ? '+' : ''}${r.change_pct}%`]), 8)}` : '**No expense changed sharply** (50% and at least ₹1,000) against the same days last month.', table: big.length ? table(['Ledger', 'Now (₹)', 'Before (₹)', 'Change %'], big.map((r) => [r.ledger, r.current, r.previous, r.change_pct])) : null, assumptions: ['Compared with the same days last month; a sharp change is a prompt to look, not a mistake.'] }; },
  async in_profit_products(c) {
    const p = await period(c, 'this financial year'); const sold = (await ins.netSoldByItem(p.from, p.to)).filter((s) => s.qty > 0); const cost = await ins.costPerUnitMap(p.to);
    const rows = sold.map((s) => ({ name: s.name, qty: s.qty, profit: r2(s.value - s.qty * (cost.get(s.id) || 0)), value: r2(s.value) })).sort((a, b) => b.profit - a.profit);
    if (!rows.length) return none(`No stock item was sold in ${p.label}.`);
    return { answer: `**${rows[0].name} gives the highest profit in ${p.label}: ${inr(rows[0].profit)}.**\n${line(rows.map((r) => [r.name, inr(r.profit), `${r.qty} sold`]), 5)}`, table: table(['Item', 'Sales (₹)', 'Profit (₹)', 'Units'], rows.slice(0, 10).map((r) => [r.name, r.value, r.profit, r.qty])), assumptions: ['Profit = sales value less units sold × weighted-average purchase cost. An estimate of cost, so treat it as a guide.'] };
  },
  async in_fy_compare(c) { const fy = await fyRange(c.asOf); const a = await ins.periodProfit(fy.from, fy.to), b = await ins.periodProfit(fy.prevFrom, fy.prevTo); const pur = [await sumNet(['Purchase Accounts'], fy.from, fy.to, false), await sumNet(['Purchase Accounts'], fy.prevFrom, fy.prevTo, false)]; if (!b.revenue && !pur[1] && !b.indirect_expenses) return none(`There is no data for the previous financial year (${fy.prevFrom} to ${fy.prevTo}), so there is nothing to compare with.`); return { answer: `**This financial year to date: sales ${inr(a.revenue)}, net profit ${inr(a.net_profit)}** against the whole of the previous year: sales ${inr(b.revenue)}, net profit ${inr(b.net_profit)}.`, table: table(['', `${fy.from} to ${fy.to}`, `${fy.prevFrom} to ${fy.prevTo}`], [['Sales (₹)', a.revenue, b.revenue], ['Purchases (₹)', pur[0], pur[1]], ['Net profit (₹)', a.net_profit, b.net_profit]]), assumptions: ['The current year is part-way through, so it is compared with a full previous year.', ins.PROFIT_METHOD] }; },
  async in_risks(c) {
    const s = await ins.dailySummary(c.asOf); const h = s.health;
    const low = h.components ? h.components.filter((x) => x.usable && x.score < 50) : [];
    const items = [...s.recommendations.slice(0, 5).map((r) => [r.title, r.because]), ...low.map((x) => [`${x.label} is weak (${x.score}/100)`, x.explain])];
    return { answer: items.length ? `**${items.length} thing(s) to watch:**\n${line(items.map(([a, b]) => [a, b]), 6)}` : '**Nothing stands out as a risk** in the figures the books hold.', table: items.length ? table(['Risk', 'Because'], items) : null, assumptions: ['These come from the indicators in your books (overdue money, cash, stock, expense growth). They are observations, not predictions.'] };
  },
  async in_health(c) { const h = await ins.healthScore(c.asOf); return { answer: h.score === null ? '**Not enough data to score the business yet.**' : `**Business health score: ${h.score}/100 (${h.band}).**\n` + h.components.filter((x) => x.usable).sort((a, b) => a.score - b.score).slice(0, 4).map((x) => `• ${x.label}: ${x.score}/100 — ${x.explain}`).join('\n'), table: table(['Component', 'Weight', 'Value', 'Score'], h.components.map((x) => [x.label, x.weight, x.value === null ? '—' : `${x.value} ${x.unit}`, x.score === null ? 'n/a' : x.score])), assumptions: [h.method] }; }
};
H.c_total_bank = async () => { const B = await require('./answers').balances(); const ids = await descendants(['Bank Accounts']); const L = B.filter((l) => ids.has(l.group_id)); const tot = L.reduce((a, l) => a + (l.balance || 0), 0); return { answer: L.length ? `**Total bank balance: ${inr(tot)}**\n${line(L.map((l) => [l.name, inr(l.balance)]), 10)}` : '**No bank account is set up in the books.**', table: L.length ? table(['Bank account', 'Balance (₹)'], L.map((l) => [l.name, l.balance])) : null, assumptions: ['Closing balance of every ledger under Bank Accounts, as in the Balance Sheet.'] }; };
H.c_bank = H.c_total_bank;
H.cu_top10 = H.s_top10; H.su_owe = H.su_total;
H.pl_year = (c) => require('../assistant').ask('net profit this financial year');
H.cu_pending = () => require('./answers').answer('receivables', '');
H.cu_total = H.cu_pending;
H.i_reorder = () => require('../assistant').ask('low stock items');
H.in_reorder = H.i_reorder;
H.i_item = async (c) => require('../assistant').ask(`how much stock available ${c.q}`);
const taxAsk = async (c, when) => { const co = await get('SELECT country_code FROM company_info LIMIT 1').catch(() => null); const vat = co && co.country_code && co.country_code !== 'IN'; return require('../assistant').ask(`${vat ? 'vat' : 'gst'} liability ${when || ''}`); };
H.g_liab = (c) => taxAsk(c, 'this month'); H.g_net = (c) => taxAsk(c, 'this month');

// tax: CGST/SGST/IGST and input credit, for a company that records GST
async function taxLedgers(c) {
  const L = await all(`SELECT l.id, l.name FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE g.name = 'Duties & Taxes'`);
  return L;
}
async function taxFigure(c, kind, side) {
  const p = await period(c, 'this month'); const L = (await taxLedgers(c)).filter((l) => new RegExp(`^${side}\\s+${kind}\\b`, 'i').test(l.name));
  if (!L.length) return { none: true, p };
  const r = await get(`SELECT COALESCE(SUM(${side.toLowerCase() === 'output' ? 'e.credit_amount - e.debit_amount' : 'e.debit_amount - e.credit_amount'}), 0) AS n FROM ledger_entries e JOIN vouchers v ON v.id = e.voucher_id WHERE e.ledger_id IN (${L.map(() => '?').join(',')}) AND v.date >= ? AND v.date <= ?`, [...L.map((l) => l.id), p.from, p.to]);
  return { value: r2(r.n), p, ledgers: L.map((l) => l.name) };
}
const notIndia = async () => { const co = await get('SELECT country_code FROM company_info LIMIT 1').catch(() => null); return !!(co && co.country_code && co.country_code !== 'IN'); };
for (const [id, kind] of [['g_cgst', 'CGST'], ['g_sgst', 'SGST'], ['g_igst', 'IGST']]) {
  H[id] = async (c) => { if (await notIndia()) return none(`**${kind} is an Indian GST tax and does not apply to this company.** Ask for its VAT liability instead.`); const t = await taxFigure(c, kind, 'Output'); return t.none ? none(`**There is no Output ${kind} ledger** in this company, so no ${kind} has been recorded.`) : { answer: `**${kind} collected for ${t.p.label}: ${inr(t.value)}.**`, table: null, assumptions: [`Credits less debits on the Output ${kind} ledgers (${t.ledgers.join(', ')}) for vouchers dated in the period.`] }; };
}
H.g_itc = async (c) => { const t = ['CGST', 'SGST', 'IGST', 'UTGST']; const p = await period(c, 'this month'); const parts = []; for (const k of t) { const r = await taxFigure(c, k, 'Input'); if (!r.none) parts.push([k, r.value]); } if (!parts.length) return none('There are no Input tax ledgers in this company, so no input tax credit has been recorded.'); const tot = r2(parts.reduce((s, [, v]) => s + v, 0)); return { answer: `**Input tax credit for ${p.label}: ${inr(tot)}**\n${line(parts.map(([k, v]) => [`Input ${k}`, inr(v)]), 4)}`, table: table(['Tax', 'Amount (₹)'], parts), assumptions: ['Debits less credits on the Input tax ledgers for vouchers dated in the period.'] }; };
H.g_cvp = async (c) => { const out = [], inn = []; for (const k of ['CGST', 'SGST', 'IGST', 'UTGST']) { const o = await taxFigure(c, k, 'Output'), i = await taxFigure(c, k, 'Input'); if (!o.none) out.push(o.value); if (!i.none) inn.push(i.value); } const p = await period(c, 'this month'); const o = r2(out.reduce((s, v) => s + v, 0)), i = r2(inn.reduce((s, v) => s + v, 0)); return { answer: `**Tax collected on sales: ${inr(o)}; tax paid on purchases: ${inr(i)}; ${o - i >= 0 ? 'payable' : 'credit carried forward'} ${inr(Math.abs(r2(o - i)))}** (${p.label}).`, table: table(['', 'Amount (₹)'], [['Collected (output)', o], ['Paid on purchases (input)', i], ['Net', r2(o - i)]]), assumptions: ['From the Output and Input tax ledgers. Tax already paid to the government is not deducted.'] }; };
H.g_fy = (c) => H.g_cvp({ ...c, q: c.q + ' this financial year' });
H.g_rates = async (c) => { const p = await period(c, 'this month'); const r = await all(`SELECT COALESCE(NULLIF(i.line_gst_rate, 0), s.gst_rate, 0) AS rate, COUNT(DISTINCT v.id) AS n, COALESCE(SUM(i.amount), 0) AS taxable FROM inventory_entries i JOIN vouchers v ON v.id = i.voucher_id LEFT JOIN stock_items s ON s.id = i.stock_item_id WHERE v.voucher_type = 'Sales' AND v.date >= ? AND v.date <= ? GROUP BY rate ORDER BY rate`, [p.from, p.to]); if (!r.length) return none(`There are no sales of stock items in ${p.label}, so no rate summary can be given.`); return { answer: `**Sales by GST rate, ${p.label}:**\n${line(r.map((x) => [`${x.rate}%`, inr(r2(x.taxable)), `${x.n} invoice(s)`]), 8)}`, table: table(['GST rate', 'Taxable value (₹)', 'Invoices'], r.map((x) => [x.rate, r2(x.taxable), x.n])), assumptions: ['Stock-item lines of Sales vouchers, by the line rate. Sales without stock items carry no rate on the line and are not in this table.'] }; };
H.g_missing = async (c) => { const p = await period(c, 'this month'); const r = await all(`SELECT v.voucher_no, v.date, v.total_amount, pl.name AS party FROM vouchers v LEFT JOIN ledgers pl ON pl.id = v.party_ledger_id LEFT JOIN voucher_gst g ON g.voucher_id = v.id WHERE v.voucher_type = 'Sales' AND v.date >= ? AND v.date <= ? AND COALESCE(NULLIF(g.gstin, ''), NULLIF(pl.gstin, '')) IS NULL ORDER BY v.date DESC`, [p.from, p.to]); return { answer: r.length ? `**${r.length} sales invoice(s) in ${p.label} have no GSTIN** (B2C sales are normal without one):\n${line(r.map((x) => [x.voucher_no, x.party || 'no party', inr(r2(x.total_amount))]), 8)}` : `**Every sales invoice in ${p.label} has a GSTIN.**`, table: r.length ? table(['Invoice', 'Date', 'Party', 'Amount (₹)'], r.map((x) => [x.voucher_no, x.date, x.party || '', r2(x.total_amount)])) : null, assumptions: ['No GSTIN on the voucher or on the party ledger. A sale to an unregistered buyer legitimately has none.'] }; };

async function descendants(names) {
  const rows = await all('SELECT id, parent_id, name FROM account_groups');
  const ids = new Set(rows.filter((g) => names.includes(g.name)).map((g) => g.id));
  let grew = true; while (grew) { grew = false; for (const g of rows) if (g.parent_id && ids.has(g.parent_id) && !ids.has(g.id)) { ids.add(g.id); grew = true; } }
  return ids;
}
async function listType(type, p) {
  const rows = await all(`SELECT v.voucher_no, v.date, v.total_amount, v.narration, pl.name AS party FROM vouchers v LEFT JOIN ledgers pl ON pl.id = v.party_ledger_id WHERE v.voucher_type = ? AND v.date >= ? AND v.date <= ? ORDER BY v.date DESC, v.id DESC`, [type, p.from, p.to]);
  const total = r2(rows.reduce((s, r) => s + r.total_amount, 0));
  return { answer: rows.length ? `**${rows.length} ${type.toLowerCase()} voucher(s) for ${p.label}, ${inr(total)} in all:**\n${line(rows.map((r) => [r.voucher_no, r.party || r.narration || '', inr(r2(r.total_amount))]), 10)}` : `**There are no ${type.toLowerCase()} vouchers for ${p.label}.**`, table: rows.length ? table(['Voucher', 'Date', 'Party', 'Amount (₹)'], rows.slice(0, 50).map((r) => [r.voucher_no, r.date, r.party || '', r2(r.total_amount)])) : null, assumptions: [] };
}

/**
 * Answers a question of the library. Returns null when the id has no handler of its own (the caller then uses the general
 * reading). `perms` decides whether a financial figure may be given.
 */
async function answer(id, text, { perms = null, hint = null } = {}) {
  const fn = H[id];
  if (typeof fn !== 'function') return null;
  const q = BY_ID.get(id);
  if (q && perms && !perms.canViewFinancials && isFinancial(q)) return { answer: `Your role (${perms.role}) is not permitted to view financial results, so I can't answer that.`, table: null, assumptions: [], restricted: true };
  const c = await ctx(text, hint); c.raw = String(text || '');
  if (/^g_(cgst|sgst|igst|missing|rates)$/.test(id) && (await notIndia())) return none('**This is an Indian GST question and does not apply to this company\'s tax system.** Ask for its VAT liability instead.');
  const r = await fn(c);
  return r;
}

module.exports = { CATALOGUE, CATS, suggestions, detect, answer, BY_ID, isFinancial, NON_FINANCIAL };
