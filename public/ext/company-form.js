/**
 * RRE Tally — the company-creation form used on every screen that creates a company (after registering, "Request a new company",
 * and "Create a new company" inside the application).
 * Choosing a country fills in its currency, tax system (with its parts, rates and how tax is worked out), the tax registration field,
 * the financial year and the date format. The person can review and change them before saving. The server checks everything again
 * (core/countryProfile.js), so this screen only helps.
 *   const form = await RRECompanyForm.mount(element, { name: 'Prefilled name' });
 *   const problem = form.validate();   // text of the first problem, or ''
 *   const body = form.values();        // what to send
 */
(function () {
  'use strict';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let countries = null; const profiles = new Map();
  const getJson = (u) => fetch(u, { cache: 'no-store' }).then((r) => r.json()).then((j) => { if (j.success === false) throw new Error(j.error || 'Not available'); return j.data; });
  const loadCountries = () => countries || (countries = getJson('/api/auth/countries').catch((e) => { countries = null; throw e; }));
  const loadProfile = (code) => profiles.get(code) || (profiles.set(code, getJson('/api/auth/country-profile/' + code).catch((e) => { profiles.delete(code); throw e; })), profiles.get(code));

  function css() {
    if (document.getElementById('rcf-css')) return;
    const st = document.createElement('style'); st.id = 'rcf-css';
    st.textContent = `
.rcf { display: grid; gap: 12px; font-size: 13px; color: inherit; text-align: left; }
.rcf fieldset { border: 1px solid rgba(127,127,127,.3); border-radius: 10px; padding: 10px 12px 12px; margin: 0; display: grid; gap: 8px; }
.rcf legend { font-weight: 800; font-size: 11px; letter-spacing: .06em; text-transform: uppercase; padding: 0 6px; opacity: .8; }
.rcf .row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; } .rcf .row.one { grid-template-columns: 1fr; }
@media (max-width: 560px) { .rcf .row { grid-template-columns: 1fr; } }
.rcf label { display: grid; gap: 3px; font-weight: 600; font-size: 12px; }
.rcf label b.req { color: #dc2626; font-weight: 800; }
.rcf input, .rcf select { width: 100%; box-sizing: border-box; padding: 8px 10px; border-radius: 8px; border: 1px solid rgba(127,127,127,.45); background: rgba(255,255,255,.96); color: #111827; font: inherit; font-weight: 500; }
.rcf input:focus, .rcf select:focus { outline: 2px solid rgba(37,99,235,.45); border-color: #2563eb; }
.rcf .hint { font-size: 11px; font-weight: 500; opacity: .75; }
.rcf .tax { border-radius: 8px; padding: 8px 10px; font-size: 12px; line-height: 1.45; }
.rcf .tax.ok { background: rgba(16,185,129,.12); border: 1px solid rgba(16,185,129,.45); }
.rcf .tax.none { background: rgba(100,116,139,.12); border: 1px solid rgba(100,116,139,.45); }
.rcf .tax.no { background: rgba(245,158,11,.14); border: 1px solid rgba(245,158,11,.55); }
.rcf .tax h4 { margin: 0 0 4px; font-size: 13px; } .rcf .tax ul { margin: 4px 0; padding-left: 18px; } .rcf .tax p { margin: 4px 0 0; }
.rcf .chk { display: flex; align-items: center; gap: 8px; font-weight: 600; } .rcf .chk input[type=checkbox] { width: 16px !important; height: 16px !important; padding: 0 !important; accent-color: #2563eb; appearance: auto !important; -webkit-appearance: checkbox !important; opacity: 1 !important; position: static !important; display: inline-block !important; flex: none; background: #fff !important; }
.rcf .rates { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; } .rcf .rates span { border: 1px solid rgba(127,127,127,.4); border-radius: 999px; padding: 1px 8px; font-weight: 700; font-size: 11px; }`;
    document.head.appendChild(st);
  }

  async function mount(el, opts = {}) {
    css();
    const id = (k) => el.querySelector(`[data-f="${k}"]`);
    el.innerHTML = `<div class="rcf">
  <fieldset><legend>Company</legend>
    <label><span>Company name <b class="req">*</b></span><input data-f="company_name" maxlength="80" autocomplete="organization" placeholder="Registered name of the business"></label>
    <label><span>Business type <b class="req">*</b></span><select data-f="business_type"><option value="">Choose…</option></select></label>
  </fieldset>
  <fieldset><legend>Registered address</legend>
    <label><span>Address Line 1 <b class="req">*</b></span><input data-f="address_line1" maxlength="100" autocomplete="address-line1" placeholder="Building / door no., street"></label>
    <label><span>Address Line 2 <b class="req">*</b></span><input data-f="address_line2" maxlength="100" autocomplete="address-line2" placeholder="Area, landmark"></label>
    <div class="row"><label><span>City <b class="req">*</b></span><input data-f="city" maxlength="60" autocomplete="address-level2"></label>
      <label><span>Country <b class="req">*</b></span><select data-f="country_code" autocomplete="country"></select></label></div>
    <div class="row one"><label><span><span data-f="state_label">State</span> <b class="req" data-f="state_req">*</b></span><span data-f="state_box"></span></label></div>
    <div class="row one"><label><span><span data-f="pin_label">PIN code</span> <b class="req" data-f="pin_req">*</b></span><input data-f="pin_code" maxlength="12" autocomplete="postal-code"><span class="hint" data-f="pin_hint"></span></label></div>
  </fieldset>
  <fieldset><legend>Currency and tax</legend>
    <div class="row"><label>Currency<input data-f="currency_name" disabled></label><label>Currency symbol<input data-f="currency_symbol" maxlength="6"><span class="hint">You can change the symbol shown on screens and invoices.</span><span class="hint" data-f="num_example"></span></label></div>
    <div data-f="tax_box"></div>
    <div class="row" data-f="reg_row"><label><span data-f="reg_label">Tax registration</span><input data-f="tax_reg_no" maxlength="20" autocapitalize="characters"><span class="hint" data-f="reg_hint"></span></label>
      <label data-f="pan_row">PAN <span class="hint">(optional)</span><input data-f="pan" maxlength="10" autocapitalize="characters"></label></div>
    <div class="row"><label>Financial year starts<input data-f="financial_year_from" type="date"></label>
      <label>Date format<select data-f="date_format"></select></label></div>
  </fieldset>
</div>`;
    if (opts.name) id('company_name').value = opts.name;
    let list = [];
    try { list = await loadCountries(); } catch (e) { el.querySelector('.rcf').insertAdjacentHTML('afterbegin', '<div class="tax no">The country list could not be loaded. Check the connection and open this screen again.</div>'); }
    const sel = id('country_code');
    list.forEach((c) => sel.add(new Option(c.name, c.code)));
    sel.value = opts.country || 'IN';
    let prof = null;

    async function applyCountry() {
      const code = sel.value; if (!code) return;
      let p; try { p = await loadProfile(code); } catch (e) { return; }
      if (sel.value !== code) return; // changed again meanwhile
      prof = p;
      if (id('business_type').options.length <= 1) p.business_types.forEach((t) => id('business_type').add(new Option(t, t)));
      // state: a list for India (states and union territories) and the UAE (emirates), typed elsewhere
      id('state_label').textContent = p.state_label; id('state_req').style.display = p.state_required ? '' : 'none';
      const old = id('state') ? id('state').value : '';
      id('state_box').innerHTML = p.states ? `<select data-f="state"><option value="">Choose…</option>${p.states.map((s) => `<option value="${esc(s.name)}">${esc(s.name)}${s.code ? ' (' + esc(s.code) + ')' : ''}</option>`).join('')}</select>` : '<input data-f="state" maxlength="60" autocomplete="address-level1">';
      if (old && (!p.states || p.states.some((s) => s.name === old))) id('state').value = old;
      id('pin_label').textContent = p.postal.label; id('pin_req').style.display = p.postal.required ? '' : 'none';
      id('pin_hint').textContent = p.postal.help || ''; id('pin_code').placeholder = p.code === 'IN' ? '6-digit PIN code' : '';
      id('currency_name').value = `${p.currency.name} (${p.currency.code})`; id('currency_symbol').value = p.currency.symbol; id('num_example').textContent = `Number format: ${p.number_format.example}`;
      const t = p.tax;
      if (t.system === 'GST' || t.system === 'VAT') {
        id('tax_box').innerHTML = `<div class="tax ok"><h4>${esc(t.name)}</h4><ul>${t.components.map((c) => `<li><b>${esc(c.code)}</b> — ${esc(c.name)}: ${esc(c.when)}</li>`).join('')}</ul>
          <div class="rates">${t.rates.map((r) => `<span>${esc(r)}%</span>`).join('')}</div><p>${esc(t.rates_note || '')}</p><p><b>How it is worked out:</b> ${esc(t.method)}</p>
          <label class="chk" style="margin-top:6px"><input type="checkbox" data-f="tax_enabled" checked> Calculate ${esc(t.system)} for this company</label></div>`;
      } else if (t.system === 'NONE') {
        id('tax_box').innerHTML = `<div class="tax none"><h4>No applicable tax</h4><p>${esc(p.name)} has no general tax on business transactions. No tax is added to sales or purchases.</p></div>`;
      } else {
        const ref = (t.reference_rates || []).length ? `<p><b>Rates on file (reference only, not verified, not used for calculation):</b></p><div class="rates">${t.reference_rates.map((r) => `<span>${esc(r.category)} ${esc(r.rate)}%</span>`).join('')}</div>` : (t.jurisdictions ? '<p>The rate depends on the state, county and city; none is loaded.</p>' : '');
        id('tax_box').innerHTML = `<div class="tax no"><h4>Tax Configuration Pending</h4><p><b>${esc(p.name)}:</b> ${esc(t.regime || 'local tax')}</p><p>${esc(t.method)}</p>${t.note ? `<p>${esc(t.note)}</p>` : ''}${ref}</div>`;
      }
      const reg = t.registration;
      id('reg_row').style.display = reg ? '' : 'none';
      if (reg) { id('reg_label').textContent = reg.label + ' (optional)'; id('reg_hint').textContent = `${reg.help} Example: ${reg.example}`; id('tax_reg_no').placeholder = reg.example; }
      id('pan_row').style.display = t.pan ? '' : 'none';
      id('financial_year_from').value = p.fy_start;
      const df = id('date_format'); df.innerHTML = '';
      p.date_formats.forEach((f) => df.add(new Option(f === 'DD-MMM-YYYY' ? 'DD-MMM-YYYY (1-Apr-2026)' : f, f)));
      df.value = p.date_format;
    }
    sel.addEventListener('change', applyCountry);
    await applyCountry();

    const v = (k) => (id(k) ? String(id(k).value || '').trim() : '');
    return {
      el,
      values() {
        const te = id('tax_enabled');
        return { company_name: v('company_name'), business_type: v('business_type'), address_line1: v('address_line1'), address_line2: v('address_line2'), city: v('city'),
          state: v('state'), pin_code: v('pin_code'), country_code: v('country_code'), currency_symbol: v('currency_symbol'), tax_reg_no: v('tax_reg_no').toUpperCase().replace(/\s/g, ''),
          pan: v('pan').toUpperCase(), tax_enabled: te ? te.checked : false, financial_year_from: v('financial_year_from'), date_format: v('date_format'), requested_users: opts.users ? opts.users() : undefined };
      },
      validate() {
        const b = this.values(), p = prof;
        if (b.company_name.length < 2) return 'Enter the company name.';
        if (!b.business_type) return 'Choose the business type.';
        if (b.address_line1.length < 3) return 'Enter Address Line 1.';
        if (b.address_line2.length < 3) return 'Enter Address Line 2.';
        if (b.city.length < 2) return 'Enter the city.';
        if (!b.country_code || !p) return 'Choose the country.';
        if (!b.state && p.state_required) return `Choose the ${p.state_label.toLowerCase()}.`;
        if (p.postal.required && !b.pin_code) return `Enter the ${p.postal.label}.`;
        if (b.pin_code && !new RegExp(p.postal.pattern).test(b.pin_code)) return `${p.postal.label} is not valid${p.postal.help ? ' (' + p.postal.help + ')' : ''}.`;
        const reg = p.tax.registration;
        if (b.tax_reg_no && reg && !new RegExp(reg.pattern).test(b.tax_reg_no)) return `${reg.label} is not valid (${reg.help}).`;
        if (b.tax_reg_no && p.code === 'IN') { const s = p.states.find((x) => x.name === b.state); if (s && s.code && b.tax_reg_no.slice(0, 2) !== s.code) return `The GSTIN must start with ${s.code}, the code of ${s.name}.`; }
        if (!b.financial_year_from) return 'Enter the date the financial year starts.';
        return '';
      },
      focus() { id('company_name').focus(); }
    };
  }
  window.RRECompanyForm = { mount };
})();
