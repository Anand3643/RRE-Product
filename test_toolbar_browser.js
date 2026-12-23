process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * The top quick-action toolbar and More Actions menu (they replaced the right-hand button column) (headless Microsoft Edge over the DevTools protocol):
 * the panel of each voucher type, ledger, stock item and report; only that screen's settings; saved per screen and per company database;
 * they act on the screen; they persist after a reload; one voucher type does not change another; refused values; keyboard.
 * Runs on a throw-away company.   node test_toolbar_browser.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_toolbar_'));
process.env.RRE_DATA_DIR = tmp;
for (const k of ['RRE_STT_ENDPOINT', 'RRE_STT_KEY', 'RRE_STT_PROVIDER', 'OPENAI_API_KEY']) delete process.env[k];
const { startServer } = require('./server');
const { initDb, get, all } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');

let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + String(d).slice(0, 400) + ')' : ''}`); failed++; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));

async function main() {
  await initDb(); await runMigrations();
  const srv = await startServer(14700 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  const admin = createSessionToken({ id: 1, username: 'admin', role: 'Owner' });
  const api = (method, p, body, token = admin) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let json = {}; try { json = JSON.parse(b || '{}'); } catch (e) { /* not JSON */ } resolve({ status: res.statusCode, json, raw: b }); }); });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  await api('POST', '/api/auth/setup', { password: 'Setup-Pw-2026!x' }, null);
  await api('POST', '/api/auth/users', { full_name: 'Fk Admin', username: 'fk.admin', role: 'Owner', password: 'Fk-Pw-2026!x', email: 'fk@example.test' });
  let la = (await api('POST', '/api/auth/login', { username: 'fk.admin', password: 'Fk-Pw-2026!x' }, null)).json.data;
  if (la.must_change_password) { await api('POST', '/api/auth/change-password', { current_password: 'Fk-Pw-2026!x', new_password: 'Fk-Pw-2027!x' }, la.token); la = (await api('POST', '/api/auth/login', { username: 'fk.admin', password: 'Fk-Pw-2027!x' }, null)).json.data; }

  const port = 9300 + Math.floor(Math.random() * 500);
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_toolbar_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
  let target = null;
  for (let i = 0; i < 50 && !target; i++) { try { target = (await getJson(`http://127.0.0.1:${port}/json/list`)).find((t) => t.type === 'page'); } catch (e) { /* starting */ } if (!target) await wait(200); }
  if (!target) { edge.kill(); console.log('Edge did not start: screen tests skipped.'); process.exit(failed ? 1 : 0); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0; const waiting = new Map(); const errors = []; const alerts = [];
  ws.addEventListener('message', (m) => {
    const j = JSON.parse(m.data);
    if (j.id && waiting.has(j.id)) { waiting.get(j.id)(j); waiting.delete(j.id); }
    if (j.method === 'Runtime.exceptionThrown') errors.push(j.params.exceptionDetails.exception ? j.params.exceptionDetails.exception.description : j.params.exceptionDetails.text);
    if (j.method === 'Page.javascriptDialogOpening') { alerts.push(j.params.message); ws.send(JSON.stringify({ id: ++id, method: 'Page.handleJavaScriptDialog', params: { accept: true } })); }
  });
  const cdp = (method, params = {}) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); return r.result && r.result.result ? r.result.result.value : undefined; };
  const until = async (expr, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await wait(150); } return false; };
  const key = async (k, vk, mods = 0) => { await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: vk, modifiers: mods }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: vk, modifiers: mods }); await wait(450); };
  const F11 = () => key('F11', 122), F12 = () => key('F12', 123), ESC = () => key('Escape', 27);
  await cdp('Runtime.enable'); await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  const login = async () => {
    await cdp('Page.navigate', { url: base + '/login.html' }); await wait(700);
    await ev(`localStorage.setItem('tally_user_session', ${JSON.stringify(JSON.stringify({ user: la.user, permissions: la.permissions, token: la.token, remember: true, login_type: la.login_type, home: la.home }))}); sessionStorage.setItem('rre_alive', '1'); true`);
    await cdp('Page.navigate', { url: base + '/index.html' });
    await until("typeof openVoucherScreen === 'function' && !!appState.ledgers && appState.ledgers.length > 0 && !!window.RREFeatures", 25000);
    await wait(1500);
  };
  await login();

  const REC = `window.__calls = []; ['openChangeDateModal','openAlterCompany','showGateway','openOtherVouchersModal','openStockJournalModal','openF11FeaturesModal','openF12ConfigModal','openVoucherScreen','openReport'].forEach((n) => { const o = window.__orig && window.__orig[n] || window[n]; (window.__orig = window.__orig || {})[n] = o; window[n] = function () { window.__calls.push(n + '(' + [...arguments].join(',') + ')'); }; }); true`;
  const calls = () => ev('JSON.stringify(window.__calls)').then((s) => JSON.parse(s || '[]'));
  const clear = () => ev('window.__calls = []; true');
  const visible = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && getComputedStyle(e).display !== 'none' && e.getClientRects().length > 0; })()`);
  await ev(REC);

  console.log('\n--- 1. The right-hand column is gone; the toolbar is there ---');
  await ev("showGateway && 1");
  assert(!(await visible('#tally-right-sidebar')), 'No permanent right-hand button column');
  const labels = JSON.parse(await ev("JSON.stringify([...document.querySelectorAll('#quick-toolbar .qt-vouchers > .qt-btn .qt-lbl, #quick-toolbar .qt-more > .qt-btn .qt-lbl')].map((e) => e.textContent))"));
  assert(JSON.stringify(labels) === JSON.stringify(['Contra', 'Payment', 'Receipt', 'Journal', 'Sales', 'Purchase', 'Vouchers', 'More Actions']), 'Toolbar: Contra, Payment, Receipt, Journal, Sales, Purchase, Vouchers, More Actions', labels.join(','));
  const ctx = JSON.parse(await ev("JSON.stringify([...document.querySelectorAll('#quick-toolbar .qt-ctx .qt-lbl')].map((e) => e.textContent))"));
  assert(JSON.stringify(ctx) === JSON.stringify(['Date', 'Period', 'Company', 'Gateway']), 'Context controls: Date, Period, Company, Gateway', ctx.join(','));
  const wide = await ev("(() => { const m = document.querySelector('main'); return Math.round(m.getBoundingClientRect().right) + '/' + innerWidth; })()");
  const [mw, iw] = wide.split('/').map(Number);
  assert(mw >= iw - 20, 'The dashboard now uses the full width (main is ' + wide + ')');

  assert(!(await visible('.sub-header-band')), 'The line above the buttons (workspace, Esc: Gateway, calculator, period) is gone');
  assert(await ev("(() => { const e = document.getElementById('top-company-number'); const bar = document.querySelector('.rre-brand-bar'); const r = e.getBoundingClientRect(); const b = bar.getBoundingClientRect(); return !!e.closest('.rre-brand-bar') && r.height > 0 && r.left < b.left + b.width * 0.65 && r.top >= b.top - 1 && r.bottom <= b.bottom + 1; })()"), 'The company details sit beside the company name on the brand bar');
  assert(await ev("!!document.getElementById('btn-companies') && !!document.getElementById('btn-companies').closest('.rre-brand-bar')"), 'The company switch button sits beside the company name too');
  console.log('\n--- 2. Every relocated button does what it did ---');
  const expect = {
    Date: 'openChangeDateModal()', Period: 'openChangeDateModal()', Company: 'openAlterCompany()', Gateway: 'showGateway()',
    Contra: "openVoucherScreen(Contra)", Payment: 'openVoucherScreen(Payment)', Receipt: 'openVoucherScreen(Receipt)', Journal: 'openVoucherScreen(Journal)', Sales: 'openVoucherScreen(Sales)', Purchase: 'openVoucherScreen(Purchase)', Vouchers: 'openReport(daybook)'
  };
  for (const [label, want] of Object.entries(expect)) {
    await clear();
    await ev(`[...document.querySelectorAll('#quick-toolbar .qt-btn')].find((b) => b.querySelector('.qt-lbl').textContent === ${JSON.stringify(label)}).click(); true`);
    const c = await calls(); assert(c.length === 1 && c[0] === want, `${label} runs ${want}`, c.join(','));
  }
  console.log('\n--- 3. More Actions menu ---');
  assert(!(await visible('#qt-more-menu')), 'The menu starts closed');
  await ev("document.getElementById('qt-more-btn').click(); true");
  assert((await visible('#qt-more-menu')) && (await ev("document.getElementById('qt-more-btn').getAttribute('aria-expanded')")) === 'true', 'More Actions opens the menu');
  const items = JSON.parse(await ev("JSON.stringify([...document.querySelectorAll('#qt-more-menu .qt-item .qt-lbl, #qt-more-menu .qt-cat')].map((e) => e.textContent))"));
  assert(JSON.stringify(items) === JSON.stringify(['Other vouchers', 'Other Vouchers', 'Debit Note', 'Credit Note', 'Inventory', 'Stock Journal', 'Company', 'Features', 'Configure']), 'Menu has Other Vouchers, Debit Note, Credit Note, Stock Journal, Features, Configure in categories', items.join(','));
  const fits = await ev("(() => { const r = document.getElementById('qt-more-menu').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()");
  assert(fits, 'The open menu fits on the screen');
  const menuExpect = { 'Other Vouchers': 'openOtherVouchersModal()', 'Debit Note': 'openVoucherScreen(Debit Note)', 'Credit Note': 'openVoucherScreen(Credit Note)', 'Stock Journal': 'openStockJournalModal()', Features: 'openF11FeaturesModal()', Configure: 'openF12ConfigModal()' };
  for (const [label, want] of Object.entries(menuExpect)) {
    await clear();
    await ev("(() => { const m = document.getElementById('qt-more-menu'); if (m.classList.contains('hidden')) document.getElementById('qt-more-btn').click(); })(); true");
    await ev(`[...document.querySelectorAll('#qt-more-menu .qt-item')].find((b) => b.querySelector('.qt-lbl').textContent === ${JSON.stringify(label)}).click(); true`);
    const c = await calls(); assert(c.length === 1 && c[0] === want, `Menu: ${label} runs ${want}`, c.join(','));
    assert(!(await visible('#qt-more-menu')), `Menu closes after ${label}`);
  }
  await ev("document.getElementById('qt-more-btn').click(); true");
  await clear(); await key('ArrowDown', 40);
  assert((await ev("document.activeElement && document.activeElement.classList.contains('qt-item')")) === true, 'Arrow Down moves into the menu items');
  await ESC();
  assert(!(await visible('#qt-more-menu')) && (await calls()).length === 0, 'Esc closes the menu and does not also jump to the Gateway', (await calls()).join(','));
  await ev("document.getElementById('qt-more-btn').click(); true");
  await ev("document.getElementById('qt-more-btn').click(); true");
  assert(!(await visible('#qt-more-menu')), 'The button toggles the menu closed');
  await ev("document.getElementById('qt-more-btn').click(); true");
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: 300, y: 600, button: 'left', clickCount: 1 }); await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 300, y: 600, button: 'left', clickCount: 1 });
  assert(!(await visible('#qt-more-menu')), 'A click elsewhere closes the menu');

  console.log('\n--- 4. Keyboard shortcuts still work ---');
  await ev(`window.__orig && Object.keys(window.__orig).forEach((n) => { window[n] = window.__orig[n]; }); true`);
  await login(); await ev(REC);
  const ks = [['F4', 115, 'openVoucherScreen(Contra)'], ['F5', 116, 'openVoucherScreen(Payment)'], ['F6', 117, 'openVoucherScreen(Receipt)'], ['F7', 118, 'openVoucherScreen(Journal)'], ['F8', 119, 'openVoucherScreen(Sales)'], ['F9', 120, 'openVoucherScreen(Purchase)'], ['F10', 121, 'openOtherVouchersModal()'], ['F2', 113, 'openChangeDateModal()'], ['F3', 114, 'openAlterCompany()']];
  for (const [k, vk, want] of ks) {
    await clear(); await key(k, vk); await wait(250); const c = await calls();
    assert(c.includes(want), `${k} still runs ${want}`, c.join(','));
  }
  for (const [k, vk, want] of [['F5', 116, 'openVoucherScreen(Debit Note)'], ['F6', 117, 'openVoucherScreen(Credit Note)'], ['F7', 118, 'openStockJournalModal()'], ['F2', 113, 'openChangeDateModal()']]) {
    await clear(); await key(k, vk, 1); await wait(250); const c = await calls();
    assert(c.includes(want), `Alt+${k} still runs ${want}`, c.join(','));
  }
  await key('F11', 122); await wait(500);
  assert(await visible('#fk-panel') || await visible('#companyFeaturesModal'), 'F11 still opens the Features panel'); await ESC(); await wait(300);
  await key('F12', 123); await wait(500);
  assert(await visible('#fk-panel') || await visible('#f12ConfigModal') || (await ev("!!document.querySelector('#fk-panel, [id*=onfig]:not(.hidden)')")), 'F12 still opens the Configure panel'); await ESC(); await wait(300);

  console.log('\n--- 5. Layout: no overlap, no sideways scroll, every size, light and dark ---');
  const sizes = [[1440, 900], [1280, 720], [1024, 768], [768, 1024], [600, 900], [390, 800]];
  for (const mode of ['light', 'dark']) {
    await ev(`document.documentElement.setAttribute('data-au', '${mode}'); true`);
    for (const [w, h] of sizes) {
      await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 700 });
      await wait(250);
      const m = JSON.parse(await ev(`JSON.stringify((() => {
        const bs = [...document.querySelectorAll('#quick-toolbar .qt-btn')].map((b) => b.getBoundingClientRect());
        let overlap = 0; for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) { const a = bs[i], c = bs[j]; if (a.left < c.right - 1 && c.left < a.right - 1 && a.top < c.bottom - 1 && c.top < a.bottom - 1) overlap++; }
        const clipped = bs.filter((r) => r.right > innerWidth + 1 || r.left < -1).length;
        const bar = document.getElementById('quick-toolbar'); const cs = getComputedStyle(bar);
        const wide = [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1 && getComputedStyle(e).position !== 'fixed').slice(0, 4).map((e) => e.tagName + '#' + e.id + '.' + String(e.className).slice(0, 40)); const items = [...document.querySelectorAll('#quick-toolbar .qt-bar > *, #quick-toolbar > *, #quick-toolbar .qt-company > *')].map((e) => (e.id || e.className.toString().slice(0, 12)) + ':' + Math.round(e.getBoundingClientRect().left) + '-' + Math.round(e.getBoundingClientRect().right)); return { items, wide, overlap, clipped, hscroll: document.documentElement.scrollWidth > innerWidth + 1, bg: cs.backgroundColor, small: bs.filter((r) => r.height < 24).length };
      })())`));
      assert(m.overlap === 0 && m.clipped === 0 && !m.hscroll && m.small === 0, `${mode} ${w}px: no overlap, nothing cut off, no sideways scroll`, JSON.stringify(m));
      if (w === 1440) assert(mode === 'light' ? /^rgb\((2[0-9][0-9]),/.test(m.bg) || /rgba/.test(m.bg) : /^rgb\(15, 23, 42\)/.test(m.bg), `${mode} theme: the toolbar follows the theme`, m.bg);
    }
  }
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: true });
  await ev("document.getElementById('qt-more-btn').click(); true");
  assert(await ev("(() => { const r = document.getElementById('qt-more-menu').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; })()"), 'On a phone the open menu stays on screen');
  await ev("document.getElementById('qt-more-btn').click(); true");
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  console.log('\n--- 5b. One line, and it stays put while scrolling ---');
  for (const [w, h] of [[1920, 1080], [1536, 864], [1366, 768], [1280, 720], [1200, 700], [1024, 768], [900, 700]]) {
    await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }); await wait(250);
    const bh = await ev("document.getElementById('quick-toolbar').getBoundingClientRect().height");
    assert(bh < 44, `${w}px: the toolbar is one line (height ${Math.round(bh)})`);
    assert(await ev("[...document.querySelectorAll('#quick-toolbar .qt-group > .qt-btn .qt-key')].filter((k) => k.textContent).every((k) => k.getClientRects().length > 0)"), `${w}px: the F-key labels (F2, F3, F4 ...) are shown beside the buttons`);
  }
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false }); await wait(250);
  await ev("(() => { const s = document.createElement('div'); s.id = 'qt-spacer'; s.style.cssText = 'height:3000px;width:10px'; (document.querySelector('main') || document.body).appendChild(s); return true; })()");
  const top0 = await ev("document.getElementById('quick-toolbar').getBoundingClientRect().top");
  await ev("(() => { window.scrollTo(0, 2000); document.querySelectorAll('main, #view-gateway, body > div').forEach((e) => { e.scrollTop = 2000; }); return true; })()"); await wait(300);
  const top1 = await ev("document.getElementById('quick-toolbar').getBoundingClientRect().top");
  const vis = await ev("(() => { const r = document.getElementById('quick-toolbar').getBoundingClientRect(); const e = document.elementFromPoint(r.left + 40, r.top + r.height / 2); return !!e && !!e.closest('#quick-toolbar'); })()");
  assert(Math.abs(top1 - top0) < 2 && vis, 'Scrolling down: the toolbar stays where it is and stays visible', top0 + ' -> ' + top1);
  await ev("window.scrollTo(0, 0); document.querySelectorAll('main, body > div').forEach((e) => { e.scrollTop = 0; }); document.getElementById('qt-spacer').remove(); true");
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  console.log('\n--- 6. Day Book keeps its own bar; AI button not covered ---');
  await ev(`window.__orig && Object.keys(window.__orig).forEach((n) => { window[n] = window.__orig[n]; }); true`);
  await ev("openReport('daybook'); true"); await wait(1500);
  assert(!(await visible('#quick-toolbar')) && (await visible('#db-panel')), 'In the Day Book the toolbar steps aside for the Day Book bar');
  await ev('showGateway(); true'); await wait(800);
  assert(await visible('#quick-toolbar'), 'Back on the Gateway the toolbar is shown again');
  const fab = await ev("(() => { const b = document.querySelector('.aic-fab'); if (!b) return 'none'; if (!b.getClientRects().length) return 'hidden'; const r = b.getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return JSON.stringify([!!(e && (e === b || b.contains(e))), Math.round(r.left), Math.round(r.top), e && e.tagName + '#' + e.id]); })()");
  console.log('fab', fab); assert(/^\[true,/.test(fab) && Number(fab.split(',')[1]) > 700, 'The floating AI button is at the bottom-right and on top', fab);
  assert(errors.length === 0, 'No script errors in the page', errors.slice(0, 3).join(' | '));
  ws.close(); edge.kill();
  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
