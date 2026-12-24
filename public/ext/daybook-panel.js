/**
 * RRE Tally — Day Book options, laid out as in TallyPrime: a top bar (Export, Share, Print, Help), a panel on the right (F2 ... F12, B, H, J, L, F)
 * and a bottom bar (Cancel Vch, Remove Line, Restore Line, Configure).
 * Everything here only changes what is SHOWN: the vouchers, ledgers and totals in the books are never written (except "Cancel Vch",
 * which is the Day Book's own Cancel: it asks first and posts a reversal entry, as before).
 * app.js calls RREDayBook.apply() / columnar() / after() while it draws the Day Book. A saved view is per company and per user.
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const api = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api'); // eslint-disable-line no-undef
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => formatCurrency(n); // eslint-disable-line no-undef
  const onDayBook = () => typeof appState !== 'undefined' && appState.currentView === 'view-daybook'; // eslint-disable-line no-undef

  // ------------------------------------------------------------------------ what is chosen (nothing of it is in the books)
  const DEFAULT_COLUMNS = ['date', 'voucher_no', 'type', 'particulars', 'sales', 'purchase', 'tax', 'cashbank', 'debit', 'credit'];
  const blank = () => ({ narration: '', min: '', max: '', side: '' });
  const st = { view: 'detailed', columns: [...DEFAULT_COLUMNS], basis: 'all', filter: blank(), rules: [], match: 'all', removed: [], selected: null };
  const filtering = () => !!(st.filter.narration || st.filter.min !== '' || st.filter.max !== '' || st.filter.side || st.rules.length);
  const changed = () => filtering() || st.removed.length > 0 || st.basis !== 'all';

  const BASIS = [['all', 'All ledger lines'], ['no-tax', 'Without GST / tax lines'], ['tax', 'GST / tax lines only'], ['cash', 'Cash and Bank lines only']];
  const VIEWS = [['detailed', 'Detailed (every ledger line)'], ['condensed', 'Condensed (one line a voucher)'], ['columnar', 'Columnar'], ['types', 'Summary by voucher type']];
  const groupOf = (e) => { const l = typeof appState !== 'undefined' && (appState.ledgers || []).find((x) => x.id === e.ledger_id); return l ? String(l.group_name || '') : ''; }; // eslint-disable-line no-undef
  const isTax = (e) => /duties|tax/i.test(groupOf(e)) || /\b(C|S|I|UT)GST\b|\bCess\b/i.test(e.ledger_name || '');
  const isCash = (e) => /cash-in-hand|bank accounts|bank od/i.test(groupOf(e)) || /^cash$/i.test(e.ledger_name || '');
  const dr = (lines) => lines.reduce((t, e) => t + Number(e.debit_amount || 0), 0);
  const cr = (lines) => lines.reduce((t, e) => t + Number(e.credit_amount || 0), 0);

  const FIELDS = [['ledger', 'Ledger'], ['party', 'Party'], ['voucher_no', 'Voucher no'], ['reference', 'Reference'], ['narration', 'Narration'], ['type', 'Voucher type'], ['amount', 'Amount']];
  const OPS = [['has', 'contains'], ['not', 'does not contain'], ['is', 'is exactly'], ['gt', 'is more than'], ['lt', 'is less than']];
  function ruleHit(v, r) {
    const amount = Math.max(dr(v.entries || []), cr(v.entries || []));
    if (r.op === 'gt' || r.op === 'lt') {
      if (r.field !== 'amount') return false;
      return r.op === 'gt' ? amount > Number(r.value) : amount < Number(r.value);
    }
    if (r.field === 'amount' && r.op === 'is') return Math.abs(amount - Number(r.value)) < 0.005;
    const texts = { ledger: (v.entries || []).map((e) => e.ledger_name), party: [v.party_name], voucher_no: [v.voucher_no], reference: [v.reference_no], narration: [v.narration], type: [v.voucher_type], amount: [amount.toFixed(2)] }[r.field]
      .map((x) => String(x || '').toLowerCase());
    const q = String(r.value).toLowerCase();
    if (r.op === 'not') return !texts.some((t) => t.includes(q));
    return texts.some((t) => (r.op === 'is' ? t === q : t.includes(q)));
  }

  /** The vouchers as they are to be shown: copies, with filtered-out lines left out. */
  function apply(rows) {
    const f = st.filter, out = [];
    for (const v of rows) {
      if (st.removed.includes(String(v.id))) continue;
      if (f.narration && !String(v.narration || '').toLowerCase().includes(f.narration.toLowerCase())) continue;
      if (st.rules.length) {
        const hits = st.rules.map((r) => ruleHit(v, r));
        if (!(st.match === 'all' ? hits.every(Boolean) : hits.some(Boolean))) continue;
      }
      let lines = v.entries || [];
      if (st.basis === 'no-tax') lines = lines.filter((e) => !isTax(e)); else if (st.basis === 'tax') lines = lines.filter(isTax); else if (st.basis === 'cash') lines = lines.filter(isCash);
      if (f.side) lines = lines.filter((e) => Number(f.side === 'dr' ? e.debit_amount : e.credit_amount) > 0);
      if (!lines.length && (st.basis !== 'all' || f.side)) continue;
      const amount = Math.max(dr(lines), cr(lines));
      if (f.min !== '' && amount < Number(f.min)) continue;
      if (f.max !== '' && amount > Number(f.max)) continue;
      out.push({ ...v, entries: lines });
    }
    return out;
  }

  // ------------------------------------------------------------------------ columnar and summary layouts
  const nature = (v, re) => (v.entries || []).filter((e) => re.test(groupOf(e)));
  const net = (lines) => { const n = Math.abs(dr(lines) - cr(lines)); return n ? money(n) : ''; };
  const COLS = {
    date: ['Date', (v) => formatDateDisplay(v.date)], voucher_no: ['Voucher No', (v) => esc(v.voucher_no)], type: ['Type', (v) => esc(v.voucher_type)], // eslint-disable-line no-undef
    particulars: ['Particulars', (v) => esc(v.party_name || ((v.entries || [])[0] || {}).ledger_name || '')], reference: ['Reference', (v) => esc(v.reference_no || '')],
    mode: ['Payment mode', (v) => esc(v.payment_mode || '')], narration: ['Narration', (v) => esc(v.narration || '')],
    sales: ['Sales', (v) => net(nature(v, /sales account/i))], purchase: ['Purchase', (v) => net(nature(v, /purchase account/i))],
    tax: ['GST / Tax', (v) => net((v.entries || []).filter(isTax))], cashbank: ['Cash / Bank', (v) => net((v.entries || []).filter(isCash))],
    debit: ['Debit (₹)', (v) => money(dr(v.entries || []))], credit: ['Credit (₹)', (v) => money(cr(v.entries || []))]
  };
  const MONEY = new Set(['sales', 'purchase', 'tax', 'cashbank', 'debit', 'credit']);
  let standardHead = '';
  /** Draws the columnar or summary layout into the Day Book table; false = the standard layout is to be drawn by app.js. */
  function columnar(rows, tbody) {
    const thead = tbody.parentElement.querySelector('thead');
    if (!standardHead) standardHead = thead.innerHTML;
    if (st.view !== 'columnar' && st.view !== 'types') { if (thead.innerHTML !== standardHead) thead.innerHTML = standardHead; return false; }
    const th = (t, right) => `<th class="p-2.5 ${right ? 'text-right' : 'text-left'}">${esc(t)}</th>`;
    if (st.view === 'types') {
      const by = new Map();
      for (const v of rows) { const x = by.get(v.voucher_type) || { n: 0, d: 0, c: 0 }; x.n += 1; x.d += dr(v.entries || []); x.c += cr(v.entries || []); by.set(v.voucher_type, x); }
      thead.innerHTML = `<tr>${th('Voucher type')}${th('Vouchers', true)}${th('Debit (₹)', true)}${th('Credit (₹)', true)}</tr>`;
      tbody.innerHTML = [...by].sort().map(([t, x]) => `<tr class="db-type hover:bg-slate-50 cursor-pointer" data-type="${esc(t)}"><td class="p-2 font-semibold">${esc(t)}</td><td class="p-2 text-right font-mono">${x.n}</td><td class="p-2 text-right font-mono">${money(x.d)}</td><td class="p-2 text-right font-mono">${money(x.c)}</td></tr>`).join('')
        || '<tr><td colspan="4" class="p-4 text-center text-slate-400">No vouchers for these filters.</td></tr>';
      return true;
    }
    const keys = st.columns.filter((k) => COLS[k]);
    thead.innerHTML = `<tr>${keys.map((k) => th(COLS[k][0], MONEY.has(k))).join('')}</tr>`;
    tbody.innerHTML = rows.map((v) => `<tr ${v.kind === 'opening' ? `data-drill="ledger:${Number(v.entries[0] && v.entries[0].ledger_id)}"` : `data-vid="${Number(v.id)}" data-drill="voucher:${Number(v.id)}"`} data-line="${esc(v.id)}" class="hover:bg-slate-50 cursor-pointer">${keys.map((k) => `<td class="p-2 ${MONEY.has(k) ? 'text-right font-mono' : ''}">${COLS[k][1](v)}</td>`).join('')}</tr>`).join('')
      || `<tr><td colspan="${keys.length || 1}" class="p-4 text-center text-slate-400">No vouchers for these filters.</td></tr>`;
    return true;
  }

  // ------------------------------------------------------------------------ after the table is drawn
  const lineId = (tr) => tr.dataset.line || tr.dataset.vid || (tr.dataset.ob ? 'ob' + tr.dataset.ob : null);
  const lines = () => [...document.querySelectorAll('#daybook-tbody > tr')].filter((tr) => lineId(tr));
  function select(id, focus) {
    st.selected = id == null ? null : String(id);
    lines().forEach((tr) => {
      const on = lineId(tr) === st.selected;
      tr.classList.toggle('db-selected', on);
      if (on && focus) { tr.focus(); tr.scrollIntoView({ block: 'nearest' }); }
    });
  }
  function after(rows) {
    lines().forEach((tr) => { if (!tr.hasAttribute('tabindex')) tr.tabIndex = 0; });
    select(st.selected);
    const sum = $('daybook-summary');
    if (sum && changed()) {
      const real = rows.filter((v) => v.kind !== 'opening');
      sum.innerHTML = `<span><b>${real.length}</b> voucher(s) shown</span><span>Total Dr <b class="font-mono">${money(real.reduce((t, v) => t + dr(v.entries || []), 0))}</b></span><span>Total Cr <b class="font-mono">${money(real.reduce((t, v) => t + cr(v.entries || []), 0))}</b></span>`;
    }
    const notes = [];
    if (st.basis !== 'all') notes.push('Basis: ' + BASIS.find((b) => b[0] === st.basis)[1]);
    if (st.filter.narration) notes.push(`Narration has "${st.filter.narration}"`);
    if (st.filter.min !== '' || st.filter.max !== '') notes.push(`Amount ${st.filter.min || '0'} to ${st.filter.max || 'any'}`);
    if (st.filter.side) notes.push(st.filter.side === 'dr' ? 'Debit lines only' : 'Credit lines only');
    if (st.rules.length) notes.push(`${st.rules.length} detailed condition(s)`);
    if (st.removed.length) notes.push(`${st.removed.length} line(s) removed from view (U restores)`);
    const bar = $('db-notes');
    if (bar) {
      bar.classList.toggle('hidden', !notes.length);
      bar.innerHTML = notes.length ? `<span>${notes.map(esc).join(' · ')}</span><button type="button" id="db-clear" class="underline font-bold">Show everything</button>` : '';
    }
  }
  async function loadAll() {
    for (let i = 0; i < 100 && daybookState.rows.length < daybookState.total; i += 1) { const n = daybookState.rows.length; await loadDaybook(true); if (daybookState.rows.length === n) break; } // eslint-disable-line no-undef
  }
  /** Draw again; when something is filtered the whole period is read first, so that a filter never misses older vouchers. */
  async function redraw() {
    renderDaybook(); // eslint-disable-line no-undef
    if (changed() || st.view === 'types') await loadAll();
  }
  function setView(v) {
    st.view = v;
    const box = $('daybook-detailed'); if (box && (v === 'detailed' || v === 'condensed')) box.checked = v === 'detailed';
    return redraw();
  }

  // ------------------------------------------------------------------------ the small windows
  function dialog(title, html) {
    let m = $('daybookDialog');
    if (!m) {
      m = document.createElement('div');
      m.id = 'daybookDialog'; m.className = 'modal-backdrop hidden';
      m.innerHTML = `<div class="bg-white rounded-xl shadow-2xl w-full border border-slate-300 overflow-hidden text-xs" style="max-width:520px">
        <div class="bg-[#1f3a52] text-white px-5 py-3 font-bold flex justify-between items-center"><span id="dbd-title"></span><button type="button" id="dbd-close" class="text-slate-300 hover:text-white" aria-label="Close">✕</button></div>
        <div id="dbd-body" class="p-4 space-y-3 overflow-y-auto" style="max-height:70vh"></div></div>`;
      document.body.appendChild(m);
      m.addEventListener('click', (e) => { if (e.target === m || e.target.id === 'dbd-close') shut(); });
    }
    $('dbd-title').textContent = title;
    const body = $('dbd-body').cloneNode(false); $('dbd-body').replaceWith(body); // a fresh body: no listeners of the window before
    body.innerHTML = html; m.classList.remove('hidden');
    const f = body.querySelector('input, select, button'); if (f) setTimeout(() => f.focus(), 30);
    return body;
  }
  const shut = () => { const m = $('daybookDialog'); if (m) m.classList.add('hidden'); };
  const BTN = 'px-3 py-1.5 bg-[#1f3a52] hover:bg-[#162a3b] text-white rounded font-bold';
  const PLAIN = 'px-3 py-1.5 border border-slate-300 rounded font-semibold';
  const PICK = 'w-full text-left px-3 py-2 border border-slate-200 rounded hover:bg-amber-50 font-semibold';
  const INPUT = 'w-full border border-slate-300 rounded p-1.5 bg-white';
  function say(t) {
    dialog('Day Book', `<p class="text-slate-700">${esc(t)}</p><div class="flex justify-end"><button type="button" data-ok class="${BTN}">OK</button></div>`).querySelector('[data-ok]').addEventListener('click', shut);
  }
  function pick(title, options, current, choose) {
    const b = dialog(title, options.map(([k, t]) => `<button type="button" class="${PICK} ${k === current ? 'bg-amber-100' : ''}" data-k="${esc(k)}">${esc(t)}</button>`).join(''));
    const all = [...b.querySelectorAll('[data-k]')];
    all.forEach((x) => x.addEventListener('click', () => { shut(); choose(x.dataset.k); }));
    const cur = all.find((x) => x.dataset.k === current); if (cur) setTimeout(() => cur.focus(), 50);
  }
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const setDates = (from, to) => { $('daybook-from').value = from; $('daybook-to').value = to; loadDaybook(); }; // eslint-disable-line no-undef

  function dates() {
    const now = new Date(), fy = new Date(now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1, 3, 1);
    const b = dialog('Date / Period (F2)', `<div class="grid grid-cols-2 gap-3"><label>From<input type="date" id="dbd-from" class="${INPUT}" value="${esc($('daybook-from').value)}"></label><label>To (empty = that one day)<input type="date" id="dbd-to" class="${INPUT}" value="${esc($('daybook-to').value)}"></label></div>
      <div class="flex flex-wrap gap-2">${[['today', 'Today'], ['month', 'This month'], ['fy', 'This financial year'], ['all', 'All dates']].map(([k, t]) => `<button type="button" data-q="${k}" class="${PLAIN}">${t}</button>`).join('')}</div>
      <div id="dbd-err" class="text-red-700 font-semibold"></div><div class="flex justify-end"><button type="button" id="dbd-ok" class="${BTN}">Show (Enter)</button></div>`);
    const ok = () => { const f = $('dbd-from').value, t = $('dbd-to').value || f; if (f && t && f > t) { $('dbd-err').textContent = 'The "From" date is after the "To" date.'; return; } shut(); setDates(f, t); };
    b.querySelectorAll('[data-q]').forEach((x) => x.addEventListener('click', () => {
      const r = { today: [iso(now), iso(now)], month: [iso(new Date(now.getFullYear(), now.getMonth(), 1)), iso(new Date(now.getFullYear(), now.getMonth() + 1, 0))], fy: [iso(fy), iso(new Date(fy.getFullYear() + 1, 2, 31))], all: ['', ''] }[x.dataset.q];
      shut(); setDates(r[0], r[1]);
    }));
    $('dbd-ok').addEventListener('click', ok);
    b.querySelectorAll('input').forEach((i) => i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ok(); } }));
  }
  function company() { const b = $('btn-companies'); if (b) b.click(); else say('The list of companies is not available here.'); }
  function voucherType() {
    const sel = $('daybook-type-filter');
    const known = [...sel.options].map((o) => o.value).filter(Boolean);
    for (const t of new Set(daybookState.rows.map((v) => v.voucher_type))) if (!known.includes(t)) { sel.add(new Option(t, t)); known.push(t); } // eslint-disable-line no-undef
    pick('Voucher Type (F4)', [['', 'All voucher types'], ...known.map((t) => [t, t])], sel.value, (t) => { sel.value = t; loadDaybook(); }); // eslint-disable-line no-undef
  }
  async function profit() {
    if (typeof checkPermission === 'function' && !checkPermission('canViewFinancials', 'Profit')) return; // eslint-disable-line no-undef
    const b = dialog('Show Profit (F7)', 'Working it out…');
    try {
      const from = $('daybook-from').value, to = $('daybook-to').value;
      const j = await (await fetch(`${api()}/reports/profit-loss?${new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { date: to } : {}) })}`)).json();
      if (!j.success) throw new Error(j.error);
      const d = j.data, num = (...v) => v.find((x) => typeof x === 'number');
      const gross = num(d.gross_profit, d.trading && d.trading.gross_profit), netP = num(d.net_profit, d.indirect && d.indirect.net_profit);
      const row = (label, v) => `<div class="flex justify-between border-b border-slate-100 py-1.5" data-profit="${label}"><span>${label}</span><b class="font-mono ${v < 0 ? 'text-red-700' : 'text-emerald-700'}">${v === undefined ? '-' : money(Math.abs(v)) + (v < 0 ? ' loss' : '')}</b></div>`;
      b.innerHTML = `<div class="text-slate-600">For ${esc(from ? formatDateDisplay(from) : 'the beginning')} to ${esc(to ? formatDateDisplay(to) : 'today')}, as in the Profit &amp; Loss A/c</div>${row('Gross profit', gross)}${row('Net profit', netP)}<div class="flex justify-end"><button type="button" id="dbd-pl" class="${BTN}">Open Profit &amp; Loss</button></div>`; // eslint-disable-line no-undef
      $('dbd-pl').addEventListener('click', () => { shut(); openReport('profit-loss'); }); // eslint-disable-line no-undef
    } catch (e) { b.innerHTML = `<div class="text-red-700">${esc(e.message)}</div>`; }
  }
  function columns() {
    const b = dialog('Columnar (F8)', `<div class="grid grid-cols-2 gap-1">${Object.entries(COLS).map(([k, [t]]) => `<label class="flex items-center gap-2"><input type="checkbox" data-c="${k}" ${st.columns.includes(k) ? 'checked' : ''}> ${esc(t)}</label>`).join('')}</div>
      <div class="flex justify-between"><button type="button" id="dbd-std" class="${PLAIN}">Ordinary view</button><button type="button" id="dbd-ok" class="${BTN}">Show in columns</button></div>`);
    $('dbd-ok').addEventListener('click', () => {
      const keys = [...b.querySelectorAll('[data-c]:checked')].map((x) => x.dataset.c);
      if (!keys.length) return;
      st.columns = keys; shut(); setView('columnar');
    });
    $('dbd-std').addEventListener('click', () => { shut(); setView('detailed'); });
  }
  const basis = () => pick('Basis of Values (B)', BASIS, st.basis, (k) => { st.basis = k; redraw(); });
  const changeView = () => pick('Change View (H)', VIEWS, st.view, (k) => (k === 'columnar' ? columns() : setView(k)));
  const exceptions = () => window.RREMenu && window.RREMenu.tools('exceptions');

  const COPIED = [['ledger', 'daybook-ledger-filter'], ['type', 'daybook-type-filter'], ['from', 'daybook-from'], ['to', 'daybook-to']];
  function filters() {
    const f = st.filter, clone = (id) => `<select id="dbd-${id}" class="${INPUT}">${$('daybook-' + id + '-filter').innerHTML}</select>`;
    dialog('Apply Filter (F)', `<div class="grid grid-cols-2 gap-3"><label>Ledger${clone('ledger')}</label><label>Voucher type${clone('type')}</label>
        <label>Date from<input type="date" id="dbd-from" class="${INPUT}"></label><label>Date to<input type="date" id="dbd-to" class="${INPUT}"></label>
        <label>Amount at least<input type="number" step="0.01" id="dbd-min" class="${INPUT}" value="${esc(f.min)}"></label><label>Amount at most<input type="number" step="0.01" id="dbd-max" class="${INPUT}" value="${esc(f.max)}"></label>
        <label>Debit / Credit<select id="dbd-side" class="${INPUT}"><option value="">Both</option><option value="dr">Debit lines only</option><option value="cr">Credit lines only</option></select></label>
        <label>Narration contains<input id="dbd-narr" class="${INPUT}" value="${esc(f.narration)}"></label></div>
      <div class="flex justify-between"><button type="button" id="dbd-reset" class="${PLAIN}">Clear filters</button><button type="button" id="dbd-ok" class="${BTN}">Apply</button></div>`);
    for (const [id, src] of COPIED) $('dbd-' + id).value = $(src).value;
    $('dbd-side').value = f.side;
    $('dbd-ok').addEventListener('click', async () => {
      st.filter = { narration: $('dbd-narr').value.trim(), min: $('dbd-min').value, max: $('dbd-max').value, side: $('dbd-side').value };
      for (const [id, dst] of COPIED) $(dst).value = $('dbd-' + id).value;
      shut(); await loadDaybook(); redraw(); // eslint-disable-line no-undef
    });
    $('dbd-reset').addEventListener('click', () => { shut(); clearAll(); });
  }
  function clearAll() {
    st.filter = blank(); st.rules = []; st.removed = []; st.basis = 'all';
    for (const id of ['daybook-type-filter', 'daybook-ledger-filter', 'daybook-search']) $(id).value = '';
    loadDaybook(); // eslint-disable-line no-undef
  }
  function details() {
    const opts = (list, v) => list.map(([k, t]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${t}</option>`).join('');
    const row = (r) => `<div class="dbd-rule grid gap-1" style="grid-template-columns:1fr 1fr 1fr auto"><select class="r-f ${INPUT}">${opts(FIELDS, r.field)}</select><select class="r-o ${INPUT}">${opts(OPS, r.op)}</select><input class="r-v ${INPUT}" value="${esc(r.value)}" placeholder="Value"><button type="button" class="r-x px-2 text-red-700 font-bold" title="Remove">✕</button></div>`;
    const b = dialog('Filter Details (Alt+F)', `<label class="flex items-center gap-2">Show vouchers meeting <select id="dbd-match" class="border border-slate-300 rounded p-1 bg-white">${opts([['all', 'all'], ['any', 'any']], st.match)}</select> of these conditions</label>
      <div id="dbd-rules" class="space-y-1">${(st.rules.length ? st.rules : [{ field: 'ledger', op: 'has', value: '' }]).map(row).join('')}</div>
      <div class="flex justify-between"><button type="button" id="dbd-add" class="${PLAIN}">+ Add condition</button><button type="button" id="dbd-ok" class="${BTN}">Apply</button></div>`);
    $('dbd-add').addEventListener('click', () => $('dbd-rules').insertAdjacentHTML('beforeend', row({ field: 'narration', op: 'has', value: '' })));
    b.addEventListener('click', (e) => { const x = e.target.closest('.r-x'); if (x) x.closest('.dbd-rule').remove(); });
    $('dbd-ok').addEventListener('click', () => {
      st.match = $('dbd-match').value;
      st.rules = [...b.querySelectorAll('.dbd-rule')].map((d) => ({ field: d.querySelector('.r-f').value, op: d.querySelector('.r-o').value, value: d.querySelector('.r-v').value.trim() })).filter((r) => r.value !== '');
      shut(); redraw();
    });
  }
  const configure = () => window.RREFeatures && window.RREFeatures.open('config');

  // ------------------------------------------------------------------------ a saved view, per company and per user (on this computer)
  let storeKey = null;
  async function key() {
    if (storeKey) return storeKey;
    const j = await (await fetch(`${api()}/gateway/info`)).json();
    const u = typeof appState !== 'undefined' && appState.currentUser ? appState.currentUser.id || appState.currentUser.username : 'local'; // eslint-disable-line no-undef
    storeKey = `rre-daybook-view:${j.data.company.company_number}:${u}`;
    return storeKey;
  }
  async function saveView() {
    const k = await key();
    const kept = () => ({ view: st.view, columns: st.columns, basis: st.basis, filter: st.filter, rules: st.rules, match: st.match, detailed: $('daybook-detailed').checked, type: $('daybook-type-filter').value, ledger: $('daybook-ledger-filter').value });
    const has = !!localStorage.getItem(k);
    dialog('Save View (L)', `<p>Saves the view, columns, filters and display choices of the Day Book for you, in this company. Dates and removed lines are not saved, so new vouchers are never hidden by an old date.</p>
      <div class="flex justify-between"><button type="button" id="dbd-forget" class="${PLAIN}" ${has ? '' : 'disabled'}>Forget the saved view</button><button type="button" id="dbd-ok" class="${BTN}">Save this view</button></div>`);
    $('dbd-ok').addEventListener('click', () => { localStorage.setItem(k, JSON.stringify(kept())); say('View saved. The Day Book will open this way.'); });
    $('dbd-forget').addEventListener('click', () => { localStorage.removeItem(k); st.view = 'detailed'; st.columns = [...DEFAULT_COLUMNS]; $('daybook-detailed').checked = true; shut(); clearAll(); });
  }
  async function restoreView() {
    let v = null;
    try { v = JSON.parse(localStorage.getItem(await key()) || 'null'); } catch (e) { return; }
    if (!v) return;
    Object.assign(st, { view: v.view || st.view, columns: v.columns || st.columns, basis: v.basis || 'all', filter: { ...blank(), ...(v.filter || {}) }, rules: v.rules || [], match: v.match || 'all' });
    $('daybook-detailed').checked = v.detailed !== false;
    $('daybook-type-filter').value = v.type || '';
    fillDaybookLedgers(); $('daybook-ledger-filter').value = v.ledger || ''; // eslint-disable-line no-undef
    if (onDayBook()) loadDaybook(); // eslint-disable-line no-undef
  }

  // ------------------------------------------------------------------------ lines
  function chosen() {
    const tr = lines().find((x) => lineId(x) === st.selected);
    if (!tr) say('Select a line first: click it, or move with the ↑ ↓ keys.');
    return tr;
  }
  function cancelSelected() {
    if (!chosen()) return;
    const v = daybookState.rows.find((x) => String(x.id) === st.selected); // eslint-disable-line no-undef
    if (!v) { say('That line is an opening balance, not a voucher. Alter the ledger to change it.'); return; }
    if (!daybookCanEdit()) { say('Your account is not allowed to cancel vouchers.'); return; } // eslint-disable-line no-undef
    if (/^Reversal of /.test(v.reference_no || '')) { say(`${v.voucher_no} is itself a cancellation (reversal) entry.`); return; }
    cancelVoucher(v.id, v.voucher_no); // eslint-disable-line no-undef -- asks first, then posts a reversal
  }
  function removeLine() {
    const tr = chosen(); if (!tr) return;
    const all = lines(), at = all.indexOf(tr), next = all.slice(at + 1).find((x) => lineId(x) !== st.selected) || all[at - 1];
    st.removed.push(st.selected); st.selected = next ? lineId(next) : null;
    redraw().then(() => select(st.selected, true));
  }
  function restoreLine() {
    if (!st.removed.length) { say('No removed line to restore.'); return; }
    st.selected = st.removed.pop();
    redraw().then(() => select(st.selected, true));
  }
  function move(step) {
    const all = lines(); if (!all.length) return;
    const at = all.findIndex((x) => lineId(x) === st.selected);
    select(lineId(all[at < 0 ? 0 : Math.max(0, Math.min(all.length - 1, at + step))]), true);
  }

  // ------------------------------------------------------------------------ export, print, share: what is on the screen
  const hiddenColumns = () => (window.RREFeatures ? String(window.RREFeatures.get('report:daybook', 'cols_hidden') || '') : '');
  const custom = () => changed() || st.view === 'columnar' || st.view === 'types' || !!hiddenColumns();
  /** The table as shown (whole period, chosen columns, filters), without the buttons. */
  async function sheet() {
    await loadAll();
    const cells = (tr) => [...tr.cells].filter((c) => c.getClientRects().length && c.textContent.trim() !== 'Actions' && !c.querySelector('button'));
    return [...$('daybook-table').querySelectorAll('tr')].filter((tr) => tr.getClientRects().length && !tr.classList.contains('daybook-more'))
      .map((tr) => cells(tr).map((c) => ({ text: c.innerText.replace(/\s+/g, ' ').trim(), span: c.colSpan })));
  }
  async function csv() {
    const q = (x) => `"${(/^[=+@]/.test(x) ? `'${x}` : x).replace(/"/g, '""')}"`;
    return (await sheet()).map((r) => r.flatMap((c) => [q(c.text), ...Array(c.span - 1).fill('""')]).join(',')).join('\r\n');
  }
  function download(name, text) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' })); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  async function exportCsv() {
    if (custom()) download('day-book.csv', await csv()); else await exportDaybookCsv(); // eslint-disable-line no-undef
  }
  async function print() {
    if (!custom()) { await printDaybook(); return; } // eslint-disable-line no-undef
    const rows = await sheet(); let captured = ''; const w = { document: { write: (h) => { captured = h; }, close() {} } };
    const name = (typeof appState !== 'undefined' && appState.company && appState.company.name) || ''; // eslint-disable-line no-undef
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Day Book</title><style>body{font:12px Arial,sans-serif;margin:24px}h1{font-size:16px;margin:0 0 8px}table{width:100%;border-collapse:collapse}td{border:1px solid #bbb;padding:4px 6px}tr:first-child td{background:#eee;font-weight:bold}</style></head><body>
      <h1>${esc(name)} — Day Book</h1><table>${rows.map((r) => `<tr>${r.map((c) => `<td colspan="${c.span}">${esc(c.text)}</td>`).join('')}</tr>`).join('')}</table></body></html>`);
    w.document.close(); window.RREPrintDesign.print({ docType: 'day_book', title: 'Day Book', html: captured });
  }
  function share() {
    dialog('Share (M)', `<button type="button" class="${PICK}" id="dbd-copy">Copy the Day Book (paste into e-mail, WhatsApp or a spreadsheet)</button>
      <button type="button" class="${PICK}" id="dbd-file">Save as a CSV file to attach</button><button type="button" class="${PICK}" id="dbd-pdf">Print or save as PDF</button>`);
    $('dbd-copy').addEventListener('click', async () => {
      const text = (await sheet()).map((r) => r.map((c) => c.text).join('\t')).join('\n');
      try { await navigator.clipboard.writeText(text); say('The Day Book is copied. Paste it where you want to send it.'); } catch (e) { say('This computer did not allow copying. Use "Save as a CSV file" instead.'); }
    });
    $('dbd-file').addEventListener('click', async () => { shut(); download('day-book.csv', await csv()); });
    $('dbd-pdf').addEventListener('click', () => { shut(); print(); });
  }
  const help = () => openHelpModal(); // eslint-disable-line no-undef

  // ------------------------------------------------------------------------ the three bars
  const TOP = [['E', 'Export', exportCsv], ['M', 'Share', share], ['P', 'Print', print], ['F1', 'Help', help]];
  const PANEL = [['F2', 'Date', dates], ['F3', 'Company', company], ['F4', 'Voucher Type', voucherType], ['F5'], ['F6'], ['F7', 'Show Profit', profit], ['F8', 'Columnar', columns], ['F9'], ['F10'],
    null, ['B', 'Basis of Values', basis], ['H', 'Change View', changeView], ['J', 'Exception Reports', exceptions], ['L', 'Save View', saveView], ['F', 'Apply Filter', filters], ['Alt+F', 'Filter Details', details],
    null, ['F12', 'Configure', configure]];
  const BOTTOM = [['Alt+X', 'Cancel Vch', cancelSelected], ['R', 'Remove Line', removeLine], ['U', 'Restore Line', restoreLine], ['F12', 'Configure', configure]];
  const ACTIONS = new Map([...TOP, ...PANEL.filter(Boolean), ...BOTTOM].map((x) => [x[0], x[2]]));

  const btn = (cls) => ([k, t]) => `<button type="button" class="${cls}" data-db="${k}" ${t ? '' : 'disabled title="Reserved for later"'}><kbd>${k}</kbd><span>${t || ''}</span></button>`;
  const run = (e) => { const b = e.target.closest('[data-db]'); if (b && !b.disabled) { b.blur(); const fn = ACTIONS.get(b.dataset.db); if (fn) fn(); } };
  function build() {
    if ($('db-panel') || !$('view-daybook')) return;
    const style = document.createElement('style');
    style.textContent = `
      #db-panel,#db-top,#db-bottom{font-size:11px}
      #db-panel{display:none;width:11rem;flex-shrink:0;overflow-y:auto;padding:6px;gap:3px;flex-direction:column;background:#e2e8f0;border-left:1px solid #cbd5e1}
      body.rre-on-daybook #db-panel{display:flex} body.rre-on-daybook #tally-right-sidebar,body.rre-on-daybook #quick-toolbar{display:none!important}
      .db-key,.db-act{display:flex;align-items:center;gap:6px;border:1px solid #cbd5e1;border-radius:5px;background:#fff;color:#0f172a;cursor:pointer}
      .db-key{width:100%;text-align:left;padding:4px 6px;font-weight:600;flex-shrink:0} .db-act{padding:4px 10px;font-weight:700}
      .db-key:hover:not(:disabled),.db-act:hover{background:#fde68a;color:#0f172a} .db-key:disabled{opacity:.4;cursor:default}
      .db-key kbd,.db-act kbd{font-family:Consolas,monospace;font-weight:800;color:#1d4ed8;background:#eef2ff;border-radius:3px;padding:0 4px;text-align:center}
      .db-key kbd{min-width:2.5rem}
      .db-gap{height:6px;flex-shrink:0}
      #view-daybook{max-width:none!important;overflow:visible!important}
      #db-top,#db-bottom{display:flex;flex-wrap:wrap;gap:6px;padding:6px 12px;background:#e2e8f0}
      #db-bottom{position:fixed;bottom:0;z-index:30;border-top:1px solid #cbd5e1}
      #view-daybook{margin-bottom:3rem}
      #daybook-tbody tr.db-selected>td{background:#fde68a!important;color:#0f172a!important}
      @media (max-width:900px){#db-panel{width:8.5rem} .db-key kbd{min-width:2rem}}
      @media (max-width:640px){body.rre-on-daybook #db-panel{position:fixed;left:0;right:0;bottom:0;width:auto;flex-direction:row;overflow-x:auto;z-index:40} .db-key{width:auto;white-space:nowrap} .db-gap{display:none}}
      [data-au="dark"] #db-panel,[data-au="dark"] #db-top,[data-au="dark"] #db-bottom{background:#0f1536;border-color:rgba(140,158,255,.25)}
      [data-au="dark"] .db-key,[data-au="dark"] .db-act{background:#1b2350;border-color:rgba(140,158,255,.35);color:#f1f4ff}
      [data-au="dark"] .db-key kbd,[data-au="dark"] .db-act kbd{background:#2e3a78;color:#a5f3fc}
      [data-au="dark"] .db-key:hover:not(:disabled),[data-au="dark"] .db-act:hover{background:#3b4aa0;color:#fff}
      [data-au="dark"] #daybook-tbody tr.db-selected>td{background:#3b4aa0!important;color:#fff!important}
      [data-au="dark"] #db-notes{background:#3a2e0a;color:#fde68a}
      @media print{#db-panel,#db-top,#db-bottom{display:none!important}}`;
    document.head.appendChild(style);
    const view = $('view-daybook');
    view.firstElementChild.insertAdjacentHTML('afterend', `<div id="db-top">${TOP.map(btn('db-act')).join('')}</div><div id="db-notes" class="hidden flex justify-between gap-2 px-4 py-1.5 bg-amber-50 text-amber-900 text-xs"></div>`);
    view.insertAdjacentHTML('beforeend', `<div id="db-bottom">${BOTTOM.map(btn('db-act')).join('')}</div>`);
    const panel = document.createElement('aside');
    panel.id = 'db-panel'; panel.setAttribute('aria-label', 'Day Book options');
    panel.innerHTML = PANEL.map((x) => (x ? btn('db-key')(x) : '<div class="db-gap"></div>')).join('');
    const rail = $('tally-right-sidebar'); (rail ? rail.parentElement : document.body).appendChild(panel);
    panel.addEventListener('click', run);
    view.addEventListener('click', (e) => {
      if (e.target.closest('[data-db]')) return run(e);
      if (e.target.closest('#db-clear')) return clearAll();
      const t = e.target.closest('tr.db-type'); if (t) { $('daybook-type-filter').value = t.dataset.type; st.view = 'detailed'; return loadDaybook(); } // eslint-disable-line no-undef
      const tr = e.target.closest('#daybook-tbody > tr'); if (tr && lineId(tr)) select(lineId(tr));
      return undefined;
    });
    view.addEventListener('focusin', (e) => { const tr = e.target.closest('#daybook-tbody > tr'); if (tr && lineId(tr)) select(lineId(tr)); });
  }

  // the keys work only while the Day Book is what is being looked at: not inside a window, a menu or a box being typed in
  const covered = () => [...document.querySelectorAll('.modal-backdrop:not(.hidden), #rre-topmenu-drop, #um-root, #sp-view, #ai-copilot-drawer:not(.hidden), [data-rre-modal]')].some((e) => e.getClientRects().length);
  function onKey(e) {
    if (!onDayBook() || e.ctrlKey || e.metaKey || e.shiftKey || covered()) return;
    const typing = /^(INPUT|SELECT|TEXTAREA)$/.test((e.target && e.target.tagName) || '') || (e.target && e.target.isContentEditable);
    let k = null;
    if (e.altKey) {
      if (e.code === 'KeyF') k = 'Alt+F'; else if (e.code === 'KeyX') k = 'Alt+X'; else return;
    } else if (/^F([1-9]|10)$/.test(e.key)) k = e.key; // F11 / F12 open the Day Book's own panels (ext/fkeys.js)
    else if (typing) return;
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopImmediatePropagation(); move(e.key === 'ArrowDown' ? 1 : -1); return; } else k = String(e.key).toUpperCase();
    if (!ACTIONS.has(k)) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const fn = ACTIONS.get(k); if (fn) fn(); // F5, F6, F9, F10 are reserved: nothing happens
  }

  // the bottom bar is pinned to the window, as wide as the Day Book (the page, not a box inside it, is what scrolls)
  function place() {
    const on = onDayBook() && !(window.RREInventory && window.RREInventory.isOpen && window.RREInventory.isOpen());
    document.body.classList.toggle('rre-on-daybook', on);
    const view = $('view-daybook'), bar = $('db-bottom');
    if (!on || !view || !bar) return;
    const r = view.getBoundingClientRect();
    bar.style.left = `${r.left}px`; bar.style.width = `${r.width}px`;
    // sit above the status bar whenever it is on the screen, so neither covers the other
    const foot = $('tally-status-bar');
    bar.style.bottom = `${foot && foot.offsetHeight ? Math.max(0, innerHeight - foot.getBoundingClientRect().top) : 0}px`;
  }
  function init() {
    build();
    setInterval(place, 200);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, { passive: true, capture: true });
    let tries = 0;
    const wait = setInterval(() => { if (typeof appState !== 'undefined' && appState.currentUser && appState.ledgers && appState.ledgers.length) { clearInterval(wait); restoreView(); } else if (++tries > 600) clearInterval(wait); }, 300); // eslint-disable-line no-undef
  }
  window.addEventListener('keydown', onKey, true);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  window.RREDayBook = { apply, columnar, after, custom, exportCsv, print, state: st };
})();
