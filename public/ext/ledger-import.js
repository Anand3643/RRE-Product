/**
 * RRE Tally — Import Ledgers from Excel (inside Ledger Creation).
 * upload (drag & drop / browse; .xlsx .xls .csv) -> columns mapped automatically (changeable) -> PREVIEW of every row with its checks ->
 * edit / delete / select -> final summary and "Confirm & Import Ledgers" -> report (downloadable as Excel).
 * Nothing is saved before the confirmation; the server checks every row again and saves them in one transaction (core/ledgerImport.js).
 */
(function () {
  'use strict';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (id) => document.getElementById(id);
  const base = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api');
  const money = (n) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const PAGE = 100;
  const FIELD_KEYS = ['name', 'group', 'opening_balance', 'type', 'address', 'state', 'country', 'gstin', 'pan', 'phone', 'email', 'bank_account_no', 'ifsc', 'bank_name', 'credit_period', 'narration'];
  const FIELD_LABEL = { name: 'Ledger Name', group: 'Under Group', opening_balance: 'Opening Balance', type: 'Debit/Credit', address: 'Address', state: 'State', country: 'Country', gstin: 'GSTIN', pan: 'PAN', phone: 'Phone Number', email: 'Email', bank_account_no: 'Bank Account Number', ifsc: 'IFSC Code', bank_name: 'Bank Name', credit_period: 'Credit Period', narration: 'Narration' };

  let S = null; // the import in progress
  const fresh = () => ({ step: 'upload', file: null, parsed: null, mapping: [], records: [], groups: [], q: '', status: 'all', page: 0, busy: false, result: null, nextId: 1 });

  async function api(path, opts = {}) {
    const res = await fetch(base() + path, { ...opts, headers: { ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) } });
    if (opts.blob) { if (!res.ok) throw new Error(`Could not download (${res.status})`); return res.blob(); }
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.success === false) throw new Error(j.error || `Request failed (${res.status})`);
    return j.data;
  }
  function download(blob, name) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  function toBase64(buf) { // in pieces: a big file must not overflow the argument limit
    const bytes = new Uint8Array(buf); let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }

  // ------------------------------------------------------------------ the window
  function build() {
    if ($('liModal')) return;
    const m = document.createElement('div');
    m.id = 'liModal'; m.className = 'modal-backdrop hidden';
    m.innerHTML = `<div class="bg-white rounded-lg shadow-2xl w-[96vw] max-w-7xl max-h-[94vh] flex flex-col border border-slate-300 overflow-hidden text-xs">
      <div class="bg-[#1f3a52] text-white px-4 py-2.5 font-bold flex justify-between items-center shrink-0">
        <span>Import Ledgers from Excel</span>
        <button type="button" id="li-x" class="text-slate-300 hover:text-white" title="Close (Esc)">✕</button>
      </div>
      <div id="li-body" class="p-4 overflow-y-auto grow"></div></div>`;
    document.body.appendChild(m);
    m.addEventListener('click', onClick);
    m.addEventListener('input', onInput);
    m.addEventListener('change', onChange);
    m.addEventListener('dragover', (e) => { if (S && S.step === 'upload') { e.preventDefault(); const z = $('li-drop'); if (z) z.classList.add('bg-indigo-50', 'border-indigo-500'); } });
    m.addEventListener('dragleave', () => { const z = $('li-drop'); if (z) z.classList.remove('bg-indigo-50', 'border-indigo-500'); });
    m.addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f && S && S.step === 'upload') readFile(f); });
    try { // the single Esc handler of the app hides any .modal-backdrop; ask first when a preview would be lost
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !m.classList.contains('hidden') && S && S.records.length && S.step !== 'done') { if (!confirm('Close and discard this import? Nothing has been saved yet.')) { e.stopImmediatePropagation(); e.preventDefault(); } } }, true);
    } catch (e) { /* ignore */ }
  }
  function open() {
    build(); S = fresh();
    if (typeof closeModal === 'function') { try { closeModal('createLedgerModal'); } catch (e) { /* not open */ } }
    $('liModal').classList.remove('hidden');
    render();
  }
  function close(force) {
    if (!force && S && S.records.length && S.step !== 'done' && !confirm('Close and discard this import? Nothing has been saved yet.')) return;
    $('liModal').classList.add('hidden'); S = null;
  }

  // ------------------------------------------------------------------ reading and checking
  async function readFile(file) {
    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) { say('This is not an Excel or CSV file. Choose a .xlsx, .xls or .csv file.', true); return; }
    if (file.size > 8 * 1024 * 1024) { say('The file is larger than 8 MB. Split it into smaller files.', true); return; }
    S.busy = true; say(`Reading ${esc(file.name)}…`);
    try {
      const buf = await file.arrayBuffer();
      const parsed = await api('/ledger-import/parse', { method: 'POST', body: JSON.stringify({ filename: file.name, content_base64: toBase64(buf) }) });
      S.file = file.name; S.parsed = parsed; S.mapping = parsed.headers.map((h) => h.field);
      buildRecords(); await validateAll(true); S.step = 'preview';
    } catch (e) { say(e.message, true); }
    S.busy = false; render();
  }
  function buildRecords() {
    S.records = S.parsed.rows.map((r) => {
      const rec = { id: S.nextId++, row: r.row, selected: false, action: 'create' };
      FIELD_KEYS.forEach((k) => { rec[k] = ''; });
      S.mapping.forEach((field, i) => { if (field) rec[field] = r.cells[i] == null ? '' : r.cells[i]; });
      return rec;
    });
  }
  const payload = (r) => { const o = { row: r.row }; FIELD_KEYS.forEach((k) => { o[k] = r[k]; }); return o; };
  async function validateAll(first) {
    const out = await api('/ledger-import/validate', { method: 'POST', body: JSON.stringify({ rows: S.records.map(payload) }) });
    S.groups = out.groups;
    out.rows.forEach((v, i) => {
      const r = S.records[i]; if (!r) return;
      const was = r._v ? r._v.status : null;
      r._v = v;
      if (v.status === 'invalid') { r.selected = false; return; }
      if (v.status === 'valid') { if (first || was !== 'valid') r.selected = true; return; } // a row that just became valid is ticked; a person's choice is kept
      if (!r.dupAction) r.dupAction = 'skip'; // a duplicate is skipped unless the person chooses "Update existing"
      r.selected = v.duplicate.kind === 'existing' && r.dupAction === 'update';
    });
  }
  function say(msg, isError) { const el = $('li-msg'); if (el) { el.className = 'text-xs ' + (isError ? 'text-red-700 font-semibold' : 'text-slate-600'); el.innerHTML = msg; } else if (isError) alert(msg); }

  // ------------------------------------------------------------------ screens
  function render() {
    if (!S) return;
    const body = $('li-body');
    if (S.step === 'upload') body.innerHTML = uploadHtml();
    else if (S.step === 'preview') body.innerHTML = previewHtml();
    else body.innerHTML = doneHtml();
  }
  function uploadHtml() {
    return `<div class="space-y-3">
      <div class="flex flex-wrap justify-between items-center gap-2">
        <p class="text-slate-600 max-w-2xl">Upload an Excel (.xlsx, .xls) or CSV file with one ledger per row. You will see every row, with its checks, <b>before anything is saved</b>.</p>
        <span class="flex gap-2"><button type="button" id="li-gstinsheet" title="Your customers and suppliers that have no GSTIN: fill the GSTIN column, upload, choose Update all existing" class="px-3 py-1.5 rounded border border-slate-300 bg-white font-bold text-slate-700 hover:bg-slate-100">⬇ Parties without GSTIN</button><button type="button" id="li-template" class="px-3 py-1.5 rounded border border-slate-300 bg-white font-bold text-slate-700 hover:bg-slate-100">⬇ Download Excel template</button></span>
      </div>
      <div id="li-drop" class="border-2 border-dashed border-slate-300 rounded-lg p-10 text-center cursor-pointer hover:bg-slate-50" tabindex="0">
        <div class="text-3xl">📄</div>
        <div class="font-bold text-slate-800 mt-1">Drag and drop your file here</div>
        <div class="text-slate-500">or click to choose a file (.xlsx, .xls, .csv — up to 20,000 ledgers)</div>
        <input id="li-file" type="file" accept=".xlsx,.xls,.csv,text/csv" class="hidden">
      </div>
      <div id="li-msg" class="text-xs ${S.busy ? 'text-slate-600' : ''}"></div>
      <div class="text-[11px] text-slate-500">Columns: Ledger Name*, Under Group*, Opening Balance, Debit/Credit, Address, State, Country, GSTIN, PAN, Phone Number, Email, Bank Account Number, IFSC Code, Bank Name, Credit Period, Narration. (* required) Column names are recognised in their usual wordings, and you can change the mapping after uploading.</div>
    </div>`;
  }

  function counts() {
    const c = { total: S.records.length, valid: 0, invalid: 0, duplicate: 0, create: 0, update: 0 };
    S.records.forEach((r) => {
      const v = r._v; if (!v) return;
      c[v.status]++;
      if (r.selected && v.status === 'valid') c.create++;
      if (r.selected && v.status === 'duplicate' && v.duplicate.kind === 'existing' && r.dupAction === 'update') c.update++;
    });
    c.excel = S.parsed ? S.parsed.rows.length : c.total;
    return c;
  }
  function visible() {
    const q = S.q.trim().toLowerCase();
    return S.records.filter((r) => {
      const v = r._v || {};
      if (S.status === 'valid' && v.status !== 'valid') return false;
      if (S.status === 'invalid' && v.status !== 'invalid') return false;
      if (S.status === 'duplicate' && v.status !== 'duplicate') return false;
      if (S.status === 'selected' && !r.selected) return false;
      if (S.status === 'unselected' && r.selected) return false;
      if (q && !`${r.row} ${r.name} ${r.group} ${r.gstin} ${r.phone} ${r.email} ${(v.errors || []).join(' ')}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }
  const badge = (v) => v.status === 'valid' ? '<span class="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold">Valid</span>'
    : v.status === 'invalid' ? '<span class="px-1.5 py-0.5 rounded bg-red-100 text-red-800 font-bold">Invalid</span>'
      : '<span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-bold">Duplicate</span>';

  function previewHtml() {
    const c = counts(), list = visible(), pages = Math.max(1, Math.ceil(list.length / PAGE));
    if (S.page >= pages) S.page = pages - 1;
    const slice = list.slice(S.page * PAGE, S.page * PAGE + PAGE);
    const fieldOpts = (sel) => '<option value="">(ignore)</option>' + FIELD_KEYS.map((k) => `<option value="${k}" ${sel === k ? 'selected' : ''}>${FIELD_LABEL[k]}</option>`).join('');
    const mapping = `<details class="border border-slate-200 rounded"><summary class="cursor-pointer p-2 font-bold bg-slate-50">Column mapping (${S.parsed.headers.filter((h, i) => S.mapping[i]).length} of ${S.parsed.headers.length} columns used) — change it if a column was not recognised</summary>
      <div class="p-2 grid grid-cols-2 md:grid-cols-4 gap-2">${S.parsed.headers.map((h, i) => `<label class="flex flex-col gap-0.5"><span class="font-semibold truncate" title="${esc(h.header)}">${esc(h.header || '(no heading)')}</span><select data-map="${i}" class="border border-slate-300 rounded p-1 bg-white">${fieldOpts(S.mapping[i])}</select></label>`).join('')}</div></details>`;
    const rows = slice.map((r) => {
      const v = r._v || { status: 'invalid', errors: [], warnings: [] };
      const note = v.errors.length ? `<span class="text-red-700">${esc(v.errors.join(' '))}</span>` : v.warnings.length ? `<span class="text-amber-800">${esc(v.warnings.join(' '))}</span>` : '';
      const dup = v.status === 'duplicate' && v.duplicate.kind === 'existing'
        ? `<select data-dup="${r.id}" class="border border-slate-300 rounded p-1 bg-white"><option value="skip" ${r.dupAction !== 'update' ? 'selected' : ''}>Skip</option><option value="update" ${r.dupAction === 'update' ? 'selected' : ''}>Update existing</option></select>`
        : v.status === 'duplicate' ? '<span class="text-slate-500">Edit the name or delete</span>' : '';
      const tint = v.status === 'invalid' ? 'bg-red-50' : v.status === 'duplicate' ? 'bg-amber-50' : '';
      return `<tr class="border-t border-slate-200 ${tint}" data-rid="${r.id}">
        <td class="p-1.5 text-center"><input type="checkbox" data-sel="${r.id}" ${r.selected ? 'checked' : ''} ${v.status === 'invalid' || (v.status === 'duplicate' && (v.duplicate.kind === 'file' || r.dupAction !== 'update')) ? 'disabled' : ''}></td>
        <td class="p-1.5 font-mono text-slate-500">${r.row}</td>
        <td class="p-1.5 font-semibold">${esc(r.name)}</td>
        <td class="p-1.5">${esc(v.group_name || r.group)}</td>
        <td class="p-1.5 text-right font-mono">${v.data ? money(v.data.opening_balance) : esc(r.opening_balance)}</td>
        <td class="p-1.5 text-center">${esc(v.data && v.data.type || '')}</td>
        <td class="p-1.5 font-mono">${esc(r.gstin)}</td>
        <td class="p-1.5 font-mono">${esc(r.phone)}</td>
        <td class="p-1.5">${badge(v)}</td>
        <td class="p-1.5 min-w-[16rem]">${note}${dup ? `<div class="mt-1">${dup}</div>` : ''}</td>
        <td class="p-1.5 whitespace-nowrap"><button type="button" data-edit="${r.id}" class="px-1.5 py-0.5 rounded border border-slate-300 bg-white font-bold hover:bg-slate-100">Edit</button> <button type="button" data-del="${r.id}" class="px-1.5 py-0.5 rounded border border-red-300 bg-white text-red-700 font-bold hover:bg-red-50">Delete</button></td></tr>`;
    }).join('');
    const bad = S.records.filter((r) => r._v && r._v.status === 'invalid' && /Under Group|Group "/.test(r._v.errors.join(' '))).length;
    const gOpts = '<option value="">Choose a group…</option>' + S.groups.slice().sort((a, b) => a.name.localeCompare(b.name)).map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('');
    return `<div class="space-y-3">
      <div class="flex flex-wrap justify-between items-center gap-2"><div><b>${esc(S.file)}</b> · sheet ${esc(S.parsed.sheet)} · ${c.excel} row(s) read</div>
        <div class="flex gap-2">${c.duplicate ? '<button type="button" id="li-updateall" class="px-2.5 py-1 rounded border border-amber-300 bg-amber-50 font-bold text-amber-900 hover:bg-amber-100">Update all existing</button>' : ''}<button type="button" id="li-template" class="px-2.5 py-1 rounded border border-slate-300 bg-white font-bold text-slate-700 hover:bg-slate-100">⬇ Template</button><button type="button" id="li-restart" class="px-2.5 py-1 rounded border border-slate-300 bg-white font-bold text-slate-700 hover:bg-slate-100">Choose another file</button></div></div>
      ${mapping}
      <div class="flex flex-wrap items-end gap-2 bg-slate-50 border border-slate-200 rounded-lg p-2">
        <label class="flex flex-col gap-0.5 grow max-w-xs"><span class="font-bold text-slate-700">Search</span><input id="li-q" type="search" value="${esc(S.q)}" placeholder="Name, group, GSTIN, phone, problem…" class="border border-slate-300 rounded p-1.5 bg-white"></label>
        <label class="flex flex-col gap-0.5"><span class="font-bold text-slate-700">Show</span><select id="li-status" class="border border-slate-300 rounded p-1.5 bg-white">${[['all', 'All rows'], ['valid', 'Valid'], ['invalid', 'Invalid'], ['duplicate', 'Duplicates'], ['selected', 'Selected'], ['unselected', 'Not selected']].map(([k, l]) => `<option value="${k}" ${S.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <button type="button" id="li-selvalid" class="px-2.5 py-1.5 rounded border border-slate-300 bg-white font-bold text-slate-700 hover:bg-slate-100">Select all valid</button>
        <button type="button" id="li-selnone" class="px-2.5 py-1.5 rounded border border-slate-300 bg-white font-bold text-slate-700 hover:bg-slate-100">Deselect all</button>
        ${bad ? `<span class="flex items-end gap-1 border-l border-slate-300 pl-2"><label class="flex flex-col gap-0.5"><span class="font-bold text-slate-700">Fix group for the ${bad} row(s) with a missing / unknown group</span><select id="li-fixgroup" class="border border-slate-300 rounded p-1.5 bg-white">${gOpts}</select></label><button type="button" id="li-fixapply" class="px-2.5 py-1.5 rounded bg-indigo-600 text-white font-bold hover:bg-indigo-700">Apply</button></span>` : ''}
      </div>
      <div class="border border-slate-300 rounded-lg overflow-auto max-h-[44vh]"><table class="w-full min-w-[1000px]">
        <thead class="bg-slate-800 text-white sticky top-0"><tr><th class="p-1.5 w-8"></th><th class="p-1.5 text-left w-14">Row</th><th class="p-1.5 text-left">Ledger Name</th><th class="p-1.5 text-left">Under Group</th><th class="p-1.5 text-right">Opening</th><th class="p-1.5">Dr/Cr</th><th class="p-1.5 text-left">GSTIN</th><th class="p-1.5 text-left">Phone</th><th class="p-1.5 text-left">Status</th><th class="p-1.5 text-left">Problem / note</th><th class="p-1.5"></th></tr></thead>
        <tbody>${rows || '<tr><td colspan="11" class="p-6 text-center text-slate-500">No rows match.</td></tr>'}</tbody></table></div>
      <div class="flex justify-between items-center"><span class="text-slate-500">${list.length} row(s) shown${pages > 1 ? ` · page ${S.page + 1} of ${pages}` : ''}</span>
        ${pages > 1 ? `<span class="flex gap-1"><button type="button" id="li-prev" class="px-2 py-1 rounded border border-slate-300 bg-white font-bold" ${S.page === 0 ? 'disabled' : ''}>‹ Previous</button><button type="button" id="li-next" class="px-2 py-1 rounded border border-slate-300 bg-white font-bold" ${S.page >= pages - 1 ? 'disabled' : ''}>Next ›</button></span>` : ''}</div>
      <div class="border border-slate-300 rounded-lg bg-slate-50 p-3 flex flex-wrap items-center justify-between gap-3">
        <div class="grid grid-cols-2 sm:grid-cols-5 gap-x-6 gap-y-1">
          <div>Total Excel rows <b class="ml-1" id="li-c-total">${c.excel}</b></div>
          <div class="text-emerald-800">Valid ledgers <b class="ml-1">${c.valid}</b></div>
          <div class="text-red-800">Invalid ledgers <b class="ml-1">${c.invalid}</b></div>
          <div class="text-amber-800">Duplicate ledgers <b class="ml-1">${c.duplicate}</b></div>
          <div class="font-bold">Selected for import <b class="ml-1" id="li-c-sel">${c.create + c.update}</b>${c.update ? ` <span class="font-normal text-slate-500">(${c.create} new, ${c.update} update)</span>` : ''}</div>
        </div>
        <div class="flex items-center gap-2"><span id="li-msg" class="text-xs"></span><button type="button" id="li-confirm" class="px-5 py-2 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-bold shadow disabled:opacity-40" ${S.busy || !(c.create + c.update) ? 'disabled' : ''}>Confirm &amp; Import Ledgers</button></div>
      </div>
      <div class="text-[11px] text-slate-500">Nothing is saved until you confirm. Invalid rows are never imported. A duplicate is skipped unless you choose "Update existing", which only fills in details (address, GSTIN, contact, bank …); an existing ledger's group and opening balance are not changed by an import. Imported ledgers are masters only: no voucher is created and the Day Book is unchanged.</div>
    </div>`;
  }

  function doneHtml() {
    const r = S.result, s = r.summary;
    const shown = r.rows.filter((x) => x.status !== 'Created').slice(0, 300);
    return `<div class="space-y-3">
      <div class="rounded-lg border ${s.failed ? 'border-amber-300 bg-amber-50' : 'border-emerald-300 bg-emerald-50'} p-4">
        <div class="text-base font-bold ${s.failed ? 'text-amber-900' : 'text-emerald-900'}">${s.created ? `✔ ${s.created} ledger(s) created` : 'No ledger was created'}${s.updated ? `, ${s.updated} updated` : ''}</div>
        <div class="mt-1 text-slate-700">Rows in the file ${s.total} · Created ${s.created} · Updated ${s.updated} · Skipped ${s.skipped} · Failed ${s.failed}</div>
        <div class="mt-1 text-slate-600">They are saved in this company's books and are available in the Ledger Master, the voucher screens and the Chart of Accounts now. No voucher was created.</div>
      </div>
      ${shown.length ? `<div class="border border-slate-300 rounded-lg overflow-auto max-h-[40vh]"><table class="w-full"><thead class="bg-slate-800 text-white"><tr><th class="p-1.5 text-left w-16">Row</th><th class="p-1.5 text-left">Ledger</th><th class="p-1.5 text-left w-24">Result</th><th class="p-1.5 text-left">Details</th></tr></thead><tbody>${shown.map((x) => `<tr class="border-t border-slate-200"><td class="p-1.5 font-mono">${x.row}</td><td class="p-1.5 font-semibold">${esc(x.name)}</td><td class="p-1.5">${esc(x.status)}</td><td class="p-1.5">${esc(x.message)}</td></tr>`).join('')}</tbody></table></div>` : ''}
      <div class="flex gap-2"><button type="button" id="li-report" class="px-4 py-2 rounded bg-indigo-600 hover:bg-indigo-700 text-white font-bold">⬇ Download import report (Excel)</button><button type="button" id="li-again" class="px-4 py-2 rounded border border-slate-300 bg-white font-bold text-slate-700 hover:bg-slate-100">Import another file</button><button type="button" id="li-done" class="px-4 py-2 rounded border border-slate-300 bg-white font-bold text-slate-700 hover:bg-slate-100">Close</button></div>
    </div>`;
  }

  // ------------------------------------------------------------------ edit one row
  function editRow(id) {
    const r = S.records.find((x) => x.id === id); if (!r) return;
    const box = document.createElement('div');
    box.id = 'li-edit'; box.className = 'fixed inset-0 z-[70] bg-black/40 flex items-center justify-center p-4';
    box.innerHTML = `<div class="bg-white rounded-lg shadow-2xl w-full max-w-3xl max-h-[90vh] overflow-y-auto border border-slate-300 text-xs">
      <div class="bg-slate-800 text-white px-4 py-2 font-bold flex justify-between"><span>Edit row ${r.row}</span><button type="button" data-x class="text-slate-300 hover:text-white">✕</button></div>
      <div class="p-4 grid grid-cols-2 gap-3">${FIELD_KEYS.map((k) => `<label class="flex flex-col gap-0.5 ${k === 'address' || k === 'narration' ? 'col-span-2' : ''}"><span class="font-bold text-slate-700">${FIELD_LABEL[k]}${k === 'name' || k === 'group' ? ' *' : ''}</span>${k === 'group' ? `<input data-f="group" list="li-groups" value="${esc(r.group)}" class="border border-slate-300 rounded p-1.5"><datalist id="li-groups">${S.groups.map((g) => `<option value="${esc(g.name)}">`).join('')}</datalist>` : k === 'type' ? `<select data-f="type" class="border border-slate-300 rounded p-1.5 bg-white"><option value="" ${!r.type ? 'selected' : ''}>(from the group)</option><option ${r.type === 'Dr' ? 'selected' : ''}>Dr</option><option ${r.type === 'Cr' ? 'selected' : ''}>Cr</option></select>` : `<input data-f="${k}" value="${esc(r[k])}" class="border border-slate-300 rounded p-1.5">`}</label>`).join('')}</div>
      <div class="px-4 pb-4 flex justify-end gap-2"><button type="button" data-x class="px-3 py-1.5 rounded border border-slate-300 font-bold">Cancel</button><button type="button" data-save class="px-4 py-1.5 rounded bg-indigo-600 text-white font-bold">Save row</button></div></div>`;
    $('liModal').appendChild(box);
    box.addEventListener('click', async (e) => {
      if (e.target.closest('[data-x]') || e.target === box) { box.remove(); return; }
      if (e.target.closest('[data-save]')) {
        box.querySelectorAll('[data-f]').forEach((el) => { r[el.dataset.f] = el.value; });
        box.remove(); await revalidate();
      }
    });
    box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.stopImmediatePropagation(); box.remove(); } }, true);
    const first = box.querySelector('[data-f="name"]'); if (first) first.focus();
  }
  async function revalidate() {
    S.busy = true;
    try { await validateAll(false); } catch (e) { alert(e.message); }
    S.busy = false; render();
  }

  // ------------------------------------------------------------------ events
  async function onClick(e) {
    if (!S) return;
    const t = e.target;
    if (t.closest('#li-x') || t.closest('#li-done')) return close(t.closest('#li-done') ? true : false);
    if (t.closest('#li-drop') && !t.closest('#li-file')) { $('li-file').click(); return; }
    if (t.closest('#li-gstinsheet')) { try { download(await api('/ledger-import/gstin-sheet', { blob: true }), 'RRE-Parties-Without-GSTIN.xlsx'); } catch (er) { say(er.message, true); } return; }
    if (t.closest('#li-updateall')) { S.records.forEach((r) => { if (r._v && r._v.status === 'duplicate' && r._v.duplicate.kind === 'existing') { r.dupAction = 'update'; r.selected = true; } }); return render(); }
    if (t.closest('#li-template')) { try { download(await api('/ledger-import/template', { blob: true }), 'RRE-Ledger-Import-Template.xlsx'); } catch (er) { say(er.message, true); } return; }
    if (t.closest('#li-restart') || t.closest('#li-again')) { if (t.closest('#li-restart') && S.records.length && !confirm('Discard this preview and choose another file?')) return; S = fresh(); render(); return; }
    const ed = t.closest('[data-edit]'); if (ed) return editRow(parseInt(ed.dataset.edit, 10));
    const del = t.closest('[data-del]'); if (del) { const id = parseInt(del.dataset.del, 10); S.records = S.records.filter((r) => r.id !== id); if (!S.records.length) { S = fresh(); render(); return; } return revalidate(); }
    if (t.closest('#li-selvalid')) { S.records.forEach((r) => { if (r._v && r._v.status === 'valid') r.selected = true; }); return render(); }
    if (t.closest('#li-selnone')) { S.records.forEach((r) => { r.selected = false; }); return render(); }
    if (t.closest('#li-prev')) { S.page--; return render(); }
    if (t.closest('#li-next')) { S.page++; return render(); }
    if (t.closest('#li-fixapply')) {
      const gid = parseInt($('li-fixgroup').value, 10), g = S.groups.find((x) => x.id === gid); if (!g) { say('Choose a group first.', true); return; }
      S.records.forEach((r) => { if (r._v && r._v.status === 'invalid' && /Under Group|Group "/.test(r._v.errors.join(' '))) r.group = g.name; });
      return revalidate();
    }
    if (t.closest('#li-confirm')) return confirmImport();
    if (t.closest('#li-report')) { try { download(await api('/ledger-import/report', { method: 'POST', body: JSON.stringify({ report: S.result }), blob: true }), 'RRE-Ledger-Import-Report.xlsx'); } catch (er) { alert(er.message); } return; }
  }
  function onInput(e) {
    if (!S) return;
    if (e.target.id === 'li-q') { S.q = e.target.value; S.page = 0; clearTimeout(S.qt); const pos = e.target.selectionStart; S.qt = setTimeout(() => { render(); const q = $('li-q'); if (q) { q.focus(); try { q.setSelectionRange(pos, pos); } catch (er) { /* search inputs */ } } }, 250); }
  }
  async function onChange(e) {
    if (!S) return;
    const t = e.target;
    if (t.id === 'li-file') { const f = t.files && t.files[0]; if (f) readFile(f); return; }
    if (t.id === 'li-status') { S.status = t.value; S.page = 0; return render(); }
    if (t.dataset.map !== undefined) { S.mapping[parseInt(t.dataset.map, 10)] = t.value || null; // one column per field: choosing a field again frees it from its old column
      if (t.value) S.mapping.forEach((f, i) => { if (f === t.value && i !== parseInt(t.dataset.map, 10)) S.mapping[i] = null; });
      buildRecords(); S.busy = true; try { await validateAll(true); } catch (er) { alert(er.message); } S.busy = false; return render(); }
    if (t.dataset.sel !== undefined) { const r = S.records.find((x) => x.id === parseInt(t.dataset.sel, 10)); if (r) r.selected = t.checked; return updateCounts(); }
    if (t.dataset.dup !== undefined) { const r = S.records.find((x) => x.id === parseInt(t.dataset.dup, 10)); if (r) { r.dupAction = t.value; r.selected = t.value === 'update'; } return render(); }
  }
  function updateCounts() { const c = counts(); const el = $('li-c-sel'); if (el) el.textContent = c.create + c.update; const b = $('li-confirm'); if (b) b.disabled = !(c.create + c.update); }

  async function confirmImport() {
    const c = counts(); if (!(c.create + c.update) || S.busy) return;
    S.busy = true; const b = $('li-confirm'); if (b) { b.disabled = true; b.textContent = 'Importing…'; }
    const rows = [];
    S.records.forEach((r) => {
      const v = r._v || {};
      if (v.status === 'valid') { if (r.selected) rows.push({ ...payload(r), action: 'create' }); }
      else if (v.status === 'duplicate') rows.push({ ...payload(r), action: r.selected && v.duplicate.kind === 'existing' && r.dupAction === 'update' ? 'update' : 'skip' });
      else rows.push({ ...payload(r), action: 'create' }); // invalid: the server lists it as failed with the reason
    });
    try {
      const res = await api('/ledger-import/commit', { method: 'POST', body: JSON.stringify({ rows }) });
      res.summary.total_rows = res.summary.total;
      S.result = res; S.step = 'done'; S.busy = false; render();
      refreshApp();
    } catch (e) { S.busy = false; render(); say('Nothing was imported: ' + esc(e.message), true); }
  }
  // the new ledgers are in every list at once
  async function refreshApp() {
    try {
      if (typeof loadMasters === 'function') await loadMasters();
      if (typeof appState !== 'undefined' && appState.currentView === 'view-chart-accounts' && typeof loadChartOfAccountsTree === 'function') loadChartOfAccountsTree();
      if (typeof refreshVoucherSelects === 'function') refreshVoucherSelects();
      if (window.RRESync && typeof window.RRESync.refresh === 'function') window.RRESync.refresh();
    } catch (e) { /* the screens refresh on their next load anyway */ }
  }

  window.openLedgerImport = open;
  window.RRELedgerImport = { open, close };
})();
