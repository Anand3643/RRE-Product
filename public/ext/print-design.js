/**
 * RRE Tally — Print customisation (desktop and web).
 *   RREPrintDesign.open({ docType, title, getHtml, onSave })   the designer: header, footer, logo, margins, page numbers, live preview, print, PDF
 *   RREPrintDesign.print({ docType, title, html })             a document built in the browser: shown with the company's design, ready to print
 * Header image, company logo and footer image are three separate pictures. A document type's own design replaces the company default for that
 * document; "Use the company default" removes it again. Everything is saved per company on the server (/api/print-design).
 */
(function () {
  'use strict';
  const core = window.RREPrintDesignCore;
  if (!core) return;
  const $ = (id) => document.getElementById(id);
  const api = () => (typeof API_BASE !== 'undefined' ? API_BASE : '/api');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let server = null;           // { global, docs, company, types, today }
  let closeFn = null;
  let opts = null, scope = 'global', S = null, base = '', timer = null, dirty = false;

  async function call(method, body) {
    const r = await fetch(`${api()}/print-design`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({ success: false, error: `Request failed (${r.status})` }));
    if (!j.success) throw new Error(j.error || 'Request failed');
    return j.data;
  }
  const settingsFor = (sc) => core.withPictures(core.sanitize(sc === 'global' ? server.global : (server.docs[sc] || server.global)), server.images || core.pictures(server));
  const say = (t, bad) => { const el = $('pd-msg'); if (el) { el.textContent = t || ''; el.style.color = bad ? '#b91c1c' : '#475569'; } };

  // ------------------------------------------------------------------ pictures
  function readImage(file) {
    return new Promise((resolve, reject) => {
      if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) return reject(new Error('Use a PNG, JPG, GIF or WebP picture.'));
      const fr = new FileReader();
      fr.onerror = () => reject(new Error('The picture could not be read.'));
      fr.onload = () => {
        const im = new Image();
        im.onerror = () => reject(new Error('The picture could not be opened.'));
        im.onload = () => {
          for (const maxW of [1800, 1200, 800, 500]) {
            const k = Math.min(1, maxW / im.naturalWidth), c = document.createElement('canvas');
            c.width = Math.max(1, Math.round(im.naturalWidth * k)); c.height = Math.max(1, Math.round(im.naturalHeight * k));
            const g = c.getContext('2d'); if (file.type === 'image/jpeg') { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); }
            g.drawImage(im, 0, 0, c.width, c.height);
            const url = file.type === 'image/jpeg' ? c.toDataURL('image/jpeg', 0.9) : c.toDataURL('image/png');
            if (url.length <= core.MAX_IMAGE) return resolve(url);
            const jpg = c.toDataURL('image/jpeg', 0.85); if (jpg.length <= core.MAX_IMAGE) return resolve(jpg);
          }
          reject(new Error('The picture is too large. Use a smaller one.'));
        };
        im.src = fr.result;
      };
      fr.readAsDataURL(file);
    });
  }

  // ------------------------------------------------------------------ the form
  const get = (path) => path.split('.').reduce((o, k) => (o == null ? o : o[k]), S);
  const put = (path, v) => { const p = path.split('.'); const last = p.pop(); p.reduce((o, k) => o[k], S)[last] = v; };
  const I = 'width:100%;border:1px solid #cbd5e1;border-radius:6px;padding:4px 6px;background:#fff;color:#111;font:inherit';
  const chk = (path, label) => `<label style="display:flex;gap:6px;align-items:center;margin:3px 0"><input type="checkbox" data-k="${path}"> <span>${label}</span></label>`;
  const num = (path, label, min, max, unit, blank) => `<label style="display:block">${label}<input type="number" data-k="${path}" min="${min}" max="${max}" step="0.5" ${blank ? 'placeholder="auto"' : ''} style="${I}">${unit ? `<span style="color:#64748b"> ${unit}</span>` : ''}</label>`;
  const sel = (path, label, list) => `<label style="display:block">${label}<select data-k="${path}" style="${I}">${list.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label>`;
  const text = (path, label, rows, max) => `<label style="display:block">${label}<textarea data-k="${path}" rows="${rows}" maxlength="${max}" style="${I};resize:vertical"></textarea></label>`;
  const ALIGN = [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']];
  const picture = (id, label, hint, show) => `<div style="border:1px dashed #94a3b8;border-radius:8px;padding:6px;margin:6px 0"><b>${label}</b><div style="color:#64748b">${hint} Uploaded once, it is used on every document until you change it.</div>${chk(show, 'Show it on this design')}
    <div style="display:flex;gap:6px;align-items:center;margin-top:4px"><input type="file" id="pd-up-${id}" accept="image/png,image/jpeg,image/gif,image/webp" style="flex:1;min-width:0">
    <button type="button" data-rm="${id}" style="border:1px solid #cbd5e1;border-radius:6px;padding:2px 8px;background:#f8fafc">Remove</button></div>
    <div id="pd-th-${id}" style="margin-top:4px;min-height:14px;color:#64748b">No picture</div></div>`;
  const section = (t, inner, open) => `<details ${open ? 'open' : ''} style="border:1px solid #e2e8f0;border-radius:8px;margin:6px 0;background:#fff"><summary style="cursor:pointer;font-weight:700;padding:6px 8px;background:#f1f5f9;border-radius:8px">${t}</summary><div style="padding:6px 8px">${inner}</div></details>`;
  const grid = (...c) => `<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px">${c.join('')}</div>`;

  function formHtml() {
    return section('Header', chk('header.enabled', '<b>Show a header</b> on every page')
      + picture('header', 'Header image', 'A banner across the top (letterhead). Separate from the logo.', 'header.imageOn')
      + grid(num('header.imageWidth', 'Image width', 10, 100, '% of the page'), num('header.imageHeight', 'Image height', 5, 80, 'mm'))
      + sel('header.imageAlign', 'Image position', ALIGN)
      + picture('logo', 'Company logo', 'A small logo beside the header text. Separate from the header image.', 'header.logoOn')
      + grid(num('header.logoHeight', 'Logo height', 6, 50, 'mm'), sel('header.logoAlign', 'Logo position', ALIGN))
      + chk('header.showCompanyName', 'Company name') + text('header.text', 'Header text', 2, 600)
      + grid(num('header.textSize', 'Text size', 7, 28, 'pt'), sel('header.textAlign', 'Text alignment', ALIGN))
      + chk('header.showAddress', 'Address and contact details') + chk('header.line', 'Line under the header'), true)
      + section('Footer', chk('footer.enabled', '<b>Show a footer</b> on every page')
        + picture('footer', 'Footer image', 'A picture along the bottom (seal, bank strip, banner). Separate from the header image and the logo.', 'footer.imageOn')
        + grid(num('footer.imageWidth', 'Image width', 10, 100, '% of the page'), num('footer.imageHeight', 'Image height', 5, 60, 'mm'))
        + sel('footer.imageAlign', 'Image position', ALIGN) + text('footer.text', 'Footer text', 2, 600)
        + grid(num('footer.textSize', 'Text size', 6, 20, 'pt'), sel('footer.textAlign', 'Text alignment', ALIGN))
        + chk('footer.showAddress', 'Address and contact details') + chk('footer.line', 'Line above the footer'), true)
      + section('Page layout, margins and numbering',
        grid(sel('layout.pageSize', 'Paper size', [['auto', 'As the document'], ['A4', 'A4'], ['A5', 'A5'], ['A3', 'A3'], ['Letter', 'Letter'], ['Legal', 'Legal']]),
          sel('layout.orientation', 'Orientation', [['auto', 'As the document'], ['portrait', 'Portrait'], ['landscape', 'Landscape']]))
        + grid(num('layout.marginTop', 'Top margin', 0, 60, 'mm', true), num('layout.marginBottom', 'Bottom margin', 0, 60, 'mm', true),
          num('layout.marginLeft', 'Left margin', 0, 60, 'mm', true), num('layout.marginRight', 'Right margin', 0, 60, 'mm', true),
          num('layout.headerGap', 'Space below the header', 0, 30, 'mm'), num('layout.footerGap', 'Space above the footer', 0, 30, 'mm'))
        + grid(sel('layout.pageNumber', 'Page number', [['auto', 'As the document'], ['show', 'Show "Page 1 of 2"'], ['hide', 'Hide']]), sel('layout.pageNumberPos', 'Page number position', ALIGN))
        + grid(`<div>${chk('layout.date', 'Print date')}</div>`, sel('layout.datePos', 'Date position', ALIGN)), false);
  }

  function fillForm() {
    document.querySelectorAll('#pd-form [data-k]').forEach((el) => {
      const v = get(el.dataset.k);
      if (el.type === 'checkbox') el.checked = !!v; else el.value = v == null ? '' : v;
    });
    for (const [id, path] of [['header', 'header.image'], ['logo', 'header.logo'], ['footer', 'footer.image']]) {
      const v = get(path), t = $(`pd-th-${id}`);
      if (t) t.innerHTML = v ? `<img src="${v}" alt="" style="max-height:44px;max-width:100%;border:1px solid #e2e8f0;background:#fff">` : 'No picture';
    }
  }

  function render() {
    const f = $('pd-frame'); if (!f) return;
    const html = core.decorate(base, S, { company: server.company, today: server.today });
    f.srcdoc = html;
  }
  const later = () => { clearTimeout(timer); timer = setTimeout(render, 160); };

  function bind() {
    const form = $('pd-form');
    form.addEventListener('input', (e) => {
      const k = e.target.dataset && e.target.dataset.k; if (!k) return;
      let v = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
      if (e.target.type === 'number') v = v === '' ? null : Number(v);
      put(k, v); dirty = true; later();
    });
    form.addEventListener('change', (e) => { if (e.target.dataset && e.target.dataset.k) { put(e.target.dataset.k, e.target.type === 'checkbox' ? e.target.checked : (e.target.type === 'number' ? (e.target.value === '' ? null : Number(e.target.value)) : e.target.value)); dirty = true; later(); } });
    for (const [id, path] of [['header', 'header.image'], ['logo', 'header.logo'], ['footer', 'footer.image']]) {
      $(`pd-up-${id}`).addEventListener('change', async (e) => {
        const file = e.target.files && e.target.files[0]; if (!file) return;
        try { put(path, await readImage(file)); dirty = true; fillForm(); render(); say('Picture added. Save to keep it: it is then used on every document.'); } catch (err) { say(err.message, true); }
        e.target.value = '';
      });
    }
    form.querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', () => {
      put({ header: 'header.image', logo: 'header.logo', footer: 'footer.image' }[b.dataset.rm], ''); dirty = true; fillForm(); render();
    }));
  }

  // ------------------------------------------------------------------ the window
  function scopeOptions() {
    return `<option value="global">Company default (all documents)</option>` + server.types.map(([k, n]) => `<option value="${k}">${esc(n)}${server.docs[k] ? ' ★ own design' : ''}</option>`).join('');
  }
  function pickScope(sc) {
    scope = sc; S = settingsFor(sc); dirty = false;
    $('pd-scope').innerHTML = scopeOptions(); $('pd-scope').value = sc;
    const own = sc !== 'global' && !!server.docs[sc];
    $('pd-note').textContent = sc === 'global' ? 'These settings are used by every document that has no design of its own.'
      : own ? 'This document has its own design. It replaces the company default.' : 'No own design yet: this document uses the company default. Saving here gives it its own design.';
    $('pd-reset').style.display = own ? '' : 'none';
    fillForm(); render();
  }
  function shell() {
    let m = $('pd-modal'); if (m) return m;
    m = document.createElement('div'); m.id = 'pd-modal';
    m.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(15,23,42,.6);display:none;align-items:center;justify-content:center;font:12px Arial,sans-serif';
    m.innerHTML = `<div role="dialog" aria-modal="true" aria-labelledby="pd-title" style="background:#fff;color:#111;border-radius:12px;width:min(1320px,98vw);height:min(900px,96vh);display:flex;flex-direction:column;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,.4)">
      <div style="background:#1f3a52;color:#fff;padding:10px 16px;display:flex;justify-content:space-between;align-items:center;gap:10px"><b id="pd-title" style="font-size:14px">Print customisation</b><button type="button" id="pd-x" aria-label="Close" style="color:#fff;font-size:18px;background:none;border:0;cursor:pointer">✕</button></div>
      <div style="display:flex;flex:1;min-height:0">
        <div style="width:410px;flex:none;overflow:auto;padding:8px 10px;background:#f8fafc;border-right:1px solid #e2e8f0">
          <label style="display:block;font-weight:700">Settings for<select id="pd-scope" style="${I}"></select></label>
          <div id="pd-note" style="color:#475569;margin:4px 0 2px"></div>
          <button type="button" id="pd-reset" style="display:none;border:1px solid #cbd5e1;border-radius:6px;padding:2px 8px;background:#fff;margin:2px 0">Use the company default for this document</button>
          <div id="pd-form"></div>
        </div>
        <iframe id="pd-frame" title="Print preview" style="flex:1;min-width:0;border:0;background:#e5e7eb"></iframe>
      </div>
      <div style="padding:8px 14px;border-top:1px solid #e2e8f0;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <button type="button" id="pd-print" style="background:#2563eb;color:#fff;border-radius:6px;padding:6px 14px;font-weight:700;border:0;cursor:pointer">Print</button>
        <button type="button" id="pd-pdf" style="background:#059669;color:#fff;border-radius:6px;padding:6px 14px;font-weight:700;border:0;cursor:pointer">Save as PDF</button>
        <button type="button" id="pd-save" style="background:#1f3a52;color:#fff;border-radius:6px;padding:6px 14px;font-weight:700;border:0;cursor:pointer">Save design</button>
        <span id="pd-msg" style="color:#475569"></span>
        <span style="flex:1"></span><button type="button" id="pd-close" style="border:1px solid #cbd5e1;border-radius:6px;padding:6px 14px;background:#fff;cursor:pointer">Close</button>
      </div></div>`;
    document.body.appendChild(m);
    $('pd-form').innerHTML = formHtml(); bind();
    const close = () => { if (dirty && !window.confirm('Close without saving the design changes? (The print preview you opened is not affected.)')) return; dirty = false; m.style.display = 'none'; };
    closeFn = close;
    $('pd-x').onclick = $('pd-close').onclick = close;
    m.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } }, true);
    $('pd-scope').onchange = (e) => { if (dirty && !window.confirm('Switch without saving your changes?')) { e.target.value = scope; return; } pickScope(e.target.value); };
    $('pd-reset').onclick = async () => {
      try { server = await call('PUT', { scope, settings: null }); pickScope(scope); say('This document now uses the company default.'); if (opts.onSave) opts.onSave(); } catch (e) { say(e.message, true); }
    };
    $('pd-save').onclick = async () => {
      try { server = await call('PUT', { scope, settings: S, images: { header: S.header.image, logo: S.header.logo, footer: S.footer.image } }); const sc = scope; pickScope(sc); say('Design saved for this company.'); if (opts.onSave) opts.onSave(); } catch (e) { say(e.message, true); }
    };
    $('pd-print').onclick = () => { try { const w = $('pd-frame').contentWindow; w.focus(); w.print(); } catch (e) { say('Could not open the print dialog.', true); } };
    $('pd-pdf').onclick = async () => {
      say('Making the PDF…');
      try {
        const html = core.decorate(base, S, { company: server.company, today: server.today });
        const r = await fetch(`${api()}/print-design/pdf`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ html }) });
        if (!r.ok || !String(r.headers.get('Content-Type')).includes('application/pdf')) { $('pd-print').click(); say('In the print window choose "Save as PDF".'); return; }
        const url = URL.createObjectURL(await r.blob()), a = document.createElement('a');
        a.href = url; a.download = `${String((opts && opts.title) || 'document').replace(/[^A-Za-z0-9._-]+/g, '_')}.pdf`; document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000); say('PDF saved.');
      } catch (e) { say(`The PDF could not be made: ${e.message}`, true); }
    };
    return m;
  }

  async function open(o) {
    opts = o || {};
    try { server = await call('GET'); } catch (e) { window.alert(`Print customisation could not be opened: ${e.message}`); return; }
    const m = shell();
    let html = '';
    try { html = opts.getHtml ? await opts.getHtml() : ''; } catch (e) { html = ''; }
    if (!opts.docType && html) opts.docType = core.detectType(html, '');
    const typeName = (server.types.find((t) => t[0] === opts.docType) || [])[1];
    base = html || core.sampleDocument(typeName || 'Sample document');
    $('pd-title').textContent = opts.title ? `Print — ${opts.title}` : 'Print customisation';
    m.style.display = 'flex';
    pickScope(opts.docType && server.types.some((t) => t[0] === opts.docType) ? opts.docType : 'global');
    say(html ? '' : 'The preview shows a sample page. Open a document and press Print to see it with your design.');
    setTimeout(() => { const s = $('pd-scope'); if (s) s.focus(); }, 50);
  }

  // ------------------------------------------------------------------ any screen of the application
  /** The screen that is open (or the open invoice drawer), as a page of its own with the application's styles, buttons left out. */
  function screenHtml(title) {
    const vis = (e) => e && e.offsetParent !== null && e.getClientRects().length;
    const drawer = [...document.querySelectorAll('.drawer')].find(vis);
    const view = [...document.querySelectorAll('[id^="view-"]')].find((e) => vis(e) && !e.classList.contains('hidden'));
    const el = drawer || view || document.querySelector('main') || document.body;
    const clone = el.cloneNode(true);
    clone.querySelectorAll('button, [data-x], input[type=button], .no-print, script, nav').forEach((n) => n.remove());
    clone.querySelectorAll('input, select, textarea').forEach((n) => { n.setAttribute('value', n.value || ''); if (n.tagName === 'TEXTAREA') n.textContent = n.value; });
    const head = [...document.head.querySelectorAll('link[rel=stylesheet], style')].map((n) => (n.tagName === 'LINK' ? `<link rel="stylesheet" href="${n.href}">` : n.outerHTML)).join('');
    return `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><base href="${document.baseURI}"><title>${esc(title)}</title>${head}<style>@page{size:A4;margin:12mm}html,body{background:#fff!important;color:#111!important;margin:0;padding:0}.hidden{display:none!important}#${el.id || '_'}{display:block!important;position:static!important;max-width:none!important;width:auto!important;box-shadow:none!important}</style></head><body>${clone.outerHTML.replace(/ hidden(?=[ >"])/g, '')}</body></html>`;
  }
  function printScreen() {
    const titleEl = document.querySelector('[id^="view-"]:not(.hidden) h2, [id^="view-"]:not(.hidden) h1');
    const title = (titleEl && titleEl.textContent.trim()) || document.title || 'Screen';
    open({ docType: 'other', title, getHtml: () => screenHtml(title) });
  }
  // every Print of the application's own screens (the Print button, Alt + P, the invoice drawer) goes through the same print window
  const nativePrint = window.print.bind(window);
  window.print = function printWithDesign() { try { printScreen(); } catch (e) { nativePrint(); } };

  window.RREPrintDesign = {
    open,
    printScreen,
    close: () => { if (closeFn) closeFn(); },
    /** A document built in the browser: shown with the company's design, ready to print or save as a PDF. */
    print: (o) => open({ docType: o.docType || core.detectType(o.html || '', ''), title: o.title, getHtml: () => o.html }),
    /** The document exactly as the server made it, without the company's design, so the designer can apply it live. */
    raw: async (url, init) => { const r = await fetch(url, { ...(init || {}), headers: { ...((init && init.headers) || {}), 'X-RRE-Print-Raw': '1' } }); if (!r.ok) throw new Error(`Request failed (${r.status})`); return r.text(); },
  };
})();
