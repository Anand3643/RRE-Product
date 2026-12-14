/**
 * RRE Tally — units of measurement in the screens: the unit picker of the stock item window (search, custom units, product
 * conversions), the unit box on invoice lines, and the small "unit conversions" window of an existing item.
 * The server converts and validates (core/units.js); nothing here changes a stored quantity.
 */
(function () {
  'use strict';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const base = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api');
  const ORDER = ['Weight', 'Volume', 'Length', 'Quantity', 'Packaging', 'Time', 'Area', 'Electrical and Industrial', 'Other'];
  const shown = (sym) => (sym === 'N/A' ? '' : sym || '');
  const cache = new Map();
  let units = [];

  async function call(path, options) {
    const res = await fetch(`${base()}${path}`, options);
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.success === false) throw new Error(j.error || `Request failed (${res.status})`);
    return j.data !== undefined ? j.data : j;
  }
  async function loadUnits() { units = await call('/masters/uom'); if (typeof appState !== 'undefined') appState.uoms = units; return units; }
  const all = () => (units.length ? units : (typeof appState !== 'undefined' && appState.uoms) || []);
  const forItem = async (id) => { if (!cache.has(id)) cache.set(id, await call(`/inv/items/${id}/units`)); return cache.get(id); };
  const forget = (id) => (id ? cache.delete(id) : cache.clear());

  /** <option>s grouped by category, narrowed by a search on name or abbreviation. */
  function options(selected, filter) {
    const f = String(filter || '').trim().toLowerCase();
    const list = all().filter((u) => !f || String(u.id) === String(selected) && !f || `${u.symbol} ${u.formal_name}`.toLowerCase().includes(f));
    const groups = new Map();
    list.forEach((u) => { const c = u.category || 'Custom'; if (!groups.has(c)) groups.set(c, []); groups.get(c).push(u); });
    const keys = [...groups.keys()].sort((a, b) => ((ORDER.indexOf(a) + 1) || 99) - ((ORDER.indexOf(b) + 1) || 99));
    return keys.map((k) => `<optgroup label="${esc(k)}">${groups.get(k).map((u) => `<option value="${u.id}"${String(u.id) === String(selected) ? ' selected' : ''}>${esc(u.formal_name)} (${esc(u.symbol)})</option>`).join('')}</optgroup>`).join('');
  }
  const defaultId = () => { const u = all().find((x) => /^nos$/i.test(x.symbol)) || all().find((x) => /^pcs$/i.test(x.symbol)) || all()[0]; return u ? u.id : ''; };
  function fillSelect(sel, filter) {
    if (!sel) return;
    const want = sel.value || defaultId();
    sel.innerHTML = options(want, filter);
    if (filter && sel.options.length && ![...sel.options].some((o) => o.value === String(want))) sel.selectedIndex = 0;
    else sel.value = String(want);
    datalist();
  }
  function datalist() {
    let d = document.getElementById('rre-uom-list');
    if (!d) { d = document.createElement('datalist'); d.id = 'rre-uom-list'; document.body.appendChild(d); }
    d.innerHTML = all().filter((u) => u.symbol !== 'N/A').map((u) => `<option value="${esc(u.symbol)}">${esc(u.formal_name)}</option>`).join('');
  }

  async function createUnit(symbol, name, decimals) {
    const made = await call('/inv/units', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ symbol, formal_name: name || symbol, decimal_places: decimals || 0 }) });
    await loadUnits(); forget();
    return made;
  }

  // ------------------------------------------------------------------ conversion rows ("1 Box = 12 Nos")
  function altRow(box, baseSymbol, row) {
    const d = document.createElement('div'); d.className = 'uom-alt flex items-center gap-1.5';
    d.innerHTML = `<span class="text-slate-500">1</span><select class="uom-alt-unit flex-1 border border-slate-300 rounded p-1">${options(row ? row.uom_id : '')}</select><span class="text-slate-500">=</span>
      <input type="number" step="any" min="0" class="uom-alt-factor w-24 border border-slate-300 rounded p-1 font-mono" value="${row ? row.factor : ''}" placeholder="factor"><span class="uom-alt-base font-semibold w-12">${esc(baseSymbol)}</span>
      <button type="button" class="text-red-500 font-bold" title="Remove">✕</button>`;
    d.querySelector('button').onclick = () => d.remove();
    box.appendChild(d);
  }
  const readRows = (box) => [...box.querySelectorAll('.uom-alt')].map((d) => ({ uom_id: parseInt(d.querySelector('.uom-alt-unit').value, 10), factor: parseFloat(d.querySelector('.uom-alt-factor').value) })).filter((r) => r.uom_id && r.factor > 0);

  // ------------------------------------------------------------------ the stock item window: search + new unit + conversions
  function decorateItemForm() {
    const sel = document.getElementById('m-item-uom');
    if (!sel || document.getElementById('m-item-uom-search')) return;
    const wrap = sel.parentElement;
    const search = document.createElement('input');
    search.id = 'm-item-uom-search'; search.type = 'search'; search.placeholder = 'Search unit (name or abbreviation)…'; search.setAttribute('data-rre-nodirty', '');
    search.className = 'w-full border border-slate-300 rounded p-1 mb-1 font-medium';
    search.oninput = () => { fillSelect(sel, search.value); baseChanged(); };
    search.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); sel.focus(); } };
    wrap.insertBefore(search, sel);
    const extra = document.createElement('div');
    extra.className = 'col-span-2 space-y-1';
    extra.innerHTML = `<div class="flex gap-3 text-[11px]"><button type="button" id="m-item-newunit" class="text-blue-700 font-semibold hover:underline">+ Custom unit</button>
        <button type="button" id="m-item-addalt" class="text-blue-700 font-semibold hover:underline">+ Alternate unit (conversion)</button></div>
      <div id="m-item-newunit-box" class="hidden flex gap-1.5 items-center"><input id="m-unit-symbol" maxlength="12" placeholder="Symbol" class="w-24 border border-slate-300 rounded p-1"><input id="m-unit-name" placeholder="Unit name" class="flex-1 border border-slate-300 rounded p-1">
        <select id="m-unit-dec" class="border border-slate-300 rounded p-1" title="Decimal places"><option value="0">0 decimals</option><option value="2">2 decimals</option><option value="3">3 decimals</option></select>
        <button type="button" id="m-unit-save" class="px-2 py-1 bg-emerald-600 text-white rounded font-bold">Add unit</button></div>
      <div id="m-item-alts" class="space-y-1"></div>`;
    wrap.parentElement.appendChild(extra);
    const q = (id) => extra.querySelector('#' + id);
    q('m-item-newunit').onclick = () => { q('m-item-newunit-box').classList.toggle('hidden'); q('m-unit-symbol').focus(); };
    q('m-unit-save').onclick = async () => {
      try {
        const made = await createUnit(q('m-unit-symbol').value.trim(), q('m-unit-name').value.trim(), parseInt(q('m-unit-dec').value, 10));
        search.value = ''; sel.innerHTML = options(made.id); sel.value = String(made.id); baseChanged();
        q('m-unit-symbol').value = ''; q('m-unit-name').value = ''; q('m-item-newunit-box').classList.add('hidden');
      } catch (e) { alert(e.message); }
    };
    q('m-item-addalt').onclick = () => altRow(q('m-item-alts'), baseSymbol(), null);
    sel.addEventListener('change', baseChanged);
    const form = sel.closest('form');
    form.addEventListener('reset', () => setTimeout(() => { q('m-item-alts').innerHTML = ''; search.value = ''; sel.value = String(defaultId()); }, 0));
  }
  const baseSymbol = () => { const sel = document.getElementById('m-item-uom'); const u = all().find((x) => String(x.id) === String(sel && sel.value)); return u ? u.symbol : ''; };
  const baseChanged = () => document.querySelectorAll('#m-item-alts .uom-alt-base').forEach((s) => { s.textContent = baseSymbol(); });
  const itemFormConversions = () => { const box = document.getElementById('m-item-alts'); return box ? readRows(box) : []; };
  async function prepareItemForm() {
    decorateItemForm();
    await loadUnits();
    const sel = document.getElementById('m-item-uom');
    const s = document.getElementById('m-item-uom-search'); if (s) s.value = '';
    fillSelect(sel);
    const box = document.getElementById('m-item-alts'); if (box) box.innerHTML = '';
  }

  // ------------------------------------------------------------------ conversions of an existing item
  async function openItemUnits(itemId, after) {
    await loadUnits(); forget(itemId);
    const list = await forItem(itemId);
    const own = list.find((u) => u.base);
    const item = ((typeof appState !== 'undefined' && appState.stockItems) || []).find((i) => i.id === itemId) || {};
    let m = document.getElementById('rreItemUnits');
    if (!m) { m = document.createElement('div'); m.id = 'rreItemUnits'; m.className = 'modal-backdrop hidden'; document.body.appendChild(m); }
    m.innerHTML = `<div class="bg-white rounded-lg shadow-2xl max-w-md w-full border border-slate-300 overflow-hidden text-xs">
      <div class="bg-[#1f3a52] text-white px-4 py-2.5 font-bold">Unit conversions — ${esc(item.name || 'Stock item')}</div>
      <form class="p-4 space-y-2"><p class="text-slate-600">Stock is kept in <b>${esc(own.formal_name)} (${esc(own.symbol)})</b>. Add the units this product is also bought or sold in.</p>
        <div id="rre-iu-rows" class="space-y-1"></div>
        <button type="button" id="rre-iu-add" class="text-blue-700 font-semibold hover:underline">+ Alternate unit</button>
        <div class="flex justify-end gap-2 pt-2 border-t border-slate-200"><button type="button" id="rre-iu-cancel" class="px-3 py-1.5 border border-slate-300 rounded font-semibold">Cancel</button>
          <button type="submit" class="px-4 py-1.5 bg-[#1f3a52] text-white rounded font-bold">Save</button></div></form></div>`;
    const rows = m.querySelector('#rre-iu-rows');
    list.filter((u) => u.configured).forEach((u) => altRow(rows, own.symbol, u));
    m.querySelector('#rre-iu-add').onclick = () => altRow(rows, own.symbol, null);
    m.querySelector('#rre-iu-cancel').onclick = () => closeModal('rreItemUnits');
    m.querySelector('form').onsubmit = async (e) => {
      e.preventDefault();
      try {
        await call(`/inv/items/${itemId}/units`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ units: readRows(rows) }) });
        forget(itemId); closeModal('rreItemUnits'); if (after) after();
      } catch (err) { alert(err.message); }
    };
    openModal('rreItemUnits');
  }

  // ------------------------------------------------------------------ invoice lines
  const CONFIGURE = '__cfg';
  /** (Re)fills the unit box of an invoice line for the item on it. `want` = a unit symbol to select (a voucher being altered). */
  async function lineUnits(tr, want) {
    const sel = tr.querySelector('.item-uom'), itemSel = tr.querySelector('.item-select');
    if (!sel || !itemSel) return;
    const id = parseInt(itemSel.value, 10);
    if (!id) { sel.innerHTML = ''; return; }
    let list;
    try { list = await forItem(id); } catch (e) { return; }
    if (parseInt(itemSel.value, 10) !== id) return; // another item was chosen meanwhile
    sel.innerHTML = list.map((u) => `<option value="${u.uom_id}" data-factor="${u.factor}" data-base="${u.base ? 1 : 0}" data-symbol="${esc(u.symbol)}">${esc(shown(u.symbol) || '—')}</option>`).join('') + `<option value="${CONFIGURE}">⚙ Conversions…</option>`;
    const pick = want && [...sel.options].find((o) => (o.dataset.symbol || '').toLowerCase() === String(want).toLowerCase());
    sel.value = pick ? pick.value : String((list.find((u) => u.base) || list[0]).uom_id);
    sel.dataset.factor = sel.options[sel.selectedIndex].dataset.factor; sel.dataset.prev = sel.value;
  }
  function lineUnitChanged(sel) {
    const tr = sel.closest('tr');
    if (sel.value === CONFIGURE) {
      sel.value = sel.dataset.prev;
      const id = parseInt(tr.querySelector('.item-select').value, 10);
      openItemUnits(id, () => lineUnits(tr));
      return;
    }
    const factor = Number(sel.options[sel.selectedIndex].dataset.factor) || 1, was = Number(sel.dataset.factor) || 1;
    const rate = tr.querySelector('.item-rate');
    rate.value = Math.round(((parseFloat(rate.value) || 0) / was * factor) * 1e6) / 1e6; // the price per the newly chosen unit
    sel.dataset.factor = factor; sel.dataset.prev = sel.value;
    if (typeof recalculateInvoiceTaxes === 'function') recalculateInvoiceTaxes();
  }
  /** What a line adds to the voucher that is saved when it was typed in another unit (the server converts it). */
  function lineEntry(tr) {
    const sel = tr.querySelector('.item-uom');
    const o = sel && sel.options[sel.selectedIndex];
    if (!o || o.dataset.base === '1' || sel.value === CONFIGURE) return {};
    return { entry_uom_id: parseInt(sel.value, 10), entry_qty: parseFloat(tr.querySelector('.item-qty').value) || 0, entry_rate: parseFloat(tr.querySelector('.item-rate').value) || 0 };
  }

  const ensureList = async () => { if (!document.getElementById('rre-uom-list')) { try { await loadUnits(); datalist(); } catch (e) { /* the unit box still takes typed text */ } } };
  window.RREUnits = { ensureList, loadUnits, forItem, forget, options, fillSelect, createUnit, prepareItemForm, itemFormConversions, openItemUnits, lineUnits, lineUnitChanged, lineEntry, shown };
})();
