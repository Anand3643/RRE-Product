/**
 * RRE Tally — Print for every voucher: preview, print, PDF, and (for sales invoices) customization with saved templates.
 * Printing only reads the saved voucher; the document comes from /api/print.
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const api = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const SHOW_LABELS = { logo: 'Logo', companyAddress: 'Company address', companyContact: 'Company contact', companyGstin: 'Company GSTIN / PAN', billTo: 'Bill To', shipTo: 'Ship To', partyGstin: 'Customer GSTIN',
    placeOfSupply: 'Place of supply', reference: 'Reference', dueDate: 'Due date', description: 'Item description', hsn: 'HSN/SAC', quantity: 'Quantity', rate: 'Rate', discount: 'Discount', taxBreakdown: 'Tax breakdown',
    hsnSummary: 'HSN summary', amountWords: 'Amount in words', bank: 'Bank details', paymentTerms: 'Payment terms', narration: 'Narration', declaration: 'Declaration', terms: 'Terms & conditions', signature: 'Signature area' };
  const TEXTS = [['headerText', 'Header text'], ['bankDetails', 'Bank details'], ['paymentTerms', 'Payment terms / instructions'], ['declaration', 'Declaration'], ['terms', 'Terms & conditions'], ['footerText', 'Footer text']];
  const DETAILS = [['bill_name', 'Bill To name'], ['bill_address', 'Bill To address'], ['bill_gstin', 'Bill To GSTIN'], ['ship_name', 'Ship To name'], ['ship_address', 'Ship To address'], ['ship_gstin', 'Ship To GSTIN']];
  const EXTRA = [['country', 'Country'], ['phone', 'Phone'], ['email', 'E-mail'], ['website', 'Website']];

  let state = null; // { id, sales, templates, templateId, config, details, shown }
  let latest = 0, timer = null;

  async function call(method, path, body) {
    const r = await fetch(`${api()}/print${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({ success: false, error: `Request failed (${r.status})` }));
    if (!j.success) throw new Error(j.error || 'Request failed');
    return j.data;
  }
  const say = (text, bad) => { const el = $('vpr-msg'); if (el) { el.textContent = text || ''; el.className = bad ? 'text-red-700' : 'text-slate-600'; } };
  const ready = (on) => { $('vpr-print').disabled = $('vpr-pdf').disabled = !on; };
  const options = () => ({ template: state.templateId, config: state.config || undefined, details: state.sales ? state.details : undefined,
    pageSize: $('vpr-size').value, orientation: $('vpr-orientation').value, narration: $('vpr-narration').checked ? '1' : '0' });

  async function preview() {
    const mine = ++latest;
    ready(false); say('Preparing the preview…');
    try {
      const r = await fetch(`${api()}/print/voucher/${state.id}/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options()) });
      const text = await r.text();
      if (!r.ok) { let m = text; try { m = JSON.parse(text).error; } catch (e) { /* not JSON */ } throw new Error(m); }
      if (mine !== latest) return;
      $('vpr-frame').onload = () => { if (mine === latest) { ready(true); say(''); } };
      fit(); $('vpr-frame').srcdoc = text;
    } catch (e) { say(`The preview could not be made: ${e.message}`, true); }
  }
  // On a phone or tablet the page is shown whole, scaled to fit (at its real paper width), instead of being squeezed into a narrow column.
  const PAPER_MM = { A4: [210, 297], A5: [148, 210], Letter: [216, 279], Legal: [216, 356] };
  function fit() {
    const f = $('vpr-frame'), box = f && f.parentElement, m = $('voucherPrintModal'), ed = $('vpr-editor');
    if (!f || !box || !m || m.classList.contains('hidden')) return;
    const narrow = window.innerWidth < 900;
    box.style.flexDirection = narrow ? 'column' : ''; box.style.overflow = narrow ? 'hidden' : '';
    if (ed) { ed.style.width = narrow ? '100%' : '360px'; ed.style.maxHeight = narrow ? '36vh' : ''; }
    if (!narrow) { f.style.cssText = ''; return; }
    const [w, h] = PAPER_MM[$('vpr-size').value] || PAPER_MM.A4, land = $('vpr-orientation').value === 'landscape';
    const pageW = Math.round((land ? h : w) * 96 / 25.4), room = box.clientWidth || window.innerWidth - 40, k = Math.min(1, room / pageW);
    const availH = Math.max(240, Math.round(window.innerHeight * 0.6) - (ed && !ed.classList.contains('hidden') ? ed.offsetHeight : 0));
    f.style.cssText = `flex:none;width:${pageW}px;height:${Math.round(availH / k)}px;transform:scale(${k});transform-origin:0 0;margin-bottom:${Math.round(availH * (k - 1))}px`;
  }
  window.addEventListener('resize', fit);
  const later = () => { clearTimeout(timer); ready(false); timer = setTimeout(preview, 350); };

  function print() {
    try { const w = $('vpr-frame').contentWindow; w.focus(); w.print(); } catch (e) { say('Could not open the print dialog.', true); }
  }
  async function pdf() {
    say('Making the PDF…');
    try {
      const r = await fetch(`${api()}/print/voucher/${state.id}/pdf`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options()) });
      if (!r.ok) throw new Error(`Request failed (${r.status})`);
      if (!String(r.headers.get('Content-Type')).includes('application/pdf')) { print(); say('In the print window choose "Save as PDF".'); return; } // running in a plain browser
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement('a'); a.href = url; a.download = `${state.filename.replace(/[^A-Za-z0-9._-]+/g, '_')}.pdf`;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
      say('PDF saved.');
    } catch (e) { say(`The PDF could not be made: ${e.message}`, true); }
  }

  // ------------------------------------------------------------------ templates
  const current = () => state.templates.find((t) => t.id === state.templateId);
  function drawTemplates(data, selectId) {
    state.templates = data.templates;
    state.templateId = data.templates.some((t) => t.id === selectId) ? selectId : data.default_id;
    $('vpr-template').innerHTML = state.templates.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}${t.is_default ? ' ★' : ''}</option>`).join('');
    $('vpr-template').value = state.templateId;
    const t = current();
    state.config = JSON.parse(JSON.stringify(t.config));
    $('vpr-delete').disabled = t.builtin; $('vpr-restore').disabled = !t.builtin;
    $('vpr-size').value = state.config.pageSize; $('vpr-orientation').value = state.config.orientation; $('vpr-narration').checked = state.config.show.narration;
    fillEditor();
  }
  async function templateAction(action) {
    const t = current();
    try {
      let data; let select = t.id;
      if (action === 'save') { syncPage(); data = await call('PUT', `/templates/${t.id}`, { config: state.config }); }
      else if (action === 'copy') {
        const name = prompt('Name for the new template:', `${t.name.replace(' (default)', '')} copy`); if (!name) return;
        syncPage(); data = await call('POST', '/templates', { name, config: state.config }); select = data.id;
      } else if (action === 'rename') {
        const name = prompt('New name:', t.name); if (!name) return;
        data = await call('PUT', `/templates/${t.id}`, { name });
      } else if (action === 'delete') {
        if (!confirm(`Delete the template "${t.name}"?`)) return;
        data = await call('DELETE', `/templates/${t.id}`);
      } else if (action === 'default') data = await call('POST', `/templates/${t.id}/default`);
      else if (action === 'restore') {
        if (!confirm(`Restore "${t.name}" to its original settings?`)) return;
        data = await call('POST', `/templates/${t.id}/restore`);
      }
      drawTemplates(data, select); preview();
      setTimeout(() => say({ save: 'Template saved.', copy: 'Template created.', rename: 'Renamed.', delete: 'Deleted.', default: 'This is now the default template.', restore: 'Original settings restored.' }[action]), 600);
    } catch (e) { say(e.message, true); }
  }
  const syncPage = () => { state.config.pageSize = $('vpr-size').value; state.config.orientation = $('vpr-orientation').value; state.config.show.narration = $('vpr-narration').checked; };

  // ------------------------------------------------------------------ the editor
  const field = 'w-full border border-slate-300 rounded p-1 bg-white';
  const select = (key, label, list) => `<label class="block">${label}<select data-cfg="${key}" class="${field}">${list.map((v) => `<option value="${v}">${v}</option>`).join('')}</select></label>`;
  const section = (title, inner, open) => `<details ${open ? 'open' : ''} class="border border-slate-200 rounded"><summary class="cursor-pointer font-bold px-2 py-1 bg-slate-50">${title}</summary><div class="p-2 space-y-1">${inner}</div></details>`;
  function editorHtml() {
    return section('Bill To / Ship To (this invoice)', DETAILS.map(([k, l]) => `<label class="block">${l}${k.endsWith('address') ? `<textarea rows="2" data-det="${k}" class="${field}"></textarea>` : `<input data-det="${k}" class="${field}">`}</label>`).join('')
        + '<div class="flex gap-2"><button type="button" id="vpr-save-det" class="px-2 py-1 bg-emerald-600 text-white rounded font-bold">Save addresses</button><button type="button" id="vpr-reset-det" class="px-2 py-1 bg-slate-200 rounded font-bold">Use ledger details</button></div>'
        + '<div class="text-slate-500">Show or hide each block under “Sections and fields”; change its heading under “Labels”.</div>', true)
      + section('Layout and style', '<div class="grid grid-cols-2 gap-1">' + select('layout', 'Layout', ['classic', 'modern', 'compact']) + select('font', 'Font', ['Arial', 'Segoe UI', 'Calibri', 'Georgia', 'Times New Roman', 'Courier'])
        + `<label class="block">Font size<input type="number" min="8" max="18" step="0.5" data-cfg="fontSize" class="${field}"></label>` + select('spacing', 'Spacing', ['tight', 'normal', 'relaxed']) + select('headerAlign', 'Header alignment', ['left', 'center', 'right'])
        + `<label class="block">Margin (mm)<input type="number" min="4" max="30" data-cfg="margin" class="${field}"></label><label class="block">Colour<input type="color" data-cfg="accent" class="${field} h-7"></label></div>`
        + '<label class="block">Logo<input type="file" id="vpr-logo" accept="image/png,image/jpeg,image/webp,image/gif" class="w-full"></label><button type="button" id="vpr-nologo" class="text-blue-700 underline">Remove logo</button>')
      + section('Sections and fields', '<div class="grid grid-cols-2 gap-x-2">' + Object.entries(SHOW_LABELS).map(([k, l]) => `<label class="flex gap-1 items-center"><input type="checkbox" data-show="${k}">${l}</label>`).join('') + '</div>')
      + section('Header, bank, terms and footer', TEXTS.map(([k, l]) => `<label class="block">${l}<textarea rows="2" data-cfg="${k}" class="${field}"></textarea></label>`).join(''))
      + section('Labels', Object.keys(state.config.labels).map((k) => `<label class="block">${esc(k)}<input data-label="${k}" class="${field}"></label>`).join(''))
      + section('Company contact details', EXTRA.map(([k, l]) => `<label class="block">${l}<input data-extra="${k}" class="${field}"></label>`).join('') + '<button type="button" id="vpr-save-extra" class="px-2 py-1 bg-emerald-600 text-white rounded font-bold">Save contact details</button>');
  }
  function fillEditor() {
    const box = $('vpr-editor');
    if (!state.sales || !box.firstChild) return;
    box.querySelectorAll('[data-cfg]').forEach((el) => { el.value = state.config[el.dataset.cfg]; });
    box.querySelectorAll('[data-show]').forEach((el) => { el.checked = !!state.config.show[el.dataset.show]; });
    box.querySelectorAll('[data-label]').forEach((el) => { el.value = state.config.labels[el.dataset.label]; });
  }
  const fillDetails = () => $('vpr-editor').querySelectorAll('[data-det]').forEach((el) => { el.value = state.shown[el.dataset.det] || ''; });
  function edited(e) {
    const el = e.target, d = el.dataset;
    if (d.cfg) state.config[d.cfg] = el.value;
    else if (d.show) { state.config.show[d.show] = el.checked; if (d.show === 'narration') $('vpr-narration').checked = el.checked; }
    else if (d.label) state.config.labels[d.label] = el.value;
    else if (d.det) state.details[d.det] = el.value;
    else return;
    later();
  }
  async function setupEditor() {
    const box = $('vpr-editor');
    box.innerHTML = editorHtml();
    const d = await call('GET', `/voucher/${state.id}/details`);
    state.details = { ...d.saved }; state.shown = d.effective;
    fillEditor(); fillDetails();
    const extra = await call('GET', '/company-extra');
    box.querySelectorAll('[data-extra]').forEach((el) => { el.value = extra[el.dataset.extra] || ''; });
    $('vpr-save-det').onclick = async () => { try { const r = await call('PUT', `/voucher/${state.id}/details`, state.details); state.details = { ...r.saved }; state.shown = r.effective; fillDetails(); say('Addresses saved for this invoice.'); } catch (e) { say(e.message, true); } };
    $('vpr-reset-det').onclick = async () => { try { const r = await call('PUT', `/voucher/${state.id}/details`, {}); state.details = {}; state.shown = r.effective; fillDetails(); preview(); } catch (e) { say(e.message, true); } };
    $('vpr-save-extra').onclick = async () => { try { const b = {}; box.querySelectorAll('[data-extra]').forEach((el) => { b[el.dataset.extra] = el.value; }); await call('PUT', '/company-extra', b); preview(); } catch (e) { say(e.message, true); } };
    $('vpr-nologo').onclick = () => { state.config.logo = ''; $('vpr-logo').value = ''; later(); };
    $('vpr-logo').onchange = (e) => {
      const f = e.target.files[0]; if (!f) return;
      if (f.size > 500000) { say('Choose a logo picture smaller than 500 KB.', true); e.target.value = ''; return; }
      const reader = new FileReader(); reader.onload = () => { state.config.logo = reader.result; later(); }; reader.readAsDataURL(f);
    };
  }

  // ------------------------------------------------------------------ the window
  function modal() {
    let m = $('voucherPrintModal');
    if (m) return m;
    m = document.createElement('div');
    m.id = 'voucherPrintModal'; m.className = 'modal-backdrop hidden'; m.setAttribute('data-rre-nodirty', ''); m.style.zIndex = '70';
    const btn = 'px-2 py-1 bg-slate-200 hover:bg-slate-300 rounded font-bold disabled:opacity-40';
    m.innerHTML = `
      <div class="bg-white rounded-xl shadow-2xl w-full border border-slate-300 text-xs" style="max-width:1200px;max-height:96vh;overflow:auto">
        <div class="bg-[#1f3a52] text-white px-5 py-3 font-bold flex justify-between items-center"><span id="vpr-title">Print voucher</span><button type="button" id="vpr-close" class="text-slate-300 hover:text-white">✕</button></div>
        <div class="p-3 space-y-2">
          <div class="flex flex-wrap items-end gap-2">
            <span class="vpr-sales flex flex-wrap items-end gap-1">
              <label>Invoice template<select id="vpr-template" class="block border border-slate-300 rounded p-1 bg-white"></select></label>
              <button type="button" id="vpr-save" class="${btn}">Save template</button><button type="button" id="vpr-copy" class="${btn}">Duplicate / Save as</button><button type="button" id="vpr-rename" class="${btn}">Rename</button>
              <button type="button" id="vpr-default" class="${btn}">Set as default</button><button type="button" id="vpr-restore" class="${btn}">Restore original</button><button type="button" id="vpr-delete" class="${btn}">Delete</button>
              <button type="button" id="vpr-customize" class="px-2 py-1 bg-amber-500 text-white rounded font-bold">Invoice Customization</button>
            </span>
            <label>Paper<select id="vpr-size" class="block border border-slate-300 rounded p-1 bg-white"><option>A4</option><option>A5</option><option>Letter</option><option>Legal</option></select></label>
            <label>Orientation<select id="vpr-orientation" class="block border border-slate-300 rounded p-1 bg-white"><option value="portrait">Portrait</option><option value="landscape">Landscape</option></select></label>
            <label class="font-bold"><input type="checkbox" id="vpr-narration" checked> Narration</label>
            <button type="button" id="vpr-design-top" class="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded font-bold">Print Customisation (header, footer, logo)</button>
          </div>
          <div class="flex gap-2" style="height:62vh">
            <div id="vpr-editor" class="hidden overflow-auto space-y-1" style="width:360px;flex:none"></div>
            <iframe id="vpr-frame" title="Print preview" class="flex-1 border border-slate-300 bg-white"></iframe>
          </div>
          <div class="flex items-center gap-2">
            <button type="button" id="vpr-print" class="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded font-bold">Print</button>
            <button type="button" id="vpr-pdf" class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded font-bold">Save as PDF</button>
            <button type="button" id="vpr-design" class="px-3 py-1.5 bg-slate-200 hover:bg-slate-300 rounded font-bold">Print design (header, footer, logo)</button>
            <span id="vpr-msg" class="text-slate-600"></span>
          </div>
        </div>
      </div>`;
    document.body.appendChild(m);
    m.addEventListener('click', (e) => { if (e.target === m) m.classList.add('hidden'); });
    $('vpr-close').onclick = () => m.classList.add('hidden');
    $('vpr-print').onclick = print; $('vpr-pdf').onclick = pdf;
    $('vpr-design-top').onclick = () => $('vpr-design').onclick();
    $('vpr-design').onclick = () => window.RREPrintDesign.open({ title: state.filename, onSave: preview,
      getHtml: () => window.RREPrintDesign.raw(`${api()}/print/voucher/${state.id}/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options()) }) });
    for (const a of ['save', 'copy', 'rename', 'delete', 'default', 'restore']) $(`vpr-${a}`).onclick = () => templateAction(a);
    $('vpr-template').onchange = (e) => { drawTemplates({ templates: state.templates, default_id: e.target.value }, e.target.value); preview(); };
    for (const id of ['vpr-size', 'vpr-orientation']) $(id).onchange = () => { syncPage(); preview(); };
    $('vpr-narration').onchange = () => { syncPage(); fillEditor(); preview(); };
    $('vpr-customize').onclick = () => $('vpr-editor').classList.toggle('hidden');
    $('vpr-editor').addEventListener('input', edited);
    $('vpr-editor').addEventListener('change', edited);
    return m;
  }

  async function open(id) {
    const m = modal();
    m.classList.remove('hidden'); ready(false); say('Loading the voucher…');
    $('vpr-frame').srcdoc = ''; $('vpr-editor').classList.add('hidden'); $('vpr-editor').innerHTML = '';
    try {
      const j = await (await fetch(`${api()}/vouchers/${id}`)).json();
      if (!j.success) throw new Error(j.error || 'Voucher not found');
      const v = j.data;
      state = { id: v.id, sales: v.voucher_type === 'Sales', details: {}, shown: {}, filename: `${v.voucher_type}_${v.voucher_no}` };
      $('vpr-title').textContent = `Print ${v.voucher_type} ${state.sales ? 'invoice' : 'voucher'} ${v.voucher_no}`;
      m.querySelectorAll('.vpr-sales').forEach((el) => el.classList.toggle('hidden', !state.sales));
      drawTemplates(await call('GET', '/templates'));
      if (state.sales) await setupEditor();
      preview();
    } catch (e) { say(e.message, true); }
  }
  window.openVoucherPrint = open;

  // ------------------------------------------------------------------ where the Print buttons are
  let lastSaved = null;
  function toast(v) {
    let t = $('vpr-toast');
    if (!t) { t = document.createElement('div'); t.id = 'vpr-toast'; t.className = 'fixed bottom-4 right-4 bg-white border border-slate-300 shadow-xl rounded-lg p-3 text-xs flex items-center gap-2'; t.style.zIndex = '60'; document.body.appendChild(t); }
    t.innerHTML = `<span><b>${esc(v.voucher_type)} ${esc(v.voucher_no)}</b> saved.</span><button type="button" data-p class="px-3 py-1 bg-blue-600 text-white rounded font-bold">Print</button><button type="button" data-x class="text-slate-500">✕</button>`;
    t.querySelector('[data-p]').onclick = () => { t.remove(); open(v.id); };
    t.querySelector('[data-x]').onclick = () => t.remove();
    setTimeout(() => t.remove(), 30000);
  }
  window.addEventListener('rre:voucher-saved', (e) => { lastSaved = e.detail; toast(e.detail); });

  /** Saves the voucher on screen with the normal Save (all its checks), then shows the saved voucher on screen; returns its id, or null when it was not accepted. */
  async function saveThenReload() {
    window.__rrePrintAfterSave = true;
    try { await saveVoucherNow(); } finally { window.__rrePrintAfterSave = false; }
    const id = window.__rreSavedId; if (!id) return null; // not accepted: the reason was shown and everything typed is still there
    await openVoucherForAlter(id); // the saved voucher stays on screen, so a second Print cannot post it twice
    return id;
  }
  /** Print on the voucher screen -> straight to this voucher's print preview. A voucher not saved yet (or changed) is saved first. */
  let printing = false;
  async function printFromScreen() {
    if (printing) return; printing = true;
    try {
      const editing = typeof appState !== 'undefined' && appState.editingVoucher, nav = window.RREVoucherNav;
      if (editing && !(nav && nav.dirty())) return open(editing.id);
      if (editing) {
        const a = await nav.ask('This voucher has unsaved changes', 'Save the changes and print the voucher, or print the saved version as it is?', { save: 'Save & print', discard: 'Print saved version', cancel: 'Cancel' });
        if (a === 'cancel') return;
        if (a === 'discard') return open(editing.id);
      }
      const id = await saveThenReload(); if (id) open(id);
    } finally { printing = false; }
  }
  const onVoucherScreen = () => { const v = $('view-voucher'); return !!v && !v.classList.contains('hidden'); };
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('[onclick="window.print()"]');
    if (b && onVoucherScreen()) { e.preventDefault(); e.stopImmediatePropagation(); printFromScreen(); }
  }, true);
  window.addEventListener('keydown', (e) => {
    if ((e.altKey || e.ctrlKey || e.metaKey) && e.code === 'KeyP' && onVoucherScreen()) { e.preventDefault(); e.stopImmediatePropagation(); printFromScreen(); }
  }, true);
  function inject() {
    const form = $('form-voucher');
    if (!form || $('btn-print-voucher')) return;
    const save = form.querySelector('button[type="submit"]');
    const b = document.createElement('button');
    b.type = 'button'; b.id = 'btn-print-voucher'; b.textContent = 'Print';
    b.className = 'px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded font-bold';
    b.onclick = printFromScreen;
    if (save) save.parentNode.insertBefore(b, save); else form.appendChild(b);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', inject); else inject();
})();
