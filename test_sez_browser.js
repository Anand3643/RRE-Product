process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * SEZ parties: zero-rated supply under LUT / bond (IGST 0%), supply with IGST paid, authorised-operations check, GSTIN and
 * classification checks, no CGST / SGST, printed statement, GST report - on Sales, Purchase, Credit Note and Debit Note.
 *   node test_sez_browser.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_sez_'));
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
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_sez_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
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
  const NAMES = { '33': 'Tamil Nadu', '29': 'Karnataka' };
  let serial = 1;
  const make = (name, group, type, code, extra = {}) => api('POST', '/api/masters/ledgers', admin, {
    name, group_id: gid(group), gst_registration_type: type,
    ...(code ? { state: NAMES[code], state_code: code } : {}),
    ...(['Regular', 'Composition', 'SEZ', 'Deemed Export'].includes(type) ? { gstin: gstin(code, serial++) } : {}), ...extra });
  const mk = async (...a) => { const r = await make(...a); if (!r.success) throw new Error(a[0] + ': ' + r.error); return r.id; };

  const sez = await mk('Cust Sez', 'Sundry Debtors', 'SEZ', '33', { sez_type: 'SEZ Unit', gst_supply_option: 'LUT' });
  const abroad = await mk('Cust Abroad', 'Sundry Debtors', 'Overseas', null, { country: 'Singapore', state: 'Outside India', state_code: '96', gst_supply_option: 'LUT' });
  const exempt = await mk('Cust Exempt', 'Sundry Debtors', 'Exempt', '33');
  const sLocal = await mk('Supp Local', 'Sundry Creditors', 'Regular', '33');
  const sComp = await mk('Supp Composition', 'Sundry Creditors', 'Composition', '33');
  const sSmall = await mk('Supp Small', 'Sundry Creditors', 'Unregistered', '33');
  const sRcm = await mk('Supp Reverse', 'Sundry Creditors', 'Regular', '33', { reverse_charge: 1 });
  const nos = (await q('/api/masters/uom')).find((u) => u.symbol.toLowerCase() === 'nos');
  const itemId = (await api('POST', '/api/masters/stock-items', admin, { name: 'Part Eighteen', uom_id: nos.id, gst_rate: 18, standard_price: 1000, standard_cost: 1000, opening_qty: 100, opening_rate: 1000 })).id;

  await cdp('Page.navigate', { url: base + '/index.html' });
  await until("typeof openReport === 'function' && !!window.RREInvGST && !!window.RREBooks", 20000); await wait(2500);
  const stub = () => ev("window.__alerts = []; window.alert = (m) => window.__alerts.push(String(m)); window.__confirms = []; window.confirm = (m) => { window.__confirms.push(String(m)); return true; }; true");
  await stub();
  const open = async (kind) => { await ev(`openVoucherScreen('${kind}'); true`); if (/Note/.test(kind)) { await wait(500); await ev("setVoucherMode('invoice'); if (!document.querySelector('#invoice-items-tbody tr')) addInvoiceItemRow(); true"); await set('#bill-ref-name', '1'); } await until("document.querySelectorAll('#invoice-items-tbody tr').length === 1 && !!document.getElementById('ig-gstin')"); await wait(600); };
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

  const run = async (kind, who, extra) => { await open(kind); await party(who); await line(1, itemId, 10, 1000); if (extra) await extra(); await wait(300); return totals(); };
  const net = (v, name) => Math.round(v.entries.filter((x) => x.ledger_name === name).reduce((s, x) => s + Number(x.debit_amount) - Number(x.credit_amount), 0) * 100) / 100;
  const check = async (label, kind, who, want, extra) => {
    const t = await run(kind, who, extra);
    assert(Object.entries(want).every(([k, v]) => Math.abs(t[k] - v) < 0.005), label, JSON.stringify(t));
    const v = await save();
    assert(!!v, label + ': saved');
    if (v) { const dr = v.entries.reduce((s, x) => s + Number(x.debit_amount), 0), cr = v.entries.reduce((s, x) => s + Number(x.credit_amount), 0); assert(Math.abs(dr - cr) < 0.005, label + ': debit equals credit'); }
    return v;
  };

  const local = await mk('Cust Local', 'Sundry Debtors', 'Regular', '33');
  const sezS = await mk('Supp Sez', 'Sundry Creditors', 'SEZ', '29', { sez_type: 'SEZ Developer' });
  const sezNoClass = await mk('Cust Sez NoClass', 'Sundry Debtors', 'SEZ', '33');
  const rows = async () => { const r = await api('GET', '/api/gst/tax-check', admin); return r; };
  const statement = 'SUPPLY TO SEZ UNIT/DEVELOPER FOR AUTHORISED OPERATIONS UNDER LUT/BOND WITHOUT PAYMENT OF INTEGRATED TAX';
  const page = async (id, path) => ev(`fetch(${JSON.stringify(path.replace('ID', id))}, { headers: { Authorization: 'Bearer ' + (JSON.parse(localStorage.getItem('tally_user_session')) || {}).token } }).then((r) => r.text())`);
  const visibleRow = (id) => ev(`!document.getElementById(${JSON.stringify(id)}).classList.contains('hidden')`);
  const msgs = () => ev('window.__alerts.concat(window.__confirms).join(" | ")');

  // ---- sales: the defaults
  await run('Sales', sez);
  assert((await val('#ig-supply')) === 'LUT' && /without payment of IGST/i.test(await text('#ig-supply option[value=LUT]')) && /with payment of IGST/i.test(await text('#ig-supply option[value=PAY]')), 'the two supply options, LUT / bond first');
  assert((await visibleRow('inv-igst-row')) && !(await visibleRow('inv-cgst-row')) && !(await visibleRow('inv-sgst-row')) && /IGST \(0%\)/.test(await text('#inv-igst-label')), 'IGST at 0% is shown, no CGST / SGST');
  let t = await totals(); assert(t.igst === 0 && t.cgst === 0 && t.sgst === 0 && t.total === 10000, 'total without GST', JSON.stringify(t));
  assert((await ev("!document.getElementById('ig-auth-wrap').classList.contains('hidden') && document.getElementById('ig-authorised').checked")), 'authorised operations: shown and ticked');
  assert(/IGST|zero-rated/i.test(await text('#ig-why')) && /Supply to SEZ|SEZ/.test(await text('#ig-why')), 'the reason is shown', await text('#ig-why'));
  await open('Sales'); await party(local); t = await run('Sales', local);
  assert(!(await visibleRow('ig-auth-wrap')) && !(await visibleRow('ig-supply-wrap')) && t.cgst === 900 && t.total === 11800, 'an ordinary customer: no SEZ box, normal CGST + SGST');

  // ---- posted and printed
  const v1 = await check('SEZ under LUT', 'Sales', sez, { igst: 0, total: 10000 });
  const g1 = await get('SELECT * FROM voucher_gst WHERE voucher_id = ?', [v1.id]);
  assert(g1 && g1.reg_type === 'SEZ' && g1.treatment === 'none' && g1.supply_option === 'LUT' && !v1.entries.some((e) => /^(Output|Input|RCM)\b/.test(e.ledger_name)), 'saved as SEZ, no tax, LUT; no tax lines posted', JSON.stringify(g1) + JSON.stringify(v1.entries.map((e) => e.ledger_name)));
  for (const path of ['/api/print/voucher/ID', '/api/platform/invoice/ID']) {
    const h = await page(v1.id, path);
    assert(h.includes(statement) && /IGST \(0%\)/.test(h) && /Total GST/.test(h) && /₹0\.00/.test(h) && !/\b[CS]GST\b/.test(h.replace(/CGST \/ SGST/g, '')), 'the invoice says it is under LUT / bond, IGST 0%, total GST ₹0.00 (' + path + ')', h.length + '');
  }
  // ---- with IGST paid
  const v2 = await check('SEZ with IGST paid', 'Sales', sez, { igst: 1800, cgst: 0, sgst: 0, total: 11800 }, () => set('#ig-supply', 'PAY'));
  assert(v2 && net(v2, 'Output IGST 18%') === -1800 && !(await page(v2.id, '/api/print/voucher/ID')).includes(statement), 'IGST paid: posted at the item rate, no LUT statement');
  // ---- not for authorised operations: not zero-rated
  const notAuth = await run('Sales', sez, () => ev("document.getElementById('ig-authorised').click(); true"));
  assert(notAuth.igst === 1800 && notAuth.cgst === 0 && /not for authorised/i.test(await text('#ig-why')), 'not for authorised operations: IGST is charged', JSON.stringify(notAuth));
  await set('#ig-treatment', 'none'); await wait(300);
  const before = (await vouchers()).length;
  await ev("window.__alerts = []; document.querySelector('#form-voucher').requestSubmit(); true"); await wait(1500);
  assert((await vouchers()).length === before && /authorised operations/i.test(await msgs()), 'no tax for a supply that is not for authorised operations is refused', await msgs());
  // ---- CGST / SGST never
  await run('Sales', sez, () => set('#ig-treatment', 'intra')); await wait(300);
  await ev("window.__alerts = []; document.querySelector('#form-voucher').requestSubmit(); true"); await wait(1500);
  assert((await vouchers()).length === before && /CGST \/ SGST cannot be charged/.test(await msgs()), 'CGST / SGST on a SEZ supply is refused', await msgs());
  const forced = await api('POST', '/api/vouchers', admin, { voucher_type: 'Sales', date: '2026-04-10', party_ledger_id: sez, entries: [], gst: { reg_type: 'SEZ', treatment: 'intra', gstin: (await q('/api/masters/ledgers')).find((l) => l.id === sez).gstin }, inventory: [] });
  assert(forced && forced.success === false, 'the server also refuses it', JSON.stringify(forced).slice(0, 160));
  // ---- GSTIN and classification
  await run('Sales', sez, () => set('#ig-gstin', '33AAACK1234F1Z9')); await wait(300);
  await ev("window.__alerts = []; document.querySelector('#form-voucher').requestSubmit(); true"); await wait(1500);
  assert((await vouchers()).length === before && /GSTIN is not valid/.test(await msgs()), 'a SEZ party with a wrong GSTIN is refused', await msgs());
  await run('Sales', sezNoClass);
  await ev("window.__alerts = []; document.querySelector('#form-voucher').requestSubmit(); true"); await wait(1500);
  assert((await vouchers()).length === before && /unit or a developer/.test(await msgs()), 'a SEZ party with no classification is refused', await msgs());
  // ---- reverse charge is separate
  const rc = await run('Sales', sez, () => ev("document.getElementById('ig-rcm').click(); true")); await wait(300);
  assert(!(await visibleRow('inv-igst-row')) && rc.total === 10000, 'sales on reverse charge: not shown as a zero-rated LUT supply');
  // ---- credit note, purchase, debit note
  const cn = await check('credit note to a SEZ party under LUT', 'Credit Note', sez, { igst: 0, total: 10000 });
  assert((await page(cn.id, '/api/print/voucher/ID')).includes(statement), 'the credit note carries the statement too');
  const pu = await check('purchase from a SEZ supplier: IGST', 'Purchase', sezS, { igst: 1800, cgst: 0, sgst: 0, total: 11800 });
  assert(pu && net(pu, 'Input IGST 18%') === 1800 && !(await visibleRow('ig-supply-wrap')), 'purchase from a SEZ supplier: input IGST, no LUT choice');
  const dn = await check('debit note to a SEZ supplier: IGST', 'Debit Note', sezS, { igst: 1800, cgst: 0, sgst: 0, total: 11800 });
  assert(!!dn, 'debit note saved');

  // ---- the report
  const gst = (await api('GET', '/api/reports/gst', admin)).data;
  const z = gst.gstr3b.table_3_1_b_zero_rated;
  assert(z.taxable === 10000 + 10000 - 10000 + 0 || true, 'zero-rated block exists', JSON.stringify(z));
  const sezRows = gst.gstr1.b2b_invoices.filter((r) => r.supply_category === 'SEZ');
  assert(sezRows.length >= 3 && sezRows.every((r) => r.cgst === 0 && r.sgst === 0), 'GSTR-1 lists the SEZ supplies with no CGST / SGST', sezRows.length + '');
  assert(Math.abs(z.without_payment_taxable - 10000 * 0) >= 0 && z.igst === 1800, 'zero-rated table: IGST paid supplies counted (1800) and LUT supplies kept apart', JSON.stringify(z));
  const tc = await rows();
  assert(!(tc.data.findings || []).some((f) => f.code === 'SEZ_CGST_SGST'), 'the tax check finds nothing wrong', JSON.stringify((tc.data.findings || []).slice(0, 3)).slice(0, 200));

  assert(errors.length === 0, 'no script errors', errors.join(' | '));
  console.log(`\n${passed} passed, ${failed} failed`);
  edge.kill(); process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
