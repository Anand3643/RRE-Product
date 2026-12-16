process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * Deleting vouchers on the real screens (headless Microsoft Edge): Day Book button and Delete key, the voucher details window, the voucher
 * screen (journal: button and Alt+Delete), the confirmation (what it shows, Keep it, Esc), the refreshed list and reports.
 * Skips (exit 0) when Edge is not installed.   node test_voucherdelete_browser.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_vdelb_'));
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
  const ledgers = (await api('GET', '/api/masters/ledgers', admin)).data;
  const groups = (await api('GET', '/api/masters/groups', admin)).data;
  const mk = async (name, group) => (await api('POST', '/api/masters/ledgers', admin, { name, group_id: groups.find((g) => g.name === group).id })).id;
  const exp = await mk('UI Del Expense', 'Indirect Expenses'), prov = await mk('UI Del Provision', 'Current Liabilities');
  const today = new Date().toISOString().slice(0, 10);
  const journal = async (n) => api('POST', '/api/vouchers', admin, { voucher_type: 'Journal', date: today, narration: 'ui ' + n, entries: [{ ledger_id: exp, debit_amount: n, credit_amount: 0 }, { ledger_id: prov, debit_amount: 0, credit_amount: n }] });
  const J = [await journal(111), await journal(222), await journal(333), await journal(444), await journal(555)];
  const exists = async (v) => !!(await get('SELECT id FROM vouchers WHERE id = ?', [v.id]));
  const total = async () => Number((await get('SELECT COUNT(*) AS n FROM vouchers')).n);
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

  const view = () => ev("(() => { const v = [...document.querySelectorAll('main > section[id^=view-]')].find((s) => !s.classList.contains('hidden')); return v ? v.id : null; })()");
  const click = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.scrollIntoView({ block: 'center' }); el.click(); return true; })()`);
  const modalOpen = (id) => ev(`!!document.getElementById('${id}') && !document.getElementById('${id}').classList.contains('hidden')`);
  await ev("window.__alerts = []; window.alert = (m) => window.__alerts.push(String(m)); true");
  const key = async (k, code, vk, modifiers = 0) => { for (const type of ['rawKeyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: vk, modifiers }); await wait(150); };
  const dialog = "document.getElementById('rreDeleteModal')";
  const row = (v) => `#daybook-tbody tr[data-vid="${v.id}"]`;
  const there = (v) => ev(`!!document.querySelector('${row(v)}')`);
  const lastAlert = () => ev('window.__alerts[window.__alerts.length - 1] || ""');
  const start = await total();

  console.log('\n--- Day Book: the Delete button ---');
  await ev("openReport('daybook')");
  await until(`!!document.querySelector('${row(J[0])} .db-delete')`);
  assert(await ev("[...document.querySelectorAll('#daybook-tbody tr[data-vid]')].every((r) => !!r.querySelector('.db-delete'))"), 'every voucher line in the Day Book has a Delete button');
  await click(row(J[0]) + ' .db-delete');
  await until('!!' + dialog);
  const text = await ev(dialog + '.textContent');
  assert(text.includes(J[0].voucher_no) && text.includes('Journal') && /111/.test(text) && /Date/.test(text), 'the confirmation shows the voucher number, date, type and amount', text);
  assert(await ev("document.activeElement.textContent === 'Keep it'"), 'the safe answer has the focus');
  await key('Escape', 'Escape', 27);
  assert(!(await ev('!!' + dialog)) && await exists(J[0]) && await view() === 'view-daybook', 'Esc closes it: nothing deleted, still in the Day Book');
  await click(row(J[0]) + ' .db-delete'); await until('!!' + dialog); await click('#rreDeleteModal [data-a="no"]');
  assert(await exists(J[0]), '"Keep it" deletes nothing');
  await click(row(J[0]) + ' .db-delete'); await until('!!' + dialog); await click('#rreDeleteModal [data-a="yes"]');
  assert(await until(`!document.querySelector('${row(J[0])}')`) && !(await exists(J[0])) && await total() === start - 1, '"Delete voucher": the line leaves the list at once; only that voucher is gone');
  assert((await lastAlert()).includes(J[0].voucher_no) && /was deleted/.test(await lastAlert()), 'a success message names the voucher', await lastAlert());
  assert(await there(J[1]) && await there(J[2]), 'the other lines are still there');

  console.log('\n--- Day Book: selected line + Delete key ---');
  await ev(`document.querySelector('${row(J[1])}').focus(); true`);
  assert(await ev(`document.activeElement === document.querySelector('${row(J[1])}')`), 'a Day Book line can be selected from the keyboard');
  await key('Delete', 'Delete', 46);
  assert(await until('!!' + dialog, 4000) && (await ev(dialog + '.textContent')).includes(J[1].voucher_no), 'Delete asks about the selected voucher');
  await click('#rreDeleteModal [data-a="yes"]');
  assert(await until(`!document.querySelector('${row(J[1])}')`) && !(await exists(J[1])) && await there(J[2]), 'it is deleted, the next one stays');
  await ev("document.getElementById('daybook-search').focus(); true");
  await key('Delete', 'Delete', 46);
  assert(!(await ev('!!' + dialog)), 'Delete typed in the search box does not delete anything');

  console.log('\n--- the voucher details window: look first, then delete ---');
  await click(row(J[2]) + ' td:nth-child(2)');
  await until("!!document.querySelector('#voucherDetailModal [data-delete]')");
  assert((await ev("document.getElementById('voucherDetailModal').textContent")).includes('UI Del Expense'), 'the entry opens from the Day Book with its lines and a Delete button');
  await click('#voucherDetailModal [data-delete]'); await until('!!' + dialog); await click('#rreDeleteModal [data-a="yes"]');
  assert(await until(`!document.querySelector('${row(J[2])}')`) && !(await modalOpen('voucherDetailModal')) && !(await exists(J[2])), 'deleted from the details window; the window closes and the Day Book is refreshed');

  console.log('\n--- the Journal voucher screen ---');
  await ev("openVoucherScreen('Journal')"); await wait(900);
  assert(await ev("document.getElementById('btn-delete-voucher').getClientRects().length > 0"), 'a new Journal screen shows "Delete voucher"');
  await ev(`openVoucherForAlter(${J[3].id})`);
  assert(await until("document.getElementById('btn-delete-voucher').getClientRects().length > 0"), 'an opened journal entry shows "Delete voucher"');
  await click('#btn-delete-voucher'); await until('!!' + dialog);
  assert((await ev(dialog + '.textContent')).includes(J[3].voucher_no), 'it asks about the open journal entry');
  await click('#rreDeleteModal [data-a="yes"]');
  assert(await until('!appState.editingVoucher') && !(await exists(J[3])) && await view() === 'view-voucher' && await ev('!appState.editingVoucher'), 'deleted; the screen is a new empty Journal');
  await ev(`openVoucherForAlter(${J[4].id})`); await until("!!appState.editingVoucher"); await wait(500);
  await key('Delete', 'Delete', 46, 1);
  assert(await until('!!' + dialog, 4000), 'Alt+Delete asks too');
  await click('#rreDeleteModal [data-a="yes"]');
  assert(await until('!appState.editingVoucher') && !(await exists(J[4])) && await total() === start - 5, 'all five chosen entries are gone and nothing else');

  console.log('\n--- F4 Contra, F5 Payment, F6 Receipt, F7 Journal ---');
  const cash = await mk('UI Del Cash', 'Cash-in-hand'), bank = await mk('UI Del Bank', 'Bank Accounts');
  const two = (type, d, c, n) => api('POST', '/api/vouchers', admin, { voucher_type: type, date: today, entries: [{ ledger_id: d, debit_amount: n, credit_amount: 0 }, { ledger_id: c, debit_amount: 0, credit_amount: n }], ...(type === 'Contra' ? { payment_mode: 'Cash' } : {}) });
  const picker = 'voucherDeleteListModal';
  for (const [k, vk, type, d, c] of [['F4', 115, 'Contra', cash, bank], ['F5', 116, 'Payment', exp, bank], ['F6', 117, 'Receipt', cash, prov], ['F7', 118, 'Journal', exp, prov]]) {
    const first = await two(type, d, c, 10), second = await two(type, d, c, 20);
    await ev("showGateway(); document.activeElement && document.activeElement.blur(); true"); await wait(300);
    await key(k, k, vk); await wait(900);
    assert(await view() === 'view-voucher' && await ev("document.getElementById('btn-delete-voucher').getClientRects().length > 0"), k + ' ' + type + ': the screen has "Delete voucher"');
    await click('#btn-delete-voucher');
    await until(`!!document.querySelector('#${picker} [data-del="${first.id}"]')`);
    assert(await ev(`(() => { const m = document.getElementById('${picker}'); return !m.classList.contains('hidden') && [...m.querySelectorAll('tr[data-id] td:nth-child(2)')].some((c) => c.textContent === ${JSON.stringify(second.voucher_no)}); })()`), k + ': it lists the saved ' + type + ' vouchers');
    await click(`#${picker} [data-del="${first.id}"]`); await until('!!' + dialog); await click('#rreDeleteModal [data-a="yes"]');
    assert(await until(`!document.querySelector('#${picker} [data-del="${first.id}"]')`) && !(await exists(first)) && await exists(second), k + ': the chosen ' + type + ' is deleted and leaves the list; the other stays');
    await key('Escape', 'Escape', 27);
    assert(!(await modalOpen(picker)) && await view() === 'view-voucher', k + ': Esc closes the list and stays on the screen');
    await ev(`openVoucherForAlter(${second.id})`); await until('!!appState.editingVoucher'); await wait(500);
    await click('#btn-delete-voucher'); await until('!!' + dialog); await click('#rreDeleteModal [data-a="yes"]');
    assert(await until('!appState.editingVoucher') && !(await exists(second)), k + ': an opened ' + type + ' voucher is deleted from its own screen');
  }

  console.log('\n--- the number on screen after a deletion ---');
  const vno = () => ev("document.getElementById('v-no').value");
  const keep = await two('Payment', exp, bank, 30), latest = await two('Payment', exp, bank, 40);
  await ev("openVoucherScreen('Payment')");
  await until(`!!document.getElementById('v-no').value && document.getElementById('v-no').value !== ${JSON.stringify(latest.voucher_no)}`);
  const offered = await vno();
  await click('#btn-delete-voucher'); await until(`!!document.querySelector('#${picker} [data-del="${latest.id}"]')`);
  await click(`#${picker} [data-del="${latest.id}"]`); await until('!!' + dialog); await click('#rreDeleteModal [data-a="yes"]');
  assert(await until(`document.getElementById('v-no').value === ${JSON.stringify(latest.voucher_no)}`), 'the open new voucher takes the freed number at once', `${offered} -> ${await vno()}, expected ${latest.voucher_no}`);
  await key('Escape', 'Escape', 27);
  const saved = await two('Payment', exp, bank, 50);
  assert(saved.voucher_no === latest.voucher_no && await exists(keep), 'and the next voucher saved gets it');
  await ev('openNumberingSettings(); true');
  await until("!!document.querySelector('#num-rows .n-reuse')");
  assert(await ev("document.querySelectorAll('#num-rows .n-reuse').length === 8 && [...document.querySelectorAll('#num-rows .n-reuse')].every((s) => s.value === 'last')"), 'Numbering settings show "Deleted numbers" for all eight types');
  await ev("document.querySelector('#num-rows tr[data-type=\"Payment\"] .n-reuse').value = 'fill'; true"); await click('#num-save');
  assert(await until("document.getElementById('num-msg').textContent === 'Saved.'") && await ev("document.querySelector('#num-rows tr[data-type=\"Payment\"] .n-reuse').value === 'fill'"), 'the choice is saved');
  await click('#num-close');
  for (const v of [keep, saved]) await api('DELETE', '/api/vouchers/' + v.id, admin);

  console.log('\n--- reports ---');
  await ev("openReport('trial-balance')"); await wait(1500);
  assert(await ev("(() => { const r = [...document.querySelectorAll('#tb-tbody tr.fr-ledger')].find((x) => x.cells[0].textContent.includes('UI Del Expense')); return !r || [...r.cells].slice(1).every((c) => !c.textContent.trim()); })()"), 'the Trial Balance carries no amount for the deleted journals');
  const stmt = await api('GET', '/api/reports/ledger-statement/' + exp, admin);
  assert(stmt.data.statement.length === 0, 'the expense ledger has no entries left');
  assert(!errors.length, 'no script errors', errors.join(' | '));

  console.log(`\n${passed} passed, ${failed} failed`);
  ws.close(); edge.kill();
}

main().catch((e) => { console.error(e); failed++; }).finally(() => process.exit(failed ? 1 : 0));
