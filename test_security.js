/** API security: sign-in required when enforced, SQL injection text is stored as data, API answers are JSON. node test_security.js */
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_sec_test_')); process.env.RRE_DATA_DIR = path.join(tmp, 'd');
process.env.RRE_INVENTORY_SEED = '0'; process.env.RRE_BRIDGE_AUTO = '0'; process.env.RRE_DEMO_DATA = '0'; const ENFORCED = process.argv[2] === 'enforced'; process.env.RRE_ENFORCE_AUTH = ENFORCED ? '1' : '0'; // read once at load: a second run checks the enforced mode process.env.RRE_DEMO_TRIAL = '0';
const { startServer } = require('./server'); const { initDb } = require('./core/db'); const { runMigrations } = require('./core/migrations');
let ok = 0, bad = 0; const A = (c, n, d = '') => { if (c) { console.log('  ✅', n); ok++; } else { console.log('  ❌', n, d); bad++; } };
(async () => {
  await initDb(); await runMigrations();
  const srv = await startServer(14100 + Math.floor(Math.random() * 40), '127.0.0.1'); const base = `http://${srv.host}:${srv.port}`;
  const req = (m, p, b) => new Promise((rs, rj) => { const d = b ? JSON.stringify(b) : null; const r = http.request(base + p, { method: m, headers: d ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(d) } : {} }, (x) => { let s = ''; x.on('data', (c) => (s += c)); x.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) {} rs({ status: x.statusCode, headers: x.headers, json: j, text: s }); }); }); r.on('error', rj); if (d) r.write(d); r.end(); });
  if (ENFORCED) {
    for (const p of ['/api/masters/ledgers', '/api/vouchers', '/api/companies', '/api/reports/trial-balance']) { const r = await req('GET', p); A(r.status === 401, `sign-in required: GET ${p}`, r.status); }
    A((await req('POST', '/api/masters/ledgers', { name: 'Intruder', group_id: 1 })).status === 401, 'sign-in required to write');
  } else {
    const groups = (await req('GET', '/api/masters/groups')).json.data;
    for (const name of ["x'); DROP TABLE ledgers; --", '<img src=x onerror=alert(1)>']) {
      const r = await req('POST', '/api/masters/ledgers', { name, group_id: groups[0].id });
      const list = await req('GET', '/api/masters/ledgers');
      A(r.status < 300 && list.status === 200 && list.json.data.some((l) => l.name === name), `stored as plain text, table intact: ${name}`, `${r.status} ${r.text.slice(0, 120)}`);
      A(/application\/json/.test(list.headers['content-type']), 'ledger list is served as JSON, never as a page');
    }
    A((await req('GET', '/api/search?q=' + encodeURIComponent("' OR '1'='1"))).status < 500, 'search copes with quote characters');
    const child = require('child_process').spawnSync(process.execPath, [__filename, 'enforced'], { encoding: 'utf8', timeout: 120000 });
    process.stdout.write((child.stdout || '').split('\n').filter((l) => /✅|❌/.test(l)).join('\n') + '\n');
    A(child.status === 0, 'enforced sign-in checks', (child.stderr || '').slice(-200));
  }
  console.log(`\n${ok} passed, ${bad} failed`); process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
