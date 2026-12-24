/**
 * RRE Tally — Display More report categories and the Ledgers / Groups browser.
 *
 *  - Display More: the reports are grouped in categories (Financial Statements, Ledgers, Group Reports, Sales, Purchase, Accounting
 *    Vouchers, Other); only the category names show until one is clicked. A "← Display More" button brings you back from a report.
 *  - Groups and ledgers: Group Summary / Group Vouchers / Group Outstanding walk the group tree (Bank Accounts -> Axis, HDFC, SBI ...);
 *    a ledger opens its statement (ledgervouchers.js: only that ledger's vouchers, running balance, date range, Export / Print, click a
 *    line to open the voucher). Ledger Monthly Summary shows one ledger month by month.
 *  - Nothing here posts or changes anything: every figure is read from the existing reports (trial balance, ledger statement, Day Book).
 */
(function () {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => (typeof formatCurrency === 'function' ? formatCurrency(n) : '₹' + Number(n || 0).toFixed(2));
  const day = (d) => (typeof formatDateDisplay === 'function' ? formatDateDisplay(d) : d);
  const base = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api');
  const period = () => (typeof reportPeriod === 'function' ? reportPeriod() : { from: null, to: null });
  const groups = () => (typeof appState !== 'undefined' && appState.groups) || [];
  const ledgers = () => (typeof appState !== 'undefined' && appState.ledgers) || [];

  // ---------- shared: CSV and print of a table ----------
  function csv(name, rows) {
    const cell = (v) => { const t = String(v == null ? '' : v); return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    const blob = new Blob(['﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name.replace(/[\\/:*?"<>|]+/g, '-');
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  function print(title, subtitle, rows) {
    const company = (typeof appState !== 'undefined' && appState.company && appState.company.name) || '';
    const num = (i) => /^(Debit|Credit|Balance|Amount|Count|Closing|Opening)/.test(rows[0][i]);
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>body{font:12px Arial,sans-serif;margin:18px;color:#111}h1{font-size:16px;margin:0}p{margin:2px 0 10px;color:#555}table{border-collapse:collapse;width:100%}th,td{border:1px solid #bbb;padding:4px 6px;text-align:left}th{background:#eee}td.n,th.n{text-align:right}</style></head><body><h1>${esc(company)}</h1><h1>${esc(title)}</h1><p>${esc(subtitle || '')}</p><table><thead><tr>${rows[0].map((h, i) => `<th class="${num(i) ? 'n' : ''}">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.slice(1).map((r) => `<tr>${r.map((c, i) => `<td class="${num(i) ? 'n' : ''}">${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></body></html>`;
    if (window.RREPrintDesign) { window.RREPrintDesign.print({ docType: 'ledger', title, html }); return; }
    const f = document.createElement('iframe'); f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    document.body.appendChild(f);
    const d = f.contentWindow.document; d.open(); d.write(html); d.close();
    setTimeout(() => { try { f.contentWindow.focus(); f.contentWindow.print(); } catch (e) { /* no printer window */ } setTimeout(() => f.remove(), 2000); }, 200);
  }
  /** The same table as a PDF file (desktop app); in a plain browser the print window offers "Save as PDF". */
  async function pdf(title, subtitle, rows) {
    try {
      const res = await fetch(`${base()}/reports/table-pdf`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title, subtitle, rows }) });
      if (res.status === 501) return print(title, subtitle, rows);
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Request failed (${res.status})`);
      const a = document.createElement('a'); a.href = URL.createObjectURL(await res.blob()); a.download = `${title.replace(/[\\/:*?"<>|]+/g, '-')}.pdf`;
      document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 30000);
    } catch (e) { alert(`The PDF could not be made: ${e.message}`); }
  }
  window.RREBooksUtil = { csv, print, pdf };

  async function getJson(path) {
    const res = await fetch(base() + path);
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.success === false) throw new Error(j.error || `Could not load (${res.status})`);
    return j;
  }
  async function needMasters() {
    if ((!groups().length || !ledgers().length) && typeof loadMasters === 'function') await loadMasters();
  }
  async function balances() { // closing balance of every ledger up to the end of the period (the Trial Balance's figures)
    const j = await getJson('/reports/trial-balance' + (period().to ? `?date=${period().to}` : ''));
    const m = new Map(); (j.data.items || []).forEach((i) => m.set(i.id, (Number(i.debit) || 0) - (Number(i.credit) || 0)));
    return m;
  }
  const side = (net) => (Math.abs(net) < 0.005 ? '' : money(Math.abs(net)) + (net > 0 ? ' Dr' : ' Cr'));

  function descendants(gid) { // the group and every group below it
    const ids = new Set([gid]); let grew = true;
    while (grew) { grew = false; groups().forEach((g) => { if (g.parent_id && ids.has(g.parent_id) && !ids.has(g.id)) { ids.add(g.id); grew = true; } }); }
    return ids;
  }
  const ledgersUnder = (gid) => { const ids = descendants(gid); return ledgers().filter((l) => ids.has(l.group_id)); };

  // which groups are unfolded in the group view is remembered
  const FOLD_KEY = 'rre_books_open';
  const foldSet = () => { try { return new Set(JSON.parse(localStorage.getItem(FOLD_KEY) || '[]')); } catch (e) { return new Set(); } };
  const foldSave = (set) => { try { localStorage.setItem(FOLD_KEY, JSON.stringify([...set])); } catch (e) { /* storage unavailable */ } };

  // ---------- the browser view ----------
  const TITLES = { ledger: 'Ledgers', summary: 'Group Summary', vouchers: 'Group Vouchers', outstanding: 'Group Outstanding' };
  let st = { mode: 'summary', gid: null, tab: 'summary', from: null, to: null, last: null };
  let balMap = new Map();

  function build() {
    if ($('#view-ledger-books')) return;
    const anchor = document.getElementById('view-ledger-vouchers') || document.getElementById('view-profit-loss') || document.getElementById('view-daybook');
    const sec = document.createElement('section');
    sec.id = 'view-ledger-books';
    sec.className = 'w-full max-w-6xl bg-white border border-slate-300 rounded-lg shadow-xl overflow-hidden hidden fade-in';
    sec.innerHTML = `
      <div class="bg-[#1f3a52] text-white px-5 py-2.5 flex flex-wrap gap-2 justify-between items-center">
        <div class="min-w-0"><h2 class="text-sm font-bold uppercase tracking-wider truncate" id="lb-title">Groups</h2><p class="text-[10px] text-slate-300" id="lb-sub"></p></div>
        <button type="button" onclick="showGateway()" class="px-2.5 py-1 bg-slate-700 hover:bg-slate-600 rounded text-xs font-semibold">Esc</button>
      </div>
      <div class="p-4 space-y-3 text-xs">
        <div id="lb-crumbs" class="flex flex-wrap items-center gap-1 font-semibold text-slate-600"></div>
        <div class="flex flex-wrap items-end gap-2 bg-slate-50 border border-slate-200 rounded-lg p-2.5" id="lb-bar"></div>
        <div id="lb-body" class="border border-slate-300 rounded-lg overflow-x-auto"></div>
        <div class="text-[10px] text-slate-500" id="lb-help"></div>
      </div>`;
    anchor.parentElement.insertBefore(sec, anchor.nextSibling);
    try { if (typeof VIEWS !== 'undefined' && !VIEWS.includes('view-ledger-books')) VIEWS.push('view-ledger-books'); if (typeof VIEW_BREADCRUMBS !== 'undefined') VIEW_BREADCRUMBS['view-ledger-books'] = 'Gateway of RRE Entries > Ledgers and Groups'; } catch (e) { /* breadcrumb only */ }
    sec.addEventListener('click', onClick);
    sec.addEventListener('input', (e) => { if (e.target.id === 'lb-search') filterRows(e.target.value); });
  }
  function onClick(e) {
    const fo = e.target.closest('[data-fold]'); if (fo) { e.stopPropagation(); const id = parseInt(fo.dataset.fold, 10), set = foldSet(); if (set.has(id)) set.delete(id); else set.add(id); foldSave(set); return render(); }
    const vg = e.target.closest('[data-vgid]'); if (vg) { e.stopPropagation(); return openGroup(parseInt(vg.dataset.vgid, 10), 'vouchers', true); }
    const g = e.target.closest('[data-gid]'); if (g) { const mode = TITLES[st.mode] ? st.mode : 'summary'; st.tab = mode === 'vouchers' ? 'vouchers' : 'summary'; return openGroup(g.dataset.gid === 'root' ? null : parseInt(g.dataset.gid, 10), mode, true); }
    const l = e.target.closest('[data-lid]');
    if (l && st.mode === 'party') { const s = { ...st }; return window.openLedgerStatement(parseInt(l.dataset.lid, 10), { from: s.from, to: s.to, backFn: () => openParty(s.title, s.groupNames, s), backLabel: s.title }); }
    if (l) return st.mode === 'picker' ? pickLedger(parseInt(l.dataset.lid, 10)) : openLedger(parseInt(l.dataset.lid, 10));
    const v = e.target.closest('tr[data-vid]'); const open = window.viewVoucherInApp || window.viewVoucherDetail;
    if (v && typeof open === 'function') return open(parseInt(v.dataset.vid, 10));
    const t = e.target.closest('[data-tab]'); if (t) { st.tab = t.dataset.tab; return render(); }
    const m = e.target.closest('[data-month]'); if (m) { const [from, to] = m.dataset.month.split('|'); const lid = st.lid, mb = st.mback; return window.openLedgerStatement(lid, { from, to, backFn: () => openMonthly(lid, mb), backLabel: 'Monthly Summary' }); }
    if (e.target.closest('#lb-show')) { st.from = $('#lb-from').value || null; st.to = $('#lb-to').value || null; return st.mode === 'party' ? renderParty() : render(); }
    if (e.target.closest('#lb-csv')) return st.last && csv(st.last.name + '.csv', st.last.rows);
    if (e.target.closest('#lb-print')) return st.last && print(st.last.title, st.last.sub, st.last.rows);
    if (e.target.closest('#lb-pdf')) return st.last && pdf(st.last.title, st.last.sub, st.last.rows);
    if (e.target.closest('#lb-bills')) return openReport('outstandings');
  }
  function filterRows(q) {
    q = String(q || '').trim().toLowerCase();
    document.querySelectorAll('#lb-body tbody tr[data-name]').forEach((r) => { r.classList.toggle('hidden', !!q && !r.dataset.name.includes(q)); });
  }
  function crumbs() {
    const path = []; let g = groups().find((x) => x.id === st.gid);
    while (g) { path.unshift(g); g = g.parent_id ? groups().find((x) => x.id === g.parent_id) : null; }
    const link = (id, label) => `<button type="button" data-gid="${id}" class="text-indigo-700 hover:underline">${esc(label)}</button>`;
    $('#lb-crumbs').innerHTML = [link('root', TITLES[st.mode] || 'Groups'), ...path.map((p, i) => i === path.length - 1 ? `<span class="text-slate-900">${esc(p.name)}</span>` : link(p.id, p.name))].join(' <span class="text-slate-400">›</span> ');
  }
  const thead = (cols) => `<thead class="bg-slate-800 text-white"><tr>${cols.map(([c, r, w]) => `<th class="p-2 ${r ? 'text-right' : 'text-left'} ${w || ''}">${esc(c)}</th>`).join('')}</tr></thead>`;

  async function openGroup(gid, mode, fresh) {
    build(); await needMasters();
    if (fresh) { st = { mode, gid, tab: mode === 'vouchers' && gid ? 'vouchers' : 'summary', from: period().from, to: period().to, last: null }; }
    else { st.mode = mode; st.gid = gid; if (!st.from) { st.from = period().from; st.to = period().to; } if (mode !== 'vouchers' || !gid) st.tab = 'summary'; }
    showView('view-ledger-books'); window.scrollTo(0, 0);
    await render();
  }
  async function render() {
    const body = $('#lb-body'); body.innerHTML = '<div class="p-4 text-center text-slate-500">Loading…</div>';
    crumbs();
    $('#lb-title').textContent = TITLES[st.mode] || 'Groups';
    const grp = groups().find((x) => x.id === st.gid);
    $('#lb-sub').textContent = grp ? `${grp.name} · ${grp.nature || ''}` : 'Choose a group';
    try {
      if (st.tab === 'vouchers' && st.gid) await renderVouchers(grp); else await renderSummary(grp);
    } catch (e) { body.innerHTML = `<div class="p-4 text-center text-red-700">${esc(e.message)}</div>`; }
  }
  function bar(withDates) {
    const tabs = st.gid ? `<span class="flex gap-1"><button type="button" data-tab="summary" class="px-3 py-1.5 rounded font-bold ${st.tab === 'summary' ? 'bg-indigo-600 text-white' : 'border border-slate-300 bg-white text-slate-700'}">Summary</button><button type="button" data-tab="vouchers" class="px-3 py-1.5 rounded font-bold ${st.tab === 'vouchers' ? 'bg-indigo-600 text-white' : 'border border-slate-300 bg-white text-slate-700'}">Vouchers</button></span>` : '';
    const dates = withDates ? `<label class="flex flex-col gap-0.5"><span class="font-bold text-slate-700">From</span><input type="date" id="lb-from" value="${st.from || ''}" class="border border-slate-300 rounded p-1.5 bg-white"></label><label class="flex flex-col gap-0.5"><span class="font-bold text-slate-700">To</span><input type="date" id="lb-to" value="${st.to || ''}" class="border border-slate-300 rounded p-1.5 bg-white"></label><button type="button" id="lb-show" class="px-3 py-1.5 rounded bg-indigo-600 hover:bg-indigo-700 text-white font-bold">Show</button>` : '';
    const bills = st.mode === 'outstanding' ? '<button type="button" id="lb-bills" class="px-3 py-1.5 rounded border border-slate-300 bg-white font-bold text-slate-700 hover:bg-slate-100">Bill-wise outstandings →</button>' : '';
    $('#lb-bar').innerHTML = `${tabs}${dates}<input type="search" id="lb-search" placeholder="Search…" class="border border-slate-300 rounded p-1.5 bg-white min-w-[10rem]">${bills}<span class="ml-auto flex gap-1.5"><button type="button" id="lb-csv" class="px-3 py-1.5 rounded border border-slate-300 bg-white font-bold text-slate-700 hover:bg-slate-100">Export CSV</button><button type="button" id="lb-print" class="px-3 py-1.5 rounded border border-slate-300 bg-white font-bold text-slate-700 hover:bg-slate-100">Print</button><button type="button" id="lb-pdf" class="px-3 py-1.5 rounded border border-slate-300 bg-white font-bold text-slate-700 hover:bg-slate-100">PDF</button></span>`;
  }
  async function renderSummary(grp) {
    bar(false); balMap = await balances();
    const onlyOpen = st.mode === 'outstanding';
    const kids = groups().filter((g) => (grp ? g.parent_id === grp.id : (g.is_primary === 1 || !g.parent_id)));
    const sumOf = (gid) => ledgersUnder(gid).reduce((a, l) => a + (balMap.get(l.id) || 0), 0);
    const own = grp ? ledgers().filter((l) => l.group_id === grp.id) : [];
    const rows = [['Name', 'Debit', 'Credit']];
    let tr = '', tDr = 0, tCr = 0;
    const cells = (net) => `<td class="p-2 text-right font-mono">${net > 0.004 ? money(net) : ''}</td><td class="p-2 text-right font-mono">${net < -0.004 ? money(-net) : ''}</td>`;
    const openSet = foldSet();
    const pad = (d) => `style="padding-left:${8 + d * 20}px"`;
    const emitLedger = (l, d) => {
      const net = balMap.get(l.id) || 0; if (onlyOpen && Math.abs(net) < 0.005) return;
      tr += `<tr data-name="${esc(l.name.toLowerCase())}" data-lid="${l.id}" class="border-t border-slate-200 hover:bg-indigo-50 cursor-pointer"><td class="p-2 text-indigo-800" ${pad(d + 1)}>${esc(l.name)}</td>${cells(net)}</tr>`;
      rows.push([' '.repeat(Math.max(0, d) * 2) + l.name, net > 0 ? net.toFixed(2) : '', net < 0 ? (-net).toFixed(2) : '']);
    };
    const emitGroup = (g, d) => {
      const net = sumOf(g.id); if (onlyOpen && Math.abs(net) < 0.005) return;
      const n = ledgersUnder(g.id).length, open = openSet.has(g.id);
      const subs = groups().filter((x) => x.parent_id === g.id);
      tr += `<tr data-name="${esc(g.name.toLowerCase())}" data-gid="${g.id}" class="border-t border-slate-200 hover:bg-indigo-50 cursor-pointer font-semibold"><td class="p-2" ${pad(d)}><button type="button" data-fold="${g.id}" aria-expanded="${open}" class="w-5 text-slate-500 hover:text-slate-900" title="Fold / unfold">${open ? '▾' : '▸'}</button>${esc(g.name)} <span class="text-[10px] font-normal text-slate-500">(${n} ledger${n === 1 ? '' : 's'})</span> <button type="button" data-vgid="${g.id}" class="ml-2 px-1.5 py-0.5 rounded border border-slate-300 bg-white text-[10px] font-bold text-slate-600 hover:bg-slate-100" title="See every voucher entry under this group">Entries</button></td>${cells(net)}</tr>`;
      rows.push([' '.repeat(d * 2) + g.name, net > 0 ? net.toFixed(2) : '', net < 0 ? (-net).toFixed(2) : '']);
      if (open) { subs.forEach((c) => emitGroup(c, d + 1)); ledgers().filter((l) => l.group_id === g.id).forEach((l) => emitLedger(l, d)); }
    };
    kids.forEach((g) => {
      const net = sumOf(g.id);
      emitGroup(g, 0);
      if (!grp && !(onlyOpen && Math.abs(net) < 0.005)) { if (net > 0) tDr += net; else tCr -= net; }
    });
    own.forEach((l) => { const net = balMap.get(l.id) || 0; emitLedger(l, -1); if (!(onlyOpen && Math.abs(net) < 0.005)) { if (net > 0) tDr += net; else tCr -= net; } });
    if (grp) { // the totals of this group (its ledgers and sub-groups together)
      const net = sumOf(grp.id); tDr = net > 0 ? net : 0; tCr = net < 0 ? -net : 0;
    }
    const total = `<tr class="border-t-2 border-slate-300 bg-slate-100 font-bold"><td class="p-2">${grp ? 'Total of ' + esc(grp.name) : 'Total'}</td><td class="p-2 text-right font-mono">${tDr ? money(tDr) : ''}</td><td class="p-2 text-right font-mono">${tCr ? money(tCr) : ''}</td></tr>`;
    rows.push(['Total', tDr.toFixed(2), tCr.toFixed(2)]);
    $('#lb-body').innerHTML = `<table class="w-full min-w-[520px]">${thead([['Name'], ['Debit', 1, 'w-36'], ['Credit', 1, 'w-36']])}<tbody>${tr || '<tr><td colspan="3" class="p-4 text-center text-slate-500">Nothing here.</td></tr>'}${total}</tbody></table>`;
    const title = `${TITLES[st.mode]}${grp ? ' - ' + grp.name : ''}`;
    st.last = { name: title, title, sub: `Closing balances as on ${period().to ? day(period().to) : 'today'}`, rows };
    const up = grp && grp.parent_id ? groups().find((x) => x.id === grp.parent_id) : null;
    const nLed = grp ? ledgersUnder(grp.id).length : ledgers().length;
    $('#lb-help').innerHTML = (grp ? `<b>Group info:</b> ${esc(grp.name)} · ${esc(grp.nature || '')} · under ${up ? `<button type="button" data-gid="${up.id}" class="text-indigo-700 hover:underline">${esc(up.name)}</button>` : 'Primary'} · ${nLed} ledger${nLed === 1 ? '' : 's'}${grp.is_primary === 1 || !grp.parent_id ? ' · primary group' : ''}<br>` : '') + 'Click a group to see what is under it; click a ledger to see it month by month. Balances are the Trial Balance figures up to the end of the period.';
  }
  async function renderVouchers(grp) {
    bar(true);
    const list = ledgersUnder(grp.id);
    const qs = new URLSearchParams(); if (st.from) qs.set('from', st.from); if (st.to) qs.set('to', st.to);
    const res = await Promise.all(list.map((l) => getJson(`/reports/ledger-statement/${l.id}?${qs}`).then((j) => ({ l, d: j.data }))));
    const lines = [];
    res.forEach(({ l, d }) => d.statement.forEach((s) => lines.push({ ...s, ledger: l.name })));
    lines.sort((a, b) => String(a.date).localeCompare(String(b.date)) || (a.voucher_id - b.voucher_id));
    const rows = [['Date', 'Voucher No', 'Voucher Type', 'Ledger', 'Particulars', 'Debit', 'Credit']];
    let dr = 0, cr = 0;
    const tr = lines.map((s) => {
      dr += Number(s.debit_amount) || 0; cr += Number(s.credit_amount) || 0;
      rows.push([s.date, s.voucher_no, s.voucher_type, s.ledger, s.against || s.particulars || '', s.debit_amount ? Number(s.debit_amount).toFixed(2) : '', s.credit_amount ? Number(s.credit_amount).toFixed(2) : '']);
      return `<tr data-vid="${s.voucher_id}" data-name="${esc((s.ledger + ' ' + s.voucher_no + ' ' + (s.against || '')).toLowerCase())}" class="border-t border-slate-200 hover:bg-indigo-50 cursor-pointer"><td class="p-2 font-mono whitespace-nowrap">${esc(day(s.date))}</td><td class="p-2 font-mono text-indigo-700">${esc(s.voucher_no)}<div class="text-[10px] text-slate-500">${esc(s.voucher_type)}</div></td><td class="p-2 font-semibold">${esc(s.ledger)}</td><td class="p-2 text-slate-600">${esc(s.against || s.particulars || '')}</td><td class="p-2 text-right font-mono">${s.debit_amount ? money(s.debit_amount) : ''}</td><td class="p-2 text-right font-mono">${s.credit_amount ? money(s.credit_amount) : ''}</td></tr>`;
    }).join('');
    rows.push(['', '', '', '', 'Total', dr.toFixed(2), cr.toFixed(2)]);
    $('#lb-body').innerHTML = `<table class="w-full min-w-[720px]">${thead([['Date', 0, 'w-24'], ['Voucher No', 0, 'w-32'], ['Ledger'], ['Particulars'], ['Debit', 1, 'w-32'], ['Credit', 1, 'w-32']])}<tbody>${tr || '<tr><td colspan="6" class="p-4 text-center text-slate-500">No transactions in this period.</td></tr>'}<tr class="border-t-2 border-slate-300 bg-slate-100 font-bold"><td class="p-2" colspan="4">Total (${lines.length} line${lines.length === 1 ? '' : 's'})</td><td class="p-2 text-right font-mono">${money(dr)}</td><td class="p-2 text-right font-mono">${money(cr)}</td></tr></tbody></table>`;
    const title = `Group Vouchers - ${grp.name}`;
    st.last = { name: title, title, sub: `${st.from ? day(st.from) : 'beginning'} to ${st.to ? day(st.to) : 'today'}`, rows };
    $('#lb-help').textContent = 'Every voucher line of every ledger under this group. Click a line to open its voucher.';
  }
  function openLedger(id) {
    const back = { mode: st.mode, gid: st.gid, tab: st.tab, from: st.from, to: st.to };
    // a ledger opens month by month first (click a month for its vouchers; "All transactions" for the whole period)
    openMonthly(id, { label: 'Groups', fn: () => { st = { ...st, ...back }; build(); showView('view-ledger-books'); render(); } });
  }

  // ---------- a flat, searchable list of ledgers (Ledger Vouchers / Monthly Summary / Ledger Outstanding) ----------
  async function openPicker(kind) {
    build(); await needMasters();
    st = { mode: 'picker', kind, gid: null, tab: 'summary', from: period().from, to: period().to, last: null };
    showView('view-ledger-books'); window.scrollTo(0, 0);
    $('#lb-title').textContent = kind === 'monthly' ? 'Ledger Monthly Summary' : kind === 'outstanding' ? 'Ledger Outstanding' : 'Ledger Vouchers';
    $('#lb-sub').textContent = 'Choose a ledger'; $('#lb-crumbs').innerHTML = '';
    bar(false); $('#lb-bar').querySelector('#lb-csv').remove(); $('#lb-bar').querySelector('#lb-print').remove(); $('#lb-bar').querySelector('#lb-pdf').remove();
    $('#lb-body').innerHTML = '<div class="p-4 text-center text-slate-500">Loading…</div>';
    try {
      balMap = await balances();
      let list = ledgers();
      if (kind === 'outstanding') list = list.filter((l) => /^(Sundry Debtors|Sundry Creditors)$/i.test(l.group_name || '') && Math.abs(balMap.get(l.id) || 0) > 0.004);
      list.sort((a, b) => String(a.group_name).localeCompare(String(b.group_name)) || String(a.name).localeCompare(String(b.name)));
      $('#lb-body').innerHTML = `<table class="w-full min-w-[520px]">${thead([['Ledger'], ['Group', 0, 'w-56'], ['Closing balance', 1, 'w-44']])}<tbody>${list.map((l) => `<tr data-name="${esc((l.name + ' ' + (l.group_name || '')).toLowerCase())}" data-lid="${l.id}" class="border-t border-slate-200 hover:bg-indigo-50 cursor-pointer"><td class="p-2 text-indigo-800 font-semibold">${esc(l.name)}</td><td class="p-2"><span data-gid="${l.group_id}" class="text-indigo-700 hover:underline" title="Open this group">${esc(l.group_name || '')}</span></td><td class="p-2 text-right font-mono">${esc(side(balMap.get(l.id) || 0))}</td></tr>`).join('') || '<tr><td colspan="3" class="p-4 text-center text-slate-500">No ledgers.</td></tr>'}</tbody></table>`;
      $('#lb-help').textContent = kind === 'monthly' ? 'Click a ledger to see it month by month.' : 'Click a ledger to open its vouchers.';
    } catch (e) { $('#lb-body').innerHTML = `<div class="p-4 text-center text-red-700">${esc(e.message)}</div>`; }
  }
  function pickLedger(id) { // a picker row opens the ledger the way the kind asks
    if (st.kind === 'monthly') return openMonthly(id);
    const kind = st.kind;
    window.openLedgerStatement(id, { from: period().from, to: period().to, backFn: () => openPicker(kind), backLabel: 'ledger list' });
  }

  async function openMonthly(id, back) {
    build(); await needMasters();
    st = { ...st, mode: 'monthly', lid: id, last: null, mback: back || null };
    showView('view-ledger-books'); window.scrollTo(0, 0);
    const per = period();
    try {
      const j = await getJson(`/reports/ledger-statement/${id}?from=${per.from}&to=${per.to}`); const d = j.data;
      $('#lb-title').textContent = `Ledger Monthly Summary — ${d.ledger.name}`;
      $('#lb-sub').textContent = `${d.ledger.group_name} · ${day(per.from)} to ${day(per.to)}`;
      const mb = st.mback;
      $('#lb-crumbs').innerHTML = `<button type="button" id="lb-pick" class="text-indigo-700 hover:underline">${mb ? '← Back to ' + esc(mb.label) : '← Choose another ledger'}</button><span class="text-slate-300">|</span><button type="button" id="lb-all" class="text-indigo-700 hover:underline">All transactions</button>`;
      $('#lb-pick').onclick = () => (mb ? mb.fn() : openPicker('monthly'));
      $('#lb-all').onclick = () => window.openLedgerStatement(id, { from: per.from, to: per.to, backFn: () => openMonthly(id, mb), backLabel: 'Monthly Summary' });
      bar(false); $('#lb-bar').querySelector('#lb-search').remove();
      const signed = (n, t) => (t === 'Cr' ? -1 : 1) * (Number(n) || 0);
      let bal = signed(d.opening_balance, d.opening_type);
      const months = []; const cur = new Date(per.from + 'T00:00:00Z'); const end = new Date(per.to + 'T00:00:00Z');
      while (cur <= end) {
        const y = cur.getUTCFullYear(), m = cur.getUTCMonth();
        const from = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10), to = new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10);
        const inM = d.statement.filter((s) => String(s.date) >= from && String(s.date) <= to);
        const dr = inM.reduce((a, s) => a + (Number(s.debit_amount) || 0), 0), cr = inM.reduce((a, s) => a + (Number(s.credit_amount) || 0), 0);
        bal += dr - cr;
        months.push({ label: cur.toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }), from: from < per.from ? per.from : from, to: to > per.to ? per.to : to, dr, cr, bal, n: inM.length });
        cur.setUTCMonth(m + 1, 1);
      }
      const rows = [['Month', 'Debit', 'Credit', 'Closing']];
      rows.push(['Opening balance', '', '', `${Number(d.opening_balance || 0).toFixed(2)} ${d.opening_type}`]);
      const tr = months.map((m) => { rows.push([m.label, m.dr.toFixed(2), m.cr.toFixed(2), `${Math.abs(m.bal).toFixed(2)} ${m.bal >= 0 ? 'Dr' : 'Cr'}`]);
        return `<tr data-month="${m.from}|${m.to}" class="border-t border-slate-200 hover:bg-indigo-50 cursor-pointer"><td class="p-2 font-semibold text-indigo-800">${esc(m.label)} <span class="text-[10px] font-normal text-slate-500">(${m.n})</span></td><td class="p-2 text-right font-mono">${m.dr ? money(m.dr) : ''}</td><td class="p-2 text-right font-mono">${m.cr ? money(m.cr) : ''}</td><td class="p-2 text-right font-mono">${esc(side(m.bal))}</td></tr>`; }).join('');
      rows.push(['Total', Number(d.total_debit || 0).toFixed(2), Number(d.total_credit || 0).toFixed(2), `${Number(d.closing_balance || 0).toFixed(2)} ${d.closing_type}`]);
      $('#lb-body').innerHTML = `<table class="w-full min-w-[520px]">${thead([['Month'], ['Debit', 1, 'w-36'], ['Credit', 1, 'w-36'], ['Closing', 1, 'w-44']])}<tbody><tr class="bg-slate-50 font-semibold"><td class="p-2" colspan="3">Opening balance</td><td class="p-2 text-right font-mono">${esc(side(signed(d.opening_balance, d.opening_type)))}</td></tr>${tr}<tr class="border-t-2 border-slate-300 bg-slate-100 font-bold"><td class="p-2">Total</td><td class="p-2 text-right font-mono">${money(d.total_debit)}</td><td class="p-2 text-right font-mono">${money(d.total_credit)}</td><td class="p-2 text-right font-mono">${esc(side(signed(d.closing_balance, d.closing_type)))}</td></tr></tbody></table>`;
      st.last = { name: `Monthly Summary - ${d.ledger.name}`, title: `Ledger Monthly Summary - ${d.ledger.name}`, sub: `${day(per.from)} to ${day(per.to)}`, rows };
      $('#lb-help').textContent = 'Click a month to see its vouchers.';
    } catch (e) { $('#lb-body').innerHTML = `<div class="p-4 text-center text-red-700">${esc(e.message)}</div>`; }
  }

  // ---------- Sundry Debtors, Sundry Creditors, Cash / Bank Books: every ledger with opening, debit, credit and closing ----------
  async function openParty(title, groupNames, keep) {
    build(); await needMasters();
    st = { mode: 'party', title, groupNames, gid: null, tab: 'summary', from: keep ? keep.from : period().from, to: keep ? keep.to : period().to, last: null };
    showView('view-ledger-books'); window.scrollTo(0, 0);
    await renderParty();
  }
  async function renderParty() {
    $('#lb-title').textContent = st.title; $('#lb-crumbs').innerHTML = `<span class="text-slate-900">${esc(st.title)}</span>`;
    const range = `${st.from ? day(st.from) : 'beginning'} to ${st.to ? day(st.to) : 'today'}`;
    $('#lb-sub').textContent = range; bar(true);
    $('#lb-body').innerHTML = '<div class="p-4 text-center text-slate-500">Loading…</div>';
    try {
      const qs = new URLSearchParams({ groups: st.groupNames.join(',') }); if (st.from) qs.set('from', st.from); if (st.to) qs.set('to', st.to);
      const d = (await getJson(`/reports/group-balances?${qs}`)).data;
      const bal = (n) => (side(n) || money(0));
      const cells = (x) => `<td class="p-2 text-right font-mono">${bal(x.opening)}</td><td class="p-2 text-right font-mono">${x.debit ? money(x.debit) : ''}</td><td class="p-2 text-right font-mono">${x.credit ? money(x.credit) : ''}</td><td class="p-2 text-right font-mono">${bal(x.closing)}</td>`;
      const plain = (n) => `${Math.abs(n).toFixed(2)}${Math.abs(n) < 0.005 ? '' : n > 0 ? ' Dr' : ' Cr'}`;
      const rows = [['Name', 'Opening', 'Debit', 'Credit', 'Closing'], ...d.rows.map((x) => [x.name, plain(x.opening), x.debit.toFixed(2), x.credit.toFixed(2), plain(x.closing)]),
        ['Total', plain(d.totals.opening), d.totals.debit.toFixed(2), d.totals.credit.toFixed(2), plain(d.totals.closing)]];
      $('#lb-body').innerHTML = `<table class="w-full min-w-[720px]">${thead([['Ledger'], ['Opening', 1, 'w-36'], ['Debit', 1, 'w-32'], ['Credit', 1, 'w-32'], ['Closing', 1, 'w-36']])}<tbody>${d.rows.map((x) => `<tr data-name="${esc(x.name.toLowerCase())}" data-lid="${x.id}" class="border-t border-slate-200 hover:bg-indigo-50 cursor-pointer"><td class="p-2 text-indigo-800 font-semibold">${esc(x.name)}</td>${cells(x)}</tr>`).join('') || '<tr><td colspan="5" class="p-4 text-center text-slate-500">No ledgers in this group yet.</td></tr>'}<tr class="border-t-2 border-slate-300 bg-slate-100 font-bold"><td class="p-2">Total (${d.rows.length})</td>${cells(d.totals)}</tr></tbody></table>`;
      st.last = { name: st.title, title: st.title, sub: range, rows };
      $('#lb-help').textContent = 'Click a ledger to see its vouchers, date by date, for the same period.';
    } catch (e) { $('#lb-body').innerHTML = `<div class="p-4 text-center text-red-700">${esc(e.message)}</div>`; }
  }
  /** The main topics of Account Books, in order. */
  const TOPICS = [
    ['Cash/Bank Books', () => openParty('Cash/Bank Books', ['Cash-in-hand', 'Bank Accounts', 'Bank OD A/c'])],
    ['Ledger Accounts', null], // the tree of groups and ledgers
    ['Group Summary', () => openGroup(null, 'summary', true)],
    ['Group Vouchers', () => openGroup(null, 'vouchers', true)],
    ['Sundry Debtors', () => openParty('Sundry Debtors', ['Sundry Debtors'])],
    ['Sundry Creditors', () => openParty('Sundry Creditors', ['Sundry Creditors'])],
    ['Sales Register', () => openReportCenter('sales-register')],
    ['Purchase Register', () => openReportCenter('purchase-register')],
    ['Journal Register', () => dayBookFor('Journal')],
    ['Day Book', () => openReport('daybook')]
  ];

  // ---------- Day Book / voucher summaries ----------
  function dayBookFor(type) {
    showView('view-daybook');
    const f = document.getElementById('daybook-type-filter'); if (f) f.value = type || '';
    const l = document.getElementById('daybook-ledger-filter'); if (l) l.value = '';
    const q = document.getElementById('daybook-search'); if (q) q.value = '';
    if (typeof loadDaybook === 'function') loadDaybook();
  }
  async function voucherSummary(type) { // a month-by-month and party-by-party summary of one voucher type, from the Day Book data
    build(); await needMasters();
    st = { mode: 'vsummary', last: null, from: period().from, to: period().to };
    showView('view-ledger-books'); window.scrollTo(0, 0);
    $('#lb-title').textContent = `${type} Summary`; $('#lb-sub').textContent = `${day(period().from)} to ${day(period().to)}`; $('#lb-crumbs').innerHTML = '';
    bar(false); $('#lb-bar').querySelector('#lb-search').remove();
    $('#lb-body').innerHTML = '<div class="p-4 text-center text-slate-500">Loading…</div>';
    try {
      const j = await getJson(`/reports/daybook?type=${encodeURIComponent(type)}&from_date=${period().from}&to_date=${period().to}`);
      const list = (j.data || []).filter((v) => !v.is_cancelled && v.status !== 'Cancelled');
      const amt = (v) => Number(v.total_amount) || 0;
      const by = (keyFn) => { const m = new Map(); list.forEach((v) => { const k = keyFn(v); const o = m.get(k) || { n: 0, t: 0 }; o.n++; o.t += amt(v); m.set(k, o); }); return m; };
      const months = [...by((v) => String(v.date).slice(0, 7))].sort((a, b) => a[0].localeCompare(b[0]));
      const parties = [...by((v) => v.party_name || '(no party)')].sort((a, b) => b[1].t - a[1].t);
      const rows = [['Month / Party', 'Count', 'Amount']];
      const block = (title, arr, label) => { rows.push([title, '', '']); arr.forEach(([k, o]) => rows.push([label(k), String(o.n), o.t.toFixed(2)])); return `<tr class="bg-slate-100 font-bold"><td class="p-2" colspan="3">${esc(title)}</td></tr>` + arr.map(([k, o]) => `<tr class="border-t border-slate-200"><td class="p-2">${esc(label(k))}</td><td class="p-2 text-right font-mono">${o.n}</td><td class="p-2 text-right font-mono">${money(o.t)}</td></tr>`).join(''); };
      const total = list.reduce((a, v) => a + amt(v), 0);
      const html = block('By month', months, (k) => new Date(k + '-01T00:00:00Z').toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })) + block('By party', parties, (k) => k);
      rows.push(['Total', String(list.length), total.toFixed(2)]);
      $('#lb-body').innerHTML = `<table class="w-full min-w-[520px]">${thead([['Summary'], ['Count', 1, 'w-24'], ['Amount', 1, 'w-44']])}<tbody>${html}<tr class="border-t-2 border-slate-300 bg-slate-100 font-bold"><td class="p-2">Total</td><td class="p-2 text-right font-mono">${list.length}</td><td class="p-2 text-right font-mono">${money(total)}</td></tr></tbody></table>`;
      st.last = { name: `${type} Summary`, title: `${type} Summary`, sub: `${day(period().from)} to ${day(period().to)}`, rows };
      $('#lb-help').textContent = `Totals of the ${type} vouchers in the period (cancelled vouchers left out). The ${type} Vouchers report lists each one.`;
    } catch (e) { $('#lb-body').innerHTML = `<div class="p-4 text-center text-red-700">${esc(e.message)}</div>`; }
  }

  // ---------- the Display More category menu ----------
  const CATS = [
    ['A', 'Financial Statements', [
      ['Trial Balance', () => openReport('trial-balance')], ['Balance Sheet', () => openReport('balance-sheet')], ['Profit & Loss A/c', () => openReport('profit-loss')]]],
    ['B', 'Ledgers', [
      ['Ledger', () => openGroup(null, 'ledger', true)], ['Ledger Vouchers', () => openPicker('vouchers')],
      ['Ledger Monthly Summary', () => openPicker('monthly')], ['Ledger Outstanding', () => openPicker('outstanding')]]],
    ['C', 'Group Reports', [
      ['Group Summary', () => openGroup(null, 'summary', true)], ['Group Vouchers', () => openGroup(null, 'vouchers', true)], ['Group Outstanding', () => openGroup(null, 'outstanding', true)]]],
    ['D', 'Sales Reports', [
      ['Sales Register', () => openReportCenter('sales-register')], ['Sales Summary', () => voucherSummary('Sales')], ['Sales Vouchers', () => dayBookFor('Sales')]]],
    ['E', 'Purchase Reports', [
      ['Purchase Register', () => openReportCenter('purchase-register')], ['Purchase Summary', () => voucherSummary('Purchase')], ['Purchase Vouchers', () => dayBookFor('Purchase')]]],
    ['F', 'Accounting Vouchers', [
      ['Payment Register', () => dayBookFor('Payment')], ['Receipt Register', () => dayBookFor('Receipt')], ['Contra Register', () => openReportCenter('contra-register')],
      ['Journal Register', () => dayBookFor('Journal')], ['Debit Note Register', () => dayBookFor('Debit Note')], ['Credit Note Register', () => dayBookFor('Credit Note')]]],
    ['G', 'Other Reports', [
      ['Day Book', () => openReport('daybook')], ['Cash / Bank Book', () => openReport('bank-recon')], ['Chart of Accounts (maintain ledgers)', () => openReport('chart-accounts')],
      ['Outstandings (Ageing)', () => openReport('outstandings')], ['Inventory Books (Stock Summary)', () => openReport('stock-summary')],
      ['GST Reports', () => openReport('gst')], ['Ratio Analysis', () => openReport('ratio-analysis')], ['Bank Reconciliation (BRS)', () => openReport('bank-recon')]]]
  ];
  let backTo = null; // where the "← …" button takes you from a report opened out of a menu: { label, fn, view }

  function menuHtml() {
    return CATS.map(([k, name, items]) => `
      <div class="dm-cat border border-slate-200 rounded" data-cat="${k}">
        <button type="button" class="dm-cat-head w-full flex items-center justify-between px-3 py-2 bg-slate-50 hover:bg-slate-100 font-bold text-slate-800 text-xs" aria-expanded="false">
          <span><span class="inline-block w-5 text-indigo-700">${k}</span>${esc(name)}</span><span class="dm-caret text-slate-400">▸</span></button>
        <div class="dm-cat-items hidden p-1 space-y-0.5">${items.map(([label], i) => `<div class="gateway-item dm-item" data-cat="${k}" data-i="${i}"><span>${esc(label)}</span></div>`).join('')}</div>
      </div>`).join('');
  }
  function buildMenu() {
    const view = document.getElementById('view-display-more'); if (!view) return;
    const right = view.querySelector('.grid > div:last-child'); if (!right || right.dataset.cats) return;
    right.dataset.cats = '1';
    right.innerHTML = `<div id="dm-cats" class="space-y-1.5"><div class="text-[10px] font-black text-slate-400 uppercase tracking-widest px-1 mb-1">Reports</div><div id="dm-account-books" class="gateway-item border border-indigo-200 bg-indigo-50" onclick="openAccountBooks()"><span class="font-bold">📚 Account Books</span><span class="text-[10px] text-slate-500">Groups &amp; ledgers · all reports</span></div>${menuHtml()}
      <div class="pt-1 border-t border-slate-200"><div onclick="showGateway()" class="gateway-item text-slate-700"><span><span class="hotkey">Q</span>uit (Back to Gateway)</span><span class="text-[10px] text-slate-400 font-mono">Esc</span></div></div></div>`;
    right.addEventListener('click', (e) => {
      const head = e.target.closest('.dm-cat-head');
      if (head) {
        const cat = head.parentElement, open = cat.querySelector('.dm-cat-items').classList.contains('hidden');
        right.querySelectorAll('.dm-cat').forEach((c) => { c.querySelector('.dm-cat-items').classList.add('hidden'); c.querySelector('.dm-caret').textContent = '▸'; c.querySelector('.dm-cat-head').setAttribute('aria-expanded', 'false'); });
        if (open) { cat.querySelector('.dm-cat-items').classList.remove('hidden'); cat.querySelector('.dm-caret').textContent = '▾'; head.setAttribute('aria-expanded', 'true'); }
        return;
      }
      const it = e.target.closest('.dm-item'); if (!it) return;
      const entry = CATS.find((c) => c[0] === it.dataset.cat)[2][parseInt(it.dataset.i, 10)];
      setBack({ label: 'Display More', fn: () => showDisplayMoreMenu(), view: 'view-display-more' }); Promise.resolve(entry[1]()).finally(() => { setTimeout(syncBack, 50); });
    });
  }
  // "← Display More" / "← Account Books": from a report opened out of a menu, back to where you came from
  function setBack(b) { backTo = b; setTimeout(syncBack, 50); }
  function syncBack() {
    let b = document.getElementById('dm-back');
    const v = typeof appState !== 'undefined' ? appState.currentView : '';
    if (backTo && (v === 'view-gateway' || v === backTo.view)) backTo = null; // you are back (or went home): the button is done
    const show = !!backTo && !!v;
    if (!show) { if (b) b.remove(); return; }
    if (!b) {
      b = document.createElement('button'); b.type = 'button'; b.id = 'dm-back';
      b.className = 'fixed bottom-4 left-4 z-40 px-3 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-900 rounded shadow-lg text-xs font-bold';
      b.onclick = () => { const t = backTo; backTo = null; b.remove(); if (t) t.fn(); };
      document.body.appendChild(b);
    }
    b.textContent = '← ' + backTo.label;
  }
  const wrap = () => {
    if (typeof window.showView !== 'function' || window.showView.__books) return;
    const orig = window.showView;
    window.showView = function (id) { const r = orig.apply(this, arguments); if (id === 'view-display-more') setTimeout(buildMenu, 0); setTimeout(syncBack, 0); return r; };
    window.showView.__books = true;
  };
  wrap();
  window.RREBooks = { setBack, syncBack, openGroupByName: (name, mode) => { const g = groups().find((x) => String(x.name).toLowerCase() === String(name).toLowerCase()); if (g) openGroup(g.id, mode || 'summary', true); }, openLedger: (id, back) => openMonthly(id, back || { label: 'Chart of Accounts', fn: () => openReport('chart-accounts') }), openGroup: (gid, mode) => openGroup(gid || null, mode || 'summary', true), openPicker, openMonthly, voucherSummary, dayBookFor, buildMenu, CATS, TOPICS, openParty };
})();
