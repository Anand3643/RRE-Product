/**
 * RRE Tally — universal search, three ways in, ONE engine:
 *   1. the search bar that is always visible in the header (click it and type),
 *   2. Ctrl+K from anywhere (a search window; the old command palette entries are in it too),
 *   3. a small search bar at the top of each module screen (ledgers, stock, parties, banks, vouchers, reports, account books ...),
 *      which shows only what belongs to that module.
 * Records come from the open company's database (/api/search/universal); commands and reports are matched here. Esc closes the
 * results and leaves the page where it is (ext/nav.js has the layer entries). Nothing here changes data.
 */
(function () {
  'use strict';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => '₹' + (Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const base = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api');
  const norm = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

  const FILTERS = [['all', 'Everything'], ['ledger', 'Ledgers'], ['customer', 'Customers'], ['supplier', 'Suppliers'], ['bank', 'Bank accounts'], ['group', 'Groups'], ['item,stockgroup', 'Stock'],
    ['voucher', 'Vouchers'], ['quotation', 'Quotations'], ['report', 'Reports & commands'], ['company', 'Company']];
  const VTYPES = ['Sales', 'Purchase', 'Payment', 'Receipt', 'Contra', 'Journal', 'Debit Note', 'Credit Note'];
  const MODULES = {
    'view-chart-accounts': { types: 'ledger,group', ph: 'Search ledgers and groups — name, GSTIN, PAN, phone, e-mail…' },
    'view-stock-summary': { types: 'item,stockgroup', ph: 'Search stock items — name, code, brand, HSN, group…' },
    'view-outstandings': { types: 'customer,supplier', ph: 'Search customers and suppliers — name, phone, GSTIN, e-mail…' },
    'view-bank-recon': { types: 'bank', ph: 'Search bank accounts…' },
    'view-voucher': { types: 'voucher', ph: 'Search vouchers — number, party, date, amount, narration, reference…' },
    'view-report-center': { types: 'report', ph: 'Search reports…' },
    'view-trial-balance': { types: 'report', ph: 'Search reports…' },
    'view-profit-loss': { types: 'report', ph: 'Search reports…' },
    'view-balance-sheet': { types: 'report', ph: 'Search reports…' },
    'view-gst': { types: 'report', ph: 'Search reports…' },
    'view-ratio-analysis': { types: 'report', ph: 'Search reports…' },
    'view-account-books': { types: 'group,ledger,bank', ph: 'Search account books — groups, sub-groups, ledgers, statements…' },
    'view-gateway': null
  };

  // ------------------------------------------------------------------ reports and commands (matched here: they are screens, not records)
  const EXTRA_CMDS = [
    { title: 'Account Books', category: 'Reports', action: () => window.openAccountBooks && window.openAccountBooks() },
    { title: 'Display More Reports', category: 'Reports', action: () => typeof openReport === 'function' && openReport('display-more') },
    { title: 'Report Center', category: 'Reports', action: () => window.openReportCenter && window.openReportCenter() },
    { title: 'Alter Ledgers (select a ledger to edit)', category: 'Masters', action: () => window.openAlterLedgers && window.openAlterLedgers() },
    { title: 'Import Ledgers from Excel', category: 'Masters', action: () => window.openLedgerImport && window.openLedgerImport() },
    { title: 'Quotations', category: 'Sales', action: () => window.openQuotations && window.openQuotations() }
  ];
  const REPORT_CATS = /^(reports|statutory|banking|rre inventory|overview)$/i;
  function commands() {
    const reg = typeof GOTO_REGISTRY !== 'undefined' ? GOTO_REGISTRY : [];
    const seen = new Set(), out = [];
    for (const c of [...reg, ...EXTRA_CMDS]) { const k = norm(c.title); if (seen.has(k)) continue; seen.add(k); out.push(c); }
    return out;
  }
  const near = (a, b, max) => { // edit distance up to `max` (a typo in a word of the title)
    if (Math.abs(a.length - b.length) > max) return false;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) { const cur = [i]; for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
    return prev[b.length] <= max;
  };
  function matchCommands(q, limit) {
    const toks = norm(q).split(/[^a-z0-9]+/).filter(Boolean);
    if (!toks.length) return [];
    const hits = [];
    for (const c of commands()) {
      const hay = norm(`${c.title} ${c.category}`), words = hay.split(/[^a-z0-9]+/).filter(Boolean);
      let s = 0;
      for (const t of toks) {
        if (words.some((w) => w.startsWith(t))) s += 3; else if (hay.includes(t)) s += 2;
        else if (t.length >= 4 && words.some((w) => near(t, w.slice(0, t.length + 1), 1) || near(t, w, t.length >= 8 ? 2 : 1))) s += 1; else { s = 0; break; }
      }
      if (s > 0) hits.push({ c, s });
    }
    return hits.sort((a, b) => b.s - a.s).slice(0, limit).map(({ c }) => ({
      type: 'report', label: REPORT_CATS.test(c.category) ? 'Report' : 'Command', title: c.title, sub: c.category, group: c.category, open: { kind: 'cmd', fn: c.action }, key: c.hotkey || ''
    }));
  }

  // ------------------------------------------------------------------ the engine
  let ctl = null;
  async function fetchRecords(q, st, extra) {
    const types = st.types.filter((t) => t !== 'report');
    if (!types.length) return { results: [], more: {}, counts: {} };
    if (ctl) ctl.abort();
    ctl = new AbortController();
    const p = new URLSearchParams({ q, types: types.join(','), limit: String(st.limit) });
    if (st.from) p.set('from', st.from);
    if (st.to) p.set('to', st.to);
    if (st.vtype) p.set('vtype', st.vtype);
    if (extra && extra.offset) p.set('offset', String(extra.offset));
    const res = await fetch(`${base()}/search/universal?${p}`, { signal: ctl.signal });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.success === false) throw new Error(j.error || `Search failed (${res.status})`);
    return j.data;
  }
  async function run(q, st) {
    const wantReports = st.types.includes('report');
    const [rec] = await Promise.all([fetchRecords(q, st)]);
    const cmds = wantReports ? matchCommands(q, st.types.length === 1 ? 20 : 6) : [];
    const results = [...cmds, ...rec.results];
    return { results, more: rec.more || {} };
  }

  // ------------------------------------------------------------------ opening a result: each kind goes to its own screen
  function openResult(r) {
    const o = r.open || {};
    closeAll();
    const drill = window.rreDrill;
    switch (o.kind) {
      case 'ledger': if (window.RREBooks) return window.RREBooks.openLedger(o.id); if (drill) drill(`ledger:${o.id}`); break;
      case 'statement': if (drill) drill(`ledger:${o.id}`); break;
      case 'group': if (window.RREBooks) return window.RREBooks.openGroup(o.id, 'summary'); if (drill) drill(`group:${o.id}`); break;
      case 'item': if (drill) drill(`item:${o.id}`); break;
      case 'voucher': (window.viewVoucherInApp || window.viewVoucherDetail || (() => {}))(o.id); break;
      case 'quote': if (typeof openQuotationEditor === 'function') openQuotationEditor(o.id); break;
      case 'company': if (typeof openAlterCompany === 'function') openAlterCompany(); break;
      case 'report': if (typeof openReport === 'function') openReport(o.id); break;
      case 'cmd': try { o.fn(); } catch (e) { /* a command that cannot run leaves the page as it is */ } break;
      default: break;
    }
  }

  // ------------------------------------------------------------------ the results view (shared by the three entry points)
  function highlight(text, toks) {
    const t = String(text == null ? '' : text);
    if (!toks.length) return esc(t);
    const re = new RegExp(`(${toks.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'ig');
    return t.split(re).map((part, i) => (i % 2 ? `<mark class="bg-yellow-200 rounded-sm">${esc(part)}</mark>` : esc(part))).join('');
  }
  const LABEL_CLS = { Ledger: 'bg-slate-200 text-slate-700', Customer: 'bg-emerald-100 text-emerald-800', Supplier: 'bg-orange-100 text-orange-800', 'Bank Account': 'bg-sky-100 text-sky-800', 'Account Statement': 'bg-sky-50 text-sky-700',
    Group: 'bg-violet-100 text-violet-800', 'Stock Item': 'bg-purple-100 text-purple-800', 'Stock Group': 'bg-purple-50 text-purple-700', Voucher: 'bg-amber-100 text-amber-800', Quotation: 'bg-rose-100 text-rose-800',
    Company: 'bg-teal-100 text-teal-800', Report: 'bg-indigo-100 text-indigo-800', Command: 'bg-indigo-50 text-indigo-700' };

  function makeView(host, input, opts) {
    // host: the element results are drawn into. opts: { types:[..], fixed:bool (module bar: no type filter), onOpen }
    const st = { types: opts.types.slice(), limit: opts.fixed ? 25 : 6, from: '', to: '', vtype: '', results: [], more: {}, sel: 0, q: '', busy: false };
    let timer = null, seq = 0;
    const toks = () => norm(st.q).split(/\s+/).filter(Boolean);
    const filterBar = () => {
      const showV = st.types.includes('voucher') || (!opts.fixed && st.types.length > 1);
      return `<div class="flex flex-wrap items-center gap-1.5 px-2 py-1.5 bg-slate-50 border-b border-slate-200 text-[11px]" data-rre-nodirty>
        ${opts.fixed ? '' : `<select data-f="type" class="border border-slate-300 rounded px-1 py-0.5 bg-white">${FILTERS.map(([v, l]) => `<option value="${v}"${v === opts.typeKey ? ' selected' : ''}>${l}</option>`).join('')}</select>`}
        <label class="text-slate-500">From <input data-f="from" type="date" value="${esc(st.from)}" class="border border-slate-300 rounded px-1 py-0.5"></label>
        <label class="text-slate-500">To <input data-f="to" type="date" value="${esc(st.to)}" class="border border-slate-300 rounded px-1 py-0.5"></label>
        ${showV ? `<select data-f="vtype" class="border border-slate-300 rounded px-1 py-0.5 bg-white"><option value="">All voucher types</option>${VTYPES.map((v) => `<option${v === st.vtype ? ' selected' : ''}>${v}</option>`).join('')}</select>` : ''}
        <button type="button" data-a="clear" class="ml-auto px-2 py-0.5 border border-slate-300 rounded bg-white hover:bg-slate-100 font-semibold">Clear search</button></div>`;
    };
    function row(r, i) {
      const t = toks();
      const right = [r.date, r.amount != null && r.amount !== '' ? money(r.amount) : '', r.key].filter(Boolean).join(' · ');
      return `<div role="option" data-i="${i}" class="rs-row flex items-center gap-2 px-2.5 py-1.5 cursor-pointer border-b border-slate-100 ${i === st.sel ? 'bg-blue-100' : 'hover:bg-blue-50'}">
        <span class="shrink-0 w-[92px] text-center px-1 py-0.5 rounded text-[9px] font-bold ${LABEL_CLS[r.label] || 'bg-slate-100 text-slate-600'}">${esc(r.label)}</span>
        <span class="min-w-0 flex-1"><span class="block font-semibold text-slate-800 truncate">${highlight(r.title, t)}${r.fuzzy ? ' <span class="text-[9px] text-slate-400 font-normal">(similar)</span>' : ''}</span>
          ${r.sub ? `<span class="block text-[10px] text-slate-500 truncate">${highlight(r.sub, t)}${r.ref && r.type !== 'voucher' ? ' · ' + esc(r.ref) : ''}</span>` : ''}</span>
        ${right || r.ref ? `<span class="shrink-0 text-right text-[10px] font-mono text-slate-500">${esc(right)}${r.type === 'voucher' && r.ref ? `<br>${esc(r.ref)}` : ''}</span>` : ''}</div>`;
    }
    function draw(msg) {
      if (!st.q) { host.innerHTML = filterBar() + '<div class="p-4 text-center text-slate-400 text-xs">Start typing to search your books…</div>'; return; }
      let body;
      if (msg) body = `<div class="p-4 text-center text-slate-500 text-xs">${esc(msg)}</div>`;
      else if (!st.results.length) body = st.busy ? '<div class="p-4 text-center text-slate-400 text-xs">Searching…</div>' : `<div class="p-4 text-center text-slate-500 text-xs"><b>No results found</b> for “${esc(st.q)}”.<br><span class="text-slate-400">Try a shorter word, check the spelling, or change the filters.</span></div>`;
      else {
        const moreTypes = Object.keys(st.more).filter((k) => st.more[k]);
        body = `<div role="listbox">${st.results.map(row).join('')}</div>` + (moreTypes.length ? `<div class="p-1.5 text-center bg-slate-50">${moreTypes.map((k) => `<button type="button" data-a="more" data-t="${k}" class="px-2 py-0.5 text-[11px] text-blue-700 hover:underline font-semibold">Show more ${esc(k === 'item' ? 'stock items' : k + 's')}…</button>`).join('')}</div>` : '');
      }
      host.innerHTML = filterBar() + `<div class="rs-list overflow-y-auto" style="max-height:${opts.maxH || '48vh'}">${body}</div>`;
      const cur = host.querySelector('.rs-row.bg-blue-100'); if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
    }
    async function search() {
      const mine = ++seq;
      st.q = String(input.value || '').replace(/\s+/g, ' ').trim();
      st.sel = 0;
      if (!st.q) { st.results = []; st.more = {}; draw(); return; }
      st.busy = true; if (!st.results.length) draw();
      try {
        const r = await run(st.q, st);
        if (mine !== seq) return;
        st.results = r.results; st.more = r.more; st.busy = false; draw();
      } catch (e) { if (e.name === 'AbortError' || mine !== seq) return; st.busy = false; st.results = []; draw(`Search is not available: ${e.message}`); }
    }
    async function loadMore(type) {
      const have = st.results.filter((r) => r.type === type && r.label !== 'Account Statement').length;
      try {
        const rec = await fetchRecords(st.q, { ...st, types: [type], limit: 20 }, { offset: have });
        const seen = new Set(st.results.map((r) => `${r.type}:${r.id}:${r.label}`));
        st.results.push(...rec.results.filter((r) => !seen.has(`${r.type}:${r.id}:${r.label}`)));
        st.more[type] = !!(rec.more && rec.more[type]);
        draw();
      } catch (e) { /* the list that is shown stays */ }
    }
    const schedule = () => { clearTimeout(timer); timer = setTimeout(search, 200); };
    function move(d) { if (!st.results.length) return; st.sel = (st.sel + d + st.results.length) % st.results.length; draw(); }
    function pick(i) { const r = st.results[i == null ? st.sel : i]; if (!r) return false; (opts.onOpen || (() => {}))(r); openResult(r); return true; }
    host.addEventListener('mousedown', (e) => { if (!e.target.closest('select, input, label')) e.preventDefault(); }); // clicking in the list keeps the typing box focused
    host.addEventListener('click', (e) => {
      const rowEl = e.target.closest('.rs-row'); if (rowEl) return void pick(parseInt(rowEl.dataset.i, 10));
      const a = e.target.closest('[data-a]');
      if (a && a.dataset.a === 'clear') { input.value = ''; st.from = st.to = st.vtype = ''; st.q = ''; st.results = []; draw(); input.focus(); }
      if (a && a.dataset.a === 'more') loadMore(a.dataset.t);
    });
    host.addEventListener('change', (e) => {
      const f = e.target.dataset && e.target.dataset.f; if (!f) return;
      if (f === 'type') { const v = e.target.value; st.types = v === 'all' ? ['ledger', 'group', 'item', 'stockgroup', 'voucher', 'quotation', 'company', 'report'] : v.split(','); opts.typeKey = v; if (v !== 'voucher' && v !== 'all') st.vtype = ''; }
      else st[f] = e.target.value;
      search();
    });
    input.addEventListener('input', schedule);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
      else if (e.key === 'Enter') { if (st.q === String(input.value || '').replace(/\s+/g, ' ').trim() && st.results.length) { e.preventDefault(); pick(); } else { e.preventDefault(); clearTimeout(timer); search().then(() => { if (opts.openFirst) pick(); }); } }
    });
    return { st, draw, search, reset() { st.q = ''; st.results = []; st.more = {}; st.sel = 0; st.from = st.to = st.vtype = ''; draw(); } };
  }

  // ------------------------------------------------------------------ 1 + 3. the dropdown under a visible search bar (header and module bars)
  const ALL_TYPES = ['ledger', 'group', 'item', 'stockgroup', 'voucher', 'quotation', 'company', 'report'];
  let drop = null, dropFor = null;
  const views = new WeakMap();
  function ensureDrop() {
    if (drop) return drop;
    drop = document.createElement('div'); drop.id = 'rre-gs-drop'; drop.hidden = true; drop.setAttribute('data-rre-nodirty', '');
    drop.className = 'fixed bg-white text-slate-800 border border-slate-300 rounded-lg shadow-2xl overflow-hidden text-xs';
    drop.style.zIndex = '70';
    document.body.appendChild(drop);
    document.addEventListener('mousedown', (e) => { if (!drop.hidden && !drop.contains(e.target) && !(dropFor && dropFor.contains(e.target)) && !(e.target.closest && e.target.closest('[data-rre-searchbar]'))) closeDrop(); }, true);
    window.addEventListener('resize', () => { if (!drop.hidden && dropFor) place(dropFor); });
    return drop;
  }
  function place(input) {
    const r = input.getBoundingClientRect();
    const w = Math.max(r.width, 460), left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
    drop.style.left = left + 'px'; drop.style.top = (r.bottom + 4) + 'px'; drop.style.width = w + 'px';
  }
  function openDrop(input, cfg) {
    ensureDrop();
    let v = views.get(input);
    if (!v) {
      // one list element per search bar, moved into the shared drop when that bar is used
      const host = document.createElement('div');
      v = makeView(host, input, { types: cfg.types, fixed: cfg.fixed, typeKey: cfg.typeKey || 'all', maxH: '52vh', onOpen: () => closeDrop() });
      v.host = host; views.set(input, v);
    }
    if (dropFor !== input || drop.firstChild !== v.host) { drop.textContent = ''; drop.appendChild(v.host); dropFor = input; v.draw(); }
    place(input); drop.hidden = false;
    if (String(input.value || '').trim() && !v.st.results.length) v.search();
  }
  function closeDrop() { if (drop && !drop.hidden) drop.hidden = true; }

  function wireBar(input, cfg) {
    input.setAttribute('data-rre-nodirty', ''); input.setAttribute('autocomplete', 'off');
    const open = () => openDrop(input, cfg);
    input.addEventListener('focus', open);
    input.addEventListener('click', open);
    input.addEventListener('input', () => { if (drop && drop.hidden) open(); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Tab') closeDrop(); });
  }

  function buildHeader() {
    if (document.getElementById('rre-gs-input')) return;
    const right = document.querySelector('#rre-who');
    if (!right || !right.parentElement) return;
    const w = document.createElement('div');
    w.setAttribute('data-rre-searchbar', ''); w.className = 'relative flex items-center';
    w.innerHTML = '<i data-lucide="search" class="w-3.5 h-3.5 text-slate-400 absolute left-2 pointer-events-none"></i>' +
      '<input id="rre-gs-input" type="search" role="searchbox" aria-label="Search everything" placeholder="Search everything…  Ctrl+K" ' +
      'style="padding-left:26px" class="w-52 lg:w-64 pr-2 py-1 rounded-md bg-slate-800/90 border border-slate-600 text-slate-100 placeholder-slate-400 text-xs focus:outline-none focus:border-amber-300">';
    right.parentElement.insertBefore(w, right);
    wireBar(w.querySelector('input'), { types: ALL_TYPES, fixed: false, typeKey: 'all' });
    if (typeof refreshIcons === 'function') refreshIcons(w);
  }

  function ensureModuleBar(viewId) {
    const cfg = MODULES[viewId]; if (!cfg) return;
    const sec = document.getElementById(viewId); if (!sec || sec.querySelector('[data-rre-modsearch]')) return;
    const first = sec.firstElementChild; if (!first) return;
    const bar = document.createElement('div');
    bar.setAttribute('data-rre-modsearch', ''); bar.setAttribute('data-rre-searchbar', ''); bar.className = 'px-4 py-1.5 bg-slate-50 border-b border-slate-200 flex items-center gap-2 text-xs rre-nosave';
    bar.innerHTML = `<span class="text-slate-500 font-semibold shrink-0">🔍 Search</span><input type="search" autocomplete="off" aria-label="Search this screen" placeholder="${esc(cfg.ph)}" class="flex-1 border border-slate-300 rounded px-2 py-1 bg-white focus:outline-none focus:border-blue-500">`;
    first.after(bar);
    wireBar(bar.querySelector('input'), { types: cfg.types.split(','), fixed: true });
  }

  // ------------------------------------------------------------------ 2. Ctrl+K
  let pal = null, palView = null;
  function buildPalette() {
    if (pal) return pal;
    pal = document.createElement('div'); pal.id = 'rreUsModal'; pal.className = 'modal-backdrop hidden'; pal.style.alignItems = 'flex-start'; pal.style.paddingTop = '8vh';
    pal.innerHTML = `<div class="bg-white rounded-xl shadow-2xl max-w-2xl w-full border border-slate-300 overflow-hidden text-xs" data-rre-nodirty>
      <div class="px-3 py-2.5 bg-[#1f3a52] flex items-center gap-2"><span class="text-amber-300">🔍</span>
        <input id="rre-us-input" type="text" autocomplete="off" placeholder="Search ledgers, stock, vouchers, customers, reports… (Esc to close)" class="flex-1 bg-transparent text-white placeholder-slate-400 focus:outline-none text-sm">
        <kbd class="px-1.5 py-0.5 bg-slate-700 text-slate-300 rounded text-[10px] font-mono">Esc</kbd></div>
      <div id="rre-us-host"></div>
      <div class="px-3 py-1.5 bg-slate-50 border-t border-slate-200 text-[10px] text-slate-500 flex justify-between"><span><kbd>↑↓</kbd> move · <kbd>Enter</kbd> open · <kbd>Esc</kbd> close · <kbd>Ctrl+K</kbd> toggle</span>
        <button type="button" id="rre-us-ai" class="text-indigo-700 font-semibold hover:underline">✨ Ask AI Copilot</button></div></div>`;
    document.body.appendChild(pal);
    const input = pal.querySelector('#rre-us-input');
    palView = makeView(pal.querySelector('#rre-us-host'), input, { types: ALL_TYPES, fixed: false, typeKey: 'all', maxH: '52vh', onOpen: () => closeModal && closeModal('rreUsModal') });
    pal.addEventListener('mousedown', (e) => { if (e.target === pal) closeModal('rreUsModal'); });
    pal.querySelector('#rre-us-ai').addEventListener('click', () => { const q = input.value; closeModal('rreUsModal'); if (typeof toggleAiCopilot === 'function') toggleAiCopilot(true); if (q && typeof sendCopilotQuick === 'function') sendCopilotQuick(q); });
    return pal;
  }
  function openPalette(prefill) {
    buildPalette(); closeDrop();
    openModal('rreUsModal');
    const input = pal.querySelector('#rre-us-input');
    input.value = prefill || ''; palView.reset();
    setTimeout(() => { input.focus(); if (prefill) palView.search(); }, 30);
  }
  function closeAll() { closeDrop(); if (pal && !pal.classList.contains('hidden')) pal.classList.add('hidden'); }

  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey && !e.altKey && !e.metaKey && (e.key === 'k' || e.key === 'K'))) return;
    if (!document.getElementById('view-gateway')) return; // not the main screen (the sign-in page has no search)
    e.preventDefault(); e.stopImmediatePropagation();
    if (pal && !pal.classList.contains('hidden')) { closeModal('rreUsModal'); return; }
    openPalette();
  }, true);

  window.RRESearch = { openPalette, closeDrop, openResult, matchCommands, ensureModuleBar, MODULES };

  function boot() {
    buildHeader();
    if (typeof window.showView === 'function' && !window.showView.__rreSearch) {
      const orig = window.showView;
      const wrapped = function (viewId) { const r = orig.apply(this, arguments); try { closeDrop(); ensureModuleBar(viewId); } catch (e) { /* a missing bar never blocks a screen */ } return r; };
      wrapped.__rreSearch = true; window.showView = wrapped;
      try { showView = wrapped; } catch (e) { /* function declarations are reassignable in sloppy scripts */ } // eslint-disable-line no-global-assign
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
