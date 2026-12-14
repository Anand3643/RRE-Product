/**
 * RRE Tally — GSTIN helper for every form that has a GSTIN box (ledger, customer / supplier, quotation, company).
 * OFFLINE: the state comes from the first two digits (table below, the same one as core/gstTools.js) and the format, embedded PAN
 * and check digit are tested here. That says a GSTIN is well formed, NOT that it is registered: only "Verify GSTIN" (an
 * authorised verification service, when one is configured) can say that, and only when the person presses it.
 * A state the person chose is never replaced without asking.
 */
(function () {
  'use strict';
  const STATES = {
    '01': 'Jammu & Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana',
    '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh',
    '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal',
    '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat', '25': 'Daman & Diu (old code)', '28': 'Andhra Pradesh (old code)', '26': 'Dadra & Nagar Haveli and Daman & Diu',
    '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry',
    '35': 'Andaman & Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory', '99': 'Centre Jurisdiction'
  };
  const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  function checkChar(first14) {
    let sum = 0;
    for (let i = 0; i < 14; i++) { let v = CHARS.indexOf(first14[i]) * (i % 2 === 0 ? 1 : 2); v = Math.floor(v / 36) + (v % 36); sum += v; }
    return CHARS[(36 - (sum % 36)) % 36];
  }
  /** { status: 'empty' | 'incomplete' | 'badstate' | 'invalid' | 'valid', code, state, pan, message } */
  function check(input) {
    const g = String(input || '').trim().toUpperCase();
    const out = { gstin: g, code: null, state: null, pan: null, status: 'empty', message: '' };
    if (!g) return out;
    if (g.length >= 2) {
      const code = g.slice(0, 2);
      if (!STATES[code]) return { ...out, status: 'badstate', message: `Invalid state code "${code}".` };
      out.code = code; out.state = STATES[code];
    }
    if (g.length < 15) return { ...out, status: 'incomplete', message: `${out.state ? `State: ${out.state}. ` : ''}GSTIN incomplete (${g.length} of 15 characters).` };
    const fail = (why) => ({ ...out, status: 'invalid', message: `Invalid GSTIN: ${why}.` });
    if (g.length > 15) return fail('it must be 15 characters');
    // UIN (UN bodies, embassies): state, year, country, serial, "UN"/"ON", last character. No PAN inside, no published check digit.
    if (/^\d{4}[A-Z]{3}\d{5}[UO]N[0-9A-Z]$/.test(g)) return { ...out, status: 'valid', message: `Valid UIN format. State: ${out.state}.` };
    const pan = g.slice(2, 12);
    if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(pan) || !'ABCFGHLJPTK'.includes(pan[3])) return fail('characters 3 to 12 are not a PAN');
    if (!/^[1-9A-Z]Z[0-9A-Z]$/.test(g.slice(12))) return fail('the registration number / "Z" part is wrong');
    if (checkChar(g.slice(0, 14)) !== g[14]) return fail('the check digit does not match (a typing mistake?)');
    return { ...out, pan, status: 'valid', message: `Valid GSTIN format. State: ${out.state}.` };
  }

  // ------------------------------------------------------------------ the fields of the form the GSTIN box is in
  const isGstinBox = (el) => el && el.tagName === 'INPUT' && el.type !== 'search' && /(^|[-_])gstin$/i.test(el.id || el.name || '');
  const scopeOf = (el) => el.closest('form') || el.closest('.modal-backdrop') || document;
  const find = (scope, sel) => scope.querySelector(sel);
  function fields(el) {
    const s = scopeOf(el);
    return {
      stateSelect: find(s, '#m-ledger-state, #qe-pos'),
      stateName: find(s, '[name="state"], [name="company_state"], #alt-company-state, #co-state'),
      stateCode: find(s, '[name="state_code"], [name="company_state_code"], #alt-company-state-code, #co-state-code'),
      pan: find(s, '#m-ledger-pan, [name="pan"], [name="company_pan"], #alt-company-pan, #co-pan'),
      name: find(s, '#m-ledger-name, [name="name"], #qe-customer'),
      address: find(s, '#m-ledger-address, [name="address"], #qe-address')
    };
  }
  const codeOfOption = (o) => (o ? (o.value.split('|')[1] || o.value) : '');
  function currentCode(f) {
    if (f.stateSelect) return codeOfOption(f.stateSelect.options[f.stateSelect.selectedIndex]);
    if (f.stateCode && f.stateCode.value) return f.stateCode.value.padStart(2, '0');
    if (f.stateName && f.stateName.value) return Object.keys(STATES).find((k) => STATES[k].toLowerCase() === f.stateName.value.trim().toLowerCase()) || 'xx';
    return '';
  }
  const fire = (el) => { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
  function setState(f, code) {
    if (f.stateSelect) { const o = [...f.stateSelect.options].find((x) => codeOfOption(x) === code); if (o && f.stateSelect.value !== o.value) { f.stateSelect.value = o.value; fire(f.stateSelect); } }
    if (f.stateName && f.stateName.value !== STATES[code]) { f.stateName.value = STATES[code]; fire(f.stateName); }
    if (f.stateCode && f.stateCode.value !== code) { f.stateCode.value = code; fire(f.stateCode); }
  }
  const stateEls = (f) => [f.stateSelect, f.stateName, f.stateCode].filter(Boolean);

  function applyState(el, f, r) {
    const cur = currentCode(f), prev = el.dataset.gstinCode || '';
    el.dataset.gstinCode = r.code;
    if (cur === r.code) return;
    const chosen = stateEls(f).some((x) => x.dataset.manual === '1');
    const saved = (typeof appState !== 'undefined' && appState.editingLedger && el.id === 'm-ledger-gstin') || stateEls(f).some((x) => x.tagName === 'INPUT' && x.defaultValue);
    // empty, or filled by an earlier detection, or an untouched default of a new record: fill it. Anything else: ask.
    if (!cur || (!chosen && (cur === prev || !saved))) return void setState(f, r.code);
    if (el.dataset.gstinAsked === r.code) return;
    el.dataset.gstinAsked = r.code;
    const now = STATES[cur] || (f.stateName && f.stateName.value) || cur;
    if (window.confirm(`This GSTIN belongs to ${r.state}, but the State is ${now}.\n\nChange the State to ${r.state}?`)) setState(f, r.code);
  }

  function messageBox(el) {
    let box = el.parentElement.querySelector(':scope > .gstin-msg');
    if (!box) { box = document.createElement('div'); box.className = 'gstin-msg'; box.setAttribute('role', 'status'); box.style.cssText = 'font-size:11px;margin-top:2px;line-height:1.3'; el.insertAdjacentElement('afterend', box); }
    return box;
  }
  const COLOR = { valid: '#047857', incomplete: '#64748b', invalid: '#b91c1c', badstate: '#b91c1c', info: '#1d4ed8' };
  function show(el, status, text, verify) {
    const box = messageBox(el);
    box.textContent = text; box.style.color = COLOR[status] || '#64748b';
    if (verify) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'gstin-verify'; b.textContent = 'Verify GSTIN';
      b.style.cssText = 'margin-left:8px;color:#1d4ed8;font-weight:700;text-decoration:underline;background:none;border:0;cursor:pointer';
      b.onclick = () => verifyNow(el);
      box.appendChild(b);
    }
  }

  async function verifyNow(el) {
    const r = check(el.value);
    if (r.status !== 'valid') return;
    show(el, 'info', 'Checking with the GST verification service…');
    let j = {};
    try {
      const res = await fetch(`${typeof API_BASE !== 'undefined' ? API_BASE : '/api'}/gst/verify-gstin`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ gstin: r.gstin }) });
      j = await res.json();
    } catch (e) { j = { success: false, error: e.message }; }
    if (el.value.trim().toUpperCase() !== r.gstin) return; // changed meanwhile
    const d = j.data;
    if (!j.success || !d || !d.available) return show(el, 'invalid', `GSTIN verification unavailable. ${(d && d.reason) || j.error || ''} The format is valid.`.trim(), true);
    if (!d.verified) return show(el, 'invalid', `Not verified: ${d.reason || 'the service does not know this GSTIN'}.`, true);
    show(el, 'valid', `GSTIN successfully verified. ${[d.legal_name, d.trade_name && d.trade_name !== d.legal_name ? `trade name ${d.trade_name}` : '', d.status, d.registration_type, d.state].filter(Boolean).join(' · ')}`);
    const f = fields(el);
    const fill = (field, value) => { if (field && value && !field.value.trim()) { field.value = value; fire(field); } };
    fill(f.name, d.trade_name || d.legal_name); fill(f.address, d.address); // only into empty boxes
  }

  function detect(el) {
    const r = check(el.value);
    if (r.status === 'empty') { const b = el.parentElement.querySelector(':scope > .gstin-msg'); if (b) b.textContent = ''; return; }
    const f = fields(el);
    if (r.code) applyState(el, f, r);
    if (r.status === 'valid') {
      if (r.pan && f.pan && !f.pan.value.trim()) { f.pan.value = r.pan; fire(f.pan); }
    }
    show(el, r.status, r.message, r.status === 'valid');
  }

  document.addEventListener('input', (e) => {
    if (isGstinBox(e.target)) { detect(e.target); return; }
    if (e.isTrusted && e.target.matches && e.target.matches('#m-ledger-state, #qe-pos, [name="state"], [name="company_state"], [name="state_code"], [name="company_state_code"], #alt-company-state, #alt-company-state-code, #co-state, #co-state-code')) e.target.dataset.manual = '1';
  }, true);
  document.addEventListener('change', (e) => { if (e.isTrusted && e.target.matches && e.target.matches('#m-ledger-state, #qe-pos')) e.target.dataset.manual = '1'; }, true);
  // remember which state the GSTIN already there belongs to, so that changing it can update a state that came from it
  document.addEventListener('focusin', (e) => { if (isGstinBox(e.target) && !e.target.dataset.gstinCode) { const c = check(e.target.value).code; if (c) e.target.dataset.gstinCode = c; } }, true);

  /** A form is opened again (create / alter): forget what was typed and shown before. */
  function reset(root) {
    (root || document).querySelectorAll('input[id$="gstin"], input[name$="gstin"]').forEach((el) => {
      delete el.dataset.gstinCode; delete el.dataset.gstinAsked;
      const f = fields(el); stateEls(f).forEach((x) => delete x.dataset.manual);
      const b = el.parentElement && el.parentElement.querySelector(':scope > .gstin-msg'); if (b) b.textContent = '';
    });
  }

  window.RREGstin = { STATES, check, reset, detect };
})();
