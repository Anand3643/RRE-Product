/**
 * RRE Tally — deleting a voucher (every type, journals included).
 *   Day Book: Delete on the row, or select the row (Tab / arrows) and press Delete.
 *   Voucher details window (Day Book, ledger, drill-down): Delete.
 *   Voucher screens (F4 Contra, F5 Payment, F6 Receipt, F7 Journal and the others): "Delete voucher" or Alt+Delete. On a saved voucher
 *   it deletes that one; on a new screen it lists the saved vouchers of that type to choose from.
 * Always asks first, showing the type, number, date and amount. The server removes the voucher and its postings in one transaction and
 * keeps a copy in the audit log (core/voucherService.js).
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const api = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const state = () => (typeof appState !== 'undefined' ? appState : {});
  const day = (d) => (typeof formatDateDisplay === 'function' ? formatDateDisplay(d) : d);
  const money = (n) => (typeof formatCurrency === 'function' ? formatCurrency(n) : n);
  let busy = false;

  const canDelete = () => {
    try { const p = window.RRESession && window.RRESession.permissions && window.RRESession.permissions(); return !p || p.canDeleteVouchers !== false; } catch (e) { return true; }
  };

  /** The confirmation. "Keep it" has the focus, so Enter alone never deletes. */
  function ask(v) {
    return new Promise((resolve) => {
      const back = document.createElement('div'); back.id = 'rreDeleteModal'; back.setAttribute('data-rre-modal', '1');
      back.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:100002;display:flex;align-items:center;justify-content:center';
      const row = (k, val) => `<tr><td style="padding:2px 14px 2px 0;color:#64748b">${k}</td><td style="padding:2px 0;font-weight:bold">${esc(val)}</td></tr>`;
      back.innerHTML = `<div role="alertdialog" aria-modal="true" aria-labelledby="vd-q" style="background:#fff;color:#0f172a;border-radius:8px;padding:20px 22px;width:420px;max-width:92vw;box-shadow:0 20px 50px rgba(0,0,0,.4);font:13px Arial,sans-serif">
        <div id="vd-q" style="font-weight:bold;font-size:15px;margin-bottom:10px">Delete this ${esc(v.voucher_type)} voucher?</div>
        <table style="margin-bottom:10px">${row('Voucher no.', v.voucher_no)}${row('Date', day(v.date))}${row('Type', v.voucher_type)}${v.party_name ? row('Party', v.party_name) : ''}${row('Amount', money(v.total_amount))}</table>
        <div style="margin-bottom:16px;color:#475569">Its entries are removed from the ledgers, stock, GST and all reports. A copy is kept in the audit log.</div>
        <div style="display:flex;gap:8px;justify-content:flex-end">
          <button type="button" data-a="no" style="padding:6px 14px;border:1px solid #94a3b8;border-radius:4px;background:#fff;color:#0f172a;cursor:pointer">Keep it</button>
          <button type="button" data-a="yes" style="padding:6px 14px;border:0;border-radius:4px;background:#b91c1c;color:#fff;font-weight:bold;cursor:pointer">Delete voucher</button></div></div>`;
      const done = (yes) => { window.removeEventListener('keydown', onKey, true); back.remove(); resolve(yes); };
      // the dialog owns the keyboard: no shortcut reaches the screen behind (Esc = Keep it, through ext/nav.js, the one Esc handler)
      const onKey = (e) => {
        e.stopImmediatePropagation();
        if (e.key === 'Tab') { e.preventDefault(); const b = [...back.querySelectorAll('button')]; b[document.activeElement === b[0] ? 1 : 0].focus(); }
      };
      back.addEventListener('click', (e) => { const a = e.target.closest('[data-a]'); if (a) done(a.dataset.a === 'yes'); });
      window.addEventListener('keydown', onKey, true);
      document.body.appendChild(back); back.querySelector('[data-a="no"]').focus();
    });
  }

  /** What is on screen is read again, so nothing keeps showing the deleted voucher. */
  function refresh(deleted) {
    const editing = state().editingVoucher;
    for (const id of ['voucherDetailModal', 'ddModal']) { const m = $(id); if (m) m.classList.add('hidden'); }
    if (state().currentView === 'view-voucher' && editing && Number(editing.id) === Number(deleted.id) && typeof window.openVoucherScreen === 'function') {
      window.openVoucherScreen(deleted.voucher_type); // the deleted voucher leaves the form: a new, empty one of the same type
    } else if (state().currentView === 'view-voucher' && !editing && typeof window.voucherDateChanged === 'function') {
      window.voucherDateChanged(); // a new voucher on screen: show the number it will get now
    }
    if (state().currentView !== 'view-voucher' && typeof window.loadMasters === 'function') window.loadMasters();
    if (window.RRESync) window.RRESync.refresh();
    else if (state().currentView === 'view-daybook' && typeof window.loadDaybook === 'function') window.loadDaybook();
    window.dispatchEvent(new CustomEvent('rre:voucher-deleted', { detail: deleted }));
  }

  async function confirmDeleteVoucher(id) {
    if (busy || $('rreDeleteModal')) return false; // one deletion at a time (double click, key repeat)
    if (!canDelete()) { alert('Your account does not have permission to delete vouchers.'); return false; }
    busy = true;
    try {
      const res = await fetch(`${api()}/vouchers/${Number(id)}`, { cache: 'no-store' });
      const j = await res.json();
      if (!j.success) { alert(`Not deleted: ${j.error}`); return false; }
      const v = j.data;
      if (!(await ask(v))) return false;
      const out = await (await fetch(`${api()}/vouchers/${v.id}?voucher_no=${encodeURIComponent(v.voucher_no)}`, { method: 'DELETE' })).json();
      if (!out.success) { alert(`Not deleted: ${out.error}`); return false; }
      refresh(v);
      alert(`${v.voucher_type} voucher ${v.voucher_no} dated ${day(v.date)} was deleted.`);
      return true;
    } catch (err) { alert(`Not deleted: ${err.message}`); return false; } finally { busy = false; }
  }

  // ---------------------------------------------------------------- a new voucher screen: choose which saved voucher of this type to delete
  const screenType = () => (state().editingVoucher ? state().editingVoucher.voucher_type : ($('v-select-type') || {}).value || state().currentVoucherType || '');

  async function fillList(type) {
    const body = $('vd-list'); if (!body) return;
    try {
      const j = await (await fetch(`${api()}/vouchers?type=${encodeURIComponent(type)}&limit=200`, { cache: 'no-store' })).json();
      if (!j.success) throw new Error(j.error);
      body.innerHTML = j.data.map((v) => `<tr data-id="${Number(v.id)}" class="border-t border-slate-200 hover:bg-slate-50">
          <td class="p-2 font-mono whitespace-nowrap">${esc(day(v.date))}</td><td class="p-2 font-mono font-bold text-blue-700">${esc(v.voucher_no)}</td>
          <td class="p-2">${esc(v.party_name || '')}<div class="text-slate-500">${esc(v.narration || '')}</div></td><td class="p-2 text-right font-mono">${money(v.total_amount)}</td>
          <td class="p-2 text-right"><button type="button" data-del="${Number(v.id)}" class="px-2 py-1 rounded bg-red-600 hover:bg-red-700 text-white font-bold">Delete</button></td></tr>`).join('')
        || `<tr><td colspan="5" class="p-4 text-center text-slate-500">No saved ${esc(type)} vouchers.</td></tr>`;
    } catch (err) { body.innerHTML = `<tr><td colspan="5" class="p-4 text-center text-red-700">${esc(err.message)}</td></tr>`; }
  }

  function openList(type) {
    let m = $('voucherDeleteListModal');
    if (!m) {
      m = document.createElement('div'); m.id = 'voucherDeleteListModal'; m.className = 'modal-backdrop hidden'; // Esc closes it (ext/nav.js)
      document.body.appendChild(m);
      m.addEventListener('click', (e) => {
        if (e.target === m || e.target.closest('[data-close]')) { m.classList.add('hidden'); return; }
        const b = e.target.closest('[data-del]');
        if (b) confirmDeleteVoucher(Number(b.dataset.del)).then((done) => { if (done) fillList(m.dataset.type); });
      });
    }
    m.dataset.type = type;
    m.innerHTML = `<div class="bg-white rounded-xl shadow-2xl max-w-3xl w-full border border-slate-300 overflow-hidden text-xs" role="dialog" aria-modal="true">
      <div class="bg-[#1f3a52] text-white px-5 py-3 font-bold flex justify-between items-center"><span>Delete a ${esc(type)} voucher</span><button type="button" data-close class="text-slate-300 hover:text-white" aria-label="Close">✕</button></div>
      <div class="p-4 max-h-[70vh] overflow-y-auto"><table class="w-full"><thead class="bg-slate-100 text-left"><tr><th class="p-2">Date</th><th class="p-2">Voucher no.</th><th class="p-2">Party / narration</th><th class="p-2 text-right">Amount</th><th class="p-2"></th></tr></thead>
        <tbody id="vd-list"><tr><td colspan="5" class="p-4 text-center text-slate-500">Loading…</td></tr></tbody></table></div></div>`;
    m.classList.remove('hidden');
    fillList(type);
  }

  /** "Delete voucher" on the voucher screen: the one that is open, otherwise one chosen from the list. */
  function deleteFromScreen() {
    if (!canDelete()) { alert('Your account does not have permission to delete vouchers.'); return; }
    const e = state().editingVoucher;
    if (e) confirmDeleteVoucher(e.id);
    else if (screenType()) openList(screenType());
  }

  function addButton() {
    const save = $('btn-save-voucher'); if (!save || $('btn-delete-voucher')) return;
    const b = document.createElement('button'); b.type = 'button'; b.id = 'btn-delete-voucher';
    b.className = 'px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded font-bold';
    b.textContent = 'Delete voucher'; b.title = 'Delete a voucher (Alt+Delete)';
    b.addEventListener('click', deleteFromScreen);
    save.parentElement.insertBefore(b, save);
  }

  // ---------------------------------------------------------------- keys
  const shown = (el) => !!el && el.getClientRects().length > 0;
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Delete' || e.repeat || e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const view = state().currentView;
    if (e.altKey) {
      if (view === 'view-voucher' && !$('rreDeleteModal') && ![...document.querySelectorAll('.modal-backdrop:not(.hidden)')].some(shown)) { e.preventDefault(); deleteFromScreen(); }
      return;
    }
    if (view !== 'view-daybook' || [...document.querySelectorAll('.modal-backdrop:not(.hidden), [data-rre-modal]')].some(shown)) return;
    const a = document.activeElement;
    if (a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) return; // Delete in a search box edits the text
    const row = a && a.closest && a.closest('#daybook-tbody [data-drill^="voucher:"]');
    if (!row) return;
    e.preventDefault();
    confirmDeleteVoucher(Number(row.getAttribute('data-drill').split(':')[1]));
  });

  window.confirmDeleteVoucher = confirmDeleteVoucher;
  window.canDeleteVouchers = canDelete;
  window.addEventListener('load', addButton);
})();
