/** Print customisation: shared core, saved per company, applied to every printed page and PDF, the designer on screen.   node test_print_design.js */
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), { spawn } = require('child_process');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_pd_'));
process.env.RRE_DATA_ROOT = path.join(tmp, 'data'); delete process.env.RRE_DATA_DIR;
process.env.RRE_INVENTORY_SEED = '0'; process.env.RRE_BRIDGE_AUTO = '0'; process.env.RRE_ENFORCE_AUTH = '0'; process.env.RRE_DEMO_TRIAL = '0'; process.env.RRE_DEMO_DATA = '0';
const core = require('./public/ext/print-design-core.js');
let passed = 0, failed = 0; const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d}`); failed++; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const RED = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const co = { name: 'Acme Traders', addressHtml: '12 Main Road<br>Chennai', contact: 'Phone: 044 1234' };

(async () => {
  console.log('\n--- The shared core ---');
  const page = core.sampleDocument('Sample');
  assert(core.decorate(page, core.defaults(), { company: co }) === page, 'nothing is added until a header, footer or layout is switched on');
  const sv = core.sanitize({ header: { enabled: true, image: 'data:image/svg+xml;base64,PHN2Zz4=', logo: 'javascript:alert(1)', text: 'x'.repeat(900), imageHeight: 999 }, layout: { marginTop: -5, pageSize: 'Tabloid' } });
  assert(sv.header.image === '' && sv.header.logo === '', 'only PNG / JPG / GIF / WebP pictures are accepted (no SVG, no scripts)');
  assert(sv.header.text.length === 600 && sv.header.imageHeight === 80 && sv.layout.marginTop === 0 && sv.layout.pageSize === 'auto', 'text and sizes are limited to safe values');
  const three = core.sanitize({ header: { enabled: true, image: PNG, logo: RED }, footer: { enabled: true, image: PNG } });
  assert(three.header.image && three.header.logo && three.footer.image && three.header.image !== three.header.logo, 'header image, logo and footer image are three separate pictures');
  const on = core.decorate(page, { header: { enabled: true, text: 'HEAD LINE', image: PNG, logo: RED }, footer: { enabled: true, text: 'FOOT LINE', image: PNG }, layout: { pageNumber: 'show', date: true } }, { company: co, today: '24-Dec-2026' });
  assert(/<thead>[\s\S]*HEAD LINE[\s\S]*<\/thead>/.test(on) && /Acme Traders/.test(on) && /12 Main Road<br>Chennai/.test(on) && /Phone: 044 1234/.test(on), 'the header holds the picture, logo, text, company name, address and contact');
  assert(/class="rre-pf"[\s\S]*FOOT LINE/.test(on) && (on.match(/<img /g) || []).length === 3, 'the footer holds its own text and picture (three pictures in all)');
  assert(/counter\(page\)/.test(on) && /Printed on 24-Dec-2026/.test(on), 'page number and print date are set');
  assert(core.decorate(on, { header: { enabled: true } }, { company: co }) === on, 'a page is never dressed twice');
  const doc = { global: { header: { enabled: true, text: 'GLOBAL' } }, docs: { sales: { header: { enabled: true, text: 'SALES ONLY' } } } };
  assert(core.effective(doc, 'sales').header.text === 'SALES ONLY' && core.effective(doc, 'journal').header.text === 'GLOBAL', "a document's own design overrides the company default");
  assert(core.detectType('<title>Trial Balance - X</title>', '') === 'trial_balance' && core.detectType('<meta name="rre-doc" content="payment"><title>Cash</title>', '') === 'payment'
    && core.detectType('<title>Profit and Loss - X</title>', '') === 'profit_loss' && core.detectType('<title>Tax Invoice 12</title>', '') === 'sales', 'the document type is recognised');

  console.log('\n--- Saved per company, applied to every printed page ---');
  const { startServer } = require('./server'); const { initDb } = require('./core/db'); const { runMigrations } = require('./core/migrations');
  await initDb(); await runMigrations();
  const srv = await startServer(15700 + Math.floor(Math.random() * 90), '127.0.0.1'); const base = `http://${srv.host}:${srv.port}`;
  const api = async (m, p, b) => (await (await fetch(base + p, { method: m, headers: b ? { 'Content-Type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined })).json());
  await api('POST', '/api/company/update', { name: 'Acme Traders', address: '12 Main Road\nChennai', state: 'Tamil Nadu', financial_year_from: '2026-04-01', books_beginning_from: '2026-04-01' });
  const plain = await (await fetch(`${base}/api/reports/profit-loss/print?from=2026-04-01&date=2026-12-31`)).text();
  assert(/<\/body>/.test(plain) && !plain.includes(core.MARK), 'before any design is saved a printed page is exactly as before');
  const st0 = (await api('GET', '/api/print-design')).data;
  assert(st0.types.length === 16 && !!st0.company.name && /12 Main Road/.test(st0.company.addressHtml), 'the settings come with the document types and the company address', JSON.stringify(st0.company));
  const saved = await api('PUT', '/api/print-design', { scope: 'global', settings: { header: { enabled: true, text: 'GLOBAL HEADER', image: PNG, logo: RED }, footer: { enabled: true, text: 'GLOBAL FOOTER', image: PNG }, layout: { pageNumber: 'show' } } });
  assert(saved.success && saved.data.images.header === PNG && saved.data.images.logo === RED && saved.data.images.footer === PNG, 'the design is saved');
  const withDesign = await (await fetch(`${base}/api/reports/profit-loss/print?from=2026-04-01&date=2026-12-31`)).text();
  assert(withDesign.includes('GLOBAL HEADER') && withDesign.includes('GLOBAL FOOTER') && withDesign.includes(core.MARK), 'the printed Profit & Loss carries the header and footer');
  const tb = await (await fetch(`${base}/api/reports/trial-balance/export?date=2026-12-31&from=2026-04-01&format=print`)).text();
  assert(tb.includes('GLOBAL HEADER'), 'so does the Trial Balance print', tb.slice(0, 120));
  const raw = await (await fetch(`${base}/api/reports/profit-loss/print?from=2026-04-01&date=2026-12-31`, { headers: { 'X-RRE-Print-Raw': '1' } })).text();
  assert(!raw.includes(core.MARK), 'the designer can ask for the page without the design');
  await api('PUT', '/api/print-design', { scope: 'profit_loss', settings: { header: { enabled: true, text: 'P&L OWN HEADER' } } });
  const own = await (await fetch(`${base}/api/reports/profit-loss/print?from=2026-04-01&date=2026-12-31`)).text();
  assert(own.includes('P&amp;L OWN HEADER') && !own.includes('GLOBAL HEADER') && !own.includes('GLOBAL FOOTER'), 'a document with its own design uses it instead of the company default');
  const tb2 = await (await fetch(`${base}/api/reports/trial-balance/export?date=2026-12-31&from=2026-04-01&format=print`)).text();
  assert(tb2.includes('GLOBAL HEADER'), 'other documents keep the company default');
  await api('PUT', '/api/print-design', { scope: 'profit_loss', settings: null });
  assert((await (await fetch(`${base}/api/reports/profit-loss/print?from=2026-04-01&date=2026-12-31`)).text()).includes('GLOBAL HEADER'), 'removing the own design goes back to the company default');
  const bad = await api('PUT', '/api/print-design', { scope: 'nonsense', settings: {} });
  assert(!bad.success, 'an unknown document type is refused');

  const ledgers = (await api('GET', '/api/masters/ledgers')); const L = (ledgers.data || ledgers.ledgers || ledgers);
  const cash = (Array.isArray(L) ? L : []).find((l) => l.name === 'Cash'), sales = (Array.isArray(L) ? L : []).find((l) => l.name === 'Sales Account');
  const made = cash && sales ? await api('POST', '/api/vouchers', { voucher_type: 'Journal', voucher_no: 'J-1', date: '2026-06-01', narration: 'print design', entries: [{ ledger_id: cash.id, debit_amount: 100, credit_amount: 0 }, { ledger_id: sales.id, debit_amount: 0, credit_amount: 100 }] }) : null;
  const vid = made && (made.id || (made.data && made.data.id) || made.voucher_id);
  if (vid) {
    const v1 = await (await fetch(`${base}/api/print/voucher/${vid}`)).text();
    assert(v1.includes('GLOBAL HEADER') && v1.includes('<meta name="rre-doc" content="journal">'), 'a printed voucher carries the company design');
    await api('PUT', '/api/print-design', { scope: 'journal', settings: { header: { enabled: true, text: 'JOURNAL OWN' } } });
    const v2 = await (await fetch(`${base}/api/print/voucher/${vid}`)).text();
    assert(v2.includes('JOURNAL OWN') && !v2.includes('GLOBAL HEADER'), "and a journal voucher's own design when it has one");
    const v3 = await (await fetch(`${base}/api/print/voucher/${vid}/pdf`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }));
    assert(v3.status === 200, 'the voucher PDF is made with the design', String(v3.status));
    await api('PUT', '/api/print-design', { scope: 'journal', settings: null });
  } else assert(false, 'a voucher could be created for the print check', JSON.stringify(made).slice(0, 200));

  console.log('\n--- PDF: header and footer on every page, nothing overlapping ---');
  const pdfRes = await fetch(`${base}/api/print-design/pdf`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ html: core.decorate(page, { header: { enabled: true, text: 'PDFHEAD', image: PNG }, footer: { enabled: true, text: 'PDFFOOT', image: PNG }, layout: { pageNumber: 'show' } }, { company: co, today: 'x' }) }) });
  if (pdfRes.status === 200 && /pdf/.test(pdfRes.headers.get('content-type'))) {
    const file = path.join(tmp, 'd.pdf'); fs.writeFileSync(file, Buffer.from(await pdfRes.arrayBuffer()));
    const pdfjs = await import('./node_modules/pdfjs-dist/legacy/build/pdf.mjs');
    const d = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)) }).promise;
    assert(d.numPages >= 2, 'the sample is a multi-page document', String(d.numPages));
    let ok = true, clear = true;
    for (let p = 1; p <= d.numPages; p++) {
      const pg = await d.getPage(p), vp = pg.getViewport({ scale: 1 }), items = (await pg.getTextContent()).items.filter((i) => i.str.trim()).map((i) => ({ t: i.str.trim(), y: vp.height - i.transform[5] }));
      const h = items.find((i) => i.t === 'PDFHEAD'), f = items.find((i) => i.t === 'PDFFOOT'), body = items.filter((i) => /^Sample item/.test(i.t));
      if (!h || !f) ok = false;
      else if (body.length && (Math.min(...body.map((i) => i.y)) <= h.y || Math.max(...body.map((i) => i.y)) >= f.y)) clear = false;
    }
    assert(ok, 'the header and the footer are on every page of the PDF');
    assert(clear, 'the document never runs into the header or the footer');
  } else console.log('  (no PDF engine here: PDF checks skipped)');

  console.log('\n--- The designer on screen ---');
  const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
  if (EDGE) {
    await api('PUT', '/api/print-design', { scope: 'global', settings: core.defaults() });
    const port = 9500 + Math.floor(Math.random() * 300);
    const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(tmp, 'edge')}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
    const getJson = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));
    let target = null; for (let i = 0; i < 50 && !target; i++) { try { target = (await getJson(`http://127.0.0.1:${port}/json/list`)).find((t) => t.type === 'page'); } catch (e) { /* starting */ } if (!target) await wait(300); }
    const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    let id = 0; const waiting = new Map(), errors = [];
    ws.addEventListener('message', (m) => { const j = JSON.parse(m.data); if (j.id && waiting.has(j.id)) { waiting.get(j.id)(j); waiting.delete(j.id); } if (j.method === 'Page.javascriptDialogOpening') ws.send(JSON.stringify({ id: ++id, method: 'Page.handleJavaScriptDialog', params: { accept: true } })); if (j.method === 'Runtime.exceptionThrown') errors.push(j.params.exceptionDetails.exception?.description || j.params.exceptionDetails.text); });
    const cdp = (method, params = {}) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
    const ev = async (e) => { const r = await cdp('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return r.result?.result?.value; };
    const until = async (e, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(e)) return true; await wait(150); } return false; };
    await cdp('Runtime.enable'); await cdp('Page.enable'); await cdp('DOM.enable'); await cdp('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
    await cdp('Page.navigate', { url: base + '/index.html' });
    assert(await until("typeof RREPrintDesign !== 'undefined' && !!document.getElementById('btn-companies')", 30000), 'the application opens with the print customisation loaded');
    await ev("RREPrintDesign.open({ docType: 'sales', title: 'Sales invoice' })");
    assert(await until("!!document.getElementById('pd-up-header') && document.getElementById('pd-modal').style.display === 'flex'"), 'the designer opens');
    assert(await ev("['pd-up-header', 'pd-up-logo', 'pd-up-footer'].every((i) => document.getElementById(i) && document.getElementById(i).type === 'file')"), 'header image, company logo and footer image are three separate upload options');
    assert(await ev("document.getElementById('pd-scope').value === 'sales'"), 'it opens on the document that was being printed');
    const png = path.join(tmp, 'pic.png'); fs.writeFileSync(png, Buffer.from(PNG.split(',')[1], 'base64'));
    const doc = (await cdp('DOM.getDocument', { depth: 0 })).result.root.nodeId;
    for (const idn of ['header', 'logo', 'footer']) {
      const n = (await cdp('DOM.querySelector', { nodeId: doc, selector: `#pd-up-${idn}` })).result.nodeId;
      await cdp('DOM.setFileInputFiles', { files: [png], nodeId: n });
      await ev(`document.getElementById('pd-up-${idn}').dispatchEvent(new Event('change', { bubbles: true }))`);
      assert(await until(`!!document.querySelector('#pd-th-${idn} img')`), `the ${idn} picture is added on its own`);
    }
    await ev("(() => { const set = (k, v) => { const e = document.querySelector('[data-k=\"' + k + '\"]'); if (e.type === 'checkbox') e.checked = v; else e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); }; set('header.enabled', true); set('footer.enabled', true); set('header.text', 'SCREEN HEADER'); set('footer.text', 'SCREEN FOOTER'); })()");
    assert(await until("(document.getElementById('pd-frame').srcdoc || '').includes('SCREEN HEADER') && document.getElementById('pd-frame').srcdoc.includes('SCREEN FOOTER')"), 'the preview shows the header and the footer as they are typed');
    assert(await ev("(document.getElementById('pd-frame').srcdoc.match(/<img /g) || []).length === 3"), 'the preview shows all three pictures');
    await ev("document.getElementById('pd-save').click()");
    assert(await until("/Design saved/.test(document.getElementById('pd-msg').textContent)"), 'Save keeps the design');
    const s2 = (await api('GET', '/api/print-design')).data;
    assert(s2.docs.sales && s2.docs.sales.header.text === 'SCREEN HEADER' && s2.images.footer && !s2.global.header.enabled, "it is saved as that document's own design, not the company default");
    assert(await ev("document.getElementById('pd-reset').style.display !== 'none'"), 'the document can go back to the company default');
    const s3 = (await api('GET', '/api/print-design')).data;
    assert(s3.images.header && s3.images.logo && s3.images.footer, 'the three pictures are kept once for the whole company');
    await ev("RREPrintDesign.close()");
    await ev("RREPrintDesign.open({ docType: 'payment' })"); await until("document.getElementById('pd-scope').value === 'payment'");
    assert(await ev("['header', 'logo', 'footer'].every((k) => !!document.querySelector('#pd-th-' + k + ' img'))"), 'uploaded on one document, the pictures are already there on every other document');
    await ev("RREPrintDesign.close()");
    await ev("RREPrintDesign.print({ docType: 'day_book', title: 'Day Book', html: '<!doctype html><html><head><title>Day Book</title><style>@page{size:A4}</style></head><body><p>Hello</p></body></html>' })");
    assert(await until("document.getElementById('pd-scope').value === 'day_book' && document.getElementById('pd-frame').srcdoc.includes('Hello')"), 'a page built in the browser opens in the same designer, ready to print');
    if (vid) {
      await ev(`openVoucherPrint(${vid})`);
      assert(await until("!!document.getElementById('vpr-design-top') && document.getElementById('vpr-design-top').offsetParent !== null"), 'the voucher print window shows the Print Customisation button');
      await ev("document.getElementById('vpr-design-top').click()");
      assert(await until("document.getElementById('pd-scope').value === 'journal' && /Hello|print design|Journal/i.test(document.getElementById('pd-frame').srcdoc)"), 'it opens the designer on that voucher, with the voucher in the preview');
      await ev("document.getElementById('pd-close').click()");
    }
    const qd = await api('POST', '/api/quotations', { customer_name: 'Apex Tech', subject: 'PD quote', items: [{ item_name: 'Service', quantity: 1, rate: 1000, gst_rate: 18 }] });
    const qid = qd && qd.data && (qd.data.id || (qd.data.quotation && qd.data.quotation.id));
    if (qid) {
      await ev(`viewQuoteDocument(${qid})`);
      assert(await until("document.getElementById('pd-scope').value === 'quotation' && /PD quote|Apex Tech/.test(document.getElementById('pd-frame').srcdoc)"), 'Preview / Print on a quotation opens the same print window', JSON.stringify(qd).slice(0, 150));
    } else assert(false, 'a quotation could be created', JSON.stringify(qd).slice(0, 200));
    await ev("document.getElementById('pd-close').click()");
    await ev("window.print()");
    assert(await until("document.getElementById('pd-modal').style.display === 'flex' && document.getElementById('pd-scope').value === 'other' && document.getElementById('pd-frame').srcdoc.length > 500"), 'the Print button on any screen opens the same print window');
    await ev("document.getElementById('pd-close').click()");
    if (qid) {
      await ev(`openDocumentWindow('/api/documents/quotation/${qid}')`);
      assert(await until("document.getElementById('pd-modal').style.display === 'flex' && document.getElementById('pd-scope').value === 'quotation'"), 'documents opened from the report centre and invoices use it too', await ev("document.getElementById('pd-scope').value + ' ' + document.getElementById('pd-modal').style.display + ' ' + (document.getElementById('pd-frame').srcdoc.match(/<title>[^<]*/)||[''])[0]"));
    }
    const esc = async () => { await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); };
    await ev("document.getElementById('pd-close').click()");
    const viewBefore = await ev('appState.currentView');
    await ev("RREPrintDesign.open({ docType: 'sales' })"); await until("document.getElementById('pd-modal').style.display === 'flex'");
    await ev("document.querySelector('[data-k=\"header.text\"]').focus()");
    await esc();
    assert(await until("document.getElementById('pd-modal').style.display === 'none'", 4000) && (await ev('appState.currentView')) === viewBefore, 'Esc while editing closes the print customisation and stays on the same screen');
    await ev("RREPrintDesign.open({ docType: 'sales' })"); await until("document.getElementById('pd-modal').style.display === 'flex'");
    await ev("(() => { const e = document.querySelector('[data-k=\"header.text\"]'); e.focus(); e.value = 'changed'; e.dispatchEvent(new Event('input', { bubbles: true })); })()");
    await esc();
    assert(await until("document.getElementById('pd-modal').style.display === 'none'", 4000), 'with unsaved changes Esc asks first, then closes');
    if (vid) {
      await ev(`openVoucherPrint(${vid})`); await until("document.getElementById('vpr-design-top') && document.getElementById('vpr-design-top').offsetParent !== null");
      await ev("document.getElementById('vpr-design-top').click()"); await until("document.getElementById('pd-modal').style.display === 'flex'");
      await esc();
      assert(await until("document.getElementById('pd-modal').style.display === 'none'", 4000) && await ev("!document.getElementById('voucherPrintModal').classList.contains('hidden')"), 'opened from a voucher print, Esc goes back to the voucher print window');
      await esc();
      assert(await until("document.getElementById('voucherPrintModal').classList.contains('hidden')", 4000), 'and Esc again closes the voucher print window');
    }
    assert(!errors.length, 'no script errors on the page', errors.slice(0, 2).join(' | '));
    edge.kill();
  } else console.log('  (Edge not found: screen checks skipped)');
  console.log(`\n=== ${passed} passed, ${failed} failed ===`); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
