/** Currency settings screen and country box on the real screens (Edge, headless). node test_currency_browser.js */
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), { spawn } = require('child_process');
const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Edge not found: skipped.'); process.exit(0); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_curui_'));
process.env.RRE_DATA_ROOT = path.join(tmp, 'data'); delete process.env.RRE_DATA_DIR; // several companies, as installed
process.env.RRE_INVENTORY_SEED = '0'; process.env.RRE_BRIDGE_AUTO = '0'; process.env.RRE_ENFORCE_AUTH = '0'; process.env.RRE_DEMO_TRIAL = '0'; process.env.RRE_DEMO_DATA = '0';
const { startServer } = require('./server'); const { initDb } = require('./core/db'); const { runMigrations } = require('./core/migrations');
let passed = 0, failed = 0; const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d}`); failed++; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));
(async () => {
  await initDb(); await runMigrations();
  const srv = await startServer(15400 + Math.floor(Math.random() * 90), '127.0.0.1'); const base = `http://${srv.host}:${srv.port}`;
  const port = 9400 + Math.floor(Math.random() * 300);
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(tmp, 'edge')}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  let target = null; for (let i = 0; i < 50 && !target; i++) { try { target = (await getJson(`http://127.0.0.1:${port}/json/list`)).find((t) => t.type === 'page'); } catch (e) { /* starting */ } if (!target) await wait(300); }
  if (!target) { edge.kill(); console.log('Edge did not start.'); process.exit(1); }
  const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0; const waiting = new Map(), errors = [];
  ws.addEventListener('message', (m) => { const j = JSON.parse(m.data); if (j.id && waiting.has(j.id)) { waiting.get(j.id)(j); waiting.delete(j.id); } if (j.method === 'Runtime.exceptionThrown') errors.push(j.params.exceptionDetails.exception?.description || j.params.exceptionDetails.text); });
  const cdp = (method, params = {}) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (e) => { const r = await cdp('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return r.result?.result?.value; };
  const until = async (e, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(e)) return true; await wait(150); } return false; };
  const type = (sel, v) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const click = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
  const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent || ''`);
  const shot = async (n) => { if (!process.env.RRE_SHOTS) return; const r = await cdp('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(process.env.RRE_SHOTS, n + '.png'), Buffer.from(r.result.data, 'base64')); };
  await cdp('Runtime.enable'); await cdp('Page.enable'); await cdp('Emulation.setFocusEmulationEnabled', { enabled: true }); // headless pages have no focus otherwise await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 950, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: base + '/index.html' });

  console.log('\n--- First start: create your company ---');
  assert(await until("!!document.querySelector('#welcome-country [data-country]')"), 'the welcome screen has the country box');
  assert(await ev("document.querySelector('#welcome-country [data-country]').list.options.length > 190"), 'with a searchable list of countries');
  assert(/INR/.test(await text('#welcome-country [data-info]')), 'India is preselected with INR');
  await ev("document.querySelector('#welcome-country [data-country]').focus()");
  assert(await ev("document.querySelector('#welcome-country [data-country]').value === ''"), 'clicking the box empties it, so every country is listed');
  await ev("document.querySelector('#welcome-country [data-country]').blur()");
  assert(await ev("document.querySelector('#welcome-country [data-country]').value === 'India'"), 'leaving it without choosing keeps India');
  await type('#welcome-country [data-country]', 'Japan');
  assert(/JPY/.test(await text('#welcome-country [data-info]')) && await ev("document.querySelector('#welcome-form [name=gstin]').closest('label').classList.contains('hidden') && !document.querySelector('#welcome-country [data-warn]').classList.contains('hidden')"), 'another country shows its currency, hides GSTIN and warns');
  await shot('1-welcome');
  await type('#welcome-country [data-country]', 'India');
  await type('#welcome-form [name=name]', 'Screen Test Traders'); await type('#welcome-form [name=state]', 'Kerala');
  await click('#welcome-save');
  assert(await until("!document.getElementById('welcomeModal') && !!document.getElementById('btn-currency') && document.getElementById('top-company-name').textContent.includes('Screen Test')", 30000), 'the company is created');

  assert(await ev("document.getElementById('btn-currency').textContent === '¤ Currencies' && document.getElementById('top-company-number').textContent === '(No: 100000)'"), 'the top bar shows the company number once and the Currencies button');
  console.log('\n--- A company in another country ---');
  await click('#btn-companies');
  assert(await until("!!document.querySelector('#co-form datalist option')"), 'the Companies window has the country box');
  await type('#co-name', 'Boston Test LLC'); await type('[data-f=country_code]', 'US'); await until("/Sales tax/.test(document.getElementById('co-form').textContent)"); await type('[data-f=business_type]', 'Partnership'); await type('[data-f=address_line1]', 'Office 1, Main Street'); await type('[data-f=address_line2]', 'City Centre'); await type('[data-f=city]', 'Boston'); await type('[data-f=state]', 'Massachusetts'); await type('[data-f=pin_code]', '02108');
  assert(/USD/.test(await ev("document.querySelector('[data-f=currency_name]').value")) && /Tax Configuration Pending/.test(await text('#co-form')) && (await ev("document.querySelector('[data-f=date_format]').value")) === 'MM/DD/YYYY', 'USD, an honest "tax not available" note and the US date format are filled in');
  await shot('2-company');
  for (const [sel, v] of [['#co-user', 'boston.owner'], ['#co-pass', 'Screen#Pass2026x'], ['#co-pass2', 'Screen#Pass2026x']]) await type(sel, v);
  await click('#co-create'); await until("document.querySelector('#co-form [data-f=review]').style.display !== 'none'"); await click('#co-form [data-f=ok]');
  assert(await until("document.getElementById('co-msg').textContent.includes('Created')"), 'the US company is created');
  await click('#co-close');

  console.log('\n--- Currency settings ---');
  await click('#btn-currency');
  assert(await until("document.getElementById('cur-base')?.value === 'INR'"), 'shows INR as the base currency');
  await click('#cur-on'); assert(await until("!document.getElementById('cur-more').classList.contains('hidden')"), 'multi-currency can be switched on');
  await type('#cur-add-code', 'USD'); await click('#cur-add');
  assert(await until("document.getElementById('cur-code').value === 'USD'"), 'USD is added');
  await type('#cur-rate', '85'); await click('#cur-save');
  assert(await until("document.getElementById('cur-history').textContent.includes('85')"), 'the rate appears in the history');
  await type('#cur-amount', '1000'); await click('#cur-convert');
  assert(await until("document.getElementById('cur-result').textContent.includes('INR 85000.00')"), 'USD 1000 converts to INR 85000.00', await text('#cur-result'));
  await shot('3-currency');
  await type('#cur-rate', 'abc'); await click('#cur-save');
  assert(await until("/not a valid/i.test(document.getElementById('cur-msg').textContent)"), 'a wrong rate shows a plain message');
  await ev("document.getElementById('companyFeaturesModal')?.classList.add('hidden')"); // opens for a new company and would take the first Esc
  await ev("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
  assert(await until("document.getElementById('currencyModal').classList.contains('hidden')", 5000), 'Esc closes the window');
  const list = await (await fetch(base + '/api/companies')).json();
  assert(list.data.companies.some((c) => c.name === 'Boston Test LLC'), 'both companies are listed');
  assert(!errors.length, 'no script errors on the page', errors.slice(0, 2).join(' | '));
  console.log(`\n${passed} passed, ${failed} failed`); edge.kill(); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
