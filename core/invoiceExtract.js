/**
 * RRE Tally — invoice field extraction from text (pasted, or produced by OCR).
 *
 * Finds supplier GSTIN, invoice number and date, taxable value, CGST/SGST/IGST and total, matches the supplier to an
 * existing ledger, and builds a DRAFT purchase voucher. It never posts: the draft is shown for review, and is saved only
 * through the normal voucher screen. Every field carries a confidence, and OCR-style mistakes in a GSTIN are repaired
 * only when the repaired number passes the GSTIN check digit.
 */
const { all, get } = require('./db');
const { parseAmount, parseDate } = require('./csv');
const gst = require('./gstTools');
const { duplicateCheck } = require('./automationTools');

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// ---------------------------------------------------------------- GSTIN repair
const TO_DIGIT = { O: '0', Q: '0', D: '0', I: '1', L: '1', '|': '1', S: '5', B: '8', Z: '2', G: '6' };
const TO_LETTER = { 0: 'O', 1: 'I', 5: 'S', 8: 'B', 2: 'Z', 6: 'G' };
const KIND = ['d', 'd', 'l', 'l', 'l', 'l', 'l', 'd', 'd', 'd', 'd', 'l', 'a', 'Z', 'a']; // position types of a GSTIN

function repairGstin(chars) {
  let out = '', changed = false;
  for (let i = 0; i < 15; i++) {
    let c = chars[i];
    const k = KIND[i];
    if (k === 'd' && /[A-Z|]/.test(c) && TO_DIGIT[c]) { c = TO_DIGIT[c]; changed = true; }
    else if (k === 'l' && /\d/.test(c) && TO_LETTER[c]) { c = TO_LETTER[c]; changed = true; }
    else if (k === 'Z' && c !== 'Z' && (c === '2' || c === '7')) { c = 'Z'; changed = true; }
    out += c;
  }
  return { value: out, changed };
}

/** Finds GSTINs in a block of text, tolerating spaces and look-alike characters inside the number. */
function findGstins(lines) {
  const found = [];
  lines.forEach((line, li) => {
    const compact = line.toUpperCase().replace(/[^A-Z0-9|]/g, '');
    for (let s = 0; s + 15 <= compact.length; s++) {
      const win = compact.slice(s, s + 15);
      const direct = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(win);
      const fixed = repairGstin(win);
      const cand = direct ? win : fixed.value;
      if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(cand)) continue;
      const v = gst.validateGstin(cand);
      if (!v.valid && direct === false) { // a repaired candidate must pass the check digit, or it is only a weak guess
        if (!/GST/.test(line.toUpperCase())) continue;
      }
      if (!gst.STATE_NAMES[cand.slice(0, 2)]) continue;
      if (found.some((f) => f.line === li && f.value === cand)) continue;
      // "repaired" also covers a number that only matched after stray spaces/punctuation were removed
      found.push({ value: cand, line: li, valid: v.valid, repaired: (!direct && fixed.changed) || !line.toUpperCase().includes(cand), raw: win });
      s += 14; // skip past this match
    }
  });
  return found;
}

// ---------------------------------------------------------------- dates in any common Indian layout
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const ymd = (y, mo, d) => {
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (!y || dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};
const yy = (s) => (s.length === 2 ? 2000 + Number(s) : Number(s));
/** "05-11-2026", "5/11/26", "2026-11-05", "5th November 2026", "05-Nov-2026", "November 5, 2026", "Nov 5 2026" -> 2026-11-05 (day first, as in India) */
function looseDate(v) {
  if (!v) return null;
  const t = String(v).trim().replace(/(\d)\s*(st|nd|rd|th)\b/gi, '$1').replace(/\s+/g, ' ');
  let m;
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(t))) return ymd(+m[1], +m[2], +m[3]);
  if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})$/.exec(t))) return ymd(yy(m[3]), +m[2], +m[1]);
  if ((m = /^(\d{1,2})[-/. ]*([A-Za-z]{3,9})\.?[-/., ]*(\d{4}|\d{2})$/.exec(t))) { const mo = MON[m[2].slice(0, 3).toLowerCase()]; return mo ? ymd(yy(m[3]), mo, +m[1]) : null; }
  if ((m = /^([A-Za-z]{3,9})\.?[ -](\d{1,2}),?[ -](\d{4})$/.exec(t))) { const mo = MON[m[1].slice(0, 3).toLowerCase()]; return mo ? ymd(+m[3], mo, +m[2]) : null; }
  return null;
}
const MONTH_WORD = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?';
const DATE_IN_TEXT = new RegExp(`(\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2}|\\d{1,2}[-/.]\\d{1,2}[-/.](?:\\d{4}|\\d{2})(?!\\d)|\\d{1,2}(?:st|nd|rd|th)?[-/. ]*${MONTH_WORD}[-/., ]*\\d{2,4}|${MONTH_WORD}[ -]\\d{1,2}(?:st|nd|rd|th)?,?[ -]\\d{4})`, 'gi');
/** the first real date written in a line of text */
function dateIn(line) {
  for (const m of String(line).matchAll(DATE_IN_TEXT)) { const d = looseDate(m[1]); if (d) return d; }
  return null;
}

// ---------------------------------------------------------------- party names
// a line that is a label or an amount is never a party's name ("Taxable Value 1000.00", "Invoice Date: ...")
const LABEL_WORDS = /\b(taxable|total|sub\s*total|cgst|sgst|igst|utgst|cess|invoice\s*(no|number|date|#)|bill\s*(no|date)|date|dated|gstin|gst\s*no|amount|qty|quantity|rate|hsn|sac|discount|freight|round\s*off|state\s*code|phone|mobile|e-?mail|pan|place\s*of\s*supply|e-?way|irn|ack|page|particulars|description|item)\b/i;
const companyKey = (s) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/\bm\/s\.?|\bmessrs\.?/g, ' ').replace(/[^a-z0-9]+/g, ' ')
  .split(' ').filter((w) => w && !['pvt', 'private', 'ltd', 'limited', 'llp', 'co', 'company', 'the', 'and', 'inc', 'corp', 'corporation'].includes(w)).join(' ');

// ---------------------------------------------------------------- number helpers
const amountsOn = (line) => (line.match(/[0-9][0-9,]*(?:\.\d{1,2})?/g) || []).map((s) => ({ s, n: parseAmount(s) })).filter((x) => Number.isFinite(x.n));
function lastAmount(line, { skipPercent = true } = {}) {
  const clean = skipPercent ? line.replace(/@?\s*\d+(?:\.\d+)?\s*%/g, ' ') : line;
  const a = amountsOn(clean);
  const dec = a.filter((x) => /\.\d{2}$/.test(x.s));
  return (dec.length ? dec : a).slice(-1)[0] || null;
}

function labelledAmount(lines, labelRe, { last = false } = {}) {
  const hits = [];
  lines.forEach((l, i) => { if (labelRe.test(l)) { const a = lastAmount(l); if (a && a.n > 0) hits.push({ n: r2(a.n), line: i, text: l.trim() }); } });
  return hits.length ? (last ? hits[hits.length - 1] : hits[0]) : null;
}

async function extractInvoice(rawText, { ocrConfidence = null } = {}) {
  const text = String(rawText || '').replace(/ /g, ' ');
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const warnings = [];
  const fields = {};
  const company = (await get('SELECT name, gstin FROM company_info LIMIT 1')) || {};
  const ownGstin = String(company.gstin || '').toUpperCase().replace(/\s/g, '');

  // --- GSTINs: supplier vs buyer
  const gstins = findGstins(lines);
  const buyerCtx = /bill\s*to|buyer|ship\s*to|consignee|recipient|customer|sold\s*to|invoice\s*to/i;
  let supplierG = gstins.find((g) => g.value !== ownGstin && !buyerCtx.test(lines[g.line] || '') && !buyerCtx.test(lines[g.line - 1] || ''));
  if (!supplierG) supplierG = gstins.find((g) => g.value !== ownGstin);
  const buyerG = gstins.find((g) => g !== supplierG && (g.value === ownGstin || buyerCtx.test(lines[g.line] || '')));
  if (supplierG) {
    fields.supplier_gstin = { value: supplierG.value, confidence: supplierG.valid ? (supplierG.repaired ? 'medium' : 'high') : 'low',
      note: supplierG.repaired ? `Read as "${supplierG.raw}" and corrected; the check digit confirms it.` : supplierG.valid ? null : 'Format looks right but the check digit fails; verify against the invoice.' };
    if (!supplierG.valid) warnings.push('The supplier GSTIN did not pass the check digit. Verify it against the paper invoice.');
  } else warnings.push('No GSTIN found for the supplier.');
  if (buyerG) fields.buyer_gstin = { value: buyerG.value, confidence: buyerG.valid ? 'medium' : 'low' };
  if (buyerG && ownGstin && buyerG.value !== ownGstin) warnings.push(`The invoice is addressed to GSTIN ${buyerG.value}, which is not your company GSTIN (${ownGstin}). Input tax credit may not be available.`);

  // --- invoice number
  // the number of a credit / debit note, and the invoice it is against, are not "the invoice number"
  const noteNo = (() => { for (const l of lines) { const m = /\b(?:credit|debit)\s*note\s*(?:no\.?|number|num|#)\s*[:\-]?\s*([A-Z0-9][A-Z0-9\/\-.]{1,28})/i.exec(l); if (m) return m[1].replace(/[.,;]+$/, ''); } return null; })();
  const against = (() => { for (const l of lines) { const m = /\b(?:against|original|ref(?:erence)?\.?\s*(?:to)?)\s*(?:tax\s+)?(?:invoice|inv|bill)\s*(?:no\.?|number|num|#)?\s*[:\-]?\s*([A-Z0-9][A-Z0-9\/\-.]{1,28})/i.exec(l); if (m && !/^(date|dt|dated)$/i.test(m[1])) return m[1].replace(/[.,;]+$/, ''); } return null; })();
  if (noteNo) fields.note_no = { value: noteNo, confidence: 'high' };
  if (against) fields.against_invoice = { value: against, confidence: 'medium' };
  const orderNo = (() => { for (const l of lines) { const m = /\b(?:purchase\s*order|sales\s*order|order|p\.?\s?o\.?|s\.?\s?o\.?)\s*(?:no\.?|number|num|#)\s*[:\-]?\s*([A-Z0-9][A-Z0-9\/\-.]{1,28})/i.exec(l); if (m && !/^(date|dt|dated)$/i.test(m[1])) return m[1].replace(/[.,;]+$/, ''); } return null; })();
  if (orderNo) fields.order_no = { value: orderNo, confidence: 'high' };
  let invNo = null;
  for (const l of lines) {
    if (/\b(against|original)\s+(tax\s+)?(invoice|inv|bill)\b/i.test(l)) continue;
    const m = /(?:tax\s+)?(?:invoice|inv|bill)\s*(?:no\.?|number|num|#)\s*[:\-]?\s*([A-Z0-9][A-Z0-9\/\-.]{2,28})/i.exec(l);
    if (m && !/^(date|dt|dated)$/i.test(m[1])) { invNo = m[1].replace(/[.,;]+$/, ''); break; }
  }
  if (invNo) fields.invoice_no = { value: invNo, confidence: 'high' }; else if (!noteNo) warnings.push('Invoice number not found.');

  // --- date (prefer one labelled as the invoice / document date; never a due, delivery or supply date)
  let date = null, dateConf = 'low';
  for (const l of lines) { if (/\b(date|dated|dt)\b/i.test(l) && !/due|delivery|supply|expiry|valid|order\s*date|po\s*date|dispatch/i.test(l)) { const d = dateIn(l); if (d) { date = d; dateConf = 'high'; break; } } }
  if (!date) for (const l of lines) { if (/due|delivery|expiry|valid/i.test(l)) continue; const d = dateIn(l); if (d) { date = d; dateConf = 'medium'; break; } }
  if (date) fields.date = { value: date, confidence: dateConf }; else warnings.push('Invoice date not found.');

  // --- amounts
  const total = labelledAmount(lines, /(grand\s*total|total\s*amount|net\s*payable|amount\s*payable|invoice\s*(total|value)|total\s*invoice\s*value|balance\s*due|amount\s*due|note\s*(total|value))/i, { last: true })
    || labelledAmount(lines, /^\s*total\b/i, { last: true });
  // "Taxable value" beats "Sub total": a sub total is often before the discount / freight that the taxable value already includes.
  // An invoice with several GST rates prints one taxable line per rate: their sum (or the line that says it is the total).
  const taxableOf = (re) => {
    const hits = []; lines.forEach((l, i) => { if (re.test(l)) { const a = lastAmount(l); if (a && a.n > 0) hits.push({ n: r2(a.n), line: i, text: l }); } });
    if (hits.length <= 1) return hits[0] || null;
    const tot = hits.find((h) => /\btotal\b/i.test(h.text)); if (tot) return tot;
    return hits.every((h) => /\d\s*%/.test(h.text)) ? { n: r2(hits.reduce((t, h) => t + h.n, 0)), line: hits[0].line, text: 'sum of the taxable values per rate' } : hits[0];
  };
  const taxable = taxableOf(/(taxable\s*(value|amount)|assessable\s*value)/i) || taxableOf(/(total\s*before\s*tax|amount\s*before\s*tax)/i) || taxableOf(/(sub\s*-?\s*total|net\s*amount)/i);
  const tax = { cgst: 0, sgst: 0, igst: 0 }; const rates = {};
  // GST per rate: an invoice with 5% and 18% items has a CGST / SGST line for each rate
  let taxLines = [];
  lines.forEach((l) => {
    const m = /\b(cgst|sgst|utgst|igst)\b/i.exec(l);
    if (!m) return;
    const a = lastAmount(l); if (!a || a.n < 1) return;
    const k = m[1].toLowerCase() === 'utgst' ? 'sgst' : m[1].toLowerCase();
    const rm = /@?\s*(\d+(?:\.\d+)?)\s*%/.exec(l);
    taxLines.push({ kind: k, rate: rm ? Number(rm[1]) : null, amount: r2(a.n), total: /\btotal\b/i.test(l) });
  });
  // a GST summary TABLE: a header naming CGST / SGST / IGST columns, then a row per rate ("2,500.00  150.00 (6%)  150.00 (6%)  300.00")
  const hdrAt = lines.findIndex((l) => /\b(cgst|igst)\b/i.test(l) && /taxable/i.test(l) && !/\d[\d,]*\.\d{2}/.test(l));
  if (hdrAt >= 0) {
    const cols = lines[hdrAt].split(/\s{2,}/).map((h) => (/\bcgst\b/i.test(h) ? 'cgst' : /\b(sgst|utgst)\b/i.test(h) ? 'sgst' : /\bigst\b/i.test(h) ? 'igst' : /taxable/i.test(h) ? 'taxable' : 'other'));
    const tableLines = [];
    for (let i = hdrAt + 1; i < lines.length && i <= hdrAt + 12; i++) {
      const cells = lines[i].split(/\s{2,}/);
      if (cells.length !== cols.length || /[a-z]{4}/i.test(lines[i].replace(/\b(cgst|sgst|igst|utgst)\b/ig, ''))) break;
      cells.forEach((c, j) => {
        const k = cols[j]; if (!['cgst', 'sgst', 'igst'].includes(k)) return;
        const rm = /(\d+(?:\.\d+)?)\s*%/.exec(c); const a = amountsOn(c.replace(/\(?\s*\d+(?:\.\d+)?\s*%\s*\)?/g, ' ')).slice(-1)[0];
        if (a && a.n >= 1) tableLines.push({ kind: k, rate: rm ? Number(rm[1]) : null, amount: r2(a.n), total: false, table: true });
      });
    }
    if (tableLines.length) {
      // the per-kind lines ("CGST 582.00") are those rows added up: not tax again
      taxLines = taxLines.filter((t) => !tableLines.some((x) => x.kind === t.kind));
      taxLines = taxLines.concat(tableLines);
    }
  }
  // a "Total CGST" line after the per-rate lines is the same tax again
  taxLines = taxLines.filter((t) => !t.total || !taxLines.some((o) => o.kind === t.kind && !o.total));
  for (const t of taxLines) tax[t.kind] = r2(tax[t.kind] + t.amount);
  const byRate = [];
  for (const t of taxLines) { const e = byRate.find((x) => x.kind === t.kind && x.rate === t.rate); if (e) e.amount = r2(e.amount + t.amount); else byRate.push({ kind: t.kind, rate: t.rate, amount: t.amount }); }
  for (const k of ['cgst', 'sgst', 'igst']) { const rs = [...new Set(byRate.filter((x) => x.kind === k && x.rate != null).map((x) => x.rate))]; if (rs.length === 1) rates[k] = rs[0]; }
  const taxTotal = r2(tax.cgst + tax.sgst + tax.igst);
  // charges printed on the invoice
  const discount = labelledAmount(lines, /\b(less\s*:?\s*)?(trade\s*|cash\s*)?discount\b/i);
  const freight = labelledAmount(lines, /\b(freight|transport(ation)?\s*charges?|carriage|cartage|packing\s*(and|&)\s*forwarding|p\s*&\s*f|delivery\s*charges?|loading\s*charges?)\b/i);
  if (discount) fields.discount = { value: discount.n, confidence: 'medium' };
  if (freight) fields.freight = { value: freight.n, confidence: 'medium' };
  if (total) fields.total = { value: total.n, confidence: 'high' }; else warnings.push('Grand total not found.');
  let taxableVal = taxable ? taxable.n : null, taxableConf = 'high';
  if (taxableVal === null && total && taxTotal > 0) { taxableVal = r2(total.n - taxTotal); taxableConf = 'medium'; warnings.push('Taxable value was not printed; it was worked out as total − tax.'); }
  if (taxableVal !== null) fields.taxable_value = { value: taxableVal, confidence: taxableConf };
  if (taxTotal > 0) fields.tax = { cgst: r2(tax.cgst), sgst: r2(tax.sgst), igst: r2(tax.igst), total: taxTotal, rates, by_rate: byRate, confidence: 'high' };
  let consistent = null;
  if (total && taxableVal !== null) {
    consistent = Math.abs(taxableVal + taxTotal - total.n) <= 1.01;
    if (!consistent) warnings.push(`Taxable ${taxableVal} + tax ${taxTotal} = ${r2(taxableVal + taxTotal)}, but the total reads ${total.n}. One of these was misread; check the invoice.`);
  }
  if (tax.cgst && tax.sgst && Math.abs(tax.cgst - tax.sgst) > 0.011) warnings.push('CGST and SGST differ; one of them may be misread.');
  if (tax.igst && (tax.cgst || tax.sgst)) warnings.push('Both IGST and CGST/SGST were found on one invoice; check which applies.');
  if (taxableVal && taxTotal && rates.cgst && Math.abs(taxableVal * (rates.cgst / 100) - tax.cgst) > 1.01) warnings.push(`CGST @${rates.cgst}% of ${taxableVal} should be ${r2(taxableVal * rates.cgst / 100)}, not ${tax.cgst}.`);

  // --- HSN codes
  const hsn = new Set();
  lines.forEach((l) => { if (/hsn|sac/i.test(l)) (l.match(/\b\d{4,8}\b/g) || []).forEach((c) => hsn.add(c)); });
  if (hsn.size) fields.hsn = [...hsn].map((c) => ({ code: c, valid: gst.validateHsn(c).valid }));

  // --- supplier ledger
  let supplier = null;
  if (supplierG) {
    const l = await get(`SELECT l.id, l.name FROM ledgers l WHERE upper(replace(l.gstin, ' ', '')) = ? LIMIT 1`, [supplierG.value]);
    if (l) supplier = { ledger_id: l.id, name: l.name, method: 'gstin', confidence: 'high' };
  }
  // the supplier's name is the first line of text; a document title printed on the same line ("Kovai Motor Spares    TAX INVOICE") is not part of it
  const TITLE = /\b(tax\s+invoice|retail\s+invoice|bill\s+of\s+supply|(original|duplicate|triplicate)\s+for\s+(recipient|transporter|supplier|buyer))\b/gi;
  const EDGE_WORD = /^\s*(invoice|original|duplicate|triplicate)\b|\b(invoice|original|duplicate|triplicate)\s*$/gi; // only at the start / end: "Sri Original Traders" stays whole
  const NOTE_TITLE = /\b(credit\s*note|debit\s*note|purchase\s*order|sales\s*order|payment\s*voucher|receipt\s*voucher|cash\s*receipt|money\s*receipt|payment\s*receipt)\b/gi;
  const nameOf = (l) => String(l).split(/\s{3,}/).map((s) => s.replace(TITLE, ' ').replace(NOTE_TITLE, ' ').replace(/\s+/g, ' ').replace(/^[\s:|-]+|[\s:|-]+$/g, '').replace(EDGE_WORD, '').replace(/^[\s:|-]+|[\s:|-]+$/g, ''))
    .find((s) => /[A-Za-z]{3}/.test(s) && !/^gstin\b/i.test(s) && !LABEL_WORDS.test(s) && !/\d[\d,]*\.\d{2}\b/.test(s)) || null;
  const firstLine = nameOf(lines.find((l) => !/^(tax\s+)?invoice|^gstin|^original|^duplicate|^page/i.test(l) && nameOf(l)) || '');

  // --- who sold and who bought: the "Bill to / Buyer / Customer" block is the buyer; the letterhead (or "Sold by / Supplier") is the seller
  const BUYER_LABEL = /^\s*(details\s+of\s+(the\s+)?(buyer|receiver|recipient)|bill(ed)?\s*to|buyer|customer(\s*name)?|sold\s*to|invoice\s*to|issued\s*to|party(\s*name)?|to\s*[:,]|m\/s\.?)\s*(\([^)]*\))?\s*[:\-]?\s*(.*)$/i;
  const SHIP_LABEL = /^\s*(ship(ped)?\s*to|consignee|deliver(y|ed)\s*(to|address))\b\s*[:\-]?\s*(.*)$/i;
  const SELLER_LABEL = /^\s*(sold\s*by|supplier(\s*name)?|seller|vendor(\s*name)?|from|details\s+of\s+(the\s+)?supplier)\s*[:\-]\s*(.*)$/i;
  const blockName = (i, rest) => nameOf(String(rest || '').replace(/\bgst(in)?\b.*$/i, '')) || (lines[i + 1] && !BUYER_LABEL.test(lines[i + 1]) && !SHIP_LABEL.test(lines[i + 1]) ? nameOf(lines[i + 1].replace(/\bgst(in)?\b.*$/i, '')) : null);
  const buyerAt = lines.findIndex((l) => BUYER_LABEL.test(l)), shipAt = lines.findIndex((l) => SHIP_LABEL.test(l)), sellerAt = lines.findIndex((l) => SELLER_LABEL.test(l));
  const buyerLine = buyerAt >= 0 ? buyerAt : shipAt;
  const buyerBlock = new Set(); if (buyerLine >= 0) for (let i = buyerLine; i < Math.min(lines.length, buyerLine + 4); i++) { if (i > buyerLine && (SELLER_LABEL.test(lines[i]) || /taxable|total|^item|description|particulars/i.test(lines[i]))) break; buyerBlock.add(i); }
  const buyerName = buyerAt >= 0 ? blockName(buyerAt, BUYER_LABEL.exec(lines[buyerAt]).pop()) : shipAt >= 0 ? blockName(shipAt, SHIP_LABEL.exec(lines[shipAt]).pop()) : null;
  const buyerGstin = (gstins.find((g) => buyerBlock.has(g.line) || buyerCtx.test(lines[g.line] || '')) || {}).value || null;
  const sellerGstin = (gstins.find((g) => !buyerBlock.has(g.line) && !buyerCtx.test(lines[g.line] || '') && g.value !== buyerGstin) || {}).value || null;
  const sellerName = sellerAt >= 0 ? (nameOf(SELLER_LABEL.exec(lines[sellerAt]).pop()) || firstLine) : (buyerLine === 0 ? null : firstLine);
  const ownKey = companyKey(company.name);
  const weAre = ownGstin && sellerGstin === ownGstin ? 'seller' : ownGstin && buyerGstin === ownGstin ? 'buyer'
    : ownKey && companyKey(sellerName) === ownKey ? 'seller' : ownKey && companyKey(buyerName) === ownKey ? 'buyer' : null;
  const parties = { seller: { name: sellerName || null, gstin: sellerGstin }, buyer: { name: buyerName || null, gstin: buyerGstin }, we_are: weAre };
  const segsOf = (l) => String(l).split(/\s{2,}/).map((x) => x.trim()).filter(Boolean);
  const SELLER_SEG = /^\s*(sold\s*by|supplier|seller|vendor|from|billed\s*by|details\s+of\s+(the\s+)?supplier)\s*[:\-]\s*(.*)$/i;
  const BUYER_SEG = /^\s*(bill(ed)?\s*to|buyer|customer|sold\s*to|invoice\s*to|ship\s*to|consignee|details\s+of\s+(the\s+)?(buyer|receiver|recipient))\s*[:\-]\s*(.*)$/i;
  const twoCol = lines.findIndex((l) => { const s2 = segsOf(l); return s2.length === 2 && SELLER_SEG.test(s2[0]) && BUYER_SEG.test(s2[1]); });
  if (twoCol >= 0) {
    const [l0, l1] = segsOf(lines[twoCol]);
    const sN = nameOf(SELLER_SEG.exec(l0).pop()), bN = nameOf(BUYER_SEG.exec(l1).pop());
    let sG = null, bG = null;
    for (let i = twoCol + 1; i < Math.min(lines.length, twoCol + 8); i++) {
      const s2 = segsOf(lines[i]); if (s2.length !== 2) continue;
      const g0 = findGstins([s2[0]])[0], g1 = findGstins([s2[1]])[0];
      if (g0 && !sG) sG = g0.value; if (g1 && !bG) bG = g1.value;
    }
    parties.seller = { name: sN || parties.seller.name, gstin: sG || parties.seller.gstin };
    parties.buyer = { name: bN || parties.buyer.name, gstin: bG || parties.buyer.gstin };
    parties.we_are = ownGstin && parties.seller.gstin === ownGstin ? 'seller' : ownGstin && parties.buyer.gstin === ownGstin ? 'buyer'
      : ownKey && companyKey(parties.seller.name) === ownKey ? 'seller' : ownKey && companyKey(parties.buyer.name) === ownKey ? 'buyer' : null;
    if (sG && (!fields.supplier_gstin || fields.supplier_gstin.value !== sG)) fields.supplier_gstin = { value: sG, confidence: 'high' };
    if (bG) fields.buyer_gstin = { value: bG, confidence: 'high' };
  }
  if (!supplier && firstLine) {
    const creditors = await all(`SELECT l.id, l.name FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE g.name = 'Sundry Creditors'`);
    const toks = (s) => String(s).toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3 && !['ltd', 'pvt', 'private', 'limited', 'and', 'the', 'co'].includes(t));
    const ft = toks(firstLine);
    let best = null, bs = 0;
    for (const c of creditors) { const ct = toks(c.name); const common = ct.filter((t) => ft.includes(t)).length; const score = ct.length ? common / ct.length : 0; if (common >= 1 && score > bs) { bs = score; best = c; } }
    if (best && bs >= 0.5) supplier = { ledger_id: best.id, name: best.name, method: 'name', confidence: bs >= 0.99 ? 'medium' : 'low' };
  }
  if (!supplier) warnings.push('The supplier is not in your ledgers (matched neither by GSTIN nor by name). Create the ledger first, or choose it manually.');
  const detectedName = firstLine;

  // --- draft purchase voucher (never posted)
  let draft = null;
  const needTotal = total ? total.n : (taxableVal !== null ? r2(taxableVal + taxTotal) : null);
  if (needTotal) {
    // Use the interstate purchase ledger only when the invoice carries IGST; otherwise a local purchase ledger
    // The purchase ledger this company actually uses most (never a returns ledger), not simply the first name in the alphabet:
    // the standard ledgers include a generic "Purchase" and "Purchase Return ..." that would otherwise win.
    const purchaseLedgers = (await all(`SELECT l.id, l.name, (SELECT COUNT(*) FROM ledger_entries e WHERE e.ledger_id = l.id) AS used
      FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE g.name = 'Purchase Accounts' ORDER BY used DESC, l.name`)).filter((l) => !/return/i.test(l.name));
    const isInter = (n) => /interstate|igst/i.test(n);
    const purchase = (tax.igst ? purchaseLedgers.find((l) => isInter(l.name)) : purchaseLedgers.find((l) => !isInter(l.name))) || purchaseLedgers[0] || null;
    const inputLedger = async (kind) => {
      const rate = rates[kind];
      const rows = await all(`SELECT l.id, l.name FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE g.name = 'Duties & Taxes' AND upper(l.name) LIKE 'INPUT%' AND upper(l.name) LIKE ?`, [`%${kind.toUpperCase()}%`]);
      return rows.find((r) => rate && r.name.includes(`${rate}%`)) || rows[0] || null;
    };
    const entries = [];
    const base = taxableVal !== null ? taxableVal : needTotal;
    if (purchase) entries.push({ ledger_id: purchase.id, ledger_name: purchase.name, debit_amount: r2(base), credit_amount: 0 });
    for (const k of ['cgst', 'sgst', 'igst']) {
      if (!tax[k]) continue;
      const lg = await inputLedger(k);
      entries.push({ ledger_id: lg ? lg.id : null, ledger_name: lg ? lg.name : `Input ${k.toUpperCase()} (ledger not found)`, debit_amount: r2(tax[k]), credit_amount: 0 });
    }
    const dr = r2(entries.reduce((s, e) => s + e.debit_amount, 0));
    const diff = r2(needTotal - dr);
    if (Math.abs(diff) > 0.005 && Math.abs(diff) <= 1) {
      const ro = await get(`SELECT id, name FROM ledgers WHERE name = 'Round Off A/c'`);
      if (ro) entries.push({ ledger_id: ro.id, ledger_name: ro.name, debit_amount: diff > 0 ? diff : 0, credit_amount: diff < 0 ? -diff : 0 });
    }
    const dr2 = r2(entries.reduce((s, e) => s + e.debit_amount, 0)), cr2 = r2(entries.reduce((s, e) => s + e.credit_amount, 0));
    entries.push({ ledger_id: supplier ? supplier.ledger_id : null, ledger_name: supplier ? supplier.name : (detectedName || 'Supplier (choose a ledger)'), debit_amount: 0, credit_amount: r2(needTotal) });
    const sumDr = r2(dr2), sumCr = r2(cr2 + needTotal);
    draft = { voucher_type: 'Purchase', voucher_no: 'SCAN-' + Date.now().toString().slice(-6), date: date || new Date().toISOString().slice(0, 10), reference_no: invNo || '',
      narration: `Purchase invoice ${invNo || ''} from ${supplier ? supplier.name : (detectedName || 'supplier')} (scanned; please verify)`.replace(/\s+/g, ' '),
      party_ledger_id: supplier ? supplier.ledger_id : null, entries, total_amount: r2(needTotal), is_balanced: Math.abs(sumDr - sumCr) < 0.01,
      complete: !!(supplier && purchase && entries.every((e) => e.ledger_id)), confidence_score: supplier && consistent !== false && invNo && date ? (supplierG && supplierG.valid ? 0.9 : 0.7) : 0.5 };
    if (!draft.is_balanced) warnings.push('The draft does not balance; the amounts read from the invoice do not add up.');
  }

  // --- duplicates
  let duplicates = [];
  if (supplier && invNo) {
    duplicates = (await duplicateCheck({ voucher_type: 'Purchase', party_ledger_id: supplier.ledger_id, reference_no: invNo, total_amount: needTotal, date })).candidates;
    if (duplicates.some((d) => d.level === 'high')) warnings.push(`This invoice number was already recorded for ${supplier.name}: ${duplicates[0].voucher_type} ${duplicates[0].voucher_no} (${duplicates[0].date}).`);
  }

  const keyFields = ['supplier_gstin', 'invoice_no', 'date', 'total'].every((k) => fields[k] && fields[k].confidence !== 'low');
  return { fields, supplier, detected_supplier_name: detectedName, parties, draft_voucher: draft, duplicates, warnings, consistent,
    needs_review: !(keyFields && consistent !== false && supplier && warnings.length === 0), ocr_confidence: ocrConfidence,
    note: 'Fields are read from the image or text automatically and can be wrong. Check every number against the invoice before posting.' };
}

/** Shape expected by the existing "Parse Invoice / Bill Document" screen. Returns null when the text has no usable total. */
async function forLegacyParser(text) {
  if (!text || typeof text !== 'string' || !text.trim()) return null;
  const x = await extractInvoice(text);
  if (!x.draft_voucher || !x.fields.total) return null;
  return { success: true, document_parsed: { invoice_no: x.fields.invoice_no ? x.fields.invoice_no.value : '', detected_amount: x.fields.total.value, detected_gstin: x.fields.supplier_gstin ? x.fields.supplier_gstin.value : '',
    raw_preview: String(text).trim().slice(0, 150) + '...', draft_voucher: x.draft_voucher, extraction: x } };
}

module.exports = { extractInvoice, forLegacyParser, findGstins, looseDate, dateIn, companyKey };
