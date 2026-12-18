process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * The Backup & Restore screen, clicked through in headless Microsoft Edge (DevTools protocol), on a throw-away company:
 * where it opens from, create, verify, restore, password, a bad file, delete, automatic settings, the after-a-crash notice.
 *   node test_company_backup_browser.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_backup_ui_'));
process.env.RRE_DATA_DIR = tmp;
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
  const srv = await startServer(15100 + Math.floor(Math.random() * 90), '127.0.0.1');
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

  const port = 9300 + Math.floor(Math.random() * 500);
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_backup_ui_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
  let target = null;
  for (let i = 0; i < 50 && !target; i++) { try { target = (await getJson(`http://127.0.0.1:${port}/json/list`)).find((t) => t.type === 'page'); } catch (e) { /* starting */ } if (!target) await wait(200); }
  if (!target) { edge.kill(); console.log('Edge did not start: screen tests skipped.'); process.exit(0); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0; const waiting = new Map(); const dialogs = []; let accept = true;
  ws.addEventListener('message', (m) => {
    const j = JSON.parse(m.data);
    if (j.id && waiting.has(j.id)) { waiting.get(j.id)(j); waiting.delete(j.id); }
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
    await wait(2500);
  };
  await cdp('Page.navigate', { url: base + '/login.html' }); await wait(700);
  await ev(`localStorage.setItem('tally_user_session', ${JSON.stringify(JSON.stringify({ user: la.user, permissions: la.permissions, token: la.token, remember: true, login_type: la.login_type, home: la.home }))}); sessionStorage.setItem('rre_alive', '1'); true`);
  await load();

  console.log('\n--- Where the screen opens from ---');
  assert(!(await isOpen()), 'It does not open by itself when the program was closed properly');
  assert(await ev("(() => { const b = document.getElementById('btn-top-backup'); if (!b) return false; const r = b.getBoundingClientRect(); return r.width > 0 && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === b; })()"), 'A "Backup" button is visible beside the company name');
  await click('#btn-top-backup', 900);
  assert(await isOpen(), 'and it opens the screen');
  await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await wait(500);
  assert(!(await isOpen()), 'Esc closes it');
  assert(await ev("!!document.querySelector('#view-dashboard #btn-dash-backup')"), 'The company dashboard has a "Backup & Restore" button');
  await click('#btn-dash-backup', 900);
  assert(await isOpen(), 'and it opens the screen');
  await click('#cb-close', 300);
  await click('#btn-companies', 900);
  assert(await until("!!document.querySelector('#companiesModal #btn-co-backup')"), 'Company management (Companies) has a Backup & Restore button');
  await click('#btn-co-backup', 900);
  assert(await isOpen() && await ev("document.getElementById('companiesModal').classList.contains('hidden')"), 'and it opens the screen in place of the Companies window');
  await click('#cb-close', 300);
  await act('openDataMenuModal()', 1500);
  assert(await until("!!document.querySelector('#dataMenuModal #btn-data-backup')"), 'The Data menu has a Company Backup & Restore button');
  assert(await ev("!!document.querySelector('#dataMenuModal #btn-create-backup')"), 'The existing snapshot button of the Data menu is still there');
  await click('#btn-data-backup', 900);
  assert(await isOpen(), 'and it opens the screen');

  console.log('\n--- The menu bar across the top ---');
  await click('#cb-close', 400);
  const visible = (sel) => ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b) return false; const r = b.getBoundingClientRect(); return r.width > 0 && b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); })()`);
  assert(await visible('#rre-topmenu'), 'The menu bar is on the screen, not hidden by the theme');
  const names = await ev("[...document.querySelectorAll('#rre-topmenu .tm-top')].map((b) => b.textContent).join('|')");
  assert(names === 'KCompany|YData|ZExchange|GGo To|OImport|EExport|MShare|PPrint|F1Help', 'Company, Data, Exchange, Go To, Import, Export, Share, Print, Help', names);
  const menu = async (name, ms = 300) => act(`[...document.querySelectorAll('#rre-topmenu .tm-top')].find((b) => b.querySelector('span').textContent === ${JSON.stringify(name)}).click()`, ms);
  const choose = async (label, ms = 900) => act(`[...document.querySelectorAll('#rre-topmenu-drop .tm-item')].find((b) => b.querySelector('span').textContent === ${JSON.stringify(label)}).click()`, ms);
  const key = async (k, code, vk, modifiers = 0, ms = 500) => {
    await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers }); await wait(ms);
  };
  await menu('Data');
  const dataItems = await text('#rre-topmenu-drop');
  assert(['Backup & Restore', 'Split', 'Repair', 'Migrate', 'All Exceptions', 'Configuration'].every((x) => dataItems.includes(x)), 'Data has Backup & Restore, Split, Repair, Migrate, All Exceptions, Configuration', dataItems);
  assert(await visible('#rre-topmenu-drop .tm-item'), 'and the drop-down is on top of the page');
  await key('Escape', 'Escape', 27);
  assert(!(await ev("!!document.getElementById('rre-topmenu-drop')")), 'Esc closes the menu');
  await key('y', 'KeyY', 89, 1);
  assert(await ev("!!document.getElementById('rre-topmenu-drop') && document.querySelector('#rre-topmenu-drop .tm-title').textContent === 'Data'"), 'Alt+Y opens the Data menu');
  await key('e', 'KeyE', 69, 0, 1500);
  assert(await has('/No exceptions found|need/', '#dt-body'), 'The underlined letter opens All Exceptions');
  await click('#dt-close', 300);
  await menu('Data'); await choose('Repair');
  assert(await has('/No voucher, ledger or other entry is deleted or changed/', '#dt-body'), 'Repair explains what it will do first');
  const nBefore = (await get('SELECT COUNT(*) AS n FROM vouchers')).n;
  await click('#dt-repair', 500);
  assert(await has('/Repair finished/', '#dt-result'), 'Repair runs and reports');
  assert(/Backup taken first/.test(await text('#dt-result')), 'naming the backup it took first');
  assert((await get('SELECT COUNT(*) AS n FROM vouchers')).n === nBefore, 'and every voucher is still there');
  await click('#dt-close', 300);
  const vid = (await get('SELECT MIN(voucher_id) AS id FROM ledger_entries WHERE debit_amount > 0')).id;
  await sql('UPDATE ledger_entries SET debit_amount = debit_amount + 77 WHERE id = (SELECT MIN(id) FROM ledger_entries WHERE voucher_id = ? AND debit_amount > 0)', [vid]);
  await menu('Data'); await choose('All Exceptions', 1500);
  assert(await has('/debit and credit are not equal/', '#dt-body'), 'A voucher that does not balance is listed');
  assert(await ev("!!document.querySelector('#dt-body [data-group=unbalanced] [data-voucher]')"), 'with an Open button to go and correct it');
  await click('#dt-close', 300);
  await sql('UPDATE ledger_entries SET debit_amount = debit_amount - 77 WHERE id = (SELECT MIN(id) FROM ledger_entries WHERE voucher_id = ? AND debit_amount > 0)', [vid]);
  await menu('Data'); await choose('Migrate', 1500);
  assert(await has('/up to date with this version/', '#dt-body'), 'Migrate says the open company is up to date');
  await click('#dt-migrate', 900);
  assert(await ev("!document.querySelector('#dt-path').classList.contains('hidden')"), 'In a browser it asks for the path of the company.db');
  const oldFile = path.join(tmp, 'old-company.db');
  await sql('VACUUM INTO ?', [oldFile]);
  await type('#dt-path', oldFile);
  await click('#dt-migrate', 900);
  assert(await has('/Restore this backup/', '#cb-flow'), 'and shows what is in it before anything is added');
  await click('#cb-cancel', 300);
  await click('#cb-close', 300);
  await menu('Data'); await choose('Split', 300); await act("[...document.querySelectorAll('#rre-topmenu-fly .tm-item')].find((b) => b.textContent.startsWith('Split Data')).click()", 1500);
  assert(await visible('#ye-check'), 'Split opens year-end closing');
  await act("closeModal('dataMenuModal')", 400);
  await menu('Data'); await choose('Configuration', 1500);
  assert(await isOpen() && await ev("document.getElementById('cb-auto').open"), 'Configuration opens the automatic backup settings');
  await act("document.getElementById('cb-auto').open = false", 100);
  await click('#cb-close', 300);
  await menu('Import'); await choose('Masters (ledgers)', 1500);
  assert(await ev("!!document.querySelector('.modal-backdrop:not(.hidden), [id*=import i]:not(.hidden)')"), 'Import > Masters opens ledger import');
  await act("window.RRELedgerImport.close()", 400);
  await act("window.__dl = [], HTMLAnchorElement.prototype.__click = HTMLAnchorElement.prototype.click, HTMLAnchorElement.prototype.click = function () { if (this.download) window.__dl.push(this.download); else this.__click(); }", 100);
  for (const [label, file] of [['Masters: ledgers', 'ledgers.csv'], ['Masters: stock items', 'stock-items.csv'], ['Transactions: vouchers', 'vouchers.csv'], ['Outstandings', 'outstandings.csv'], ['Everything as Tally XML', 'tally-export.xml']]) {
    await menu('Export'); await choose(label, 300);
    assert(await until(`window.__dl.includes(${JSON.stringify(file)})`, 8000), `Export > ${label} downloads ${file}`);
  }
  assert(dialogs.every((d) => !/could not be made/.test(d)), 'No export reported an error', dialogs.join(' | '));
  await act("HTMLAnchorElement.prototype.click = HTMLAnchorElement.prototype.__click", 100);
  await act('window.__printed = 0, window.print = () => { window.__printed++; }', 100);
  await menu('Print'); await choose('Current', 400);
  assert(await ev('window.__printed === 1'), 'Print > Current prints');
  await menu('Help'); await choose('RRE Tally Help', 900);
  assert(await ev("!document.getElementById('helpMenuModal').classList.contains('hidden')"), 'F1: Help > RRE Tally Help opens help');
  await act("closeModal('helpMenuModal')", 400);
  await menu('Company'); await choose('Select', 900);
  assert(await ev("!document.getElementById('companiesModal').classList.contains('hidden')"), 'Company > Select opens Companies');
  await act("document.getElementById('companiesModal').classList.add('hidden')", 300);
  for (const b of (await api('GET', '/api/backup/company')).json.data.backups) await api('POST', '/api/backup/company/delete', { id: b.id, confirm: true }); // the Repair above took one
  await act('window.RREBackup.open()', 1500);

  console.log('\n--- Create ---');
  assert(await until("document.querySelector('#cb-company') && /UI Test Traders/.test(document.querySelector('#cb-company').textContent)"), 'The company to back up can be selected');
  await click('#cb-create', 500);
  assert(await has('/Backup created and verified/'), 'Create backup shows a success message');
  const msg = await text('#cb-msg');
  assert(/RRE_Backup_UI_Test_Traders_\d{4}-\d{2}-\d{2}_\d{4}\.zip/.test(msg) && /Date and time:/.test(msg) && /Size:/.test(msg) && /KB|MB/.test(msg), 'with the file name, date, time and size', msg);
  assert(await ev("document.querySelectorAll('#cb-rows tr[data-id]').length") === 1, 'The backup is in the list');
  const cells = await text('#cb-rows tr');
  assert(/UI Test Traders/.test(cells) && /Manual/.test(cells) && /Verified/.test(cells) && /_backups/.test(cells), 'showing company, type, status and location', cells);
  assert(await ev("JSON.stringify([...document.querySelectorAll('#cb-rows [data-act]')].map((b) => b.dataset.act))") === '["restore","verify","folder","export","delete"]', 'with Restore, Verify, Open folder, Export and Delete');

  console.log('\n--- Verify ---');
  await click('#cb-rows [data-act="verify"]', 500);
  assert(await has('/Verified\\./'), 'Verify reports the backup as complete and unaltered');

  console.log('\n--- Restore ---');
  const before = (await get('SELECT COUNT(*) AS n FROM vouchers')).n;
  assert(before > 0, 'The test company has vouchers');
  await sql('DELETE FROM bill_allocations'); await sql('DELETE FROM inventory_entries'); await sql('DELETE FROM ledger_entries'); await sql('DELETE FROM bank_reconciliation'); await sql('DELETE FROM vouchers');
  assert((await get('SELECT COUNT(*) AS n FROM vouchers')).n === 0, 'Its vouchers are deleted');
  await click('#cb-rows [data-act="restore"]', 500);
  assert(await has('/Restore this backup/', '#cb-flow'), 'Restore shows a preview first');
  const pv = await text('#cb-flow');
  assert(/UI Test Traders/.test(pv) && /Backup taken/.test(pv) && /Verified: the file is complete and unaltered/.test(pv), 'with the company name, the backup date and the result of the check', pv);
  assert((await get('SELECT COUNT(*) AS n FROM vouchers')).n === 0, 'Nothing has been restored yet');
  await type('#cb-target', '100000');
  await act("document.querySelector('#cb-target').dispatchEvent(new Event('change'))", 300);
  if (await ev("!!document.querySelector('#cb-agree')")) {
    assert(await ev("document.querySelector('#cb-go').disabled"), 'For a company with data, Restore stays off until the replacement warning is ticked');
    assert(/This replaces the data of/.test(await text('#cb-warn')), 'The warning says that the data will be replaced');
    await click('#cb-agree', 300);
  } else {
    assert(/no entries yet/.test(await text('#cb-warn')), 'An empty company is described as empty');
  }
  await click('#cb-go', 800);
  assert(await has('/has been restored/', '#cb-flow'), 'The restore completes');
  assert(/saved as/.test(await text('#cb-flow')), 'and names the safety backup made of the books as they were');
  assert((await get('SELECT COUNT(*) AS n FROM vouchers')).n === before, 'All vouchers are back');
  await click('#cb-open', 3000);
  await load();
  assert(!(await isOpen()), '"Open" reloads into the restored company');

  console.log('\n--- A company with data: the warning ---');
  await act('RREBackup.open()', 1500);
  const manualRow = "[...document.querySelectorAll('#cb-rows tr[data-id]')].find((r) => /Manual/.test(r.textContent))";
  await act(`${manualRow}.querySelector('[data-act="restore"]').click()`, 500);
  assert(await has('/Restore this backup/', '#cb-flow'), 'Preview again');
  assert(await until("!!document.querySelector('#cb-agree') && document.querySelector('#cb-go').disabled"), 'Restore is disabled until "I understand" is ticked');
  assert(/backed up first/.test(await text('#cb-warn')), 'It says the company as it is now is backed up first');
  await click('#cb-cancel', 400);
  assert(await ev("!document.querySelector('#cb-main').classList.contains('hidden')"), 'Cancel goes back without restoring');

  console.log('\n--- Password ---');
  await click('#cb-encrypt', 300);
  await type('#cb-pass', 'Monsoon-2026'); await type('#cb-pass2', 'Monsoon-2027');
  await click('#cb-create', 500);
  assert(await has('/not the same/'), 'Two different passwords are caught');
  await type('#cb-pass2', 'Monsoon-2026');
  await click('#cb-create', 500);
  assert(await has('/Protected with your password/'), 'A password-protected backup is made');
  const lockedRow = "[...document.querySelectorAll('#cb-rows tr[data-id]')].find((r) => r.textContent.includes('🔒'))";
  assert(await until(`!!${lockedRow}`), 'It is marked with a lock in the list');
  await act(`${lockedRow}.querySelector('[data-act="restore"]').click()`, 500);
  assert(await has('/protected with a password/', '#cb-flow'), 'Restoring it asks for the password');
  await type('#cb-unlock', 'wrong-one');
  await click('#cb-unlock-go', 500);
  assert(await has('/password is wrong/'), 'A wrong password is refused');
  await type('#cb-unlock', 'Monsoon-2026');
  await click('#cb-unlock-go', 500);
  assert(await has('/Restore this backup/', '#cb-flow'), 'The right password shows the preview');
  await click('#cb-cancel', 400);

  console.log('\n--- A file that is not a backup ---');
  const junk = path.join(tmp, 'junk.zip'); fs.writeFileSync(junk, 'not a backup');
  await type('#cb-file', junk);
  await click('#cb-restore-file', 500);
  assert(await has('/This backup cannot be restored/'), 'A bad file is refused with a plain message');
  assert(/Nothing has been changed/.test(await text('#cb-msg')), 'and says nothing has been changed');
  assert((await get('SELECT COUNT(*) AS n FROM vouchers')).n === before, 'and nothing has');

  console.log('\n--- Delete ---');
  const n0 = await ev("document.querySelectorAll('#cb-rows tr[data-id]').length");
  accept = false;
  await act(`${lockedRow}.querySelector('[data-act="delete"]').click()`, 900);
  assert(/Permanently delete this backup/.test(dialogs[dialogs.length - 1] || ''), 'Delete asks first, with a clear warning');
  assert(await ev("document.querySelectorAll('#cb-rows tr[data-id]').length") === n0, 'Saying no keeps the backup');
  accept = true;
  await act(`${lockedRow}.querySelector('[data-act="delete"]').click()`, 1500);
  assert(await until(`document.querySelectorAll('#cb-rows tr[data-id]').length === ${n0 - 1}`), 'Saying yes deletes that one backup');

  console.log('\n--- Automatic backup settings ---');
  assert(await ev("JSON.stringify(Object.fromEntries([...document.querySelectorAll('[data-auto]')].map((c) => [c.dataset.auto, c.checked])))") === JSON.stringify({ onClose: true, every30: true, hourly: false, daily: false, beforeUpdate: true, beforeMigration: true, beforeRepair: true }), 'The switches show the defaults');
  assert(await ev("[...document.querySelectorAll('[data-keep]')].map((c) => c.value).join()") === '7,4,3', 'Retention shows 7 daily, 4 weekly, 3 monthly');
  await act("document.querySelector('#cb-auto').open = true", 200);
  await click('[data-auto="daily"]', 200);
  await type('[data-keep="daily"]', '14');
  await click('#cb-save', 500);
  assert(await has('/settings saved/'), 'Settings are saved');
  const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'backup-settings.json'), 'utf8'));
  assert(saved.auto.daily === true && saved.retention.daily === 14, 'and stored', JSON.stringify(saved));

  console.log('\n--- After a crash ---');
  const cf = path.join(tmp, 'backup-catalog.json');
  const cat = JSON.parse(fs.readFileSync(cf, 'utf8'));
  cat.recovery = { at: new Date().toISOString(), last_seen: new Date().toISOString(), companies: [{ number: '100000', name: 'UI Test Traders', ok: true }] };
  fs.writeFileSync(cf, JSON.stringify(cat));
  await load();
  assert(await until("(() => { const m = document.getElementById('companyBackupModal'); return !!m && !m.classList.contains('hidden'); })()"), 'After an unclean shutdown the screen opens with a notice');
  assert(await has('/was not closed properly/', '#cb-recovery'), 'It says the program was not closed properly');
  const rec = await text('#cb-recovery');
  assert(/Everything that had been saved is here/.test(rec) && /had not been saved cannot be recovered/.test(rec), 'and separates what was saved from what was not', rec);
  await click('#cb-dismiss', 900);
  assert(await ev("document.getElementById('cb-recovery').classList.contains('hidden')"), 'The notice can be dismissed');
  assert(JSON.parse(fs.readFileSync(cf, 'utf8')).recovery === null, 'and does not come back');

  if (process.env.RRE_SHOT) {
    const shot = await cdp('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(process.env.RRE_SHOT, Buffer.from(shot.result.data, 'base64'));
  }
  ws.close(); edge.kill();
}

main().then(() => {
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}).catch((e) => { console.error('  ❌ [FAIL] crashed:', e.stack); process.exit(1); });
