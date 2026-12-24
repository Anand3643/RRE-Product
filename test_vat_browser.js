/** UAE VAT on the real screens (Edge, headless): create a UAE company, invoice, save, print data, return figures, currency. node test_vat_browser.js */
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), { spawn } = require('child_process');
const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Edge not found: skipped.'); process.exit(0); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_vatui_'));
process.env.RRE_DATA_ROOT = path.join(tmp, 'data'); delete process.env.RRE_DATA_DIR;
process.env.RRE_INVENTORY_SEED = '0'; process.env.RRE_BRIDGE_AUTO = '0'; process.env.RRE_ENFORCE_AUTH = '0'; process.env.RRE_DEMO_TRIAL = '0'; process.env.RRE_DEMO_DATA = '0';
const { startServer } = require('./server'); const { initDb } = require('./core/db'); const { runMigrations } = require('./core/migrations');
let passed = 0, failed = 0; const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d}`); failed++; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));
(async () => {
  await initDb(); await runMigrations();
  const srv = await startServer(15500 + Math.floor(Math.random() * 90), '127.0.0.1'); const base = `http://${srv.host}:${srv.port}`;
  const api = async (m, p, b) => (await (await fetch(base + p, { method: m, headers: b ? { 'Content-Type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined })).json()).data;
  await api('POST', '/api/company/update', { name: 'India Home Traders', state: 'Kerala', financial_year_from: '2026-04-01', books_beginning_from: '2026-04-01' });
  const port = 9100 + Math.floor(Math.random() * 300);
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(tmp, 'edge')}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  let target = null; for (let i = 0; i < 50 && !target; i++) { try { target = (await getJson(`http://127.0.0.1:${port}/json/list`)).find((t) => t.type === 'page'); } catch (e) { /* starting */ } if (!target) await wait(300); }
  if (!target) { edge.kill(); console.log('Edge did not start.'); process.exit(1); }
  const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0; const waiting = new Map(), errors = [];
  ws.addEventListener('message', (m) => { const j = JSON.parse(m.data); if (j.id && waiting.has(j.id)) { waiting.get(j.id)(j); waiting.delete(j.id); }
    if (j.method === 'Runtime.exceptionThrown') errors.push(j.params.exceptionDetails.exception?.description || j.params.exceptionDetails.text);
    if (j.method === 'Page.javascriptDialogOpening') ws.send(JSON.stringify({ id: ++id, method: 'Page.handleJavaScriptDialog', params: { accept: true } })); });
  const cdp = (method, params = {}) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (e) => { const r = await cdp('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return r.result?.result?.value; };
  const until = async (e, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(e)) return true; await wait(150); } return false; };
  const type = (sel, v) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const click = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
  const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent || ''`);
  const shot = async (n) => { if (!process.env.RRE_SHOTS) return; const r = await cdp('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(process.env.RRE_SHOTS, n + '.png'), Buffer.from(r.result.data, 'base64')); };
  await cdp('Runtime.enable'); await cdp('Page.enable'); await cdp('Emulation.setFocusEmulationEnabled', { enabled: true }); await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 950, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: base + '/index.html' });

  console.log('\n--- Create a UAE company ---');
  assert(await until("!!document.getElementById('btn-companies') && !!document.getElementById('btn-currency')"), 'the application opens');
  assert(!(await ev("!!document.getElementById('btn-vat')")), 'no VAT button for an Indian company');
  await click('#btn-companies'); await until("!!document.querySelector('#co-form datalist option')");
  await type('#co-name', 'Dubai Screen LLC'); await type('[data-f=country_code]', 'AE'); await until("/Value Added Tax/.test(document.getElementById('co-form').textContent)"); await type('[data-f=business_type]', 'Partnership'); await type('[data-f=address_line1]', 'Office 1, Main Street'); await type('[data-f=address_line2]', 'City Centre'); await type('[data-f=city]', 'Dubai'); await type('[data-f=state]', 'Dubai');
  assert(/AED/.test(await ev("document.querySelector('[data-f=currency_name]').value")) && /Value Added Tax/.test(await text('#co-form')) && !/Tax Configuration Pending/.test(await text('#co-form')), 'UAE shows AED and VAT, with no "not supported" warning');
  for (const [sel, v] of [['#co-user', 'dubai.owner'], ['#co-pass', 'Screen#Pass2026x'], ['#co-pass2', 'Screen#Pass2026x']]) await type(sel, v);
  await click('#co-create'); await until("document.querySelector('#co-form [data-f=review]').style.display !== 'none'"); await click('#co-form [data-f=ok]'); assert(await until("document.getElementById('co-msg').textContent.includes('Created')"), 'the company is created', await ev("document.getElementById('co-msg').textContent"));
  await click('#co-list [data-switch]');
  await wait(2500);
  assert(await until("!!document.getElementById('btn-vat') && document.getElementById('top-company-name').textContent.includes('Dubai')", 30000), 'the UAE company is open and has a VAT button');
  assert(await until("!document.querySelector('main')?.innerText.includes('₹') && document.body.innerText.includes('AED')", 10000), 'the screens show AED, not rupees');
  assert(await ev("![...document.querySelectorAll('button, div')].some((e) => e.getAttribute('onclick') === \"openReport('gst')\" && e.offsetParent)"), 'no Indian GST entry is shown for a UAE company');
  await shot('1-home');

  console.log('\n--- Sales invoice ---');
  await ev("openVoucherScreen('Sales')");
  assert(await until("!!document.getElementById('vatModal') && !document.getElementById('vatModal').classList.contains('hidden') && document.getElementById('vat-type').value === 'Sales'"), 'the Sales key opens the VAT invoice');
  await type('#vat-trn', '100123456700003'); await click('#vat-trn-save'); assert(await until("/TRN saved/.test(document.getElementById('vat-msg').textContent)"), 'TRN saved');
  await type('#vat-new-party', 'Marina Trading LLC'); await click('#vat-add-party');
  assert(await until("document.getElementById('vat-party').selectedOptions[0]?.textContent === 'Marina Trading LLC'"), 'a customer is added and selected');
  await type('#vat-lines [data-k=description]', 'Consulting'); await type('#vat-lines [data-k=price]', '1000');
  assert(await until("/Net AED 1000.00\\s+VAT AED 50.00\\s+Total AED 1050.00/.test(document.getElementById('vat-totals').textContent)"), 'VAT is calculated while typing', await text('#vat-totals'));
  await type('#vat-inclusive', '1'); await type('#vat-lines [data-k=price]', '1050');
  assert(await until("/Net AED 1000.00\\s+VAT AED 50.00\\s+Total AED 1050.00/.test(document.getElementById('vat-totals').textContent)"), 'VAT-inclusive price gives the same figures');
  await shot('2-invoice');
  await click('#vat-save'); assert(await until("/Saved Sales .*total AED 1050.00/.test(document.getElementById('vat-msg').textContent)"), 'the invoice is saved', await text('#vat-msg'));

  console.log('\n--- Purchase, return and saved list ---');
  await type('#vat-type', 'Purchase'); await type('#vat-new-party', 'Deira Supplies'); await click('#vat-add-party');
  await until("document.getElementById('vat-party').selectedOptions[0]?.textContent === 'Deira Supplies'");
  await type('#vat-inclusive', '0'); await type('#vat-lines [data-k=description]', 'Office supplies'); await type('#vat-lines [data-k=price]', '200');
  await click('#vat-save'); assert(await until("/Saved Purchase .*total AED 210.00/.test(document.getElementById('vat-msg').textContent)"), 'the purchase is saved', await text('#vat-msg'));
  await click('#vatModal [data-tab=saved]');
  assert(await until("document.querySelectorAll('#vat-saved [data-print]').length === 2"), 'both invoices are listed');
  await ev("window.__printed = ''; new MutationObserver(() => {}).observe(document.body, { childList: true })");
  await click('#vat-saved [data-print]');
  assert(await until("(document.getElementById('vat-print-frame')?.srcdoc || '').includes('TRN: 100123456700003')"), 'Print builds the invoice with the TRN');
  await click('#vatModal [data-tab=report]'); await type('#vat-from', '2026-01-01'); await click('#vat-run');
  assert(await until("/payable AED 40.00/.test(document.querySelector('#vat-report [data-net-vat]')?.textContent || '')"), 'the VAT return shows 40.00 payable', await text('#vat-report [data-net-vat]'));
  await shot('3-return');
  assert(!errors.length, 'no script errors on the page', errors.slice(0, 2).join(' | '));
  console.log(`\n${passed} passed, ${failed} failed`); edge.kill(); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
