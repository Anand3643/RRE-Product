/**
 * Payment voucher: bank / cash balance and bill-wise allocation.
 *  - Bank card: balance of the selected cash / bank ledger as at the voucher date, the payment amount and the balance after it
 *    (a warning, never a block, when the payment is more than the balance).
 *  - Outstanding bills of the supplier on the Dr line: invoice no., date, original amount, paid so far, balance due; filter by invoice no. / date;
 *    tick one or more bills and allocate (Against Ref); what is left over is recorded as On Account, Advance or a New Reference (an advance with a name).
 * It uses the existing bill_allocations (Agst Ref / Advance / On Account), the existing Outstandings report and the same server checks:
 * nothing new is stored, the allocations go with the voucher in its one transaction (POST / PUT /api/vouchers).
 * The voucher screen calls RREPayAssist.collect() when saving and RREPayAssist.preload() when a saved Payment is opened for alteration.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const api = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api');
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const money = (n) => (typeof formatCurrency === 'function' ? formatCurrency(n) : '₹' + Number(n || 0).toFixed(2));
  const esc = (s) => (typeof escapeHtml === 'function' ? escapeHtml(s) : String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])));
  const dmy = (iso) => (/^\d{4}-\d{2}-\d{2}/.test(iso || '') ? iso.slice(8, 10) + '-' + iso.slice(5, 7) + '-' + iso.slice(0, 4) : (iso || ''));

  const st = { gen: 0, bank: null, bankKey: '', bankSeq: 0, ledgerId: null, data: null, billSeq: 0, billErr: null, alloc: {}, auto: false,
    treat: 'On Account', treatRef: '', filter: { q: '', from: '', to: '' }, preloadV: null, hid: false };

  const grid = () => $('voucher-entries-tbody');
  const rowsOf = () => [...(grid() ? grid().querySelectorAll('tr') : [])];
  const num = (el) => parseFloat(el && el.value) || 0;
  const editingId = () => (appState.editingVoucher && appState.editingVoucher.id) || '';
  const active = () => typeof appState !== 'undefined' && appState.currentVoucherType === 'Payment' && appState.voucherMode === 'manual'
    && appState.currentView === 'view-voucher' && !appState.contraGrid;
  const ledgerAt = (row) => (row ? (appState.ledgers || []).find((l) => String(l.id) === String(row.querySelector('.entry-ledger').value)) : null);

  function creditorId() {
    for (const tr of rowsOf()) {
      if (tr.querySelector('.entry-type').value !== 'Dr') continue;
      const l = ledgerAt(tr);
      if (l && underGroup(l, 'Sundry Creditors')) return l.id;
    }
    return null;
  }
  const paidTo = (id) => r2(rowsOf().filter((tr) => tr.querySelector('.entry-type').value === 'Dr' && String(ledgerAt(tr) && ledgerAt(tr).id) === String(id)).reduce((s, tr) => s + num(tr.querySelector('.entry-dr')), 0));
  const moneyAmount = (row) => (row ? num(row.querySelector('.entry-cr')) : 0);
  const allocTotal = () => r2(Object.values(st.alloc).reduce((s, a) => s + a, 0));

  function build() {
    if ($('pay-assist') || !$('section-accounting-voucher')) return;
    const box = document.createElement('div');
    box.id = 'pay-assist'; box.className = 'hidden space-y-3';
    box.innerHTML = `
      <div id="pa-bank" class="border border-slate-200 rounded-lg bg-white p-3 text-xs hidden"></div>
      <div id="pa-bills" class="border border-slate-200 rounded-lg bg-white p-3 text-xs hidden"></div>`;
    $('section-accounting-voucher').parentNode.insertBefore(box, $('section-accounting-voucher')); // right above the Dr / Cr lines, so it is seen while entering
    box.addEventListener('input', onPanelInput);
    box.addEventListener('change', onPanelInput);
    box.addEventListener('click', onPanelClick);
  }

  // ---------------------------------------------------------------- bank / cash balance
  function renderBank() {
    const el = $('pa-bank'); if (!el) return;
    const row = typeof moneyRow === 'function' ? moneyRow() : null, l = ledgerAt(row);
    if (!l || !(isCashLedger(l) || isBankLedger(l))) { el.classList.add('hidden'); st.bank = null; st.bankKey = ''; return; }
    el.classList.remove('hidden');
    const date = ($('v-date') || {}).value || '';
    const key = [st.gen, l.id, date, editingId()].join('|');
    if (key !== st.bankKey) {
      st.bankKey = key; st.bank = null;
      const seq = ++st.bankSeq;
      fetch(`${api()}/vouchers/bank-balance?ledger_id=${l.id}&date=${encodeURIComponent(date)}&exclude_voucher_id=${editingId()}`).then((r) => r.json()).then((j) => {
        if (seq !== st.bankSeq) return;
        st.bank = j.success ? j.data : { error: j.error || 'Balance not available' }; paintBank();
      }).catch(() => { if (seq === st.bankSeq) { st.bank = { error: 'Balance not available' }; paintBank(); } });
    }
    paintBank();
  }
  function paintBank() {
    const el = $('pa-bank'); if (!el || el.classList.contains('hidden')) return;
    const l = ledgerAt(typeof moneyRow === 'function' ? moneyRow() : null); if (!l) return;
    const b = st.bank, kind = isCashLedger(l) ? 'Cash' : 'Bank';
    if (!b) { el.innerHTML = `<div class="font-bold text-slate-700">${kind} balance: ${esc(l.name)}</div><div class="text-slate-500 mt-1">Loading the balance…</div>`; return; }
    if (b.error) { el.innerHTML = `<div class="font-bold text-slate-700">${kind} balance: ${esc(l.name)}</div><div class="text-amber-700 mt-1">${esc(b.error)}</div>`; return; }
    const amt = moneyAmount(typeof moneyRow === 'function' ? moneyRow() : null);
    const after = r2(b.balance - amt), side = (n) => (n < 0 ? 'Cr' : 'Dr');
    const short = after < -0.004;
    el.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
        <span class="font-bold text-slate-800 uppercase tracking-wider">${kind} balance</span>
        <span class="text-slate-500">${esc(l.name)} · as on ${esc(dmy(b.as_of) || 'today')}</span>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-2 font-mono">
        <div class="bg-slate-50 rounded p-2"><div class="text-[11px] text-slate-500 font-sans">${kind} ledger balance</div><div id="pa-bal" class="text-base font-bold text-slate-800">${money(Math.abs(b.balance))} ${side(b.balance)}</div></div>
        <div class="bg-slate-50 rounded p-2"><div class="text-[11px] text-slate-500 font-sans">Payment amount</div><div id="pa-pay" class="text-base font-bold text-slate-800">${money(amt)}</div></div>
        <div class="${short ? 'bg-red-50' : 'bg-emerald-50'} rounded p-2"><div class="text-[11px] text-slate-500 font-sans">Balance after payment</div><div id="pa-after" class="text-base font-bold ${short ? 'text-red-700' : 'text-emerald-700'}">${money(Math.abs(after))} ${side(after)}</div></div>
      </div>
      ${short ? `<div id="pa-warn" class="mt-2 px-2 py-1.5 rounded bg-red-100 text-red-800 font-semibold">⚠ This payment is ${money(r2(amt - Math.max(b.balance, 0)))} more than the available ${kind.toLowerCase()} balance${b.balance < 0 ? ' (the account is already overdrawn)' : ''}. You can still save it.</div>` : ''}`;
  }

  // ---------------------------------------------------------------- outstanding bills
  function renderBills() {
    const el = $('pa-bills'); if (!el) return;
    const pid = creditorId();
    if (!pid) { el.classList.add('hidden'); st.ledgerId = null; st.data = null; st.alloc = {}; st.auto = false; return; }
    el.classList.remove('hidden');
    if (pid !== st.ledgerId) {
      st.ledgerId = pid; st.data = null; st.billErr = null; st.alloc = {}; st.auto = false; st.treat = 'On Account'; st.treatRef = ''; st.filter = { q: '', from: '', to: '' };
      loadBills(pid);
    }
    paintBills();
  }
  function loadBills(pid) {
    const seq = ++st.billSeq;
    fetch(`${api()}/vouchers/party-bills?ledger_id=${pid}&exclude_voucher_id=${editingId()}`).then((r) => r.json()).then((j) => {
      if (seq !== st.billSeq || pid !== st.ledgerId) return;
      if (!j.success) { st.billErr = j.error || 'Bills not available'; paintBills(); return; }
      st.data = j.data; st.billErr = null;
      const p = st.preloadV;
      if (p && String(p.id) === String(editingId())) { // a saved payment opened for alteration: what it settled is shown selected
        for (const b of p.bill_allocations || []) {
          if (Number(b.ledger_id) !== Number(pid)) continue;
          if (b.bill_type === 'Agst Ref') { const bill = st.data.bills.find((x) => String(x.bill_ref) === String(b.bill_ref)); if (bill) st.alloc[bill.bill_ref] = Math.min(Number(b.amount), bill.pending_amount); }
          else if (b.bill_type === 'Advance' || b.bill_type === 'On Account') { st.treat = b.bill_type === 'Advance' && b.bill_ref && !/^(PAY|PMT)/i.test(b.bill_ref) ? 'New Ref' : b.bill_type; st.treatRef = b.bill_type === 'Advance' ? (b.bill_ref || '') : ''; }
        }
        st.preloadV = null; st.auto = false;
      }
      paintBills();
    }).catch(() => { if (seq === st.billSeq) { st.billErr = 'Bills not available'; paintBills(); } });
  }
  function visibleBills() {
    if (!st.data) return [];
    const q = st.filter.q.trim().toLowerCase(), f = st.filter.from, t = st.filter.to;
    return st.data.bills.filter((b) => (!q || String(b.bill_ref).toLowerCase().includes(q)) && (!f || String(b.bill_date || '') >= f) && (!t || String(b.bill_date || '') <= t));
  }
  function paintBills() {
    const el = $('pa-bills'); if (!el || el.classList.contains('hidden')) return;
    const keep = document.activeElement && el.contains(document.activeElement) ? { id: document.activeElement.id, cls: document.activeElement.dataset && document.activeElement.dataset.ref, pos: document.activeElement.selectionStart } : null;
    const l = (appState.ledgers || []).find((x) => x.id === st.ledgerId);
    const head = `<div class="flex flex-wrap items-center justify-between gap-2 mb-2"><span class="font-bold text-slate-800 uppercase tracking-wider">Outstanding bills</span><span class="text-slate-500">${esc(l ? l.name : '')}</span></div>`;
    if (st.billErr) { el.innerHTML = head + `<div class="text-amber-700">${esc(st.billErr)}</div>`; return; }
    if (!st.data) { el.innerHTML = head + '<div class="text-slate-500">Loading the bills…</div>'; return; }
    const d = st.data, list = visibleBills(), D = paidTo(st.ledgerId), total = allocTotal(), left = r2(D - total), over = total > D + 0.004;
    const rows = list.map((b) => {
      const on = st.alloc[b.bill_ref] != null, a = st.alloc[b.bill_ref] || '';
      return `<tr class="${on ? 'bg-blue-50' : ''}">
        <td class="p-1.5 text-center"><input type="checkbox" class="pa-tick" data-ref="${esc(b.bill_ref)}" ${on ? 'checked' : ''} aria-label="Pay ${esc(b.bill_ref)}"></td>
        <td class="p-1.5 font-bold text-blue-700">${esc(b.bill_ref)}</td>
        <td class="p-1.5 font-mono">${esc(dmy(b.bill_date))}</td>
        <td class="p-1.5 text-right font-mono">${money(b.original_amount)}</td>
        <td class="p-1.5 text-right font-mono">${money(b.paid_amount)}</td>
        <td class="p-1.5 text-right font-mono font-bold">${money(b.pending_amount)}</td>
        <td class="p-1.5"><span class="px-1.5 py-0.5 rounded ${b.status === 'Partially Paid' ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-700'}">${b.status}</span></td>
        <td class="p-1.5 text-right"><input type="number" min="0" step="0.01" max="${b.pending_amount}" class="pa-amt w-28 border border-slate-300 rounded p-1 text-right font-mono" data-ref="${esc(b.bill_ref)}" value="${a}" ${on ? '' : 'disabled'} aria-label="Amount to pay against ${esc(b.bill_ref)}"></td>
        <td class="p-1.5 text-right font-mono text-slate-500">${on ? money(r2(b.pending_amount - a)) : ''}</td></tr>`;
    }).join('');
    el.innerHTML = head + `
      <div class="flex flex-wrap items-end gap-2 mb-2">
        <label class="text-[11px] text-slate-500">Invoice no.<br><input id="pa-fq" class="border border-slate-300 rounded p-1 w-32" value="${esc(st.filter.q)}" placeholder="search"></label>
        <label class="text-[11px] text-slate-500">Invoice date from<br><input id="pa-ff" type="date" class="border border-slate-300 rounded p-1" value="${esc(st.filter.from)}"></label>
        <label class="text-[11px] text-slate-500">to<br><input id="pa-ft" type="date" class="border border-slate-300 rounded p-1" value="${esc(st.filter.to)}"></label>
        <button type="button" id="pa-auto" class="px-2 py-1 border border-slate-300 rounded font-semibold text-slate-700 hover:bg-slate-50">Allocate oldest first</button>
        <button type="button" id="pa-clear" class="px-2 py-1 border border-slate-300 rounded font-semibold text-slate-700 hover:bg-slate-50">Clear</button>
      </div>
      ${list.length ? `<div class="border border-slate-200 rounded overflow-x-auto"><table class="w-full">
        <thead class="bg-slate-800 text-white"><tr><th class="p-1.5 w-8"></th><th class="p-1.5 text-left">Invoice No.</th><th class="p-1.5 text-left">Invoice Date</th><th class="p-1.5 text-right">Original</th><th class="p-1.5 text-right">Amount Paid</th><th class="p-1.5 text-right">Balance Due</th><th class="p-1.5 text-left">Status</th><th class="p-1.5 text-right">Pay Now (₹)</th><th class="p-1.5 text-right">Balance After</th></tr></thead>
        <tbody class="divide-y divide-slate-200">${rows}</tbody></table></div>`
        : `<div class="text-slate-500 py-2">${d.bills.length ? 'No outstanding bill matches the filter.' : 'This party has no outstanding bills.'}</div>`}
      <div class="flex flex-wrap justify-between gap-x-6 gap-y-1 mt-2 font-mono">
        <span>Total outstanding${list.length !== d.bills.length ? ' (shown)' : ''}: <b>${money(r2(list.reduce((s, b) => s + b.pending_amount, 0)))}</b></span>
        <span>Party total outstanding: <b>${money(d.party_total_outstanding)}</b></span>
        <span>Selected for payment: <b id="pa-sel">${money(total)}</b></span>
      </div>
      ${d.on_account < -0.004 ? `<div class="mt-1 text-slate-600">Advance already paid to this party (on account): <b>${money(-d.on_account)}</b></div>` : ''}
      ${over ? `<div class="mt-2 px-2 py-1.5 rounded bg-red-100 text-red-800 font-semibold">Allocated ${money(total)} is more than the payment of ${money(D)}. Reduce an allocation or raise the amount.</div>` : ''}
      ${!over && D > 0 && left > 0.004 ? `<div class="mt-2 flex flex-wrap items-center gap-2 bg-slate-50 rounded p-2">
        <span>Balance ${money(left)} not against a bill is recorded as:</span>
        <select id="pa-treat" class="border border-slate-300 rounded p-1 bg-white font-semibold">
          <option value="On Account" ${st.treat === 'On Account' ? 'selected' : ''}>On Account</option>
          <option value="Advance" ${st.treat === 'Advance' ? 'selected' : ''}>Advance</option>
          <option value="New Ref" ${st.treat === 'New Ref' ? 'selected' : ''}>New Reference</option></select>
        <input id="pa-treatref" class="border border-slate-300 rounded p-1 w-44 ${st.treat === 'On Account' ? 'hidden' : ''}" placeholder="Reference name" value="${esc(st.treatRef)}">
      </div>` : ''}`;
    if (keep && keep.id) { const n = $(keep.id); if (n) { n.focus(); try { if (keep.pos != null) n.setSelectionRange(keep.pos, keep.pos); } catch (e) { /* number inputs have no selection */ } } }
    else if (keep && keep.cls) { const n = el.querySelector(`.pa-amt[data-ref="${CSS.escape(keep.cls)}"]`); if (n) n.focus(); }
  }

  // ---------------------------------------------------------------- allocating
  function setPaymentAmount(total) { // the amount follows the bills ticked while it was empty / automatic
    const pid = st.ledgerId, trs = rowsOf();
    const drRows = trs.filter((tr) => tr.querySelector('.entry-type').value === 'Dr' && String(ledgerAt(tr) && ledgerAt(tr).id) === String(pid));
    const money = typeof moneyRow === 'function' ? moneyRow() : null;
    if (!drRows.length || !money) return;
    const others = r2(trs.filter((tr) => tr.querySelector('.entry-type').value === 'Dr' && !drRows.includes(tr)).reduce((s, tr) => s + num(tr.querySelector('.entry-dr')), 0));
    drRows.forEach((tr, i) => { tr.querySelector('.entry-dr').value = i === 0 ? total : 0; });
    money.querySelector('.entry-cr').value = r2(total + others);
    if (typeof recalculateAccountingTotals === 'function') recalculateAccountingTotals();
  }
  function afterAllocChange() {
    const total = allocTotal();
    if (paidTo(st.ledgerId) === 0 || st.auto) { setPaymentAmount(total); st.auto = total > 0; }
    paintBills(); paintBank();
  }
  function onPanelInput(e) {
    const t = e.target;
    if (t.id === 'pa-fq' || t.id === 'pa-ff' || t.id === 'pa-ft') {
      st.filter = { q: ($('pa-fq') || {}).value || '', from: ($('pa-ff') || {}).value || '', to: ($('pa-ft') || {}).value || '' };
      if (e.type === 'change' || t.type === 'date') paintBills(); else paintBillsKeepFocus();
      return;
    }
    if (t.id === 'pa-treat') { st.treat = t.value; paintBills(); return; }
    if (t.id === 'pa-treatref') { st.treatRef = t.value; return; }
    if (t.classList.contains('pa-tick') && e.type === 'change') {
      const ref = t.dataset.ref, bill = (st.data ? st.data.bills : []).find((b) => String(b.bill_ref) === ref); if (!bill) return;
      if (!t.checked) { delete st.alloc[ref]; afterAllocChange(); return; }
      const D = paidTo(st.ledgerId), room = D > 0 && !st.auto ? r2(D - allocTotal()) : bill.pending_amount;
      if (!(room > 0.004)) { t.checked = false; alert('The whole payment amount is already allocated. Raise the payment amount or reduce another allocation first.'); return; }
      st.alloc[ref] = Math.min(bill.pending_amount, room); afterAllocChange(); return;
    }
    if (t.classList.contains('pa-amt') && e.type === 'input') {
      const ref = t.dataset.ref, bill = (st.data ? st.data.bills : []).find((b) => String(b.bill_ref) === ref); if (!bill) return;
      let v = Math.max(0, r2(t.value));
      v = Math.min(v, bill.pending_amount); // never more than the bill still owes
      const D = paidTo(st.ledgerId), others = r2(allocTotal() - (st.alloc[ref] || 0));
      if (D > 0 && !st.auto) v = Math.min(v, Math.max(0, r2(D - others)));
      st.alloc[ref] = v;
      if (String(r2(t.value)) !== String(v) && t.value !== '') t.value = v;
      const total = allocTotal();
      if (paidTo(st.ledgerId) === 0 || st.auto) { setPaymentAmount(total); st.auto = total > 0; }
      const sel = $('pa-sel'); if (sel) sel.textContent = money(total);
      paintBank();
    }
  }
  function paintBillsKeepFocus() { paintBills(); const q = $('pa-fq'); if (q && document.activeElement !== q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); } }
  function onPanelClick(e) {
    const t = e.target;
    if (t.id === 'pa-clear') { st.alloc = {}; afterAllocChange(); return; }
    if (t.id === 'pa-auto') {
      let room = paidTo(st.ledgerId) > 0 && !st.auto ? r2(paidTo(st.ledgerId) - allocTotal()) : Infinity;
      for (const b of visibleBills()) {
        if (st.alloc[b.bill_ref] != null) continue;
        if (!(room > 0.004)) break;
        const a = Math.min(b.pending_amount, room); st.alloc[b.bill_ref] = a; room = r2(room - a);
      }
      afterAllocChange();
    }
  }

  // ---------------------------------------------------------------- called by the voucher screen
  /** The bills to save with the Payment ({ active:false } = this screen does not handle bills; the voucher's existing bills are left alone). */
  function collect(entries) {
    if (!active()) return { active: false, allocations: [] };
    if (window.RREFeatures && window.RREFeatures.get('voucher:Payment', 'billwise') === false) return { active: false, allocations: [] }; // F11: bill-wise allocation is off for Payments
    const pid = creditorId();
    if (!pid) return { active: false, allocations: [] };
    if (st.billErr) return { active: false, allocations: [] };
    if (!st.data) return { error: 'The supplier\'s outstanding bills are still loading. Wait a moment and save again.' };
    const D = r2(entries.filter((e) => e.ledger_id === pid).reduce((s, e) => s + (e.debit_amount || 0), 0));
    const total = allocTotal();
    if (total > D + 0.004) return { error: `The amount allocated to bills (${money(total)}) is more than the payment to this party (${money(D)}).` };
    const out = [];
    for (const [ref, amt] of Object.entries(st.alloc)) if (amt > 0.004) out.push({ ledger_id: pid, bill_type: 'Agst Ref', bill_ref: ref, amount: r2(amt) });
    const left = r2(D - total);
    if (left > 0.004) {
      const type = st.treat === 'New Ref' ? 'Advance' : st.treat; // a new reference on a payment is an advance carrying a name
      const ref = (st.treatRef || '').trim();
      if (st.treat === 'New Ref' && !ref) return { error: 'Enter a reference name for the new reference (the box next to "New Reference").' };
      out.push({ ledger_id: pid, bill_type: type, bill_ref: type === 'On Account' ? 'On Account' : ref, amount: left, due_date: '' });
    }
    return { active: true, allocations: out };
  }
  function preload(v) { st.preloadV = v; st.ledgerId = null; st.data = null; }
  function reset() { st.gen++; st.ledgerId = null; st.data = null; st.alloc = {}; st.auto = false; st.treat = 'On Account'; st.treatRef = ''; st.preloadV = null; st.bank = null; st.bankKey = ''; }

  let queued = false;
  function refresh() {
    if (queued) return; queued = true;
    Promise.resolve().then(() => {
      queued = false;
      build();
      const box = $('pay-assist'); if (!box) return;
      const on = active();
      box.classList.toggle('hidden', !on);
      const old = $('bill-alloc-section'); // the one-bill box is replaced by this panel on a Payment (the same allocations, no second system)
      if (old) {
        if (on) { if (!old.classList.contains('hidden')) { old.classList.add('hidden'); st.hid = true; } }
        else if (st.hid) { st.hid = false; if (!(typeof contraPanelActive === 'function' && contraPanelActive()) && !(appState.currentVoucherType === 'Contra')) old.classList.remove('hidden'); }
      }
      if (!on) return;
      renderBank(); renderBills();
    });
  }

  function init() {
    build();
    const g = grid(); if (!g) return;
    g.addEventListener('input', () => {
      const pid = st.ledgerId;
      if (pid && st.auto && paidTo(pid) !== allocTotal()) st.auto = false; // the amount was typed by hand: it no longer follows the bills
      refresh();
    });
    g.addEventListener('change', refresh);
    new MutationObserver(refresh).observe(g, { childList: true });
    const d = $('v-date'); if (d) { d.addEventListener('change', () => { st.bankKey = ''; refresh(); }); d.addEventListener('input', () => { st.bankKey = ''; refresh(); }); }
    window.addEventListener('rre:voucher-saved', () => { st.gen++; st.bankKey = ''; });
    document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('[data-view],#btn-mode-manual,#btn-mode-invoice')) refresh(); });
    const open = window.openVoucherScreen;
    if (typeof open === 'function') window.openVoucherScreen = function () { reset(); const r = open.apply(this, arguments); refresh(); return r; };
    ['btn-mode-manual', 'btn-mode-invoice'].forEach((id) => { const b = $(id); if (b) b.addEventListener('click', refresh); });
    refresh();
  }

  window.RREPayAssist = { collect, preload, refresh };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
