/**
 * RRE Tally — the GST details on the ledger form. What is asked for depends on the GST registration type chosen; a ledger with no
 * type ("Not set", as every older ledger) keeps working as before. The server checks the same requirements (mastersApi).
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const NEEDS_GSTIN = ['Regular', 'Composition', 'SEZ', 'Deemed Export', 'ISD'];
  const HINTS = {
    '': 'Not set: GST is worked out from the state and the item rate.',
    Regular: 'CGST + SGST within the state, IGST between states, at the item rate.',
    Composition: 'A composition dealer issues a bill of supply: no GST is charged on purchases from them and no input credit is taken.',
    Unregistered: 'No GSTIN. Sales are taxed by place of supply; purchases carry no GST unless reverse charge applies.',
    SEZ: 'Zero-rated: without tax under LUT / bond, or with IGST paid.',
    Overseas: 'Export / import: never CGST + SGST. Exports are under LUT / bond or with IGST paid; import IGST is paid at customs or under reverse charge.',
    'Deemed Export': 'Taxed like a normal domestic supply (the refund is claimed afterwards).',
    ISD: 'An Input Service Distributor passes on input credit; its invoices are taxed normally.',
    'Non-GST': 'No GST is calculated.',
    Exempt: 'Exempt / nil rated: no GST is calculated.'
  };
  const value = (id) => ($(id) ? String($(id).value).trim() : '');
  const set = (id, v) => { if ($(id)) $(id).value = v == null ? '' : v; };

  function fillPlaces() {
    const pos = $('m-ledger-pos'); if (!pos || pos.options.length > 1) return;
    const states = (window.RREGstin && window.RREGstin.STATES) || {};
    pos.insertAdjacentHTML('beforeend', Object.keys(states).sort().map((c) => `<option value="${c}">${states[c].replace(/&/g, '&amp;')} (${c})</option>`).join(''));
  }
  /** Shows the fields the chosen type needs. */
  function apply() {
    if (!$('m-ledger-regtype')) return;
    const t = value('m-ledger-regtype'), none = t === 'Non-GST' || t === 'Exempt';
    const show = (id, on) => { if ($(id)) $(id).classList.toggle('hidden', !on); };
    show('m-ledger-gstin-wrap', !['Unregistered', 'Non-GST'].includes(t) || !!value('m-ledger-gstin'));
    show('m-ledger-state-wrap', t !== 'Overseas');
    show('m-ledger-pos-wrap', t !== 'Overseas');
    show('m-ledger-sez-wrap', t === 'SEZ');
    show('m-ledger-supply-wrap', t === 'SEZ' || t === 'Overseas');
    if ($('m-ledger-gstin-label')) $('m-ledger-gstin-label').textContent = `GSTIN / UIN${NEEDS_GSTIN.includes(t) ? ' *' : ''}`;
    if ($('m-ledger-country-label')) $('m-ledger-country-label').textContent = `Country${t === 'Overseas' ? ' *' : ''}`;
    if (none) set('m-ledger-gstapp', 'No');
    else if ($('m-ledger-gstapp').disabled) set('m-ledger-gstapp', ''); // back from Non-GST / Exempt
    $('m-ledger-gstapp').disabled = none;
    const off = value('m-ledger-gstapp') === 'No';
    $('m-ledger-rate').disabled = off; $('m-ledger-rcm').disabled = off;
    $('m-ledger-gsthint').textContent = HINTS[t] || '';
  }
  function reset() {
    fillPlaces();
    for (const id of ['m-ledger-regtype', 'm-ledger-pos', 'm-ledger-pan', 'm-ledger-gstapp', 'm-ledger-rate', 'm-ledger-address', 'm-ledger-sez']) set(id, '');
    set('m-ledger-country', 'India'); set('m-ledger-supply', 'LUT');
    if ($('m-ledger-rcm')) $('m-ledger-rcm').checked = false;
    if ($('m-ledger-gstapp')) $('m-ledger-gstapp').disabled = false;
    apply();
  }
  function fill(l) {
    reset();
    set('m-ledger-regtype', l.gst_registration_type === 'Consumer' ? 'Unregistered' : l.gst_registration_type || '');
    set('m-ledger-country', l.country || (l.gst_registration_type === 'Overseas' ? '' : 'India'));
    set('m-ledger-pos', l.place_of_supply || ''); set('m-ledger-pan', l.pan || ''); set('m-ledger-gstapp', l.gst_applicable || '');
    set('m-ledger-rate', l.default_tax_rate == null ? '' : String(l.default_tax_rate)); set('m-ledger-address', l.address || '');
    set('m-ledger-supply', l.gst_supply_option || 'LUT'); set('m-ledger-sez', l.sez_type || '');
    if ($('m-ledger-rcm')) $('m-ledger-rcm').checked = !!Number(l.reverse_charge);
    apply();
  }
  function values() {
    if (!$('m-ledger-regtype')) return {};
    const t = value('m-ledger-regtype');
    const out = {
      gst_registration_type: t, country: value('m-ledger-country'), pan: value('m-ledger-pan').toUpperCase(), address: value('m-ledger-address'),
      place_of_supply: t === 'Overseas' ? '' : value('m-ledger-pos'), gst_applicable: value('m-ledger-gstapp'), default_tax_rate: value('m-ledger-rate'),
      reverse_charge: $('m-ledger-rcm').checked ? 1 : 0, gst_supply_option: t === 'SEZ' || t === 'Overseas' ? value('m-ledger-supply') : '', sez_type: t === 'SEZ' ? value('m-ledger-sez') : ''
    };
    if (t === 'Overseas') { out.state = 'Outside India'; out.state_code = '96'; } // never treated as the company's own state
    return out;
  }
  /** What is still missing for the chosen type, or null. */
  function problem(gstin) {
    const t = value('m-ledger-regtype');
    if (NEEDS_GSTIN.includes(t) && !String(gstin || '').trim()) return `A ${t} ledger needs its GSTIN.`;
    if (t === 'SEZ' && !value('m-ledger-sez')) return 'Choose the SEZ classification (unit or developer).';
    if (t === 'Overseas' && (!value('m-ledger-country') || /^india$/i.test(value('m-ledger-country')))) return 'Enter the country (outside India) of this overseas ledger.';
    return null;
  }

  document.addEventListener('change', (e) => { if (e.target && /^m-ledger-(regtype|gstapp)$/.test(e.target.id)) apply(); });
  window.RRELedgerGST = { reset, fill, values, problem, apply };
})();
