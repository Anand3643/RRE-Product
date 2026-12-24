/**
 * RRE Tally — UAE VAT screens (VAT invoice, saved invoices, VAT return figures, TRN) and, for companies whose books are not in rupees,
 * the currency shown on the existing screens. Nothing here does anything for an INR company in India.
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const base = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api');
  async function call(url, method, body) {
    const res = await fetch(base() + url, { method: method || 'GET', cache: 'no-store', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.success === false) throw new Error(j.error || `Request failed (${res.status})`);
    return j.data;
  }

  // ---------------------------------------------------------------- currency shown on the existing screens (display only)
  function showCurrency(code) {
    const label = code + ' ';
    const num = Number.prototype.toLocaleString;
    Number.prototype.toLocaleString = function (locale, options) { return num.call(this, locale === 'en-IN' ? 'en-US' : locale, options); }; // thousands, not lakhs
    const fix = (n) => {
      if (n.nodeType === 3) { if (n.nodeValue.includes('₹')) n.nodeValue = n.nodeValue.replace(/₹\s?/g, label); }
      else if (n.nodeType === 1 && !/^(SCRIPT|STYLE|TEXTAREA)$/.test(n.tagName)) n.childNodes.forEach(fix);
    };
    fix(document.body);
    new MutationObserver((list) => list.forEach((m) => (m.type === 'characterData' ? fix(m.target) : m.addedNodes.forEach(fix)))).observe(document.body, { subtree: true, childList: true, characterData: true });
  }

  // ---------------------------------------------------------------- VAT window
  const CATS = [['standard', 'Standard rated'], ['zero', 'Zero rated'], ['exempt', 'Exempt'], ['out_of_scope', 'Out of scope'], ['reverse_charge', 'Reverse charge']];
  const SUPPLY = { sales: [['local', 'Within the UAE'], ['export', 'Export']], purchase: [['local', 'Within the UAE'], ['import_goods', 'Import of goods'], ['import_services', 'Import of services']] };
  const field = 'w-full border border-slate-300 rounded p-1.5 bg-white font-normal';
  const button = 'px-3 py-1.5 bg-[#1f3a52] text-white rounded font-bold';
  let info = null, items = [], ledgers = [], timer = null, lastId = null, asked = 0;
  const sales = () => ['Sales', 'Credit Note'].includes($('vat-type').value);
  const note = () => ['Credit Note', 'Debit Note'].includes($('vat-type').value);
  const today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
  const msg = (t, bad) => { const el = $('vat-msg'); el.textContent = t || ''; el.className = 'text-[12px] ' + (bad ? 'text-red-700' : 'text-emerald-700'); };
  const opts = (rows) => rows.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join('');

  function addLine() {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td><select data-k="stock_item_id" class="${field}">${opts([['', '— description only —'], ...items.map((i) => [i.id, i.name])])}</select><input data-k="description" placeholder="Description" class="${field} mt-1"></td>
      <td><input data-k="quantity" value="1" inputmode="decimal" class="${field} text-right"></td><td><input data-k="price" inputmode="decimal" class="${field} text-right"></td>
      <td><input data-k="discount_pct" inputmode="decimal" placeholder="0" class="${field} text-right"></td><td><select data-k="category" class="${field}">${opts(CATS)}</select>
      <label class="vat-rec block text-[10px] mt-1"><input type="checkbox" data-k="recoverable" checked> VAT recoverable</label></td>
      <td class="text-right font-mono" data-net></td><td class="text-right font-mono" data-vat></td><td><button type="button" data-del class="text-red-700 font-bold" title="Remove line">✕</button></td>`;
    tr.querySelector('[data-del]').addEventListener('click', () => { if ($('vat-lines').children.length > 1) { tr.remove(); schedule(); } });
    tr.querySelector('[data-k=stock_item_id]').addEventListener('change', (e) => { const i = items.find((x) => String(x.id) === e.target.value); if (i) { tr.querySelector('[data-k=description]').value = i.name; if (Number(i.standard_price)) tr.querySelector('[data-k=price]').value = i.standard_price; } });
    $('vat-lines').appendChild(tr); side();
  }
  function side() {
    const s = sales();
    $('vat-party-label').textContent = s ? 'Customer' : 'Supplier';
    $('vat-emirate-box').classList.toggle('hidden', !s);
    $('vat-ref-label').textContent = note() ? 'Original invoice no. *' : s ? 'Reference' : "Supplier's invoice no.";
    const list = SUPPLY[s ? 'sales' : 'purchase'], old = $('vat-supply').value;
    $('vat-supply').innerHTML = opts(list); if (list.some((x) => x[0] === old)) $('vat-supply').value = old;
    document.querySelectorAll('#vatModal .vat-rec').forEach((e) => e.classList.toggle('hidden', s));
    const groups = s ? /debtor/i : /creditor/i, chosen = $('vat-party').value;
    $('vat-party').innerHTML = opts([['', 'Choose…'], ...ledgers.filter((l) => groups.test(l.group_name || '')).map((l) => [l.id, l.name])]);
    $('vat-party').value = chosen;
  }
  function body() {
    const lines = [...$('vat-lines').children].map((tr) => Object.fromEntries([...tr.querySelectorAll('[data-k]')].map((e) => [e.dataset.k, e.type === 'checkbox' ? e.checked : e.value.trim()])))
      .map((l) => ({ ...l, stock_item_id: l.stock_item_id ? Number(l.stock_item_id) : null }));
    return { voucher_type: $('vat-type').value, date: $('vat-date').value, party_ledger_id: Number($('vat-party').value) || null, party_trn: $('vat-party-trn').value.trim(), party_address: $('vat-address').value.trim(),
      emirate: $('vat-emirate').value, supply_type: $('vat-supply').value, inclusive: $('vat-inclusive').value === '1', reference_no: $('vat-ref').value.trim(), narration: $('vat-narration').value.trim(), lines };
  }
  async function preview() {
    const mine = ++asked, rows = [...$('vat-lines').children];
    const clear = () => { rows.forEach((tr) => { tr.querySelector('[data-net]').textContent = ''; tr.querySelector('[data-vat]').textContent = ''; }); $('vat-totals').textContent = ''; };
    if (!body().lines.some((l) => l.price)) return clear();
    try {
      const r = await call('/vat/preview', 'POST', body());
      if (mine !== asked) return;
      r.lines.forEach((l, i) => { if (rows[i]) { rows[i].querySelector('[data-net]').textContent = l.net; rows[i].querySelector('[data-vat]').textContent = l.category === 'reverse_charge' && !sales() ? `(${l.reverse_vat})` : l.vat; } });
      $('vat-totals').textContent = `Net AED ${r.net}   VAT AED ${r.vat}   Total AED ${r.total}${Number(r.reverse_vat) ? `   Reverse charge VAT AED ${r.reverse_vat}` : ''}`;
      msg('');
    } catch (e) { if (mine === asked) { clear(); msg(e.message, true); } }
  }
  const schedule = () => { clearTimeout(timer); timer = setTimeout(preview, 250); };

  async function print(id) {
    const d = await call(`/vat/invoices/${id}/print`);
    if (window.RREPrintDesign) { window.RREPrintDesign.print({ docType: 'gst_reports', title: 'VAT invoice', html: d.html }); return; }
    let f = $('vat-print-frame');
    if (!f) { f = document.createElement('iframe'); f.id = 'vat-print-frame'; f.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0'; document.body.appendChild(f); }
    f.onload = () => { f.contentWindow.focus(); f.contentWindow.print(); };
    f.srcdoc = d.html;
  }
  async function saved() {
    const rows = await call('/vat/invoices');
    $('vat-saved').innerHTML = rows.length ? '<table class="w-full"><thead><tr class="text-left text-slate-500"><th>Date</th><th>No.</th><th>Type</th><th>Party</th><th class="text-right">Net</th><th class="text-right">VAT</th><th class="text-right">Total</th><th></th></tr></thead><tbody>'
      + rows.map((r) => `<tr class="border-t border-slate-200"><td>${esc(r.date)}</td><td class="font-mono">${esc(r.voucher_no)}</td><td>${esc(r.voucher_type)}</td><td>${esc(r.party_name)}</td><td class="text-right font-mono">${esc(r.net)}</td><td class="text-right font-mono">${esc(r.vat)}</td><td class="text-right font-mono">${esc(r.total)}</td><td class="text-right"><button type="button" class="text-blue-700 font-bold" data-print="${esc(r.id)}">Print</button></td></tr>`).join('') + '</tbody></table>'
      : '<div class="text-slate-500">No VAT invoice yet.</div>';
    $('vat-saved').querySelectorAll('[data-print]').forEach((b) => b.addEventListener('click', () => print(b.dataset.print).catch((e) => msg(e.message, true))));
  }
  async function report() {
    const r = await call(`/vat/report?from=${encodeURIComponent($('vat-from').value)}&to=${encodeURIComponent($('vat-to').value)}`);
    const table = (title, rows) => `<tr class="bg-slate-100 font-bold"><td colspan="2">${title}</td><td class="text-right">Amount (AED)</td><td class="text-right">VAT (AED)</td></tr>` + rows.map((x) => `<tr class="border-t border-slate-200" data-box="${x.box}"><td class="font-mono">${x.box}</td><td>${esc(x.label)}</td><td class="text-right font-mono">${x.amount}</td><td class="text-right font-mono">${x.vat}</td></tr>`).join('');
    $('vat-report').innerHTML = `<table class="w-full">${table('VAT on sales and all other outputs', r.outputs)}${table('VAT on expenses and all other inputs', r.inputs)}</table>
      <div class="font-bold mt-2">Output VAT AED ${r.output_vat} − recoverable VAT AED ${r.input_vat} = <span data-net-vat>${Number(r.net_vat) < 0 ? 'refundable' : 'payable'} AED ${r.net_vat.replace('-', '')}</span></div>
      ${r.adjustments.length ? '<div class="mt-2 text-amber-800">Journal entries on VAT ledgers (not included in the boxes): ' + r.adjustments.map((a) => `${esc(a.voucher_no)} ${esc(a.ledger)} Dr ${esc(a.debit_amount)} Cr ${esc(a.credit_amount)}`).join('; ') + '</div>' : ''}
      <div class="mt-2 text-slate-500">Check these figures against your records before filing. This screen does not file the return.</div>`;
  }
  const tab = (name) => { ['invoice', 'saved', 'report'].forEach((t) => $('vat-tab-' + t).classList.toggle('hidden', t !== name)); msg('');
    if (name === 'saved') saved().catch((e) => msg(e.message, true)); if (name === 'report') report().catch((e) => msg(e.message, true)); };

  function build() {
    const m = document.createElement('div');
    m.id = 'vatModal'; m.className = 'modal-backdrop hidden';
    m.innerHTML = `
      <div class="bg-white rounded-xl shadow-2xl w-full max-w-5xl border border-slate-300 overflow-hidden text-xs">
        <div class="bg-[#1f3a52] text-white px-5 py-3 font-bold flex justify-between items-center"><span>UAE VAT</span><button type="button" id="vat-close" class="text-slate-300 hover:text-white">✕</button></div>
        <div class="p-4 space-y-3 max-h-[82vh] overflow-y-auto">
          <div class="flex flex-wrap gap-2 items-end">
            <button type="button" data-tab="invoice" class="${button}">New invoice</button><button type="button" data-tab="saved" class="${button}">Saved invoices</button><button type="button" data-tab="report" class="${button}">VAT return</button>
            <label class="ml-auto font-bold">Your TRN (15 digits)<input id="vat-trn" maxlength="15" inputmode="numeric" class="${field} font-mono"></label><button type="button" id="vat-trn-save" class="${button}">Save TRN</button>
          </div>
          <div id="vat-tab-invoice" class="space-y-2">
            <div class="grid grid-cols-4 gap-2 font-bold">
              <label>Type<select id="vat-type" class="${field}">${opts([['Sales', 'Sales invoice'], ['Purchase', 'Purchase invoice'], ['Credit Note', 'Credit note'], ['Debit Note', 'Debit note']])}</select></label>
              <label>Date<input id="vat-date" type="date" class="${field}"></label>
              <label><span id="vat-ref-label">Reference</span><input id="vat-ref" class="${field}"></label>
              <label>Prices are<select id="vat-inclusive" class="${field}">${opts([['0', 'excluding VAT'], ['1', 'including VAT']])}</select></label>
              <label><span id="vat-party-label">Customer</span><select id="vat-party" class="${field}"></select></label>
              <label>Or add a new one<span class="flex gap-1"><input id="vat-new-party" placeholder="Name" class="${field}"><button type="button" id="vat-add-party" class="${button}">Add</button></span></label>
              <label>Their TRN<input id="vat-party-trn" maxlength="15" class="${field} font-mono"></label>
              <label>Their address<input id="vat-address" class="${field}"></label>
              <label>Supply<select id="vat-supply" class="${field}"></select></label>
              <label id="vat-emirate-box">Emirate of supply<select id="vat-emirate" class="${field}"></select></label>
              <label class="col-span-2">Narration<input id="vat-narration" class="${field}"></label>
            </div>
            <table class="w-full"><thead><tr class="text-left text-slate-500"><th class="w-1/4">Item / description</th><th>Qty</th><th>Unit price</th><th>Disc %</th><th>VAT category</th><th class="text-right">Net</th><th class="text-right">VAT</th><th></th></tr></thead><tbody id="vat-lines"></tbody></table>
            <div class="flex justify-between items-center"><button type="button" id="vat-add-line" class="px-2 py-1 border border-slate-400 rounded font-bold">+ Add line</button><div id="vat-totals" class="font-bold text-sm whitespace-pre"></div></div>
            <div class="flex justify-end gap-2"><button type="button" id="vat-print-last" class="hidden px-3 py-1.5 border border-slate-400 rounded font-bold">Print last saved</button><button type="button" id="vat-save" class="px-4 py-1.5 bg-emerald-600 text-white rounded font-bold">Save invoice</button></div>
          </div>
          <div id="vat-tab-saved" class="hidden"><div id="vat-saved"></div></div>
          <div id="vat-tab-report" class="hidden space-y-2"><div class="flex gap-2 items-end font-bold"><label>From<input id="vat-from" type="date" class="${field}"></label><label>To<input id="vat-to" type="date" class="${field}"></label><button type="button" id="vat-run" class="${button}">Show</button></div><div id="vat-report"></div></div>
          <div id="vat-msg" role="status"></div>
        </div>
      </div>`;
    document.body.appendChild(m);
    $('vat-close').addEventListener('click', () => m.classList.add('hidden'));
    m.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => tab(b.dataset.tab)));
    $('vat-emirate').innerHTML = opts(info.emirates.map((e) => [e, e])); $('vat-emirate').value = 'Dubai';
    $('vat-date').value = today(); $('vat-to').value = today(); $('vat-from').value = today().slice(0, 8) + '01';
    $('vat-type').addEventListener('change', () => { $('vat-party').value = ''; side(); });
    $('vat-supply').addEventListener('change', () => { const s = $('vat-supply').value; if (s !== 'local') $('vat-lines').querySelectorAll('[data-k=category]').forEach((e) => { e.value = s === 'export' ? 'zero' : 'reverse_charge'; }); });
    $('vat-tab-invoice').addEventListener('input', schedule); $('vat-tab-invoice').addEventListener('change', schedule);
    $('vat-add-line').addEventListener('click', addLine);
    $('vat-run').addEventListener('click', () => report().catch((e) => msg(e.message, true)));
    $('vat-trn-save').addEventListener('click', async () => { try { info = await call('/vat/settings', 'PUT', { trn: $('vat-trn').value.trim() }); msg('TRN saved.'); } catch (e) { msg(e.message, true); } });
    $('vat-add-party').addEventListener('click', async () => {
      try {
        const name = $('vat-new-party').value.trim(); if (!name) throw new Error('Enter the name.');
        const want = sales() ? 'Sundry Debtors' : 'Sundry Creditors';
        const group = (await call('/masters/groups')).find((g) => g.name === want);
        await call('/masters/ledgers', 'POST', { name, group_id: group.id });
        ledgers = await call('/masters/ledgers'); side();
        $('vat-party').value = String(ledgers.find((l) => l.name === name).id); $('vat-new-party').value = ''; msg(`${name} added.`);
      } catch (e) { msg(e.message, true); }
    });
    $('vat-print-last').addEventListener('click', () => print(lastId).catch((e) => msg(e.message, true)));
    $('vat-save').addEventListener('click', async () => {
      const b = $('vat-save'); if (b.disabled) return; b.disabled = true;
      try {
        const r = await call('/vat/invoices', 'POST', body());
        lastId = r.id; $('vat-print-last').classList.remove('hidden');
        clearTimeout(timer); asked++;
        $('vat-lines').innerHTML = ''; addLine(); ['vat-ref', 'vat-narration'].forEach((id) => { $(id).value = ''; }); $('vat-totals').textContent = '';
        msg(`Saved ${r.voucher_type} ${r.voucher_no}: total AED ${r.total} (VAT AED ${r.vat}).`);
      } catch (e) { msg(e.message, true); } finally { b.disabled = false; }
    });
    return m;
  }
  async function open(type) {
    try {
      info = await call('/vat/settings');
      if (!info.applies) return;
      [items, ledgers] = await Promise.all([call('/masters/stock-items'), call('/masters/ledgers')]);
      const m = $('vatModal') || build();
      $('vat-trn').value = info.trn;
      if (type) $('vat-type').value = type;
      if (!$('vat-lines').children.length) addLine();
      side(); m.classList.remove('hidden'); tab('invoice');
    } catch (e) { alert(e.message); }
  }

  /** For a UAE company the Sales / Purchase / Credit Note / Debit Note keys open the VAT invoice instead of the GST one. */
  function redirect(name) {
    const original = window[name];
    if (typeof original !== 'function') return;
    window[name] = function (type, ...rest) {
      if (['Sales', 'Purchase', 'Credit Note', 'Debit Note'].includes(type)) return open(type);
      return original.call(this, type, ...rest);
    };
  }
  /** A company outside India has no GST: its entry points are hidden, and the GST key opens the VAT return (UAE) or says so. */
  function hideIndianGst(uae) {
    const style = document.createElement('style');
    style.textContent = '#inv-gst-panel, [data-goto-need="gst"], button[onclick="openReport(\'gst\')"], div[onclick="openReport(\'gst\')"] { display: none !important; }';
    document.head.appendChild(style);
    const report = window.openReport;
    if (typeof report !== 'function') return;
    window.openReport = function (name, ...rest) {
      if (name !== 'gst') return report.call(this, name, ...rest);
      if (uae) return open().then(() => tab('report'));
      return alert(info && info.tax_system === 'NONE' ? 'Tax is switched off for this company (no applicable tax).' : 'GST returns are for companies in India. Tax reports for this country are not available yet.');
    };
  }

  async function start() {
    let c;
    try { c = await call('/vat/settings'); } catch (e) { return; }
    info = c;
    if (c.currency && c.currency !== 'INR') showCurrency(c.currency);
    if ((c.country_code && c.country_code !== 'IN') || c.tax_system === 'NONE') hideIndianGst(c.applies); // no GST outside India, nor where tax was switched off
    if (!c.applies) return;
    redirect('openVoucherScreen'); redirect('switchVoucherType');
    const after = $('btn-currency') || $('top-company-number');
    if (after && !$('btn-vat')) {
      const b = document.createElement('button');
      b.id = 'btn-vat'; b.type = 'button'; b.textContent = 'VAT'; b.title = 'UAE VAT invoices and return';
      b.className = 'ml-2 px-2 py-0.5 bg-emerald-700 hover:bg-emerald-600 text-white border border-emerald-500 rounded text-[10px] font-bold';
      b.addEventListener('click', () => open());
      after.insertAdjacentElement('afterend', b);
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  window.RREVat = { open };
})();
