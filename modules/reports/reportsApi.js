const express = require('express');
const router = express.Router();
const { all, get, run } = require('../../core/db');
const {
  calculateAllLedgerBalances,
  calculateClosingStockValuation,
  calculateProfitLoss,
  calculateBalanceSheet,
  calculateRatioAnalysis
} = require('../../core/accountingEngine');
const { calculateGSTReports } = require('../../core/gstEngine');
const { renderProfitLoss } = require('../../core/plPrint');
const { htmlToPdf, isPdfAvailable } = require('../../core/pdfEngine');

// 1. Trial Balance: every ledger's closing balance as on ?date=
router.get('/trial-balance', async (req, res) => {
  try {
    const date = req.query.date || null;
    const ledgers = await calculateAllLedgerBalances(date);

    let totalDr = 0;
    let totalCr = 0;

    const items = ledgers.map((l) => {
      const dr = l.closing_type === 'Dr' ? l.closing_balance : 0;
      const cr = l.closing_type === 'Cr' ? l.closing_balance : 0;
      totalDr += dr;
      totalCr += cr;

      return {
        id: l.id,
        name: l.name,
        group_id: l.group_id,
        group_name: l.group_name,
        group_nature: l.group_nature,
        debit: dr,
        credit: cr
      };
    });

    const diff = Math.abs(totalDr - totalCr);

    res.json({
      success: true,
      data: {
        items,
        total_debit: totalDr,
        total_credit: totalCr,
        difference: diff,
        is_balanced: diff < 0.05
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// The Trial Balance and Balance Sheet screens, their Print / PDF / Excel, and the entries behind their figures (core/finReports.js).
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !Number.isNaN(Date.parse(d));
const finReports = require('../../core/finReports');
const periodOf = (req, needFrom) => {
  const from = req.query.from, to = req.query.date;
  if (!isDate(to) || (needFrom && !isDate(from))) throw Object.assign(new Error('Dates must be YYYY-MM-DD.'), { status: 400 });
  if (needFrom && from > to) throw Object.assign(new Error('The period starts after it ends.'), { status: 400 });
  return { from, to };
};
const finRoute = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (err) { res.status(err.status || 500).json({ success: false, error: err.message }); }
};
router.get('/trial-balance/tree', finRoute(async (req, res) => {
  const { from, to } = periodOf(req, true);
  res.json({ success: true, data: await finReports.trialBalance(from, to) });
}));
router.get('/balance-sheet/tree', finRoute(async (req, res) => {
  res.json({ success: true, data: await finReports.balanceSheet(periodOf(req, false).to) });
}));
for (const kind of ['trial-balance', 'balance-sheet']) {
  router.get(`/${kind}/export`, finRoute(async (req, res) => {
    const { from, to } = periodOf(req, kind === 'trial-balance');
    const [doc, head] = await Promise.all([finReports.document(kind, from, to), finReports.letterhead()]);
    const name = `${doc.title.replace(/ /g, '-')}_${kind === 'trial-balance' ? `${from}_to_` : ''}${to}`;
    if (req.query.format === 'xlsx') {
      return res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').set('Content-Disposition', `attachment; filename="${name}.xlsx"`).send(finReports.xlsx(doc, head));
    }
    const page = finReports.html(doc, head);
    if (req.query.format === 'pdf' && isPdfAvailable()) {
      return res.type('application/pdf').set('Content-Disposition', `attachment; filename="${name}.pdf"`).send(await htmlToPdf(page, { landscape: doc.landscape }));
    }
    return res.type('html').send(page);
  }));
}

// The entries behind a figure: ?from=&date=&side=dr|cr|all, for one ?ledger=, a ?group= with its sub-groups, or (neither) the whole company.
// Without ?from= it is everything up to the date. Read only; ?offset= pages through them.
router.get('/trial-balance/entries', finRoute(async (req, res) => {
  const { side } = req.query;
  const from = req.query.from || '0000-01-01', to = req.query.date;
  if (!['dr', 'cr', 'all'].includes(side) || !isDate(to) || (req.query.from && !isDate(from))) return res.status(400).json({ success: false, error: 'side (dr, cr or all) and valid dates are required.' });
  const col = { dr: 'e.debit_amount', cr: 'e.credit_amount', all: '(COALESCE(e.debit_amount, 0) - COALESCE(e.credit_amount, 0))' }[side];
  const ledger = parseInt(req.query.ledger, 10) || null, group = parseInt(req.query.group, 10) || null;
  let cte = '', scope = '';
  const params = [];
  if (group) {
    cte = 'WITH RECURSIVE grp(id) AS (SELECT id FROM account_groups WHERE id = ? UNION SELECT g.id FROM account_groups g JOIN grp ON g.parent_id = grp.id) ';
    scope = ' AND l.group_id IN (SELECT id FROM grp)'; params.push(group);
  }
  params.push(from, to);
  if (ledger) { scope += ' AND e.ledger_id = ?'; params.push(ledger); }
  const where = `FROM ledger_entries e JOIN vouchers v ON v.id = e.voucher_id JOIN ledgers l ON l.id = e.ledger_id
    WHERE v.date >= ? AND v.date <= ? AND ${col} <> 0${scope}`;
  const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
  const sum = await get(`${cte}SELECT COUNT(*) AS n, COALESCE(SUM(${col}), 0) AS total ${where}`, params);
  const rows = await all(`${cte}SELECT v.id AS voucher_id, v.date, v.voucher_no, v.voucher_type, v.narration, l.name AS ledger, ${col} AS amount
    ${where} ORDER BY v.date, v.id, e.id LIMIT 500 OFFSET ${offset}`, params);
  return res.json({ success: true, data: { count: Number(sum.n), total: Math.round((Number(sum.total) || 0) * 100) / 100, offset, rows } });
}));

// 2. Profit & Loss Account
router.get('/profit-loss', async (req, res) => {
  try {
    const date = req.query.date || null, from = req.query.from || null;
    for (const d of [date, from]) if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) return res.status(400).json({ success: false, error: 'Dates must be YYYY-MM-DD.' });
    if (date && from && from > date) return res.status(400).json({ success: false, error: 'The period starts after it ends.' });
    const data = await calculateProfitLoss(date, from);
    data.period = { from, to: date };
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// The printed Profit & Loss: ?from=&date=&narration=1|0&orientation=portrait|landscape; /pdf gives a PDF file where Chromium is available
const plPrintOptions = (q) => {
  const date = q.date || null, from = q.from || null;
  for (const d of [date, from]) if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw Object.assign(new Error('Dates must be YYYY-MM-DD.'), { status: 400 });
  if (date && from && from > date) throw Object.assign(new Error('The period starts after it ends.'), { status: 400 });
  return { from, to: date, narration: q.narration === '1', orientation: q.orientation === 'landscape' ? 'landscape' : 'portrait' };
};
router.get('/profit-loss/print', async (req, res) => {
  try {
    res.type('html').send(await renderProfitLoss(plPrintOptions(req.query)));
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});
router.get('/profit-loss/pdf', async (req, res) => {
  try {
    const options = plPrintOptions(req.query);
    const html = await renderProfitLoss(options);
    if (!isPdfAvailable()) return res.type('html').send(html);
    res.type('application/pdf').set('Content-Disposition', 'attachment; filename="Profit-and-Loss.pdf"').send(await htmlToPdf(html, { landscape: options.orientation === 'landscape' }));
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

// 3. Balance Sheet
router.get('/balance-sheet', async (req, res) => {
  try {
    const data = await calculateBalanceSheet(req.query.date);
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 4. Stock Summary
router.get('/stock-summary', async (req, res) => {
  try {
    const { totalStockValuation, items } = await calculateClosingStockValuation();
    res.json({
      success: true,
      data: {
        total_valuation: totalStockValuation,
        items
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 5. Day Book
router.get('/daybook', async (req, res) => {
  try {
    const { date, from_date, to_date, type } = req.query;
    let sql = `
      SELECT v.*, p.name as party_name,
        CASE WHEN EXISTS (SELECT 1 FROM activity_log a WHERE a.entity = 'voucher' AND a.entity_id = CAST(v.id AS TEXT) AND a.action = 'VOUCHER_ALTER') THEN 1 ELSE 0 END as altered
      FROM vouchers v
      LEFT JOIN ledgers p ON v.party_ledger_id = p.id
      WHERE 1=1
    `;
    const params = [];

    if (type) {
      sql += ' AND v.voucher_type = ?';
      params.push(type);
    }
    // ?ledger_id=: the vouchers that touch this ledger;  ?q=: voucher no, reference, narration, party or any ledger on the voucher
    const ledgerId = parseInt(req.query.ledger_id, 10) || null;
    if (ledgerId) { sql += ' AND EXISTS (SELECT 1 FROM ledger_entries le WHERE le.voucher_id = v.id AND le.ledger_id = ?)'; params.push(ledgerId); }
    const q = String(req.query.q || '').trim().slice(0, 80);
    if (q) {
      const like = '%' + q.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
      sql += " AND (v.voucher_no LIKE ? ESCAPE '\\' OR v.reference_no LIKE ? ESCAPE '\\' OR v.narration LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\'"
        + " OR EXISTS (SELECT 1 FROM ledger_entries le2 JOIN ledgers l2 ON l2.id = le2.ledger_id WHERE le2.voucher_id = v.id AND l2.name LIKE ? ESCAPE '\\'))";
      params.push(like, like, like, like, like);
    }
    if (date) {
      sql += ' AND v.date = ?';
      params.push(date);
    } else {
      if (from_date) {
        sql += ' AND v.date >= ?';
        params.push(from_date);
      }
      if (to_date) {
        sql += ' AND v.date <= ?';
        params.push(to_date);
      }
    }

    sql += ' ORDER BY v.date DESC, v.id DESC';
    // optional paging for large books: ?limit=&offset= (without them, every voucher as before); the total is in X-Total-Count
    const limit = parseInt(req.query.limit, 10), offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
    if (limit > 0) {
      const total = await get(`SELECT COUNT(*) AS n FROM (${sql}) AS t`, params);
      res.set('X-Total-Count', String(total.n));
      sql += ' LIMIT ? OFFSET ?'; params.push(Math.min(limit, 1000), offset);
    }
    const vouchers = await all(sql, params);

    // the lines of all these vouchers in a few queries (one query per voucher took seconds on a large book)
    const byVoucher = new Map(vouchers.map((v) => [v.id, []]));
    const ids = req.query.entries === '0' ? [] : vouchers.map((v) => v.id); // ?entries=0: the voucher rows only
    for (let i = 0; i < ids.length; i += 500) {
      const part = ids.slice(i, i + 500);
      const rows = await all(`
        SELECT e.*, l.name as ledger_name
        FROM ledger_entries e
        JOIN ledgers l ON e.ledger_id = l.id
        WHERE e.voucher_id IN (${part.map(() => '?').join(', ')})
        ORDER BY e.voucher_id, e.entry_type DESC, e.id
      `, part);
      for (const r of rows) byVoucher.get(r.voucher_id).push(r);
    }
    const detailed = vouchers.map((v) => ({ ...v, entries: byVoucher.get(v.id) }));

    // ?summary=1: totals for the WHOLE filter (not only this page); with a ledger, its opening balance (before the period) and closing
    // balance. Amounts are signed: Dr positive, Cr negative.
    let summary;
    if (req.query.summary === '1') {
      const base = sql.replace(/ ORDER BY[\s\S]*$/, '').replace(/^\s*SELECT[\s\S]*?\bFROM vouchers v\b/, 'SELECT v.id FROM vouchers v');
      const baseParams = limit > 0 ? params.slice(0, -2) : params;
      const t = await get(`SELECT COALESCE(SUM(e.debit_amount), 0) AS dr, COALESCE(SUM(e.credit_amount), 0) AS cr, COUNT(DISTINCT e.voucher_id) AS vouchers
        FROM ledger_entries e WHERE e.voucher_id IN (${base})${ledgerId ? ' AND e.ledger_id = ?' : ''}`, [...baseParams, ...(ledgerId ? [ledgerId] : [])]);
      summary = { total_debit: Math.round(Number(t.dr) * 100) / 100, total_credit: Math.round(Number(t.cr) * 100) / 100, vouchers: Number(t.vouchers) };
      if (ledgerId) {
        const l = await get('SELECT name, opening_balance, opening_balance_type FROM ledgers WHERE id = ?', [ledgerId]);
        const start = date || from_date || null;
        const before = start ? await get('SELECT COALESCE(SUM(e.debit_amount - e.credit_amount), 0) AS m FROM ledger_entries e JOIN vouchers v ON v.id = e.voucher_id WHERE e.ledger_id = ? AND v.date < ?', [ledgerId, start]) : { m: 0 };
        const ob = l ? (l.opening_balance_type === 'Cr' ? -1 : 1) * (Number(l.opening_balance) || 0) : 0;
        const opening = Math.round((ob + Number(before.m)) * 100) / 100;
        summary.ledger = { id: ledgerId, name: l ? l.name : null, opening, closing: Math.round((opening + summary.total_debit - summary.total_credit) * 100) / 100 };
      }
    }
    // Opening balances entered on ledgers: shown in the Day Book as "Opening Balance" entries, read from the ledger itself (no voucher is
    // created, so nothing is counted twice: ledger balances and reports already include them). Dated the day they were entered; changing
    // a ledger's opening balance changes this entry. Not part of a single-ledger view (that view has its own opening-balance row).
    let openings;
    if (!ledgerId && (!type || type === 'Opening Balance') && (offset === 0 || !(limit > 0))) {
      const where = ['l.opening_balance <> 0', "COALESCE(l.source, '') <> 'import'"], op = []; // ledgers made by an Excel import are masters only: they are not listed as Day Book entries
      const day = "substr(COALESCE(l.created_at, ''), 1, 10)";
      if (date) { where.push(`${day} = ?`); op.push(date); } else { if (from_date) { where.push(`${day} >= ?`); op.push(from_date); } if (to_date) { where.push(`${day} <= ?`); op.push(to_date); } }
      if (q) { where.push("(l.name LIKE ? ESCAPE '\\' OR g.name LIKE ? ESCAPE '\\')"); const like = '%' + q.replace(/[\\%_]/g, (c) => '\\' + c) + '%'; op.push(like, like); }
      const rows = await all(`SELECT l.id AS ledger_id, l.name AS ledger_name, g.name AS group_name, l.opening_balance, l.opening_balance_type, l.created_at
        FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE ${where.join(' AND ')} ORDER BY l.created_at DESC, l.id DESC`, op);
      const co = await get('SELECT books_beginning_from FROM company_info LIMIT 1').catch(() => null);
      openings = rows.map((r) => ({ ledger_id: r.ledger_id, ledger_name: r.ledger_name, group_name: r.group_name, date: String(r.created_at || '').slice(0, 10) || (co && co.books_beginning_from) || null,
        debit_amount: r.opening_balance_type === 'Cr' ? 0 : Math.round(Number(r.opening_balance) * 100) / 100, credit_amount: r.opening_balance_type === 'Cr' ? Math.round(Number(r.opening_balance) * 100) / 100 : 0,
        as_on: co ? co.books_beginning_from : null }));
      if (summary) {
        const all0 = await get("SELECT ROUND(COALESCE(SUM(CASE WHEN opening_balance_type = 'Cr' THEN 0 ELSE opening_balance END), 0), 2) AS dr, ROUND(COALESCE(SUM(CASE WHEN opening_balance_type = 'Cr' THEN opening_balance ELSE 0 END), 0), 2) AS cr FROM ledgers WHERE opening_balance <> 0 AND COALESCE(source, '') <> 'import'");
        summary.openings = { shown: openings.length, total_debit: Number(all0.dr), total_credit: Number(all0.cr), difference: Math.round((Number(all0.dr) - Number(all0.cr)) * 100) / 100 };
      }
    }
    res.json({ success: true, data: detailed, ...(openings ? { openings } : {}), ...(summary ? { summary } : {}) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6. Ratio Analysis
router.get('/ratio-analysis', async (req, res) => {
  try {
    const data = await calculateRatioAnalysis();
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 7. GST Reports (GSTR-1 & GSTR-3B)
router.get('/gst', async (req, res) => {
  try {
    const from = req.query.from || null, to = req.query.to || null;
    for (const d of [from, to]) if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) return res.status(400).json({ success: false, error: 'Dates must be YYYY-MM-DD.' });
    if (from && to && from > to) return res.status(400).json({ success: false, error: 'The period starts after it ends.' });
    const data = await calculateGSTReports({ from, to });
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 8. Outstandings (Receivables & Payables Ageing)
router.get('/outstandings', async (req, res) => {
  try {
    // bills per party (the same bill number of two parties is two bills) + each party's "On account" amount, so the totals are
    // exactly what the customers / suppliers owe by their ledgers - the same figures as the dashboard
    const { receivables, payables, totals } = await require('../../core/analytics').getOpenBills({ withOnAccount: true });
    res.json({
      success: true,
      data: {
        receivables,
        payables,
        total_receivable: totals.receivable,
        total_payable: totals.payable,
        customer_advances: totals.customer_advances,
        supplier_advances: totals.supplier_advances
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 9. Bank Reconciliation Statement (BRS)
router.get('/bank-reconciliation/:id', async (req, res) => {
  try {
    const ledger = await get('SELECT * FROM ledgers WHERE id = ?', [req.params.id]);
    if (!ledger) return res.status(404).json({ success: false, error: 'Bank ledger not found' });

    const entries = await all(`
      SELECT e.id as entry_id, e.entry_type, e.debit_amount, e.credit_amount, e.particulars,
             v.id as voucher_id, v.voucher_no, v.date, v.voucher_type,
             r.id as recon_id, r.bank_clearing_date, r.instrument_no, r.status
      FROM ledger_entries e
      JOIN vouchers v ON e.voucher_id = v.id
      LEFT JOIN bank_reconciliation r ON e.id = r.ledger_entry_id
      WHERE e.ledger_id = ?
      ORDER BY v.date ASC, v.id ASC
    `, [ledger.id]);

    let bookBalance = ledger.opening_balance_type === 'Dr' ? ledger.opening_balance : -ledger.opening_balance;
    let bankBalance = bookBalance;

    entries.forEach((e) => {
      bookBalance += (e.debit_amount - e.credit_amount);
      if (e.status === 'Cleared') {
        bankBalance += (e.debit_amount - e.credit_amount);
      }
    });

    res.json({
      success: true,
      data: {
        ledger,
        book_balance: bookBalance,
        bank_balance: bankBalance,
        difference: Math.abs(bookBalance - bankBalance),
        transactions: entries
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/bank-reconciliation/clear', async (req, res) => {
  try {
    const { entry_id, bank_clearing_date } = req.body;
    if (!entry_id || !bank_clearing_date) {
      return res.status(400).json({ success: false, error: 'Entry ID and clearing date are required' });
    }

    await run(`
      INSERT INTO bank_reconciliation (ledger_entry_id, bank_clearing_date, status)
      VALUES (?, ?, 'Cleared')
      ON CONFLICT(ledger_entry_id) DO UPDATE SET
        bank_clearing_date = excluded.bank_clearing_date,
        status = 'Cleared'
    `, [entry_id, bank_clearing_date]);

    res.json({ success: true, message: 'Bank clearing date updated successfully' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 10. Ledger Statement / Khata
/**
 * Every ledger of the named groups (and their sub-groups) with opening, debit, credit and closing for a period: Sundry Debtors,
 * Sundry Creditors and the Cash / Bank books. ?groups=A,B&from=&to=
 */
router.get('/group-balances', async (req, res) => {
  try {
    const okd = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d : null);
    const from = okd(req.query.from), to = okd(req.query.to);
    if ((req.query.from && !from) || (req.query.to && !to)) return res.status(400).json({ success: false, error: 'Dates must be YYYY-MM-DD.' });
    if (from && to && from > to) return res.status(400).json({ success: false, error: 'The period starts after it ends.' });
    const wanted = new Set(String(req.query.groups || '').split(',').map((n) => n.trim().toLowerCase()).filter(Boolean));
    if (!wanted.size) return res.status(400).json({ success: false, error: 'Name at least one group.' });
    const groups = await all('SELECT id, name, parent_id FROM account_groups');
    const ids = new Set(groups.filter((g) => wanted.has(String(g.name).toLowerCase())).map((g) => g.id));
    for (let grew = true; grew;) { grew = false; for (const g of groups) if (g.parent_id && ids.has(g.parent_id) && !ids.has(g.id)) { ids.add(g.id); grew = true; } }
    const ledgers = (await all('SELECT id, name, group_id, opening_balance, opening_balance_type, gstin, state FROM ledgers ORDER BY name')).filter((l) => ids.has(l.group_id));
    const params = [], sumIf = (cond, column) => `COALESCE(SUM(CASE WHEN ${cond} THEN e.${column} ELSE 0 END), 0)`;
    const inPeriod = [from && 'v.date >= ?', to && 'v.date <= ?'].filter(Boolean).join(' AND ') || '1 = 1';
    const bind = () => { if (from) params.push(from); if (to) params.push(to); };
    let before = '0';
    if (from) { before = 'COALESCE(SUM(CASE WHEN v.date < ? THEN e.debit_amount - e.credit_amount ELSE 0 END), 0)'; params.push(from); }
    bind(); bind();
    const moved = new Map((await all(`SELECT e.ledger_id, ${before} AS before_, ${sumIf(inPeriod, 'debit_amount')} AS dr, ${sumIf(inPeriod, 'credit_amount')} AS cr
      FROM ledger_entries e JOIN vouchers v ON v.id = e.voucher_id GROUP BY e.ledger_id`, params)).map((r) => [r.ledger_id, r]));
    const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
    const rows = ledgers.map((l) => {
      const m = moved.get(l.id) || { before_: 0, dr: 0, cr: 0 };
      const opening = (l.opening_balance_type === 'Cr' ? -1 : 1) * (Number(l.opening_balance) || 0) + (Number(m.before_) || 0);
      return { id: l.id, name: l.name, gstin: l.gstin || '', state: l.state || '', opening: r2(opening), debit: r2(m.dr), credit: r2(m.cr), closing: r2(opening + Number(m.dr) - Number(m.cr)) };
    });
    const total = (k) => r2(rows.reduce((s, x) => s + x[k], 0));
    res.json({ success: true, data: { period: { from, to }, rows, totals: { opening: total('opening'), debit: total('debit'), credit: total('credit'), closing: total('closing') } } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/** A table already on the screen (title, subtitle, rows with the headings first) as a PDF file. In a plain browser: 501, print instead. */
router.post('/table-pdf', async (req, res) => {
  try {
    const { htmlToPdf, isPdfAvailable } = require('../../core/pdfEngine');
    if (!isPdfAvailable()) return res.status(501).json({ success: false, error: 'PDF files are made by the desktop application.' });
    const b = req.body || {};
    const rows = Array.isArray(b.rows) ? b.rows.filter(Array.isArray).slice(0, 20001) : [];
    if (!rows.length) return res.status(400).json({ success: false, error: 'Nothing to export.' });
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const num = rows[0].map((h) => /^(Debit|Credit|Balance|Amount|Count|Closing|Opening)/.test(h));
    const row = (r, tag) => `<tr>${r.map((c, i) => `<${tag}${num[i] ? ' class="n"' : ''}>${esc(c)}</${tag}>`).join('')}</tr>`;
    const company = (await get('SELECT name FROM company_info LIMIT 1')) || {};
    const pdf = await htmlToPdf(`<!doctype html><html><head><meta charset="utf-8"><style>@page{size:A4;margin:12mm}body{font:11px Arial,sans-serif;color:#111;margin:0}h1{font-size:15px;margin:0}p{margin:2px 0 10px;color:#555}table{border-collapse:collapse;width:100%}thead{display:table-header-group}th,td{border:1px solid #bbb;padding:3px 5px;text-align:left}th{background:#eee}.n{text-align:right}</style></head><body><h1>${esc(company.name)}</h1><h1>${esc(b.title)}</h1><p>${esc(b.subtitle)}</p><table><thead>${row(rows[0], 'th')}</thead><tbody>${rows.slice(1).map((r) => row(r, 'td')).join('')}</tbody></table></body></html>`);
    res.setHeader('Content-Type', 'application/pdf');
    res.send(pdf);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Ledger Vouchers (a ledger's statement), optionally for a period (?from=&to=): the opening balance as on the period start (the ledger's
 * opening balance + everything before it), every entry in the period with the other ledgers of its voucher and the party, a running
 * balance, the period totals and the net for the period (for an income / expense ledger that is its Profit & Loss figure), and the closing.
 */
router.get('/ledger-statement/:id', async (req, res) => {
  try {
    const okd = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d : null);
    const from = okd(req.query.from), to = okd(req.query.to);
    if ((req.query.from && !from) || (req.query.to && !to)) return res.status(400).json({ success: false, error: 'Dates must be YYYY-MM-DD.' });
    if (from && to && from > to) return res.status(400).json({ success: false, error: 'The period starts after it ends.' });
    const ledger = await get(`
      SELECT l.*, g.name as group_name, g.nature as group_nature
      FROM ledgers l
      JOIN account_groups g ON l.group_id = g.id
      WHERE l.id = ?
    `, [parseInt(req.params.id, 10) || 0]);

    if (!ledger) return res.status(404).json({ success: false, error: 'Ledger not found' });

    let opening = (ledger.opening_balance_type === 'Cr' ? -1 : 1) * (Number(ledger.opening_balance) || 0);
    // an income / expense ledger for a period starts as the Profit & Loss does: from zero, with its opening balance only in the period
    // where the books begin (earlier periods' amounts went to those periods' profit) — so its closing here = its P&L amount
    const nominal = ['Income', 'Expenses'].includes(ledger.group_nature);
    if (from && nominal) {
      if (!(await require('../../core/accountingEngine').nominalOpeningIncluded(from))) opening = 0;
    } else if (from) {
      const before = await get('SELECT COALESCE(SUM(e.debit_amount), 0) - COALESCE(SUM(e.credit_amount), 0) AS n FROM ledger_entries e JOIN vouchers v ON v.id = e.voucher_id WHERE e.ledger_id = ? AND v.date < ?', [ledger.id, from]);
      opening += Number(before.n) || 0;
    }
    const params = [ledger.id]; let period = '';
    if (from) { period += ' AND v.date >= ?'; params.push(from); }
    if (to) { period += ' AND v.date <= ?'; params.push(to); }
    const entries = await all(`
      SELECT e.id as entry_id, e.entry_type, e.debit_amount, e.credit_amount, e.particulars,
             v.id as voucher_id, v.voucher_type, v.voucher_no, v.date, v.reference_no, v.narration, p.name AS party
      FROM ledger_entries e
      JOIN vouchers v ON e.voucher_id = v.id
      LEFT JOIN ledgers p ON p.id = v.party_ledger_id
      WHERE e.ledger_id = ?${period}
      ORDER BY v.date ASC, v.id ASC, e.id ASC
    `, params);
    // the other side of each voucher ("Particulars" in Tally's Ledger Vouchers)
    const against = new Map();
    const vids = [...new Set(entries.map((e) => e.voucher_id))];
    for (let i = 0; i < vids.length; i += 500) {
      const chunk = vids.slice(i, i + 500);
      for (const o of await all(`SELECT e.voucher_id, l.name FROM ledger_entries e JOIN ledgers l ON l.id = e.ledger_id WHERE e.voucher_id IN (${chunk.map(() => '?').join(',')}) AND e.ledger_id <> ? ORDER BY e.id`, [...chunk, ledger.id])) {
        if (!against.has(o.voucher_id)) against.set(o.voucher_id, []);
        if (!against.get(o.voucher_id).includes(o.name)) against.get(o.voucher_id).push(o.name);
      }
    }

    const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
    let runningBalance = opening;
    let totalDebit = 0;
    let totalCredit = 0;

    const statement = entries.map((en) => {
      totalDebit += en.debit_amount;
      totalCredit += en.credit_amount;
      runningBalance += en.debit_amount - en.credit_amount;

      return {
        ...en,
        against: (against.get(en.voucher_id) || []).join(', '),
        balance: r2(Math.abs(runningBalance)),
        balance_type: runningBalance >= 0 ? 'Dr' : 'Cr'
      };
    });

    res.json({
      success: true,
      data: {
        ledger,
        period: { from, to },
        opening_balance: r2(Math.abs(opening)),
        opening_type: opening >= 0 ? 'Dr' : 'Cr',
        statement,
        total_debit: r2(totalDebit),
        total_credit: r2(totalCredit),
        net_debit: r2(totalDebit - totalCredit), // the movement in the period (Dr +)
        closing_balance: r2(Math.abs(runningBalance)),
        closing_type: runningBalance >= 0 ? 'Dr' : 'Cr'
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
