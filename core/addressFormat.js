'use strict';
/**
 * One way to lay out a company's address on every printed document (invoice, bill, quotation, P&L, VAT invoice):
 * each line of the address on its own line, a long one-line address broken at its commas, then "State - PIN", then the country.
 * Parts already inside the address are not repeated. Text is escaped for HTML.
 */
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tidy = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').replace(/\s*,\s*/g, ', ').replace(/^[,\s]+|[,\s]+$/g, '');
const WIDTH = 42;

/** Breaks a long single line at its commas so that no line is much wider than WIDTH characters. */
function wrapAtCommas(line) {
  if (line.length <= WIDTH || !line.includes(',')) return [line];
  const out = []; let cur = '';
  for (const part of line.split(', ')) {
    if (cur && (cur + ', ' + part).length > WIDTH) { out.push(cur + ','); cur = part; } else cur = cur ? cur + ', ' + part : part;
  }
  if (cur) out.push(cur);
  return out;
}

function addressLines(company = {}, extra = {}) {
  const raw = String(company.address == null ? '' : company.address).replace(/\r/g, '');
  const given = raw.split('\n').map(tidy).filter(Boolean);
  const lines = given.length === 1 ? wrapAtCommas(given[0]) : given;
  const flat = raw.toLowerCase();
  const state = tidy(company.state), pin = tidy(company.pin_code);
  const city = tidy(company.city);
  const place = [city && !flat.includes(city.toLowerCase()) ? city : '', state && !flat.includes(state.toLowerCase()) ? state : ''].filter(Boolean).join(', ');
  const pinPart = pin && !flat.includes(pin.toLowerCase()) ? pin : '';
  if (place || pinPart) lines.push([place, pinPart].filter(Boolean).join(' - '));
  const country = tidy(extra.country);
  if (country && !flat.includes(country.toLowerCase())) lines.push(country);
  return lines;
}
const addressHtml = (company, extra) => addressLines(company, extra).map(esc).join('<br>');
const addressText = (company, extra) => addressLines(company, extra).join(', ').replace(/,,/g, ',');

module.exports = { addressLines, addressHtml, addressText };
