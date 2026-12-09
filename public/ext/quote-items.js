/**
 * RRE Tally — "+ Add Item" on the quotation screen: search the stock items (name, item code / part number, barcode, HSN), add one or
 * several as lines without leaving the quotation, or create a new item. A new item is saved in the company's item master
 * (POST /api/inv/items), so it is there for later quotations, invoices and stock.
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const api = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api');
  const money = (n) => (typeof formatCurrency === 'function' ? formatCurrency(n) : n);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const items = () => ((typeof appState !== 'undefined' && appState.stockItems) || []).filter((s) => s.is_active !== 0);
  let found = [], at = 0;

  async function getData(path) {
    const j = await (await fetch(api() + path, { cache: 'no-store' })).json();
    if (!j.success) throw new Error(j.error);
    return j.data;
  }
  async function reloadItems() {
    appState.stockItems = await getData('/masters/stock-items');
    if (window.refreshQuoteItemOptions) window.refreshQuoteItemOptions(); // the lines already on screen can pick it too
  }

  const say = (text, bad) => { const el = $('qa-msg'); if (el) { el.textContent = text; el.className = bad ? 'text-red-700' : 'text-emerald-700'; } };

  function build() {
    const m = document.createElement('div');
    m.id = 'quoteItemModal'; m.className = 'modal-backdrop hidden'; m.setAttribute('data-rre-nodirty', '');
    const field = (label, html, cls) => `<label class="block ${cls || ''}"><span class="block font-bold text-slate-700 mb-0.5">${label}</span>${html}</label>`;
    const input = (id, extra) => `<input id="${id}" class="w-full border border-slate-300 rounded p-1.5" ${extra || ''}>`;
    m.innerHTML = `
      <div class="bg-white rounded-xl shadow-2xl max-w-3xl w-full border border-slate-300 overflow-hidden text-xs" role="dialog" aria-modal="true" aria-label="Add item to quotation">
        <div class="bg-[#1f3a52] text-white px-5 py-3 font-bold flex justify-between items-center"><span>Add Item to Quotation</span><button type="button" data-close class="text-slate-300 hover:text-white" aria-label="Close">✕</button></div>
        <div class="p-4 space-y-3 max-h-[75vh] overflow-y-auto">
          <input id="qa-search" type="text" autocomplete="off" placeholder="Search by item name, item code, part number, barcode or HSN…" class="w-full border border-slate-300 rounded p-2 font-semibold">
          <div class="border border-slate-200 rounded max-h-64 overflow-y-auto">
            <table class="w-full"><thead class="bg-slate-100 text-left sticky top-0"><tr><th class="p-2">Item</th><th class="p-2">Code / part no.</th><th class="p-2">Unit</th><th class="p-2 text-right">Rate</th><th class="p-2 text-right">GST</th><th class="p-2"></th></tr></thead><tbody id="qa-list"></tbody></table>
          </div>
          <div class="flex flex-wrap gap-2 items-center">
            <button type="button" id="qa-new-toggle" class="px-3 py-1.5 border border-[#1f3a52] text-[#1f3a52] rounded font-bold hover:bg-slate-50">+ Create new item</button>
            <button type="button" id="qa-free" class="px-3 py-1.5 border border-slate-300 rounded font-semibold text-slate-700 hover:bg-slate-50">Service / free text line</button>
            <span id="qa-msg" class="text-emerald-700" aria-live="polite"></span>
            <button type="button" data-close class="ml-auto px-4 py-1.5 bg-[#1f3a52] text-white rounded font-bold">Done</button>
          </div>
          <form id="qa-new" class="hidden grid grid-cols-2 md:grid-cols-4 gap-2 p-3 border border-slate-200 rounded-lg bg-slate-50" novalidate>
            ${field('Item name *', input('qa-name', 'maxlength="120"'), 'col-span-2')}
            ${field('Item code / part no.', input('qa-code', 'maxlength="40" placeholder="Automatic"'), 'col-span-2')}
            ${field('Description', input('qa-desc', 'maxlength="500"'), 'col-span-2 md:col-span-4')}
            ${field('Unit *', '<select id="qa-uom" class="w-full border border-slate-300 rounded p-1.5 bg-white"></select>')}
            ${field('Category *', '<select id="qa-category" class="w-full border border-slate-300 rounded p-1.5 bg-white"></select>')}
            ${field('HSN/SAC', input('qa-hsn', 'maxlength="8"'))}
            ${field('GST %', input('qa-gst', 'type="number" min="0" max="100" step="0.01" value="18"'))}
            ${field('Selling price', input('qa-price', 'type="number" min="0" step="0.01" value="0"'))}
            <div class="col-span-2 md:col-span-3 flex items-end"><button type="submit" id="qa-save" class="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded font-bold">Save item &amp; add</button></div>
          </form>
        </div>
      </div>`;
    document.body.appendChild(m);
    m.addEventListener('click', (e) => {
      if (e.target === m || e.target.closest('[data-close]')) { close(); return; }
      const row = e.target.closest('tr[data-id]');
      if (row) add(items().find((s) => s.id === Number(row.dataset.id)));
    });
    $('qa-search').addEventListener('input', () => { at = 0; draw(); });
    $('qa-search').addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); at = Math.max(0, Math.min(found.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1))); draw(); }
      else if (e.key === 'Enter') { e.preventDefault(); if (found[at]) add(found[at]); }
    });
    $('qa-new-toggle').addEventListener('click', toggleNew);
    $('qa-free').addEventListener('click', () => { close(); addQuoteItemRow(); const rows = document.querySelectorAll('#qe-items tr'); rows[rows.length - 1].querySelector('.qi-name').focus(); });
    $('qa-new').addEventListener('submit', createItem);
    return m;
  }

  function draw() {
    const words = $('qa-search').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matching = items().filter((s) => { const hay = [s.name, s.sku, s.barcode, s.hsn_code, s.description].join(' ').toLowerCase(); return words.every((w) => hay.includes(w)); });
    found = matching.slice(0, 50);
    at = Math.max(0, Math.min(at, found.length - 1));
    $('qa-list').innerHTML = found.map((s, i) => `<tr data-id="${Number(s.id)}" class="border-t border-slate-100 cursor-pointer hover:bg-blue-50 ${i === at ? 'bg-blue-100' : ''}">
        <td class="p-2 font-semibold">${esc(s.name)}</td><td class="p-2 font-mono">${esc(s.sku || '')}</td><td class="p-2">${esc(s.uom_symbol || '')}</td>
        <td class="p-2 text-right font-mono">${money(s.standard_price || s.opening_rate || 0)}</td><td class="p-2 text-right font-mono">${esc(s.gst_rate)}%</td>
        <td class="p-2 text-right"><button type="button" class="px-2 py-0.5 rounded bg-[#1f3a52] text-white font-bold">Add</button></td></tr>`).join('')
      + (matching.length > found.length ? `<tr><td colspan="6" class="p-2 text-center text-slate-500">${matching.length - found.length} more: type to narrow the list.</td></tr>` : '')
      || `<tr><td colspan="6" class="p-4 text-center text-slate-500">No item found. Use "+ Create new item".</td></tr>`;
    const chosen = $('qa-list').querySelector('tr.bg-blue-100');
    if (chosen && chosen.scrollIntoView) chosen.scrollIntoView({ block: 'nearest' });
  }

  function add(s) {
    if (!s) return;
    window.addQuoteStockItem(s);
    const n = document.querySelectorAll('#qe-items tr').length;
    say(`Added ${s.name} (${n} line${n === 1 ? '' : 's'}).`);
    $('qa-search').value = ''; at = 0; draw(); $('qa-search').focus();
  }

  async function toggleNew() {
    const form = $('qa-new');
    if (!form.classList.toggle('hidden')) {
      form.reset(); say('');
      $('qa-name').value = $('qa-search').value.trim();
      try {
        const [units, categories] = await Promise.all([getData('/inv/units'), getData('/inv/categories')]);
        $('qa-uom').innerHTML = units.map((u) => `<option value="${Number(u.id)}">${esc(u.symbol)} — ${esc(u.formal_name || u.symbol)}</option>`).join('');
        $('qa-category').innerHTML = categories.map((c) => `<option value="${Number(c.id)}">${esc(c.name)}</option>`).join('');
      } catch (err) { say(err.message, true); }
      form.scrollIntoView({ block: 'nearest' }); $('qa-name').focus();
    }
  }

  let saving = false;
  async function createItem(e) {
    e.preventDefault();
    if (saving) return;
    const body = {
      name: $('qa-name').value.trim(), sku: $('qa-code').value.trim(), description: $('qa-desc').value.trim(), hsn_code: $('qa-hsn').value.trim(),
      uom_id: $('qa-uom').value, category_id: $('qa-category').value, gst_rate: $('qa-gst').value, standard_price: $('qa-price').value
    };
    if (body.name.length < 2) { say('Enter the item name (at least 2 characters).', true); $('qa-name').focus(); return; }
    saving = true; $('qa-save').disabled = true;
    try {
      const j = await (await fetch(`${api()}/inv/items`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
      if (!j.success) throw new Error(j.error);
      await reloadItems();
      $('qa-new').classList.add('hidden');
      add(items().find((s) => s.id === j.data.id));
      say(`${j.data.name} saved as a new item and added.`);
    } catch (err) { say(err.message, true); } finally { saving = false; $('qa-save').disabled = false; }
  }

  function close() { $('quoteItemModal').classList.add('hidden'); }

  async function openQuoteItemPicker() {
    const m = $('quoteItemModal') || build();
    m.classList.remove('hidden'); say(''); at = 0;
    $('qa-new').classList.add('hidden'); $('qa-search').value = ''; draw(); $('qa-search').focus();
    try { await reloadItems(); draw(); } catch (err) { say(err.message, true); } // items added elsewhere since the screen opened
  }
  window.openQuoteItemPicker = openQuoteItemPicker;
})();
