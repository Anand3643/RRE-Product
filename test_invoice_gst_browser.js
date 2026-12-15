process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * GST on the Sales / Purchase invoice in the browser: editable details, GSTIN suggestions from saved ledgers, state search, place of
 * supply, rate-wise tax and cess, typed tax amounts, altering, saving to the ledger.
 * Skips (exit 0) when Edge is not installed.   node test_invoice_gst_browser.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_invgst_'));
process.env.RRE_DATA_DIR = tmp;
for (const k of ["RRE_GSTIN_API_URL", 'RRE_STT_ENDPOINT', 'RRE_STT_KEY', 'RRE_STT_PROVIDER', 'OPENAI_API_KEY']) delete process.env[k];
const { startServer } = require('./server');
const { initDb, get } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { gstinCheckChar } = require('./core/gstTools');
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
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_invgst_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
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
  const q = async (p) => (await api('GET', p, admin)).data;
  const set = (sel, v) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const val = (sel) => ev(`(document.querySelector(${JSON.stringify(sel)}) || {}).value`);
  const text = (sel) => ev(`(document.querySelector(${JSON.stringify(sel)}) || {}).textContent || ''`);
  const gstin = (code, n = 1) => { const g14 = `${code}AAACK${1000 + n}F1Z`; return g14 + gstinCheckChar(g14); };


  const groups = await q('/api/masters/groups');
  const gid = (n) => groups.find((g) => g.name === n).id;
  const STATE = { '33': 'Tamil Nadu', '29': 'Karnataka', '27': 'Maharashtra', '07': 'Delhi', '36': 'Telangana' };
  const mk = async (name, group, code, extra = {}) => {
    const r = await api('POST', '/api/masters/ledgers', admin, { name, group_id: gid(group), ...(code ? { gstin: gstin(code, extra.n || 1), state: STATE[code], state_code: code, gst_registration_type: 'Regular', address: name + ' Road' } : {}), ...(extra.body || {}) });
    if (!r.success) throw new Error(name + ': ' + r.error);
    return r.id;
  };
  const alpha = await mk('Alpha Enterprises', 'Sundry Debtors', '33');
  await mk('Alpha Branch', 'Sundry Debtors', '33');
  const bravo = await mk('Bravo Traders', 'Sundry Debtors', '29', { n: 2 });
  await mk('Charlie Mart', 'Sundry Debtors', '27', { n: 3 });
  await mk('Delta Stores', 'Sundry Debtors', '07', { n: 4 });
  await mk('Echo Systems', 'Sundry Debtors', '36', { n: 5 });
  const walkin = await mk('Walkin Unreg', 'Sundry Debtors', null, { body: { gst_registration_type: 'Unregistered', state: 'Tamil Nadu', state_code: '33' } });
  const vTN = await mk('Vendor Local', 'Sundry Creditors', '33', { n: 6 });
  const vKA = await mk('Vendor Karnataka', 'Sundry Creditors', '29', { n: 7 });
  const vUn = await mk('Vendor Small', 'Sundry Creditors', null, { body: { gst_registration_type: 'Unregistered', state: 'Tamil Nadu', state_code: '33' } });
  const nos = (await q('/api/masters/uom')).find((u) => u.symbol.toLowerCase() === 'nos');
  const item = async (name, rate) => (await api('POST', '/api/masters/stock-items', admin, { name, uom_id: nos.id, gst_rate: rate, standard_price: 1000, standard_cost: 1000, opening_qty: 100, opening_rate: 1000 })).id;
  const i18 = await item('Part Eighteen', 18), i5 = await item('Part Five', 5), i0 = await item('Part Exempt', 0);
  assert((await items()).find((i) => i.id === i0).gst_rate === 0, 'a 0% (exempt) item keeps 0%');

  await cdp('Page.navigate', { url: base + '/index.html' });
  await until("typeof openReport === 'function' && !!window.RREInvGST", 20000); await wait(2500);
  await ev("window.__alerts = []; window.alert = (m) => window.__alerts.push(String(m)); window.__confirms = []; window.__confirmAnswer = true; window.confirm = (m) => { window.__confirms.push(String(m)); return window.__confirmAnswer; }; true");

  const key = async (k, code, vk) => { for (const t of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type: t, key: k, code: code || k, windowsVirtualKeyCode: vk, ...(k === 'Enter' && t === 'keyDown' ? { text: '\r' } : {}) }); await wait(120); };
  const typeIn = async (sel, v) => { await ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.scrollIntoView({ block: 'center' }); el.blur(); el.value = ''; el.focus(); return true; })()`); if (v) await cdp('Input.insertText', { text: v }); await wait(200); };
  const options = () => ev("(() => { const d = document.getElementById('rre-ac-drop'); return !d || d.hidden ? null : [...d.querySelectorAll('[role=option]')].map((o) => o.textContent.replace(/\\s+/g, ' ').trim()); })()");
  const open = async (kind) => { await ev(`openVoucherScreen('${kind}'); true`); await until("document.querySelectorAll('#invoice-items-tbody tr').length === 1 && !!document.getElementById('ig-gstin')"); await wait(600); };
  const party = async (id) => { await set('#v-party-ledger', String(id)); await wait(150); };
  const line = async (n, itemId, qty, rate) => {
    if (n > await ev("document.querySelectorAll('#invoice-items-tbody tr').length")) await ev('addInvoiceItemRow(); true');
    const tr = `#invoice-items-tbody tr:nth-child(${n})`;
    await set(tr + ' .item-select', String(itemId)); await wait(150);
    await set(tr + ' .item-qty', String(qty)); await set(tr + ' .item-rate', String(rate)); await wait(100);
  };
  const totals = () => ev("(() => { const t = (i) => Number(String(document.getElementById(i).value ?? document.getElementById(i).textContent).replace(/[^\\d.-]/g, '')) || 0; const h = (i) => document.getElementById(i).classList.contains('hidden'); return { sub: t('inv-subtotal'), cgst: h('inv-cgst-row') ? 0 : t('inv-cgst-val'), sgst: h('inv-sgst-row') ? 0 : t('inv-sgst-val'), igst: h('inv-igst-row') ? 0 : t('inv-igst-val'), cess: h('inv-cess-row') ? 0 : t('inv-cess-val'), total: t('inv-grand-total') }; })()");
  const is = (t, o) => Object.entries(o).every(([k, v]) => Math.abs(t[k] - v) < 0.005);
  const vouchers = () => api('GET', '/api/vouchers', admin).then((r) => r.data);
  const save = async () => {
    const before = (await vouchers()).map((v) => v.id);
    await ev("window.__alerts = []; document.querySelector('#form-voucher').requestSubmit(); true");
    let made = null;
    for (let i = 0; i < 40 && !made; i++) { await wait(200); made = (await vouchers()).find((v) => !before.includes(v.id)); }
    if (!made) { console.log('    (not saved: ' + await lastAlert() + ')'); return null; }
    await wait(800);
    return (await api('GET', '/api/vouchers/' + made.id, admin)).data;
  };
  const post = (v, name) => { const e = v.entries.filter((x) => x.ledger_name === name); return Math.round(e.reduce((s, x) => s + Number(x.debit_amount) + Number(x.credit_amount), 0) * 100) / 100; };

  // ---------------------------------------------------------------- GSTIN and name suggestions
  await open('Sales');
  await typeIn('#ig-gstin', '29');
  let o = await options();
  assert(o && o.some((x) => x.startsWith(gstin('29', 2)) && x.includes('Bravo Traders') && x.includes('Karnataka')), 'typing 29 suggests the saved GSTIN with name and state', JSON.stringify(o));
  assert(!o.some((x) => x.includes('Vendor')), 'a sales invoice never suggests suppliers');
  assert(await ev("!!document.querySelector('#rre-ac-drop mark')"), 'the matching characters are highlighted');
  await typeIn('#ig-gstin', '29AAACK');
  await key('Enter', 'Enter', 13);
  assert((await val('#v-party-ledger')) === String(bravo) && (await val('#ig-gstin')) === gstin('29', 2) && (await val('#ig-state')) === 'Karnataka' && (await val('#ig-statecode')) === '29' && (await val('#ig-billing')) === 'Bravo Traders Road' && !(await ev("!!document.querySelector('#ig-regtype')")), 'Enter fills party, GSTIN, state, code and address (the registration type is the ledger\'s, no box on the invoice)');
  assert((await options()) === null && (await vouchers()).every((v) => v.party_ledger_id !== bravo), 'the list closes and Enter does not save the voucher');
  for (const [code, name] of [['27', 'Charlie Mart'], ['07', 'Delta Stores'], ['36', 'Echo Systems']]) {
    await typeIn('#ig-gstin', code);
    o = await options();
    assert(o && o[0].includes(name) && o[0].includes(STATE[code]), `GSTIN starting ${code} is suggested`, JSON.stringify(o));
  }
  await typeIn('#ig-gstin', '3');
  o = await options();
  assert(o && ['Alpha Enterprises', 'Alpha Branch', 'Echo Systems'].every((n) => o.some((x) => x.includes(n))) && o[0].startsWith('3'), 'partial "3" lists TN and Telangana, those starting with it first', JSON.stringify(o));
  await typeIn('#ig-gstin', gstin('33', 1));
  o = await options();
  assert(o && o.length === 2, 'two parties with the same GSTIN are both listed', JSON.stringify(o));
  await typeIn('#ig-gstin', 'charl');
  o = await options();
  assert(o && o.length === 1 && o[0].includes('Charlie'), 'business-name search in the GSTIN box', JSON.stringify(o));
  await typeIn('#ig-gstin', 'alpha');
  await key('ArrowDown', 'ArrowDown', 40); await key('Enter', 'Enter', 13);
  assert((await val('#v-party-ledger')) === String(alpha), 'arrow keys choose, Enter selects', await val('#v-party-ledger'));
  await typeIn('#ig-gstin', '99ZZZ');
  assert((await options()).length === 0, 'nothing saved: nothing is suggested (never made up)');
  await key('Escape', 'Escape', 27);
  assert((await options()) === null && await shown('#inv-gst-panel'), 'Esc closes the list and keeps the invoice');
  await ev("(() => { const d = document.querySelector('#rre-ac-drop'); return true; })()");
  await typeIn('#ig-gstin', 'brav');
  await ev("document.querySelector('#rre-ac-drop [role=option]').click(); true"); await wait(200);
  assert((await val('#v-party-ledger')) === String(bravo), 'mouse selection works');

  // ---------------------------------------------------------------- state search and automatic detection
  await typeIn('#ig-state', '');
  o = await options();
  const codes = o.map((x) => x.slice(0, 2));
  assert(Array.from({ length: 38 }, (_, i) => String(i + 1).padStart(2, '0')).every((c) => codes.includes(c)), 'every state code 01 to 38 is listed', codes.join(','));
  await typeIn('#ig-state', 'KL');
  assert((await options()).some((x) => x.includes('Kerala')), 'state search by abbreviation');
  await typeIn('#ig-state', '28');
  assert((await options())[0].includes('Andhra Pradesh (old code)'), 'state search by historical code');
  await typeIn('#ig-state', 'guj'); await key('Enter', 'Enter', 13);
  assert((await val('#ig-state')) === 'Gujarat' && (await val('#ig-statecode')) === '24', 'state search by name, chosen with Enter');
  // picking a state by hand offers that state's saved registrations
  await party(walkin);
  await typeIn('#ig-state', 'karna'); await key('Enter', 'Enter', 13); await wait(200);
  o = await options();
  assert(o && o.length >= 2 && o.every((x) => x.startsWith('29')), 'choosing a state lists its saved GSTINs', JSON.stringify(o));
  await ev("document.getElementById('ig-state').focus(); true"); await wait(150);
  assert((await options()).length === 40, 'entering a filled state box shows every state');
  await typeIn('#ig-state', 'sikk'); await key('Enter', 'Enter', 13); await wait(200);
  assert((await options()).length === 0 && /No saved GSTIN .* Sikkim/.test(await text('#rre-ac-drop')), 'a state with none says so', await text('#rre-ac-drop'));
  // UIN
  const uin = '2917UNO00002UNF';
  await set('#ig-gstin', uin); await wait(150);
  assert((await val('#ig-statecode')) === '29' && /Valid UIN format/.test(await text('#inv-gst-panel .gstin-msg')), 'a UIN is accepted and gives its state', await text('#inv-gst-panel .gstin-msg'));
  await party(alpha); await party(walkin);
  await set('#ig-gstin', gstin('27', 9)); await wait(150);
  assert((await val('#ig-state')) === 'Maharashtra' && (await val('#ig-statecode')) === '27', 'the state follows a typed GSTIN');

  // ---------------------------------------------------------------- intrastate sales, two rates
  await party(alpha);
  await line(1, i18, 1, 1000); await line(2, i5, 1, 1000);
  let t = await totals();
  assert(is(t, { sub: 2000, cgst: 115, sgst: 115, igst: 0, total: 2230 }), 'intrastate: CGST + SGST at each line rate', JSON.stringify(t));
  await set('#ig-pos', 'Karnataka'); await wait(150);
  assert(is(await totals(), { igst: 230, cgst: 0 }), 'place of supply in another state: IGST, though the GSTIN is 33', JSON.stringify(await totals()));
  await set('#ig-pos', 'Tamil Nadu'); await wait(150);
  await set('#ig-billing', '12 Changed Street');
  let v = await save();
  assert(!!v && post(v, 'Output CGST 9%') === 90 && post(v, 'Output CGST 2.5%') === 25 && post(v, 'Output SGST 9%') === 90 && post(v, 'Output SGST 2.5%') === 25, 'saved with a tax ledger per rate', v && JSON.stringify(v.entries.map((e) => [e.ledger_name, e.debit_amount, e.credit_amount])));
  assert(v && v.gst && v.gst.gstin === gstin('33', 1) && v.gst.billing_address === '12 Changed Street' && v.gst.pos_code === '33' && v.inventory.map((i) => i.line_gst_rate).join() === '18,5', 'the invoice keeps its GST details and line rates', v && JSON.stringify([v.gst, v.inventory.map((i) => i.line_gst_rate)]));
  assert((await q('/api/masters/ledgers')).find((l) => l.id === alpha).address === 'Alpha Enterprises Road', 'editing the invoice does not change the ledger');
  const first = v;

  // ---------------------------------------------------------------- interstate, unregistered, exempt, cess, taxable value
  await open('Sales'); await party(bravo); await line(1, i18, 2, 500);
  assert(is(await totals(), { igst: 180, cgst: 0, total: 1180 }), 'interstate customer: IGST', JSON.stringify(await totals()));
  await set('#invoice-items-tbody .item-cess', '12'); await wait(100);
  assert(is(await totals(), { igst: 180, cess: 120, total: 1300 }), 'cess is added', JSON.stringify(await totals()));
  await typeIn('#invoice-items-tbody .item-taxable', '900'); await wait(100);
  assert(is(await totals(), { sub: 900, igst: 162, cess: 108, total: 1170 }), 'an edited taxable value recalculates', JSON.stringify(await totals()));
  await set('#invoice-items-tbody .item-gst', '28'); await wait(100);
  assert(is(await totals(), { igst: 252 }), 'an edited rate recalculates');
  v = await save();
  assert(!!v && post(v, 'Output IGST 28%') === 252 && post(v, 'Output Cess') === 108 && v.inventory[0].amount === 900, 'interstate invoice with cess saved', v && JSON.stringify(v.entries.map((e) => [e.ledger_name, e.debit_amount, e.credit_amount])));
  await open('Sales'); await party(walkin); await line(1, i18, 1, 100);
  assert(is(await totals(), { cgst: 9, sgst: 9, total: 118 }), 'unregistered customer in the state: CGST + SGST is charged');
  await line(1, i0, 1, 100);
  assert(is(await totals(), { cgst: 0, igst: 0, total: 100 }), 'an exempt item carries no GST', JSON.stringify(await totals()));
  await set('#ig-treatment', 'none'); await line(1, i18, 1, 100);
  assert(is(await totals(), { cgst: 0, igst: 0, total: 100 }), 'treatment "No GST" removes the tax');

  // ---------------------------------------------------------------- typed tax amounts
  await open('Sales'); await party(alpha); await line(1, i18, 1, 1000);
  await typeIn('#inv-cgst-val', '91.50'); await typeIn('#inv-sgst-val', '91.50');
  assert(is(await totals(), { cgst: 91.5, sgst: 91.5, total: 1183 }), 'tax amounts can be typed', JSON.stringify(await totals()));
  const typed = await save();
  assert(!!typed && post(typed, 'Output CGST 9%') === 91.5 && typed.gst.manual_tax, 'typed amounts are posted');

  await open('Sales'); await party(alpha); await line(1, i18, 1, 1000);
  await typeIn('#inv-cgst-val', '95');
  assert(is(await totals(), { cgst: 95, sgst: 90, total: 1185 }), 'typing one tax amount keeps the others', JSON.stringify(await totals()));
  await set('#invoice-items-tbody .item-qty', '2'); await wait(150);
  assert(is(await totals(), { cgst: 180, sgst: 180, total: 2360 }) && !(await shown('#ig-manual')), 'changing the quantity calculates again', JSON.stringify(await totals()));
  await typeIn('#invoice-items-tbody .item-taxable', '1500');
  assert(is(await totals(), { sub: 1500, cgst: 135, total: 1770 }), 'the Amount column can be typed', JSON.stringify(await totals()));
  await set('#invoice-items-tbody .item-rate', '1000'); await wait(150);
  assert(is(await totals(), { sub: 2000 }) && (await val('#invoice-items-tbody .item-taxable')) === '2000.00', 'changing the rate recalculates the amount');

  // ---------------------------------------------------------------- altering keeps what was saved
  const alter = async (id) => { await ev(`openVoucherForAlter(${id}); true`); await until("(document.getElementById('v-title') || {}).textContent.startsWith('Alter')"); await wait(1200); };
  await alter(first.id);
  assert((await val('#ig-billing')) === '12 Changed Street' && is(await totals(), { cgst: 115, sgst: 115, total: 2230 }), 'altering shows the saved details and tax', JSON.stringify(await totals()));
  await alter(typed.id);
  assert(await shown('#ig-manual') && is(await totals(), { cgst: 91.5, total: 1183 }), 'altering keeps typed tax amounts', JSON.stringify(await totals()));
  await alter(first.id);
  await set('#ig-gstin', gstin('29', 2)); await wait(200);
  await ev("window.__alerts = []; document.querySelector('#form-voucher').requestSubmit(); true"); await wait(2500);
  v = (await api('GET', '/api/vouchers/' + first.id, admin)).data;
  assert(v.gst.gstin === gstin('29', 2) && v.gst.state_code === '29' && post(v, 'Output IGST 18%') === 180 && post(v, 'Output CGST 9%') === 0, 'editing GSTIN on a saved invoice recalculates and replaces it', JSON.stringify([v.gst, v.entries.map((e) => [e.ledger_name, e.debit_amount, e.credit_amount])]) + await lastAlert());

  // a voucher saved without any of this (as before): reopened with the same tax
  const ledgers = await q('/api/masters/ledgers');
  const L = (n) => ledgers.find((l) => l.name === n).id;
  const sales = ledgers.find((l) => l.group_name === 'Sales Accounts').id;
  const legacy = await api('POST', '/api/vouchers', admin, { voucher_type: 'Sales', date: first.date, party_ledger_id: bravo,
    entries: [{ ledger_id: bravo, debit_amount: 1180, credit_amount: 0 }, { ledger_id: sales, debit_amount: 0, credit_amount: 1000 }, { ledger_id: L('Output IGST 18%'), debit_amount: 0, credit_amount: 180 }],
    inventory: [{ stock_item_id: i5, godown_id: (await q('/api/masters/godowns'))[0].id, quantity: 1, rate: 1000, amount: 1000 }] });
  assert(legacy.success, 'an invoice without GST details posts as before', JSON.stringify(legacy));
  await alter(legacy.voucher_id || legacy.id || (legacy.data || {}).id);
  assert(is(await totals(), { igst: 180, total: 1180 }) && (await val('#invoice-items-tbody .item-gst')) === '18', 'an older invoice keeps its 18% although the item is 5% now', JSON.stringify(await totals()));

  // ---------------------------------------------------------------- purchase
  await open('Purchase');
  await typeIn('#ig-gstin', '29');
  o = await options();
  assert(o && o.length === 1 && o[0].includes('Vendor Karnataka'), 'purchase suggests suppliers only', JSON.stringify(o));
  await key('Enter', 'Enter', 13); await line(1, i18, 1, 1000);
  assert((await val('#v-party-ledger')) === String(vKA) && is(await totals(), { igst: 180, total: 1180 }), 'purchase from another state: IGST', JSON.stringify(await totals()));
  await set('#v-ref', 'K-1'); await set('#bill-ref-name', 'K-1');
  v = await save();
  assert(!!v && post(v, 'Input IGST 18%') === 180 && v.gst.gstin === gstin('29', 7), 'purchase saved with Input IGST', v && JSON.stringify(v.entries.map((e) => e.ledger_name)));
  await open('Purchase'); await party(vTN); await line(1, i18, 1, 1000);
  assert(is(await totals(), { cgst: 90, sgst: 90, total: 1180 }), 'purchase in the state: CGST + SGST', JSON.stringify(await totals()));
  await set('#ig-statecode', '27'); await wait(150);
  assert(is(await totals(), { igst: 180 }) && (await val('#ig-state')) === 'Maharashtra', 'editing the state code recalculates');
  await party(vUn); await line(1, i18, 1, 1000);
  await set('#ig-treatment', 'none'); await wait(100);
  assert(is(await totals(), { cgst: 0, igst: 0, total: 1000 }), 'a supplier who charges no GST: "No GST"', JSON.stringify(await totals()));

  // ---------------------------------------------------------------- credit note
  await open('Credit Note');
  await ev("setVoucherMode('invoice'); if (!document.querySelector('#invoice-items-tbody tr')) addInvoiceItemRow(); true");
  await party(bravo); await line(1, i18, 1, 100); await set('#bill-ref-name', '1');
  v = await save();
  assert(!!v && post(v, 'Output IGST 18%') === 18 && Number(v.entries.find((e) => e.ledger_name === 'Output IGST 18%').debit_amount) === 18, 'credit note reverses the output tax', v && JSON.stringify(v.entries.map((e) => [e.ledger_name, e.debit_amount, e.credit_amount])));

  // ---------------------------------------------------------------- save to ledger / new party
  await open('Sales'); await party(alpha);
  await set('#ig-billing', 'New Alpha Address');
  await ev('window.__confirms = []; window.__confirmAnswer = false; true');
  await click('#ig-save-ledger'); await wait(600);
  assert((await ev('window.__confirms.length')) === 1 && (await q('/api/masters/ledgers')).find((l) => l.id === alpha).address === 'Alpha Enterprises Road', 'replacing ledger details asks first; No keeps them');
  await ev('window.__confirmAnswer = true; true');
  await click('#ig-save-ledger'); await wait(800);
  assert((await q('/api/masters/ledgers')).find((l) => l.id === alpha).address === 'New Alpha Address', 'Yes saves them on the ledger');
  await set('#ig-name', 'Foxtrot New'); await set('#ig-gstin', gstin('07', 8)); await wait(200);
  await click('#ig-new-party'); await wait(600);
  assert((await val('#m-ledger-name')) === 'Foxtrot New' && (await val('#m-ledger-gstin')) === gstin('07', 8) && String(await val('#m-ledger-group')) === String(gid('Sundry Debtors')) && String(await val('#m-ledger-state')).endsWith('07'), 'new customer form is prefilled from the invoice');
  await ev("closeModal('createLedgerModal'); window.__confirms = []; true");
  await set('#ig-gstin', gstin('29', 2)); await wait(150);
  await click('#ig-new-party'); await wait(500);
  assert((await val('#v-party-ledger')) === String(bravo) && !(await shown('#createLedgerModal')), 'a GSTIN already saved is used instead of creating a duplicate');

  // ---------------------------------------------------------------- filling GSTINs in bulk
  const download = await new Promise((resolve) => { http.get(base + '/api/ledger-import/gstin-sheet', { headers: { Authorization: 'Bearer ' + admin } }, (res) => { const b = []; res.on('data', (c) => b.push(c)); res.on('end', () => resolve(Buffer.concat(b))); }); });
  const XLSX = require('xlsx');
  const sheet = XLSX.utils.sheet_to_json(XLSX.read(download, { type: 'buffer' }).Sheets.Ledgers, { header: 1, defval: '' });
  const names = sheet.slice(1).map((r) => r[0]);
  assert(names.includes('Walkin Unreg') && names.includes('Vendor Small') && !names.includes('Bravo Traders'), 'the sheet lists only parties without a GSTIN', names.join());
  const gcol = sheet[0].indexOf('GSTIN');
  const filled = sheet.map((r) => (r[0] === 'Vendor Small' ? r.map((c, i) => (i === gcol ? gstin('32', 11) : c)) : r));
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(filled), 'Ledgers');
  const parsed = (await api('POST', '/api/ledger-import/parse', admin, { filename: 'p.xlsx', content_base64: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }).toString('base64') })).data;
  const rows = parsed.rows.map((r) => { const o = { row: r.row, action: 'update' }; parsed.headers.forEach((h, i) => { if (h.field) o[h.field] = r.cells[i]; }); return o; });
  const done = await api('POST', '/api/ledger-import/commit', admin, { rows });
  const after = (await q('/api/masters/ledgers')).find((l) => l.id === vUn);
  assert(done.success && after.gstin === gstin('32', 11) && after.state_code === '32' && after.opening_balance === 0, 'uploading the filled sheet puts the GSTIN and state on the existing ledger', JSON.stringify([done.error || done.data.summary, after.gstin, after.state_code]));

  // ---------------------------------------------------------------- print and permissions
  const html = await new Promise((resolve) => { const r = http.request(base + '/api/print/voucher/' + first.id + '/preview', { method: 'POST', headers: { Authorization: 'Bearer ' + admin } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve(b)); }); r.end(); });
  assert(html.includes(gstin('29', 2)) && html.includes('12 Changed Street'), 'the printed invoice shows its own GSTIN and address');
  await api('POST', '/api/auth/users', admin, { full_name: 'Entry Person', username: 'entry.one', role: 'Data Entry', password: 'Entry-Pw-2026!', email: 'e@example.test' });
  let de = (await api('POST', '/api/auth/login', null, { username: 'entry.one', password: 'Entry-Pw-2026!' })).data;
  if (de.must_change_password) { await api('POST', '/api/auth/change-password', de.token, { current_password: 'Entry-Pw-2026!', new_password: 'Entry-Pw-2027!' }); de = (await api('POST', '/api/auth/login', null, { username: 'entry.one', password: 'Entry-Pw-2027!' })).data; }
  const refused = await api('POST', '/api/vouchers', de.token, { voucher_type: 'Sales', date: first.date, party_ledger_id: bravo, gst: { manual_tax: true },
    entries: [{ ledger_id: bravo, debit_amount: 100, credit_amount: 0 }, { ledger_id: sales, debit_amount: 0, credit_amount: 100 }] });
  assert(refused.success === false && /tax|rate|permission|role/i.test(refused.error), 'a data entry user cannot override the tax', JSON.stringify(refused));
  assert(!errors.length, 'no script errors', errors.join(' | '));
  if (process.env.RRE_SHOT) {
    await open('Sales'); await party(alpha); await line(1, i18, 1, 1000); await line(2, i5, 2, 500);
    await typeIn('#ig-gstin', '3');
    await ev("document.querySelector('#inv-gst-panel').scrollIntoView({ block: 'start' }); true"); await typeIn('#ig-gstin', '3');
    const shot = await cdp('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(process.env.RRE_SHOT, Buffer.from(shot.result.data, 'base64'));
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  ws.close(); edge.kill();
}

main().catch((e) => { console.error(e); failed++; }).finally(() => process.exit(failed ? 1 : 0));
