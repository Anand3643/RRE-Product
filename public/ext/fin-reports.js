/**
 * RRE Tally — Trial Balance and Balance Sheet, in the traditional layout. Both open with every group, sub-group and ledger shown.
 *
 *   arrow beside a group      expand / collapse it in place (only what is shown; no figure changes)
 *   group name                the ledgers in that group
 *   ledger name               that ledger's account (Ledger Vouchers), with Back to the report
 *   any amount                the transactions that make it up; a transaction opens its voucher
 *   Print / PDF / Excel       the complete report from the server, whatever is collapsed on the screen
 *
 * Data: GET /api/reports/{trial-balance,balance-sheet}/tree and /api/reports/trial-balance/entries. Nothing here changes any data.
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const api = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api'); // eslint-disable-line no-undef
  const money = (n) => window.formatCurrency(n);
  const day = (d) => window.formatDateDisplay(d);
  const zero = (n) => Math.abs(n) < 0.005;
  const amount = (n) => (zero(n) ? '' : (n < 0 ? '-' : '') + money(Math.abs(n)));
  const dayBefore = (d) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); };
  async function getJson(path) {
    const res = await fetch(api() + path);
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.success === false) throw new Error(j.error || `Request failed (${res.status})`);
    return j.data;
  }

  const REPORTS = {
    tb: { name: 'trial-balance', title: 'Trial Balance', view: 'view-trial-balance', collapsed: new Set(), model: null, seq: 0 },
    bs: { name: 'balance-sheet', title: 'Balance Sheet', view: 'view-balance-sheet', collapsed: new Set(), model: null, seq: 0 }
  };
  const query = (k, per) => (k === 'tb' ? `from=${per.from}&date=${per.to}` : `date=${per.to}`);
  /** every group of a loaded report, by id, and every ledger */
  function index(trees) {
    const groups = new Map(), ledgers = new Map();
    const walk = (g) => { groups.set(g.id, g); g.groups.forEach(walk); g.ledgers.forEach((l) => { if (l.id) ledgers.set(l.id, l); }); };
    trees.forEach((t) => { t.roots.forEach(walk); t.orphans.forEach((l) => { if (l.id) ledgers.set(l.id, l); }); });
    return { groups, ledgers };
  }

  // ------------------------------------------------------------------ Trial Balance
  const TB_COLS = ['od', 'oc', 'd', 'c', 'cd', 'cc'];
  // what a click on each column asks for
  const tbAct = (col, kind, id) => ({ od: `opening:${kind}:${id}`, oc: `opening:${kind}:${id}`, d: `dr:${kind}:${id}`, c: `cr:${kind}:${id}`, cd: `closing:${kind}:${id}`, cc: `closing:${kind}:${id}` }[col]);
  const num = (text, act) => `<td class="fr-num">${text ? `<button type="button" data-fr-act="${act}">${text}</button>` : ''}</td>`;
  const tbCells = (v, kind, id) => TB_COLS.map((c) => num(amount(v[c]), tbAct(c, kind, id))).join('');
  function tbRows(tree) {
    const out = [], shut = REPORTS.tb.collapsed;
    const ledger = (l, depth, hidden) => out.push(`<tr class="fr-ledger${hidden ? ' hidden' : ''}" data-ledger="${l.id}">
      <td class="fr-name" style="padding-left:${34 + depth * 20}px"><button type="button" data-fr-act="account:${l.id}" title="Open this ledger account">${esc(l.name)}</button></td>${tbCells(l.v, 'l', l.id)}</tr>`);
    const group = (g, depth, hidden) => {
      const open = !shut.has(g.id);
      out.push(`<tr class="fr-group${depth ? ' fr-sub' : ''}${hidden ? ' hidden' : ''}" data-group="${g.id}">
        <td class="fr-name" style="padding-left:${8 + depth * 20}px">${caret('tb', g, open)}<button type="button" data-fr-act="group:${g.id}" title="Show the ledgers in this group">${esc(g.name)}</button></td>${tbCells(g.v, 'g', g.id)}</tr>`);
      g.groups.forEach((s) => group(s, depth + 1, hidden || !open));
      g.ledgers.forEach((l) => ledger(l, depth, hidden || !open));
    };
    tree.roots.forEach((g) => group(g, 0, false));
    tree.orphans.forEach((l) => ledger(l, 0, false));
    return out.join('');
  }
  const caret = (k, g, open) => `<button type="button" class="fr-caret" data-fr-act="toggle:${k}:${g.id}" aria-expanded="${open}" aria-label="${open ? 'Collapse' : 'Expand'} ${esc(g.name)}">${open ? '▾' : '▸'}</button>`;

  function renderTB() {
    const d = REPORTS.tb.model.data;
    $('tb-tbody').innerHTML = tbRows(d) || '<tr><td colspan="7" class="p-6 text-center text-slate-500">This company has no ledgers yet.</td></tr>';
    const t = d.totals;
    $('tb-tfoot').innerHTML = `<tr class="fr-grand-row"><td class="fr-name uppercase">Grand Total</td>
      <td class="fr-num" id="tb-total-od">${money(t.od)}</td><td class="fr-num" id="tb-total-oc">${money(t.oc)}</td>
      <td class="fr-num"><button type="button" data-fr-act="dr:all" id="tb-period-dr">${money(t.d)}</button></td><td class="fr-num"><button type="button" data-fr-act="cr:all" id="tb-period-cr">${money(t.c)}</button></td>
      <td class="fr-num" id="tb-total-dr">${money(t.cd)}</td><td class="fr-num" id="tb-total-cr">${money(t.cc)}</td></tr>`;
    status($('tb-status-badge'), d.is_balanced, d.is_balanced ? `Trial Balance is balanced: closing Debit ${money(t.cd)} = closing Credit ${money(t.cc)}` : `Trial Balance is out of balance by ${money(d.difference)}`);
  }
  function status(el, ok, text) {
    (el.id === 'bs-diff-val' ? el.parentElement : el).className = `mt-3 p-2.5 rounded-lg text-xs font-bold text-center border ${ok ? 'bg-emerald-100 text-emerald-800 border-emerald-200' : 'bg-red-100 text-red-800 border-red-200'}`;
    el.textContent = text;
  }

  // ------------------------------------------------------------------ Balance Sheet
  function bsSide(tree) {
    const out = [], shut = REPORTS.bs.collapsed;
    const drill = (l) => (l.id ? `account:${l.id}` : 'report:stock-summary');
    const ledger = (l, depth) => out.push(`<div class="fr-row fr-ledger" data-ledger="${l.id || ''}" style="padding-left:${34 + depth * 20}px">
      <button type="button" class="fr-label" data-fr-act="${drill(l)}">${esc(l.name)}</button>${zero(l.v.amt) ? '' : `<button type="button" class="fr-amt" data-fr-act="${l.id ? `closing:l:${l.id}` : 'report:stock-summary'}">${amount(l.v.amt)}</button>`}</div>`);
    const group = (g, depth) => {
      const open = !shut.has(g.id);
      out.push(`<div class="fr-row fr-group${depth ? ' fr-sub' : ''}" data-group="${g.id}" style="padding-left:${8 + depth * 20}px">
        ${caret('bs', g, open)}<button type="button" class="fr-label" data-fr-act="group:${g.id}" title="Show the ledgers in this group">${esc(g.name)}</button>${zero(g.v.amt) ? '' : `<button type="button" class="fr-amt" data-fr-act="closing:g:${g.id}">${amount(g.v.amt)}</button>`}</div>
        <div class="${open ? '' : 'hidden'}">`);
      g.groups.forEach((s) => group(s, depth + 1));
      g.ledgers.forEach((l) => ledger(l, depth));
      out.push('</div>');
    };
    tree.roots.forEach((g) => group(g, 0));
    tree.orphans.forEach((l) => ledger(l, 0));
    return out.join('');
  }
  function renderBS() {
    const d = REPORTS.bs.model.data, od = d.opening_difference || {};
    const diffRow = (side) => (od.amount && od.side === side ? `<div class="fr-row fr-group" style="padding-left:34px" title="${esc(od.note || '')}"><span class="fr-label">Difference in opening balances</span><span class="fr-amt">${money(od.amount)}</span></div>` : '');
    const profit = d.net_profit ? `<div class="fr-row fr-group" style="padding-left:34px"><button type="button" class="fr-label" data-fr-act="report:profit-loss">Profit &amp; Loss A/c (${d.net_profit >= 0 ? 'Net Profit' : 'Net Loss'})</button><button type="button" class="fr-amt" id="bs-net-profit" data-fr-act="report:profit-loss">${amount(d.net_profit)}</button></div>` : '';
    $('bs-liabilities-content').innerHTML = bsSide(d.liabilities) + profit + diffRow('liabilities');
    $('bs-assets-content').innerHTML = bsSide(d.assets) + diffRow('assets');
    $('bs-total-liabilities').textContent = money(d.liabilities.total);
    $('bs-total-assets').textContent = money(d.assets.total);
    status($('bs-diff-val'), d.difference < 0.05, d.difference < 0.05 ? `Balance Sheet is balanced: Total Liabilities ${money(d.liabilities.total)} = Total Assets ${money(d.assets.total)}` : `Balance Sheet is out of balance by ${money(d.difference)}`);
  }
  const render = (k) => (k === 'tb' ? renderTB() : renderBS());

  // ------------------------------------------------------------------ loading, dates, financial year
  function fillFilters(k, per) {
    if ($(`${k}-from`)) $(`${k}-from`).value = per.from;
    $(`${k}-to`).value = per.to;
    const c = (typeof appState !== 'undefined' && appState.company) || {}; // eslint-disable-line no-undef
    const start = /^\d{4}-\d{2}-\d{2}$/.test(c.financial_year_from || '') ? c.financial_year_from : '2026-04-01';
    const shift = (years, days) => { const d = new Date(start + 'T00:00:00Z'); d.setUTCFullYear(d.getUTCFullYear() + years); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
    const opts = [];
    let found = false;
    for (let y = 1; y >= -5; y--) {
      const from = shift(y, 0), to = shift(y + 1, -1), sel = !found && to === per.to && (k === 'bs' || from === per.from);
      found = found || sel;
      opts.push(`<option value="${from}|${to}"${sel ? ' selected' : ''}>${from.slice(0, 4)}-${to.slice(2, 4)}</option>`);
    }
    $(`${k}-fy`).innerHTML = `<option value=""${found ? '' : ' selected'}>Custom dates</option>${opts.join('')}`;
  }
  function applyPeriod(k, from, to) {
    if (!from || !to) { window.alert('Choose the dates first.'); return; }
    if (from > to) { window.alert('The period must start before it ends.'); return; }
    // the same period F2 sets, so the other reports and the way back here all agree
    try { localStorage.setItem(window.reportPeriodKey(), JSON.stringify({ from, to })); } catch (e) { /* storage unavailable */ }
    window.showReportPeriod();
    load(k);
  }
  async function load(k) {
    const R = REPORTS[k], mine = ++R.seq;
    const per = window.reportPeriod();
    window.setReportSubtitle(R.view, k === 'tb' ? `${day(per.from)} to ${day(per.to)}` : `As on ${day(per.to)}`);
    fillFilters(k, per);
    try {
      const data = await getJson(`/reports/${R.name}/tree?${query(k, per)}`);
      if (mine !== R.seq) return; // a newer period was asked for meanwhile
      R.model = { from: per.from, to: per.to, data, ...index(k === 'tb' ? [data] : [data.liabilities, data.assets]) };
      render(k);
    } catch (e) {
      if (mine !== R.seq) return;
      console.error(`Failed to load ${R.title}:`, e);
      status($(k === 'tb' ? 'tb-status-badge' : 'bs-diff-val'), false, `Could not load ${R.title}: ${e.message}`);
    }
  }
  window.loadTrialBalance = () => load('tb');
  window.loadBalanceSheet = () => load('bs');

  function setCollapsed(k, all) {
    const R = REPORTS[k]; R.collapsed.clear();
    if (all && R.model) R.model.groups.forEach((g) => R.collapsed.add(g.id));
    if (R.model) render(k);
  }
  const toggleAll = (k) => setCollapsed(k, !REPORTS[k].collapsed.size);
  window.toggleTrialBalanceExpandAll = () => toggleAll('tb'); // Alt+F1
  window.toggleBalanceSheetExpandAll = () => toggleAll('bs');

  // ------------------------------------------------------------------ Print / PDF / Excel: the complete report
  function current() {
    return Object.keys(REPORTS).find((k) => { const v = $(REPORTS[k].view); return v && !v.classList.contains('hidden'); }) || null;
  }
  function printHtml(html) {
    let f = $('fr-print-frame'); if (f) f.remove();
    f = document.createElement('iframe');
    f.id = 'fr-print-frame'; f.title = 'Report to print';
    f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    f.onload = () => { f.contentWindow.focus(); f.contentWindow.print(); };
    f.srcdoc = html;
    document.body.appendChild(f);
  }
  let busy = false;
  async function run(format, which) {
    const k = which || current(); if (!k || busy) return;
    busy = true;
    const R = REPORTS[k], per = window.reportPeriod();
    try {
      const res = await fetch(`${api()}/reports/${R.name}/export?${query(k, per)}&format=${format}`, format === 'print' ? { headers: { 'X-RRE-Print-Raw': '1' } } : undefined);
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || `Request failed (${res.status})`); }
      const type = String(res.headers.get('Content-Type'));
      if (type.includes('text/html')) { // Print, and PDF in a plain browser (where the print window offers "Save as PDF")
        if (format === 'pdf') window.alert('In the print window choose "Save as PDF".');
        const html = await res.text();
        if (format === 'print' && window.RREPrintDesign) window.RREPrintDesign.print({ docType: k === 'tb' ? 'trial_balance' : 'balance_sheet', title: R.title, html }); else printHtml(html);
      } else {
        const url = URL.createObjectURL(await res.blob());
        const a = document.createElement('a');
        a.href = url; a.download = `${R.title.replace(/ /g, '-')}_${k === 'tb' ? `${per.from}_to_` : ''}${per.to}.${format}`;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      }
    } catch (e) { window.alert(`The ${R.title} could not be ${format === 'print' ? 'printed' : 'exported'}: ${e.message}`); }
    busy = false;
  }
  window.RREFinReports = { run, current };

  // ------------------------------------------------------------------ drill-down
  function account(k, id, from, to) {
    hideWindow();
    window.openLedgerStatement(id, { from, to, backFn: () => window.openReport(REPORTS[k].name), backLabel: REPORTS[k].title });
  }
  function win() {
    let m = $('frModal');
    if (m) return m;
    m = document.createElement('div');
    m.id = 'frModal'; m.className = 'modal-backdrop hidden';
    m.innerHTML = `<div class="bg-white rounded-xl shadow-2xl w-full border border-slate-300 overflow-hidden text-xs" style="max-width:1100px" role="dialog" aria-modal="true">
      <div class="bg-[#1f3a52] text-white px-5 py-3 font-bold flex justify-between items-center gap-3"><div class="min-w-0"><div id="frm-title" class="truncate"></div><div id="frm-sub" class="text-[10px] font-normal text-slate-300"></div></div><button type="button" data-frm-close class="text-slate-300 hover:text-white text-base" aria-label="Close">✕</button></div>
      <div id="frm-body" class="p-4 overflow-y-auto" style="max-height:75vh"></div></div>`;
    document.body.insertBefore(m, document.body.firstChild); // first in the page: a voucher opened from it appears on top of it
    m.addEventListener('click', (e) => {
      if (e.target === m || e.target.closest('[data-frm-close]')) { hideWindow(); return; }
      const v = e.target.closest('tr[data-vid]');
      if (v) { (window.viewVoucherInApp || window.viewVoucherDetail)(Number(v.dataset.vid)); return; }
      const b = e.target.closest('[data-fr-act]'); if (b) act(m.dataset.report, b.dataset.frAct);
    });
    m.addEventListener('keydown', (e) => {
      const v = e.key === 'Enter' && e.target.closest('tr[data-vid]');
      if (v) { e.preventDefault(); v.click(); }
    });
    return m;
  }
  function hideWindow() { const m = $('frModal'); if (m) m.classList.add('hidden'); }
  function show(k, title, sub, html) {
    const m = win();
    m.dataset.report = k;
    $('frm-title').textContent = title; $('frm-sub').textContent = sub; $('frm-body').innerHTML = html;
    m.classList.remove('hidden');
  }

  function showGroup(k, id) {
    const M = REPORTS[k].model, g = M.groups.get(id); if (!g) return;
    const cols = k === 'tb' ? TB_COLS : ['amt'];
    const heads = k === 'tb' ? ['Opening Debit', 'Opening Credit', 'Period Debit', 'Period Credit', 'Closing Debit', 'Closing Credit'] : ['Amount'];
    const cells = (v, lid) => (k === 'tb' ? tbCells(v, 'l', lid) : num(amount(v.amt), `closing:l:${lid}`));
    const rows = [];
    const walk = (x, path) => {
      x.groups.forEach((s) => walk(s, path.concat(s.name)));
      x.ledgers.forEach((l) => rows.push(`<tr class="fr-ledger" data-ledger="${l.id || ''}"><td class="fr-name"><button type="button" data-fr-act="${l.id ? `account:${l.id}` : 'report:stock-summary'}">${esc(l.name)}</button>${path.length ? `<div class="text-[10px] text-slate-500">${esc(path.join(' › '))}</div>` : ''}</td>${cells(l.v, l.id)}</tr>`));
    };
    walk(g, []);
    show(k, `Group: ${g.name}`, `${k === 'tb' ? `${day(M.from)} to ${day(M.to)}` : `As on ${day(M.to)}`} · ${g.n} ${g.n === 1 ? 'ledger' : 'ledgers'}`,
      `<div class="border border-slate-300 rounded-lg overflow-x-auto"><table class="w-full fr-window ${k === 'tb' ? 'min-w-[880px]' : ''}"><thead class="bg-slate-800 text-white"><tr><th class="p-2 text-left">Ledger</th>${heads.map((h) => `<th class="p-2 text-right">${h}</th>`).join('')}</tr></thead>
      <tbody>${rows.join('')}</tbody>
      <tfoot class="bg-slate-100 font-bold border-t-2 border-slate-300"><tr><td class="fr-name">Total</td>${cols.map((c) => `<td class="fr-num" data-col="${c}">${amount(g.v[c])}</td>`).join('')}</tr></tfoot></table></div>`);
  }

  let entriesNo = 0;
  async function showEntries(k, side, from, to, kind, id) {
    const mine = ++entriesNo, M = REPORTS[k].model;
    const who = kind === 'l' ? (M.ledgers.get(id) || {}).name : kind === 'g' ? (M.groups.get(id) || {}).name : 'All ledgers';
    const title = `${{ dr: 'Debit entries', cr: 'Credit entries', all: 'Transactions' }[side]}: ${who}`;
    const scope = kind === 'l' ? `&ledger=${id}` : kind === 'g' ? `&group=${id}` : '';
    const url = (offset) => `/reports/trial-balance/entries?side=${side}${from ? `&from=${from}` : ''}&date=${to}${scope}&offset=${offset}`;
    show(k, title, from ? `${day(from)} to ${day(to)}` : `Up to ${day(to)}`, '<div class="p-6 text-center text-slate-500">Loading…</div>');
    const val = (n) => (side === 'all' ? `${money(Math.abs(n))} ${n > 0 ? 'Dr' : 'Cr'}` : money(n));
    const row = (r) => `<tr data-vid="${Number(r.voucher_id)}" tabindex="0" class="fr-entry" title="Open ${esc(r.voucher_type)} ${esc(r.voucher_no)}">
      <td class="p-2 whitespace-nowrap">${esc(day(r.date))}</td><td class="p-2 whitespace-nowrap"><div class="text-indigo-700 font-semibold">${esc(r.voucher_no)}</div><div class="text-[10px] text-slate-500">${esc(r.voucher_type)}</div></td>
      <td class="p-2">${esc(r.ledger)}</td><td class="p-2 text-slate-600">${esc(r.narration || '')}</td><td class="p-2 text-right font-mono whitespace-nowrap">${val(r.amount)}</td></tr>`;
    try {
      const d = await getJson(url(0));
      if (mine !== entriesNo) return;
      let loaded = d.rows.length;
      $('frm-body').innerHTML = `<div class="border border-slate-300 rounded-lg overflow-x-auto"><table class="w-full min-w-[680px]"><thead class="bg-slate-800 text-white"><tr><th class="p-2 text-left">Date</th><th class="p-2 text-left">Voucher</th><th class="p-2 text-left">Ledger</th><th class="p-2 text-left">Narration</th><th class="p-2 text-right">Amount</th></tr></thead>
        <tbody id="frm-rows">${d.rows.map(row).join('') || '<tr><td colspan="5" class="p-4 text-center text-slate-500">No transactions: this balance comes from the opening balance entered on the ledger.</td></tr>'}</tbody>
        <tfoot class="bg-slate-100 font-bold border-t-2 border-slate-300"><tr><td class="p-2" colspan="4">Total of ${d.count} ${d.count === 1 ? 'entry' : 'entries'}</td><td class="p-2 text-right font-mono" id="frm-total">${zero(d.total) ? money(0) : val(d.total)}</td></tr></tfoot></table></div>
        <div class="mt-2 flex items-center justify-between gap-2"><span class="text-[10px] text-slate-500">Click a transaction to open its voucher.${side === 'all' ? ' Opening balances entered on a ledger are not transactions and are not in this list.' : ''}</span><button type="button" id="frm-more" class="${loaded < d.count ? '' : 'hidden '}px-3 py-1.5 rounded bg-indigo-600 hover:bg-indigo-700 text-white font-bold">Show more</button></div>`;
      $('frm-more').addEventListener('click', async () => {
        const b = $('frm-more'); b.disabled = true;
        try {
          const n = await getJson(url(loaded));
          if (mine !== entriesNo) return;
          $('frm-rows').insertAdjacentHTML('beforeend', n.rows.map(row).join(''));
          loaded += n.rows.length;
          b.classList.toggle('hidden', loaded >= n.count || !n.rows.length);
        } catch (e) { window.alert(e.message); }
        b.disabled = false;
      });
    } catch (e) {
      if (mine === entriesNo) $('frm-body').innerHTML = `<div class="p-4 text-red-700">${esc(e.message)}</div>`;
    }
  }

  function act(k, spec) {
    const [what, a, b] = spec.split(':'), M = REPORTS[k].model;
    switch (what) {
      case 'toggle': { const s = REPORTS[a].collapsed, id = Number(b); if (s.has(id)) s.delete(id); else s.add(id); return render(a); }
      case 'group': return showGroup(k, Number(a));
      case 'account': return account(k, Number(a), M.from, M.to);
      case 'report': hideWindow(); return window.openReport(a);
      case 'dr': case 'cr': return showEntries(k, what, M.from, M.to, a, Number(b));
      case 'opening': return showEntries(k, 'all', null, dayBefore(M.from), a, Number(b));
      case 'closing': return showEntries(k, 'all', null, M.to, a, Number(b));
      default: return undefined;
    }
  }

  const CSS = `
    #tb-table td, .fr-window td { padding: 6px 8px; border-bottom: 1px solid rgba(148,163,184,.22); }
    .fr-num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    #view-trial-balance [data-fr-act], #view-balance-sheet [data-fr-act], #frModal [data-fr-act] { background: none; border: 0; padding: 0; font: inherit; color: inherit; text-align: inherit; cursor: pointer; border-radius: 3px; box-shadow: none; transition: none; }
    #view-trial-balance [data-fr-act]:not(.fr-caret):hover, #view-balance-sheet [data-fr-act]:not(.fr-caret):hover, #frModal [data-fr-act]:hover { text-decoration: underline; text-decoration-style: dotted; text-underline-offset: 3px; }
    #view-trial-balance [data-fr-act]:focus-visible, #view-balance-sheet [data-fr-act]:focus-visible, .fr-entry:focus-visible { outline: 2px solid #4f6bff; outline-offset: 1px; }
    #tb-table tr.fr-group > td, #view-balance-sheet .fr-row.fr-group { background: rgba(79,107,255,.07); font-weight: 700; }
    #tb-table tr.fr-group.fr-sub > td, #view-balance-sheet .fr-row.fr-group.fr-sub { background: rgba(79,107,255,.035); font-weight: 600; }
    #tb-table tr.fr-ledger:hover > td, .fr-window tr.fr-ledger:hover > td, #view-balance-sheet .fr-row.fr-ledger:hover { background: rgba(79,107,255,.05); }
    #view-trial-balance .fr-caret, #view-balance-sheet .fr-caret { display: inline-block; width: 20px; margin-right: 6px; flex-shrink: 0; text-align: center !important; opacity: .7; }
    #view-trial-balance .fr-caret:hover, #view-balance-sheet .fr-caret:hover { opacity: 1; background: rgba(79,107,255,.15) !important; }
    #tb-table tr.fr-grand-row > td, #view-balance-sheet .fr-grand { background: rgba(245,158,11,.13); font-weight: 800; border-bottom: 0; }
    #view-balance-sheet .fr-row { display: flex; align-items: baseline; padding: 6px 12px 6px 8px; border-bottom: 1px solid rgba(148,163,184,.22); }
    #view-balance-sheet .fr-label { flex: 1; min-width: 0; text-align: left !important; overflow-wrap: anywhere; }
    #view-balance-sheet .fr-amt { margin-left: 12px; white-space: nowrap; text-align: right !important; font-variant-numeric: tabular-nums; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace !important; }
    .fr-entry { cursor: pointer; border-top: 1px solid rgba(148,163,184,.22); }
    .fr-entry:hover > td { background: rgba(79,107,255,.07); }`;

  const BUTTONS = { expand: (k) => setCollapsed(k, false), collapse: (k) => setCollapsed(k, true), print: (k) => run('print', k), pdf: (k) => run('pdf', k), xlsx: (k) => run('xlsx', k),
    apply: (k) => applyPeriod(k, $(`${k}-from`) ? $(`${k}-from`).value : (() => { const p = window.reportPeriod(), to = $(`${k}-to`).value; return p.from <= to ? p.from : `${Number(to.slice(0, 4)) - 1}${to.slice(4)}`; })(), $(`${k}-to`).value) };

  function init() {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    // the sections can be built on first use (lazy-dom.js), so the listeners sit on the document
    document.addEventListener('click', (e) => {
      if (!e.target.closest) return;
      const t = e.target.closest('[data-fr]');
      if (t) { const [k, what] = t.dataset.fr.split(':'); BUTTONS[what](k); return; }
      const b = e.target.closest('#view-trial-balance [data-fr-act], #view-balance-sheet [data-fr-act]');
      if (!b) return;
      const k = b.closest('#view-trial-balance') ? 'tb' : 'bs';
      if (REPORTS[k].model) act(k, b.dataset.frAct);
    });
    document.addEventListener('change', (e) => {
      const m = /^(tb|bs)-fy$/.exec(e.target.id || '');
      if (m && e.target.value) { const [from, to] = e.target.value.split('|'); applyPeriod(m[1], from, to); }
    });
    // Alt+P / Ctrl+P print the complete report while one of the two is on the screen
    window.addEventListener('keydown', (e) => {
      if ((e.altKey || e.ctrlKey || e.metaKey) && !e.shiftKey && e.code === 'KeyP' && current() && !document.querySelector('.modal-backdrop:not(.hidden)')) {
        e.preventDefault(); e.stopImmediatePropagation(); run('print');
      }
    }, true);
    // opened afresh: everything expanded. Coming back from a ledger account: as it was left.
    if (typeof window.openReport === 'function') {
      const original = window.openReport;
      window.openReport = function (type) {
        const k = Object.keys(REPORTS).find((x) => REPORTS[x].name === type);
        if (k && (typeof appState === 'undefined' || !['view-ledger-vouchers', REPORTS[k].view].includes(appState.currentView))) REPORTS[k].collapsed.clear(); // eslint-disable-line no-undef
        return original.apply(this, arguments);
      };
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
