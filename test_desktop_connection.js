process.env.RRE_LEGACY_TOKENS = '1';
/**
 * Desktop app: which server it works with (desktop/connection.js) — address rules, the saved setting, and probing a real RRE server,
 * a server that is not RRE and an address that does not answer. Runs on a DISPOSABLE data directory.   node test_desktop_connection.js
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_desktopconn_test_'));
process.env.RRE_DATA_DIR = tmp;
const c = require('./desktop/connection');

let passed = 0, failed = 0;
function assert(cond, name, detail = '') { if (cond) { console.log(`  ✅ [PASS] ${name}`); passed++; } else { console.error(`  ❌ [FAIL] ${name} ${detail ? '(' + detail + ')' : ''}`); failed++; } }

async function main() {
  console.log('\n--- addresses ---');
  const n = (s) => c.normalizeServerUrl(s);
  assert(n('https://rre.example.com/some/page?x=1').url === 'https://rre.example.com', 'an https address is kept as its origin (path dropped)');
  assert(n('rre.example.com').url === 'https://rre.example.com', 'a bare internet name becomes https://');
  assert(n('192.168.1.20:4000').url === 'http://192.168.1.20:4000' && n('http://localhost:4000').url === 'http://localhost:4000' && n('http://10.0.0.5').ok && n('http://office-pc.local:4000').ok, 'plain http:// is accepted for this computer and the local network (192.168.x, 10.x, localhost, .local)');
  assert(!n('http://rre.example.com').ok && /https/.test(n('http://rre.example.com').error), 'plain http:// to an internet server is refused (the books would travel unencrypted)');
  assert(!n('http://172.32.0.1').ok && n('http://172.16.0.1').ok, '172.16–31 is private, 172.32 is not');
  assert(!n('ftp://x.example').ok && !n('').ok && !n('https://user:pw@rre.example.com').ok && !n('not a url ::').ok, 'other schemes, an empty address, credentials in the address and garbage are refused');

  console.log('\n--- the saved setting ---');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_desktopcfg_'));
  assert(c.readServerUrl(dir, {}) === null, 'no setting: this computer (local books)');
  c.saveServerUrl(dir, 'https://rre.example.com');
  assert(c.readServerUrl(dir, {}) === 'https://rre.example.com' && !fs.existsSync(c.configPath(dir) + '.tmp'), 'a saved server is read back (written atomically)');
  assert(c.readServerUrl(dir, { RRE_SERVER_URL: '192.168.1.9:4000' }) === 'http://192.168.1.9:4000', 'RRE_SERVER_URL overrides the saved one');
  fs.writeFileSync(c.configPath(dir), JSON.stringify({ server_url: 'http://evil.example.com' }));
  assert(c.readServerUrl(dir, {}) === null, 'a saved plain-http internet address is ignored (this computer is used instead)');
  fs.writeFileSync(c.configPath(dir), '{ broken');
  assert(c.readServerUrl(dir, {}) === null, 'a damaged settings file means this computer, not a crash');
  c.saveServerUrl(dir, null);
  assert(c.readServerUrl(dir, {}) === null, '"Use this computer only" clears it');

  console.log('\n--- probing servers ---');
  const { startServer } = require('./server');
  const { initDb } = require('./core/db');
  const { runMigrations } = require('./core/migrations');
  await initDb(); await runMigrations();
  const srv = await startServer(15500 + Math.floor(Math.random() * 90), '127.0.0.1');
  const good = await c.probeServer(`http://127.0.0.1:${srv.port}`);
  assert(good.ok && good.url === `http://127.0.0.1:${srv.port}` && typeof good.company === 'string' && good.company.length > 0, `a running RRE server is recognised (company "${good.company}")`, JSON.stringify(good));
  const other = http.createServer((q, r) => { r.writeHead(200, { 'Content-Type': 'text/html' }); r.end('<h1>not RRE</h1>'); });
  await new Promise((r) => other.listen(0, '127.0.0.1', r));
  const notRre = await c.probeServer(`http://127.0.0.1:${other.address().port}`);
  assert(!notRre.ok && /not an RRE server/.test(notRre.error), 'a web server that is not RRE is refused', JSON.stringify(notRre));
  const dead = http.createServer(); await new Promise((r) => dead.listen(0, '127.0.0.1', r)); const deadPort = dead.address().port; await new Promise((r) => dead.close(r));
  const nobody = await c.probeServer(`http://127.0.0.1:${deadPort}`);
  assert(!nobody.ok && /Could not reach|No answer/.test(nobody.error), 'an address where nothing answers gives a clear message', JSON.stringify(nobody));
  const slow = http.createServer(() => { /* never answers */ }); await new Promise((r) => slow.listen(0, '127.0.0.1', r));
  const t0 = Date.now(); const late = await c.probeServer(`http://127.0.0.1:${slow.address().port}`, { timeoutMs: 800 });
  assert(!late.ok && /No answer/.test(late.error) && Date.now() - t0 < 3000, 'a server that never answers times out instead of hanging', JSON.stringify(late));
  assert(!(await c.probeServer('http://rre.example.com')).ok, 'a plain-http internet address is refused before any request is made');
  other.close(); slow.close(); try { slow.closeAllConnections(); } catch (e) { /* older node */ }

  console.log(`\nDesktop connection: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
