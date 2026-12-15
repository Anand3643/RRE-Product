/**
 * RRE Tally — Gateway > Alter > Groups: every account group as a tree (primary groups, then their sub-groups).
 * Your own groups can be renamed, moved under another group or deleted (when empty); the standard groups are shown but locked.
 * New groups are made with the existing "Create > Group" window.
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const api = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api');
  const STANDARD = [ // the groups the application itself relies on (same list as the server's)
    'Capital Account', 'Loans (Liability)', 'Current Liabilities', 'Fixed Assets', 'Investments', 'Current Assets', 'Sales Accounts', 'Purchase Accounts', 'Direct Incomes', 'Direct Expenses',
    'Indirect Incomes', 'Indirect Expenses', 'Suspense A/c', 'Misc. Expenses (ASSET)', 'Branch / Divisions', 'Sundry Debtors', 'Sundry Creditors', 'Bank Accounts', 'Cash-in-hand', 'Duties & Taxes',
    'Stock-in-hand', 'Bank OD A/c', 'Secured Loans', 'Unsecured Loans', 'Deposits (Asset)', 'Loans & Advances (Asset)', 'Provisions', 'Reserves & Surplus',
    "Owner's Capital", 'Tangible Assets', 'Intangible Assets', 'Long-term Investments', 'Other Investments', 'Other Current Assets', 'Other Current Liabilities'].map((n) => n.toLowerCase());
  const isStandard = (g) => STANDARD.includes(String(g.name).trim().toLowerCase());
  const groups = () => (typeof appState !== 'undefined' && appState.groups) || [];
  let editing = null, collapsed = new Set();

  function build() {
    if ($('alterGroupsModal')) return;
    const m = document.createElement('div');
    m.id = 'alterGroupsModal'; m.className = 'modal-backdrop hidden'; m.setAttribute('data-rre-nodirty', '');
    m.innerHTML = `<div class="bg-white rounded-xl shadow-2xl max-w-xl w-full border border-slate-300 overflow-hidden text-xs">
      <div class="bg-[#1f3a52] text-white px-5 py-3 font-bold flex justify-between items-center"><span>Gateway &gt; Alter &gt; Groups</span>
        <button type="button" id="ag-close" class="text-slate-300 hover:text-white">✕</button></div>
      <div id="ag-list-view" class="p-4 space-y-2">
        <div class="flex gap-2"><input id="ag-search" type="search" placeholder="Search a group…" autocomplete="off" class="flex-1 border border-slate-300 rounded p-1.5">
          <button type="button" id="ag-new" class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded font-bold">+ New Group</button></div>
        <div id="ag-list" class="border border-slate-200 rounded max-h-[55vh] overflow-auto"></div>
        <div id="ag-note" class="text-slate-500 min-h-[1.25rem]">Your own groups can be altered or deleted. Standard groups (marked 🔒) are fixed.</div>
      </div>
      <form id="ag-form" class="hidden p-4 space-y-3" autocomplete="off">
        <div><label class="block font-bold text-slate-700 mb-0.5">Group name *</label><input id="ag-name" maxlength="80" required class="w-full border border-slate-300 rounded p-1.5"></div>
        <div><label class="block font-bold text-slate-700 mb-0.5">Under</label><select id="ag-parent" class="w-full border border-slate-300 rounded p-1.5 bg-white"></select></div>
        <div class="grid grid-cols-2 gap-3">
          <div><label class="block font-bold text-slate-700 mb-0.5">Nature of group</label><select id="ag-nature" class="w-full border border-slate-300 rounded p-1.5 bg-white"><option>Assets</option><option>Liabilities</option><option>Income</option><option>Expenses</option></select></div>
          <label class="flex items-end gap-2 pb-1.5 font-bold text-slate-700"><input type="checkbox" id="ag-gp"> Affects gross profit</label></div>
        <div id="ag-msg" class="text-red-700 min-h-[1rem]"></div>
        <div class="pt-3 border-t border-slate-200 flex justify-end gap-2">
          <button type="button" id="ag-delete" class="mr-auto px-3 py-1.5 border border-red-300 text-red-700 rounded font-semibold hover:bg-red-50">Delete</button>
          <button type="button" id="ag-back" class="px-3 py-1.5 border border-slate-300 rounded font-semibold text-slate-600">Back</button>
          <button type="submit" id="ag-save" class="px-4 py-1.5 bg-[#1f3a52] text-white rounded font-bold">Save Changes</button></div>
      </form></div>`;
    document.body.appendChild(m);
    $('ag-close').onclick = () => window.closeModal('alterGroupsModal');
    $('ag-search').oninput = draw;
    $('ag-new').onclick = () => { window.closeModal('alterGroupsModal'); window.openModal('createGroupModal'); };
    $('ag-back').onclick = () => showList();
    $('ag-parent').onchange = () => syncNature();
    $('ag-form').onsubmit = save;
    $('ag-delete').onclick = remove;
    $('ag-list').addEventListener('click', (e) => {
      const caret = e.target.closest('[data-toggle]');
      if (caret) { const id = Number(caret.dataset.toggle); collapsed.has(id) ? collapsed.delete(id) : collapsed.add(id); draw(); return; }
      const row = e.target.closest('[data-id]'); if (row) pick(Number(row.dataset.id));
    });
  }

  function draw() {
    const q = ($('ag-search').value || '').trim().toLowerCase();
    const all = window.groupTreeOrder(groups());
    const hasKids = new Set(groups().map((g) => g.parent_id).filter(Boolean));
    const hiddenUnder = new Set();
    const rows = [];
    for (const n of all) {
      if (!q && n.g.parent_id && (hiddenUnder.has(n.g.parent_id) || collapsed.has(n.g.parent_id))) { hiddenUnder.add(n.g.id); continue; }
      if (q && !String(n.g.name).toLowerCase().includes(q)) continue;
      rows.push(n);
    }
    $('ag-list').innerHTML = rows.length ? rows.map(({ g, depth }) => `<div data-id="${g.id}" class="flex items-center gap-1.5 px-3 py-1.5 border-b border-slate-100 cursor-pointer hover:bg-blue-50" style="padding-left:${12 + (q ? 0 : depth * 18)}px">
        ${!q && hasKids.has(g.id) ? `<span data-toggle="${g.id}" class="w-4 text-slate-500 select-none">${collapsed.has(g.id) ? '▸' : '▾'}</span>` : '<span class="w-4"></span>'}
        <span class="${isStandard(g) ? 'text-slate-700' : 'font-semibold text-slate-900'}">${esc(g.name)}</span>
        <span class="ml-auto text-[10px] text-slate-400">${esc(g.nature)}${isStandard(g) ? ' 🔒' : ''}</span></div>`).join('')
      : '<div class="p-4 text-center text-slate-400">No group matches.</div>';
  }
  function fillParents(self) {
    const blocked = new Set([self.id]); // not itself, and not one of its own sub-groups
    for (let grew = true; grew;) { grew = false; for (const g of groups()) if (g.parent_id && blocked.has(g.parent_id) && !blocked.has(g.id)) { blocked.add(g.id); grew = true; } }
    $('ag-parent').innerHTML = '<option value="">Primary (top level group)</option>' + window.groupTreeOrder(groups()).filter((n) => !blocked.has(n.g.id))
      .map((n) => `<option value="${n.g.id}">${'   '.repeat(n.depth)}${n.depth ? '└ ' : ''}${esc(n.g.name)}</option>`).join('');
  }
  function syncNature() {
    const p = groups().find((g) => String(g.id) === $('ag-parent').value);
    $('ag-nature').disabled = !!p; if (p) $('ag-nature').value = p.nature;
  }
  function pick(id) {
    const g = groups().find((x) => x.id === id); if (!g) return;
    if (isStandard(g)) { $('ag-note').textContent = `🔒 "${g.name}" is a standard group: it cannot be renamed, moved or deleted. Create your own sub-groups under it with "+ New Group".`; return; }
    editing = g; fillParents(g);
    $('ag-name').value = g.name; $('ag-parent').value = g.parent_id ? String(g.parent_id) : ''; $('ag-nature').value = g.nature; $('ag-gp').checked = !!Number(g.affects_gross_profit);
    syncNature(); $('ag-msg').textContent = '';
    $('ag-list-view').classList.add('hidden'); $('ag-form').classList.remove('hidden'); $('ag-name').focus();
  }
  function showList() { editing = null; $('ag-form').classList.add('hidden'); $('ag-list-view').classList.remove('hidden'); draw(); $('ag-search').focus(); }
  async function done(message) {
    if (typeof loadMasters === 'function') await loadMasters();
    if (typeof appState !== 'undefined' && appState.currentView === 'view-chart-accounts' && typeof loadChartOfAccountsTree === 'function') loadChartOfAccountsTree();
    showList(); $('ag-note').textContent = message;
  }
  async function send(method, body) {
    try {
      const res = await fetch(`${api()}/masters/groups/${editing.id}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || j.success === false) { $('ag-msg').textContent = j.error || `Not saved (${res.status}).`; return null; }
      return j;
    } catch (e) { $('ag-msg').textContent = e.message; return null; }
  }
  async function save(e) {
    e.preventDefault(); if (!editing || $('ag-save').disabled) return;
    $('ag-save').disabled = true;
    const j = await send('PUT', { name: $('ag-name').value.trim(), parent_id: $('ag-parent').value || null, nature: $('ag-nature').value, affects_gross_profit: $('ag-gp').checked });
    $('ag-save').disabled = false;
    if (j) await done(j.message);
  }
  async function remove() {
    if (!editing || !confirm(`Delete the group "${editing.name}"?\n\nOnly a group with no sub-groups and no ledgers can be deleted.`)) return;
    const j = await send('DELETE');
    if (j) await done(j.message);
  }

  async function open() {
    build();
    window.openModal('alterGroupsModal');
    if (typeof loadMasters === 'function') await loadMasters();
    $('ag-search').value = ''; $('ag-note').textContent = 'Your own groups can be altered or deleted. Standard groups (marked 🔒) are fixed.';
    showList();
  }

  function addButton() {
    const host = document.querySelector('#masterAlterModal .space-y-1\\.5');
    if (!host || $('alter-groups-btn')) return;
    const b = document.createElement('button');
    b.id = 'alter-groups-btn'; b.type = 'button';
    b.className = 'w-full p-2.5 bg-slate-50 hover:bg-blue-50 border border-slate-200 hover:border-blue-300 rounded text-left transition flex items-center justify-between';
    b.innerHTML = '<span class="font-bold text-slate-800">Groups</span><span class="text-[11px] text-blue-600 font-bold">Select &amp; Edit a Group &gt;</span>';
    b.onclick = () => { window.closeModal('masterAlterModal'); open(); };
    const ledgers = $('alter-ledgers-btn');
    if (ledgers && ledgers.nextSibling) host.insertBefore(b, ledgers.nextSibling); else host.appendChild(b);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', addButton); else addButton();
  window.RREGroupAlter = { open };
})();
