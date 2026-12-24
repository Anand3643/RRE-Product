/**
 * RRE Tally — printed vouchers and sales invoices.
 * The figures are always the SAVED voucher (its ledger and stock lines): nothing here calculates tax or writes to the books.
 * Templates, company contact details and per-invoice Bill To / Ship To text are presentation only, kept in this company's app_settings.
 */
const { all, get, run } = require('./db');
const { amountInWords, esc, fmtDate } = require('./documentTemplates');

const bad = (m, status = 400) => Object.assign(new Error(m), { status });
const money = (n) => (Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// ---------------------------------------------------------------- templates
const SHOW = ['logo', 'companyAddress', 'companyContact', 'companyGstin', 'billTo', 'shipTo', 'partyGstin', 'placeOfSupply', 'reference', 'dueDate',
  'description', 'hsn', 'quantity', 'rate', 'discount', 'taxBreakdown', 'hsnSummary', 'amountWords', 'bank', 'paymentTerms', 'narration', 'declaration', 'terms', 'signature'];
const LABELS = {
  title: 'Tax Invoice', billTo: 'Bill To', shipTo: 'Ship To', invoiceNo: 'Invoice No', invoiceDate: 'Invoice Date', reference: 'Reference', dueDate: 'Due Date',
  placeOfSupply: 'Place of Supply', description: 'Description', hsn: 'HSN/SAC', quantity: 'Qty', rate: 'Rate', discount: 'Disc %', amount: 'Amount',
  taxable: 'Taxable Value', total: 'Grand Total', amountWords: 'Amount in words', bank: 'Bank Details', paymentTerms: 'Payment Terms',
  narration: 'Narration', declaration: 'Declaration', terms: 'Terms & Conditions', signature: 'Authorised Signatory'
};
const TEXTS = { headerText: 300, footerText: 300, bankDetails: 600, paymentTerms: 600, declaration: 800, terms: 1500 };
const FONTS = { Arial: 'Arial, Helvetica, sans-serif', 'Segoe UI': '"Segoe UI", Arial, sans-serif', Calibri: 'Calibri, Carlito, Arial, sans-serif', Georgia: 'Georgia, "Times New Roman", serif', 'Times New Roman': '"Times New Roman", Times, serif', Courier: '"Courier New", monospace' };
const CHOICES = { layout: ['classic', 'modern', 'compact'], pageSize: ['A4', 'A5', 'Letter', 'Legal'], orientation: ['portrait', 'landscape'], font: Object.keys(FONTS), spacing: ['tight', 'normal', 'relaxed'], headerAlign: ['left', 'center', 'right'] };

const base = (extra) => ({
  layout: 'classic', pageSize: 'A4', orientation: 'portrait', font: 'Arial', fontSize: 12, spacing: 'normal', headerAlign: 'left', accent: '#1f3a52', margin: 12, logo: '',
  headerText: '', footerText: 'This is a computer generated invoice.', bankDetails: '', paymentTerms: '',
  declaration: 'We declare that this invoice shows the actual price of the goods or services described and that all particulars are true and correct.', terms: '',
  labels: { ...LABELS }, show: Object.fromEntries(SHOW.map((k) => [k, true])), ...extra
});
const BUILTIN = [
  { id: 'classic', name: 'Classic (default)', config: base() },
  { id: 'modern', name: 'Modern', config: base({ layout: 'modern', font: 'Segoe UI', accent: '#0f766e' }) },
  { id: 'compact', name: 'Compact', config: base({ layout: 'compact', spacing: 'tight', fontSize: 10.5, margin: 8 }) }
];

/** Only known settings, of the right kind and size, ever reach the stored template or the printed page. */
function cleanConfig(input = {}, from = base()) {
  const c = { ...from, labels: { ...LABELS, ...from.labels }, show: { ...from.show } };
  const i = input && typeof input === 'object' ? input : {};
  for (const [k, list] of Object.entries(CHOICES)) if (list.includes(i[k])) c[k] = i[k];
  const num = (k, lo, hi) => { const n = Number(i[k]); if (i[k] !== undefined && i[k] !== '' && Number.isFinite(n)) c[k] = Math.min(hi, Math.max(lo, n)); };
  num('fontSize', 8, 18); num('margin', 4, 30);
  if (/^#[0-9a-f]{6}$/i.test(i.accent || '')) c.accent = i.accent;
  if (typeof i.logo === 'string') {
    if (i.logo && !/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(i.logo)) throw bad('The logo must be a PNG, JPG, GIF or WEBP picture.');
    if (i.logo.length > 700000) throw bad('The logo picture is too large (about 500 KB at most).');
    c.logo = i.logo;
  }
  for (const [k, max] of Object.entries(TEXTS)) if (typeof i[k] === 'string') c[k] = i[k].slice(0, max);
  if (i.labels) for (const k of Object.keys(LABELS)) if (typeof i.labels[k] === 'string') c.labels[k] = i.labels[k].trim().slice(0, 60) || LABELS[k];
  if (i.show) for (const k of SHOW) if (typeof i.show[k] === 'boolean') c.show[k] = i.show[k];
  return c;
}

// ---------------------------------------------------------------- per-company storage
async function readSetting(key, fallback) {
  await run('CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT)');
  const r = await get('SELECT value FROM app_settings WHERE key = ?', [key]);
  if (!r) return fallback;
  try { return JSON.parse(r.value); } catch (e) { console.warn(`[Voucher print] The stored setting ${key} could not be read: ${e.message}`); return fallback; }
}
async function writeSetting(key, value) {
  await run('CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT)');
  await run('INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)', [key, JSON.stringify(value)]);
}

// store = { custom: [{id,name,config}], overrides: {builtinId: {name,config}}, default: id }
const readStore = async () => ({ custom: [], overrides: {}, default: 'classic', ...(await readSetting('invoice_templates', {})) });
const saveStore = (s) => writeSetting('invoice_templates', s);

function listFrom(s) {
  const all_ = [
    ...BUILTIN.map((b) => { const o = s.overrides[b.id]; return { id: b.id, name: o ? o.name : b.name, config: o ? cleanConfig(o.config, b.config) : b.config, builtin: true, changed: !!o }; }),
    ...s.custom.map((t) => ({ id: t.id, name: t.name, config: cleanConfig(t.config), builtin: false, changed: false }))
  ];
  const def = all_.some((t) => t.id === s.default) ? s.default : 'classic';
  return { default_id: def, templates: all_.map((t) => ({ ...t, is_default: t.id === def })) };
}
const listTemplates = async () => listFrom(await readStore());

async function templateConfig(id) {
  const l = await listTemplates();
  return (l.templates.find((t) => t.id === id) || l.templates.find((t) => t.id === l.default_id)).config;
}
function checkName(name, s, exceptId) {
  const n = String(name || '').trim().slice(0, 60);
  if (!n) throw bad('Enter a name for the template.');
  if (listFrom(s).templates.some((t) => t.id !== exceptId && t.name.toLowerCase() === n.toLowerCase())) throw bad(`A template named "${n}" already exists.`, 409);
  return n;
}
async function createTemplate({ name, config } = {}) {
  const s = await readStore();
  if (s.custom.length >= 30) throw bad('30 saved templates is the limit. Delete one first.');
  const t = { id: 't' + Date.now().toString(36) + Math.floor(Math.random() * 1000), name: checkName(name, s), config: cleanConfig(config) };
  s.custom.push(t); await saveStore(s);
  return { id: t.id, ...listFrom(s) };
}
async function updateTemplate(id, { name, config } = {}) {
  const s = await readStore();
  const current = listFrom(s).templates.find((t) => t.id === id);
  if (!current) throw bad('Template not found.', 404);
  const next = { name: name === undefined ? current.name : checkName(name, s, id), config: config === undefined ? current.config : cleanConfig(config, current.config) };
  if (current.builtin) s.overrides[id] = next;
  else s.custom = s.custom.map((t) => (t.id === id ? { id, ...next } : t));
  await saveStore(s);
  return { id, ...listFrom(s) };
}
async function deleteTemplate(id) {
  const s = await readStore();
  if (!s.custom.some((t) => t.id === id)) throw bad('Only a template you saved can be deleted (a built-in one can be restored).');
  s.custom = s.custom.filter((t) => t.id !== id);
  if (s.default === id) s.default = 'classic';
  await saveStore(s);
  return listFrom(s);
}
async function setDefault(id) {
  const s = await readStore();
  if (!listFrom(s).templates.some((t) => t.id === id)) throw bad('Template not found.', 404);
  s.default = id; await saveStore(s);
  return listFrom(s);
}
async function restoreTemplate(id) {
  const s = await readStore();
  if (!BUILTIN.some((b) => b.id === id)) throw bad('Only a built-in template can be restored.');
  delete s.overrides[id]; await saveStore(s);
  return listFrom(s);
}

const EXTRA = ['country', 'phone', 'email', 'website'];
const companyExtra = async () => ({ country: 'India', phone: '', email: '', website: '', ...(await readSetting('company_contact', {})) });
async function saveCompanyExtra(body = {}) {
  const cur = await companyExtra();
  for (const k of EXTRA) if (typeof body[k] === 'string') cur[k] = body[k].trim().slice(0, 120);
  await writeSetting('company_contact', cur);
  return cur;
}

const DETAILS = ['bill_name', 'bill_address', 'bill_gstin', 'ship_name', 'ship_address', 'ship_gstin'];
function cleanDetails(body = {}) {
  const out = {};
  for (const k of DETAILS) if (body && typeof body[k] === 'string' && body[k].trim()) out[k] = body[k].trim().slice(0, 500);
  return out;
}
async function voucherDetails(id) {
  const v = await loadVoucher(id);
  const stored = await readSetting(`voucher_print:${v.id}`, {});
  const party = { bill_name: v.party ? v.party.name : '', bill_address: v.party ? v.party.address || '' : '', bill_gstin: v.party ? v.party.gstin || '' : '' };
  return { saved: stored, effective: effectiveDetails(party, stored) };
}
/** Bill To is the party's ledger unless changed for this invoice; Ship To is the same as Bill To unless entered. */
function effectiveDetails(party, o) {
  const bill = { bill_name: o.bill_name || party.bill_name, bill_address: o.bill_address || party.bill_address, bill_gstin: o.bill_gstin || party.bill_gstin };
  return { ...bill, ship_name: o.ship_name || bill.bill_name, ship_address: o.ship_address || bill.bill_address, ship_gstin: o.ship_gstin || bill.bill_gstin };
}
async function saveVoucherDetails(id, body) {
  const v = await loadVoucher(id);
  await writeSetting(`voucher_print:${v.id}`, cleanDetails(body));
  return voucherDetails(v.id);
}

// ---------------------------------------------------------------- the saved voucher
async function loadVoucher(id) {
  if (!/^\d+$/.test(String(id))) throw bad('Voucher not found.', 404);
  const v = await get('SELECT * FROM vouchers WHERE id = ?', [id]);
  if (!v) throw bad('Voucher not found.', 404);
  const party = v.party_ledger_id ? await get('SELECT * FROM ledgers WHERE id = ?', [v.party_ledger_id]) : null;
  const entries = await all(`SELECT e.*, l.name AS ledger_name, l.group_id FROM ledger_entries e JOIN ledgers l ON l.id = e.ledger_id WHERE e.voucher_id = ? ORDER BY e.id`, [v.id]);
  const groups = new Map((await all('SELECT id, name, parent_id FROM account_groups')).map((g) => [Number(g.id), g]));
  for (const e of entries) {
    e.groups = [];
    for (let g = groups.get(Number(e.group_id)); g && e.groups.length < 20; g = groups.get(Number(g.parent_id))) e.groups.push(g.name);
  }
  // the GST details typed on this invoice replace the ledger's on the printed document
  const gst = await require('./voucherGst').load(v.id);
  const billed = gst && party ? { ...party, name: gst.party_name || party.name, gstin: gst.gstin, address: gst.billing_address, state: gst.state, state_code: gst.state_code, shipping_address: gst.shipping_address } : party;
  const inventory = await all(`SELECT i.*, s.name AS item_name, s.hsn_code, COALESCE(i.line_gst_rate, s.gst_rate) AS rate_used, u.symbol AS uom FROM inventory_entries i
    JOIN stock_items s ON s.id = i.stock_item_id LEFT JOIN units_of_measure u ON u.id = s.uom_id WHERE i.voucher_id = ? ORDER BY i.id`, [v.id]);
  const bills = await all('SELECT b.*, l.name AS ledger_name FROM bill_allocations b JOIN ledgers l ON l.id = b.ledger_id WHERE b.voucher_id = ? ORDER BY b.id', [v.id]);
  // a sales invoice made from a quotation keeps the quotation's line descriptions
  const quote = await get('SELECT id FROM quotations WHERE converted_voucher_id = ?', [v.id]).catch(() => null);
  const quoteItems = quote ? await all('SELECT * FROM quotation_items WHERE quotation_id = ? ORDER BY sort_order, id', [quote.id]) : [];
  return { ...v, gst, party: billed, entries, inventory: inventory.map((i) => ({ ...i, gst_rate: i.rate_used })), bills, quoteItems };
}

const isTax = (e) => /\b(CGST|SGST|UTGST|IGST|CESS)\b|GST|\bCess\b/i.test(e.ledger_name) && e.groups.includes('Duties & Taxes');
const isRound = (e) => /round/i.test(e.ledger_name);
const isTrade = (e) => e.groups.includes('Sales Accounts') || e.groups.includes('Purchase Accounts');

/** Invoice view of a Sales / Purchase / Credit Note / Debit Note: item lines, other charges, taxes and total, all from the saved lines. */
function invoiceFigures(v) {
  const sign = ['Sales', 'Debit Note'].includes(v.voucher_type) ? 1 : -1; // +1: the goods / tax lines are credits
  const val = (e) => round2(sign * ((Number(e.credit_amount) || 0) - (Number(e.debit_amount) || 0)));
  let partyLines = v.entries.filter((e) => Number(e.ledger_id) === Number(v.party_ledger_id));
  if (!partyLines.length) partyLines = v.entries.filter((e) => val(e) < 0).sort((a, b) => val(a) - val(b)).slice(0, 1);
  const rest = v.entries.filter((e) => !partyLines.includes(e));
  const taxes = rest.filter(isTax).map((e) => ({ name: e.ledger_name, amount: val(e) }));
  const round = round2(rest.filter(isRound).reduce((s, e) => s + val(e), 0));
  const other = rest.filter((e) => !isTax(e) && !isRound(e));

  let items; let charges;
  // a stock line typed in another unit (500 g of an item kept in Kg) prints as it was typed; 'No Units' prints no unit
  const stock = v.quoteItems.length ? v.quoteItems : v.inventory.map((i) => ({ ...i, uom: i.entry_uom || i.uom, quantity: i.entry_qty != null ? i.entry_qty : i.quantity, rate: i.entry_rate != null ? i.entry_rate : i.rate }));
  if (stock.length) {
    items = stock.map((i) => ({ name: i.item_name, description: i.description || '', hsn: i.hsn_code || '', qty: i.quantity, uom: i.uom && i.uom !== 'N/A' ? i.uom : '', rate: i.rate, discount: Number(i.discount_pct) || 0, gstRate: i.gst_rate, amount: round2(i.amount) }));
    charges = other.filter((e) => !isTrade(e)).map((e) => ({ name: e.ledger_name, amount: val(e) }));
    const posted = round2(other.filter(isTrade).reduce((s, e) => s + val(e), 0));
    const adjust = round2(posted - items.reduce((s, i) => s + i.amount, 0));
    if (other.some(isTrade) && Math.abs(adjust) >= 0.01) charges.unshift({ name: adjust < 0 ? 'Discount' : 'Adjustment', amount: adjust });
  } else {
    const lines = other.filter((e) => val(e) > 0);
    items = lines.map((e) => ({ name: e.ledger_name, description: e.particulars && e.particulars !== e.ledger_name ? e.particulars : '', hsn: '', qty: null, uom: '', rate: null, discount: 0, gstRate: null, amount: val(e) }));
    charges = other.filter((e) => !lines.includes(e)).map((e) => ({ name: e.ledger_name, amount: val(e) }));
  }
  const subtotal = round2(items.reduce((s, i) => s + i.amount, 0));
  const total = partyLines.length ? Math.abs(round2(partyLines.reduce((s, e) => s + val(e), 0))) : round2(v.total_amount);
  const taxable = round2(subtotal + charges.reduce((s, c) => s + c.amount, 0));
  return { items, charges, taxes, round, subtotal, taxable, total };
}

// ---------------------------------------------------------------- the page
function css(c) {
  const pad = { tight: 2, normal: 4, relaxed: 7 }[c.spacing];
  const size = `${c.pageSize === 'Letter' ? 'letter' : c.pageSize === 'Legal' ? 'legal' : c.pageSize} ${c.orientation}`;
  return `@page { size: ${size}; margin: ${c.margin}mm; @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 9px Arial, sans-serif; } }
* { box-sizing: border-box; }
body { font-family: ${FONTS[c.font]}; font-size: ${c.fontSize}px; color: #111; margin: 0; background: #fff; line-height: ${c.spacing === 'tight' ? 1.25 : 1.4}; }
@media screen { body { padding: ${c.margin}mm; } }
.hdr { display: flex; justify-content: space-between; gap: 16px; border-bottom: 2px solid ${c.accent}; padding-bottom: ${pad * 2}px; }
.org { flex: 1; text-align: ${c.headerAlign}; } .org h1 { margin: 0; font-size: 1.55em; color: ${c.accent}; } .org img { max-height: 70px; max-width: 220px; }
.muted { color: #444; white-space: pre-line; }
h2.title { text-align: center; margin: ${pad * 2}px 0; font-size: 1.3em; text-transform: uppercase; letter-spacing: 1px; color: ${c.accent}; }
.cols { display: flex; gap: 12px; margin: ${pad}px 0; } .cols > div { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.box h3 { margin: 0 0 2px; font-size: .85em; text-transform: uppercase; color: ${c.accent}; }
table { width: 100%; border-collapse: collapse; } thead { display: table-header-group; } tr { break-inside: avoid; }
th, td { padding: ${pad}px 6px; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
table.grid th, table.grid td { border: 1px solid #999; } table.grid th { background: #f1f4f7; }
.r { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.kv td { padding: 1px 4px; } .kv td:first-child { color: #444; white-space: nowrap; }
.totals { width: 48%; margin-left: auto; margin-top: ${pad}px; } .totals .grand td { border-top: 2px solid ${c.accent}; border-bottom: 2px solid ${c.accent}; font-weight: bold; font-size: 1.1em; }
.sec { margin-top: ${pad * 2}px; break-inside: avoid; white-space: pre-line; } .sec b { display: block; white-space: normal; }
.signs { display: flex; justify-content: space-between; gap: 20px; margin-top: 30px; break-inside: avoid; }
.signs div { border-top: 1px solid #555; padding-top: 3px; min-width: 130px; text-align: center; }
.foot { break-before: avoid; margin-top: ${pad * 2}px; text-align: center; color: #555; font-size: .85em; white-space: pre-line; }
body.modern .hdr { border-bottom: 0; background: ${c.accent}; color: #fff; padding: 12px; border-radius: 6px; } body.modern .hdr .org h1, body.modern .hdr .muted { color: #fff; }
body.modern .org img { background: #fff; border-radius: 4px; padding: 3px; }
body.modern table.grid th { background: ${c.accent}; color: #fff; } body.modern table.grid th, body.modern table.grid td { border-width: 0 0 1px 0; }
body.compact .hdr { border-bottom-width: 1px; } body.compact h2.title { margin: 3px 0; font-size: 1.1em; }`;
}

function header(c, company, extra) {
  const contact = [extra.phone && `Phone: ${extra.phone}`, extra.email && `Email: ${extra.email}`, extra.website].filter(Boolean).join(' · ');
  const address = require('./addressFormat').addressHtml(company, extra);
  const tax = [company.gstin && `GSTIN: ${company.gstin}`, company.pan && `PAN: ${company.pan}`].filter(Boolean).join(' · ');
  return `<div class="hdr">${c.show.logo && c.logo ? `<div><img src="${esc(c.logo)}" alt="logo"></div>` : ''}<div class="org">
<h1>${esc(company.formal_name || company.name || '')}</h1>
${c.show.companyAddress && address ? `<div class="muted">${address}</div>` : ''}
${c.show.companyContact && contact ? `<div class="muted">${esc(contact)}</div>` : ''}
${c.show.companyGstin && tax ? `<div class="muted">${esc(tax)}</div>` : ''}
${c.headerText ? `<div class="muted">${esc(c.headerText)}</div>` : ''}</div></div>`;
}
const kv = (rows) => `<table class="kv">${rows.filter((r) => r && r[1]).map(([k, val]) => `<tr><td>${esc(k)}</td><td><b>${esc(val)}</b></td></tr>`).join('')}</table>`;
const partyBox = (label, name, address, gstin, extraLine) => `<div class="box"><h3>${esc(label)}</h3><b>${esc(name || '')}</b>${address ? `<div class="muted">${esc(address)}</div>` : ''}${gstin ? `<div>GSTIN: ${esc(gstin)}</div>` : ''}${extraLine ? `<div>${esc(extraLine)}</div>` : ''}</div>`;
const sec = (label, text) => (text ? `<div class="sec"><b>${esc(label)}</b>${esc(text)}</div>` : '');

function itemsTable(c, f) {
  const hasStock = f.items.some((i) => i.qty !== null);
  const cols = [
    ['#', '', (i, n) => n + 1],
    [c.labels.description, '', (i) => `${esc(i.name)}${c.show.description && i.description ? `<div class="muted">${esc(i.description)}</div>` : ''}`],
    c.show.hsn && f.items.some((i) => i.hsn) && [c.labels.hsn, '', (i) => esc(i.hsn)],
    c.show.quantity && hasStock && [c.labels.quantity, 'r', (i) => (i.qty === null ? '' : `${Number(i.qty).toLocaleString('en-IN')} ${esc(i.uom)}`)],
    c.show.rate && hasStock && [c.labels.rate, 'r', (i) => (i.rate === null ? '' : money(i.rate))],
    c.show.discount && f.items.some((i) => i.discount > 0) && [c.labels.discount, 'r', (i) => (i.discount ? i.discount + '%' : '')],
    c.show.taxBreakdown && f.items.some((i) => Number(i.gstRate) > 0) && ['GST %', 'r', (i) => (i.gstRate === null || i.gstRate === undefined ? '' : i.gstRate + '%')],
    [c.labels.amount, 'r', (i) => money(i.amount)]
  ].filter(Boolean);
  return `<table class="grid items"><thead><tr>${cols.map(([h, cls]) => `<th class="${cls}">${esc(h)}</th>`).join('')}</tr></thead>
<tbody>${f.items.map((i, n) => `<tr>${cols.map(([, cls, cell]) => `<td class="${cls}">${cell(i, n)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}
/** Supply to a SEZ unit / developer for authorised operations under LUT / bond: no tax, and the invoice says so */
const SEZ_LUT_TEXT = 'SUPPLY TO SEZ UNIT/DEVELOPER FOR AUTHORISED OPERATIONS UNDER LUT/BOND WITHOUT PAYMENT OF INTEGRATED TAX';
const isSezLut = (v) => !!v.gst && v.gst.reg_type === 'SEZ' && v.gst.treatment === 'none' && v.gst.supply_option !== 'PAY' && !v.gst.reverse_charge && ['Sales', 'Credit Note'].includes(v.voucher_type);
function totalsTable(c, f, zeroRated) {
  const rows = [['Sub Total', f.subtotal], ...f.charges.map((x) => [x.name, x.amount])];
  if (zeroRated && !f.taxes.length) rows.push([c.labels.taxable, f.taxable], ['IGST (0%)', 0], ['Total GST', 0]); // shown on purpose: nothing is charged
  else if (c.show.taxBreakdown) {
    if (f.taxes.length) rows.push([c.labels.taxable, f.taxable], ...f.taxes.map((t) => [t.name, t.amount]));
  } else if (f.taxes.length) rows.push(['Total Tax', round2(f.taxes.reduce((s, t) => s + t.amount, 0))]);
  if (Math.abs(f.round) >= 0.005) rows.push(['Round Off', f.round]);
  return `<table class="totals">${rows.map(([k, val]) => `<tr><td>${esc(k)}</td><td class="r">${k === 'Total GST' ? '₹' : ''}${money(val)}</td></tr>`).join('')}
<tr class="grand"><td>${esc(c.labels.total)}</td><td class="r">₹${money(f.total)}</td></tr></table>`;
}
/** Taxable value per HSN/SAC and rate (the tax amounts printed are the ledger lines of the voucher, never recalculated here). */
function hsnSummary(c, f) {
  const m = new Map();
  for (const i of f.items) if (i.hsn) { const k = `${i.hsn}|${i.gstRate ?? ''}`; m.set(k, round2((m.get(k) || 0) + i.amount)); }
  if (!m.size) return '';
  return `<table class="grid sec" style="width:60%"><thead><tr><th>${esc(c.labels.hsn)}</th><th class="r">GST rate</th><th class="r">${esc(c.labels.taxable)}</th></tr></thead><tbody>${[...m].map(([k, amount]) => {
    const [hsn, rate] = k.split('|'); return `<tr><td>${esc(hsn)}</td><td class="r">${rate === '' ? '' : esc(rate) + '%'}</td><td class="r">${money(amount)}</td></tr>`; }).join('')}</tbody></table>`;
}

function salesBody(c, v, f, company, details) {
  const due = (v.bills.find((b) => b.due_date) || {}).due_date;
  const state = v.party && v.party.state ? v.party : company;
  const place = state.state ? `${state.state}${state.state_code ? ` (${state.state_code})` : ''}` : '';
  const d = effectiveDetails({ bill_name: v.party ? v.party.name : 'Cash', bill_address: v.party ? v.party.address || '' : '', bill_gstin: v.party ? v.party.gstin || '' : '', ...(v.party && v.party.shipping_address ? { ship_name: v.party.name, ship_address: v.party.shipping_address, ship_gstin: v.party.gstin || '' } : {}) }, details);
  return `<h2 class="title">${esc(c.labels.title)}</h2>
<div class="cols">
${c.show.billTo ? partyBox(c.labels.billTo, d.bill_name, d.bill_address, c.show.partyGstin ? d.bill_gstin : '') : ''}
${c.show.shipTo ? partyBox(c.labels.shipTo, d.ship_name, d.ship_address, c.show.partyGstin ? d.ship_gstin : '') : ''}
<div>${kv([[c.labels.invoiceNo, v.voucher_no], [c.labels.invoiceDate, fmtDate(v.date)], c.show.reference && [c.labels.reference, v.reference_no],
    c.show.dueDate && [c.labels.dueDate, due && fmtDate(due)], c.show.placeOfSupply && [c.labels.placeOfSupply, place]])}</div></div>
${itemsTable(c, f)}
${totalsTable(c, f, isSezLut(v))}
${isSezLut(v) ? `<div class="sec"><b>${esc(SEZ_LUT_TEXT)}</b></div>` : ''}
${c.show.amountWords ? sec(c.labels.amountWords, amountInWords(f.total)) : ''}
${c.show.hsnSummary ? hsnSummary(c, f) : ''}
${c.show.paymentTerms ? sec(c.labels.paymentTerms, c.paymentTerms) : ''}
${c.show.bank ? sec(c.labels.bank, c.bankDetails) : ''}
${c.show.narration ? sec(c.labels.narration, v.narration) : ''}
${c.show.declaration ? sec(c.labels.declaration, c.declaration) : ''}
${c.show.terms ? sec(c.labels.terms, c.terms) : ''}
${c.show.signature ? `<div class="signs"><div>Receiver's signature</div><div>For ${esc(company.formal_name || company.name || '')}<br>${esc(c.labels.signature)}</div></div>` : ''}
${c.footerText ? `<div class="foot">${esc(c.footerText)}</div>` : ''}`;
}

const TITLES = { Purchase: 'Purchase Voucher', Receipt: 'Receipt Voucher', Payment: 'Payment Voucher', Contra: 'Contra Voucher', Journal: 'Journal Voucher', 'Credit Note': 'Credit Note', 'Debit Note': 'Debit Note' };
const PARTY_LABEL = { Purchase: 'Supplier', Receipt: 'Received From', Payment: 'Paid To', 'Credit Note': 'Customer', 'Debit Note': 'Supplier' };
const SIGNS = { Receipt: ['Prepared by', 'Payer', 'Authorised Signatory'], Payment: ['Prepared by', 'Receiver', 'Authorised Signatory'] };

function ledgerTable(v) {
  const dr = round2(v.entries.reduce((s, e) => s + (Number(e.debit_amount) || 0), 0));
  const cr = round2(v.entries.reduce((s, e) => s + (Number(e.credit_amount) || 0), 0));
  return `<table class="grid sec"><thead><tr><th>Ledger Account</th><th class="r" style="width:22%">Debit (₹)</th><th class="r" style="width:22%">Credit (₹)</th></tr></thead><tbody>
${v.entries.map((e) => `<tr><td>${esc(e.ledger_name)}</td><td class="r">${Number(e.debit_amount) ? money(e.debit_amount) : ''}</td><td class="r">${Number(e.credit_amount) ? money(e.credit_amount) : ''}</td></tr>`).join('')}
<tr><td><b>Total</b></td><td class="r"><b>${money(dr)}</b></td><td class="r"><b>${money(cr)}</b></td></tr></tbody></table>`;
}

function voucherBody(c, v, company) {
  const trade = ['Purchase', 'Credit Note', 'Debit Note'].includes(v.voucher_type);
  const f = trade ? invoiceFigures(v) : null;
  let party = v.party;
  let partyName = party ? party.name : '';
  if (!party && ['Receipt', 'Payment'].includes(v.voucher_type)) { // the side that is not cash / bank
    partyName = v.entries.filter((e) => Number(v.voucher_type === 'Receipt' ? e.credit_amount : e.debit_amount) > 0).map((e) => e.ledger_name).join(', ');
  }
  const amount = f ? f.total : round2(v.entries.reduce((s, e) => s + (Number(e.debit_amount) || 0), 0));
  const contraSide = (field) => v.entries.filter((e) => Number(e[field]) > 0).map((e) => e.ledger_name).join(', ');
  const rows = [['Voucher No', v.voucher_no], ['Date', fmtDate(v.date)], ['Reference', v.reference_no],
    [v.voucher_type === 'Contra' ? 'Transaction Type' : 'Payment Mode', v.payment_mode],
    ['Instrument Date', v.instrument_date && fmtDate(v.instrument_date)], ['Bank', [v.bank_name, v.bank_branch].filter(Boolean).join(', ')],
    v.voucher_type === 'Contra' && ['Transfer From', contraSide('credit_amount')], v.voucher_type === 'Contra' && ['Transfer To', contraSide('debit_amount')]];
  return `<h2 class="title">${esc(TITLES[v.voucher_type] || `${v.voucher_type} Voucher`)}</h2>
<div class="cols">${PARTY_LABEL[v.voucher_type] && partyName ? partyBox(PARTY_LABEL[v.voucher_type], partyName, party && party.address, party && party.gstin) : ''}<div>${kv(rows)}</div></div>
${f && f.items.length ? itemsTable(c, f) + totalsTable({ ...c, labels: { ...c.labels, total: 'Total' } }, f, isSezLut(v)) + (isSezLut(v) ? `<div class="sec"><b>${esc(SEZ_LUT_TEXT)}</b></div>` : '') + (c.show.hsnSummary ? hsnSummary(c, f) : '') : ''}
${ledgerTable(v)}
${v.bills.length ? `<div class="sec"><b>Bill references</b>${v.bills.map((b) => esc(`${b.bill_type}: ${b.bill_ref} — ₹${money(b.amount)} (${b.ledger_name})`)).join('\n')}</div>` : ''}
${sec('Amount in words', amountInWords(amount))}
${c.show.narration ? sec('Narration', v.narration) : ''}
<div class="signs">${(SIGNS[v.voucher_type] || ['Prepared by', 'Checked by', 'Authorised Signatory']).map((s) => `<div>${esc(s)}</div>`).join('')}</div>`;
}

/**
 * The printable document. options: template (id), config (unsaved changes to preview), details (unsaved Bill To / Ship To),
 * pageSize, orientation, narration ('0' hides it).
 */
async function renderVoucher(id, options = {}) {
  const v = await loadVoucher(id);
  const company = (await get('SELECT * FROM company_info ORDER BY id LIMIT 1')) || {};
  const extra = await companyExtra();
  let c = await templateConfig(options.template);
  if (options.config) c = cleanConfig(options.config, c);
  c = cleanConfig({ pageSize: options.pageSize, orientation: options.orientation }, c);
  if (options.narration === '0' || options.narration === false) c.show = { ...c.show, narration: false };
  const details = options.details ? cleanDetails(options.details) : await readSetting(`voucher_print:${v.id}`, {});
  const sales = v.voucher_type === 'Sales';
  const body = sales ? salesBody(c, v, invoiceFigures(v), company, details) : voucherBody(c, v, company);
  const title = `${sales ? c.labels.title : TITLES[v.voucher_type] || v.voucher_type} ${v.voucher_no}`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><meta name="rre-doc" content="${({ Sales: 'sales', Purchase: 'purchase', Payment: 'payment', Receipt: 'receipt', Contra: 'contra', Journal: 'journal', 'Credit Note': 'credit_note', 'Debit Note': 'debit_note' })[v.voucher_type] || 'other'}"><style>${css(c)}</style></head><body class="${c.layout}">${header(c, company, extra)}${body}</body></html>`;
  return { html, filename: `${v.voucher_type}_${v.voucher_no}`, voucher_type: v.voucher_type, landscape: c.orientation === 'landscape' };
}

module.exports = { renderVoucher, invoiceFigures, listTemplates, createTemplate, updateTemplate, deleteTemplate, setDefault, restoreTemplate,
  companyExtra, saveCompanyExtra, voucherDetails, saveVoucherDetails };
