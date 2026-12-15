/**
 * RRE Tally — Alt + C on a voucher: alter the ledger that is selected, without leaving the voucher.
 *  - The ledger is the one in the focused list (or its search box, or the row being typed in), otherwise the last one used.
 *  - It opens the ordinary Ledger Alteration form over the voucher; the voucher underneath is not redrawn, so nothing typed is lost.
 *  - Save (Alt + S or Ctrl + S) or Cancel / Esc closes the form and the cursor goes back where it was.
 * Outside the voucher screen Alt + C keeps creating a new ledger (app.js).
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const PICKERS = '#v-party-ledger, #view-voucher .entry-ledger, #c-from, #c-to';
  const visible = (el) => !!el && el.isConnected && !el.closest('.hidden, [hidden]') && el.getClientRects().length > 0;
  const onVoucher = () => typeof appState !== 'undefined' && appState.currentView === 'view-voucher' && visible($('view-voucher'));
  const layerOpen = () => !!document.querySelector('.modal-backdrop:not(.hidden), #um-root, #sp-app.open, #pt-app.open, #sp-panel:not([hidden]), #vx-panel:not(.hidden)');

  /** the ledger list this element stands for: the list itself, its search box, or the list of the Dr / Cr row it is in */
  function pickerFor(el) {
    if (!el || !el.closest || !el.closest('#view-voucher')) return null;
    if (el.matches(PICKERS)) return el;
    if (el.matches('.rre-list-search') && el.nextElementSibling && el.nextElementSibling.matches(PICKERS)) return el.nextElementSibling;
    const tr = el.closest('#voucher-entries-tbody tr');
    return tr ? tr.querySelector('.entry-ledger') : null;
  }
  let last = null; // the list last used (the mouse may have moved on to the date or the narration since)
  document.addEventListener('focusin', (e) => { const s = pickerFor(e.target); if (s) last = s; });

  function target() {
    const here = pickerFor(document.activeElement);
    if (here) return here; // what is highlighted now, even when it is empty: another row's ledger is never opened instead
    if (visible(last)) return last;
    const party = $('v-party-ledger');
    return visible(party) ? party : null;
  }
  const ledgerById = (id) => (appState.ledgers || []).find((l) => l.id === id);

  function note(text) {
    let n = $('rre-qa-note');
    if (!n) {
      n = document.createElement('div'); n.id = 'rre-qa-note'; n.setAttribute('role', 'status');
      n.className = 'fixed bottom-6 left-1/2 -translate-x-1/2 bg-slate-900 text-white text-xs font-semibold rounded-lg shadow-2xl px-4 py-2';
      n.style.zIndex = '90';
      document.body.appendChild(n);
    }
    n.textContent = text; n.hidden = false;
    clearTimeout(n._t); n._t = setTimeout(() => { n.hidden = true; }, 3500);
  }

  let opening = false;
  async function alter() {
    if (opening || !onVoucher() || layerOpen()) return;
    const select = target();
    const ledger = select && ledgerById(Number(select.value));
    if (!ledger) { note('Select a ledger first, then press Alt + C.'); return; }
    opening = true;
    const from = document.activeElement;
    try {
      await window.openLedgerForAlter(ledger.id);
      if (!appState.editingLedger) return; // it could not be opened (the reason was shown)
      appState.quickAlter = { id: ledger.id, before: { ...ledger }, focus: from && from.closest && from.closest('#view-voucher') ? from : select };
      const name = $('m-ledger-name'); if (name) name.focus();
    } finally { opening = false; }
  }

  /** the form was closed (saved, cancelled or Esc): back to the field the person was on */
  function closed(q) { if (q.focus && q.focus.isConnected) q.focus.focus(); }

  /** saved and the lists reloaded: the voucher shows the ledger as it is now; everything else typed on it stays */
  function saved(q) {
    const now = ledgerById(q.id);
    if (!now) return;
    if (now.name !== q.before.name) { // a list that no longer offers the ledger (its group changed) keeps the old row: rename it
      document.querySelectorAll(PICKERS).forEach((s) => [...s.options].forEach((o) => { if (o.value === String(q.id)) o.textContent = now.name; }));
    }
    const party = $('v-party-ledger');
    if (party && Number(party.value) === q.id && window.RREInvGST) window.RREInvGST.ledgerAltered(q.before, now);
    note(`Ledger "${now.name}" saved.`);
  }

  window.addEventListener('keydown', (e) => {
    const letter = (code, key) => e.code === code || String(e.key).toLowerCase() === key;
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && letter('KeyC', 'c') && onVoucher()) {
      e.preventDefault(); e.stopImmediatePropagation(); // on a voucher Alt + C never opens the New Ledger form
      if (!e.repeat) alter();
      return;
    }
    // Ctrl + S while a ledger is being altered (Alt + S is handled with every other form)
    if (e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && letter('KeyS', 's') && typeof appState !== 'undefined' && appState.editingLedger && visible($('createLedgerModal'))) {
      e.preventDefault(); e.stopImmediatePropagation();
      const form = $('m-ledger-name').closest('form');
      if (!e.repeat) form.requestSubmit($('m-ledger-submit'));
    }
  }, true);

  window.RREQuickAlter = { alter, closed, saved };
})();
