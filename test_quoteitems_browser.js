process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * "+ Add Item" on the quotation screen, on the real screen (headless Microsoft Edge): search by name / item code / part number, add one
 * and several items, create a new item (saved in the item master), live totals, reorder / edit / remove, refused bad quantities and rates,
 * save, reopen and print. Skips (exit 0) when Edge is not installed.   node test_quoteitems_browser.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_qitemb_'));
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
  const units = (await api('GET', '/api/inv/units', admin)).data, cats = (await api('GET', '/api/inv/categories', admin)).data;
  const mkItem = (b) => api('POST', '/api/inv/items', admin, { uom_id: units[0].id, category_id: cats[0].id, ...b });
  await mkItem({ name: 'Alpha Pump', sku: 'AP-100', gst_rate: 18, standard_price: 1000, hsn_code: '8413' });
  await mkItem({ name: 'Beta Gasket', sku: 'BG-200', gst_rate: 12, standard_price: 50 });
  await mkItem({ name: 'Odd Rate Item', sku: 'OR-300', gst_rate: 40, standard_price: 100 });

  const click = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.scrollIntoView({ block: 'center' }); el.click(); return true; })()`);
  const type = (sel, v) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const key = async (k, code, vk) => { for (const t of ['rawKeyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type: t, key: k, code, windowsVirtualKeyCode: vk }); await wait(200); };
  const view = () => ev("(() => { const v = [...document.querySelectorAll('main > section[id^=view-]')].find((s) => !s.classList.contains('hidden')); return v ? v.id : null; })()");
  const shown = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); return !!el && !el.classList.contains('hidden') && el.getClientRects().length > 0; })()`);
  const rows = () => ev("document.querySelectorAll('#qe-items tr').length");
  const names = () => ev("[...document.querySelectorAll('#qe-items .qi-name')].map((e) => e.value).join('|')");
  const field = (n, cls) => ev(`document.querySelectorAll('#qe-items tr')[${n}].querySelector('.${cls}').value`);
  const cell = (n, cls) => ev(`document.querySelectorAll('#qe-items tr')[${n}].querySelector('.${cls}').textContent`);
  const money = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).textContent`).then(num);
  const rowType = (n, cls, v) => type(`#qe-items tr:nth-child(${n + 1}) .${cls}`, v);
  const quotes = async () => (await api('GET', '/api/quotations', admin)).data;
  await ev("window.__alerts = []; window.alert = (m) => window.__alerts.push(String(m)); window.confirm = () => true; true");
  const lastAlert = () => ev('window.__alerts[window.__alerts.length - 1] || ""');
  const search = async (v) => { await type('#qa-search', v); await wait(120); return ev("[...document.querySelectorAll('#qa-list tr[data-id] td:first-child')].map((e) => e.textContent).join('|')"); };

  console.log('\n--- the Add Item button ---');
  await ev('openQuotationEditor()');
  await until("document.getElementById('qe-no').value !== '' && document.querySelectorAll('#qe-items tr').length === 1");
  assert(await ev("(() => { const b = document.getElementById('qe-add-item'); return !!b && b.getClientRects().length > 0 && b.textContent.trim() === '+ Add Item'; })()"), 'a visible "+ Add Item" button is in the item section');
  await type('#qe-customer-name', 'Browser Quote Customer');
  await click('#qe-add-item');
  assert(await until("!document.getElementById('quoteItemModal').classList.contains('hidden')") && await view() === 'view-quotation-editor', 'it opens the item window on the quotation screen (no navigation)');

  console.log('\n--- search by name, item code, part number, HSN ---');
  assert(await search('alpha') === 'Alpha Pump', 'by item name');
  assert(await search('ap-100') === 'Alpha Pump', 'by item code / part number');
  assert(await search('bg-2') === 'Beta Gasket', 'by part of a code');
  assert(await search('8413') === 'Alpha Pump', 'by HSN');
  assert((await search('zzzz-none')) === '' && /No item found/.test(await ev("document.getElementById('qa-list').textContent")), 'nothing found is said clearly, with the way to create the item');
  await key('Escape', 'Escape', 27);
  assert(await view() === 'view-quotation-editor' && !(await shown('#quoteItemModal')), 'Esc closes the window and stays on the quotation');
  await click('#qe-add-item'); await until("!document.getElementById('quoteItemModal').classList.contains('hidden')");

  console.log('\n--- adding one item, then several ---');
  await search('alpha'); await key('Enter', 'Enter', 13);
  assert(await rows() === 1 && await field(0, 'qi-name') === 'Alpha Pump', 'Enter adds the item; the untouched blank line is used (1 line)');
  assert(await field(0, 'qi-code') === 'AP-100' && await field(0, 'qi-uom') === units[0].symbol && await field(0, 'qi-rate') === '1000' && await field(0, 'qi-gst') === '18' && await field(0, 'qi-hsn') === '8413' && await field(0, 'qi-qty') === '1', 'its code, unit, rate, GST, HSN and quantity 1 are filled in');
  await search('beta'); await click('#qa-list tr[data-id]');
  assert(await rows() === 2 && await field(1, 'qi-name') === 'Beta Gasket' && await shown('#quoteItemModal'), 'clicking a result adds a second line and the window stays open for more');
  await search('odd rate'); await click('#qa-list tr[data-id]');
  assert(await rows() === 3 && await field(2, 'qi-gst') === '40', 'an item with an unusual GST rate (40%) keeps it');

  console.log('\n--- creating a new item from the quotation ---');
  await type('#qa-search', 'Gamma Valve'); await click('#qa-new-toggle');
  assert(await shown('#qa-new') && await ev("document.getElementById('qa-name').value") === 'Gamma Valve', 'the new-item form opens with the searched name');
  await type('#qa-code', 'GV-300'); await type('#qa-hsn', '8481'); await type('#qa-gst', '5'); await type('#qa-price', '200'); await type('#qa-desc', 'Bronze valve');
  await click('#qa-save');
  assert(await until("document.querySelectorAll('#qe-items tr').length === 4") && await field(3, 'qi-name') === 'Gamma Valve' && await field(3, 'qi-code') === 'GV-300' && await field(3, 'qi-rate') === '200' && await field(3, 'qi-gst') === '5', 'Save item & add: the new item is on the quotation as a line');
  const gamma = (await api('GET', '/api/masters/stock-items', admin)).data.find((s) => s.name === 'Gamma Valve');
  assert(gamma && gamma.sku === 'GV-300' && gamma.hsn_code === '8481' && gamma.standard_price === 200 && gamma.description === 'Bronze valve', 'it is saved in the real item master (stock items list)');
  assert(await ev("[...document.querySelectorAll('#qe-items tr')[0].querySelectorAll('.qi-stock option')].some((o) => o.textContent === 'Gamma Valve')"), 'and is available in the item list of the other lines');
  await click('#qa-new-toggle'); await type('#qa-name', 'gamma valve'); await click('#qa-save');
  assert(await until("/already exists/.test(document.getElementById('qa-msg').textContent)") && await rows() === 4, 'creating the same item again is refused with a message, nothing is added');
  await click('#quoteItemModal [data-close].ml-auto');
  assert(!(await shown('#quoteItemModal')) && await view() === 'view-quotation-editor', 'Done closes the window');
  await rowType(2, 'qi-qty', '1');

  console.log('\n--- live calculations ---');
  await rowType(0, 'qi-qty', '2');
  assert(num(await cell(0, 'qi-amount')) === 2000 && num(await cell(0, 'qi-tax')) === 360 && num(await cell(0, 'qi-total')) === 2360, 'line 1: 2 x 1,000 = 2,000, GST 360, total 2,360');
  assert(await money('#qe-subtotal') === 2350 && await money('#qe-total') === 2766, 'subtotal 2,350 and grand total 2,766 (GST 416) follow the lines', `${await money('#qe-subtotal')} / ${await money('#qe-total')}`);
  await rowType(0, 'qi-disc', '10');
  assert(num(await cell(0, 'qi-amount')) === 1800 && await money('#qe-subtotal') === 2150 && await money('#qe-total') === 2150 + 324 + 6 + 40 + 10, 'a 10% line discount lowers the line, subtotal and total at once');
  await rowType(0, 'qi-disc', '0');

  console.log('\n--- reorder, edit, remove ---');
  await click('#qe-items tr:nth-child(1) .qi-down');
  assert(await names() === 'Beta Gasket|Alpha Pump|Odd Rate Item|Gamma Valve', 'move down');
  await click('#qe-items tr:nth-child(4) .qi-up');
  assert(await names() === 'Beta Gasket|Alpha Pump|Gamma Valve|Odd Rate Item', 'move up');
  await click('#qe-items tr:nth-child(4) .qi-del');
  assert(await rows() === 3 && await names() === 'Beta Gasket|Alpha Pump|Gamma Valve' && await money('#qe-total') === 2350 - 100 + 360 + 6 + 10 + 0 - 0 + 0 || await money('#qe-total') === 2706, 'removing a line updates the totals', await money('#qe-total'));

  console.log('\n--- invalid quantities and rates are not accepted ---');
  const submit = async () => { await click('#qe-form button[data-status="Draft"]'); await wait(700); };
  // the browser's own field check (min / max on the number boxes) stops most bad values first; otherwise the screen's message does
  const stopped = async (re) => (/./.test(await lastAlert()) ? re.test(await lastAlert()) : await ev("!document.getElementById('qe-form').checkValidity()")) && (await quotes()).length === 0;
  await rowType(1, 'qi-qty', '0'); await submit();
  assert(await stopped(/quantity/), 'quantity 0: not accepted, nothing saved', await lastAlert());
  await rowType(1, 'qi-qty', '-3'); await submit();
  assert(await stopped(/quantity/), 'negative quantity not accepted');
  await rowType(1, 'qi-qty', '2'); await rowType(1, 'qi-rate', '-10'); await submit();
  assert(await stopped(/rate/), 'negative rate not accepted');
  await rowType(1, 'qi-rate', '1000'); await rowType(1, 'qi-disc', '150'); await submit();
  assert(await stopped(/discount/), 'discount over 100% not accepted');
  await rowType(1, 'qi-disc', '0');

  console.log('\n--- save, reopen, edit, print, delete ---');
  await submit();
  const saved = await quotes();
  assert(saved.length === 1 && await until("!document.getElementById('quoteDetailModal').classList.contains('hidden')"), 'the quotation is saved and its details window opens');
  const q = (await api('GET', '/api/quotations/' + saved[0].id, admin)).data;
  assert(q.items.map((i) => i.item_name).join('|') === 'Beta Gasket|Alpha Pump|Gamma Valve' && q.items.map((i) => i.item_code).join() === 'BG-200,AP-100,GV-300', 'all lines are stored in the database in the screen order, with their codes');
  assert(q.items[1].quantity === 2 && q.items[1].rate === 1000 && q.total === Math.round(50 + 2000 + 200 + 6 + 360 + 10), 'with quantity, rate and the right total', JSON.stringify([q.items[1], q.total]));
  assert((await ev("document.getElementById('qd-items').textContent")).includes('GV-300'), 'the details window lists the lines with their codes');
  await ev('closeModal("quoteDetailModal")'); await ev(`openQuotationEditor(${q.id})`);
  await until("document.querySelectorAll('#qe-items tr').length === 3");
  assert(await names() === 'Beta Gasket|Alpha Pump|Gamma Valve' && await field(1, 'qi-qty') === '2' && await field(1, 'qi-code') === 'AP-100' && await field(2, 'qi-uom') === units[0].symbol, 'reopened for editing: every line, quantity, code and unit is back');
  await click('#qe-add-item'); await search('odd'); await click('#qa-list tr[data-id]'); await click('#quoteItemModal [data-close].ml-auto');
  await rowType(0, 'qi-qty', '4'); await click('#qe-items tr:nth-child(3) .qi-del');
  await submit();
  const q2 = (await api('GET', '/api/quotations/' + q.id, admin)).data;
  assert(q2.items.map((i) => i.item_name).join('|') === 'Beta Gasket|Alpha Pump|Odd Rate Item' && q2.items[0].quantity === 4 && q2.items[2].gst_rate === 40, 'an edit (add one, change one, remove one) is saved', q2.items.map((i) => i.item_name).join('|'));
  const html = await new Promise((res) => http.get(`${base}/api/documents/quotation/${q.id}`, { headers: { Authorization: 'Bearer ' + admin } }, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => res(b)); }));
  console.log(html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 900), q2.total);
  const missing = ['Beta Gasket', 'BG-200', 'Alpha Pump', 'AP-100', 'Odd Rate Item', 'OR-300', '40%', Number(q2.total).toLocaleString('en-IN', { minimumFractionDigits: 2 })].filter((t) => !html.includes(t));
  assert(['Beta Gasket', 'BG-200', 'Alpha Pump', 'AP-100', 'Odd Rate Item', 'OR-300', '40%'].every((t) => html.includes(t)) && html.includes(Number(q2.total).toLocaleString('en-IN', { minimumFractionDigits: 2 })), 'the printed quotation shows every line with code, GST and the total', 'missing: ' + missing.join(', '));
  await ev(`openQuoteDetail(${q.id})`); await until("!document.getElementById('quoteDetailModal').classList.contains('hidden')");
  await ev("quoteAction('delete')"); await wait(800);
  assert((await quotes()).length === 0 && (await ev("document.getElementById('quoteDetailModal').classList.contains('hidden')")), 'delete removes the quotation and its lines');
  assert(!errors.length, 'no script errors', errors.join(' | '));

  console.log(`\n${passed} passed, ${failed} failed`);
  ws.close(); edge.kill();
}

main().catch((e) => { console.error(e); failed++; }).finally(() => process.exit(failed ? 1 : 0));
