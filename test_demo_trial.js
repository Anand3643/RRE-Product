process.env.RRE_DEMO_TRIAL = '1';
/** Trial Demo edition: no sign-in, 48 hours, then every route is closed until a license key is entered. node test_demo_trial.js */
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_demo_test_')); process.env.RRE_DATA_DIR = path.join(tmp, 'd'); process.env.RRE_DEMO_STATE = path.join(tmp, 'state', 'trial-state.json');
process.env.RRE_INVENTORY_SEED = '0'; process.env.RRE_BRIDGE_AUTO = '0';
const nodeCrypto = require('crypto'); const vendor = nodeCrypto.generateKeyPairSync('ed25519'); // a throwaway vendor key pair for this run
process.env.RRE_LICENSE_PUBLIC_KEY = vendor.publicKey.export({ type: 'spki', format: 'pem' });
const demo = require('./core/demoTrial'); const { startServer } = require('./server'); const { initDb } = require('./core/db'); const { runMigrations } = require('./core/migrations');
let ok = 0, bad = 0; const A = (c, n, d = '') => { if (c) { console.log('  ✅', n); ok++; } else { console.log('  ❌', n, d); bad++; } };
(async () => {
  await initDb(); await runMigrations();
  const srv = await startServer(13950 + Math.floor(Math.random() * 40), '127.0.0.1'); const base = `http://${srv.host}:${srv.port}`;
  const req = (m, p, b) => new Promise((rs, rj) => { const d = b ? JSON.stringify(b) : null; const r = http.request(base + p, { method: m, headers: d ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(d) } : {} }, (x) => { let s = ''; x.on('data', (c) => (s += c)); x.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) {} rs({ status: x.statusCode, json: j }); }); }); r.on('error', rj); if (d) r.write(d); r.end(); });
  const st = await req('GET', '/api/demo/status');
  A(st.json.data.state === 'active' && st.json.data.remaining_ms > 47.9 * 3600e3 && st.json.data.remaining_ms <= 48 * 3600e3, 'the demo starts at once, 48 hours, no sign-in', JSON.stringify(st.json));
  A((await req('GET', '/api/masters/groups')).status === 200, 'every feature works during the demo (no login needed)');
  const f = process.env.RRE_DEMO_STATE, s0 = JSON.parse(fs.readFileSync(f, 'utf8'));
  A(Math.abs(s0.expiry - s0.start - 48 * 3600e3) < 1000, 'start and expiry are stored exactly 48 hours apart');
  // restart / data reset does not restart the demo
  fs.rmSync(f); demo._reload(); A(JSON.parse(fs.readFileSync(f, 'utf8')).start === s0.start, 'deleting the state file does not restart the demo (restored from the copy)');
  // clock set back
  const real = Date.now; const a = demo.now(); Date.now = () => real() - 5 * 86400e3; const b = demo.now(); Date.now = real; A(b - a < 1000, 'a Windows clock set back adds no time');
  // tampering
  const t = JSON.parse(fs.readFileSync(f, 'utf8')); t.expiry += 1e9; fs.writeFileSync(f, JSON.stringify(t)); fs.writeFileSync(demo.copyFile(), JSON.stringify(t)); demo._reload();
  A(demo.status().state === 'expired', 'editing the state file locks the demo');
  const k = demo.makeKey(vendor.privateKey); const act0 = await req('POST', '/api/demo/activate', { key: k }); A(act0.status === 200 && act0.json.data.state === 'paid', 'a valid license key unlocks it even after tampering');
  fs.rmSync(f); fs.rmSync(demo.copyFile(), { force: true }); demo._reload();
  // a trial started by the first demo build carries over when the program is updated
  const t0 = demo.now(), old = { start: t0 - 3600e3, expiry: t0 + 47 * 3600e3, paid: false, key: '', seen: t0 };
  old.sig = require('crypto').createHmac('sha256', 'rre-tally-trial-demo-license-secret-v1').update(`${old.start}|${old.expiry}|0||${old.seen}`).digest('hex');
  fs.writeFileSync(f, JSON.stringify(old)); fs.writeFileSync(demo.copyFile(), JSON.stringify(old)); demo._reload();
  A(demo.status().state === 'active' && new Date(demo.status().expiry).getTime() === old.expiry, 'a trial from the earlier demo build stays active with the same end time');
  fs.rmSync(f); fs.rmSync(demo.copyFile(), { force: true }); demo._reload();
  // expiry
  const s = JSON.parse(fs.readFileSync(f, 'utf8')); const crypto = require('crypto');
  const now = demo.now(); const e = { start: now - 49 * 3600e3, expiry: now - 3600e3, paid: false, key: '', seen: now };
  const sig = (x) => crypto.createHmac('sha256', 'rre-tally-trial-state-v2').update(`${x.start}|${x.expiry}|${x.paid ? 1 : 0}|${x.key || ''}|${x.seen}`).digest('hex');
  e.sig = sig(e); fs.writeFileSync(f, JSON.stringify(e)); fs.writeFileSync(demo.copyFile(), JSON.stringify(e)); demo._reload();
  A((await req('GET', '/api/demo/status')).json.data.state === 'expired', '48 hours later the demo is over');
  for (const p of ['/api/masters/groups', '/api/vouchers', '/api/reports/trial-balance', '/api/companies']) { const r = await req('GET', p); A(r.status === 403 && r.json.code === 'TRIAL_EXPIRED', `GET ${p} is closed (TRIAL_EXPIRED)`, r.status); }
  const page = await new Promise((rs) => http.get(base + '/trial-expired.html', (x) => { let b = ''; x.on('data', (c) => (b += c)); x.on('end', () => rs({ status: x.statusCode, b })); }));
  A(page.status === 200 && /Free Trial Has Expired/.test(page.b), 'the Trial Expired page itself still opens');
  A((await req('POST', '/api/demo/activate', { key: 'RRE-00000-00000-00000-00000' })).status === 422, 'a wrong key is refused');
  A((await req('POST', '/api/demo/activate', { key: demo.makeKey(nodeCrypto.generateKeyPairSync('ed25519').privateKey) })).status === 422, 'a key signed by anyone else is refused');
  const act = await req('POST', '/api/demo/activate', { key: demo.makeKey(vendor.privateKey) });
  A(act.status === 200 && (await req('GET', '/api/masters/groups')).status === 200, 'a license key reopens everything; the books were never touched');
  console.log(`\n${ok} passed, ${bad} failed`); process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
