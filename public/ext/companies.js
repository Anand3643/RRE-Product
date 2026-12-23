/**
 * RRE Tally — Multiple companies: list, switch and create, from a "Companies" button beside the company name.
 * Each company has its own data. Switching signs everyone out (sessions belong to one company).
 */
(function () {
  'use strict';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const base = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api');
  const $ = (id) => document.getElementById(id);

  async function call(path, opts = {}) {
    const res = await fetch(`${base()}/companies${path}`, { ...opts, headers: { ...(opts.headers || {}), ...(opts.body ? { 'Content-Type': 'application/json' } : {}) } });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.success === false) throw new Error(j.error || `Request failed (${res.status})`);
    return j.data;
  }
  const msg = (html, cls) => { const el = $('co-msg'); if (el) { el.className = 'text-[11px] ' + (cls || 'text-slate-600'); el.innerHTML = html; } };

  async function render() {
    const box = $('co-list'); if (!box) return;
    try {
      const d = await call('');
      box.innerHTML = d.companies.map((c) => `
        <div class="flex items-center justify-between border ${c.active ? 'border-emerald-400 bg-emerald-50' : 'border-slate-200 bg-white'} rounded p-2">
          <div><strong>${esc(c.name)}</strong> <span class="text-slate-500">· No. ${esc(c.number)}${c.created_at ? ' · created ' + esc(c.created_at.slice(0, 10)) : ''}</span>
            ${c.active ? '<span class="ml-1 px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[9px] font-bold">OPEN NOW</span>' : ''}
            ${c.status && c.status !== 'APPROVED' ? `<span class="ml-1 px-1.5 py-0.5 rounded bg-amber-500 text-white text-[9px] font-bold">${esc(c.status.replace('_', ' '))}</span>` : ''}</div>
          ${c.active ? '' : `<button type="button" data-switch="${esc(c.number)}" data-name="${esc(c.name)}" class="px-2 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded font-bold">Switch to this company</button>`}
        </div>`).join('');
      box.querySelectorAll('[data-switch]').forEach((b) => b.addEventListener('click', () => doSwitch(b.dataset.switch, b.dataset.name)));
      $('co-create-card').classList.toggle('hidden', !d.can_create);
    } catch (e) { box.innerHTML = `<div class="text-red-700">${esc(e.message)}</div>`; }
  }

  const authOn = () => window.__RRE_AUTH_ENABLED === true;

  async function doSwitch(number, name) {
    const warn = authOn()
      ? `Open "${name}"?\n\nEveryone using RRE Tally on this computer is signed out and must sign in to that company. Your data in the current company is not changed.`
      : `Open "${name}"?\n\nYour data in the current company is not changed.`;
    if (!confirm(warn)) return;
    msg('Switching…');
    try {
      await call('/switch', { method: 'POST', body: JSON.stringify({ number }) });
      try { localStorage.removeItem('tally_user_session'); localStorage.removeItem('tally_cached_users'); } catch (e) { /* ignore */ }
      window.location.reload();
    } catch (e) { msg(esc(e.message), 'text-red-700'); }
  }

  async function create() {
    const g = (id) => ($(id) ? $(id).value : '');
    msg('Creating the company…');
    try {
      const country = window.RRECountry && window.RRECountry.selected($('co-country-box'));
      if (window.RRECountry && !country) return msg('Choose a country from the list.', 'text-red-700');
      const payload = { country_code: country ? country.code : undefined, name: g('co-name'), address_line1: g('co-addr1').trim(), address_line2: g('co-addr2').trim(), financial_year_from: g('co-fy') || undefined, state: g('co-state') || undefined, state_code: g('co-state-code') || undefined,
        gstin: g('co-gstin') || undefined, contact_email: g('co-email') || undefined, contact_phone: g('co-phone') || undefined, requested_users: parseInt(g('co-users'), 10) || undefined };
      if (g('co-name').trim().length < 2) return msg('Enter the company name.', 'text-red-700');
      if (!payload.address_line1) return msg('Enter Address Line 1.', 'text-red-700');
      if (!payload.address_line2) return msg('Enter Address Line 2.', 'text-red-700');
      if (!g('co-user').trim() || !g('co-pass')) return msg('Enter the administrator username and password for the new company.', 'text-red-700');
      if (g('co-pass') !== g('co-pass2')) return msg('The two passwords are not the same.', 'text-red-700');
      Object.assign(payload, { owner_username: g('co-user').trim(), owner_full_name: g('co-fullname') || undefined, owner_password: g('co-pass') });
      const r = await call('', { method: 'POST', body: JSON.stringify(payload) });
      ['co-name', 'co-addr1', 'co-addr2', 'co-gstin', 'co-email', 'co-phone', 'co-user', 'co-fullname', 'co-pass', 'co-pass2'].forEach((id) => { if ($(id)) $(id).value = ''; });
      if (r.status === 'PENDING_APPROVAL') { // the RRE administrator decides first: nothing to open yet
        msg(`Request ${esc(r.request_no)} sent for "${esc(r.name)}" (No. ${esc(r.number)}). It is waiting for approval by the RRE administrator; you will see its status here and it can be used as soon as it is approved.`, 'text-amber-700');
        render(); return;
      }
      msg(`Created "${esc(r.name)}" (No. ${esc(r.number)}). Use "Switch to this company" to open it, then sign in as "${esc(r.credentials.username)}" with the password you chose.`, 'text-emerald-700');
      render();
      // the features of the new company, then it is opened
      const open = () => doSwitch(r.number, r.name);
      const features = () => (window.RRECompanyFeatures ? window.RRECompanyFeatures.open({ number: r.number, name: r.name, done: open }) : open());
      features();
    } catch (e) { msg(esc(e.message), 'text-red-700'); }
  }

  function openModal() {
    let m = $('companiesModal');
    if (!m) {
      m = document.createElement('div');
      m.id = 'companiesModal'; m.className = 'modal-backdrop hidden';
      m.innerHTML = `
        <div class="bg-white rounded-xl shadow-2xl max-w-2xl w-full border border-slate-300 overflow-hidden text-xs">
          <div class="bg-[#1f3a52] text-white px-5 py-3 font-bold flex justify-between items-center"><span>Companies</span><button type="button" id="co-close" class="text-slate-300 hover:text-white">✕</button></div>
          <div class="p-5 space-y-3 max-h-[75vh] overflow-y-auto">
            <div class="text-slate-600">Each company keeps its own books, backups and settings.</div>
            <div id="co-list" class="space-y-1.5"></div>
            <div id="co-create-card" class="border border-slate-200 rounded-lg p-3 bg-slate-50 space-y-2">
              <div class="font-bold text-slate-800">Create a new company</div>
              <div class="grid grid-cols-2 gap-2">
                <input id="co-name" maxlength="80" placeholder="Company name" class="border border-slate-300 rounded p-1.5 bg-white col-span-2">
                <div class="col-span-2" id="co-country-box"></div>
                <input id="co-addr1" maxlength="100" placeholder="Address Line 1 *" class="border border-slate-300 rounded p-1.5 bg-white col-span-2">
                <input id="co-addr2" maxlength="100" placeholder="Address Line 2 *" class="border border-slate-300 rounded p-1.5 bg-white col-span-2">
                <label class="text-[10px] text-slate-500">Financial year starts<input id="co-fy" type="date" class="w-full border border-slate-300 rounded p-1.5 bg-white"></label>
                <input id="co-gstin" maxlength="15" placeholder="GSTIN (optional)" class="border border-slate-300 rounded p-1.5 bg-white font-mono self-end">
                <input id="co-email" type="email" maxlength="120" placeholder="Contact e-mail (optional)" class="border border-slate-300 rounded p-1.5 bg-white">
                <input id="co-phone" maxlength="30" placeholder="Contact phone (optional)" class="border border-slate-300 rounded p-1.5 bg-white">
                <input id="co-users" type="number" min="1" max="500" value="5" title="How many people will use this company" placeholder="Number of users" class="border border-slate-300 rounded p-1.5 bg-white">
                <input id="co-state" placeholder="State (default Tamil Nadu)" class="border border-slate-300 rounded p-1.5 bg-white"><input id="co-state-code" maxlength="2" placeholder="State code (33)" class="border border-slate-300 rounded p-1.5 bg-white">
                <input id="co-user" maxlength="30" placeholder="Administrator username" class="border border-slate-300 rounded p-1.5 bg-white"><input id="co-fullname" maxlength="80" placeholder="Administrator full name" class="border border-slate-300 rounded p-1.5 bg-white">
                <input id="co-pass" type="password" autocomplete="new-password" maxlength="100" placeholder="Password (10+, letters and numbers)" class="border border-slate-300 rounded p-1.5 bg-white"><input id="co-pass2" type="password" autocomplete="new-password" maxlength="100" placeholder="Confirm password" class="border border-slate-300 rounded p-1.5 bg-white">
              </div>
              <button type="button" id="co-create" class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded font-bold">Create company</button>
              <div class="text-[10px] text-slate-500">The new company starts with clean books. Creating it does not change the company you are in.</div>
            </div>
            <div id="co-msg" class="text-[11px]"></div>
          </div>
        </div>`;
      document.body.appendChild(m);
      m.addEventListener('click', (e) => { if (e.target === m) m.classList.add('hidden'); });
      $('co-close').addEventListener('click', () => m.classList.add('hidden'));
      $('co-create').addEventListener('click', create);
      const fy = $('co-fy'); const n = new Date(); fy.value = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`; // the period starts on the day the company is created
      if (window.RRECountry) window.RRECountry.mount($('co-country-box'), (k) => {
        fy.value = window.RRECountry.fyStart(k);
        ['co-gstin', 'co-state-code'].forEach((id) => { $(id).classList.toggle('hidden', k.code !== 'IN'); $(id).value = ''; });
        $('co-state').placeholder = k.code === 'IN' ? 'State (default Tamil Nadu)' : 'State / region (optional)';
      });
    }
    m.classList.remove('hidden'); msg(''); render();
  }

  function inject() {
    const nameEl = $('top-company-name');
    if (!nameEl || $('btn-companies')) return;
    const b = document.createElement('button');
    b.id = 'btn-companies'; b.type = 'button';
    b.className = 'ml-2 px-2 py-0.5 bg-slate-700 hover:bg-slate-600 text-slate-200 border border-slate-500 rounded text-[10px] font-bold';
    b.title = 'Switch or create companies';
    b.textContent = '⇄ Companies';
    b.addEventListener('click', openModal);
    nameEl.insertAdjacentElement('afterend', b);
    refreshNumber();
  }

  // The top bar has a fixed "(No: 100000)"; show the real number of the company that is open
  async function refreshNumber() {
    try {
      const j = await (await fetch(`${base()}/gateway/info`)).json();
      const num = j && j.data && j.data.company && j.data.company.company_number;
      if (num && $('top-company-number')) $('top-company-number').textContent = `(No: ${num})`;
    } catch (e) { /* cosmetic only */ }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', inject); else inject();
})();
