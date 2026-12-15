// ========================================================
// RRE ENTRIES — MASTER APPLICATION ENGINE
// ========================================================

// Production Global Error Boundaries
window.addEventListener('error', (event) => {
  console.warn('[RRE Entries Runtime Error Caught]', event.message);
});
window.addEventListener('unhandledrejection', (event) => {
  console.warn('[RRE Entries Async Rejection Caught]', event.reason);
});

// Text from the database or the user, shown inside HTML: & < > " ' become plain characters, never markup.
// (Used by the Chart of Accounts, the backup list and the AI assistant chat; it had gone missing, which left those screens empty.)
function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

let currentApiOrigin = (function() {
  if (typeof window !== 'undefined' && window.location && window.location.protocol.startsWith('http')) {
    return window.location.origin;
  }
  return 'http://127.0.0.1:4000';
})();

let API_BASE = currentApiOrigin + '/api';

async function fetchApi(endpoint, options = {}) {
  const url = endpoint.startsWith('http') ? endpoint : `${API_BASE}${endpoint.startsWith('/') ? endpoint : '/' + endpoint}`;
  try {
    return await fetch(url, options);
  } catch (err) {
    if (url.includes(':4000')) {
      const altUrl = url.replace(':4000', ':4001');
      try {
        const altRes = await fetch(altUrl, options);
        API_BASE = 'http://127.0.0.1:4001/api';
        return altRes;
      } catch (altErr) {}
    }
    throw err;
  }
}

function getOfflineRolePermissions(role) {
  switch (role) {
    case 'Owner':
    case 'Administrator':
      return {
        role: 'Owner',
        canCreateVouchers: true,
        canEditVouchers: true,
        canDeleteVouchers: true,
        canViewFinancials: true,
        canViewAuditTrail: true,
        canManageUsers: true,
        canAlterCompany: true,
        canCleanSlate: true,
        badgeColor: 'purple',
        allowedVoucherTypes: ['Contra', 'Payment', 'Receipt', 'Journal', 'Sales', 'Purchase', 'Debit Note', 'Credit Note']
      };
    case 'Accountant':
      return {
        role: 'Accountant',
        canCreateVouchers: true,
        canEditVouchers: true,
        canDeleteVouchers: false,
        canViewFinancials: true,
        canViewAuditTrail: true,
        canManageUsers: false,
        canAlterCompany: false,
        canCleanSlate: false,
        badgeColor: 'blue',
        allowedVoucherTypes: ['Contra', 'Payment', 'Receipt', 'Journal', 'Sales', 'Purchase', 'Debit Note', 'Credit Note']
      };
    case 'Data Entry':
      return {
        role: 'Data Entry',
        canCreateVouchers: true,
        canEditVouchers: false,
        canDeleteVouchers: false,
        canViewFinancials: false,
        canViewAuditTrail: false,
        canManageUsers: false,
        canAlterCompany: false,
        canCleanSlate: false,
        badgeColor: 'amber',
        allowedVoucherTypes: ['Sales', 'Purchase', 'Payment', 'Receipt', 'Contra']
      };
    case 'Auditor':
      return {
        role: 'Auditor',
        canCreateVouchers: false,
        canEditVouchers: false,
        canDeleteVouchers: false,
        canViewFinancials: true,
        canViewAuditTrail: true,
        canManageUsers: false,
        canAlterCompany: false,
        canCleanSlate: false,
        badgeColor: 'emerald',
        allowedVoucherTypes: []
      };
    case 'Guest':
      return {
        role: 'Guest',
        canCreateVouchers: false,
        canEditVouchers: false,
        canDeleteVouchers: false,
        canViewFinancials: true,
        canViewAuditTrail: false,
        canManageUsers: false,
        canAlterCompany: false,
        canCleanSlate: false,
        badgeColor: 'teal',
        allowedVoucherTypes: []
      };
    case 'Viewer':
    default:
      return {
        role: 'Viewer',
        canCreateVouchers: false,
        canEditVouchers: false,
        canDeleteVouchers: false,
        canViewFinancials: true,
        canViewAuditTrail: false,
        canManageUsers: false,
        canAlterCompany: false,
        canCleanSlate: false,
        badgeColor: 'slate',
        allowedVoucherTypes: []
      };
  }
}

// Application State with Resilient Offline Defaults
let appState = {
  company: {
    name: '',
    company_number: '100000',
    formal_name: '',
    financial_year_from: '2026-04-01',
    books_beginning_from: '2026-04-01',
    gstin: '',
    state: 'Tamil Nadu',
    state_code: '33',
    currency_symbol: '₹'
  },
  ledgers: [],
  stockItems: [],
  stockGroups: [],
  godowns: [],
  costCentres: [],
  uoms: [],
  voucherMode: 'invoice', // 'invoice' or 'manual'
  currentVoucherType: 'Sales',
  currentView: 'view-gateway',
  activeBankLedgerId: null,
  currentUser: { id: 1, username: 'Administrator', role: 'Owner' },
  permissions: getOfflineRolePermissions('Owner')
};

// ========================================================
// 1. TALLY SECURITY CONTROL & MULTI-USER ENGINE
// ========================================================

const QUICK_USERS = {
  admin: {
    username: 'admin',
    role: 'Owner',
    desc: '<strong>Owner Permissions:</strong> Full Administrative access to all vouchers, financial reports, user security & company alteration.'
  },
  accountant: {
    username: 'accountant',
    role: 'Accountant',
    desc: '<strong>Accountant Permissions:</strong> Create & edit all vouchers, view Balance Sheet, P&L, BRS, GST. Restricted from security and company alteration.'
  },
  dataentry: {
    username: 'dataentry',
    role: 'Data Entry',
    desc: '<strong>Data Entry Permissions:</strong> Operational entry only (Sales, Purchases, Payments, Receipts, Contra). Financial statements restricted.'
  },
  auditor: {
    username: 'auditor',
    role: 'Auditor',
    desc: '<strong>Auditor Permissions:</strong> Statutory inspection mode. Complete read-only view of Ledgers, Day Book, Balance Sheet, GST. Cannot record vouchers.'
  },
  viewer: {
    username: 'viewer',
    role: 'Viewer',
    desc: '<strong>Viewer Permissions:</strong> Executive summary of Dashboard, key ratios, and financial statements. Read-only; cannot record transactions.'
  }
};

// One-click read-only guest entry: the server issues a guest session (no password exists anywhere in the page)
function loginAsGuest() {
  if (window.RREAccounts) window.RREAccounts.continueAsGuest();
}

function selectQuickUser(roleKey) {
  const profile = QUICK_USERS[roleKey];
  if (!profile) return;

  // Highlight selected button
  document.querySelectorAll('#quick-user-selector .qu-btn').forEach(btn => {
    btn.classList.remove('active', 'border-purple-400', 'bg-purple-50', 'border-blue-400', 'bg-blue-50', 'border-amber-400', 'bg-amber-50', 'border-emerald-400', 'bg-emerald-50', 'border-slate-400', 'bg-slate-100', 'border-teal-400', 'bg-teal-50');
    btn.classList.add('border-slate-200', 'bg-slate-50');
  });

  const activeBtn = document.getElementById(`qu-${roleKey}`);
  if (activeBtn) {
    activeBtn.classList.remove('border-slate-200', 'bg-slate-50');
    if (roleKey === 'admin') activeBtn.classList.add('active', 'border-purple-400', 'bg-purple-50');
    else if (roleKey === 'accountant') activeBtn.classList.add('active', 'border-blue-400', 'bg-blue-50');
    else if (roleKey === 'dataentry') activeBtn.classList.add('active', 'border-amber-400', 'bg-amber-50');
    else if (roleKey === 'auditor') activeBtn.classList.add('active', 'border-emerald-400', 'bg-emerald-50');
    else if (roleKey === 'viewer') activeBtn.classList.add('active', 'border-slate-400', 'bg-slate-100');
  }

  // Populate inputs
  const uInput = document.getElementById('login-username');
  const pInput = document.getElementById('login-password');
  const hintEl = document.getElementById('pwd-hint');
  const descEl = document.getElementById('role-desc-text');
  const errEl = document.getElementById('login-error-msg');

  if (uInput) uInput.value = profile.username;
  if (pInput) pInput.value = '';
  if (hintEl) hintEl.textContent = 'Enter your password';
  if (descEl) descEl.innerHTML = profile.desc;
  if (errEl) errEl.classList.add('hidden');
}

function togglePasswordVisibility(inputId) {
  const input = document.getElementById(inputId);
  const icon = document.getElementById(`eye-${inputId}`);
  if (!input) return;
  if (input.type === 'password') {
    input.type = 'text';
    if (icon) icon.setAttribute('data-lucide', 'eye-off');
  } else {
    input.type = 'password';
    if (icon) icon.setAttribute('data-lucide', 'eye');
  }
  if (window.lucide) window.lucide.createIcons();
}

// ========================================================
// THEME & COLOR PALETTE ENGINE
// ========================================================

// One theme only (the normal RRE look), in Light or Dark. The older colour themes (Tally Gold, Retro Green, Midnight, Ruby Red,
// Nordic, Solar Amber) were removed: anyone still on one of them is moved to the normal theme automatically.
const THEMES = ['aurora'];

function persistLocalSettings(values) {
  try {
    if (!values || typeof values !== 'object') return;
    fetch(`${API_BASE}/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(values)
    }).catch(() => {});
  } catch (e) { /* offline cache remains in localStorage */ }
}

function initTheme() {
  const dbSettings = (typeof window !== 'undefined' && window.__RRE_SETTINGS) || {};
  let savedTheme = dbSettings.tally_theme || localStorage.getItem('tally_theme');
  const seeded = dbSettings.rre_aurora_default_v1 || localStorage.getItem('rre_aurora_default_v1');
  // One time only: the new Aurora look becomes the default. Anyone can pick another theme (Alt+T) and it is remembered in SQLite from then on.
  if (!seeded) {
    localStorage.setItem('rre_aurora_default_v1', '1');
    savedTheme = 'aurora';
    persistLocalSettings({ tally_theme: 'aurora', rre_aurora_default_v1: '1' });
  }
  // a removed colour theme saved earlier: switch to the normal theme and remember that
  applyTheme(savedTheme || 'aurora', false, !dbSettings.tally_theme || !THEMES.includes(savedTheme));
}

function applyTheme(themeId, notify = false, syncDb = true) {
  if (!THEMES.includes(themeId)) themeId = 'aurora';

  document.documentElement.setAttribute('data-theme', themeId);
  document.body.setAttribute('data-theme', themeId);
  localStorage.setItem('tally_theme', themeId);
  if (syncDb) persistLocalSettings({ tally_theme: themeId, rre_aurora_default_v1: '1' });

  // Update theme swatch cards in modal
  THEMES.forEach(t => {
    const card = document.getElementById(`theme-card-${t}`);
    if (card) {
      const activeTag = card.querySelector('.theme-active-tag');
      if (t === themeId) {
        card.classList.add('active');
        if (activeTag) activeTag.classList.remove('hidden');
      } else {
        card.classList.remove('active');
        if (activeTag) activeTag.classList.add('hidden');
      }
    }
  });

  if (window.lucide) window.lucide.createIcons();
}

// The Theme window (side menu "Theme", top bar, Alt+T): Light or Dark
function currentMode() { return window.RREAurora && window.RREAurora.mode ? window.RREAurora.mode() : 'light'; }
function markModeCards() {
  const m = currentMode();
  ['light', 'dark'].forEach((k) => {
    const card = document.getElementById(`theme-mode-${k}`);
    if (!card) return;
    card.classList.toggle('active', k === m);
    card.setAttribute('aria-pressed', k === m ? 'true' : 'false');
    const tag = card.querySelector('.theme-active-tag');
    if (tag) tag.classList.toggle('hidden', k !== m);
  });
}
function chooseMode(m) {
  if (window.RREAurora && window.RREAurora.setMode) window.RREAurora.setMode(m === 'dark' ? 'dark' : 'light');
  markModeCards();
}
function openThemeSelectorModal() {
  applyTheme('aurora', false, false);
  openModal('themeSelectorModal');
  markModeCards();
}

// Alt+T style quick switch: Light <-> Dark
function cycleNextTheme() {
  chooseMode(currentMode() === 'dark' ? 'light' : 'dark');
}

// ========================================================
// 2. INITIALIZATION & SESSION LOADING
// ========================================================
document.addEventListener('DOMContentLoaded', async () => {
  const authOn = window.__RRE_AUTH_ENABLED === true;
  if (authOn && window.__RRE_REDIRECTING) return; // no valid session: session-guard.js is already sending the person to the sign-in page
  try {
    initTheme();
    setupKeyboardShortcuts();
    if (window.lucide) window.lucide.createIcons();

    if (authOn) {
      const saved = window.__RRE_SESSION || {};
      let who = saved.user || null, perms = saved.permissions || null;
      try {
        const res = await fetch('/api/auth/me', { cache: 'no-store' });
        if (res.status === 401 || res.status === 403) { window.startWithFreshLogin(); return; }
        const j = await res.json();
        if (j && j.success && j.data) {
          if (j.data.must_change_password && !saved.auto) { location.replace('login.html?switch=1'); return; }
          who = j.data.user; perms = j.data.permissions;
          try { localStorage.setItem('tally_user_session', JSON.stringify({ ...saved, user: who, permissions: perms, modules: who.modules })); } catch (e) { /* ignore */ }
        }
      } catch (netErr) { /* server not reachable: keep the saved copy so the screen can still draw */ }
      if (!who) { window.startWithFreshLogin(); return; }
      appState.currentUser = who;
      appState.permissions = perms || getOfflineRolePermissions(who.role === 'Administrator' ? 'Owner' : who.role);
      window.dispatchEvent(new CustomEvent('rre:session', { detail: { user: who, permissions: appState.permissions } }));
    } else {
      // Login setups hidden right now: open straight into the workspace with full Owner access
      appState.currentUser = { id: 1, username: 'Administrator', full_name: 'Administrator', role: 'Owner' };
      appState.permissions = getOfflineRolePermissions('Owner');
    }
    updateUserDisplay();
    applyRolePermissions();
    showGateway();
  } catch (initErr) {
    console.error('Initial mount error:', initErr);
    showGateway();
  } finally {
    const hide = document.getElementById('rre-sg'); if (hide) hide.remove();
    // Asynchronously load backend data in background without blocking UI rendering
    Promise.allSettled([loadGatewayInfo(), loadMasters()]).then(() => {
      if (window.lucide) window.lucide.createIcons();
    });
  }
});

function updateUserDisplay() {
  const user = appState.currentUser;
  const userEl = document.getElementById('top-user-name');
  const roleEl = document.getElementById('top-user-role');
  const topUsersBtn = document.getElementById('btn-top-users');

  if (!user) {
    if (userEl) userEl.textContent = 'Not Logged In';
    if (roleEl) {
      roleEl.textContent = 'Login Required';
      roleEl.className = 'px-1.5 py-0.2 rounded text-[9px] font-extrabold uppercase border bg-slate-700 text-slate-300 border-slate-600';
    }
    if (topUsersBtn) topUsersBtn.classList.add('hidden');
    return;
  }

  if (userEl) userEl.textContent = user.username;
  if (roleEl) {
    roleEl.textContent = user.role;
    // Apply role-specific color classes
    roleEl.className = 'px-1.5 py-0.2 rounded text-[9px] font-extrabold uppercase border ';
    switch (user.role) {
      case 'Owner':
        roleEl.className += 'bg-purple-500/30 text-purple-300 border-purple-500/40';
        break;
      case 'Accountant':
        roleEl.className += 'bg-blue-500/30 text-blue-300 border-blue-500/40';
        break;
      case 'Data Entry':
        roleEl.className += 'bg-amber-500/30 text-amber-300 border-amber-500/40';
        break;
      case 'Auditor':
        roleEl.className += 'bg-emerald-500/30 text-emerald-300 border-emerald-500/40';
        break;
      case 'Guest':
        roleEl.className += 'bg-teal-500/30 text-teal-300 border-teal-500/40';
        break;
      case 'Viewer':
      default:
        roleEl.className += 'bg-slate-500/30 text-slate-300 border-slate-500/40';
        break;
    }
  }
}

function applyRolePermissions() {
  const perms = appState.permissions || {};
  const isOwner = (appState.currentUser?.role === 'Owner');

  // Top header user security button
  const topUsersBtn = document.getElementById('btn-top-users');
  if (topUsersBtn) {
    if (perms.canManageUsers || isOwner) topUsersBtn.classList.remove('hidden');
    else topUsersBtn.classList.add('hidden');
  }

  // Gateway items
  const gwSecurity = document.getElementById('gw-user-security');
  if (gwSecurity) {
    if (perms.canManageUsers || isOwner) gwSecurity.classList.remove('hidden');
    else gwSecurity.classList.add('hidden');
  }

  const gwClean = document.getElementById('gw-clean-slate');
  if (gwClean) {
    if (perms.canCleanSlate || isOwner) gwClean.classList.remove('hidden');
    else gwClean.classList.add('hidden');
  }

  const gwAlter = document.getElementById('gw-alter-company');
  if (gwAlter) {
    if (perms.canAlterCompany || isOwner) gwAlter.classList.remove('hidden');
    else gwAlter.classList.add('hidden');
  }

  // Voucher submission button badge
  const btnSaveVoucher = document.getElementById('btn-save-voucher');
  if (btnSaveVoucher) {
    if (perms.canCreateVouchers) {
      btnSaveVoucher.disabled = false;
      btnSaveVoucher.classList.remove('opacity-50', 'cursor-not-allowed', 'bg-slate-600');
      btnSaveVoucher.classList.add('bg-[#1f3a52]', 'hover:bg-[#162a3b]');
      btnSaveVoucher.innerHTML = '<span>Accept / Save (Enter)</span><i data-lucide="check" class="w-4 h-4 text-emerald-400"></i>';
    } else {
      btnSaveVoucher.disabled = true;
      btnSaveVoucher.classList.add('opacity-50', 'cursor-not-allowed', 'bg-slate-600');
      btnSaveVoucher.classList.remove('bg-[#1f3a52]', 'hover:bg-[#162a3b]');
      btnSaveVoucher.innerHTML = '<span>Read-Only Account</span><i data-lucide="lock" class="w-4 h-4 text-rose-300"></i>';
    }
    if (window.lucide) window.lucide.createIcons();
  }
}

function checkPermission(permKey, actionName) {
  return true;
}

function showLoginView() {
  showGateway();
}

function startWithFreshLogin() {
  try { localStorage.removeItem('tally_user_session'); sessionStorage.removeItem('rre_alive'); } catch (e) { /* ignore */ }
  if (window.__RRE_AUTH_ENABLED !== true) { showGateway(); return; }
  window.__RRE_REDIRECTING = true;
  location.replace('login.html?expired=1');
}

function toggleFreshLoginStartup(checked) {
  // Direct standalone access mode
}

async function handleLogin(e) {
  if (e) e.preventDefault();
  const username = (document.getElementById('login-username')?.value || 'admin').trim();
  const password = document.getElementById('login-password')?.value || '';
  const errEl = document.getElementById('login-error-msg');
  const errText = document.getElementById('login-error-text');

  if (errEl) errEl.classList.add('hidden');

  let loginData = null;

  try {
    const res = await fetchApi('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });

    const data = await res.json();
    if (!res.ok || !data.success) {
      if (errEl) errEl.classList.remove('hidden');
      if (errText) errText.textContent = data.error || 'Invalid credentials or inactive user account.';
      return;
    }

    loginData = data.data;
  } catch (netErr) {
    if (errEl) errEl.classList.remove('hidden');
    if (errText) errText.textContent = 'Cannot reach the RRE Entries server. Please make sure the application is running, then try again.';
    return;
  }

  if (loginData) {
    if (errEl) errEl.classList.add('hidden');

    appState.currentUser = loginData.user;
    appState.permissions = loginData.permissions;

    localStorage.setItem('tally_user_session', JSON.stringify({
      user: loginData.user,
      permissions: loginData.permissions,
      token: loginData.token
    }));

    const ribbon = document.getElementById('header-ribbon');
    if (ribbon) ribbon.classList.remove('opacity-40');

    updateUserDisplay();
    applyRolePermissions();
    showGateway();
    if (loginData.must_change_password && window.RREAccounts) window.RREAccounts.promptPasswordChange();
  }
}

async function handleLogout() {
  if (window.__RRE_AUTH_ENABLED !== true) { startWithFreshLogin(); return; }
  try { await fetch('/api/auth/logout', { method: 'POST', keepalive: true }); } catch (e) { /* the server may be gone: leave anyway */ }
  try { if (window.RREInventory && window.RREInventory.signOut) window.RREInventory.signOut(); } catch (e) { /* ignore */ }
  try { localStorage.removeItem('tally_user_session'); sessionStorage.removeItem('rre_alive'); } catch (e) { /* ignore */ }
  window.__RRE_REDIRECTING = true;
  location.replace('login.html');
}

function openRegisterModal() {
  openModal('registerModal');
  const nameInput = document.getElementById('reg-fullname');
  if (nameInput) nameInput.focus();
  const errEl = document.getElementById('reg-error-msg');
  if (errEl) errEl.classList.add('hidden');
}

function openGoogleLoginModal() {
  openModal('googleLoginModal');
  const emailInput = document.getElementById('google-email');
  if (emailInput) emailInput.focus();
  const errEl = document.getElementById('google-error-msg');
  if (errEl) errEl.classList.add('hidden');
}

function fillGoogleProfile(email, name, role) {
  const emailInput = document.getElementById('google-email');
  const nameInput = document.getElementById('google-name');
  const roleInput = document.getElementById('google-role');
  if (emailInput) emailInput.value = email;
  if (nameInput) nameInput.value = name;
  if (roleInput) roleInput.value = role;
}

async function handleRegister(e) {
  if (e) e.preventDefault();
  const full_name = (document.getElementById('reg-fullname')?.value || '').trim();
  const email = (document.getElementById('reg-email')?.value || '').trim();
  const username = (document.getElementById('reg-username')?.value || '').trim();
  const password = (document.getElementById('reg-password')?.value || '').trim();
  const role = document.getElementById('reg-role')?.value || 'Accountant';
  const errEl = document.getElementById('reg-error-msg');
  const errText = document.getElementById('reg-error-text');
  const submitBtn = document.getElementById('btn-reg-submit');

  if (errEl) errEl.classList.add('hidden');
  if (!full_name || !email || !password) {
    if (errEl) errEl.classList.remove('hidden');
    if (errText) errText.textContent = 'Please fill in your full name, email address, and password.';
    return;
  }

  const origBtnText = submitBtn ? submitBtn.innerHTML : '';
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<span class="inline-block animate-spin mr-1">⌛</span> Registering in Authenticator...';
  }

  let authData = null;

  try {
    const res = await fetchApi('/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ full_name, email, username, password, role })
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      if (errEl) errEl.classList.remove('hidden');
      if (errText) errText.textContent = data.error || 'Registration failed.';
      if (submitBtn) { submitBtn.disabled = false; submitBtn.innerHTML = origBtnText; }
      return;
    }
    authData = data.data;
    if (authData && authData.pending) {
      authData = null;
      closeModal('registerModal');
      alert(data.data.message);
    }
  } catch (err) {
    if (errEl) errEl.classList.remove('hidden');
    if (errText) errText.textContent = 'Cannot reach the RRE Entries server. Please make sure the application is running, then try again.';
    } finally {
    if (submitBtn) { submitBtn.disabled = false; submitBtn.innerHTML = origBtnText; }
  }

  if (authData) {
    closeModal('registerModal');
    appState.currentUser = authData.user;
    appState.permissions = authData.permissions;

    localStorage.setItem('tally_user_session', JSON.stringify({
      user: authData.user,
      permissions: authData.permissions,
      token: authData.token
    }));

    const ribbon = document.getElementById('header-ribbon');
    if (ribbon) ribbon.classList.remove('opacity-40');

    updateUserDisplay();
    applyRolePermissions();
    showGateway();
  }
}

async function handleGoogleAuthSubmit(e) {
  if (e) e.preventDefault();
  const email = (document.getElementById('google-email')?.value || '').trim();
  const name = (document.getElementById('google-name')?.value || '').trim();
  const role = document.getElementById('google-role')?.value || 'Accountant';
  const errEl = document.getElementById('google-error-msg');
  const errText = document.getElementById('google-error-text');
  const submitBtn = document.getElementById('btn-google-submit');

  if (errEl) errEl.classList.add('hidden');
  if (!email) {
    if (errEl) errEl.classList.remove('hidden');
    if (errText) errText.textContent = 'Please enter a valid Google account email.';
    return;
  }

  const origBtnText = submitBtn ? submitBtn.innerHTML : '';
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<span class="inline-block animate-spin mr-1">⌛</span> Authenticating with Google...';
  }

  let authData = null;

  try {
    const res = await fetchApi('/auth/google', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        name: name || email.split('@')[0],
        role,
        google_id: 'g_' + Math.abs(email.split('').reduce((a, b) => { a = ((a << 5) - a) + b.charCodeAt(0); return a & a; }, 0)).toString(16)
      })
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      if (errEl) errEl.classList.remove('hidden');
      if (errText) errText.textContent = data.error || 'Google authentication failed.';
      if (submitBtn) { submitBtn.disabled = false; submitBtn.innerHTML = origBtnText; }
      return;
    }
    authData = data.data;
  } catch (err) {
    if (errEl) errEl.classList.remove('hidden');
    if (errText) errText.textContent = 'Cannot reach the RRE Entries server. Please make sure the application is running, then try again.';
    } finally {
    if (submitBtn) { submitBtn.disabled = false; submitBtn.innerHTML = origBtnText; }
  }

  if (authData) {
    closeModal('googleLoginModal');
    appState.currentUser = authData.user;
    appState.permissions = authData.permissions;

    localStorage.setItem('tally_user_session', JSON.stringify({
      user: authData.user,
      permissions: authData.permissions,
      token: authData.token
    }));

    const ribbon = document.getElementById('header-ribbon');
    if (ribbon) ribbon.classList.remove('opacity-40');

    updateUserDisplay();
    applyRolePermissions();
    showGateway();
  }
}

function openAlterCompany() {
  if (appState.currentView === 'view-login' || !appState.currentUser) {
    selectQuickUser('admin');
    const uInput = document.getElementById('login-username');
    if (uInput) uInput.focus();
    return;
  }
  if (!checkPermission('canAlterCompany', 'Company Alteration Profile')) return;
  fillCompanyForm();
  openModal('alterCompanyModal');
}
function fillCompanyForm() {
  const c = appState.company || {};
  const form = document.getElementById('form-alter-company');
  if (!form) return;
  for (const [field, key] of [['company_name', 'name'], ['formal_name', 'formal_name'], ['company_gstin', 'gstin'], ['company_pan', 'pan'], ['company_state', 'state'], ['company_state_code', 'state_code'], ['company_address', 'address'], ['company_pin', 'pin_code']]) form[field].value = c[key] || '';
}

async function startCleanSlate() {
  if (appState.currentView !== 'view-login' && !checkPermission('canCleanSlate', 'Clean Slate / Books Wipe')) return;
  if (!confirm("Wipe demo vouchers and start with Clean Production Slate? This gives you 0 vouchers and ₹0.00 balances, ready for entering your real business data.")) {
    return;
  }
  try {
    const res = await fetchApi('/company/clean-slate', { method: 'POST' });
    const json = await res.json();
    if (json.success) {
      alert("Clean slate ready! Your accounting book now has 0 vouchers and ₹0 balances.");
      await loadMasters();
      await loadGatewayInfo();
      if (appState.currentView === 'view-login') {
        handleLogin();
      } else {
        showGateway();
      }
    } else {
      alert("Error: " + (json.error || 'Failed to clean slate'));
    }
  } catch (err) {
    alert("Error resetting to clean slate: " + err.message);
  }
}

async function loadDemoData() {
  if (appState.currentView !== 'view-login' && !checkPermission('canCleanSlate', 'Load Sample Demo Data')) return;
  if (!confirm("Load Sample Demo Data? This will populate the system with sample screw compressor transactions for demonstration and practice.")) {
    return;
  }
  try {
    const res = await fetchApi('/company/load-demo', { method: 'POST' });
    const json = await res.json();
    if (json.success) {
      alert("Sample demo data loaded!");
      await loadMasters();
      await loadGatewayInfo();
      if (appState.currentView === 'view-login') {
        handleLogin();
      } else {
        showGateway();
      }
    } else {
      alert("Error: " + (json.error || 'Failed to load demo data'));
    }
  } catch (err) {
    alert("Error loading demo data: " + err.message);
  }
}

async function handleUpdateCompany(e) {
  e.preventDefault();
  const form = document.getElementById('form-alter-company');
  const payload = {
    name: form['company_name'].value,
    formal_name: form['formal_name'].value,
    gstin: form['company_gstin'].value,
    pan: form['company_pan'].value,
    state: form['company_state'].value,
    state_code: form['company_state_code'].value,
    address: form['company_address'].value,
    pin_code: form['company_pin'].value
  };

  try {
    const res = await fetch(`${API_BASE}/company/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const json = await res.json();
    if (json.success) {
      closeModal('alterCompanyModal');
      await loadGatewayInfo();
      alert("Company profile updated successfully!");
    } else {
      alert("Error updating company: " + json.error);
    }
  } catch (err) {
    alert("Error: " + err.message);
  }
}

// The header and the "Gateway of ..." titles carry the name of the company that is open (the product name only until one is known)
const withCompanyName = (text) => (appState.company && appState.company.name ? text.replace('RRE Entries', () => appState.company.name) : text);
function showCompanyNameInTitles() {
  document.querySelectorAll('span').forEach((el) => {
    if (el.children.length) return;
    if (!el.dataset.title && el.textContent.includes('RRE Entries') && el.textContent.trim().match(/^(RRE Entries$|Gateway of RRE Entries|RRE Entries Live)/)) el.dataset.title = el.textContent.trim();
    if (el.dataset.title) el.textContent = withCompanyName(el.dataset.title);
  });
}

async function loadGatewayInfo() {
  try {
    const res = await fetch(`${API_BASE}/gateway/info`);
    const json = await res.json();
    if (!json.success) return;

    const d = json.data;
    appState.company = d.company;
    showReportPeriod();

    // Update Top & Gateway DOM safely
    const companyTitle = d.company?.name || '—';
    const setElText = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };

    setElText('top-company-name', companyTitle);
    setElText('gw-company-name', companyTitle);
    setElText('disp-company-name', companyTitle);
    setElText('au-co', d.company?.name || 'your business'); // the dashboard greeting may have been drawn before the name arrived
    setElText('login-company-name', companyTitle);
    showCompanyNameInTitles();

    const detailsStr = `Company No: ${d.company?.company_number || '100000'} | ${d.company?.state || 'Tamil Nadu'} (${d.company?.state_code || '33'})`;
    setElText('login-company-details', detailsStr);

    // Status Badges
    const isClean = d.is_clean_slate;
    const badgeText = isClean ? 'Clean Slate (₹0)' : d.is_demo_data ? 'Sample Demo Data' : 'Live Books';
    const badgeClass = isClean
      ? 'px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
      : 'px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30';

    const topBadge = document.getElementById('top-company-badge');
    if (topBadge) {
      topBadge.textContent = badgeText;
      topBadge.className = badgeClass;
    }

    const loginBadge = document.getElementById('login-status-badge');
    if (loginBadge) {
      loginBadge.textContent = isClean ? 'Clean Production Slate' : 'Sample Demo Data';
      loginBadge.className = isClean
        ? 'px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800'
        : 'px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800';
    }

    showWorkingDate(); // today on this computer (or the date chosen with F2 today), not the date of the last voucher
    showReportPeriod();
    setElText('gateway-vouchers-count', d.total_vouchers ?? 0);
    setElText('gateway-ledgers-count', d.total_ledgers ?? 0);

    setElText('gw-company-gstin', d.company?.gstin || '-');
    setElText('gw-company-no', d.company?.company_number || '100000');

    if (d.last_voucher) {
      setElText('gateway-last-voucher', `${formatDateDisplay(d.last_voucher.date)} (${d.last_voucher.voucher_no})`);
    } else {
      setElText('gateway-last-voucher', 'None');
    }

    // Populate Alter Company inputs
    const altForm = document.getElementById('form-alter-company');
    if (altForm && d.company) {
      altForm['company_name'].value = d.company.name || '';
      altForm['formal_name'].value = d.company.formal_name || '';
      altForm['company_gstin'].value = d.company.gstin || '';
      altForm['company_pan'].value = d.company.pan || '';
      altForm['company_state'].value = d.company.state || 'Tamil Nadu';
      altForm['company_state_code'].value = d.company.state_code || '33';
      altForm['company_address'].value = d.company.address || '';
      altForm['company_pin'].value = d.company.pin_code || '';
    }
  } catch (err) {
    console.error('Failed to load gateway info:', err);
  }
}

async function loadMasters() {
  const safeFetchJson = async (url) => {
    try {
      const r = await fetch(url);
      if (!r.ok) return { success: false };
      return await r.json();
    } catch (e) {
      return { success: false };
    }
  };

  try {
    const [ledgersRes, itemsRes, groupsRes, stockGroupsRes, godownsRes, uomRes, centresRes] = await Promise.all([
      safeFetchJson(`${API_BASE}/masters/ledgers`),
      safeFetchJson(`${API_BASE}/masters/stock-items`),
      safeFetchJson(`${API_BASE}/masters/groups`),
      safeFetchJson(`${API_BASE}/masters/stock-groups`),
      safeFetchJson(`${API_BASE}/masters/godowns`),
      safeFetchJson(`${API_BASE}/masters/uom`),
      safeFetchJson(`${API_BASE}/masters/cost-centres`)
    ]);

    if (ledgersRes?.success && Array.isArray(ledgersRes.data)) appState.ledgers = ledgersRes.data;
    if (itemsRes?.success && Array.isArray(itemsRes.data)) appState.stockItems = itemsRes.data;
    if (groupsRes?.success && Array.isArray(groupsRes.data)) appState.groups = groupsRes.data;
    if (stockGroupsRes?.success && Array.isArray(stockGroupsRes.data)) appState.stockGroups = stockGroupsRes.data;
    if (godownsRes?.success && Array.isArray(godownsRes.data)) appState.godowns = godownsRes.data;
    if (uomRes?.success && Array.isArray(uomRes.data)) appState.uoms = uomRes.data;
    if (centresRes?.success && Array.isArray(centresRes.data)) appState.costCentres = centresRes.data;

    populateLedgerDropdowns();
    populateStockDropdowns();
    refreshVoucherSelects();
  } catch (err) {
    console.error('Failed to load masters:', err);
  }
}

// Populate Modal Selects
/** The groups as the tree they form: each group followed by its sub-groups, [{ g, depth }] (primary groups in their usual order). */
function groupTreeOrder(groups) {
  const kids = new Map();
  for (const g of groups || []) { const k = g.parent_id || 0; if (!kids.has(k)) kids.set(k, []); kids.get(k).push(g); }
  const out = [], seen = new Set();
  const walk = (pid, depth) => {
    const list = (kids.get(pid) || []).slice().sort((a, b) => (pid ? String(a.name).localeCompare(String(b.name)) : a.id - b.id));
    for (const g of list) { if (seen.has(g.id)) continue; seen.add(g.id); out.push({ g, depth }); walk(g.id, depth + 1); }
  };
  walk(0, 0);
  for (const g of groups || []) if (!seen.has(g.id)) out.push({ g, depth: 0 }); // a group whose parent is missing is still offered
  return out;
}
window.groupTreeOrder = groupTreeOrder;
const groupOptionLabel = ({ g, depth }) => `${'\u00a0\u00a0\u00a0'.repeat(depth)}${depth ? '└ ' : ''}${escapeHtml(g.name)} (${escapeHtml(g.nature)})`;
function populateLedgerDropdowns() {
  const modalGroupSelect = document.getElementById('m-ledger-group');
  if (modalGroupSelect && appState.groups) {
    const keep = modalGroupSelect.value;
    modalGroupSelect.innerHTML = groupTreeOrder(appState.groups).map((n) => `<option value="${n.g.id}">${groupOptionLabel(n)}</option>`).join('');
    if (keep && [...modalGroupSelect.options].some((o) => o.value === keep)) modalGroupSelect.value = keep;
  }
  const parentGroupSelect = document.getElementById('m-group-parent');
  if (parentGroupSelect && appState.groups) {
    parentGroupSelect.innerHTML = '<option value="">Primary (Top Level Group)</option>' +
      groupTreeOrder(appState.groups).map((n) => `<option value="${n.g.id}">${groupOptionLabel(n)}</option>`).join('');
  }
}

function populateStockDropdowns() {
  const itemGroupSelect = document.getElementById('m-item-group');
  const itemUomSelect = document.getElementById('m-item-uom');

  if (itemGroupSelect && appState.stockGroups) {
    itemGroupSelect.innerHTML = appState.stockGroups.map(g => `<option value="${g.id}">${escapeHtml(g.name)}</option>`).join('');
  }
  if (itemUomSelect && appState.uoms) {
    window.RREUnits.fillSelect(itemUomSelect);
  }
}

// ========================================================
// 2. VIEW MANAGEMENT (GATEWAY, DASHBOARD & REPORTS)
// ========================================================
const VIEWS = [
  'view-dashboard',
  'view-gateway',
  'view-display-more',
  'view-voucher',
  'view-balance-sheet',
  'view-profit-loss',
  'view-trial-balance',
  'view-stock-summary',
  'view-daybook',
  'view-ratio-analysis',
  'view-gst',
  'view-outstandings',
  'view-bank-recon',
  'view-chart-accounts'
];

const VIEW_BREADCRUMBS = {
  'view-login': 'Security & Company Login',
  'view-dashboard': 'RRE Entries Live Dashboard',
  'view-gateway': 'Gateway of RRE Entries',
  'view-display-more': 'Gateway of RRE Entries > Display More Reports',
  'view-voucher': 'Gateway of RRE Entries > Accounting Voucher Creation',
  'view-balance-sheet': 'Gateway of RRE Entries > Balance Sheet',
  'view-profit-loss': 'Gateway of RRE Entries > Profit & Loss A/c',
  'view-trial-balance': 'Gateway of RRE Entries > Trial Balance',
  'view-stock-summary': 'Gateway of RRE Entries > Stock Summary',
  'view-daybook': 'Gateway of RRE Entries > Day Book',
  'view-ratio-analysis': 'Gateway of RRE Entries > Ratio Analysis',
  'view-gst': 'Gateway of RRE Entries > GST Portal (GSTR-1 & 3B)',
  'view-outstandings': 'Gateway of RRE Entries > Outstandings (Ageing)',
  'view-bank-recon': 'Gateway of RRE Entries > Bank Reconciliation (BRS)',
  'view-chart-accounts': 'Gateway of RRE Entries > Chart of Accounts'
};

function refreshIcons(rootEl) {
  try {
    if (!window.lucide) return;
    const scope = rootEl || document;
    if (scope.querySelector && scope.querySelector('[data-lucide]')) {
      window.lucide.createIcons({ root: scope });
    }
  } catch (e) {}
}

function showView(viewId) {
  VIEWS.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.classList.add('hidden');
  });

  const target = document.getElementById(viewId);
  if (target) {
    target.classList.remove('hidden');
    appState.currentView = viewId;
  }

  // Update Breadcrumb and Bottom Status Bar Context
  const label = withCompanyName(VIEW_BREADCRUMBS[viewId] || 'Gateway of RRE Entries');
  const topCrumb = document.getElementById('top-breadcrumb');
  if (topCrumb) topCrumb.textContent = label;
  const statusCtx = document.getElementById('status-bar-context');
  if (statusCtx) statusCtx.textContent = label;

  refreshIcons(target || document);
}

function showGateway() {
  const ribbon = document.getElementById('header-ribbon');
  if (ribbon) ribbon.classList.remove('opacity-40');
  showView('view-gateway');
  loadGatewayInfo();
}

function showDisplayMoreMenu() {
  showView('view-display-more');
}

function toggleDashboard() {
  if (appState.currentView === 'view-dashboard') {
    showGateway();
  } else {
    showView('view-dashboard');
    loadDashboard();
  }
}

async function loadDashboard() {
  try {
    const dp = reportPeriod();
    const res = await fetch(`${API_BASE}/dashboard/tiles?from=${dp.from}&date=${dp.to}`);
    const json = await res.json();
    if (!json.success) return;

    const d = json.data;
    // Balance Sheet
    document.getElementById('dash-bs-assets').textContent = formatCurrency(d.balance_sheet_tile.total_assets);
    document.getElementById('dash-bs-liab').textContent = formatCurrency(d.balance_sheet_tile.total_liabilities);
    document.getElementById('dash-bs-wc').textContent = formatCurrency(d.balance_sheet_tile.working_capital);

    // P&L
    document.getElementById('dash-pl-sales').textContent = formatCurrency(d.profit_loss_tile.sales);
    document.getElementById('dash-pl-gp').textContent = formatCurrency(d.profit_loss_tile.gross_profit);
    document.getElementById('dash-pl-np').textContent = formatCurrency(d.profit_loss_tile.net_profit);

    // Debtors
    document.getElementById('dash-debtors-total').textContent = formatCurrency(d.debtors_tile.total);
    document.getElementById('dash-debtors-list').innerHTML = (d.debtors_tile.top_debtors || []).map(deb => `
      <div class="flex justify-between border-b border-slate-100 py-0.5">
        <span class="truncate max-w-[170px] text-slate-700">${escapeHtml(deb.name)}</span>
        <span class="font-mono text-slate-900 font-bold">${formatCurrency(deb.balance)}</span>
      </div>
    `).join('') || '<div class="text-slate-400">No overdue receivables</div>';

    // Creditors
    document.getElementById('dash-creditors-total').textContent = formatCurrency(d.creditors_tile.total);
    document.getElementById('dash-creditors-list').innerHTML = (d.creditors_tile.top_creditors || []).map(crd => `
      <div class="flex justify-between border-b border-slate-100 py-0.5">
        <span class="truncate max-w-[170px] text-slate-700">${escapeHtml(crd.name)}</span>
        <span class="font-mono text-slate-900 font-bold">${formatCurrency(crd.balance)}</span>
      </div>
    `).join('') || '<div class="text-slate-400">No pending payables</div>';

    // Cash & Funds
    document.getElementById('dash-cash-total').textContent = formatCurrency(d.funds_flow_tile.cash_bank_balance);
    document.getElementById('dash-inflow').textContent = formatCurrency(d.funds_flow_tile.inflow);
    document.getElementById('dash-outflow').textContent = formatCurrency(d.funds_flow_tile.outflow);

    // Stock
    document.getElementById('dash-stock-val').textContent = formatCurrency(d.stock_tile.total_valuation);
    document.getElementById('dash-stock-list').innerHTML = (d.stock_tile.top_items || []).map(it => `
      <div class="flex justify-between border-b border-slate-100 py-0.5">
        <span class="truncate max-w-[170px] text-slate-700">${escapeHtml(it.name)}</span>
        <span class="font-mono text-blue-700 font-bold">${Number(it.closing_qty) || 0} ${escapeHtml(it.uom_symbol || '')}</span>
      </div>
    `).join('') || '<div class="text-slate-400">No stock items</div>';

    // AI Financial Intelligence & Anomaly Banner update
    try {
      const aiRes = await fetchApi('/ai/insights');
      const aiJson = await aiRes.json();
      if (aiJson.success) {
        const badge = document.getElementById('dash-ai-score-badge');
        const summary = document.getElementById('dash-ai-summary');
        if (badge) {
          badge.textContent = `${aiJson.health_score}% Compliance`;
          badge.className = `px-2 py-0.2 rounded-full text-[10px] font-black font-mono ${aiJson.health_score >= 80 ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40' : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'}`;
        }
        if (summary) {
          summary.textContent = aiJson.issues?.length > 0
            ? `${aiJson.issues.length} anomaly detected: ${aiJson.issues[0].title}. Click Ask AI Copilot to resolve.`
            : `Continuous double-entry verification active: ${aiJson.metrics?.voucher_count || 0} balanced vouchers, zero discrepancies.`;
        }
      }
    } catch (e) {}

  } catch (err) {
    console.error('Failed to load Dashboard tiles:', err);
  }
}

function openReport(reportType) {
  if (['balance-sheet', 'profit-loss', 'trial-balance', 'ratio-analysis'].includes(reportType)) {
    if (!checkPermission('canViewFinancials', 'Financial Statements & Ratio Analysis')) return;
  }
  if (reportType === 'balance-sheet') {
    showView('view-balance-sheet');
    loadBalanceSheet();
  } else if (reportType === 'profit-loss') {
    showView('view-profit-loss');
    loadProfitLoss();
  } else if (reportType === 'trial-balance') {
    showView('view-trial-balance');
    loadTrialBalance();
  } else if (reportType === 'stock-summary') {
    showView('view-stock-summary');
    loadStockSummary();
  } else if (reportType === 'daybook') {
    showView('view-daybook');
    loadDaybook();
  } else if (reportType === 'ratio-analysis') {
    showView('view-ratio-analysis');
    loadRatioAnalysis();
  } else if (reportType === 'gst') {
    showView('view-gst');
    loadGSTReport();
  } else if (reportType === 'outstandings') {
    showView('view-outstandings');
    loadOutstandings();
  } else if (reportType === 'bank-recon') {
    showView('view-bank-recon');
    loadBankReconciliation();
  } else if (reportType === 'chart-accounts') {
    showView('view-chart-accounts');
    if (!appState.groups || !appState.groups.length || !appState.ledgers || !appState.ledgers.length) {
      loadMasters().then(() => loadChartOfAccountsTree());
    } else {
      loadChartOfAccountsTree();
    }
  }
}

// ========================================================
// 3. VOUCHER CREATION & ITEM INVOICING ENGINE
// ========================================================
function openVoucherScreen(type = 'Sales') {
  appState.currentVoucherType = type;
  if (window.RREInvGST) window.RREInvGST.reset(); // GST details of the last invoice are not carried over
  appState.contraGrid = false;
  if (appState.editingVoucher) { // leaving an altered voucher: its narration and reference must not stay in the next, new voucher
    for (const id of ['v-narration', 'v-ref']) { const el = document.getElementById(id); if (el) el.value = ''; }
  }
  appState.editingVoucher = null; // a fresh voucher (Alter sets this again after the form is drawn)
  const typeSel = document.getElementById('v-select-type'); if (typeSel) typeSel.disabled = false;
  showView('view-voucher');
  if (appState.ledgers && appState.ledgers.length) setTimeout(loadMasters, 0); // pick up ledgers added since (other screen or user)
  else {
    loadMasters().then(() => {
      if (appState.currentVoucherType === 'Contra') resetContraForm();
      populatePartyDropdown();
      if (appState.voucherMode === 'manual') initAccountingVoucherEntries(appState.currentVoucherType);
    });
  }

  const select = document.getElementById('v-select-type');
  if (select) select.value = type;

  // Set default mode: Sales/Purchase default to 'invoice', others default to 'manual'
  if (['Sales', 'Purchase'].includes(type)) {
    setVoucherMode('invoice');
  } else {
    setVoucherMode('manual');
  }

  // Update Badge & Voucher Number
  updateVoucherMeta(type);
  populatePartyDropdown();

  // Reset Tables & Stale Form Inputs
  document.getElementById('invoice-items-tbody').innerHTML = '';
  document.getElementById('voucher-entries-tbody').innerHTML = '';
  const refEl = document.getElementById('v-ref'); if (refEl) refEl.value = '';
  const narEl = document.getElementById('v-narration'); if (narEl) narEl.value = '';
  const aiPromptEl = document.getElementById('voucher-ai-prompt-input'); if (aiPromptEl) aiPromptEl.value = '';

  if (appState.voucherMode === 'invoice') {
    addInvoiceItemRow();
  } else {
    initAccountingVoucherEntries(type);
  }
  syncPaymentModeUI(type);
  syncContraUI(type);
}

// "New Voucher": a clean form of the type on screen (asks first when something typed would be lost)
function newVoucherNow() {
  const nav = window.RREVoucherNav;
  if (nav && nav.dirty() && !confirm('Discard what is typed and start a new voucher?')) return;
  openVoucherScreen(appState.editingVoucher ? appState.editingVoucher.voucher_type : appState.currentVoucherType);
}
window.newVoucherNow = newVoucherNow;
function switchVoucherType(type) {
  openVoucherScreen(type);
}

// Alter (from the Day Book): the saved voucher is loaded into this same voucher form; saving replaces it (PUT /api/vouchers/:id) instead
// of posting a new one. Item invoices open with their items; other vouchers with their Dr / Cr lines.
async function openVoucherForAlter(id) {
  try {
    if (!appState.ledgers || !appState.ledgers.length) await loadMasters();
    const res = await fetch(`${API_BASE}/vouchers/${id}`); // also remembers the version this alteration is made from (live-sync.js)
    const j = await res.json();
    if (!j.success) { alert(`Cannot open the voucher: ${j.error}`); return; }
    const v = j.data;
    openVoucherScreen(v.voucher_type);
    const set = (elId, val) => { const el = document.getElementById(elId); if (el) el.value = val == null ? '' : val; };
    voucherNumbering.seq++; document.getElementById('v-no').readOnly = false;
    set('v-no', v.voucher_no); set('v-date', v.date); set('v-ref', v.reference_no); set('v-narration', v.narration);
    const party = document.getElementById('v-party-ledger');
    if (party && v.party_ledger_id) {
      if (![...party.options].some((o) => o.value === String(v.party_ledger_id))) {
        const l = appState.ledgers.find((x) => x.id === v.party_ledger_id);
        party.insertAdjacentHTML('beforeend', `<option value="${v.party_ledger_id}">${escapeHtml(l ? l.name : v.party_name || 'Party')}</option>`);
      }
      party.value = String(v.party_ledger_id); handlePartyChange();
    }
    const inv = v.inventory || [];
    if (inv.length && ['Sales', 'Purchase', 'Credit Note', 'Debit Note'].includes(v.voucher_type)) {
      setVoucherMode('invoice');
      document.getElementById('invoice-items-tbody').innerHTML = '';
      for (const it of inv) {
        addInvoiceItemRow();
        const tr = document.querySelector('#invoice-items-tbody tr:last-child');
        tr.querySelector('.item-select').value = String(it.stock_item_id);
        if (it.godown_id) tr.querySelector('.item-godown').value = String(it.godown_id);
        tr.querySelector('.item-qty').value = it.entry_qty != null ? it.entry_qty : it.quantity; tr.querySelector('.item-rate').value = it.entry_rate != null ? it.entry_rate : it.rate; tr.querySelector('.item-disc').value = it.discount_pct || 0;
        if (window.RREUnits) await window.RREUnits.lineUnits(tr, it.entry_uom);
      }
      window.RREInvGST.load(v); // this invoice's own GST details, rates and tax amounts
      const bill = (v.bill_allocations || [])[0];
      if (bill) { set('bill-ref-type', bill.bill_type); set('bill-ref-name', bill.bill_ref); if (bill.due_date) set('bill-due-date', bill.due_date); }
    } else {
      setVoucherMode('manual');
      document.getElementById('voucher-entries-tbody').innerHTML = '';
      for (const e of v.entries || []) {
        const isDr = Number(e.debit_amount) > 0;
        addDoubleEntryRow(isDr ? 'Dr' : 'Cr', e.ledger_id, isDr ? e.debit_amount : e.credit_amount);
        const tr = document.querySelector('#voucher-entries-tbody tr:last-child');
        if (e.cost_centre_id) tr.querySelector('.entry-cc').value = String(e.cost_centre_id);
      }
      recalculateAccountingTotals();
      if (v.voucher_type === 'Contra') {
        appState.currentVoucherType = 'Contra';
        if ((v.entries || []).length === 2) fillContraFromVoucher(v); else appState.contraGrid = true; // an older contra with more lines keeps the Dr / Cr grid
        syncContraUI('Contra');
      }
      if (['Payment', 'Receipt'].includes(v.voucher_type)) {
        appState.currentVoucherType = v.voucher_type;
        syncPaymentModeUI(v.voucher_type); // an older voucher (no mode saved) shows the mode its money ledger implies
        if (v.payment_mode) { set('v-paymode', v.payment_mode); updateRefLabel(v.payment_mode); }
        if (v.voucher_type === 'Payment' && window.RREPayAssist) window.RREPayAssist.preload(v); // the bills this payment settled are shown selected
      }
    }
    appState.editingVoucher = { id: v.id, voucher_no: v.voucher_no, voucher_type: v.voucher_type, keep_stock: !!inv.length && appState.voucherMode !== 'invoice' };
    const typeSel = document.getElementById('v-select-type'); if (typeSel) typeSel.disabled = true; // an alteration keeps the type
    const title = document.getElementById('v-title'); if (title) title.textContent = `Alter ${v.voucher_type} Voucher ${v.voucher_no}`;
  } catch (err) { alert(`Cannot open the voucher: ${err.message}`); }
}

function setVoucherMode(mode) {
  appState.voucherMode = mode;
  const btnInv = document.getElementById('btn-mode-invoice');
  const btnMan = document.getElementById('btn-mode-manual');
  const secInv = document.getElementById('section-item-invoice');
  const secMan = document.getElementById('section-accounting-voucher');

  if (typeof syncContraUI === 'function') setTimeout(() => syncContraUI(appState.currentVoucherType), 0); // a contra keeps its own panel whatever mode is set
  if (mode === 'invoice') {
    btnInv.className = 'px-2.5 py-1 rounded text-[11px] font-bold bg-amber-500 text-slate-900 transition';
    btnMan.className = 'px-2.5 py-1 rounded text-[11px] font-semibold text-slate-300 hover:text-white transition';
    secInv.classList.remove('hidden');
    secMan.classList.add('hidden');
    if (document.getElementById('invoice-items-tbody').children.length === 0) {
      addInvoiceItemRow();
    }
  } else {
    btnMan.className = 'px-2.5 py-1 rounded text-[11px] font-bold bg-amber-500 text-slate-900 transition';
    btnInv.className = 'px-2.5 py-1 rounded text-[11px] font-semibold text-slate-300 hover:text-white transition';
    secMan.classList.remove('hidden');
    secInv.classList.add('hidden');
    if (document.getElementById('voucher-entries-tbody').children.length === 0) {
      initAccountingVoucherEntries(appState.currentVoucherType);
    }
  }
}

function updateVoucherMeta(type) {
  const badge = document.getElementById('v-type-badge');
  const title = document.getElementById('v-title');
  const vNo = document.getElementById('v-no');
  const vDate = document.getElementById('v-date');
  const vRef = document.getElementById('bill-ref-name');

  badge.textContent = `${getFunctionKey(type)}: ${type}`;
  title.textContent = `${type} Voucher Creation`;
  vNo.value = '';
  vRef.value = '';
  vDate.value = workingDate();
  // one id per opened form: a repeated press of Save sends the same request, while the same entry typed again (or by another person) is a new one
  voucherNumbering.formId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  loadVoucherNumber(type);
  document.getElementById('bill-due-date').value = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
}

// The voucher number field follows the company's numbering settings: Automatic shows the next number (the server gives the final one
// while saving, so two people never get the same), Manual leaves it for the person to type. An alteration keeps the saved number.
const voucherNumbering = { seq: 0, method: 'auto', preview: '', pending: Promise.resolve() };
function loadVoucherNumber(type) {
  const seq = ++voucherNumbering.seq;
  const date = (document.getElementById('v-date') || {}).value || '';
  voucherNumbering.preview = '';
  voucherNumbering.pending = fetch(`${API_BASE}/vouchers/settings/numbering?date=${encodeURIComponent(date)}`).then((r) => r.json()).then((j) => {
    const s = j.success && j.data.find((x) => x.voucher_type === type);
    if (!s || seq !== voucherNumbering.seq || appState.editingVoucher) return;
    const vNo = document.getElementById('v-no'), vRef = document.getElementById('bill-ref-name');
    const wasMethod = voucherNumbering.method;
    voucherNumbering.method = s.method;
    voucherNumbering.preview = s.method === 'auto' ? s.next : '';
    vNo.readOnly = s.method === 'auto';
    vNo.title = s.method === 'auto' ? 'Automatic numbering: the final number is given when the voucher is saved' : 'Manual numbering: type the voucher number';
    vNo.placeholder = s.method === 'auto' ? '' : `Type a number, e.g. ${s.next}`;
    if (s.method === 'auto' || wasMethod === 'auto') vNo.value = voucherNumbering.preview;
    if (vRef && !vRef.value) vRef.value = voucherNumbering.preview;
  }).catch(() => { document.getElementById('v-no').readOnly = false; });
  return voucherNumbering.pending;
}
function voucherDateChanged() {
  if (appState.editingVoucher) return;
  const vRef = document.getElementById('bill-ref-name');
  if (vRef && vRef.value === voucherNumbering.preview) vRef.value = '';
  loadVoucherNumber(document.getElementById('v-select-type').value);
}
document.addEventListener('change', (e) => { if (e.target && e.target.id === 'v-date' && voucherNumbering.method === 'auto') voucherDateChanged(); });

function getFunctionKey(type) {
  const map = { Contra: 'F4', Payment: 'F5', Receipt: 'F6', Journal: 'F7', Sales: 'F8', Purchase: 'F9', 'Credit Note': 'Alt+F6', 'Debit Note': 'Alt+F5' };
  return map[type] || 'F8';
}

// is the ledger in this group, or in any sub-group below it?
function underGroup(ledger, ...names) {
  if (!ledger) return false;
  if (names.includes(ledger.group_name)) return true;
  let g = (appState.groups || []).find((x) => x.id === ledger.group_id), n = 0;
  while (g && n++ < 20) { if (names.includes(g.name)) return true; const pid = g.parent_id; g = (appState.groups || []).find((x) => x.id === pid); }
  return false;
}
const CASH_BANK = ['Cash-in-hand', 'Bank Accounts', 'Bank OD A/c'];
function partyLedgers(type) {
  const all = appState.ledgers || [];
  if (['Sales', 'Credit Note'].includes(type)) return all.filter((l) => underGroup(l, 'Sundry Debtors', ...CASH_BANK));
  if (['Purchase', 'Debit Note'].includes(type)) return all.filter((l) => underGroup(l, 'Sundry Creditors', ...CASH_BANK));
  if (type === 'Payment') {
    const rank = (l) => (l.group_nature === 'Expenses' ? 0 : underGroup(l, 'Sundry Creditors') ? 1 : 2);
    return all.filter((l) => !underGroup(l, ...CASH_BANK) && (l.group_nature === 'Expenses' || underGroup(l, 'Sundry Creditors', 'Loans (Liability)', 'Current Liabilities', 'Capital Account', 'Fixed Assets', 'Loans & Advances (Asset)'))).sort((a, b) => rank(a) - rank(b));
  }
  if (type === 'Receipt') {
    const rank = (l) => (underGroup(l, 'Sundry Debtors') ? 0 : l.group_nature === 'Income' ? 1 : 2);
    return all.filter((l) => !underGroup(l, ...CASH_BANK) && (l.group_nature === 'Income' || underGroup(l, 'Sundry Debtors', 'Loans (Liability)', 'Capital Account', 'Loans & Advances (Asset)'))).sort((a, b) => rank(a) - rank(b));
  }
  return all;
}
// a real ledger is an account you can post to; a placeholder that only repeats a group's name ("Sundry Debtors", "Bank Accounts") is not
function isRealLedger(l) {
  const n = String((l && l.name) || '').trim().toLowerCase();
  if (!n) return false;
  return !(appState.groups || []).some((g) => String(g.name || '').trim().toLowerCase() === n);
}
function ledgerOptionList(list, selectedId) {
  return list.filter((l) => isRealLedger(l) || String(l.id) === String(selectedId)).map((l) => `<option value="${l.id}" ${String(l.id) === String(selectedId) ? 'selected' : ''}>${escapeHtml(l.name)}</option>`).join('');
}

// the item list of a Sales / Purchase line: every stock item, then the way to create a new one without leaving the voucher
const NEW_ITEM_VALUE = '__new__';
function itemSelectOptions() {
  return appState.stockItems.map((i) => `<option value="${i.id}" data-rate="${i.standard_price || i.standard_cost || 0}">${escapeHtml(i.name)}</option>`).join('') + `<option value="${NEW_ITEM_VALUE}">+ Create New Stock Item</option>`;
}
// opens the stock item window over the voucher; when it is saved the new item is put on that line (or on a new line)
function createStockItemForVoucher(selectEl) {
  openModal('createStockModal');
  appState.stockTarget = selectEl ? { rowId: selectEl.closest('tr').id } : { rowId: null }; // after openModal, which clears it for every other way of opening the window
  setTimeout(() => { const n = document.getElementById('m-item-name'); if (n) n.focus(); }, 50);
}
window.createStockItemForVoucher = createStockItemForVoucher;
// puts a just-created stock item on the voucher: the chosen line, else the empty last line, else a new line; its sales rate (Sales) or purchase rate (Purchase) fills the rate
function placeNewStockItem(item, target) {
  if (!item || !document.getElementById('invoice-items-tbody')) return;
  let tr = target && target.rowId ? document.getElementById(target.rowId) : null;
  if (!tr) {
    addInvoiceItemRow(); const all = document.querySelectorAll('#invoice-items-tbody tr'); tr = all[all.length - 1];
  }
  const sel = tr.querySelector('.item-select');
  sel.innerHTML = itemSelectOptions();
  sel.value = String(item.id);
  updateRowItemRate(sel);
  const buying = appState.currentVoucherType === 'Purchase';
  const rate = buying ? (item.standard_cost || item.standard_price || 0) : (item.standard_price || item.standard_cost || 0);
  tr.querySelector('.item-rate').value = rate;
  recalculateInvoiceTaxes();
  const q = tr.querySelector('.item-qty'); if (q) { q.focus(); q.select(); }
}
function populatePartyDropdown() {
  const partySelect = document.getElementById('v-party-ledger');
  partySelect.innerHTML = ledgerOptionList(partyLedgers(appState.currentVoucherType));
  handlePartyChange();
}

// masters changed (a ledger or item was just created, here or elsewhere): the open voucher's lists take them, keeping what is chosen
function refreshVoucherSelects() {
  const view = document.getElementById('view-voucher');
  if (!view || view.classList.contains('hidden')) return;
  const refill = (sel, html) => {
    const keep = sel.value, old = [...sel.options].find((o) => o.value === keep);
    sel.innerHTML = html;
    if (!keep) return;
    if (![...sel.options].some((o) => o.value === keep) && old && (appState.ledgers.some((l) => String(l.id) === keep) || sel.classList.contains('item-select'))) sel.appendChild(old);
    if ([...sel.options].some((o) => o.value === keep)) sel.value = keep;
  };
  const party = document.getElementById('v-party-ledger');
  if (party) { const had = party.value; refill(party, ledgerOptionList(partyLedgers(appState.currentVoucherType))); if (!had) handlePartyChange(); }
  document.querySelectorAll('#voucher-entries-tbody .entry-ledger').forEach((s) => refill(s, ledgerOptionList(appState.ledgers, s.value)));
  ['c-from', 'c-to'].forEach((id) => { const s = document.getElementById(id); if (s && contraPanelActive()) refill(s, contraOptions(s.value)); });
  document.querySelectorAll('#invoice-items-tbody .item-select').forEach((s) => { const empty = !s.value || s.value === NEW_ITEM_VALUE; refill(s, itemSelectOptions()); if (empty && s.value) updateRowItemRate(s); });
}

// a ledger created from the voucher screen goes straight into the list the person was on
let lastLedgerSelect = null;
document.addEventListener('focusin', (e) => { const t = e.target; if (t && t.matches && t.matches('#v-party-ledger, .entry-ledger, #c-from, #c-to')) lastLedgerSelect = t; });
function selectNewLedger(id) {
  const s = lastLedgerSelect;
  if (!s || !s.isConnected || !id || ![...s.options].some((o) => o.value === String(id))) return;
  s.value = String(id); s.dispatchEvent(new Event('change', { bubbles: true }));
}

function handlePartyChange() {
  const partySelect = document.getElementById('v-party-ledger');
  const selectedId = parseInt(partySelect.value, 10);
  const party = appState.ledgers.find(l => l.id === selectedId);

  const stateEl = document.getElementById('v-party-state');
  const gstinEl = document.getElementById('v-party-gstin');
  const typeEl = document.getElementById('v-party-gst-type');

  if (!party) { stateEl.textContent = '-'; gstinEl.textContent = '-'; typeEl.textContent = '-'; }
  if (window.RREInvGST) window.RREInvGST.partyChanged(party); // fills the GST details of the invoice from the ledger

  recalculateInvoiceTaxes();
}

// ----------------------------------------------------
// ITEM INVOICE ROWS & AUTOMATIC TAX COMPUTATION
// ----------------------------------------------------
function addInvoiceItemRow() {
  const tbody = document.getElementById('invoice-items-tbody');
  const rowId = `item-row-${Date.now()}-${Math.floor(Math.random()*1000)}`;

  const itemOptions = itemSelectOptions();
  const godownOptions = appState.godowns.map(g => `<option value="${g.id}">${escapeHtml(g.name)}</option>`).join('');

  const firstItem = appState.stockItems[0];
  const initialRate = firstItem ? (firstItem.standard_price || firstItem.standard_cost || 0) : 0;

  const tr = document.createElement('tr');
  tr.id = rowId;
  tr.innerHTML = `
    <td class="p-2">
      <select onchange="updateRowItemRate(this)" class="w-full border border-slate-300 rounded p-1 bg-white font-medium item-select">
        ${itemOptions}
      </select>
    </td>
    <td class="p-2">
      <select class="w-full border border-slate-300 rounded p-1 bg-white item-godown">
        ${godownOptions}
      </select>
    </td>
    <td class="p-2">
      <div class="flex gap-1"><input type="number" step="any" value="1" min="0" oninput="recalculateInvoiceTaxes()" style="min-width:4.5rem" class="w-full border border-slate-300 rounded p-1 text-center font-mono item-qty">
        <select onchange="RREUnits.lineUnitChanged(this)" class="border border-slate-300 rounded p-1 bg-white font-semibold item-uom" aria-label="Unit"></select></div>
    </td>
    <td class="p-2">
      <input type="number" step="0.01" value="${initialRate}" oninput="recalculateInvoiceTaxes()" class="w-full border border-slate-300 rounded p-1 text-right font-mono item-rate">
    </td>
    <td class="p-2">
      <input type="number" step="0.1" value="0" min="0" max="100" oninput="recalculateInvoiceTaxes()" class="w-full border border-slate-300 rounded p-1 text-center font-mono item-disc">
    </td>
    <td class="p-2 item-amount">
      <input type="number" min="0" step="0.01" aria-label="Amount (taxable value)" title="Quantity × rate less discount. Type to set it yourself." class="w-full border border-slate-300 rounded p-1 text-right font-mono font-bold text-slate-800 item-taxable" style="min-width:6.5rem">
    </td>
    <td class="p-2 text-center">
      <button type="button" onclick="removeInvoiceRow('${rowId}')" class="text-red-500 hover:text-red-700 font-bold">✕</button>
    </td>
  `;

  tbody.appendChild(tr);
  if (window.RREInvGST) window.RREInvGST.lineInit(tr);
  if (window.RREUnits) window.RREUnits.lineUnits(tr);
  recalculateInvoiceTaxes();
}

function updateRowItemRate(selectEl) {
  if (selectEl.value === NEW_ITEM_VALUE) { selectEl.value = selectEl.dataset.prev || (appState.stockItems[0] ? String(appState.stockItems[0].id) : ''); createStockItemForVoucher(selectEl); return; }
  selectEl.dataset.prev = selectEl.value;
  const tr = selectEl.closest('tr');
  const selectedOption = selectEl.options[selectEl.selectedIndex];
  const rateInput = tr.querySelector('.item-rate');
  const rate = parseFloat(selectedOption.getAttribute('data-rate')) || 0;
  rateInput.value = rate;
  if (window.RREInvGST) window.RREInvGST.lineInit(tr); // the new item's GST rate
  if (window.RREUnits) window.RREUnits.lineUnits(tr); // the item's own unit again: the rate above is per that unit
  recalculateInvoiceTaxes();
}

function removeInvoiceRow(rowId) {
  const row = document.getElementById(rowId);
  if (row) row.remove();
  recalculateInvoiceTaxes();
}

// Automatic GST & Total Calculation (rates per line and treatment: ext/invoice-gst.js)
const money2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
function invoiceLineAmount(r) {
  const qty = parseFloat(r.querySelector('.item-qty').value) || 0;
  const rate = parseFloat(r.querySelector('.item-rate').value) || 0;
  const disc = parseFloat(r.querySelector('.item-disc').value) || 0;
  const computed = money2(qty * rate * (disc > 0 ? 1 - disc / 100 : 1));
  return money2(window.RREInvGST.lineAmount(r, computed)); // a typed taxable value wins
}
function invoiceTotals(rows) {
  const amounts = rows.map(invoiceLineAmount);
  const subtotal = money2(amounts.reduce((s, a) => s + a, 0));
  const tax = window.RREInvGST.compute(rows, amounts);
  const raw = money2(subtotal + (tax.reverseCharge ? 0 : tax.parts.reduce((s, p) => s + p.amount, 0)));
  const grandTotal = Math.round(raw);
  return { amounts, subtotal, tax, grandTotal, roundOff: money2(grandTotal - raw) };
}

function recalculateInvoiceTaxes() {
  const rows = [...document.querySelectorAll('#invoice-items-tbody tr')];
  const { amounts, subtotal, tax, grandTotal, roundOff } = invoiceTotals(rows);
  window.RREInvGST.show(tax);
  document.getElementById('inv-subtotal').textContent = formatCurrency(subtotal);
  document.getElementById('inv-roundoff').textContent = (roundOff >= 0 ? `+${formatCurrency(roundOff)}` : formatCurrency(roundOff));
  document.getElementById('inv-grand-total').textContent = formatCurrency(grandTotal);
}

// ----------------------------------------------------
// ACCOUNTING VOUCHER (MANUAL DR/CR GRID)
// ----------------------------------------------------
// ---- Contra: a transfer between the company's OWN cash and bank accounts (as in TallyPrime). Only Cash-in-hand / Bank Accounts / Bank OD A/c
// ledgers can be chosen; no party, customer, supplier, invoice or bill is shown. The server enforces the same rules (core/voucherService.js).
// What each transaction type asks for: [reference label, required], [date label, required] or null, bank label or null, whether it has a branch
const CONTRA_FIELDS = {
  Cash: { ref: ['Reference Number', false], date: null, bank: null, branch: false },
  Cheque: { ref: ['Cheque Number', true], date: ['Cheque Date', true], bank: 'Bank Name', branch: true },
  'Demand Draft': { ref: ['Demand Draft Number', true], date: ['Demand Draft Date', true], bank: 'Bank Name', branch: true },
  NEFT: { ref: ['UTR / Transaction Reference', true], date: ['Transaction Date', false], bank: 'Bank Details', branch: false },
  RTGS: { ref: ['UTR / Transaction Reference', true], date: ['Transaction Date', false], bank: 'Bank Details', branch: false },
  IMPS: { ref: ['UTR / Transaction Reference', true], date: ['Transaction Date', false], bank: 'Bank Details', branch: false },
  UPI: { ref: ['UPI Transaction ID', true], date: ['Transaction Date', false], bank: null, branch: false },
  'Electronic Fund Transfer': { ref: ['Transaction Reference', true], date: ['Transaction Date', false], bank: 'Bank Details', branch: false },
  'Bank Transfer': { ref: ['Transaction Reference', true], date: ['Transaction Date', false], bank: 'Bank Details', branch: false },
  Other: { ref: ['Reference Number', false], date: null, bank: null, branch: false }
};
const CASH_BANK_GROUP_NAMES = ['Cash-in-hand', 'Bank Accounts', 'Bank OD A/c'];
function isCashBankLedger(l) {
  if (!l) return false;
  if (CASH_BANK_GROUP_NAMES.includes(l.group_name)) return true;
  let g = (appState.groups || []).find((x) => x.id === l.group_id), n = 0; // a sub-group of the bank / cash groups
  while (g && n++ < 12) { if (CASH_BANK_GROUP_NAMES.includes(g.name)) return true; const pid = g.parent_id; g = (appState.groups || []).find((x) => x.id === pid); }
  return false;
}
function contraOptions(selectedId, extraId) {
  const list = (appState.ledgers || []).filter((l) => isCashBankLedger(l) || (extraId && l.id === extraId)); // extraId: a saved voucher's own account, so it can be shown (and refused if it was never allowed)
  list.sort((a, b) => (a.group_name === 'Cash-in-hand' ? 0 : 1) - (b.group_name === 'Cash-in-hand' ? 0 : 1) || String(a.name).localeCompare(String(b.name)));
  return ledgerOptionList(list, selectedId);
}
function resetContraForm() {
  const cash = (appState.ledgers || []).find((l) => l.name === 'Cash' && isCashBankLedger(l)) || (appState.ledgers || []).find((l) => l.group_name === 'Cash-in-hand');
  const bank = (appState.ledgers || []).find((l) => l.name === 'HDFC Bank Current A/c' && isCashBankLedger(l)) || (appState.ledgers || []).find((l) => l.group_name === 'Bank Accounts');
  document.getElementById('c-from').innerHTML = contraOptions(cash && cash.id);
  document.getElementById('c-to').innerHTML = contraOptions(bank && bank.id);
  ['c-amount', 'c-ref', 'c-date', 'c-bank', 'c-branch'].forEach((i) => { const el = document.getElementById(i); if (el) el.value = ''; });
  document.getElementById('c-type').value = 'Cash';
  handleContraTypeChange();
}
function handleContraTypeChange() {
  const type = document.getElementById('c-type').value, cfg = CONTRA_FIELDS[type] || CONTRA_FIELDS.Other;
  const show = (id, on) => { const el = document.getElementById(id); if (el) el.classList.toggle('hidden', !on); };
  document.getElementById('c-ref-label').textContent = cfg.ref[0] + (cfg.ref[1] ? ' *' : '');
  show('c-date-wrap', !!cfg.date); if (cfg.date) document.getElementById('c-date-label').textContent = cfg.date[0] + (cfg.date[1] ? ' *' : '');
  show('c-bank-wrap', !!cfg.bank); if (cfg.bank) document.getElementById('c-bank-label').textContent = cfg.bank;
  show('c-branch-wrap', cfg.branch);
  const d = document.getElementById('c-date'); if (cfg.date && d && !d.value) d.value = (document.getElementById('v-date') || {}).value || '';
}
function contraPanelActive() { const s = document.getElementById('section-contra'); return !!s && !s.classList.contains('hidden'); }
function syncContraUI(type) {
  const sec = document.getElementById('section-contra'); if (!sec) return;
  const on = type === 'Contra' && !appState.contraGrid;
  const set = (id, hidden) => { const el = document.getElementById(id); if (el) el.classList.toggle('hidden', hidden); };
  if (on) {
    const wasOn = appState.contraShown;
    sec.classList.remove('hidden'); appState.contraShown = true;
    ['section-accounting-voucher', 'section-item-invoice', 'v-party-container', 'bill-alloc-section'].forEach((id) => set(id, true)); // no grid, items, party or bills on a contra
    const ref = document.getElementById('v-ref'); if (ref && ref.parentElement) ref.parentElement.classList.add('hidden'); // the contra panel has its own reference
    const modes = document.getElementById('btn-mode-manual'); if (modes && modes.parentElement) modes.parentElement.classList.add('hidden');
    if (!wasOn || !document.getElementById('c-from').options.length) resetContraForm();
  } else if (appState.contraShown || !sec.classList.contains('hidden')) {
    sec.classList.add('hidden'); appState.contraShown = false;
    set('v-party-container', false); set('bill-alloc-section', false);
    const ref = document.getElementById('v-ref'); if (ref && ref.parentElement) ref.parentElement.classList.remove('hidden');
    const modes = document.getElementById('btn-mode-manual'); if (modes && modes.parentElement) modes.parentElement.classList.remove('hidden');
    const inv = appState.voucherMode === 'invoice';
    set('section-item-invoice', !inv); set('section-accounting-voucher', inv);
  }
}
function fillContraFromVoucher(v) {
  const dr = (v.entries || []).find((e) => Number(e.debit_amount) > 0), cr = (v.entries || []).find((e) => Number(e.credit_amount) > 0);
  document.getElementById('c-to').innerHTML = contraOptions(dr && dr.ledger_id, dr && dr.ledger_id);
  document.getElementById('c-from').innerHTML = contraOptions(cr && cr.ledger_id, cr && cr.ledger_id);
  document.getElementById('c-amount').value = dr ? Number(dr.debit_amount) : '';
  document.getElementById('c-type').value = CONTRA_FIELDS[v.payment_mode] ? v.payment_mode : 'Other';
  handleContraTypeChange();
  document.getElementById('c-ref').value = v.reference_no || '';
  document.getElementById('c-date').value = v.instrument_date || document.getElementById('c-date').value || '';
  document.getElementById('c-bank').value = v.bank_name || ''; document.getElementById('c-branch').value = v.bank_branch || '';
}

// ---- Payment mode (Payment and Receipt vouchers): how the money moved. It picks the cash or bank ledger on the money side
// (Cr of a Payment, Dr of a Receipt), changes what the reference field asks for, and is saved and shown with the voucher.
const PAYMENT_MODE_REF = {
  Cash: ['Reference / Bill No', 'e.g. receipt book no.'], 'Bank Transfer': ['UTR / Transaction Ref', 'NEFT / RTGS / IMPS reference'], UPI: ['UPI Transaction ID', 'UPI reference (UTR)'],
  Cheque: ['Cheque No.', 'Cheque number'], Card: ['Card Slip / Txn No.', 'Card transaction number'], Other: ['Reference / Bill No', 'e.g. PO-8842 / INV-01']
};
const isCashLedger = (l) => !!l && l.group_name === 'Cash-in-hand';
const isBankLedger = (l) => !!l && (l.group_name === 'Bank Accounts' || l.group_name === 'Bank OD A/c');
function moneyRow() {
  const side = appState.currentVoucherType === 'Payment' ? 'Cr' : appState.currentVoucherType === 'Receipt' ? 'Dr' : null;
  return side ? [...document.querySelectorAll('#voucher-entries-tbody tr')].find((tr) => tr.querySelector('.entry-type').value === side) || null : null;
}
function ledgerOfRow(row) { return row ? appState.ledgers.find((x) => String(x.id) === String(row.querySelector('.entry-ledger').value)) : null; }
function updateRefLabel(mode) {
  const [label, hint] = PAYMENT_MODE_REF[mode] || PAYMENT_MODE_REF.Other;
  const lb = document.getElementById('v-ref-label'), ref = document.getElementById('v-ref');
  if (lb) lb.textContent = label;
  if (ref) ref.placeholder = hint;
}
function syncPaymentModeUI(type) {
  const wrap = document.getElementById('v-paymode-wrap'); if (!wrap) return;
  const on = ['Payment', 'Receipt'].includes(type) && appState.voucherMode !== 'invoice';
  wrap.classList.toggle('hidden', !on);
  const tb = document.getElementById('voucher-entries-tbody');
  if (tb && !tb.__payMode) { // choosing the cash / bank ledger by hand sets the mode to match
    tb.__payMode = true;
    tb.addEventListener('change', (e) => {
      if (!e.target.classList || !e.target.classList.contains('entry-ledger') || e.target.closest('tr') !== moneyRow()) return;
      const l = ledgerOfRow(e.target.closest('tr')), sel = document.getElementById('v-paymode'); if (!sel || !l) return;
      if (isCashLedger(l)) sel.value = 'Cash'; else if (isBankLedger(l) && sel.value === 'Cash') sel.value = 'Bank Transfer';
      updateRefLabel(sel.value);
    });
  }
  if (!on) { updateRefLabel('Other'); return; }
  const sel = document.getElementById('v-paymode');
  sel.value = isCashLedger(ledgerOfRow(moneyRow())) ? 'Cash' : 'Bank Transfer'; // a new voucher: the mode follows the ledger already chosen
  updateRefLabel(sel.value);
}
function handlePaymentModeChange() {
  const mode = document.getElementById('v-paymode').value;
  updateRefLabel(mode);
  const row = moneyRow(); if (!row || mode === 'Other') return;
  const sel = row.querySelector('.entry-ledger'), cur = ledgerOfRow(row);
  const want = mode === 'Cash'
    ? (isCashLedger(cur) ? cur : appState.ledgers.find((l) => l.name === 'Cash') || appState.ledgers.find(isCashLedger))
    : (isBankLedger(cur) ? cur : appState.ledgers.find((l) => l.name === 'HDFC Bank Current A/c') || appState.ledgers.find(isBankLedger));
  if (want) sel.value = String(want.id);
}

function initAccountingVoucherEntries(type) {
  const tbody = document.getElementById('voucher-entries-tbody');
  tbody.innerHTML = '';

  const pick = (name, pred) => {
    const exact = appState.ledgers.find(l => l.name === name);
    if (exact) return exact.name;
    const alt = pred ? appState.ledgers.find(pred) : null;
    return alt ? alt.name : '';
  };
  const bankPick = () => pick('HDFC Bank Current A/c', l => /bank/i.test(l.group_name || '') || /bank/i.test(l.name || ''));

  if (type === 'Contra') {
    addDoubleEntryRow('Dr', pick('Cash', l => l.group_name === 'Cash-in-hand'), 0);
    addDoubleEntryRow('Cr', bankPick(), 0);
  } else if (type === 'Payment') {
    addDoubleEntryRow('Dr', pick('Office Rent', l => l.group_nature === 'Expenses' || l.group_name === 'Sundry Creditors'), 0);
    addDoubleEntryRow('Cr', bankPick() || 'Cash', 0);
  } else if (type === 'Receipt') {
    addDoubleEntryRow('Dr', bankPick() || 'Cash', 0);
    addDoubleEntryRow('Cr', pick('Chennai Auto Components Pvt Ltd', l => l.group_name === 'Sundry Debtors' || l.group_nature === 'Income'), 0);
  } else if (type === 'Journal') {
    addDoubleEntryRow('Dr', pick('Depreciation on Assets', l => l.group_nature === 'Expenses'), 0);
    addDoubleEntryRow('Cr', pick('Plant & Machinery', l => l.group_name === 'Fixed Assets' || l.group_nature === 'Assets'), 0);
  } else {
    addDoubleEntryRow('Dr', '', 0);
    addDoubleEntryRow('Cr', '', 0);
  }
  syncPaymentModeUI(type);
}

function addDoubleEntryRow(defaultType = 'Dr', defaultLedger = '', defaultAmt = 0) {
  const tbody = document.getElementById('voucher-entries-tbody');
  const rowId = `entry-row-${Date.now()}-${Math.floor(Math.random()*1000)}`;

  const ledgerOptions = appState.ledgers.filter(l => isRealLedger(l) || l.name === defaultLedger || String(l.id) === String(defaultLedger)).map(l => `<option value="${l.id}" ${l.name === defaultLedger || String(l.id) === String(defaultLedger) ? 'selected' : ''}>${escapeHtml(l.name)}</option>`).join('');
  const costCentreOptions = `<option value="">None</option>` + (appState.costCentres || []).map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');

  const tr = document.createElement('tr');
  tr.id = rowId;
  tr.innerHTML = `
    <td class="p-2 text-center">
      <select onchange="handleEntryTypeChange(this)" class="border border-slate-300 rounded p-1 font-bold ${defaultType === 'Dr' ? 'text-blue-700' : 'text-emerald-700'} entry-type">
        <option value="Dr" ${defaultType === 'Dr' ? 'selected' : ''}>Dr</option>
        <option value="Cr" ${defaultType === 'Cr' ? 'selected' : ''}>Cr</option>
      </select>
    </td>
    <td class="p-2">
      <select class="w-full border border-slate-300 rounded p-1 bg-white font-medium entry-ledger">
        ${ledgerOptions}
      </select>
    </td>
    <td class="p-2">
      <select class="w-full border border-slate-300 rounded p-1 bg-white text-[11px] entry-cc">
        ${costCentreOptions}
      </select>
    </td>
    <td class="p-2">
      <input type="number" step="0.01" value="${defaultType === 'Dr' ? defaultAmt : 0}" oninput="recalculateAccountingTotals()" class="w-full border border-slate-300 rounded p-1 text-right font-mono entry-dr ${defaultType === 'Cr' ? 'bg-slate-100 text-slate-400' : ''}" ${defaultType === 'Cr' ? 'readonly' : ''}>
    </td>
    <td class="p-2">
      <input type="number" step="0.01" value="${defaultType === 'Cr' ? defaultAmt : 0}" oninput="recalculateAccountingTotals()" class="w-full border border-slate-300 rounded p-1 text-right font-mono entry-cr ${defaultType === 'Dr' ? 'bg-slate-100 text-slate-400' : ''}" ${defaultType === 'Dr' ? 'readonly' : ''}>
    </td>
    <td class="p-2 text-center">
      <button type="button" onclick="removeDoubleEntryRow('${rowId}')" class="text-red-500 hover:text-red-700 font-bold">✕</button>
    </td>
  `;

  tbody.appendChild(tr);
  recalculateAccountingTotals();
}

function handleEntryTypeChange(selectEl) {
  const tr = selectEl.closest('tr');
  const type = selectEl.value;
  const drInput = tr.querySelector('.entry-dr');
  const crInput = tr.querySelector('.entry-cr');

  if (type === 'Dr') {
    selectEl.className = 'border border-slate-300 rounded p-1 font-bold text-blue-700 entry-type';
    drInput.readOnly = false;
    drInput.classList.remove('bg-slate-100', 'text-slate-400');
    crInput.value = 0;
    crInput.readOnly = true;
    crInput.classList.add('bg-slate-100', 'text-slate-400');
  } else {
    selectEl.className = 'border border-slate-300 rounded p-1 font-bold text-emerald-700 entry-type';
    crInput.readOnly = false;
    crInput.classList.remove('bg-slate-100', 'text-slate-400');
    drInput.value = 0;
    drInput.readOnly = true;
    drInput.classList.add('bg-slate-100', 'text-slate-400');
  }

  recalculateAccountingTotals();
}

function removeDoubleEntryRow(rowId) {
  const row = document.getElementById(rowId);
  if (row) row.remove();
  recalculateAccountingTotals();
}

function recalculateAccountingTotals() {
  const tbody = document.getElementById('voucher-entries-tbody');
  const rows = tbody.querySelectorAll('tr');

  let totalDr = 0;
  let totalCr = 0;

  rows.forEach(r => {
    const dr = parseFloat(r.querySelector('.entry-dr').value) || 0;
    const cr = parseFloat(r.querySelector('.entry-cr').value) || 0;
    totalDr += dr;
    totalCr += cr;
  });

  document.getElementById('v-total-dr').textContent = formatCurrency(totalDr);
  document.getElementById('v-total-cr').textContent = formatCurrency(totalCr);

  const diff = Math.abs(totalDr - totalCr);
  const ind = document.getElementById('v-balance-indicator');

  if (diff < 0.05) {
    ind.className = 'text-xs font-bold px-3 py-1 rounded bg-emerald-100 text-emerald-800';
    ind.textContent = `Balanced: Total Dr = Total Cr = ${formatCurrency(totalDr)}`;
  } else {
    ind.className = 'text-xs font-bold px-3 py-1 rounded bg-red-100 text-red-800';
    ind.textContent = `Out of Balance! Difference: ${formatCurrency(diff)}`;
  }
}

// ----------------------------------------------------
// AI VOUCHER ASSISTANT AUTO-FILL
// ----------------------------------------------------
function toggleVoucherAiAssistBar() {
  const bar = document.getElementById('voucher-ai-assist-bar');
  if (!bar) return;
  bar.classList.toggle('hidden');
  const inp = document.getElementById('voucher-ai-prompt-input');
  if (inp && !bar.classList.contains('hidden')) {
    setTimeout(() => inp.focus(), 50);
  }
}

async function handleVoucherAiAutoFill() {
  const input = document.getElementById('voucher-ai-prompt-input');
  const prompt = (input?.value || '').trim();
  if (!prompt) {
    alert('Please enter a business transaction sentence (e.g. "Paid Office Rent 15000 via Bank" or "Sold 5 Compressors to Apex Tech at 45000 with 18% GST")');
    if (input) input.focus();
    return;
  }

  const btn = document.getElementById('btn-v-ai-autofill');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i><span>Auto-filling...</span>';
    if (window.lucide) window.lucide.createIcons();
  }

  try {
    const res = await fetchApi('/ai/parse-voucher', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt })
    });
    const data = await res.json();
    if (!data.success || !data.interpreted) {
      throw new Error(data.error || 'AI could not interpret the voucher prompt');
    }

    const inter = data.interpreted;
    // Set voucher type
    if (inter.voucher_type && inter.voucher_type !== appState.currentVoucherType) {
      appState.currentVoucherType = inter.voucher_type;
      const sel = document.getElementById('v-select-type');
      if (sel) sel.value = inter.voucher_type;
      updateVoucherMeta(inter.voucher_type);
    }

    // Switch to manual mode for strict balanced double-entry
    setVoucherMode('manual');

    // Populate entries table
    const tbody = document.getElementById('voucher-entries-tbody');
    if (tbody && Array.isArray(inter.entries) && inter.entries.length > 0) {
      tbody.innerHTML = '';
      inter.entries.forEach(e => {
        const type = e.debit_amount > 0 ? 'Dr' : 'Cr';
        const amt = e.debit_amount > 0 ? e.debit_amount : e.credit_amount;
        addDoubleEntryRow(type, e.ledger_id, amt);
      });
      recalculateAccountingTotals();
    }

    // Set narration
    const narr = document.getElementById('v-narration');
    if (narr) {
      narr.value = inter.narration || prompt;
    }

    // Auto-focus save button so hitting Enter immediately posts voucher to books!
    const saveBtn = document.getElementById('btn-save-voucher') || document.querySelector('#voucher-form button[type="submit"]') || document.querySelector('#view-voucher button[type="submit"]');
    if (saveBtn) {
      saveBtn.focus();
    }
  } catch (err) {
    alert(`AI Voucher Assist error: ${err.message}`);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i data-lucide="wand-2" class="w-3 h-3 text-amber-300"></i><span>Auto-Fill</span>';
      if (window.lucide) window.lucide.createIcons();
    }
  }
}

// ----------------------------------------------------
// VOUCHER SUBMIT & POSTING HANDLER
// ----------------------------------------------------
async function handleSaveVoucher(e) {
  e.preventDefault();
  // one save at a time: a double click or Enter pressed twice must not post the voucher twice
  if (handleSaveVoucher.busy) return;
  handleSaveVoucher.busy = true;
  const formButtons = e && e.target && e.target.querySelectorAll ? Array.from(e.target.querySelectorAll('button[type="submit"], button:not([type])')) : [];
  formButtons.forEach((b) => { b.disabled = true; });
  try { return await saveVoucherNow(e); } finally { handleSaveVoucher.busy = false; formButtons.forEach((b) => { b.disabled = false; }); }
}
async function saveVoucherNow(e) {
  // Print on the voucher screen: save first, then show the print preview. No "posted" pop-up and no jump to the Gateway / Day Book;
  // the id of the saved voucher is left in window.__rreSavedId (null when it was not accepted).
  const printAfter = !!window.__rrePrintAfterSave; window.__rrePrintAfterSave = false; window.__rreSavedId = null;

  if (!checkPermission('canCreateVouchers', 'Accounting Voucher Entry')) {
    return;
  }

  await voucherNumbering.pending;
  const voucherType = document.getElementById('v-select-type').value;
  const voucherNo = document.getElementById('v-no').value.trim();
  const autoNumber = !appState.editingVoucher && voucherNumbering.method === 'auto';
  if (!appState.editingVoucher && voucherNumbering.method === 'manual' && !voucherNo) { alert(`Enter the voucher number: ${voucherType} vouchers are numbered manually.`); document.getElementById('v-no').focus(); return; }
  { const fkProblem = window.RREFeatures && window.RREFeatures.saveProblem(voucherType); if (fkProblem) { alert(fkProblem); return; } } // a "compulsory" setting of F12
  const voucherDate = document.getElementById('v-date').value;
  const isContra = voucherType === 'Contra' && contraPanelActive();
  const referenceNo = isContra ? document.getElementById('c-ref').value.trim() : document.getElementById('v-ref').value;
  const narration = document.getElementById('v-narration').value;
  const partyLedgerId = isContra ? null : parseInt(document.getElementById('v-party-ledger').value, 10);

  let entries = [];
  let inventory = [];
  let billAllocations = [];
  let payAssistActive = false; // a Payment whose bills were allocated on the screen: an alteration then replaces its bills
  let invoiceGst; // the GST details of an item invoice (none on other vouchers)

  if (appState.voucherMode === 'invoice') {
    // Convert Item Invoice Mode to Strict Double-Entry Ledger Lines
    const itemRows = document.querySelectorAll('#invoice-items-tbody tr');
    if (itemRows.length === 0) {
      alert('Please add at least one stock item to the invoice.');
      return;
    }

    const party = appState.ledgers.find(l => l.id === partyLedgerId);
    if (!party) { alert('Choose the party of this invoice.'); return; }
    const { amounts, subtotal, tax, grandTotal, roundOff } = invoiceTotals([...itemRows]);
    if (tax.parts.some(p => p.amount < 0)) { alert('Tax amounts cannot be negative.'); return; }
    const gstCheck = window.RREInvGST.warnings(tax);
    if (gstCheck.block) { alert(gstCheck.block); return; }
    if (gstCheck.ask.length && !confirm(`${gstCheck.ask.join('\n')}\n\nSave the invoice like this?`)) return;
    itemRows.forEach((r, i) => {
      const lineTax = window.RREInvGST.lineTax(r);
      inventory.push({
        stock_item_id: parseInt(r.querySelector('.item-select').value, 10),
        godown_id: parseInt(r.querySelector('.item-godown').value, 10),
        quantity: parseFloat(r.querySelector('.item-qty').value) || 0,
        rate: parseFloat(r.querySelector('.item-rate').value) || 0,
        discount_pct: parseFloat(r.querySelector('.item-disc').value) || 0,
        amount: amounts[i],
        line_gst_rate: lineTax.rate,
        line_cess_rate: lineTax.cess,
        ...(window.RREUnits ? window.RREUnits.lineEntry(r) : {}) // typed in another unit: the server converts it
      });
    });
    const gstDetails = window.RREInvGST.payload(tax);
    if (gstDetails.gstin && window.RREGstin) {
      const check = window.RREGstin.check(gstDetails.gstin);
      if (check.status !== 'valid' && !confirm(`${check.message}\n\nSave the invoice with this GSTIN anyway?`)) return;
    }
    let taxLines, reverseLines = [];
    try {
      taxLines = await window.RREInvGST.taxLines(tax);
      if (tax.reverseCharge) reverseLines = await window.RREInvGST.reverseChargeLines(tax);
    } catch (taxErr) { alert(taxErr.message); return; }
    // reverse charge: the input tax and the tax we owe for it are booked against each other, apart from the supplier
    const rcmInput = tax.reverseCharge ? taxLines : [];
    if (tax.reverseCharge) taxLines = [];
    invoiceGst = gstDetails;

    const isSales = ['Sales', 'Credit Note'].includes(voucherType);

    const salesLedger = appState.ledgers.find(l => l.name.includes('Sales Account') || l.group_name === 'Sales Accounts');
    const purchaseLedger = appState.ledgers.find(l => l.name.includes('Purchase Account') || l.group_name === 'Purchase Accounts');
    const roundLedger = appState.ledgers.find(l => l.name === 'Round Off A/c' || /round\s*off/i.test(l.name || ''));

    const isReturn = ['Credit Note', 'Debit Note'].includes(voucherType);
    if (isReturn) {
      // Credit / Debit Notes REVERSE the original sale / purchase (see ext/invoice-compose.js)
      if (!window.RRECompose) { alert('The return-voucher module failed to load. Please reload the application.'); return; }
      try {
        window.RRECompose.returnEntries({
          voucherType, party, partyLedgerId, subtotal, taxLines, grandTotal, roundOff, isInterState: tax.isInterState, ledgers: appState.ledgers
        }).forEach(e => entries.push(e));
      } catch (composeErr) { alert(composeErr.message); return; }
    } else if (isSales) {
      if (!salesLedger) { alert('No Sales Account ledger found. Please create one first.'); return; }
      // Dr. Party (Grand Total)
      entries.push({ ledger_id: partyLedgerId, debit_amount: grandTotal, credit_amount: 0, particulars: party.name });
      // Cr. Sales (Subtotal)
      entries.push({ ledger_id: salesLedger.id, debit_amount: 0, credit_amount: subtotal, particulars: salesLedger.name });
      // Cr. Taxes: one line per tax and rate
      for (const t of taxLines) entries.push({ ledger_id: t.ledger_id, debit_amount: 0, credit_amount: t.amount, particulars: t.name });
      // Round off
      if (Math.abs(roundOff) > 0.001) {
        if (!roundLedger) { alert('Round Off A/c ledger not found.'); return; }
        if (roundOff > 0) {
          entries.push({ ledger_id: roundLedger.id, debit_amount: 0, credit_amount: roundOff, particulars: roundLedger.name });
        } else {
          entries.push({ ledger_id: roundLedger.id, debit_amount: Math.abs(roundOff), credit_amount: 0, particulars: roundLedger.name });
        }
      }
    } else {
      if (!purchaseLedger) { alert('No Purchase Account ledger found. Please create one first.'); return; }
      // Purchase: Dr. Purchase + Taxes, Cr. Party
      entries.push({ ledger_id: purchaseLedger.id, debit_amount: subtotal, credit_amount: 0, particulars: purchaseLedger.name });
      for (const t of taxLines) entries.push({ ledger_id: t.ledger_id, debit_amount: t.amount, credit_amount: 0, particulars: t.name });
      if (Math.abs(roundOff) > 0.001) {
        if (!roundLedger) { alert('Round Off A/c ledger not found.'); return; }
        if (roundOff > 0) {
          entries.push({ ledger_id: roundLedger.id, debit_amount: roundOff, credit_amount: 0, particulars: roundLedger.name });
        } else {
          entries.push({ ledger_id: roundLedger.id, debit_amount: 0, credit_amount: Math.abs(roundOff), particulars: roundLedger.name });
        }
      }
      entries.push({ ledger_id: partyLedgerId, debit_amount: 0, credit_amount: grandTotal, particulars: party.name });
    }

    const rcmDr = voucherType === 'Purchase'; // a Debit Note takes both back
    for (const t of rcmInput) entries.push({ ledger_id: t.ledger_id, debit_amount: rcmDr ? t.amount : 0, credit_amount: rcmDr ? 0 : t.amount, particulars: t.name });
    for (const t of reverseLines) entries.push({ ledger_id: t.ledger_id, debit_amount: rcmDr ? 0 : t.amount, credit_amount: rcmDr ? t.amount : 0, particulars: t.name });

    // Bill Allocation
    let billType = document.getElementById('bill-ref-type').value;
    const enteredBillRef = document.getElementById('bill-ref-name').value;
    const billRef = enteredBillRef || voucherNo;
    if (isReturn) {
      if (billType === 'New Ref') billType = 'Agst Ref'; // a return settles an existing bill; it never opens a new one
      if (!enteredBillRef && !confirm('No original invoice number was entered in "Bill Reference Name".\n\nWithout it this note will not reduce any outstanding bill. Continue anyway?')) return;
    }
    const dueDate = document.getElementById('bill-due-date').value;
    billAllocations.push({
      ledger_id: partyLedgerId,
      bill_type: billType,
      bill_ref: billRef,
      amount: grandTotal,
      due_date: dueDate
    });

  } else if (voucherType === 'Contra' && contraPanelActive()) {
    // Contra: Dr = the account the money goes to, Cr = the account it comes from (never a customer, supplier, sale, purchase, income or expense)
    const from = parseInt(document.getElementById('c-from').value, 10), to = parseInt(document.getElementById('c-to').value, 10), amt = Math.round((parseFloat(document.getElementById('c-amount').value) || 0) * 100) / 100;
    const type = document.getElementById('c-type').value, cfg = CONTRA_FIELDS[type] || CONTRA_FIELDS.Other;
    const fromL = appState.ledgers.find((l) => l.id === from), toL = appState.ledgers.find((l) => l.id === to);
    if (!fromL || !toL) { alert('Choose the account the money comes from and the account it goes to.'); return; }
    const notOwn = [fromL, toL].filter((l) => !isCashBankLedger(l));
    if (notOwn.length) { alert(`A contra voucher is only for your own Cash and Bank accounts - customers, suppliers, sales, purchases, income and expenses cannot be used. Not allowed: ${notOwn.map((l) => `${l.name} (${l.group_name})`).join(', ')}.`); return; }
    if (from === to) { alert('Transfer From and Transfer To must be different accounts.'); return; }
    if (!(amt > 0)) { alert('Enter the amount to transfer (more than zero).'); return; }
    if (cfg.ref[1] && !document.getElementById('c-ref').value.trim()) { alert(`${cfg.ref[0]} is required for a ${type} transfer.`); return; }
    if (cfg.date && cfg.date[1] && !document.getElementById('c-date').value) { alert(`${cfg.date[0]} is required for a ${type} transfer.`); return; }
    entries.push({ ledger_id: to, debit_amount: amt, credit_amount: 0, particulars: toL.name });
    entries.push({ ledger_id: from, debit_amount: 0, credit_amount: amt, particulars: fromL.name });
  } else {
    // Manual Accounting Voucher Mode
    const entryRows = document.querySelectorAll('#voucher-entries-tbody tr');
    entryRows.forEach(r => {
      const type = r.querySelector('.entry-type').value;
      const ledgerId = parseInt(r.querySelector('.entry-ledger').value, 10);
      const ccId = r.querySelector('.entry-cc').value ? parseInt(r.querySelector('.entry-cc').value, 10) : null;
      const dr = parseFloat(r.querySelector('.entry-dr').value) || 0;
      const cr = parseFloat(r.querySelector('.entry-cr').value) || 0;

      const ledger = appState.ledgers.find(l => l.id === ledgerId);
      entries.push({
        ledger_id: ledgerId,
        cost_centre_id: ccId,
        entry_type: type,
        debit_amount: dr,
        credit_amount: cr,
        particulars: ledger ? ledger.name : ''
      });
    });
    // Payment voucher: bank balance / bill-wise allocation panel (ext/payment-assist.js)
    if (voucherType === 'Payment' && window.RREPayAssist) {
      const pa = window.RREPayAssist.collect(entries);
      if (pa.error) { alert(pa.error); return; }
      if (pa.active) { payAssistActive = true; billAllocations.push(...pa.allocations); }
    }
  }

  // Double-Entry Verification check on client side
  let sumDr = entries.reduce((s, e) => s + (e.debit_amount || 0), 0);
  let sumCr = entries.reduce((s, e) => s + (e.credit_amount || 0), 0);
  if (Math.round(sumDr * 100) !== Math.round(sumCr * 100)) { // exact to the paisa, as the server checks
    alert(`Double-entry out of balance! Dr: ${formatCurrency(sumDr)}, Cr: ${formatCurrency(sumCr)}. Diff: ${formatCurrency(Math.abs(sumDr - sumCr))}`);
    return;
  }

  try {
    const payload = {
      voucher_type: voucherType,
      ...(autoNumber ? { preview_no: voucherNo } : { voucher_no: voucherNo }),
      ...(appState.editingVoucher ? {} : { manual_entry: true, form_id: voucherNumbering.formId }),
      date: voucherDate,
      reference_no: referenceNo,
      narration: narration,
      payment_mode: isContra ? document.getElementById('c-type').value : ['Payment', 'Receipt'].includes(voucherType) && appState.voucherMode !== 'invoice' ? ((document.getElementById('v-paymode') || {}).value || null) : null,
      ...(isContra ? { instrument_date: document.getElementById('c-date-wrap').classList.contains('hidden') ? null : (document.getElementById('c-date').value || null),
        bank_name: document.getElementById('c-bank-wrap').classList.contains('hidden') ? null : (document.getElementById('c-bank').value.trim() || null),
        bank_branch: document.getElementById('c-branch-wrap').classList.contains('hidden') ? null : (document.getElementById('c-branch').value.trim() || null) } : {}),
      party_ledger_id: partyLedgerId,
      entries,
      inventory,
      ...(invoiceGst ? { gst: invoiceGst } : {}),
      bill_allocations: billAllocations
    };

    const editing = appState.editingVoucher;
    if (editing) {
      payload.voucher_type = editing.voucher_type;
      // Dr / Cr lines only: the voucher's existing stock lines and bills are kept (not wiped)
      if (appState.voucherMode !== 'invoice') { delete payload.inventory; if (!payAssistActive) delete payload.bill_allocations; }
      const res = await fetch(`${API_BASE}/vouchers/${editing.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const json = await res.json();
      if (json.success && printAfter) {
        appState.editingVoucher = null; window.__rreSavedId = editing.id;
      } else if (json.success) {
        appState.editingVoucher = null;
        alert(`✔ ${json.voucher_type} Voucher ${json.voucher_no} ALTERED.\nTotal Amount: ${formatCurrency(json.total_amount)}\nThe Day Book, ledgers and reports now show the change; the previous version is kept in the audit log.`);
        openReport('daybook');
      } else {
        alert(`Not altered: ${json.error}`);
      }
      return;
    }

    const res = await fetch(`${API_BASE}/vouchers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    const json = await res.json();
    if (json.success && printAfter) {
      window.__rreSavedId = json.id;
    } else if (json.success) {
      alert(`✨ ${voucherType} Voucher ${json.voucher_no} ACCEPTED & POSTED!\nTotal Amount: ${formatCurrency(json.total_amount)}`);
      openVoucherScreen(voucherType); // stay on the voucher screen: a clean form with the next number, ready for the next voucher (Exit / Esc goes back to the Gateway)
      window.dispatchEvent(new CustomEvent('rre:voucher-saved', { detail: { id: json.id, voucher_no: json.voucher_no, voucher_type: voucherType } })); // offers Print
    } else {
      alert(`Error: ${json.error}`);
    }
  } catch (err) {
    alert(`Failed to save voucher: ${err.message}`);
  }
}

// ========================================================
// 4. STATUTORY FINANCIAL REPORTS
// ========================================================

// 4A. BALANCE SHEET (Group-based hierarchy with click-to-expand)
const bsState = { expanded: null, detailed: false, data: null };

function formatBSSigned(val) {
  const n = Number(val) || 0;
  if (Math.abs(n) < 0.005) return formatCurrency(0);
  return (n < 0 ? '-' : '') + formatCurrency(Math.abs(n));
}

function initBSExpanded(groups, sideRoots) {
  if (bsState.expanded instanceof Set) return;
  // Primary root groups start expanded (showing their immediate sub-groups); sub-groups start collapsed (click to expand)
  bsState.expanded = new Set(sideRoots.map(id => Number(id)));
}

function updateBSExpandButton() {
  const btn = document.getElementById('bs-expand-toggle');
  if (!btn) return;
  btn.textContent = bsState.detailed ? 'Collapse All (Alt+F1)' : 'Expand All (Alt+F1)';
}

function toggleBSGroup(groupId) {
  const gid = Number(groupId);
  if (!(bsState.expanded instanceof Set)) bsState.expanded = new Set();
  if (bsState.expanded.has(gid)) bsState.expanded.delete(gid);
  else bsState.expanded.add(gid);
  const wrap = document.querySelector(`[data-bs-children="${gid}"]`);
  const btn = document.querySelector(`[data-bs-toggle="${gid}"]`);
  const open = bsState.expanded.has(gid);
  if (wrap) wrap.classList.toggle('hidden', !open);
  if (btn) {
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    const arrow = btn.querySelector('.bs-caret');
    if (arrow) arrow.textContent = open ? '▾' : '▸';
  }
}

function toggleBalanceSheetExpandAll() {
  const toggles = [...document.querySelectorAll('#view-balance-sheet [data-bs-toggle]')];
  bsState.detailed = !bsState.detailed;
  if (!(bsState.expanded instanceof Set)) bsState.expanded = new Set();
  if (bsState.detailed) {
    toggles.forEach(b => bsState.expanded.add(Number(b.getAttribute('data-bs-toggle'))));
  } else {
    const roots = new Set([...document.querySelectorAll('#view-balance-sheet [data-bs-root="1"]')].map(b => Number(b.getAttribute('data-bs-toggle'))));
    bsState.expanded = roots;
  }
  toggles.forEach(b => {
    const gid = Number(b.getAttribute('data-bs-toggle'));
    const open = bsState.expanded.has(gid);
    const wrap = document.querySelector(`[data-bs-children="${gid}"]`);
    const arrow = b.querySelector('.bs-caret');
    if (wrap) wrap.classList.toggle('hidden', !open);
    b.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (arrow) arrow.textContent = open ? '▾' : '▸';
  });
  updateBSExpandButton();
}

function buildReportGroupTree(groups, items, normalizeItem, aggregateNode) {
  const byId = new Map();
  const byName = new Map();
  (groups || []).forEach(g => {
    byId.set(Number(g.id), { ...g, id: Number(g.id), parent_id: g.parent_id ? Number(g.parent_id) : null });
    byName.set(String(g.name || '').trim().toLowerCase(), Number(g.id));
  });

  const childrenOf = new Map();
  for (const g of byId.values()) {
    const pid = g.parent_id || 0;
    if (!childrenOf.has(pid)) childrenOf.set(pid, []);
    childrenOf.get(pid).push(g);
  }
  for (const list of childrenOf.values()) list.sort((a, b) => a.id - b.id);

  const itemsByGroup = new Map();
  const orphanItems = [];
  (items || []).forEach(raw => {
    const item = normalizeItem(raw);
    const gid = raw.group_id ? Number(raw.group_id) : byName.get(String(raw.group_name || '').trim().toLowerCase());
    if (gid && byId.has(gid)) {
      if (!itemsByGroup.has(gid)) itemsByGroup.set(gid, []);
      itemsByGroup.get(gid).push(item);
    } else {
      orphanItems.push(item);
    }
  });

  function buildNode(g) {
    const subNodes = (childrenOf.get(g.id) || []).map(buildNode).filter(n => n.hasContent);
    const directItems = (itemsByGroup.get(g.id) || []).slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    return aggregateNode(g, subNodes, directItems);
  }

  return { byId, byName, buildNode, orphanItems };
}

function buildBSGroupTree(groups, items, nature, sideSign) {
  return buildReportGroupTree(
    groups,
    items,
    (raw) => {
      const val = Number(raw.closing_balance != null ? raw.closing_balance : raw.closing_val) || 0;
      const type = raw.closing_type || (sideSign === 'liabilities' ? 'Cr' : 'Dr');
      const signed = sideSign === 'liabilities' ? (type === 'Cr' ? val : -val) : (type === 'Dr' ? val : -val);
      return { ...raw, _signed: signed };
    },
    (g, subNodes, directItems) => {
      const total = subNodes.reduce((s, n) => s + n.total, 0) + directItems.reduce((s, i) => s + i._signed, 0);
      const hasContent = subNodes.length > 0 || directItems.length > 0 || Math.abs(total) >= 0.005;
      return { group: g, subNodes, directItems, total, hasContent };
    }
  );
}

function renderBSNode(node, depth = 0, forceInclude = false) {
  if (!node || (!node.hasContent && !forceInclude)) return '';
  const g = node.group;
  const gid = Number(g.id);
  const hasChildren = node.subNodes.length > 0 || node.directItems.length > 0;
  const open = bsState.expanded instanceof Set ? bsState.expanded.has(gid) : depth === 0;
  const isRoot = depth === 0;
  const countBits = [];
  if (node.subNodes.length) countBits.push(`${node.subNodes.length} group${node.subNodes.length > 1 ? 's' : ''}`);
  if (node.directItems.length) countBits.push(`${node.directItems.length} ${node.directItems.length > 1 ? 'items' : 'ledger'}`);
  const countTag = countBits.length ? `<span class="text-[10px] font-normal text-slate-400">(${countBits.join(', ')})</span>` : '';

  const headerCls = isRoot
    ? 'font-bold text-slate-800 py-1'
    : 'font-semibold text-slate-700 py-0.5 text-[11px]';
  const amtCls = isRoot ? 'text-blue-800 font-bold' : 'text-slate-700 font-semibold';

  const leftHtml = hasChildren
    ? `<button type="button" class="bs-toggle flex items-center gap-1.5 text-left hover:text-indigo-700 cursor-pointer flex-1 min-w-0" data-bs-toggle="${gid}" ${isRoot ? 'data-bs-root="1"' : ''} aria-expanded="${open ? 'true' : 'false'}" onclick="toggleBSGroup(${gid})"><span class="bs-caret inline-block w-3 text-center text-slate-500 shrink-0">${open ? '▾' : '▸'}</span><span class="truncate">${escapeHtml(g.name)}</span>${countTag}</button>`
    : `<div class="flex items-center gap-1.5 flex-1 min-w-0"><span class="inline-block w-3 shrink-0"></span><span class="truncate">${escapeHtml(g.name)}</span></div>`;

  const subHtml = node.subNodes.map(ch => renderBSNode(ch, depth + 1, false)).join('');
  const ledgerHtml = node.directItems.map(i => `
    <div class="flex justify-between items-baseline gap-2 pl-4 text-slate-600 text-[11px] py-0.5 hover:bg-slate-50 rounded px-1">
      <span class="truncate">${escapeHtml(i.name)}</span>
      <span class="font-mono shrink-0 cursor-pointer hover:underline ${i._signed < -0.004 ? 'text-amber-700' : ''}" data-drill="${i.id ? 'ledger:' + Number(i.id) : 'report:stock-summary'}">${formatBSSigned(i._signed)}</span>
    </div>
  `).join('');

  const childrenBlock = hasChildren
    ? `<div class="${open ? '' : 'hidden'} pl-3 ml-1.5 border-l border-slate-200 mt-0.5 space-y-0.5" data-bs-children="${gid}">${subHtml}${ledgerHtml}</div>`
    : '';

  return `
    <div class="${isRoot ? 'border-b border-slate-200 pb-2' : ''}">
      <div class="${headerCls} flex justify-between items-center gap-2 hover:bg-slate-50 rounded px-1">
        ${leftHtml}
        <span class="font-mono shrink-0 cursor-pointer hover:underline ${amtCls}" data-drill="group:${escapeHtml(g.name)}">${formatBSSigned(node.total)}</span>
      </div>
      ${childrenBlock}
    </div>
  `;
}

async function loadBalanceSheet() {
  try {
    const per = reportPeriod(); setReportSubtitle('view-balance-sheet', `As on ${formatDateDisplay(per.to)} (Schedule III Double-Entry Format)`);
    const needsGroups = !Array.isArray(appState.groups) || !appState.groups.length;
    const [res, grpRes] = await Promise.all([
      fetch(`${API_BASE}/reports/balance-sheet?date=${per.to}`),
      needsGroups ? fetch(`${API_BASE}/masters/groups`) : Promise.resolve(null)
    ]);
    const json = await res.json();
    if (!json.success) {
      const diffEl = document.getElementById('bs-diff-val');
      if (diffEl) { diffEl.textContent = `Could not load Balance Sheet: ${json.error || 'Server error'}`; diffEl.className = 'font-bold text-red-800'; }
      return;
    }
    if (grpRes) {
      const gj = await grpRes.json().catch(() => null);
      if (gj && gj.success && Array.isArray(gj.data)) appState.groups = gj.data;
    }

    const d = json.data;
    bsState.data = d;
    const groups = appState.groups || [];
    const lDiv = document.getElementById('bs-liabilities-content');
    const aDiv = document.getElementById('bs-assets-content');

    // Group Liabilities hierarchy
    const allLiabItems = []
      .concat(d.liabilities.capital_items || [])
      .concat(d.liabilities.loans_items || [])
      .concat(d.liabilities.current_liabilities_items || []);
    const lTree = buildBSGroupTree(groups, allLiabItems, 'Liabilities', 'liabilities');

    const liabPrimaryOrder = ['Capital Account', 'Loans (Liability)', 'Current Liabilities'];
    const liabPrimarySet = new Set(liabPrimaryOrder.map(n => n.toLowerCase()));
    const liabRoots = [];
    for (const nm of liabPrimaryOrder) {
      const id = lTree.byName.get(nm.toLowerCase());
      if (id) liabRoots.push({ node: lTree.buildNode(lTree.byId.get(id)), required: true });
    }
    groups.filter(g => g.nature === 'Liabilities' && !g.parent_id && !liabPrimarySet.has(String(g.name || '').toLowerCase()))
      .forEach(g => {
        const node = lTree.buildNode(g);
        if (node.hasContent) liabRoots.push({ node, required: false });
      });

    // Group Assets hierarchy
    const allAssetItems = []
      .concat(d.assets.fixed_assets_items || [])
      .concat(d.assets.investments_items || [])
      .concat(d.assets.current_assets_items || []);
    const aTree = buildBSGroupTree(groups, allAssetItems, 'Assets', 'assets');

    const assetPrimaryOrder = ['Fixed Assets', 'Investments', 'Current Assets'];
    const assetPrimarySet = new Set(assetPrimaryOrder.map(n => n.toLowerCase()));
    const assetRoots = [];
    for (const nm of assetPrimaryOrder) {
      const id = aTree.byName.get(nm.toLowerCase());
      if (id) assetRoots.push({ node: aTree.buildNode(aTree.byId.get(id)), required: true });
    }
    groups.filter(g => g.nature === 'Assets' && !g.parent_id && !assetPrimarySet.has(String(g.name || '').toLowerCase()))
      .forEach(g => {
        const node = aTree.buildNode(g);
        if (node.hasContent) assetRoots.push({ node, required: false });
      });

    // Default open roots on first load; keep user's expanded clicks during session
    initBSExpanded(groups, liabRoots.concat(assetRoots).map(r => r.node.group.id));
    updateBSExpandButton();

    // Render Liabilities (Capital -> Net Profit -> Loans -> Current Liabilities -> other Liability primary groups)
    let lHtml = '';
    const capRoot = liabRoots.find(r => r.node.group.name === 'Capital Account');
    if (capRoot) lHtml += renderBSNode(capRoot.node, 0, true);
    else lHtml += renderBSGroup('Capital Account', d.liabilities.capital_total, d.liabilities.capital_items, 'Capital Account');

    if (d.liabilities.net_profit !== 0) {
      lHtml += `
        <div class="border-b border-slate-200 pb-2">
          <div class="font-bold text-slate-800 flex justify-between items-center px-1 py-1">
            <span>Profit &amp; Loss A/c (Current Period ${d.liabilities.net_profit >= 0 ? 'Net Profit' : 'Net Loss'})</span>
            <span class="font-mono cursor-pointer hover:underline ${d.liabilities.net_profit >= 0 ? 'text-emerald-700' : 'text-red-700'}" data-drill="report:profit-loss">${formatBSSigned(d.liabilities.net_profit)}</span>
          </div>
        </div>
      `;
    }

    const otherLiabs = liabRoots.filter(r => r.node.group.name !== 'Capital Account');
    if (otherLiabs.length) {
      otherLiabs.forEach(r => { lHtml += renderBSNode(r.node, 0, r.required); });
    } else {
      lHtml += renderBSGroup('Loans (Liability)', d.liabilities.loans_total, d.liabilities.loans_items, 'Loans (Liability)');
      lHtml += renderBSGroup('Current Liabilities', d.liabilities.current_liabilities_total, d.liabilities.current_liabilities_items, 'Current Liabilities');
    }
    if (lTree.orphanItems.length) {
      lHtml += renderBSGroup('Other Liabilities', lTree.orphanItems.reduce((s, i) => s + i._signed, 0), lTree.orphanItems, '');
    }

    const odRow = d.opening_difference && d.opening_difference.amount ? `<div class="flex justify-between font-bold border-b border-amber-300 bg-amber-50 text-amber-900 px-1 py-1 mt-1" title="${d.opening_difference.note || ''}"><span>Difference in opening balances</span><span class="font-mono">${formatCurrency(d.opening_difference.amount)}</span></div>` : '';
    if (d.opening_difference && d.opening_difference.side === 'liabilities') lHtml += odRow;
    lDiv.innerHTML = lHtml;

    // Render Assets (Fixed Assets -> Investments -> Current Assets -> other Asset primary groups)
    let aHtml = '';
    if (assetRoots.length) {
      assetRoots.forEach(r => { aHtml += renderBSNode(r.node, 0, r.required); });
    } else {
      aHtml += renderBSGroup('Fixed Assets', d.assets.fixed_assets_total, d.assets.fixed_assets_items, 'Fixed Assets');
      aHtml += renderBSGroup('Investments', d.assets.investments_total, d.assets.investments_items, 'Investments');
      aHtml += renderBSGroup('Current Assets (including Closing Stock)', d.assets.current_assets_total, d.assets.current_assets_items, 'Current Assets');
    }
    if (aTree.orphanItems.length) {
      aHtml += renderBSGroup('Other Assets', aTree.orphanItems.reduce((s, i) => s + i._signed, 0), aTree.orphanItems, '');
    }
    if (d.opening_difference && d.opening_difference.side === 'assets') aHtml += odRow;
    aDiv.innerHTML = aHtml;

    document.getElementById('bs-total-liabilities').textContent = formatCurrency(d.liabilities.total);
    document.getElementById('bs-total-assets').textContent = formatCurrency(d.assets.total);

    const diffEl = document.getElementById('bs-diff-val');
    if (d.difference < 0.05) {
      diffEl.textContent = 'Difference: ₹0.00 (Perfect Equilibrium)';
      diffEl.className = 'font-bold text-emerald-800';
    } else {
      diffEl.textContent = `Difference: ${formatCurrency(d.difference)} (Out of Balance)`;
      diffEl.className = 'font-bold text-red-800';
    }
  } catch (err) {
    console.error('Failed to load Balance Sheet:', err);
    const diffEl = document.getElementById('bs-diff-val');
    if (diffEl) { diffEl.textContent = `Failed to load Balance Sheet: ${err.message || 'Network error'}`; diffEl.className = 'font-bold text-red-800'; }
  }
}

// a group of the Balance Sheet: its total opens the group (sub-groups and ledgers), each ledger line opens that ledger's vouchers,
// a line without a ledger (closing stock) opens the Stock Summary
function renderBSGroup(title, total, items, groupName) {
  let subHtml = (items || []).map(i => `
    <div class="flex justify-between pl-4 text-slate-600 text-[11px] py-0.5">
      <span>${escapeHtml(i.name)}</span>
      <span class="font-mono" data-drill="${i.id ? 'ledger:' + Number(i.id) : 'report:stock-summary'}">${formatCurrency(i.closing_balance || i.closing_val || 0)}</span>
    </div>
  `).join('');

  return `
    <div class="border-b border-slate-200 pb-2">
      <div class="font-bold text-slate-800 flex justify-between">
        <span>${title}</span>
        <span class="font-mono text-blue-800" ${groupName ? `data-drill="group:${escapeHtml(groupName)}"` : ''}>${formatCurrency(total)}</span>
      </div>
      <div class="mt-1 space-y-0.5">${subHtml}</div>
    </div>
  `;
}

// 4B. PROFIT & LOSS ACCOUNT
async function loadProfitLoss() {
  try {
    const per = reportPeriod(); setReportSubtitle('view-profit-loss', `For ${formatDateDisplay(per.from)} to ${formatDateDisplay(per.to)}`);
    const res = await fetch(`${API_BASE}/reports/profit-loss?from=${per.from}&date=${per.to}`);
    const json = await res.json();
    if (!json.success) return;

    const d = json.data;
    // one ledger line: the amount opens that ledger (by its id) for the same period; "Back to Profit & Loss" returns here
    const plLedgerRow = (i) => `<div class="flex justify-between items-baseline gap-2 pl-4 text-slate-500 text-[11px]"><span class="truncate">${escapeHtml(i.name)}</span><button type="button" class="pl-drill font-mono shrink-0" data-ledger="${Number(i.id)}" title="Open the vouchers of ${escapeHtml(i.name)}" onclick="openLedgerStatement(${Number(i.id)}, { from: '${per.from}', to: '${per.to}', back: 'profit-loss' })">${formatCurrency(i.closing_balance)}</button></div>`;

    // Trading Account Debit Side
    let tdHtml = `
      <div class="flex justify-between font-bold border-b border-slate-200 pb-1">
        <span>To Opening Stock</span>
        <button type="button" class="pl-drill font-mono" onclick="openReport('stock-summary')" title="Open the Stock Summary">${formatCurrency(d.trading.opening_stock)}</button>
      </div>
      <div class="flex justify-between font-bold border-b border-slate-200 pb-1">
        <span>To Purchases</span>
        <span class="font-mono" data-drill="group:Purchase Accounts">${formatCurrency(d.trading.purchases)}</span>
      </div>
      ${(d.trading.purchase_items || []).map(plLedgerRow).join('')}
      <div class="flex justify-between font-bold border-b border-slate-200 pb-1 pt-1">
        <span>To Direct Expenses</span>
        <span class="font-mono" data-drill="group:Direct Expenses">${formatCurrency(d.trading.direct_expenses)}</span>
      </div>
      ${(d.trading.direct_expense_items || []).map(plLedgerRow).join('')}
    `;
    document.getElementById('pl-trading-debit').innerHTML = tdHtml;

    // Trading Account Credit Side
    let tcHtml = `
      <div class="flex justify-between font-bold border-b border-slate-200 pb-1">
        <span>By Sales Accounts</span>
        <span class="font-mono" data-drill="group:Sales Accounts">${formatCurrency(d.trading.sales)}</span>
      </div>
      ${(d.trading.sales_items || []).map(plLedgerRow).join('')}
      ${d.trading.direct_incomes || (d.trading.direct_income_items || []).length ? `<div class="flex justify-between font-bold border-b border-slate-200 pb-1 pt-1">
        <span>By Direct Incomes</span>
        <span class="font-mono" data-drill="group:Direct Incomes">${formatCurrency(d.trading.direct_incomes)}</span>
      </div>
      ${(d.trading.direct_income_items || []).map(plLedgerRow).join('')}` : ''}
      <div class="flex justify-between font-bold border-b border-slate-200 pb-1 pt-1">
        <span>By Closing Stock</span>
        <button type="button" class="pl-drill font-mono text-blue-700" onclick="openReport('stock-summary')" title="Open the Stock Summary">${formatCurrency(d.trading.closing_stock)}</button>
      </div>
    `;
    document.getElementById('pl-trading-credit').innerHTML = tcHtml;
    document.getElementById('pl-gross-profit').textContent = formatCurrency(d.trading.gross_profit);

    // Indirect Statement
    let idHtml = `
      <div class="flex justify-between font-bold border-b border-slate-200 pb-1">
        <span>To Indirect Expenses</span>
        <span class="font-mono" data-drill="group:Indirect Expenses">${formatCurrency(d.indirect.indirect_expenses)}</span>
      </div>
      ${(d.indirect.indirect_expense_items || []).map(plLedgerRow).join('')}
    `;
    document.getElementById('pl-indirect-debit').innerHTML = idHtml;

    let icHtml = `
      <div class="flex justify-between font-bold border-b border-slate-200 pb-1">
        <span>By Gross Profit b/d</span>
        <span class="font-mono">${formatCurrency(d.indirect.gross_profit)}</span>
      </div>
      <div class="flex justify-between font-bold border-b border-slate-200 pb-1 pt-1">
        <span>By Indirect Incomes</span>
        <span class="font-mono" data-drill="group:Indirect Incomes">${formatCurrency(d.indirect.indirect_incomes)}</span>
      </div>
      ${(d.indirect.indirect_income_items || []).map(plLedgerRow).join('')}
    `;
    document.getElementById('pl-indirect-credit').innerHTML = icHtml;
    document.getElementById('pl-net-profit').textContent = formatCurrency(d.indirect.net_profit);
  } catch (err) {
    console.error('Failed to load P&L Account:', err);
  }
}

// 4C. TRIAL BALANCE (Group-based hierarchy with click-to-expand)
const tbState = { expanded: null, detailed: false };

function updateTBExpandButton() {
  const btn = document.getElementById('tb-expand-toggle');
  if (btn) btn.textContent = tbState.detailed ? 'Collapse All (Alt+F1)' : 'Expand All (Alt+F1)';
}

function syncTBVisibility() {
  const tbody = document.getElementById('tb-tbody');
  if (!tbody) return;
  const open = tbState.expanded instanceof Set ? tbState.expanded : new Set();
  tbody.querySelectorAll('tr[data-tb-parents]').forEach(tr => {
    const chain = (tr.getAttribute('data-tb-parents') || '').split(',').filter(Boolean).map(Number);
    tr.classList.toggle('hidden', !chain.every(pid => open.has(pid)));
  });
  tbody.querySelectorAll('button[data-tb-toggle]').forEach(b => {
    const gid = Number(b.getAttribute('data-tb-toggle'));
    const isOpen = open.has(gid);
    b.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    const caret = b.querySelector('.tb-caret');
    if (caret) caret.textContent = isOpen ? '▾' : '▸';
  });
}

function toggleTBGroup(groupId) {
  const gid = Number(groupId);
  if (!(tbState.expanded instanceof Set)) tbState.expanded = new Set();
  if (tbState.expanded.has(gid)) tbState.expanded.delete(gid);
  else tbState.expanded.add(gid);
  syncTBVisibility();
}

function toggleTrialBalanceExpandAll() {
  const toggles = [...document.querySelectorAll('#tb-tbody button[data-tb-toggle]')];
  tbState.detailed = !tbState.detailed;
  if (tbState.detailed) {
    tbState.expanded = new Set(toggles.map(b => Number(b.getAttribute('data-tb-toggle'))));
  } else {
    tbState.expanded = new Set([...document.querySelectorAll('#tb-tbody button[data-tb-root="1"]')].map(b => Number(b.getAttribute('data-tb-toggle'))));
  }
  syncTBVisibility();
  updateTBExpandButton();
}

function renderTBNodeRows(node, depth, ancestors, byId) {
  if (!node || !node.hasContent) return '';
  const g = node.group;
  const gid = Number(g.id);
  const isRoot = depth === 0;
  const open = tbState.expanded instanceof Set ? tbState.expanded.has(gid) : isRoot;
  const hasChildren = node.subNodes.length > 0 || node.directItems.length > 0;
  const hiddenCls = ancestors.every(pid => tbState.expanded instanceof Set && tbState.expanded.has(pid)) ? '' : 'hidden';
  const parentChain = ancestors.length ? `data-tb-parents="${ancestors.join(',')}"` : '';
  const indentPx = depth * 18;
  const parentName = g.parent_id && byId.has(g.parent_id) ? byId.get(g.parent_id).name : g.nature;
  const countBits = [];
  if (node.subNodes.length) countBits.push(`${node.subNodes.length} group${node.subNodes.length > 1 ? 's' : ''}`);
  if (node.directItems.length) countBits.push(`${node.directItems.length} ledger${node.directItems.length > 1 ? 's' : ''}`);
  const countTag = countBits.length ? `<span class="text-[10px] font-normal text-slate-400">(${countBits.join(', ')})</span>` : '';

  const rowBg = isRoot ? 'bg-slate-50/70' : '';
  const labelHtml = hasChildren
    ? `<button type="button" class="tb-toggle flex items-center gap-1.5 font-sans text-left hover:text-indigo-700 cursor-pointer w-full" data-tb-toggle="${gid}" ${isRoot ? 'data-tb-root="1"' : ''} aria-expanded="${open ? 'true' : 'false'}" onclick="toggleTBGroup(${gid})"><span class="tb-caret inline-block w-3 text-center text-slate-500 shrink-0">${open ? '▾' : '▸'}</span><span class="${isRoot ? 'font-bold text-slate-900' : 'font-semibold text-slate-800'}">${escapeHtml(g.name)}</span>${countTag}</button>`
    : `<span class="font-sans ${isRoot ? 'font-bold text-slate-900' : 'font-semibold text-slate-800'}">${escapeHtml(g.name)}</span>`;

  let html = `
    <tr class="${rowBg} hover:bg-slate-100/70 ${hiddenCls}" data-tb-group="${gid}" ${parentChain}>
      <td class="p-2" style="padding-left:${8 + indentPx}px">${labelHtml}</td>
      <td class="p-2 text-slate-500 font-sans text-[11px]"><span class="cursor-pointer hover:underline hover:text-indigo-700" data-drill="group:${escapeHtml(g.name)}">${escapeHtml(parentName)}</span></td>
      <td class="p-2 text-right ${node.debit > 0.004 ? 'text-blue-800 font-bold' : 'text-slate-300'}"><span class="${node.debit > 0.004 ? 'cursor-pointer hover:underline' : ''}" data-drill="group:${escapeHtml(g.name)}">${node.debit > 0.004 ? formatCurrency(node.debit) : '-'}</span></td>
      <td class="p-2 text-right ${node.credit > 0.004 ? 'text-emerald-800 font-bold' : 'text-slate-300'}"><span class="${node.credit > 0.004 ? 'cursor-pointer hover:underline' : ''}" data-drill="group:${escapeHtml(g.name)}">${node.credit > 0.004 ? formatCurrency(node.credit) : '-'}</span></td>
    </tr>
  `;

  const nextAncestors = ancestors.concat(gid);
  const childVisible = nextAncestors.every(pid => tbState.expanded instanceof Set && tbState.expanded.has(pid));
  const childHidden = childVisible ? '' : 'hidden';

  node.subNodes.forEach(ch => {
    html += renderTBNodeRows(ch, depth + 1, nextAncestors, byId);
  });

  node.directItems.forEach(i => {
    html += `
      <tr class="hover:bg-slate-50 ${childHidden}" data-drill="ledger:${Number(i.id)}" data-tb-parents="${nextAncestors.join(',')}">
        <td class="p-2 font-sans font-medium text-slate-700" style="padding-left:${8 + (depth + 1) * 18}px">${escapeHtml(i.name)}</td>
        <td class="p-2 text-slate-500 font-sans"><span data-drill="group:${escapeHtml(i.group_name)}">${escapeHtml(i.group_name)}</span></td>
        <td class="p-2 text-right ${i.debit > 0 ? 'text-blue-700 font-bold' : 'text-slate-300'}">${i.debit > 0 ? formatCurrency(i.debit) : '-'}</td>
        <td class="p-2 text-right ${i.credit > 0 ? 'text-emerald-700 font-bold' : 'text-slate-300'}">${i.credit > 0 ? formatCurrency(i.credit) : '-'}</td>
      </tr>
    `;
  });

  return html;
}

async function loadTrialBalance() {
  try {
    const per = reportPeriod(); setReportSubtitle('view-trial-balance', `As on ${formatDateDisplay(per.to)} (Strict Mathematical Double-Entry Proof)`);
    const needsGroups = !Array.isArray(appState.groups) || !appState.groups.length;
    const [res, grpRes] = await Promise.all([
      fetch(`${API_BASE}/reports/trial-balance?date=${per.to}`),
      needsGroups ? fetch(`${API_BASE}/masters/groups`) : Promise.resolve(null)
    ]);
    const json = await res.json();
    if (!json.success) {
      const badge = document.getElementById('tb-status-badge');
      if (badge) { badge.textContent = `Could not load Trial Balance: ${json.error || 'Server error'}`; badge.className = 'mt-4 p-3 rounded-lg text-xs font-bold text-center bg-red-100 text-red-800 border border-red-200'; }
      return;
    }
    if (grpRes) {
      const gj = await grpRes.json().catch(() => null);
      if (gj && gj.success && Array.isArray(gj.data)) appState.groups = gj.data;
    }

    const d = json.data;
    const groups = appState.groups || [];
    const tbody = document.getElementById('tb-tbody');
    const nonZero = (d.items || []).filter(i => i.debit > 0.004 || i.credit > 0.004);
    const items = nonZero.length ? nonZero : (d.items || []);

    if (groups.length) {
      const tree = buildReportGroupTree(
        groups,
        items,
        (raw) => ({ ...raw, debit: Number(raw.debit) || 0, credit: Number(raw.credit) || 0 }),
        (g, subNodes, directItems) => {
          const debit = subNodes.reduce((s, n) => s + n.debit, 0) + directItems.reduce((s, i) => s + i.debit, 0);
          const credit = subNodes.reduce((s, n) => s + n.credit, 0) + directItems.reduce((s, i) => s + i.credit, 0);
          const hasContent = subNodes.length > 0 || directItems.length > 0 || debit > 0.004 || credit > 0.004;
          return { group: g, subNodes, directItems, debit, credit, hasContent };
        }
      );

      const roots = groups.filter(g => !g.parent_id).map(g => tree.buildNode(tree.byId.get(Number(g.id)))).filter(n => n.hasContent);
      if (!(tbState.expanded instanceof Set)) {
        tbState.expanded = new Set(roots.map(r => Number(r.group.id)));
      }
      updateTBExpandButton();

      let html = roots.map(r => renderTBNodeRows(r, 0, [], tree.byId)).join('');
      if (tree.orphanItems.length) {
        html += tree.orphanItems.map(i => `
          <tr class="hover:bg-slate-50" data-drill="ledger:${Number(i.id)}">
            <td class="p-2 font-sans font-medium text-slate-800">${escapeHtml(i.name)}</td>
            <td class="p-2 text-slate-500 font-sans"><span data-drill="group:${escapeHtml(i.group_name)}">${escapeHtml(i.group_name)}</span></td>
            <td class="p-2 text-right ${i.debit > 0 ? 'text-blue-700 font-bold' : 'text-slate-300'}">${i.debit > 0 ? formatCurrency(i.debit) : '-'}</td>
            <td class="p-2 text-right ${i.credit > 0 ? 'text-emerald-700 font-bold' : 'text-slate-300'}">${i.credit > 0 ? formatCurrency(i.credit) : '-'}</td>
          </tr>
        `).join('');
      }
      tbody.innerHTML = html;
    } else {
      tbody.innerHTML = items.map(i => `
        <tr class="hover:bg-slate-50" data-drill="ledger:${Number(i.id)}">
          <td class="p-2 font-sans font-medium text-slate-800">${escapeHtml(i.name)}</td>
          <td class="p-2 text-slate-500 font-sans"><span data-drill="group:${escapeHtml(i.group_name)}">${escapeHtml(i.group_name)}</span></td>
          <td class="p-2 text-right ${i.debit > 0 ? 'text-blue-700 font-bold' : 'text-slate-300'}">${i.debit > 0 ? formatCurrency(i.debit) : '-'}</td>
          <td class="p-2 text-right ${i.credit > 0 ? 'text-emerald-700 font-bold' : 'text-slate-300'}">${i.credit > 0 ? formatCurrency(i.credit) : '-'}</td>
        </tr>
      `).join('');
    }

    document.getElementById('tb-total-dr').textContent = formatCurrency(d.total_debit);
    document.getElementById('tb-total-cr').textContent = formatCurrency(d.total_credit);

    const badge = document.getElementById('tb-status-badge');
    if (d.is_balanced) {
      badge.textContent = `Trial Balance In Equilibrium: Total Dr (${formatCurrency(d.total_debit)}) == Total Cr (${formatCurrency(d.total_credit)})`;
      badge.className = 'mt-4 p-3 rounded-lg text-xs font-bold text-center bg-emerald-100 text-emerald-800 border border-emerald-200';
    } else {
      badge.textContent = `Trial Balance Out of Balance! Difference: ${formatCurrency(d.difference)}`;
      badge.className = 'mt-4 p-3 rounded-lg text-xs font-bold text-center bg-red-100 text-red-800 border border-red-200';
    }
  } catch (err) {
    console.error('Failed to load Trial Balance:', err);
    const badge = document.getElementById('tb-status-badge');
    if (badge) { badge.textContent = `Failed to load Trial Balance: ${err.message || 'Network error'}`; badge.className = 'mt-4 p-3 rounded-lg text-xs font-bold text-center bg-red-100 text-red-800 border border-red-200'; }
  }
}

// 4D. STOCK SUMMARY
async function loadStockSummary() {
  try {
    const res = await fetch(`${API_BASE}/reports/stock-summary`);
    const json = await res.json();
    if (!json.success) return;

    const d = json.data;
    const tbody = document.getElementById('stock-tbody');
    tbody.innerHTML = d.items.map(i => `
      <tr class="hover:bg-slate-50" data-drill="item:${Number(i.id)}">
        <td class="p-2 font-sans font-medium text-slate-800">${escapeHtml(i.name)}</td>
        <td class="p-2 text-center text-slate-500 font-mono">${i.hsn_code || '-'}</td>
        <td class="p-2 text-center text-slate-600 font-mono">${i.gst_rate}%</td>
        <td class="p-2 text-right text-emerald-700 font-mono">${i.inward_qty}</td>
        <td class="p-2 text-right text-amber-700 font-mono">${i.outward_qty}</td>
        <td class="p-2 text-right font-bold text-blue-800 font-mono">${i.closing_qty} ${i.uom_symbol}</td>
        <td class="p-2 text-right font-mono">${formatCurrency(i.valuation_rate)}</td>
        <td class="p-2 text-right font-mono font-bold text-slate-900">${formatCurrency(i.closing_val)}</td>
      </tr>
    `).join('');

    document.getElementById('stock-total-val').textContent = formatCurrency(d.total_valuation);
  } catch (err) {
    console.error('Failed to load Stock Summary:', err);
  }
}

// 4E. DAY BOOK
// The Day Book is the vouchers themselves (there is no separate copy): every saved voucher of every type is in it at once, with its
// ledger lines. Read 200 vouchers at a time (latest first); "Load more" adds the next 200. Filters: type, dates, ledger, search.
// Shown per day with the day's debit / credit totals; with a ledger chosen, its opening and closing balance.
const DAYBOOK_PAGE = 200;
const daybookState = { rows: [], total: 0, summary: null, openings: [] };
// Opening balances entered on ledgers appear in the Day Book as "Opening Balance" entries (read from the ledger: no voucher, nothing
// counted twice). They are merged in by date with the loaded vouchers; older ones appear as older vouchers are loaded.
function daybookMerged(vouchers, openings, allLoaded) {
  const oldest = vouchers.length ? vouchers[vouchers.length - 1].date : null;
  const pseudo = (openings || []).filter((o) => allLoaded || !oldest || String(o.date) >= String(oldest)).map((o) => ({
    kind: 'opening', id: 'ob' + o.ledger_id, date: o.date, voucher_no: 'Opening Bal.', voucher_type: 'Opening Balance', party_name: o.ledger_name,
    narration: `Opening balance of ${o.ledger_name} (${o.group_name})${o.as_on ? ' as on ' + formatDateDisplay(o.as_on) : ''}`,
    entries: [{ ledger_id: o.ledger_id, ledger_name: o.ledger_name, debit_amount: o.debit_amount, credit_amount: o.credit_amount }]
  }));
  return [...vouchers, ...pseudo].sort((a, b) => String(b.date).localeCompare(String(a.date)));
}
function daybookQuery(offset, limit) {
  const v = (id) => { const el = document.getElementById(id); return el ? el.value : ''; };
  const p = new URLSearchParams({ limit: String(limit), offset: String(offset), summary: offset === 0 ? '1' : '0' });
  if (v('daybook-type-filter')) p.set('type', v('daybook-type-filter'));
  if (v('daybook-from')) p.set('from_date', v('daybook-from'));
  if (v('daybook-to')) p.set('to_date', v('daybook-to'));
  if (v('daybook-ledger-filter')) p.set('ledger_id', v('daybook-ledger-filter'));
  if (v('daybook-search').trim()) p.set('q', v('daybook-search').trim());
  return `${API_BASE}/reports/daybook?${p.toString()}`;
}
let daybookSearchTimer = null;
function daybookSearchChanged() { clearTimeout(daybookSearchTimer); daybookSearchTimer = setTimeout(() => loadDaybook(), 300); }
function fillDaybookLedgers() {
  const sel = document.getElementById('daybook-ledger-filter');
  if (!sel || !appState.ledgers || !appState.ledgers.length) return;
  const keep = sel.value;
  sel.innerHTML = '<option value="">All ledgers</option>' + [...appState.ledgers].sort((x, y) => x.name.localeCompare(y.name)).map((l) => `<option value="${l.id}">${escapeHtml(l.name)}</option>`).join('');
  sel.value = keep;
}
async function loadDaybook(append = false) {
  try {
    if (!append) fillDaybookLedgers();
    const offset = append ? daybookState.rows.length : 0;
    const res = await fetch(daybookQuery(offset, DAYBOOK_PAGE));
    const json = await res.json();
    if (!json.success) return;
    daybookState.total = parseInt(res.headers.get('X-Total-Count'), 10) || json.data.length;
    daybookState.rows = append ? daybookState.rows.concat(json.data) : json.data;
    if (!append) { daybookState.summary = json.summary || null; daybookState.openings = json.openings || []; }
    renderDaybook();
  } catch (err) {
    console.error('Failed to load Day Book:', err);
  }
}
const dbSigned = (n) => `${formatCurrency(Math.abs(n))} ${n < 0 ? 'Cr' : 'Dr'}`;
function daybookCanEdit() {
  try { const p = window.RRESession && window.RRESession.permissions && window.RRESession.permissions(); return !p || p.canEditVouchers !== false; } catch (e) { return true; }
}
function daybookCanDelete() {
  try { const p = window.RRESession && window.RRESession.permissions && window.RRESession.permissions(); return !p || p.canDeleteVouchers !== false; } catch (e) { return true; }
}
function renderDaybook() {
  const tbody = document.getElementById('daybook-tbody');
  if (!tbody) return;
  const detailed = !(document.getElementById('daybook-detailed') && !document.getElementById('daybook-detailed').checked);
  const s = daybookState.summary, vrows = daybookState.rows, canEdit = daybookCanEdit();
  const rows = daybookMerged(vrows, daybookState.openings, vrows.length >= daybookState.total);
  const ob = s && s.openings;
  const sumEl = document.getElementById('daybook-summary');
  if (sumEl) sumEl.innerHTML = s ? `<span><b>${s.vouchers}</b> voucher(s)</span><span>Total Dr <b class="font-mono">${formatCurrency(s.total_debit)}</b></span><span>Total Cr <b class="font-mono">${formatCurrency(s.total_credit)}</b></span>`
    + (ob && ob.shown ? `<span><b>${ob.shown}</b> opening balance(s) shown</span>` : '')
    + (ob && Math.abs(ob.difference) >= 0.01 ? `<span class="text-amber-700 font-semibold">All opening balances: Dr ${formatCurrency(ob.total_debit)} · Cr ${formatCurrency(ob.total_credit)} · difference ${dbSigned(ob.difference)} (opening debits and credits should be equal)</span>` : '')
    + (s.ledger ? `<span>${escapeHtml(s.ledger.name)}: opening <b class="font-mono">${dbSigned(s.ledger.opening)}</b>, closing <b class="font-mono">${dbSigned(s.ledger.closing)}</b></span>` : '') : '';
  const ledgerOnly = s && s.ledger ? s.ledger.id : null;
  let html = '';
  if (s && s.ledger) html += `<tr class="bg-amber-50 font-bold"><td colspan="5" class="p-2 text-right text-slate-700">Opening balance of ${escapeHtml(s.ledger.name)}</td><td class="p-2 text-right font-mono">${s.ledger.opening > 0 ? formatCurrency(s.ledger.opening) : ''}</td><td class="p-2 text-right font-mono">${s.ledger.opening < 0 ? formatCurrency(-s.ledger.opening) : ''}</td><td colspan="2"></td></tr>`;
  let day = null, dayDr = 0, dayCr = 0;
  const dayTotal = () => (day === null ? '' : `<tr class="bg-slate-50 text-slate-700 font-bold db-daytotal"><td colspan="5" class="p-2 text-right">Total for ${formatDateDisplay(day)}</td><td class="p-2 text-right font-mono">${formatCurrency(dayDr)}</td><td class="p-2 text-right font-mono">${formatCurrency(dayCr)}</td><td colspan="2"></td></tr>`);
  for (const v of rows) {
    if (v.date !== day) { html += dayTotal(); day = v.date; dayDr = 0; dayCr = 0; }
    const lines = (v.entries || []).filter((e) => !ledgerOnly || e.ledger_id === ledgerOnly);
    const dr = lines.reduce((t, e) => t + Number(e.debit_amount || 0), 0), cr = lines.reduce((t, e) => t + Number(e.credit_amount || 0), 0);
    dayDr += dr; dayCr += cr;
    if (v.kind === 'opening') {
      const e = lines[0] || {};
      html += `<tr data-ob="${e.ledger_id}" data-drill="ledger:${Number(e.ledger_id)}" class="bg-amber-50/40">
        <td class="p-2 text-center font-mono text-slate-600">${formatDateDisplay(v.date)}</td>
        <td class="p-2 font-mono font-bold text-amber-700">${escapeHtml(v.voucher_no)}</td>
        <td class="p-2 text-center"><span class="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800">Opening Balance</span></td>
        <td class="p-2 text-slate-800 font-medium">${escapeHtml(v.party_name)}</td>
        <td class="p-2 text-slate-600">${Number(e.debit_amount) > 0 ? 'Dr' : 'Cr'} &nbsp;${escapeHtml(e.ledger_name)}</td>
        <td class="p-2 text-right font-mono font-bold text-slate-900">${Number(e.debit_amount) > 0 ? formatCurrency(e.debit_amount) : ''}</td>
        <td class="p-2 text-right font-mono font-bold text-slate-900">${Number(e.credit_amount) > 0 ? formatCurrency(e.credit_amount) : ''}</td>
        <td class="p-2 text-slate-600">${escapeHtml(v.narration)}</td>
        <td class="p-2 text-center whitespace-nowrap">${canEdit ? `<button type="button" class="px-1.5 py-0.5 rounded border border-slate-300 text-[10px] font-bold text-blue-700 hover:bg-blue-50" onclick="openLedgerForAlter(${e.ledger_id})">Alter ledger</button>` : ''}</td>
      </tr>`;
      continue;
    }
    const isRev = /^Reversal of /.test(v.reference_no || '');
    const printButton = `<button type="button" class="db-print px-1.5 py-0.5 rounded border border-slate-300 text-[10px] font-bold text-slate-700 hover:bg-slate-100" onclick="event.stopPropagation(); openVoucherPrint(${Number(v.id)})">Print</button> `;
    const actions = canEdit && !isRev ? `<button type="button" class="px-1.5 py-0.5 rounded border border-slate-300 text-[10px] font-bold text-blue-700 hover:bg-blue-50" onclick="event.stopPropagation(); openVoucherForAlter(${v.id})">Alter</button>
      <button type="button" class="px-1.5 py-0.5 rounded border border-slate-300 text-[10px] font-bold text-red-700 hover:bg-red-50" onclick="event.stopPropagation(); cancelVoucher(${v.id}, '${escapeHtml(v.voucher_no).replace(/'/g, '&#39;')}')">Cancel</button>` : (isRev ? '<span class="text-[10px] text-slate-400">reversal</span>' : '');
    const deleteButton = daybookCanDelete() ? ` <button type="button" class="db-delete px-1.5 py-0.5 rounded border border-red-300 text-[10px] font-bold text-white bg-red-600 hover:bg-red-700" title="Delete this voucher (Delete key on the selected row)" onclick="event.stopPropagation(); confirmDeleteVoucher(${Number(v.id)})">Delete</button>` : '';
    html += `<tr data-vid="${v.id}" data-drill="voucher:${Number(v.id)}" class="hover:bg-slate-50 cursor-pointer">
        <td class="p-2 text-center font-mono text-slate-600">${formatDateDisplay(v.date)}</td>
        <td class="p-2 font-mono font-bold text-blue-700">${escapeHtml(v.voucher_no)}</td>
        <td class="p-2 text-center"><span class="px-2 py-0.5 rounded text-[10px] font-bold ${getVoucherBadgeColor(v.voucher_type)}">${escapeHtml(v.voucher_type)}</span>${v.payment_mode ? `<div class="text-[9px] text-slate-500 mt-0.5">${escapeHtml(v.payment_mode)}</div>` : ''}</td>
        <td class="p-2 text-slate-800 font-medium">${escapeHtml(v.party_name || (lines[0] && lines[0].ledger_name) || '-')}</td>
        <td class="p-2 text-slate-500">${detailed ? '' : lines.map((e) => escapeHtml(e.ledger_name)).join(', ')}</td>
        <td class="p-2 text-right font-mono font-bold text-slate-900">${formatCurrency(dr)}</td>
        <td class="p-2 text-right font-mono font-bold text-slate-900">${formatCurrency(cr)}</td>
        <td class="p-2 text-slate-600">${escapeHtml(v.narration || '')}</td>
        <td class="p-2 text-center whitespace-nowrap">${printButton}${actions}${deleteButton}</td>
      </tr>`;
    if (detailed) {
      for (const e of lines) html += `<tr class="db-line text-slate-600" data-drill="voucher:${Number(v.id)}"><td colspan="4"></td><td class="px-2 py-1 pl-6">${Number(e.debit_amount) > 0 ? 'Dr' : 'Cr'} &nbsp;${escapeHtml(e.ledger_name)}</td>
        <td class="px-2 py-1 text-right font-mono">${Number(e.debit_amount) > 0 ? formatCurrency(e.debit_amount) : ''}</td><td class="px-2 py-1 text-right font-mono">${Number(e.credit_amount) > 0 ? formatCurrency(e.credit_amount) : ''}</td><td colspan="2"></td></tr>`;
    }
  }
  html += dayTotal();
  if (!rows.length) html += '<tr><td colspan="9" class="p-4 text-center text-slate-400">No vouchers for these filters.</td></tr>';
  if (s && s.ledger && vrows.length >= daybookState.total) html +=`<tr class="bg-amber-50 font-bold"><td colspan="5" class="p-2 text-right text-slate-700">Closing balance of ${escapeHtml(s.ledger.name)}</td><td class="p-2 text-right font-mono">${s.ledger.closing > 0 ? formatCurrency(s.ledger.closing) : ''}</td><td class="p-2 text-right font-mono">${s.ledger.closing < 0 ? formatCurrency(-s.ledger.closing) : ''}</td><td colspan="2"></td></tr>`;
  if (vrows.length < daybookState.total) html += `<tr class="daybook-more"><td colspan="9" class="p-2.5 text-center"><button type="button" class="px-3 py-1.5 rounded border border-slate-300 font-bold text-slate-700 hover:bg-slate-100" onclick="loadDaybook(true)">Load more (${daybookState.total - vrows.length} older)</button></td></tr>`;
  tbody.innerHTML = html;
}
// every voucher of the current filter (not only the loaded page), for export / print
async function daybookAll() {
  const out = []; let offset = 0, total = Infinity, openings = [];
  while (offset < total && offset < 20000) {
    const res = await fetch(daybookQuery(offset, 1000)); const j = await res.json(); if (!j.success) break;
    if (offset === 0) openings = j.openings || [];
    total = parseInt(res.headers.get('X-Total-Count'), 10) || j.data.length; out.push(...j.data); offset += 1000; if (!j.data.length) break;
  }
  return daybookMerged(out, openings, true); // opening balances included (as in the screen)
}
async function exportDaybookCsv() {
  const rows = await daybookAll(); const ledgerOnly = daybookState.summary && daybookState.summary.ledger ? daybookState.summary.ledger.id : null;
  const q = (x) => `"${String(x == null ? '' : x).replace(/"/g, '""')}"`;
  const lines = [['Date', 'Voucher No', 'Type', 'Particulars', 'Ledger', 'Debit', 'Credit', 'Narration'].map(q).join(',')];
  for (const v of rows) for (const e of (v.entries || []).filter((x) => !ledgerOnly || x.ledger_id === ledgerOnly)) {
    lines.push([v.date, v.voucher_no, v.voucher_type, v.party_name || '', e.ledger_name, Number(e.debit_amount) || '', Number(e.credit_amount) || '', v.narration || ''].map(q).join(','));
  }
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `day-book-${new Date().toISOString().slice(0, 10)}.csv`; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
async function printDaybook() {
  const rows = await daybookAll(); const s = daybookState.summary; const ledgerOnly = s && s.ledger ? s.ledger.id : null;
  const company = (appState.company && appState.company.name) || '';
  let body = '', day = null, dDr = 0, dCr = 0;
  const tot = () => (day === null ? '' : `<tr class="t"><td colspan="5">Total for ${formatDateDisplay(day)}</td><td>${formatCurrency(dDr)}</td><td>${formatCurrency(dCr)}</td><td></td></tr>`);
  for (const v of rows) {
    if (v.date !== day) { body += tot(); day = v.date; dDr = 0; dCr = 0; }
    (v.entries || []).filter((e) => !ledgerOnly || e.ledger_id === ledgerOnly).forEach((e, i) => {
      dDr += Number(e.debit_amount) || 0; dCr += Number(e.credit_amount) || 0;
      body += `<tr><td>${i ? '' : formatDateDisplay(v.date)}</td><td>${i ? '' : escapeHtml(v.voucher_no)}</td><td>${i ? '' : escapeHtml(v.voucher_type)}</td><td>${i ? '' : escapeHtml(v.party_name || '')}</td><td>${escapeHtml(e.ledger_name)}</td><td class="n">${Number(e.debit_amount) > 0 ? formatCurrency(e.debit_amount) : ''}</td><td class="n">${Number(e.credit_amount) > 0 ? formatCurrency(e.credit_amount) : ''}</td><td>${i ? '' : escapeHtml(v.narration || '')}</td></tr>`;
    });
  }
  body += tot();
  const w = window.open('', '_blank'); if (!w) { alert('Allow pop-ups for this site to print the Day Book.'); return; }
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Day Book</title><style>body{font:12px Arial,sans-serif;margin:24px;color:#111}h1{font-size:16px;margin:0}p{margin:2px 0 12px;color:#444}table{width:100%;border-collapse:collapse}th,td{border:1px solid #bbb;padding:4px 6px;text-align:left}th{background:#eee}.n,td:nth-child(6),td:nth-child(7){text-align:right;font-family:Consolas,monospace}.t td{font-weight:bold;background:#f5f5f5}</style></head><body>
    <h1>${escapeHtml(company)} — Day Book</h1><p>${s ? `${s.vouchers} voucher(s) · Dr ${formatCurrency(s.total_debit)} · Cr ${formatCurrency(s.total_credit)}${s.ledger ? ` · ${escapeHtml(s.ledger.name)}: opening ${dbSigned(s.ledger.opening)}, closing ${dbSigned(s.ledger.closing)}` : ''}` : ''}</p>
    <table><thead><tr><th>Date</th><th>Voucher No</th><th>Type</th><th>Particulars</th><th>Ledger</th><th>Debit (₹)</th><th>Credit (₹)</th><th>Narration</th></tr></thead><tbody>${body}</tbody></table></body></html>`);
  w.document.close(); w.focus(); setTimeout(() => w.print(), 300);
}
// Cancel = a reversal entry (the original stays on record, the books show both): never a silent delete
async function cancelVoucher(id, no) {
  if (!confirm(`Cancel voucher ${no}?\n\nA reversal entry with the opposite debits and credits is posted today, so ${no} stays on record and its effect on the books is undone.`)) return;
  try {
    const res = await fetch(`${API_BASE}/vouchers/${id}/reverse`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ narration: `Cancellation of ${no}` }) });
    const j = await res.json();
    if (!j.success) { alert(`Not cancelled: ${j.error}`); return; }
    alert(`${no} cancelled by ${j.voucher_type} ${j.voucher_no}.`);
    loadDaybook(); if (typeof loadMasters === 'function') loadMasters();
  } catch (err) { alert(`Not cancelled: ${err.message}`); }
}


function getVoucherBadgeColor(type) {
  const map = {
    Sales: 'bg-emerald-100 text-emerald-800',
    Purchase: 'bg-blue-100 text-blue-800',
    Payment: 'bg-red-100 text-red-800',
    Receipt: 'bg-purple-100 text-purple-800',
    Contra: 'bg-amber-100 text-amber-800',
    Journal: 'bg-slate-200 text-slate-800',
    'Credit Note': 'bg-orange-100 text-orange-800',
    'Debit Note': 'bg-cyan-100 text-cyan-800'
  };
  return map[type] || 'bg-slate-100 text-slate-700';
}

// 4F. RATIO ANALYSIS
async function loadRatioAnalysis() {
  try {
    const res = await fetch(`${API_BASE}/reports/ratio-analysis`);
    const json = await res.json();
    if (!json.success) return;

    const d = json.data;
    const r = d.ratios;

    const cards = [
      { title: 'Current Ratio', value: `${r.current_ratio.value} : 1`, bench: `Benchmark: ${r.current_ratio.benchmark}`, formula: 'Current Assets / Current Liabilities', status: r.current_ratio.status },
      { title: 'Quick (Acid-Test) Ratio', value: `${r.quick_ratio.value} : 1`, bench: `Benchmark: ${r.quick_ratio.benchmark}`, formula: '(Current Assets - Closing Stock) / CL', status: r.quick_ratio.status },
      { title: 'Debt to Equity Ratio', value: `${r.debt_equity.value} : 1`, bench: `Benchmark: ${r.debt_equity.benchmark}`, formula: 'Total Loans / Capital Employed', status: r.debt_equity.status },
      { title: 'Gross Profit Margin', value: `${r.gross_profit_pct.value}%`, bench: 'Margin on Net Sales', formula: '(Gross Profit / Sales) * 100', status: 'Healthy' },
      { title: 'Net Profit Margin', value: `${r.net_profit_pct.value}%`, bench: 'Bottom-line Profitability', formula: '(Net Profit / Sales) * 100', status: 'Healthy' },
      { title: 'Inventory Turnover', value: `${r.inventory_turnover.value} times`, bench: `Benchmark: ${r.inventory_turnover.benchmark}`, formula: 'COGS / Average Stock', status: 'Active' }
    ];

    document.getElementById('ratio-cards-container').innerHTML = cards.map(c => `
      <div class="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-1 shadow-sm">
        <div class="flex justify-between items-center">
          <span class="text-xs font-bold text-slate-700">${c.title}</span>
          <span class="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800">${c.status}</span>
        </div>
        <div class="text-xl font-black text-slate-900 font-mono mt-1">${c.value}</div>
        <div class="text-[10px] text-slate-500 font-medium">${c.bench}</div>
        <div class="text-[10px] text-blue-700 font-mono mt-1 pt-1 border-t border-slate-200">${c.formula}</div>
      </div>
    `).join('');

    document.getElementById('ra-ca').textContent = formatCurrency(d.current_assets);
    document.getElementById('ra-cl').textContent = formatCurrency(d.current_liabilities);
    document.getElementById('ra-wc').textContent = formatCurrency(d.working_capital);
    document.getElementById('ra-sales').textContent = formatCurrency(d.sales);
    [['ra-ca', 'group:Current Assets'], ['ra-cl', 'group:Current Liabilities'], ['ra-wc', 'report:balance-sheet'], ['ra-sales', 'group:Sales Accounts']].forEach(([k, v]) => { const el = document.getElementById(k); if (el) el.setAttribute('data-drill', v); });
  } catch (err) {
    console.error('Failed to load Ratio Analysis:', err);
  }
}

// 4G. GST PORTAL (GSTR-1 & GSTR-3B)
async function loadGSTReport() {
  try {
    const res = await fetch(`${API_BASE}/reports/gst`);
    const json = await res.json();
    if (!json.success) return;

    const d = json.data;
    const g1 = d.gstr1;
    const g3 = d.gstr3b;

    document.getElementById('gst-gstr1-total').textContent = `Total Tax: ${formatCurrency(g1.total_outward_tax)}`;

    const b2bTbody = document.getElementById('gst-b2b-tbody');
    b2bTbody.innerHTML = g1.b2b_invoices.map(i => `
      <tr class="hover:bg-slate-50" data-drill="voucher:${Number(i.voucher_id)}">
        <td class="p-2 font-bold text-blue-700">${escapeHtml(i.voucher_no)}</td>
        <td class="p-2 text-center text-slate-500">${formatDateDisplay(i.date)}</td>
        <td class="p-2 font-sans font-medium">${escapeHtml(i.party_name || '')}${[i.supply_category, i.reverse_charge ? 'Reverse charge' : ''].filter(Boolean).map((t) => ` <span class="px-1 rounded bg-amber-100 text-amber-800 text-[9px] font-bold">${escapeHtml(t)}</span>`).join('')}</td>
        <td class="p-2 text-center font-mono">${escapeHtml(i.party_gstin || '')}</td>
        <td class="p-2 text-right">${formatCurrency(i.taxable_value)}</td>
        <td class="p-2 text-right">${formatCurrency(i.cgst)}</td>
        <td class="p-2 text-right">${formatCurrency(i.sgst)}</td>
        <td class="p-2 text-right">${formatCurrency(i.igst)}</td>
        <td class="p-2 text-right font-bold text-slate-900">${formatCurrency(i.total_invoice_value)}</td>
      </tr>
    `).join('');

    document.getElementById('gstr3b-outward').textContent = formatCurrency(g3.table_3_1_outward.cgst + g3.table_3_1_outward.sgst + g3.table_3_1_outward.igst);
    document.getElementById('gstr3b-itc').textContent = formatCurrency(g3.table_4_itc.total_itc);
    document.getElementById('gstr3b-net').textContent = formatCurrency(g3.net_payable.total_payable);
    const rcm = (g3.table_3_1_d_reverse_charge || {}).total || 0, netEl = document.getElementById('gstr3b-net');
    netEl.parentElement.querySelectorAll('.gstr3b-rcm').forEach((x) => x.remove());
    if (rcm) netEl.insertAdjacentHTML('afterend', `<div class="gstr3b-rcm text-[10px] text-amber-700">includes reverse charge ${formatCurrency(rcm)}</div>`);
    ['gstr3b-outward', 'gstr3b-itc', 'gstr3b-net'].forEach((k) => { const el = document.getElementById(k); if (el) el.setAttribute('data-drill', 'group:Duties & Taxes'); });
  } catch (err) {
    console.error('Failed to load GST reports:', err);
    const b2bTbody = document.getElementById('gst-b2b-tbody');
    if (b2bTbody) b2bTbody.innerHTML = `<tr><td colspan="9" class="p-3 text-center text-red-700 font-sans">Failed to load GST report: ${escapeHtml(err.message || 'Network error')}</td></tr>`;
  }
}

// 4H. STATEMENT OF OUTSTANDINGS (AGEING)
async function loadOutstandings() {
  try {
    const res = await fetch(`${API_BASE}/reports/outstandings`);
    const json = await res.json();
    if (!json.success) return;

    const d = json.data;
    // what is owed (bills + "On account" amounts not matched to a bill); advances are shown apart, not netted
    document.getElementById('out-total-rec').textContent = `Total Receivables: ${formatCurrency(d.total_receivable)}${d.customer_advances ? ` (advances from customers: ${formatCurrency(d.customer_advances)})` : ''}`;
    document.getElementById('out-total-pay').textContent = `Total Payables: ${formatCurrency(d.total_payable)}${d.supplier_advances ? ` (advances to suppliers: ${formatCurrency(d.supplier_advances)})` : ''}`;
    document.getElementById('out-total-rec').setAttribute('data-drill', 'group:Sundry Debtors');
    document.getElementById('out-total-pay').setAttribute('data-drill', 'group:Sundry Creditors');

    const recTbody = document.getElementById('out-rec-tbody');
    recTbody.innerHTML = (d.receivables || []).map(r => `
      <tr class="hover:bg-slate-50" ${r.voucher_id ? `data-drill="voucher:${Number(r.voucher_id)}"` : `data-drill="ledger:${Number(r.ledger_id)}"`}>
        <td class="p-2 font-bold text-blue-700">${escapeHtml(r.bill_ref)}</td>
        <td class="p-2 text-center text-slate-500">${formatDateDisplay(r.bill_date)}</td>
        <td class="p-2 font-sans font-medium"><span data-drill="ledger:${Number(r.ledger_id)}">${escapeHtml(r.ledger_name)}</span></td>
        <td class="p-2 text-right">${formatCurrency(r.original_amount)}</td>
        <td class="p-2 text-right text-emerald-700">${formatCurrency(r.cleared_amount)}</td>
        <td class="p-2 text-right font-bold text-red-700">${formatCurrency(r.pending_amount)}</td>
      </tr>
    `).join('');

    const payTbody = document.getElementById('out-pay-tbody');
    payTbody.innerHTML = (d.payables || []).map(p => `
      <tr class="hover:bg-slate-50" ${p.voucher_id ? `data-drill="voucher:${Number(p.voucher_id)}"` : `data-drill="ledger:${Number(p.ledger_id)}"`}>
        <td class="p-2 font-bold text-blue-700">${escapeHtml(p.bill_ref)}</td>
        <td class="p-2 text-center text-slate-500">${formatDateDisplay(p.bill_date)}</td>
        <td class="p-2 font-sans font-medium"><span data-drill="ledger:${Number(p.ledger_id)}">${escapeHtml(p.ledger_name)}</span></td>
        <td class="p-2 text-right">${formatCurrency(p.original_amount)}</td>
        <td class="p-2 text-right text-emerald-700">${formatCurrency(p.cleared_amount)}</td>
        <td class="p-2 text-right font-bold text-amber-800">${formatCurrency(p.pending_amount)}</td>
      </tr>
    `).join('');
  } catch (err) {
    console.error('Failed to load Outstandings:', err);
  }
}

// 4I. BANK RECONCILIATION STATEMENT (BRS)
async function loadBankReconciliation() {
  try {
    const bankLedgers = appState.ledgers.filter(l => l.group_name === 'Bank Accounts' || l.group_name === 'Bank OD A/c');
    const targetLedgerId = appState.activeBankLedgerId || (bankLedgers[0] ? bankLedgers[0].id : 2);

    const res = await fetch(`${API_BASE}/reports/bank-reconciliation/${targetLedgerId}`);
    const json = await res.json();
    if (!json.success) return;

    const d = json.data;
    document.getElementById('brs-book-balance').textContent = formatCurrency(d.book_balance);
    document.getElementById('brs-bank-balance').textContent = formatCurrency(d.bank_balance);
    document.getElementById('brs-diff').textContent = formatCurrency(d.difference);
    document.getElementById('brs-book-balance').setAttribute('data-drill', `ledger:${Number(targetLedgerId)}`);

    const tbody = document.getElementById('brs-tbody');
    tbody.innerHTML = d.transactions.map(t => `
      <tr class="hover:bg-slate-50" ${t.voucher_id ? `data-drill="voucher:${Number(t.voucher_id)}"` : ''}>
        <td class="p-2 text-center text-slate-500">${formatDateDisplay(t.date)}</td>
        <td class="p-2 font-sans font-medium text-slate-800">${escapeHtml(t.particulars)}</td>
        <td class="p-2 text-center"><span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${getVoucherBadgeColor(t.voucher_type)}">${escapeHtml(t.voucher_type)}</span></td>
        <td class="p-2 text-slate-600">${escapeHtml(t.instrument_no || '-')}</td>
        <td class="p-2 text-right ${t.debit_amount > 0 ? 'text-blue-700 font-bold' : 'text-slate-300'}">${t.debit_amount > 0 ? formatCurrency(t.debit_amount) : '-'}</td>
        <td class="p-2 text-right ${t.credit_amount > 0 ? 'text-emerald-700 font-bold' : 'text-slate-300'}">${t.credit_amount > 0 ? formatCurrency(t.credit_amount) : '-'}</td>
        <td class="p-2 text-center">
          <input type="date" value="${escapeHtml(t.bank_clearing_date || '')}" id="bank-date-${Number(t.entry_id)}" class="border border-slate-300 rounded p-1 text-[11px] font-mono">
        </td>
        <td class="p-2 text-center">
          <button onclick="clearBankEntry(${Number(t.entry_id)})" class="px-2 py-1 bg-[#1f3a52] hover:bg-[#162a3b] text-white rounded text-[10px] font-bold">
            ${t.status === 'Cleared' ? 'Update' : 'Clear'}
          </button>
        </td>
      </tr>
    `).join('');
  } catch (err) {
    console.error('Failed to load BRS:', err);
    const tbody = document.getElementById('brs-tbody');
    if (tbody) tbody.innerHTML = `<tr><td colspan="8" class="p-3 text-center text-red-700 font-sans">Failed to load Bank Reconciliation: ${escapeHtml(err.message || 'Network error')}</td></tr>`;
  }
}

async function clearBankEntry(entryId) {
  const dateInput = document.getElementById(`bank-date-${entryId}`);
  if (!dateInput || !dateInput.value) {
    alert('Please choose a bank clearing date.');
    return;
  }

  try {
    const res = await fetch(`${API_BASE}/reports/bank-reconciliation/clear`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entry_id: entryId, bank_clearing_date: dateInput.value })
    });
    const json = await res.json();
    if (json.success) {
      loadBankReconciliation();
    }
  } catch (err) {
    alert(`Failed to update clearing date: ${err.message}`);
  }
}

// 4J. CHART OF ACCOUNTS (TREE VIEW)
// Chart of Accounts: groups fold and unfold (sub-groups at any depth); what is open is remembered
const COA_OPEN_KEY = 'rre_coa_open';
function coaOpenSet() { try { return new Set(JSON.parse(localStorage.getItem(COA_OPEN_KEY) || '[]')); } catch (e) { return new Set(); } }
function coaSaveOpen(set) { try { localStorage.setItem(COA_OPEN_KEY, JSON.stringify([...set])); } catch (e) { /* storage unavailable */ } }
function coaToggle(id, force) {
  const body = document.querySelector('[data-coa-body="' + id + '"]'), btn = document.querySelector('[data-coa-toggle="' + id + '"]');
  if (!body) return;
  const open = force === undefined ? body.classList.contains('hidden') : force;
  body.classList.toggle('hidden', !open);
  if (btn) { btn.textContent = open ? '▾' : '▸'; btn.setAttribute('aria-expanded', open ? 'true' : 'false'); }
  const set = coaOpenSet(); if (open) set.add(id); else set.delete(id); coaSaveOpen(set);
}
function coaAll(open) {
  const set = new Set();
  document.querySelectorAll('[data-coa-body]').forEach((b) => { const id = parseInt(b.getAttribute('data-coa-body'), 10); b.classList.toggle('hidden', !open); if (open) set.add(id); });
  document.querySelectorAll('[data-coa-toggle]').forEach((t) => { t.textContent = open ? '▾' : '▸'; t.setAttribute('aria-expanded', open ? 'true' : 'false'); });
  coaSaveOpen(set);
}
async function loadChartOfAccountsTree() {
  try {
    const container = document.getElementById('coa-tree-container');
    const allGroups = appState.groups || [];
    const primaryGroups = allGroups.filter(g => g.is_primary === 1 || !g.parent_id);
    const openSet = coaOpenSet();
    const dot = (nature) => nature === 'Assets' ? 'bg-blue-500' : nature === 'Liabilities' ? 'bg-purple-500' : nature === 'Income' ? 'bg-emerald-500' : 'bg-amber-500';
    const node = (g, depth, seen) => {
      if (seen.has(g.id)) return '';
      seen = new Set(seen).add(g.id);
      const subs = allGroups.filter(sg => sg.parent_id === g.id && sg.id !== g.id);
      const ledgersHere = (appState.ledgers || []).filter(l => l.group_id === g.id);
      const open = openSet.has(g.id);
      const count = subs.length + ledgersHere.length;
      const ledgerRows = ledgersHere.map(l => depth === 0 ? `<div class="text-slate-700 text-xs flex justify-between py-0.5 border-b border-slate-100"><span onclick="RREBooks.openLedger(${l.id})" class="cursor-pointer hover:underline" title="Open this ledger month by month">• ${escapeHtml(l.name)}</span><span class="font-mono text-slate-500">${formatCurrency(l.opening_balance)} ${l.opening_balance_type}<button type="button" onclick="openLedgerForAlter(${l.id})" class="ml-2 text-[10px] text-blue-600 hover:text-blue-800 hover:underline font-sans">Alter</button></span></div>` : `<div class="text-slate-600 text-[11px] flex justify-between py-0.5"><span onclick="RREBooks.openLedger(${l.id})" class="cursor-pointer hover:underline" title="Open this ledger month by month">- ${escapeHtml(l.name)}</span><span class="font-mono">${formatCurrency(l.opening_balance)} ${l.opening_balance_type}<button type="button" onclick="openLedgerForAlter(${l.id})" class="ml-2 text-[10px] text-blue-600 hover:text-blue-800 hover:underline font-sans">Alter</button></span></div>`).join('');
      const head = depth === 0 ? 'font-bold text-slate-900 text-sm' : 'font-bold text-xs text-slate-800';
      return `
        <div class="${depth === 0 ? 'border border-slate-200 rounded-lg p-3 bg-white shadow-sm' : 'bg-slate-50 p-2 rounded border border-slate-200'}">
          <div class="${head} flex items-center justify-between">
            <div class="flex items-center space-x-2 min-w-0">
              <button type="button" data-coa-toggle="${g.id}" aria-expanded="${open}" onclick="coaToggle(${g.id})" class="w-5 shrink-0 text-slate-500 hover:text-slate-900" title="Fold / unfold this group">${open ? '▾' : '▸'}</button>
              ${depth === 0 ? `<span class="w-2.5 h-2.5 rounded-full ${dot(g.nature)}"></span>` : ''}
              <span class="cursor-pointer hover:underline truncate" title="Open the ledgers under this group" onclick="RREBooks.openGroup(${g.id},'summary')">${escapeHtml(g.name)}</span>
              ${depth === 0 ? `<span class="text-[10px] text-slate-400">(${g.nature})</span>` : ''}
              <span class="text-[10px] font-normal text-slate-400">${subs.length ? subs.length + ' sub-group' + (subs.length === 1 ? '' : 's') + ', ' : ''}${ledgersHere.length} ledger${ledgersHere.length === 1 ? '' : 's'}</span>
            </div>
            <button type="button" onclick="openCreateLedgerForGroup(${g.id})" class="text-[11px] text-blue-600 hover:text-blue-800 font-normal hover:underline shrink-0">+ Add Ledger</button>
          </div>
          <div data-coa-body="${g.id}" class="${open ? '' : 'hidden'}">
            <div class="ml-5 mt-1 space-y-0.5">${ledgerRows}${count ? '' : '<div class="text-[11px] text-slate-400">Empty group</div>'}</div>
            <div class="ml-5 mt-2 space-y-2">${subs.map(sg => node(sg, depth + 1, seen)).join('')}</div>
          </div>
        </div>`;
    };
    container.innerHTML = `<div class="flex gap-2 mb-1"><button type="button" onclick="coaAll(true)" class="px-2.5 py-1 rounded border border-slate-300 bg-white text-xs font-bold text-slate-700 hover:bg-slate-100">Expand all</button><button type="button" onclick="coaAll(false)" class="px-2.5 py-1 rounded border border-slate-300 bg-white text-xs font-bold text-slate-700 hover:bg-slate-100">Collapse all</button><button type="button" id="coa-import-ledgers" onclick="openLedgerImport()" class="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold">⬆ Import Ledgers from Excel</button><span class="text-[11px] text-slate-500 self-center">Click ▸ to see the sub-groups and ledgers of a group; it stays open until you fold it.</span></div>` + primaryGroups.map(pg => node(pg, 0, new Set())).join('');
  } catch (err) {
    console.error('Failed to load Chart of Accounts:', err);
  }
}

// Group Parent Selection Auto-Nature Logic
function handleGroupParentChange() {
  const parentSelect = document.getElementById('m-group-parent');
  const natureSelect = document.getElementById('m-group-nature');
  const affectsCheck = document.getElementById('m-group-affects-gp');
  if (!parentSelect || !natureSelect) return;
  const val = parentSelect.value;
  if (!val) return;
  const parentId = parseInt(val, 10);
  const p = (appState.groups || []).find(g => g.id === parentId);
  if (p) {
    natureSelect.value = p.nature;
    if (affectsCheck) affectsCheck.checked = p.affects_gross_profit === 1;
  }
}

let savingGroup = false; // a second click while the first is being saved must not post the group twice
async function handleSaveGroup(e) {
  if (e) e.preventDefault();
  if (savingGroup) return;
  const nameInput = document.getElementById('m-group-name');
  const parentSelect = document.getElementById('m-group-parent');
  const natureSelect = document.getElementById('m-group-nature');
  const affectsCheck = document.getElementById('m-group-affects-gp');

  const name = nameInput ? nameInput.value.trim() : '';
  const parentId = parentSelect && parentSelect.value ? parseInt(parentSelect.value, 10) : null;
  const nature = natureSelect ? natureSelect.value : 'Expenses';
  const affectsGP = affectsCheck ? affectsCheck.checked : false;

  if (!name) {
    alert('Please enter a group name');
    return;
  }

  savingGroup = true;
  try {
    const res = await fetch(`${API_BASE}/masters/groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, parent_id: parentId, nature, affects_gross_profit: affectsGP })
    });
    const json = await res.json();
    if (json.success) {
      alert(`Group '${name}' created successfully!`);
      if (nameInput) nameInput.value = '';
      closeModal('createGroupModal');
      await loadMasters();
      populateLedgerDropdowns();
      const ledgerGroupSelect = document.getElementById('m-ledger-group');
      if (ledgerGroupSelect && json.id) {
        ledgerGroupSelect.value = json.id;
      }
      if (appState.currentView === 'view-chart-accounts') {
        loadChartOfAccountsTree();
      }
    } else {
      alert(`Error: ${json.error}`);
    }
  } catch (err) {
    alert(`Failed to save group: ${err.message}`);
  } finally {
    savingGroup = false;
  }
}

function openCreateLedgerForGroup(groupId) {
  openModal('createLedgerModal');
  const setVal = () => {
    const groupSelect = document.getElementById('m-ledger-group');
    if (groupSelect && groupId) groupSelect.value = groupId;
  };
  const groupSelect = document.getElementById('m-ledger-group');
  if (!groupSelect || groupSelect.options.length === 0 || !appState.groups || !appState.groups.length) {
    loadMasters().then(setVal);
  } else {
    setVal();
  }
}

// ========================================================
// 5. MASTER CREATION MODALS (LEDGER & STOCK)
// ========================================================
function openModal(id) {
  const m = document.getElementById(id);
  if (m) {
    m.classList.remove('hidden');
    refreshIcons(m);
    if (id === 'createGroupModal') setTimeout(() => { const n = document.getElementById('m-group-name'); if (n) n.focus(); }, 50);
  }
  if (id === 'createLedgerModal' && window.RREGstin) window.RREGstin.reset(m);
  if (id === 'createLedgerModal' && window.RRELedgerGST) window.RRELedgerGST.apply(); // no state from an earlier use of the form
  if (id === 'createLedgerModal' && !appState.editingLedger) { const st = document.getElementById('m-ledger-state'); const o = st && [...st.options].find((x) => x.value.split('|')[1] === companyStateCode().padStart(2, '0')); if (o) st.value = o.value; } // a new ledger starts in the company's state
  if (id === 'createLedgerModal' || id === 'createGroupModal') {
    const sel = document.getElementById(id === 'createLedgerModal' ? 'm-ledger-group' : 'm-group-parent');
    if (!appState.groups || !appState.groups.length) {
      loadMasters();
    } else if (sel && sel.options.length <= (id === 'createGroupModal' ? 1 : 0)) {
      populateLedgerDropdowns();
    }
  } else if (id === 'createStockModal') {
    const sel = document.getElementById('m-item-uom');
    appState.stockTarget = null;
    if (!appState.uoms || !appState.uoms.length) {
      loadMasters();
    } else if (sel && sel.options.length === 0) {
      populateStockDropdowns();
    }
    if (window.RREUnits) window.RREUnits.prepareItemForm(); // unit search, custom units, product conversions
  }
}

function closeModal(id) {
  const m = document.getElementById(id);
  if (m) m.classList.add('hidden');
  if (id === 'createStockModal') appState.stockTarget = null; // cancelled: nothing to put on a voucher
  if (id === 'createLedgerModal' && appState.editingLedger) setLedgerFormMode(null); // back to "create" for the next time
  if (id === 'createLedgerModal' && appState.quickAlter) { const q = appState.quickAlter; appState.quickAlter = null; window.RREQuickAlter.closed(q); } // Alt + C from a voucher: back to it
  if (id === 'createLedgerModal' && appState.alterFromList) { appState.alterFromList = false; openAlterLedgers(); } // Esc / Cancel / Save: one screen back, to the (refreshed) Alter > Ledgers list
}

// Carried with the form but not shown: [element id, ledger column]. Other details already on a ledger are left as they are.
const LEDGER_EXTRA_FIELDS = [['m-ledger-address', 'address'], ['m-ledger-phone', 'phone'], ['m-ledger-email', 'email'], ['m-ledger-creditdays', 'credit_period']];
const ledgerExtraValues = () => ({ ...Object.fromEntries(LEDGER_EXTRA_FIELDS.map(([i, k]) => [k, (document.getElementById(i) || {}).value || ''])), ...(window.RRELedgerGST ? window.RRELedgerGST.values() : {}) });

// ---- Gateway > Alter > Ledgers: every ledger of the company, searchable; picking one opens it for ALTERATION (the editable form, saved with PUT)
let alterLedgersSel = 0;
async function openAlterLedgers() {
  openModal('alterLedgersModal');
  const q = document.getElementById('alter-ledgers-search');
  if (q) { q.value = ''; q.oninput = () => { alterLedgersSel = 0; renderAlterLedgers(); }; q.onkeydown = alterLedgersKey; }
  await loadMasters();
  renderAlterLedgers();
  if (q) q.focus();
}
function alterLedgerRows() {
  const q = ((document.getElementById('alter-ledgers-search') || {}).value || '').trim().toLowerCase();
  return (appState.ledgers || []).filter((l) => !q || String(l.name).toLowerCase().includes(q) || String(l.group_name || '').toLowerCase().includes(q));
}
function renderAlterLedgers() {
  const box = document.getElementById('alter-ledgers-list'); if (!box) return;
  const rows = alterLedgerRows();
  alterLedgersSel = Math.min(alterLedgersSel, Math.max(0, rows.length - 1));
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  box.innerHTML = rows.length ? rows.map((l, i) => `<div class="alter-ledger-row flex justify-between items-center px-3 py-1.5 border-b border-slate-100 cursor-pointer ${i === alterLedgersSel ? 'bg-blue-100' : 'hover:bg-blue-50'}" data-id="${l.id}" data-i="${i}" onclick="openLedgerForAlterFromList(${l.id})"><span class="font-semibold text-slate-800">${esc(l.name)}</span><span class="text-[11px] text-slate-500">${esc(l.group_name)}</span></div>`).join('')
    : '<div class="p-4 text-center text-slate-400">No ledger matches your search.</div>';
  const c = document.getElementById('alter-ledgers-count'); if (c) c.textContent = `${rows.length} of ${(appState.ledgers || []).length} ledgers`;
  const cur = box.querySelector('.bg-blue-100'); if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
}
function alterLedgersKey(e) {
  const rows = alterLedgerRows();
  if (e.key === 'ArrowDown') { e.preventDefault(); alterLedgersSel = Math.min(rows.length - 1, alterLedgersSel + 1); renderAlterLedgers(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); alterLedgersSel = Math.max(0, alterLedgersSel - 1); renderAlterLedgers(); }
  else if (e.key === 'Enter') { e.preventDefault(); if (rows[alterLedgersSel]) openLedgerForAlterFromList(rows[alterLedgersSel].id); }
}
async function openLedgerForAlterFromList(id) {
  closeModal('alterLedgersModal');
  await openLedgerForAlter(id);
  appState.alterFromList = !!appState.editingLedger; // only when the form really opened
  if (!appState.editingLedger) openAlterLedgers();
}
window.openAlterLedgers = openAlterLedgers; window.openLedgerForAlterFromList = openLedgerForAlterFromList;

// ---- Ledger Alteration (Chart of Accounts "Alter", Day Book opening-balance entries): the ledger form, filled in, saved with PUT
function setLedgerFormMode(ledger) {
  appState.editingLedger = ledger ? { id: ledger.id } : null;
  const t = document.getElementById('m-ledger-title'), b = document.getElementById('m-ledger-submit');
  if (t) t.textContent = ledger ? `Ledger Alteration — ${ledger.name}` : 'Ledger Creation Master (Alt+C)';
  if (b) b.textContent = ledger ? 'Save Changes' : 'Save Ledger';
  const del = document.getElementById('m-ledger-delete'); if (del) del.classList.toggle('hidden', !ledger);
  const imp = document.getElementById('btn-import-ledgers'); if (imp) imp.classList.toggle('hidden', !!ledger); // importing is for creating ledgers, not altering one
  if (!ledger) LEDGER_EXTRA_FIELDS.concat([['m-ledger-name'], ['m-ledger-opbal'], ['m-ledger-gstin'], ['m-ledger-desc']]).forEach(([i]) => { const el = document.getElementById(i); if (el) el.value = i === 'm-ledger-opbal' ? 0 : ''; });
  if (!ledger && window.RRELedgerGST) window.RRELedgerGST.reset();
}
/** Delete the ledger being altered: the server allows it only for an unused ledger (no transactions, bills, opening balance ...) */
async function deleteEditingLedger() {
  const ed = appState.editingLedger; if (!ed) return;
  const name = (document.getElementById('m-ledger-name') || {}).value || 'this ledger';
  if (!confirm(`Delete the ledger "${name}"?

Only a ledger that was never used can be deleted; one with transactions keeps its history.`)) return;
  try {
    const res = await fetch(`${API_BASE}/masters/ledgers/${ed.id}`, { method: 'DELETE' });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.success === false) { alert(j.error || `The ledger could not be deleted (${res.status}).`); return; }
    closeModal('createLedgerModal'); setLedgerFormMode(null);
    if (typeof loadMasters === 'function') await loadMasters();
    if (appState.currentView === 'view-chart-accounts' && typeof loadChartOfAccountsTree === 'function') loadChartOfAccountsTree();
    if (typeof showToast === 'function') showToast(j.message || 'Ledger deleted'); else alert(j.message || 'Ledger deleted');
  } catch (err) { alert(`The ledger could not be deleted: ${err.message}`); }
}
window.deleteEditingLedger = deleteEditingLedger;

async function openLedgerForAlter(id) {
  try {
    const res = await fetch(`${API_BASE}/masters/ledgers/${id}`); // also remembers the version this alteration is made from (live-sync.js)
    const j = await res.json();
    if (!j.success) { alert(`Cannot open the ledger: ${j.error}`); return; }
    const l = j.data;
    openModal('createLedgerModal');
    if (!appState.groups || !appState.groups.length) await loadMasters();
    populateLedgerDropdowns();
    const set = (i, v) => { const el = document.getElementById(i); if (el) el.value = v == null ? '' : v; };
    set('m-ledger-name', l.name); set('m-ledger-group', String(l.group_id)); set('m-ledger-desc', l.description || '');
    set('m-ledger-opbal', Number(l.opening_balance) || 0); set('m-ledger-optype', l.opening_balance_type || 'Dr'); set('m-ledger-gstin', l.gstin || '');
    LEDGER_EXTRA_FIELDS.forEach(([i, k]) => set(i, l[k]));
    const st = document.getElementById('m-ledger-state');
    if (st && l.state_code) { const o = [...st.options].find((x) => x.value.split('|')[1] === String(l.state_code)); if (o) st.value = o.value; }
    setLedgerFormMode(l);
    if (window.RRELedgerGST) window.RRELedgerGST.fill(l);
  } catch (err) { alert(`Cannot open the ledger: ${err.message}`); }
}
window.openLedgerForAlter = openLedgerForAlter;

let savingLedger = false;
async function handleSaveLedger(e) {
  e.preventDefault();
  const name = document.getElementById('m-ledger-name').value;
  const groupId = parseInt(document.getElementById('m-ledger-group').value, 10);
  const desc = document.getElementById('m-ledger-desc') ? document.getElementById('m-ledger-desc').value : '';
  const opBal = parseFloat(document.getElementById('m-ledger-opbal').value) || 0;
  const opType = document.getElementById('m-ledger-optype').value;
  const gstin = document.getElementById('m-ledger-gstin').value;
  const stateVal = document.getElementById('m-ledger-state').value.split('|');
  const state = stateVal[0];
  const stateCode = stateVal[1];
  const gstMissing = window.RRELedgerGST && window.RRELedgerGST.problem(gstin);
  if (gstMissing) { alert(gstMissing); return; }

  const editing = appState.editingLedger;
  if (editing) {
    if (savingLedger) return; // Ctrl + S twice, or a double click: saved once
    savingLedger = true;
    try {
      const res = await fetch(`${API_BASE}/masters/ledgers/${editing.id}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, group_id: groupId, description: desc, opening_balance: opBal, opening_balance_type: opType, gstin, state, state_code: stateCode, ...ledgerExtraValues() })
      });
      const json = await res.json();
      if (!json.success) { alert(`Not saved: ${json.error}`); return; }
      const quick = appState.quickAlter; // opened with Alt + C: no message box to dismiss on the way back to the voucher
      if (!quick) alert(`✔ ${json.message}`);
      closeModal('createLedgerModal');
      await loadMasters();
      if (quick) window.RREQuickAlter.saved(quick);
      if (appState.currentView === 'view-chart-accounts') loadChartOfAccountsTree();
      if (appState.currentView === 'view-daybook') loadDaybook();
    } catch (err) { alert(`Failed to save ledger: ${err.message}`); }
    finally { savingLedger = false; }
    return;
  }

  try {
    const res = await fetch(`${API_BASE}/masters/ledgers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, group_id: groupId, description: desc, opening_balance: opBal, opening_balance_type: opType, gstin, state, state_code: stateCode, ...ledgerExtraValues() })
    });
    const json = await res.json();
    if (json.success) {
      alert(`Ledger '${name}' created successfully!`);
      closeModal('createLedgerModal');
      loadMasters().then(() => selectNewLedger(json.id));
      const descInput = document.getElementById('m-ledger-desc');
      if (descInput) descInput.value = '';
      await loadMasters();
      populatePartyDropdown();
      if (appState.currentView === 'view-chart-accounts') {
        loadChartOfAccountsTree();
      }
    } else {
      alert(`Error: ${json.error}`);
    }
  } catch (err) {
    alert(`Failed to save ledger: ${err.message}`);
  }
}

let savingStockItem = false;
async function handleSaveStockItem(e) {
  e.preventDefault();
  if (savingStockItem) return; // a double click saves one item
  const target = appState.stockTarget; appState.stockTarget = null; // set only when the window was opened from a voucher line
  const v = (id) => (document.getElementById(id) || {}).value;
  const gst = parseFloat(v('m-item-gst'));
  const body = {
    name: String(v('m-item-name') || '').trim(), sku: String(v('m-item-code') || '').trim(),
    category_id: parseInt(v('m-item-group'), 10), uom_id: parseInt(v('m-item-uom'), 10), hsn_code: String(v('m-item-hsn') || '').trim(),
    gst_rate: Number.isFinite(gst) ? gst : 18, // 0% is a real rate
    standard_price: parseFloat(v('m-item-price')) || 0, standard_cost: parseFloat(v('m-item-cost')) || 0, opening_qty: parseFloat(v('m-item-opqty')) || 0, alt_units: window.RREUnits ? window.RREUnits.itemFormConversions() : [], opening_rate: parseFloat(v('m-item-oprate')) || 0
  };
  savingStockItem = true;
  try {
    // the validated item master (unique name and code, automatic code, audit log): the same one the Inventory screens and quotations use
    const res = await fetch(`${API_BASE}/inv/items`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const json = await res.json();
    if (json.success) {
      alert(`Stock Item '${body.name}' created successfully${json.data && json.data.sku ? ' (code ' + json.data.sku + ')' : ''}!`);
      closeModal('createStockModal');
      const form = document.querySelector('#createStockModal form'); if (form) form.reset();
      await loadMasters();
      if (appState.currentView === 'view-stock-summary') loadStockSummary(); // the new item is in the list now
      if (target && appState.currentView === 'view-voucher') placeNewStockItem((appState.stockItems || []).find((i) => json.data && i.id === json.data.id) || (json.data && { ...json.data, standard_price: body.standard_price, standard_cost: body.standard_cost }), target);
    } else {
      alert(`Error: ${json.error}`);
    }
  } catch (err) {
    alert(`Failed to save stock item: ${err.message}`);
  } finally { savingStockItem = false; }
}

// ========================================================
// 5.5 TALLY CANONICAL MODALS, GO TO (ALT+G) & SUBMENUS
// ========================================================
const GOTO_REGISTRY = [
  // Financial & Accounting Reports
  { title: 'Balance Sheet', category: 'Reports', action: () => openReport('balance-sheet'), hotkey: 'B' },
  { title: 'Profit & Loss A/c', category: 'Reports', action: () => openReport('profit-loss'), hotkey: 'P' },
  { title: 'Trial Balance', category: 'Reports', action: () => openReport('trial-balance'), hotkey: 'T' },
  { title: 'Day Book', category: 'Reports', action: () => openReport('daybook'), hotkey: 'K' },
  { title: 'Stock Summary', category: 'RRE Inventory', action: () => openReport('stock-summary'), hotkey: 'S' },
  { title: 'Ratio Analysis', category: 'Reports', action: () => openReport('ratio-analysis'), hotkey: 'R' },
  { title: 'GST Portal (GSTR-1 & 3B)', category: 'Statutory', action: () => openReport('gst'), hotkey: 'G' },
  { title: 'Bills Outstandings (Ageing)', category: 'Reports', action: () => openReport('outstandings'), hotkey: 'O' },
  { title: 'Bank Reconciliation (BRS)', category: 'Banking', action: () => openReport('bank-recon'), hotkey: 'N' },
  { title: 'Chart of Accounts', category: 'Masters', action: () => openReport('chart-accounts'), hotkey: 'H' },
  { title: 'Live Business Dashboard', category: 'Overview', action: () => toggleDashboard(), hotkey: 'Alt+D' },

  // Transactions (Vouchers)
  { title: 'Create Sales Voucher (Tax Invoice)', category: 'Vouchers', action: () => openVoucherScreen('Sales'), hotkey: 'F8' },
  { title: 'Create Purchase Voucher', category: 'Vouchers', action: () => openVoucherScreen('Purchase'), hotkey: 'F9' },
  { title: 'Create Payment Voucher', category: 'Vouchers', action: () => openVoucherScreen('Payment'), hotkey: 'F5' },
  { title: 'Create Receipt Voucher', category: 'Vouchers', action: () => openVoucherScreen('Receipt'), hotkey: 'F6' },
  { title: 'Create Contra Voucher', category: 'Vouchers', action: () => openVoucherScreen('Contra'), hotkey: 'F4' },
  { title: 'Create Journal Voucher', category: 'Vouchers', action: () => openVoucherScreen('Journal'), hotkey: 'F7' },
  { title: 'Create Debit Note (Purchase Return)', category: 'Vouchers', action: () => openVoucherScreen('Debit Note'), hotkey: 'Alt+F5' },
  { title: 'Create Credit Note (Sales Return)', category: 'Vouchers', action: () => openVoucherScreen('Credit Note'), hotkey: 'Alt+F6' },

  // Masters
  { title: 'Create Account Group', category: 'Masters', action: () => openModal('createGroupModal'), hotkey: 'Alt+G' },
  { title: 'Create Ledger Account', category: 'Masters', action: () => openModal('createLedgerModal'), hotkey: 'Alt+C' },
  { title: 'Create Stock Item', category: 'Masters', action: () => openModal('createStockModal'), hotkey: 'Alt+I' },
  { title: 'Master Creation Hub', category: 'Masters', action: () => openMasterCreateModal(), hotkey: 'C' },
  { title: 'Master Alteration Hub', category: 'Masters', action: () => openMasterAlterModal(), hotkey: 'A' },

  // Utilities & Settings
  { title: 'Change Current Date', category: 'Utilities', action: () => openChangeDateModal(), hotkey: 'F2' },
  { title: 'Company Features (F11)', category: 'Configure', action: () => openF11FeaturesModal(), hotkey: 'F11' },
  { title: 'System Configuration (F12)', category: 'Configure', action: () => openF12ConfigModal(), hotkey: 'F12' },
  { title: 'Banking Utilities', category: 'Banking', action: () => openBankingUtilitiesModal(), hotkey: 'N' },
  ...(window.__RRE_AUTH_ENABLED === true ? [{ title: 'Users & Passwords (Security)', category: 'Security', action: () => openUserManagement(), hotkey: 'Alt+K' }] : []),
  { title: 'Display Color Themes', category: 'Display', action: () => openThemeSelectorModal(), hotkey: 'Alt+T' },
  { title: 'Calculator', category: 'Utilities', action: () => toggleCalculator(), hotkey: 'Ctrl+N' }
];

let goToSelectedIndex = 0;
let filteredGoToList = [];

function openGoToModal() {
  openModal('goToModal');
  const input = document.getElementById('goto-search-input');
  if (input) {
    input.value = '';
    setTimeout(() => input.focus(), 60);
  }
  handleGoToSearch();
}

function handleGoToSearch() {
  const query = (document.getElementById('goto-search-input')?.value || '').trim().toLowerCase();
  if (!query) {
    filteredGoToList = [...GOTO_REGISTRY];
  } else {
    filteredGoToList = GOTO_REGISTRY.filter(item =>
      item.title.toLowerCase().includes(query) ||
      item.category.toLowerCase().includes(query) ||
      (item.hotkey && item.hotkey.toLowerCase().includes(query))
    );
  }
  goToSelectedIndex = 0;
  renderGoToResults();
}

function renderGoToResults() {
  const listEl = document.getElementById('goto-results-list');
  const countEl = document.getElementById('goto-results-count');
  if (!listEl) return;

  if (countEl) countEl.textContent = `${filteredGoToList.length} item${filteredGoToList.length === 1 ? '' : 's'}`;

  if (filteredGoToList.length === 0) {
    listEl.innerHTML = `
      <div class="p-6 text-center text-slate-400">
        <i data-lucide="search-x" class="w-8 h-8 mx-auto mb-2 opacity-50"></i>
        <div class="font-bold">No matching reports or vouchers found</div>
        <div class="text-[11px] mt-1">Try searching "Balance Sheet", "Sales", "GST", or "Ledger"</div>
      </div>
    `;
    if (window.lucide) window.lucide.createIcons();
    return;
  }

  listEl.innerHTML = filteredGoToList.map((item, idx) => `
    <div onclick="handleGoToSelect(${idx})"
         class="goto-item ${idx === goToSelectedIndex ? 'active' : ''}">
      <div class="flex items-center space-x-2">
        <span class="w-2 h-2 rounded-full ${idx === goToSelectedIndex ? 'bg-amber-300' : 'bg-slate-300'}"></span>
        <span class="font-bold">${item.title}</span>
        <span class="goto-category text-[10px] px-1.5 py-0.2 rounded font-mono bg-slate-100 text-slate-600 border border-slate-200">${item.category}</span>
      </div>
      <span class="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-100/80 text-slate-700 font-bold border border-slate-300/80">${item.hotkey || 'Enter'}</span>
    </div>
  `).join('');
}

function handleGoToKey(e) {
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (filteredGoToList.length > 0) {
      goToSelectedIndex = (goToSelectedIndex + 1) % filteredGoToList.length;
      renderGoToResults();
      scrollActiveGoToIntoView();
    }
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (filteredGoToList.length > 0) {
      goToSelectedIndex = (goToSelectedIndex - 1 + filteredGoToList.length) % filteredGoToList.length;
      renderGoToResults();
      scrollActiveGoToIntoView();
    }
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (filteredGoToList[goToSelectedIndex]) {
      handleGoToSelect(goToSelectedIndex);
    }
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeModal('goToModal');
  }
}

function scrollActiveGoToIntoView() {
  const activeEl = document.querySelector('.goto-item.active');
  if (activeEl) {
    activeEl.scrollIntoView({ block: 'nearest' });
  }
}

function handleGoToSelect(index) {
  const item = filteredGoToList[index];
  closeModal('goToModal');
  if (item && typeof item.action === 'function') {
    item.action();
  }
}

function openMasterCreateModal() { openModal('masterCreateModal'); }
function openMasterAlterModal() { openModal('masterAlterModal'); }
function openBankingUtilitiesModal() { openModal('bankingUtilitiesModal'); }
function openOtherVouchersModal() { openModal('otherVouchersModal'); }
function openStockJournalModal() {
  if (window.RREInventory && typeof window.RREInventory.open === 'function') {
    window.RREInventory.open('/transfers');
    return;
  }
  openVoucherScreen('Journal');
}
function openDataMenuModal() {
  openModal('dataMenuModal');
  loadBackupDisasterRecoveryData();
}
function openExchangeMenuModal() { openModal('exchangeMenuModal'); }
function openHelpModal() {
  openModal('helpMenuModal');
  setTimeout(() => checkForUpdates(), 200);
}

async function loadBackupDisasterRecoveryData() {
  const tbody = document.getElementById('backup-list-tbody');
  const integrityEl = document.getElementById('health-db-integrity');
  const sizeEl = document.getElementById('health-db-size');
  const uptimeEl = document.getElementById('health-uptime');
  const badgeText = document.getElementById('health-status-text');

  try {
    // 1. Fetch Health Metrics
    const healthRes = await fetch(`${API_BASE}/health`).then(r => r.json()).catch(() => null);
    if (healthRes && healthRes.status === 'healthy') {
      if (badgeText) badgeText.textContent = 'Healthy';
      if (integrityEl) integrityEl.textContent = 'Verified (OK)';
      if (sizeEl) sizeEl.textContent = `${healthRes.database?.size_mb || '0.10'} MB`;
      if (uptimeEl) uptimeEl.textContent = healthRes.uptime?.human || 'Active';
    }

    // 2. Fetch Backups
    const backupRes = await fetch(`${API_BASE}/backup/list`).then(r => r.json()).catch(() => ({ data: [] }));
    const backups = backupRes.data || [];

    if (!tbody) return;

    if (backups.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="4" class="p-3 text-center text-slate-400 font-sans">
            No snapshots recorded yet. Click "Capture Snapshot" above to create an automated point-in-time backup.
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = backups.map(b => {
      const dateStr = new Date(b.created_at).toLocaleString();
      const safeName = encodeURIComponent(b.filename);
      const noteStr = b.notes ? `<div class="text-[9px] text-slate-500 font-sans">${escapeHtml(b.notes)}</div>` : '';
      return `
        <tr class="hover:bg-slate-50 transition">
          <td class="p-2">
            <span class="font-bold text-slate-900">${escapeHtml(b.filename)}</span>
            ${noteStr}
          </td>
          <td class="p-2 text-slate-600 font-sans">${escapeHtml(dateStr)}</td>
          <td class="p-2 font-mono text-slate-700">${escapeHtml(b.size_formatted)}</td>
          <td class="p-2 text-right space-x-1 font-sans">
            <button type="button" onclick="triggerRestoreBackup(decodeURIComponent('${safeName}'))" class="px-2 py-0.5 bg-amber-600 hover:bg-amber-700 text-white rounded text-[10px] font-bold shadow-sm" title="Restore database from this point-in-time snapshot">
              Restore Drill
            </button>
            <a href="${API_BASE}/backup/download/${safeName}" download class="px-2 py-0.5 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded text-[10px] font-bold">
              Download
            </a>
          </td>
        </tr>
      `;
    }).join('');
    if (window.lucide) window.lucide.createIcons();
  } catch (err) {
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="4" class="p-3 text-center text-rose-500 font-sans">Error loading backup records: ${escapeHtml(err.message)}</td></tr>`;
    }
  }
}

async function triggerCreateBackup() {
  const noteInput = document.getElementById('backup-note-input');
  const btn = document.getElementById('btn-create-backup');
  const notes = noteInput ? noteInput.value.trim() : '';

  if (btn) btn.disabled = true;

  try {
    const res = await fetch(`${API_BASE}/backup/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notes })
    });
    const data = await res.json();
    if (data.success) {
      if (noteInput) noteInput.value = '';
      loadBackupDisasterRecoveryData();
      alert(`Point-in-Time Snapshot created successfully:\n${data.data.filename}\nSize: ${data.data.size_formatted}\nSHA-256 Checksum verified.`);
    } else {
      alert(`Could not create backup: ${data.error}`);
    }
  } catch (err) {
    alert(`Snapshot creation failed: ${err.message}`);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function triggerRestoreBackup(filename) {
  const confirmMsg = `WARNING: Are you sure you want to restore the company database from "${filename}"?\n\nA safety rollback snapshot will be created automatically before restoring so zero data can ever be lost.\n\nProceed with restore drill?`;
  if (!confirm(confirmMsg)) return;

  try {
    const res = await fetch(`${API_BASE}/backup/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename })
    });
    const data = await res.json();
    if (data.success) {
      alert(`Restore successful!\n${data.message}\nRollback snapshot saved as: ${data.rollback_snapshot}`);
      closeModal('dataMenuModal');
      if (typeof loadMasters === 'function') await loadMasters();
      if (typeof loadGatewayInfo === 'function') await loadGatewayInfo();
      if (typeof loadDashboard === 'function') await loadDashboard();
      if (typeof openReport === 'function' && appState.currentView && appState.currentView.startsWith('view-') && appState.currentView !== 'view-gateway' && appState.currentView !== 'view-dashboard') {
        const rep = appState.currentView.replace(/^view-/, '');
        openReport(rep);
      }
      window.dispatchEvent(new CustomEvent('rre:data-changed', { detail: { source: 'backup-restore' } }));
    } else {
      alert(`Restore failed: ${data.error}`);
    }
  } catch (err) {
    alert(`Restore drill failed: ${err.message}`);
  }
}

async function checkForUpdates() {
  const spinner = document.getElementById('update-spinner');
  const btnCheck = document.getElementById('btn-check-update');
  const btnDoUpdate = document.getElementById('btn-do-update');
  const badge = document.getElementById('update-online-badge');
  const statusMsg = document.getElementById('update-status-msg');
  const statusText = document.getElementById('update-status-text');
  const remoteStatus = document.getElementById('update-remote-status');
  const remoteCommit = document.getElementById('update-remote-commit');
  const currentCommit = document.getElementById('update-current-commit');

  if (spinner) spinner.classList.remove('hidden');
  if (btnCheck) btnCheck.disabled = true;

  try {
    const res = await fetch(`${API_BASE}/system/update-status`);
    const data = await res.json();

    if (currentCommit) currentCommit.textContent = `Commit: ${data.current_commit || '03810f9'}`;

    if (!data.is_online) {
      if (badge) {
        badge.className = 'flex items-center space-x-1 px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300';
        badge.innerHTML = '<span class="w-2 h-2 rounded-full bg-amber-500 inline-block"></span><span>Offline Mode</span>';
      }
      if (remoteStatus) remoteStatus.textContent = 'Offline (No Connection)';
      if (remoteCommit) remoteCommit.textContent = 'Local SQLite Active';
      if (statusMsg) statusMsg.className = 'p-2.5 bg-amber-50 border border-amber-200 rounded text-[11px] text-amber-900 flex items-center space-x-2';
      if (statusText) statusText.textContent = 'PC is in 100% offline mode. Connect your PC to the internet to check for updates directly.';
      if (btnDoUpdate) btnDoUpdate.classList.add('hidden');
      return;
    }

    // Online
    if (badge) {
      badge.className = 'flex items-center space-x-1 px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300';
      badge.innerHTML = '<span class="w-2 h-2 rounded-full bg-emerald-500 inline-block animate-pulse"></span><span>Online Connected</span>';
    }

    if (remoteStatus) remoteStatus.textContent = `Latest: ${data.remote_commit}`;
    if (remoteCommit) remoteCommit.textContent = data.remote_message ? `"${data.remote_message.slice(0, 32)}..."` : '-';

    if (data.update_available) {
      if (statusMsg) statusMsg.className = 'p-2.5 bg-emerald-50 border border-emerald-300 rounded text-[11px] text-emerald-950 flex items-center space-x-2';
      if (statusText) statusText.innerHTML = `<strong>Update Available!</strong> Release <code>${data.remote_commit}</code> is available. Click below to install directly on your PC.`;
      if (btnDoUpdate) btnDoUpdate.classList.remove('hidden');
    } else {
      if (statusMsg) statusMsg.className = 'p-2.5 bg-blue-50 border border-blue-200 rounded text-[11px] text-blue-900 flex items-center space-x-2';
      if (statusText) statusText.textContent = 'Your RRE Entries installation is completely up to date!';
      if (btnDoUpdate) btnDoUpdate.classList.add('hidden');
    }
  } catch (err) {
    if (badge) {
      badge.className = 'flex items-center space-x-1 px-2 py-0.5 rounded text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-300';
      badge.innerHTML = '<span class="w-2 h-2 rounded-full bg-rose-500 inline-block"></span><span>Check Failed</span>';
    }
    if (statusText) statusText.textContent = `Unable to verify update status: ${err.message}`;
  } finally {
    if (spinner) spinner.classList.add('hidden');
    if (btnCheck) btnCheck.disabled = false;
    if (window.lucide) window.lucide.createIcons();
  }
}

async function performDirectUpdate() {
  const btnDoUpdate = document.getElementById('btn-do-update');
  const statusText = document.getElementById('update-status-text');

  if (!confirm('Download and install the latest RRE Entries update directly on this PC? All your company accounting data in company.db will remain 100% intact.')) {
    return;
  }

  if (btnDoUpdate) {
    btnDoUpdate.disabled = true;
    btnDoUpdate.innerHTML = '<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i><span>Updating PC Application...</span>';
    if (window.lucide) window.lucide.createIcons();
  }
  if (statusText) statusText.textContent = 'Pulling latest release from GitHub and applying updates to your PC installation...';

  try {
    const res = await fetch(`${API_BASE}/system/perform-update`, { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      if (data.requires_download) {
        alert(data.message);
        if (data.download_url) {
          window.open(data.download_url, '_blank');
        }
      } else {
        alert(data.message || 'RRE Entries update launched successfully! The application will refresh.');
        setTimeout(() => location.reload(), 2500);
      }
    } else {
      alert(`Update notification: ${data.error || 'Please run the RRE Entries Setup installer to update.'}`);
    }
  } catch (err) {
    alert(`Update request error: ${err.message}`);
  } finally {
    if (btnDoUpdate) {
      btnDoUpdate.disabled = false;
      btnDoUpdate.innerHTML = '<i data-lucide="download-cloud" class="w-3.5 h-3.5"></i><span>Direct Update &amp; Install on PC</span>';
      if (window.lucide) window.lucide.createIcons();
    }
  }
}
function openF11FeaturesModal() { openModal('f11FeaturesModal'); }
function openF12ConfigModal() { openModal('f12ConfigModal'); }

function openChangeDateModal() {
  openModal('changeDateModal');
  const dInput = document.getElementById('input-change-date');
  if (dInput) {
    dInput.value = workingDate();
    setTimeout(() => dInput.focus(), 50);
  }
}

/**
 * The reporting period (F2): Profit & Loss for it, Balance Sheet and Trial Balance as on its last day. Remembered on this device;
 * the company's financial year until someone chooses another.
 */
/**
 * The working ("current") date: today on this computer, so it moves on by itself every day. A date chosen with F2 is used for the
 * rest of that day only (new vouchers start on it); the next day it is today again.
 */
function localToday() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
function workingDate() {
  try {
    const w = JSON.parse(localStorage.getItem('rre_working_date') || 'null');
    if (w && w.chosen_on === localToday() && /^\d{4}-\d{2}-\d{2}$/.test(w.date || '')) return w.date;
  } catch (e) { /* storage unavailable: today */ }
  return localToday();
}
function showWorkingDate() {
  const t = `${formatDateDisplay(workingDate())} (F2)`;
  ['top-current-date', 'gateway-date'].forEach((id) => { const el = document.getElementById(id); if (el) el.textContent = t; });
}
// a screen left open overnight: show the new day (and forget yesterday's F2 date) without a reload
let __shownDay = null;
setInterval(() => { const t = localToday(); if (__shownDay && __shownDay !== t) showWorkingDate(); __shownDay = t; }, 60 * 1000);
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { __shownDay = localToday(); showWorkingDate(); }); else { __shownDay = localToday(); showWorkingDate(); }

function reportPeriodKey() {
  const cid = appState.company?.id || appState.company?.company_number || 'default';
  return `rre_report_period_${cid}`;
}
function reportPeriod() {
  let p = null;
  try { p = JSON.parse(localStorage.getItem(reportPeriodKey()) || localStorage.getItem('rre_report_period') || 'null'); } catch (e) { /* storage unavailable */ }
  const ok = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
  if (p && ok(p.from) && ok(p.to) && p.from <= p.to) return p;
  const fy = (appState.company && ok(appState.company.financial_year_from)) ? appState.company.financial_year_from : '2026-04-01';
  const to = new Date(fy + 'T00:00:00Z'); to.setUTCFullYear(to.getUTCFullYear() + 1); to.setUTCDate(to.getUTCDate() - 1);
  return { from: fy, to: to.toISOString().slice(0, 10) };
}
function showReportPeriod() {
  const p = reportPeriod();
  const txt = `${formatDateDisplay(p.from)} to ${formatDateDisplay(p.to)}`;
  const el = document.getElementById('top-period'); if (el) el.textContent = txt;
  const gwEl = document.getElementById('gw-company-period'); if (gwEl) gwEl.textContent = txt;
  const a = document.getElementById('input-period-from'), b = document.getElementById('input-period-to');
  if (a) a.value = p.from; if (b) b.value = p.to;
}
function setReportSubtitle(viewId, text) { const el = document.querySelector(`#${viewId} > div:first-child p`); if (el) el.textContent = text; }

async function handleChangeDate(e) {
  e.preventDefault();
  const newDate = document.getElementById('input-change-date')?.value;
  if (!newDate) return;
  const pFrom = document.getElementById('input-period-from')?.value, pTo = document.getElementById('input-period-to')?.value;
  if (pFrom && pTo) {
    if (pFrom > pTo) { alert('The period must start before it ends.'); return; }
    try { localStorage.setItem(reportPeriodKey(), JSON.stringify({ from: pFrom, to: pTo })); } catch (err) { /* this device keeps the default */ }
    showReportPeriod();
    const reload = {
      'view-profit-loss': 'loadProfitLoss',
      'view-balance-sheet': 'loadBalanceSheet',
      'view-trial-balance': 'loadTrialBalance',
      'view-ratio-analysis': 'loadRatioAnalysis',
      'view-outstandings': 'loadOutstandings',
      'view-daybook': 'loadDaybook',
      'view-gst': 'loadGSTReport',
      'view-dashboard': 'loadDashboard'
    }[appState.currentView];
    if (reload && typeof window[reload] === 'function') window[reload]();
  }

  const formattedDate = formatDateDisplay(newDate);
  try {
    if (newDate === localToday()) localStorage.removeItem('rre_working_date');
    else localStorage.setItem('rre_working_date', JSON.stringify({ date: newDate, chosen_on: localToday() }));
  } catch (err) { /* storage unavailable: shown for now only */ }
  showWorkingDate();

  closeModal('changeDateModal');
  alert(`Current voucher date changed to ${formattedDate}. Reports are for ${formatDateDisplay(reportPeriod().from)} to ${formatDateDisplay(reportPeriod().to)}.`);
}

// Close the top window only (one level). Esc itself goes through ext/nav.js.
function closeAnyOpenModal() {
  if (window.RRENav) return window.RRENav.closeTop();
  const copilotDrawer = document.getElementById('ai-copilot-drawer');
  if (copilotDrawer && !copilotDrawer.classList.contains('hidden')) {
    copilotDrawer.classList.add('hidden');
    return true;
  }
  const openModals = Array.from(document.querySelectorAll('.modal-backdrop:not(.hidden)'));
  if (openModals.length > 0) {
    openModals.forEach(m => m.classList.add('hidden'));
    return true;
  }
  return false;
}

// ========================================================
// RRE AI COPILOT & FINANCIAL INTELLIGENCE ARCHITECTURE
// ========================================================

let aiState = {
  isCopilotOpen: false,
  isWorkspaceActive: false,
  insightsCache: null
};

// 1. Toggle AI Copilot Drawer
function toggleAiCopilot(forceOpen = null) {
  const drawer = document.getElementById('ai-copilot-drawer');
  if (!drawer) return;

  if (forceOpen === true) {
    aiState.isCopilotOpen = true;
  } else if (forceOpen === false) {
    aiState.isCopilotOpen = false;
  } else {
    aiState.isCopilotOpen = !aiState.isCopilotOpen;
  }

  if (aiState.isCopilotOpen) {
    drawer.classList.remove('hidden');
    setTimeout(() => {
      const input = document.getElementById('copilot-user-input');
      if (input) input.focus();
    }, 100);
  } else {
    drawer.classList.add('hidden');
  }
  if (window.lucide) window.lucide.createIcons();
}

function clearAiChat() {
  const container = document.getElementById('ai-chat-messages');
  if (!container) return;
  container.innerHTML = `
    <div class="aic-welcome">
      <div class="aic-avatar lg"><i data-lucide="sparkles"></i></div>
      <h3>New conversation</h3>
      <p>Ask any financial question, or describe a transaction to draft a voucher.</p>
    </div>`;
  if (window.lucide) window.lucide.createIcons();
}

function sendCopilotQuick(prompt) {
  const input = document.getElementById('copilot-user-input');
  if (input) {
    input.value = prompt;
    handleCopilotSubmit(new Event('submit'));
  }
}

// AI Voice Synthesis & Natural Audio Output
let aiVoiceEnabled = false;

function toggleAiVoice() {
  aiVoiceEnabled = !aiVoiceEnabled;
  updateAiVoiceUi();
  if (aiVoiceEnabled) {
    speakAiText("AI voice output enabled. Answers will be spoken aloud.");
  } else {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  }
}

function updateAiVoiceUi() {
  ['btn-toggle-ai-voice-ws', 'btn-toggle-ai-voice-copilot'].forEach((id) => {
    const b = document.getElementById(id);
    if (!b) return;
    b.setAttribute('aria-pressed', aiVoiceEnabled ? 'true' : 'false');
    b.title = aiVoiceEnabled ? 'Reading answers aloud — click to stop' : 'Read answers aloud';
    b.innerHTML = `<i data-lucide="${aiVoiceEnabled ? 'volume-2' : 'volume-x'}"></i>`;
  });
  if (window.lucide) window.lucide.createIcons();
}

function speakAiText(text) {
  if (!('speechSynthesis' in window) || !text) return;
  window.speechSynthesis.cancel();
  const clean = text
    .replace(/[*#_`]/g, '')
    .replace(/[•-]\s+/g, ', ')
    .replace(/₹/g, 'Rupees ')
    .replace(/\n+/g, '. ')
    .replace(/✅|⚠️|📊|🛒|💸|📦|🏛️|⚖️|📒|🏢|💰|👥|🛡️|✨|✓/g, '');
  const utterance = new SpeechSynthesisUtterance(clean);
  utterance.rate = 1.0;
  utterance.pitch = 1.0;
  window.speechSynthesis.speak(utterance);
}

function isFinancialQuestion(query) {
  if (!query || typeof query !== 'string') return false;
  const q = query.trim().toLowerCase();
  if (q.endsWith('?')) return true;
  if (/^(what|how|who|show|list|view|check|tell|get|find|can|explain|is there|do we|audit|query|summary|details)\b/i.test(q)) {
    return true;
  }
  if (/(?:net\s+)?profit|margin|earnings|gross\s+profit|cogs|purchases|expenses|stock|inventory|valuation|debtors|creditors|receivables|payables|working\s+capital|current\s+ratio|quick\s+ratio|solvency|gst|tax|cgst|sgst|company|gstin|pan|daybook|recent\s+vouchers|health\s+score|anomal/i.test(q)) {
    if (!/^(sold|bought|paid|received|deposited|withdrew|transfer|purchased)\s+\d+/i.test(q)) {
      return true;
    }
  }
  return false;
}

function getActionReportButton(action) {
  const go = {
    'view-profit-loss': ["openReport('profit-loss')", 'pie-chart', 'Open Profit & Loss'],
    'view-balance-sheet': ["openReport('balance-sheet')", 'scale', 'Open Balance Sheet'],
    'view-stock': ["openReport('stock-summary')", 'boxes', 'Open Stock Summary'],
    'view-stock-summary': ["openReport('stock-summary')", 'boxes', 'Open Stock Summary'],
    'view-daybook': ["openReport('daybook')", 'book-open', 'Open Day Book'],
    'view-ledger': ["openReport('chart-accounts')", 'list', 'Chart of Accounts'],
    'view-chart-accounts': ["openReport('chart-accounts')", 'list', 'Chart of Accounts'],
    'view-sales': ["openVoucherScreen('Sales')", 'plus-circle', 'New sales voucher'],
    'view-purchases': ["openVoucherScreen('Purchase')", 'plus-circle', 'New purchase voucher']
  }[action];
  return go ? `<button type="button" onclick="${go[0]}" class="aic-linkbtn"><i data-lucide="${go[1]}"></i><span>${go[2]}</span></button>` : '';
}

/** the shared answer bubble content: the answer, then "read aloud" and the matching report */
function aiAnswerHtml(answer, action = '') {
  const encodedAnswer = encodeURIComponent(answer);
  return `<div>${formatCopilotAnswer(escapeHtml(answer))}</div>
    <div class="aic-bubble-actions">
      <button type="button" onclick="speakAiText(decodeURIComponent('${encodedAnswer}'))" class="aic-linkbtn"><i data-lucide="volume-2"></i><span>Read aloud</span></button>
      ${getActionReportButton(action)}
    </div>`;
}
const AI_TYPING = (label) => `<div class="aic-typing" aria-label="${label}"><span></span><span></span><span></span><em>${label}</em></div>`;

async function handleCopilotSubmit(e) {
  if (e) e.preventDefault();
  const input = document.getElementById('copilot-user-input');
  const query = (input?.value || '').trim();
  if (!query) return;
  const send = document.getElementById('btn-copilot-send');
  if (send && send.disabled) return; // one question at a time
  if (send) send.disabled = true;

  input.value = '';
  appendChatMessage('user', query);
  const bubble = appendChatMessage('assistant', AI_TYPING('Thinking…'));

  try {
    if (!isFinancialQuestion(query)) {
      await aiDraftInto(bubble, query);
    } else {
      const res = await fetchApi('/ai/query', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query }) });
      const data = await res.json();
      const answer = data.data?.answer || 'Query processed.';
      if (bubble) bubble.innerHTML = aiAnswerHtml(answer, data.data?.action || '');
      if (aiVoiceEnabled) speakAiText(answer);
    }
  } catch (err) {
    if (bubble) { bubble.classList.add('bad'); bubble.textContent = `Sorry, that did not work: ${err.message}`; }
  } finally {
    if (send) send.disabled = false;
    if (input) input.focus();
  }

  const container = document.getElementById('ai-chat-messages');
  if (container) container.scrollTop = container.scrollHeight;
  if (window.lucide) window.lucide.createIcons();
}

/** adds one message to the Copilot conversation and returns its bubble (so a "thinking" bubble can be filled in later) */
function appendChatMessage(sender, htmlContent) {
  const container = document.getElementById('ai-chat-messages');
  if (!container) return null;
  const msg = document.createElement('div');
  msg.className = sender === 'user' ? 'aic-msg me' : 'aic-msg';
  msg.innerHTML = sender === 'user'
    ? `<div class="aic-bubble">${escapeHtml(htmlContent)}</div>`
    : `<div class="aic-avatar sm"><i data-lucide="bot"></i></div><div class="aic-bubble">${htmlContent}</div>`;
  container.appendChild(msg);
  container.scrollTop = container.scrollHeight;
  if (window.lucide) window.lucide.createIcons();
  return msg.querySelector('.aic-bubble');
}

function formatCopilotAnswer(text) {
  return text
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .replace(/• (.*?)(?=\n|$)/g, '<li>$1</li>')
    .replace(/(<li>[\s\S]*?<\/li>)(?!\s*<li>)/g, '<ul>$1</ul>')
    .replace(/\n\n/g, '<br><br>')
    .replace(/\n/g, '<br>')
    .replace(/<\/li><br>/g, '</li>');
}

/** a voucher drafted from plain words: every line, balanced or not, and a Save button (nothing is saved until it is pressed) */
function aiVoucherCard(v, { saveId = '', big = false } = {}) {
  const jsonStr = encodeURIComponent(JSON.stringify(v));
  const rows = (v.entries || []).map((e) => `<tr><td>${escapeHtml(e.ledger_name)}</td><td class="num">${e.debit_amount > 0 ? formatCurrency(e.debit_amount) : ''}</td><td class="num">${e.credit_amount > 0 ? formatCurrency(e.credit_amount) : ''}</td></tr>`).join('');
  const notes = [...(v.warnings || [])].map((w) => `<div class="aic-badge warn" style="display:flex;margin-top:6px;white-space:normal">${escapeHtml(w)}</div>`).join('');
  return `
    <div class="aic-row">
      <span class="aic-badge info"><i data-lucide="sparkles"></i>${escapeHtml(v.voucher_type)} voucher${v.voucher_no ? ' · ' + escapeHtml(v.voucher_no) : ''}${v.date ? ' · ' + escapeHtml(v.date) : ''}</span>
      <span class="aic-badge ${v.is_balanced ? 'ok' : 'bad'}">${v.is_balanced ? '✓ Balanced' : '⚠ Not balanced'}</span>
    </div>
    ${v.party ? `<div style="margin-top:6px;font-size:13px">Party <b>${escapeHtml(v.party)}</b>${v.new_ledger ? ' <span class="aic-badge info">new</span>' : ''}</div>` : ''}
    <div class="aic-card">
      <table class="aic-table">
        <thead><tr><th>Ledger</th><th class="num">Debit</th><th class="num">Credit</th></tr></thead>
        <tbody>${rows}</tbody>
        <tfoot><tr><td>Total</td><td class="num">${formatCurrency(v.total_amount)}</td><td class="num">${formatCurrency(v.total_amount)}</td></tr></tfoot>
      </table>
    </div>
    ${notes}
    ${v.duplicate_of ? `<div class="aic-badge bad" style="display:flex;margin-top:6px;white-space:normal">Looks like ${escapeHtml(v.duplicate_of)}, already in the books. Saving will ask you to confirm it is a separate transaction.</div>` : ''}
    <div class="aic-row" style="margin-top:8px">
      <span class="aic-muted" style="font-size:12px">Check the lines, then save.</span>
      <button type="button" ${saveId ? `id="${saveId}"` : ''} onclick="saveAiDraftFromChat('${jsonStr}', this)" class="aic-btn aic-btn-success" ${v.is_balanced ? '' : 'disabled'}><i data-lucide="check"></i><span>Save to books${big ? ' (Enter)' : ''}</span></button>
    </div>`;
}

/**
 * Draft a voucher from plain words into a chat bubble. A missing or unclear detail comes back as a question; its choices are
 * buttons, and a choice drafts again with that answer (answers add up, so a second question can follow). Nothing is guessed.
 */
async function aiDraftInto(bubble, prompt, overrides = {}, opts = {}) {
  if (!bubble) return null;
  bubble.classList.remove('warn', 'bad', 'wide');
  bubble.innerHTML = AI_TYPING('Drafting…');
  let data;
  try {
    const res = await fetchApi('/ai/parse-voucher', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, overrides }) });
    data = await res.json();
  } catch (err) { bubble.classList.add('bad'); bubble.textContent = `Sorry, that did not work: ${err.message}`; return null; }
  if (data.success && data.interpreted) {
    if (opts.saveId) document.querySelectorAll('#' + opts.saveId).forEach((b) => b.removeAttribute('id')); // only the newest draft answers to Enter
    bubble.classList.add('wide');
    bubble.innerHTML = aiVoucherCard(data.interpreted, opts);
    if (window.lucide) window.lucide.createIcons();
    if (opts.saveId) setTimeout(() => { const b = document.getElementById(opts.saveId); if (b) b.focus(); }, 80);
    return data.interpreted;
  }
  // a question (or a refusal): said plainly, with its choices as buttons
  const q = (data.questions || [])[0];
  bubble.classList.add(data.denied ? 'bad' : 'warn');
  bubble.innerHTML = `<div>${escapeHtml(data.error || 'Please add a few more details: the amount, the party and what it was for.')}</div>` +
    (q && q.options && q.options.length
      ? `<div class="aic-chips" style="margin-top:8px">${q.options.map((o, i) => `<button type="button" class="aic-chip" data-i="${i}">${escapeHtml(o.label)}</button>`).join('')}</div>`
      : (data.denied ? '' : '<div class="aic-meta">Add it to your message and send it again.</div>'));
  bubble.querySelectorAll('.aic-chip[data-i]').forEach((b) => b.addEventListener('click', () => aiDraftInto(bubble, prompt, { ...overrides, ...q.options[+b.dataset.i].set }, opts)));
  return null;
}

function formatCopilotVoucherDraft(v) {
  if (!v) return '<span class="aic-err">I could not work out the voucher. Say the amount, the party and what it was for.</span>';
  return aiVoucherCard(v);
}

async function saveAiDraftFromChat(encodedJson, btn = null, allowDuplicate = false) {
  const done = (html, cls) => {
    if (btn && btn.parentElement) { const s = document.createElement('span'); s.className = `aic-badge ${cls}`; s.innerHTML = html; btn.replaceWith(s); }
    else alert(html.replace(/<[^>]+>/g, ''));
  };
  try {
    const voucher = JSON.parse(decodeURIComponent(encodedJson));
    if (btn) { btn.disabled = true; btn.innerHTML = '<span>Saving…</span>'; }
    let data;
    if (voucher.token) {
      const res = await fetchApi('/voice/execute', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm_token: voucher.token, allow_duplicate: !!allowDuplicate }) });
      data = await res.json();
      if (res.status === 409 && /duplicate/i.test(data.error || '') && !allowDuplicate) {
        if (confirm(`${data.error}\n\nSave it anyway as a separate transaction?`)) return saveAiDraftFromChat(encodedJson, btn, true);
        if (btn) { btn.disabled = false; btn.innerHTML = '<span>Save to books</span>'; }
        return;
      }
      if (data.success && data.data && data.data.status === 'saved') {
        const v = data.data.action && data.data.action.voucher;
        done(`✓ Saved as ${escapeHtml(voucher.voucher_type)} ${escapeHtml((v && v.voucher_no) || '')}`, 'ok');
      } else { done(`Not saved: ${escapeHtml(data.error || 'please try again')}`, 'bad'); return; }
    } else {
      const res = await fetchApi('/vouchers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ voucher_type: voucher.voucher_type, voucher_no: voucher.voucher_no, date: voucher.date, narration: voucher.narration, entries: voucher.entries }) });
      data = await res.json();
      if (data.success) done(`✓ Saved as ${escapeHtml(voucher.voucher_type)} ${escapeHtml(voucher.voucher_no || '')}`, 'ok');
      else { done(`Not saved: ${escapeHtml(data.error || 'please try again')}`, 'bad'); return; }
    }
    loadGatewayInfo();
    refreshAiInsights();
  } catch (err) {
    done(`Not saved: ${escapeHtml(err.message)}`, 'bad');
  }
}

// 2. AI Executive Workspace View
function toggleAiWorkspaceView() {
  const wsView = document.getElementById('view-ai-workspace');
  const gwView = document.getElementById('view-gateway');
  const label = document.getElementById('ai-view-toggle-text');

  aiState.isWorkspaceActive = !aiState.isWorkspaceActive;

  if (aiState.isWorkspaceActive) {
    if (gwView) gwView.classList.add('hidden');
    if (wsView) {
      wsView.classList.remove('hidden');
      loadAiWorkspaceData();
    }
    if (label) label.textContent = '⌨️ Classic Tally';
    appState.currentView = 'view-ai-workspace';
  } else {
    if (wsView) wsView.classList.add('hidden');
    if (gwView) gwView.classList.remove('hidden');
    if (label) label.textContent = '⚡ AI Workspace';
    appState.currentView = 'view-gateway';
  }
  if (window.lucide) window.lucide.createIcons();
}

async function loadAiWorkspaceData() {
  const feed = document.getElementById('ai-anomaly-feed');
  try {
    const res = await fetchApi('/ai/insights');
    const data = await res.json();
    if (!data.success) {
      if (feed) {
        feed.innerHTML = `<div class="aic-alert" style="--c:#f59e0b"><div><i data-lucide="alert-circle"></i><div><div class="t">Could not load insights</div><div class="d">${escapeHtml(data.error || 'Please try refreshing.')}</div></div></div></div>`;
      }
      return;
    }

    aiState.insightsCache = data;

    // 1. Update Health Score Badge
    const scoreEl = document.getElementById('ai-top-score');
    if (scoreEl) scoreEl.textContent = `${data.health_score}%`;

    // 2. Metrics Cards
    const totalLiquidity = (data.metrics.cash_balance || 0) + (data.metrics.bank_balance || 0);
    const liqEl = document.getElementById('ai-metric-liquidity');
    if (liqEl) liqEl.textContent = formatCurrency(totalLiquidity);

    const cashSubEl = document.getElementById('ai-metric-cash-sub');
    if (cashSubEl) cashSubEl.textContent = `Cash: ${formatCurrency(data.metrics.cash_balance)} | Bank: ${formatCurrency(data.metrics.bank_balance)}`;

    // Query Sales & Debtors directly
    const [salesQ, debtorsQ, gstQ] = await Promise.all([
      fetchApi('/ai/query', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: 'total sales' }) }).then(r => r.json()).catch(() => ({})),
      fetchApi('/ai/query', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: 'who owes us money' }) }).then(r => r.json()).catch(() => ({})),
      fetchApi('/ai/query', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: 'gst tax liability' }) }).then(r => r.json()).catch(() => ({}))
    ]);

    const salesEl = document.getElementById('ai-metric-sales');
    if (salesEl) salesEl.textContent = formatCurrency(salesQ.data?.data?.total || 0);

    const salesSubEl = document.getElementById('ai-metric-sales-sub');
    if (salesSubEl) salesSubEl.textContent = `Total Vouchers: ${salesQ.data?.data?.count || 0}`;

    const debtorsEl = document.getElementById('ai-metric-debtors');
    const debtorsList = Array.isArray(debtorsQ.data?.data) ? debtorsQ.data.data : [];
    const totalDebtors = debtorsList.reduce((s, d) => s + (d.balance || 0), 0);
    if (debtorsEl) debtorsEl.textContent = formatCurrency(totalDebtors);

    const debtorsSubEl = document.getElementById('ai-metric-debtors-sub');
    if (debtorsSubEl) debtorsSubEl.textContent = debtorsList.length > 0 ? `Top: ${debtorsList[0].name}` : 'No overdue debtors';

    const gstEl = document.getElementById('ai-metric-gst');
    if (gstEl) gstEl.textContent = formatCurrency(gstQ.data?.data?.totalGst || 0);

    // 3. Populate Anomaly Feed
    if (feed) {
      if (data.issues && data.issues.length > 0) {
        feed.innerHTML = data.issues.map((iss) => {
          const crit = iss.severity === 'CRITICAL';
          return `
          <div class="aic-alert" style="--c:${crit ? '#f43f5e' : '#f59e0b'}">
            <div>
              <i data-lucide="${crit ? 'alert-triangle' : 'alert-circle'}"></i>
              <div><div class="t">${escapeHtml(iss.title)}</div><div class="d">${escapeHtml(iss.description)}</div></div>
            </div>
            <button type="button" onclick="handleResolveAnomaly('${escapeHtml(iss.type)}')" class="aic-btn aic-btn-ghost">Fix</button>
          </div>`;
        }).join('');
      } else {
        feed.innerHTML = `
          <div class="aic-alert" style="--c:#10b981">
            <div><i data-lucide="check-circle"></i><div><div class="t">All clear</div><div class="d">No problems found in your vouchers, cash or stock.</div></div></div>
          </div>`;
      }
    }
  } catch (err) {
    console.warn('[AI Workspace] Load notice:', err.message);
    if (feed) {
      feed.innerHTML = `<div class="aic-alert" style="--c:#f43f5e"><div><i data-lucide="alert-triangle"></i><div><div class="t">Insights unavailable</div><div class="d">${escapeHtml(err.message || 'Could not reach the server.')}</div></div></div></div>`;
    }
  } finally {
    if (window.lucide) window.lucide.createIcons();
  }
}

function refreshAiInsights() {
  loadAiWorkspaceData();
}

function handleResolveAnomaly(type) {
  if (type === 'NEGATIVE_CASH') {
    openVoucherScreen('Receipt');
  } else if (type === 'UNBALANCED_VOUCHER') {
    openReport('daybook');
  } else if (type === 'LOW_STOCK') {
    openVoucherScreen('Purchase');
  } else {
    toggleAiCopilot(true);
  }
}

function fillAndSubmitAiPrompt(promptText) {
  const input = document.getElementById('ai-ws-prompt-input');
  if (input) {
    input.value = promptText;
    handleAiWorkspaceSubmit(new Event('submit'));
  }
}

/** adds one message to the Workspace conversation and returns its bubble */
function aiWsAppend(sender, html) {
  const thread = document.getElementById('ai-ws-draft-container');
  if (!thread) return null;
  thread.classList.remove('hidden');
  const welcome = thread.querySelector('[data-aic-welcome]'); if (welcome) welcome.remove();
  const msg = document.createElement('div');
  msg.className = sender === 'user' ? 'aic-msg me' : 'aic-msg';
  msg.innerHTML = sender === 'user'
    ? `<div class="aic-bubble">${escapeHtml(html)}</div>`
    : `<div class="aic-avatar sm"><i data-lucide="bot"></i></div><div class="aic-bubble">${html}</div>`;
  thread.appendChild(msg);
  thread.scrollTop = thread.scrollHeight;
  if (window.lucide) window.lucide.createIcons();
  return msg.querySelector('.aic-bubble');
}

async function handleAiWorkspaceSubmit(e) {
  if (e) e.preventDefault();
  const input = document.getElementById('ai-ws-prompt-input');
  const prompt = (input?.value || '').trim();
  if (!prompt) return;

  const btn = document.getElementById('btn-ai-ws-submit');
  if (btn && btn.disabled) return; // one at a time
  if (btn) btn.disabled = true;
  input.value = '';
  aiWsAppend('user', prompt);
  const bubble = aiWsAppend('assistant', AI_TYPING('Thinking…'));

  try {
    if (isFinancialQuestion(prompt)) {
      // a question: answered from this company's books
      const res = await fetchApi('/ai/query', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: prompt }) });
      const data = await res.json();
      if (!data.success) { bubble.classList.add('warn'); bubble.textContent = data.error || 'I could not answer that from your books. Try asking it another way.'; return; }
      const answer = data.data?.answer || 'No answer was returned.';
      bubble.innerHTML = aiAnswerHtml(answer, data.data?.action || '');
      if (aiVoiceEnabled) speakAiText(answer);
    } else {
      // a transaction: drafted, shown line by line, saved only when the person presses Save (Enter saves the newest draft)
      await aiDraftInto(bubble, prompt, {}, { saveId: 'btn-save-ai-ws-draft', big: true });
    }
  } catch (err) {
    if (bubble) { bubble.classList.add('bad'); bubble.textContent = `Sorry, that did not work: ${err.message}`; }
  } finally {
    if (btn) btn.disabled = false;
    const thread = document.getElementById('ai-ws-draft-container'); if (thread) thread.scrollTop = thread.scrollHeight;
    if (window.lucide) window.lucide.createIcons();
  }
}

// 3. Omni-Search Command Palette (Ctrl+K)
const OMNI_COMMANDS = [
  { title: 'Create Sales Voucher', category: 'Vouchers', hotkey: 'F8', action: () => openVoucherScreen('Sales') },
  { title: 'Create Purchase Voucher', category: 'Vouchers', hotkey: 'F9', action: () => openVoucherScreen('Purchase') },
  { title: 'Create Payment Voucher', category: 'Vouchers', hotkey: 'F5', action: () => openVoucherScreen('Payment') },
  { title: 'Create Receipt Voucher', category: 'Vouchers', hotkey: 'F6', action: () => openVoucherScreen('Receipt') },
  { title: 'Create Contra Voucher', category: 'Vouchers', hotkey: 'F4', action: () => openVoucherScreen('Contra') },
  { title: 'Create Journal Voucher', category: 'Vouchers', hotkey: 'F7', action: () => openVoucherScreen('Journal') },
  { title: 'Balance Sheet', category: 'Reports', hotkey: 'B', action: () => openReport('balance-sheet') },
  { title: 'Profit & Loss Statement', category: 'Reports', hotkey: 'P', action: () => openReport('profit-loss') },
  { title: 'Trial Balance', category: 'Reports', hotkey: 'T', action: () => openReport('trial-balance') },
  { title: 'Day Book Journal', category: 'Reports', hotkey: 'D', action: () => openReport('daybook') },
  { title: 'Ratio Analysis', category: 'Reports', hotkey: 'R', action: () => openReport('ratio-analysis') },
  { title: 'GST Statutory Returns (GSTR-1 & 3B)', category: 'Reports', hotkey: 'O', action: () => openReport('gst') },
  { title: 'Create Ledger Account', category: 'Masters', hotkey: 'Alt+C', action: () => openModal('createLedgerModal') },
  { title: 'Create Stock Item', category: 'Masters', hotkey: 'I', action: () => openModal('createStockModal') },
  { title: 'AI Copilot Assistant', category: 'AI', hotkey: 'Alt+A', action: () => toggleAiCopilot(true) },
  { title: 'AI Executive Workspace', category: 'AI', hotkey: '⚡', action: () => toggleAiWorkspaceView() },
  { title: 'Parse Invoice / Bill Document', category: 'AI', hotkey: '🧾', action: () => openAiDocParserModal() },
  { title: 'Upload / Import Documents (PDF, Excel, CSV, Scan)', category: 'Utilities', hotkey: '📤', action: () => window.openDocImport && window.openDocImport() },
  ...(window.__RRE_AUTH_ENABLED === true ? [{ title: 'Security Control & User Management', category: 'System', hotkey: 'Alt+K', action: () => (window.openUserManagement || openUserManagement)() }] : []),
  { title: 'Change Theme Palette', category: 'System', hotkey: 'Alt+T', action: () => openThemeSelectorModal() },
  { title: 'Change Current Date', category: 'System', hotkey: 'F2', action: () => openChangeDateModal() }
];

function openOmniSearchModal() {
  openModal('omniSearchModal');
  const input = document.getElementById('omni-search-input');
  if (input) {
    input.value = '';
    setTimeout(() => input.focus(), 80);
  }
  renderOmniResults(OMNI_COMMANDS);
}

function handleOmniSearchInput(e) {
  const query = (e.target.value || '').trim().toLowerCase();
  if (!query) {
    renderOmniResults(OMNI_COMMANDS);
    return;
  }

  const filtered = OMNI_COMMANDS.filter(c =>
    c.title.toLowerCase().includes(query) ||
    c.category.toLowerCase().includes(query) ||
    (c.hotkey && c.hotkey.toLowerCase().includes(query))
  );

  filtered.unshift({
    title: `Ask AI Copilot: "${e.target.value}"`,
    category: '✨ AI Natural Language',
    hotkey: 'Enter',
    action: () => {
      closeModal('omniSearchModal');
      toggleAiCopilot(true);
      sendCopilotQuick(e.target.value);
    }
  });

  renderOmniResults(filtered);
}

function renderOmniResults(list) {
  const container = document.getElementById('omni-results-list');
  if (!container) return;

  if (list.length === 0) {
    container.innerHTML = '<div class="p-4 text-center text-slate-500">No matching commands or ledgers found.</div>';
    return;
  }

  container.innerHTML = list.map((item, idx) => `
    <div onclick="executeOmniAction(${idx})" class="flex items-center justify-between p-2.5 rounded-lg hover:bg-indigo-950/70 cursor-pointer border border-transparent hover:border-indigo-500/30 transition text-xs">
      <div class="flex items-center space-x-2.5">
        <span class="px-1.5 py-0.5 rounded text-[9px] font-bold ${item.category.includes('AI') ? 'bg-purple-900/60 text-purple-300' : 'bg-slate-800 text-slate-400'}">
          ${escapeHtml(item.category)}
        </span>
        <span class="text-slate-200 font-semibold">${escapeHtml(item.title)}</span>
      </div>
      <kbd class="px-1.5 py-0.5 bg-slate-800 text-slate-400 font-mono text-[10px] rounded">${escapeHtml(item.hotkey || 'Go')}</kbd>
    </div>
  `).join('');

  window._activeOmniList = list;
}

function executeOmniAction(idx) {
  const item = (window._activeOmniList || OMNI_COMMANDS)[idx];
  if (item && item.action) {
    closeModal('omniSearchModal');
    item.action();
  }
}

// 4. AI Document / Invoice Text Parser
function openAiDocParserModal() {
  openModal('aiDocParserModal');
  const txt = document.getElementById('ai-doc-raw-text');
  if (txt) {
    setTimeout(() => txt.focus(), 80);
  }
  const preview = document.getElementById('ai-doc-preview-area');
  if (preview) preview.classList.add('hidden');
}

async function handleAiDocParse() {
  const txt = document.getElementById('ai-doc-raw-text')?.value;
  const btn = document.getElementById('btn-parse-doc');
  const preview = document.getElementById('ai-doc-preview-area');

  if (!txt || !txt.trim()) {
    alert('Please paste or type invoice text to parse.');
    return;
  }

  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i><span>Analyzing Bill...</span>';
  }

  try {
    const res = await fetchApi('/ai/parse-document', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: txt })
    });
    const data = await res.json();
    if (!data.success) {
      alert(`Parsing failed: ${data.error}`);
      return;
    }

    const doc = data.document_parsed;
    const v = doc.draft_voucher;
    const jsonStr = encodeURIComponent(JSON.stringify(v));

    if (preview) {
      preview.classList.remove('hidden');
      preview.innerHTML = `
        <div class="space-y-2">
          <div class="flex justify-between items-center text-xs">
            <span class="font-bold text-indigo-900">Extracted Invoice: ${escapeHtml(doc.invoice_no || '')}</span>
            <span class="font-bold text-emerald-700">${formatCurrency(doc.detected_amount)}</span>
          </div>
          <div class="text-[11px] text-slate-600 font-mono">
            Voucher Type: <strong>${escapeHtml(v.voucher_type || '')}</strong> | Balanced: <strong>${v.is_balanced ? 'Yes' : 'No'}</strong>
          </div>
          <button type="button" onclick="saveAiDraftFromChat('${jsonStr}'); closeModal('aiDocParserModal');" class="w-full py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-lg text-xs shadow transition">
            💾 Confirm &amp; Save Voucher to Books
          </button>
        </div>
      `;
    }
  } catch (err) {
    alert(`Document parse error: ${err.message}`);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i data-lucide="sparkles" class="w-3.5 h-3.5"></i><span>AI Parse Invoice</span>';
    }
    if (window.lucide) window.lucide.createIcons();
  }
}

// ========================================================
// 6. KEYBOARD SHORTCUTS & INTERACTIVE ASSISTANT
// ========================================================
function setupKeyboardShortcuts() {
  window.addEventListener('keydown', (e) => {
    const activeEl = document.activeElement;
    const isInput = !!activeEl && (['INPUT', 'SELECT', 'TEXTAREA'].includes(activeEl.tagName) || !!activeEl.isContentEditable);
    const modalOpen = !!document.querySelector('.modal-backdrop:not(.hidden), #um-root, #sp-app.open, #pt-app.open, #sp-panel:not([hidden]), #vx-panel:not(.hidden)');

    // Escape: handled in one place, ext/nav.js - one level back per press (the top window, then the previous screen)
    if (e.key === 'Escape') return;

    // Ctrl+K: AI Omni-Search Command Palette
    if (e.ctrlKey && !e.altKey && !e.metaKey && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault();
      openOmniSearchModal();
      return;
    }

    // Alt+A: AI Copilot Toggle
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === 'a' || e.key === 'A')) {
      e.preventDefault();
      toggleAiCopilot();
      return;
    }

    // Alt+W: AI Executive Workspace Toggle
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === 'w' || e.key === 'W')) {
      e.preventDefault();
      toggleAiWorkspaceView();
      return;
    }

    // Ctrl+N: Calculator
    if (e.ctrlKey && !e.altKey && !e.metaKey && (e.key === 'n' || e.key === 'N')) {
      e.preventDefault();
      toggleCalculator();
      return;
    }

    // Alt+G: Universal Go To Search & Jump
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === 'g' || e.key === 'G')) {
      e.preventDefault();
      openGoToModal();
      return;
    }

    // Alt+D: Dashboard
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === 'd' || e.key === 'D')) {
      e.preventDefault();
      toggleDashboard();
      return;
    }

    // Alt+C: Create Ledger
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === 'c' || e.key === 'C')) {
      e.preventDefault();
      openModal('createLedgerModal');
      return;
    }

    // Alt+K: User Security & Passwords (when logins/security are visible)
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === 'k' || e.key === 'K')) {
      if (window.__RRE_AUTH_ENABLED === true) {
        e.preventDefault();
        (window.openUserManagement || openUserManagement)();
      }
      return;
    }

    // Alt+T: Themes
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === 't' || e.key === 'T')) {
      e.preventDefault();
      openThemeSelectorModal();
      return;
    }

    // Alt+Y: Data Menu
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === 'y' || e.key === 'Y')) {
      e.preventDefault();
      openDataMenuModal();
      return;
    }

    // Alt+Z: Exchange Menu
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === 'z' || e.key === 'Z')) {
      e.preventDefault();
      openExchangeMenuModal();
      return;
    }

    // Ctrl+A: Accept Form in Voucher (outside non-empty text/textarea selection so typing Ctrl+A still works inside text fields)
    if (e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && (e.key === 'a' || e.key === 'A') && appState.currentView === 'view-voucher' && !modalOpen) {
      const isTextField = activeEl && ((activeEl.tagName === 'TEXTAREA') || (activeEl.tagName === 'INPUT' && !['number', 'checkbox', 'radio', 'button', 'submit'].includes((activeEl.type || '').toLowerCase()))) && String(activeEl.value || '').length > 0 && activeEl.selectionStart !== 0;
      if (!isTextField) {
        e.preventDefault();
        const f = document.getElementById('form-voucher');
        if (f) {
          if (typeof f.requestSubmit === 'function') f.requestSubmit();
          else f.dispatchEvent(new Event('submit', { cancelable: true }));
        }
        return;
      }
    }

    // Alt+F2: Change Period
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'F2')) {
      e.preventDefault();
      openChangeDateModal();
      return;
    }

    // Alt+F5: Debit Note
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'F5')) {
      e.preventDefault();
      openVoucherScreen('Debit Note');
      return;
    }

    // Alt+F6: Credit Note
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'F6')) {
      e.preventDefault();
      openVoucherScreen('Credit Note');
      return;
    }

    // Alt+F7: Stock Journal
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'F7')) {
      e.preventDefault();
      openStockJournalModal();
      return;
    }

    // Alt+F1: Expand/Collapse Financial Reports
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'F1') {
      if (appState.currentView === 'view-balance-sheet') { e.preventDefault(); toggleBalanceSheetExpandAll(); return; }
      if (appState.currentView === 'view-trial-balance') { e.preventDefault(); toggleTrialBalanceExpandAll(); return; }
    }

    // Unmodified Function keys (F1 to F12) - avoid hijacking Shift+F1, Alt+F4, Ctrl+F4, Ctrl+F5 etc.
    if (!e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
      if (e.key === 'F1') { e.preventDefault(); openHelpModal(); return; }
      if (e.key === 'F2') { e.preventDefault(); openChangeDateModal(); return; }
      if (e.key === 'F3') { e.preventDefault(); openAlterCompany(); return; }
      if (!modalOpen) {
        if (e.key === 'F4') { e.preventDefault(); openVoucherScreen('Contra'); return; }
        if (e.key === 'F5') { e.preventDefault(); openVoucherScreen('Payment'); return; }
        if (e.key === 'F6') { e.preventDefault(); openVoucherScreen('Receipt'); return; }
        if (e.key === 'F7') { e.preventDefault(); openVoucherScreen('Journal'); return; }
        if (e.key === 'F8') { e.preventDefault(); openVoucherScreen('Sales'); return; }
        if (e.key === 'F9') { e.preventDefault(); openVoucherScreen('Purchase'); return; }
        if (e.key === 'F10') { e.preventDefault(); openOtherVouchersModal(); return; }
        if (e.key === 'F11') { e.preventDefault(); openF11FeaturesModal(); return; }
        if (e.key === 'F12') { e.preventDefault(); openF12ConfigModal(); return; }
      }
    }

    // Gateway Single-Key Shortcuts (when on Gateway screen, no modal/overlay open, no modifier keys, and not typing)
    if (!isInput && !modalOpen && !e.ctrlKey && !e.altKey && !e.metaKey && appState.currentView === 'view-gateway') {
      const k = e.key.toUpperCase();
      if (k === 'W') { e.preventDefault(); toggleAiWorkspaceView(); return; }
      if (k === 'O') { e.preventDefault(); toggleAiCopilot(); return; }
      if (k === 'I') { e.preventDefault(); openAiDocParserModal(); return; }
      if (k === 'C') { e.preventDefault(); openMasterCreateModal(); return; }
      if (k === 'A') { e.preventDefault(); openMasterAlterModal(); return; }
      if (k === 'H') { e.preventDefault(); openReport('chart-accounts'); return; }
      if (k === 'V') { e.preventDefault(); openVoucherScreen('Sales'); return; }
      if (k === 'K') { e.preventDefault(); openReport('daybook'); return; }
      if (k === 'N') { e.preventDefault(); openBankingUtilitiesModal(); return; }
      if (k === 'B') { e.preventDefault(); openReport('balance-sheet'); return; }
      if (k === 'P') { e.preventDefault(); openReport('profit-loss'); return; }
      if (k === 'S') { e.preventDefault(); openReport('stock-summary'); return; }
      if (k === 'R') { e.preventDefault(); openReport('ratio-analysis'); return; }
      if (k === 'D') { e.preventDefault(); showDisplayMoreMenu(); return; }
      if (k === 'Q') { e.preventDefault(); showGateway(); return; }
    }

    // Display More Reports Single-Key Shortcuts
    if (!isInput && !modalOpen && !e.ctrlKey && !e.altKey && !e.metaKey && appState.currentView === 'view-display-more') {
      const k = e.key.toUpperCase();
      if (k === 'T') { e.preventDefault(); openReport('trial-balance'); return; }
      if (k === 'D') { e.preventDefault(); openReport('daybook'); return; }
      if (k === 'C') { e.preventDefault(); openReport('bank-recon'); return; }
      if (k === 'A') { e.preventDefault(); openAccountBooks(); return; }
      if (k === 'S') { e.preventDefault(); openReport('outstandings'); return; }
      if (k === 'I') { e.preventDefault(); openReport('stock-summary'); return; }
      if (k === 'O') { e.preventDefault(); openReport('gst'); return; }
      if (k === 'R') { e.preventDefault(); openReport('ratio-analysis'); return; }
      if (k === 'B') { e.preventDefault(); openReport('bank-recon'); return; }
      if (k === 'Q') { e.preventDefault(); showGateway(); return; }
    }
  });
}

// ========================================================
// 7. TALLY CALCULATOR LOGIC (CTRL+N)
// ========================================================
let calcExpression = '';

function toggleCalculator() {
  const el = document.getElementById('calculator-drawer');
  el.classList.toggle('hidden');
}

function calcPress(val) {
  const display = document.getElementById('calc-display');
  if (val === 'C') {
    calcExpression = '';
    display.value = '0';
  } else if (val === '=') {
    try {
      const sanitized = calcExpression.replace(/[^0-9+\-*/.]/g, '');
      const res = Function(`'use strict'; return (${sanitized})`)();
      display.value = res;
      calcExpression = res.toString();
    } catch {
      display.value = 'Error';
      calcExpression = '';
    }
  } else {
    calcExpression += val;
    display.value = calcExpression;
  }
}

// ========================================================
// 8. FORMATTING HELPERS
// ========================================================
function formatCurrency(val) {
  const num = parseFloat(val) || 0;
  return '₹' + num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatDateDisplay(dStr) {
  if (!dStr) return '';
  // a plain date (YYYY-MM-DD) is that calendar day everywhere (new Date() would read it as UTC and could show the day before)
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dStr));
  if (m) return `${+m[3]}-${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+m[2] - 1]}-${m[1]}`;
  const d = new Date(dStr);
  if (isNaN(d.getTime())) return dStr;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d.getDate()}-${months[d.getMonth()]}-${d.getFullYear()}`;
}

// ========================================================
// 9. TALLY USER MANAGEMENT & SECURITY CONTROL
// ========================================================

let cachedUsers = [];

async function openUserManagement() {
  if (window.RREUsers && typeof window.RREUsers.open === 'function') {
    return window.RREUsers.open();
  }
  if (window.__RRE_AUTH_ENABLED !== true) { showGateway(); return; }
  if (appState.currentView === 'view-login' || !appState.currentUser) {
    selectQuickUser('admin');
    const uInput = document.getElementById('login-username');
    if (uInput) uInput.focus();
    return;
  }
  if (!checkPermission('canManageUsers', 'Security Control & User Management')) return;
  openModal('userManagementModal');
  switchUserTab('users');
  await loadUsersList();
}

function switchUserTab(tabName) {
  const tabs = ['users', 'audit', 'roles'];
  tabs.forEach(t => {
    const btn = document.getElementById(`tab-btn-${t}`);
    const sec = document.getElementById(`sec-tab-${t}`);
    if (btn) {
      if (t === tabName) {
        btn.className = 'px-3 py-1.5 rounded-t font-bold border-b-2 border-blue-600 bg-white text-blue-900 shadow-sm';
      } else {
        btn.className = 'px-3 py-1.5 rounded-t font-semibold text-slate-600 hover:text-slate-900';
      }
    }
    if (sec) {
      if (t === tabName) sec.classList.remove('hidden');
      else sec.classList.add('hidden');
    }
  });

  if (tabName === 'audit') {
    loadAuditTrail();
  }
}

async function loadUsersList() {
  const tbody = document.getElementById('user-accounts-tbody');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="7" class="p-4 text-center text-slate-400">Loading user accounts...</td></tr>';

  try {
    const res = await fetchApi('/auth/users');
    const data = await res.json();
    if (!data.success) {
      tbody.innerHTML = `<tr><td colspan="7" class="p-4 text-center text-rose-500">${escapeHtml(data.error || 'Failed to load users')}</td></tr>`;
      return;
    }

    cachedUsers = data.data || [];
    try { localStorage.setItem('tally_cached_users', JSON.stringify(cachedUsers)); } catch (e) {}
    if (cachedUsers.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="p-4 text-center text-slate-400">No users configured.</td></tr>';
      return;
    }

    tbody.innerHTML = cachedUsers.map(u => {
      let roleBadgeClass = 'bg-slate-100 text-slate-800';
      if (u.role === 'Owner') roleBadgeClass = 'bg-purple-100 text-purple-900 font-black';
      else if (u.role === 'Accountant') roleBadgeClass = 'bg-blue-100 text-blue-900 font-bold';
      else if (u.role === 'Data Entry') roleBadgeClass = 'bg-amber-100 text-amber-900 font-bold';
      else if (u.role === 'Auditor') roleBadgeClass = 'bg-emerald-100 text-emerald-900 font-bold';

      const statusBadge = u.status === 'Active'
        ? '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800">Active</span>'
        : '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-100 text-rose-800">Inactive</span>';

      const backdatedBadge = u.allow_backdated_entries
        ? '<span class="text-emerald-700 font-bold">Yes</span>'
        : '<span class="text-slate-400 font-bold">No</span>';

      const lastLoginStr = u.last_login ? new Date(u.last_login).toLocaleString('en-IN') : 'Never';

      let providerBadge = '';
      if (u.auth_provider === 'google') {
        providerBadge = '<span class="ml-1.5 px-1.5 py-0.5 rounded text-[9px] font-black bg-rose-50 text-rose-600 border border-rose-200">Google</span>';
      } else if (u.auth_provider === 'email') {
        providerBadge = '<span class="ml-1.5 px-1.5 py-0.5 rounded text-[9px] font-black bg-blue-50 text-blue-600 border border-blue-200">Email</span>';
      }

      const safeUsernameArg = encodeURIComponent(u.username || '');
      const safeStatusArg = u.status === 'Active' ? 'Active' : 'Inactive';
      return `
        <tr class="hover:bg-slate-50 transition border-b border-slate-100">
          <td class="p-2.5 font-bold text-slate-900">${escapeHtml(u.username)} ${providerBadge}</td>
          <td class="p-2.5 text-slate-700">${escapeHtml(u.full_name)}</td>
          <td class="p-2.5">
            <span class="px-2 py-0.5 rounded text-[10px] ${roleBadgeClass}">${escapeHtml(u.role)}</span>
          </td>
          <td class="p-2.5">${statusBadge}</td>
          <td class="p-2.5">${backdatedBadge}</td>
          <td class="p-2.5 text-slate-500 text-[11px]">${escapeHtml(lastLoginStr)}</td>
          <td class="p-2.5 text-right space-x-1.5">
            <button onclick="openEditUserModal(${Number(u.id)})" class="text-blue-600 hover:text-blue-800 font-bold hover:underline">Edit</button>
            <button onclick="toggleUserStatus(${Number(u.id)}, '${safeStatusArg}')" class="text-amber-600 hover:text-amber-800 font-bold hover:underline">${u.status === 'Active' ? 'Deactivate' : 'Activate'}</button>
            ${u.role !== 'Owner' ? `<button onclick="handleDeleteUser(${Number(u.id)}, decodeURIComponent('${safeUsernameArg}'))" class="text-rose-600 hover:text-rose-800 font-bold hover:underline">Delete</button>` : ''}
          </td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="7" class="p-4 text-center text-rose-500">Error: ${err.message}</td></tr>`;
  }
}

function openCreateUserModal() {
  document.getElementById('user-edit-modal-title').textContent = 'Create New User';
  document.getElementById('edit-user-id').value = '';
  document.getElementById('edit-username').value = '';
  document.getElementById('edit-username').disabled = false;
  document.getElementById('edit-password').value = '';
  document.getElementById('edit-password').placeholder = 'Enter password';
  document.getElementById('edit-pwd-note').classList.add('hidden');
  document.getElementById('edit-fullname').value = '';
  document.getElementById('edit-role').value = 'Data Entry';
  document.getElementById('edit-status').value = 'Active';
  document.getElementById('edit-email').value = '';
  document.getElementById('edit-phone').value = '';
  document.getElementById('edit-backdated').checked = true;
  openModal('userEditModal');
}

function openEditUserModal(userId) {
  const user = cachedUsers.find(u => u.id === userId);
  if (!user) return;

  document.getElementById('user-edit-modal-title').textContent = `Edit User: ${user.username}`;
  document.getElementById('edit-user-id').value = user.id;
  document.getElementById('edit-username').value = user.username;
  document.getElementById('edit-username').disabled = true;
  document.getElementById('edit-password').value = '';
  document.getElementById('edit-password').placeholder = '•••••••• (unchanged)';
  document.getElementById('edit-pwd-note').classList.remove('hidden');
  document.getElementById('edit-fullname').value = user.full_name;
  document.getElementById('edit-role').value = user.role;
  document.getElementById('edit-status').value = user.status;
  document.getElementById('edit-email').value = user.email || '';
  document.getElementById('edit-phone').value = user.phone || '';
  document.getElementById('edit-backdated').checked = !!user.allow_backdated_entries;
  openModal('userEditModal');
}

async function handleSaveUser(e) {
  e.preventDefault();
  const id = document.getElementById('edit-user-id').value;
  const username = document.getElementById('edit-username').value.trim();
  const password = document.getElementById('edit-password').value.trim();
  const full_name = document.getElementById('edit-fullname').value.trim();
  const role = document.getElementById('edit-role').value;
  const status = document.getElementById('edit-status').value;
  const email = document.getElementById('edit-email').value.trim();
  const phone = document.getElementById('edit-phone').value.trim();
  const allow_backdated_entries = document.getElementById('edit-backdated').checked ? 1 : 0;

  try {
    let res, data;
    if (id) {
      res = await fetch(`${API_BASE}/auth/users/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ full_name, role, status, email, phone, allow_backdated_entries, password })
      });
      data = await res.json();
    } else {
      if (!password) {
        alert('Password is required for new users.');
        return;
      }
      res = await fetch(`${API_BASE}/auth/users`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, full_name, role, status, email, phone, allow_backdated_entries })
      });
      data = await res.json();
    }

    if (!res.ok || !data.success) {
      alert(`Error: ${data.error || 'Failed to save user'}`);
      return;
    }

    alert(data.message || 'User saved successfully.');
    closeModal('userEditModal');
    await loadUsersList();
  } catch (err) {
    alert(`Request failed: ${err.message}`);
  }
}

async function toggleUserStatus(userId, currentStatus) {
  const newStatus = currentStatus === 'Active' ? 'Inactive' : 'Active';
  if (!confirm(`Are you sure you want to change user status to "${newStatus}"?`)) return;

  try {
    const res = await fetch(`${API_BASE}/auth/users/${userId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: newStatus })
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      alert(`Error: ${data.error || 'Failed to update status'}`);
      return;
    }
    await loadUsersList();
  } catch (err) {
    alert(`Failed: ${err.message}`);
  }
}

async function handleDeleteUser(userId, username) {
  if (!confirm(`Permanently delete user account "${username}"? This action cannot be undone.`)) return;

  try {
    const res = await fetch(`${API_BASE}/auth/users/${userId}`, {
      method: 'DELETE'
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      alert(`Error: ${data.error || 'Failed to delete user'}`);
      return;
    }
    alert(data.message || 'User deleted.');
    await loadUsersList();
  } catch (err) {
    alert(`Failed: ${err.message}`);
  }
}

async function loadAuditTrail() {
  const tbody = document.getElementById('audit-trail-tbody');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="5" class="p-4 text-center text-slate-400">Loading audit trail...</td></tr>';

  try {
    const res = await fetch(`${API_BASE}/auth/audit-log?limit=50`);
    const data = await res.json();
    if (!data.success || !data.data || data.data.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="p-4 text-center text-slate-400">No login events recorded yet.</td></tr>';
      return;
    }

    tbody.innerHTML = data.data.map(l => {
      let roleBadge = 'bg-slate-100 text-slate-800';
      if (l.role === 'Owner') roleBadge = 'bg-purple-100 text-purple-900 font-black';
      else if (l.role === 'Accountant') roleBadge = 'bg-blue-100 text-blue-900 font-bold';
      else if (l.role === 'Data Entry') roleBadge = 'bg-amber-100 text-amber-900 font-bold';
      else if (l.role === 'Auditor') roleBadge = 'bg-emerald-100 text-emerald-900 font-bold';

      const timeStr = new Date(l.login_time).toLocaleString('en-IN');

      return `
        <tr class="hover:bg-slate-50 border-b border-slate-100">
          <td class="p-2.5 text-slate-800 font-mono text-[11px]">${escapeHtml(timeStr)}</td>
          <td class="p-2.5 font-bold text-slate-900">${escapeHtml(l.username)}</td>
          <td class="p-2.5"><span class="px-2 py-0.5 rounded text-[10px] ${roleBadge}">${escapeHtml(l.role)}</span></td>
          <td class="p-2.5 text-slate-600 font-mono">${escapeHtml(l.ip_address || '127.0.0.1')}</td>
          <td class="p-2.5 text-slate-500 truncate max-w-xs text-[10px]">${escapeHtml(l.user_agent || 'Desktop')}</td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5" class="p-4 text-center text-rose-500">Error loading audit: ${escapeHtml(err.message)}</td></tr>`;
  }
}

// Window Global Bindings
window.showLoginView = showLoginView;
window.startWithFreshLogin = startWithFreshLogin;
window.toggleFreshLoginStartup = toggleFreshLoginStartup;
window.handleLogin = handleLogin;
window.loginAsGuest = loginAsGuest;
window.handleLogout = handleLogout;
window.openRegisterModal = openRegisterModal;
window.openGoogleLoginModal = openGoogleLoginModal;
window.fillGoogleProfile = fillGoogleProfile;
window.handleRegister = handleRegister;
window.handleGoogleAuthSubmit = handleGoogleAuthSubmit;
window.selectQuickUser = selectQuickUser;
window.togglePasswordVisibility = togglePasswordVisibility;
window.startCleanSlate = startCleanSlate;
window.loadDemoData = loadDemoData;
window.handleUpdateCompany = handleUpdateCompany;
window.openAlterCompany = openAlterCompany;
window.openUserManagement = window.RREUsers ? window.RREUsers.open : openUserManagement;
window.switchUserTab = switchUserTab;
window.loadUsersList = loadUsersList;
window.openCreateUserModal = openCreateUserModal;
window.openEditUserModal = openEditUserModal;
window.handleSaveUser = handleSaveUser;
window.toggleUserStatus = toggleUserStatus;
window.handleDeleteUser = handleDeleteUser;
window.loadAuditTrail = loadAuditTrail;
window.openThemeSelectorModal = openThemeSelectorModal;
window.applyTheme = applyTheme;
window.cycleNextTheme = cycleNextTheme;
window.openVoucherForAlter = openVoucherForAlter;
window.cancelVoucher = cancelVoucher;
window.exportDaybookCsv = exportDaybookCsv;
window.printDaybook = printDaybook;
window.renderDaybook = renderDaybook;
window.daybookSearchChanged = daybookSearchChanged;
window.chooseMode = chooseMode;
window.showGateway = showGateway;
window.toggleDashboard = toggleDashboard;
window.openModal = openModal;
window.closeModal = closeModal;
window.toggleAiCopilot = toggleAiCopilot;
window.clearAiChat = clearAiChat;
window.sendCopilotQuick = sendCopilotQuick;
window.handleCopilotSubmit = handleCopilotSubmit;
window.saveAiDraftFromChat = saveAiDraftFromChat;
window.toggleAiWorkspaceView = toggleAiWorkspaceView;
window.loadAiWorkspaceData = loadAiWorkspaceData;
window.refreshAiInsights = refreshAiInsights;
window.handleResolveAnomaly = handleResolveAnomaly;
window.fillAndSubmitAiPrompt = fillAndSubmitAiPrompt;
window.handleAiWorkspaceSubmit = handleAiWorkspaceSubmit;
window.openOmniSearchModal = openOmniSearchModal;
window.handleOmniSearchInput = handleOmniSearchInput;
window.executeOmniAction = executeOmniAction;
window.openAiDocParserModal = openAiDocParserModal;
window.handleAiDocParse = handleAiDocParse;
window.toggleAiVoice = toggleAiVoice;
window.speakAiText = speakAiText;
window.isFinancialQuestion = isFinancialQuestion;
