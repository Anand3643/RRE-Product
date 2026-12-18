/**
 * RRE Tally — Go To (Alt+G): the same list TallyPrime offers (Saved Views, Common Reports and the report categories), in RRE Tally's look.
 * A category opens its own reports in place. Typing searches every entry, including the vouchers, masters and settings of GOTO_REGISTRY.
 * Uses the #goToModal of index.html; replaces openGoToModal and the handlers of its search box.
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const api = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api'); // eslint-disable-line no-undef
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const report = (name) => () => openReport(name); // eslint-disable-line no-undef
  const books = (fn, ...a) => () => window.RREBooks[fn](...a);
  const center = (id) => () => openReportCenter(id); // eslint-disable-line no-undef
  const exceptions = () => window.RREMenu.tools('exceptions');
  const outstanding = (totalId) => () => { openReport('outstandings'); setTimeout(() => { const el = $(totalId); if (el) el.scrollIntoView({ block: 'start' }); }, 500); }; // eslint-disable-line no-undef
  const cashBank = books('openParty', 'Cash/Bank Books', ['Cash-in-hand', 'Bank Accounts', 'Bank OD A/c']);
  const dashboard = () => { if (appState.currentView !== 'view-dashboard') toggleDashboard(); }; // eslint-disable-line no-undef

  const e = (title, run, extra) => ({ title, run, ...(extra || {}) });
  const stock = { need: 'inventory' };

  const SECTIONS = () => [
    { head: 'Saved Views', items: [
      e('Purchase Dashboard', books('voucherSummary', 'Purchase'), { tag: '(Predefined)' }),
      e('Sales Dashboard', books('voucherSummary', 'Sales'), { tag: '(Predefined)' }),
    ] },
    { head: 'Common Reports', items: [
      e('Dashboard', dashboard), e('Balance Sheet', report('balance-sheet')), e('Profit & Loss A/c', report('profit-loss')), e('Cash/Bank Book', cashBank),
      e('Day Book', report('daybook')), e('Ledger Vouchers', books('openPicker', 'vouchers')), e('Stock Summary', report('stock-summary'), stock), e('Trial Balance', report('trial-balance')),
      e('Bills Receivable', outstanding('out-total-rec')), e('Bills Payable', outstanding('out-total-pay')), e('Master and Voucher Statistics', statistics),
      e('Stock Query', stockQuery, stock), e('Chart of Accounts', report('chart-accounts')),
    ] },
    { head: 'List of Reports', items: [
      cat('Final Accounts Reports', [e('Balance Sheet', report('balance-sheet')), e('Profit & Loss A/c', report('profit-loss')), e('Trial Balance', report('trial-balance')), e('Ratio Analysis', report('ratio-analysis'))]),
      cat('Receivables & Payables Reports', [e('Outstandings (Ageing)', report('outstandings')), e('Bills Receivable', outstanding('out-total-rec')), e('Bills Payable', outstanding('out-total-pay')),
        e('Sundry Debtors', books('openParty', 'Sundry Debtors', ['Sundry Debtors'])), e('Sundry Creditors', books('openParty', 'Sundry Creditors', ['Sundry Creditors'])), e('Receivables Ageing', center('receivables-ageing'))]),
      cat('Banking Utilities', [e('Bank Reconciliation', report('bank-recon')), e('Import Bank Statement', () => { openReport('bank-recon'); setTimeout(() => window.RREBank && window.RREBank.openImport(), 400); }), // eslint-disable-line no-undef
        e('Bank Book', center('bank-book')), e('All Banking Utilities', () => openBankingUtilitiesModal())]), // eslint-disable-line no-undef
      cat('Ledger Reports', [e('Ledger', books('openGroup', null, 'ledger')), e('Ledger Vouchers', books('openPicker', 'vouchers')), e('Ledger Monthly Summary', books('openPicker', 'monthly')),
        e('Ledger Outstanding', books('openPicker', 'outstanding')), e('Account Books', () => window.openAccountBooks())]),
      cat('Group Reports', [e('Group Summary', books('openGroup', null, 'summary')), e('Group Vouchers', books('openGroup', null, 'vouchers')), e('Group Outstanding', books('openGroup', null, 'outstanding'))]),
      cat('Voucher Reports', [e('Day Book', report('daybook')), e('Sales Vouchers', books('dayBookFor', 'Sales')), e('Purchase Vouchers', books('dayBookFor', 'Purchase')),
        e('Sales Summary', books('voucherSummary', 'Sales')), e('Purchase Summary', books('voucherSummary', 'Purchase'))]),
      cat('Registers', [e('Sales Register', center('sales-register')), e('Purchase Register', center('purchase-register')), e('Payment Register', books('dayBookFor', 'Payment')), e('Receipt Register', books('dayBookFor', 'Receipt')),
        e('Contra Register', center('contra-register')), e('Journal Register', books('dayBookFor', 'Journal')), e('Debit Note Register', books('dayBookFor', 'Debit Note')), e('Credit Note Register', books('dayBookFor', 'Credit Note')),
        e('Quotation Register', center('quotation-register'))]),
      cat('Stock Item Reports', [e('Stock Summary', report('stock-summary')), e('Stock Query', stockQuery), e('RRE Inventory', () => window.RREInventoryGo('/admin'))], stock),
      cat('Data Analysis Reports', [e('Ratio Analysis', report('ratio-analysis')), e('GST Reports', report('gst'), { need: 'gst' }), e('Report Center', () => openReportCenter()), e('Dashboard', dashboard)]), // eslint-disable-line no-undef
      cat('Verification Reports', [e('All Exceptions', exceptions), e('Master and Voucher Statistics', statistics), e('Bank Reconciliation', report('bank-recon'))]),
    ] },
  ];
  function cat(title, items, extra) { return { title, items, ...(extra || {}) }; }

  /** The other things RRE Tally's Go To has always offered (vouchers, masters, settings ...), as further categories. */
  function others(listed) {
    const reg = typeof GOTO_REGISTRY !== 'undefined' ? GOTO_REGISTRY : []; // eslint-disable-line no-undef
    const groups = new Map();
    for (const r of reg) {
      if (listed.has(r.title.toLowerCase())) continue;
      if (!groups.has(r.category)) groups.set(r.category, []);
      groups.get(r.category).push(e(r.title, r.action, { key: r.hotkey, need: r.category === 'RRE Inventory' ? 'inventory' : undefined }));
    }
    return { head: 'Create, Masters and Settings', items: [...groups].map(([name, items]) => cat(name, items)) };
  }

  // ------------------------------------------------------------------------ the list
  let rows = [], selected = 0;
  const open = new Set();
  const usable = (it) => !it.need || !window.RRECompanyFeatures || window.RRECompanyFeatures.on(it.need === 'gst' ? 'gstpanel' : it.need);

  function all() {
    const sections = SECTIONS();
    const listed = new Set();
    for (const s of sections) for (const it of s.items) (it.items || [it]).forEach((x) => listed.add(x.title.toLowerCase()));
    return sections.concat(others(listed));
  }
  function build(query) {
    const out = [];
    if (!query) {
      for (const s of all()) {
        const items = s.items.filter(usable);
        if (!items.length) continue;
        out.push({ head: s.head });
        for (const it of items) {
          out.push(it);
          if (it.items && open.has(it.title)) it.items.filter(usable).forEach((c) => out.push({ ...c, child: true }));
        }
      }
      return out;
    }
    const seen = new Set();
    for (const s of all()) for (const it of s.items.filter(usable)) {
      for (const c of (it.items || [it]).filter(usable)) {
        const group = it.items ? it.title : s.head;
        if (seen.has(c.title.toLowerCase())) continue;
        if (![c.title, group, c.key || ''].some((x) => x.toLowerCase().includes(query))) continue;
        seen.add(c.title.toLowerCase());
        out.push({ ...c, group });
      }
    }
    return out.sort((a, b) => Number(b.title.toLowerCase().startsWith(query)) - Number(a.title.toLowerCase().startsWith(query)));
  }
  const query = () => (($('goto-search-input') || {}).value || '').trim().toLowerCase();
  const choosable = () => rows.map((r, i) => (r.head ? -1 : i)).filter((i) => i >= 0);

  function render() {
    const list = $('goto-results-list'); if (!list) return;
    const count = $('goto-results-count'); const n = choosable().length;
    if (count) count.textContent = `${n} item${n === 1 ? '' : 's'}`;
    if (!n) { list.innerHTML = '<div class="p-6 text-center text-slate-400"><b>Nothing by that name.</b><div>Try "Balance Sheet", "Sales", "GST" or "Ledger".</div></div>'; return; }
    list.innerHTML = rows.map((r, i) => {
      if (r.head) return `<div class="goto-head">${esc(r.head)}</div>`;
      const right = r.items ? (open.has(r.title) ? '&#9662;' : '&#9656;') : esc(r.group || r.key || '');
      return `<div class="goto-item ${i === selected ? 'active' : ''}" data-i="${i}" style="${r.child ? 'padding-left:30px' : ''}">
        <span class="${r.items ? 'font-bold' : 'font-medium'}">${esc(r.title)}${r.tag ? ` <em class="opacity-70">${esc(r.tag)}</em>` : ''}</span><span class="text-[10px] opacity-70">${right}</span></div>`;
    }).join('');
    const active = list.querySelector('.goto-item.active'); if (active) active.scrollIntoView({ block: 'nearest' });
  }
  function search() { rows = build(query()); selected = choosable()[0] || 0; render(); }
  function toggle(title, want) {
    if (want === undefined ? !open.has(title) : want) open.add(title); else open.delete(title);
    rows = build(''); selected = rows.findIndex((r) => r.items && r.title === title); render();
  }
  function select(i) {
    const it = rows[i]; if (!it || it.head) return;
    if (it.items) { toggle(it.title); return; }
    closeModal('goToModal'); // eslint-disable-line no-undef
    it.run();
  }
  function key(ev) {
    const list = choosable(); const at = list.indexOf(selected); const it = rows[selected];
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (list.length) { selected = list[(at + (ev.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]; render(); }
    } else if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); select(selected); } else if (ev.key === 'ArrowRight' && it && it.items) { ev.preventDefault(); toggle(it.title, true); } else if (ev.key === 'ArrowLeft' && it && (it.items || it.child)) {
      ev.preventDefault();
      if (it.items) toggle(it.title, false);
      else { let p = selected; while (p > 0 && !rows[p].items) p -= 1; toggle(rows[p].title, false); }
    }
  }
  function show() {
    openModal('goToModal'); // eslint-disable-line no-undef
    const input = $('goto-search-input');
    if (input) { input.value = ''; setTimeout(() => input.focus(), 60); }
    open.clear(); search();
    const list = $('goto-results-list'); if (list) list.scrollTop = 0;
  }

  // ------------------------------------------------------------------------ two small read-only reports TallyPrime's list has
  function panel(title, html) {
    let m = $('gotoReportModal');
    if (!m) {
      m = document.createElement('div');
      m.id = 'gotoReportModal'; m.className = 'modal-backdrop hidden';
      m.innerHTML = `<div class="bg-white rounded-xl shadow-2xl w-full border border-slate-300 overflow-hidden text-xs" style="max-width:720px">
        <div class="bg-[#1f3a52] text-white px-5 py-3 font-bold flex justify-between items-center"><span id="gr-title"></span><button type="button" id="gr-close" class="text-slate-300 hover:text-white" aria-label="Close">✕</button></div>
        <div id="gr-body" class="p-4 space-y-3 overflow-y-auto" style="max-height:75vh"></div></div>`;
      document.body.appendChild(m);
      m.addEventListener('click', (ev) => { if (ev.target === m || ev.target.id === 'gr-close') m.classList.add('hidden'); });
      m.addEventListener('click', (ev) => { if (ev.target.closest('[data-drill]')) m.classList.add('hidden'); }, true);
    }
    $('gr-title').textContent = title; $('gr-body').innerHTML = html; m.classList.remove('hidden');
  }
  async function get(path) {
    const j = await (await fetch(api() + path)).json();
    if (!j.success) throw new Error(j.error || 'The books could not be read.');
    return j.data;
  }
  const table = (cols, body) => `<table class="w-full text-left border border-slate-200"><thead class="bg-slate-100 text-slate-600 text-[10px] uppercase"><tr>${cols.map((c, i) => `<th class="p-2 ${i ? 'text-right' : ''}">${c}</th>`).join('')}</tr></thead><tbody class="divide-y divide-slate-100">${body}</tbody></table>`;
  const tr = (cells, attrs) => `<tr ${attrs || ''}>${cells.map((c, i) => `<td class="p-2 ${i ? 'text-right font-mono' : ''}">${c}</td>`).join('')}</tr>`;

  async function statistics() {
    panel('Master and Voucher Statistics', 'Counting…');
    try {
      const [groups, ledgers, items, godowns, centres, vouchers] = await Promise.all(['/masters/groups', '/masters/ledgers', '/masters/stock-items', '/masters/godowns', '/masters/cost-centres', '/vouchers'].map(get));
      const byType = new Map(); vouchers.forEach((v) => byType.set(v.voucher_type, (byType.get(v.voucher_type) || 0) + 1));
      panel('Master and Voucher Statistics', table(['Masters', 'Number'], [['Groups', groups], ['Ledgers', ledgers], ['Stock items', items], ['Godowns', godowns], ['Cost centres', centres]].map(([n, list]) => tr([n, list.length])).join(''))
        + table(['Voucher type', 'Number'], [...byType].sort().map(([n, c]) => tr([esc(n), c])).join('') + tr(['<b>All vouchers</b>', `<b>${vouchers.length}</b>`])));
    } catch (err) { panel('Master and Voucher Statistics', `<div class="text-red-700">${esc(err.message)}</div>`); }
  }
  async function stockQuery() {
    panel('Stock Query', 'Reading the stock…');
    try {
      const d = await get('/reports/stock-summary');
      const items = Array.isArray(d) ? d : d.items || [];
      const num = (v) => Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });
      panel('Stock Query', `<input id="gr-find" class="w-full border border-slate-300 rounded p-2" placeholder="Type the name of an item…" autocomplete="off">
        ${table(['Item (click for its movements)', 'Closing quantity', 'Rate', 'Value'], items.map((i) => tr([esc(i.name), `${num(i.closing_qty)} ${esc(i.uom_symbol || i.uom || '')}`, num(i.valuation_rate), num(i.closing_val)],
          `data-drill="item:${Number(i.id)}" class="cursor-pointer hover:bg-indigo-50"`)).join('') || tr(['No stock items yet.', '', '', '']))}`);
      const find = $('gr-find');
      find.addEventListener('input', () => { const q = find.value.trim().toLowerCase(); $('gr-body').querySelectorAll('tbody tr').forEach((r) => { r.style.display = !q || r.cells[0].textContent.toLowerCase().includes(q) ? '' : 'none'; }); });
      find.focus();
    } catch (err) { panel('Stock Query', `<div class="text-red-700">${esc(err.message)}</div>`); }
  }

  function init() {
    const style = document.createElement('style');
    style.textContent = `#goToModal .goto-head{padding:8px 8px 3px;font-size:10px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:#1f3a52;border-bottom:1px solid #e2e8f0}
      #goToModal .goto-item{display:flex;justify-content:space-between;align-items:center;gap:12px}
      #goToModal #goto-search-input{background:#fffbeb}
      #goToModal #goto-results-list{max-height:52vh}
      [data-au="dark"] #goToModal .goto-head{color:#a5b4fc;border-color:rgba(140,158,255,.3)}
      [data-au="dark"] #goToModal .goto-item,[data-au="dark"] #goToModal .goto-item *{color:#e8edff}
      [data-au="dark"] #goToModal .goto-item.active,[data-au="dark"] #goToModal .goto-item:hover{background:#3b4aa0}
      [data-au="dark"] #goToModal .goto-item.active *,[data-au="dark"] #goToModal .goto-item:hover *{color:#fff}
      [data-au="dark"] #goToModal #goto-search-input{background:#1b2350;color:#f1f4ff}`;
    document.head.appendChild(style);
    const input = $('goto-search-input'); if (input) input.placeholder = 'Go To: type the name of a report, voucher or master…';
    const list = $('goto-results-list');
    if (list) list.addEventListener('click', (ev) => { const row = ev.target.closest('.goto-item'); if (row) select(Number(row.dataset.i)); });
  }
  window.openGoToModal = show;
  window.handleGoToSearch = search;
  window.handleGoToKey = key;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
