/**
 * RRE Tally — GST on the Sales / Purchase invoice (and their Credit / Debit Notes):
 *  - editable GST details of this invoice (name, GSTIN, state, addresses, place of supply, treatment),
 *  - GSTIN / business-name suggestions from the SAVED customers or suppliers, and a searchable state list,
 *  - a GST rate, cess and (optional) taxable value per stock line, rate-wise CGST / SGST / IGST, editable tax amounts.
 * Treatment comes from the supplier's state against the PLACE OF SUPPLY (not from the GSTIN digits alone), and can be chosen.
 * Editing these never changes the ledger: "Save to ledger" does that, and asks before replacing anything.
 */
(function () {
  'use strict';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const RATES = [0, 0.1, 0.25, 3, 5, 12, 18, 28, 40];
  const ABBR = { '01': 'JK', '02': 'HP', '03': 'PB', '04': 'CH', '05': 'UK', '06': 'HR', '07': 'DL', '08': 'RJ', '09': 'UP', '10': 'BR', '11': 'SK', '12': 'AR', '13': 'NL', '14': 'MN', '15': 'MZ', '16': 'TR', '17': 'ML', '18': 'AS', '19': 'WB', '20': 'JH', '21': 'OD', '22': 'CG', '23': 'MP', '24': 'GJ', '25': 'DD', '26': 'DN', '27': 'MH', '28': 'AP', '29': 'KA', '30': 'GA', '31': 'LD', '32': 'KL', '33': 'TN', '34': 'PY', '35': 'AN', '36': 'TS', '37': 'AP', '38': 'LA', '97': 'OT', '99': 'CJ' };
  const states = () => (window.RREGstin ? window.RREGstin.STATES : {});
  const $ = (id) => document.getElementById(id);
  const val = (id) => (($(id) || {}).value || '').trim();
  const home = () => (typeof companyStateCode === 'function' ? companyStateCode() : '33').padStart(2, '0');
  const type = () => (typeof appState !== 'undefined' ? appState.currentVoucherType : 'Sales');
  const salesSide = () => ['Sales', 'Credit Note'].includes(type());
  const partyWord = () => (salesSide() ? 'Customer' : 'Supplier');
  const ledgers = () => (typeof appState !== 'undefined' && appState.ledgers) || [];
  const currentParty = () => ledgers().find((l) => l.id === parseInt(($('v-party-ledger') || {}).value, 10));
  const mayOverride = () => { const p = (typeof appState !== 'undefined' && appState.permissions) || {}; return p.canEditVouchers !== false; };
  const recalc = () => { if (typeof recalculateInvoiceTaxes === 'function') recalculateInvoiceTaxes(); };
  const stateLabel = (code) => (code && states()[code] ? `${states()[code]} (${code})` : '');

  // ------------------------------------------------------------------ one suggestion list, shared by the GSTIN, name and state boxes
  let drop = null, owner = null, items = [], sel = 0;
  function place() { // under its box (above it when there is more room), never past the edge of the window
    if (!owner || !drop || drop.hidden) return;
    const r = owner.getBoundingClientRect(), w = Math.max(r.width, 340);
    const below = window.innerHeight - r.bottom - 10, above = r.top - 10, up = below < 260 && above > below;
    drop.style.maxHeight = `${Math.max(120, Math.min(up ? above : below, window.innerHeight * 0.6))}px`;
    drop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`; drop.style.width = `${w}px`;
    drop.style.top = `${up ? r.top - drop.offsetHeight - 2 : r.bottom + 2}px`;
  }
  function closeDrop() { if (drop) drop.hidden = true; owner = null; }
  function ensureDrop() {
    if (drop) return drop;
    drop = document.createElement('div'); drop.id = 'rre-ac-drop'; drop.hidden = true; drop.setAttribute('role', 'listbox');
    drop.className = 'fixed bg-white border border-slate-300 rounded shadow-2xl overflow-y-auto text-xs';
    drop.style.zIndex = '60';
    document.body.appendChild(drop);
    window.addEventListener('scroll', place, true); window.addEventListener('resize', place);
    drop.addEventListener('mousedown', (e) => e.preventDefault()); // the box keeps the focus
    drop.addEventListener('click', (e) => { const row = e.target.closest('[data-i]'); if (row) choose(parseInt(row.dataset.i, 10)); });
    return drop;
  }
  const mark = (text, q) => {
    const t = String(text || ''), i = q ? t.toLowerCase().indexOf(q.toLowerCase()) : -1;
    return i < 0 ? esc(t) : `${esc(t.slice(0, i))}<mark class="bg-yellow-200">${esc(t.slice(i, i + q.length))}</mark>${esc(t.slice(i + q.length))}`;
  };
  function draw() {
    drop.innerHTML = items.length ? items.map((it, i) => `<div role="option" data-i="${i}" ${it.current ? 'data-current' : ''} class="px-2 py-1.5 cursor-pointer border-b border-slate-100 ${i === sel ? 'bg-blue-100' : 'hover:bg-blue-50'}">${it.html}</div>`).join('') : `<div class="px-2 py-2 text-slate-500">${esc(drop.dataset.empty || 'No match')}</div>`;
    const cur = drop.querySelector('.bg-blue-100') || drop.querySelector('[data-current]'); if (cur) cur.scrollIntoView({ block: 'nearest' });
  }
  function choose(i) { const it = items[i]; const input = owner; closeDrop(); if (it && input) it.pick(); }
  function attach(input, getItems, empty) {
    const open = (typed) => { // typed === false: just entered, so everything is offered and Enter picks nothing by itself
      ensureDrop(); owner = input; drop.dataset.empty = typeof empty === 'function' ? empty() : empty;
      items = getItems(typed ? input.value.trim() : ''); sel = typed ? 0 : -1; draw();
      drop.hidden = false; place();
      const cur = drop.querySelector('[data-current]'); if (cur) cur.scrollIntoView({ block: 'nearest' });
    };
    input.setAttribute('autocomplete', 'off');
    input.addEventListener('input', (e) => { if (e.isTrusted || document.activeElement === input) open(true); });
    input.addEventListener('focus', () => { selectAll.call(input); open(false); });
    input.addEventListener('blur', () => setTimeout(() => { if (owner === input && document.activeElement !== input) closeDrop(); }, 150));
    input.addEventListener('keydown', (e) => {
      if (owner !== input || !drop || drop.hidden) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); if (items.length) { sel = sel < 0 ? (e.key === 'ArrowDown' ? 0 : items.length - 1) : (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; draw(); } }
      else if (e.key === 'Enter') { if (sel < 0) { closeDrop(); return; } e.preventDefault(); e.stopPropagation(); choose(sel); } // never saves the voucher
      else if (e.key === 'Tab') closeDrop();
    });
  }

  /** Saved customers (Sales) or suppliers (Purchase) whose GSTIN or name contains what was typed. */
  function partyItems(q, byName) {
    const allowed = typeof partyLedgers === 'function' ? partyLedgers(type()) : ledgers();
    const n = q.toLowerCase(), g = q.toUpperCase().replace(/\s+/g, '');
    const state = !q && !byName && touched.state ? val('ig-statecode') : ''; // a state picked by hand: its registrations
    return allowed
      .filter((l) => !state || String(l.gstin || '').startsWith(state))
      .filter((l) => (byName ? l.name.toLowerCase().includes(n) : (!q ? !!l.gstin : String(l.gstin || '').toUpperCase().includes(g) || l.name.toLowerCase().includes(n))))
      .sort((a, b) => (String(b.gstin || '').toUpperCase().startsWith(g) - String(a.gstin || '').toUpperCase().startsWith(g)) || a.name.localeCompare(b.name))
      .slice(0, 30)
      .map((l) => ({
        html: `<span class="font-mono font-bold">${l.gstin ? mark(l.gstin, q) : '<span class="text-slate-400">no GSTIN</span>'}</span> – <span class="font-semibold">${mark(l.name, q)}</span> – <span class="text-slate-500">${esc(l.state || states()[l.state_code] || '')}</span>`,
        pick: () => selectParty(l.id)
      }));
  }
  function stateItems(q, apply) {
    const n = q.toLowerCase().replace(/\s*\(\d+\)\s*$/, '');
    return Object.keys(states()).sort()
      .filter((c) => !n || c.startsWith(n) || states()[c].toLowerCase().includes(n) || (ABBR[c] || '').toLowerCase() === n)
      .map((c) => ({ current: states()[c] === val('ig-state'), html: `<span class="font-mono font-bold">${c}</span> ${mark(states()[c], n)} <span class="text-slate-400">${ABBR[c] || ''}</span>`, pick: () => apply(c) }));
  }

  function noGstin() {
    const all = typeof partyLedgers === 'function' ? partyLedgers(type()) : ledgers();
    const where = touched.state && val('ig-state') ? ` in ${val('ig-state')}` : '';
    return `No saved GSTIN / UIN${where} matches (${all.filter((l) => l.gstin).length} of ${all.length} saved parties have one). Type it in full, then “Save to ledger”. To fill many at once: Import Ledgers → “Parties without GSTIN”.`;
  }

  // ------------------------------------------------------------------ the panel
  let touched = {}; // what the person chose by hand on this invoice
  let shownParty; // whose details are in the boxes: a refreshed party list must not wipe what was typed
  function panel() {
    if ($('inv-gst-panel')) return $('inv-gst-panel');
    const host = $('section-item-invoice');
    if (!host) return null;
    const box = 'w-full border border-slate-300 rounded p-1.5 bg-white';
    const field = (id, label, extra = '', cls = '') => `<label class="block ${cls}"><span class="block font-bold text-slate-700 mb-0.5">${label}</span><input id="${id}" class="${box}" ${extra}></label>`;
    const p = document.createElement('div');
    p.id = 'inv-gst-panel'; p.className = 'border border-slate-200 rounded-lg bg-slate-50 p-3 text-xs';
    p.innerHTML = `<div class="flex items-center justify-between mb-2"><span class="font-bold text-slate-800 uppercase tracking-wider text-[11px]">GST details of this invoice</span>
        <span class="flex gap-3"><button type="button" id="ig-save-ledger" class="text-blue-700 font-semibold hover:underline">Save to ledger</button>
        <button type="button" id="ig-new-party" class="text-emerald-700 font-semibold hover:underline">+ New party with these details</button></span></div>
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
        ${field('ig-name', 'Name on invoice', 'maxlength="200"')}
        <div><label class="block font-bold text-slate-700 mb-0.5" for="ig-gstin">GSTIN / UIN</label><input id="ig-gstin" class="${box} font-mono uppercase" maxlength="15" placeholder="Type GSTIN or name…"></div>
        ${field('ig-state', 'State', 'placeholder="Name, code or TN, KA…"')}
        ${field('ig-statecode', 'State code', 'maxlength="2" inputmode="numeric"')}
        ${field('ig-pos', 'Place of supply', 'placeholder="Name, code or TN, KA…"')}
        <label class="block sm:col-span-1"><span class="block font-bold text-slate-700 mb-0.5">Billing address</span><textarea id="ig-billing" rows="2" class="${box}"></textarea></label>
        <label class="block sm:col-span-1"><span class="block font-bold text-slate-700 mb-0.5">Shipping address</span><textarea id="ig-shipping" rows="2" class="${box}" placeholder="Same as billing if empty"></textarea></label>
        <label class="block"><span class="block font-bold text-slate-700 mb-0.5">Tax treatment</span><select id="ig-treatment" class="${box}"><option value="auto">Automatic</option><option value="intra">Intrastate (CGST + SGST)</option><option value="inter">Interstate (IGST)</option><option value="none">No GST (exempt / unregistered)</option></select>
          <span id="ig-why" class="block text-[10px] text-slate-500 mt-0.5"></span></label>
      </div>`;
    host.insertBefore(p, host.firstChild);
    const gst = $('ig-gstin');
    attach(gst, (q) => partyItems(q, false), noGstin);
    attach($('ig-name'), (q) => partyItems(q, true), 'Not a saved party: the name is used on this invoice only.');
    attach($('ig-state'), (q) => stateItems(q, (c) => { setState(c); touched.state = true; recalc(); if (!val('ig-gstin').startsWith(c)) setTimeout(() => $('ig-gstin').focus(), 0); }), 'No such state'); // then that state's GSTINs
    attach($('ig-pos'), (q) => stateItems(q, (c) => { setPos(c); touched.pos = true; recalc(); }), 'No such state');
    gst.addEventListener('input', () => {
      const code = gst.value.trim().slice(0, 2);
      if (/^\d\d$/.test(code) && states()[code]) applyGstinState(code);
      recalc();
    });
    $('ig-statecode').addEventListener('input', () => { const c = val('ig-statecode'); if (c.length === 2 && states()[c]) { setState(c); touched.state = true; recalc(); } });
    for (const id of ['ig-state', 'ig-pos']) $(id).addEventListener('change', () => { // typed by hand rather than picked
      const found = stateItems($(id).value.trim(), () => {}).length === 1;
      if (found) stateItems($(id).value.trim(), (c) => (id === 'ig-state' ? setState(c) : setPos(c)))[0].pick();
      else (id === 'ig-state' ? setState($('ig-statecode').value) : setPos($(id).dataset.code));
      touched[id === 'ig-state' ? 'state' : 'pos'] = true; recalc();
    });
    $('ig-treatment').addEventListener('change', () => { touched.treatment = true; recalc(); });
    $('ig-save-ledger').addEventListener('click', saveToLedger);
    $('ig-new-party').addEventListener('click', newParty);
    return p;
  }
  function setState(code) {
    if (!$('ig-state')) return;
    $('ig-statecode').value = code || ''; $('ig-state').value = states()[code] || '';
    if (salesSide() && !touched.pos) setPos(code || home()); // goods sold: by default supplied where the customer is
  }
  const setPos = (code) => { const el = $('ig-pos'); if (el) { el.dataset.code = code || ''; el.value = stateLabel(code); } };
  function applyGstinState(code) {
    const cur = val('ig-statecode');
    if (cur === code) return;
    if (touched.state && cur && !window.confirm(`This GSTIN belongs to ${states()[code]}, but the State is ${states()[cur] || cur}.\n\nChange the State to ${states()[code]}?`)) return;
    touched.state = false; setState(code);
  }

  function fill(d) {
    if (!panel()) return;
    const set = (id, v) => { $(id).value = v || ''; };
    set('ig-name', d.party_name); set('ig-gstin', d.gstin); set('ig-billing', d.billing_address); set('ig-shipping', d.shipping_address);
    $('ig-statecode').value = d.state_code || ''; $('ig-state').value = d.state || states()[d.state_code] || '';
    setPos(d.pos_code || (salesSide() ? d.state_code || home() : home()));
    $('ig-treatment').value = d.treatment || 'auto';
    const msg = $('ig-gstin').parentElement.querySelector(':scope > .gstin-msg'); if (msg) msg.textContent = '';
  }
  function partyChanged(party) {
    if (!panel()) return;
    if (shownParty === (party ? party.id : null)) return;
    shownParty = party ? party.id : null;
    touched = {};
    fill(party ? { party_name: party.name, gstin: party.gstin, billing_address: party.address, state: party.state, state_code: party.state_code ? String(party.state_code).padStart(2, '0') : '' } : {});
    const lbl = $('ig-name') && $('ig-name').parentElement.querySelector('span'); if (lbl) lbl.textContent = `${partyWord()} name on invoice`;
  }
  function selectParty(id) {
    const s = $('v-party-ledger');
    if (!s) return;
    if (![...s.options].some((o) => o.value === String(id))) return;
    s.value = String(id);
    shownParty = undefined;
    if (typeof handlePartyChange === 'function') handlePartyChange();
  }

  /** Intrastate, interstate or no GST, and why. */
  function treatment() {
    const chosen = val('ig-treatment') || 'auto';
    if (chosen !== 'auto') return { kind: chosen, why: 'Chosen by hand' };
    const party = currentParty();
    const theirs = val('ig-statecode') || (party && party.state_code) || home();
    const supplier = salesSide() ? home() : String(theirs).padStart(2, '0');
    const pos = ($('ig-pos') && $('ig-pos').dataset.code) || (salesSide() ? String(theirs).padStart(2, '0') : home());
    const inter = supplier !== pos;
    return { kind: inter ? 'inter' : 'intra', why: `Supplier in ${states()[supplier] || supplier}, place of supply ${states()[pos] || pos}` };
  }

  // ------------------------------------------------------------------ stock lines
  const rateOptions = (selected) => [...new Set([...RATES, Number(selected) || 0])].sort((a, b) => a - b).map((x) => `<option value="${x}"${x === Number(selected) ? ' selected' : ''}>${x}%</option>`).join('');
  const itemOf = (tr) => ((typeof appState !== 'undefined' && appState.stockItems) || []).find((i) => String(i.id) === (tr.querySelector('.item-select') || {}).value);
  // entering a filled amount box selects it, so that typing replaces the figure instead of adding to it
  function selectAll() { this.select(); setTimeout(() => { if (document.activeElement === this) this.select(); }, 0); } // again after the click places the caret
  /** (Re)builds the GST / cess / taxable boxes of a line for the item on it. */
  function lineInit(tr, keep) {
    const cell = tr.querySelector('.item-select') && tr.querySelector('.item-select').parentElement;
    if (!cell) return;
    let box = cell.querySelector('.item-tax');
    if (!box) {
      box = document.createElement('div'); box.className = 'item-tax flex flex-wrap items-center gap-1.5 mt-1 text-[10px] text-slate-500';
      box.innerHTML = `<label>GST <select class="item-gst border border-slate-200 rounded bg-white font-semibold text-slate-700"></select></label>
        <label>Cess % <input type="number" min="0" max="400" step="any" class="item-cess border border-slate-200 rounded px-1 text-right" style="width:3.5rem"></label>`;
      cell.appendChild(box);
      box.addEventListener('input', recalc); box.addEventListener('change', recalc);
      const amount = tr.querySelector('.item-taxable');
      // a typed amount stays until quantity, rate, discount or unit is changed
      const auto = (e) => { if (e.target.matches('.item-qty, .item-rate, .item-disc, .item-uom')) delete amount.dataset.manual; };
      tr.addEventListener('input', auto, true); tr.addEventListener('change', auto, true);
      amount.addEventListener('input', () => { if (amount.value.trim() === '') delete amount.dataset.manual; else amount.dataset.manual = '1'; recalc(); });
      amount.addEventListener('blur', recalc);
      amount.addEventListener('focus', selectAll);
    }
    const item = itemOf(tr);
    const rate = keep && keep.rate != null ? keep.rate : item && item.gst_rate != null ? Number(item.gst_rate) : 18;
    box.querySelector('.item-gst').innerHTML = rateOptions(rate);
    box.querySelector('.item-cess').value = keep && keep.cess ? keep.cess : '';
    const amount = tr.querySelector('.item-taxable');
    if (keep && keep.taxable != null) { amount.value = Number(keep.taxable).toFixed(2); amount.dataset.manual = '1'; } else delete amount.dataset.manual;
    box.querySelector('.item-gst').disabled = box.querySelector('.item-cess').disabled = !mayOverride();
  }
  function lineAmount(tr, computed) {
    const t = tr.querySelector('.item-taxable');
    if (!t) return computed;
    if (t.dataset.manual && t.value.trim() !== '' && Number(t.value) >= 0) return Number(t.value);
    if (!(document.activeElement === t && t.value.trim() === '')) t.value = computed.toFixed(2); // not while it is being emptied
    return computed;
  }
  const lineTax = (tr) => ({ rate: Number((tr.querySelector('.item-gst') || {}).value ?? 18), cess: Number((tr.querySelector('.item-cess') || {}).value) || 0 });

  // ------------------------------------------------------------------ totals
  let manualTax = false, manualFor = null; // typed tax amounts, and the lines they were typed for
  function amountsBox() {
    if ($('inv-cess-row')) return;
    const igstRow = $('inv-igst-row'); if (!igstRow) return;
    const boxAttrs = $('inv-igst-val').outerHTML.replace(/inv-igst-val/g, 'inv-cess-val').replace(/data-tax="igst"/, 'data-tax="cess"').replace('IGST amount', 'CESS amount');
    igstRow.insertAdjacentHTML('afterend', `<div id="inv-cess-row" class="flex justify-between text-slate-600"><span>Cess:</span><span class="flex items-center gap-1">₹${boxAttrs}</span></div>
      <div id="ig-manual" class="hidden text-[11px] text-amber-700">Tax typed by hand. <button type="button" id="ig-auto" class="text-blue-700 font-semibold underline">Calculate automatically</button></div>`);
    const card = igstRow.parentElement;
    card.addEventListener('input', (e) => { if (!e.target.dataset.tax) return; manualTax = true; manualFor = null; recalc(); });
    card.addEventListener('focusin', (e) => { if (e.target.dataset.tax) selectAll.call(e.target); });
    card.addEventListener('focusout', (e) => { if (e.target.dataset.tax) recalc(); });
    $('ig-auto').addEventListener('click', () => { manualTax = false; recalc(); });
  }
  const box = (k) => $(`inv-${k}-val`);
  const putTax = (k, v) => { const el = box(k); if (el && !(manualTax && document.activeElement === el)) el.value = r2(v).toFixed(2); };

  /** Rate-wise tax of the lines on the screen (or the typed amounts). `rows` are the invoice rows, `amounts` their taxable values. */
  function compute(rows, amounts) {
    amountsBox();
    const t = treatment(), byRate = new Map(), byCess = { amount: 0 };
    rows.forEach((tr, i) => { const x = lineTax(tr); byRate.set(x.rate, (byRate.get(x.rate) || 0) + amounts[i]); byCess.amount += amounts[i] * x.cess / 100; });
    let parts = [];
    for (const [rate, taxable] of [...byRate].sort((a, b) => a[0] - b[0])) {
      if (t.kind === 'none' || !rate) continue;
      if (t.kind === 'inter') parts.push({ head: 'IGST', rate, amount: r2(taxable * rate / 100) });
      else { const half = r2(taxable * rate / 200); parts.push({ head: 'CGST', rate: rate / 2, amount: half }, { head: 'SGST', rate: rate / 2, amount: half }); }
    }
    let cess = t.kind === 'none' ? 0 : r2(byCess.amount);
    const sum = (h) => r2(parts.filter((p) => p.head === h).reduce((s, p) => s + p.amount, 0));
    let cgst = sum('CGST'), sgst = sum('SGST'), igst = sum('IGST');
    const rates = [...byRate.keys()].filter(Boolean);
    if (manualTax) { // typed amounts belong to these lines: a changed quantity, rate or treatment brings the calculation back
      const now = JSON.stringify([t.kind, rows.map((tr, i) => [amounts[i], lineTax(tr)])]);
      if (manualFor === null) manualFor = now; else if (manualFor !== now) manualTax = false;
    }
    const manual = manualTax;
    if (manual) {
      const main = [...byRate].sort((a, b) => b[1] - a[1]).map((x) => x[0])[0] ?? 18;
      const typed = (k) => r2(box(k).value);
      cgst = typed('cgst'); sgst = typed('sgst'); igst = typed('igst'); cess = typed('cess');
      parts = [['CGST', cgst, main / 2], ['SGST', sgst, main / 2], ['IGST', igst, main]].filter((x) => x[1] > 0).map(([head, amount, rate]) => ({ head, rate, amount }));
    }
    if (cess > 0) parts.push({ head: 'Cess', rate: null, amount: cess });
    parts = parts.filter((p) => p.amount > 0);
    return { kind: t.kind, why: t.why, isInterState: t.kind === 'inter', parts, cgst, sgst, igst, cess, manual, rate: rates.length === 1 ? rates[0] : null };
  }

  /** Updates the summary card. */
  function show(tax) {
    const prefix = salesSide() ? 'Output' : 'Input';
    const label = (head, share) => `${prefix} ${head}${tax.rate != null && !tax.manual ? ` (${tax.rate / share}%)` : ''}:`;
    $('inv-cgst-label').textContent = label('CGST', 2); $('inv-sgst-label').textContent = label('SGST', 2); $('inv-igst-label').textContent = label('IGST', 1);
    const inter = tax.kind === 'inter' || (tax.manual && tax.igst > 0 && !tax.cgst);
    for (const id of ['inv-cgst-row', 'inv-sgst-row']) $(id).classList.toggle('hidden', tax.kind === 'none' || inter);
    $('inv-igst-row').classList.toggle('hidden', tax.kind === 'none' || !inter);
    for (const k of ['cgst', 'sgst', 'igst', 'cess']) { putTax(k, tax[k]); if (box(k)) box(k).readOnly = !mayOverride(); }
    if ($('inv-cess-row')) $('inv-cess-row').classList.toggle('hidden', tax.kind === 'none' && !tax.cess);
    if ($('ig-manual')) $('ig-manual').classList.toggle('hidden', !tax.manual);
    const why = $('ig-why'); if (why) why.textContent = tax.why;
    const type_ = $('v-party-gst-type');
    if (type_) { type_.textContent = tax.kind === 'none' ? 'No GST' : tax.kind === 'inter' ? 'Inter-State (IGST)' : 'Intra-State (CGST + SGST)'; type_.className = tax.kind === 'intra' ? 'text-emerald-700 font-bold' : 'text-amber-700 font-bold'; }
    if ($('v-party-state') && val('ig-statecode')) $('v-party-state').textContent = `${val('ig-state')} (${val('ig-statecode')})`;
    if ($('v-party-gstin')) $('v-party-gstin').textContent = val('ig-gstin').toUpperCase() || 'Unregistered / Consumer';
  }

  /** The tax ledger of each rate ("Output CGST 2.5%"), made under Duties & Taxes the first time a rate is used. */
  async function taxLedger(part) {
    const prefix = salesSide() ? 'Output' : 'Input';
    const want = part.head === 'Cess' ? `${prefix} Cess` : `${prefix} ${part.head} ${part.rate}%`;
    const same = (a, b) => a.toLowerCase().replace(/\s+/g, ' ').trim() === b.toLowerCase();
    let found = ledgers().find((l) => same(l.name, want));
    if (found) return found;
    const generic = ledgers().find((l) => same(l.name, `${prefix} ${part.head}`)); // one ledger for every rate: keep using it
    if (generic) return generic;
    const group = ((typeof appState !== 'undefined' && appState.groups) || []).find((g) => g.name === 'Duties & Taxes');
    if (group) {
      const res = await fetch(`${typeof API_BASE !== 'undefined' ? API_BASE : '/api'}/masters/ledgers`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: want, group_id: group.id, opening_balance_type: salesSide() ? 'Cr' : 'Dr' }) });
      const j = await res.json().catch(() => ({}));
      if (j.success) { found = { id: j.id, name: want, group_name: group.name, group_id: group.id }; appState.ledgers.push(found); return found; }
      if (res.status === 409) { await loadMasters(); found = ledgers().find((l) => same(l.name, want)); if (found) return found; }
    }
    throw new Error(`${want} ledger not found. Create it under Duties & Taxes.`);
  }
  async function taxLines(tax) {
    const out = [];
    for (const part of tax.parts) { const l = await taxLedger(part); out.push({ ledger_id: l.id, name: l.name, amount: part.amount }); }
    return out;
  }

  function payload(tax) {
    return {
      party_name: val('ig-name'), gstin: val('ig-gstin').toUpperCase(), state: val('ig-state'), state_code: val('ig-statecode'), billing_address: val('ig-billing'),
      shipping_address: val('ig-shipping'), pos_code: ($('ig-pos') || { dataset: {} }).dataset.code || '', treatment: tax.kind, manual_tax: tax.manual
    };
  }

  // ------------------------------------------------------------------ altering a saved voucher: exactly as it was
  function reset() {
    touched = {}; shownParty = undefined; closeDrop();
    manualTax = false; manualFor = null;
  }
  function load(v) {
    if (!panel()) return;
    const keepParty = shownParty; reset(); shownParty = keepParty;
    const rows = [...document.querySelectorAll('#invoice-items-tbody tr')], inv = v.inventory || [];
    const net = (e) => Math.abs((Number(e.debit_amount) || 0) - (Number(e.credit_amount) || 0));
    const posted = { CGST: 0, SGST: 0, IGST: 0, CESS: 0 };
    // tax ledgers only: a sales ledger called "Interstate Sales (IGST)" is not tax
    const isTaxLedger = (e) => /^(input|output)\b/i.test(e.ledger_name || '') || (ledgers().find((l) => l.id === e.ledger_id) || {}).group_name === 'Duties & Taxes';
    for (const e of v.entries || []) { const m = /\b(CGST|SGST|IGST|CESS)\b/i.exec(e.ledger_name || ''); if (m && isTaxLedger(e)) posted[m[1].toUpperCase()] += net(e); }
    const tax = posted.CGST + posted.SGST + posted.IGST, taxable = inv.reduce((s, i) => s + (Number(i.amount) || 0), 0);
    const effective = taxable ? tax / taxable * 100 : 0;
    const uniform = RATES.find((x) => Math.abs(x - effective) < 0.05); // vouchers saved before rates were kept per line
    inv.forEach((i, n) => {
      if (!rows[n]) return;
      const auto = (Number(i.entry_qty ?? i.quantity) || 0) * (Number(i.entry_rate ?? i.rate) || 0) * (1 - (Number(i.discount_pct) || 0) / 100);
      lineInit(rows[n], { rate: i.line_gst_rate != null ? i.line_gst_rate : uniform, cess: i.line_cess_rate, taxable: Math.abs(auto - i.amount) > 0.011 ? i.amount : null });
    });
    const g = v.gst;
    if (g) fill(g);
    else { shownParty = undefined; partyChanged(ledgers().find((l) => l.id === v.party_ledger_id)); }
    // "Automatic" when that gives what was posted, so that editing the state recalculates; otherwise the saved choice stays
    const was = g ? g.treatment : posted.IGST ? 'inter' : tax ? 'intra' : 'none';
    $('ig-treatment').value = 'auto';
    if (was && treatment().kind !== was) $('ig-treatment').value = was;
    const manual = g ? !!g.manual_tax : uniform === undefined && !inv.some((i) => i.line_gst_rate != null);
    if (manual) {
      amountsBox(); manualTax = true; manualFor = null;
      putTax('cgst', posted.CGST); putTax('sgst', posted.SGST); putTax('igst', posted.IGST); putTax('cess', posted.CESS);
    }
    recalc();
  }

  // ------------------------------------------------------------------ the ledger / a new party
  async function saveToLedger() {
    const party = currentParty();
    if (!party) { alert(`Choose the ${partyWord().toLowerCase()} first.`); return; }
    const next = { gstin: val('ig-gstin').toUpperCase(), state: val('ig-state'), state_code: val('ig-statecode'), address: val('ig-billing') };
    const names = { gstin: 'GSTIN', state: 'State', state_code: 'State code', address: 'Address' };
    const changes = Object.keys(next).filter((k) => next[k] && next[k] !== String(party[k] || ''));
    if (!changes.length) { alert(`${party.name} already has these details.`); return; }
    const other = next.gstin && ledgers().find((l) => l.id !== party.id && String(l.gstin || '').toUpperCase() === next.gstin);
    if (other && !window.confirm(`The GSTIN ${next.gstin} is already saved on "${other.name}".\n\nSave it on "${party.name}" as well?`)) return;
    const replaced = changes.filter((k) => party[k]).map((k) => `${names[k]}: ${party[k]}  →  ${next[k]}`);
    if (replaced.length && !window.confirm(`Replace these details of "${party.name}"?\n\n${replaced.join('\n')}`)) return;
    const res = await fetch(`${API_BASE}/masters/ledgers/${party.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.fromEntries(changes.map((k) => [k, next[k]]))) });
    const j = await res.json().catch(() => ({}));
    if (!j.success) { alert(`Not saved: ${j.error || res.status}`); return; }
    Object.assign(party, next);
    alert(`Saved on the ledger "${party.name}".`);
  }
  function newParty() {
    const d = { name: val('ig-name'), gstin: val('ig-gstin').toUpperCase(), state: val('ig-statecode'), address: val('ig-billing') };
    const same = d.gstin && ledgers().find((l) => String(l.gstin || '').toUpperCase() === d.gstin);
    if (same) {
      if (window.confirm(`"${same.name}" already has the GSTIN ${d.gstin}.\n\nUse it on this invoice instead of creating another?`)) { selectParty(same.id); return; }
    }
    const current = currentParty();
    openModal('createLedgerModal');
    const group = ((appState.groups) || []).find((g) => g.name === (salesSide() ? 'Sundry Debtors' : 'Sundry Creditors'));
    const set = (id, v) => { const el = $(id); if (el && v) { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); } };
    setTimeout(() => {
      if (group) $('m-ledger-group').value = String(group.id);
      set('m-ledger-name', current && d.name === current.name ? '' : d.name); set('m-ledger-address', d.address); set('m-ledger-gstin', d.gstin);
      const o = [...$('m-ledger-state').options].find((x) => x.value.split('|')[1] === d.state); if (o) $('m-ledger-state').value = o.value;
    }, 60);
  }

  window.RREInvGST = { partyChanged, lineInit, lineAmount, lineTax, compute, show, taxLines, payload, load, reset, closeDrop, treatment };
})();
