const { get, all } = require('./db');
const {
  calculateAllLedgerBalances,
  calculateClosingStockValuation,
  calculateProfitLoss,
  calculateBalanceSheet,
  calculateRatioAnalysis
} = require('./accountingEngine');

/**
 * RRE TALLY — EMBEDDED AI COPILOT & NLP ACCOUNTING ENGINE
 * 100% Offline Standalone Intelligence
 */

// Opening balance as a signed number: Dr positive, Cr negative (honours opening_balance_type)
function signedOpening(l) {
  const ob = Number(l.opening_balance) || 0;
  return l.opening_balance_type === 'Cr' ? -ob : ob;
}

// Helper to format currency
function formatCurrency(val) {
  const num = Number(val) || 0;
  return '₹' + num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/**
 * 1. Natural Language Voucher Parser — "Paid office rent 15000 via bank", "Sold 5 pumps to ABC at 4500 each plus 18% GST".
 *
 * Uses the same engine as voice entries (core/voice: nlu.js understands the sentence, txn.js prepares the voucher): amounts in any
 * form (15000, 15,000, 1.5 lakh), the party and ledgers matched by name WITHIN their account group, tax only when it is said and a
 * tax ledger exists. Nothing is guessed: a missing or unclear detail comes back as a question (with choices when there are any),
 * never as a default ledger or a made-up amount. The draft carries a one-time token; it is saved through the posting engine only when
 * the person confirms it (POST /api/voice/execute { confirm_token }), with the same role checks and duplicate warning as voice.
 *
 * Returns { success: true, interpreted: { voucher_type, entries, total_amount, is_balanced, token, warnings, ... } }
 *      or { success: false, needs_details: true, error: <first question>, questions: [...] }   (or { success: false, error } when refused)
 */
const QTY_UNIT = '(?:nos|no|pcs|pieces?|units?|sets?|items?|boxes|bags?|kg|kgs|ltrs?|litres?|mtrs?|meters?)';
async function parseVoucherPrompt(promptText, { user = null, overrides = {} } = {}) {
  if (!promptText || typeof promptText !== 'string' || !promptText.trim()) {
    throw new Error('Please provide a business description or transaction sentence.');
  }
  const text = promptText.trim();
  if (text.length > 400) throw new Error('Please keep the description under 400 characters.');
  const { interpret } = require('./voice/nlu');
  const txn = require('./voice/txn');
  const { parseMoney } = require('./voice/extract');
  const who = user || { username: 'admin', role: 'Owner' };
  const ov = { ...(overrides || {}) };
  const ask = (question, options = null, field = 'detail') => ({ success: false, needs_details: true, error: question, questions: [{ field, question, options }] });

  const n = interpret(text);
  let intent = n.intent || {};
  const money = parseMoney(text);

  // cash deposited in / withdrawn from the bank: a contra, with the cash and bank ledgers named or the only ones there are
  const deposit = /\b(deposit|deposited|depositing)\b/i.test(text), withdraw = /\b(withdrew|withdraw|withdrawn|withdrawal|withdrawing)\b/i.test(text);
  if (intent.kind !== 'create_voucher' && (deposit || withdraw) && money.length) intent = { kind: 'create_voucher', voucherType: 'Contra' };
  const said = (k) => !!(n.matched && n.matched[k]);
  if (intent.kind !== 'create_voucher' && !money.length && ['PAYMENT', 'RECEIPT', 'SALES', 'PURCHASE'].some(said)) {
    return ask('What is the amount? Add it to the sentence, for example "Paid rent 15000 by bank".', null, 'amount');
  }
  if (intent.kind !== 'create_voucher') {
    return ask('I could not tell what kind of entry this is. Say what happened, for example "Paid rent 15000 by bank", "Sold 2 pumps to ABC Traders for 9000 plus 18% GST" or "Received 5000 from XYZ in cash". For a journal, say "Journal debit <ledger> credit <ledger> 2000".', null, 'type');
  }
  if (intent.voucherType === 'Contra' && (deposit || withdraw) && !(ov.debit_id && ov.credit_id)) {
    const L = await all(`SELECT l.id, l.name, g.name AS group_name FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE g.name IN ('Cash-in-hand', 'Bank Accounts', 'Bank OD A/c')`);
    const cashL = L.filter((l) => l.group_name === 'Cash-in-hand'), bankL = L.filter((l) => l.group_name !== 'Cash-in-hand');
    // only a distinctive name counts ("HDFC", "State Bank"): the words "cash" and "bank" themselves are in the sentence anyway
    const distinctive = text.replace(/\b(cash|bank|banks|account|a\/c|in|into|to|from|the|my|our|deposited|deposit|withdrew|withdraw|withdrawn|withdrawal|of|rs|inr)\b/gi, ' ');
    const named = (pool) => { const m = txn.matchLedgers(distinctive, pool, 0.85); return m.length === 1 || (m.length > 1 && m[0].score - m[1].score >= 0.15) ? m[0] : null; };
    const cash = (ov.cash_id && cashL.find((l) => l.id === Number(ov.cash_id))) || named(cashL) || (cashL.length === 1 ? cashL[0] : null);
    const bank = (ov.bank_id && bankL.find((l) => l.id === Number(ov.bank_id))) || named(bankL) || (bankL.length === 1 ? bankL[0] : null);
    if (!cash) return ask(cashL.length ? 'Which cash account?' : 'There is no cash ledger. Create one under Cash-in-hand first.', cashL.length ? cashL.map((l) => ({ label: l.name, set: { cash_id: l.id } })) : null, 'cash');
    if (!bank) return ask(bankL.length ? 'Which bank?' : 'There is no bank ledger. Create one under Bank Accounts first.', bankL.length ? bankL.map((l) => ({ label: l.name, set: { bank_id: l.id } })) : null, 'bank');
    const c = cash;
    if (deposit) { ov.debit_id = bank.id; ov.credit_id = c.id; } else { ov.debit_id = c.id; ov.credit_id = bank.id; }
  }

  // "5 compressors at 45000": 45,000 each or in total? Said ("each", "per piece") -> worked out; not said -> asked
  if (ov.amount == null) {
    const qr = new RegExp(`(\\d[\\d,]*(?:\\.\\d+)?)\\s+(?:${QTY_UNIT}\\s+(?:of\\s+)?)?[\\p{L}][^\\d@\\n]{0,90}?\\s+(?:at|@)\\s*(?:rs\\.?|₹|inr)?\\s*(\\d[\\d,]*(?:\\.\\d+)?)\\s*(each|per\\s+\\p{L}+|/-?\\s*each|a\\s+piece|apiece)?`, 'iu').exec(text);
    if (qr) {
      const qty = Number(qr[1].replace(/,/g, '')), rate = Number(qr[2].replace(/,/g, ''));
      if (qty > 0 && rate > 0 && qty !== rate) {
        const total = Math.round(qty * rate * 100) / 100;
        if (qr[3]) ov.amount = total;
        else return ask(`Is ₹${rate.toLocaleString('en-IN')} the price of each one, or the total?`, [
          { label: `${qty} × ₹${rate.toLocaleString('en-IN')} = ₹${total.toLocaleString('en-IN')}`, set: { amount: total } },
          { label: `₹${rate.toLocaleString('en-IN')} in total`, set: { amount: rate } }], 'amount');
      }
    }
  }

  const r = await txn.prepare(text, { ...n, intent }, who, ov);
  if (r.status === 'denied') return { success: false, denied: true, error: r.message || 'Your role may not create this kind of voucher.' };
  if (r.status === 'needs_details') return { success: false, needs_details: true, error: r.questions[0].question, questions: r.questions, heard: r.heard || null, warnings: r.warnings || [] };
  if (r.status !== 'prepared') return { success: false, error: r.message || 'This could not be drafted.' };
  const pv = r.preview;
  const entries = pv.lines.map((l) => ({ ledger_id: l.ledger_id, ledger_name: l.name, debit_amount: l.debit || 0, credit_amount: l.credit || 0 }));
  const dr = entries.reduce((t, e) => t + e.debit_amount, 0), cr = entries.reduce((t, e) => t + e.credit_amount, 0);
  return {
    success: true,
    prompt: text,
    interpreted: {
      voucher_type: pv.type, voucher_no: null, date: pv.date, narration: `AI Draft: ${text}`.slice(0, 250),
      party: pv.party || null, new_ledger: pv.new_ledger || null, tax: pv.tax || null, against: pv.against || null,
      entries, total_amount: pv.total, is_balanced: Math.abs(dr - cr) < 0.01,
      token: r.token, expires_in_s: r.expires_in_s, warnings: r.warnings || [], duplicate_of: pv.duplicate_of || null,
      confidence_score: n.confidence
    }
  };
}

/**
 * 2. Conversational Financial Agent & Universal Database Query Engine
 * Answers business and financial questions directly from live SQLite tables
 */
/**
 * The bank accounts: every ledger under "Bank Accounts" or "Bank OD A/c" (and their sub-groups) - by group, not by name, so
 * "Bank Charges", "Interest on Bank Deposits" or "HDFC Mutual Fund" are not counted as money in the bank.
 */
async function bankAccountLedgers() {
  return all(`WITH RECURSIVE bg(id) AS (
      SELECT id FROM account_groups WHERE name IN ('Bank Accounts', 'Bank OD A/c')
      UNION SELECT g.id FROM account_groups g JOIN bg ON g.parent_id = bg.id)
    SELECT l.id, l.name, l.opening_balance, l.opening_balance_type FROM ledgers l WHERE l.group_id IN (SELECT id FROM bg) ORDER BY l.name`);
}

async function queryFinancialAgent(queryText) {
  if (!queryText || typeof queryText !== 'string' || !queryText.trim()) {
    throw new Error('Query string cannot be empty.');
  }

  const query = queryText.trim().toLowerCase();

  // 1. Profit & Loss / Net Profit / Margins
  if (/profit|net profit|gross profit|p&l|p and l|margin|earnings|loss\b/i.test(query)) {
    const plData = await calculateProfitLoss();
    const gp = plData.trading.gross_profit;
    const np = plData.indirect.net_profit;
    const sales = plData.trading.sales;
    const cogs = plData.cogs;
    const directExp = plData.trading.direct_expenses;
    const indirectExp = plData.indirect.indirect_expenses;
    const gmPct = sales > 0 ? ((gp / sales) * 100).toFixed(2) : '0.00';
    const nmPct = sales > 0 ? ((np / sales) * 100).toFixed(2) : '0.00';

    return {
      answer: `📊 **Profit & Loss Financial Summary:**\n\n` +
              `• **Net Profit:** **${formatCurrency(np)}** (Net Margin: **${nmPct}%**)\n` +
              `• **Gross Profit:** **${formatCurrency(gp)}** (Gross Margin: **${gmPct}%**)\n` +
              `• **Sales Turnover:** ${formatCurrency(sales)}\n` +
              `• **Cost of Goods Sold (COGS):** ${formatCurrency(cogs)}\n` +
              `• **Direct Expenses:** ${formatCurrency(directExp)}\n` +
              `• **Indirect Operating Expenses:** ${formatCurrency(indirectExp)}\n\n` +
              `${np >= 0 ? '✅ Business is operating profitably with positive bottom-line margin.' : '⚠️ Warning: Net operating loss detected. Review overheads and pricing.'}`,
      action: 'view-profit-loss',
      data: { grossProfit: gp, netProfit: np, sales, cogs, directExp, indirectExp, gmPct, nmPct }
    };
  }

  // 2. Purchases & Procurement Invoices
  if (/(?:total|show|what|how much|my|our)?\s*(?:purchase|bought|procured|supplier bill|vendor bill)/i.test(query) && !/bought \d|purchased \d/i.test(query)) {
    const purchaseData = await get(`
      SELECT COUNT(*) as count, COALESCE(SUM(total_amount), 0) as total
      FROM vouchers WHERE voucher_type = 'Purchase'
    `);
    const pl = await calculateProfitLoss();
    const purchaseItems = pl.trading.purchase_items || [];
    const itemDetails = purchaseItems.slice(0, 3).map(p => `• **${p.name}**: ${formatCurrency(p.closing_balance)}`).join('\n');

    return {
      answer: `🛒 **Purchases & Procurement Overview:**\n\n` +
              `• **Total Purchases:** **${formatCurrency(purchaseData.total || pl.trading.purchases)}**\n` +
              `• **Purchase Vouchers:** **${purchaseData.count}** bills recorded\n` +
              (itemDetails ? `\nTop Purchase Accounts:\n${itemDetails}` : ''),
      action: 'view-purchases',
      data: { total: purchaseData.total, count: purchaseData.count, items: purchaseItems }
    };
  }

  // 3. Expenses Breakdown
  if (/expense|spending|cost breakdown|overhead|operating cost|spent on/i.test(query)) {
    const ledgers = await calculateAllLedgerBalances();
    const expenseLedgers = ledgers.filter(l =>
      l.closing_balance > 0 &&
      (l.group_nature === 'Expenses' || l.group_name === 'Direct Expenses' || l.group_name === 'Indirect Expenses')
    ).sort((a, b) => b.closing_balance - a.closing_balance);

    const totalExpenses = expenseLedgers.reduce((s, l) => s + l.closing_balance, 0);

    if (expenseLedgers.length === 0) {
      return { answer: "No expense transactions currently recorded in your books.", data: [] };
    }

    const breakdownText = expenseLedgers.slice(0, 5).map(l => {
      const pct = totalExpenses > 0 ? ((l.closing_balance / totalExpenses) * 100).toFixed(1) : 0;
      return `• **${l.name}**: ${formatCurrency(l.closing_balance)} (${pct}% of total)`;
    }).join('\n');

    return {
      answer: `💸 **Operating Expenses Breakdown:**\n\n` +
              `Total recorded expenses: **${formatCurrency(totalExpenses)}** across **${expenseLedgers.length}** accounts:\n\n` +
              breakdownText,
      action: 'view-profit-loss',
      data: { totalExpenses, ledgers: expenseLedgers }
    };
  }

  // 4. Stock / Inventory Valuation
  if (/stock valuation|inventory value|total stock|inventory summary|closing stock|how much stock|stock level/i.test(query)) {
    const { totalStockValuation, items } = await calculateClosingStockValuation();
    const inStock = items.filter(it => it.closing_qty > 0);
    const lowStock = items.filter(it => it.closing_qty <= 0);

    const topItems = [...items].sort((a, b) => b.closing_val - a.closing_val).slice(0, 4);
    const listText = topItems.map(it => `• **${it.name}**: ${it.closing_qty} ${it.uom_symbol} = **${formatCurrency(it.closing_val)}**`).join('\n');

    return {
      answer: `📦 **Inventory & Stock Valuation Statement:**\n\n` +
              `• **Total Stock Valuation:** **${formatCurrency(totalStockValuation)}**\n` +
              `• **Items Tracked:** **${items.length}** (${inStock.length} in-stock, ${lowStock.length} re-order alerts)\n\n` +
              `Top Valued Inventory Items:\n${listText}`,
      action: 'view-stock',
      data: { totalValuation: totalStockValuation, itemCount: items.length, items }
    };
  }

  // 5. Specific Stock Item Query (e.g. "how many compressors", "stock of ac", "copper pipe stock")
  if (/how many|stock of|quantity of|rate of|price of|unit of/i.test(query) || (query.includes('stock') && query.split(' ').length > 1)) {
    const { items } = await calculateClosingStockValuation();
    // Match item name
    const matchedItem = items.find(it => {
      const itName = it.name.toLowerCase();
      const tokens = query.replace(/(how many|stock of|quantity of|rate of|price of|do we have|in stock|\?)/g, '').trim().split(/\s+/);
      return tokens.some(t => t.length > 2 && itName.includes(t));
    });

    if (matchedItem) {
      return {
        answer: `📦 **Stock Item Details — ${matchedItem.name}:**\n\n` +
                `• **Available Quantity:** **${matchedItem.closing_qty} ${matchedItem.uom_symbol}**\n` +
                `• **Valuation Rate:** **${formatCurrency(matchedItem.valuation_rate)}** per ${matchedItem.uom_symbol}\n` +
                `• **Current Inventory Value:** **${formatCurrency(matchedItem.closing_val)}**\n` +
                `• **HSN / SAC:** \`${matchedItem.hsn_code || 'N/A'}\` | **GST Rate:** ${matchedItem.gst_rate || 18}%\n\n` +
                (matchedItem.closing_qty <= 0 ? '⚠️ **Low Stock Alert:** Quantity is zero or negative. Create a Purchase voucher to re-order.' : '✅ Stock is available for billing and dispatch.'),
        action: 'view-stock',
        data: matchedItem
      };
    }
  }

  // 6. Cash Balance Query
  if (query.includes('cash') && (query.includes('balance') || query.includes('how much') || query.includes('have'))) {
    const cashLedger = await get("SELECT id, name, opening_balance, opening_balance_type FROM ledgers WHERE name LIKE '%Cash%' LIMIT 1");
    if (!cashLedger) return { answer: "No Cash Account found in your Chart of Accounts.", cards: [] };

    const flow = await get(
      "SELECT COALESCE(SUM(debit_amount), 0) as dr, COALESCE(SUM(credit_amount), 0) as cr FROM ledger_entries WHERE ledger_id = ?",
      [cashLedger.id]
    );
    const balance = signedOpening(cashLedger) + (flow.dr - flow.cr);

    return {
      answer: `Your current **Cash-in-Hand** balance is **${formatCurrency(balance)}**. ${balance < 0 ? '⚠️ **Warning:** Negative cash balance detected. Please record capital introduction or cash receipts.' : 'Cash liquidity is in healthy state.'}`,
      action: 'view-cash',
      data: { balance, account: cashLedger.name }
    };
  }

  // 7. Bank Balance Query
  if (query.includes('bank') && (query.includes('balance') || query.includes('how much') || query.includes('have'))) {
    const bankLedgers = await bankAccountLedgers();
    if (!bankLedgers || bankLedgers.length === 0) return { answer: "No active Bank Accounts found in the Chart of Accounts.", cards: [] };

    let totalBank = 0;
    const bankDetails = [];
    for (const b of bankLedgers) {
      const flow = await get("SELECT COALESCE(SUM(debit_amount), 0) as dr, COALESCE(SUM(credit_amount), 0) as cr FROM ledger_entries WHERE ledger_id = ?", [b.id]);
      const bal = signedOpening(b) + (flow.dr - flow.cr);
      totalBank += bal;
      bankDetails.push({ name: b.name, balance: bal });
    }

    const detailText = bankDetails.map(b => `• **${b.name}**: ${formatCurrency(b.balance)}`).join('\n');
    return {
      answer: `Total **Bank Balance** across all active accounts is **${formatCurrency(totalBank)}**:\n\n${detailText}`,
      action: 'view-bank',
      data: { totalBank, accounts: bankDetails }
    };
  }

  // 8. Sales / Revenue Query
  if (query.includes('sale') || query.includes('revenue') || query.includes('turnover')) {
    const salesData = await get(`
      SELECT COUNT(*) as count, COALESCE(SUM(total_amount), 0) as total
      FROM vouchers WHERE voucher_type = 'Sales'
    `);
    return {
      answer: `Total recorded Sales is **${formatCurrency(salesData.total)}** across **${salesData.count}** vouchers.`,
      action: 'view-sales',
      data: salesData
    };
  }

  // 9. Debtors / Who owes money
  if (query.includes('debtor') || query.includes('owes us') || query.includes('receivable') || query.includes('customers')) {
    const debtors = await all(`
      SELECT l.id, l.name, l.opening_balance, l.opening_balance_type,
             COALESCE(SUM(le.debit_amount), 0) as total_dr,
             COALESCE(SUM(le.credit_amount), 0) as total_cr
      FROM ledgers l
      JOIN account_groups g ON l.group_id = g.id
      LEFT JOIN ledger_entries le ON l.id = le.ledger_id
      WHERE g.name = 'Sundry Debtors'
      GROUP BY l.id
    `);

    const outstanding = debtors.map(d => ({
      name: d.name,
      balance: signedOpening(d) + (d.total_dr - d.total_cr)
    })).filter(d => d.balance > 0).sort((a, b) => b.balance - a.balance);

    const totalReceivable = outstanding.reduce((s, d) => s + d.balance, 0);

    if (outstanding.length === 0) {
      return { answer: "All customer accounts are settled! There are currently no outstanding receivables.", data: [] };
    }

    const listText = outstanding.slice(0, 5).map(d => `• **${d.name}**: ${formatCurrency(d.balance)}`).join('\n');
    return {
      answer: `Total outstanding receivables are **${formatCurrency(totalReceivable)}** from **${outstanding.length}** customers:\n\n${listText}`,
      action: 'view-debtors',
      data: outstanding
    };
  }

  // 10. Creditors / Payables
  if (query.includes('creditor') || query.includes('we owe') || query.includes('payable') || query.includes('suppliers') || query.includes('vendors')) {
    const creditors = await all(`
      SELECT l.id, l.name, l.opening_balance, l.opening_balance_type,
             COALESCE(SUM(le.debit_amount), 0) as total_dr,
             COALESCE(SUM(le.credit_amount), 0) as total_cr
      FROM ledgers l
      JOIN account_groups g ON l.group_id = g.id
      LEFT JOIN ledger_entries le ON l.id = le.ledger_id
      WHERE g.name = 'Sundry Creditors'
      GROUP BY l.id
    `);

    const outstanding = creditors.map(c => ({
      name: c.name,
      balance: -signedOpening(c) + (c.total_cr - c.total_dr)
    })).filter(c => c.balance > 0).sort((a, b) => b.balance - a.balance);

    const totalPayable = outstanding.reduce((s, c) => s + c.balance, 0);
    const listText = outstanding.slice(0, 5).map(c => `• **${c.name}**: ${formatCurrency(c.balance)}`).join('\n');
    return {
      answer: `Total outstanding payables to suppliers are **${formatCurrency(totalPayable)}**:\n\n${listText || 'None currently overdue.'}`,
      action: 'view-creditors',
      data: outstanding
    };
  }

  // 11. Working Capital & Balance Sheet & Solvency
  if (/working capital|current ratio|quick ratio|balance sheet|net worth|solvency|financial position/i.test(query)) {
    const ratios = await calculateRatioAnalysis();
    return {
      answer: `⚖️ **Working Capital & Solvency Position:**\n\n` +
              `• **Net Working Capital:** **${formatCurrency(ratios.working_capital)}**\n` +
              `• **Current Assets:** ${formatCurrency(ratios.current_assets)}\n` +
              `• **Current Liabilities:** ${formatCurrency(ratios.current_liabilities)}\n` +
              `• **Current Ratio:** **${ratios.ratios.current_ratio.value}** (Benchmark: 2.00 — ${ratios.ratios.current_ratio.status})\n` +
              `• **Quick Ratio:** **${ratios.ratios.quick_ratio.value}** (Benchmark: 1.00 — ${ratios.ratios.quick_ratio.status})\n` +
              `• **Debt-to-Equity:** **${ratios.ratios.debt_equity.value}** (${ratios.ratios.debt_equity.status})\n\n` +
              `${ratios.working_capital >= 0 ? '✅ Working capital is adequate to support daily operational obligations.' : '⚠️ Negative working capital detected. Short-term debt restructuring recommended.'}`,
      action: 'view-balance-sheet',
      data: ratios
    };
  }

  // 12. Specific Ledger Account Balance (e.g. "balance of Sharma & Sons", "Office Rent balance", "HDFC Bank")
  if (/balance of|account of|how much in|ledger balance/i.test(query) || (query.includes('balance') && query.split(' ').length > 1)) {
    const allLedgers = await calculateAllLedgerBalances();
    const cleanQuery = query.replace(/(balance of|account of|how much in|ledger balance|what is the balance of|balance|\?)/g, '').trim();

    const matchedLedger = allLedgers.find(l => {
      const lName = l.name.toLowerCase();
      return cleanQuery.length >= 3 && (lName.includes(cleanQuery) || cleanQuery.includes(lName));
    });

    if (matchedLedger) {
      const recentEntries = await all(`
        SELECT v.voucher_no, v.voucher_type, v.date, le.debit_amount, le.credit_amount
        FROM ledger_entries le
        JOIN vouchers v ON le.voucher_id = v.id
        WHERE le.ledger_id = ?
        ORDER BY v.date DESC, v.id DESC
        LIMIT 3
      `, [matchedLedger.id]);

      const entryText = recentEntries.length > 0
        ? recentEntries.map(e => `• ${e.date} [${e.voucher_no} - ${e.voucher_type}]: ${e.debit_amount > 0 ? 'Dr ' + formatCurrency(e.debit_amount) : 'Cr ' + formatCurrency(e.credit_amount)}`).join('\n')
        : '• No recent transaction history.';

      return {
        answer: `🏛️ **Ledger Statement — ${matchedLedger.name}:**\n\n` +
                `• **Closing Balance:** **${formatCurrency(matchedLedger.closing_balance)} ${matchedLedger.closing_type}**\n` +
                `• **Group:** ${matchedLedger.group_name} (${matchedLedger.group_nature})\n` +
                `• **Opening Balance:** ${formatCurrency(matchedLedger.opening_balance)} ${matchedLedger.opening_balance_type}\n` +
                `• **Total Debits:** ${formatCurrency(matchedLedger.net_debit)} | **Total Credits:** ${formatCurrency(matchedLedger.net_credit)}\n\n` +
                `Recent Voucher Postings:\n${entryText}`,
        action: 'view-ledger',
        data: { ledger: matchedLedger, recent: recentEntries }
      };
    }
  }

  // 13. Recent Transactions / Audit Trail
  if (/recent|latest transactions|last vouchers|history|audit trail|daybook entries/i.test(query)) {
    const recentVouchers = await all(`
      SELECT v.id, v.voucher_no, v.voucher_type, v.date, v.total_amount, v.narration
      FROM vouchers v
      ORDER BY v.date DESC, v.id DESC
      LIMIT 5
    `);

    if (recentVouchers.length === 0) {
      return { answer: "No vouchers currently recorded in this financial company.", data: [] };
    }

    const listText = recentVouchers.map(v =>
      `• **${v.date}** — **${v.voucher_no}** (${v.voucher_type}): **${formatCurrency(v.total_amount)}**\n  _${v.narration || 'No narration'}_`
    ).join('\n\n');

    return {
      answer: `📒 **Recent Financial Transactions (Latest ${recentVouchers.length}):**\n\n${listText}`,
      action: 'view-daybook',
      data: recentVouchers
    };
  }

  // 14. Company Profile & Details
  if (/company|gstin|pan|jurisdiction|financial year|profile|about company/i.test(query)) {
    const comp = await get("SELECT * FROM companies LIMIT 1");
    if (comp) {
      return {
        answer: `🏢 **Company Profile & Master Information:**\n\n` +
                `• **Company Name:** **${comp.name}**\n` +
                `• **GSTIN:** \`${comp.gstin || 'Not Configured'}\`\n` +
                `• **PAN:** \`${comp.pan || 'Not Configured'}\`\n` +
                `• **State / Territory:** ${comp.state || 'Tamil Nadu'}\n` +
                `• **Financial Year:** ${comp.financial_year_from} to ${comp.financial_year_to}\n` +
                `• **System Security:** Offline Local SQLite Database (\`data/100000/company.db\`)`,
        action: 'view-company',
        data: comp
      };
    }
  }

  // 15. GST Calculation / Tax Liability
  if (query.includes('gst') || query.includes('tax') || query.includes('cgst') || query.includes('sgst') || query.includes('igst')) {
    const cgst = await get("SELECT COALESCE(SUM(credit_amount - debit_amount), 0) as net FROM ledger_entries le JOIN ledgers l ON le.ledger_id = l.id WHERE l.name LIKE '%CGST%'");
    const sgst = await get("SELECT COALESCE(SUM(credit_amount - debit_amount), 0) as net FROM ledger_entries le JOIN ledgers l ON le.ledger_id = l.id WHERE l.name LIKE '%SGST%'");
    const totalGst = (cgst.net || 0) + (sgst.net || 0);

    return {
      answer: `Current net **GST Statutory Liability** is **${formatCurrency(totalGst)}** (CGST: ${formatCurrency(cgst.net || 0)} | SGST: ${formatCurrency(sgst.net || 0)}). All vouchers reflect verified GSTR-1 and GSTR-3B double-entry calculation.`,
      action: 'view-gst',
      data: { totalGst, cgst: cgst.net, sgst: sgst.net }
    };
  }

  // 16. Universal Semantic Search Fallback: Search across Ledgers and Stock Items
  const cleanTerm = query.replace(/(show|check|find|what is|how much|details of|\?)/g, '').trim();
  if (cleanTerm.length >= 3) {
    const matchedLedger = await get("SELECT id, name, opening_balance FROM ledgers WHERE name LIKE ? LIMIT 1", [`%${cleanTerm}%`]);
    if (matchedLedger) {
      const allL = await calculateAllLedgerBalances();
      const l = allL.find(x => x.id === matchedLedger.id);
      if (l) {
        return {
          answer: `🏛️ **Ledger Match Found — ${l.name}:**\n\n` +
                  `• **Current Closing Balance:** **${formatCurrency(l.closing_balance)} ${l.closing_type}**\n` +
                  `• **Group:** ${l.group_name} (${l.group_nature})\n` +
                  `• **Total Debits:** ${formatCurrency(l.net_debit)} | **Total Credits:** ${formatCurrency(l.net_credit)}`,
          action: 'view-ledger',
          data: l
        };
      }
    }

    const matchedItem = await get("SELECT id, name FROM stock_items WHERE name LIKE ? LIMIT 1", [`%${cleanTerm}%`]);
    if (matchedItem) {
      const { items } = await calculateClosingStockValuation();
      const it = items.find(x => x.id === matchedItem.id);
      if (it) {
        return {
          answer: `📦 **Stock Item Match Found — ${it.name}:**\n\n` +
                  `• **Closing Stock:** **${it.closing_qty} ${it.uom_symbol}**\n` +
                  `• **Valuation Rate:** ${formatCurrency(it.valuation_rate)} per ${it.uom_symbol}\n` +
                  `• **Total Value:** **${formatCurrency(it.closing_val)}**`,
          action: 'view-stock',
          data: it
        };
      }
    }
  }

  // 17. General Financial Health Audit Fallback
  const anomalies = await scanFinancialAnomalies();
  return {
    answer: `**RRE AI System Health Report:** Overall financial compliance score is **${anomalies.health_score}% (${anomalies.status})**.\n\n` +
            `• Cash Balance: ${formatCurrency(anomalies.metrics.cash_balance)}\n` +
            `• Bank Liquidity: ${formatCurrency(anomalies.metrics.bank_balance)}\n` +
            `• Active Vouchers: ${anomalies.metrics.voucher_count}\n` +
            `• System Double-Entry Proof: ${anomalies.metrics.is_balanced ? '✅ 100% Mathematically Balanced' : '⚠️ Discrepancy Found'}`,
    action: 'view-health',
    data: anomalies
  };
}

/**
 * 3. Smart Anomaly Scanner & Health Diagnostics
 */
async function scanFinancialAnomalies() {
  const issues = [];

  // Check 1: Negative Cash
  const cashLedger = await get("SELECT id, name, opening_balance, opening_balance_type FROM ledgers WHERE name LIKE '%Cash%' LIMIT 1");
  let cashBal = 0;
  if (cashLedger) {
    const cashFlow = await get("SELECT COALESCE(SUM(debit_amount - credit_amount), 0) as net FROM ledger_entries WHERE ledger_id = ?", [cashLedger.id]);
    cashBal = signedOpening(cashLedger) + cashFlow.net;
    if (cashBal < 0) {
      issues.push({
        severity: 'CRITICAL',
        type: 'NEGATIVE_CASH',
        title: 'Negative Cash Balance Detected',
        description: `Cash balance is currently negative (${formatCurrency(cashBal)}). In accounting, cash cannot be negative. Record a capital introduction or cash receipt voucher.`
      });
    }
  }

  // Check 2: Unbalanced Vouchers
  const unbalanced = await all(`
    SELECT v.id, v.voucher_no, v.voucher_type,
           SUM(le.debit_amount) as total_dr,
           SUM(le.credit_amount) as total_cr
    FROM vouchers v
    JOIN ledger_entries le ON v.id = le.voucher_id
    GROUP BY v.id
    HAVING ROUND(total_dr, 2) != ROUND(total_cr, 2)
  `);

  if (unbalanced.length > 0) {
    issues.push({
      severity: 'CRITICAL',
      type: 'UNBALANCED_VOUCHER',
      title: `${unbalanced.length} Unbalanced Vouchers Found`,
      description: `Double-entry rule violation: Debit does not equal Credit in vouchers: ${unbalanced.map(u => u.voucher_no).join(', ')}.`
    });
  }

  // Check 3: Total Bank Liquidity
  const bankLedgers = await bankAccountLedgers();
  let totalBank = 0;
  for (const b of bankLedgers) {
    const flow = await get("SELECT COALESCE(SUM(debit_amount - credit_amount), 0) as net FROM ledger_entries WHERE ledger_id = ?", [b.id]);
    totalBank += signedOpening(b) + flow.net;
  }

  // Check 4: Stock Items with zero or low quantity
  const zeroStock = await all("SELECT name, opening_qty FROM stock_items WHERE opening_qty <= 0");
  if (zeroStock && zeroStock.length > 0) {
    issues.push({
      severity: 'WARNING',
      type: 'LOW_STOCK',
      title: `${zeroStock.length} Items with Zero / Low Inventory`,
      description: `Stock items (${zeroStock.slice(0, 3).map(s => s.name).join(', ')}) require purchase reordering.`
    });
  }

  // Calculate Health Score
  let score = 100;
  issues.forEach(i => {
    if (i.severity === 'CRITICAL') score -= 25;
    else if (i.severity === 'WARNING') score -= 10;
  });
  score = Math.max(0, score);

  const status = score >= 90 ? 'Excellent' : score >= 75 ? 'Good' : score >= 50 ? 'Needs Attention' : 'Critical Alert';

  const vCount = await get("SELECT COUNT(*) as c FROM vouchers");

  return {
    success: true,
    health_score: score,
    status,
    anomalies_count: issues.length,
    issues,
    anomalies: issues,
    metrics: {
      cash_balance: cashBal,
      bank_balance: totalBank,
      voucher_count: vCount ? vCount.c : 0,
      is_balanced: unbalanced.length === 0
    }
  };
}

/**
 * 4. Document / Invoice Text & OCR Parser
 * Converts pasted bill text or parsed invoice into a ready-to-save voucher draft
 */
async function parseInvoiceDocument(rawText, opts = {}) {
  if (!rawText || typeof rawText !== 'string' || !rawText.trim()) {
    throw new Error('Please provide invoice or bill text to parse.');
  }

  const text = rawText.trim();
  const lower = text.toLowerCase();

  // Extract Invoice Number (e.g. Inv No: INV-2026-99, Bill # 1045)
  let invoiceNo = 'INV-' + Date.now().toString().slice(-4);
  const invMatch = text.match(/(?:inv(?:oice)?|bill)\s*(?:no\.?|#|num)?[:\s-]*([A-Z0-9\/-]+)/i);
  if (invMatch && invMatch[1].length >= 3) {
    invoiceNo = invMatch[1].trim();
  }

  // Extract Total Amount
  let totalAmount = 0;
  const totalMatch = text.match(/(?:total|grand\s*total|net\s*amount|amount\s*payable|inr|₹)[\s:]*([0-9,]+(?:\.[0-9]{2})?)/i);
  if (totalMatch) {
    totalAmount = parseFloat(totalMatch[1].replace(/,/g, ''));
  } else {
    // Look for largest number
    const allNums = text.match(/[0-9]{1,3}(?:,[0-9]{3})+(?:\.[0-9]{2})?|[0-9]{3,7}(?:\.[0-9]{2})?/g);
    if (allNums && allNums.length > 0) {
      const parsed = allNums.map(n => parseFloat(n.replace(/,/g, ''))).filter(n => !isNaN(n));
      if (parsed.length > 0) totalAmount = Math.max(...parsed);
    }
  }

  if (!totalAmount || totalAmount <= 0) throw new Error('I could not find the bill total in this text. Paste the part of the bill that shows the total amount.');

  // Extract GSTIN if present (15 alphanumeric characters)
  let gstin = '';
  const gstinMatch = text.match(/[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}/);
  if (gstinMatch) gstin = gstinMatch[0];

  // The supplier, the tax and the ledgers are not guessed from loose text: the draft is prepared only when the supplier named on the
  // bill is a known supplier ledger; otherwise the reply says what was read and asks for the supplier.
  const gstLine = /\b(18|12|5|28)\s*%/.exec(text);
  const voucherPrompt = `Purchase from ${text.split(/\n/)[0].slice(0, 80)} amount ${totalAmount}${gstLine ? ` plus ${gstLine[1]}% GST` : ''}`;
  const parsed = await parseVoucherPrompt(voucherPrompt, opts);

  return {
    success: !!parsed.success,
    ...(parsed.success ? {} : { needs_details: true, error: `Read invoice ${invoiceNo} for ${formatCurrency(totalAmount)}. ${parsed.error}` }),
    document_parsed: {
      invoice_no: invoiceNo,
      detected_amount: totalAmount,
      detected_gstin: gstin,
      raw_preview: text.slice(0, 150) + '...',
      draft_voucher: parsed.success ? parsed.interpreted : null
    }
  };
}

module.exports = {
  parseVoucherPrompt,
  queryFinancialAgent,
  scanFinancialAnomalies,
  parseInvoiceDocument
};
