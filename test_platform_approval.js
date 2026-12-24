process.env.RRE_ENFORCE_AUTH = '1';
delete process.env.RRE_LEGACY_TOKENS; // real sign-ins and real sessions: a platform-admin token must not work as a company token
/**
 * Company approval and the platform administrator (core/platformRegistry.js, modules/platformadmin, core/companyGate.js).
 * Runs on a DISPOSABLE data root, real HTTP, real sign-ins.   node test_platform_approval.js
 * The website and the connected desktop application call this same server API, so these calls are what both of them do.
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_platform_test_'));
process.env.RRE_DATA_ROOT = root;
delete process.env.RRE_DATA_DIR;
process.env.RRE_DEMO_DATA = '1';
for (const k of ['RRE_PLATFORM_ADMIN_USER', 'RRE_PLATFORM_ADMIN_PASSWORD']) delete process.env[k];

const { startServer } = require('./server');
const db = require('./core/db');
const { runMigrations } = require('./core/migrations');
const security = require('./core/security');
const reg = require('./core/platformRegistry');

let passed = 0, failed = 0;
const assert = (c, n, d = '') => { if (c) { console.log(`  ✅ [PASS] ${n}`); passed++; } else { console.error(`  ❌ [FAIL] ${n} ${d ? '(' + String(d).slice(0, 300) + ')' : ''}`); failed++; } };

async function main() {
  await db.initDb(); await runMigrations();
  const ADMIN_PW = 'Admin#Test-2026a';
  await db.run('UPDATE users SET password = ?, must_change_password = 0, password_changed_at = ? WHERE username = ?', [security.hashPassword(ADMIN_PW), new Date().toISOString(), 'admin']);
  const info = await startServer(11200 + Math.floor(Math.random() * 100), '127.0.0.1');
  const base = `http://${info.host}:${info.port}`;
  const req = (method, p, { token, body, ua } = {}) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(ua ? { 'User-Agent': ua } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { let json = null; try { json = JSON.parse(b); } catch (e) { /* not JSON */ } resolve({ status: res.statusCode, json, raw: b }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  const login = async (u, p) => { const r = await req('POST', '/api/auth/login', { body: { username: u, password: p } }); return r.json && r.json.data && r.json.data.token; };
  const PA = (method, p, token, body) => req(method, '/api/platform-admin' + p, { token, body });

  console.log('\n--- 1. Before any platform admin exists: nothing changes ---');
  const owner = await login('admin', ADMIN_PW);
  assert(!!owner, 'The company owner signs in');
  let st = (await req('GET', '/api/company-status', { token: owner })).json.data;
  assert(st.status === 'APPROVED' && st.approval_managed === false, 'The existing company is APPROVED and approval is not switched on', JSON.stringify(st));
  const plain = await req('POST', '/api/companies', { token: owner, body: { name: 'Free Co', owner_username: 'free.admin', owner_password: 'Free#Pass-2026x' } });
  assert(plain.status === 200 && plain.json.data.number && !plain.json.data.request_no, 'A company is created at once, exactly as before (no request, no waiting)', plain.raw);
  assert((await reg.effectiveStatus(plain.json.data.number)) === 'APPROVED', 'Such a company counts as APPROVED');

  console.log('\n--- 2. The platform administrator ---');
  let weak = null; try { await reg.createAdmin({ username: 'rre.root', password: 'abc' }); } catch (e) { weak = e; }
  assert(weak && /Password/.test(weak.message), 'A weak platform admin password is refused');
  await reg.createAdmin({ username: 'rre.root', password: 'Root#Platform-2026x', full_name: 'RRE Platform Admin' });
  assert((await reg.enabled()) === true, 'With a platform admin, approval is switched on');
  assert((await req('POST', '/api/platform-admin/login', { body: { username: 'rre.root', password: 'wrong-password' } })).status === 401, 'A wrong password is refused');
  const pa = (await req('POST', '/api/platform-admin/login', { body: { username: 'rre.root', password: 'Root#Platform-2026x' } })).json.data.token;
  assert(!!pa && (await PA('GET', '/me', pa)).json.data.username === 'rre.root', 'The platform admin signs in');
  assert((await PA('GET', '/overview', owner)).status === 401, 'A company owner\'s session cannot use the platform administration (nobody approves their own company)');
  assert((await PA('GET', '/overview', null)).status === 401, 'No sign-in: refused');
  assert((await req('GET', '/api/companies', { token: pa })).status === 401, 'A platform admin token does not work as a company session');
  assert((await PA('GET', '/overview', 'rre_forged.token')).status === 401, 'A forged token is refused');

  console.log('\n--- 3. A company request (website) ---');
  const body = { name: 'Beta Foods', owner_username: 'beta.admin', owner_password: 'Beta#Pass-2026x', country_code: 'IN', state: 'Tamil Nadu', address: '1 Main Road', gstin: '', contact_email: 'beta@example.test', requested_users: 3, base_currency: 'INR' };
  const made = await req('POST', '/api/companies', { token: owner, body });
  assert(made.status === 200 && made.json.data.status === 'PENDING_APPROVAL' && /^CR-/.test(made.json.data.request_no) && made.json.data.number, 'The new company is a request: PENDING_APPROVAL with a request number and a company ID', made.raw);
  const betaNo = made.json.data.number;
  const dup = await req('POST', '/api/companies', { token: owner, body });
  assert(dup.status === 409, 'The same request again is refused (no duplicate company)', dup.raw);
  assert((await PA('GET', '/overview', pa)).json.data.pending === 1, 'The platform admin sees one pending request');
  const rq = (await PA('GET', '/requests?status=pending_approval', pa)).json.data;
  assert(rq.length === 1 && rq[0].name === 'Beta Foods' && rq[0].requested_by === 'admin' && rq[0].source === 'website' && rq[0].requested_users === 3 && rq[0].country_code === 'IN' && rq[0].created_at, 'The request shows company, ID, requester, source, country, time and the requested user limit', JSON.stringify(rq[0]));

  console.log('\n--- 4. The company is closed until approved ---');
  const sw = await req('POST', '/api/companies/switch', { token: owner, body: { number: betaNo } });
  assert(sw.status === 200, 'The owner can still open the company to look at it', sw.raw);
  let beta = await login('beta.admin', 'Beta#Pass-2026x');
  assert(!!beta, 'Its own administrator can sign in (to see the status)');
  st = (await req('GET', '/api/company-status', { token: beta })).json.data;
  assert(st.status === 'PENDING_APPROVAL' && /waiting for approval/i.test(st.message), 'The status says it is waiting for approval', JSON.stringify(st));
  let r = await req('GET', '/api/masters/ledgers', { token: beta });
  assert(r.status === 403 && r.json.code === 'COMPANY_NOT_APPROVED', 'Ledgers are refused (COMPANY_NOT_APPROVED)', r.raw);
  r = await req('POST', '/api/vouchers', { token: beta, body: { voucher_type: 'Journal', date: '2026-12-01', entries: [] } });
  assert(r.status === 403 && r.json.code === 'COMPANY_NOT_APPROVED', 'Posting a voucher is refused');
  r = await req('GET', '/api/reports/trial-balance', { token: beta });
  assert(r.status === 403, 'Reports are refused');

  console.log('\n--- 5. Request more information, then approve ---');
  assert((await PA('POST', `/companies/${betaNo}/more-info`, pa, {})).status === 400, 'More information needs a written question');
  r = await PA('POST', `/companies/${betaNo}/more-info`, pa, { note: 'Please send the GSTIN.' });
  assert(r.status === 200 && r.json.data.status === 'MORE_INFO', 'Request more information');
  st = (await req('GET', '/api/company-status', { token: beta })).json.data;
  assert(st.status === 'MORE_INFO' && /Please send the GSTIN/.test(st.reason), 'The company sees the question');
  const two = await Promise.all([PA('POST', `/companies/${betaNo}/approve`, pa, { user_limit: 3 }), PA('POST', `/companies/${betaNo}/approve`, pa, { user_limit: 3 })]);
  assert(two.filter((x) => x.status === 200).length === 1 && two.filter((x) => x.status === 409).length === 1, 'Two approvals at the same moment: exactly one is accepted (no double approval)', two.map((x) => x.status).join(','));
  assert((await PA('POST', `/companies/${betaNo}/approve`, pa, {})).status === 409, 'Approving an approved company is refused');
  r = await req('GET', '/api/masters/ledgers', { token: beta });
  assert(r.status === 200, 'After approval the SAME session works at once (no sign-out, no restart)', r.raw);
  st = (await req('GET', '/api/company-status', { token: beta })).json.data;
  assert(st.status === 'APPROVED' && st.user_limit === 3, 'The status is APPROVED with the approved user limit of 3', JSON.stringify(st));

  console.log('\n--- 6. The approved user limit is applied ---');
  const mkUser = (n) => req('POST', '/api/auth/users', { token: beta, body: { full_name: 'User ' + n, username: 'beta.user' + n, role: 'Accountant', password: 'Beta#User-2026-' + n } });
  const u1 = await mkUser(1), u2 = await mkUser(2), u3 = await mkUser(3);
  assert(u1.status === 200 && u2.status === 200 && u3.status >= 400 && /limit of 3/.test(u3.raw), 'The owner and 2 users fit; a third user is refused (limit 3)', u3.raw);
  const acct = await login('beta.user1', 'Beta#User-2026-1');
  assert(!!acct && (await req('GET', '/api/masters/ledgers', { token: acct })).status === 200, 'A user created in the approved company signs in and works');

  console.log('\n--- 7. Suspend and reactivate ---');
  assert((await PA('POST', `/companies/${betaNo}/suspend`, pa, {})).status === 400, 'Suspending needs a reason');
  r = await PA('POST', `/companies/${betaNo}/suspend`, pa, { note: 'Subscription unpaid.' });
  assert(r.status === 200 && r.json.data.status === 'SUSPENDED', 'Suspend');
  assert((await req('GET', '/api/masters/ledgers', { token: acct })).status === 403 && (await req('GET', '/api/masters/ledgers', { token: beta })).status === 403, 'Every user of the suspended company is blocked at once');
  st = (await req('GET', '/api/company-status', { token: acct })).json.data;
  assert(st.status === 'SUSPENDED' && /Subscription unpaid/.test(st.reason), 'They are told why');
  r = await PA('POST', `/companies/${betaNo}/reactivate`, pa, {});
  assert(r.status === 200 && (await req('GET', '/api/masters/ledgers', { token: acct })).status === 200, 'Reactivate: access returns to the same session');

  console.log('\n--- 8. A request from the desktop application, rejected ---');
  await req('POST', '/api/companies/switch', { token: beta, body: { number: '100000' } }); // back to the first company (the owner of Beta is not an owner of 100000: expect refusal or no change)
  const owner2 = await login('admin', ADMIN_PW) || owner;
  const sw2 = await req('POST', '/api/companies/switch', { token: owner2, body: { number: '100000' } });
  const ownerNow = await login('admin', ADMIN_PW);
  const made2 = await req('POST', '/api/companies', { token: ownerNow, ua: 'Mozilla/5.0 Electron/45 RREEntries', body: { name: 'Gamma Traders', owner_username: 'gamma.admin', owner_password: 'Gamma#Pass-2026x', country_code: 'IN' } });
  assert(made2.status === 200 && made2.json.data.status === 'PENDING_APPROVAL', 'A company request from the desktop application is a request too', made2.raw);
  const gNo = made2.json.data.number;
  const list = (await PA('GET', '/requests?status=PENDING_APPROVAL', pa)).json.data;
  assert(list.length === 1 && list[0].source === 'desktop', 'It appears in the same central list, marked as coming from the desktop app');
  assert((await PA('POST', `/companies/${gNo}/reject`, pa, {})).status === 400, 'Rejecting needs a reason');
  r = await PA('POST', `/companies/${gNo}/reject`, pa, { note: 'Business name does not match the registration.', can_resubmit: true });
  assert(r.status === 200 && r.json.data.status === 'REJECTED', 'Reject with a reason');
  const det = (await PA('GET', `/companies/${gNo}`, pa)).json.data;
  assert(det.status === 'REJECTED' && /does not match/.test(det.reason) && det.request_full.can_resubmit === 1, 'The reason is kept and resubmission is allowed', JSON.stringify(det).slice(0, 200));
  assert((await PA('POST', `/companies/${gNo}/approve`, pa, {})).status === 409, 'A rejected request cannot be approved directly');
  assert((await PA('POST', `/companies/${gNo}/reopen`, pa, {})).json.data.status === 'PENDING_APPROVAL', 'The administrator can reopen it for resubmission');

  console.log('\n--- 9. History, overview, the old company ---');
  const hist = (await PA('GET', `/history?company=${betaNo}`, pa)).json.data;
  const acts = hist.map((h) => h.action).reverse().join(',');
  assert(acts === 'REQUESTED,MORE_INFO,APPROVE,SUSPEND,REACTIVATE' && hist.filter((h) => h.action !== 'REQUESTED').every((h) => h.by_admin === 'rre.root' && h.at), 'The history lists every step, who did it and when', acts);
  const ov = (await PA('GET', '/overview', pa)).json.data.stats;
  assert(ov.approved >= 2 && ov.pending === 1 && ov.total_companies >= 4, 'The overview counts companies by status', JSON.stringify(ov));
  const comps = (await PA('GET', '/companies', pa)).json.data;
  assert(comps.find((c) => c.number === '100000').status === 'APPROVED' && comps.find((c) => c.number === betaNo).status === 'APPROVED' && comps.find((c) => c.number === gNo).status === 'PENDING_APPROVAL', 'The company list shows each status; the company that existed before is APPROVED');
  assert(!!(await db.get('SELECT 1 FROM ledgers LIMIT 1')), 'The books of the first company are untouched');

  console.log('\n--- 10. Survives a restart ---');
  await reg._close(); reg.forget();
  assert((await reg.effectiveStatus(gNo)) === 'PENDING_APPROVAL' && (await reg.effectiveStatus(betaNo)) === 'APPROVED', 'The registry is on disk: statuses are still there after reopening it');

  console.log('\n--- 11. "Create new account" on the sign-in page: company request ---');
  const cfg = (await req('GET', '/api/auth/config')).json.data;
  assert(cfg.signup_enabled === true, 'Create new account is offered even without e-mail set up');
  const sup = await req('POST', '/api/auth/signup', { body: { plan: 'company', company_name: 'Signup Traders', country_code: 'AE', state: 'Dubai', address_line1: 'Shop 4, Al Rigga Road', address_line2: 'Deira, Dubai', city: 'Dubai', business_type: 'Partnership', tax_reg_no: '100123456700003', requested_users: 7, full_name: 'Sam Owner', email: 'sam@signup.test', phone: '+971500000001', password: 'Zq#Strong-2026w', confirm: 'Zq#Strong-2026w' }, ua: 'Mozilla/5.0 Electron/45' });
  assert(sup.status < 300 && sup.json.success && sup.json.data && (sup.json.data.token || (sup.json.data.session && sup.json.data.session.token)), 'The request creates the owner login and signs them in', sup.raw);
  if (!sup.json.data) console.log(sup.raw);
  const sTok = sup.json.data.token || (sup.json.data.session && sup.json.data.session.token);
  const sst = (await req('GET', '/api/company-status', { token: sTok })).json.data;
  assert(sst.status === 'PENDING_APPROVAL' && sst.request && sst.request.request_no, 'Their company waits for approval and the request records where it came from', JSON.stringify(sst).slice(0, 300));
  const blocked = await req('GET', '/api/vouchers?limit=1', { token: sTok });
  assert(blocked.status === 403 && blocked.json.code === 'COMPANY_NOT_APPROVED', 'Their books stay closed until approved', blocked.raw);
  const sReq = (await PA('GET', '/requests?status=PENDING_APPROVAL', pa)).json.data.find((x) => x.name === 'Signup Traders');
  assert(!!sReq && sReq.source === 'desktop' && sReq.requested_users === 7 && sReq.country_code === 'AE' && sReq.tax_id === '100123456700003' && sReq.requested_email === 'sam@signup.test', 'The administrator sees it with the details entered', JSON.stringify(sReq));
  const dup2 = await req('POST', '/api/auth/signup', { body: { plan: 'company', company_name: 'signup traders', country_code: 'AE', state: 'Dubai', city: 'Dubai', business_type: 'Partnership', address_line1: 'Line one', address_line2: 'Line two', full_name: 'Other Person', email: 'other@signup.test', phone: '+971500000002', password: 'Xv#Strong-2026w', confirm: 'Xv#Strong-2026w' } });
  assert(dup2.status === 409, 'A second request with the same company name is refused', dup2.raw);
  assert(!(await db.get("SELECT 1 FROM users WHERE email = 'other@signup.test'")), 'and leaves no half-made login behind');
  assert((await req('POST', '/api/auth/signup', { body: { plan: 'company', full_name: 'No Name', email: 'nn@signup.test', phone: '+971500000003', password: 'Kd#Strong-2026w', confirm: 'Kd#Strong-2026w' } })).status === 422, 'A company request needs a company name');
  await PA('POST', `/companies/${sst.number}/approve`, pa, { user_limit: 7 });
  assert((await req('GET', '/api/company-status', { token: sTok })).json.data.status === 'APPROVED', 'After approval the company opens');

  console.log('\n--- 12. Create company is the mandatory first step for a new account ---');
  const noAddr = await req('POST', '/api/auth/signup', { body: { plan: 'company', company_name: 'No Address Co', country_code: 'AE', state: 'Dubai', city: 'Dubai', business_type: 'Partnership', address_line1: 'Only one line', full_name: 'Nina Noaddr', email: 'nina@signup.test', phone: '+971500000009', password: 'Rt#Strong-2026w', confirm: 'Rt#Strong-2026w' } });
  assert(noAddr.status === 422 && /Address Line 2/.test(noAddr.raw), 'A company request without Address Line 2 is refused', noAddr.raw);
  assert(!(await db.get("SELECT 1 FROM users WHERE email = 'nina@signup.test'")), 'and leaves nothing behind');
  const cust = await req('POST', '/api/auth/signup', { body: { plan: 'trial', full_name: 'Cy Customer', email: 'cy@signup.test', phone: '+971500000010', password: 'Yh#Strong-2026w', confirm: 'Yh#Strong-2026w' } });
  const cTok = cust.json.data && (cust.json.data.token || (cust.json.data.session && cust.json.data.session.token));
  assert(!!cTok, 'A new customer account is created and signed in', cust.raw);
  const cs = (await req('GET', '/api/company-status', { token: cTok })).json.data;
  assert(cs.setup_required === true, 'The new account is told its company still has to be created', JSON.stringify(cs).slice(0, 200));
  for (const p of ['/api/vouchers?limit=1', '/api/ledgers', '/api/gateway/summary']) {
    const r2 = await req('GET', p, { token: cTok });
    assert(r2.status === 403 && r2.json && r2.json.code === 'COMPANY_SETUP_REQUIRED', `${p} stays closed until the company is created`, r2.raw);
  }
  assert((await req('GET', '/api/vouchers?limit=1', { token: owner })).status === 200, 'An existing company opens normally, no company creation asked');
  const bad1 = await req('POST', '/api/auth/my-company', { token: cTok, body: { company_name: 'Cy Stores', country_code: 'AE', state: 'Dubai', city: 'Dubai', business_type: 'Partnership', address_line1: 'Line one only' } });
  assert(bad1.status === 422 && /Address Line 2/.test(bad1.raw), 'Saving without Address Line 2 is refused', bad1.raw);
  const bad2 = await req('POST', '/api/auth/my-company', { token: cTok, body: { company_name: 'Cy Stores', country_code: 'AE', city: 'Dubai', business_type: 'Partnership', address_line1: 'Line one', address_line2: 'Line two' } });
  assert(bad2.status === 422, 'Saving without the state is refused', bad2.raw);
  assert((await req('GET', '/api/company-status', { token: cTok })).json.data.setup_required === true, 'Still closed after the refused attempts');
  const okc = await req('POST', '/api/auth/my-company', { token: cTok, body: { company_name: 'Cy Stores', country_code: 'AE', state: 'Dubai', city: 'Dubai', business_type: 'Partnership', address_line1: 'Unit 9, Marina Walk', address_line2: 'Dubai Marina' } });
  assert(okc.status === 200 && okc.json.data.company === 'Cy Stores', 'Complete details create the company', okc.raw);
  assert((await req('GET', '/api/company-status', { token: cTok })).json.data.setup_required === false, 'After that nothing is asked again');
  const cuser = await db.get("SELECT company_id FROM users WHERE email = 'cy@signup.test'");
  const cinfo = await db.withCompany(cuser.company_id, () => db.get('SELECT name, state, address FROM company_info LIMIT 1'));
  assert(cinfo.name === 'Cy Stores' && cinfo.address === 'Unit 9, Marina Walk\nDubai Marina', 'The two address lines are saved in that company\'s own books', JSON.stringify(cinfo));
  const mainInfo = await db.get('SELECT name FROM company_info LIMIT 1');
  assert(mainInfo.name !== 'Cy Stores', 'The other company\'s data is untouched');

  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
