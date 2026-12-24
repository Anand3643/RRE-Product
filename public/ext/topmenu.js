/**
 * RRE Tally — the menu bar across the top: Company, Data, Exchange, Go To, Import, Export, Share, Print, Help, each with its options.
 * Click a name (or Alt + its underlined letter); inside a menu use the arrow keys, Enter, or the underlined letter.
 * Almost every option opens a screen that already exists. Repair, Migrate and All Exceptions talk to /api/backup/company/tools.
 */
(function () {
  'use strict';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (id) => document.getElementById(id);
  const api = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api'); // eslint-disable-line no-undef
  const call = async (path, body) => {
    const res = await fetch(api() + path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.success === false) throw new Error(j.error || `Request failed (${res.status})`);
    return j.data;
  };
  const run = (name, ...args) => () => { if (typeof window[name] === 'function') window[name](...args); };
  const backupScreen = () => window.RREBackup && window.RREBackup.open();
  const features = (which) => () => window.RREFeatures && window.RREFeatures.open(which);

  async function download(path, filename) {
    try {
      const res = await fetch(api() + path);
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || `Request failed (${res.status})`); }
      save(await res.blob(), filename);
    } catch (e) { window.alert(`The export could not be made: ${e.message}`); }
  }
  function save(blob, filename) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = filename; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  /** The largest table on the screen that is open now. */
  function currentTable() {
    let best = null;
    document.querySelectorAll('main table').forEach((t) => {
      if (!t.getClientRects().length || !t.querySelector('tbody tr')) return;
      if (!best || t.rows.length > best.rows.length) best = t;
    });
    return best;
  }
  function exportCurrent() {
    if (window.RREFinReports && window.RREFinReports.current()) return window.RREFinReports.run('xlsx'); // the whole report, not the rows that happen to be open
    const t = currentTable(); if (!t) return;
    const cell = (c) => {
      let v = c.innerText.replace(/\s+/g, ' ').trim();
      if (/^[=+@]/.test(v)) v = `'${v}`; // a spreadsheet would run it as a formula
      return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
    };
    const csv = [...t.rows].filter((r) => r.getClientRects().length).map((r) => [...r.cells].map(cell).join(',')).join('\r\n');
    const view = (typeof appState !== 'undefined' && appState.currentView || 'screen').replace(/^view-/, ''); // eslint-disable-line no-undef
    save(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }), `${view}.csv`);
  }
  function printCurrent() {
    if (window.RREFinReports && window.RREFinReports.current()) window.RREFinReports.run('print'); else window.print();
  }
  function split() {
    window.openDataMenuModal();
    setTimeout(() => { const s = $('ext-yearend'); if (s) s.scrollIntoView({ block: 'center' }); }, 150);
  }
  // ------------------------------------------------------------------------ what is in each menu
  // { t: label, k: underlined letter, do: action, note: shortcut shown on the right, off: () => greyed out? }   |   { h: section heading }
  const dataset = (name, file) => () => download(`/platform/export/${name}`, file);
  const auth = () => window.__RRE_AUTH_ENABLED === true;
  const na = (t, k) => ({ t, k, na: true }); // TallyPrime has it, RRE Tally does not: listed greyed, as TallyPrime does with what cannot be used
  const companies = (focus) => () => {
    const b = $('btn-companies'); if (!b) return;
    b.click();
    if (focus) setTimeout(() => { const el = $(focus); if (el) { el.scrollIntoView({ block: 'center' }); el.focus(); } }, 250);
  };
  async function backupAt(id, openDetails) {
    await backupScreen();
    const el = $(id); if (!el) return;
    if (openDetails) el.open = true;
    el.scrollIntoView({ block: 'nearest' });
    const f = el.matches('button, select') ? el : el.querySelector('summary'); if (f) f.focus();
  }
  async function passwordPolicy() {
    modal(); $('dt-title').textContent = 'Password Policy'; $('dataToolsModal').classList.remove('hidden');
    $('dt-body').innerHTML = `<p>These rules apply to every password in RRE Tally. They are fixed and cannot be weakened.</p>
      <ul class="list-disc pl-5 space-y-1"><li>10 to 100 characters.</li><li>At least one letter and one number.</li><li>Not a common or default password, and not one repeated character.</li><li>It may not contain your username.</li><li>A temporary password given by an administrator must be changed at the first sign-in.</li></ul>`;
  }
  async function about() {
    modal(); $('dt-title').textContent = 'About RRE Tally'; $('dataToolsModal').classList.remove('hidden');
    $('dt-body').innerHTML = 'Please wait…';
    let v = '';
    try { v = (await (await fetch(api() + '/system/update-status')).json()).current_version || ''; } catch (e) { /* shown without the number */ }
    $('dt-body').innerHTML = `<div class="font-bold text-slate-900 text-sm">RRE Tally${v ? ` · version ${esc(v)}` : ''}</div><p>Accounting, GST and inventory. Your books are kept on this computer.</p>`;
  }
  const signOut = run('handleLogout');
  const admin = (name) => () => window.RRECompanyAdmin && window.RRECompanyAdmin[name]();
  const signedIn = (fn) => () => window.RRECompanyAdmin && window.RRECompanyAdmin.withSignIn(fn)(); // offers to turn sign-in on first

  const MENUS = [
    { key: 'K', name: 'Company', items: [
      { t: 'Create', k: 'c', do: companies('co-name') },
      { t: 'Alter', k: 'a', note: 'F3', do: run('openAlterCompany') },
      { t: 'Change', k: 'g', do: companies() },
      { t: 'Select', k: 's', do: companies() },
      { t: 'Shut (sign out of this company)', k: 'h', do: () => (auth() ? signOut() : companies()()) },
      { h: 'User management' },
      { t: 'Change User', k: 'r', do: signedIn(admin('changeUser')) },
      { t: 'Change Password', k: 'p', do: signedIn(() => window.RREAccounts && window.RREAccounts.promptPasswordChange({ voluntary: true })) },
      { t: 'Users and Passwords', k: 'u', do: signedIn(run('openUserManagement')) },
      { t: 'User Roles', k: 'l', do: signedIn(admin('roles')) },
      { t: 'Password Policy', k: 'w', do: passwordPolicy },
      { t: 'Admin Dashboard', k: 'i', do: admin('dashboard') },
      { h: 'Online access' },
      { t: 'Connect', k: 'o', do: admin('connect') },
      { t: 'Disconnect', k: 'd', do: admin('disconnect') },
      { t: 'Connectivity Status', k: 'v', do: admin('connectivity') },
      { t: 'Remote Access', k: 'm', do: admin('remoteAccess') },
      { t: 'Browser Access', k: 'b', do: admin('browserAccess') },
      { h: 'Configure' },
      { t: 'Features', k: 'f', note: 'F11', do: () => window.RRECompanyFeatures && window.RRECompanyFeatures.open() },
      { t: 'Security', k: 'e', do: signedIn(admin('dashboard')) },
      na('TallyVault', 't'),
      { t: 'Online Access', k: 'n', do: admin('remoteAccess') },
    ] },
    { key: 'Y', name: 'Data', items: [
      { h: 'Company data' },
      { t: 'Backup & Restore', k: 'b', sub: [
        { t: 'Backup', k: 'b', do: () => backupAt('cb-company') },
        { t: 'Schedule Backup', k: 's', do: () => backupAt('cb-auto', true) },
        { t: 'Restore', k: 'r', do: () => backupAt('cb-restore-file') },
        na('Manage TallyDrive', 'm'), na('TallyDrive Login & Logout', 't'),
      ] },
      { t: 'Split', k: 's', sub: [
        { t: 'Split Data (year-end closing)', k: 's', do: split },
        { t: 'Verify Data', k: 'v', do: () => tools('exceptions') },
      ] },
      { h: 'Troubleshooting' },
      { t: 'Repair', k: 'a', do: () => tools('repair') },
      { t: 'Migrate', k: 'm', do: () => tools('migrate') },
      { t: 'All Exceptions', k: 'e', do: () => tools('exceptions') },
      { h: 'Configure' },
      { t: 'Configuration', k: 'c', do: () => backupAt('cb-auto', true) },
      { t: 'Other data tools', k: 'o', do: run('openDataMenuModal') },
    ] },
    { key: 'Z', name: 'Exchange', items: [
      { h: 'Exchange' },
      { t: 'All exchange options', k: 'a', note: 'Alt+Z', do: run('openExchangeMenuModal') },
      { t: 'Bank reconciliation', k: 'b', do: run('openReport', 'bank-recon') },
    ] },
    { key: 'G', name: 'Go To', do: run('openGoToModal') },
    { key: 'O', name: 'Import', items: [
      { h: 'Company data' },
      { t: 'Masters (ledgers)', k: 'm', do: () => window.RRELedgerImport && window.RRELedgerImport.open() },
      { t: 'Transactions (bills and documents)', k: 't', note: 'Alt+O', do: () => window.RREDocImport && window.RREDocImport.open() },
      { t: 'Exceptions and import history', k: 'e', do: () => window.RREDocImport && window.RREDocImport.open('history') },
      { h: 'Bank' },
      { t: 'Bank details', k: 'b', do: run('openAlterLedgers') },
      { t: 'Bank statement', k: 'k', do: run('openReport', 'bank-recon') },
      { h: 'Manage' },
      { t: 'Data of an older RRE Tally', k: 'a', do: () => tools('migrate') },
      { t: 'Configuration', k: 'n', note: 'F12', do: features('config') },
    ] },
    { key: 'E', name: 'Export', items: [
      { h: 'Reports' },
      { t: 'Current', k: 'r', do: exportCurrent, off: () => !currentTable() },
      { t: 'Others', k: 'o', do: run('openReportCenter') },
      { t: 'Outstandings', k: 's', do: dataset('outstandings', 'outstandings.csv') },
      { h: 'Company data' },
      { t: 'Masters: ledgers', k: 'm', do: dataset('ledgers', 'ledgers.csv') },
      { t: 'Masters: stock items', k: 'i', do: dataset('stock-items', 'stock-items.csv') },
      { t: 'Transactions: vouchers', k: 't', do: dataset('vouchers', 'vouchers.csv') },
      { t: 'Everything as Tally XML', k: 'x', do: () => download('/export/tally-xml', 'tally-export.xml') },
      { h: 'Configure' },
      { t: 'Configuration', k: 'n', note: 'F12', do: features('config') },
    ] },
    { key: 'M', name: 'Share', items: [
      { h: 'Share' },
      { t: 'Current screen as a file (CSV)', k: 'c', do: exportCurrent, off: () => !currentTable() },
      { t: 'Current screen as PDF / print', k: 'p', do: printCurrent },
      { t: 'Company as a backup file', k: 'b', do: backupScreen },
    ] },
    { key: 'P', name: 'Print', items: [
      { h: 'Print' },
      { t: 'Current', k: 'c', do: printCurrent },
      { t: 'Others (reports)', k: 'o', do: run('openReportCenter') },
      { t: 'Print customisation (header, footer, logo)', k: 'u', do: () => window.RREPrintDesign && window.RREPrintDesign.open({}) },
      { t: 'Configuration', k: 'n', note: 'F12', do: features('config') },
    ] },
    { key: 'F1', name: 'Help', items: [
      { t: 'RRE Tally Help', k: 'h', note: 'F1', do: run('openHelpModal') },
      { t: "What's New", k: 'n', do: run('openHelpModal') },
      { t: 'Upgrade', k: 'u', do: run('openHelpModal') },
      na('TallyShop', 't'),
      { t: 'Troubleshooting', k: 'r', sub: [
        { t: 'Repair', k: 'r', do: () => tools('repair') },
        { t: 'Migrate', k: 'm', do: () => tools('migrate') },
        { t: 'All Exceptions', k: 'e', do: () => tools('exceptions') },
        { t: 'Ask support', k: 'a', note: 'Shift+F1', do: () => window.RRESupport && window.RRESupport.open() },
      ] },
      { t: 'Settings', k: 's', sub: [
        { t: 'Theme and appearance', k: 't', note: 'Alt+T', do: run('openThemeSelectorModal') },
        { t: 'Features', k: 'f', note: 'F11', do: features('features') },
        { t: 'Configuration', k: 'n', note: 'F12', do: features('config') },
      ] },
      na('TDLs & AddOns', 'o'),
      na('Profile', 'f'),
      { t: 'About', k: 'b', do: about },
      { h: 'Manage subscriptions' },
      na('My Subscriptions', 'c'),
      { t: 'Get Started with AI Assistant', k: 'g', do: run('toggleAiCopilot', true) },
    ] },
  ];

  // ------------------------------------------------------------------------ the bar and its drop-downs
  let bar = null, drop = null, openAt = -1, fly = null; // fly: the open side list
  const underline = (label, k) => {
    const i = label.toLowerCase().indexOf(k);
    return i < 0 ? esc(label) : `${esc(label.slice(0, i))}<u>${esc(label[i])}</u>${esc(label.slice(i + 1))}`;
  };

  const isOff = (it) => !!(it.na || (it.off && it.off()));
  const rowHtml = (it, n) => (it.h ? `<div class="tm-head">${esc(it.h)}</div>`
    : `<button type="button" role="menuitem" class="tm-item" data-n="${n}" ${it.sub ? 'aria-haspopup="menu"' : ''} ${it.na ? 'title="Not available in RRE Tally"' : ''} ${isOff(it) ? 'disabled' : ''}><span>${underline(it.t, it.k)}</span>${it.sub ? '<em>&#8250;</em>' : it.note ? `<em>${esc(it.note)}</em>` : ''}</button>`);
  const mark = (box, b) => box.querySelectorAll('.tm-item').forEach((x) => x.classList.toggle('on', x === b));
  const rowOf = (box, it, items) => box.querySelector(`.tm-item[data-n="${items.indexOf(it)}"]`);

  function closeFly() { if (fly) { fly.el.remove(); fly = null; } }
  function openFly(it) {
    if (fly && fly.it === it) return;
    closeFly();
    const parent = rowOf(drop, it, MENUS[openAt].items);
    const el = document.createElement('div');
    el.id = 'rre-topmenu-fly'; el.setAttribute('role', 'menu');
    el.innerHTML = it.sub.map(rowHtml).join('');
    document.body.appendChild(el);
    const r = parent.getBoundingClientRect(), d = drop.getBoundingClientRect();
    el.style.top = `${r.top - 6}px`;
    el.style.left = `${d.right + 2 + el.offsetWidth > window.innerWidth - 4 ? d.left - el.offsetWidth - 2 : d.right + 2}px`;
    fly = { el, it };
    el.addEventListener('click', (e) => { const b = e.target.closest('.tm-item'); if (b && !b.disabled) pick(it.sub[b.dataset.n]); });
    el.addEventListener('mouseover', (e) => { const b = e.target.closest('.tm-item:not(:disabled)'); if (b) mark(el, b); });
    const first = el.querySelector('.tm-item:not(:disabled)'); if (first) mark(el, first);
  }

  function close() {
    closeFly();
    openAt = -1;
    if (drop) { drop.remove(); drop = null; }
    if (bar) bar.querySelectorAll('.tm-top').forEach((b) => b.classList.remove('on'));
  }
  function focusRow(dir) {
    const rows = [...(fly ? fly.el : drop).querySelectorAll('.tm-item:not(:disabled)')];
    if (!rows.length) return;
    const i = rows.indexOf((fly ? fly.el : drop).querySelector('.tm-item.on'));
    rows.forEach((r) => r.classList.remove('on'));
    const next = rows[dir === 0 ? 0 : (i + dir + rows.length) % rows.length];
    next.classList.add('on');
  }
  function show(i) {
    const m = MENUS[i];
    close();
    if (m.do) { m.do(); return; }
    openAt = i;
    const top = bar.querySelectorAll('.tm-top')[i];
    top.classList.add('on');
    drop = document.createElement('div');
    drop.id = 'rre-topmenu-drop';
    drop.setAttribute('role', 'menu');
    drop.innerHTML = `<div class="tm-title">${esc(m.name)}</div>` + m.items.map(rowHtml).join('');
    document.body.appendChild(drop);
    const r = top.getBoundingClientRect();
    drop.style.top = `${r.bottom + 2}px`;
    drop.style.left = `${Math.max(4, Math.min(r.left, window.innerWidth - drop.offsetWidth - 4))}px`;
    drop.addEventListener('click', (e) => {
      const b = e.target.closest('.tm-item'); if (!b || b.disabled) return;
      const it = m.items[b.dataset.n];
      if (it.sub) openFly(it); else pick(it);
    });
    drop.addEventListener('mouseover', (e) => {
      const b = e.target.closest('.tm-item:not(:disabled)'); if (!b) return;
      mark(drop, b);
      const it = m.items[b.dataset.n];
      if (it.sub) openFly(it); else closeFly();
    });
    focusRow(0);
  }
  function pick(it) { close(); it.do(); }
  function step(dir) {
    let i = openAt;
    do { i = (i + dir + MENUS.length) % MENUS.length; } while (MENUS[i].do);
    show(i);
  }

  function onKey(e) {
    // Alt + the underlined letter of the top bar, from any screen
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && /^Key[A-Z]$/.test(e.code) && bar && bar.getClientRects().length) {
      const i = MENUS.findIndex((m) => `Key${m.key}` === e.code);
      if (i >= 0 && !document.querySelector('.modal-backdrop:not(.hidden)')) {
        // on a voucher, Profit & Loss or a printable report, Alt + P prints that screen (their own handlers)
        const view = (typeof appState !== 'undefined' && appState.currentView) || ''; // eslint-disable-line no-undef
        if (MENUS[i].key === 'P' && (view === 'view-voucher' || view === 'view-profit-loss' || (window.RREFinReports && window.RREFinReports.current()))) return;
        e.preventDefault(); e.stopImmediatePropagation();
        if (openAt === i) close(); else show(i);
        return;
      }
    }
    if (!drop) return;
    if (e.ctrlKey || e.altKey || e.metaKey || /^F\d/.test(e.key)) { close(); return; }
    if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
    e.preventDefault(); e.stopImmediatePropagation(); // while a menu is open the keys belong to it
    if (e.key === 'Escape') return fly ? closeFly() : close();
    if (e.key === 'ArrowDown') return focusRow(1);
    if (e.key === 'ArrowUp') return focusRow(-1);
    const items = fly ? fly.it.sub : MENUS[openAt].items;
    const onRow = (fly ? fly.el : drop).querySelector('.tm-item.on');
    const marked = onRow && items[onRow.dataset.n];
    const choose = (it) => (it.sub ? openFly(it) : pick(it));
    if (e.key === 'ArrowRight') return marked && marked.sub ? openFly(marked) : step(1);
    if (e.key === 'ArrowLeft') return fly ? closeFly() : step(-1);
    if (e.key === 'Enter') return marked ? choose(marked) : undefined;
    const it = items.find((x) => x.k === e.key.toLowerCase());
    if (it && !isOff(it)) { if (it.sub) mark(drop, rowOf(drop, it, items)); choose(it); }
    return undefined;
  }

  const CSS = `
    #rre-topmenu{display:flex;align-items:stretch;gap:2px;padding:2px 10px;background:#12263a;border-bottom:1px solid rgba(148,163,184,.25);overflow-x:auto;scrollbar-width:none}
    #rre-topmenu .tm-top{display:flex;align-items:baseline;gap:5px;padding:4px 12px;border-radius:6px;color:#e2e8f0;font-size:12px;font-weight:600;white-space:nowrap;background:transparent;border:0;cursor:pointer}
    #rre-topmenu .tm-top b{color:#fbbf24;font-weight:800;text-decoration:underline;text-underline-offset:2px}
    #rre-topmenu .tm-top:hover,#rre-topmenu .tm-top.on{background:rgba(148,163,184,.22);color:#fff}
    #rre-topmenu-drop,#rre-topmenu-fly{position:fixed;z-index:9000;min-width:260px;max-height:80vh;overflow-y:auto;background:#fff;color:#0f172a;border:1px solid #94a3b8;border-radius:8px;box-shadow:0 12px 30px rgba(2,6,23,.35);padding-bottom:6px;font-size:12px}
    #rre-topmenu-drop .tm-title{background:#1f3a52;color:#fff;font-weight:700;text-align:center;padding:6px;border-radius:7px 7px 0 0}
    #rre-topmenu-drop .tm-head{padding:9px 14px 3px;font-size:10px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#64748b}
    #rre-topmenu-drop .tm-item,#rre-topmenu-fly .tm-item{display:flex;width:100%;justify-content:space-between;align-items:center;gap:18px;padding:6px 14px 6px 22px;background:transparent;border:0;text-align:left;color:#0f172a;font-size:12px;cursor:pointer}
    #rre-topmenu-drop .tm-item.on,#rre-topmenu-fly .tm-item.on{background:#fde68a}
    #rre-topmenu-drop .tm-item:disabled,#rre-topmenu-fly .tm-item:disabled{color:#a3aab5;cursor:default;background:transparent}
    #rre-topmenu-drop .tm-item u,#rre-topmenu-fly .tm-item u{color:#1d4ed8;text-underline-offset:2px}
    #rre-topmenu-drop .tm-item:disabled u,#rre-topmenu-fly .tm-item:disabled u{color:inherit}
    #rre-topmenu-drop .tm-item em,#rre-topmenu-fly .tm-item em{font-style:normal;font-size:10px;color:#64748b}
    #rre-topmenu-fly{min-width:220px;padding:6px 0}
    @media print{#rre-topmenu,#rre-topmenu-drop,#rre-topmenu-fly{display:none!important}}`;

  // ------------------------------------------------------------------------ Repair, Migrate, All Exceptions
  const BTN = 'px-3 py-1.5 rounded font-bold text-white';
  function modal() {
    let m = $('dataToolsModal');
    if (m) return m;
    m = document.createElement('div');
    m.id = 'dataToolsModal'; m.className = 'modal-backdrop hidden';
    m.innerHTML = `
      <div class="bg-white rounded-xl shadow-2xl w-full border border-slate-300 overflow-hidden text-xs" style="max-width:640px">
        <div class="bg-[#1f3a52] text-white px-5 py-3 font-bold flex justify-between items-center"><span id="dt-title"></span><button type="button" id="dt-close" class="text-slate-300 hover:text-white" aria-label="Close">✕</button></div>
        <div id="dt-body" class="p-5 space-y-3 overflow-y-auto text-slate-700" style="max-height:75vh"></div>
      </div>`;
    document.body.appendChild(m);
    m.addEventListener('click', (e) => { if (e.target === m) m.classList.add('hidden'); });
    $('dt-close').addEventListener('click', () => m.classList.add('hidden'));
    return m;
  }
  const error = (e) => `<div class="border border-rose-300 bg-rose-50 text-rose-900 rounded-lg p-2.5">${esc(e.message)}</div>`;

  async function showExceptions() {
    const body = $('dt-body');
    body.innerHTML = 'Checking the books…';
    let d;
    try { d = await call('/backup/company/tools/exceptions'); } catch (e) { body.innerHTML = error(e); return; }
    if (!d.total) { body.innerHTML = '<div class="border border-emerald-300 bg-emerald-50 text-emerald-900 rounded-lg p-3"><b>No exceptions found.</b> All vouchers balance, no number is used twice and no entry is missing its ledger.</div>'; return; }
    body.innerHTML = `<div><b>${d.total} ${d.total === 1 ? 'thing needs' : 'things need'} your attention.</b> Nothing has been changed.</div>` + d.groups.map((g) => `
      <div class="border border-slate-200 rounded-lg p-3 space-y-1.5" data-group="${esc(g.key)}">
        <div class="font-bold text-slate-900">${esc(g.title)} (${g.count})</div>
        <div class="text-[10px] text-slate-500">${esc(g.fix)}</div>
        ${g.items.map((it) => `<div class="flex items-center justify-between border-t border-slate-100 pt-1"><span>${esc(it.text)}</span>${it.voucher_id && !/^(missing-ledger)$/.test(g.key) ? `<button type="button" data-voucher="${Number(it.voucher_id)}" class="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-200 hover:bg-slate-300 text-slate-700">Open</button>` : ''}</div>`).join('')}
        ${g.count > g.items.length ? `<div class="text-[10px] text-slate-500">…and ${g.count - g.items.length} more</div>` : ''}
      </div>`).join('');
    body.querySelectorAll('[data-voucher]').forEach((b) => b.addEventListener('click', () => {
      $('dataToolsModal').classList.add('hidden');
      window.openVoucherForAlter(Number(b.dataset.voucher));
    }));
  }

  function showRepair() {
    const body = $('dt-body');
    body.innerHTML = `
      <p>Repair checks the database of the company that is open now and rebuilds its indexes. Use it if screens open slowly, a report looks incomplete, or the computer lost power.</p>
      <ul class="list-disc pl-5 space-y-1"><li>A backup of the company is taken first.</li><li><b>No voucher, ledger or other entry is deleted or changed.</b></li><li>If an entry itself is wrong, it is listed for you to correct.</li></ul>
      <div class="flex justify-end"><button type="button" id="dt-repair" class="${BTN} bg-blue-600 hover:bg-blue-700">Back up and repair</button></div>
      <div id="dt-result" class="space-y-2"></div>`;
    $('dt-repair').addEventListener('click', async () => {
      const b = $('dt-repair'), out = $('dt-result');
      b.disabled = true; b.textContent = 'Repairing… please wait'; out.innerHTML = '';
      try {
        const r = await call('/backup/company/tools/repair', { confirm: true });
        out.innerHTML = `<div class="border rounded-lg p-3 space-y-1 ${r.ok ? 'border-emerald-300 bg-emerald-50 text-emerald-900' : 'border-rose-300 bg-rose-50 text-rose-900'}">
          <div class="font-bold">${r.ok ? 'Repair finished.' : 'The database is damaged and could not be fully repaired. Restore the latest backup from Data > Backup & Restore.'}</div>
          ${r.steps.map((s) => `<div>${s.ok ? '✓' : '⚠'} ${esc(s.text)}</div>`).join('')}
          <div>${r.safety.verified ? 'Backup taken first' : 'The files were copied first, as they were'}: <span class="font-mono break-all">${esc(r.safety.filename)}</span></div>
        </div>${r.exceptions ? `<button type="button" id="dt-see" class="${BTN} bg-amber-600 hover:bg-amber-700">Show All Exceptions</button>` : ''}`;
        if ($('dt-see')) $('dt-see').addEventListener('click', () => tools('exceptions'));
      } catch (e) { out.innerHTML = error(e); }
      b.disabled = false; b.textContent = 'Back up and repair';
    });
  }

  async function showMigrate() {
    const body = $('dt-body');
    body.innerHTML = 'Please wait…';
    let s;
    try { s = await call('/backup/company/tools/migrate'); } catch (e) { body.innerHTML = error(e); return; }
    body.innerHTML = `
      <div class="border border-slate-200 rounded-lg p-3 bg-slate-50">The company that is open now ${s.pending ? `has <b>${s.pending}</b> data updates waiting. They are applied when RRE Tally is restarted.` : '<b>is up to date with this version of RRE Tally</b>. There is nothing to migrate in it.'}</div>
      <div class="font-bold text-slate-900">Bring in a company from an older RRE Tally, or from another computer</div>
      <p>Choose that company's <span class="font-mono">company.db</span> file. It is checked, and you are shown what is in it before anything is added. The file you choose is not modified.</p>
      <input id="dt-path" class="hidden w-full border border-slate-300 rounded p-1.5 bg-white font-mono" placeholder="E:\\Old RRE Tally\\data\\100000\\company.db">
      <div class="flex justify-end"><button type="button" id="dt-migrate" class="${BTN} bg-blue-600 hover:bg-blue-700">Choose the company file…</button></div>
      <div id="dt-result"></div>`;
    $('dt-migrate').addEventListener('click', async () => {
      const out = $('dt-result'), box = $('dt-path');
      out.innerHTML = '';
      try {
        let file = box.value.trim();
        if (box.classList.contains('hidden')) {
          const p = await call('/backup/company/pick', { kind: 'open-db' });
          if (p.supported) { if (!p.path) return; file = p.path; } else { box.classList.remove('hidden'); box.focus(); $('dt-migrate').textContent = 'Check this file'; return; }
        }
        if (!file) { out.innerHTML = error(new Error('Type the full path of the company.db file.')); return; }
        const r = await call('/backup/company/tools/migrate', { file });
        $('dataToolsModal').classList.add('hidden');
        window.RREBackup.restoreFile(r.file);
      } catch (e) { out.innerHTML = error(e); }
    });
  }

  function tools(which) {
    const m = modal();
    $('dt-title').textContent = { repair: 'Repair', migrate: 'Migrate', exceptions: 'All Exceptions' }[which];
    m.classList.remove('hidden');
    ({ repair: showRepair, migrate: showMigrate, exceptions: showExceptions })[which]();
  }

  function init() {
    const header = $('header-ribbon');
    if (!header || $('rre-topmenu')) return;
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    bar = document.createElement('nav');
    bar.id = 'rre-topmenu';
    bar.setAttribute('aria-label', 'Main menu');
    bar.innerHTML = MENUS.map((m, i) => `<button type="button" class="tm-top" data-i="${i}" title="${m.key === 'F1' ? 'F1' : `Alt+${m.key}`}" ${m.do ? '' : 'aria-haspopup="menu"'}><b>${m.key}</b><span>${esc(m.name)}</span></button>`).join('');
    header.insertBefore(bar, header.firstChild);
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('.tm-top'); if (!b) return;
      const i = Number(b.dataset.i);
      if (openAt === i) close(); else show(i);
      b.blur();
    });
    bar.addEventListener('mouseover', (e) => {
      const b = e.target.closest('.tm-top'); if (!b || openAt < 0) return;
      const i = Number(b.dataset.i);
      if (i !== openAt && !MENUS[i].do) show(i);
    });
    document.addEventListener('mousedown', (e) => { if (drop && !drop.contains(e.target) && !bar.contains(e.target) && !(fly && fly.el.contains(e.target))) close(); }, true);
    window.addEventListener('resize', close);
  }

  window.addEventListener('keydown', onKey, true);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  window.RREMenu = { close, tools };
})();
