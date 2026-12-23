/**
 * RRE Tally — the printed Profit & Loss Account (preview, print and PDF are this one document).
 * The figures are exactly those of calculateProfitLoss (the report on screen); "with narration" only adds, under each ledger, the
 * vouchers of the period with their narrations. Nothing is written to the books.
 */
const { all, get } = require('./db');
const { calculateProfitLoss } = require('./accountingEngine');

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => '₹' + (Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ''); return m ? `${Number(m[3])}-${'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')[m[2] - 1]}-${m[1]}` : ''; };

/** ledger id -> its voucher lines in the period */
async function narrationsFor(ids, from, to) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 400) {
    const part = ids.slice(i, i + 400);
    const where = [`e.ledger_id IN (${part.map(() => '?').join(',')})`], params = [...part];
    if (from) { where.push('v.date >= ?'); params.push(from); }
    if (to) { where.push('v.date <= ?'); params.push(to); }
    const rows = await all(`SELECT e.ledger_id, e.debit_amount, e.credit_amount, v.date, v.voucher_no, v.voucher_type, v.narration
      FROM ledger_entries e JOIN vouchers v ON v.id = e.voucher_id WHERE ${where.join(' AND ')} ORDER BY v.date, v.id, e.id`, params);
    for (const r of rows) { if (!out.has(r.ledger_id)) out.set(r.ledger_id, []); out.get(r.ledger_id).push(r); }
  }
  return out;
}

async function renderProfitLoss({ from = null, to = null, narration = false, orientation = 'portrait' } = {}) {
  const d = await calculateProfitLoss(to, from);
  const co = (await get('SELECT * FROM company_info ORDER BY id LIMIT 1')) || {};
  const t = d.trading, ind = d.indirect;
  const itemLists = [t.purchase_items, t.direct_expense_items, t.sales_items, t.direct_income_items, ind.indirect_expense_items, ind.indirect_income_items];
  const notes = narration ? await narrationsFor(itemLists.flatMap((l) => (l || []).map((i) => i.id)), from, to) : new Map();

  const fyStart = String(co.financial_year_from || '').slice(0, 10);
  const startMd = fyStart.slice(5) || '04-01';
  const ref = from || fyStart || new Date().toISOString().slice(0, 10);
  const y = Number(ref.slice(0, 4)) - (ref.slice(5) < startMd ? 1 : 0);
  const periodFrom = from || fyStart, periodTo = to;
  const now = new Date();
  const printed = day(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`);

  const rows = [];
  const section = (label) => rows.push(`<tr class="section"><td colspan="3">${esc(label)}</td></tr>`);
  const head = (label, amount, ledgers = []) => {
    rows.push(`<tr class="head"><td>${esc(label)}</td><td></td><td class="n">${money(amount)}</td></tr>`);
    for (const l of ledgers) {
      rows.push(`<tr class="ledger"><td>${esc(l.name)}</td><td class="n">${money(l.closing_balance)}</td><td></td></tr>`);
      if (!narration) continue;
      for (const v of notes.get(l.id) || []) {
        const dr = Number(v.debit_amount) > 0;
        rows.push(`<tr class="note"><td>${esc(day(v.date))} · ${esc(v.voucher_type)} ${esc(v.voucher_no)}${v.narration ? `<div class="narration">${esc(v.narration)}</div>` : ''}</td><td class="n">${money(dr ? v.debit_amount : v.credit_amount)} ${dr ? 'Dr' : 'Cr'}</td><td></td></tr>`);
      }
    }
  };
  const result = (label, amount) => rows.push(`<tr class="result"><td>${esc(label)}</td><td></td><td class="n">${money(amount)}</td></tr>`);

  section('Trading Account');
  head('To Opening Stock', t.opening_stock);
  head('To Purchases', t.purchases, t.purchase_items);
  head('To Direct Expenses', t.direct_expenses, t.direct_expense_items);
  head('By Sales Accounts', t.sales, t.sales_items);
  if (t.direct_incomes || (t.direct_income_items || []).length) head('By Direct Incomes', t.direct_incomes, t.direct_income_items);
  head('By Closing Stock', t.closing_stock);
  result('Gross Profit c/d', t.gross_profit);
  section('Indirect Incomes and Expenses');
  head('By Gross Profit b/d', ind.gross_profit);
  head('To Indirect Expenses', ind.indirect_expenses, ind.indirect_expense_items);
  head('By Indirect Incomes', ind.indirect_incomes, ind.indirect_income_items);
  result('Net Profit', ind.net_profit);

  const size = orientation === 'landscape' ? 'A4 landscape' : 'A4 portrait';
  const footLeft = `Printed on ${printed}`.replace(/["\\]/g, '');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Profit and Loss - ${esc(co.name)}</title><style>
@page { size: ${size}; margin: 14mm 12mm 16mm; @bottom-left { content: "${footLeft}"; font: 9px Arial, sans-serif; } @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 9px Arial, sans-serif; } }
body { font: 12px Arial, "Segoe UI", sans-serif; color: #000; margin: 0; background: #fff; }
@media screen { body { padding: 20px; } }
table { width: 100%; border-collapse: collapse; table-layout: fixed; }
thead { display: table-header-group; }
col.p { width: 60%; } col.a { width: 20%; }
th { border-bottom: 1.5px solid #000; border-top: 1.5px solid #000; text-align: left; padding: 4px 6px; }
th.title { border: 0; text-align: center; font-weight: normal; padding: 0 0 8px; }
.title h1 { font-size: 17px; margin: 0; } .title h2 { font-size: 13px; margin: 3px 0; } .title div { font-size: 11px; }
td { padding: 3px 6px; vertical-align: top; overflow-wrap: anywhere; }
tr { break-inside: avoid; page-break-inside: avoid; }
.n { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.section td { font-weight: bold; text-transform: uppercase; padding-top: 10px; border-bottom: 1px solid #000; break-after: avoid; }
.head td { font-weight: bold; break-after: avoid; }
.ledger td:first-child { padding-left: 20px; }
.note td { font-size: 10.5px; color: #333; padding-top: 0; } .note td:first-child { padding-left: 34px; }
.narration { font-style: italic; white-space: pre-wrap; }
.result td { font-weight: bold; border-top: 1px solid #000; border-bottom: 1px solid #000; }
</style></head><body><table>
<colgroup><col class="p"><col class="a"><col class="a"></colgroup>
<thead><tr><th class="title" colspan="3"><h1>${esc(co.formal_name || co.name)}</h1>${co.address ? `<div>${require('./addressFormat').addressHtml(co)}</div>` : ''}<h2>Profit &amp; Loss Account</h2>
<div>For ${esc(day(periodFrom))}${periodTo ? ' to ' + esc(day(periodTo)) : ''} · Financial year ${y}-${String(y + 1).slice(2)} · ${narration ? 'With narration' : 'Without narration'}</div></th></tr>
<tr><th>Particulars</th><th class="n">Detail</th><th class="n">Amount</th></tr></thead>
<tbody>${rows.join('')}</tbody></table></body></html>`;
}

module.exports = { renderProfitLoss };
