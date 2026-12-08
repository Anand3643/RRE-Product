/**
 * RRE Tally — previous / next voucher on the voucher screen.
 *   Up arrow  = previous voucher of the same type, Down arrow = next; the ‹ › buttons do the same.
 *   Only the saved voucher is shown (it is read from the books again), only inside the open company and voucher type.
 *   Unsaved changes are never dropped silently: Save / Discard / Cancel.
 *   Arrow keys keep working normally inside fields, drop-downs and text boxes: the voucher keys act only when no field is being edited.
 * The order and the position come from the server (GET /api/vouchers/navigation): date, then voucher number.
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const api = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api');
  let busy = false;     // one move at a time (key repeat, double clicks)
  let baseline = '';    // the form as it was last loaded or saved
  let info = null;      // { type, total, position, prev_id, next_id } of what is on screen

  const viewOpen = () => { const v = $('view-voucher'); return !!v && !v.classList.contains('hidden'); };
  const editing = () => (typeof appState !== 'undefined' && appState.editingVoucher) || null;
  const currentType = () => (editing() ? editing().voucher_type : ($('v-select-type') || {}).value || '');

  /** Everything typed on the voucher form, as one string (to tell whether anything was changed) */
  function formState() {
    const v = $('view-voucher'); if (!v) return '';
    return [...v.querySelectorAll('input, select, textarea')].filter((e) => !e.closest('#vn-controls')).map((e) => {
      const tr = e.closest('tr'), row = tr ? [...tr.parentNode.children].indexOf(tr) : '';
      return (e.id || e.className.split(' ')[0] || e.name || e.tagName) + row + '=' + (e.type === 'checkbox' || e.type === 'radio' ? e.checked : e.value);
    }).join('\u0001');
  }
  const dirty = () => baseline !== '' && formState() !== baseline;

  // ---------------------------------------------------------------- controls next to the title
  function buildControls() {
    const title = $('v-title'); if (!title || $('vn-controls')) return;
    const box = document.createElement('div'); box.id = 'vn-controls'; box.style.cssText = 'display:flex;align-items:center;gap:6px;margin-left:12px';
    const btn = 'white-space:nowrap;background:#162a3b;border:1px solid #64748b;color:#fff;border-radius:4px;padding:1px 9px;font:bold 12px Arial,sans-serif;cursor:pointer';
    box.innerHTML = `<button type="button" id="vn-prev" style="${btn}" title="Previous voucher (Up arrow)" aria-label="Previous voucher">&#8249; Prev</button>
      <span id="vn-pos" style="font:bold 11px Arial,sans-serif;color:#fcd34d;min-width:92px;text-align:center;white-space:nowrap" aria-live="polite"></span>
      <button type="button" id="vn-next" style="${btn}" title="Next voucher (Down arrow)" aria-label="Next voucher">Next &#8250;</button>`;
    title.insertAdjacentElement('afterend', box);
    $('vn-prev').addEventListener('click', () => move('prev'));
    $('vn-next').addEventListener('click', () => move('next'));
  }

  function paint(note) {
    buildControls();
    const pos = $('vn-pos'), p = $('vn-prev'), n = $('vn-next'); if (!pos) return;
    const none = !info;
    p.disabled = none || !info.prev_id; n.disabled = none || !info.next_id;
    for (const b of [p, n]) { b.style.opacity = b.disabled ? '.4' : '1'; b.style.cursor = b.disabled ? 'default' : 'pointer'; }
    pos.textContent = note || (none ? '' : info.position ? `Voucher ${info.position} of ${info.total}` : `New voucher · ${info.total} saved`);
  }

  async function refresh() {
    const type = currentType(); if (!type) { info = null; return paint(); }
    const id = editing() ? editing().id : '';
    try {
      const r = await fetch(`${api()}/vouchers/navigation?type=${encodeURIComponent(type)}&id=${id}`, { cache: 'no-store' });
      const j = await r.json(); info = j.success ? j.data : null;
    } catch (e) { info = null; }
    paint();
  }

  /** The form as it is now counts as "nothing changed" (after loading or saving) */
  async function rebaseline() {
    try { if (typeof voucherNumbering !== 'undefined' && voucherNumbering.pending) await voucherNumbering.pending; } catch (e) { /* the number is filled in anyway */ }
    await new Promise((r) => setTimeout(r, 350));
    baseline = formState();
    await refresh();
  }

  // ---------------------------------------------------------------- Save / Discard / Cancel
  function ask(title, message, labels) {
    const L = Object.assign({ save: 'Save', discard: 'Discard', cancel: 'Cancel' }, labels || {});
    return new Promise((resolve) => {
      const back = document.createElement('div'); back.setAttribute('data-rre-modal', '1');
      back.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:100001;display:flex;align-items:center;justify-content:center';
      back.innerHTML = `<div role="dialog" aria-modal="true" aria-labelledby="vn-q" style="background:#fff;color:#0f172a;border-radius:8px;padding:20px 22px;max-width:420px;box-shadow:0 20px 50px rgba(0,0,0,.4);font:13px Arial,sans-serif">
        <div id="vn-q" style="font-weight:bold;font-size:15px;margin-bottom:8px">${title || 'This voucher has unsaved changes'}</div>
        <div style="margin-bottom:16px;color:#475569">${message || 'Save them before opening the other voucher?'}</div>
        <div style="display:flex;gap:8px;justify-content:flex-end">
          <button type="button" data-a="cancel" style="padding:6px 14px;border:1px solid #94a3b8;border-radius:4px;background:#fff;cursor:pointer">${L.cancel}</button>
          <button type="button" data-a="discard" style="padding:6px 14px;border:1px solid #b91c1c;color:#b91c1c;border-radius:4px;background:#fff;cursor:pointer">${L.discard}</button>
          <button type="button" data-a="save" style="padding:6px 14px;border:0;border-radius:4px;background:#1f3a52;color:#fff;font-weight:bold;cursor:pointer">${L.save}</button></div></div>`;
      const done = (a) => { document.removeEventListener('keydown', onKey, true); back.remove(); resolve(a); };
      const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done('cancel'); } };
      back.addEventListener('click', (e) => { const a = e.target.closest('[data-a]'); if (a) done(a.dataset.a); });
      document.addEventListener('keydown', onKey, true);
      document.body.appendChild(back); back.querySelector('[data-a="save"]').focus();
    });
  }

  /** Saves the open voucher with the normal Save; true only when the books accepted it */
  async function saveCurrent() {
    const before = editing(); let posted = false; const on = () => { posted = true; };
    window.addEventListener('rre:voucher-saved', on);
    try { await saveVoucherNow(); } finally { window.removeEventListener('rre:voucher-saved', on); }
    return before ? editing() === null : posted; // an alteration clears "editing" when it is accepted; a new voucher announces itself
  }

  // ---------------------------------------------------------------- the move
  async function move(dir) {
    if (busy || !viewOpen() || !info) return;
    const target = dir === 'prev' ? info.prev_id : info.next_id;
    if (!target) { paint(dir === 'prev' ? 'This is the first voucher' : 'This is the last voucher'); setTimeout(() => paint(), 1600); return; }
    busy = true;
    try {
      if (dirty()) {
        const a = await ask();
        if (a === 'cancel') return;
        if (a === 'save' && !(await saveCurrent())) return; // not accepted: stay, the reason has been shown
      }
      const type = currentType();
      await openVoucherForAlter(target);
      if (!editing() || editing().id !== target || editing().voucher_type !== type) { await refresh(); return; } // could not be opened: nothing else changes
      if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); // so the next arrow press moves again
      await rebaseline();
    } finally { busy = false; }
  }

  // ---------------------------------------------------------------- keyboard
  const typing = (el) => !!el && (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) || el.isContentEditable || !!el.closest('[contenteditable="true"]'));
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    if (e.defaultPrevented || e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (!viewOpen() || busy || typing(e.target) || typing(document.activeElement)) return;
    if ([...document.querySelectorAll('[data-rre-modal], [role="dialog"], [id$="Modal"]')].some((d) => d.getClientRects().length && getComputedStyle(d).visibility !== 'hidden')) return; // a dialog is open: it owns the keys
    e.preventDefault();
    move(e.key === 'ArrowUp' ? 'prev' : 'next');
  });

  // ---------------------------------------------------------------- follow the voucher screen
  function wrap(name) {
    const original = window[name]; if (typeof original !== 'function' || original.__vn) return;
    const wrapped = function () {
      const out = original.apply(this, arguments);
      Promise.resolve(out).then(() => rebaseline()).catch(() => {});
      return out;
    };
    wrapped.__vn = true; window[name] = wrapped;
  }
  function start() { buildControls(); wrap('openVoucherScreen'); wrap('openVoucherForAlter'); paint(); }
  window.addEventListener('load', () => setTimeout(start, 0));
  window.addEventListener('rre:voucher-saved', () => { baseline = ''; });
  window.addEventListener('rre:voucher-deleted', () => { if (viewOpen()) refresh(); }); // "Voucher 2 of 5" counts again
  window.RREVoucherNav = { dirty, ask }; // the Print button asks the same question before printing a changed voucher
})();
