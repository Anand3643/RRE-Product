process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * Alt+S = Save, everywhere, in a real browser (headless Microsoft Edge over the DevTools protocol; real key presses): on every kind of
 * data-entry screen - master forms, vouchers, quotations, company details, inventory items / customers / suppliers - Alt+S runs the same
 * save as the Save button, on the form that is active (a window opened over a screen saves the window, not the screen); an incomplete
 * or unbalanced form is refused with the usual message and stays as it is; a save that cannot reach the server keeps what was typed and
 * says so; pressing it again does not save twice; a user without the permission cannot save. Save buttons say "(Alt + S)".
 * Runs on a throw-away company. Skips (exit 0) when Edge is not installed.   npm run test:alts
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_alts_'));
process.env.RRE_DATA_DIR = tmp;
for (const k of ['RRE_STT_ENDPOINT', 'RRE_STT_KEY', 'RRE_STT_PROVIDER', 'OPENAI_API_KEY']) delete process.env[k];
const { startServer } = require('./server');
const { initDb } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');

let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + String(d).slice(0, 300) + ')' : ''}`); failed++; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));

async function main() {
  await initDb(); await runMigrations();
  const srv = await startServer(14600 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  const api = (method, p, token, body) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch (e) { resolve({ raw: b }); } }); });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  const admin = createSessionToken({ id: 1, username: 'admin', role: 'Owner' });
  await api('POST', '/api/auth/setup', null, { password: 'Setup-Pw-2026!x' }); // the first-run step a person does on a new installation
  const mk = async (username, role) => {
    await api('POST', '/api/auth/users', admin, { full_name: username, username, role, password: 'Alts-Pw-2026!x', email: `${username}@example.test` });
    let r = (await api('POST', '/api/auth/login', null, { username, password: 'Alts-Pw-2026!x' })).data;
    if (r.must_change_password) { await api('POST', '/api/auth/change-password', r.token, { current_password: 'Alts-Pw-2026!x', new_password: 'Alts-Pw-2027!x' }); r = (await api('POST', '/api/auth/login', null, { username, password: 'Alts-Pw-2027!x' })).data; }
    return r;
  };
  const owner = await mk('alts.owner', 'Owner'), viewer = await mk('alts.viewer', 'Viewer');
  const session = (r) => JSON.stringify({ user: r.user, permissions: r.permissions, token: r.token, remember: true, login_type: r.login_type, home: r.home });

  // ---------------------------------------------------------------- the browser
  const port = 9300 + Math.floor(Math.random() * 500);
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_alts_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
  let target = null;
  for (let i = 0; i < 50 && !target; i++) { try { target = (await getJson(`http://127.0.0.1:${port}/json/list`)).find((t) => t.type === 'page'); } catch (e) { /* starting */ } if (!target) await wait(200); }
  if (!target) { edge.kill(); console.log('Edge did not start: browser test skipped.'); process.exit(0); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0; const waiting = new Map(); const errors = []; const dialogs = [];
  ws.addEventListener('message', (m) => {
    const j = JSON.parse(m.data);
    if (j.id && waiting.has(j.id)) { waiting.get(j.id)(j); waiting.delete(j.id); }
    if (j.method === 'Runtime.exceptionThrown') errors.push(j.params.exceptionDetails.exception ? j.params.exceptionDetails.exception.description : j.params.exceptionDetails.text);
    if (j.method === 'Page.javascriptDialogOpening') { dialogs.push(j.params.message); ws.send(JSON.stringify({ id: ++id, method: 'Page.handleJavaScriptDialog', params: { accept: true } })); }
  });
  const cdp = (method, params = {}) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); return r.result && r.result.result ? r.result.result.value : undefined; };
  const until = async (expr, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await wait(150); } return false; };
  await cdp('Runtime.enable'); await cdp('Page.enable'); await cdp('Network.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  const openApp = async (who) => {
    await cdp('Page.navigate', { url: base + '/login.html' }); await wait(700);
    await ev(`localStorage.setItem('tally_user_session', ${JSON.stringify(session(who))}); sessionStorage.setItem('rre_alive', '1'); true`);
    await cdp('Page.navigate', { url: base + '/index.html' });
    await until("typeof openVoucherScreen === 'function' && !!window.RRENav && !!appState.ledgers && appState.ledgers.length > 0", 25000);
    await wait(2000);
    // remember what the save status said (it is shown for a moment only)
    await ev(`window.__states = []; new MutationObserver(() => { const p = document.getElementById('rre-sync-status'); if (p && p.dataset.state) window.__states.push(p.dataset.state + ':' + p.textContent); }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['data-state'] }); true`);
  };
  await openApp(owner);

  // a real key press: Alt + S
  const altS = async (ms = 1600) => {
    const k = { key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 1 };
    await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...k }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
    await wait(ms);
  };
  const run = async (expr, ms = 700) => { await ev(`(${expr}), true`); await wait(ms); };
  const setv = (sel, v) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const pickText = (sel, re) => ev(`(() => { const s = document.querySelector(${JSON.stringify(sel)}); const o = [...s.options].find((x) => ${re}.test(x.textContent)); if (!o) return false; s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const pickFirst = (sel) => ev(`(() => { const s = document.querySelector(${JSON.stringify(sel)}); const o = [...s.options].find((x) => x.value); if (!o) return false; s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const shown = (mid) => ev(`!!document.getElementById('${mid}') && !document.getElementById('${mid}').classList.contains('hidden')`);
  const view = () => ev('appState.currentView');
  const states = () => ev('(window.__states || []).join(" | ")');
  const clearStates = () => ev('(window.__states = [], true)');
  const ledgers = async () => (await api('GET', '/api/masters/ledgers', admin)).data || [];
  const vouchersWith = async (text) => ((await api('GET', '/api/reports/daybook?limit=1000&entries=0', admin)).data || []).filter((v) => String(v.narration || '').includes(text));
  const home = async () => { await ev("document.querySelectorAll('.modal-backdrop:not(.hidden)').forEach((m) => m.classList.add('hidden')); if (window.RREInventory && RREInventory.isOpen()) RREInventory.close(); showGateway(); true"); await wait(600); };
  const rows = (type) => ev(`[...document.querySelectorAll('#voucher-entries-tbody tr')].map((r) => r.querySelector('.entry-type').value)`);
  // set amount + ledger on the n-th Dr / Cr row of the voucher grid
  const rowSet = (side, n, amt, ledgerName) => ev(`(() => {
    const tr = [...document.querySelectorAll('#voucher-entries-tbody tr')].filter((r) => r.querySelector('.entry-type').value === '${side}')[${n}]; if (!tr) return false;
    ${ledgerName ? `const l = appState.ledgers.find((x) => x.name === ${JSON.stringify(ledgerName)}); if (l) tr.querySelector('.entry-ledger').value = String(l.id);` : ''}
    const f = tr.querySelector('.entry-${side === 'Dr' ? 'dr' : 'cr'}'); f.value = ${amt}; f.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);

  console.log('\n--- Master forms ---');
  await run("openModal('createLedgerModal')", 900);
  await setv('#m-ledger-name', 'AltS Ledger One'); await pickText('#m-ledger-group', /Sundry Debtors/);
  assert(/Alt \+ S/.test(await ev("getComputedStyle(document.querySelector('#m-ledger-submit'), '::after').content") || ''), 'The Save button of Ledger Creation says "(Alt + S)"', await ev("getComputedStyle(document.querySelector('#m-ledger-submit'), '::after').content"));
  await clearStates(); await altS();
  const l1 = (await ledgers()).find((l) => l.name === 'AltS Ledger One');
  assert(!!l1 && !(await shown('createLedgerModal')), 'Ledger Creation: Alt+S saves the ledger and closes the form', await states());
  assert(/saving/.test(await states()) && /saved/.test(await states()), 'A Saving… message, then a Saved message after the server confirmed', await states());

  await run(`openLedgerForAlter(${l1 ? l1.id : 0})`, 1200);
  await setv('#m-ledger-name', 'AltS Ledger Edited'); await altS();
  const after = await ledgers();
  assert(after.filter((l) => /^AltS Ledger/.test(l.name)).length === 1 && after.some((l) => l.id === l1.id && l.name === 'AltS Ledger Edited'), 'Ledger Editing: Alt+S saves the change to the same ledger (no copy)');

  await run("openModal('createGroupModal')", 900);
  await setv('#m-group-name', 'AltS Group'); await pickFirst('#m-group-parent'); await pickFirst('#m-group-nature');
  await altS();
  assert(((await api('GET', '/api/masters/groups', admin)).data || []).some((g) => g.name === 'AltS Group'), 'Group Creation: Alt+S saves the group');

  await run("openModal('createStockModal')", 900);
  await setv('#m-item-name', 'AltS Item'); await pickFirst('#m-item-uom');
  await altS();
  assert(((await api('GET', '/api/masters/stock-items', admin)).data || []).some((s) => s.name === 'AltS Item'), 'Stock Item Creation: Alt+S saves the item');

  await run('openAlterCompany()', 900);
  await setv('#alt-company-name', 'RRE Entries AltS');
  await altS();
  assert(/RRE Entries AltS/.test(JSON.stringify(await api('GET', '/api/gateway/info', admin))), 'Company Details: Alt+S saves the company');
  await home();

  console.log('\n--- Vouchers ---');
  const voucher = async (type, label, fill, expectNarr) => {
    await run(`openVoucherScreen('${type}')`, 1500);
    await fill(); await setv('#v-narration', expectNarr);
    await altS(2000);
    const found = await vouchersWith(expectNarr);
    assert(found.length === 1 && found[0].voucher_type === type, `${label}: Alt+S saves one ${type} voucher`, `${found.length} ${JSON.stringify(found.map((v) => v.voucher_type))} ${(await states())} ${dialogs.slice(-2).join('|')}`);
    await home();
  };
  const manual = (type) => async () => {
    if (type === 'Contra') { await setv('#c-amount', '250'); return; } // the Contra screen is a transfer panel (cash to bank by default), not a Dr/Cr grid
    if (type === 'Journal') { await rowSet('Dr', 0, 100); await rowSet('Cr', 0, 100); } else { await rowSet('Dr', 0, 250); await rowSet('Cr', 0, 250); }
  };
  await run("openVoucherScreen('Payment')", 1200);
  assert(/Alt \+ S/.test(await ev("getComputedStyle(document.querySelector('#form-voucher button[type=submit]'), '::after').content") || ''), 'The voucher Save button says "(Alt + S)" too');
  await home();
  await voucher('Payment', 'Payment Voucher', manual('Payment'), 'alts payment voucher');
  await voucher('Receipt', 'Receipt Voucher', manual('Receipt'), 'alts receipt voucher');
  await voucher('Journal', 'Journal Voucher', manual('Journal'), 'alts journal voucher');
  await voucher('Contra', 'Contra Voucher', manual('Contra'), 'alts contra voucher');
  const invoice = (partyRe) => async () => {
    await pickText('#v-party-ledger', partyRe);
    await ev(`(() => { const tr = document.querySelector('#invoice-items-tbody tr'); const s = tr.querySelector('.item-select'); const o = [...s.options].find((x) => x.value); s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); const q = tr.querySelector('.item-qty'); q.value = 2; q.dispatchEvent(new Event('input', { bubbles: true })); const r = tr.querySelector('.item-rate'); r.value = 1000; r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await wait(300);
  };
  await voucher('Sales', 'Sales Voucher', invoice(/Sundry Debtors/), 'alts sales voucher');
  await voucher('Purchase', 'Purchase Voucher', invoice(/Sundry Creditors/), 'alts purchase voucher');

  console.log('\n--- Quotation ---');
  await run('openQuotationEditor()', 1200);
  await setv('#qe-customer-name', 'Alts Prospect'); await ev('addQuoteItemRow(), true'); await wait(200);
  await ev(`(() => { const tr = document.querySelector('#qe-items tr:last-child'); const n = tr.querySelector('.qi-name'); n.value = 'Alts service'; n.dispatchEvent(new Event('input', { bubbles: true })); const r = tr.querySelector('.qi-rate'); r.value = 500; r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await altS(2000);
  const quotes = (await api('GET', '/api/quotations', admin)).data || [];
  const q1 = quotes.find((q) => q.customer_name === 'Alts Prospect');
  assert(!!q1, 'Quotation: Alt+S saves the quotation', JSON.stringify(quotes).slice(0, 120));
  assert(q1 && q1.status === 'Draft', 'A new quotation is saved as a Draft - Alt+S does not mark it sent', q1 && q1.status);
  // a quotation that was already sent: opening it and saving with Alt+S keeps it sent
  await run('openQuotationEditor()', 1200);
  await setv('#qe-customer-name', 'Alts Sent Prospect'); await ev('addQuoteItemRow(), true'); await wait(200);
  await ev(`(() => { const tr = document.querySelector('#qe-items tr:last-child'); const n = tr.querySelector('.qi-name'); n.value = 'Alts sent service'; n.dispatchEvent(new Event('input', { bubbles: true })); const r = tr.querySelector('.qi-rate'); r.value = 700; r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await ev("handleSaveQuotation({ preventDefault() {} }, 'Sent'), true"); await wait(1800);
  const q2 = ((await api('GET', '/api/quotations', admin)).data || []).find((q) => q.customer_name === 'Alts Sent Prospect');
  await run(`openQuotationEditor(${q2 ? q2.id : 0})`, 1500);
  await setv('#qe-customer-name', 'Alts Sent Prospect Edited'); await altS(2000);
  const q2b = ((await api('GET', '/api/quotations', admin)).data || []).find((q) => q.id === (q2 && q2.id));
  assert(q2 && q2.status === 'Sent' && q2b && q2b.customer_name === 'Alts Sent Prospect Edited' && q2b.status === 'Sent', 'An already-sent quotation: Alt+S saves the change and it stays Sent', q2b && q2b.status);
  await home();

  console.log('\n--- Inventory: item, customer, supplier ---');
  const invOpen = async (route, name, nameSel) => {
    await run(`RREInventory.open('${route}')`, 1800);
    await ev("document.querySelector('#sp-new, #n, #n2').click(), true"); await wait(600);
    await ev(`(() => { const el = document.querySelector('#sp-app .ov [name="name"]'); el.value = ${JSON.stringify(name)}; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await altS(1600);
  };
  await invOpen('items', 'AltS Inventory Item');
  assert(JSON.stringify((await api('GET', '/api/inv/items?q=AltS', admin))).includes('AltS Inventory Item'), 'Inventory item: Alt+S saves the item', await states());
  await invOpen('customers', 'AltS Customer');
  assert(JSON.stringify((await api('GET', '/api/inv/customers?q=AltS', admin))).includes('AltS Customer'), 'Customer Creation: Alt+S saves the customer');
  await invOpen('suppliers', 'AltS Supplier');
  assert(JSON.stringify((await api('GET', '/api/inv/suppliers?q=AltS', admin))).includes('AltS Supplier'), 'Supplier Creation: Alt+S saves the supplier');
  await home();

  console.log('\n--- A form that is not ready, a balance that is wrong ---');
  const nLedgers = (await ledgers()).length;
  await run("openModal('createLedgerModal')", 900);
  await altS(900);
  assert((await shown('createLedgerModal')) && (await ledgers()).length === nLedgers, 'Empty required fields: Alt+S saves nothing and the form stays open');
  await setv('#m-ledger-name', 'AltS Ledger Edited'); await pickText('#m-ledger-group', /Sundry Debtors/); // a name that is already taken: the server refuses
  await clearStates(); dialogs.length = 0; await altS(1500);
  assert((await shown('createLedgerModal')) && (await ledgers()).filter((l) => l.name === 'AltS Ledger Edited').length === 1 && /failed|Not saved/.test(await states() + dialogs.join('|')), 'The server refuses (name already used): not saved, the form stays with what was typed, and it says so', `${await states()} ${dialogs.join('|')}`);
  await home();
  await run("openVoucherScreen('Payment')", 1500);
  await rowSet('Dr', 0, 500); await rowSet('Cr', 0, 300); await setv('#v-narration', 'alts unbalanced');
  dialogs.length = 0; await altS(1200);
  assert((await view()) === 'view-voucher' && /out of balance/i.test(dialogs.join(' ')) && (await vouchersWith('alts unbalanced')).length === 0, 'Dr ≠ Cr: the usual "out of balance" message, nothing saved, still on the voucher', dialogs.join('|'));
  assert((await ev("document.getElementById('v-narration').value")) === 'alts unbalanced', 'The unbalanced entry is kept for correction');
  await rowSet('Dr', 0, 0); await rowSet('Cr', 0, 0); dialogs.length = 0; await altS(1000);
  assert((await view()) === 'view-voucher' && (await vouchersWith('alts unbalanced')).length === 0, 'Zero amounts: nothing saved, still on the voucher', dialogs.join('|'));
  await home();

  console.log('\n--- The server cannot be reached ---');
  await run("openModal('createLedgerModal')", 900);
  await setv('#m-ledger-name', 'AltS Offline Ledger'); await pickText('#m-ledger-group', /Sundry Debtors/);
  await cdp('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await clearStates(); dialogs.length = 0; await altS(1800);
  assert(/offline|failed/.test(await states()) || dialogs.length > 0, 'Alt+S with no connection says it was not saved', `${await states()} ${dialogs.join('|')}`);
  assert((await shown('createLedgerModal')) && (await ev("document.getElementById('m-ledger-name').value")) === 'AltS Offline Ledger', 'The form and what was typed are kept');
  await cdp('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await wait(500); await altS(1800);
  assert((await ledgers()).filter((l) => l.name === 'AltS Offline Ledger').length === 1, 'Back online, Alt+S saves it - once');

  console.log('\n--- Pressing it again and again ---');
  await run("openModal('createLedgerModal')", 900);
  await setv('#m-ledger-name', 'AltS Pressed Often'); await pickText('#m-ledger-group', /Sundry Debtors/);
  for (let i = 0; i < 4; i++) { const k = { key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 1 }; await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...k }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...k }); }
  await wait(2500);
  assert((await ledgers()).filter((l) => l.name === 'AltS Pressed Often').length === 1, 'Four quick presses save one ledger, not four');
  await run("openVoucherScreen('Payment')", 1500);
  await rowSet('Dr', 0, 75); await rowSet('Cr', 0, 75); await setv('#v-narration', 'alts pressed often voucher');
  for (let i = 0; i < 4; i++) { const k = { key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 1 }; await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...k }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...k }); }
  await wait(2500);
  assert((await vouchersWith('alts pressed often voucher')).length === 1, 'Four quick presses save one voucher, not four');
  await home();

  console.log('\n--- A window over a screen, windows over windows ---');
  await run("openVoucherScreen('Payment')", 1500);
  await rowSet('Dr', 0, 60); await rowSet('Cr', 0, 60); await setv('#v-narration', 'alts nested voucher');
  await run("openModal('createLedgerModal')", 900);
  await setv('#m-ledger-name', 'AltS Nested Ledger'); await pickText('#m-ledger-group', /Sundry Debtors/);
  await altS(1500);
  assert((await ledgers()).some((l) => l.name === 'AltS Nested Ledger') && (await vouchersWith('alts nested voucher')).length === 0, 'A ledger form opened over a voucher: Alt+S saves the ledger, not the voucher');
  assert((await view()) === 'view-voucher' && (await ev("document.getElementById('v-narration').value")) === 'alts nested voucher', 'The voucher underneath is untouched, entry kept');
  await altS(2000);
  assert((await vouchersWith('alts nested voucher')).length === 1, 'With the window gone, Alt+S saves the voucher');
  await home();
  await run("openModal('createLedgerModal')", 700); await setv('#m-ledger-name', 'AltS Under Ledger'); await pickText('#m-ledger-group', /Sundry Debtors/);
  await run("openModal('createGroupModal')", 700); await setv('#m-group-name', 'AltS Over Group'); await pickFirst('#m-group-parent'); await pickFirst('#m-group-nature');
  await altS(1500);
  assert(((await api('GET', '/api/masters/groups', admin)).data || []).some((g) => g.name === 'AltS Over Group') && !(await ledgers()).some((l) => l.name === 'AltS Under Ledger'), 'Two forms open: Alt+S saves the top one only');
  await home();

  console.log('\n--- Other places and other people ---');
  await run('openUserManagement()', 1500);
  assert(!!(await ev("!!document.getElementById('um-root')")), 'User management opens');
  await altS(500); // there is no form to save here: nothing happens, nothing breaks
  assert(!!(await ev("!!document.getElementById('um-root')")), 'Alt+S where nothing can be saved does nothing');
  await home();
  await openApp(viewer);
  await run("openVoucherScreen('Payment')", 1500);
  await rowSet('Dr', 0, 90); await rowSet('Cr', 0, 90); await setv('#v-narration', 'alts viewer voucher');
  await altS(1500);
  assert((await vouchersWith('alts viewer voucher')).length === 0, 'A Viewer cannot save a voucher with Alt+S (the same permission check as the button)', dialogs.slice(-2).join('|'));
  assert(errors.length === 0, 'No script errors in the page', errors.join(' | '));

  ws.close(); edge.kill();
  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
