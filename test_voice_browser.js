process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * The voice panel in a real browser (headless Microsoft Edge, driven over the DevTools protocol; no extra packages):
 *   - the Owner on a desktop screen and on a phone-sized touch screen; a portal customer on a phone
 *   - the button is visible and NOT covered (also over the full-screen customer portal), the panel fits the screen
 *   - typed commands run end to end and the answer appears (text works without a microphone); no script errors
 * Skips (exit 0) when Edge is not installed.   npm run test:voice-browser
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_voice_browser_'));
process.env.RRE_DATA_DIR = tmp;
for (const k of ['RRE_STT_ENDPOINT', 'RRE_STT_KEY', 'RRE_STT_PROVIDER', 'OPENAI_API_KEY']) delete process.env[k];
const { startServer } = require('./server');
const { initDb, run } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');

let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + String(d).slice(0, 300) + ')' : ''}`); failed++; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));

async function main() {
  await initDb(); await runMigrations();
  const srv = await startServer(14100 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  const api = (method, p, token, body) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve(JSON.parse(b || '{}'))); });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  // a customer with a portal login and one invoice
  const admin = createSessionToken({ id: 1, username: 'admin', role: 'Owner' });
  await api('POST', '/api/auth/setup', null, { password: 'Setup-Pw-2026!x' }); // the first-run step a person does on a new installation (the fixed test company is one)
  await run("DELETE FROM users WHERE role = 'Customer'");
  const c = (await api('POST', '/api/inv/customers', admin, { name: 'Browser Customer', state_code: '33' })).data;
  await api('POST', '/api/inv/portal-users', admin, { party_id: c.id, username: 'browser.buyer', password: 'Browser-Pw-2026!' });
  let l = (await api('POST', '/api/auth/login', null, { username: 'browser.buyer', password: 'Browser-Pw-2026!' })).data;
  await api('POST', '/api/auth/change-password', l.token, { current_password: 'Browser-Pw-2026!', new_password: 'Browser-Pw-2027!' });
  const cust = (await api('POST', '/api/auth/login', null, { username: 'browser.buyer', password: 'Browser-Pw-2027!' })).data;
  const p = await api('POST', '/api/voice/execute', admin, { text: 'create sales invoice to Browser Customer for 2500' });
  const inv = (await api('POST', '/api/voice/execute', admin, { confirm_token: p.data.action.token })).data.action.voucher;
  assert(cust && cust.token && inv, 'Set up a portal customer with an invoice');

  // ---------------------------------------------------------------- the browser
  const port = 9300 + Math.floor(Math.random() * 500);
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_voice_edge_'));
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
  let target = null;
  for (let i = 0; i < 50 && !target; i++) { try { target = (await getJson(`http://127.0.0.1:${port}/json/list`)).find((t) => t.type === 'page'); } catch (e) { /* starting */ } if (!target) await wait(200); }
  if (!target) { edge.kill(); console.log('Edge did not start: browser test skipped.'); process.exit(0); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0; const waiting = new Map(); const errors = [];
  ws.addEventListener('message', (m) => {
    const j = JSON.parse(m.data);
    if (j.id && waiting.has(j.id)) { waiting.get(j.id)(j); waiting.delete(j.id); }
    if (j.method === 'Runtime.exceptionThrown') errors.push(j.params.exceptionDetails.exception ? j.params.exceptionDetails.exception.description : j.params.exceptionDetails.text);
  });
  const cdp = (method, params = {}) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); return r.result && r.result.result ? r.result.result.value : undefined; };
  const until = async (expr, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await wait(150); } return false; };
  await cdp('Runtime.enable'); await cdp('Page.enable');

  async function session(who, s, { width, height, mobile }) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 3 : 1, mobile });
    await cdp('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: mobile ? 5 : 0 });
    await cdp('Page.navigate', { url: base + '/login.html' }); await wait(800);
    await ev(`localStorage.clear(); localStorage.setItem('tally_user_session', ${JSON.stringify(JSON.stringify(s))}); sessionStorage.setItem('rre_alive', '1'); true`);
    await cdp('Page.navigate', { url: base + '/index.html' });
    const has = await until("!!document.getElementById('vx-btn')");
    assert(has, `${who}: the voice button is on the page`);
    await wait(1500);
    // not covered by anything (the customer portal and the Inventory workspace are full-screen overlays)
    const top = await ev("(() => { const b = document.getElementById('vx-btn').getBoundingClientRect(); const e = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return e && (e.id === 'vx-btn' || !!e.closest('#vx-btn')); })()");
    assert(top, `${who}: the button is visible and on top (can be tapped)`, await ev("(() => { const b = document.getElementById('vx-btn').getBoundingClientRect(); const e = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); let z = e, chain = []; while (z && chain.length < 6) { chain.push((z.id ? '#' + z.id : z.tagName) + '[z=' + getComputedStyle(z).zIndex + ',pos=' + getComputedStyle(z).position + ']'); z = z.parentElement; } return location.pathname + ' btn=' + JSON.stringify(b) + ' disp=' + getComputedStyle(document.getElementById('vx-btn')).display + ' at=' + chain.join(' < '); })()"));
    const size = await ev("(() => { const b = document.getElementById('vx-btn').getBoundingClientRect(); return Math.round(b.width) + 'x' + Math.round(b.height); })()");
    assert(size === '44x44', `${who}: the button is a 44px touch target`, size);
    if (mobile) await cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 34, y: height - 34 }] }), await cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    else await ev("document.getElementById('vx-btn').click(), true");
    if (mobile) await wait(300);
    if (mobile && !(await ev("!document.getElementById('vx-panel').classList.contains('hidden')"))) await ev("document.getElementById('vx-btn').click(), true"); // a synthetic tap is not always turned into a click
    const opened = await until("!document.getElementById('vx-panel').classList.contains('hidden') && !!document.getElementById('vx-cmds').innerHTML");
    assert(opened, `${who}: the panel opens and lists what this person can say`);
    const fits = await ev("(() => { const r = document.getElementById('vx-panel').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0; })()");
    assert(fits, `${who}: the panel fits the screen`, await ev("JSON.stringify(document.getElementById('vx-panel').getBoundingClientRect())"));
    return opened;
  }
  const ask = async (text, expectRe) => {
    await ev(`(() => { const t = document.getElementById('vx-text'); t.value = ${JSON.stringify(text)}; document.getElementById('vx-run').click(); return true; })()`);
    const ok = await until(`(() => { const L = document.getElementById('vx-log').innerText; return ${expectRe}.test(L.split(${JSON.stringify(text)}).pop()); })()`, 20000);
    return ok ? true : await ev("document.getElementById('vx-log').innerText.slice(-400) + ' | ' + document.getElementById('vx-msg').innerText");
  };

  console.log('\n--- Owner, desktop ---');
  // a real administrator sign-in (the page checks its session with the server)
  const mkA = await api('POST', '/api/auth/users', admin, { full_name: 'Browser Admin', username: 'browser.admin', role: 'Owner', password: 'Browser-Pw-2026!', email: 'browser.admin@example.test' });
  if (!mkA.success) console.log('  (creating the administrator: ' + mkA.error + ')');
  let la = (await api('POST', '/api/auth/login', null, { username: 'browser.admin', password: 'Browser-Pw-2026!' })).data;
  if (la && la.must_change_password) { await api('POST', '/api/auth/change-password', la.token, { current_password: 'Browser-Pw-2026!', new_password: 'Browser-Pw-2027!' }); la = (await api('POST', '/api/auth/login', null, { username: 'browser.admin', password: 'Browser-Pw-2027!' })).data; }
  assert(la && la.token, 'An administrator signs in', JSON.stringify(mkA).slice(0, 200));
  const ownerSession = { user: { ...la.user }, permissions: la.permissions, token: la.token, remember: true, login_type: la.login_type, home: la.home };
  if (await session('Owner (desktop)', ownerSession, { width: 1366, height: 768, mobile: false })) {
    // Try Asking: categories, a few questions first + View all, search, tap to ask, recent
    const tr = await ev("(() => ({ shown: document.querySelectorAll('#vx-try .vx-q').length, tabs: document.querySelectorAll('#vx-try .vx-tab').length, more: !!document.getElementById('vx-try-more'), over: document.getElementById('vx-try').scrollWidth > document.getElementById('vx-try').clientWidth + 2 }))()");
    assert(tr.tabs >= 11 && tr.shown > 0 && tr.shown <= 4, 'Try Asking: categories and a few questions first', JSON.stringify(tr));
    await ev("document.getElementById('vx-try-more').click()");
    const more = await until("document.querySelectorAll('#vx-try .vx-q').length > 4", 5000);
    assert(more, 'Try Asking: View all shows the rest', await ev("document.querySelectorAll('#vx-try .vx-q').length + ' / ' + !!document.getElementById('vx-try-more') + ' / ' + (document.querySelector('#vx-try .vx-tab[aria-selected=true], #vx-try .vx-tab.on') || {}).textContent"));
    await ev("(() => { const q = document.getElementById('vx-try-q'); q.value = 'gst'; q.dispatchEvent(new Event('input')); return true; })()");
    assert(await ev("[...document.querySelectorAll('#vx-try .vx-q')].length > 0 && [...document.querySelectorAll('#vx-try .vx-q')].every((b) => /gst|tax|cgst|sgst|igst|itc/i.test(b.textContent))"), 'Try Asking: search narrows the questions');
    await ev("(() => { const q = document.getElementById('vx-try-q'); q.value = 'cash balance'; q.dispatchEvent(new Event('input')); return true; })()");
    const tapped = await ev("(() => { const b = [...document.querySelectorAll('#vx-try .vx-q')][0]; window.__tq = b && b.textContent; if (b) b.click(); return !!b; })()");
    assert(tapped && await until("document.getElementById('vx-log').innerText.length > 20 && document.getElementById('vx-welcome').classList.contains('hidden')", 20000), 'Try Asking: tapping a question asks it at once', await ev("document.getElementById('vx-log').innerText.slice(-200)"));
    assert(await ev("JSON.parse(sessionStorage.getItem(Object.keys(sessionStorage).find((k) => k.startsWith('vx-recent:'))) || '[]').includes(window.__tq)"), 'Try Asking: the question is remembered as recently asked', await ev("JSON.stringify([window.__tq, Object.keys(sessionStorage), Object.keys(sessionStorage).map((k) => sessionStorage.getItem(k).slice(0, 80))])"));
    let r = await ask('open day book', /Opening/i); assert(r === true, 'Owner: typed "open day book" opens it', r);
    r = await ask(`find customer browser`, /Browser Customer/); assert(r === true, 'Owner: "find customer" lists the customer', r);
    r = await ask('create sales invoice to Browser Customer for 100', /Confirm/); assert(r === true, 'Owner: an entry is prepared with Confirm & save', r);
  }
  console.log('\n--- Owner: AI Copilot drafts a voucher, asks, and saves on confirmation ---');
  {
    const { get } = require('./core/db');
    const before = (await get('SELECT COUNT(*) c FROM vouchers')).c;
    await ev("document.getElementById('vx-close') && !document.getElementById('vx-panel').classList.contains('hidden') && document.getElementById('vx-close').click(); toggleAiCopilot(true); true");
    await until("!!document.getElementById('copilot-user-input')");
    await ev("document.getElementById('copilot-user-input').value = 'Paid Office Rent 15000 via Bank'; handleCopilotSubmit(new Event('submit')); true");
    const asked = await until("[...document.querySelectorAll('#ai-chat-messages .aic-chip[data-i]')].some((b) => /HDFC/.test(b.textContent))", 15000);
    assert(asked, 'Copilot: "via Bank" with several banks -> it asks which bank (chips)', await ev("document.getElementById('ai-chat-messages').innerText.slice(-300)"));
    await ev("[...document.querySelectorAll('#ai-chat-messages .aic-chip[data-i]')].find((b) => /HDFC/.test(b.textContent)).click(), true");
    const drafted = await until("(() => { const t = document.getElementById('ai-chat-messages').innerText; return /Office Rent/.test(t) && /15,000/.test(t) && /Save to books/.test(t); })()", 15000);
    assert(drafted, 'Copilot: the draft debits Office Rent ₹15,000 from HDFC', await ev("document.getElementById('ai-chat-messages').innerText.slice(-400)"));
    assert((await get('SELECT COUNT(*) c FROM vouchers')).c === before, 'Copilot: nothing is saved before Save is pressed');
    await ev("[...document.querySelectorAll('#ai-chat-messages button')].filter((b) => /Save to books/.test(b.textContent)).pop().click(), true");
    const saved = await until("/Saved as Payment/.test(document.getElementById('ai-chat-messages').innerText)", 15000);
    assert(saved && (await get('SELECT COUNT(*) c FROM vouchers')).c === before + 1, 'Copilot: Save to books saves exactly one voucher and says so', await ev("document.getElementById('ai-chat-messages').innerText.slice(-200)"));
    const v = await get("SELECT v.voucher_type, e.debit_amount FROM vouchers v JOIN ledger_entries e ON e.voucher_id = v.id JOIN ledgers l ON l.id = e.ledger_id WHERE l.name = 'Office Rent' ORDER BY v.id DESC LIMIT 1");
    assert(v && v.voucher_type === 'Payment' && Math.abs(v.debit_amount - 15000) < 0.01, 'Copilot: the saved Payment debits Office Rent ₹15,000', JSON.stringify(v));
    await ev("toggleAiCopilot(false); true");
  }

  console.log('\n--- Owner, phone (touch) ---');
  if (await session('Owner (phone)', ownerSession, { width: 390, height: 844, mobile: true })) {
    const r = await ask('show trial balance', /Opening/i); assert(r === true, 'Owner on a phone: a typed command works', r);
    const fs16 = await ev("getComputedStyle(document.getElementById('vx-text')).fontSize");
    assert(fs16 === '16px', 'Phone: the text box uses 16px text (no zoom-in on iPhone)', fs16);
  }
  console.log('\n--- Customer, phone (customer portal) ---');
  const custSession = { user: { ...cust.user }, permissions: cust.permissions, token: cust.token, remember: true, login_type: 'customer', home: cust.home };
  if (await session('Customer (phone)', custSession, { width: 390, height: 844, mobile: true })) {
    const portalOpen = await ev("!!document.getElementById('pt-app') && document.getElementById('pt-app').classList.contains('open')");
    assert(portalOpen, 'Customer: the customer portal is showing behind the assistant');
    let r = await ask('show my invoices', new RegExp(inv.voucher_no.replace(/[/\\.]/g, '\\$&'))); assert(r === true, 'Customer: "show my invoices" answers with their invoice', r);
    r = await ask('open balance sheet', /not available in your customer account/i); assert(r === true, 'Customer: a staff command is politely refused', r);
    r = await ask('track my packages', /Here is|nothing/i); assert(r === true, 'Customer: package tracking answers', r);
    const cmds = await ev("document.getElementById('vx-cmds').textContent");
    assert(/my order/i.test(cmds) && !/voucher|Balance Sheet/i.test(cmds), 'Customer: the command list is their own account commands', cmds);
    // a real key press, in the command box (where the person is typing)
    await ev("document.getElementById('vx-text').focus(), true");
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    assert(await until("document.getElementById('vx-panel').classList.contains('hidden')", 3000), 'Escape closes the panel', await ev("document.activeElement && (document.activeElement.id || document.activeElement.tagName)"));
    assert(await ev("document.activeElement && document.activeElement.id === 'vx-btn'"), 'Focus returns to the voice button');
  }
  assert(errors.length === 0, 'No script errors in the page', errors.slice(0, 3).join(' | '));

  ws.close(); edge.kill();
  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
