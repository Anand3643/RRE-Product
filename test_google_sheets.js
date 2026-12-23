process.env.RRE_LEGACY_TOKENS = '1';
process.env.RRE_ENFORCE_AUTH = '1';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rre_gsheet_test_'));
process.env.RRE_DATA_DIR = tmp;
process.env.RRE_INVENTORY_SEED = '0';
process.env.RRE_BRIDGE_AUTO = '0';

const { privateKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
});

const requests = [];
const realFetch = global.fetch;
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u === 'https://oauth2.googleapis.com/token') {
    requests.push({ kind: 'token', url: u });
    return new Response(JSON.stringify({ access_token: 'mock-access-token', expires_in: 3600 }), { status: 200 });
  }
  if (u.startsWith('https://sheets.googleapis.com/v4/spreadsheets/')) {
    const body = opts.body ? JSON.parse(opts.body) : null;
    requests.push({ kind: 'sheets', method: opts.method || 'GET', url: u, body });
    if (u.includes('fields=properties.title')) {
      return new Response(JSON.stringify({
        properties: { title: 'Test Books Sheet' },
        sheets: [{ properties: { sheetId: 0, title: 'Summary' } }]
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }
  return realFetch(url, opts);
};

const { startServer } = require('./server');
const { initDb } = require('./core/db');
const { runMigrations } = require('./core/migrations');
const { createSessionToken } = require('./core/security');
const googleSheets = require('./core/googleSheets');

let passed = 0, failed = 0;
const assert = (cond, name, detail = '') => {
  if (cond) { console.log(`  ✅ [PASS] ${name}`); passed++; }
  else { console.error(`  ❌ [FAIL] ${name}${detail ? ' (' + detail + ')' : ''}`); failed++; }
};

async function main() {
  await initDb();
  await runMigrations();
  const { port, host, server } = await startServer(0, '127.0.0.1');
  const base = `http://${host}:${port}`;
  const adminToken = createSessionToken({ id: 1, username: 'admin', role: 'Owner' });

  const callApi = (method, p, body) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(base + p, {
      method,
      headers: {
        Authorization: 'Bearer ' + adminToken,
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {})
      }
    }, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(b || '{}') }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });

  assert(googleSheets.extractSheetId('https://docs.google.com/spreadsheets/d/13sTO7KzNj3COyxtoKCXAFMOFUAdt8KPGqXAfdPY3i9Q/edit#gid=0') === '13sTO7KzNj3COyxtoKCXAFMOFUAdt8KPGqXAfdPY3i9Q', 'Extracts Google Sheet ID from full URL');

  const st0 = await callApi('GET', '/api/backup/company/sheets/status');
  assert(st0.status === 200 && st0.json.data.configured === false, 'Initial status is unconfigured in clean temp dir');

  const saJson = JSON.stringify({
    type: 'service_account',
    project_id: 'rre-test',
    client_email: 'bot@rre-test.iam.gserviceaccount.com',
    private_key: privateKey
  });

  const cfg = await callApi('POST', '/api/backup/company/sheets/config', {
    sheetId: 'https://docs.google.com/spreadsheets/d/TEST_SHEET_123/edit',
    serviceAccountJson: saJson,
    autoSync: true
  });
  assert(cfg.status === 200 && cfg.json.data.configured === true && cfg.json.data.sheetId === 'TEST_SHEET_123', 'Saves Google Sheet config without returning private key');
  assert(!JSON.stringify(cfg.json).includes('BEGIN PRIVATE KEY'), 'API status/config response never leaks private key');

  const tst = await callApi('POST', '/api/backup/company/sheets/test', {});
  assert(tst.status === 200 && tst.json.data.title === 'Test Books Sheet', 'Tests Google Sheet connection via signed RS256 JWT');

  const syn = await callApi('POST', '/api/backup/company/sheets/sync', {});
  assert(syn.status === 200 && syn.json.data.ok === true && syn.json.data.title === 'Test Books Sheet', 'Syncs company tabs to Google Sheet');

  const batchAdd = requests.find((r) => r.kind === 'sheets' && r.url.endsWith(':batchUpdate') && r.body && r.body.requests);
  assert(batchAdd && batchAdd.body.requests.length === 8, 'Creates missing tabs (Users, Companies, Login_History, Ledgers, Stock_Items, Vouchers, Ledger_Entries, Quotations)');

  const batchVal = requests.find((r) => r.kind === 'sheets' && r.url.endsWith('/values:batchUpdate'));
  const usersTab = batchVal && batchVal.body.data.find((d) => d.range === 'Users!A1');
  const companiesTab = batchVal && batchVal.body.data.find((d) => d.range === 'Companies!A1');
  const loginsTab = batchVal && batchVal.body.data.find((d) => d.range === 'Login_History!A1');
  const entriesTab = batchVal && batchVal.body.data.find((d) => d.range === 'Ledger_Entries!A1');
  assert(usersTab && !JSON.stringify(usersTab).includes('SETUP_MARKER') && !JSON.stringify(usersTab).includes('argon2id'), 'Users tab never exports password hashes');
  assert(companiesTab && companiesTab.values[0][0] === 'Company No', 'Companies tab includes company details');
  assert(loginsTab && loginsTab.values[0][0] === 'ID' && entriesTab && entriesTab.values[0][0] === 'ID', 'Login_History and Ledger_Entries tabs are included');

  const del = await callApi('DELETE', '/api/backup/company/sheets/config');
  assert(del.status === 200 && del.json.data.configured === false, 'Disconnects Google Sheet cleanly');

  server.close();
  console.log(`\n=== ${passed} passed, ${failed} failed ===`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
