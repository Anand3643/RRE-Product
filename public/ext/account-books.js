/**
 * RRE Tally — Account Books: the company's groups, sub-groups and ledgers as an expandable tree (like folders in File Explorer),
 * and every report of Display More under it.
 *
 *   Account Books
 *     Ledger Accounts            (click: the list of ledgers)
 *       Current Assets           (arrow: open / fold;  name: Group Summary)
 *         Bank Accounts
 *           Axis Bank            (click: the ledger, month by month, then its vouchers)
 *     Financial Statements ...   (Trial Balance, Balance Sheet, ... each opens its report)
 *
 * It reads the real groups and ledgers of the company (appState.groups / ledgers). A group's children are drawn only when it is
 * opened, and a very large group shows its ledgers in pieces, so a company with thousands of ledgers stays quick.
 * Keyboard: ↑ ↓ move, → opens / goes in, ← folds / goes out, Enter opens, Home / End. Which groups are open is remembered.
 */
(function () {
  'use strict';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (s, r = document) => r.querySelector(s);
  const groups = () => (typeof appState !== 'undefined' && appState.groups) || [];
  const ledgers = () => (typeof appState !== 'undefined' && appState.ledgers) || [];
  const KEY = 'rre_ab_open';
  const CHUNK = 200;
  const openSet = () => { try { return new Set(JSON.parse(localStorage.getItem(KEY) || '[]')); } catch (e) { return new Set(); } };
  const saveOpen = (s) => { try { localStorage.setItem(KEY, JSON.stringify([...s])); } catch (e) { /* storage unavailable */ } };

  let idx = null; // children and counts of the groups, built once per opening
  function index() {
    const kids = new Map(), led = new Map(), total = new Map();
    groups().forEach((g) => { const p = g.parent_id && g.parent_id !== g.id ? g.parent_id : 0; if (!kids.has(p)) kids.set(p, []); kids.get(p).push(g); });
    ledgers().forEach((l) => { if (!led.has(l.group_id)) led.set(l.group_id, []); led.get(l.group_id).push(l); });
    const count = (gid, seen = new Set()) => { if (total.has(gid)) return total.get(gid); if (seen.has(gid)) return 0; seen.add(gid); let n = (led.get(gid) || []).length; (kids.get(gid) || []).forEach((c) => { n += count(c.id, seen); }); total.set(gid, n); return n; };
    groups().forEach((g) => count(g.id));
    const byName = (a, b) => String(a.name).localeCompare(String(b.name));
    kids.forEach((v) => v.sort(byName)); led.forEach((v) => v.sort(byName));
    idx = { kids, led, total, roots: groups().filter((g) => !g.parent_id || g.parent_id === g.id).sort(byName) };
  }

  // ------------------------------------------------------------------ the nodes
  // a node: { id, kind: 'root'|'ledgers'|'group'|'ledger'|'cat'|'report', name, count, children(): [], open(): action, path }
  function ledgersNode() {
    const mk = (g, path) => ({
      id: 'g' + g.id, kind: 'group', name: g.name, count: idx.total.get(g.id) || 0, path: [...path, g.name], gid: g.id,
      children: () => [...(idx.kids.get(g.id) || []).map((c) => mk(c, [...path, g.name])), ...(idx.led.get(g.id) || []).map((l) => ({ id: 'l' + l.id, kind: 'ledger', name: l.name, lid: l.id, path: [...path, g.name, l.name] }))]
    });
    return { id: 'ledgers', kind: 'ledgers', name: 'Ledger Accounts', count: ledgers().length, path: ['Ledger Accounts'], children: () => idx.roots.map((g) => mk(g, ['Ledger Accounts'])) };
  }
  function reportNodes() {
    const cats = (window.RREBooks && window.RREBooks.CATS) || [];
    return cats.map(([k, name, items]) => ({ id: 'c' + k, kind: 'cat', name, count: items.length, path: [name], children: () => items.map(([label, fn], i) => ({ id: 'r' + k + i, kind: 'report', name: label, fn, path: [name, label] })) }));
  }
  // the main topics first, then every report category
  const topicNodes = () => ((window.RREBooks && window.RREBooks.TOPICS) || []).map(([name, fn], i) => (fn ? { id: 't' + i, kind: 'report', name, fn, path: [name] } : ledgersNode()));
  const rootNode = () => ({ id: 'root', kind: 'root', name: 'Account Books', path: [], children: () => [...topicNodes(), ...reportNodes()] });

  // ------------------------------------------------------------------ the view
  function ensureStyle() {
    if ($('#ab-style')) return;
    const st = document.createElement('style'); st.id = 'ab-style';
    st.textContent = `#view-account-books .ab-row{display:flex;align-items:center;gap:.35rem;padding:.28rem .5rem;border-radius:.375rem;cursor:pointer;outline:none}
      #view-account-books .ab-row:hover{background:#eef2ff}
      #view-account-books .ab-row:focus-visible,#view-account-books .ab-row.ab-focus{background:#e0e7ff;box-shadow:inset 0 0 0 2px #6366f1}
      #view-account-books .ab-caret{width:1.25rem;text-align:center;color:#64748b;flex:none;transition:transform .15s}
      #view-account-books [aria-expanded=true]>.ab-row .ab-caret{transform:rotate(90deg)}
      #view-account-books .ab-wrap{display:grid;grid-template-rows:0fr;transition:grid-template-rows .2s ease;margin-left:1.1rem;border-left:1px solid #e2e8f0}
      #view-account-books [aria-expanded=true]>.ab-wrap{grid-template-rows:1fr}
      #view-account-books .ab-wrap>div{overflow:hidden;min-height:0}
      #view-account-books .ab-count{margin-left:.25rem;font-size:10px;color:#64748b;background:#f1f5f9;border-radius:9999px;padding:0 .4rem}
      @media (prefers-reduced-motion: reduce){#view-account-books .ab-wrap,#view-account-books .ab-caret{transition:none}}`;
    document.head.appendChild(st);
  }
  function build() {
    if ($('#view-account-books')) return;
    ensureStyle();
    const anchor = document.getElementById('view-ledger-books') || document.getElementById('view-ledger-vouchers') || document.getElementById('view-daybook');
    const sec = document.createElement('section');
    sec.id = 'view-account-books';
    sec.className = 'w-full max-w-5xl bg-white border border-slate-300 rounded-lg shadow-xl overflow-hidden hidden fade-in';
    sec.innerHTML = `
      <div class="bg-[#1f3a52] text-white px-5 py-2.5 flex flex-wrap gap-2 justify-between items-center">
        <div class="min-w-0"><h2 class="text-sm font-bold uppercase tracking-wider">Account Books</h2><p class="text-[10px] text-slate-300">Groups, sub-groups and ledgers of this company, and every account report</p></div>
        <div class="flex items-center gap-1.5">
          <button type="button" id="ab-back" class="px-2.5 py-1 bg-amber-500 hover:bg-amber-400 text-slate-900 rounded text-xs font-bold">← Display More</button>
          <button type="button" onclick="showGateway()" class="px-2.5 py-1 bg-slate-700 hover:bg-slate-600 rounded text-xs font-semibold">Esc</button>
        </div>
      </div>
      <div class="p-4 text-xs space-y-2">
        <div id="ab-crumbs" class="text-slate-600 font-semibold min-h-[1.25rem]"></div>
        <div class="flex flex-wrap gap-2 items-center"><button type="button" id="ab-collapse" class="px-2.5 py-1 rounded border border-slate-300 bg-white font-bold text-slate-700 hover:bg-slate-100">Collapse all</button>
          <span class="text-slate-500">Arrow: open or fold · name: open it · ↑ ↓ → ← Enter on the keyboard</span></div>
        <div id="ab-tree" role="tree" aria-label="Account Books" class="border border-slate-200 rounded-lg p-2 max-h-[68vh] overflow-y-auto"></div>
      </div>`;
    anchor.parentElement.insertBefore(sec, anchor.nextSibling);
    try { if (typeof VIEWS !== 'undefined' && !VIEWS.includes('view-account-books')) VIEWS.push('view-account-books'); if (typeof VIEW_BREADCRUMBS !== 'undefined') VIEW_BREADCRUMBS['view-account-books'] = 'Gateway of RRE Entries > Account Books'; } catch (e) { /* breadcrumb only */ }
    const tree = $('#ab-tree');
    tree.addEventListener('click', onClick);
    tree.addEventListener('keydown', onKey);
    tree.addEventListener('focusin', (e) => { const it = e.target.closest('[role=treeitem]'); if (it) crumbs(it); });
    $('#ab-collapse').onclick = collapseAll;
    $('#ab-back').onclick = () => { if (typeof showDisplayMoreMenu === 'function') showDisplayMoreMenu(); else showGateway(); };
  }

  // one tree item; its children are drawn only when it is first opened
  function itemEl(n, level) {
    const el = document.createElement('div');
    el.setAttribute('role', 'treeitem'); el.setAttribute('aria-level', String(level)); el.dataset.nid = n.id;
    el.__node = n;
    const hasKids = n.kind === 'ledgers' || n.kind === 'group' || n.kind === 'cat' || n.kind === 'root';
    const group = n.kind === 'group' || n.kind === 'ledgers';
    const icon = n.kind === 'ledger' ? '📒' : n.kind === 'report' ? '📊' : n.kind === 'cat' ? '🗂️' : n.id === 'root' ? '📚' : '📁';
    const tip = n.kind === 'ledger' ? 'Open this ledger' : n.kind === 'group' ? 'Open the Group Summary' : n.kind === 'ledgers' ? 'Open the list of ledgers' : n.kind === 'report' ? 'Open ' + n.name : 'Open / fold';
    el.innerHTML = `<div class="ab-row" tabindex="-1" title="${esc(tip)}"><span class="ab-caret" data-ab-toggle>${hasKids ? '▸' : ''}</span><span>${icon}</span><span class="ab-name ${group || n.kind === 'ledger' || n.kind === 'report' ? 'text-indigo-900' : ''} ${group ? 'font-semibold' : ''}">${esc(n.name)}</span>${n.count != null && hasKids ? `<span class="ab-count">${n.count}${n.kind === 'group' || n.kind === 'ledgers' ? (n.count === 1 ? ' ledger' : ' ledgers') : ''}</span>` : ''}</div>`;
    if (hasKids) el.setAttribute('aria-expanded', 'false');
    return el;
  }
  function expand(el, on, quiet) {
    const n = el.__node; if (!n || el.getAttribute('aria-expanded') === null) return;
    if (on && !el.__drawn) { // the children are made now, the first time
      const wrap = document.createElement('div'); wrap.className = 'ab-wrap'; wrap.setAttribute('role', 'group');
      const inner = document.createElement('div'); wrap.appendChild(inner);
      const kids = n.children(); const level = Number(el.getAttribute('aria-level')) + 1;
      const draw = (from) => { kids.slice(from, from + CHUNK).forEach((k) => inner.appendChild(itemEl(k, level)));
        if (from + CHUNK < kids.length) { const more = document.createElement('div'); more.className = 'ab-row text-slate-600 font-semibold'; more.setAttribute('role', 'button'); more.tabIndex = -1; more.dataset.more = '1'; const left = kids.length - from - CHUNK; more.innerHTML = `Show ${Math.min(CHUNK, left)} more (${left} not shown yet)…`; more.onclick = () => { more.remove(); draw(from + CHUNK); }; inner.appendChild(more); } };
      if (!kids.length) inner.innerHTML = '<div class="px-2 py-1 text-slate-400">Nothing in this group.</div>'; else draw(0);
      el.appendChild(wrap); el.__drawn = true;
      const set = openSet(); // the groups that were open last time open again
      kids.forEach((k) => { if (set.has(k.id)) { const c = inner.querySelector(`[data-nid="${k.id}"]`); if (c) expand(c, true, true); } });
    }
    el.setAttribute('aria-expanded', on ? 'true' : 'false');
    if (!quiet) { const s = openSet(); if (on) s.add(n.id); else s.delete(n.id); saveOpen(s); }
  }
  const visibleItems = () => [...document.querySelectorAll('#ab-tree [role=treeitem]')].filter((el) => { for (let p = el.parentElement.closest('[role=treeitem]'); p; p = p.parentElement.closest('[role=treeitem]')) if (p.getAttribute('aria-expanded') !== 'true') return false; return true; });
  function focusItem(el) {
    document.querySelectorAll('#ab-tree .ab-row[tabindex="0"]').forEach((r) => { r.tabIndex = -1; });
    const row = el.querySelector(':scope > .ab-row'); row.tabIndex = 0; row.focus({ preventScroll: false }); crumbs(el);
  }
  function crumbs(el) {
    const n = el.__node; const parts = ['Account Books', ...(n.path || [])];
    const c = $('#ab-crumbs'); if (!c) return;
    c.innerHTML = parts.map((p, i) => i === parts.length - 1 ? `<span class="text-slate-900">${esc(p)}</span>` : `<span class="text-slate-500">${esc(p)}</span>`).join(' <span class="text-slate-300">›</span> ');
  }

  // what clicking a name does
  function openNode(el) {
    const n = el.__node; const back = { label: 'Account Books', fn: openView, view: 'view-account-books' };
    const B = window.RREBooks; if (!B) return;
    B.setBack(back);
    if (n.kind === 'group') B.openGroup(n.gid, 'summary');
    else if (n.kind === 'ledgers') B.openPicker('vouchers');
    else if (n.kind === 'ledger') B.openLedger(n.lid, { label: 'Account Books', fn: openView });
    else if (n.kind === 'report') Promise.resolve(n.fn()).finally(() => setTimeout(() => B.syncBack && B.syncBack(), 50));
    else expand(el, el.getAttribute('aria-expanded') !== 'true');
  }
  function onClick(e) {
    const el = e.target.closest('[role=treeitem]'); if (!el) return;
    if (e.target.closest('[data-more]')) return;
    const row = e.target.closest('.ab-row'); if (!row || row.parentElement !== el) return;
    focusItem(el);
    if (e.target.closest('[data-ab-toggle]')) { expand(el, el.getAttribute('aria-expanded') !== 'true'); return; }
    openNode(el);
  }
  function onKey(e) {
    const row = e.target.closest('.ab-row'); const el = row && row.parentElement; if (!el || !el.__node) return;
    const items = visibleItems(), i = items.indexOf(el), open = el.getAttribute('aria-expanded');
    const go = (t) => { if (t) { e.preventDefault(); focusItem(t); } };
    if (e.key === 'ArrowDown') go(items[i + 1]);
    else if (e.key === 'ArrowUp') go(items[i - 1]);
    else if (e.key === 'Home') go(items[0]);
    else if (e.key === 'End') go(items[items.length - 1]);
    else if (e.key === 'ArrowRight') { if (open === 'false') { e.preventDefault(); expand(el, true); } else if (open === 'true') go(items[i + 1]); }
    else if (e.key === 'ArrowLeft') { if (open === 'true') { e.preventDefault(); expand(el, false); } else go(el.parentElement.closest('[role=treeitem]')); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); openNode(el); }
  }
  function collapseAll() {
    document.querySelectorAll('#ab-tree [role=treeitem][aria-expanded=true]').forEach((el) => el.setAttribute('aria-expanded', 'false'));
    saveOpen(new Set());
    const root = document.querySelector('#ab-tree [data-nid=root]'); if (root) { root.setAttribute('aria-expanded', 'true'); const s = openSet(); s.add('root'); saveOpen(s); }
  }

  async function openView() {
    build();
    if ((!groups().length || !ledgers().length) && typeof loadMasters === 'function') await loadMasters();
    index();
    const tree = $('#ab-tree'); tree.innerHTML = '';
    const root = rootNode(), rel = itemEl(root, 1);
    tree.appendChild(rel);
    const s = openSet(); s.add('root'); saveOpen(s);
    expand(rel, true, true);
    showView('view-account-books'); window.scrollTo(0, 0);
    const first = rel; focusItem(first);
  }
  window.openAccountBooks = openView;
  window.RREAccountBooks = { open: openView, refresh: () => { if ($('#view-account-books') && !$('#view-account-books').classList.contains('hidden')) openView(); } };
})();
