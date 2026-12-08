// The local server starts when ports are busy, and also when this computer allows no network port at all (named pipe).
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net'), http = require('http');
const { spawnSync } = require('child_process');
let failed = 0;
const assert = (ok, name, extra) => { console.log((ok ? '  [PASS] ' : '  [FAIL] ') + name + (ok || extra === undefined ? '' : ' -> ' + JSON.stringify(extra).slice(0, 300))); if (!ok) failed++; };

const mode = process.argv[2];
if (!mode) {
  for (const m of ['busy', 'nopipe-refused', 'pipe']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rre-port-'));
    const r = spawnSync(process.execPath, [__filename, m], { env: { ...process.env, RRE_DATA_ROOT: dir, RRE_SIMULATE_NO_TCP: m === 'busy' ? '' : '1', PORT: '' }, encoding: 'utf8', timeout: 120000 });
    console.log(r.stdout.split('\n').filter((l) => /\[(PASS|FAIL)\]/.test(l)).join('\n'));
    if (r.status !== 0) { failed++; if (r.status !== 1) console.log(r.stdout.slice(-1500), r.stderr.slice(-1500)); }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* Windows may still hold the database for a moment */ }
  }
  console.log(failed ? 'FAILED' : 'all passed');
  process.exit(failed ? 1 : 0);
}

(async () => {
  const { startServer } = require('./server.js');
  const bridge = require('./desktop/pipeBridge');
  if (mode === 'busy') {
    const blockers = [];
    for (let p = 4000; p <= 4010; p++) await new Promise((r) => { const s = net.createServer(); s.on('error', r); s.listen(p, '127.0.0.1', r); blockers.push(s); });
    const info = await startServer(4000, '127.0.0.1', { pipeFallback: true });
    assert(info.port > 0 && !info.pipe && !info.error && (info.port < 4000 || info.port > 4010), 'ports 4000-4010 busy: another port is used', info.port || info.error);
    const code = await new Promise((r) => http.get({ host: '127.0.0.1', port: info.port, path: '/api/masters/groups' }, (res) => { res.resume(); r(res.statusCode); }));
    assert(code === 200, 'and the server answers there', code);
  } else if (mode === 'nopipe-refused') {
    const info = await startServer(4000, '127.0.0.1'); // not the desktop program: no pipe
    assert(/EACCES/.test(info.error || '') && !info.pipe, 'without the pipe fallback every port refused is reported', info.error);
    assert(info.error === 'listen EACCES: permission denied 127.0.0.1', 'with the message seen on the affected computer (no port number)', info.error);
  } else {
    const info = await startServer(4000, '127.0.0.1', { pipeFallback: true });
    assert(!!info.pipe && !info.error, 'every port refused: the server runs on a local pipe', info);
    const call = async (method, url, body) => {
      const r = await bridge.send(info.pipe, { method, path: url, headers: { 'content-type': 'application/json', origin: bridge.ORIGIN }, body: body ? Buffer.from(JSON.stringify(body)) : null });
      let json = null; try { json = JSON.parse(r.body.toString('utf8')); } catch (e) { /* not JSON */ }
      return { status: r.status, json, text: r.body.toString('utf8') };
    };
    const page = await call('GET', '/');
    assert(page.status === 200 && /<html/i.test(page.text), 'the screen is served', page.status);
    const groups = await call('GET', '/api/masters/groups');
    assert(groups.json && groups.json.data.length === 28, 'default groups load', groups.status);
    const parent = groups.json.data.find((g) => g.name === 'Sundry Debtors').id;
    const saved = await call('POST', '/api/masters/groups', { name: 'Pipe Customers', parent_id: parent });
    assert(saved.json && saved.json.success, 'a new group saves', saved.json);
    const ledger = await call('POST', '/api/masters/ledgers', { name: 'Pipe Ledger', group_id: parent, opening_balance: 0, opening_balance_type: 'Dr' });
    assert(ledger.json && ledger.json.success, 'a ledger saves', ledger.json);
    const guest = await call('POST', '/api/auth/guest', {});
    assert(guest.status !== 403, 'requests through the pipe count as this computer', guest.json);
  }
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('  [FAIL] crashed ' + e.stack); process.exit(1); });
