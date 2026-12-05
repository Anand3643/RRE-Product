/**
 * RRE Tally — Import Documents screen (Gateway > Utilities > Import Documents, or openDocImport()).
 * Upload PDF / Excel / CSV / scans -> the server reads and classifies them -> a preview with every record and its checks (nothing is
 * written) -> Import (the valid records the person kept, in one transaction, through the normal posting engine) -> Import History.
 * Scanned PDFs: pdf.js draws each page here and the server's offline OCR reads it.
 */
(function () {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => (n == null || n === '' ? '' : (typeof formatCurrency === 'function' ? formatCurrency(n) : '₹' + Number(n).toFixed(2)));
  const API = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api') + '/doc-import';
  const files = []; // { key, file, id, status, progress, info, preview, result, error, settings }
  let active = null, groups = [], ledgers = [];

  async function api(path, opts = {}) {
    const res = await fetch(API() + path, { ...opts, headers: { ...(opts.body && typeof opts.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) } });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.success === false) throw Object.assign(new Error(j.error || `Request failed (${res.status})`), { status: res.status, data: j });
    return j.data;
  }
  const token = () => { try { return (JSON.parse(localStorage.getItem('tally_user_session') || 'null') || {}).token || null; } catch (e) { return null; } };

  // upload with a progress bar (XMLHttpRequest: fetch cannot report upload progress)
  function uploadFile(entry) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', API() + '/upload');
      const t = token(); if (t) xhr.setRequestHeader('Authorization', 'Bearer ' + t);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.setRequestHeader('X-File-Name', encodeURIComponent(entry.file.name));
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) { entry.progress = Math.round(e.loaded / e.total * 100); entry.status = `Uploading ${entry.progress}%`; renderList(); } };
      xhr.onload = () => { let j = {}; try { j = JSON.parse(xhr.responseText); } catch (e) { /* ignore */ } if (xhr.status >= 200 && xhr.status < 300 && j.success) resolve(j.data); else reject(new Error(j.error || `Upload failed (${xhr.status})`)); };
      xhr.onerror = () => reject(new Error('The connection was lost during the upload. Try again: nothing was imported.'));
      xhr.send(entry.file);
    });
  }

  // a scanned PDF: render every page with pdf.js and send it to the OCR
  let pdfjs = null;
  async function ocrPages(entry) {
    if (!pdfjs) { pdfjs = await import('/vendor/pdfjs/pdf.min.mjs'); pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs'; }
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await entry.file.arrayBuffer()), isEvalSupported: false }).promise;
    for (let n = 1; n <= doc.numPages; n++) {
      entry.status = `Reading scanned page ${n} of ${doc.numPages} (OCR)…`; renderList();
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: Math.min(2.5, 2200 / page.getViewport({ scale: 1 }).width) });
      const canvas = document.createElement('canvas'); canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
      const r = await api(`/${entry.id}/ocr-page?page=${n}`, { method: 'POST', body: blob, headers: { 'Content-Type': 'application/octet-stream' } });
      if (r.classification) entry.info.classification = r.classification;
    }
  }

  // the stages a document goes through; each is todo | run | done | wait (needs the person) | fail
  const STAGES = [['uploaded', 'File uploaded'], ['reading', 'Reading'], ['extracting', 'Extracting'], ['identifying', 'Identifying'], ['validating', 'Validating'], ['saving', 'Saving'], ['updating', 'Updating modules'], ['completed', 'Completed']];
  const stage = (entry, k, state, note) => { entry.stages[k] = state; if (note != null) entry.status = note; renderList(); if (active === entry) renderStages(entry); };
  const failStage = (entry, msg) => { const k = (STAGES.find(([s]) => entry.stages[s] === 'run') || [])[0]; if (k) entry.stages[k] = 'fail'; entry.error = msg; entry.status = 'Failed'; };

  async function addFiles(list, opts = {}) {
    for (const file of list) {
      const entry = { key: Math.random().toString(36).slice(2), file, status: 'Waiting…', progress: 0, settings: { ...(opts.settings || {}) }, stages: {} };
      files.unshift(entry); active = entry; renderList(); renderReview();
      try {
        stage(entry, 'uploaded', 'run', 'Uploading…');
        entry.info = await uploadFile(entry); entry.id = entry.info.id;
        stage(entry, 'uploaded', 'done'); stage(entry, 'reading', 'run', 'Reading the file…');
        if (entry.info.needs_ocr) {
          if (!/\.pdf$/i.test(file.name)) throw new Error('This image has no readable text.');
          await ocrPages(entry);
        }
        stage(entry, 'reading', 'done'); stage(entry, 'extracting', 'run', 'Extracting the records…');
        entry.preview = await api(`/${entry.id}/preview`, { method: 'POST', body: JSON.stringify({ settings: entry.settings }) });
        markChecked(entry);
      } catch (e) { failStage(entry, e.message); }
      renderList(); renderReview();
    }
  }
  /** after a preview: extracting / identifying / validating are done, or wait for the person (type not recognised, nothing valid) */
  function markChecked(entry) {
    const p = entry.preview, s = p.summary || {};
    entry.stages.extracting = 'done';
    entry.stages.identifying = p.category ? 'done' : 'wait';
    entry.stages.validating = !p.category ? 'todo' : 'done';
    entry.status = !p.category ? 'Choose what kind of document this is'
      : p.kind === 'report' ? `Report compared with the books (${s.differences || 0} difference(s))`
      : p.kind === 'gst2b' ? (s.gst2b ? `GSTR-2B: ${s.gst2b.matched} matched, ${s.gst2b.in_2b_not_in_books} not in your books — review and save to the GST Portal` : `${s.valid || 0} valid invoice line(s) — review`)
      : s.valid ? `${s.valid} valid of ${s.records} — review and click Import below` : `${s.records || 0} record(s), none valid yet — correct them`;
    if (p.category && p.kind !== 'report') entry.stages.saving = 'todo';
    if (p.kind === 'report') { entry.stages.saving = 'skip'; entry.stages.updating = 'skip'; entry.stages.completed = 'done'; } // a report is never saved as vouchers
  }
  const STAGE_STYLE = { done: 'bg-emerald-600 text-white border-emerald-600', run: 'bg-indigo-600 text-white border-indigo-600 animate-pulse', wait: 'bg-amber-100 text-amber-900 border-amber-400', fail: 'bg-red-600 text-white border-red-600', skip: 'bg-slate-100 text-slate-400 border-slate-200 line-through', todo: 'bg-white text-slate-400 border-slate-300' };
  const STAGE_MARK = { done: '✓', run: '…', wait: '!', fail: '✕', skip: '–', todo: '' };
  function stagesHtml(entry, small) {
    return `<div class="flex flex-wrap gap-1 ${small ? 'mt-1' : ''}" data-stages="${entry.key}">${STAGES.map(([k, label]) => { const st = entry.stages[k] || 'todo';
      return `<span title="${label}: ${st}" class="inline-flex items-center gap-0.5 border rounded-full ${small ? 'px-1 text-[9px]' : 'px-2 py-0.5 text-[10px]'} font-bold ${STAGE_STYLE[st]}">${STAGE_MARK[st] ? STAGE_MARK[st] + ' ' : ''}${small ? label.split(' ')[0] : label}</span>`; }).join('')}</div>`;
  }
  function renderStages(entry) { const el = document.querySelector(`#di-review [data-stages="${entry.key}"]`); if (el) el.outerHTML = stagesHtml(entry); }

  // ---------------------------------------------------------------------------------------------------------------- rendering
  const STATUS_CLASS = { ok: 'bg-emerald-100 text-emerald-800', error: 'bg-red-100 text-red-800', duplicate: 'bg-amber-100 text-amber-800', exists: 'bg-slate-200 text-slate-700', reference: 'bg-indigo-100 text-indigo-800' };
  const STATUS_LABEL = { ok: 'valid', error: 'needs review', duplicate: 'duplicate', exists: 'exists', reference: 'compared' };
  function renderList() {
    const box = $('#di-files'); if (!box) return;
    box.innerHTML = files.length ? files.map((f) => `<button type="button" data-key="${f.key}" class="di-file w-full text-left p-2.5 rounded-lg border ${active === f ? 'border-indigo-500 bg-indigo-50' : 'border-slate-200 bg-white hover:border-indigo-300'}">
      <div class="flex items-center justify-between gap-2"><span class="font-bold text-slate-800 truncate">${esc(f.file.name)}</span><span class="text-[10px] text-slate-500 whitespace-nowrap">${(f.file.size / 1024).toFixed(0)} KB</span></div>
      <div class="text-[11px] ${f.error ? 'text-red-700' : 'text-slate-600'} mt-0.5">${esc(f.error || f.status)}</div>
      ${f.preview ? `<div class="text-[10px] text-slate-500 mt-0.5">${esc(f.preview.category_label || 'type not recognised')} · ${f.preview.summary.records || 0} record(s)</div>` : ''}
      ${f.progress && f.progress < 100 ? `<div class="h-1 bg-slate-200 rounded mt-1"><div class="h-1 bg-indigo-500 rounded" style="width:${f.progress}%"></div></div>` : ''}
      ${f.stages ? stagesHtml(f, true) : ''}
    </button>`).join('') : '<div class="text-slate-400 text-xs p-2">No documents yet.</div>';
    box.querySelectorAll('.di-file').forEach((b) => b.addEventListener('click', () => { active = files.find((f) => f.key === b.dataset.key); renderList(); renderReview(); }));
  }

  const opt = (list, sel, blank) => (blank ? `<option value="">${blank}</option>` : '') + list.map((l) => `<option value="${l.id}" ${String(sel) === String(l.id) ? 'selected' : ''}>${esc(l.name)}</option>`).join('');
  const COLS = {
    register: [['date', 'Date'], ['invoice_no', 'Invoice'], ['party', 'Party'], ['taxable', 'Taxable', 1], ['cgst', 'CGST', 1], ['sgst', 'SGST', 1], ['igst', 'IGST', 1], ['total', 'Total', 1]],
    payments: [['date', 'Date'], ['party', 'Party'], ['amount', 'Amount', 1], ['mode', 'Mode'], ['reference', 'Ref']],
    transactions: [['date', 'Date'], ['voucher_type', 'Type'], ['voucher_no', 'No.']],
    bank_statement: [['date', 'Date'], ['description', 'Description'], ['withdrawal', 'Withdrawal', 1], ['deposit', 'Deposit', 1], ['balance', 'Balance', 1]],
    party_list: [['name', 'Name'], ['gstin', 'GSTIN'], ['phone', 'Phone'], ['email', 'E-mail'], ['city', 'City']],
    stock_statement: [['name', 'Item'], ['qty', 'Qty', 1], ['unit', 'Unit'], ['rate', 'Rate', 1], ['value', 'Value', 1]],
    report: [['name', 'Name'], ['debit', 'Debit', 1], ['credit', 'Credit', 1]],
    quotation: [['date', 'Date'], ['quote_no', 'Quotation'], ['party', 'Customer'], ['status', 'Status'], ['expiry', 'Valid till'], ['total', 'Total', 1]],
    gstr2b: [['gstin', 'Supplier GSTIN'], ['party', 'Supplier'], ['invoice_no', 'Invoice'], ['date', 'Date'], ['taxable', 'Taxable', 1], ['igst', 'IGST', 1], ['cgst', 'CGST', 1], ['sgst', 'SGST', 1]],
    gst_report: [['name', 'Particulars'], ['taxable', 'Taxable', 1], ['igst', 'IGST', 1], ['cgst', 'CGST', 1], ['sgst', 'SGST', 1]],
    single: [['date', 'Date'], ['invoice_no', 'Number'], ['party', 'Party'], ['gstin', 'GSTIN'], ['taxable', 'Taxable', 1], ['cgst', 'CGST', 1], ['sgst', 'SGST', 1], ['igst', 'IGST', 1], ['total', 'Total', 1]],
    order: [['date', 'Date'], ['order_no', 'Order no.'], ['party', 'Party'], ['gstin', 'GSTIN'], ['total', 'Total', 1]]
  };
  const colsFor = (p) => (p.category === 'quotation' ? COLS.quotation : p.kind === 'order' ? COLS.order : /_invoice$|^expense_bill$|_note$/.test(p.category) && (p.records || []).length === 1 && (p.records[0].sheet === 'Document') ? COLS.single : /_register$|_invoice$|^expense_bill$|_note$/.test(p.category) ? COLS.register : ['payments', 'receipts'].includes(p.category) ? COLS.payments : COLS[p.category] || (p.kind === 'report' ? COLS.report : []));

  function renderReview() {
    const box = $('#di-review'); if (!box) return;
    const f = active;
    if (!f) { box.innerHTML = '<div class="text-slate-500 text-sm p-6 text-center">Upload a PDF, Excel, CSV or scanned document to see what was found in it.</div>'; return; }
    if (f.result && !f.correcting) { box.innerHTML = headHtml(f) + resultHtml(f); bindResult(f); return; }
    if (!f.preview) { box.innerHTML = `${headHtml(f)}${f.error ? '' : `<div class="p-6 text-sm text-slate-600">${esc(f.status)}</div>`}`; return; }
    const p = f.preview, s = p.summary || {}, cols = colsFor(p);
    const doneNs = new Set(((f.result && f.result.imported_ns) || []).map(String)); // correcting after an import: those are in the books already
    if (doneNs.size) p.records = p.records.filter((r) => !doneNs.has(String(r.n)));
    const canImport = p.kind !== 'report' && p.records.some((r) => r.status === 'ok');
    // the records the person UNticked are remembered (a record that becomes valid after a correction is ticked by default)
    const excluded = new Set((f.settings.excluded || []).map(String));
    const only = new Set(p.records.filter((r) => r.status === 'ok' && !excluded.has(String(r.n))).map((r) => String(r.n)));
    box.innerHTML = `${headHtml(f)}
      <div class="space-y-3">
        ${f.correcting ? `<div class="p-2 rounded bg-indigo-50 border border-indigo-200 text-indigo-900 text-xs flex flex-wrap items-center gap-2"><b>Correcting the rows that were not imported.</b> The ${doneNs.size} record(s) already imported are hidden and are not imported again. Click a value to fix it, Re-check, then Import.<button type="button" id="di-cancel-fix" class="ml-auto px-2 py-0.5 rounded border border-indigo-300 bg-white font-bold">Back to the result</button></div>` : ''}
        <div class="flex flex-wrap items-end gap-2">
          <label class="flex flex-col gap-0.5 text-xs"><span class="font-bold text-slate-700">This document is a</span>
            <select id="di-cat" class="border border-slate-300 rounded p-1.5 bg-white font-semibold">${!p.category ? '<option value="">-- choose --</option>' : ''}${p.categories.map((c) => `<option value="${c.id}" ${c.id === p.category ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}</select></label>
          <span class="text-[11px] text-slate-500 pb-1.5">${p.classification && p.classification.category === p.category ? `Recognised (${esc(p.classification.confidence)} confidence): ${esc((p.classification.reasons || []).join('; '))}` : p.category ? 'Chosen by you' : 'Could not tell what kind of document this is: choose it.'}</span>
        </div>
        <div class="flex flex-wrap items-center gap-2 p-2.5 rounded-lg border border-indigo-200 bg-indigo-50/70">
          <button type="button" id="di-import" ${canImport ? '' : 'disabled'} class="px-4 py-1.5 rounded bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white font-bold text-xs shadow-sm">${p.kind === 'gst2b' ? `Save reconciliation to the GST Portal (<span id="di-count" class="di-count">${only.size}</span> invoice(s))` : `Import ${p.kind === 'report' ? '' : `<span id="di-count" class="di-count">${only.size}</span> record(s)`}`}</button>
          <button type="button" id="di-recheck" class="px-3 py-1.5 rounded border border-slate-300 bg-white font-bold text-slate-700 hover:bg-slate-100 text-xs">Re-check</button>
          ${p.category === 'gst_report' || p.kind === 'gst2b' ? '<button type="button" id="di-open-gst" class="px-3 py-1.5 rounded border border-indigo-300 bg-white font-bold text-indigo-700 hover:bg-indigo-50 text-xs">Open the GST Portal</button>' : ''}
          <span id="di-busy" class="text-[11px] text-indigo-700 font-semibold"></span>
          <span class="text-[11px] text-slate-600 basis-full sm:basis-auto sm:ml-auto">${p.category === 'gst_report' ? 'GST return summary is compared only; nothing is posted.' : p.kind === 'gst2b' ? 'Matched with your purchases in the GST Portal. Nothing is posted.' : p.kind === 'report' ? 'Reports are compared, not imported.' : 'Valid ticked records post together cleanly. Click any cell below to edit, then Re-check.'}</span>
        </div>
        ${routeHtml(p)}
        ${p.already_imported ? `<div class="p-2 rounded bg-amber-50 border border-amber-200 text-amber-800 text-xs">This exact file was already imported (import #${p.already_imported.id}${p.already_imported.at ? ', ' + esc(p.already_imported.at) : ''}). Its records already in the books are marked as duplicates.</div>` : ''}
        ${(p.warnings || []).map((w) => `<div class="p-2 rounded bg-slate-50 border border-slate-200 text-slate-700 text-xs">${esc(w)}</div>`).join('')}
        ${p.kind === 'quotation' ? '<div class="p-2 rounded bg-indigo-50 border border-indigo-200 text-indigo-800 text-xs">Quotations are saved to the Quotations register with their status. They are not sales: nothing is posted to the ledgers until a quotation is accepted and converted into a sales invoice (Quotations > Convert to Invoice).</div>' : ''}
        ${p.unknown_items && p.unknown_items.length ? `<div class="p-2 rounded bg-slate-50 border border-slate-200 text-slate-700 text-xs"><b>New stock items</b> (created in "Imported Items" when you import): ${p.unknown_items.slice(0, 12).map((u) => esc(u.name)).join(', ')}${p.unknown_items.length > 12 ? '…' : ''}</div>` : ''}
        ${p.kind === 'report' && p.category !== 'gst_report' ? '<div class="p-2 rounded bg-indigo-50 border border-indigo-200 text-indigo-800 text-xs">A report is compared with your books line by line. It is never turned into vouchers (that would duplicate the entries it summarises).</div>' : ''}
        ${p.category === 'gst_report' ? gstCompareHtml(s.gst_compare) : ''}
        ${p.kind === 'gst2b' ? gstr2bHtml(s.gst2b) : ''}
        ${settingsHtml(f)}
        ${p.unknown_ledgers && p.unknown_ledgers.length ? unknownHtml(f) : ''}
        <div id="di-summary" class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded p-2">
          <span><b>${s.records || 0}</b> record(s)</span><span class="text-emerald-700"><b>${s.valid || 0}</b> valid</span><span class="text-red-700"><b>${s.errors || 0}</b> need review</span><span class="text-amber-700"><b>${s.duplicates || 0}</b> duplicate(s)</span>${s.existing ? `<span><b>${s.existing}</b> already in books / no entry</span>` : ''}
          ${p.kind === 'post' ? `<span>Total Dr <b class="font-mono">${money(s.total_debit)}</b></span><span>Total Cr <b class="font-mono">${money(s.total_credit)}</b></span>` : ''}
          ${s.sales_total ? `<span>Sales <b class="font-mono">${money(s.sales_total)}</b></span>` : ''}${s.purchase_total ? `<span>Purchases <b class="font-mono">${money(s.purchase_total)}</b></span>` : ''}${s.quotation_total ? `<span>Quoted <b class="font-mono">${money(s.quotation_total)}</b> (not revenue)</span>` : ''}${s.item_lines ? `<span><b>${s.item_lines}</b> item line(s) → stock</span>` : ''}${s.payments_to_record ? `<span><b>${s.payments_to_record}</b> payment(s) recorded with the invoices</span>` : ''}
          ${s.gst ? `<span>GST <b class="font-mono">${money(s.gst)}</b></span>` : ''}${s.invoice_total ? `<span>Invoice total <b class="font-mono">${money(s.invoice_total)}</b></span>` : ''}
          ${s.withdrawals != null ? `<span>Withdrawals <b class="font-mono">${money(s.withdrawals)}</b></span><span>Deposits <b class="font-mono">${money(s.deposits)}</b></span>` : ''}
          ${p.kind === 'report' && p.category !== 'gst_report' ? `<span>File Dr <b class="font-mono">${money(s.report_debit)}</b> · Cr <b class="font-mono">${money(s.report_credit)}</b></span><span><b>${s.differences || 0}</b> difference(s) with the books</span>` : ''}
          ${s.missing_fields && s.missing_fields.length ? `<span class="text-red-700">Missing: ${esc(s.missing_fields.join(', '))}</span>` : ''}
        </div>
        <div class="border border-slate-300 rounded-lg overflow-auto max-h-[52vh] text-xs">
          <table class="w-full min-w-[720px]"><thead class="bg-slate-800 text-white sticky top-0"><tr>
            <th class="p-2 w-8">${canImport ? '<input type="checkbox" id="di-all" checked title="Import every valid record">' : ''}</th><th class="p-2 text-left w-16">Row</th><th class="p-2 w-20">Status</th>
            ${cols.map((c) => `<th class="p-2 ${c[2] ? 'text-right' : 'text-left'}">${c[1]}</th>`).join('')}${p.category === 'transactions' ? '<th class="p-2 text-left">Ledger lines</th>' : ''}${p.kind === 'report' && p.category !== 'gst_report' ? '<th class="p-2 text-right">In books</th><th class="p-2 text-right">Difference</th>' : ''}
            <th class="p-2 text-left">Notes</th></tr></thead>
          <tbody>${p.records.map((r) => `<tr class="border-t border-slate-200 ${r.status === 'error' ? 'bg-red-50/60' : r.status === 'duplicate' ? 'bg-amber-50/60' : ''}" data-n="${r.n}">
            <td class="p-1.5 text-center">${r.status === 'ok' && canImport ? `<input type="checkbox" class="di-take" value="${r.n}" ${only.has(String(r.n)) ? 'checked' : ''}>` : ''}</td>
            <td class="p-1.5 text-slate-500 whitespace-nowrap">${esc(r.sheet && !/^Page 1|^Image|^Document/.test(r.sheet) ? r.sheet + ' · ' : '')}${r.row ? 'row ' + r.row : ''}</td>
            <td class="p-1.5 text-center"><span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${STATUS_CLASS[r.status] || ''}">${esc(STATUS_LABEL[r.status] || r.status)}</span>${r.edited ? '<div class="text-[9px] text-indigo-700">corrected</div>' : ''}</td>
            ${cols.map(([k, , num]) => `<td class="p-1 ${num ? 'text-right font-mono' : ''}"><span ${p.kind !== 'report' ? `contenteditable="true" class="di-cell block min-w-[3rem] px-1 rounded hover:bg-white focus:bg-white focus:outline focus:outline-1 focus:outline-indigo-400" data-k="${k}"` : ''}>${esc(r.data[k] == null ? '' : r.data[k])}</span></td>`).join('')}
            ${p.category === 'transactions' ? `<td class="p-1.5 text-[11px] text-slate-600">${(r.data.lines || []).map((l) => `${l.debit ? 'Dr' : 'Cr'} ${esc(l.ledger)} ${money(l.debit || l.credit)}`).join('<br>')}</td>` : ''}
            ${p.kind === 'report' && p.category !== 'gst_report' ? `<td class="p-1.5 text-right font-mono">${r.compare && r.compare.in_books != null ? money(r.compare.in_books) : '—'}</td><td class="p-1.5 text-right font-mono ${r.compare && r.compare.difference ? 'text-red-700 font-bold' : 'text-emerald-700'}">${r.compare && r.compare.difference != null ? money(r.compare.difference) : esc(r.compare && r.compare.note || '')}</td>` : ''}
            <td class="p-1.5 text-[11px]">${r.errors.map((e) => `<div class="text-red-700">${esc(e)}</div>`).join('')}${r.warnings.map((w) => `<div class="text-amber-700">${esc(w)}</div>`).join('')}${(r.voucher && r.voucher.inventory) || (r.quotation && r.quotation.items) ? `<div class="text-slate-600">${((r.voucher && r.voucher.inventory) || r.quotation.items).length} item line(s): ${((r.voucher && r.voucher.inventory) || r.quotation.items).slice(0, 4).map((i) => `${esc(i.item || i.item_name)} × ${i.quantity}${i.create ? ' <span class="text-indigo-700">(new item)</span>' : ''}`).join(', ')}${((r.voucher && r.voucher.inventory) || r.quotation.items).length > 4 ? '…' : ''}</div>` : ''}${r.data && r.data.payment_status ? `<div class="${r.data.payment_status === 'paid' ? 'text-emerald-700' : 'text-slate-600'}">Payment status: ${esc(r.data.payment_status)}${r.voucher && r.voucher.payment ? ` — a ${esc(r.voucher.payment.voucher_type)} through ${esc(r.voucher.payment.ledger)} is recorded with it` : ''}</div>` : ''}${r.quotation ? `<div class="text-slate-500">Saved to Quotations: taxable ${money(r.quotation.taxable)} + GST ${money(r.quotation.gst)} = ${money(r.quotation.total)}</div>` : ''}${r.voucher ? `<div class="text-slate-500">${esc(r.voucher.voucher_type)}: ${r.voucher.lines.map((l) => (l.debit ? 'Dr ' : 'Cr ') + esc(l.ledger)).join(', ')}</div>` : ''}</td>
          </tr>`).join('') || `<tr><td colspan="9" class="p-4 text-center text-slate-400">${p.category ? 'No records found in this document for that type.' : 'Choose what kind of document this is.'}</td></tr>`}</tbody></table>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <button type="button" id="di-recheck-bottom" class="px-3 py-1.5 rounded border border-slate-300 bg-white font-bold text-slate-700 hover:bg-slate-100 text-xs">Re-check</button>
          <button type="button" id="di-import-bottom" ${canImport ? '' : 'disabled'} class="px-4 py-1.5 rounded bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white font-bold text-xs">${p.kind === 'gst2b' ? `Save reconciliation to the GST Portal (<span class="di-count">${only.size}</span> invoice(s))` : `Import ${p.kind === 'report' ? '' : `<span class="di-count">${only.size}</span> record(s)`}`}</button>
        </div>
      </div>`;
    bindReview(f);
  }

  /** the import's status in words, where its records go, and the ledgers it will create (said before anything is saved) */
  const DOC_STATUS = { uploaded: ['Processing', 'bg-slate-200 text-slate-700'], needs_ocr: ['Processing', 'bg-slate-200 text-slate-700'], read: ['Draft', 'bg-sky-100 text-sky-800'], draft: ['Draft', 'bg-sky-100 text-sky-800'], needs_review: ['Needs review', 'bg-amber-100 text-amber-800'], imported: ['Posted', 'bg-emerald-100 text-emerald-800'], failed: ['Failed', 'bg-red-100 text-red-800'] };
  const statusChip = (st, extra = '') => { const [l, c] = DOC_STATUS[st] || [st || '?', 'bg-slate-200 text-slate-700']; return `<span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${c}">${esc(l)}${extra}</span>`; };
  function routeHtml(p) {
    const s = p.summary || {};
    const st = !p.category || s.needs_review ? 'needs_review' : 'draft';
    const dest = (s.destinations || []);
    const made = (p.new_ledgers || []);
    const parties = (p.unknown_ledgers || []).filter((u) => u.will_create);
    const ledgerItems = parties.map((u) => `${esc(u.name)} <span class="text-slate-500">(${esc(u.suggest || '')}${u.gstin ? ', GSTIN ' + esc(u.gstin) : ''}${u.spellings ? ', also written ' + u.spellings.map(esc).join(' / ') : ''})</span>`)
      .concat(made.map((m) => `${esc(m.name)} <span class="text-slate-500">(${esc(m.group)}: ${esc(m.why || '')})</span>`));
    return `<div class="p-2 rounded border border-slate-200 bg-white text-xs space-y-1">
      <div class="flex flex-wrap items-center gap-2">${statusChip(st)}<span class="text-slate-700">${st === 'draft' ? 'Ready to post: click the Import button below to save into your books.' : !p.category ? 'Choose what kind of document this is.' : `${s.needs_review} record(s) need your attention (in red below); the rest can be posted now or later.`}</span></div>
      ${dest.length ? `<div><b class="text-slate-700">Goes to:</b> ${dest.map((d) => `<span class="inline-block px-1.5 py-0.5 m-0.5 rounded bg-indigo-50 border border-indigo-200 text-indigo-800">${esc(d)}</span>`).join('')}</div>` : ''}
      ${ledgerItems.length ? `<div><b class="text-slate-700">New ledgers created when you import (${ledgerItems.length}):</b> ${ledgerItems.slice(0, 6).join(', ')}${ledgerItems.length > 6 ? `<details class="inline-block ml-1"><summary class="cursor-pointer font-semibold text-indigo-700">+ ${ledgerItems.length - 6} more — show all</summary><div class="mt-1 leading-relaxed">${ledgerItems.slice(6).join(', ')}</div></details>` : ''}</div>` : ''}
    </div>`;
  }

  const KIND_LABEL = { pdf: 'PDF', excel: 'Excel workbook', xls: 'Excel 97-2003 workbook', csv: 'CSV', image: 'Image' };
  /** file name, type, pages / sheets, rows read, and the processing stages */
  function headHtml(f) {
    const fi = (f.preview && f.preview.file_info) || (f.result && f.result.file_info) || (f.info ? { kind: f.info.kind, pages: f.info.pages } : null);
    const bits = [];
    if (fi) {
      bits.push(`<span>Type <b>${esc(KIND_LABEL[fi.kind] || fi.kind || '?')}</b></span>`);
      if (fi.pages && fi.kind === 'pdf') bits.push(`<span><b>${fi.pages}</b> page(s)</span>`);
      if (fi.sheets && fi.sheets.length) bits.push(`<span><b>${fi.sheets.length}</b> sheet(s): ${esc(fi.sheets.join(', '))}</span>`);
      if (fi.rows != null) bits.push(`<span><b>${fi.rows}</b> row(s) read</span>`);
      if (fi.ocr_confidence) bits.push(`<span>OCR confidence <b>${fi.ocr_confidence}%</b></span>`);
      if (fi.truncated) bits.push('<span class="text-red-700">File too long: only the first part was read</span>');
    }
    return `<div class="mb-3 space-y-1.5"><div class="text-xs text-slate-700 leading-relaxed"><span class="font-bold text-slate-900 text-sm">${esc(f.file.name)}</span>${[`<span class="text-slate-500">${(f.file.size / 1024).toFixed(0)} KB</span>`].concat(bits).map((x) => `<span class="text-slate-400"> &nbsp;·&nbsp; </span>${x}`).join('')}</div>
      ${f.stages ? stagesHtml(f) : ''}${f.error ? `<div class="p-2 rounded bg-red-50 border border-red-200 text-red-800 text-xs font-semibold">${esc(f.error)}</div>` : ''}</div>`;
  }

  function settingsHtml(f) {
    const p = f.preview, st = f.settings, d = p.defaults || {};
    const of = (g) => ledgers.filter((l) => g.includes(l.group_name));
    const parts = [];
    if (/^sales_/.test(p.category)) parts.push(`<label class="flex flex-col gap-0.5"><span class="font-bold text-slate-700">Sales account</span><select class="di-set border border-slate-300 rounded p-1.5 bg-white" data-k="sales_ledger_id">${opt(of(['Sales Accounts']), st.sales_ledger_id || (d.sales_ledger || {}).id)}</select></label>`);
    if (/^purchase_/.test(p.category)) parts.push(`<label class="flex flex-col gap-0.5"><span class="font-bold text-slate-700">Purchase account</span><select class="di-set border border-slate-300 rounded p-1.5 bg-white" data-k="purchase_ledger_id">${opt(of(['Purchase Accounts']), st.purchase_ledger_id || (d.purchase_ledger || {}).id)}</select></label>`);
    if (['payments', 'receipts', 'bank_statement'].includes(p.category)) parts.push(`<label class="flex flex-col gap-0.5"><span class="font-bold text-slate-700">${p.category === 'bank_statement' ? 'Bank account of this statement' : 'Bank / cash ledger (when the file does not say)'}</span><select class="di-set border border-slate-300 rounded p-1.5 bg-white" data-k="bank_ledger_id">${opt(of(['Bank Accounts', 'Cash-in-hand', 'Bank OD A/c']), st.bank_ledger_id || (d.bank_ledger || {}).id)}</select></label>`);
    if (p.category === 'expense_bill') parts.push(`<label class="flex flex-col gap-0.5"><span class="font-bold text-slate-700">Expense ledger</span><select class="di-set border border-slate-300 rounded p-1.5 bg-white" data-k="expense_ledger_id"><option value="">${d.expense_ledger ? 'As read: ' + esc(d.expense_ledger.name) : '-- choose --'}</option>${(d.expense_ledgers || []).map((l) => `<option value="${l.id}" ${String(st.expense_ledger_id) === String(l.id) ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></label>`);
    if ((p.summary || {}).missing_date || st.missing_date) parts.push(`<label class="flex flex-col gap-0.5"><span class="font-bold text-slate-700">Date for documents with no date printed</span><input type="date" class="di-set border border-slate-300 rounded p-1 bg-white" data-k="missing_date" value="${esc(st.missing_date || '')}" title="Used only for the records that have no date, and only when you choose it. Or type each date in its row."></label>`);
    if (p.category === 'party_list') parts.push(`<label class="flex flex-col gap-0.5"><span class="font-bold text-slate-700">These are</span><select class="di-set border border-slate-300 rounded p-1.5 bg-white" data-k="party_kind"><option value="customer" ${st.party_kind !== 'supplier' ? 'selected' : ''}>Customers</option><option value="supplier" ${st.party_kind === 'supplier' ? 'selected' : ''}>Suppliers</option></select></label>`);
    if (p.category === 'transactions') parts.push(`<label class="flex flex-col gap-0.5"><span class="font-bold text-slate-700">Type when the file has none</span><select class="di-set border border-slate-300 rounded p-1.5 bg-white" data-k="default_voucher_type">${['Journal', 'Payment', 'Receipt', 'Contra', 'Sales', 'Purchase'].map((t) => `<option ${st.default_voucher_type === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label>`);
    if (['sales_register', 'purchase_register', 'sales_invoice', 'purchase_invoice', 'expense_bill', 'credit_note', 'debit_note', 'sales_order', 'purchase_order', 'payments', 'receipts'].includes(p.category)) parts.push(`<label class="flex items-center gap-1.5 pb-1.5"><input type="checkbox" class="di-set" data-k="create_missing_parties" ${st.create_missing_parties !== false ? 'checked' : ''}> Create missing customers / suppliers</label>`);
    const hasItems = (p.records || []).some((r) => r.data && r.data.items && r.data.items.length);
    if (hasItems && /_register$|_invoice$|_note$|_order$/.test(p.category)) parts.push(`<label class="flex items-center gap-1.5 pb-1.5"><input type="checkbox" class="di-set" data-k="create_missing_items" ${st.create_missing_items !== false ? 'checked' : ''}> Create missing stock items</label>`);
    const hasPaid = (p.records || []).some((r) => r.data && r.data.payment_status === 'paid');
    if (hasPaid && /_register$|_invoice$/.test(p.category)) {
      parts.push(`<label class="flex items-center gap-1.5 pb-1.5"><input type="checkbox" class="di-set" data-k="record_payments" ${st.record_payments === true ? 'checked' : ''}> Also record the payment of invoices marked Paid</label>`);
      if (st.record_payments === true) parts.push(`<label class="flex flex-col gap-0.5"><span class="font-bold text-slate-700">Paid through</span><select class="di-set border border-slate-300 rounded p-1.5 bg-white" data-k="bank_ledger_id">${opt(of(['Bank Accounts', 'Cash-in-hand', 'Bank OD A/c']), st.bank_ledger_id || (d.bank_ledger || {}).id)}</select></label>`);
    }
    return parts.length ? `<div class="flex flex-wrap items-end gap-3 text-xs">${parts.join('')}</div>` : '';
  }
  function unknownHtml(f) {
    const p = f.preview, map = f.settings.ledger_map || {};
    const needChoice = p.unknown_ledgers.some((u) => !map[u.name] && !u.will_create);
    const open = needChoice || p.unknown_ledgers.length <= 6;
    return `<details ${open ? 'open' : ''} class="border border-amber-200 bg-amber-50 rounded p-2 text-xs">
      <summary class="font-bold text-amber-800 cursor-pointer">Ledgers in the file not yet in your books (${p.unknown_ledgers.length}${needChoice ? ' — map required' : ' — auto-created on import, click to remap'})</summary>
      <div class="space-y-1.5 mt-2 max-h-56 overflow-y-auto pr-1">${p.unknown_ledgers.map((u) => { const cur = map[u.name] || (u.will_create ? `create:${u.suggest_group_id}` : ''); return `<div class="flex flex-wrap items-center gap-2"><span class="font-semibold min-w-[10rem]">${esc(u.name)}</span><span class="text-slate-500">(${u.records} record(s))</span>
        <select class="di-map border border-slate-300 rounded p-1 bg-white" data-name="${esc(u.name)}"><option value="">-- leave out (records stay as errors) --</option>
          <optgroup label="Create it under">${groups.map((g) => `<option value="create:${g.id}" ${cur === 'create:' + g.id ? 'selected' : ''}>Create under ${esc(g.name)}</option>`).join('')}</optgroup>
          <optgroup label="It is an existing ledger">${ledgers.map((l) => `<option value="${l.id}" ${String(cur) === String(l.id) ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</optgroup></select></div>`; }).join('')}</div></details>`;
  }

  function collect(f) {
    const box = $('#di-review');
    const cat = $('#di-cat', box); if (cat && cat.value) f.settings.category = cat.value;
    box.querySelectorAll('.di-set').forEach((el) => { f.settings[el.dataset.k] = el.type === 'checkbox' ? el.checked : el.value; });
    box.querySelectorAll('.di-map').forEach((el) => { f.settings.ledger_map = f.settings.ledger_map || {}; if (el.value) f.settings.ledger_map[el.dataset.name] = el.value; else delete f.settings.ledger_map[el.dataset.name]; });
    const takes = [...box.querySelectorAll('.di-take')];
    if (takes.length) {
      const was = new Set((f.settings.excluded || []).map(String));
      takes.forEach((c) => { if (c.checked) was.delete(c.value); else was.add(c.value); });
      f.settings.excluded = [...was];
      f.settings.only = takes.filter((c) => c.checked).map((c) => c.value); // what the server imports
    }
  }
  async function recheck(f) {
    collect(f);
    const busy = $('#di-busy'); if (busy) busy.textContent = 'Checking…';
    try { f.preview = await api(`/${f.id}/preview`, { method: 'POST', body: JSON.stringify({ settings: f.settings }) }); if (f.stages) markChecked(f); }
    catch (e) { alert(e.message); }
    renderList(); renderReview();
  }
  function bindReview(f) {
    const box = $('#di-review');
    const og = $('#di-open-gst', box); if (og) og.addEventListener('click', () => openReport('gst'));
    const cat = $('#di-cat', box); if (cat) cat.addEventListener('change', () => { delete f.settings.only; delete f.settings.edits; delete f.settings.excluded; recheck(f); });
    box.querySelectorAll('.di-set, .di-map').forEach((el) => el.addEventListener('change', () => recheck(f)));
    box.querySelectorAll('.di-cell').forEach((el) => el.addEventListener('blur', () => {
      const n = el.closest('tr').dataset.n, k = el.dataset.k, v = el.textContent.trim();
      const rec = f.preview.records.find((r) => String(r.n) === n); if (!rec || String(rec.data[k] == null ? '' : rec.data[k]) === v) return;
      f.settings.edits = f.settings.edits || {}; f.settings.edits[n] = { ...(f.settings.edits[n] || {}), [k]: v };
      el.classList.add('bg-indigo-50');
    }));
    const all = $('#di-all', box); if (all) all.addEventListener('change', () => { box.querySelectorAll('.di-take').forEach((c) => { c.checked = all.checked; }); count(); });
    const count = () => { const n = box.querySelectorAll('.di-take:checked').length; box.querySelectorAll('.di-count').forEach((c) => { c.textContent = n; }); };
    box.querySelectorAll('.di-take').forEach((c) => c.addEventListener('change', count));
    $('#di-recheck', box).addEventListener('click', () => recheck(f));
    const recheckBot = $('#di-recheck-bottom', box); if (recheckBot) recheckBot.addEventListener('click', () => recheck(f));
    const imp = $('#di-import', box);
    const impBot = $('#di-import-bottom', box); if (impBot && imp) impBot.addEventListener('click', () => imp.click());
    if (imp) imp.addEventListener('click', async () => {
      collect(f);
      const n = (f.settings.only || []).length;
      if (!n) { alert('Tick at least one valid record to import.'); return; }
      if (!confirm(`Import ${n} record(s) from "${f.file.name}" into your books now?\n\nThey are saved together: if any one fails, none is saved.`)) return;
      imp.disabled = true; if (impBot) impBot.disabled = true; $('#di-busy').textContent = 'Importing…';
      if (!f.stages) f.stages = {};
      stage(f, 'saving', 'run', 'Saving…');
      try {
        f.result = await api(`/${f.id}/commit`, { method: 'POST', body: JSON.stringify({ settings: { ...f.settings, continue: !!f.correcting } }) });
      } catch (e) {
        stage(f, 'saving', 'wait', 'Nothing was imported');
        alert(`Nothing was imported: ${e.message}`); imp.disabled = false; if (impBot) impBot.disabled = false; $('#di-busy').textContent = ''; return;
      }
      f.correcting = false;
      // the books changed: this screen's own lists (parties, items, Gateway totals, an open dashboard) load the new figures too
      // (other screens and devices are told by the server's live updates)
      try { if (f.result && f.result.imported_now && window.RRESync && typeof window.RRESync.refresh === 'function') window.RRESync.refresh(); } catch (e) { /* the next screen opened loads fresh data anyway */ }
      stage(f, 'saving', 'done'); stage(f, 'updating', 'run', 'Updating the books…');
      await updateModules(f);
      renderList(); renderReview();
    });
    const back = $('#di-cancel-fix', box); if (back) back.addEventListener('click', () => { f.correcting = false; renderReview(); });
  }
  /** after saving: refresh the screens that show the new data (ledger lists, Day Book, dashboard) and confirm the server read it all back */
  async function updateModules(f) {
    try { if (typeof loadMasters === 'function') await loadMasters(); } catch (e) { /* the lists refresh on the next visit */ }
    try { if (typeof loadGatewayInfo === 'function') loadGatewayInfo(); if (typeof loadDashboard === 'function') loadDashboard(); } catch (e) { /* ignore */ }
    try { window.dispatchEvent(new CustomEvent('rre:data-changed', { detail: { source: 'doc-import', id: f.id } })); } catch (e) { /* ignore */ }
    const v = f.result.verification || {};
    const ok = (v.vouchers_found || 0) === (v.vouchers_expected || 0) && v.balanced !== false;
    stage(f, 'updating', ok ? 'done' : 'fail');
    stage(f, 'completed', ok ? 'done' : 'fail', ok ? `Imported ${f.result.imported} record(s)` : 'Saved, but the check found a problem');
  }
  function resultHtml(f) {
    const r = f.result, c = r.created || {}, t = r.totals || {}, v = r.verification || null;
    const stat = (label, val, cls = '') => `<div class="border border-slate-200 rounded p-2 bg-white"><div class="text-[10px] uppercase tracking-wide text-slate-500">${label}</div><div class="font-bold text-sm font-mono ${cls}">${val}</div></div>`;
    return `<div class="space-y-3 text-xs">
      <div class="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-semibold">${r.replayed ? 'Already imported earlier: ' : ''}${r.imported} record(s) imported from ${esc(r.file_name)} (${esc(r.category_label)}). ${r.rejected ? `${r.rejected} not imported (reasons below).` : ''}${r.no_entry ? ` ${r.no_entry} needed no entry (already in the books, or an advance applied to an invoice).` : ''}</div>
      <div class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
        ${stat('Records found', r.records != null ? r.records : (r.summary || {}).records || 0)}${stat('Valid', r.valid != null ? r.valid : (r.summary || {}).valid || 0, 'text-emerald-700')}
        ${stat('Imported', r.imported, 'text-emerald-700')}${stat('Duplicates', r.duplicates != null ? r.duplicates : (r.summary || {}).duplicates || 0, 'text-amber-700')}${stat('Rejected', r.rejected || 0, r.rejected ? 'text-red-700' : '')}
        ${stat('Total Dr', money(t.debit || 0))}${stat('Total Cr', money(t.credit || 0))}${stat('GST', money(t.gst || 0))}
      </div>
      ${v && v.vouchers_expected ? `<div class="p-2 rounded border ${v.vouchers_found === v.vouchers_expected && v.balanced ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-red-200 bg-red-50 text-red-800'}">
        <b>Checked in the books:</b> ${v.vouchers_found} of ${v.vouchers_expected} voucher(s) found, ${v.balanced ? 'every one balanced (Dr = Cr)' : '<b>a voucher is not balanced</b>'}; Day Book date(s): ${esc((v.dates || []).slice(0, 6).join(', '))}${(v.dates || []).length > 6 ? '…' : ''}.
        ${v.ledgers && v.ledgers.length ? `<div class="mt-1">${v.ledgers.map((l) => `<span class="whitespace-nowrap">${esc(l.name)}: <b class="font-mono">${money(l.closing)} ${l.type}</b></span>`).join('<span class="text-slate-400"> &nbsp;·&nbsp; </span>')}</div><div class="text-[10px] text-slate-500 mt-0.5">Closing balances of the ledgers these vouchers touched, read back after saving.</div>` : ''}</div>` : ''}
      ${c.vouchers && c.vouchers.length ? `<div><div class="font-bold text-slate-700 mb-1">Vouchers posted (they are in the Day Book, ledgers, GST and reports)</div><div class="flex flex-wrap gap-1.5">${c.vouchers.slice(0, 300).map((v) => `<button type="button" class="di-v px-2 py-0.5 rounded border border-slate-300 bg-white hover:bg-indigo-50 font-mono" data-id="${v.id}">${esc(v.voucher_type)} ${esc(v.voucher_no)} · ${money(v.total)}</button>`).join('')}</div></div>` : ''}
      ${c.ledgers && c.ledgers.length ? `<div>New ledgers: ${c.ledgers.map((l) => `${esc(l.name)} (${esc(l.group)})`).join(', ')}</div>` : ''}
      ${c.parties && c.parties.length ? `<div>Customers / suppliers created: ${c.parties.length}</div>` : ''}
      ${c.quotations && c.quotations.length ? `<div><div class="font-bold text-slate-700 mb-1">Saved to Quotations (not revenue until converted to an invoice)</div><div class="flex flex-wrap gap-1.5">${c.quotations.map((q) => `<span class="px-2 py-0.5 rounded border border-slate-300 bg-white font-mono">${esc(q.quote_no)} · ${esc(q.customer)} · ${esc(q.status)} · ${money(q.total)}</span>`).join('')}</div><button type="button" id="di-quotes" class="mt-1.5 px-3 py-1 rounded border border-slate-300 bg-white font-bold">Open Quotations</button></div>` : ''}
      ${c.orders && c.orders.length ? `<div><div class="font-bold text-slate-700 mb-1">Saved to Orders as draft(s) (nothing is posted until goods are received / invoiced there)</div><div class="flex flex-wrap gap-1.5">${c.orders.map((o) => `<span class="px-2 py-0.5 rounded border border-slate-300 bg-white font-mono">${esc(o.number)} · ${esc(o.party)}${o.reference ? ' · ref ' + esc(o.reference) : ''} · ${money(o.total)}</span>`).join('')}</div><button type="button" id="di-orders" data-kind="${esc(c.orders[0].kind)}" class="mt-1.5 px-3 py-1 rounded border border-slate-300 bg-white font-bold">Open ${c.orders[0].kind === 'sales' ? 'Sales' : 'Purchase'} Orders</button></div>` : ''}
      ${c.payments && c.payments.length ? `<div>Payments recorded with the invoices marked Paid: ${c.payments.map((x) => `${esc(x.voucher_type)} ${esc(x.voucher_no)} (against ${esc(x.against)}) ${money(x.total)}`).join(', ')}</div>` : ''}
      ${c.items && c.items.length ? `<div>Stock items created: ${c.items.map((x) => esc(x.name)).join(', ')}</div>` : ''}
      ${c.gst_run ? `<div class="p-2 rounded border border-indigo-200 bg-indigo-50 text-indigo-900">Saved in the GST Portal as GSTR-2B reconciliation #${c.gst_run.id}${c.gst_run.period ? ' for ' + esc(c.gst_run.period) : ''}: <b>${c.gst_run.summary.matched}</b> matched, <b>${c.gst_run.summary.mismatched}</b> with different amounts, <b>${c.gst_run.summary.in_2b_not_in_books}</b> in 2B but not in your books, <b>${c.gst_run.summary.in_books_not_in_2b}</b> in your books but not in 2B (input credit at risk ${money(c.gst_run.summary.tax_in_books_not_in_2b_itc_at_risk)}). <button type="button" id="di-gst-run" data-id="${c.gst_run.id}" class="ml-1 underline font-bold">Open it in the GST Portal</button></div>` : ''}
      ${c.bank_import ? `<div class="p-2 rounded border border-indigo-200 bg-indigo-50 text-indigo-900">${c.bank_import.rows} statement line(s) are in Bank Reconciliation.${c.bank_matching && !c.bank_matching.error ? ` <b>${c.bank_matching.suggested}</b> match vouchers already in your books (${c.bank_matching.high_confidence} with high confidence) — confirm them; <b>${c.bank_matching.new_lines}</b> are not in your books — record them as new vouchers there. Balances change only for what you confirm or record.` : ''}<div><button type="button" id="di-bank" class="mt-1.5 px-3 py-1 rounded bg-indigo-600 text-white font-bold" data-ledger="${c.bank_matching ? c.bank_matching.bank_ledger_id : ''}" data-import="${c.bank_import.import_id}">Match &amp; reconcile in Banking</button></div></div>` : ''}
      ${r.rejected_records && r.rejected_records.length ? `<div><div class="font-bold text-slate-700 mb-1">Not imported</div>${r.rejected_records.map((x) => `<div>${x.row ? 'Row ' + x.row : '#' + x.n}: <span class="text-red-700">${esc(x.reason || x.status)}</span></div>`).join('')}</div>` : ''}
      <div class="flex flex-wrap gap-2">${r.rejected && f.id ? '<button type="button" id="di-fix" class="px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-600 text-slate-900 font-bold">Correct the rejected rows</button>' : ''}${goButtons(r)}<button type="button" id="di-daybook" class="px-3 py-1.5 rounded bg-indigo-600 text-white font-bold">Open the Day Book</button><button type="button" id="di-history-btn" class="px-3 py-1.5 rounded border border-slate-300 bg-white font-bold">Import History</button></div></div>`;
  }
  function bindResult(f) {
    const box = $('#di-review');
    const fix = $('#di-fix', box);
    if (fix) fix.addEventListener('click', async () => {
      fix.disabled = true; fix.textContent = 'Loading the rows…';
      try {
        f.settings = { ...((f.preview && f.preview.settings) || f.settings || {}) }; delete f.settings.only; delete f.settings.excluded;
        f.preview = await api(`/${f.id}/preview`, { method: 'POST', body: JSON.stringify({ settings: f.settings }) });
        f.correcting = true; renderReview();
      } catch (e) { alert(e.message); fix.disabled = false; fix.textContent = 'Correct the rejected rows'; }
    });
    box.querySelectorAll('.di-v').forEach((b) => b.addEventListener('click', () => { if (typeof viewVoucherDetail === 'function') viewVoucherDetail(parseInt(b.dataset.id, 10)); }));
    const d = $('#di-daybook', box); if (d) d.addEventListener('click', () => openReport('daybook'));
    const ob = $('#di-orders', box); if (ob) ob.addEventListener('click', () => { if (window.RREInventory) window.RREInventory.open(ob.dataset.kind === 'sales' ? '/sales-orders' : '/purchase-orders'); });
    const qb = $('#di-quotes', box); if (qb) qb.addEventListener('click', () => { if (typeof openQuotations === 'function') openQuotations(); });
    const bb = $('#di-bank', box); if (bb) bb.addEventListener('click', () => { if (window.RREBank && window.RREBank.openImport) window.RREBank.openImport(parseInt(bb.dataset.ledger, 10), parseInt(bb.dataset.import, 10)); else openReport('bank-recon'); });
    const h = $('#di-history-btn', box); if (h) h.addEventListener('click', () => tab('history'));
    const gr = $('#di-gst-run', box); if (gr) gr.addEventListener('click', () => { if (window.RREGst) window.RREGst.showRun(parseInt(gr.dataset.id, 10)); else openReport('gst'); });
    const go = (sel, fn) => { const b = $(sel, box); if (b) b.addEventListener('click', fn); };
    go('#di-go-dash', () => { if (typeof showView === 'function') showView('view-dashboard'); if (typeof loadDashboard === 'function') loadDashboard(); });
    go('#di-go-gst', () => openReport('gst')); go('#di-go-stock', () => openReport('stock-summary')); go('#di-go-parties', () => openReport('chart-accounts'));
  }
  /** where an import's records went: GST (when they carry GST), stock, customers / suppliers */
  function goButtons(r) {
    const c = r.created || {}, t = r.totals || {}, b = (id, label) => `<button type="button" id="${id}" class="px-3 py-1.5 rounded border border-indigo-300 bg-white font-bold text-indigo-700 hover:bg-indigo-50">${label}</button>`;
    return [c.vouchers && c.vouchers.length ? b('di-go-dash', 'Open the Dashboard') : '', t.gst > 0 && !c.gst_run ? b('di-go-gst', 'Open the GST Portal (GSTR-1 / 3B include these)') : '', c.items && c.items.length ? b('di-go-stock', 'Open the Stock Summary') : '', (c.parties && c.parties.length) || (c.ledgers && c.ledgers.length) ? b('di-go-parties', 'Open the Chart of Accounts') : ''].join('');
  }
  /** a GSTR-2B's reconciliation with the purchase vouchers, before it is saved */
  function gstr2bHtml(g) {
    if (!g) return '<div class="p-2 rounded bg-slate-50 border border-slate-200 text-slate-700 text-xs">No valid invoice line to reconcile yet: correct the rows below.</div>';
    const tile = (label, n, cls) => `<div class="border rounded p-2 ${cls}"><div class="text-[10px] uppercase tracking-wide">${label}</div><div class="font-bold text-sm">${n}</div></div>`;
    return `<div class="p-2 rounded bg-indigo-50 border border-indigo-200 text-indigo-900 text-xs space-y-2"><div><b>GSTR-2B goes to the GST Portal.</b> Its invoices are matched with your purchase vouchers${g.period ? ' of ' + esc(g.period) : ''}; saving keeps this reconciliation in the GST Portal. Nothing is posted.</div>
      <div class="grid grid-cols-2 sm:grid-cols-5 gap-2">${tile('Matched', g.matched, 'bg-emerald-50 border-emerald-200 text-emerald-800')}${tile('Different amounts', g.mismatched, 'bg-amber-50 border-amber-200 text-amber-800')}${tile('Probable', g.probable, 'bg-blue-50 border-blue-200 text-blue-800')}${tile('In 2B, not in your books', g.in_2b_not_in_books, 'bg-red-50 border-red-200 text-red-800')}${tile('In your books, not in 2B', g.in_books_not_in_2b, 'bg-red-50 border-red-200 text-red-800')}</div>
      <div>Tax matched ${money(g.tax_matched)} · tax in 2B missing from your books ${money(g.tax_in_2b_not_in_books)} · input credit at risk ${money(g.tax_in_books_not_in_2b_itc_at_risk)}</div></div>`;
  }
  /** a GSTR-1 / 3B summary next to the GST in the books for the same month */
  function gstCompareHtml(c) {
    if (!c || !c.sides || !c.sides.length) return '<div class="p-2 rounded bg-slate-50 border border-slate-200 text-slate-700 text-xs">No GST amounts (taxable, IGST, CGST, SGST) were found in this file to compare.</div>';
    const K = [['taxable', 'Taxable'], ['igst', 'IGST'], ['cgst', 'CGST'], ['sgst', 'SGST'], ['cess', 'Cess']];
    return `<div class="p-2 rounded bg-indigo-50 border border-indigo-200 text-indigo-900 text-xs space-y-2"><div><b>GST return compared with your books${c.period ? ' for ' + esc(c.period) : ''}.</b> ${c.note ? esc(c.note) : 'Nothing is posted: the return summarises entries that are already vouchers.'}</div>
      ${c.sides.map((sd) => `<table class="w-full bg-white border border-indigo-200 rounded"><thead><tr class="text-slate-600"><th class="p-1.5 text-left">${esc(sd.label)}</th>${K.map(([, l]) => `<th class="p-1.5 text-right">${l}</th>`).join('')}</tr></thead><tbody>
        <tr><td class="p-1.5">In the file</td>${K.map(([k]) => `<td class="p-1.5 text-right font-mono">${money(sd.in_file[k])}</td>`).join('')}</tr>
        <tr><td class="p-1.5">In your books</td>${K.map(([k]) => `<td class="p-1.5 text-right font-mono">${money(sd.in_books[k])}</td>`).join('')}</tr>
        <tr class="font-bold"><td class="p-1.5">Difference</td>${K.map(([k]) => `<td class="p-1.5 text-right font-mono ${Math.abs(sd.difference[k]) >= 1 ? 'text-red-700' : 'text-emerald-700'}">${money(sd.difference[k])}</td>`).join('')}</tr></tbody></table>`).join('')}</div>`;
  }

  // ---------------------------------------------------------------------------------------------------------------- history
  async function renderHistory() {
    const box = $('#di-history'); if (!box) return;
    box.innerHTML = '<div class="p-4 text-slate-500 text-xs">Loading…</div>';
    try {
      const rows = await api('');
      const co = (typeof appState !== 'undefined' && appState.company && appState.company.name) || '';
      box.innerHTML = `<div class="border border-slate-300 rounded-lg overflow-x-auto text-xs"><table class="w-full min-w-[860px]"><thead class="bg-slate-800 text-white"><tr>
        <th class="p-2 text-left">Document</th><th class="p-2 text-left">Uploaded by</th><th class="p-2 text-left">Uploaded</th><th class="p-2 text-left">Company</th><th class="p-2 text-left">Type</th>
        <th class="p-2 text-right">Detected</th><th class="p-2 text-right">Imported</th><th class="p-2 text-right">Rejected</th><th class="p-2 text-left">Status</th><th class="p-2 text-left">Error</th><th class="p-2"></th></tr></thead><tbody>
        ${rows.map((h) => `<tr class="border-t border-slate-200"><td class="p-2 font-semibold">${esc(h.file_name)}</td><td class="p-2">${esc(h.uploaded_by)}</td><td class="p-2 font-mono">${esc(h.uploaded_at)}</td><td class="p-2">${esc(co)}</td><td class="p-2">${esc(h.category || '—')}</td>
          <td class="p-2 text-right">${h.detected || 0}</td><td class="p-2 text-right">${h.imported || 0}</td><td class="p-2 text-right">${h.rejected || 0}</td>
          <td class="p-2">${statusChip(h.status)}${h.status === 'imported' && h.rejected ? `<div class="text-[10px] text-amber-700">${h.rejected} need review</div>` : ''}${h.status === 'failed' && h.error ? `<div class="text-[10px] text-red-700 max-w-[14rem] truncate" title="${esc(h.error)}">${esc(h.error)}</div>` : ''}${h.imported_at ? `<div class="text-[10px] text-slate-500">${esc(h.imported_by || '')} ${esc(h.imported_at)}</div>` : ''}</td>
          <td class="p-2 text-red-700 max-w-[16rem]">${esc(h.error || '')}</td>
          <td class="p-2 whitespace-nowrap"><button type="button" class="di-dl px-1.5 py-0.5 rounded border border-slate-300 text-[10px] font-bold" data-id="${h.id}" data-name="${esc(h.file_name)}">Original</button> ${['read', 'draft', 'needs_review', 'failed'].includes(h.status) ? `<button type="button" class="di-cont px-1.5 py-0.5 rounded border border-indigo-300 text-indigo-700 text-[10px] font-bold" data-id="${h.id}" title="Open it again, check it and import">Continue</button> ` : ''}${h.status === 'imported' ? `<button type="button" class="di-res px-1.5 py-0.5 rounded border border-slate-300 text-[10px] font-bold" data-id="${h.id}">Result</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="11" class="p-4 text-center text-slate-400">No documents imported yet.</td></tr>'}
      </tbody></table></div>`;
      box.querySelectorAll('.di-dl').forEach((b) => b.addEventListener('click', async () => {
        const res = await fetch(`${API()}/${b.dataset.id}/file`); if (!res.ok) { alert('The original file could not be opened.'); return; }
        const blob = await res.blob(); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = b.dataset.name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      }));
      // a document uploaded but not posted yet: read again with today's rules (the type is worked out again), checked, then Import
      box.querySelectorAll('.di-cont').forEach((b) => b.addEventListener('click', async () => {
        b.disabled = true;
        try {
          const d = await api(`/${b.dataset.id}`);
          const entry = { key: 'c' + d.id + Date.now(), file: { name: d.file_name, size: d.size || 0 }, id: d.id, status: 'Read', settings: {}, stages: {} };
          files.unshift(entry); active = entry; tab('import');
          stage(entry, 'uploaded', 'done'); stage(entry, 'reading', 'done'); stage(entry, 'extracting', 'run', 'Reading it again…'); renderList(); renderReview();
          entry.preview = await api(`/${d.id}/preview`, { method: 'POST', body: JSON.stringify({ settings: { category: null } }) });
          markChecked(entry);
        } catch (e) { if (active) failStage(active, e.message); }
        renderList(); renderReview();
      }));
      box.querySelectorAll('.di-res').forEach((b) => b.addEventListener('click', async () => {
        b.disabled = true;
        try {
          const d = await api(`/${b.dataset.id}`);
          const entry = { key: 'h' + d.id, file: { name: d.file_name, size: d.size || 0 }, id: d.id, status: `Imported ${d.imported} record(s)`, result: d.result, settings: {} };
          files.unshift(entry); active = entry; tab('import'); renderList(); renderReview();
        } catch (e) {
          alert(`Could not open import result: ${e.message}`);
        } finally {
          b.disabled = false;
        }
      }));
    } catch (e) { box.innerHTML = `<div class="p-4 text-red-700 text-xs">${esc(e.message)}</div>`; }
  }

  function tab(which) {
    const imp = which !== 'history';
    $('#di-tab-import').classList.toggle('hidden', !imp); $('#di-history').classList.toggle('hidden', imp);
    $('#di-t1').className = `px-3 py-1 rounded text-xs font-bold ${imp ? 'bg-amber-500 text-slate-900' : 'text-slate-300 hover:text-white'}`;
    $('#di-t2').className = `px-3 py-1 rounded text-xs font-bold ${!imp ? 'bg-amber-500 text-slate-900' : 'text-slate-300 hover:text-white'}`;
    if (!imp) renderHistory();
  }

  function build() {
    if ($('#view-doc-import')) return;
    const anchor = document.getElementById('view-daybook') || document.getElementById('view-gateway');
    const sec = document.createElement('section');
    sec.id = 'view-doc-import';
    sec.className = 'w-full max-w-6xl bg-white border border-slate-300 rounded-lg shadow-xl overflow-hidden hidden fade-in';
    sec.innerHTML = `
      <div class="bg-[#1f3a52] text-white px-5 py-2.5 flex flex-wrap gap-2 justify-between items-center">
        <div><h2 class="text-sm font-bold uppercase tracking-wider">Import Documents</h2><p class="text-[10px] text-slate-300">PDF · Excel · CSV · scanned documents → checked, previewed, then saved into the right place</p></div>
        <div class="flex items-center gap-1.5"><button type="button" id="di-t1">Upload &amp; Preview</button><button type="button" id="di-t2">History</button>
          <button type="button" onclick="window.RRENav ? RRENav.back() : showGateway()" class="ml-2 px-2.5 py-1 bg-slate-700 hover:bg-slate-600 rounded text-xs font-semibold">Esc</button></div>
      </div>
      <div id="di-tab-import" class="p-4 grid grid-cols-1 lg:grid-cols-[17rem_1fr] gap-4">
        <div class="space-y-2">
          <label id="di-drop" class="block border-2 border-dashed border-slate-300 rounded-lg p-4 text-center cursor-pointer hover:border-indigo-400 hover:bg-indigo-50/40">
            <input type="file" id="di-input" class="hidden" multiple accept=".pdf,.xlsx,.xls,.csv,.png,.jpg,.jpeg,.json">
            <div class="font-bold text-slate-700 text-sm">Drop files here or click to choose</div>
            <div class="text-[11px] text-slate-500 mt-1">Invoices, registers, payments, receipts, Day Book, bank statements, customer / supplier lists, stock statements, trial balance, GST reports. Up to 25 MB each.</div>
          </label>
          <div id="di-files" class="space-y-1.5 max-h-[60vh] overflow-y-auto"></div>
        </div>
        <div id="di-review" class="min-w-0"></div>
      </div>
      <div id="di-history" class="p-4 hidden"></div>`;
    anchor.parentElement.insertBefore(sec, anchor.nextSibling);
    try { if (typeof VIEWS !== 'undefined' && !VIEWS.includes('view-doc-import')) VIEWS.push('view-doc-import'); if (typeof VIEW_BREADCRUMBS !== 'undefined') VIEW_BREADCRUMBS['view-doc-import'] = 'Gateway of RRE Entries > Import Documents'; } catch (e) { /* ignore */ }
    $('#di-input').addEventListener('change', (e) => { addFiles([...e.target.files]); e.target.value = ''; });
    const drop = $('#di-drop');
    ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('border-indigo-500'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('border-indigo-500'); }));
    drop.addEventListener('drop', (e) => addFiles([...(e.dataTransfer && e.dataTransfer.files || [])]));
    $('#di-t1').addEventListener('click', () => tab('import')); $('#di-t2').addEventListener('click', () => tab('history'));
  }

  async function openDocImport(which) {
    build();
    showView('view-doc-import');
    tab(which === 'history' ? 'history' : 'import');
    try {
      const base = typeof API_BASE !== 'undefined' ? API_BASE : '/api';
      const [g, l] = await Promise.all([fetch(base + '/masters/groups').then((r) => r.json()), fetch(base + '/masters/ledgers').then((r) => r.json())]);
      groups = (g.data || []).sort((a, b) => a.name.localeCompare(b.name)); ledgers = (l.data || []).sort((a, b) => a.name.localeCompare(b.name));
    } catch (e) { /* lists stay empty; the preview still works */ }
    renderList(); renderReview();
  }
  /** the other places that take a file (AI Document Parser, bulk voucher import, bank statement import) hand PDF / Excel here */
  async function importFiles(list, opts = {}) {
    const arr = [...(list || [])].filter(Boolean);
    if (!arr.length) return;
    await openDocImport();
    await addFiles(arr, opts);
  }
  window.openDocImport = openDocImport;
  window.openImportModal = () => openDocImport(); // the top bar's Import button (Alt+O)
  document.addEventListener('keydown', (e) => {
    if (e.altKey && !e.ctrlKey && !e.shiftKey && (e.key === 'o' || e.key === 'O')) {
      const t = e.target; if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      e.preventDefault(); openDocImport();
    }
  });
  window.RREDocImport = { open: openDocImport, importFiles, _files: files };

  // AI Invoice / Bill Document Parser (Parse Invoice button, Alt+I): it only took pasted text; give it a real file upload
  function injectParserUpload() {
    const modal = document.getElementById('aiDocParserModal');
    if (!modal || document.getElementById('di-parser-upload')) return;
    const body = modal.querySelector('.p-5'); if (!body) return;
    // the main way in: a card in the modal's own colours (indigo, like its header and the Parse button), not a loud banner
    const block = document.createElement('label');
    block.id = 'di-parser-upload';
    block.className = 'flex items-center gap-3 border border-indigo-200 rounded-lg p-3 bg-indigo-50/40 cursor-pointer hover:border-indigo-400 transition-colors';
    block.innerHTML = `<input id="di-parser-file" type="file" class="hidden" multiple accept=".pdf,.xlsx,.xls,.csv,.png,.jpg,.jpeg,.json">
      <span class="shrink-0 w-9 h-9 rounded-lg bg-indigo-600 text-white flex items-center justify-center" aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg></span>
      <span class="flex-1 min-w-0">
        <span class="block font-bold text-indigo-900 text-[13px]">Upload a document</span>
        <span class="block text-[11px] text-slate-600 leading-snug">PDF, Excel, CSV or a photo / scan of an invoice — or drop it here. Every record is shown for review before anything is saved.</span></span>
      <span class="shrink-0 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded font-bold shadow-sm">Choose file</span>`;
    body.insertBefore(block, body.firstChild);
    const or = document.createElement('div');
    or.id = 'di-parser-or';
    or.className = 'flex items-center gap-2 text-[10px] uppercase tracking-wider text-slate-500';
    or.innerHTML = '<span class="flex-1 border-t border-slate-200"></span><span>or paste the text</span><span class="flex-1 border-t border-slate-200"></span>';
    block.after(or);
    const pick = (list) => { if (!list || !list.length) return; if (typeof closeModal === 'function') closeModal('aiDocParserModal'); importFiles(list); };
    block.querySelector('input').addEventListener('change', (e) => { const l = [...e.target.files]; e.target.value = ''; pick(l); });
    ['dragenter', 'dragover'].forEach((ev) => block.addEventListener(ev, (e) => { e.preventDefault(); block.classList.add('border-indigo-600'); }));
    ['dragleave', 'drop'].forEach((ev) => block.addEventListener(ev, (e) => { e.preventDefault(); block.classList.remove('border-indigo-600'); }));
    block.addEventListener('drop', (e) => pick([...(e.dataTransfer && e.dataTransfer.files || [])]));
  }
  // an "Import Documents" button in the header of the screens where imported data shows up: Day Book, Ledgers & Accounts,
  // Financial Statements (a trial balance / balance sheet / P&L file is compared with the books there, never posted)
  const SCREEN_BUTTONS = ['view-daybook', 'view-chart-accounts', 'view-balance-sheet', 'view-profit-loss', 'view-trial-balance', 'view-ratio-analysis'];
  const UPLOAD_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>';
  function injectScreenButtons() {
    for (const id of SCREEN_BUTTONS) {
      const sec = document.getElementById(id);
      if (!sec || sec.querySelector('.di-screen-btn')) continue;
      const bar = sec.firstElementChild && sec.firstElementChild.lastElementChild; // the header's button group
      if (!bar || bar === sec.firstElementChild.firstElementChild) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'di-screen-btn px-3 py-1 bg-indigo-600 hover:bg-indigo-500 text-white rounded text-xs font-bold inline-flex items-center gap-1.5';
      btn.title = 'Upload a PDF, Excel, CSV or scanned document and import it';
      btn.innerHTML = `${UPLOAD_SVG}<span>Import Documents</span>`;
      btn.addEventListener('click', () => openDocImport());
      bar.insertBefore(btn, bar.firstChild);
    }
  }
  function bootUi() { injectParserUpload(); injectScreenButtons(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootUi); else bootUi();
})();
