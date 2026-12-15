process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * Alt + C on a voucher alters the selected ledger in place (real key presses), on every voucher type, and returns to the voucher
 * with everything typed still there. Runs on a temporary database. Skips (exit 0) when Edge is not installed.
 *   node test_altc_browser.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_altc_'));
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
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_altc_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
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

  const press = async (code, key, vk, modifiers = 0) => {
    const ev0 = { modifiers, key, code, windowsVirtualKeyCode: vk };
    await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...ev0 });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...ev0 });
  };
  const altC = async () => { await press('KeyC', 'c', 67, 1); await wait(900); };
  const ctrlS = async () => { await press('KeyS', 's', 83, 2); await wait(1300); };
  const altS = async () => { await press('KeyS', 's', 83, 1); await wait(1300); };
  const esc = async () => { await press('Escape', 'Escape', 27); await wait(600); };
  const formOpen = () => shown('#createLedgerModal');
  const title = () => text('#m-ledger-title');
  const focusOn = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.focus(); return document.activeElement === el; })()`);
  const focused = (sel) => ev(`document.activeElement === document.querySelector(${JSON.stringify(sel)})`);
  const count = async () => (await get('SELECT COUNT(*) AS n FROM ledgers')).n;
  const row = (id) => get('SELECT * FROM ledgers WHERE id = ?', [id]);
  const openV = async (t) => { await ev(`openVoucherScreen(${JSON.stringify(t)}); true`); await wait(1300); };
  await ev("window.confirm = () => true; true");

  const cust = await mk('Cust Alpha', 'Sundry Debtors', 'Regular', '33', { address: 'Old Street' });
  const supp = await mk('Supp Beta', 'Sundry Creditors', 'Regular', '33');
  const rent = await mk('Rent Test', 'Indirect Expenses', '', null);
  const bank2 = await mk('Test Bank', 'Bank Accounts', '', null);
  await ev('loadMasters()'); await wait(500);
  const before = await count();

  // ---------------------------------------------------------------- every voucher type: open the selected ledger, leave with Esc
  const cases = [['Sales', cust], ['Purchase', supp], ['Payment', rent], ['Receipt', cust], ['Contra', bank2], ['Journal', rent], ['Debit Note', supp], ['Credit Note', cust]];
  for (const [type_, lid] of cases) {
    await openV(type_);
    const sel = await ev(`(() => { const vis = (e) => e && e.getClientRects().length && !e.closest('.hidden'); const el = [...document.querySelectorAll('#c-from, #v-party-ledger, #view-voucher .entry-ledger')].find((e) => vis(e) && [...e.options].some((o) => o.value === '${lid}')); if (!el) return ''; el.setAttribute('data-t', '1'); el.value = '${lid}'; el.dispatchEvent(new Event('change', { bubbles: true })); return '[data-t="1"]'; })()`);
    assert(!!sel, type_ + ': a ledger list offers the ledger');
    if (!sel) continue;
    await focusOn(sel); await altC();
    const name = (await row(lid)).name;
    assert((await formOpen()) && (await title()) === `Ledger Alteration — ${name}` && (await val('#m-ledger-name')) === name, type_ + ': Alt+C opens the alteration of ' + name, await title());
    await esc();
    assert(!(await formOpen()) && (await focused(sel)) && (await ev("appState.currentView === 'view-voucher' && !appState.editingLedger")), type_ + ': Esc returns to the same field');
    await ev(`document.querySelector('${sel}').removeAttribute('data-t'); true`);
  }
  assert((await count()) === before, 'no ledger was created');

  // ---------------------------------------------------------------- sales invoice: alter, save with Ctrl+S, nothing typed is lost
  await openV('Sales');
  await set('#v-party-ledger', String(cust));
  await set('#v-date', await ev("document.querySelector('#v-date').value"));
  await set('#v-ref', 'PO-77'); await set('#v-narration', 'keep this narration'); await set('#ig-shipping', 'Ship to dock 4');
  await ev("(() => { const s = document.querySelector('#invoice-items-tbody .item-select'); s.value = [...s.options].find((o) => /^\\d+$/.test(o.value)).value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
  await wait(400);
  await set('#invoice-items-tbody .item-qty', '3'); await set('#invoice-items-tbody .item-rate', '1000');
  await wait(300);
  const snap = async () => ({ no: await val('#v-no'), date: await val('#v-date'), ref: await val('#v-ref'), nar: await val('#v-narration'), item: await val('#invoice-items-tbody .item-select'), qty: await val('#invoice-items-tbody .item-qty'), rate: await val('#invoice-items-tbody .item-rate'), ship: await val('#ig-shipping'), rows: await ev("document.querySelectorAll('#invoice-items-tbody tr').length") });
  const s0 = await snap();
  assert((await ev('window.RREInvGST.treatment().kind')) === 'intra', 'before: intra-state');
  await focusOn('#v-party-ledger'); await altC();
  await set('#m-ledger-name', 'Cust Alpha Traders');
  await set('#m-ledger-gstin', gstin('29', 91)); await wait(200); await set('#m-ledger-state', 'Karnataka|29');
  await set('#m-ledger-address', 'New Road'); await set('#m-ledger-phone', '9876543210'); await set('#m-ledger-email', 'a@example.test'); await set('#m-ledger-creditdays', '45');
  const alerts0 = await ev('window.__alerts.length');
  await ctrlS();
  let l = await row(cust);
  assert(!(await formOpen()) && l.name === 'Cust Alpha Traders' && l.state_code === '29' && l.phone === '9876543210' && l.email === 'a@example.test' && l.credit_period === 45 && l.address === 'New Road', 'Ctrl+S saves the same ledger record', JSON.stringify(l) + ' ' + (await lastAlert()));
  assert((await ev('window.__alerts.length')) === alerts0 && (await count()) === before, 'no message box to dismiss, no new ledger', await lastAlert());
  const s1 = await snap();
  assert(JSON.stringify(s0) === JSON.stringify(s1), 'number, date, reference, narration, item, quantity, rate and shipping address are unchanged', JSON.stringify(s0) + ' / ' + JSON.stringify(s1));
  assert((await ev("document.querySelector('#v-party-ledger').selectedOptions[0].textContent")) === 'Cust Alpha Traders' && (await val('#v-party-ledger')) === String(cust), 'the voucher shows the new name');
  assert((await val('#ig-gstin')) === gstin('29', 91) && (await val('#ig-statecode')) === '29' && (await val('#ig-billing')) === 'New Road' && (await ev('window.RREInvGST.treatment().kind')) === 'inter', 'the party details are refreshed and the tax becomes inter-state', await val('#ig-statecode'));
  assert(await focused('#v-party-ledger'), 'the cursor is back on the party');
  await ev("document.querySelector('#view-voucher form').requestSubmit(); true"); await wait(2500);
  const v = await get("SELECT * FROM vouchers WHERE reference_no = 'PO-77'");
  const taxes = v ? await get("SELECT GROUP_CONCAT(l.name) AS n FROM ledger_entries e JOIN ledgers l ON l.id = e.ledger_id WHERE e.voucher_id = ?", [v.id]) : null;
  assert(v && v.party_ledger_id === cust && v.narration === 'keep this narration', 'the voucher then saves with what was typed', JSON.stringify(v) + ' ' + (await lastAlert()));
  assert(taxes && /IGST/.test(taxes.n) && !/CGST/.test(taxes.n), 'posted with IGST, not CGST', taxes && taxes.n);

  // ---------------------------------------------------------------- altering a saved voucher stays an alteration
  await ev(`openVoucherForAlter(${v.id}); true`); await wait(2000);
  await focusOn('#v-party-ledger'); await altC(); await set('#m-ledger-phone', '9000000000'); await altS();
  assert((await row(cust)).phone === '9000000000' && (await ev('appState.editingVoucher && appState.editingVoucher.id')) === v.id && (await val('#v-narration')) === 'keep this narration', 'Alt+S saves; the saved voucher is still the one being altered');

  // ---------------------------------------------------------------- journal: the row being typed in; cancel changes nothing
  await openV('Journal');
  await ev(`(() => { const r = document.querySelectorAll('#voucher-entries-tbody tr'); const pick = (tr, id) => { const s = tr.querySelector('.entry-ledger'); s.value = String(id); s.dispatchEvent(new Event('change', { bubbles: true })); }; pick(r[0], ${rent}); pick(r[1], ${supp}); const n = r[1].querySelectorAll('input[type=number]')[0]; n.id = 't-amt'; n.value = '555'; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await set('#v-narration', 'journal note');
  await focusOn('#t-amt'); await altC();
  assert((await title()) === 'Ledger Alteration — Supp Beta', 'from the amount field: the ledger of that row', await title());
  await set('#m-ledger-name', 'Should Not Save');
  await ev("[...document.querySelectorAll('#createLedgerModal button')].find((b) => b.textContent.trim() === 'Cancel').click(); true"); await wait(500);
  assert((await row(supp)).name === 'Supp Beta' && !(await formOpen()) && (await val('#t-amt')) === '555' && (await val('#v-narration')) === 'journal note' && (await focused('#t-amt')), 'Cancel: nothing saved, the voucher as it was');
  await altC(); await set('#m-ledger-name', 'Rent Test'); await ctrlS();
  assert((await formOpen()) && /already exists/.test(await lastAlert()) && (await row(supp)).name === 'Supp Beta', 'a duplicate name is refused and the form stays open', await lastAlert());
  await esc();
  await set('#v-narration', 'journal note');

  // the search box over a list, and the last used list after the focus moved elsewhere
  const searched = await ev("(() => { const s = document.querySelector('#voucher-entries-tbody .entry-ledger'); if (!s._search) return false; s._search.id = 't-search'; return true; })()");
  if (searched) {
    await focusOn('#t-search'); await set('#t-search', 'Test Bank'); await altC();
    assert((await title()) === 'Ledger Alteration — Test Bank', 'from the search box: the highlighted match', await title());
    await esc();
    await set('#t-search', 'zzzz-nothing'); await focusOn('#t-search'); await altC();
    assert(!(await formOpen()) && /Select a ledger first/.test(await text('#rre-qa-note')), 'no match highlighted: nothing opens', await text('#createLedgerModal'));
    await set('#t-search', '');
  }
  await set('#voucher-entries-tbody .entry-ledger', String(rent)); await focusOn('#voucher-entries-tbody .entry-ledger'); await focusOn('#v-narration'); await altC();
  assert((await title()) === 'Ledger Alteration — Rent Test', 'from the narration: the ledger last used', await title());
  await esc();

  // mouse, and the screens where Alt+C keeps its old meaning
  await openV('Sales'); await set('#v-party-ledger', String(cust));
  await click('#btn-party-alter'); await wait(900);
  assert((await title()) === 'Ledger Alteration — Cust Alpha Traders', 'the link opens the same alteration', await title());
  await esc();
  await ev('showGateway(); true'); await wait(600);
  await altC();
  assert((await formOpen()) && (await title()).startsWith('Ledger Creation') && (await val('#m-ledger-name')) === '' && (await val('#m-ledger-phone')) === '', 'outside vouchers Alt+C still creates, with a clean form', await title());
  await esc();

  assert(errors.length === 0, 'no script errors', errors.join(' | '));
  console.log(`\n${passed} passed, ${failed} failed`);
  edge.kill(); process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
