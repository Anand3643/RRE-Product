/**
 * Esc / Back - one level back per press, everywhere (the way Tally's Esc works).
 *
 * This is the ONE Esc handler of the application. Each press does exactly one of these, in this order:
 *   1. the top window that is open (a pop-up, a side panel, the inventory or portal workspace's own dialog / page) closes -
 *      only that one; a window that had replaced a menu window brings that menu back;
 *   2. otherwise the screen goes back to the screen it was opened from (a central trail of screens, kept by showView);
 *   3. at the Gateway (the start) nothing happens.
 * A form with something typed in it asks "You have unsaved changes. Do you want to discard them?" first; Cancel keeps it.
 * Holding Esc down does not run through several levels (key repeats are ignored). The browser's / mouse's Back button does the same
 * as Esc while there is somewhere to go back to inside the application.
 * Signing in, signing out and changing company start a new trail (the page is reloaded or the trail is reset at the login screen).
 */
(function () {
  'use strict';
  if (window.RRENav) return;

  const DISCARD = 'You have unsaved changes. Do you want to discard them?';
  // the screens that reload their figures when you come back to them (the same list live-sync uses)
  const LOADERS = {
    'view-dashboard': 'loadDashboard', 'view-daybook': 'loadDaybook', 'view-trial-balance': 'loadTrialBalance', 'view-balance-sheet': 'loadBalanceSheet',
    'view-profit-loss': 'loadProfitLoss', 'view-stock-summary': 'loadStockSummary', 'view-ratio-analysis': 'loadRatioAnalysis', 'view-gst': 'loadGSTReport',
    'view-outstandings': 'loadOutstandings', 'view-bank-recon': 'loadBankReconciliation', 'view-chart-accounts': 'loadChartOfAccountsTree', 'view-quotations': 'loadQuotations'
  };
  // screens that are forms: what is typed there counts as unsaved (a report's filters do not)
  const FORM_VIEWS = new Set(['view-voucher', 'view-quotation-editor', 'view-doc-import']);
  // never "unsaved": search boxes, chat / assistant boxes
  const NODIRTY = '#ai-copilot-drawer, #sp-panel, #vx-panel, #ql-overlay, #goToModal, #omniSearchModal, #rreUsModal, #rre-gs-drop, #rre-ac-drop, #form-ai-workspace-prompt, [data-rre-nodirty]';
  // windows that are searches, not menus: never brought back by Esc
  const NOREOPEN = '#goToModal, #omniSearchModal, #rreUsModal';

  const appView = () => { try { return (typeof appState !== 'undefined' && appState && appState.currentView) || null; } catch (e) { return null; } }; // eslint-disable-line no-undef
  const call = (name, ...a) => { const f = window[name]; if (typeof f === 'function') { try { return f(...a); } catch (e) { /* a screen that cannot load keeps what it shows */ } } return undefined; };

  // ------------------------------------------------------------------------------------------------ the windows (layers)
  function shown(el) {
    if (!el || !el.isConnected) return false;
    if (el.id === 'sp-app' || el.id === 'pt-app') return el.classList.contains('open');
    if (el.hidden || el.classList.contains('hidden')) return false;
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  }
  const navClosed = new WeakSet(), navReopened = new WeakSet();

  function closeBackdrop(el) {
    navClosed.add(el);
    if (el.id === 'ddModal' && window.RREDrill) window.RREDrill.back(); // the group window steps back through its own trail first
    else if (typeof window.closeModal === 'function' && el.id) window.closeModal(el.id);
    else el.classList.add('hidden');
    if (shown(el)) { navClosed.delete(el); return; }
    // it had replaced a menu window (Create -> Ledger ...): the menu comes back, one level up
    const pid = el.__rreParent; el.__rreParent = null;
    const p = pid && document.getElementById(pid);
    if (p && !shown(p) && !p.matches(NOREOPEN) && !p.querySelector('form')) reopen(p);
  }
  function reopen(m) { navReopened.add(m); m.classList.remove('hidden'); call('refreshIcons', m); }

  // [selector, how Esc closes it, 'own' = the window handles its own levels and unsaved check, 'block' = Esc does nothing]
  const LAYERS = [
    ['#acct-overlay', null, 'block'], // choosing the password is required: Esc does not skip it
    ['#sp-app', () => window.StockPilotInv && window.StockPilotInv.escape ? window.StockPilotInv.escape() : window.RREInventory && window.RREInventory.close(), 'own'],
    ['#pt-app', () => window.RREPortal && window.RREPortal.escape && window.RREPortal.escape(), 'own'],
    ['#rreDeleteModal', (el) => el.querySelector('[data-a="no"]').click()], // "Delete this voucher?": Esc keeps it
    ['#um-dlg', (el) => el.remove()],
    ['#um-root', (el) => (window.RREUsers ? window.RREUsers.close() : el.remove())],
    ['#ql-overlay', (el) => el.remove()],
    ['#sp-panel', (el) => (window.RRESupport ? window.RRESupport.close() : (el.hidden = true))],
    ['#vx-panel', () => window.RREVoice && window.RREVoice.escape(), 'own'],
    ['#ai-copilot-drawer', (el) => (typeof window.toggleAiCopilot === 'function' ? window.toggleAiCopilot(false) : el.classList.add('hidden'))],
    ['#rre-gs-drop', () => window.RRESearch && window.RRESearch.closeDrop()], // the results under the search bar: Esc closes them, the page stays
    ['#rre-ac-drop', () => window.RREInvGST && window.RREInvGST.closeDrop()], // GSTIN / state suggestions on an invoice
    ['#rre-exit', (el) => el.remove()], // "Exit?": Esc means No
    ['#pd-modal', () => window.RREPrintDesign && window.RREPrintDesign.close(), 'own'], // print customisation: Esc closes it (asks first when the design was changed)
    ['.modal-backdrop', closeBackdrop]
  ];
  const LAYER_SEL = LAYERS.map((l) => l[0]).join(', ');
  const defOf = (el) => LAYERS.find((l) => el.matches(l[0]));

  function zOf(el) {
    for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
      const z = parseInt(getComputedStyle(n).zIndex, 10);
      if (!Number.isNaN(z)) return z;
    }
    return 0;
  }
  /** the window on top: the highest on screen; of two at the same height, the one opened last */
  function topLayer() {
    let best = null, bz = -Infinity, bs = -1;
    document.querySelectorAll(LAYER_SEL).forEach((el) => {
      if (!shown(el)) return;
      const z = zOf(el), s = el.__rreSeq || 0;
      if (z > bz || (z === bz && s >= bs)) { best = el; bz = z; bs = s; }
    });
    return best;
  }
  function closeLayer(el) {
    const d = defOf(el); if (!d) return;
    const [, close, kind] = d;
    if (kind === 'block') return;
    if (kind !== 'own' && isDirty(el) && !window.confirm(DISCARD)) return;
    if (kind !== 'own') clean(el);
    close(el);
  }

  // when windows open and close: their order (which is on top) and which menu window a new window replaced
  let seq = 0, lastHidden = null;
  function onMutations(recs) {
    const on = [], off = [];
    const consider = (el) => {
      if (!el.matches || !el.matches(LAYER_SEL)) return;
      const s = shown(el);
      if (s && !el.__rreOn) { el.__rreOn = true; el.__rreSeq = ++seq; on.push(el); } else if (!s && el.__rreOn) { el.__rreOn = false; off.push(el); }
    };
    for (const r of recs) {
      if (r.type === 'attributes') consider(r.target);
      else r.addedNodes.forEach((n) => { if (n.nodeType !== 1) return; if (n.matches(LAYER_SEL)) consider(n); else if (n.parentElement === document.body) n.querySelectorAll(LAYER_SEL).forEach(consider); });
    }
    const now = Date.now();
    for (const el of off) { if (navClosed.has(el)) { navClosed.delete(el); continue; } if (el.matches('.modal-backdrop') && !el.matches(NOREOPEN)) lastHidden = { el, t: now }; }
    for (const el of on) {
      if (navReopened.has(el)) { navReopened.delete(el); continue; } // brought back by Esc: keeps its own parent
      if (el.matches('.modal-backdrop, #um-dlg')) clean(el);
      if (el.matches('.modal-backdrop')) {
        const lh = lastHidden;
        el.__rreParent = lh && lh.el !== el && now - lh.t < 400 && !shown(lh.el) && lh.el.id ? lh.el.id : null;
        if (el.__rreParent) lastHidden = null;
      }
    }
    if (on.length) ensureGuard();
  }
  const mo = new MutationObserver(onMutations);
  mo.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden'] });
  document.querySelectorAll(LAYER_SEL).forEach((el) => { if (shown(el)) { el.__rreOn = true; el.__rreSeq = ++seq; } });

  // ------------------------------------------------------------------------------------------------ unsaved changes
  // A field counts once the user has changed it (a real key press / pick, not the program filling it) and only while its value
  // differs from what it was when the form was opened - a form that was saved and cleared again is not "unsaved".
  const touched = new WeakMap(), gens = new WeakMap(), orig = new WeakMap();
  const CONTAINER = '.ov, #um-dlg, .modal-backdrop, #um-root, #sp-view, #pt-view, section[id^="view-"]';
  const isField = (el) => !!(el && el.matches && el.matches('input, textarea, select, [contenteditable="true"]') && !['button', 'submit', 'reset', 'hidden', 'search', 'image', 'file'].includes(el.type));
  const val = (el) => (el.type === 'checkbox' || el.type === 'radio' ? String(el.checked) : el.isContentEditable ? el.textContent : String(el.value));
  const containerOf = (el) => el.closest(CONTAINER);
  const trackable = (el, c) => !el.closest(NODIRTY) && (c.matches('.ov') || !!el.closest('form') || (c.matches('section') && FORM_VIEWS.has(c.id)));
  function clean(c) { if (!c) return; gens.set(c, (gens.get(c) || 0) + 1); touched.delete(c); }
  function isDirty(c) {
    const s = c && touched.get(c); if (!s) return false;
    const g = gens.get(c) || 0;
    for (const el of s) {
      if (!el.isConnected || !c.contains(el)) continue;
      const o = orig.get(el); if (!o || o.g !== g || o.c !== c) continue;
      if (o.v === null || val(el) !== o.v) return true;
    }
    return false;
  }
  document.addEventListener('focusin', (e) => {
    const el = e.target; if (!isField(el)) return;
    const c = containerOf(el); if (!c) return;
    const g = gens.get(c) || 0, o = orig.get(el);
    if (!o || o.g !== g || o.c !== c) orig.set(el, { c, g, v: val(el) });
  }, true);
  const onEdit = (e) => {
    if (!e.isTrusted) return;
    const el = e.target; if (!isField(el)) return;
    const c = containerOf(el); if (!c || !trackable(el, c)) return;
    const g = gens.get(c) || 0, o = orig.get(el);
    if (!o || o.g !== g || o.c !== c) orig.set(el, { c, g, v: null }); // changed without being focused first: we cannot tell, so it counts
    let s = touched.get(c); if (!s) touched.set(c, (s = new Set()));
    s.add(el);
  };
  document.addEventListener('input', onEdit, true);
  document.addEventListener('change', onEdit, true);

  // ------------------------------------------------------------------------------------------------ the trail of screens
  const stack = []; // [{ view, ctx, reopen }] - the screens behind the one shown
  let here = null, restoring = false;
  function ctxOf(v) {
    try {
      if (v === 'view-ledger-vouchers' && window.RRELedgerVouchers) return window.RRELedgerVouchers.current();
      if (v === 'view-report-center' && typeof quoteState !== 'undefined') return { report: quoteState.activeReport || null }; // eslint-disable-line no-undef
    } catch (e) { /* no context */ }
    return null;
  }
  const keyOf = (v, c) => `${v}|${c ? (c.id ? `${c.id}:${c.from || ''}:${c.to || ''}` : c.report || '') : ''}`;

  if (typeof window.showView === 'function') {
    const original = window.showView;
    window.showView = function (viewId) {
      const prev = appView();
      // the screen being left: what it showed (a ledger screen opened for another ledger has already switched, so take it from before)
      const prevCtx = prev === viewId ? (here && here.ctx) : ctxOf(prev);
      const pending = mo.takeRecords(); if (pending.length) onMutations(pending);
      const result = original.apply(this, arguments);
      const now = appView();
      if (now !== viewId || restoring) return result;
      const ctx = ctxOf(now);
      // a menu window closed to open this screen (Day Book's voucher -> a ledger): going back brings that window back too
      let reopenId = null; const lh = lastHidden;
      if (lh && Date.now() - lh.t < 400 && !shown(lh.el) && lh.el.id && !lh.el.querySelector('form')) { reopenId = lh.el.id; lastHidden = null; }
      if (!prev || prev === 'view-login' || now === 'view-login' || now === 'view-gateway') { stack.length = 0; here = { view: now, ctx }; clean(document.getElementById(now)); return result; }
      const k = keyOf(now, ctx);
      if (keyOf(prev, prevCtx) === k) { here = { view: now, ctx }; return result; } // the same screen again (refreshed): not a new level
      const i = stack.findIndex((s) => keyOf(s.view, s.ctx) === k);
      if (i >= 0) stack.length = i; // back to a screen already in the trail: never a loop
      else { stack.push({ view: prev, ctx: prevCtx, reopen: reopenId }); if (stack.length > 60) stack.shift(); }
      here = { view: now, ctx };
      clean(document.getElementById(now));
      ensureGuard();
      return result;
    };
  }

  function restore(entry) {
    const v = entry.view, c = entry.ctx || {};
    restoring = true;
    try {
      if (v === 'view-gateway') call('showGateway');
      else if (v === 'view-ai-workspace') { call('showGateway'); if (typeof aiState !== 'undefined' && !aiState.isWorkspaceActive) call('toggleAiWorkspaceView'); } // eslint-disable-line no-undef
      else if (v === 'view-ledger-vouchers' && c.id && typeof window.openLedgerStatement === 'function') window.openLedgerStatement(c.id, { from: c.from, to: c.to, back: c.back, backFn: c.backFn, backLabel: c.backLabel });
      else if (v === 'view-report-center' && typeof window.openReportCenter === 'function') window.openReportCenter(c.report || undefined);
      else { call('showView', v); if (LOADERS[v]) call(LOADERS[v]); } // filters and what was typed stay as they were; the figures are fresh
    } finally { restoring = false; }
    here = { view: appView(), ctx: entry.ctx };
    const m = entry.reopen && document.getElementById(entry.reopen);
    if (m && !shown(m)) reopen(m);
  }

  // ------------------------------------------------------------------------------------------------ one level back
  function workspaceOpen() { try { return typeof aiState !== 'undefined' && !!aiState.isWorkspaceActive; } catch (e) { return false; } } // eslint-disable-line no-undef
  // Esc at the Gateway: there is nothing further back, so it offers to leave. The desktop program closes; in a browser with sign-in it signs out; in a browser without sign-in it closes the tab (or says it is closed).
  function askExit() {
    const desktop = /Electron/i.test(navigator.userAgent);
    const signOut = !desktop && window.__RRE_AUTH_ENABLED === true;
    const from = document.activeElement;
    const el = document.createElement('div');
    el.id = 'rre-exit';
    el.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center';
    el.innerHTML = `<div role="alertdialog" aria-modal="true" aria-labelledby="rre-exit-q" class="bg-white rounded-xl shadow-2xl border border-slate-300 overflow-hidden text-center" style="min-width:300px">
        <div class="bg-[#1f3a52] text-white px-5 py-2 font-bold text-sm">${signOut ? 'Sign out' : 'Exit'}</div>
        <p id="rre-exit-q" class="px-6 py-4 text-sm font-semibold text-slate-800">${signOut ? 'Exit and sign out of RRE Entries?' : 'Exit RRE Entries?'}</p>
        <div class="flex justify-center gap-3 pb-4">
          <button type="button" data-a="yes" class="px-6 py-1.5 bg-[#1f3a52] text-white rounded font-bold text-xs"><u>Y</u>es</button>
          <button type="button" data-a="no" class="px-6 py-1.5 border border-slate-400 rounded font-bold text-xs text-slate-800"><u>N</u>o</button>
        </div></div>`;
    const yes = () => {
      el.remove();
      if (desktop) window.close();
      else if (signOut) { if (typeof window.handleLogout === 'function') window.handleLogout(); }
      else { // a browser may refuse to close a tab it did not open: then the page says so instead of staying as it was
        window.close();
        setTimeout(() => { document.body.innerHTML = '<div style="font-family:system-ui,sans-serif;text-align:center;padding:18vh 20px;color:#1e293b"><h2 style="margin:0 0 8px">RRE Entries is closed</h2><p style="margin:0 0 16px;color:#475569">You can close this tab. Nothing was lost.</p><button onclick="location.reload()" style="padding:8px 18px;border:0;border-radius:6px;background:#1f3a52;color:#fff;font-weight:700;cursor:pointer">Open RRE Entries again</button></div>'; }, 250);
      }
    };
    const no = () => { el.remove(); if (from && from.isConnected && from.focus) from.focus(); };
    el.querySelector('[data-a="yes"]').onclick = yes;
    el.querySelector('[data-a="no"]').onclick = no;
    el.addEventListener('keydown', (e) => { // the keys belong to the question while it is open
      e.stopPropagation();
      const k = e.key.toLowerCase();
      if (k === 'y') { e.preventDefault(); yes(); } else if (k === 'n') { e.preventDefault(); no(); }
      else if (['arrowleft', 'arrowright', 'tab'].includes(k)) { e.preventDefault(); el.querySelector(document.activeElement && document.activeElement.dataset.a === 'no' ? '[data-a="yes"]' : '[data-a="no"]').focus(); }
    });
    document.body.appendChild(el);
    el.querySelector('[data-a="no"]').focus(); // Enter pressed by habit keeps the program open
    return true;
  }
  function back() {
    if (document.getElementById('acct-overlay')) return 'blocked';
    const top = topLayer();
    if (top) { closeLayer(top); return 'window'; }
    if (workspaceOpen()) { call('toggleAiWorkspaceView'); return 'workspace'; }
    const cur = appView();
    if (!cur || cur === 'view-login') return 'start';
    if (cur === 'view-gateway') return askExit() ? 'exit-question' : 'start';
    const sec = document.getElementById(cur);
    if (sec && isDirty(sec) && !window.confirm(DISCARD)) return 'kept';
    if (sec) clean(sec);
    if (stack.length) { restore(stack.pop()); return 'back'; }
    call('showGateway'); // a screen opened with no trail behind it (the first screen after signing in): its parent is the Gateway
    return 'back';
  }
  function closeTop() { const t = topLayer(); if (!t) return false; closeLayer(t); return true; }

  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' && e.key !== 'Esc') return;
    if (e.isComposing) return; // the typing method (IME) uses Esc itself
    if (window.qtMoreOpen && window.qtMoreOpen()) { e.preventDefault(); e.stopImmediatePropagation(); window.qtCloseMore(true); return; } // the More Actions menu closes first
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.repeat) return; // holding the key down is still one level
    back();
  }, true);

  // ------------------------------------------------------------------------------------------------ Alt+S: save everywhere
  const NOSAVE_SEL = '#form-ai-workspace-prompt, #ins-form, #sp-form, [role="search"], [data-rre-nosave]';
  const SAVE_LABEL_RE = /^(save|accept|create|update|confirm|send|apply|post|import|submit)\b/i;
  const SKIP_MODAL_SAVE = new Set(['goToModal', 'omniSearchModal', 'rreUsModal', 'ddModal', 'voucherDetailModal', 'masterCreateModal', 'masterAlterModal', 'accessDeniedModal']);

  function isVisible(el) {
    if (!el || !el.isConnected || el.hidden) return false;
    if (el.closest('.hidden, [hidden]')) return false;
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  }
  function submitButtonsOf(root) {
    return [...root.querySelectorAll('button[type="submit"], button:not([type])')]
      .filter((b) => !b.disabled && isVisible(b) && b.type !== 'button' && b.type !== 'reset');
  }
  // The button Alt+S presses: the plain Save of the form. Where a form also has a button that commits more (Save & Mark Sent, Publish ...),
  // that one is never chosen: Alt+S must not send or publish anything the person did not ask for.
  const COMMITS_RE = /\b(send|sent|publish|mark|post|accept)\b/i;
  function pickSubmitButton(buttons) {
    const label = (b) => (b.textContent || '').replace(/\s+/g, ' ').trim();
    return buttons.find((b) => /^save\b/i.test(label(b)) && !COMMITS_RE.test(label(b)))
      || buttons.find((b) => SAVE_LABEL_RE.test(label(b)) && !COMMITS_RE.test(label(b)) && !b.dataset.status)
      || buttons.find((b) => SAVE_LABEL_RE.test(label(b)))
      || buttons[0] || null;
  }
  function triggerFormSave(form) {
    if (!form || form.matches(NOSAVE_SEL)) return false;
    if (form.id === 'qe-form' && typeof window.handleSaveQuotation === 'function') { // a quotation: saved as a draft (a new one) or with the status it has; never marked sent
      if (form.reportValidity && !form.reportValidity()) return true;
      window.handleSaveQuotation({ preventDefault() {} }, form.dataset.status || 'Draft');
      return true;
    }
    const btn = pickSubmitButton(submitButtonsOf(form));
    if (form.requestSubmit) {
      try { form.requestSubmit(btn || undefined); return true; } catch (e) { /* fallback below */ }
    }
    if (!form.reportValidity || form.reportValidity()) {
      form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    }
    return true;
  }
  function triggerButtonSave(root) {
    const btns = [...root.querySelectorAll('button:not(:disabled)')].filter((b) => isVisible(b));
    const btn = btns.find((b) => b.matches('.btn.primary, .aic-btn-success, [data-save]'))
      || btns.find((b) => SAVE_LABEL_RE.test((b.textContent || '').trim()));
    if (!btn) return false;
    btn.click();
    return true;
  }
  function saveActive() {
    const top = topLayer();
    if (top) {
      if (top.id === 'sp-app' || top.id === 'pt-app') {
        const ov = top.querySelector('.ov');
        const scope = ov || top;
        const form = [...scope.querySelectorAll('form')].find((f) => isVisible(f) && !f.matches(NOSAVE_SEL));
        if (form) return triggerFormSave(form);
        return ov ? triggerButtonSave(ov) : false;
      }
      if (top.id === 'um-dlg') return triggerFormSave(top.querySelector('form'));
      if (top.id === 'um-root') {
        const apply = document.getElementById('um-mig-apply');
        if (apply && !apply.disabled && isVisible(apply)) { apply.click(); return true; }
        return false;
      }
      if (top.id === 'sp-panel') {
        const form = top.querySelector('#sp-tform, #sp-fform') || [...top.querySelectorAll('form')].find((f) => isVisible(f) && !f.matches(NOSAVE_SEL));
        return form ? triggerFormSave(form) : false;
      }
      if (top.id === 'vx-panel') {
        const sv = top.querySelector('.vx-save:not(:disabled)');
        if (sv && isVisible(sv)) { sv.click(); return true; }
        return false;
      }
      if (top.id === 'ai-copilot-drawer') {
        const sv = [...top.querySelectorAll('.aic-btn-success:not(:disabled)')].reverse().find(isVisible);
        if (sv) { sv.click(); return true; }
        return false;
      }
      if (SKIP_MODAL_SAVE.has(top.id)) return false;
      if (top.id === 'aiDocParserModal') {
        const sv = [...top.querySelectorAll('button:not(:disabled)')].find((b) => isVisible(b) && /save to books/i.test(b.textContent || ''));
        if (sv) { sv.click(); return true; }
      }
      const form = [...top.querySelectorAll('form')].find((f) => isVisible(f) && !f.matches(NOSAVE_SEL));
      return form ? triggerFormSave(form) : triggerButtonSave(top);
    }
    const cur = appView();
    if (!cur || cur === 'view-gateway') return false;
    if (cur === 'view-voucher') return triggerFormSave(document.getElementById('form-voucher'));
    if (cur === 'view-quotation-editor') return triggerFormSave(document.getElementById('qe-form'));
    if (cur === 'view-doc-import') {
      const imp = document.getElementById('di-import');
      if (imp && !imp.disabled && isVisible(imp)) { imp.click(); return true; }
      return false;
    }
    const sec = document.getElementById(cur);
    if (!sec) return false;
    const focusedForm = document.activeElement && document.activeElement.closest ? document.activeElement.closest('form') : null;
    const form = (focusedForm && sec.contains(focusedForm) && !focusedForm.matches(NOSAVE_SEL) && focusedForm)
      || [...sec.querySelectorAll('form')].find((f) => isVisible(f) && !f.matches(NOSAVE_SEL));
    if (form) return triggerFormSave(form);
    const saveBtn = sec.querySelector('[data-save]:not(:disabled)');
    if (saveBtn && isVisible(saveBtn)) { saveBtn.click(); return true; }
    return false;
  }

  window.addEventListener('keydown', (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key !== 's' && e.key !== 'S') return;
    if (e.isComposing || e.repeat) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    // a save is already on its way (this key pressed twice, or the Save button just clicked): wait for the server's answer, never save twice
    try { if (window.RRESync && window.RRESync.status().pending > 0) return; } catch (err) { /* no live status: the forms guard themselves */ }
    if (Date.now() - lastAltS < 700) return;
    lastAltS = Date.now();
    saveActive();
  }, true);
  let lastAltS = 0;

  // The Save buttons say so: "Save (Alt + S)". Drawn by CSS (button[data-alts]::after), so the button's own text - and anything that reads
  // it - stays exactly as it was.
  function markSaveButtons() {
    document.querySelectorAll('form').forEach((form) => {
      if (form.matches(NOSAVE_SEL) || form.closest(NOSAVE_SEL)) return;
      const all = [...form.querySelectorAll('button[type="submit"], button:not([type])')].filter((b) => b.type !== 'button' && b.type !== 'reset');
      const btn = pickSubmitButton(all);
      if (btn && !btn.hasAttribute('data-alts') && SAVE_LABEL_RE.test((btn.textContent || '').trim())) {
        btn.setAttribute('data-alts', '');
        if (!/alt\s*\+\s*s/i.test(btn.title || '')) btn.title = (btn.title ? btn.title + ' - ' : '') + 'Save (Alt + S)';
      }
    });
  }
  let markTimer = 0;
  const markSoon = () => { if (!markTimer) markTimer = setTimeout(() => { markTimer = 0; try { markSaveButtons(); } catch (e) { /* decoration only */ } }, 150); };
  new MutationObserver(markSoon).observe(document.documentElement, { subtree: true, childList: true });
  markSoon();

  // ------------------------------------------------------------------------------------------------ the browser's Back button
  // While there is somewhere to go back to inside the application, one history entry stands for "back one level".
  let guard = false;
  const needsGuard = () => stack.length > 0 || !!topLayer() || workspaceOpen();
  function ensureGuard() { if (guard || !needsGuard()) return; try { history.pushState({ rreNav: true }, '', location.href); guard = true; } catch (e) { /* no history (embedded) */ } }
  window.addEventListener('popstate', () => {
    const had = guard; guard = false;
    if (had && needsGuard()) back();
    setTimeout(ensureGuard, 0);
  });

  window.RRENav = {
    back, closeTop, save: saveActive, isDirty, clean, topLayer,
    depth: () => stack.length,
    trail: () => stack.map((s) => s.view).concat(here ? [here.view] : [])
  };
})();
