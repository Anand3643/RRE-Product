process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * GST treatment by the party's GST registration type (ledger form, voucher screen, posting, GST report) and the Account Books
 * topics Sundry Debtors / Sundry Creditors. Runs on a temporary database. Skips (exit 0) when Edge is not installed.
 *   node test_gst_treatment_browser.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_gsttr_'));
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
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_gsttr_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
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

  // ---------------------------------------------------------------- what the server refuses
  let r = await api('POST', '/api/masters/ledgers', admin, { name: 'No Gstin', group_id: gid('Sundry Debtors'), gst_registration_type: 'Regular', state: 'Tamil Nadu', state_code: '33' });
  assert(!r.success && /GSTIN/.test(r.error), 'a Regular ledger without GSTIN is refused', r.error);
  r = await make('Wrong State', 'Sundry Debtors', 'Regular', '29', { state: 'Tamil Nadu', state_code: '33' });
  assert(!r.success && /state code/.test(r.error), 'a GSTIN of another state is refused', r.error);
  r = await make('No Country', 'Sundry Debtors', 'Overseas', null, { country: 'India' });
  assert(!r.success && /country/.test(r.error), 'an overseas ledger needs a foreign country', r.error);
  r = await make('Bad Rate', 'Sundry Debtors', '', '33', { default_tax_rate: 17 });
  assert(!r.success && /tax rate/.test(r.error), 'an invalid default tax rate is refused', r.error);

  const local = await mk('Cust Local', 'Sundry Debtors', 'Regular', '33');
  const far = await mk('Cust Karnataka', 'Sundry Debtors', 'Regular', '29');
  const walk = await mk('Cust Consumer', 'Sundry Debtors', 'Unregistered', '33');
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

  await check('regular, same state: CGST 900 + SGST 900', 'Sales', local, { cgst: 900, sgst: 900, igst: 0, total: 11800 });
  await check('regular, other state: IGST 1800', 'Sales', far, { cgst: 0, sgst: 0, igst: 1800, total: 11800 });
  await check('unregistered customer is still taxed', 'Sales', walk, { cgst: 900, sgst: 900, total: 11800 });
  await check('SEZ under LUT: no tax', 'Sales', sez, { cgst: 0, sgst: 0, igst: 0, total: 10000 });
  await check('SEZ with tax paid: IGST even in the same state', 'Sales', sez, { cgst: 0, igst: 1800, total: 11800 }, () => set('#ig-supply', 'PAY'));
  await check('export under LUT: no tax', 'Sales', abroad, { cgst: 0, sgst: 0, igst: 0, total: 10000 });
  const exp = await check('export with IGST paid', 'Sales', abroad, { cgst: 0, sgst: 0, igst: 1800, total: 11800 }, () => set('#ig-supply', 'PAY'));
  await check('exempt party: no tax', 'Sales', exempt, { cgst: 0, sgst: 0, igst: 0, total: 10000 });
  await check('purchase, regular: input CGST + SGST', 'Purchase', sLocal, { cgst: 900, sgst: 900, total: 11800 });
  await check('purchase from a composition dealer: no tax', 'Purchase', sComp, { cgst: 0, sgst: 0, igst: 0, total: 10000 });
  await check('purchase from an unregistered supplier: no tax', 'Purchase', sSmall, { cgst: 0, sgst: 0, igst: 0, total: 10000 });
  const rcm = await check('reverse charge purchase: supplier is owed the taxable value', 'Purchase', sRcm, { cgst: 900, sgst: 900, total: 10000 });
  if (rcm) {
    assert(net(rcm, 'Supp Reverse') === -10000, 'reverse charge: the supplier is credited 10000', net(rcm, 'Supp Reverse'));
    assert(net(rcm, 'Input CGST 9%') === 900 || net(rcm, 'Input CGST') === 900, 'reverse charge: input tax is booked', JSON.stringify(rcm.entries.map((e) => e.ledger_name)));
    assert(net(rcm, 'RCM CGST 9%') === -900 && net(rcm, 'RCM SGST 9%') === -900, 'reverse charge: the liability is booked');
    await ev(`openVoucherForAlter(${rcm.id}); true`); await until("document.getElementById('v-title').textContent.startsWith('Alter')"); await wait(1500);
    const t = await totals();
    assert(t.cgst === 900 && t.sgst === 900 && t.total === 10000, 'altering a reverse charge voucher shows the tax once', JSON.stringify(t));
    await ev("window.__alerts = []; document.querySelector('#form-voucher').requestSubmit(); true"); await wait(2500);
    const again = (await api('GET', '/api/vouchers/' + rcm.id, admin)).data;
    assert(net(again, 'RCM CGST 9%') === -900 && net(again, 'Supp Reverse') === -10000 && again.entries.length === rcm.entries.length, 'saving the alteration does not double the tax', JSON.stringify(await ev('window.__alerts')));
  }
  if (exp) {
    await ev(`openVoucherForAlter(${exp.id}); true`); await until("document.getElementById('v-title').textContent.startsWith('Alter')"); await wait(1500);
    assert((await val('#ig-supply')) === 'PAY' && (await totals()).igst === 1800, 'altering an export keeps its IGST');
  }

  // ---------------------------------------------------------------- the GST report
  const rep = (await api('GET', '/api/reports/gst', admin)).data;
  assert(rep.gstr3b.table_3_1_d_reverse_charge.total === 1800, 'GSTR-3B shows the reverse charge liability', JSON.stringify(rep.gstr3b.table_3_1_d_reverse_charge));
  assert([...rep.gstr1.b2b_invoices, ...rep.gstr1.b2c_invoices].some((i) => i.supply_category === 'Overseas'), 'GSTR-1 marks exports');
  const mine = [...rep.gstr1.b2b_invoices, ...rep.gstr1.b2c_invoices].filter((i) => /^Cust /.test(i.party_name)), sum = (k) => mine.reduce((a, i) => a + i[k], 0);
  assert(sum('igst') === 1800 * 3 && sum('cgst') === 1800, 'GSTR-1 totals: tax counted once', JSON.stringify([sum('igst'), sum('cgst')]));
  const checks = (await api('GET', '/api/gst/tax-check', admin));
  const bad = checks.success ? checks.data.findings.filter((f) => /^(Cust|Supp) /.test(f.party || '') && /MISMATCH|INTRASTATE|INTERSTATE|ASYMMETRY/.test(f.code)) : [checks.error];
  assert(checks.success && !bad.length, 'the tax checks raise nothing for these', JSON.stringify(bad.slice(0, 4)));

  // ---------------------------------------------------------------- the ledger form
  await ev("openModal('createLedgerModal'); setLedgerFormMode(null); true"); await wait(600);
  assert((await ev("[...document.querySelectorAll('#m-ledger-regtype option')].length")) === 10, 'nine GST types and "Not set"');
  await set('#m-ledger-regtype', 'Overseas');
  assert(!(await shown('#m-ledger-state')) && (await shown('#m-ledger-supply')), 'overseas: no state, LUT / IGST choice');
  await set('#m-ledger-regtype', 'SEZ');
  assert((await shown('#m-ledger-state')) && (await shown('#m-ledger-sez')), 'SEZ: state and classification');
  await set('#m-ledger-regtype', 'Non-GST');
  assert((await val('#m-ledger-gstapp')) === 'No' && !(await shown('#m-ledger-gstin')), 'Non-GST: GST off, no GSTIN');
  await set('#m-ledger-regtype', 'Regular');
  assert((await val('#m-ledger-gstapp')) === '' && (await shown('#m-ledger-gstin')), 'back to Regular');
  await ev(`closeModal('createLedgerModal'); openLedgerForAlter(${sez}); true`); await wait(1500);
  assert((await val('#m-ledger-regtype')) === 'SEZ' && (await val('#m-ledger-sez')) === 'SEZ Unit', 'the saved GST details open for alteration');
  await ev("window.__alerts = []; document.getElementById('m-ledger-name').closest('form').requestSubmit(); true"); await wait(1500);
  assert(/altered/i.test(await lastAlert()), 'and save again', await lastAlert());

  // ---------------------------------------------------------------- Account Books
  await ev('openAccountBooks(); true'); await wait(1200);
  const tree = await ev("[...document.querySelectorAll('#ab-tree [role=treeitem][aria-level=\"2\"] > .ab-row .ab-name')].map((e) => e.textContent)");
  assert(tree.slice(0, 10).join('|') === 'Cash/Bank Books|Ledger Accounts|Group Summary|Group Vouchers|Sundry Debtors|Sundry Creditors|Sales Register|Purchase Register|Journal Register|Day Book', 'the main topics, in order', tree.join('|'));
  const openTopic = async (name) => { await ev('openAccountBooks(); true'); await wait(900); await ev(`[...document.querySelectorAll('#ab-tree .ab-name')].find((e) => e.textContent === ${JSON.stringify(name)}).click(); true`); await wait(1500); };
  for (const [name, who, gone] of [['Sundry Debtors', 'Cust Local', 'Supp Local'], ['Sundry Creditors', 'Supp Local', 'Cust Local']]) {
    await openTopic(name);
    const body = await text('#lb-body');
    assert((await text('#lb-title')) === name && body.includes(who) && !body.includes(gone), name + ' lists its own parties');
    assert((await ev("[...document.querySelectorAll('#lb-body th')].map((e) => e.textContent).join()")) === 'Ledger,Opening,Debit,Credit,Closing', name + ': opening, debit, credit, closing');
    assert((await shown('#lb-from')) && (await shown('#lb-print')) && (await shown('#lb-pdf')), name + ': dates, print, PDF');
    await ev(`[...document.querySelectorAll('#lb-body tr[data-lid]')].find((e) => e.textContent.includes(${JSON.stringify(who)})).click(); true`); await wait(1500);
    assert((await text('#lv-title')).includes(who) && (await ev("document.querySelectorAll('#lv-body tr[data-vid]').length")) > 0 && (await shown('#lv-pdf')), name + ': a party opens its vouchers');
  }
  const bal = (await api('GET', '/api/reports/group-balances?groups=Sundry%20Creditors', admin)).data;
  const rc = bal.rows.find((x) => x.name === 'Supp Reverse');
  assert(rc && rc.closing === -10000 && rc.credit === 10000, 'the creditor balance is the taxable value', JSON.stringify(rc));
  const later = (await api('GET', '/api/reports/group-balances?groups=Sundry%20Creditors&from=2099-01-01', admin)).data.rows.find((x) => x.name === 'Supp Reverse');
  assert(later && later.opening === -10000 && later.debit === 0 && later.credit === 0, 'a later period carries it as the opening balance', JSON.stringify(later));

  assert(errors.length === 0, 'no script errors', errors.join(' | '));
  console.log(`\n${passed} passed, ${failed} failed`);
  edge.kill(); process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
