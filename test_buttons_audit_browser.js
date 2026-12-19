process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * Button audit: every visible control of every main screen is clicked in headless Edge on a throw-away company. A control fails
 * when it raises a script error, gets a server error, or visibly does nothing.
 *   node test_buttons_audit_browser.js          (ONLY=daybook,gateway limits the screens)
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_audit_'));
process.env.RRE_DATA_ROOT = tmp;
delete process.env.RRE_DATA_DIR;
delete process.env.RRE_BACKUP_DIR;
for (const k of ['RRE_STT_ENDPOINT', 'RRE_STT_KEY', 'RRE_STT_PROVIDER', 'OPENAI_API_KEY']) delete process.env[k];
const { startServer } = require('./server');
const { initDb, get, run: sql } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');

let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + String(d).slice(0, 500) + ')' : ''}`); failed++; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));

async function main() {
  await initDb(); await runMigrations();
  const srv = await startServer(15400 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  const admin = createSessionToken({ id: 1, username: 'admin', role: 'Owner' });
  const api = (method, p, body, token = admin) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let json = {}; try { json = JSON.parse(b || '{}'); } catch (e) { /* not JSON */ } resolve({ status: res.statusCode, json, raw: b }); }); });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  await api('POST', '/api/auth/setup', { password: 'Setup-Pw-2026!x' }, null);
  await api('POST', '/api/auth/users', { full_name: 'Bk Admin', username: 'bk.admin', role: 'Owner', password: 'Bk-Pw-2026!x', email: 'bk@example.test' });
  let la = (await api('POST', '/api/auth/login', { username: 'bk.admin', password: 'Bk-Pw-2026!x' }, null)).json.data;
  if (la.must_change_password) { await api('POST', '/api/auth/change-password', { current_password: 'Bk-Pw-2026!x', new_password: 'Bk-Pw-2027!x' }, la.token); la = (await api('POST', '/api/auth/login', { username: 'bk.admin', password: 'Bk-Pw-2027!x' }, null)).json.data; }
  await sql("UPDATE company_info SET name = 'UI Test Traders'");
  // one stock item and one voucher, so that the reports have something in them
  const uom = (await get('SELECT id FROM units_of_measure ORDER BY id LIMIT 1')) || { id: (await sql("INSERT INTO units_of_measure (symbol, formal_name) VALUES ('NOS', 'Numbers')")).lastID };
  const grp = (await get('SELECT id FROM stock_groups ORDER BY id LIMIT 1')) || { id: (await sql("INSERT INTO stock_groups (name) VALUES ('Primary')")).lastID };
  await sql("INSERT INTO stock_items (name, stock_group_id, uom_id, opening_qty, opening_rate, opening_val) VALUES ('Test Compressor', ?, ?, 5, 100, 500)", [grp.id, uom.id]);
  const two = [await get("SELECT id FROM ledgers WHERE name = 'Cash' LIMIT 1"), await get("SELECT id FROM ledgers WHERE name <> 'Cash' ORDER BY id LIMIT 1")];
  const posted = await api('POST', '/api/vouchers', { voucher_type: 'Journal', date: '2026-12-01', narration: 'menu test', entries: [{ ledger_id: two[0].id, debit_amount: 10, credit_amount: 0 }, { ledger_id: two[1].id, debit_amount: 0, credit_amount: 10 }] }, la.token);
  assert(posted.status < 300, 'The test company has a voucher and a stock item', posted.raw);

  const port = 9300 + Math.floor(Math.random() * 500);
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_audit_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
  let target = null;
  for (let i = 0; i < 50 && !target; i++) { try { target = (await getJson(`http://127.0.0.1:${port}/json/list`)).find((t) => t.type === 'page'); } catch (e) { /* starting */ } if (!target) await wait(200); }
  if (!target) { edge.kill(); console.log('Edge did not start: screen tests skipped.'); process.exit(0); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0; const waiting = new Map(); const dialogs = []; let accept = true; const errors = [];
  ws.addEventListener('message', (m) => {
    const j = JSON.parse(m.data);
    if (j.id && waiting.has(j.id)) { waiting.get(j.id)(j); waiting.delete(j.id); }
    if (j.method === 'Runtime.exceptionThrown') errors.push((j.params.exceptionDetails.exception || {}).description || j.params.exceptionDetails.text);
    if (j.method === 'Page.javascriptDialogOpening') { dialogs.push(j.params.message); ws.send(JSON.stringify({ id: ++id, method: 'Page.handleJavaScriptDialog', params: { accept } })); }
  });
  const cdp = (method, params = {}) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); return r.result && r.result.result ? r.result.result.value : undefined; };
  const until = async (expr, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await wait(150); } return false; };
  const act = async (expr, ms = 500) => { await ev(`(${expr}), true`); await wait(ms); };
  const click = (sel, ms = 500) => act(`document.querySelector(${JSON.stringify(sel)}).click()`, ms);
  const type = (sel, v) => act(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`, 100);
  const text = (sel) => ev(`(document.querySelector(${JSON.stringify(sel)}) || {}).textContent || ''`);
  const has = (re, sel = '#cb-msg') => until(`${re}.test((document.querySelector(${JSON.stringify(sel)}) || {}).textContent || '')`);
  const isOpen = () => ev("(() => { const m = document.getElementById('companyBackupModal'); return !!m && !m.classList.contains('hidden'); })()");
  await cdp('Runtime.enable'); await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  const load = async () => {
    await cdp('Page.navigate', { url: base + '/index.html' });
    await until("!!window.RREBackup && typeof appState !== 'undefined' && !!appState.ledgers && appState.ledgers.length > 0", 25000);
    await wait(900);
  };
  await cdp('Page.navigate', { url: base + '/login.html' }); await wait(700);
  await ev(`localStorage.setItem('tally_user_session', ${JSON.stringify(JSON.stringify({ user: la.user, permissions: la.permissions, token: la.token, remember: true, login_type: la.login_type, home: la.home }))}); sessionStorage.setItem('rre_alive', '1'); true`);
  await load();

  const press = async (k, code, vk, modifiers = 0, ms = 500) => {
    await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers }); await wait(ms);
  };
  const ESC = () => press('Escape', 'Escape', 27);
  const home = () => act("document.getElementById('fk-cancel') && document.getElementById('fk-cancel').click(), document.getElementById('calculator-drawer') && document.getElementById('calculator-drawer').classList.add('hidden'), document.querySelectorAll('.modal-backdrop').forEach((m) => m.classList.add('hidden')), document.getElementById('um-root') && window.RREUsers.close(), window.RREInventory && window.RREInventory.close(), window.RRESupport && window.RRESupport.close(), showGateway()", 350);
  const shown = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && e.getClientRects().length > 0; })()`);
  // what is on the screen: the view, its heading and every window that is open
  const where = () => ev(`(() => { const vis = (e) => e && e.getClientRects().length > 0; const v = appState.currentView; const s = document.getElementById(v); const h = s && [...s.querySelectorAll('h1,h2,h3')].find(vis);
    const open = [...document.querySelectorAll('.modal-backdrop:not(.hidden), #um-root, #sp-view, #ai-copilot-drawer:not(.hidden), #calculator-panel:not(.hidden), [id*=calc i]:not(.hidden), #sp-panel:not([hidden])')].filter(vis).map((e) => e.id);
    return JSON.stringify({ v, h: h ? h.textContent.trim().replace(/\\s+/g, ' ') : '', open, inv: !!(window.RREInventory && window.RREInventory.isOpen && window.RREInventory.isOpen()) }); })()`);
  const top = (name) => act(`[...document.querySelectorAll('#rre-topmenu .tm-top')].find((b) => b.querySelector('span').textContent === ${JSON.stringify(name)}).click()`, 300);
  const rows = (box) => ev(`[...document.querySelectorAll('${box} .tm-item')].map((b) => b.querySelector('span').textContent + (b.disabled ? ' (off)' : ''))`);
  const item = (box, label, ms = 900) => act(`[...document.querySelectorAll('${box} .tm-item')].find((b) => b.querySelector('span').textContent === ${JSON.stringify(label)}).click()`, ms);


  // more books, so that every screen has something in it
  const lg = async (name, group) => { const g = await get('SELECT id FROM account_groups WHERE name = ?', [group]); return (await api('POST', '/api/masters/ledgers', { name, group_id: g && g.id }, la.token)).json.id; };
  const cust = await lg('Audit Customer', 'Sundry Debtors'), supp = await lg('Audit Supplier', 'Sundry Creditors'); await lg('Audit Bank', 'Bank Accounts'); await lg('Audit Rent', 'Indirect Expenses');
  const cash = (await get("SELECT id FROM ledgers WHERE name = 'Cash'")).id;
  const rent = (await get("SELECT id FROM ledgers WHERE name = 'Audit Rent'")).id;
  for (const [type, dr, cr] of [['Payment', rent, cash], ['Receipt', cash, cust], ['Journal', rent, supp]]) await api('POST', '/api/vouchers', { voucher_type: type, date: '2026-12-02', narration: 'audit ' + type, entries: [{ ledger_id: dr, debit_amount: 50, credit_amount: 0 }, { ledger_id: cr, debit_amount: 0, credit_amount: 50 }] }, la.token);
  await load();

  const serverErrors = []; let requests = 0;
  await cdp('Network.enable');
  ws.addEventListener('message', (m) => {
    const j = JSON.parse(m.data);
    if (j.method === 'Network.requestWillBeSent') requests++;
    if (j.method === 'Network.responseReceived' && j.params.response.status >= 400) serverErrors.push(`${j.params.response.status} ${j.params.response.url.replace(base, '')}`);
  });
  // things that have an effect outside the page are counted instead of done
  const STUB = `(() => { window.__fx = 0; document.addEventListener('invalid', () => window.__fx++, true); window.print = () => window.__fx++; window.open = () => { window.__fx++; return null; };
    const ac = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download || this.href.startsWith('blob:')) { window.__fx++; return; } return ac.call(this); };
    HTMLInputElement.prototype.__c = HTMLInputElement.prototype.__c || HTMLInputElement.prototype.click; HTMLInputElement.prototype.click = function () { if (this.type === 'file') { window.__fx++; return; } return this.__c(); };
    if (navigator.clipboard) navigator.clipboard.writeText = async () => { window.__fx++; };
    document.addEventListener('click', (e) => { const a = e.target.closest && e.target.closest('a[download], label[for], input[type=file]'); if (a) window.__fx++; if (a && a.matches('a[download], input[type=file]')) e.preventDefault(); }, true);
  })(), true`;
  const SNAP = `(() => { const vis = (e) => e.getClientRects().length > 0; const all = [...document.body.querySelectorAll('*')].filter(vis);
    return JSON.stringify([window.__fx, appState.currentView, document.body.innerText, all.length, all.map((e) => (typeof e.className === 'string' ? e.className : '') + (e.getAttribute('aria-expanded') || '') + (e.getAttribute('aria-pressed') || '')).join(), [...document.querySelectorAll('input,select,textarea')].map((e) => e.value + e.checked).join(), document.activeElement && (document.activeElement.id || document.activeElement.outerHTML.slice(0, 120)), document.documentElement.className, document.body.className, scrollY, JSON.stringify(localStorage).length, document.documentElement.getAttribute('data-theme')]); })()`;
  const LIST = `(() => { const vis = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).pointerEvents !== 'none';
    const tops = [...document.querySelectorAll('.modal-backdrop:not(.hidden)')].filter(vis);
    const root = tops.length ? tops[tops.length - 1] : document.body;
    window.__els = [...root.querySelectorAll('button, [onclick], [role=button], a[href], summary, input[type=button], input[type=submit]')].filter((e) => vis(e) && !e.disabled);
    return JSON.stringify(window.__els.map((e) => ({ sig: [e.tagName, e.id, e.getAttribute('onclick') || '', (e.textContent || e.title || e.getAttribute('aria-label') || e.value || '').trim().replace(/\\s+/g, ' ').slice(0, 50), e.getAttribute('data-db') || e.getAttribute('data-key') || ''].join('|').replace(/\\d{3,}/g, '#'), submit: e.type === 'submit' }))); })()`;
  // leaving the company / the session is tested by the menu and company tests, not by blind clicking
  const SKIP = /sign ?out|log ?out|logout|shut|switch|change user|rreLogout|handleLogout|reload|rre-reload|Factory|erase/i;
  const fresh = async () => { await load(); await ev(STUB); };
  const reset = async () => {
    await home();
    const clean = await ev("!document.getElementById('rreDeleteModal') && !document.querySelector('[data-rre-modal]') && !document.querySelector('.modal-backdrop:not(.hidden)') && appState.currentView === 'view-gateway' && !!appState.currentUser && !(window.RREInventory && window.RREInventory.isOpen && window.RREInventory.isOpen()) && !document.querySelector('#sp-app.open, #pt-app, #um-root, #sp-panel:not([hidden]), #vx-panel:not(.hidden), #ai-copilot-drawer:not(.hidden), #rre-topmenu-drop:not([hidden])')");
    if (!clean) await fresh();
  };

  const modals = (await ev("JSON.stringify([...document.querySelectorAll('.modal-backdrop[id]')].map((m) => m.id))")) || '[]';
  const SCREENS = [
    ['gateway', 'showGateway()'], ['dashboard', 'toggleDashboard()'], ['ai-workspace', 'toggleAiWorkspaceView()'], ['display-more', 'showDisplayMoreMenu()'],
    ...['balance-sheet', 'profit-loss', 'trial-balance', 'stock-summary', 'daybook', 'ratio-analysis', 'gst', 'outstandings', 'bank-recon', 'chart-accounts'].map((r) => [r, `openReport('${r}')`]),
    ...['Contra', 'Payment', 'Receipt', 'Journal', 'Sales', 'Purchase', 'Credit Note', 'Debit Note'].map((t) => ['voucher ' + t, `openVoucherScreen('${t}')`]),
    ...JSON.parse(modals).map((m) => ['window ' + m, `openModal('${m}')`])
  ].filter(([n]) => !process.env.ONLY || process.env.ONLY.split(',').includes(n));

  const seen = new Set(), problems = []; let clicked = 0;
  await ev(STUB);
  for (const [name, openIt] of SCREENS) {
    await reset();
    errors.length = 0;
    const opened = await ev(`(${openIt}), true`); await wait(900);
    if (opened !== true) assert(false, `The screen ${name} opens`);
    if (errors.length) problems.push({ screen: name, control: '(opening the screen)', what: 'script error: ' + errors[0].split('\n')[0] });
    const list = JSON.parse((await ev(LIST)) || '[]');
    const todo = list.map((c, i) => ({ ...c, i })).filter((c) => !seen.has(c.sig) && !SKIP.test(c.sig));
    let n = 0, dirty = false;
    for (const c of todo) {
      seen.add(c.sig);
      if (dirty) { await reset(); await act(openIt, 700); }
      const now = JSON.parse((await ev(LIST)) || '[]');
      const at = now[c.i] && now[c.i].sig === c.sig ? c.i : now.findIndex((x) => x.sig === c.sig);
      if (at < 0) { seen.delete(c.sig); continue; }
      errors.length = 0; serverErrors.length = 0; dialogs.length = 0; accept = false;
      const before = await ev(SNAP), r0 = requests;
      await ev(`(window.__els[${at}].click(), true)`); await wait(350);
      let after = await ev(SNAP);
      if (after === before && requests === r0 && !dialogs.length) { await wait(900); after = await ev(SNAP); }
      clicked++; n++;
      const bad = [];
      if (errors.length) bad.push('script error: ' + errors[0].split('\n')[0]);
      if (serverErrors.some((s) => /^5/.test(s))) bad.push('server error: ' + serverErrors.join(', '));
      if (after === before && requests === r0 && !dialogs.length && !errors.length) bad.push('nothing happens');
      if (bad.length) { problems.push({ screen: name, control: c.sig, what: bad.join('; ') }); console.log(`  PROBLEM  [${name}]  ${c.sig}  ->  ${bad.join('; ')}`); }
      dirty = after !== before || requests !== r0 || dialogs.length > 0 || errors.length > 0;
      if (after === undefined) { await fresh(); }
    }
    console.log(`  ${name}: ${n} clicked (${list.length} on screen)`);
  }

  // every function named by an onclick / onchange / onsubmit anywhere in the program must exist
  const names = new Set();
  for (const f of ['public/index.html', 'public/app.js', 'public/quotations.js', ...fs.readdirSync('public/ext').map((x) => 'public/ext/' + x)]) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/\son(?:click|change|submit|input)=\\?"([^"]*)"/g)) for (const c of m[1].matchAll(/(?<![.\w$'])([A-Za-z_$][\w$]*)\s*\(/g)) if (!['if', 'return', 'decodeURIComponent', 'encodeURIComponent', 'confirm', 'alert'].includes(c[1])) names.add(c[1]);
  }
  await reset();
  const missing = JSON.parse(await ev(`JSON.stringify(${JSON.stringify([...names])}.filter((n) => { try { return typeof eval(n) !== 'function'; } catch (e) { return true; } }))`));
  assert(!missing.length, `All ${names.size} functions named by buttons exist`, missing.join(', '));
  console.log(`\nClicked ${clicked} controls on ${SCREENS.length} screens.`);
  assert(!problems.length, 'Every control does something, without errors', `${problems.length} problem(s), listed above`);
  if (process.env.AUDIT_OUT) fs.writeFileSync(process.env.AUDIT_OUT, JSON.stringify({ screens: SCREENS.map((s) => s[0]), clicked, problems, missing }, null, 1));

  ws.close(); edge.kill();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
