/**
 * RRE Tally — Print customisation, shared by the server (every printed / PDF document) and the browser (the settings dialog, documents built
 * in the browser). Header image, company logo and footer image are three separate pictures.
 *
 *   effective(all, docType)         the settings that apply to one document: its own when it has any, otherwise the company default
 *   decorate(html, settings, ctx)   the document with the header, the footer, the margins and the page numbers added
 *   sanitize(s)                     a safe, complete settings object from anything the browser sends
 *
 * The header and footer sit in the page margins (position: fixed repeats them on every page), and the margins are made as large as the header
 * and footer are tall, so they can never overlap the document. Nothing changes for a document until a header, a footer or a layout is switched on.
 */
(function (root) {
  'use strict';

  const DOC_TYPES = [
    ['sales', 'Sales invoice'], ['purchase', 'Purchase voucher'], ['payment', 'Payment voucher'], ['receipt', 'Receipt voucher'],
    ['contra', 'Contra voucher'], ['journal', 'Journal voucher'], ['credit_note', 'Credit note'], ['debit_note', 'Debit note'],
    ['quotation', 'Quotation / orders / delivery'], ['day_book', 'Day Book'], ['ledger', 'Ledger and registers'], ['trial_balance', 'Trial Balance'],
    ['balance_sheet', 'Balance Sheet'], ['profit_loss', 'Profit & Loss'], ['gst_reports', 'GST / VAT reports and invoices'], ['other', 'Other documents'],
  ];
  const PAGE_MM = { A3: [297, 420], A4: [210, 297], A5: [148, 210], Letter: [216, 279], Legal: [216, 356] };
  const MARK = '<!--rre-print-design-->';
  const IMG = /^data:image\/(png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/;
  const MAX_IMAGE = 1500000; // characters of base64 text per picture (about 1.1 MB of image)

  const num = (v, min, max, dflt) => { const n = Number(v); return v === '' || v == null || !isFinite(n) ? dflt : Math.min(max, Math.max(min, n)); };
  const pick = (v, list, dflt) => (list.includes(v) ? v : dflt);
  const txt = (v, n) => String(v == null ? '' : v).replace(/\r/g, '').slice(0, n);
  const img = (v) => (typeof v === 'string' && v.length <= MAX_IMAGE && IMG.test(v) ? v : '');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function defaults() {
    return {
      header: { enabled: false, showCompanyName: true, text: '', textSize: 10, textAlign: 'center', showAddress: true,
        imageOn: true, image: '', imageWidth: 100, imageHeight: 25, imageAlign: 'center',
        logoOn: true, logo: '', logoHeight: 18, logoAlign: 'left', line: true },
      footer: { enabled: false, text: '', textSize: 9, textAlign: 'center', showAddress: false,
        imageOn: true, image: '', imageWidth: 100, imageHeight: 18, imageAlign: 'center', line: true },
      layout: { pageSize: 'auto', orientation: 'auto', marginTop: null, marginBottom: null, marginLeft: null, marginRight: null, headerGap: 3, footerGap: 3,
        pageNumber: 'auto', pageNumberPos: 'right', date: false, datePos: 'left' },
    };
  }

  function sanitize(s) {
    const d = defaults(); s = s && typeof s === 'object' ? s : {};
    const h = s.header || {}, f = s.footer || {}, l = s.layout || {};
    const align = ['left', 'center', 'right'];
    return {
      header: { enabled: !!h.enabled, showCompanyName: h.showCompanyName !== false, text: txt(h.text, 600), textSize: num(h.textSize, 7, 28, d.header.textSize),
        textAlign: pick(h.textAlign, align, d.header.textAlign), showAddress: h.showAddress !== false,
        imageOn: h.imageOn !== false, image: img(h.image), imageWidth: num(h.imageWidth, 10, 100, d.header.imageWidth), imageHeight: num(h.imageHeight, 5, 80, d.header.imageHeight),
        imageAlign: pick(h.imageAlign, align, d.header.imageAlign),
        logoOn: h.logoOn !== false, logo: img(h.logo), logoHeight: num(h.logoHeight, 6, 50, d.header.logoHeight), logoAlign: pick(h.logoAlign, align, d.header.logoAlign), line: h.line !== false },
      footer: { enabled: !!f.enabled, text: txt(f.text, 600), textSize: num(f.textSize, 6, 20, d.footer.textSize), textAlign: pick(f.textAlign, align, d.footer.textAlign),
        showAddress: !!f.showAddress, imageOn: f.imageOn !== false, image: img(f.image), imageWidth: num(f.imageWidth, 10, 100, d.footer.imageWidth),
        imageHeight: num(f.imageHeight, 5, 60, d.footer.imageHeight), imageAlign: pick(f.imageAlign, align, d.footer.imageAlign), line: f.line !== false },
      layout: { pageSize: pick(l.pageSize, ['auto', ...Object.keys(PAGE_MM)], 'auto'), orientation: pick(l.orientation, ['auto', 'portrait', 'landscape'], 'auto'),
        marginTop: l.marginTop === '' || l.marginTop == null ? null : num(l.marginTop, 0, 60, null), marginBottom: l.marginBottom === '' || l.marginBottom == null ? null : num(l.marginBottom, 0, 60, null),
        marginLeft: l.marginLeft === '' || l.marginLeft == null ? null : num(l.marginLeft, 0, 60, null), marginRight: l.marginRight === '' || l.marginRight == null ? null : num(l.marginRight, 0, 60, null),
        headerGap: num(l.headerGap, 0, 30, d.layout.headerGap), footerGap: num(l.footerGap, 0, 30, d.layout.footerGap),
        pageNumber: pick(l.pageNumber, ['auto', 'show', 'hide'], 'auto'), pageNumberPos: pick(l.pageNumberPos, align, 'right'), date: !!l.date, datePos: pick(l.datePos, align, 'left') },
    };
  }

  /** all = { global, docs: { type: settings } }. A document's own settings (when saved) replace the company default completely. */
  /** The company's three pictures: uploaded once, used by every document (each design only chooses whether to show them). */
  function pictures(all) {
    all = all || {};
    const p = all.images || {}, g = (all.global && all.global.header) || {}, gf = (all.global && all.global.footer) || {};
    return { header: img(p.header != null ? p.header : g.image), logo: img(p.logo != null ? p.logo : g.logo), footer: img(p.footer != null ? p.footer : gf.image) };
  }
  function withPictures(s, pics) { s.header.image = pics.header; s.header.logo = pics.logo; s.footer.image = pics.footer; return s; }

  function effective(all, docType) {
    all = all || {};
    const own = all.docs && docType && all.docs[docType];
    return withPictures(sanitize(own || all.global || {}), pictures(all));
  }

  function detectType(html, path) {
    const meta = /<meta\s+name="rre-doc"\s+content="([a-z_]+)"/i.exec(html);
    if (meta && DOC_TYPES.some((t) => t[0] === meta[1])) return meta[1];
    const t = ((/<title>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || '').toLowerCase() + ' ' + String(path || '').toLowerCase();
    const rules = [
      [/trial.?balance/, 'trial_balance'], [/balance.?sheet/, 'balance_sheet'], [/profit/, 'profit_loss'], [/day.?book/, 'day_book'],
      [/credit.?note/, 'credit_note'], [/debit.?note/, 'debit_note'], [/(gst|vat|gstr)[^a-z]*(report|return|summary|register|filing)|\/vat\/|\/gst\//, 'gst_reports'],
      [/purchase/, 'purchase'], [/payment/, 'payment'], [/receipt/, 'receipt'], [/contra/, 'contra'], [/journal/, 'journal'],
      [/quotation|quote|proforma|delivery|sales order|purchase order|challan/, 'quotation'], [/ledger|group summary|outstanding|statement|register|stock/, 'ledger'],
      [/tax invoice|invoice|sales|bill of supply|vat invoice/, 'sales'],
    ];
    for (const [re, type] of rules) if (re.test(t)) return type;
    return 'other';
  }

  const plain = (h) => String(h || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&');
  const wrapLines = (text, perLine) => String(text).split('\n').reduce((n, ln) => n + Math.max(1, Math.ceil(ln.length / perLine)), 0);

  /** How tall (mm) the footer is, worked out from what it holds: it is placed at the foot of every page, and that much room is kept free. */
  function footerHeight(S, ctx, contentW) {
    const b = S.footer; if (!b.enabled) return 0;
    const co = ctx.company || {};
    const imgH = b.imageOn && b.image ? b.imageHeight + 1.5 : 0;
    const pt = b.textSize, perLine = Math.max(20, Math.floor(contentW / (pt * 0.2)));
    let h = imgH + (b.text ? wrapLines(b.text, perLine) * pt * 0.3528 * 1.4 : 0);
    if (b.showAddress && (co.addressHtml || co.contact)) { const ap = Math.min(pt, 9); h += (wrapLines(plain(co.addressHtml), Math.max(20, Math.floor(contentW / (ap * 0.2)))) + (co.contact ? 1 : 0)) * ap * 0.3528 * 1.4; }
    if (!h) return 0;
    return Math.ceil((h + 2.5) * 10) / 10;
  }

  function pageBox(layout) {
    const base = PAGE_MM[layout.pageSize] || PAGE_MM.A4;
    return layout.orientation === 'landscape' ? [base[1], base[0]] : [base[0], base[1]];
  }

  function blockInner(kind, S, ctx) {
    const b = S[kind], co = ctx.company || {};
    const parts = [];
    if (b.imageOn && b.image) {
      parts.push(`<div class="rre-i" style="height:${b.imageHeight}mm;text-align:${b.imageAlign}"><img src="${b.image}" alt="" style="width:${b.imageWidth}%;height:${b.imageHeight}mm;object-fit:contain;object-position:${b.imageAlign}"></div>`);
    }
    const lines = [];
    if (kind === 'header' && b.showCompanyName && co.name) lines.push(`<div class="rre-n" style="font-size:${(b.textSize * 1.9).toFixed(1)}pt">${esc(co.name)}</div>`);
    if (b.text) lines.push(`<div class="rre-t" style="font-size:${b.textSize}pt">${esc(b.text).replace(/\n/g, '<br>')}</div>`);
    if (b.showAddress && (co.addressHtml || co.contact)) {
      lines.push(`<div class="rre-a" style="font-size:${Math.min(b.textSize, 9)}pt">${co.addressHtml || ''}${co.contact ? `${co.addressHtml ? '<br>' : ''}${esc(co.contact)}` : ''}</div>`);
    }
    const logo = kind === 'header' && b.logoOn && b.logo ? `<img class="rre-l" src="${b.logo}" alt="" style="height:${b.logoHeight}mm">` : '';
    if (logo || lines.length) {
      const text = lines.length ? `<div class="rre-x" style="text-align:${b.textAlign}">${lines.join('')}</div>` : '';
      const dir = b.logoAlign === 'center' ? 'column' : b.logoAlign === 'right' ? 'row-reverse' : 'row';
      parts.push(`<div class="rre-r" style="flex-direction:${dir}${b.logoAlign === 'center' ? ';justify-content:center' : ''}">${logo}${text}</div>`);
    }
    return parts.join('');
  }

  function margins(S) { const l = S.layout; return { top: l.marginTop == null ? 12 : l.marginTop, bottom: l.marginBottom == null ? 14 : l.marginBottom, left: l.marginLeft == null ? 12 : l.marginLeft, right: l.marginRight == null ? 12 : l.marginRight }; }

  const active = (S) => S.header.enabled || S.footer.enabled || S.layout.pageSize !== 'auto' || S.layout.orientation !== 'auto' || S.layout.marginTop != null || S.layout.marginBottom != null
    || S.layout.marginLeft != null || S.layout.marginRight != null || S.layout.pageNumber !== 'auto' || S.layout.date;

  /** The size the document itself asks for (@page size), used to work out how tall one page is when the design does not set a size. */
  function docPage(html) {
    const m = /@page\s*\{[^}]*?size:\s*([A-Za-z0-9]+)(?:\s+(landscape|portrait))?/i.exec(html);
    const name = m ? m[1].toUpperCase() : 'A4';
    const key = Object.keys(PAGE_MM).find((k) => k.toUpperCase() === name) || 'A4';
    return { pageSize: key, orientation: m && m[2] ? m[2].toLowerCase() : 'portrait' };
  }

  /**
   * ctx: { company: { name, addressHtml, contact }, today: 'dd-Mon-yyyy', landscape?: bool }  (the company is whatever the document's company is)
   * The document body is placed between a repeating header row and a repeating footer row of one table: on every page the header is first,
   * the footer is last, and the document fills the space between them, so nothing can overlap. Returns the html unchanged when nothing is
   * switched on or when it already carries the design.
   */
  function decorate(html, settings, ctx) {
    ctx = ctx || {}; html = String(html || '');
    if (html.indexOf(MARK) >= 0 || !/<body[\s>]/i.test(html) || !/<\/body>/i.test(html)) return html;
    const S = sanitize(settings);
    if (!active(S)) return html;
    const l = S.layout, m = margins(S);
    const doc = docPage(html);
    const [pw, ph] = pageBox({ pageSize: l.pageSize === 'auto' ? doc.pageSize : l.pageSize, orientation: l.orientation === 'auto' ? (ctx.landscape ? 'landscape' : doc.orientation) : l.orientation });
    const head = S.header.enabled ? blockInner('header', S, ctx) : '', foot = S.footer.enabled ? blockInner('footer', S, ctx) : '';
    const fH = foot ? footerHeight(S, ctx, Math.max(60, pw - m.left - m.right)) : 0;
    const wrap = !!(head || fH);
    const bottomText = l.pageNumber === 'show' || l.date;
    const bottom = bottomText && m.bottom < 9 ? 9 : m.bottom;
    const size = l.pageSize === 'auto' && l.orientation === 'auto' ? '' : `size: ${l.pageSize === 'auto' ? 'auto' : l.pageSize.toLowerCase()}${l.orientation === 'auto' ? '' : ` ${l.orientation}`}; `;
    const box = (pos, content) => `@bottom-${pos} { content: ${content}; font: 9px Arial, sans-serif; color: #444; vertical-align: bottom; padding-bottom: 2mm; }`;
    const boxes = {}; const none = (p) => { boxes[p] = boxes[p] || box(p, 'none'); };
    if (l.pageNumber === 'show') boxes[l.pageNumberPos] = box(l.pageNumberPos, '"Page " counter(page) " of " counter(pages)');
    else if (l.pageNumber === 'hide') ['left', 'center', 'right'].forEach(none);
    if (l.date) { const dp = l.datePos === l.pageNumberPos && l.pageNumber === 'show' ? (l.datePos === 'left' ? 'center' : 'left') : l.datePos; boxes[dp] = box(dp, JSON.stringify(`Printed on ${ctx.today || ''}`)); }
    const css = `<style id="rre-pd-css">
@page { ${size}margin: ${m.top}mm ${m.right}mm ${bottom}mm ${m.left}mm; ${Object.values(boxes).join(' ')} }
table.rre-wrap { width: 100%; margin: 0; border: 0 !important; border-collapse: collapse; border-spacing: 0; table-layout: fixed; background: none; }
table.rre-wrap > thead > tr > td, table.rre-wrap > tfoot > tr > td, table.rre-wrap > tbody > tr > td { border: 0 !important; padding: 0 !important; background: none !important; text-align: left; font-weight: normal; vertical-align: top; }
table.rre-wrap > tbody > tr, table.rre-wrap > thead > tr, table.rre-wrap > tfoot > tr { break-inside: auto !important; page-break-inside: auto !important; }
table.rre-wrap > thead { display: table-header-group; } table.rre-wrap > tfoot { display: table-footer-group; }
.rre-ph, .rre-pf { box-sizing: border-box; overflow: hidden; font-family: Arial, Helvetica, sans-serif; color: #111; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.rre-ph { ${S.header.line ? 'border-bottom: .3mm solid #888; ' : ''}padding-bottom: 1mm; margin-bottom: ${l.headerGap}mm; } .rre-pf { ${S.footer.line ? 'border-top: .3mm solid #888; ' : ''}padding-top: 1mm; display: flex; flex-direction: column; justify-content: flex-end; }
.rre-gap { height: ${fH + l.footerGap}mm; }
.rre-i { margin-bottom: 1.5mm; line-height: 0; overflow: hidden; }
.rre-r { display: flex; align-items: center; gap: 4mm; } .rre-x { flex: 1; min-width: 0; line-height: 1.3; overflow-wrap: anywhere; }
.rre-n { font-weight: bold; line-height: 1.2; } .rre-l { width: auto; max-width: 45%; object-fit: contain; }
@media screen { .rre-ph, .rre-pf { padding-left: ${m.left}mm; padding-right: ${m.right}mm; } .rre-pf { margin-top: ${l.footerGap}mm; } .rre-gap { display: none; } table.rre-wrap > tbody > tr > td { padding: 0 !important; } }
@media print { .rre-pf { position: fixed; left: 0; right: 0; bottom: 0; height: ${fH}mm; background: #fff; } }
</style>`;
    let out = html.replace(/<\/head>/i, `${css}</head>`);
    if (out === html) out = html.replace(/<body[^>]*>/i, (b) => `${css}${b}`);
    if (!wrap) return out.replace(/<body[^>]*>/i, (b) => `${b}${MARK}`);
    return out.replace(/(<body[^>]*>)([\s\S]*)(<\/body>)/i, (all, open, inner, close) => `${open}${MARK}<table class="rre-wrap">${head ? `<thead><tr><td><div class="rre-ph">${head}</div></td></tr></thead>` : ''}${fH ? '<tfoot><tr><td><div class="rre-gap"></div></td></tr></tfoot>' : ''}<tbody><tr><td>${inner}</td></tr></tbody></table>${fH ? `<div class="rre-pf">${foot}</div>` : ''}${close}`);
  }

  /** A short sample page, for previewing the design before any real document is open. */
  function sampleDocument(title) {
    let rows = '';
    for (let i = 1; i <= 34; i += 1) rows += `<tr><td>${i}</td><td>Sample item ${i}</td><td style="text-align:right">${(i * 125.5).toFixed(2)}</td></tr>`;
    return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title || 'Sample')}</title><style>@page{size:A4;margin:12mm}body{font:12px Arial,sans-serif;margin:0}table{width:100%;border-collapse:collapse}td,th{border:1px solid #bbb;padding:5px 8px}h2{margin:0 0 8px}</style></head><body><h2>${esc(title || 'Sample document')}</h2><table><thead><tr><th>#</th><th>Particulars</th><th>Amount</th></tr></thead><tbody>${rows}</tbody></table></body></html>`;
  }

  const api = { pictures, withPictures, DOC_TYPES, PAGE_MM, MARK, MAX_IMAGE, defaults, sanitize, effective, detectType, decorate, sampleDocument, active };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.RREPrintDesignCore = api;
})(typeof self !== 'undefined' ? self : this);
