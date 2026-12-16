/**
 * RRE Tally — the Trial Balance and the Balance Sheet as complete reports: every group, sub-group and ledger in one tree. The screens draw
 * from it, and so do Print, PDF and Excel, which is why an export never leaves out what happens to be collapsed on the screen.
 *
 * No accounting happens here. Balances come from accountingEngine (calculateAllLedgerBalances / calculateBalanceSheet); this module only
 * arranges them under the company's groups. Read only.
 */
'use strict';
const { all, get } = require('./db');
const { calculateAllLedgerBalances, calculateBalanceSheet } = require('./accountingEngine');

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const ORDER = ['capital account', 'reserves & surplus', 'loans (liability)', 'loans', 'current liabilities', 'fixed assets', 'investments', 'current assets',
  'branch / divisions', 'misc. expenses (asset)', 'suspense a/c', 'sales accounts', 'purchase accounts', 'direct incomes', 'direct expenses', 'indirect incomes', 'indirect expenses'];
const rank = (g) => { const i = ORDER.indexOf(String(g.name).trim().toLowerCase()); return i < 0 ? ORDER.length : i; };

/** Puts ledgers ({ group_id, v: { column: amount } }) under their groups and totals each column upwards. Only groups with a ledger remain. */
function buildTree(groups, ledgers, columns) {
  const zero = () => Object.fromEntries(columns.map((c) => [c, 0]));
  const byId = new Map(groups.map((g) => [Number(g.id), { id: Number(g.id), name: g.name, parent: g.parent_id ? Number(g.parent_id) : null, groups: [], ledgers: [], v: zero(), n: 0 }]));
  const roots = [], orphans = [];
  for (const { group_id, ...l } of ledgers) { const g = byId.get(Number(group_id)); (g ? g.ledgers : orphans).push(l); }
  byId.forEach((g) => { const p = g.parent && byId.get(g.parent); (p ? p.groups : roots).push(g); });
  const order = (a, b) => rank(a) - rank(b) || a.id - b.id;
  const total = (g) => {
    g.ledgers.sort((a, b) => (a.id ? 1 : 0) - (b.id ? 1 : 0) || a.name.localeCompare(b.name));
    g.groups.forEach((s) => { total(s); columns.forEach((c) => { g.v[c] += s.v[c]; }); g.n += s.n; });
    g.ledgers.forEach((l) => { columns.forEach((c) => { g.v[c] += l.v[c]; }); g.n += 1; });
    columns.forEach((c) => { g.v[c] = r2(g.v[c]); });
    g.groups = g.groups.filter((s) => s.n).sort(order);
    delete g.parent;
  };
  roots.forEach(total);
  return { roots: roots.filter((g) => g.n).sort(order), orphans };
}

const groupRows = () => all('SELECT id, name, parent_id FROM account_groups');
const dayBefore = (date) => { const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };

const TB_COLUMNS = ['od', 'oc', 'd', 'c', 'cd', 'cc'];
async function trialBalance(from, to) {
  const [now, before, groups] = await Promise.all([calculateAllLedgerBalances(to), calculateAllLedgerBalances(dayBefore(from)), groupRows()]);
  const prev = new Map(before.map((l) => [l.id, l]));
  const totals = Object.fromEntries(TB_COLUMNS.map((c) => [c, 0]));
  const ledgers = now.map((l) => {
    const b = prev.get(l.id);
    const o = r2(b.net_debit - b.net_credit), z = r2(l.net_debit - l.net_credit);
    const v = { od: Math.max(o, 0), oc: Math.max(-o, 0), d: r2(l.total_debit - b.total_debit), c: r2(l.total_credit - b.total_credit), cd: Math.max(z, 0), cc: Math.max(-z, 0) };
    TB_COLUMNS.forEach((k) => { totals[k] += v[k]; });
    return { id: l.id, name: l.name, group_id: l.group_id, v };
  });
  TB_COLUMNS.forEach((k) => { totals[k] = r2(totals[k]); });
  const difference = r2(Math.abs(totals.cd - totals.cc));
  return { from, to, ...buildTree(groups, ledgers, TB_COLUMNS), totals, difference, is_balanced: difference < 0.05 };
}

async function balanceSheet(to) {
  const [bs, groups, every] = await Promise.all([calculateBalanceSheet(to), groupRows(),
    all('SELECT l.id, l.name, l.group_id, g.nature FROM ledgers l JOIN account_groups g ON g.id = l.group_id')]);
  const stockGroup = groups.find((g) => g.name === 'Stock-in-hand') || groups.find((g) => g.name === 'Current Assets');
  const side = (nature, items, sign) => {
    const listed = new Set();
    const ledgers = items.map((i) => {
      if (i.id) listed.add(i.id);
      const amount = (i.closing_type === (sign > 0 ? 'Dr' : 'Cr') ? 1 : -1) * (Number(i.closing_balance) || 0);
      return { id: i.id || null, name: i.name, group_id: i.id ? i.group_id : stockGroup && stockGroup.id, v: { amt: r2(amount) } };
    });
    // the calculation leaves out ledgers with nothing in them; the report still lists them
    every.filter((l) => l.nature === nature && !listed.has(l.id)).forEach((l) => ledgers.push({ id: l.id, name: l.name, group_id: l.group_id, v: { amt: 0 } }));
    return buildTree(groups, ledgers, ['amt']);
  };
  const L = bs.liabilities, A = bs.assets;
  return {
    to,
    liabilities: { ...side('Liabilities', [...L.capital_items, ...L.loans_items, ...L.current_liabilities_items], -1), total: r2(L.total) },
    assets: { ...side('Assets', [...A.fixed_assets_items, ...A.investments_items, ...A.current_assets_items], 1), total: r2(A.total) },
    net_profit: r2(L.net_profit), opening_difference: bs.opening_difference, difference: r2(bs.difference)
  };
}

// ------------------------------------------------------------------ the report as rows: what Print, PDF and Excel lay out
function walk(tree, out, depth = 0) {
  const group = (g, d) => {
    out.push({ kind: d ? 'subgroup' : 'group', depth: d, name: g.name, v: g.v });
    g.groups.forEach((s) => group(s, d + 1));
    g.ledgers.forEach((l) => out.push({ kind: 'ledger', depth: d + 1, name: l.name, v: l.v }));
  };
  tree.roots.forEach((g) => group(g, depth));
  tree.orphans.forEach((l) => out.push({ kind: 'ledger', depth, name: l.name, v: l.v }));
  return out;
}

const day = (d) => { const [y, m, dd] = d.split('-'); return `${Number(dd)}-${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]}-${y}`; };

async function document_(kind, from, to) {
  if (kind === 'trial-balance') {
    const d = await trialBalance(from, to);
    return {
      title: 'Trial Balance', period: `${day(from)} to ${day(to)}`, landscape: true,
      columns: [['od', 'Opening Debit'], ['oc', 'Opening Credit'], ['d', 'Period Debit'], ['c', 'Period Credit'], ['cd', 'Closing Debit'], ['cc', 'Closing Credit']],
      rows: [...walk(d, []), { kind: 'grand', depth: 0, name: 'Grand Total', v: d.totals }],
      note: d.is_balanced ? '' : `Difference between closing debit and closing credit: ${d.difference.toFixed(2)}`
    };
  }
  const d = await balanceSheet(to);
  const od = d.opening_difference;
  const diffRow = (side) => (od && od.amount && od.side === side ? [{ kind: 'group', depth: 0, name: 'Difference in opening balances', v: { amt: od.amount } }] : []);
  return {
    title: 'Balance Sheet', period: `As on ${day(to)}`, landscape: false,
    columns: [['amt', 'Amount']],
    rows: [{ kind: 'section', name: 'LIABILITIES' }, ...walk(d.liabilities, []),
      ...(d.net_profit ? [{ kind: 'group', depth: 0, name: `Profit & Loss A/c (${d.net_profit >= 0 ? 'Net Profit' : 'Net Loss'})`, v: { amt: d.net_profit } }] : []),
      ...diffRow('liabilities'), { kind: 'grand', depth: 0, name: 'Total Liabilities', v: { amt: d.liabilities.total } },
      { kind: 'section', name: 'ASSETS' }, ...walk(d.assets, []), ...diffRow('assets'), { kind: 'grand', depth: 0, name: 'Total Assets', v: { amt: d.assets.total } }],
    note: d.difference < 0.05 ? '' : `Difference between assets and liabilities: ${d.difference.toFixed(2)}`
  };
}

async function letterhead() {
  const c = (await get('SELECT * FROM company_info LIMIT 1')) || {};
  let logo = '';
  try { logo = (await require('./voucherPrint').templateConfig()).logo || ''; } catch (e) { /* no invoice template yet: no logo */ }
  return { name: c.name || 'Company', address: c.address || '', logo };
}

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const fmt = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function html(doc, head) {
  const amount = (n, row) => (Math.abs(n) < 0.005 && row.kind !== 'grand' ? '' : (n < 0 ? '-' : '') + fmt.format(Math.abs(n)));
  const body = doc.rows.map((row) => (row.kind === 'section'
    ? `<tr class="section"><td colspan="${doc.columns.length + 1}">${esc(row.name)}</td></tr>`
    : `<tr class="${row.kind}"><td style="padding-left:${4 + row.depth * 14}px">${esc(row.name)}</td>${doc.columns.map(([k]) => `<td class="n">${amount(row.v[k], row)}</td>`).join('')}</tr>`)).join('\n');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(doc.title)} - ${esc(head.name)}</title><style>
  @page { size: A4 ${doc.landscape ? 'landscape' : 'portrait'}; margin: 12mm 10mm 16mm;
    @bottom-left { content: ${JSON.stringify(`${head.name} · ${doc.title} · ${doc.period}`).replace(/</g, '\\3c ')}; font: 8pt Arial, sans-serif; color: #555; }
    @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 8pt Arial, sans-serif; color: #555; } }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { font: 9pt Arial, Helvetica, sans-serif; color: #111; margin: 0; }
  header { text-align: center; margin-bottom: 10px; position: relative; min-height: 46px; }
  header img { position: absolute; left: 0; top: 0; max-height: 46px; max-width: 130px; }
  header h1 { font-size: 13pt; margin: 0; } header .addr { font-size: 8pt; color: #444; white-space: pre-line; }
  header h2 { font-size: 11pt; margin: 4px 0 1px; text-transform: uppercase; letter-spacing: .06em; } header p { margin: 0; font-size: 9pt; }
  table { width: 100%; border-collapse: collapse; }
  thead { display: table-header-group; }
  tr { break-inside: avoid; page-break-inside: avoid; }
  th { background: #1f3a52; color: #fff; font-size: 8pt; padding: 5px 4px; text-align: right; } th:first-child { text-align: left; }
  td { padding: 3px 4px; border-bottom: 1px solid #e3e6ea; vertical-align: top; overflow-wrap: anywhere; }
  td.n { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; width: ${doc.columns.length > 1 ? '12.5%' : '28%'}; }
  tr.group td { font-weight: 700; background: #eef1fb; } tr.subgroup td { font-weight: 600; background: #f7f8fd; }
  tr.group, tr.subgroup, tr.section { break-after: avoid; page-break-after: avoid; }
  tr.section td { font-weight: 700; letter-spacing: .08em; padding-top: 10px; border-bottom: 1.5px solid #1f3a52; }
  tr.grand td { font-weight: 700; background: #fdf0d5; border-top: 1.5px solid #111; border-bottom: 3px double #111; }
  .note { margin-top: 8px; color: #9b1c1c; font-weight: 700; }
</style></head><body>
<header>${/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(head.logo) ? `<img src="${head.logo}" alt="">` : ''}<h1>${esc(head.name)}</h1>${head.address ? `<div class="addr">${esc(head.address)}</div>` : ''}<h2>${esc(doc.title)}</h2><p>${esc(doc.period)}</p></header>
<table><thead><tr><th>Particulars</th>${doc.columns.map(([, t]) => `<th>${esc(t)}</th>`).join('')}</tr></thead><tbody>
${body}
</tbody></table>
${doc.note ? `<div class="note">${esc(doc.note)}</div>` : ''}
</body></html>`;
}

function xlsx(doc, head) {
  const XLSX = require('xlsx');
  const data = [[head.name], [doc.title], [doc.period], [], ['Particulars', ...doc.columns.map(([, t]) => t)]];
  for (const row of doc.rows) {
    if (row.kind === 'section') { data.push([row.name]); continue; }
    data.push(['    '.repeat(row.depth) + row.name, ...doc.columns.map(([k]) => (Math.abs(row.v[k]) < 0.005 && row.kind !== 'grand' ? null : row.v[k]))]);
  }
  if (doc.note) data.push([], [doc.note]);
  const sheet = XLSX.utils.aoa_to_sheet(data);
  sheet['!cols'] = [{ wch: 48 }, ...doc.columns.map(() => ({ wch: 17 }))];
  for (const [addr, cell] of Object.entries(sheet)) if (addr[0] !== '!' && cell.t === 'n') cell.z = '#,##,##0.00';
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, doc.title);
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}

module.exports = { trialBalance, balanceSheet, document: document_, letterhead, html, xlsx };
