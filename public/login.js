/* RRE Entries — the one sign-in page: Admin / Employee / Customer, forgot password, reset password, first-time setup.
 * No secret is kept here: the page only sends what the person types and stores the session token the server returns. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const SESSION = 'tally_user_session';
  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } },
    del: (k) => { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } }
  };
  const TYPES = ['customer', 'employee', 'admin'];
  const COMMON = /^(password|passw0rd|qwerty|letmein|welcome|admin|administrator|changeme|iloveyou|123456|abcdef)/i;
  let loginType = 'customer'; // Customer login is the default every time
  let newAccount = null, resetToken = null, pending = null, cfg = { mail_configured: true, setup_required: false, guest_access: false };

  async function api(method, path, body, token) {
    const headers = {}; if (body) headers['Content-Type'] = 'application/json'; if (token) headers.Authorization = 'Bearer ' + token;
    let res;
    try { res = await fetch('/api' + path, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' }); }
    catch (e) { const err = new Error('Cannot reach the RRE Entries server. Make sure the application is running, then try again.'); err.network = true; throw err; }
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.success === false) { const err = new Error(j.error || 'Something went wrong. Please try again.'); err.status = res.status; err.code = j.code; throw err; }
    return j;
  }

  // ---------------------------------------------------------------- views
  const VIEWS = ['signin', 'choose', 'company', 'mycompany', 'signup', 'signup-sent', 'verified', 'verifybad', 'forgot', 'sent', 'reset', 'badlink', 'done', 'setup', 'change'];
  function show(name, focusId) {
    for (const v of VIEWS) { const el = $('v-' + v); if (el) el.hidden = v !== name; }
    document.body.classList.toggle('wide', name === 'company' || name === 'mycompany');
    document.querySelectorAll('.msg').forEach((m) => m.classList.remove('show'));
    const f = focusId && $(focusId); if (f) setTimeout(() => f.focus({ preventScroll: true }), 60);
    if (name === 'forgot') $('mail-note').textContent = cfg.mail_configured ? '' : ' · E-mail is not set up on this computer yet';
    else $('mail-note').textContent = '';
  }
  function err(id, text) { const m = $(id); if (!m) return; m.textContent = text || ''; m.classList.remove('show'); if (text) { void m.offsetWidth; m.classList.add('show'); } }
  function busy(btnId, on) { const b = $(btnId); if (!b) return; b.disabled = !!on; b.classList.toggle('loading', !!on); }

  // ---------------------------------------------------------------- login type control
  function setType(t, silent) {
    loginType = TYPES.includes(t) ? t : 'admin';
    const seg = $('seg'); seg.style.setProperty('--i', String(TYPES.indexOf(loginType)));
    seg.querySelectorAll('button').forEach((b) => { const on = b.dataset.type === loginType; b.setAttribute('aria-selected', on ? 'true' : 'false'); b.tabIndex = on ? 0 : -1; });
    $('si-id').placeholder = loginType === 'admin' ? 'admin or you@company.com' : 'you@company.com';
    // Create account exists for customers only; employees are invited and administrators are set up securely
    $('si-create').hidden = loginType !== 'customer';
    $('si-emp-note').hidden = loginType !== 'employee';
    $('si-adm-note').hidden = loginType !== 'admin';
    $('si-resend').classList.add('hidden');
    if (!silent) err('m-signin', '');
  }
  $('seg').addEventListener('click', (e) => { const b = e.target.closest('button[data-type]'); if (b) setType(b.dataset.type); });
  $('seg').addEventListener('keydown', (e) => {
    const i = TYPES.indexOf(loginType); let n = null;
    if (e.key === 'ArrowRight') n = (i + 1) % 3; else if (e.key === 'ArrowLeft') n = (i + 2) % 3; if (n === null) return;
    e.preventDefault(); setType(TYPES[n]); $('seg').querySelector(`[data-type="${TYPES[n]}"]`).focus();
  });

  // ---------------------------------------------------------------- show / hide password, theme
  document.addEventListener('click', (e) => {
    const eye = e.target.closest('.eye'); if (eye) { const i = $(eye.dataset.eye), on = i.type === 'password'; i.type = on ? 'text' : 'password'; eye.setAttribute('aria-pressed', on ? 'true' : 'false'); eye.setAttribute('aria-label', on ? 'Hide password' : 'Show password'); i.focus(); return; }
    const go = e.target.closest('[data-go]'); if (go) { e.preventDefault(); const t = go.dataset.go; try { history.replaceState(null, '', location.pathname + '#' + t); } catch (x) { /* ignore */ } if (t === 'signin') { pending = null; resetToken = null; } if (t === 'company') openForm('company', 'cq-form', ''); show(t, t === 'signin' ? 'si-id' : t === 'forgot' ? 'fg-email' : null); }
  });
  $('theme-btn').addEventListener('click', () => { const t = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'; document.documentElement.setAttribute('data-theme', t); store.set('rre_login_theme', t); });

  // ---------------------------------------------------------------- password strength (advice only: the server enforces the rules)
  function evaluate(pw) {
    const len = pw.length >= 10, mix = /\p{L}/u.test(pw) && /\p{N}/u.test(pw), common = pw.length > 0 && !COMMON.test(pw) && !/^(.)\1+$/u.test(pw);
    let s = 0; if (pw.length >= 10) s++; if (pw.length >= 14) s++; if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) s++; if (/\d/.test(pw) && /[^A-Za-z0-9]/.test(pw)) s++;
    if (!len || !mix || !common) s = Math.min(s, 1); if (pw && s < 1) s = 1; if (!pw) s = 0;
    return { len, mix, common, score: Math.min(4, s) };
  }
  function wireMeter(inputId, meterId, rulesId) {
    const input = $(inputId), meter = $(meterId); if (!input || !meter) return;
    const label = meter.querySelector('span');
    const words = ['Enter a password', 'Weak', 'Fair', 'Good', 'Strong'];
    input.addEventListener('input', () => {
      const r = evaluate(input.value); meter.dataset.s = String(r.score); if (label) label.textContent = words[r.score];
      const rules = rulesId && $(rulesId); if (rules) { rules.querySelector('[data-r=len]').classList.toggle('ok', r.len); rules.querySelector('[data-r=mix]').classList.toggle('ok', r.mix); rules.querySelector('[data-r=common]').classList.toggle('ok', r.common); }
    });
  }
  wireMeter('sg-pw', 'sg-meter'); wireMeter('rs-pw', 'rs-meter', 'rs-rules'); wireMeter('su-pw', 'su-meter'); wireMeter('ch-pw', 'ch-meter');

  // ---------------------------------------------------------------- session + redirect
  function saveSession(d, remember) {
    store.set(SESSION, JSON.stringify({ user: d.user, permissions: d.permissions, token: d.token, remember: !!remember, login_type: d.login_type, home: d.home, modules: d.user && d.user.modules }));
    try { sessionStorage.setItem('rre_alive', '1'); } catch (e) { /* ignore */ }
  }
  function enter(d) { location.replace('index.html'); }

  // ---------------------------------------------------------------- sign in
  $('v-signin').addEventListener('submit', async (e) => {
    e.preventDefault(); err('m-signin', '');
    const id = $('si-id').value.trim(), pw = $('si-pw').value;
    if (!id || !pw) return err('m-signin', 'Enter your e-mail (or username) and your password.');
    busy('si-go', true);
    try {
      const j = await api('POST', '/auth/login', { identifier: id, password: pw, remember: $('si-rem').checked });
      const d = j.data, remember = $('si-rem').checked;
      if (d.must_change_password) { pending = { d, remember, temp: pw }; $('ch-cur').value = pw; $('ch-pw').value = ''; $('ch-pw2').value = ''; show('change', 'ch-pw'); return; }
      saveSession(d, remember); $('si-pw').value = ''; enter(d);
    } catch (x) { if (x.code === 'TRIAL_EXPIRED' || x.code === 'TRIAL_REVOKED') { location.replace('trial-expired.html'); return; } err('m-signin', x.message); $('si-resend').classList.toggle('hidden', x.code !== 'EMAIL_NOT_VERIFIED'); if (x.code !== 'EMAIL_NOT_VERIFIED') $('si-pw').select(); }
    finally { busy('si-go', false); }
  });
  $('si-resend').addEventListener('click', async () => {
    try { await api('POST', '/auth/resend-verification', { email: $('si-id').value.trim() }); $('si-resend').classList.add('hidden'); err('m-signin', ''); show('signup-sent'); $('signup-sent-text').textContent = 'If that address is waiting for confirmation, we sent a new link. It works once and expires in 24 hours.'; } catch (x) { err('m-signin', x.message); }
  });
  $('v-signup').addEventListener('submit', async (e) => {
    e.preventDefault(); err('m-signup', '');
    const body = { full_name: $('sg-name').value.trim(), email: $('sg-email').value.trim(), phone: $('sg-phone').value.trim(), password: $('sg-pw').value, confirm: $('sg-pw2').value };
    if (!body.full_name || !body.email || !body.phone) return err('m-signup', 'Please fill in your name, e-mail address and mobile number.');
    if (body.password !== body.confirm) return err('m-signup', 'The two passwords are not the same.');
    body.plan = (document.querySelector('input[name=sg-plan]:checked') || {}).value === 'license' ? 'license' : 'trial';
    body.company_name = $('sg-company').value.trim();
    if (body.plan === 'license') { body.license_key = $('sg-key').value.trim(); if (!body.license_key) return err('m-signup', 'Enter your license key, or choose the 2-day free trial.'); }
    busy('sg-go', true);
    try { const r = await api('POST', '/auth/signup', body); $('sg-pw').value = ''; $('sg-pw2').value = ''; if (r.claim) store.set('rre_signup_claim', r.claim); if (r.activated && r.data) { newAccount = r.data; openForm('mycompany', 'mc-form', body.company_name || ''); show('mycompany'); return; } if (r.activated) { $('si-id').value = body.email; show('verified'); $('v-verified').querySelector('h2').textContent = 'Account created'; $('v-verified').querySelector('p').textContent = 'Your account is ready. Sign in to open your customer dashboard.'; } else { $('signup-sent-text').textContent = r.message; show('signup-sent'); } }
    catch (x) { err('m-signup', x.message); }
    finally { busy('sg-go', false); }
  });
  document.querySelectorAll('input[name=sg-plan]').forEach((r) => r.addEventListener('change', () => { const lic = r.value === 'license' && r.checked; if (r.checked) { $('sg-key-w').hidden = !lic; if (lic) $('sg-key').focus(); } }));
  // the company details come from the shared form (ext/company-form.js): choosing the country sets currency, tax and the rest
  const forms = {};
  function openForm(key, boxId, name) {
    if (!window.RRECompanyForm) return;
    $(boxId).textContent = 'Loading…';
    window.RRECompanyForm.mount($(boxId), { name }).then((f) => { forms[key] = f; });
  }
  $('v-company').addEventListener('submit', async (e) => {
    e.preventDefault(); err('m-company', '');
    const v = (id) => $(id).value.trim(), f = forms.company;
    if (!f) return err('m-company', 'The form is still loading. Please wait a moment.');
    const problem = f.validate(); if (problem) return err('m-company', problem);
    if (!(await f.review())) return; // the summary: go back and edit, or confirm
    const body = { ...f.values(), plan: 'company', requested_users: v('cq-users'), full_name: v('cq-owner'), email: v('cq-email'), phone: v('cq-phone'), password: $('cq-pw').value, confirm: $('cq-pw2').value };
    if (!body.full_name || !body.email || !body.phone) return err('m-company', 'Please fill in the owner name, e-mail address and mobile number.');
    if (body.password !== body.confirm) return err('m-company', 'The two passwords are not the same.');
    busy('cq-go', true);
    try {
      const r = await api('POST', '/auth/signup', body); $('cq-pw').value = ''; $('cq-pw2').value = '';
      if (r.claim) store.set('rre_signup_claim', r.claim);
      if (r.activated && r.data) { saveSession(r.data, false); enter(r.data); return; }
      $('signup-sent-text').textContent = r.message; show('signup-sent');
    } catch (x) { err('m-company', x.message); }
    finally { busy('cq-go', false); }
  });
  $('v-mycompany').addEventListener('submit', async (e) => {
    e.preventDefault(); err('m-mycompany', ''); if (!newAccount) return show('signin', 'si-id');
    const f = forms.mycompany; if (!f) return err('m-mycompany', 'The form is still loading. Please wait a moment.');
    const problem = f.validate(); if (problem) return err('m-mycompany', problem);
    if (!(await f.review())) return;
    const body = { ...f.values(), requested_users: $('mc-users').value.trim() };
    busy('mc-go', true);
    try { await api('POST', '/auth/my-company', body, newAccount.token); const d = newAccount; newAccount = null; saveSession(d, false); enter(d); }
    catch (x) { err('m-mycompany', x.message); }
    finally { busy('mc-go', false); }
  });
  $('mc-out').addEventListener('click', () => { const raw = store.get(SESSION); if (raw) { try { api('POST', '/auth/logout', {}, JSON.parse(raw).token).catch(() => {}); } catch (e) { /* ignore */ } } store.del(SESSION); newAccount = null; });
  $('si-guest').addEventListener('click', async () => {
    err('m-signin', '');
    try { const j = await api('POST', '/auth/guest', {}); saveSession(j.data, false); enter(j.data); } catch (x) { err('m-signin', x.message); }
  });

  // ---------------------------------------------------------------- forced change (temporary password)
  $('v-change').addEventListener('submit', async (e) => {
    e.preventDefault(); err('m-change', ''); if (!pending) return show('signin', 'si-id');
    const cur = $('ch-cur').value, a = $('ch-pw').value, b = $('ch-pw2').value;
    if (a !== b) return err('m-change', 'The two new passwords are not the same.');
    busy('ch-go', true);
    try {
      const j = await api('POST', '/auth/change-password', { current_password: cur, new_password: a }, pending.d.token);
      saveSession(j.data, pending.remember); pending = null; enter(j.data);
    } catch (x) { err('m-change', x.message); }
    finally { busy('ch-go', false); }
  });
  $('ch-cancel').addEventListener('click', () => { if (pending) api('POST', '/auth/logout', {}, pending.d.token).catch(() => {}); pending = null; $('si-pw').value = ''; });

  // ---------------------------------------------------------------- forgot password
  $('v-forgot').addEventListener('submit', async (e) => {
    e.preventDefault(); err('m-forgot', '');
    const email = $('fg-email').value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return err('m-forgot', 'Enter the e-mail address of your account.');
    busy('fg-go', true);
    try { const j = await api('POST', '/auth/forgot', { email }); $('sent-text').textContent = j.message || $('sent-text').textContent; show('sent'); }
    catch (x) { err('m-forgot', x.message); }
    finally { busy('fg-go', false); }
  });

  // ---------------------------------------------------------------- reset / set password from the e-mailed link
  $('v-reset').addEventListener('submit', async (e) => {
    e.preventDefault(); err('m-reset', '');
    const a = $('rs-pw').value, b = $('rs-pw2').value;
    if (a !== b) return err('m-reset', 'The two passwords are not the same.');
    busy('rs-go', true);
    try { await api('POST', '/auth/reset', { token: resetToken, password: a, confirm: b }); resetToken = null; $('rs-pw').value = ''; $('rs-pw2').value = ''; show('done'); }
    catch (x) { if (x.code === 'RESET_INVALID') show('badlink'); else err('m-reset', x.message); }
    finally { busy('rs-go', false); }
  });

  // ---------------------------------------------------------------- first-time administrator setup
  $('v-setup').addEventListener('submit', async (e) => {
    e.preventDefault(); err('m-setup', '');
    const a = $('su-pw').value, b = $('su-pw2').value;
    if (a !== b) return err('m-setup', 'The two passwords are not the same.');
    busy('su-go', true);
    try { const j = await api('POST', '/auth/setup', { password: a }); saveSession(j.data, false); enter(j.data); }
    catch (x) { err('m-setup', x.message); }
    finally { busy('su-go', false); }
  });

  // ---------------------------------------------------------------- one plain sign-in page: username and password, everywhere
  function plainSignIn() {
    const head = document.querySelector('#v-signin header');
    if (cfg.company_sign_in) head.querySelector('h2').textContent = cfg.company_name || 'Sign in';
    head.querySelector('p').textContent = 'Enter your username and password.';
    // a plain sign-in: no login types, self-registration or e-mail links (the administrator gives out IDs and passwords)
    ['seg', 'si-emp-note', 'si-adm-note', 'si-guest', 'si-resend'].forEach((id) => { $(id).hidden = true; $(id).style.display = 'none'; });
    ['#v-signin [data-go=forgot]', '#v-signin .fine'].forEach((q) => { const el = document.querySelector(q); if (el) el.style.display = 'none'; });
    $('si-create').hidden = false; $('si-create').style.display = '';
    $('si-id').closest('label').querySelector('span').textContent = 'Username';
    $('si-id').placeholder = 'Your username';
    $('si-id').setAttribute('inputmode', 'text');
    $('si-id').focus();
    if (!cfg.company_sign_in) return;
    // someone who does not belong to this company may leave for another one (offered only on the computer RRE Tally runs on)
    api('GET', '/company-admin/companies').then((j) => {
      const others = j.data.filter((c) => !c.active);
      if (!others.length || $('si-company')) return;
      const box = document.createElement('label'); box.className = 'fld'; box.innerHTML = '<span>Open a different company</span><div class="inp"><select id="si-company" style="width:100%;background:transparent;color:inherit;border:0;font:inherit"></select></div>';
      $('v-signin').appendChild(box);
      const sel = $('si-company');
      sel.add(new Option('Choose a company…', ''));
      others.forEach((c) => sel.add(new Option(`${c.name} (No. ${c.number})`, c.number)));
      sel.querySelectorAll('option').forEach((o) => { o.style.color = '#0f1a30'; });
      sel.onchange = async () => { if (!sel.value) return; try { await api('POST', '/company-admin/open', { number: sel.value }); store.del(SESSION); location.replace('index.html'); } catch (e) { err('m-signin', e.message); } };
    }).catch(() => { /* another device: it signs in to the company the server has open */ });
  }

  // ---------------------------------------------------------------- start
  async function start() {
    setType(loginType, true);
    // the desktop program asks for the password every time it is opened, so there is nothing to remember
    if (/Electron/i.test(navigator.userAgent)) { $('si-rem').checked = false; $('si-rem').closest('label').style.visibility = 'hidden'; }
    const params = new URLSearchParams(location.search);
    const vtoken = params.get('verify');
    if (vtoken) {
      try { history.replaceState(null, '', location.pathname + '#verify'); } catch (e) { /* ignore */ }
      try {
        const r = await api('POST', '/auth/verify-email', { token: vtoken, claim: store.get('rre_signup_claim') || undefined });
        store.del('rre_signup_claim');
        if (r.data) { saveSession(r.data, false); enter(r.data); return; } // the browser that created the account goes straight into the application
        show('verified');
      } catch (e) { show('verifybad'); }
      return;
    }
    if (location.hash === '#mycompany') { // signed in but the company is not created yet: this is the only screen open
      const raw = store.get(SESSION);
      if (raw) { try { newAccount = JSON.parse(raw); openForm('mycompany', 'mc-form', ''); show('mycompany'); return; } catch (e) { store.del(SESSION); } }
    }
    const token = params.get('reset');
    if (token) {
      try { history.replaceState(null, '', location.pathname + '#reset'); } catch (e) { /* ignore */ } // the secret leaves the address bar at once
      resetToken = token;
      try {
        const j = await api('GET', '/auth/reset/validate?token=' + encodeURIComponent(token));
        if (j.data.valid) { if (j.data.purpose === 'invite') { $('rs-title').textContent = 'Create your password'; $('rs-sub').textContent = 'Welcome! Choose the password you will use to sign in. This also confirms your e-mail address.'; $('rs-go').querySelector('span').textContent = 'Activate my account'; } show('reset', 'rs-pw'); return; }
      } catch (e) { /* fall through to the message */ }
      show('badlink'); return;
    }
    // login screen switched off on this computer (RRE_SKIP_LOGIN=1): open the application straight away
    try {
      const a = await api('POST', '/auth/auto');
      if (a && a.success) { saveSession(a.data, true); try { const s = JSON.parse(store.get(SESSION)); s.auto = true; store.set(SESSION, JSON.stringify(s)); } catch (e) { /* ignore */ } return enter(a.data); }
    } catch (e) { /* not switched on: the normal sign-in page */ }
    // already signed in? go straight to the right place (unless the person asked to switch accounts)
    const raw = store.get(SESSION);
    if (raw && !params.get('switch')) {
      try {
        const s = JSON.parse(raw);
        if (s && s.token) {
          const me = await api('GET', '/auth/me', null, s.token);
          if (me.data && !me.data.must_change_password) return enter(me.data);
        }
      } catch (e) { store.del(SESSION); if (e.code === 'TRIAL_EXPIRED' || e.code === 'TRIAL_REVOKED') { location.replace('trial-expired.html'); return; } }
    } else if (raw) { try { const s = JSON.parse(raw); api('POST', '/auth/logout', {}, s.token).catch(() => {}); } catch (e) { /* ignore */ } store.del(SESSION); }
    // a finished free trial: the sign-in page hands over to the page where a license key is entered
    try { const c = await api('GET', '/auth/config'); cfg = c.data; } catch (e) { if (e.code === 'TRIAL_EXPIRED') return location.replace('trial-expired.html'); err('m-signin', e.message); }
    setType(loginType, true);
    plainSignIn();
    if (params.get('expired')) err('m-signin', 'Your session ended. Please sign in again.');
    if (cfg.setup_required && ['localhost', '127.0.0.1', '[::1]', '::1'].includes(location.hostname)) { show('setup', 'su-pw'); return; }
    $('si-guest').classList.toggle('hidden', !cfg.guest_access);
    const h = location.hash.replace('#', '');
    if (h === 'forgot') show('forgot', 'fg-email'); else if (h === 'signup') show('signup', 'sg-name'); else if (h === 'choose') show('choose'); else if (h === 'company') { openForm('company', 'cq-form', ''); show('company'); } else show('signin', 'si-id');
  }
  start();
})();
