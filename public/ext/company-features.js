/**
 * RRE Tally — Company Features: the options of TallyPrime's "Company Features" screen, in RRE Tally's look.
 * Shown after a company is created, from Company > Features, and by F11 when no other screen has features of its own.
 * Stored in the company's own settings ("fk:company", features part). Turning a feature off only hides it: nothing is deleted
 * and no amount is calculated differently. Options RRE Tally does not have are listed, marked, and cannot be switched on.
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const api = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api'); // eslint-disable-line no-undef
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // yes(key, label): a switch that works. fixed(label): always on. none(label): not in RRE Tally. go(label): opens a screen.
  const yes = (key, label, def, extra) => ({ key, label, def, ...(extra || {}) });
  const fixed = (label, extra) => ({ label, fixed: true, ...(extra || {}) });
  const none = (label, extra) => ({ label, none: true, ...(extra || {}) });
  const COLUMNS = [
    [
      ['Accounting', [fixed('Maintain Accounts'), yes('billwise', 'Enable Bill-wise entry', true, { sub: 1 }), yes('costcentre', 'Enable Cost Centres', true, { sub: 1 }), none('Enable Interest Calculation', { sub: 1, more: 1 })]],
      ['Inventory', [yes('inventory', 'Maintain Inventory', true), fixed('Integrate Accounts with Inventory', { sub: 1, needs: 'inventory' }), none('Enable multiple Price Levels', { sub: 1, more: 1 }),
        yes('batches', 'Enable Batches', true, { sub: 1, needs: 'inventory' }), yes('expiry', 'Maintain Expiry Date for Batches', true, { sub: 2, needs: 'batches' }),
        none('Enable Job Order Processing', { sub: 1, more: 1 }), none('Enable Cost Tracking', { sub: 1, more: 1 }), none('Enable Job Costing', { sub: 1, more: 1 }),
        yes('discount', 'Use Discount column in invoices', true, { sub: 1 }), none('Use separate Actual and Billed Quantity columns in invoices', { sub: 1, more: 1 })]]
    ],
    [
      ['Taxation', [yes('gstpanel', 'Enable Goods and Services Tax (GST)', true), { label: 'Set/Alter Company GST Rate and Other Details', go: 'gst', sub: 1 },
        none('Enable Tax Deducted at Source (TDS)'), none('Enable Tax Collected at Source (TCS)'), none('Enable Value Added Tax (VAT)', { more: 1 }), none('Enable Excise', { more: 1 }), none('Enable Service Tax', { more: 1 })]],
      ['Online Access', [none('Enable Browser Access for Reports', { more: 1 }), none('Enable Tally.NET Services for Remote Access & Synchronisation', { more: 1 })]],
      ['Payroll', [none('Maintain Payroll'), none('Enable Payroll Statutory', { sub: 1 })]],
      ['Others', [none('Enable Payment Request to share payment link/QR code', { more: 1 }), none('Enable multiple addresses', { more: 1 }),
        yes('mark_modified', 'Mark modified vouchers', false), yes('narration', 'Narration in vouchers', true)]]
    ]
  ];
  const TOP = [yes('show_more', 'Show more features', true), yes('show_all', 'Show all features', true)];
  const ITEMS = TOP.concat(...COLUMNS.map((c) => [].concat(...c.map((s) => s[1]))));
  const SWITCHES = ITEMS.filter((i) => i.key);

  // ------------------------------------------------------------------------ the values, and what "No" hides
  let values = {};
  const value = (key) => (typeof values[key] === 'boolean' ? values[key] : (SWITCHES.find((s) => s.key === key) || {}).def !== false);
  const on = (key) => { const s = SWITCHES.find((x) => x.key === key); return value(key) && (!s || !s.needs || on(s.needs)); };
  const HIDE = {
    billwise: ['#bill-alloc-section', '#pa-bills'],
    costcentre: ['#section-accounting-voucher thead th:nth-child(3)', '#voucher-entries-tbody td:nth-child(3)'],
    gstpanel: ['#inv-gst-panel', '[data-goto-need="gst"]', 'button[onclick="openReport(\'gst\')"]', 'div[onclick="openReport(\'gst\')"]'],
    inventory: ['#btn-mode-invoice', '[onclick*="openReport(\'stock-summary\')"]', 'button[onclick="openStockJournalModal()"]', '[data-goto-need="inventory"]', 'button.inv', '#au-inv-sub'],
    batches: ['#tk-card', '[data-goto-need="batches"]'],
    expiry: ['label:has(> #tk-expiry)', '.tk-b-exp', '#tk-fefo'],
    discount: ['#section-item-invoice thead th:nth-child(5)', '#invoice-items-tbody td:nth-child(5)'],
    narration: ['#v-narration-block'],
    mark_modified: ['.db-altered']
  };
  function apply() {
    let st = $('co-features-style');
    if (!st) { st = document.createElement('style'); st.id = 'co-features-style'; document.head.appendChild(st); }
    const css = [];
    for (const [key, sels] of Object.entries(HIDE)) if (!on(key)) for (const s of sels) css.push(`${s}{display:none!important}`);
    if (st.textContent !== css.join('\n')) st.textContent = css.join('\n');
    // with no inventory a new Sales / Purchase voucher is entered as ledger lines (an existing item invoice is left as it is)
    if (!on('inventory') && typeof appState !== 'undefined' && appState.voucherMode === 'invoice' && !appState.editingVoucher // eslint-disable-line no-undef
      && appState.currentView === 'view-voucher' && typeof window.setVoucherMode === 'function') window.setVoucherMode('manual'); // eslint-disable-line no-undef
  }
  async function stored() {
    const j = await (await fetch(`${api()}/settings`)).json();
    if (!j.success) throw new Error(j.error || 'The settings could not be read.');
    try { return JSON.parse((j.data || {})['fk:company'] || '{}'); } catch (e) { return {}; }
  }
  async function load() {
    try { values = (await stored()).f || {}; apply(); } catch (e) { /* not signed in yet: everything shown */ }
  }

  // ------------------------------------------------------------------------ the screen
  let draft = {}, target = null, seq = 0, done = null; // target: a company just created (not the open one)
  const sw = (i) => {
    if (i.go) return `<button type="button" class="cf-go px-3 py-0.5 rounded border border-slate-300 font-bold text-blue-700 hover:bg-blue-50" data-go="${i.go}">Open</button>`;
    if (i.none) return '<span class="cf-none text-[10px] text-slate-400 whitespace-nowrap">No · not in RRE Tally</span>';
    if (i.fixed) return '<span class="font-bold font-mono text-slate-500">Yes</span>';
    const v = draft[i.key];
    return `<button type="button" class="cf-sw w-12 py-0.5 rounded font-bold font-mono ${v ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'}" data-key="${i.key}" aria-pressed="${v}">${v ? 'Yes' : 'No'}</button>`;
  };
  const visibleItem = (i) => (draft.show_more || !i.more) && (draft.show_all || !i.none);
  const row = (i) => `<div class="cf-row flex items-center justify-between gap-3 py-0.5" style="padding-left:${(i.sub || 0) * 14}px"><span class="${i.none ? 'text-slate-400' : 'text-slate-800'}">${esc(i.label)}</span>${sw(i)}</div>`;
  function paint() {
    const keep = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.key : null;
    $('cf-body').innerHTML = `
      <div class="border-b border-slate-200 pb-2" style="max-width:320px">${TOP.map(row).join('')}</div>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-2">${COLUMNS.map((col) => `<div class="space-y-2">${col.map(([h, items]) => {
    const shown = items.filter(visibleItem);
    return shown.length ? `<div><div class="font-bold text-[#1f3a52] uppercase tracking-wide text-[10px] mb-1">${esc(h)}</div>${shown.map(row).join('')}</div>` : '';
  }).join('')}</div>`).join('')}</div>`;
    const again = keep && $('cf-body').querySelector(`[data-key="${keep}"]`);
    if (again) again.focus();
  }
  function modal() {
    let m = $('companyFeaturesModal');
    if (m) return m;
    m = document.createElement('div');
    m.id = 'companyFeaturesModal'; m.className = 'modal-backdrop hidden';
    m.innerHTML = `
      <div class="bg-white rounded-xl shadow-2xl w-full border border-slate-300 overflow-hidden text-xs" style="max-width:880px;max-height:90vh;display:flex;flex-direction:column">
        <div class="bg-[#1f3a52] text-white px-5 py-3 font-bold flex justify-between items-center"><span id="cf-title">Company Features</span><button type="button" id="cf-x" class="text-slate-300 hover:text-white" aria-label="Close">✕</button></div>
        <div class="px-5 pt-3"><div id="cf-done" class="hidden text-center pb-2 border-b border-slate-200"><div class="font-bold text-sm text-slate-900">Company created successfully.</div><div class="italic text-slate-500">(Enable the features as per your business needs.)</div></div>
          <div class="pt-2 font-bold text-slate-900">Company: <span id="cf-company"></span></div></div>
        <div id="cf-body" class="px-5 py-3 space-y-3 overflow-y-auto"></div>
        <div id="cf-msg" class="px-5 text-red-700 font-semibold" role="alert"></div>
        <div class="bg-slate-50 px-5 py-3 border-t border-slate-200 flex justify-between items-center gap-3"><span class="text-slate-500 text-[11px]">Turning a feature off hides it. Nothing is deleted. · Ctrl+A accept · Esc close</span>
          <span class="flex gap-2"><button type="button" id="cf-default" class="px-3 py-1.5 border border-slate-300 rounded font-semibold text-slate-700">Restore defaults</button><button type="button" id="cf-cancel" class="px-3 py-1.5 border border-slate-300 rounded font-semibold text-slate-700">Cancel (Esc)</button><button type="button" id="cf-save" class="px-4 py-1.5 bg-[#1f3a52] hover:bg-[#162a3b] text-white rounded font-bold">Accept (Ctrl+A)</button></span></div>
      </div>`;
    document.body.appendChild(m);
    m.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (e.target === m || (b && (b.id === 'cf-x' || b.id === 'cf-cancel'))) return close();
      if (!b) return undefined;
      if (b.id === 'cf-save') return save();
      if (b.id === 'cf-default') { for (const s of SWITCHES) draft[s.key] = s.def !== false; $('cf-msg').textContent = ''; return paint(); }
      if (b.classList.contains('cf-sw')) { draft[b.dataset.key] = !draft[b.dataset.key]; b.focus(); return paint(); }
      if (b.dataset.go === 'gst') {
        if (target) { $('cf-msg').textContent = 'Open the new company first ("Switch to this company"), then alter its GST details with F3.'; return undefined; }
        close(); window.openAlterCompany(); // eslint-disable-line no-undef
      }
      return undefined;
    });
    m.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A' || e.key === 'Enter')) { e.preventDefault(); e.stopPropagation(); save(); }
      else if (/^[yn]$/i.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey && document.activeElement && document.activeElement.dataset.key) {
        e.preventDefault(); e.stopPropagation(); draft[document.activeElement.dataset.key] = e.key.toLowerCase() === 'y'; paint();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const all = [...m.querySelectorAll('.cf-sw, .cf-go')]; const i = all.indexOf(document.activeElement);
        e.preventDefault(); e.stopPropagation();
        const next = all[i < 0 ? 0 : Math.max(0, Math.min(all.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]; if (next) next.focus();
      }
    });
    return m;
  }
  const isOpen = () => !!$('companyFeaturesModal') && !$('companyFeaturesModal').classList.contains('hidden');
  function close() { seq++; const m = $('companyFeaturesModal'); if (m) m.classList.add('hidden'); }

  /** open() for the company that is open now; open({ number, name }) for one just created; open({ created: true }) after the first-start screen. */
  async function open(opts) {
    const o = opts || {}; const my = ++seq;
    const m = modal();
    let saved = {};
    target = o.number ? { number: o.number, name: o.name } : null;
    done = o.done || (o.created ? () => window.showGateway() : null); // eslint-disable-line no-undef
    if (!target) try { saved = (await stored()).f || {}; } catch (e) { window.alert(e.message); return; }
    if (my !== seq) return;
    draft = {};
    for (const s of SWITCHES) draft[s.key] = typeof saved[s.key] === 'boolean' ? saved[s.key] : s.def !== false;
    $('cf-done').classList.toggle('hidden', !(o.number || o.created));
    $('cf-company').textContent = target ? target.name : (typeof appState !== 'undefined' && appState.company && appState.company.name) || ''; // eslint-disable-line no-undef
    $('cf-msg').textContent = '';
    paint();
    m.classList.remove('hidden');
    const first = m.querySelector('.cf-sw[data-key="billwise"]'); if (first) first.focus();
  }
  async function save() {
    const post = (url, body) => fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
    try {
      let j;
      if (target) j = await post(`${api()}/companies/${encodeURIComponent(target.number)}/features`, { features: draft });
      else {
        const cur = await stored(); // keep whatever else the company's F11 / F12 hold
        j = await post(`${api()}/settings`, { 'fk:company': JSON.stringify({ f: { ...(cur.f || {}), ...draft }, c: cur.c || {} }) });
      }
      if (!j.success) throw new Error(j.error || 'Not saved');
    } catch (e) { $('cf-msg').textContent = `Not saved: ${e.message}`; return; }
    close();
    if (!target) { await load(); if (window.RREFeatures) window.RREFeatures.refresh(); }
    if (done) done(); // after creating a company: on to its Gateway
  }

  function init() {
    load().then(() => {
      let pending = false;
      try { pending = !!sessionStorage.getItem('rre-show-features'); sessionStorage.removeItem('rre-show-features'); } catch (e) { /* ignore */ }
      if (pending) open({ created: true });
    });
    let tries = 0;
    const wait = setInterval(() => { if (typeof appState !== 'undefined' && appState.currentUser) { clearInterval(wait); load(); } else if (++tries > 600) clearInterval(wait); }, 500); // eslint-disable-line no-undef
    setInterval(apply, 700);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  window.RRECompanyFeatures = { open, close, isOpen, on, load };
})();
