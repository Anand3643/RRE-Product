/**
 * RRE Entries — Google Sheets Sync Engine (Zero external dependencies: Node crypto + fetch).
 * Keeps user details, ledgers, stock items, vouchers, and quotations mirrored to a Google Spreadsheet.
 * Credentials are stored only in private local config (data/.gsheet.json) or .env — never committed to Git.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('./db');
const paths = require('./paths');

const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets';
const TABS = ['Summary', 'Users', 'Companies', 'Login_History', 'Ledgers', 'Stock_Items', 'Vouchers', 'Ledger_Entries', 'Quotations'];

const bad = (m, s = 400) => Object.assign(new Error(m), { status: s });
const b64u = (buf) => Buffer.from(buf).toString('base64url');

let tokenCache = { key: '', token: '', exp: 0 };
let lastSyncState = { at: null, ok: null, error: null, counts: null, title: null };
let syncTimer = null;
let syncRunning = false;
let syncQueued = false;

function configFile() {
  const base = process.env.RRE_DATA_DIR ? path.resolve(process.env.RRE_DATA_DIR) : paths.ROOT;
  return path.join(base, '.gsheet.json');
}

function extractSheetId(input) {
  const s = String(input || '').trim();
  if (!s) return '';
  const m = /\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/.exec(s);
  return m ? m[1] : s.replace(/[^a-zA-Z0-9-_]/g, '');
}

function parseServiceAccount(raw) {
  if (!raw) return null;
  let obj = raw;
  if (typeof raw === 'string') {
    try { obj = JSON.parse(raw); } catch (e) { throw bad('Service Account JSON is not valid JSON.'); }
  }
  if (!obj || typeof obj !== 'object') throw bad('Service Account JSON must be an object.');
  const client_email = String(obj.client_email || '').trim();
  const private_key = String(obj.private_key || '').replace(/\\n/g, '\n').trim();
  if (!client_email || !private_key.includes('BEGIN PRIVATE KEY')) {
    throw bad('Service Account JSON must include client_email and a valid private_key.');
  }
  return { client_email, private_key, project_id: String(obj.project_id || '').trim() };
}

function readConfig() {
  const file = configFile();
  let fileCfg = null;
  try {
    if (fs.existsSync(file)) fileCfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) { fileCfg = null; }

  // Isolated test directories must not accidentally sync to the user's real .env sheet unless explicitly configured inside RRE_DATA_DIR.
  const allowEnv = !process.env.RRE_DATA_DIR || !!process.env.RRE_GSHEET_ALLOW_IN_TEST;
  const envId = allowEnv ? extractSheetId(process.env.RRE_GSHEET_ID) : '';
  let envSa = null;
  if (allowEnv) {
    if (process.env.RRE_GSHEET_SA_JSON) {
      try { envSa = parseServiceAccount(process.env.RRE_GSHEET_SA_JSON); } catch (e) { envSa = null; }
    } else if (process.env.RRE_GSHEET_CLIENT_EMAIL && process.env.RRE_GSHEET_PRIVATE_KEY) {
      try { envSa = parseServiceAccount({ client_email: process.env.RRE_GSHEET_CLIENT_EMAIL, private_key: process.env.RRE_GSHEET_PRIVATE_KEY, project_id: process.env.RRE_GSHEET_PROJECT_ID }); } catch (e) { envSa = null; }
    }
  }

  const sheetId = (fileCfg && extractSheetId(fileCfg.sheetId)) || envId || '';
  const sa = (fileCfg && fileCfg.client_email && fileCfg.private_key)
    ? { client_email: fileCfg.client_email, private_key: fileCfg.private_key, project_id: fileCfg.project_id || '' }
    : envSa;
  const autoSync = fileCfg && typeof fileCfg.autoSync === 'boolean'
    ? fileCfg.autoSync
    : (allowEnv && process.env.RRE_GSHEET_AUTO === '1');

  return { sheetId, sa, autoSync, source: fileCfg ? 'saved' : (envId || envSa ? 'env' : 'none') };
}

function saveConfig({ sheetId, serviceAccountJson, autoSync }) {
  const cur = readConfig();
  const nextId = sheetId !== undefined ? extractSheetId(sheetId) : cur.sheetId;
  if (!nextId) throw bad('Enter a Google Sheet ID or URL.');

  let nextSa = cur.sa;
  if (serviceAccountJson !== undefined && String(serviceAccountJson || '').trim()) {
    nextSa = parseServiceAccount(String(serviceAccountJson).trim());
  }
  if (!nextSa) throw bad('Paste your Google Service Account JSON key first.');

  const nextAuto = autoSync !== undefined ? !!autoSync : cur.autoSync;
  const file = configFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({
    sheetId: nextId,
    client_email: nextSa.client_email,
    private_key: nextSa.private_key,
    project_id: nextSa.project_id || '',
    autoSync: nextAuto,
    updatedAt: new Date().toISOString()
  }, null, 2), { encoding: 'utf8', mode: 0o600 });
  tokenCache = { key: '', token: '', exp: 0 };
  return status();
}

function clearConfig() {
  const file = configFile();
  if (fs.existsSync(file)) fs.unlinkSync(file);
  tokenCache = { key: '', token: '', exp: 0 };
  lastSyncState = { at: null, ok: null, error: null, counts: null, title: null };
  return status();
}

function status() {
  const cfg = readConfig();
  return {
    configured: !!(cfg.sheetId && cfg.sa),
    sheetId: cfg.sheetId || '',
    sheetUrl: cfg.sheetId ? `https://docs.google.com/spreadsheets/d/${cfg.sheetId}/edit` : '',
    clientEmail: cfg.sa ? cfg.sa.client_email : '',
    autoSync: !!cfg.autoSync,
    source: cfg.source,
    lastSync: lastSyncState
  };
}

async function getAccessToken(sa) {
  const cacheKey = `${sa.client_email}:${sa.private_key.slice(-40)}`;
  const now = Math.floor(Date.now() / 1000);
  if (tokenCache.key === cacheKey && tokenCache.token && tokenCache.exp > now + 60) {
    return tokenCache.token;
  }
  const header = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64u(JSON.stringify({
    iss: sa.client_email,
    scope: SHEETS_SCOPE,
    aud: TOKEN_URL,
    exp: now + 3600,
    iat: now
  }));
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${claim}`);
  signer.end();
  const sig = signer.sign(sa.private_key).toString('base64url');
  const jwt = `${header}.${claim}.${sig}`;

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt
    })
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) {
    throw bad(`Google OAuth failed: ${j.error_description || j.error || res.status}`, 502);
  }
  tokenCache = { key: cacheKey, token: j.access_token, exp: now + (Number(j.expires_in) || 3600) };
  return j.access_token;
}

async function sheetsFetch(url, token, opts = {}) {
  const res = await fetch(url, {
    method: opts.method || 'GET',
    headers: { Authorization: `Bearer ${token}`, ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (j.error && j.error.message) || `Google Sheets API error (${res.status})`;
    if (res.status === 403 || res.status === 404) {
      throw bad(`${msg} (Share the Google Sheet as Editor with your service account email.)`, res.status);
    }
    throw bad(msg, 502);
  }
  return j;
}

async function testConnection() {
  const cfg = readConfig();
  if (!cfg.sheetId || !cfg.sa) throw bad('Google Sheet ID and Service Account JSON are required.');
  const token = await getAccessToken(cfg.sa);
  const meta = await sheetsFetch(
    `${SHEETS_API}/${encodeURIComponent(cfg.sheetId)}?fields=properties.title,sheets.properties(sheetId,title)`,
    token
  );
  const title = (meta.properties && meta.properties.title) || 'Untitled';
  const tabs = (meta.sheets || []).map((s) => s.properties && s.properties.title).filter(Boolean);
  lastSyncState = { ...lastSyncState, title };
  return { ok: true, title, tabs, sheetId: cfg.sheetId, clientEmail: cfg.sa.client_email };
}

async function ensureTabs(sheetId, token) {
  const meta = await sheetsFetch(
    `${SHEETS_API}/${encodeURIComponent(sheetId)}?fields=properties.title,sheets.properties(sheetId,title)`,
    token
  );
  const existing = new Set((meta.sheets || []).map((s) => s.properties && s.properties.title).filter(Boolean));
  const missing = TABS.filter((t) => !existing.has(t));
  if (missing.length) {
    await sheetsFetch(`${SHEETS_API}/${encodeURIComponent(sheetId)}:batchUpdate`, token, {
      method: 'POST',
      body: { requests: missing.map((title) => ({ addSheet: { properties: { title } } })) }
    });
  }
  return (meta.properties && meta.properties.title) || 'Google Sheet';
}

const cell = (v) => (v === null || v === undefined ? '' : (typeof v === 'number' || typeof v === 'boolean' ? v : String(v)));

async function collectData() {
  const mainCompany = db.getActiveCompanyNumber();
  const [company, users, logins, ledgers, items, vouchers, entries, quotations] = await db.withCompany(mainCompany, () => Promise.all([
    db.get('SELECT company_number, name, financial_year_from, books_beginning_from, gstin, state, state_code, currency_symbol, formal_currency_name FROM company_info LIMIT 1').catch(() => null),
    db.all('SELECT id, username, full_name, role, email, phone, status, company_id, password, created_at, last_login FROM users ORDER BY id ASC').catch(() => []),
    db.all('SELECT id, user_id, username, role, ip_address, login_time FROM user_logins ORDER BY id DESC LIMIT 500').catch(() => []),
    db.all(`SELECT l.id, l.name, g.name AS group_name, g.nature, l.opening_balance, l.opening_balance_type, l.gstin, l.state, l.state_code, l.is_active
            FROM ledgers l LEFT JOIN account_groups g ON g.id = l.group_id ORDER BY l.id ASC`).catch(() => []),
    db.all(`SELECT s.id, s.name, sg.name AS stock_group, u.symbol AS uom, s.hsn_code, s.gst_rate, s.opening_qty, s.opening_rate, s.opening_val, s.standard_cost, s.standard_price, s.is_active
            FROM stock_items s LEFT JOIN stock_groups sg ON sg.id = s.stock_group_id LEFT JOIN units_of_measure u ON u.id = s.uom_id ORDER BY s.id ASC`).catch(() => []),
    db.all(`SELECT v.id, v.date, v.voucher_no, v.voucher_type, l.name AS party_name, v.total_amount, v.reference_no, v.narration, v.created_at
            FROM vouchers v LEFT JOIN ledgers l ON l.id = v.party_ledger_id ORDER BY v.date DESC, v.id DESC`).catch(() => []),
    db.all(`SELECT le.id, le.voucher_id, v.voucher_no, v.date, l.name AS ledger_name, le.entry_type, le.debit_amount, le.credit_amount, le.particulars
            FROM ledger_entries le LEFT JOIN vouchers v ON v.id = le.voucher_id LEFT JOIN ledgers l ON l.id = le.ledger_id ORDER BY le.voucher_id DESC, le.sort_order ASC, le.id ASC`).catch(() => []),
    db.all(`SELECT id, quote_no, date, expiry_date, customer_name, status, total, next_followup_date, converted_voucher_id
            FROM quotations ORDER BY id DESC`).catch(() => [])
  ]));

  const reg = paths.readRegistry();
  const regCompanies = (reg && Array.isArray(reg.companies) ? reg.companies : []);
  let platformReqs = [];
  if (fs.existsSync(path.join(paths.ROOT, 'platform.db'))) {
    try { platformReqs = await require('./platformRegistry').listRequests({}); } catch (e) { platformReqs = []; }
  }
  const reqByNo = new Map(platformReqs.map((r) => [String(r.company_number), r]));
  const companies = regCompanies.length
    ? regCompanies.map((c) => {
      const rq = reqByNo.get(String(c.number));
      return {
        number: c.number,
        name: c.name || (rq && rq.name) || '',
        status: (rq && rq.status) || 'ACTIVE',
        owner: (rq && rq.requested_by) || '',
        email: (rq && (rq.requested_email || rq.contact_email)) || '',
        phone: (rq && rq.contact_phone) || '',
        created_at: (rq && rq.created_at) || c.created_at || ''
      };
    })
    : [{ number: (company && company.company_number) || mainCompany, name: (company && company.name) || 'My Company', status: 'ACTIVE', owner: '', email: '', phone: '', created_at: '' }];

  const syncedAt = new Date().toISOString();
  const co = company || {};
  const counts = {
    users: users.length,
    companies: companies.length,
    logins: logins.length,
    ledgers: ledgers.length,
    stock_items: items.length,
    vouchers: vouchers.length,
    ledger_entries: entries.length,
    quotations: quotations.length
  };

  const summaryRows = [
    ['Field', 'Value'],
    ['Company Name', cell(co.name || 'My Company')],
    ['Company Number', cell(co.company_number || mainCompany)],
    ['Financial Year From', cell(co.financial_year_from)],
    ['Books Beginning From', cell(co.books_beginning_from)],
    ['GSTIN', cell(co.gstin)],
    ['State', cell(co.state)],
    ['Currency', cell(co.formal_currency_name || co.currency_symbol || 'INR')],
    ['Users Count', counts.users],
    ['Companies Count', counts.companies],
    ['Login Events Count', counts.logins],
    ['Ledgers Count', counts.ledgers],
    ['Stock Items Count', counts.stock_items],
    ['Vouchers Count', counts.vouchers],
    ['Ledger Entries Count', counts.ledger_entries],
    ['Quotations Count', counts.quotations],
    ['Last Synced (UTC)', syncedAt]
  ];

  const userRows = [
    ['ID', 'Username', 'Full Name', 'Role', 'Email', 'Phone', 'Status', 'Company ID', 'Password Status', 'Created At', 'Last Login'],
    ...users.map((u) => [u.id, cell(u.username), cell(u.full_name), cell(u.role), cell(u.email), cell(u.phone), cell(u.status), cell(u.company_id || mainCompany), u.password === db.SETUP_MARKER ? 'Pending Setup' : 'Set', cell(u.created_at), cell(u.last_login)])
  ];

  const companyRows = [
    ['Company No', 'Name', 'Approval / Status', 'Requested By', 'Email', 'Phone', 'Created At'],
    ...companies.map((c) => [cell(c.number), cell(c.name), cell(c.status), cell(c.owner), cell(c.email), cell(c.phone), cell(c.created_at)])
  ];

  const loginRows = [
    ['ID', 'User ID', 'Username', 'Role', 'IP Address', 'Login Time'],
    ...logins.map((l) => [l.id, l.user_id || '', cell(l.username), cell(l.role), cell(l.ip_address), cell(l.login_time)])
  ];

  const ledgerRows = [
    ['ID', 'Name', 'Group', 'Nature', 'Opening Balance', 'Dr/Cr', 'GSTIN', 'State', 'State Code', 'Active'],
    ...ledgers.map((l) => [l.id, cell(l.name), cell(l.group_name), cell(l.nature), Number(l.opening_balance || 0), cell(l.opening_balance_type), cell(l.gstin), cell(l.state), cell(l.state_code), l.is_active ? 'Yes' : 'No'])
  ];

  const itemRows = [
    ['ID', 'Name', 'Stock Group', 'Unit', 'HSN/SAC', 'GST %', 'Opening Qty', 'Opening Rate', 'Opening Value', 'Std Cost', 'Std Price', 'Active'],
    ...items.map((i) => [i.id, cell(i.name), cell(i.stock_group), cell(i.uom), cell(i.hsn_code), Number(i.gst_rate || 0), Number(i.opening_qty || 0), Number(i.opening_rate || 0), Number(i.opening_val || 0), Number(i.standard_cost || 0), Number(i.standard_price || 0), i.is_active ? 'Yes' : 'No'])
  ];

  const voucherRows = [
    ['ID', 'Date', 'Voucher No', 'Type', 'Party', 'Total Amount', 'Reference No', 'Narration', 'Created At'],
    ...vouchers.map((v) => [v.id, cell(v.date), cell(v.voucher_no), cell(v.voucher_type), cell(v.party_name), Number(v.total_amount || 0), cell(v.reference_no), cell(v.narration), cell(v.created_at)])
  ];

  const entryRows = [
    ['ID', 'Voucher ID', 'Voucher No', 'Date', 'Ledger', 'Dr/Cr', 'Debit', 'Credit', 'Particulars'],
    ...entries.map((e) => [e.id, e.voucher_id, cell(e.voucher_no), cell(e.date), cell(e.ledger_name), cell(e.entry_type), Number(e.debit_amount || 0), Number(e.credit_amount || 0), cell(e.particulars)])
  ];

  const quoteRows = [
    ['ID', 'Quote No', 'Date', 'Expiry Date', 'Customer', 'Status', 'Total', 'Next Follow-up', 'Converted Voucher ID'],
    ...quotations.map((q) => [q.id, cell(q.quote_no), cell(q.date), cell(q.expiry_date), cell(q.customer_name), cell(q.status), Number(q.total || 0), cell(q.next_followup_date), q.converted_voucher_id || ''])
  ];

  return {
    counts,
    syncedAt,
    tabs: {
      Summary: summaryRows,
      Users: userRows,
      Companies: companyRows,
      Login_History: loginRows,
      Ledgers: ledgerRows,
      Stock_Items: itemRows,
      Vouchers: voucherRows,
      Ledger_Entries: entryRows,
      Quotations: quoteRows
    }
  };
}

async function syncNow() {
  const cfg = readConfig();
  if (!cfg.sheetId || !cfg.sa) throw bad('Google Sheet sync is not configured yet.');
  if (syncRunning) {
    syncQueued = true;
    return { queued: true, ...lastSyncState };
  }
  syncRunning = true;
  try {
    const token = await getAccessToken(cfg.sa);
    const title = await ensureTabs(cfg.sheetId, token);
    const snapshot = await collectData();

    await sheetsFetch(`${SHEETS_API}/${encodeURIComponent(cfg.sheetId)}/values:batchClear`, token, {
      method: 'POST',
      body: { ranges: TABS.map((t) => `${t}!A:Z`) }
    });

    await sheetsFetch(`${SHEETS_API}/${encodeURIComponent(cfg.sheetId)}/values:batchUpdate`, token, {
      method: 'POST',
      body: {
        valueInputOption: 'RAW',
        data: TABS.map((t) => ({ range: `${t}!A1`, majorDimension: 'ROWS', values: snapshot.tabs[t] }))
      }
    });

    lastSyncState = { at: snapshot.syncedAt, ok: true, error: null, counts: snapshot.counts, title };
    return { ok: true, title, sheetId: cfg.sheetId, syncedAt: snapshot.syncedAt, counts: snapshot.counts };
  } catch (err) {
    lastSyncState = { ...lastSyncState, at: new Date().toISOString(), ok: false, error: err.message };
    throw err;
  } finally {
    syncRunning = false;
    if (syncQueued) {
      syncQueued = false;
      scheduleSync();
    }
  }
}

function scheduleSync() {
  const cfg = readConfig();
  if (!cfg.autoSync || !cfg.sheetId || !cfg.sa) return;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    syncTimer = null;
    syncNow().catch((e) => console.warn('[Google Sheets Auto-Sync]', e.message));
  }, 2500);
}

module.exports = {
  extractSheetId,
  status,
  saveConfig,
  clearConfig,
  testConnection,
  syncNow,
  scheduleSync
};
