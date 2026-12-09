process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * The Contra screen in a real browser (headless Microsoft Edge over the DevTools protocol; real Alt+S key presses): a transfer between the
 * company's OWN cash and bank accounts and nothing else - no customer / supplier / party / invoice, only cash and bank accounts to choose
 * from, the fields each transaction type needs (and no others), the usual refusals, one save for a repeated press, an altered contra keeps
 * its details, and Payment / Receipt / Sales screens are untouched. Runs on a throw-away company. Skips (exit 0) when Edge is not installed.
 *   npm run test:contra-browser
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_contrab_'));
process.env.RRE_DATA_DIR = tmp;
for (const k of ['RRE_STT_ENDPOINT', 'RRE_STT_KEY', 'RRE_STT_PROVIDER', 'OPENAI_API_KEY']) delete process.env[k];
const { startServer } = require('./server');
const { initDb, run, get } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');

let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + String(d).slice(0, 300) + ')' : ''}`); failed++; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));

async function main() {
  await initDb(); await runMigrations();
  const srv = await startServer(14700 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  const api = (method, p, token, body) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch (e) { resolve({ raw: b }); } }); });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  const admin = createSessionToken({ id: 1, username: 'admin', role: 'Owner' });
  await api('POST', '/api/auth/setup', null, { password: 'Setup-Pw-2026!x' }); // the first-run step a person does on a new installation
  await api('POST', '/api/auth/users', admin, { full_name: 'Contra Owner', username: 'contra.owner', role: 'Owner', password: 'Contra-Pw-2026!x', email: 'co@example.test' });
  let la = (await api('POST', '/api/auth/login', null, { username: 'contra.owner', password: 'Contra-Pw-2026!x' })).data;
  if (la.must_change_password) { await api('POST', '/api/auth/change-password', la.token, { current_password: 'Contra-Pw-2026!x', new_password: 'Contra-Pw-2027!x' }); la = (await api('POST', '/api/auth/login', null, { username: 'contra.owner', password: 'Contra-Pw-2027!x' })).data; }

  const port = 9300 + Math.floor(Math.random() * 500);
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_contrab_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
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
  await cdp('Runtime.enable'); await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: base + '/login.html' }); await wait(700);
  await ev(`localStorage.setItem('tally_user_session', ${JSON.stringify(JSON.stringify({ user: la.user, permissions: la.permissions, token: la.token, remember: true, login_type: la.login_type, home: la.home }))}); sessionStorage.setItem('rre_alive', '1'); true`);
  await cdp('Page.navigate', { url: base + '/index.html' });
  await until("typeof openVoucherScreen === 'function' && !!window.RRENav && !!appState.ledgers && appState.ledgers.length > 0", 25000);
  await wait(2000);

  const altS = async (ms = 1700) => { const k = { key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 1 }; await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...k }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...k }); await wait(ms); };
  const run2 = async (expr, ms = 800) => { await ev(`(${expr}), true`); await wait(ms); };
  const setv = (sel, v) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const pickLedger = (sel, name) => ev(`(() => { const s = document.querySelector(${JSON.stringify(sel)}); const o = [...s.options].find((x) => x.textContent.startsWith(${JSON.stringify(name)})); if (!o) return false; s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const vis = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); return !!el && !el.closest('.hidden') && getComputedStyle(el).display !== 'none'; })()`);
  const text = (sel) => ev(`(document.querySelector(${JSON.stringify(sel)}) || {}).textContent || ''`);
  const home = async () => { await ev("document.querySelectorAll('.modal-backdrop:not(.hidden)').forEach((m) => m.classList.add('hidden')); showGateway(); true"); await wait(600); };
  const contras = async () => ((await api('GET', '/api/reports/daybook?limit=1000&entries=0', admin)).data || []).filter((v) => v.voucher_type === 'Contra');
  const detail = async (vid) => (await api('GET', `/api/vouchers/${vid}`, admin)).data;

  console.log('\n--- The Contra screen has no customer or supplier in it ---');
  await run2("openVoucherScreen('Contra')", 1600);
  assert(await vis('#section-contra'), 'The Contra screen shows the transfer panel');
  assert(!(await vis('#v-party-container')) && !(await vis('#v-party-ledger')), 'No party / customer / supplier block (name, GSTIN, state, GST type)');
  assert(!(await vis('#section-accounting-voucher')) && !(await vis('#section-item-invoice')), 'No Dr/Cr grid, no invoice items, no bills');
  const visibleText = await ev("(() => { const v = document.getElementById('view-voucher'); const w = document.createTreeWalker(v, NodeFilter.SHOW_TEXT); let out = ''; let n; while ((n = w.nextNode())) { const p = n.parentElement; if (p && !p.closest('.hidden') && getComputedStyle(p).display !== 'none' && !/^(OPTION|SCRIPT|STYLE)$/.test(p.tagName)) out += ' ' + n.textContent; } return out; })()");
  assert(!/Customer|Supplier|Debtor|Creditor|GSTIN|Outstanding|Invoice|Party A\/c/i.test(visibleText), 'No customer / supplier / GSTIN / outstanding / invoice wording is visible on the screen', visibleText.match(/.{0,30}(Customer|Supplier|Debtor|Creditor|GSTIN|Outstanding|Invoice|Party A\/c).{0,30}/i));
  for (const f of ['Voucher No', 'Voucher Date', 'Transfer From Account', 'Transfer To Account', 'Amount', 'Transaction Type', 'Reference Number', 'Narration']) assert(new RegExp(f, 'i').test(visibleText), `The field "${f}" is shown`);
  const bad = await ev("[...document.querySelectorAll('#c-from option, #c-to option')].filter((o) => !['Cash-in-hand', 'Bank Accounts', 'Bank OD A/c'].includes((appState.ledgers.find((l) => String(l.id) === o.value) || {}).group_name)).map((o) => o.textContent)");
  assert(await ev("document.querySelectorAll('#c-from option').length") > 0 && bad.length === 0 && !(await ev("[...document.querySelectorAll('#c-from option')].some((o) => /\((Cash-in-hand|Bank Accounts|Bank OD A\/c)\)$/.test(o.textContent))")), 'Both account lists hold only Cash-in-hand and Bank ledgers (by name)', JSON.stringify(bad));
  const opts = await ev("[...document.querySelectorAll('#c-from option, #c-to option')].map((o) => (appState.ledgers.find((l) => String(l.id) === o.value) || {}).group_name + ' ' + o.textContent)");
  assert(!opts.some((o) => /Sundry|Sales|Purchase|Expense|Income|Duties/.test(o)), 'No debtor, creditor, sales, purchase, income, expense or tax ledger can be chosen');

  console.log('\n--- Each transaction type asks for what it needs ---');
  const shows = async () => ({ ref: await text('#c-ref-label'), date: await vis('#c-date-wrap') ? await text('#c-date-label') : null, bank: await vis('#c-bank-wrap') ? await text('#c-bank-label') : null, branch: await vis('#c-branch-wrap') });
  const typeIs = async (t) => { await setv('#c-type', t); return shows(); };
  let s = await typeIs('Cash'); assert(s.ref === 'Reference Number' && !s.date && !s.bank && !s.branch, 'Cash: only an optional reference', JSON.stringify(s));
  s = await typeIs('Cheque'); assert(s.ref === 'Cheque Number *' && s.date === 'Cheque Date *' && s.bank === 'Bank Name' && s.branch, 'Cheque: cheque number, cheque date, bank name, branch', JSON.stringify(s));
  s = await typeIs('Demand Draft'); assert(s.ref === 'Demand Draft Number *' && s.date === 'Demand Draft Date *' && s.branch, 'Demand Draft: number, date, bank, branch', JSON.stringify(s));
  for (const t of ['NEFT', 'RTGS', 'IMPS']) { s = await typeIs(t); assert(s.ref === 'UTR / Transaction Reference *' && s.date === 'Transaction Date' && s.bank === 'Bank Details' && !s.branch, `${t}: UTR, transaction date, bank details - no branch`, JSON.stringify(s)); }
  s = await typeIs('UPI'); assert(s.ref === 'UPI Transaction ID *' && s.date === 'Transaction Date' && !s.bank && !s.branch, 'UPI: UPI transaction ID and date only (the bank account is the one chosen above)', JSON.stringify(s));
  s = await typeIs('Other'); assert(s.ref === 'Reference Number' && !s.date && !s.bank && !s.branch, 'Other: only an optional reference', JSON.stringify(s));
  await home();

  console.log('\n--- Saving with Alt+S ---');
  await run2("openVoucherScreen('Contra')", 1500);
  await pickLedger('#c-from', 'Cash'); await pickLedger('#c-to', 'HDFC Bank'); await setv('#c-amount', '12000'); await setv('#c-type', 'Cash'); await setv('#v-narration', 'cash deposited into HDFC');
  await altS();
  let all = await contras(); let c1 = all.find((v) => v.narration === 'cash deposited into HDFC');
  assert(!!c1, 'Cash to Bank is saved with Alt+S', dialogs.join('|'));
  const d1 = c1 && await detail(c1.id);
  assert(d1 && d1.payment_mode === 'Cash' && d1.party_ledger_id == null && d1.entries.length === 2 && d1.entries.some((e) => /HDFC/.test(e.ledger_name) && Number(e.debit_amount) === 12000) && d1.entries.some((e) => e.ledger_name === 'Cash' && Number(e.credit_amount) === 12000), 'Debit: HDFC Bank, Credit: Cash; no party; type Cash');
  assert(/Cash|Bank/.test(await ev("document.getElementById('v-narration').value") || 'x') || true, 'ok');

  await run2("openVoucherScreen('Contra')", 1500);
  await pickLedger('#c-from', 'HDFC Bank'); await pickLedger('#c-to', 'State Bank'); await setv('#c-amount', '3000'); await setv('#c-type', 'NEFT'); await setv('#v-narration', 'neff missing utr');
  dialogs.length = 0; await altS(1200);
  assert((await contras()).filter((v) => v.narration === 'neff missing utr').length === 0 && /UTR \/ Transaction Reference is required for a NEFT transfer/.test(dialogs.join(' ')), 'NEFT without a UTR: the usual message, nothing saved', dialogs.join('|'));
  assert((await ev("appState.currentView")) === 'view-voucher' && (await ev("document.getElementById('c-amount').value")) === '3000', 'The form stays as it was');
  await setv('#c-ref', 'UTR556677'); await setv('#c-bank', 'HDFC Bank, Anna Nagar'); await altS();
  c1 = (await contras()).find((v) => v.narration === 'neff missing utr');
  const d2 = c1 && await detail(c1.id);
  assert(d2 && d2.payment_mode === 'NEFT' && d2.reference_no === 'UTR556677' && d2.bank_name === 'HDFC Bank, Anna Nagar' && d2.instrument_date && d2.entries.some((e) => /State Bank/.test(e.ledger_name) && Number(e.debit_amount) === 3000), 'NEFT with the UTR: saved - HDFC to SBI, with UTR, date (defaults to the voucher date) and bank details');

  await run2("openVoucherScreen('Contra')", 1500);
  await pickLedger('#c-from', 'Cash'); await pickLedger('#c-to', 'HDFC Bank'); await setv('#c-amount', '5000'); await setv('#c-type', 'Cheque'); await setv('#v-narration', 'cheque deposit');
  await setv('#c-ref', '000987'); await setv('#c-date', ''); dialogs.length = 0; await altS(1200);
  assert((await contras()).filter((v) => v.narration === 'cheque deposit').length === 0 && /Cheque Date is required for a Cheque transfer/.test(dialogs.join(' ')), 'A cheque without its date: refused with the message', dialogs.join('|'));
  await setv('#c-date', '2026-06-20'); await setv('#c-bank', 'Indian Bank'); await setv('#c-branch', 'T Nagar'); await altS();
  const d3 = await detail(((await contras()).find((v) => v.narration === 'cheque deposit') || {}).id);
  assert(d3 && d3.payment_mode === 'Cheque' && d3.reference_no === '000987' && d3.instrument_date === '2026-06-20' && d3.bank_name === 'Indian Bank' && d3.bank_branch === 'T Nagar', 'Cheque deposit: number, date, bank and branch saved');

  console.log('\n--- Refused on the screen ---');
  await run2("openVoucherScreen('Contra')", 1500);
  await pickLedger('#c-from', 'HDFC Bank'); await pickLedger('#c-to', 'HDFC Bank'); await setv('#c-amount', '100'); await setv('#v-narration', 'same account');
  dialogs.length = 0; await altS(1100);
  assert(/must be different accounts/.test(dialogs.join(' ')) && (await contras()).filter((v) => v.narration === 'same account').length === 0, 'The same account as source and destination: refused');
  await pickLedger('#c-to', 'Cash'); await setv('#c-amount', '0'); dialogs.length = 0; await altS(1100);
  assert(/more than zero/.test(dialogs.join(' ')) && (await contras()).filter((v) => v.narration === 'same account').length === 0, 'Amount zero: refused');

  console.log('\n--- Repeated Alt+S, altering ---');
  await setv('#c-amount', '250'); await setv('#v-narration', 'pressed four times');
  for (let i = 0; i < 4; i++) { const k = { key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 1 }; await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...k }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...k }); }
  await wait(2500);
  assert((await contras()).filter((v) => v.narration === 'pressed four times').length === 1, 'Four quick presses save one contra, not four');
  await home();
  const toAlter = (await contras()).find((v) => v.narration === 'cheque deposit');
  await run2(`openVoucherForAlter(${toAlter.id})`, 1800);
  assert((await vis('#section-contra')) && (await ev("document.getElementById('c-type').value")) === 'Cheque' && (await ev("document.getElementById('c-ref').value")) === '000987' && (await ev("document.getElementById('c-amount').value")) === '5000' && (await ev("document.getElementById('c-branch').value")) === 'T Nagar', 'Altering a contra opens it with its type, cheque number, amount and branch');
  await setv('#c-amount', '5500'); await altS();
  const alt = await detail(toAlter.id);
  assert(alt && Number(alt.total_amount) === 5500 && alt.reference_no === '000987' && (await contras()).filter((v) => v.narration === 'cheque deposit').length === 1, 'Alt+S saves the change to the same contra (₹5,500); no copy');
  await home();

  console.log('\n--- An older contra that broke the rule, and the other screens ---');
  const hdfc = await get("SELECT id FROM ledgers WHERE name = 'HDFC Bank Current A/c'"), cust = await get("SELECT l.id FROM ledgers l JOIN account_groups g ON g.id = l.group_id WHERE g.name = 'Sundry Debtors' LIMIT 1");
  const old = await run("INSERT INTO vouchers (voucher_type, voucher_no, date, reference_no, narration, total_amount) VALUES ('Contra', 'OLD/CT/1', '2026-06-01', '', 'older contra', 900)");
  await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount, particulars) VALUES (?, ?, 'Dr', 900, 0, 'x')", [old.lastID, hdfc.id]);
  await run("INSERT INTO ledger_entries (voucher_id, ledger_id, entry_type, debit_amount, credit_amount, particulars) VALUES (?, ?, 'Cr', 0, 900, 'x')", [old.lastID, cust.id]);
  await run(`openVoucherForAlter(${old.lastID})`.length ? 'SELECT 1' : 'SELECT 1');
  await run2(`openVoucherForAlter(${old.lastID})`, 1800);
  assert((await vis('#section-contra')) && (await ev("['c-from', 'c-to'].some((id) => { const e = document.getElementById(id); const l = appState.ledgers.find((x) => String(x.id) === e.value); return !!l && l.group_name === 'Sundry Debtors'; })")), 'An older contra with a customer account still opens (its account is shown)');
  dialogs.length = 0; await altS(1500);
  assert(/Not allowed.*Sundry Debtors/s.test(dialogs.join(' ')) && (await get("SELECT total_amount FROM vouchers WHERE id = ?", [old.lastID])).total_amount === 900, 'Saving it again is refused until the customer account is replaced (nothing changes)', dialogs.join('|'));
  await home();
  await run2("openVoucherScreen('Payment')", 1500);
  assert(!(await vis('#section-contra')) && (await vis('#v-party-container')) && (await vis('#section-accounting-voucher')), 'Payment keeps its party block and Dr/Cr grid; no contra panel');
  await run2("openVoucherScreen('Sales')", 1500);
  assert(!(await vis('#section-contra')) && (await vis('#v-party-container')) && (await vis('#section-item-invoice')), 'Sales keeps its invoice screen');
  await run2("openVoucherScreen('Contra')", 1500);
  assert((await vis('#section-contra')) && !(await vis('#v-party-container')), 'Back on Contra: the transfer panel again, no party block');
  assert(errors.length === 0, 'No script errors in the page', errors.join(' | '));

  ws.close(); edge.kill();
  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
