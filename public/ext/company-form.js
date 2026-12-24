/**
 * RRE Tally — the company-creation form used on every screen that creates a company (after registering, "Request a new company",
 * and "Create a new company" inside the application, desktop and web alike).
 * Everything is on this one screen: company information, the complete registered address, and the country-based accounting setup.
 * Choosing a country fills in its currency, tax system (with its parts, rates and how tax is worked out), the tax registration field,
 * the postal-code rule, the state list, the financial year and the date and number formats. The person can review and change the
 * editable settings, then see a summary of everything before saving. The server checks it all again (core/countryProfile.js).
 *   const form = await RRECompanyForm.mount(element, { name: 'Prefilled name' });
 *   const problem = form.validate();   // text of the first problem, or ''
 *   if (await form.review()) { ... send form.values() ... }   // the summary; false when the person goes back to edit
 */
(function () {
  'use strict';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let countries = null; const profiles = new Map();
  const getJson = (u) => fetch(u, { cache: 'no-store' }).then((r) => r.json()).then((j) => { if (j.success === false) throw new Error(j.error || 'Not available'); return j.data; });
  const loadCountries = () => countries || (countries = getJson('/api/auth/countries').catch((e) => { countries = null; throw e; }));
  const loadProfile = (code) => profiles.get(code) || (profiles.set(code, getJson('/api/auth/country-profile/' + code).catch((e) => { profiles.delete(code); throw e; })), profiles.get(code));
  let seq = 0;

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
.rcf input, .rcf select, .rcf textarea { width: 100%; box-sizing: border-box; padding: 8px 10px; border-radius: 8px; border: 1px solid rgba(127,127,127,.45); background: rgba(255,255,255,.96); color: #111827; font: inherit; font-weight: 500; }
.rcf textarea { min-height: 56px; resize: vertical; }
.rcf input:focus, .rcf select:focus, .rcf textarea:focus { outline: 2px solid rgba(37,99,235,.45); border-color: #2563eb; }
.rcf .hint { font-size: 11px; font-weight: 500; opacity: .75; }
.rcf .tax { border-radius: 8px; padding: 8px 10px; font-size: 12px; line-height: 1.45; }
.rcf .tax.ok { background: rgba(16,185,129,.12); border: 1px solid rgba(16,185,129,.45); }
.rcf .tax.none { background: rgba(100,116,139,.12); border: 1px solid rgba(100,116,139,.45); }
.rcf .tax.no { background: rgba(245,158,11,.14); border: 1px solid rgba(245,158,11,.55); }
.rcf .tax h4 { margin: 0 0 4px; font-size: 13px; } .rcf .tax ul { margin: 4px 0; padding-left: 18px; } .rcf .tax p { margin: 4px 0 0; }
.rcf .chk { display: flex; align-items: center; gap: 8px; font-weight: 600; }
.rcf .chk input[type=checkbox] { width: 16px !important; height: 16px !important; padding: 0 !important; accent-color: #2563eb; appearance: auto !important; -webkit-appearance: checkbox !important; opacity: 1 !important; position: static !important; display: inline-block !important; flex: none; background: #fff !important; }
.rcf .rates { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; } .rcf .rates span { border: 1px solid rgba(127,127,127,.4); border-radius: 999px; padding: 1px 8px; font-weight: 700; font-size: 11px; }
.rcf-review { display: grid; gap: 10px; font-size: 13px; text-align: left; }
.rcf-review h3 { margin: 0; font-size: 15px; } .rcf-review section { border: 1px solid rgba(127,127,127,.3); border-radius: 10px; padding: 8px 12px; }
.rcf-review h4 { margin: 0 0 4px; font-size: 11px; letter-spacing: .06em; text-transform: uppercase; opacity: .75; }
.rcf-review dl { margin: 0; display: grid; grid-template-columns: 38% 1fr; gap: 3px 10px; } .rcf-review dt { opacity: .7; } .rcf-review dd { margin: 0; font-weight: 600; white-space: pre-line; word-break: break-word; }
.rcf-review .acts { display: flex; gap: 8px; flex-wrap: wrap; } .rcf-review button { padding: 8px 14px; border-radius: 8px; border: 1px solid rgba(127,127,127,.5); font: inherit; font-weight: 700; cursor: pointer; background: rgba(255,255,255,.9); color: #111827; }
.rcf-review button.go { background: #2563eb; border-color: #2563eb; color: #fff; }`;
    document.head.appendChild(st);
  }

  async function mount(el, opts = {}) {
    css();
    const uid = 'rcf-c-' + (++seq);
    const id = (k) => el.querySelector(`[data-f="${k}"]`);
    el.innerHTML = `<div class="rcf">
  <fieldset><legend>Company information</legend>
    <label><span>Company name <b class="req">*</b></span><input data-f="company_name" maxlength="80" autocomplete="organization" placeholder="Registered name of the business"></label>
    <div class="row"><label><span>Business / industry type <b class="req">*</b></span><select data-f="business_type"><option value="">Choose…</option></select></label>
      <label><span>Business registration number <span class="hint">(where applicable)</span></span><input data-f="business_reg_no" maxlength="30" placeholder="Company / trade licence number"></label></div>
    <div class="row"><label><span>Business e-mail</span><input data-f="business_email" type="email" maxlength="120" autocomplete="email" placeholder="accounts@company.com"></label>
      <label><span>Contact number</span><input data-f="business_phone" type="tel" maxlength="30" autocomplete="tel" placeholder="+91 98765 43210"></label></div>
    <label><span>Website <span class="hint">(optional)</span></span><input data-f="website" maxlength="120" autocomplete="url" placeholder="www.company.com"></label>
  </fieldset>
  <fieldset><legend>Registered address</legend>
    <label><span>Country <b class="req">*</b></span><input data-f="country_name" list="${uid}" autocomplete="off" placeholder="Click to see all countries, or type to search"><datalist id="${uid}"></datalist><input data-f="country_code" type="hidden" value="IN"></label>
    <label><span>Address Line 1 <b class="req">*</b></span><input data-f="address_line1" maxlength="100" autocomplete="address-line1" placeholder="Flat / office, building name"></label>
    <label><span>Address Line 2</span><input data-f="address_line2" maxlength="100" autocomplete="address-line2" placeholder="Landmark, locality (optional)"></label>
    <div class="row"><label><span>Building / house number</span><input data-f="building_no" maxlength="40"></label><label><span>Street / road</span><input data-f="street" maxlength="80" autocomplete="street-address"></label></div>
    <div class="row"><label><span>Area / district</span><input data-f="area" maxlength="80"></label><label><span>City / town <b class="req">*</b></span><input data-f="city" maxlength="60" autocomplete="address-level2"></label></div>
    <div class="row one"><label><span><span data-f="state_label">State</span> <b class="req" data-f="state_req">*</b></span><span data-f="state_box"></span></label></div>
    <div class="row one"><label><span><span data-f="pin_label">PIN code</span> <b class="req" data-f="pin_req">*</b></span><input data-f="pin_code" maxlength="12" autocomplete="postal-code"><span class="hint" data-f="pin_hint"></span></label></div>
    <label><span>Registered office address <span class="hint">(only if different from the above)</span></span><textarea data-f="registered_office" maxlength="250" rows="2"></textarea></label>
  </fieldset>
  <fieldset><legend>Currency, tax and formats — set by the country, editable</legend>
    <div class="row"><label><span>Currency</span><input data-f="currency_name" disabled></label><label><span>Currency symbol</span><input data-f="currency_symbol" maxlength="6"><span class="hint">You can change the symbol shown on screens and invoices.</span></label></div>
    <div data-f="tax_box"></div>
    <div class="row" data-f="reg_row"><label><span data-f="reg_label">Tax registration</span><input data-f="tax_reg_no" maxlength="20" autocapitalize="characters"><span class="hint" data-f="reg_hint"></span></label>
      <label data-f="pan_row"><span>PAN <span class="hint">(optional)</span></span><input data-f="pan" maxlength="10" autocapitalize="characters"></label></div>
    <div class="row"><label><span>Financial year starts</span><input data-f="financial_year_from" type="date"></label>
      <label><span>Date format</span><select data-f="date_format"></select></label></div>
    <div class="hint" data-f="num_example"></div>
  </fieldset>
</div><div class="rcf-review" data-f="review" style="display:none"></div>`;
    if (opts.name) id('company_name').value = opts.name;
    let list = [];
    try { list = await loadCountries(); } catch (e) { el.querySelector('.rcf').insertAdjacentHTML('afterbegin', '<div class="tax no">The country list could not be loaded. Check the connection and open this screen again.</div>'); }
    const dl = el.querySelector('datalist'), nameBox = id('country_name'), codeBox = id('country_code');
    list.forEach((c) => { const o = document.createElement('option'); o.value = c.name; dl.appendChild(o); });
    const byName = (n) => list.find((c) => c.name.toLowerCase() === String(n).trim().toLowerCase());
    const byCode = (c) => list.find((x) => x.code === c);
    codeBox.value = opts.country || 'IN'; if (byCode(codeBox.value)) nameBox.value = byCode(codeBox.value).name;
    let prof = null;

    async function applyCountry() {
      const code = codeBox.value; if (!code) return;
      let p; try { p = await loadProfile(code); } catch (e) { return; }
      if (codeBox.value !== code) return; // changed again meanwhile
      prof = p;
      if (id('business_type').options.length <= 1) p.business_types.forEach((t) => id('business_type').add(new Option(t, t)));
      // state: a list where the country has one (India, UAE, USA, Canada, Australia ...), typed elsewhere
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
        id('tax_box').innerHTML = `<div class="tax none"><h4>No applicable tax</h4><p>${esc(p.name)} has no general tax on business transactions. No tax is added to sales or purchases.${t.note ? ' ' + esc(t.note) : ''}</p></div>`;
      } else {
        const ref = (t.reference_rates || []).length ? `<p><b>Rates on file (reference only, not verified, not used for calculation):</b></p><div class="rates">${t.reference_rates.map((r) => `<span>${esc(r.category)} ${esc(r.rate)}%</span>`).join('')}</div>` : (t.jurisdictions ? '<p>The rate depends on the state, county and city; none is loaded.</p>' : '');
        id('tax_box').innerHTML = `<div class="tax no"><h4>Tax Configuration Pending</h4><p><b>${esc(p.name)}:</b> ${esc(t.regime || 'local tax')}</p><p>${esc(t.method)}</p>${t.note ? `<p>${esc(t.note)}</p>` : ''}${ref}</div>`;
      }
      const reg = t.registration;
      id('reg_row').style.display = reg ? '' : 'none';
      if (reg) { id('reg_label').textContent = reg.label + ' (optional)'; id('reg_hint').textContent = `${reg.help} ${reg.example ? 'Example: ' + reg.example : ''}`; id('tax_reg_no').placeholder = reg.example; }
      id('pan_row').style.display = t.pan ? '' : 'none';
      id('financial_year_from').value = p.fy_start;
      const df = id('date_format'); df.innerHTML = '';
      p.date_formats.forEach((f) => df.add(new Option(f === 'DD-MMM-YYYY' ? 'DD-MMM-YYYY (1-Apr-2026)' : f, f)));
      df.value = p.date_format;
    }
    // searchable country box: typing a name (or picking from the list) sets the code; the hidden code field can also be set directly
    const fromName = () => { const c = byName(nameBox.value); if (c && c.code !== codeBox.value) { codeBox.value = c.code; applyCountry(); } };
    nameBox.addEventListener('input', fromName); nameBox.addEventListener('change', fromName);
    nameBox.addEventListener('focus', () => { nameBox.select(); });
    nameBox.addEventListener('blur', () => { const c = byCode(codeBox.value); if (c && !byName(nameBox.value)) nameBox.value = c.name; });
    codeBox.addEventListener('change', () => { const c = byCode(codeBox.value); if (c) nameBox.value = c.name; applyCountry(); });
    await applyCountry();

    const v = (k) => (id(k) ? String(id(k).value || '').trim() : '');
    const api = {
      el,
      values() {
        const te = id('tax_enabled');
        return { company_name: v('company_name'), business_type: v('business_type'), business_reg_no: v('business_reg_no'), business_email: v('business_email'), business_phone: v('business_phone'), website: v('website'),
          address_line1: v('address_line1'), address_line2: v('address_line2'), building_no: v('building_no'), street: v('street'), area: v('area'), city: v('city'), state: v('state'), pin_code: v('pin_code'),
          registered_office: v('registered_office'), country_code: v('country_code'), currency_symbol: v('currency_symbol'), tax_reg_no: v('tax_reg_no').toUpperCase().replace(/\s/g, ''),
          pan: v('pan').toUpperCase(), tax_enabled: te ? te.checked : false, financial_year_from: v('financial_year_from'), date_format: v('date_format'), requested_users: opts.users ? opts.users() : undefined };
      },
      validate() {
        const b = this.values(), p = prof;
        if (b.company_name.length < 2) return 'Enter the company name.';
        if (!b.business_type) return 'Choose the business / industry type.';
        if (b.business_email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(b.business_email)) return 'Enter a valid business e-mail address.';
        if (b.business_phone && !/^\+?[0-9][0-9 ()-]{5,18}[0-9]$/.test(b.business_phone)) return 'Enter a valid contact number (digits, optionally with + and a country code).';
        if (!b.country_code || !p) return 'Choose the country from the list.';
        if (b.address_line1.length < 3) return 'Enter Address Line 1.';
        if (b.city.length < 2) return 'Enter the city or town.';
        if (!b.state && p.state_required) return `Choose the ${p.state_label.toLowerCase()}.`;
        if (p.postal.required && !b.pin_code) return `Enter the ${p.postal.label}.`;
        if (b.pin_code && !new RegExp(p.postal.pattern).test(b.pin_code)) return `${p.postal.label} is not valid${p.postal.help ? ' (' + p.postal.help + ')' : ''}.`;
        const reg = p.tax.registration;
        if (b.tax_reg_no && reg && !new RegExp(reg.pattern).test(b.tax_reg_no)) return `${reg.label} is not valid (${reg.help}).`;
        if (b.tax_reg_no && p.code === 'IN') { const s = p.states.find((x) => x.name === b.state); if (s && s.code && b.tax_reg_no.slice(0, 2) !== s.code) return `The GSTIN must start with ${s.code}, the code of ${s.name}.`; }
        if (!b.financial_year_from) return 'Enter the date the financial year starts.';
        return '';
      },
      focus() { id('company_name').focus(); },
      /** The summary of everything entered. Resolves true to save, false to go back and edit. */
      review() {
        const b = this.values(), p = prof, rv = id('review'), form = el.querySelector('.rcf');
        const row = (k, val) => (val ? `<dt>${esc(k)}</dt><dd>${esc(val)}</dd>` : '');
        const taxLine = p.tax.status === 'implemented' ? (b.tax_enabled ? `${p.tax.name} — calculated` : `${p.tax.name} — switched off`) : p.tax.status === 'none' ? 'No applicable tax' : 'Tax Configuration Pending (no tax calculation)';
        const addr = [b.address_line1, b.address_line2, [b.building_no, b.street].filter(Boolean).join(' '), b.area].filter(Boolean).join('\n');
        rv.innerHTML = `<h3>Review the company before creating it</h3>
          <section><h4>Company</h4><dl>${row('Name', b.company_name)}${row('Business type', b.business_type)}${row('Registration number', b.business_reg_no)}${row('E-mail', b.business_email)}${row('Contact number', b.business_phone)}${row('Website', b.website)}</dl></section>
          <section><h4>Registered address</h4><dl>${row('Address', addr)}${row('City / town', b.city)}${row(p.state_label, b.state)}${row(p.postal.label, b.pin_code)}${row('Country', p.name)}${row('Registered office', b.registered_office)}</dl></section>
          <section><h4>Currency, tax and formats</h4><dl>${row('Currency', `${p.currency.name} (${p.currency.code}) ${b.currency_symbol}`)}${row('Tax', taxLine)}${row(p.tax.registration ? p.tax.registration.label : '', b.tax_reg_no)}${row('PAN', b.pan)}${row('Financial year starts', b.financial_year_from)}${row('Date format', b.date_format)}${row('Number format', p.number_format.example)}</dl></section>
          <div class="acts"><button type="button" class="go" data-f="ok">Confirm and create company</button><button type="button" data-f="back">Go back and edit</button></div>`;
        form.style.display = 'none'; rv.style.display = '';
        rv.scrollIntoView({ block: 'nearest' });
        return new Promise((resolve) => {
          const done = (yes) => { rv.style.display = 'none'; rv.innerHTML = ''; form.style.display = ''; resolve(yes); };
          rv.querySelector('[data-f=ok]').addEventListener('click', () => done(true), { once: true });
          rv.querySelector('[data-f=back]').addEventListener('click', () => done(false), { once: true });
        });
      }
    };
    return api;
  }
  window.RRECompanyForm = { mount };
})();
