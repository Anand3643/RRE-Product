/**
 * RRE Tally — drill-down: click an amount (or its row) in any report to see where it comes from, as in Tally.
 *
 * Reports mark an amount with data-drill="<kind>:<value>":
 *   ledger:<id>     that ledger's vouchers for the report's period (Ledger Vouchers screen)
 *   voucher:<id>    the voucher itself
 *   group:<name>    the group: its sub-groups and ledgers with their balances, each clickable in turn
 *   item:<id>       a stock item's movements (each linked to its voucher)
 *   report:<name>   another report (openReport name: balance-sheet, profit-loss, stock-summary ...)
 *   quote:<id>      a quotation
 * One click handler serves every screen. Keyboard: the marked element can be focused and opened with Enter or Space.
 * "Back" on the Ledger Vouchers screen returns to the screen the amount was clicked on. Nothing here changes any data.
 */
(function () {
  'use strict';
  const API = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => (typeof formatCurrency === 'function' ? formatCurrency(n) : '₹' + Number(n || 0).toFixed(2));
  const day = (d) => (typeof formatDateDisplay === 'function' && d ? formatDateDisplay(d) : d || '');
  const period = () => { try { return typeof reportPeriod === 'function' ? reportPeriod() : {}; } catch (e) { return {}; } };
  async function getJson(path) {
    const res = await fetch(API() + path);
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.success === false) { const e = new Error(j.error || `Request failed (${res.status})`); e.status = res.status; throw e; }
    return j.data !== undefined ? j.data : j;
  }

  // ------------------------------------------------------------------ where "Back" goes
  const VIEW_REPORT = {
    'view-balance-sheet': ['Balance Sheet', 'balance-sheet'], 'view-profit-loss': ['Profit & Loss', 'profit-loss'], 'view-trial-balance': ['Trial Balance', 'trial-balance'],
    'view-stock-summary': ['Stock Summary', 'stock-summary'], 'view-daybook': ['Day Book', 'daybook'], 'view-ratio-analysis': ['Ratio Analysis', 'ratio-analysis'],
    'view-gst': ['GST', 'gst'], 'view-outstandings': ['Outstandings', 'outstandings'], 'view-bank-recon': ['Bank Reconciliation', 'bank-recon'], 'view-chart-accounts': ['Chart of Accounts', 'chart-accounts']
  };
  function currentView() {
    const v = [...document.querySelectorAll('main > section[id^="view-"]')].find((s) => !s.classList.contains('hidden'));
    return v ? v.id : null;
  }
  /** a way back to the screen the person is on now (label + function), or null */
  function backHere() {
    const v = currentView();
    if (VIEW_REPORT[v]) { const [label, name] = VIEW_REPORT[v]; return { label, fn: () => openReport(name) }; }
    if (v === 'view-dashboard') return { label: 'Dashboard', fn: () => { if (typeof showView === 'function') showView('view-dashboard'); if (typeof loadDashboard === 'function') loadDashboard(); } };
    if (v === 'view-report-center' && typeof openReportCenter === 'function') { const id = (typeof quoteState !== 'undefined' && quoteState.activeReport) || null; return { label: 'Report Center', fn: () => openReportCenter(id) }; }
    if (v === 'view-ledger-vouchers' && window.RRELedgerVouchers && window.RRELedgerVouchers.current) { const c = window.RRELedgerVouchers.current(); return c ? { label: c.label, fn: () => openLedgerStatement(c.id, { from: c.from, to: c.to }) } : null; }
    return null;
  }
  let modalCtx = null; // { back, from, to } of the group window that is open
  const closeModals = () => document.querySelectorAll('.modal-backdrop:not(.hidden)').forEach((m) => { if (m.id !== 'ddModal') m.classList.add('hidden'); });

  // ------------------------------------------------------------------ opening what an amount points at
  function go(spec, opts = {}) {
    const i = spec.indexOf(':'), kind = spec.slice(0, i), arg = spec.slice(i + 1);
    const back = opts.back || backHere();
    if (kind !== 'group' && kind !== 'item') hideModal();
    closeModals();
    const per = period();
    switch (kind) {
      case 'ledger': if (typeof openLedgerStatement === 'function') openLedgerStatement(parseInt(arg, 10), { from: opts.from || per.from, to: opts.to || per.to, backFn: back && back.fn, backLabel: back && back.label }); break;
      case 'voucher': { const open = window.viewVoucherInApp || window.viewVoucherDetail; if (typeof open === 'function') open(parseInt(arg, 10)); break; }
      case 'group': openGroup(arg, { back, from: opts.from, to: opts.to }); break;
      case 'item': openItem(parseInt(arg, 10), { back }); break;
      case 'report': if (typeof openReport === 'function') openReport(arg); break;
      case 'quote': if (typeof openQuotationEditor === 'function') openQuotationEditor(parseInt(arg, 10)); break;
      default: break;
    }
  }
  window.rreDrill = go;

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-drill]');
    if (!el) return;
    // a button, link or field INSIDE a clickable row keeps its own job (Alter, Cancel, a clearing date ...)
    const ctl = e.target.closest('button, a, input, select, textarea, label');
    if (ctl && ctl !== el && el.contains(ctl)) return;
    e.preventDefault(); e.stopPropagation();
    // inside the group window: a ledger opened from it comes back to the group, for the group's period
    const inModal = el.closest('#ddModal') && modalCtx ? modalCtx : {};
    go(el.getAttribute('data-drill'), { back: inModal.back, from: el.getAttribute('data-from') || inModal.from || undefined, to: el.getAttribute('data-to') || inModal.to || undefined });
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const el = e.target.closest && e.target.closest('[data-drill]');
    if (!el || e.target !== el) return;
    e.preventDefault();
    const inModal = el.closest('#ddModal') && modalCtx ? modalCtx : {};
    go(el.getAttribute('data-drill'), { back: inModal.back, from: el.getAttribute('data-from') || inModal.from || undefined, to: el.getAttribute('data-to') || inModal.to || undefined });
  });
  // every marked element can be reached with Tab and says what it opens
  const label = (spec) => { const k = spec.split(':')[0]; return { ledger: 'Open this ledger’s vouchers', voucher: 'Open this voucher', group: 'Open this group', item: 'Open this item’s movements', report: 'Open the report', quote: 'Open this quotation' }[k] || 'Open'; };
  new MutationObserver(() => {
    document.querySelectorAll('[data-drill]:not([data-dd])').forEach((el) => {
      el.setAttribute('data-dd', '1');
      if (!el.hasAttribute('tabindex') && !/^(A|BUTTON)$/.test(el.tagName)) el.setAttribute('tabindex', '0');
      if (!el.hasAttribute('role') && el.tagName !== 'TR') el.setAttribute('role', 'link');
      if (!el.title) el.title = label(el.getAttribute('data-drill'));
    });
  }).observe(document.documentElement, { childList: true, subtree: true });

  // ------------------------------------------------------------------ a small window for groups and items
  function modal() {
    let m = document.getElementById('ddModal');
    if (!m) {
      m = document.createElement('div');
      m.id = 'ddModal'; m.className = 'modal-backdrop hidden';
      m.innerHTML = '<div class="bg-white rounded-xl shadow-2xl max-w-3xl w-full border border-slate-300 overflow-hidden text-xs" role="dialog" aria-modal="true"><div id="dd-head" class="bg-[#1f3a52] text-white px-5 py-3 font-bold flex justify-between items-center gap-3"></div><div id="dd-body" class="p-4 max-h-[75vh] overflow-y-auto"></div></div>';
      document.body.appendChild(m);
      m.addEventListener('click', (e) => { if (e.target === m || e.target.closest('[data-dd-close]')) hideModal(); });
    }
    return m;
  }
  function hideModal() { const m = document.getElementById('ddModal'); if (m) m.classList.add('hidden'); }
  // the windows opened one inside the other (a group, its sub-group, an item ...): Esc goes back one of them at a time (ext/nav.js)
  const trail = []; let shown = null, replaying = false;
  function track(fn) {
    if (replaying) return;
    const m = document.getElementById('ddModal');
    if (m && !m.classList.contains('hidden') && shown) trail.push(shown); else trail.length = 0; // opened fresh: a new trail
    shown = fn;
  }
  window.RREDrill = {
    back() {
      if (trail.length) { const fn = trail.pop(); shown = fn; replaying = true; try { fn(); } finally { replaying = false; } return; }
      trail.length = 0; shown = null; hideModal();
    }
  };
  function showModal(title, sub, bodyHtml) {
    const m = modal();
    m.querySelector('#dd-head').innerHTML = `<div class="min-w-0"><div class="truncate">${title}</div>${sub ? `<div class="text-[10px] font-normal text-slate-300">${sub}</div>` : ''}</div><button type="button" data-dd-close class="text-slate-300 hover:text-white text-base" aria-label="Close">✕</button>`;
    m.querySelector('#dd-body').innerHTML = bodyHtml;
    m.classList.remove('hidden');
    const f = m.querySelector('[data-drill]'); if (f) setTimeout(() => f.focus(), 30);
  }
  const drCr = (signed) => (Math.abs(signed) < 0.005 ? '' : `${money(Math.abs(signed))} ${signed > 0 ? 'Dr' : 'Cr'}`);

  // ------------------------------------------------------------------ a group: its sub-groups and ledgers with balances
  // Income and expense groups show the report period's amounts (as the Profit & Loss does); all others the balance on the date.
  async function openGroup(name, opts = {}) {
    track(() => openGroup(name, opts));
    showModal(`Group: ${esc(name)}`, 'Loading…', '<div class="p-6 text-center text-slate-500">Loading…</div>');
    try {
      const per = period(), from = opts.from || per.from, to = opts.to || per.to;
      const q = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v)).toString();
      const [groups, bs, pl] = await Promise.all([getJson('/masters/groups'), getJson(`/reports/balance-sheet?${q({ date: to })}`), getJson(`/reports/profit-loss?${q({ from, date: to })}`).catch(() => null)]);
      const G = Array.isArray(groups) ? groups : [];
      const g = G.find((x) => x.name.toLowerCase() === String(name).toLowerCase());
      if (!g) throw new Error(`There is no group called "${name}".`);
      const incomeExpense = /income|expense/i.test(g.nature || '');
      // every ledger with its balance, from the same report data the statements use
      const pool = new Map();
      const take = (list) => (list || []).forEach((l) => { if (l && l.id) pool.set(l.id, { id: l.id, name: l.name, group_id: l.group_id, signed: (l.closing_type === 'Cr' ? -1 : 1) * Math.abs(Number(l.closing_balance) || 0) }); });
      if (incomeExpense && pl) ['purchase_items', 'direct_expense_items', 'sales_items', 'direct_income_items'].forEach((k) => take(pl.trading && pl.trading[k])), ['indirect_income_items', 'indirect_expense_items'].forEach((k) => take(pl.indirect && pl.indirect[k]));
      else { const a = bs.assets || {}, l = bs.liabilities || {}; [a.fixed_assets_items, a.investments_items, a.current_assets_items, l.capital_items, l.loans_items, l.current_liabilities_items].forEach(take); }
      const children = (id) => G.filter((x) => x.parent_id === id);
      const within = (id) => { const ids = new Set([id]); const walk = (k) => children(k).forEach((c) => { ids.add(c.id); walk(c.id); }); walk(id); return ids; };
      const sumOf = (id) => { const ids = within(id); let t = 0; for (const l of pool.values()) if (ids.has(l.group_id)) t += l.signed; return t; };
      const subs = children(g.id).map((c) => ({ name: c.name, signed: sumOf(c.id) })).filter((x) => Math.abs(x.signed) >= 0.005);
      const ledgers = [...pool.values()].filter((l) => l.group_id === g.id && Math.abs(l.signed) >= 0.005).sort((a, b) => a.name.localeCompare(b.name));
      const total = sumOf(g.id);
      const parent = G.find((x) => x.id === g.parent_id);
      const back = { label: `Group ${g.name}`, fn: () => { if (opts.back) opts.back.fn(); openGroup(g.name, opts); } };
      const row = (spec, nm, signed, bold) => `<tr data-drill="${spec}" class="border-t border-slate-200 hover:bg-indigo-50 cursor-pointer ${bold ? 'font-bold' : ''}"><td class="p-2">${nm}</td><td class="p-2 text-right font-mono">${signed > 0 ? money(signed) : ''}</td><td class="p-2 text-right font-mono">${signed < 0 ? money(-signed) : ''}</td></tr>`;
      const body = `
        ${parent ? `<div class="mb-2"><button type="button" data-drill="group:${esc(parent.name)}" class="text-indigo-700 underline font-semibold">↑ ${esc(parent.name)}</button></div>` : ''}
        <table class="w-full border border-slate-300"><thead class="bg-slate-800 text-white"><tr><th class="p-2 text-left">Particulars</th><th class="p-2 text-right w-36">Debit</th><th class="p-2 text-right w-36">Credit</th></tr></thead>
        <tbody>${subs.map((s) => row(`group:${esc(s.name)}`, `▸ ${esc(s.name)}`, s.signed, true)).join('')}${ledgers.map((l) => row(`ledger:${l.id}`, esc(l.name), l.signed, false)).join('')}
        ${!subs.length && !ledgers.length ? '<tr><td colspan="3" class="p-4 text-center text-slate-500">Nothing in this group for the period.</td></tr>' : ''}</tbody>
        <tfoot><tr class="bg-slate-100 font-bold border-t-2 border-slate-300"><td class="p-2">Total</td><td class="p-2 text-right font-mono">${total > 0 ? money(total) : ''}</td><td class="p-2 text-right font-mono">${total < 0 ? money(-total) : ''}</td></tr></tfoot></table>
        <div class="mt-2 flex items-center justify-between gap-2"><span class="text-[10px] text-slate-500">Click a sub-group to open it, or a ledger to see its vouchers.</span><button type="button" onclick="document.getElementById('ddModal').classList.add('hidden'); RREBooks.openGroup(${g.id}, 'summary')" class="px-3 py-1.5 rounded bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs whitespace-nowrap">Open full group view →</button></div>`;
      showModal(`Group: ${esc(g.name)}`, incomeExpense ? `For ${esc(day(from) || 'the year')} to ${esc(day(to) || 'today')}` : `Balances as on ${esc(day(to) || 'today')}`, body);
      modalCtx = { back, from, to };
    } catch (e) {
      showModal(`Group: ${esc(name)}`, '', `<div class="p-4 text-red-700">${esc(e.message)}</div>`);
    }
  }

  // ------------------------------------------------------------------ a stock item: its movements, each linked to its voucher
  async function openItem(id, opts = {}) {
    track(() => openItem(id, opts));
    modalCtx = null;
    showModal('Stock item', 'Loading…', '<div class="p-6 text-center text-slate-500">Loading…</div>');
    try {
      const d = await getJson(`/inv/movements?item=${id}&page_size=100`);
      const rows = d.items || [];
      const known = typeof appState !== 'undefined' && (appState.stockItems || []).find((x) => Number(x.id) === Number(id)); // an item with no movement yet
      const name = rows[0] ? rows[0].item : (known && known.name) || `Item ${id}`;
      const showValue = rows.some((r) => r.amount !== undefined);
      const body = `<table class="w-full border border-slate-300"><thead class="bg-slate-800 text-white"><tr><th class="p-2 text-left">Date</th><th class="p-2 text-left">Voucher</th><th class="p-2 text-left">Warehouse</th><th class="p-2 text-right">In</th><th class="p-2 text-right">Out</th>${showValue ? '<th class="p-2 text-right">Rate</th><th class="p-2 text-right">Amount</th>' : ''}</tr></thead>
        <tbody>${rows.map((r) => `<tr data-drill="voucher:${r.voucher_id}" class="border-t border-slate-200 hover:bg-indigo-50 cursor-pointer"><td class="p-2 font-mono">${esc(day(r.date))}</td><td class="p-2"><span class="font-mono text-indigo-700">${esc(r.number)}</span> <span class="text-slate-500">${esc(r.type)}</span></td><td class="p-2">${esc(r.warehouse || '')}</td><td class="p-2 text-right font-mono">${r.direction === 'IN' ? esc(r.quantity) : ''}</td><td class="p-2 text-right font-mono">${r.direction === 'OUT' ? esc(r.quantity) : ''}</td>${showValue ? `<td class="p-2 text-right font-mono">${r.rate != null ? money(r.rate) : ''}</td><td class="p-2 text-right font-mono">${r.amount != null ? money(r.amount) : ''}</td>` : ''}</tr>`).join('') || `<tr><td colspan="${showValue ? 7 : 5}" class="p-4 text-center text-slate-500">No movements yet: the quantity is the item's opening stock.</td></tr>`}</tbody></table>
        <div class="mt-2 text-[10px] text-slate-500">${d.total > rows.length ? `Latest ${rows.length} of ${d.total} movements. ` : ''}Click a line to open its voucher.</div>`;
      showModal(`Stock item: ${esc(name)}`, `${d.total || 0} movement(s)`, body);
    } catch (e) {
      showModal('Stock item', '', `<div class="p-4 ${e.status === 403 ? 'text-amber-700' : 'text-red-700'}">${esc(e.status === 403 ? 'Your account does not include Inventory, so item movements cannot be shown. Ask your administrator.' : e.message)}</div>`);
    }
  }

  // ------------------------------------------------------------------ look and feel: amounts that open something
  const css = document.createElement('style');
  css.textContent = `
    [data-drill] { cursor: pointer; }
    [data-drill]:not(tr):hover { text-decoration: underline; text-decoration-style: dotted; text-underline-offset: 3px; }
    tr[data-drill]:hover > td { background-color: rgba(79, 107, 255, .07); }
    [data-drill]:focus-visible { outline: 2px solid #4f6bff; outline-offset: 2px; border-radius: 3px; }`;
  document.head.appendChild(css);
})();
