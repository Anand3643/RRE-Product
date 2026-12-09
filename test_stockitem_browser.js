process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * Adding an item from the Stock Summary (and from the Inventory workspace's Stock levels): a clear "+ Add New Item" button, the form with
 * item code and selling price, a 0% GST rate kept, the new item in the list at once and in the item master, duplicates refused.
 * Skips (exit 0) when Edge is not installed.   node test_stockitem_browser.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_stockitemb_'));
process.env.RRE_DATA_DIR = tmp;
for (const k of ['RRE_STT_ENDPOINT', 'RRE_STT_KEY', 'RRE_STT_PROVIDER', 'OPENAI_API_KEY']) delete process.env[k];
const { startServer } = require('./server');
const { initDb, get } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');

let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + String(d).slice(0, 300) + ')' : ''}`); failed++; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));
const num = (s) => Number(String(s || '').replace(/[^\d.-]/g, '')) || 0;

async function main() {
  await initDb(); await runMigrations();
  const srv = await startServer(14400 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  const api = (method, p, token, body) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve(JSON.parse(b || '{}'))); });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  const admin = createSessionToken({ id: 1, username: 'admin', role: 'Owner' });
  await api('POST', '/api/auth/setup', null, { password: 'Setup-Pw-2026!x' }); // the first-run step a person does on a new installation (the fixed test company is one)
  await api('POST', '/api/auth/users', admin, { full_name: 'Drill Admin', username: 'drill.admin', role: 'Owner', password: 'Drill-Pw-2026!', email: 'drill@example.test' });
  let la = (await api('POST', '/api/auth/login', null, { username: 'drill.admin', password: 'Drill-Pw-2026!' })).data;
  if (la.must_change_password) { await api('POST', '/api/auth/change-password', la.token, { current_password: 'Drill-Pw-2026!', new_password: 'Drill-Pw-2027!' }); la = (await api('POST', '/api/auth/login', null, { username: 'drill.admin', password: 'Drill-Pw-2027!' })).data; }

  // ---------------------------------------------------------------- the browser
  const port = 9300 + Math.floor(Math.random() * 500);
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_drill_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
  let target = null;
  for (let i = 0; i < 50 && !target; i++) { try { target = (await getJson(`http://127.0.0.1:${port}/json/list`)).find((t) => t.type === 'page'); } catch (e) { /* starting */ } if (!target) await wait(200); }
  if (!target) { edge.kill(); console.log('Edge did not start: browser test skipped.'); process.exit(0); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0; const waiting = new Map(); const errors = [];
  ws.addEventListener('message', (m) => { const j = JSON.parse(m.data); if (j.id && waiting.has(j.id)) { waiting.get(j.id)(j); waiting.delete(j.id); } if (j.method === 'Runtime.exceptionThrown') errors.push(j.params.exceptionDetails.exception ? j.params.exceptionDetails.exception.description : j.params.exceptionDetails.text); });
  const cdp = (method, params = {}) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); return r.result && r.result.result ? r.result.result.value : undefined; };
  const until = async (expr, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await wait(150); } return false; };
  await cdp('Runtime.enable'); await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: base + '/login.html' }); await wait(700);
  await ev(`localStorage.setItem('tally_user_session', ${JSON.stringify(JSON.stringify({ user: la.user, permissions: la.permissions, token: la.token, remember: true, login_type: la.login_type, home: la.home }))}); sessionStorage.setItem('rre_alive', '1'); true`);
  await cdp('Page.navigate', { url: base + '/index.html' });
  await until("typeof openReport === 'function' && typeof rreDrill === 'function'", 20000);
  await wait(2500);

  const click = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.scrollIntoView({ block: 'center' }); el.click(); return true; })()`);
  const type = (sel, v) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const shown = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); return !!el && !el.classList.contains('hidden') && el.getClientRects().length > 0; })()`);
  await ev("window.__alerts = []; window.alert = (m) => window.__alerts.push(String(m)); true");
  const lastAlert = () => ev('window.__alerts[window.__alerts.length - 1] || ""');
  const items = async () => (await api('GET', '/api/masters/stock-items', admin)).data;
  const listed = (name) => ev(`[...document.querySelectorAll('#stock-tbody tr')].some((r) => r.textContent.includes(${JSON.stringify(name)}))`);

  console.log('\n--- Stock Summary ---');
  await ev("openReport('stock-summary')"); await until("document.querySelectorAll('#stock-tbody tr').length > 0");
  assert(await ev("(() => { const b = document.getElementById('stock-add-item'); return !!b && b.getClientRects().length > 0 && /Add New Item/.test(b.textContent); })()"), 'a visible "+ Add New Item" button is above the item list');
  assert(await ev("[...document.querySelectorAll('#view-stock-summary button')].some((b) => b.textContent.includes('New') && b.getClientRects().length > 0 && b.closest('.bg-\\\\[\\\\#1f3a52\\\\]'))"), 'the header "+ New Item" button is still there');
  await click('#stock-add-item');
  assert(await until("!document.getElementById('createStockModal').classList.contains('hidden')"), 'it opens the item form');
  assert(await ev("['m-item-name','m-item-code','m-item-price','m-item-group','m-item-uom','m-item-hsn','m-item-gst','m-item-opqty','m-item-oprate'].every((id) => !!document.getElementById(id))"), 'the form has name, item code, selling price, group, unit, HSN, GST and opening stock');
  const before = (await items()).length, rows0 = await ev("document.querySelectorAll('#stock-tbody tr').length");
  await type('#m-item-name', 'Delta Seal Kit'); await type('#m-item-code', 'ds-1'); await type('#m-item-price', '120'); await type('#m-item-gst', '0');
  await type('#m-item-hsn', '84149090'); await type('#m-item-opqty', '5'); await type('#m-item-oprate', '80');
  await click('#createStockModal button[type=submit]');
  assert(await until("document.getElementById('createStockModal').classList.contains('hidden')") && /created successfully/.test(await lastAlert()) && /DS-1/.test(await lastAlert()), 'saving shows a success message with the item code', await lastAlert());
  assert(await until("[...document.querySelectorAll('#stock-tbody tr')].some((r) => r.textContent.includes('Delta Seal Kit'))") && await ev("document.querySelectorAll('#stock-tbody tr').length") === rows0 + 1, 'the new item is in the Stock Summary at once (no reopening)');
  const made = (await items()).find((s) => s.name === 'Delta Seal Kit');
  assert((await items()).length === before + 1 && made && made.sku === 'DS-1' && made.standard_price === 120 && made.gst_rate === 0 && made.opening_qty === 5 && made.opening_val === 400, 'it is saved in the item master with its code, price, 0% GST and opening stock', JSON.stringify(made));
  assert(await ev("(() => { const r = [...document.querySelectorAll('#stock-tbody tr')].find((x) => x.textContent.includes('Delta Seal Kit')); return !!r && /5/.test(r.textContent) && /400/.test(r.textContent); })()"), 'its opening quantity and value show in the summary');
  assert(await ev("document.getElementById('m-item-name').value === '' && document.getElementById('m-item-gst').value === '18'"), 'the form is cleared for the next item');
  await click('#stock-add-item'); await type('#m-item-name', 'delta seal kit'); await click('#createStockModal button[type=submit]');
  assert(await until("/already exists/.test(window.__alerts[window.__alerts.length - 1] || '')") && (await items()).length === before + 1, 'the same name again is refused with a message; nothing is added', await lastAlert());
  await ev("closeModal('createStockModal')");
  await click('#stock-add-item'); await type('#m-item-name', 'Epsilon Cap'); await type('#m-item-code', 'DS-1'); await click('#createStockModal button[type=submit]');
  assert(await until("/already used/.test(window.__alerts[window.__alerts.length - 1] || '')") && (await items()).length === before + 1, 'the same item code again is refused');
  await ev("closeModal('createStockModal')");

  console.log('\n--- Inventory workspace: Stock levels ---');
  await ev("RREInventory.open('/products')"); await until("typeof StockPilotInv !== 'undefined' && !!document.querySelector('#sp-app')", 15000);
  await ev("StockPilotInv.go('stock')"); await until("StockPilotInv._state.route === 'stock'"); await wait(1500);
  assert(await shown('#sp-new-stock') && /New item/.test(await ev("document.getElementById('sp-new-stock').textContent")), 'Stock levels has a "+ New item" button');
  await click('#sp-new-stock');
  assert(await until("!!document.querySelector('#sp-app form#f [name=name]')"), 'it opens the item form');
  await ev("(() => { const f = document.querySelector('#sp-app form#f'); f.elements.name.value = 'Zeta Washer'; f.elements.sku.value = 'ZW-9'; f.elements.opening_qty.value = '3'; return true; })()");
  await click('#sp-app form#f button.primary');
  assert(await until("!document.querySelector('#sp-app form#f')", 8000) && (await items()).some((s) => s.name === 'Zeta Washer' && s.sku === 'ZW-9'), 'saving creates the item in the same item master');
  assert(await until("[...document.querySelectorAll('#sp-app table td')].some((t) => t.textContent.includes('Zeta Washer'))", 8000), 'and, holding opening stock, it is in the Stock levels list at once');
  assert(!errors.length, 'no script errors', errors.join(' | '));

  console.log(`\n${passed} passed, ${failed} failed`);
  ws.close(); edge.kill();
}

main().catch((e) => { console.error(e); failed++; }).finally(() => process.exit(failed ? 1 : 0));
