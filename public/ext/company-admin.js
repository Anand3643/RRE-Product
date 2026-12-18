/**
 * RRE Tally — company administration: turning sign-in on, the one-time login details of a company's administrator,
 * the administrator's dashboard, user roles, and the online access options of the Company menu.
 * Everything that matters is checked by the server; these are only its screens.
 */
(function () {
  'use strict';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (id) => document.getElementById(id);
  const LABEL = { Owner: 'Company Admin', 'Data Entry': 'Data Entry Operator' };
  const label = (r) => LABEL[r] || r;
  const authOn = () => window.__RRE_AUTH_ENABLED === true;
  const field = 'w-full border border-slate-300 rounded p-1.5 bg-white font-normal';
  const btn = 'px-3 py-1.5 rounded font-bold border border-slate-300 bg-slate-100 hover:bg-slate-200 text-slate-800';
  const pri = 'px-3 py-1.5 rounded font-bold bg-[#1f3a52] text-white';
  const when = (s) => { if (!s) return 'Never'; const d = new Date(String(s).includes('T') ? s : String(s).replace(' ', 'T') + 'Z'); return isNaN(d) ? String(s) : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }); };

  async function api(method, path, body) {
    const res = await fetch('/api' + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.success === false) throw new Error(j.error || `Request failed (${res.status})`);
    return j.data;
  }

  const close = () => { const m = $('companyAdminModal'); if (m) m.remove(); };
  /** One window at a time. keep: it cannot be closed by Esc or a click outside (login details not yet noted). */
  function modal(title, html, keep) {
    close();
    const m = document.createElement('div');
    m.id = 'companyAdminModal'; m.className = 'modal-backdrop'; m.setAttribute('data-rre-nodirty', '');
    m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-label', title);
    m.style.zIndex = '96';
    m.innerHTML = `<div class="bg-white rounded-lg shadow-2xl max-w-2xl w-full border border-slate-300 overflow-hidden text-xs text-slate-700">
      <div class="bg-[#1f3a52] text-white px-5 py-3 font-bold flex justify-between items-center"><span>${esc(title)}</span>${keep ? '' : '<button type="button" id="ca-x" class="text-slate-300 hover:text-white">✕</button>'}</div>
      <div id="ca-body" class="p-5 space-y-3 overflow-y-auto" style="max-height:75vh">${html}</div></div>`;
    document.body.appendChild(m);
    if ($('ca-x')) $('ca-x').onclick = close;
    if (keep) window.addEventListener('keydown', function hold(e) { if (!document.body.contains(m)) return window.removeEventListener('keydown', hold, true); if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
    else m.addEventListener('mousedown', (e) => { if (e.target === m) close(); });
    return m;
  }
  const say = (t, good) => { const el = $('ca-msg'); if (el) { el.textContent = t || ''; el.className = good ? 'text-emerald-700' : 'text-red-700'; } };
  const fail = (title) => (e) => modal(title, `<p class="text-red-700">${esc(e.message)}</p>`);

  // ------------------------------------------------------------------ the administrator's login details, shown once
  function credentials(c, company, done) {
    modal('Company administrator login', `
      <p>This is the administrator of <b>${esc(company)}</b>. ${c.generated ? 'The password is temporary: you will be asked to choose your own at the first sign-in.' : 'Sign in with the password you chose.'}</p>
      <div class="border border-slate-300 rounded p-3 bg-slate-50 space-y-1 font-mono text-sm"><div>Username: <b id="ca-user">${esc(c.username)}</b></div><div>Password: <b id="ca-pass">${esc(c.password)}</b></div><div>Role: <b>Company Admin</b></div></div>
      <p class="text-red-700 font-bold">Note these down now. The password is stored only in scrambled form and cannot be shown again.</p>
      <label class="flex gap-2 items-center"><input type="checkbox" id="ca-noted"> I have noted the username and password</label>
      <div class="flex justify-end gap-2"><button type="button" class="${btn}" id="ca-copy">Copy</button><button type="button" class="${pri}" id="ca-ok" disabled>Continue</button></div>`, true);
    $('ca-noted').onchange = () => { $('ca-ok').disabled = !$('ca-noted').checked; };
    $('ca-copy').onclick = () => { try { navigator.clipboard.writeText(`${company}\nUsername: ${c.username}\nPassword: ${c.password}`); $('ca-copy').textContent = 'Copied'; } catch (e) { /* copy by hand */ } };
    $('ca-ok').onclick = () => { close(); if (done) done(); };
  }

  // ------------------------------------------------------------------ turning sign-in on for the open company
  const toLogin = () => { try { localStorage.removeItem('tally_user_session'); localStorage.removeItem('tally_cached_users'); } catch (e) { /* ignore */ } window.location.replace('login.html'); };
  async function enable(opts = {}) {
    let company = opts.company;
    if (!company) { try { company = (await api('GET', '/gateway/info')).company.name; } catch (e) { company = 'this company'; } }
    const word = String(company).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)[0] || 'company';
    modal(opts.first ? 'Create the company administrator' : 'Turn on sign-in for this company', `
      <p>${opts.first ? '' : `Users, passwords and roles need sign-in. From then on <b>${esc(company)}</b> asks for a username and password, and only its own users can open it. Your books are not changed.`}
      ${opts.first ? `<b>${esc(company)}</b> gets its own administrator, who decides who else may use it.` : ''}</p>
      <form id="ca-form" class="space-y-2" autocomplete="off">
        <label class="block font-bold">Administrator username<input id="ca-name" class="${field}" value="${esc(word.slice(0, 20))}admin" maxlength="30" required></label>
        <label class="block font-bold">Your name<input id="ca-full" class="${field}" maxlength="80" placeholder="Company Administrator"></label>
        <label class="block font-bold">Password (leave empty for a temporary one)<input id="ca-pw" type="password" class="${field}" autocomplete="new-password" maxlength="100"></label>
        <label class="block font-bold">Confirm password<input id="ca-pw2" type="password" class="${field}" autocomplete="new-password" maxlength="100"></label>
        <div id="ca-msg"></div>
        <div class="flex justify-end gap-2">${opts.first ? '' : `<button type="button" class="${btn}" id="ca-cancel">Not now</button>`}<button class="${pri}" id="ca-go">${opts.first ? 'Create administrator' : 'Turn on sign-in'}</button></div>
      </form>`, opts.first);
    if ($('ca-cancel')) $('ca-cancel').onclick = close;
    $('ca-form').onsubmit = async (e) => {
      e.preventDefault(); say('');
      if ($('ca-pw').value !== $('ca-pw2').value) return say('The two passwords are not the same.');
      $('ca-go').disabled = true;
      try {
        const d = await api('POST', '/company-admin/enable', { username: $('ca-name').value.trim(), full_name: $('ca-full').value.trim(), password: $('ca-pw').value });
        credentials(d.credentials, d.company, () => { if (opts.first) { try { sessionStorage.setItem('rre-show-features', '1'); } catch (err) { /* under Company > Features */ } } toLogin(); });
      } catch (x) { $('ca-go').disabled = false; say(x.message); }
    };
    setTimeout(() => { if ($('ca-name')) $('ca-name').focus(); }, 40);
  }
  /** Run something that needs sign-in; offer to turn it on where it is off. */
  const withSignIn = (fn) => () => (authOn() ? fn() : enable());

  // ------------------------------------------------------------------ Company > Change User
  async function changeUser() {
    let company = '';
    try { company = (await api('GET', '/gateway/info')).company.name; } catch (e) { /* shown without the name */ }
    const me = (typeof appState !== 'undefined' && appState.currentUser) || {}; // eslint-disable-line no-undef
    modal('Change User', `<p>Company: <b>${esc(company)}</b></p><p>Signed in as: <b>${esc(me.username || '')}</b> (${esc(label(me.role || ''))})</p>
      <p>The next person signs in with their own username and password.</p>
      <div class="flex justify-end gap-2"><button type="button" class="${btn}" id="ca-cancel">Cancel</button><button type="button" class="${pri}" id="ca-change">Change user</button></div>`);
    $('ca-cancel').onclick = close;
    $('ca-change').onclick = () => { close(); window.handleLogout(); };
  }

  // ------------------------------------------------------------------ administrator's dashboard
  async function dashboard() {
    let d;
    try { d = await api('GET', '/company-admin/summary'); } catch (e) { return fail('Admin Dashboard')(e); }
    const card = (t, v) => `<div class="border border-slate-200 rounded p-2 bg-slate-50"><div class="text-slate-500">${t}</div><div class="font-bold text-slate-900 text-sm">${esc(v)}</div></div>`;
    modal('Admin Dashboard', `
      <div class="grid grid-cols-3 gap-2">${card('Company Name', d.name)}${card('Company ID', d.number)}${card('Company Admin', d.admins.join(', ') || '-')}
        ${card('Total users', d.total)}${card('Active users', d.active)}${card('Inactive users', d.inactive)}
        ${card('User limit', d.limit)}${card('Last login', d.last_login ? `${d.last_login.username}, ${when(d.last_login.at)}` : 'Never')}${card('Sign-in', d.sign_in_required ? 'Required' : 'Off')}</div>
      <div class="flex gap-2 items-end flex-wrap"><label class="font-bold">User limit<input id="ca-limit" type="number" min="1" max="500" value="${d.limit}" class="${field}" style="width:90px"></label><button type="button" class="${btn}" id="ca-limit-save">Save limit</button>
        <button type="button" class="${btn}" id="ca-users">Users and Passwords</button><button type="button" class="${btn}" id="ca-roles">User Roles</button>${d.company_sign_in ? `<button type="button" class="${btn} text-red-700" id="ca-off">Turn sign-in off</button>` : ''}</div>
      <div id="ca-msg"></div>
      <div class="font-bold text-slate-900">User access</div>
      <table class="w-full"><thead><tr class="text-left text-slate-500"><th>User</th><th>Role</th><th>Status</th><th>Sign-ins</th><th>Last sign-in</th></tr></thead><tbody>${d.users.map((u) => `<tr class="border-t border-slate-200"><td>${esc(u.full_name)} <span class="text-slate-500">(${esc(u.username)})</span></td><td>${esc(label(u.role))}</td><td>${esc(u.status)}</td><td>${u.logins}</td><td>${esc(when(u.last_login))}</td></tr>`).join('')}</tbody></table>
      <div class="font-bold text-slate-900">Recent login activity</div>
      <table class="w-full"><tbody>${d.recent.map((l) => `<tr class="border-t border-slate-200"><td>${esc(when(l.login_time))}</td><td>${esc(l.username)}</td><td>${esc(label(l.role))}</td><td>${esc(l.ip_address || '')}</td></tr>`).join('') || '<tr><td>No sign-ins yet.</td></tr>'}</tbody></table>`);
    $('ca-limit-save').onclick = async () => { try { await api('PUT', '/company-admin/limit', { limit: $('ca-limit').value }); await dashboard(); say('User limit saved.', true); } catch (e) { say(e.message); } };
    $('ca-users').onclick = () => { close(); window.openUserManagement(); };
    $('ca-roles').onclick = roles;
    if ($('ca-off')) $('ca-off').onclick = async () => {
      if (!confirm('Turn sign-in off for this company? Anyone using this computer can then open it without a password, with full access.')) return;
      try { await api('POST', '/company-admin/disable', { confirm: true }); toLogin(); } catch (e) { say(e.message); }
    };
  }

  // ------------------------------------------------------------------ user roles
  const FLAG_TEXT = { canCreateVouchers: 'Enter vouchers and ledgers', canEditVouchers: 'Alter vouchers and ledgers', canDeleteVouchers: 'Delete vouchers', canViewFinancials: 'View financial statements', canViewAuditTrail: 'View audit trail', canManageUsers: 'Manage users' };
  const STANDARD = [['Company Admin', 'Everything in this company: books, settings, users and roles.'], ['Accountant', 'Ledgers, vouchers, Day Book, books and reports. No user management.'],
    ['Data Entry Operator', 'Enters permitted vouchers and ledgers. No company settings or users.'], ['Auditor', 'Read-only, with the audit trail.'], ['Viewer', 'Read-only.']];
  async function roles(edit) {
    let d;
    try { d = await api('GET', '/company-admin/roles'); } catch (e) { return fail('User Roles')(e); }
    const cur = typeof edit === 'string' ? d.custom[edit] : null;
    const box = (attr, v, text, on) => `<label class="flex gap-2 items-center"><input type="checkbox" ${attr}="${esc(v)}" ${on ? 'checked' : ''}> ${esc(text)}</label>`;
    modal('User Roles', `
      <div class="font-bold text-slate-900">Standard roles</div>
      <table class="w-full">${STANDARD.map(([n, t]) => `<tr class="border-t border-slate-200"><td class="font-bold pr-3">${n}</td><td>${t}</td></tr>`).join('')}</table>
      <div class="font-bold text-slate-900">Your own roles</div>
      <table class="w-full">${Object.entries(d.custom).map(([n, r]) => `<tr class="border-t border-slate-200"><td class="font-bold pr-3">${esc(n)}</td><td>${esc(d.flags.filter((f) => r[f]).map((f) => FLAG_TEXT[f]).join(', ') || 'View only')}</td><td class="text-right whitespace-nowrap"><button type="button" class="${btn}" data-edit="${esc(n)}">Edit</button> <button type="button" class="${btn} text-red-700" data-del="${esc(n)}">Delete</button></td></tr>`).join('') || '<tr><td class="text-slate-500">None yet.</td></tr>'}</table>
      <form id="ca-form" class="border border-slate-200 rounded p-3 bg-slate-50 space-y-2" autocomplete="off">
        <label class="block font-bold">${cur ? 'Alter role' : 'New role name'}<input id="ca-name" class="${field}" maxlength="30" value="${esc(cur ? edit : '')}" ${cur ? 'readonly' : ''} required></label>
        <div class="grid grid-cols-2 gap-1">${d.flags.map((f) => box('data-f', f, FLAG_TEXT[f], cur && cur[f])).join('')}</div>
        <div class="font-bold">Voucher types this role may enter</div>
        <div class="grid grid-cols-4 gap-1">${d.voucher_types.map((t) => box('data-t', t, t, cur && (cur.voucherTypes || []).includes(t))).join('')}</div>
        <div id="ca-msg"></div>
        <div class="flex justify-end"><button class="${pri}">Save role</button></div>
      </form>`);
    const m = $('companyAdminModal');
    m.querySelectorAll('[data-edit]').forEach((b) => { b.onclick = () => roles(b.dataset.edit); });
    m.querySelectorAll('[data-del]').forEach((b) => { b.onclick = async () => { if (!confirm(`Delete the role "${b.dataset.del}"?`)) return; try { await api('DELETE', '/company-admin/roles/' + encodeURIComponent(b.dataset.del)); roles(); } catch (e) { say(e.message); } }; });
    $('ca-form').onsubmit = async (e) => {
      e.preventDefault(); say('');
      const body = { voucherTypes: [...m.querySelectorAll('[data-t]:checked')].map((c) => c.dataset.t) };
      m.querySelectorAll('[data-f]').forEach((c) => { body[c.dataset.f] = c.checked; });
      try { await api('PUT', '/company-admin/roles/' + encodeURIComponent($('ca-name').value.trim()), body); await roles(); say('Role saved.', true); } catch (x) { say(x.message); }
    };
  }

  // ------------------------------------------------------------------ online access
  const desktop = () => /Electron/i.test(navigator.userAgent);
  const remote = () => !/^(127\.0\.0\.1|localhost|\[?::1\]?)$/.test(location.hostname) && location.protocol !== 'file:';
  function connect() {
    if (desktop()) return window.open('/#rre-connect');
    modal('Connect', `<p>This window is a web browser, already connected to <b>${esc(location.origin)}</b>. To use another server, type its address in the address bar.</p>`);
  }
  function disconnect() {
    if (desktop()) return window.open('/#rre-disconnect');
    modal('Disconnect', '<p>This window is a web browser. Close the tab to disconnect.</p>');
  }
  async function connectivity() {
    let ok = false;
    try { ok = (await fetch('/api/health', { cache: 'no-store' })).ok; } catch (e) { /* not answering */ }
    modal('Connectivity Status', `<table class="w-full">
      ${[['Server', remote() ? location.origin : 'This computer'], ['Answering', ok ? 'Yes' : 'No'], ['Network (internet)', navigator.onLine ? 'Available' : 'Not available'], ['Sign-in', authOn() ? 'Required' : 'Off']].map(([a, b]) => `<tr class="border-t border-slate-200"><td class="font-bold py-1">${a}</td><td>${esc(b)}</td></tr>`).join('')}</table>
      <p class="text-slate-500">${remote() ? 'Your books are kept on the server.' : 'Your books are kept on this computer. They are not copied to other devices.'}</p>`);
  }
  function remoteAccess() {
    modal('Remote Access', remote()
      ? `<p>You are using a server at <b>${esc(location.origin)}</b>. Other authorised devices open the same address, or use Company &gt; Connect, and sign in with their own username and password.</p>`
      : `<p>RRE Tally on this computer answers only this computer, so other devices cannot reach these books.</p><p>To work from several devices, run RRE Tally on a server, then use Company &gt; Connect on each device and enter the server's address.</p><div class="flex justify-end"><button type="button" class="${pri}" id="ca-connect">Connect to a server</button></div>`);
    if ($('ca-connect')) $('ca-connect').onclick = () => { close(); connect(); };
  }
  function browserAccess() {
    modal('Browser Access', `<p>Address of these books in a web browser:</p><div class="font-mono text-sm border border-slate-300 rounded p-2 bg-slate-50">${esc(location.origin)}</div>
      <p>${remote() ? 'Open it on any authorised device and sign in.' : 'It works only in a browser on this computer, while RRE Tally is running.'}</p>
      <div class="flex justify-end"><button type="button" class="${pri}" id="ca-open">Open in browser</button></div>`);
    $('ca-open').onclick = () => window.open(desktop() ? '/#rre-browser' : '/');
  }

  // the welcome screen of a new installation hands over here, to create the first company's administrator
  function afterWelcome() {
    let name = null;
    try { name = sessionStorage.getItem('rre-new-admin'); sessionStorage.removeItem('rre-new-admin'); } catch (e) { /* ignore */ }
    if (name && !authOn()) enable({ first: true, company: name });
  }
  if (document.readyState === 'complete') afterWelcome(); else window.addEventListener('load', afterWelcome);

  window.RRECompanyAdmin = { credentials, enable, withSignIn, changeUser, dashboard, roles, connect, disconnect, connectivity, remoteAccess, browserAccess, close };
})();
