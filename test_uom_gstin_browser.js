process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
/**
 * Import Ledgers from Excel in the browser (upload by drag and drop, preview, edit / delete / select, confirm, report) and the Account Books
 * tree (lazy, keyboard, breadcrumb, back, every item opens something).
 * Skips (exit 0) when Edge is not installed.   node test_ledgerimport_browser.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', process.env.RRE_EDGE].find((p) => p && fs.existsSync(p));
if (!EDGE) { console.log('Microsoft Edge not found: browser test skipped.'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_uomg_'));
process.env.RRE_DATA_DIR = tmp;
for (const k of ["RRE_GSTIN_API_URL", 'RRE_STT_ENDPOINT', 'RRE_STT_KEY', 'RRE_STT_PROVIDER', 'OPENAI_API_KEY']) delete process.env[k];
const { startServer } = require('./server');
const { initDb, get } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const XLSX = require('xlsx');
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
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'rre_uomg_edge_'))}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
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

  // ---------------------------------------------------------------- standard units
  const uoms = await q('/api/masters/uom');
  const by = (s) => uoms.find((u) => u.symbol.toLowerCase() === s.toLowerCase());
  const wanted = ['g', 'mg', 'MT', 'Qtl', 'Ltr', 'ml', 'KL', 'm³', 'cm³', 'cm', 'mm', 'km', 'ft', 'in', 'Unit', 'Doz', 'Pair', 'Pack', 'Bdl', 'Box', 'Ctn', 'Pkt', 'Bag', 'Btl', 'Roll', 'Coil', 'Pallet', 'Hr', 'Day', 'Month', 'Sq.m', 'Sq.ft', 'Acre', 'Hectare', 'W', 'kW', 'kWh', 'V', 'A', 'Job', 'Service', 'Trip', 'N/A'];
  const missing = wanted.filter((s) => !by(s));
  assert(!missing.length, 'every standard unit is there', missing.join(','));
  assert(by('KGS') && !by('Kg2') && uoms.filter((u) => /^kilograms?$/i.test(u.formal_name)).length === 1 && uoms.filter((u) => /^metres?$/i.test(u.formal_name)).length === 1, 'existing KGS / MTR count as Kilogram / Metre (not duplicated)', uoms.map((u) => u.symbol).join(','));
  assert(by('Ltr').category === 'Volume' && by('KGS').category === 'Weight', 'units carry their category');

  // ---------------------------------------------------------------- conversions on an item
  const kg = by('KGS'), g = by('g'), ltr = by('Ltr'), box = by('Box'), doz = by('Doz'), nos = by('NOS');
  const groups = await q('/api/masters/stock-groups');
  const mkItem = async (b) => (await api('POST', '/api/inv/items', admin, { category_id: groups[0].id, ...b }));
  const grease = await mkItem({ name: 'Industrial Grease T', uom_id: kg.id, alt_units: [{ uom_id: box.id, factor: 12 }] });
  assert(grease.success, 'an item is created with its unit and a product conversion', JSON.stringify(grease).slice(0, 200));
  const gid = grease.data.id;
  const list = await q(`/api/inv/items/${gid}/units`);
  const f = (s) => (list.find((u) => u.symbol === s) || {}).factor;
  assert(Math.abs(f('g') - 0.001) < 1e-12 && f('MT') === 1000 && f('Box') === 12 && f('Ltr') === undefined && f('Drum') === undefined, 'weight converts automatically, a box only by its configured factor, volume not at all', JSON.stringify(list.map((u) => [u.symbol, u.factor])));
  const oil = await mkItem({ name: 'Compressor Oil T', uom_id: ltr.id });
  const ou = await q(`/api/inv/items/${oil.data.id}/units`);
  assert(ou.find((u) => u.symbol === 'ml').factor === 0.001 && !ou.some((u) => u.symbol === 'Box'), '1 Ltr = 1000 ml; no invented box size');
  const filt = await mkItem({ name: 'Air Filter T', uom_id: nos.id });
  assert((await q(`/api/inv/items/${filt.data.id}/units`)).find((u) => u.symbol === 'Doz').factor === 12, '1 Dozen = 12 Nos');
  const badAlt = await api('PUT', `/api/inv/items/${gid}/units`, admin, { units: [{ uom_id: kg.id, factor: 5 }] });
  assert(badAlt.success === false, 'a conversion to the item\'s own unit is refused');
  const custom = await api('POST', '/api/inv/units', admin, { symbol: 'Cyl', formal_name: 'Cylinder', decimal_places: 0 });
  assert(custom.success !== false && (await q('/api/masters/uom')).some((u) => u.symbol === 'Cyl'), 'a custom unit can be added');
  const { findUnit } = require('./core/units');
  assert((await findUnit('litres')) === ltr.id && (await findUnit('kg')) === kg.id && (await findUnit('Kilogram')) === kg.id && (await findUnit('dzn')) === doz.id && (await findUnit('nosuch')) === null, 'imported spellings (litres, kg, dzn) resolve to the saved units');

  // ---------------------------------------------------------------- vouchers
  const ledgers = await q('/api/masters/ledgers');
  const purch = ledgers.find((l) => /purchase/i.test(l.name)), party = ledgers.find((l) => l.group_name === 'Sundry Creditors');
  const post = async (inventory, amt) => api('POST', '/api/vouchers', admin, { voucher_type: 'Purchase', date: '2026-06-15', party_ledger_id: party.id, entries: [{ ledger_id: purch.id, debit_amount: amt, credit_amount: 0 }, { ledger_id: party.id, debit_amount: 0, credit_amount: amt }], inventory });
  const onHand = async (id) => Number((await get("SELECT COALESCE(SUM(CASE WHEN direction='IN' THEN quantity ELSE -quantity END),0) q FROM inventory_entries WHERE stock_item_id = ?", [id])).q);
  const v1 = await post([{ stock_item_id: gid, entry_uom_id: g.id, quantity: 500, rate: 0.3, amount: 150 }], 150);
  assert(v1.success, 'a purchase typed in grams is posted', JSON.stringify(v1).slice(0, 200));
  const row1 = await get('SELECT * FROM inventory_entries WHERE stock_item_id = ?', [gid]);
  assert(row1.quantity === 0.5 && row1.rate === 300 && row1.entry_uom === 'g' && row1.entry_qty === 500 && row1.entry_rate === 0.3 && row1.amount === 150, 'stock is kept in Kg (0.5), the line keeps 500 g at 0.3; the amount is unchanged', JSON.stringify(row1));
  const v2 = await post([{ stock_item_id: gid, entry_uom_id: box.id, quantity: 2, rate: 3600, amount: 7200 }], 7200);
  assert(v2.success && (await onHand(gid)) === 24.5, '2 boxes add 24 Kg');
  const v3 = await post([{ stock_item_id: gid, entry_uom_id: ltr.id, quantity: 1, rate: 1, amount: 1 }], 1);
  assert(v3.success === false && /convert/i.test(v3.error), 'an unrelated unit (litres for a Kg item) is refused', JSON.stringify(v3).slice(0, 150));
  const v4 = await post([{ stock_item_id: oil.data.id, quantity: 20, rate: 250, amount: 5000 }], 5000);
  assert(v4.success && (await get('SELECT entry_uom FROM inventory_entries WHERE stock_item_id = ?', [oil.data.id])).entry_uom === 'Ltr', 'a normal line keeps the unit it was entered in');
  const chg = await api('PATCH', `/api/inv/items/${gid}`, admin, { uom_id: ltr.id });
  assert(chg.success === false, 'the unit of an item with stock history cannot be changed (history stays as entered)');

  // ---------------------------------------------------------------- GST: server
  const ver = await api('POST', '/api/gst/verify-gstin', admin, { gstin: gstin('29') });
  assert(ver.success && ver.data.available === false, 'without a configured service verification is "unavailable"', JSON.stringify(ver).slice(0, 150));
  const { verifyGstin } = require('./core/gstVerify');
  process.env.RRE_GSTIN_API_URL = 'https://verify.example.test/{gstin}';
  const okv = await verifyGstin(gstin('29'), async () => ({ ok: true, status: 200, json: async () => ({ data: { lgnm: 'KAVERI PRIVATE LIMITED', tradeNam: 'Kaveri', sts: 'Active', dty: 'Regular', pradr: { addr: { bnm: 'Tower', loc: 'Bengaluru', pncd: '560001' } } } }) }));
  delete process.env.RRE_GSTIN_API_URL;
  assert(okv.verified && okv.legal_name === 'KAVERI PRIVATE LIMITED' && okv.status === 'Active' && /Bengaluru/.test(okv.address), 'a configured service\'s answer is read (name, status, address)');
  const lp = await api('POST', '/api/masters/ledgers', admin, { name: 'Comp Party', group_id: party.group_id, gst_registration_type: 'Composition' });
  const lb = await api('POST', '/api/masters/ledgers', admin, { name: 'Bad Type', group_id: party.group_id, gst_registration_type: 'Wrong' });
  assert(lp.success && lb.success === false, 'registration type Composition is saved; an unknown one is refused');

  // ---------------------------------------------------------------- screens: stock item window
  await ev("openModal('createStockModal'); true"); await wait(900);
  await set('#m-item-uom-search', 'litr'); await wait(200);
  const opts = await ev("[...document.querySelectorAll('#m-item-uom option')].map((o) => o.textContent)");
  assert(opts.length >= 3 && opts.every((o) => /litr/i.test(o)), 'units are searched by name', (opts || []).join(' | '));
  await set('#m-item-uom-search', 'sq.ft'); await wait(200);
  assert(/Square Feet/.test(await ev("document.querySelector('#m-item-uom option:checked').textContent")), 'and by abbreviation');
  await set('#m-item-uom-search', ''); await wait(150);
  await click('#m-item-newunit'); await set('#m-unit-symbol', 'Tin'); await set('#m-unit-name', 'Tin'); await click('#m-unit-save'); await wait(900);
  assert(/Tin/.test(await ev("document.querySelector('#m-item-uom option:checked').textContent")), 'a custom unit is created from the item window and selected');
  await set('#m-item-uom', String(ltr.id)); await click('#m-item-addalt'); await set('#m-item-alts .uom-alt-unit', String(box.id)); await set('#m-item-alts .uom-alt-factor', '6');
  await set('#m-item-name', 'Screen Oil T'); await ev("document.querySelector('#createStockModal form').requestSubmit(); true"); await wait(1500);
  const made = (await q('/api/masters/stock-items')).find((i) => i.name === 'Screen Oil T');
  assert(made && made.uom_symbol === 'Ltr' && (await q(`/api/inv/items/${made.id}/units`)).find((u) => u.symbol === 'Box').factor === 6, 'the item is saved with unit Ltr and 1 Box = 6 Ltr', JSON.stringify(made));
  await ev("openModal('createStockModal'); true"); await wait(700);
  assert(/Nos|Numbers|Pieces/i.test(await ev("document.querySelector('#m-item-uom option:checked').textContent")) && (await ev("document.querySelectorAll('#m-item-alts .uom-alt').length")) === 0, 'the next new item starts clean, with Nos');
  await ev("closeModal('createStockModal'); true");

  // ---------------------------------------------------------------- screens: invoice line
  await ev("openVoucherScreen('Purchase'); true"); await wait(900);
  await ev("if (!document.querySelector('#invoice-items-tbody tr')) { setVoucherMode('invoice'); addInvoiceItemRow(); } true"); await wait(500);
  const line = '#invoice-items-tbody tr:first-child';
  await set(`${line} .item-select`, String(gid)); await wait(900);
  const lineOpts = await ev(`[...document.querySelectorAll(${JSON.stringify(line + ' .item-uom option')})].map((o) => o.textContent)`);
  assert(lineOpts.includes('KGS') && lineOpts.includes('g') && lineOpts.includes('Box') && !lineOpts.includes('Ltr'), 'the line offers only the units of that item', (lineOpts || []).join(','));
  await set(`${line} .item-rate`, '300'); await set(`${line} .item-uom`, String(g.id)); await wait(200);
  assert(Number(await val(`${line} .item-rate`)) === 0.3, 'choosing grams turns the rate into the price per gram', await val(`${line} .item-rate`));
  await set(`${line} .item-qty`, '2.5');
  assert(await ev(`document.querySelector(${JSON.stringify(line + ' .item-qty')}).checkValidity()`), 'a decimal quantity is allowed');
  await set(`${line} .item-qty`, '2000');
  await set('#v-party-ledger', String(party.id));
  const before = await onHand(gid);
  await ev("document.querySelector('#view-voucher form').requestSubmit(); true"); await wait(2000);
  const saved = await get('SELECT * FROM inventory_entries WHERE stock_item_id = ? ORDER BY id DESC LIMIT 1', [gid]);
  assert((await onHand(gid)) === before + 2 && saved.entry_uom === 'g' && saved.entry_qty === 2000 && saved.amount === 600, 'saved from the screen: 2000 g = 2 Kg, amount 600', JSON.stringify(saved) + ' ' + (await lastAlert()));
  await ev(`openVoucherForAlter(${saved.voucher_id}); true`); await wait(1800);
  assert((await val(`${line} .item-qty`)) === '2000' && (await ev(`document.querySelector(${JSON.stringify(line + ' .item-uom option:checked')}).textContent`)) === 'g' && Number(await val(`${line} .item-rate`)) === 0.3, 'altering the voucher shows it as it was entered (2000 g at 0.3)');
  await ev(`viewVoucherDetail(${saved.voucher_id}); true`); await wait(1200);
  await wait(1500);
  const vd = await ev("(() => { const f = document.querySelector('#voucherPrintModal iframe'); if (f && f.contentDocument && f.contentDocument.body) return f.contentDocument.body.innerText; const m = document.querySelector('#voucherPrintModal'); return m ? m.innerText : ''; })()");
  assert(/2,?000(\.00)?\s*g\b/.test(vd), 'the voucher view / print preview shows the quantity with its unit', String(vd).replace(/\s+/g, ' ').slice(0, 290));
  const inv = await ev(`fetch('/api/vouchers/${saved.voucher_id}/invoice').then((r) => r.ok ? r.text() : '')`);
  if (inv) assert(/2000 g/.test(inv), 'the printed invoice shows the unit');
  await ev("closeModal('voucherDetailModal'); showGateway(); true"); await wait(400);

  // ---------------------------------------------------------------- screens: GSTIN in the ledger form
  await ev("window.__confirms = []; window.__confirmAnswer = false; window.confirm = (m) => { window.__confirms.push(String(m)); return window.__confirmAnswer; }; true");
  await ev("openModal('createLedgerModal'); true"); await wait(700);
  const stateNow = () => ev("document.querySelector('#m-ledger-state').value");
  const msg = () => text('#m-ledger-gstin + .gstin-msg');
  assert((await ev("document.querySelectorAll('#m-ledger-state option').length")) >= 38, 'the State list has every state code');
  for (const [code, name] of [['29', 'Karnataka'], ['27', 'Maharashtra'], ['07', 'Delhi'], ['36', 'Telangana'], ['24', 'Gujarat'], ['09', 'Uttar Pradesh'], ['19', 'West Bengal'], ['06', 'Haryana'], ['32', 'Kerala'], ['33', 'Tamil Nadu']]) {
    await set('#m-ledger-gstin', code); await wait(50);
    assert((await stateNow()) === `${name}|${code}`, `${code} fills ${name}`, await stateNow());
  }
  assert((await ev('window.__confirms.length')) === 0, 'detected states replace each other without questions');
  await set('#m-ledger-gstin', '33AAACK'); assert(/incomplete \(7 of 15/.test(await msg()), 'an incomplete GSTIN says so', await msg());
  await set('#m-ledger-gstin', '00AAACK1234F1Z5'); assert(/Invalid state code/.test(await msg()), 'an unknown state code is reported', await msg());
  const wrong = gstin('29').slice(0, 14) + (gstin('29')[14] === 'A' ? 'B' : 'A');
  await set('#m-ledger-gstin', wrong); assert(/Invalid GSTIN.*check digit/.test(await msg()), 'a wrong check digit is reported', await msg());
  await set('#m-ledger-gstin', gstin('29')); await wait(100);
  assert(/Valid GSTIN format\. State: Karnataka/.test(await msg()) && (await val('#m-ledger-pan')) === gstin('29').slice(2, 12) && (await val('#m-ledger-regtype')) === 'Regular', 'a valid GSTIN: message, state, PAN and registration type filled', await msg());
  await click('.gstin-verify'); await wait(900);
  assert(/verification unavailable/i.test(await msg()), 'Verify GSTIN says it is unavailable when no service is configured', await msg());
  // a state the person picked is not replaced without asking
  await ev("window.RREGstin.reset(document.getElementById('createLedgerModal')); document.getElementById('m-ledger-gstin').value = ''; true");
  await ev("(() => { const s = document.getElementById('m-ledger-state'); s.value = 'Kerala|32'; s.dataset.manual = '1'; return true; })()");
  await set('#m-ledger-gstin', gstin('29')); await wait(100);
  assert((await stateNow()) === 'Kerala|32' && (await ev('window.__confirms.length')) === 1, 'a state chosen by hand stays when the answer is No', await stateNow());
  await ev("window.__confirmAnswer = true; true"); await set('#m-ledger-gstin', gstin('27')); await wait(100);
  assert((await stateNow()) === 'Maharashtra|27', 'and changes when the answer is Yes');
  await ev("closeModal('createLedgerModal'); window.__confirms = []; window.__confirmAnswer = false; true"); await wait(300);
  // alteration: the saved state belongs to the record
  const sv = await api('POST', '/api/masters/ledgers', admin, { name: 'Saved State Party', group_id: party.group_id, state: 'Kerala', state_code: '32' });
  await ev(`openLedgerForAlter(${sv.id}); true`); await wait(1000);
  await set('#m-ledger-gstin', gstin('29', 2)); await wait(150);
  assert((await stateNow()) === 'Kerala|32' && (await ev('window.__confirms.length')) === 1, 'altering: a saved state is not overwritten without confirmation', `${await stateNow()} ${await ev('window.__confirms.length')}`);
  await ev("closeModal('createLedgerModal'); true");
  assert(!errors.length, 'no script errors', errors.join(' | '));

  console.log(`\n${passed} passed, ${failed} failed`);
  ws.close(); edge.kill();
}

main().catch((e) => { console.error(e); failed++; }).finally(() => process.exit(failed ? 1 : 0));
