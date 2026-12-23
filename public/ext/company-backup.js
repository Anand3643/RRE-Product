/**
 * RRE Tally — Backup & Restore screen: company-wise backups, one-click restore, automatic backup settings, crash-recovery notice.
 * Talks to /api/backup/company (modules/backup/companyBackupApi.js). Opened from the top bar, the dashboard, Companies and the Data menu.
 */
(function () {
  'use strict';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const base = () => `${typeof API_BASE !== 'undefined' ? API_BASE : '/api'}/backup/company`; // eslint-disable-line no-undef
  const $ = (id) => document.getElementById(id);
  let data = null;      // the last overview from the server
  let flow = null;      // the restore in progress: { id | file, password, preview }

  async function call(path, body, method) {
    const res = await fetch(base() + path, body === undefined && !method ? {} : { method: method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.success === false) throw Object.assign(new Error(j.error || `Request failed (${res.status})`), { code: j.code });
    return j.data;
  }
  const size = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(2)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  const when = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); };

  const BTN = 'px-3 py-1.5 rounded font-bold text-white';
  const SMALL = 'px-2 py-0.5 rounded text-[10px] font-bold';
  const INPUT = 'border border-slate-300 rounded p-1.5 bg-white';
  const STATUS = { verified: ['Verified', 'bg-emerald-100 text-emerald-800'], failed: ['Failed', 'bg-rose-100 text-rose-800'], pending: ['Pending', 'bg-amber-100 text-amber-800'] };

  function message(html, kind) {
    const el = $('cb-msg'); if (!el) return;
    const cls = { ok: 'bg-emerald-50 border-emerald-300 text-emerald-900', error: 'bg-rose-50 border-rose-300 text-rose-900', info: 'bg-slate-50 border-slate-300 text-slate-700' }[kind || 'info'];
    el.className = html ? `border rounded-lg p-2.5 ${cls}` : 'hidden';
    el.innerHTML = html || '';
    if (html) el.scrollIntoView({ block: 'nearest' });
  }

  function build() {
    const m = document.createElement('div');
    m.id = 'companyBackupModal'; m.className = 'modal-backdrop hidden';
    m.innerHTML = `
      <div class="bg-white rounded-xl shadow-2xl w-full border border-slate-300 overflow-hidden text-xs" style="max-width:980px">
        <div class="bg-[#1f3a52] text-white px-5 py-3 font-bold flex justify-between items-center"><span>Backup &amp; Restore</span><button type="button" id="cb-close" class="text-slate-300 hover:text-white" aria-label="Close">✕</button></div>
        <div class="p-5 space-y-3 overflow-y-auto" style="max-height:78vh">
          <div id="cb-recovery" class="hidden"></div>
          <div id="cb-warnings" class="hidden"></div>
          <div id="cb-msg" class="hidden"></div>

          <div id="cb-main" class="space-y-3">
            <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div class="border border-slate-200 rounded-lg p-3 bg-slate-50 space-y-2">
                <div class="font-bold text-slate-800">Create backup</div>
                <label class="block text-[10px] text-slate-500">Company
                  <select id="cb-company" class="w-full ${INPUT} text-xs text-slate-900"></select></label>
                <label class="flex items-center space-x-2 text-slate-700"><input type="checkbox" id="cb-encrypt"><span>Protect this backup with a password</span></label>
                <div id="cb-pass-row" class="hidden space-y-1.5">
                  <input id="cb-pass" type="password" autocomplete="new-password" placeholder="Password (6 or more characters)" class="w-full ${INPUT}">
                  <input id="cb-pass2" type="password" autocomplete="new-password" placeholder="Type the password again" class="w-full ${INPUT}">
                  <div class="text-[10px] text-amber-800">The password is not stored anywhere. If it is forgotten, this backup cannot be opened by anyone.</div>
                </div>
                <div id="cb-dest-row" class="hidden">
                  <label class="block text-[10px] text-slate-500">Save as (leave empty for the backup folder)
                    <input id="cb-dest" class="w-full ${INPUT} font-mono text-slate-900" placeholder="E:\\RRE Backups\\backup.zip"></label>
                </div>
                <button type="button" id="cb-create" class="${BTN} bg-emerald-600 hover:bg-emerald-700">Create backup…</button>
              </div>
              <div class="border border-slate-200 rounded-lg p-3 bg-slate-50 space-y-2">
                <div class="font-bold text-slate-800">Restore a company</div>
                <p class="text-slate-600">Choose a backup file, for example from a USB drive or another computer. It is checked first, and you see whose backup it is before anything changes.</p>
                <div id="cb-file-row" class="hidden"><input id="cb-file" class="w-full ${INPUT} font-mono" placeholder="E:\\RRE_Backup_ABC_Traders_2026-12-16_1100.zip"></div>
                <input id="cb-file-upload" type="file" accept=".zip,.bak" class="hidden">
                <button type="button" id="cb-restore-file" class="${BTN} bg-amber-600 hover:bg-amber-700">Restore from a backup file…</button>
              </div>
            </div>

            <div id="cb-local-panel" class="space-y-3">
            <div class="flex items-center justify-between">
              <div class="font-bold text-slate-800">Backups</div>
              <div class="space-x-1.5">
                <label class="text-slate-600">Show <select id="cb-filter" class="border border-slate-300 rounded p-1 bg-white"><option value="">All companies</option></select></label>
                <button type="button" id="cb-open-root" class="${SMALL} bg-slate-200 hover:bg-slate-300 text-slate-700">Open backup folder</button>
                <button type="button" id="cb-refresh" class="${SMALL} bg-slate-200 hover:bg-slate-300 text-slate-700">Refresh</button>
              </div>
            </div>
            <div class="border border-slate-200 rounded-lg overflow-auto" style="max-height:300px">
              <table class="w-full text-left">
                <thead class="bg-slate-100 text-slate-600 text-[10px] uppercase">
                  <tr><th class="p-2">Company</th><th class="p-2">Date and time</th><th class="p-2">Type</th><th class="p-2 text-right">Size</th><th class="p-2">Status</th><th class="p-2">Location</th><th class="p-2 text-right">Actions</th></tr>
                </thead>
                <tbody id="cb-rows" class="divide-y divide-slate-100"></tbody>
              </table>
            </div>

            <details class="border border-slate-200 rounded-lg p-3" id="cb-auto">
              <summary class="font-bold text-slate-800 cursor-pointer">Configure automatic backup</summary>
              <div class="mt-3 grid grid-cols-1 md:grid-cols-2 gap-3">
                <div class="space-y-1.5 text-slate-700">
                  <div class="font-bold">When</div>
                  ${[['onClose', 'When a company is closed'], ['every30', 'Every 30 minutes while there are new entries'], ['hourly', 'Every hour while there are new entries'], ['daily', 'Once a day'],
    ['beforeUpdate', 'Before an application update'], ['beforeMigration', 'Before a database update'], ['beforeRepair', 'Before a company reset or repair']]
    .map(([k, t]) => `<label class="flex items-center space-x-2"><input type="checkbox" data-auto="${k}"><span>${t}</span></label>`).join('')}
                </div>
                <div class="space-y-2 text-slate-700" id="cb-auto-where">
                  <div class="font-bold">Where</div>
                  <label class="block text-[10px] text-slate-500">Automatic backups on this computer
                    <span class="flex space-x-1"><input id="cb-local" class="flex-1 ${INPUT} font-mono text-slate-900"><button type="button" data-pick="cb-local" class="${SMALL} bg-slate-200 text-slate-700">Choose…</button></span></label>
                  <label class="block text-[10px] text-slate-500">Also copy them to (another drive, USB drive, external SSD or network folder)
                    <span class="flex space-x-1"><input id="cb-external" class="flex-1 ${INPUT} font-mono text-slate-900" placeholder="Not set"><button type="button" data-pick="cb-external" class="${SMALL} bg-slate-200 text-slate-700">Choose…</button></span></label>
                  <div class="font-bold pt-1">How many to keep, per company</div>
                  <div class="flex space-x-2">
                    ${[['daily', 'Daily'], ['weekly', 'Weekly'], ['monthly', 'Monthly']].map(([k, t]) => `<label class="text-[10px] text-slate-500">${t}<input type="number" min="1" max="999" data-keep="${k}" class="block w-20 ${INPUT} text-slate-900"></label>`).join('')}
                  </div>
                  <div class="text-[10px] text-slate-500">Manual backups are never deleted automatically.</div>
                </div>
              </div>
              <button type="button" id="cb-save" class="mt-3 ${BTN} bg-blue-600 hover:bg-blue-700">Save settings</button>
            </details>
            </div>

            <div id="cb-cloud-panel" class="hidden border border-slate-200 rounded-lg p-4 bg-slate-50 space-y-3">
              <div class="font-bold text-slate-800 text-sm">Cloud Database Backup</div>
              <p class="text-slate-600">This installation stores all books in your central PostgreSQL database. Download a verified, SHA-256 checksummed snapshot (<span class="font-mono">.json.gz</span>) directly to your device.</p>
              <div class="flex flex-wrap items-end gap-2">
                <label class="block text-[10px] text-slate-500">Scope
                  <select id="cb-cloud-company" class="${INPUT} text-xs text-slate-900 min-w-[240px]"></select></label>
                <button type="button" id="cb-cloud-download" class="${BTN} bg-emerald-600 hover:bg-emerald-700">Download Cloud Backup (.json.gz)</button>
              </div>
            </div>

            <div id="cb-sheets-panel" class="border border-slate-200 rounded-lg p-4 bg-slate-50 space-y-2.5">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div class="font-bold text-slate-800 text-sm">Google Sheets Sync</div>
                  <div id="cb-gs-status" class="text-[11px] text-slate-600">Checking configuration…</div>
                </div>
                <div class="flex flex-wrap items-center gap-1.5">
                  <button type="button" id="cb-gs-sync" class="${BTN} bg-emerald-600 hover:bg-emerald-700 hidden">Sync Now</button>
                  <button type="button" id="cb-gs-test" class="${SMALL} bg-slate-200 hover:bg-slate-300 text-slate-700 hidden">Test Connection</button>
                  <a id="cb-gs-open" href="#" target="_blank" rel="noopener noreferrer" class="${SMALL} bg-slate-200 hover:bg-slate-300 text-slate-700 hidden">Open Sheet</a>
                </div>
              </div>
              <details id="cb-gs-cfg" class="text-slate-700">
                <summary class="font-semibold cursor-pointer text-[11px] text-slate-700">Configure Google Sheet &amp; Service Account</summary>
                <div class="mt-2 space-y-2">
                  <label class="block text-[10px] text-slate-500">Google Sheet ID or URL
                    <input id="cb-gs-id" class="w-full ${INPUT} font-mono text-slate-900" placeholder="13sTO7... or https://docs.google.com/spreadsheets/d/.../edit"></label>
                  <label class="block text-[10px] text-slate-500">Service Account JSON key (saved privately on this server, leave blank to keep existing key)
                    <textarea id="cb-gs-json" rows="3" class="w-full ${INPUT} font-mono text-[10px] text-slate-900" placeholder='{"type":"service_account","client_email":"...","private_key":"..."}'></textarea></label>
                  <label class="flex items-center space-x-2 text-slate-700"><input type="checkbox" id="cb-gs-auto"><span>Auto-sync tabs (Summary, Users, Companies, Login History, Ledgers, Stock, Vouchers, Entries, Quotations) after every save or sign-in</span></label>
                  <div class="flex flex-wrap items-center gap-2">
                    <button type="button" id="cb-gs-save" class="${BTN} bg-blue-600 hover:bg-blue-700">Save &amp; Connect</button>
                    <button type="button" id="cb-gs-clear" class="${SMALL} bg-rose-100 hover:bg-rose-200 text-rose-800 hidden">Disconnect</button>
                  </div>
                </div>
              </details>
            </div>

            <details class="border border-slate-200 rounded-lg p-3">
              <summary class="font-bold text-slate-800 cursor-pointer">How to back up and restore</summary>
              <div class="mt-2 space-y-2 text-slate-700">
                <p><b>To back up:</b> choose the company, press <b>Create backup</b> and pick where to save the file. One file holds that one company: ledgers, vouchers, bills, GST, stock, quotations, settings and attached documents.</p>
                <p><b>To be safe if this computer fails or Windows is reinstalled:</b> keep a copy on a USB drive, another disk or a network folder. A backup that is only on this computer is lost with it.</p>
                <p><b>To restore:</b> press <b>Restore from a backup file</b>, choose the file, check the company name and date, and confirm. The books as they are now are backed up first, so a restore can itself be undone.</p>
                <p><b>On a new computer:</b> install RRE Tally, copy the backup file over, and use <b>Restore from a backup file</b>.</p>
                <p><b>After a crash or power cut:</b> everything you had saved is kept. A voucher you were typing and had not yet saved cannot be recovered.</p>
              </div>
            </details>
          </div>

          <div id="cb-flow" class="hidden"></div>
        </div>
      </div>`;
    document.body.appendChild(m);
    m.addEventListener('click', (e) => { if (e.target === m) m.classList.add('hidden'); });
    $('cb-close').addEventListener('click', () => m.classList.add('hidden'));
    $('cb-encrypt').addEventListener('change', () => $('cb-pass-row').classList.toggle('hidden', !$('cb-encrypt').checked));
    $('cb-create').addEventListener('click', create);
    $('cb-restore-file').addEventListener('click', restoreFromFile);
    $('cb-file-upload').addEventListener('change', onUploadSelected);
    $('cb-cloud-download').addEventListener('click', downloadCloudBackup);
    $('cb-gs-save').addEventListener('click', saveSheetsConfig);
    $('cb-gs-test').addEventListener('click', testSheets);
    $('cb-gs-sync').addEventListener('click', syncSheets);
    $('cb-gs-clear').addEventListener('click', clearSheetsConfig);
    $('cb-refresh').addEventListener('click', () => { message(''); load(); });
    $('cb-filter').addEventListener('change', renderRows);
    $('cb-open-root').addEventListener('click', () => openFolder(null));
    $('cb-save').addEventListener('click', saveSettings);
    m.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', async () => {
      try { const r = await call('/pick', { kind: 'folder' }); if (r.supported && r.path) $(b.dataset.pick).value = r.path; else if (!r.supported) $(b.dataset.pick).focus(); } catch (e) { message(esc(e.message), 'error'); }
    }));
    $('cb-rows').addEventListener('click', onRowAction);
    return m;
  }

  async function load() {
    try { data = await call(''); } catch (e) { message(esc(e.message), 'error'); return; }
    if (!data.available) { $('cb-main').classList.add('hidden'); message(esc(data.reason), 'info'); return; }
    const isCloud = !!data.cloud;
    const topGrid = $('cb-create') && $('cb-create').closest('.grid');
    if (topGrid) topGrid.classList.toggle('hidden', isCloud);
    $('cb-local-panel').classList.toggle('hidden', isCloud);
    $('cb-cloud-panel').classList.toggle('hidden', !isCloud);
    if (isCloud) {
      const csel = $('cb-cloud-company');
      const opts = data.companies.length > 1 ? '<option value="">All companies</option>' : '';
      csel.innerHTML = opts + data.companies.map((c) => `<option value="${esc(c.number)}">${esc(c.name)} (${esc(c.number)})${c.active ? ' — open now' : ''}</option>`).join('');
      if (data.companies.length === 1) csel.value = data.companies[0].number;
      renderNotices();
      loadSheetsStatus();
      return;
    }
    const sel = $('cb-company'), keep = sel.value;
    sel.innerHTML = data.companies.map((c) => `<option value="${esc(c.number)}">${esc(c.name)}${c.active ? ' (open now)' : ''}</option>`).join('');
    sel.value = data.companies.some((c) => c.number === keep) ? keep : data.active;
    const f = $('cb-filter'), fk = f.value;
    const names = [...new Set(data.backups.map((b) => b.company))].sort();
    f.innerHTML = '<option value="">All companies</option>' + names.map((n) => `<option>${esc(n)}</option>`).join('');
    f.value = names.includes(fk) ? fk : '';
    $('cb-dest-row').classList.toggle('hidden', data.desktop || !data.local);
    $('cb-file-row').classList.toggle('hidden', data.desktop || !data.local);
    $('cb-open-root').classList.toggle('hidden', !data.local);
    $('cb-auto-where').classList.toggle('hidden', !data.local);
    const s = data.settings;
    document.querySelectorAll('#companyBackupModal [data-auto]').forEach((c) => { c.checked = !!s.auto[c.dataset.auto]; });
    document.querySelectorAll('#companyBackupModal [data-keep]').forEach((c) => { c.value = s.retention[c.dataset.keep]; });
    $('cb-local').value = s.localDir; $('cb-external').value = s.externalDir;
    renderRows();
    renderNotices();
    loadSheetsStatus();
  }

  async function loadSheetsStatus() {
    const st = $('cb-gs-status'); if (!st) return;
    try {
      const s = await call('/sheets/status');
      $('cb-gs-id').value = s.sheetId || '';
      $('cb-gs-auto').checked = !!s.autoSync;
      $('cb-gs-sync').classList.toggle('hidden', !s.configured);
      $('cb-gs-test').classList.toggle('hidden', !s.configured);
      $('cb-gs-clear').classList.toggle('hidden', s.source !== 'saved');
      const openLink = $('cb-gs-open');
      openLink.classList.toggle('hidden', !s.sheetUrl);
      if (s.sheetUrl) openLink.href = s.sheetUrl;
      if (!s.configured) {
        st.textContent = 'Not configured. Expand settings below to connect a Google Sheet.';
      } else {
        const last = s.lastSync && s.lastSync.at
          ? (s.lastSync.ok ? `Last synced ${when(s.lastSync.at)}` : `Last sync error: ${s.lastSync.error}`)
          : 'Ready to sync';
        st.innerHTML = `Connected as <span class="font-mono">${esc(s.clientEmail)}</span> · ${esc(last)}`;
      }
    } catch (e) { st.textContent = 'Google Sheets status unavailable.'; }
  }

  async function saveSheetsConfig() {
    message('');
    const btn = $('cb-gs-save');
    try {
      await busy(btn, 'Saving…', async () => {
        await call('/sheets/config', {
          sheetId: $('cb-gs-id').value.trim(),
          serviceAccountJson: $('cb-gs-json').value.trim(),
          autoSync: $('cb-gs-auto').checked
        });
        const t = await call('/sheets/test', {});
        $('cb-gs-json').value = '';
        await loadSheetsStatus();
        message(`<b>Google Sheet connected:</b> ${esc(t.title)} (${esc(t.tabs.join(', '))})`, 'ok');
      });
    } catch (e) { message(esc(e.message), 'error'); await loadSheetsStatus(); }
  }

  async function testSheets() {
    message('');
    try {
      const t = await busy($('cb-gs-test'), 'Testing…', () => call('/sheets/test', {}));
      await loadSheetsStatus();
      message(`<b>Connection OK:</b> "${esc(t.title)}" (${t.tabs.length} tab(s)).`, 'ok');
    } catch (e) { message(esc(e.message), 'error'); }
  }

  async function syncSheets() {
    message('');
    try {
      const r = await busy($('cb-gs-sync'), 'Syncing…', () => call('/sheets/sync', {}));
      await loadSheetsStatus();
      const c = r.counts || {};
      message(`<b>Synced to "${esc(r.title)}":</b> ${c.users || 0} users, ${c.ledgers || 0} ledgers, ${c.stock_items || 0} items, ${c.vouchers || 0} vouchers, ${c.quotations || 0} quotations.`, 'ok');
    } catch (e) { message(esc(e.message), 'error'); await loadSheetsStatus(); }
  }

  async function clearSheetsConfig() {
    if (!window.confirm('Disconnect this Google Sheet from RRE Entries? (Your Google Sheet data is kept.)')) return;
    try {
      await call('/sheets/config', undefined, 'DELETE');
      $('cb-gs-json').value = '';
      await loadSheetsStatus();
      message('Google Sheet disconnected.', 'info');
    } catch (e) { message(esc(e.message), 'error'); }
  }

  function renderNotices() {
    const w = $('cb-warnings');
    w.className = data.warnings.length ? 'border border-amber-300 bg-amber-50 text-amber-900 rounded-lg p-2.5 space-y-1' : 'hidden';
    w.innerHTML = data.warnings.map((x) => `<div>⚠ ${esc(x)}</div>`).join('');
    const r = $('cb-recovery'), rec = data.recovery;
    if (!rec) { r.className = 'hidden'; r.innerHTML = ''; return; }
    const sick = rec.companies.filter((c) => !c.ok);
    const latest = data.backups.find((b) => b.status === 'verified');
    r.className = `border rounded-lg p-3 space-y-1.5 ${sick.length ? 'border-rose-300 bg-rose-50 text-rose-900' : 'border-blue-300 bg-blue-50 text-blue-900'}`;
    r.innerHTML = `<div class="font-bold">RRE Tally was not closed properly last time${rec.last_seen ? ` (it was last running on ${esc(when(rec.last_seen))})` : ''}.</div>
      ${sick.length
    ? `<div>These companies did not pass the database check. Do not enter anything in them; restore their latest backup below. Their files have not been deleted.</div><ul class="list-disc pl-5">${sick.map((c) => `<li><b>${esc(c.name || c.number)}</b>: ${esc(c.error)}</li>`).join('')}</ul>`
    : '<div>Your company data was checked and is in order. <b>Everything that had been saved is here.</b></div>'}
      <div>A voucher or form that was being typed and had not been saved cannot be recovered. Please check your last entries in the Day Book.</div>
      ${latest ? `<div>Latest verified backup: ${esc(latest.company)}, ${esc(when(latest.created_at))}.</div>` : ''}
      <button type="button" id="cb-dismiss" class="${BTN} bg-slate-600 hover:bg-slate-700">OK, I have seen this</button>`;
    $('cb-dismiss').addEventListener('click', async () => { try { await call('/recovery/dismiss', {}); data.recovery = null; renderNotices(); } catch (e) { message(esc(e.message), 'error'); } });
  }

  function renderRows() {
    const only = $('cb-filter').value;
    const rows = data.backups.filter((b) => !only || b.company === only);
    $('cb-rows').innerHTML = rows.length ? rows.map((b) => {
      const [label, cls] = STATUS[b.status] || STATUS.pending;
      return `<tr data-id="${esc(b.id)}" class="hover:bg-slate-50">
        <td class="p-2 font-bold text-slate-900">${esc(b.company)}</td>
        <td class="p-2 whitespace-nowrap">${esc(when(b.created_at))}</td>
        <td class="p-2">${esc(b.type_label)}${b.encrypted ? ' 🔒' : ''}</td>
        <td class="p-2 text-right whitespace-nowrap">${esc(size(b.size))}</td>
        <td class="p-2"><span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${cls}" title="${esc(b.error || '')}">${label}</span></td>
        <td class="p-2 text-slate-500 break-all" style="max-width:220px" title="${esc(b.file)}">${esc(b.folder)}</td>
        <td class="p-2 text-right whitespace-nowrap space-x-1">
          <button type="button" data-act="restore" class="${SMALL} bg-amber-600 hover:bg-amber-700 text-white">Restore</button>
          <button type="button" data-act="verify" class="${SMALL} bg-slate-200 hover:bg-slate-300 text-slate-700">Verify</button>
          <button type="button" data-act="folder" class="${SMALL} bg-slate-200 hover:bg-slate-300 text-slate-700${data.local ? '' : ' hidden'}">Open folder</button>
          <button type="button" data-act="export" class="${SMALL} bg-slate-200 hover:bg-slate-300 text-slate-700">${data.desktop ? 'Export' : 'Download'}</button>
          <button type="button" data-act="delete" class="${SMALL} bg-rose-100 hover:bg-rose-200 text-rose-800">Delete</button>
        </td></tr>`;
    }).join('') : '<tr><td colspan="7" class="p-4 text-center text-slate-400">No backups yet.</td></tr>';
  }

  async function busy(btn, text, fn) {
    const old = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = text; }
    try { return await fn(); } finally { if (btn) { btn.disabled = false; btn.textContent = old; } }
  }

  async function create() {
    message('');
    const company = $('cb-company').value;
    let password = null;
    if ($('cb-encrypt').checked) {
      password = $('cb-pass').value;
      if (password.length < 6) return message('The backup password must be at least 6 characters.', 'error');
      if (password !== $('cb-pass2').value) return message('The two passwords are not the same.', 'error');
    }
    let dest = null;
    try {
      if (data.desktop && data.local) {
        const r = await call('/pick', { kind: 'save', suggested: data.companies.find((c) => c.number === company).suggested });
        if (!r.path) return undefined; // the person pressed Cancel
        dest = r.path;
      } else dest = $('cb-dest').value.trim() || null;
      const r = await busy($('cb-create'), 'Backing up…', () => call('/create', { company, dest, password }));
      $('cb-pass').value = ''; $('cb-pass2').value = ''; $('cb-encrypt').checked = false; $('cb-pass-row').classList.add('hidden');
      await load();
      message(`<b>Backup created and verified.</b><br>File: <span class="font-mono break-all">${esc(r.filename)}</span><br>Company: ${esc(r.company.name)}<br>Date and time: ${esc(when(r.created_at))}<br>Size: ${esc(size(r.size))}${r.encrypted ? '<br>Protected with your password.' : ''}<br>Saved in: <span class="font-mono break-all">${esc(r.file)}</span>`, 'ok');
    } catch (e) { message(`<b>The backup was not made.</b> ${esc(e.message)}`, 'error'); }
    return undefined;
  }

  async function restoreFromFile() {
    message('');
    if (data.desktop) {
      try { const r = await call('/pick', { kind: 'open' }); if (!r.path) return; startRestore({ file: r.path }); } catch (e) { message(esc(e.message), 'error'); }
      return;
    }
    if (data.local) {
      const file = $('cb-file').value.trim();
      if (!file) return message('Type the full path of the backup file.', 'error');
      startRestore({ file });
      return;
    }
    const picker = $('cb-file-upload');
    picker.value = '';
    picker.click();
  }

  async function onUploadSelected(e) {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    message('Uploading and checking backup file…');
    try {
      const res = await fetch(`${base()}/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': f.name },
        body: f
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || j.success === false) throw new Error(j.error || `Upload failed (${res.status})`);
      startRestore({ uploadId: j.data.uploadId });
    } catch (err) {
      message(`<b>Upload failed.</b> ${esc(err.message)}`, 'error');
    }
  }

  async function downloadWithAuth(url, fallbackName) {
    const res = await fetch(url);
    if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || `Request failed (${res.status})`); }
    const cd = String(res.headers.get('Content-Disposition') || '');
    const m = /filename\*?=(?:UTF-8''|"?)([^";\r\n"]+)/i.exec(cd);
    const filename = (m && m[1] ? decodeURIComponent(m[1].trim()) : fallbackName).replace(/[\\/:*?"<>|]/g, '_');
    const objUrl = URL.createObjectURL(await res.blob());
    const a = document.createElement('a'); a.href = objUrl; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(objUrl), 30000);
  }

  async function downloadCloudBackup() {
    message('');
    const co = $('cb-cloud-company').value;
    const qs = co ? `?company=${encodeURIComponent(co)}` : '';
    try {
      await busy($('cb-cloud-download'), 'Preparing snapshot…', () => downloadWithAuth(`${base()}/cloud-download${qs}`, `rre-cloud-${co || 'all'}.json.gz`));
      message('<b>Cloud backup downloaded.</b> Store this file safely off-server.', 'ok');
    } catch (e) { message(`<b>Backup download failed.</b> ${esc(e.message)}`, 'error'); }
  }

  function showFlow(html) {
    $('cb-main').classList.toggle('hidden', !!html);
    const f = $('cb-flow');
    f.className = html ? 'border border-slate-300 rounded-lg p-4 space-y-3 max-w-xl mx-auto' : 'hidden';
    f.innerHTML = html || '';
  }
  function endFlow() { flow = null; showFlow(''); }

  async function startRestore(source, password) {
    flow = { ...source, password: password || null };
    message('Checking the backup file…');
    let p;
    try { p = await call('/inspect', flow); } catch (e) {
      if (e.code === 'PASSWORD_WRONG') { askPassword(e.message); return; }
      endFlow();
      message(`<b>This backup cannot be restored.</b> ${esc(e.message)}<br>Nothing has been changed.`, 'error');
      return;
    }
    if (p.needs_password) { askPassword(''); return; }
    message('');
    flow.preview = p;
    const allowed = p.targets.filter((t) => !t.refused);
    const best = allowed.find((t) => t.match) || allowed.find((t) => t.blank && !p.targets.some((x) => x.match));
    const options = allowed.map((t) => `<option value="${esc(t.number)}" ${best === t ? 'selected' : ''}>Replace: ${esc(t.name)}${t.blank ? ' (empty)' : t.vouchers != null ? ` (${t.vouchers} vouchers now)` : ''}</option>`);
    if (p.can_create_new) options.push(`<option value="new" ${best ? '' : 'selected'}>Restore as a new company</option>`);
    showFlow(`
      <div class="font-bold text-slate-900 text-sm">Restore this backup?</div>
      <table class="w-full"><tbody class="align-top">
        <tr><td class="py-0.5 text-slate-500 w-32">Company</td><td class="font-bold text-slate-900">${esc(p.company.name)}</td></tr>
        <tr><td class="py-0.5 text-slate-500">Backup taken</td><td class="font-bold text-slate-900">${esc(when(p.created_at))}</td></tr>
        <tr><td class="py-0.5 text-slate-500">Contains</td><td>${p.contents.ledgers} ledgers, ${p.contents.vouchers} vouchers, ${p.contents.stock_items} stock items, ${p.contents.quotations} quotations${p.contents.inventory_app ? ', inventory data' : ''}</td></tr>
        <tr><td class="py-0.5 text-slate-500">File</td><td class="font-mono break-all">${esc(p.filename)}</td></tr>
        <tr><td class="py-0.5 text-slate-500">Check</td><td class="text-emerald-700 font-bold">${p.older ? 'The database is in order (a snapshot from an older version)' : 'Verified: the file is complete and unaltered'}</td></tr>
      </tbody></table>
      <label class="block text-[10px] text-slate-500">Restore into
        <select id="cb-target" class="w-full ${INPUT} text-xs text-slate-900">${options.join('')}</select></label>
      <div id="cb-warn" class="border border-rose-300 bg-rose-50 text-rose-900 rounded p-2.5 space-y-2"></div>
      <div class="flex justify-end space-x-2">
        <button type="button" id="cb-cancel" class="px-3 py-1.5 rounded font-bold bg-slate-200 hover:bg-slate-300 text-slate-700">Cancel</button>
        <button type="button" id="cb-go" class="${BTN} bg-rose-600 hover:bg-rose-700">Restore</button>
      </div>`);
    const update = () => {
      const t = p.targets.find((x) => x.number === $('cb-target').value);
      const box = $('cb-warn'), go = $('cb-go');
      if (!t || t.blank) {
        box.className = 'border border-slate-300 bg-slate-50 text-slate-700 rounded p-2.5';
        box.innerHTML = t ? `"${esc(t.name)}" has no entries yet. It will be filled with this backup.` : 'A new company will be added. None of your existing companies is changed.';
        go.disabled = false; go.classList.remove('opacity-50'); return;
      }
      box.className = 'border border-rose-300 bg-rose-50 text-rose-900 rounded p-2.5 space-y-2';
      box.innerHTML = `<div><b>This replaces the data of "${esc(t.name)}".</b> Everything entered or changed in it after ${esc(when(p.created_at))} will no longer be in the company.</div>
        <div>The company as it is now is backed up first, so you can come back to it.</div>
        <label class="flex items-start space-x-2"><input type="checkbox" id="cb-agree"><span>I understand. Replace "${esc(t.name)}" with this backup.</span></label>`;
      const agree = $('cb-agree');
      const sync = () => { go.disabled = !agree.checked; go.classList.toggle('opacity-50', !agree.checked); };
      agree.addEventListener('change', sync); sync();
    };
    $('cb-target').addEventListener('change', update); update();
    $('cb-cancel').addEventListener('click', endFlow);
    $('cb-go').addEventListener('click', doRestore);
  }

  function askPassword(error) {
    message(error ? esc(error) : '', 'error');
    showFlow(`
      <div class="font-bold text-slate-900 text-sm">This backup is protected with a password</div>
      <input id="cb-unlock" type="password" placeholder="Backup password" class="w-full ${INPUT}">
      <div class="flex justify-end space-x-2">
        <button type="button" id="cb-cancel" class="px-3 py-1.5 rounded font-bold bg-slate-200 hover:bg-slate-300 text-slate-700">Cancel</button>
        <button type="button" id="cb-unlock-go" class="${BTN} bg-blue-600 hover:bg-blue-700">Continue</button>
      </div>`);
    const go = () => { const v = $('cb-unlock').value; if (!v) return; const { preview, password, ...source } = flow; if (flow.after) return flow.after(v); return startRestore(source, v); };
    $('cb-unlock-go').addEventListener('click', go);
    $('cb-unlock').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); go(); } });
    $('cb-cancel').addEventListener('click', () => { message(''); endFlow(); });
    $('cb-unlock').focus();
  }

  async function doRestore() {
    const target = $('cb-target').value;
    const { id, uploadId, file, password } = flow;
    let r;
    try {
      r = await busy($('cb-go'), 'Restoring… please wait', () => call('/restore', { id, uploadId, file, password, target, confirm: true }));
    } catch (e) {
      endFlow();
      message(`<b>The restore did not happen.</b> ${esc(e.message)}`, 'error');
      return;
    }
    const safety = r.safety_backup ? `<div>Your books from just before the restore are saved as <span class="font-mono break-all">${esc(r.safety_backup.filename)}</span>.</div>` : '';
    showFlow(`
      <div class="font-bold text-emerald-800 text-sm">"${esc(r.company.name)}" has been restored</div>
      <div>${r.contents.ledgers} ledgers, ${r.contents.vouchers} vouchers and ${r.contents.stock_items} stock items. The restored database was checked against the backup.</div>
      ${safety}
      <div class="flex justify-end space-x-2">
        ${r.company.active ? '' : `<button type="button" id="cb-later" class="px-3 py-1.5 rounded font-bold bg-slate-200 hover:bg-slate-300 text-slate-700">Stay in the current company</button>`}
        <button type="button" id="cb-open" class="${BTN} bg-emerald-600 hover:bg-emerald-700">Open ${esc(r.company.name)}</button>
      </div>`);
    message('');
    if ($('cb-later')) $('cb-later').addEventListener('click', () => { endFlow(); load(); });
    $('cb-open').addEventListener('click', async () => {
      try {
        if (!r.company.active) {
          const res = await fetch(`${typeof API_BASE !== 'undefined' ? API_BASE : '/api'}/companies/switch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ number: r.company.number }) }); // eslint-disable-line no-undef
          const j = await res.json(); if (!res.ok || j.success === false) throw new Error(j.error || 'The company could not be opened.');
        }
        try { localStorage.removeItem('tally_cached_users'); } catch (e) { /* ignore */ }
        window.location.reload();
      } catch (e) { message(esc(e.message), 'error'); }
    });
  }

  async function openFolder(id) {
    try {
      const r = await call('/open-folder', id ? { id } : {});
      if (!r.opened) message(`The folder is: <span class="font-mono break-all">${esc(r.folder)}</span>`, 'info');
    } catch (e) { message(esc(e.message), 'error'); }
  }

  async function verify(b, btn, password) {
    message('');
    try {
      const r = await busy(btn, 'Checking…', () => call('/verify', { id: b.id, password: password || null }));
      endFlow();
      await load();
      message(r.status === 'verified' ? `<b>Verified.</b> ${esc(b.filename)} is complete and unaltered.` : `<b>This backup failed the check.</b> ${esc(r.error)}`, r.status === 'verified' ? 'ok' : 'error');
    } catch (e) {
      if (e.code === 'PASSWORD_REQUIRED' || e.code === 'PASSWORD_WRONG') {
        flow = { after: (v) => verify(b, null, v) };
        askPassword(e.code === 'PASSWORD_WRONG' ? e.message : '');
      } else message(esc(e.message), 'error');
    }
  }

  async function onRowAction(e) {
    const btn = e.target.closest('[data-act]'); if (!btn) return;
    const b = data.backups.find((x) => x.id === btn.closest('tr').dataset.id); if (!b) return;
    const act = btn.dataset.act;
    if (act === 'restore') return startRestore({ id: b.id });
    if (act === 'verify') return verify(b, btn);
    if (act === 'folder') return openFolder(b.id);
    if (act === 'export') {
      if (!data.desktop) {
        try { await downloadWithAuth(`${base()}/download/${encodeURIComponent(b.id)}`, b.filename); } catch (x) { message(esc(x.message), 'error'); }
        return undefined;
      }
      try {
        const p = await call('/pick', { kind: 'save', suggested: b.filename });
        if (!p.path) return undefined;
        const r = await call('/export', { id: b.id, dest: p.path });
        message(`A copy was saved as <span class="font-mono break-all">${esc(r.file)}</span>`, 'ok');
      } catch (x) { message(esc(x.message), 'error'); }
      return undefined;
    }
    if (act === 'delete') {
      const others = data.backups.filter((x) => x.id !== b.id && x.company === b.company && x.status !== 'failed').length;
      const last = others ? '' : `\n\nWARNING: this is the ONLY backup of "${b.company}". If you delete it, there will be nothing to restore this company from.`;
      if (!window.confirm(`Permanently delete this backup?\n\n${b.company}, ${when(b.created_at)}\n${b.filename}\n\nThis cannot be undone. The company itself is not changed.${last}`)) return undefined;
      try { await call('/delete', { id: b.id, confirm: true }); await load(); message('The backup was deleted.', 'info'); } catch (x) { message(esc(x.message), 'error'); }
    }
    return undefined;
  }

  async function saveSettings() {
    const patch = { auto: {}, retention: {} };
    document.querySelectorAll('#companyBackupModal [data-auto]').forEach((c) => { patch.auto[c.dataset.auto] = c.checked; });
    document.querySelectorAll('#companyBackupModal [data-keep]').forEach((c) => { patch.retention[c.dataset.keep] = Number(c.value); });
    if (data.local) {
      if ($('cb-local').value !== data.settings.localDir) patch.localDir = $('cb-local').value;
      if ($('cb-external').value !== data.settings.externalDir) patch.externalDir = $('cb-external').value;
    }
    try { await call('/settings', patch, 'PUT'); await load(); message('Automatic backup settings saved.', 'ok'); } catch (e) { message(esc(e.message), 'error'); }
  }

  function open() {
    const m = $('companyBackupModal') || build();
    ['companiesModal', 'dataMenuModal'].forEach((id) => { const o = $(id); if (o) o.classList.add('hidden'); });
    endFlow(); message('');
    $('cb-main').classList.remove('hidden');
    m.classList.remove('hidden');
    return load();
  }

  // ---------------------------------------------------------------------------------------- the buttons that open it
  function button(id, cls, html) {
    const b = document.createElement('button');
    b.id = id; b.type = 'button'; b.className = cls; b.innerHTML = html; b.title = 'Back up or restore a company';
    b.addEventListener('click', open);
    return b;
  }
  function inject() {
    const co = $('btn-companies');
    if (co && !$('btn-top-backup')) co.insertAdjacentElement('afterend', button('btn-top-backup', 'ml-1 px-2 py-0.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded text-[10px] font-bold', 'Backup'));
    const dash = document.querySelector('#view-dashboard button[onclick="showGateway()"]');
    if (dash && !$('btn-dash-backup')) dash.insertAdjacentElement('beforebegin', button('btn-dash-backup', `${BTN} bg-emerald-600 hover:bg-emerald-700 text-xs`, 'Backup &amp; Restore'));
  }
  // windows that are built on first use get their button when they appear
  function injectLazy() {
    const co = $('co-list');
    if (co && !$('btn-co-backup')) co.insertAdjacentElement('afterend', button('btn-co-backup', `${BTN} bg-[#1f3a52] hover:bg-[#162a3b]`, 'Backup &amp; Restore companies…'));
    const tb = $('backup-list-tbody');
    if (tb && !$('btn-data-backup')) {
      const modal = tb.closest('#dataMenuModal'), head = modal && modal.querySelector('#btn-create-backup');
      if (head) head.insertAdjacentElement('afterend', button('btn-data-backup', `${BTN} bg-[#1f3a52] hover:bg-[#162a3b] text-xs ml-2`, 'Company Backup &amp; Restore…'));
    }
  }

  function init() {
    inject(); injectLazy();
    new MutationObserver(() => { inject(); injectLazy(); }).observe(document.body, { childList: true, subtree: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  /** Opens the screen on the restore preview of one file (Data > Migrate hands its checked copy over here). */
  async function restoreFile(file) {
    await open();
    return startRestore({ file });
  }
  window.RREBackup = { open, restoreFile };
})();
