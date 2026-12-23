/** The printable UAE tax invoice / tax credit note. Every value is escaped. */
const { get } = require('../db');
const { LABELS } = require('./uaeVat');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (s) => { const [i, d = ''] = String(s).split('.'); return i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + d.padEnd(2, '0'); };

async function html(inv) {
  const co = await get('SELECT name, address FROM company_info ORDER BY id LIMIT 1');
  const sales = inv.voucher_type === 'Sales' || inv.voucher_type === 'Credit Note';
  const title = { Sales: inv.company_trn ? 'TAX INVOICE' : 'INVOICE', 'Credit Note': 'TAX CREDIT NOTE', Purchase: 'PURCHASE VOUCHER', 'Debit Note': 'DEBIT NOTE' }[inv.voucher_type];
  const reverse = inv.lines.some((l) => l.category === 'reverse_charge');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)} ${esc(inv.voucher_no)}</title><style>
body{font:12px/1.45 "Segoe UI",Arial,sans-serif;color:#111;margin:24px}h1{font-size:20px;margin:0 0 12px;text-align:center}
table{width:100%;border-collapse:collapse;margin-top:12px}th,td{border:1px solid #999;padding:5px 7px;vertical-align:top}th{background:#eee;text-align:left}.n{text-align:right;white-space:nowrap}
.two{display:flex;justify-content:space-between;gap:24px}.two>div{flex:1}.tot{width:46%;margin-left:auto}@page{margin:12mm}</style></head><body>
<h1>${esc(title)}</h1>
<div class="two"><div><strong>${esc(co.name)}</strong><br>${require('../addressFormat').addressHtml(co)}<br>${inv.company_trn ? 'TRN: ' + esc(inv.company_trn) : ''}<br>United Arab Emirates</div>
<div><strong>${sales ? 'Customer' : 'Supplier'}: ${esc(inv.party_name)}</strong><br>${esc(inv.party_address || '')}<br>${inv.party_trn ? 'TRN: ' + esc(inv.party_trn) : ''}</div>
<div class="n">No: <strong>${esc(inv.voucher_no)}</strong><br>Date: ${esc(inv.date)}<br>${inv.reference_no ? 'Reference: ' + esc(inv.reference_no) + '<br>' : ''}${inv.emirate ? 'Place of supply: ' + esc(inv.emirate) : ''}</div></div>
<table><thead><tr><th>#</th><th>Description</th><th class="n">Qty</th><th class="n">Unit price (AED)${inv.inclusive ? '<br>incl. VAT' : ''}</th><th>VAT category</th><th class="n">Net (AED)</th><th class="n">VAT %</th><th class="n">VAT (AED)</th><th class="n">Total (AED)</th></tr></thead><tbody>
${inv.lines.map((l) => `<tr><td>${l.line_no}</td><td>${esc(l.description)}${Number(l.discount_pct) ? ` (less ${esc(l.discount_pct)}%)` : ''}</td><td class="n">${esc(l.quantity)}</td><td class="n">${money(l.price)}</td><td>${LABELS[l.category]}</td><td class="n">${money(l.net)}</td><td class="n">${l.category === 'standard' ? esc(Number(l.rate)) : '0'}</td><td class="n">${money(l.vat)}</td><td class="n">${money((Number(l.net) + Number(l.vat)).toFixed(2))}</td></tr>`).join('')}
</tbody></table>
<table class="tot"><tr><th>Total excluding VAT</th><td class="n">AED ${money(inv.net)}</td></tr><tr><th>VAT</th><td class="n">AED ${money(inv.vat)}</td></tr><tr><th>Total payable</th><td class="n"><strong>AED ${money(inv.total)}</strong></td></tr></table>
${reverse ? '<p><strong>Reverse charge:</strong> the recipient accounts for the VAT on the reverse charge lines.</p>' : ''}${inv.narration ? `<p>${esc(inv.narration)}</p>` : ''}
</body></html>`;
}
module.exports = { html };
