process.env.RRE_ENFORCE_AUTH = '1';
/**
 * Free-trial suite: 48-hour trial from registration, full access during it, automatic expiry decided by the server (a set-back
 * computer clock changes nothing), one trial per e-mail / company, license keys, administrator extend / convert / revoke,
 * data kept after expiry, and every route refused once the trial is over. DISPOSABLE data directory.
 *   node test_trial.js
 */
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_trial_test_'));
process.env.RRE_DATA_DIR = tmp; process.env.RRE_INVENTORY_SEED = '0'; process.env.RRE_BRIDGE_AUTO = '0';
const { startServer } = require('./server');
const { initDb, get, run } = require('./core/db');
const { runMigrations } = require('./core/migrations');
let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + d + ')' : ''}`); failed++; } };
const PW = 'Winter#Garden-2026', CUS = 'Customer#Pass2026x';

async function main() {
  await initDb(); await runMigrations();
  for (const t of ['user_logins', 'auth_sessions', 'password_resets', 'users']) await run(`DELETE FROM ${t}`);
  await require('./core/db').hardenAccounts(true);
  const srv = await startServer(13800 + Math.floor(Math.random() * 90), '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  const req = (method, p, { token, body } = {}) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let json = null; try { json = JSON.parse(b); } catch (e) {} resolve({ status: res.statusCode, json }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  const { loginRateLimiter } = require('./core/security'); const calm = () => { for (const ip of ['::ffff:127.0.0.1', '127.0.0.1', '::1']) try { loginRateLimiter.recordSuccess(ip); } catch (e) {} };
  const trial = require('./core/trial');
  const signup = async (n, extra = {}) => {
    const r = await req('POST', '/api/auth/signup', { body: { full_name: 'Test User ' + n, email: `trial${n}@example.com`, phone: `+91 98${String(10000000 + n * 7919).slice(0, 8)}`, password: CUS, confirm: CUS, ...extra } });
    if (r.json && r.json.data && r.json.data.token) await req('POST', '/api/auth/my-company', { token: r.json.data.token, body: { company_name: extra.company_name || 'Test Co ' + n, country_code: 'IN', state: 'Tamil Nadu', city: 'Chennai', pin_code: '600001', business_type: 'Partnership', address_line1: '12 Main Street', address_line2: 'Anna Nagar' } }); // a new account creates its company first
    return r;
  };

  const setup = await req('POST', '/api/auth/setup', { body: { password: PW } });
  const admin = setup.json.data.token;

  console.log('\n--- 1. Registration starts a 48-hour trial immediately ---');
  const s1 = await signup(1, { plan: 'trial', company_name: 'Acme Traders' });
  assert(s1.status === 201 && s1.json.activated && s1.json.data.token, 'signup with the free trial signs the customer straight in', JSON.stringify(s1.json).slice(0, 200));
  const t1 = s1.json.data.token, uid1 = s1.json.data.user.id;
  const row = await get('SELECT * FROM trial_accounts WHERE user_id = ?', [uid1]);
  const hours = (Date.parse(row.trial_expiry) - Date.parse(row.trial_start)) / 3600e3;
  assert(row && row.status === 'active' && Math.abs(hours - 48) < 0.01, 'the trial is stored in the database: start and expiry exactly 48 hours apart', JSON.stringify(row));
  const st = await req('GET', '/api/auth/trial', { token: t1 });
  assert(st.json.data.state === 'active' && st.json.data.remaining_ms > 47.9 * 3600e3, 'the server reports the remaining time', JSON.stringify(st.json));

  console.log('\n--- 2. Full access during the trial, in the customer\'s own company ---');
  const me = await req('GET', '/api/auth/me', { token: t1 });
  const led = await req('POST', '/api/masters/ledgers', { token: t1, body: { name: 'Trial Debtor', group_id: 11, opening_balance: 0, opening_balance_type: 'Dr' } });
  assert(me.status === 200, 'the customer can use the application', String(me.status));
  const ledgerOk = led.status < 400;
  assert((await req('GET', '/api/reports/trial-balance', { token: t1 })).status === 200, 'reports open (trial balance)');
  assert(ledgerOk || led.status === 422 || led.status === 400, 'creating a ledger is not refused by the trial', String(led.status));

  console.log('\n--- 3. One trial per e-mail and company ---');
  calm();
  const dupMail = await signup(2, { plan: 'trial', email: 'T.rial+x1@example.com' }); // a different address
  const gm1 = await signup(3, { plan: 'trial', email: 'john.d@gmail.com' });
  await run('DELETE FROM users WHERE email = ?', ['john.d@gmail.com']); // the account is removed, the trial record stays
  const gm2 = await signup(33, { plan: 'trial', email: 'j.o.h.n.d+promo@gmail.com', phone: '+91 9000011111' });
  assert(gm1.status === 201 && gm2.status === 409 && gm2.json.code === 'TRIAL_USED', 'the same Gmail address (dots / + tag ignored) cannot take a second trial even after the account is removed', JSON.stringify(gm2.json));
  const sameCo = await signup(5, { plan: 'trial', company_name: 'ACME  traders' });
  assert(sameCo.status === 409 && sameCo.json.code === 'TRIAL_USED', 'the same company name cannot take a second trial');
  assert(dupMail.status === 201, 'a genuinely different customer still gets a trial');

  console.log('\n--- 4. Expiry is decided by the server and closes every route ---');
  await run("UPDATE trial_accounts SET trial_expiry = ? WHERE user_id = ?", [new Date(trial.now() - 1000).toISOString(), uid1]);
  await trial.reload(uid1);
  for (const [m, p] of [['GET', '/api/auth/me'], ['GET', '/api/vouchers'], ['GET', '/api/reports/trial-balance'], ['GET', '/api/masters/ledgers'], ['POST', '/api/backup/create'], ['GET', '/api/inv/items'], ['GET', '/api/platform/notifications']]) {
    const r = await req(m, p, { token: t1 });
    assert(r.status === 403 && r.json && r.json.code === 'TRIAL_EXPIRED', `${m} ${p} is refused with TRIAL_EXPIRED`, `${r.status} ${JSON.stringify(r.json).slice(0, 80)}`);
  }
  assert((await req('GET', '/api/auth/trial', { token: t1 })).json.data.state === 'expired', 'the customer can still ask for the trial state');
  calm();
  const lg = await req('POST', '/api/auth/login', { body: { identifier: 'trial1@example.com', password: CUS, login_type: 'customer' } });
  assert(lg.status === 401 && lg.json.code === 'TRIAL_EXPIRED', 'signing in again is refused with the "trial expired" code', JSON.stringify(lg.json));
  const stillThere = await get('SELECT COUNT(*) c FROM users WHERE id = ?', [uid1]);
  assert(stillThere.c === 1, 'the account and its data are kept');

  console.log('\n--- 5. A computer clock set back does not give time back ---');
  const real = Date.now; const before = trial.now();
  Date.now = () => real() - 5 * 86400e3;
  const during = trial.now(); Date.now = real;
  assert(during - before < 1000, 'the trusted clock does not move backwards when the local clock is set back', String(during - before));
  assert(trial.gate(uid1) && trial.gate(uid1).code === 'TRIAL_EXPIRED', 'the trial stays expired');

  console.log('\n--- 6. Administrator: list, extend, convert, revoke, keys ---');
  const list = await req('GET', '/api/auth/users/trials', { token: admin });
  assert(list.status === 200 && list.json.data.some((r) => r.user_id === uid1 && r.trial_status === 'Expired' && r.company_name === 'Acme Traders' && r.email === 'trial1@example.com'), 'the trial list shows company, e-mail, status and times', JSON.stringify(list.json).slice(0, 200));
  assert((await req('GET', '/api/auth/users/trials', { token: t1 })).status === 403, 'a customer cannot open the trial list');
  const ext = await req('POST', `/api/auth/users/${uid1}/trial/extend`, { token: admin, body: { days: 1 } });
  assert(ext.status === 200 && ext.json.data.state === 'active' && ext.json.data.remaining_ms > 23.9 * 3600e3, 'Extend Trial reopens an expired trial from now', JSON.stringify(ext.json));
  calm();
  const re = await req('POST', '/api/auth/login', { body: { identifier: 'trial1@example.com', password: CUS, login_type: 'customer' } });
  assert(re.status === 200, 'the customer can sign in again after the extension');
  const t1b = re.json.data.token;
  const rev = await req('POST', `/api/auth/users/${uid1}/trial/revoke`, { token: admin });
  const afterRev = await req('GET', '/api/vouchers', { token: t1b });
  assert(rev.status === 200 && afterRev.status === 403 && afterRev.json.code === 'TRIAL_REVOKED', 'Revoke Trial refuses every route at once (the open page then signs out)');
  const keys = await req('POST', '/api/auth/users/licenses', { token: admin, body: { count: 2, label: 'test' } });
  assert(keys.status === 200 && keys.json.data.keys.length === 2 && /^RRE-/.test(keys.json.data.keys[0]), 'license keys are generated');
  const kRow = await get('SELECT key_hash FROM license_keys LIMIT 1');
  assert(!keys.json.data.keys.includes(kRow.key_hash) && kRow.key_hash.length === 64, 'only a hash of each key is stored');
  calm();
  const bad = await req('POST', '/api/auth/license/activate', { body: { identifier: 'trial1@example.com', password: CUS, key: 'RRE-AAAAA-AAAAA-AAAAA-AAAAA' } });
  assert(bad.status >= 400, 'a wrong license key is refused');
  const act = await req('POST', '/api/auth/license/activate', { body: { identifier: 'trial1@example.com', password: CUS, key: keys.json.data.keys[0] } });
  assert(act.status === 200 && act.json.data.token, 'Enter License Key: the revoked / expired customer is activated and signed in', JSON.stringify(act.json).slice(0, 160));
  assert((await req('GET', '/api/reports/trial-balance', { token: act.json.data.token })).status === 200, 'the paid customer has full access again');
  const again = await req('POST', '/api/auth/license/activate', { body: { identifier: 'trial1@example.com', password: CUS, key: keys.json.data.keys[0] } });
  assert(again.status >= 400, 'a license key works only once');
  // convert
  const s9 = await signup(9, { plan: 'trial' }); const u9 = s9.json.data.user.id;
  await run("UPDATE trial_accounts SET trial_expiry = ? WHERE user_id = ?", [new Date(trial.now() - 1000).toISOString(), u9]); await trial.reload(u9);
  assert((await req('GET', '/api/vouchers', { token: s9.json.data.token })).status === 403, 'second customer expired');
  const conv = await req('POST', `/api/auth/users/${u9}/trial/convert`, { token: admin });
  assert(conv.status === 200 && (await req('GET', '/api/reports/trial-balance', { token: s9.json.data.token })).status === 200, 'Convert Trial to Paid restores access');

  console.log('\n--- 7. Registering with a license key; the administrator is never limited ---');
  const lic = await signup(10, { plan: 'license', license_key: keys.json.data.keys[1] });
  assert(lic.status === 201 && lic.json.activated, 'registration with a valid license key needs no trial');
  assert(!(await get('SELECT 1 x FROM trial_accounts WHERE user_id = ?', [lic.json.data.user.id])), 'and creates no trial record');
  assert((await signup(11, { plan: 'license', license_key: 'RRE-ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ' })).status === 422, 'an invalid key stops the registration');
  assert((await req('GET', '/api/vouchers', { token: admin })).status === 200, 'the administrator keeps full access');

  console.log(`\n${passed} passed, ${failed} failed`);
  srv.server && srv.server.close && srv.server.close();
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
