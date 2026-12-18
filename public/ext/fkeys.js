/**
 * F11 (Features) and F12 (Configure), context-sensitive, for the whole application.
 *
 *  - ONE registry (SCOPES below) says, per screen, which settings exist. A "scope" is a screen: voucher:Sales, voucher:Payment, ledger,
 *    stock, report:daybook ... F11 and F12 open the panel of the scope that is on screen; a setting of one scope is never shown in another.
 *  - Settings are stored in the company's own database (app_settings, key "fk:<scope>" = {"f":{features},"c":{configuration}}), so every
 *    company keeps its own, and each voucher type / screen keeps its own. F12 can also be saved "for my login only" (key "fk:<scope>:u<id>").
 *    Resolution: my own F12 value -> this screen's value -> the company default (scope "company") -> the built-in default.
 *  - A setting acts through a small set of mechanisms: hide parts of the screen (CSS, only while that scope is on screen), take options
 *    out of a list, run a screen action (js), or refuse a save with a message (requires). Nothing here changes how amounts are computed.
 * Public: window.RREFeatures { open(kind), get(scope,key), on(key), context(), saveProblem(type) }.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const API = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api');
  const esc = (s) => (typeof escapeHtml === 'function' ? escapeHtml(s) : String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])));
  const W = (id) => `:is(div,label,span):has(> #${id})`; // the box that holds one field and its label

  // ------------------------------------------------------------------ setting builders
  const B = (key, label, desc, def, css, extra) => ({ type: 'bool', key, label, desc, def, css: css || [], ...(extra || {}) });
  const S = (key, label, desc, def, options, extra) => ({ type: 'select', key, label, desc, def, options, ...(extra || {}) });

  const COST_CENTRE = ['#section-accounting-voucher thead th:nth-child(3)', '#voucher-entries-tbody td:nth-child(3)'];
  const DISC_COL = ['#section-item-invoice thead th:nth-child(5)', '#invoice-items-tbody td:nth-child(5)'];
  const GODOWN_COL = ['#section-item-invoice thead th:nth-child(2)', '#invoice-items-tbody td:nth-child(2)'];
  const REF = [W('v-ref')], NARR = ['#v-narration-block'], BILLBOX = ['#bill-alloc-section'];
  const MODE_INV = ['#btn-mode-invoice'], MODE_MAN = ['#btn-mode-manual'];

  const fNarration = (label) => B('narration', label || 'Narration', 'Show the narration (Being …) box', true, NARR);
  const fRef = (label, desc) => B('ref', label, desc, true, REF);
  const fCost = B('costcentre', 'Cost centre allocation', 'Show the Cost Centre column on the Dr / Cr lines', true, COST_CENTRE);
  const cDecimals = S('decimals', 'Decimal places for amounts', 'How many decimals amounts are shown with on this screen (display only; the books keep paise)', '2', [['0', '0 - whole rupees'], ['2', '2 - rupees and paise'], ['3', '3']]);
  const cDate = S('datefmt', 'Date format', 'How dates are written on this screen (display only)', 'dMy', [['dMy', '5-Dec-2026'], ['dmy', '05-12-2026'], ['dmy2', '05/12/2026'], ['ymd', '2026-12-05']]);
  const cDensity = (root) => S('density', 'Row density', 'Comfortable rows, or compact rows to see more lines at once', 'comfortable', [['comfortable', 'Comfortable'], ['compact', 'Compact']], { cssFor: { compact: [`${root} td{padding-top:.2rem!important;padding-bottom:.2rem!important}`] }, raw: true });
  const cNarrReq = B('narration_required', 'Narration is compulsory', 'Refuse to save a voucher without a narration', false, [], { requires: { sel: '#v-narration', needs: 'narration', msg: 'Narration is compulsory on this voucher type (F12). Type the narration, or turn this setting off in F12.' } });
  const cRefReq = (what) => B('ref_required', `${what} is compulsory`, `Refuse to save without the ${what.toLowerCase()}`, false, [], { requires: { sel: '#v-ref', needs: 'ref', msg: `${what} is compulsory on this voucher type (F12). Fill it in, or turn this setting off in F12.` } });
  const vFmt = (extra) => [...(extra || []), cDecimals, cDate, cDensity('#view-voucher')];
  const gstBreakup = B('gstbreakup', 'GST breakup', 'Show the CGST / SGST / IGST / cess lines of the tax summary (the tax is calculated and posted either way)', true, ['#inv-cgst-row', '#inv-sgst-row', '#inv-igst-row', '#inv-cess-row']);
  const showParty = B('showparty', 'Party details box', 'Show the state, GSTIN and GST type of the party beside the party name', true, ['#v-party-container > div:nth-child(2)']);
  const payModeFeatures = [
    B('paymode', 'Payment mode and bank details', 'Show the Payment mode choice (Cash, Bank Transfer, UPI, Cheque, Card, Other)', true, ['#v-paymode-wrap']),
    B('cheque', 'Cheque details', 'Offer Cheque as a payment mode (its cheque number goes in the reference field)', true, [], { opts: [{ sel: '#v-paymode', values: ['Cheque'] }] }),
    B('neft', 'NEFT / RTGS / IMPS details', 'Offer Bank Transfer (NEFT / RTGS / IMPS with its UTR reference) as a payment mode', true, [], { opts: [{ sel: '#v-paymode', values: ['Bank Transfer'] }] })
  ];
  const itemInvoiceFeatures = (noun) => [
    B('itemwise', 'Item-wise ' + noun, 'Keep the Item Invoice button (stock items, quantity, rate)', true, MODE_INV, { needOneOf: 'mode' }),
    B('accmode', 'Accounting invoice mode', 'Keep the Accounting Voucher button (Dr / Cr lines without stock items)', true, MODE_MAN, { needOneOf: 'mode' }),
    B('gstpanel', 'GST details', 'Show the GST details of this invoice (party GSTIN, place of supply, tax treatment, addresses)', true, ['#inv-gst-panel']),
    B('billwise', 'Bill-wise details', 'Show the reference and due-date box. When hidden the bill is still created, named after the voucher number', true, BILLBOX),
    B('discount', 'Discounts', 'Show the Disc % column on the item lines', true, DISC_COL)
  ];

  const reportCols = (root) => ({ type: 'columns', key: 'cols_hidden', label: 'Columns shown', desc: 'Untick a column to hide it from this report', def: '', root });
  const reportConfig = (root, extra) => [reportCols(root), ...(extra || []), cDecimals, cDate, cDensity(root)];

  const SCOPES = {
    company: {
      title: 'Company',
      features: [fNarration('Narration (default for vouchers)'), B('costcentre', 'Cost centre allocation (default for vouchers)', 'Default for every voucher type that does not set its own', true, COST_CENTRE),
        B('billwise', 'Bill-wise details (default for vouchers)', 'Default for every voucher type that does not set its own', true, BILLBOX), B('gstpanel', 'GST details (default for invoices)', 'Default for every invoice type that does not set its own', true, ['#inv-gst-panel'])],
      config: [cDecimals, cDate, B('warn_overdraw', 'Warn when a payment is more than the bank balance', 'Default for the Payment voucher', true, ['#pa-warn'])]
    },
    'voucher:Sales': {
      title: 'Sales Voucher',
      features: [...itemInvoiceFeatures('invoicing'), fRef('Sales order / reference no.', 'Show the Reference / Bill No field (use it for the customer\'s order number)'), fNarration()],
      config: vFmt([showParty, gstBreakup, B('godown', 'Godown / location column', 'Show the Godown column on the item lines', true, GODOWN_COL),
        B('unitsel', 'Unit selector', 'Show the unit choice beside the quantity', true, ['#invoice-items-tbody .item-uom']), B('roundoff', 'Round-off line', 'Show the Round Off line of the tax summary', true, [W('inv-roundoff')]), cNarrReq, cRefReq('Reference no.')])
    },
    'voucher:Purchase': {
      title: 'Purchase Voucher',
      features: [...itemInvoiceFeatures('purchase'), B('rcm', 'Reverse charge', 'Offer the Reverse charge tick in the GST details', true, ['label:has(> #ig-rcm)'], { js: 'rcmOff' }), fRef('Supplier invoice no. / PO reference', 'Show the Reference / Bill No field (the supplier\'s invoice number)'), fNarration()],
      config: vFmt([showParty, gstBreakup, B('godown', 'Godown / location column', 'Show the Godown column on the item lines', true, GODOWN_COL),
        B('unitsel', 'Unit selector', 'Show the unit choice beside the quantity', true, ['#invoice-items-tbody .item-uom']), cNarrReq, cRefReq('Supplier invoice no.')])
    },
    'voucher:Payment': {
      title: 'Payment Voucher',
      features: [B('billwise', 'Bill-wise allocation', 'Allocate the payment to the supplier\'s outstanding bills (Against Ref / Advance / On Account)', true, ['#pa-bills'], { js: 'payAssist' }), ...payModeFeatures, fCost, fRef('Reference / instrument no. field', 'Show the Reference field (cheque number, UTR ...)'), fNarration()],
      config: vFmt([B('bankbal', 'Bank balance', 'Show the bank / cash balance, payment and balance after payment', true, ['#pa-bank']), B('showbills', 'Outstanding bills list', 'Show the list of the supplier\'s outstanding bills', true, ['#pa-bills']),
        S('billcols', 'Bill allocation columns', 'Which columns the outstanding bills list shows', 'full', [['full', 'All columns'], ['compact', 'Invoice, date, balance due and pay now only']], { cssFor: { compact: ['#pa-bills table :is(th,td):nth-child(4)', '#pa-bills table :is(th,td):nth-child(5)', '#pa-bills table :is(th,td):nth-child(7)'] } }),
        B('warn_overdraw', 'Overdraw warning', 'Warn when the payment is more than the bank balance (it never blocks saving)', true, ['#pa-warn']),
        S('defpaymode', 'Payment method of a new voucher', 'The mode a new Payment voucher starts with', 'auto', [['auto', 'Follow the ledger chosen'], ['Cash', 'Cash'], ['Bank Transfer', 'Bank Transfer'], ['UPI', 'UPI'], ['Cheque', 'Cheque'], ['Card', 'Card']], { js: 'defPayMode' }), cNarrReq, cRefReq('Reference / cheque no.')])
    },
    'voucher:Receipt': {
      title: 'Receipt Voucher',
      features: [B('billwise', 'Bill-wise receipt allocation', 'Show the reference and due-date box', true, BILLBOX), ...payModeFeatures.map((s) => ({ ...s, label: s.label.replace('Payment mode', 'Receipt mode').replace('payment mode', 'receipt mode') })),
        B('advance', 'Advance receipts', 'Offer Advance as a bill reference type', true, [], { opts: [{ sel: '#bill-ref-type', values: ['Advance'] }] }), fCost, fNarration()],
      config: vFmt([S('defpaymode', 'Receipt method of a new voucher', 'The mode a new Receipt voucher starts with', 'auto', [['auto', 'Follow the ledger chosen'], ['Cash', 'Cash'], ['Bank Transfer', 'Bank Transfer'], ['UPI', 'UPI'], ['Cheque', 'Cheque'], ['Card', 'Card']], { js: 'defPayMode' }), fRef('Reference field', 'Show the Reference field (cheque number, UTR ...)'), cNarrReq, cRefReq('Reference / cheque no.')])
    },
    'voucher:Contra': {
      title: 'Contra Voucher',
      features: [B('bankdetails', 'Bank-to-bank transfer details', 'Show the bank name and branch boxes (cheque, draft and electronic transfers)', true, ['#c-bank-wrap', '#c-branch-wrap']),
        B('cheque', 'Cheque / demand draft details', 'Offer Cheque and Demand Draft as transaction types', true, [], { opts: [{ sel: '#c-type', values: ['Cheque', 'Demand Draft'] }] }),
        B('electronic', 'NEFT / RTGS / IMPS / UPI transfers', 'Offer the electronic transfer types (they need a transfer reference)', true, [], { opts: [{ sel: '#c-type', values: ['NEFT', 'RTGS', 'IMPS', 'UPI', 'Electronic Fund Transfer', 'Bank Transfer'] }] }),
        B('reference', 'Transfer reference', 'Show the reference box. Off: only Cash / Other transfers (they need no reference) are offered', true, ['#c-ref-wrap'], { js: 'contraRef' }), fNarration()],
      config: [S('deftype', 'Transaction type of a new voucher', 'The type a new Contra voucher starts with', 'Cash', [['Cash', 'Cash'], ['Cheque', 'Cheque'], ['NEFT', 'NEFT'], ['RTGS', 'RTGS'], ['IMPS', 'IMPS'], ['UPI', 'UPI'], ['Bank Transfer', 'Bank Transfer']], { js: 'defContraType' }), cNarrReq, cDecimals, cDate, cDensity('#view-voucher')]
    },
    'voucher:Journal': {
      title: 'Journal Voucher',
      features: [fCost, B('billwise', 'Bill-wise details', 'Show the reference and due-date box', true, BILLBOX), fRef('Adjustment reference', 'Show the Reference field (the adjustment or document it relates to)'),
        B('partybox', 'Additional accounting details', 'Show the party box above the Dr / Cr lines', true, ['#v-party-container']), fNarration()],
      config: vFmt([B('totals', 'Totals row', 'Show the Dr / Cr totals under the lines', true, ['#section-accounting-voucher tfoot']), B('balanceind', 'Balance indicator', 'Show "Balanced / Out of balance" under the lines', true, ['#v-balance-indicator']), cNarrReq])
    },
    'voucher:Credit Note': noteScope('Credit Note (Sales Return)', 'sales return'),
    'voucher:Debit Note': noteScope('Debit Note (Purchase Return)', 'purchase return'),
    ledger: {
      title: 'Ledger',
      features: [B('gstreg', 'GST registration type', 'Show the GST registration type of the ledger', true, [W('m-ledger-regtype'), '#m-ledger-gsthint']),
        B('gstin', 'GSTIN / UIN', 'Show the GSTIN / UIN box', true, ['#m-ledger-gstin-wrap']),
        B('gstapp', 'GST applicability', 'Show GST applicable, default tax rate and reverse charge', true, [W('m-ledger-gstapp'), W('m-ledger-rate'), 'div:has(> label > #m-ledger-rcm)']),
        B('opening', 'Opening balance', 'Show the opening balance and its Dr / Cr side', true, ['div.grid:has(> div > #m-ledger-opbal)']),
        B('creditperiod', 'Credit period', 'Show the credit period (days)', true, [W('m-ledger-creditdays')])],
      config: [B('mailing', 'Mailing details', 'Show address, phone and e-mail', true, [W('m-ledger-address'), W('m-ledger-phone'), W('m-ledger-email')]),
        B('statecountry', 'State, country and place of supply', 'Show the state, country and place of supply boxes', true, ['#m-ledger-state-wrap', W('m-ledger-country'), '#m-ledger-pos-wrap']),
        B('pan', 'PAN', 'Show the PAN box', true, [W('m-ledger-pan')]), B('notes', 'Description / notes', 'Show the description box', true, [W('m-ledger-desc')])]
    },
    stock: {
      title: 'Stock Item',
      features: [B('hsn', 'HSN / SAC and GST rate', 'Show the HSN / SAC code and the GST rate of the item', true, [W('m-item-hsn'), W('m-item-gst')]),
        B('opening', 'Opening stock', 'Show the opening quantity and rate', true, [W('m-item-opqty'), W('m-item-oprate')]),
        B('code', 'Item code / part number', 'Show the item code box', true, [W('m-item-code')])],
      config: [B('group', 'Stock group / category', 'Show the stock group box', true, [W('m-item-group')]), B('rates', 'Sales and purchase rate', 'Show the standard sales and purchase rates', true, [W('m-item-price'), W('m-item-cost')])]
    },
    'report:daybook': {
      title: 'Day Book',
      features: [B('f_type', 'Voucher type filter', 'Show the voucher type choice', true, [W('daybook-type-filter')]), B('f_ledger', 'Ledger filter', 'Show the ledger choice', true, [W('daybook-ledger-filter')]), B('f_search', 'Search box', 'Show the search box', true, [W('daybook-search')]), B('f_summary', 'Summary line', 'Show the totals line above the list', true, ['#daybook-summary'])],
      config: reportConfig('#daybook-table', [S('detail', 'View', 'Detailed shows every ledger line; condensed one line per voucher (as the "Detailed" tick)', 'asis', [['asis', 'Leave as selected'], ['detailed', 'Detailed'], ['condensed', 'Condensed']], { js: 'dayDetail' }),
        S('period', 'Date range when opened', 'The period the Day Book shows when you open it', 'asis', [['asis', 'Leave as selected'], ['today', 'Today'], ['month', 'This month'], ['fy', 'Financial year to date']], { js: 'dayPeriod' })])
    },
    'report:ledger-vouchers': { title: 'Ledger Vouchers', features: [B('facts', 'Facts line', 'Show the opening / closing facts line', true, ['#lv-facts']), B('export', 'Export buttons', 'Show CSV / Print / PDF', true, ['#lv-csv', '#lv-print', '#lv-pdf'])], config: reportConfig('#view-ledger-vouchers') },
    'report:account-books': { title: 'Account Books', features: [], config: reportConfig('#view-account-books') },
    'report:profit-loss': { title: 'Profit & Loss', features: [], config: reportConfig('#view-profit-loss') },
    'report:balance-sheet': { title: 'Balance Sheet', features: [], config: reportConfig('#view-balance-sheet') },
    'report:trial-balance': { title: 'Trial Balance', features: [], config: reportConfig('#view-trial-balance') },
    'report:stock-summary': { title: 'Stock Summary', features: [], config: reportConfig('#view-stock-summary') },
    'report:outstandings': { title: 'Outstandings', features: [], config: reportConfig('#view-outstandings') },
    'report:gst': { title: 'GST Reports', features: [], config: reportConfig('#view-gst') },
    'report:chart-accounts': { title: 'Chart of Accounts / Group Summary', features: [], config: reportConfig('#view-chart-accounts') },
    'report:bank-recon': { title: 'Bank Books / Reconciliation', features: [], config: reportConfig('#view-bank-recon') },
    'report:ratio-analysis': { title: 'Ratio Analysis', features: [], config: reportConfig('#view-ratio-analysis') },
    'report:report-center': { title: 'Reports (Sales / Purchase Registers ...)', features: [], config: reportConfig('#view-report-center') }
  };
  function noteScope(title, what) {
    return {
      title,
      features: [B('itemwise', 'Item-wise details', 'Keep the Item Invoice button for the ' + what, true, MODE_INV, { needOneOf: 'mode' }), B('accmode', 'Accounting mode', 'Keep the Accounting Voucher button', true, MODE_MAN, { needOneOf: 'mode' }),
        B('gstpanel', 'GST details', 'Show the GST details of the note', true, ['#inv-gst-panel']), B('billref', 'Original invoice / bill-wise reference', 'Show the box where the original invoice number is entered (it is what lets the note reduce that bill)', true, BILLBOX),
        B('discount', 'Discounts', 'Show the Disc % column', true, DISC_COL), fRef('Reference field', 'Show the Reference field'), fNarration('Narration / reason')],
      config: vFmt([showParty, gstBreakup, cNarrReq])
    };
  }
  const REPORT_VIEWS = { 'view-daybook': 'report:daybook', 'view-ledger-vouchers': 'report:ledger-vouchers', 'view-account-books': 'report:account-books', 'view-profit-loss': 'report:profit-loss', 'view-balance-sheet': 'report:balance-sheet', 'view-trial-balance': 'report:trial-balance', 'view-stock-summary': 'report:stock-summary', 'view-outstandings': 'report:outstandings', 'view-gst': 'report:gst', 'view-chart-accounts': 'report:chart-accounts', 'view-bank-recon': 'report:bank-recon', 'view-ratio-analysis': 'report:ratio-analysis', 'view-report-center': 'report:report-center' };
  const COMPANY_KEYS = new Set(SCOPES.company.features.concat(SCOPES.company.config).map((s) => s.key));

  // ------------------------------------------------------------------ storage
  const store = {}; // "fk:<scope>" and "fk:<scope>:u<id>" -> { f:{}, c:{} }
  const sk = (scope, user) => 'fk:' + scope.replace(/\s+/g, '_') + (user ? ':u' + user : '');
  const me = () => { try { const s = JSON.parse(localStorage.getItem('tally_user_session') || 'null'); return s && s.user ? String(s.user.id || s.user.username || '') .replace(/[^A-Za-z0-9_-]/g, '') : ''; } catch (e) { return ''; } };
  async function load() {
    try {
      const j = await (await fetch(`${API()}/settings`)).json();
      if (!j.success) return;
      for (const k of Object.keys(store)) delete store[k];
      for (const [k, v] of Object.entries(j.data || {})) if (k.startsWith('fk:')) { try { store[k] = JSON.parse(v); } catch (e) { /* ignore a damaged value */ } }
    } catch (e) { /* offline: defaults */ }
  }
  const find = (scope, key) => { const sc = SCOPES[scope]; return sc && sc.features.concat(sc.config).find((s) => s.key === key); };
  const kindOf = (scope, key) => (SCOPES[scope].features.some((s) => s.key === key) ? 'f' : 'c');
  function get(scope, key) {
    const def = find(scope, key); if (!def) return undefined;
    const kind = kindOf(scope, key);
    const u = me(), mineStore = u && kind === 'c' ? store[sk(scope, u)] : null, own = mineStore && mineStore.c ? mineStore.c[key] : undefined;
    if (own !== undefined && own !== null) return own;
    const mine = store[sk(scope)] && store[sk(scope)][kind] && store[sk(scope)][kind][key];
    if (mine !== undefined && mine !== null) return mine;
    if (scope !== 'company' && COMPANY_KEYS.has(key)) {
      const co = store[sk('company')] && (store[sk('company')].f && store[sk('company')].f[key] !== undefined ? store[sk('company')].f[key] : store[sk('company')].c && store[sk('company')].c[key]);
      if (co !== undefined && co !== null) return co;
    }
    return def.def;
  }
  const valid = (def, v) => (def.type === 'bool' ? typeof v === 'boolean' : def.type === 'select' ? def.options.some((o) => o[0] === v) : typeof v === 'string' && v.length <= 400);
  /** Returns a message when the values may not be saved. */
  function validate(scope, f, c) {
    const sc = SCOPES[scope], all = { ...f, ...c };
    for (const [k, v] of Object.entries(all)) { const d = find(scope, k); if (!d) return `Unknown setting "${k}".`; if (!valid(d, v)) return `"${d.label}" has a value that is not allowed.`; }
    const val = (k) => (all[k] !== undefined ? all[k] : get(scope, k));
    if (scope.startsWith('voucher:') && sc.features.some((s) => s.needOneOf === 'mode') && val('itemwise') === false && val('accmode') === false) return 'Item-wise and Accounting mode cannot both be off: a voucher needs at least one way of entering it.';
    for (const d of sc.config.filter((s) => s.requires)) if (val(d.key) === true && val(d.requires.needs) === false) return `"${d.label}" needs "${find(scope, d.requires.needs).label}" to be on (F11).`;
    if (scope === 'voucher:Contra' && val('cheque') === false && val('electronic') === false && val('reference') === false) return 'Only Cash / Other transfers would remain; keep at least one transfer type besides these, or keep the reference on.';
    return null;
  }
  async function persist(scope, f, c, mineOnly) {
    const out = {};
    const merge = (key, kind, vals) => { const cur = store[key] || { f: {}, c: {} }; cur[kind] = { ...(cur[kind] || {}), ...vals }; store[key] = cur; out[key] = JSON.stringify(cur); };
    if (mineOnly) merge(sk(scope, me() || 'local'), 'c', c); else { if (Object.keys(f).length) merge(sk(scope), 'f', f); if (Object.keys(c).length) merge(sk(scope), 'c', c); }
    const r = await fetch(`${API()}/settings`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(out) });
    const j = await r.json(); if (!j.success) throw new Error(j.error || 'Not saved');
  }

  // ------------------------------------------------------------------ context
  const visible = (el) => !!el && !el.classList.contains('hidden') && el.getClientRects().length > 0;
  function context() {
    if (visible($('createLedgerModal'))) return 'ledger';
    if (visible($('createStockModal'))) return 'stock';
    if (typeof appState === 'undefined') return 'company';
    const v = appState.currentView;
    if (document.querySelector('.modal-backdrop:not(.hidden):not(#fk-panel)') && v !== 'view-voucher' && !REPORT_VIEWS[v]) return 'company';
    if (v === 'view-voucher') { const s = 'voucher:' + appState.currentVoucherType; return SCOPES[s] ? s : 'company'; }
    return REPORT_VIEWS[v] || 'company';
  }

  // ------------------------------------------------------------------ applying
  let current = '', lastCss = '';
  function cssFor(scope, def, val) {
    const pre = `body[data-fk-ctx="${scope}"] `;
    if (def.type === 'bool' && val === false) return (def.css || []).map((s) => `${pre}${s}{display:none!important}`);
    if (def.type === 'select' && def.cssFor && def.cssFor[val]) return def.cssFor[val].map((s) => (def.raw ? `${pre}${s}` : `${pre}${s}{display:none!important}`));
    return [];
  }
  function columnRules(scope, def) {
    const hidden = String(get(scope, def.key) || '').split('|').filter(Boolean); if (!hidden.length) return [];
    const t = document.querySelector(`${def.root} table, table${def.root}`); if (!t) return [];
    const ths = [...t.querySelectorAll('thead th')]; const out = [];
    ths.forEach((th, i) => { if (hidden.includes(th.textContent.trim())) out.push(`body[data-fk-ctx="${scope}"] ${def.root} table :is(th,td):nth-child(${i + 1}),body[data-fk-ctx="${scope}"] table${def.root} :is(th,td):nth-child(${i + 1}){display:none!important}`); });
    return out;
  }
  function rebuild() {
    let st = $('fk-style'); if (!st) { st = document.createElement('style'); st.id = 'fk-style'; document.head.appendChild(st); }
    const rules = [];
    for (const [scope, sc] of Object.entries(SCOPES)) for (const def of sc.features.concat(sc.config)) {
      if (def.type === 'columns') { if (scope === current) rules.push(...columnRules(scope, def)); continue; }
      rules.push(...cssFor(scope, def, get(scope, def.key)));
    }
    const css = rules.join('\n'); if (css !== st.textContent) st.textContent = css;
    if (document.body.dataset.fkCtx !== current) document.body.dataset.fkCtx = current;
  }
  const optionRules = (scope) => {
    for (const def of SCOPES[scope].features.concat(SCOPES[scope].config)) {
      if (!def.opts) continue;
      const on = get(scope, def.key) !== false;
      for (const o of def.opts) { const sel = document.querySelector(o.sel); if (!sel) continue;
        [...sel.options].forEach((op) => { if (o.values.includes(op.value)) { op.hidden = !on; op.disabled = !on; } });
        if (!on && sel.selectedOptions[0] && sel.selectedOptions[0].disabled) { const first = [...sel.options].find((x) => !x.disabled); if (first) { sel.value = first.value; sel.dispatchEvent(new Event('change', { bubbles: true })); } } }
    }
  };
  const JS = {
    rcmOff: (scope, on) => { const c = $('ig-rcm'); if (!on && c && c.checked) { c.checked = false; c.dispatchEvent(new Event('change', { bubbles: true })); } },
    payAssist: () => { if (window.RREPayAssist) window.RREPayAssist.refresh(); },
    contraRef: (scope, on) => { const sel = $('c-type'); if (!sel || typeof CONTRA_FIELDS === 'undefined') return; [...sel.options].forEach((op) => { const needs = CONTRA_FIELDS[op.value] && CONTRA_FIELDS[op.value].ref[1]; if (needs) { op.hidden = !on || op.hidden; op.disabled = !on || op.disabled; } }); if (!on && sel.selectedOptions[0] && sel.selectedOptions[0].disabled) { sel.value = 'Cash'; sel.dispatchEvent(new Event('change', { bubbles: true })); } },
    defPayMode: (scope, v, entering) => { if (!entering || v === 'auto' || (typeof appState !== 'undefined' && appState.editingVoucher)) return; const s = $('v-paymode'); if (s && [...s.options].some((o) => o.value === v && !o.disabled)) { s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })); } },
    defContraType: (scope, v, entering) => { if (!entering || (typeof appState !== 'undefined' && appState.editingVoucher)) return; const s = $('c-type'); if (s && [...s.options].some((o) => o.value === v && !o.disabled)) { s.value = v; if (typeof handleContraTypeChange === 'function') handleContraTypeChange(); } },
    dayDetail: (scope, v, entering) => { const c = $('daybook-detailed'); if (!entering || v === 'asis' || !c) return; c.checked = v === 'detailed'; c.dispatchEvent(new Event('change', { bubbles: true })); },
    dayPeriod: (scope, v, entering) => {
      if (!entering || v === 'asis') return; const f = $('daybook-from'), t = $('daybook-to'); if (!f || !t) return;
      const d = new Date(), iso = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
      const from = v === 'today' ? iso(d) : v === 'month' ? iso(new Date(d.getFullYear(), d.getMonth(), 1)) : iso(new Date(d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1, 3, 1));
      f.value = from; t.value = iso(d); t.dispatchEvent(new Event('change', { bubbles: true }));
    }
  };
  function applyJs(scope, entering) {
    const sc = SCOPES[scope]; optionRules(scope);
    for (const def of sc.features.concat(sc.config)) if (def.js && JS[def.js]) JS[def.js](scope, def.type === 'bool' ? get(scope, def.key) !== false : get(scope, def.key), entering);
  }
  function tick(force) {
    const c = context();
    if (c !== current || force) { const entering = c !== current; current = c; rebuild(); setTimeout(() => { applyJs(c, entering); rebuild(); }, 60); setTimeout(rebuild, 900); } // (a report draws its columns a moment after it opens)
  }
  /** After a screen re-opens in the same scope (a new voucher of the same type): its own defaults again. */
  function reopened() { setTimeout(() => { current = context(); rebuild(); applyJs(current, true); }, 120); }

  // ------------------------------------------------------------------ display formats (decimals, dates)
  function patchFormats() {
    const fc = window.formatCurrency, fd = window.formatDateDisplay;
    if (typeof fc === 'function' && !fc.__fk) {
      const p = function (val) { const d = SCOPES[current] && find(current, 'decimals') ? Number(get(current, 'decimals')) : Number(get('company', 'decimals')); if (d === 2 || !Number.isFinite(d)) return fc(val); const n = parseFloat(val) || 0; return '₹' + n.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d }); };
      p.__fk = true; window.formatCurrency = p;
    }
    if (typeof fd === 'function' && !fd.__fk) {
      const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const p = function (s) {
        const f = SCOPES[current] && find(current, 'datefmt') ? get(current, 'datefmt') : get('company', 'datefmt'); const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
        if (!m || f === 'dMy') return fd(s);
        return f === 'dmy' ? `${m[3]}-${m[2]}-${m[1]}` : f === 'dmy2' ? `${m[3]}/${m[2]}/${m[1]}` : `${m[1]}-${m[2]}-${m[3]}`;
      };
      p.__fk = true; window.formatDateDisplay = p;
    }
  }

  // ------------------------------------------------------------------ saving a voucher: the "compulsory" settings
  function saveProblem(voucherType) {
    const scope = 'voucher:' + voucherType, sc = SCOPES[scope]; if (!sc) return null;
    for (const d of sc.config.filter((s) => s.requires)) {
      if (get(scope, d.key) !== true) continue;
      if (voucherType === 'Contra' && d.key === 'ref_required') continue;
      if (get(scope, d.requires.needs) === false) continue;
      const el = document.querySelector(d.requires.sel); if (el && !String(el.value || '').trim()) return d.requires.msg;
    }
    return null;
  }

  // ------------------------------------------------------------------ the panel
  let openSeq = 0, panel = null, draft = null, kind = 'features', scopeOpen = '', prevFocus = null;
  const titleOf = (scope) => (scope === 'company' ? 'Company' : SCOPES[scope].title);
  function columnsOf(def) { const t = document.querySelector(`${def.root} table, table${def.root}`); return t ? [...t.querySelectorAll('thead th')].map((th) => th.textContent.trim()).filter((x) => x && !/^(actions?|✕)$/i.test(x)) : []; }
  function open(k) {
    if (panel) close(true);
    kind = k === 'config' ? 'config' : 'features'; scopeOpen = context(); prevFocus = document.activeElement;
    const cf = window.RRECompanyFeatures;
    if (cf && kind === 'features' && scopeOpen === 'company') { if (cf.isOpen()) cf.close(); else cf.open(); return; }
    const my = ++openSeq;
    load().then(() => {
      if (panel || my !== openSeq) return; // closed (Esc) before the settings arrived
      const sc = SCOPES[scopeOpen], defs = kind === 'features' ? sc.features : sc.config;
      draft = {}; defs.forEach((d) => { draft[d.key] = d.type === 'columns' ? String(get(scopeOpen, d.key) || '') : get(scopeOpen, d.key); });
      panel = document.createElement('div'); panel.id = 'fk-panel'; panel.className = 'modal-backdrop'; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true');
      paint(defs); document.body.appendChild(panel);
      const first = panel.querySelector('.fk-row'); if (first) first.focus(); else panel.querySelector('#fk-cancel').focus();
    });
  }
  function paint(defs) {
    const isF = kind === 'features', sc = SCOPES[scopeOpen];
    const rows = defs.map((d, i) => {
      if (d.type === 'columns') {
        const cols = columnsOf(d), hid = String(draft[d.key] || '').split('|');
        return `<div class="fk-row p-2 bg-slate-50 rounded border border-slate-200" tabindex="0" data-key="${d.key}"><div class="font-semibold text-slate-800">${esc(d.label)}</div><div class="text-[11px] text-slate-500 mb-1">${esc(d.desc)}</div>
          ${cols.length ? `<div class="flex flex-wrap gap-x-4 gap-y-1">${cols.map((c) => `<label class="flex items-center gap-1.5"><input type="checkbox" class="fk-col" data-col="${esc(c)}" ${hid.includes(c) ? '' : 'checked'}> ${esc(c)}</label>`).join('')}</div>` : '<div class="text-slate-500">Open the report first: its columns are listed once it is on screen.</div>'}</div>`;
      }
      const v = draft[d.key];
      const ctl = d.type === 'bool'
        ? `<button type="button" class="fk-sw px-3 py-1 rounded font-bold font-mono ${v ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'}" data-key="${d.key}" aria-pressed="${v}" tabindex="-1">${v ? 'Yes' : 'No'}</button>`
        : `<select class="fk-sel border border-slate-300 rounded p-1 bg-white font-semibold" data-key="${d.key}" tabindex="-1">${d.options.map((o) => `<option value="${esc(o[0])}" ${o[0] === v ? 'selected' : ''}>${esc(o[1])}</option>`).join('')}</select>`;
      return `<div class="fk-row flex items-center justify-between gap-3 p-2 bg-slate-50 rounded border border-slate-200" tabindex="0" data-key="${d.key}" data-i="${i}"><div class="min-w-0"><div class="font-semibold text-slate-800">${esc(d.label)}</div><div class="text-[11px] text-slate-500">${esc(d.desc)}</div></div>${ctl}</div>`;
    }).join('');
    panel.innerHTML = `<div class="bg-white rounded-xl shadow-2xl max-w-2xl w-full border border-slate-300 overflow-hidden text-xs" style="max-height:88vh;display:flex;flex-direction:column">
      <div class="bg-[#1f3a52] text-white px-5 py-3 font-bold flex justify-between items-center"><span>${esc(titleOf(scopeOpen))} - ${isF ? 'Features (F11)' : 'Configure (F12)'}</span><button type="button" id="fk-x" class="text-slate-300 hover:text-white" aria-label="Close">✕</button></div>
      <div class="p-4 space-y-2 overflow-y-auto" id="fk-body">
        ${scopeOpen === 'company' ? '<div class="text-[11px] text-slate-600">Company-wide defaults. A voucher or screen that has its own F11 / F12 setting uses that instead.</div>' : `<div class="text-[11px] text-slate-600">Only the settings of <b>${esc(titleOf(scopeOpen))}</b> are shown. Other screens keep their own.</div>`}
        ${rows || '<div class="p-3 text-slate-500">This screen has no optional features. Press F12 to configure how it is shown.</div>'}
        ${!isF && rows ? `<label class="flex items-center gap-2 pt-1 font-semibold text-slate-700"><input type="checkbox" id="fk-mine"> Save for my login only (other users keep the company's setting)</label>` : ''}
        <div id="fk-msg" class="text-red-700 font-semibold" role="alert"></div>
      </div>
      <div class="bg-slate-50 px-5 py-3 border-t border-slate-200 flex justify-between items-center"><span class="text-slate-500 text-[11px]">↑↓ move · Enter / Space change · Ctrl+Enter save · Esc cancel</span>
        <span class="flex gap-2"><button type="button" id="fk-reset" class="px-3 py-1.5 border border-slate-300 rounded font-semibold text-slate-600">Reset</button><button type="button" id="fk-cancel" class="px-3 py-1.5 border border-slate-300 rounded font-semibold text-slate-700">Cancel (Esc)</button><button type="button" id="fk-save" class="px-4 py-1.5 bg-[#1f3a52] hover:bg-[#162a3b] text-white rounded font-bold">Save (Ctrl+Enter)</button></span></div></div>`;
  }
  function close(silent) { openSeq++; if (panel) { panel.remove(); panel = null; } draft = null; if (!silent && prevFocus && document.contains(prevFocus)) try { prevFocus.focus(); } catch (e) { /* ignore */ } }
  async function save() {
    const sc = SCOPES[scopeOpen], defs = kind === 'features' ? sc.features : sc.config, f = {}, c = {};
    const cols = defs.find((d) => d.type === 'columns');
    if (cols) draft[cols.key] = [...panel.querySelectorAll('.fk-col')].filter((x) => !x.checked).map((x) => x.dataset.col).join('|');
    for (const d of defs) (kind === 'features' ? f : c)[d.key] = draft[d.key];
    const mine = !!(panel.querySelector('#fk-mine') || {}).checked;
    const probs = validate(scopeOpen, kind === 'features' ? f : {}, kind === 'config' ? c : {});
    if (probs) { panel.querySelector('#fk-msg').textContent = probs; return; }
    try { await persist(scopeOpen, f, c, mine && kind === 'config'); } catch (e) { panel.querySelector('#fk-msg').textContent = 'Not saved: ' + e.message; return; }
    const sc2 = scopeOpen; close(); await load(); tick(true); reflow(sc2);
  }
  async function reset() {
    const out = {}; const k = sk(scopeOpen), cur = store[k] || { f: {}, c: {} }; cur[kind === 'features' ? 'f' : 'c'] = {}; out[k] = JSON.stringify(cur);
    const u = sk(scopeOpen, me() || 'local'); if (kind === 'config' && store[u]) out[u] = null;
    await fetch(`${API()}/settings`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(out) });
    close(); await load(); tick(true);
  }
  function reflow() { try { if (typeof recalculateAccountingTotals === 'function' && $('voucher-entries-tbody')) recalculateAccountingTotals(); if (typeof recalculateInvoiceTaxes === 'function' && $('invoice-items-tbody') && $('invoice-items-tbody').children.length) recalculateInvoiceTaxes(); if (window.RREPayAssist) window.RREPayAssist.refresh(); } catch (e) { /* ignore */ } }

  function onKey(e) {
    if (e.key === 'F11' || e.key === 'F12') {
      if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      e.preventDefault(); e.stopImmediatePropagation();
      const k = e.key === 'F11' ? 'features' : 'config';
      if (kind === k && panel) { close(); return; }
      open(k); return;
    }
    if (!panel) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); return; }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopImmediatePropagation(); save(); return; }
    const rows = [...panel.querySelectorAll('.fk-row')], i = rows.indexOf(document.activeElement.closest && document.activeElement.closest('.fk-row'));
    const onSel = document.activeElement && document.activeElement.tagName === 'SELECT';
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !onSel) { e.preventDefault(); e.stopPropagation(); const n = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]; if (n) n.focus(); return; }
    if ((e.key === 'Enter' || e.key === ' ') && document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('fk-row') && !document.activeElement.querySelector('.fk-col')) {
      e.preventDefault(); e.stopPropagation(); const r = document.activeElement, sw = r.querySelector('.fk-sw'), sel = r.querySelector('.fk-sel');
      if (sw) sw.click(); else if (sel) sel.focus(); return;
    }
    if (e.key === 'Enter' && onSel) { e.preventDefault(); e.stopPropagation(); document.activeElement.closest('.fk-row').focus(); return; }
    if (e.key === 'Tab') { /* default tab order: rows, buttons */ }
    e.stopPropagation(); // the screen behind never sees keys typed in the panel
  }
  function onClick(e) {
    if (!panel || !panel.contains(e.target)) return;
    const t = e.target;
    if (t.id === 'fk-x' || t.id === 'fk-cancel' || t === panel) { close(); return; }
    if (t.id === 'fk-save') { save(); return; }
    if (t.id === 'fk-reset') { reset(); return; }
    if (t.classList.contains('fk-sw')) { const k = t.dataset.key; draft[k] = !draft[k]; t.textContent = draft[k] ? 'Yes' : 'No'; t.setAttribute('aria-pressed', draft[k]); t.className = `fk-sw px-3 py-1 rounded font-bold font-mono ${draft[k] ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'}`; }
  }
  function onChange(e) { if (panel && e.target.classList && e.target.classList.contains('fk-sel')) draft[e.target.dataset.key] = e.target.value; }

  function init() {
    document.addEventListener('click', onClick, true);
    document.addEventListener('change', onChange, true);
    window.openF11FeaturesModal = () => open('features');
    window.openF12ConfigModal = () => open('config');
    const ov = window.openVoucherScreen; if (typeof ov === 'function') window.openVoucherScreen = function () { const r = ov.apply(this, arguments); reopened(); return r; };
    load().then(() => { patchFormats(); tick(true); });
    setInterval(() => tick(false), 300);
  }
  window.RREFeatures = { _key: onKey, open, refresh: () => load().then(() => tick(true)), get, on: (key) => get(context(), key) !== false, context, saveProblem, validate, SCOPES };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
