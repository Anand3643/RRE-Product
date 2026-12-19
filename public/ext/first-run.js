/**
 * RRE Tally — first start of a new installation: a welcome screen where the person creates their own company, and the installed version.
 * It is shown on every start until the company has its own name (while the books are still untouched).
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  async function json(url, options) { try { return await (await fetch(url, options)).json(); } catch (e) { return null; } }

  const fyStart = () => { const n = new Date(); return `${n.getFullYear() - (n.getMonth() < 3 ? 1 : 0)}-04-01`; };
  const input = (name, label, attrs = '', value = '') => `<label class="block font-bold text-slate-700">${label}<input name="${name}" value="${value}" ${attrs} class="w-full border border-slate-300 rounded p-1.5 font-normal"></label>`;

  function welcome() {
    const m = document.createElement('div');
    m.id = 'welcomeModal'; m.className = 'modal-backdrop'; m.setAttribute('data-rre-nodirty', '');
    m.innerHTML = `
      <div class="bg-white rounded-lg shadow-2xl max-w-2xl w-full border border-slate-300 overflow-hidden text-xs">
        <div class="bg-[#1f3a52] text-white px-5 py-3 font-bold">Welcome — create your company</div>
        <form id="welcome-form" class="p-5 space-y-3 max-h-[80vh] overflow-auto" autocomplete="off">
          <div class="text-slate-600">Enter your own business details. These books are new and empty, with the standard accounting groups ready. You can change the details later with F3.</div>
          <div class="grid grid-cols-2 gap-3">
            ${input('name', 'Company name *', 'required minlength="2" maxlength="80"')}${input('formal_name', 'Mailing name', 'maxlength="120"')}
            <label class="block font-bold text-slate-700 col-span-2">Address<textarea name="address" rows="2" class="w-full border border-slate-300 rounded p-1.5 font-normal"></textarea></label>
            <div class="col-span-2" id="welcome-country"></div>
            ${input('state', 'State / region *', 'required')}
            ${input('state_code', 'GST state code', 'maxlength="2" pattern="[0-9]{2}" title="Two digits"')}${input('pin_code', 'PIN code', 'maxlength="10"')}
            ${input('financial_year_from', 'Financial year from *', 'type="date" required', fyStart())}${input('books_beginning_from', 'Books beginning from *', 'type="date" required', fyStart())}
            ${input('gstin', 'GSTIN (if registered)', 'maxlength="15"')}${input('pan', 'PAN', 'maxlength="10"')}
            ${input('phone', 'Phone', 'maxlength="40"')}${input('email', 'E-mail', 'type="email" maxlength="120"')}
            ${input('website', 'Website', 'maxlength="120"')}
          </div>
          <div id="welcome-msg" class="text-red-700"></div>
          <div class="flex justify-end border-t border-slate-200 pt-3">
            <button type="submit" id="welcome-save" class="px-4 py-1.5 bg-[#1f3a52] text-white rounded font-bold">Create company</button>
          </div>
        </form>
      </div>`;
    document.body.appendChild(m);
    const form = $('welcome-form');
    const say = (t) => { $('welcome-msg').textContent = t; };
    if (window.RRECountry) window.RRECountry.mount($('welcome-country'), (k) => {
      const india = k.code === 'IN';
      ['state_code', 'gstin', 'pan', 'pin_code'].forEach((n) => { form[n].closest('label').classList.toggle('hidden', !india && n !== 'pin_code'); if (!india) form[n].value = ''; });
      form.state.required = india;
      form.financial_year_from.value = form.books_beginning_from.value = window.RRECountry.fyStart(k);
    });
    // Esc must not skip it: the books need the person's own company before work starts
    window.addEventListener('keydown', function keep(e) { if (!document.body.contains(m)) return window.removeEventListener('keydown', keep, true); if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
    form.gstin.addEventListener('input', () => { const g = form.gstin.value.trim(); if (/^\d{2}/.test(g) && !form.state_code.value) form.state_code.value = g.slice(0, 2); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const v = Object.fromEntries([...new FormData(form)].map(([k, x]) => [k, String(x).trim()]));
      v.gstin = v.gstin.toUpperCase(); v.pan = v.pan.toUpperCase();
      if (v.name.length < 2) return say('Enter your company name.');
      if (v.gstin && !/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(v.gstin)) return say('The GSTIN format is not valid.');
      if (v.books_beginning_from < v.financial_year_from) return say('Books cannot begin before the financial year starts.');
      const chosen = window.RRECountry && window.RRECountry.selected($('welcome-country'));
      if (!chosen) return say('Choose your country from the list.');
      const { phone, email, website, ...company } = v;
      const country = chosen.name;
      company.formal_name = company.formal_name || company.name;
      if (!company.state_code) delete company.state_code;
      const post = (url, method, body) => json(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      $('welcome-save').disabled = true; say('');
      const set = await post('/api/currency/country', 'PUT', { country_code: chosen.code });
      if (!set || !set.success) { $('welcome-save').disabled = false; return say(`The country could not be saved: ${(set || {}).error || 'no answer from the application'}`); }
      const saved = await post('/api/company/update', 'POST', company);
      const extra = saved && saved.success ? await post('/api/print/company-extra', 'PUT', { country, phone, email, website }) : null;
      if (!extra || !extra.success) { $('welcome-save').disabled = false; return say(`The company could not be saved: ${(extra || saved || {}).error || 'no answer from the application'}`); }
      m.remove();
      try {
        // with sign-in off, the new company first gets its administrator; the features follow
        if (window.__RRE_AUTH_ENABLED === true) sessionStorage.setItem('rre-show-features', '1'); else sessionStorage.setItem('rre-new-admin', company.name);
      } catch (err) { /* the features are also under Company > Features */ }
      location.reload();
    });
    form.name.focus();
  }

  async function start() {
    const v = await json('/api/system/update-status');
    const el = $('update-current-ver');
    if (el && v && v.current_version) el.textContent = `Release 5.0 (v${v.current_version})`;

    const info = await json('/api/gateway/info');
    const d = info && info.data;
    if (!d || !d.company || d.company.name !== 'My Company' || !d.is_clean_slate) return; // only an untouched new company
    for (let i = 0; i < 40 && !(appState.currentUser && appState.company && appState.currentView !== 'view-login'); i++) await new Promise((r) => setTimeout(r, 250));
    if (!appState.currentUser || appState.currentView === 'view-login') return;
    welcome();
  }
  if (document.readyState === 'complete') start(); else window.addEventListener('load', start);
})();
