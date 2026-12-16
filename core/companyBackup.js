/**
 * RRE Tally — company-wise backup, restore and disaster recovery (books kept in SQLite on this computer).
 *
 * One backup file holds ONE company and nothing else: its company.db (ledgers, groups, vouchers, bills, GST, stock, quotations,
 * settings, attachments), its inventory database and inventory uploads, and a manifest with a SHA-256 of every file. It is an ordinary
 * ZIP. With a password, the contents are one AES-256-GCM block inside the ZIP; the password itself is never written anywhere.
 *
 * Rules this module keeps:
 *  - a snapshot is taken with VACUUM INTO on a connection of its own: consistent even while a voucher is being posted
 *  - a backup file only gets its final name after it has been read back and verified
 *  - a restore verifies everything and takes a safety backup BEFORE it touches the books, then swaps files by renaming, with a
 *    journal on disk so an interruption (power cut) is undone at the next start
 *  - a company database is never deleted because it is damaged: it is renamed and kept
 *
 * core/db.js is required lazily: the desktop program uses the recovery functions before any database may be opened.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const paths = require('./paths');
const zip = require('./zip');

const FORMAT = 'rre-company-backup';
const FORMAT_VERSION = 1;
const single = () => !!process.env.RRE_DATA_DIR;
const root = () => (single() ? path.resolve(process.env.RRE_DATA_DIR) : paths.ROOT);
const isPostgres = () => process.env.RRE_DB === 'postgres';
const bad = (m, s = 400, code) => Object.assign(new Error(m), { status: s }, code ? { code } : {});
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TYPES = {
  manual: 'Manual', automatic: 'Automatic', 'on-close': 'Automatic (on close)', 'pre-update': 'Pre-update', 'pre-migration': 'Pre-update (database change)',
  'pre-restore': 'Safety (before a restore)', 'pre-repair': 'Safety (before a reset or repair)', older: 'Older snapshot'
};
const ROTATED = new Set(['automatic', 'on-close']);           // thinned by the daily / weekly / monthly rule
const CAPPED = new Set(['pre-update', 'pre-migration', 'pre-restore', 'pre-repair']); // the newest ones of each kind are kept
const KEEP_CAPPED = 10;

// ---------------------------------------------------------------------------------------------------- where things are
function companyDir(number) {
  if (!single()) return paths.companyDir(number);
  return String(number) === paths.DEFAULT_COMPANY ? root() : path.join(root(), '_companies', String(number));
}
const dbFileOf = (number) => path.join(companyDir(number), 'company.db');

/** The companies of this installation: the registry, plus any numbered folder with books in it that the registry has lost track of. */
function companyList() {
  if (single()) return [{ number: paths.DEFAULT_COMPANY, name: null }];
  const out = new Map();
  const reg = paths.readRegistry();
  for (const c of (reg && reg.companies) || []) out.set(String(c.number), { number: String(c.number), name: c.name || null, registered: true });
  try {
    for (const d of fs.readdirSync(root(), { withFileTypes: true })) {
      if (d.isDirectory() && /^\d{6}$/.test(d.name) && !out.has(d.name) && fileHasContent(dbFileOf(d.name))) out.set(d.name, { number: d.name, name: null, registered: false });
    }
  } catch (e) { /* no books folder yet */ }
  return [...out.values()];
}
function fileHasContent(f) { try { return fs.statSync(f).size > 0; } catch (e) { return false; } }

function defaultLocalDir() {
  if (process.env.RRE_BACKUP_DIR) return path.resolve(process.env.RRE_BACKUP_DIR);
  if (single() || process.env.RRE_DATA_ROOT || !paths.isPackaged) return path.join(root(), '_backups');
  // the user's folder on the local disk. (Not "Documents": Windows often redirects that into OneDrive.)
  return path.join(os.homedir(), 'RRE Tally Backups');
}

const settingsFile = () => path.join(root(), 'backup-settings.json');
const catalogFile = () => path.join(root(), 'backup-catalog.json');
function readJson(f, dflt) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return dflt; } }
function writeJson(f, v) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v, null, 2), 'utf8');
  fs.renameSync(tmp, f);
}

const DEFAULTS = {
  localDir: '', externalDir: '',
  auto: { onClose: true, every30: true, hourly: false, daily: false, beforeUpdate: true, beforeMigration: true, beforeRepair: true },
  retention: { daily: 7, weekly: 4, monthly: 3 }
};
function getSettings() {
  const s = readJson(settingsFile(), {}) || {};
  return {
    localDir: typeof s.localDir === 'string' && s.localDir ? s.localDir : defaultLocalDir(),
    externalDir: typeof s.externalDir === 'string' ? s.externalDir : '',
    defaultLocalDir: defaultLocalDir(),
    auto: { ...DEFAULTS.auto, ...(s.auto || {}) },
    retention: { ...DEFAULTS.retention, ...(s.retention || {}) }
  };
}
function saveSettings(patch) {
  const cur = getSettings();
  const next = { localDir: cur.localDir === defaultLocalDir() ? '' : cur.localDir, externalDir: cur.externalDir, auto: cur.auto, retention: cur.retention };
  for (const k of ['localDir', 'externalDir']) {
    if (patch[k] === undefined) continue;
    const v = String(patch[k] || '').trim();
    if (v && !path.isAbsolute(v)) throw bad('Choose a full folder path, for example E:\\RRE Backups');
    if (v && path.resolve(v).toLowerCase().startsWith(path.resolve(companyDir('100000')).toLowerCase() + path.sep) && !single()) throw bad('Choose a folder outside the company data folder.');
    if (v && k === 'localDir') { try { fs.mkdirSync(v, { recursive: true }); } catch (e) { throw bad(`That folder cannot be used: ${e.message}`); } }
    next[k] = v ? path.resolve(v) : '';
  }
  for (const k of Object.keys(DEFAULTS.auto)) if (patch.auto && patch.auto[k] !== undefined) next.auto[k] = !!patch.auto[k];
  for (const k of Object.keys(DEFAULTS.retention)) {
    if (!patch.retention || patch.retention[k] === undefined) continue;
    const n = Number(patch.retention[k]);
    if (!Number.isInteger(n) || n < 1 || n > 999) throw bad('Retention must be a whole number from 1 to 999.');
    next.retention[k] = n;
  }
  writeJson(settingsFile(), next);
  return getSettings();
}

const catalog = () => ({ files: {}, extra: [], state: {}, ...(readJson(catalogFile(), {}) || {}) });
function updateCatalog(fn) { const c = catalog(); const out = fn(c); writeJson(catalogFile(), c); return out; }
const key = (f) => path.resolve(f).toLowerCase();
function remember(file, status, error = null, external = false) {
  updateCatalog((c) => {
    const st = fs.statSync(file);
    c.files[key(file)] = { status, error, size: st.size, mtime: Math.round(st.mtimeMs), checked_at: new Date().toISOString() };
    if (external && !c.extra.some((p) => key(p) === key(file))) c.extra.push(path.resolve(file));
  });
}

// ---------------------------------------------------------------------------------------------------- SQLite, on connections of our own
function withSqlite(file, readonly, fn) {
  const sqlite3 = require('sqlite3');
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(file, readonly ? sqlite3.OPEN_READONLY : sqlite3.OPEN_READWRITE, async (err) => {
      if (err) return reject(err);
      db.configure('busyTimeout', 15000);
      const q = {
        run: (sql, p = []) => new Promise((res, rej) => db.run(sql, p, (e) => (e ? rej(e) : res()))),
        get: (sql, p = []) => new Promise((res, rej) => db.get(sql, p, (e, r) => (e ? rej(e) : res(r)))),
        all: (sql, p = []) => new Promise((res, rej) => db.all(sql, p, (e, r) => (e ? rej(e) : res(r))))
      };
      let out, failure = null;
      try { out = await fn(q); } catch (e) { failure = e; }
      db.close(() => (failure ? reject(failure) : resolve(out)));
    });
  });
}
const snapshotTo = (src, dest) => withSqlite(src, false, (q) => q.run('VACUUM INTO ?', [dest]));

/** Opens a database file read-only and says what is in it. Throws if it is not a sound SQLite database. */
async function examine(file) {
  try {
    return await withSqlite(file, true, async (q) => {
      const check = (await q.all('PRAGMA integrity_check')).map((r) => r.integrity_check);
      if (check.length !== 1 || check[0] !== 'ok') throw new Error(check.slice(0, 3).join('; '));
      const tables = {};
      for (const t of await q.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")) {
        try { tables[t.name] = (await q.get(`SELECT COUNT(*) AS n FROM "${t.name.replace(/"/g, '""')}"`)).n; } catch (e) { if (!/no such module/.test(e.message)) throw e; }
      }
      const info = tables.company_info ? await q.get('SELECT * FROM company_info ORDER BY id LIMIT 1') : null;
      const uid = tables.app_settings ? await q.get("SELECT value FROM app_settings WHERE key = 'company_uid'") : null;
      const migrations = tables.schema_migrations ? (await q.all('SELECT id FROM schema_migrations ORDER BY id')).map((r) => r.id) : [];
      return { tables, name: info ? info.name : null, uid: uid ? uid.value : null, migrations };
    });
  } catch (e) {
    throw bad(`The database is damaged or is not an RRE Tally database (${e.message}).`, 422, 'DB_DAMAGED');
  }
}

/** The permanent identity of a company, kept inside its own database (made the first time it is needed). */
function ensureUid(file) {
  return withSqlite(file, false, async (q) => {
    await q.run('CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT)');
    await q.run("INSERT OR IGNORE INTO app_settings (key, value) VALUES ('company_uid', ?)", [crypto.randomUUID()]);
    return (await q.get("SELECT value FROM app_settings WHERE key = 'company_uid'")).value;
  });
}

// ---------------------------------------------------------------------------------------------------- names
const pad = (n) => String(n).padStart(2, '0');
function stamp(d, seconds) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${seconds ? pad(d.getSeconds()) : ''}`; }
function safePart(name) {
  return String(name || 'Company').normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ').trim().replace(/[\s.]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'Company';
}
const suggestedName = (name, d = new Date()) => `RRE_Backup_${safePart(name)}_${stamp(d, false)}.zip`;
function freeName(file) {
  if (!fs.existsSync(file)) return file;
  const ext = path.extname(file), base = file.slice(0, -ext.length);
  for (let i = 2; ; i++) if (!fs.existsSync(`${base}_${i}${ext}`)) return `${base}_${i}${ext}`;
}
/** The folder of one company inside a backup destination. The id in brackets keeps two companies with the same name apart. */
function companyFolder(base, name, uid) {
  const tag = `[${uid.slice(0, 8)}]`;
  try { const hit = fs.readdirSync(base).find((d) => d.endsWith(tag)); if (hit) return path.join(base, hit); } catch (e) { /* not there yet */ }
  return path.join(base, `${safePart(name).replace(/_/g, ' ')} ${tag}`);
}

function appVersion() {
  const info = readJson(path.join(__dirname, '..', 'build-info.json'), {});
  const pkg = readJson(path.join(__dirname, '..', 'package.json'), {});
  return { version: pkg.version || info.version || 'unknown', build: info.commit || null, buildDate: info.buildDate || null };
}

// ---------------------------------------------------------------------------------------------------- encryption
const KDF = { N: 32768, r: 8, p: 1 };
const keyFrom = (password, salt, k) => crypto.scryptSync(String(password).normalize('NFC'), salt, 32, { N: k.N, r: k.r, p: k.p, maxmem: 128 * 1024 * 1024 });
function encrypt(plain, password) {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', keyFrom(password, salt, KDF), iv);
  const data = Buffer.concat([c.update(plain), c.final()]);
  return { data, params: { cipher: 'aes-256-gcm', kdf: 'scrypt', ...KDF, salt: salt.toString('hex'), iv: iv.toString('hex'), tag: c.getAuthTag().toString('hex') } };
}
function decrypt(data, p, password) {
  if (!password) throw bad('This backup is protected with a password. Enter the password.', 422, 'PASSWORD_REQUIRED');
  if (p.cipher !== 'aes-256-gcm' || p.kdf !== 'scrypt' || !(p.N <= 1048576) || !(p.r <= 16) || !(p.p <= 4)) throw bad('This backup is encrypted in a way this version does not read.', 422);
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', keyFrom(password, Buffer.from(p.salt, 'hex'), p), Buffer.from(p.iv, 'hex'), { authTagLength: 16 });
    d.setAuthTag(Buffer.from(p.tag, 'hex'));
    return Buffer.concat([d.update(data), d.final()]);
  } catch (e) { throw bad('The password is wrong, or the backup file has been altered.', 422, 'PASSWORD_WRONG'); }
}

// ---------------------------------------------------------------------------------------------------- creating a backup
function walk(dir, prefix, out) {
  let items = [];
  try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { if (e.code === 'ENOENT') return out; throw e; }
  for (const d of items) {
    if (/\.(tmp|temp|partial|log)$/i.test(d.name) || /^(~\$|Thumbs\.db$|desktop\.ini$)/i.test(d.name)) continue;
    const full = path.join(dir, d.name);
    if (d.isDirectory()) walk(full, `${prefix}${d.name}/`, out);
    else if (d.isFile()) out.push({ name: prefix + d.name, data: fs.readFileSync(full) });
  }
  return out;
}

function freeSpace(dir) {
  try { const s = fs.statfsSync(dir); return Number(s.bavail) * Number(s.bsize); } catch (e) { return null; }
}

async function snapshotCompany(number) {
  const dir = companyDir(number), src = dbFileOf(number);
  if (!fileHasContent(src)) throw bad(`Company ${number} has no database to back up (${src}).`, 409);
  const uid = await ensureUid(src);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rre-backup-'));
  try {
    const entries = [];
    const main = path.join(work, 'company.db');
    await snapshotTo(src, main);
    const info = await examine(main);
    entries.push({ name: 'company.db', data: fs.readFileSync(main) });
    const inv = path.join(dir, 'inventory', 'stockpilot.db');
    if (fileHasContent(inv)) {
      const invSnap = path.join(work, 'stockpilot.db');
      await snapshotTo(inv, invSnap);
      entries.push({ name: 'inventory/stockpilot.db', data: fs.readFileSync(invSnap) });
    }
    walk(path.join(dir, 'inventory', 'uploads'), 'inventory/uploads/', entries);
    return { entries, info, uid };
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}

function pack({ entries, info, uid }, { number, type, password, now }) {
  const manifest = {
    format: FORMAT, format_version: FORMAT_VERSION, created_at: now.toISOString(), type,
    company: { id: String(number), uid, name: info.name || `Company ${number}` },
    app: appVersion(), schema: { migrations: info.migrations },
    counts: info.tables,
    files: entries.map((e) => ({ path: e.name, size: e.data.length, sha256: sha256(e.data) }))
  };
  manifest.checksum = sha256(JSON.stringify(manifest.files));
  const inner = [{ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2)) }, ...entries];
  if (!password) return { bytes: zip.build(inner, now), manifest };
  const enc = encrypt(zip.build(inner, now), password);
  // Outside the encryption only what is needed to show "which company, which day" and to ask for the password.
  const outer = { format: FORMAT, format_version: FORMAT_VERSION, created_at: manifest.created_at, type, company: manifest.company, app: manifest.app,
    encrypted: enc.params, payload: { size: enc.data.length, sha256: sha256(enc.data) } };
  return { bytes: zip.build([{ name: 'manifest.json', data: Buffer.from(JSON.stringify(outer, null, 2)) }, { name: 'payload.bin', data: enc.data }], now), manifest };
}

const running = new Map(); // company -> promise: one backup of a company at a time

/**
 * Makes a verified backup of one company.
 *   dest: full path of the .zip to write (the person chose it). Without it the file goes into the company's folder in the backup location.
 */
function createBackup(opts) {
  const k = String(opts.company);
  const next = (running.get(k) || Promise.resolve()).catch(() => {}).then(() => doCreate(opts));
  running.set(k, next);
  next.catch(() => {}).finally(() => { if (running.get(k) === next) running.delete(k); });
  return next;
}

async function doCreate({ company, type = 'manual', dest = null, password = null, now = new Date() }) {
  if (isPostgres()) throw bad('This installation keeps its books in a cloud database. Use the cloud backups in the Data menu.', 409);
  if (!TYPES[type] || type === 'older') throw bad('Unknown backup type.');
  const number = String(company);
  if (!companyList().some((c) => c.number === number)) throw bad('Company not found.', 404);
  if (password != null && password !== '' && String(password).length < 6) throw bad('The backup password must be at least 6 characters.');
  const before = fingerprint(number);
  const snap = await snapshotCompany(number);
  const { bytes, manifest } = pack(snap, { number, type, password: password || null, now });

  let file;
  if (dest) {
    if (!path.isAbsolute(dest)) throw bad('Choose a full path for the backup file.');
    file = path.resolve(/\.zip$/i.test(dest) ? dest : `${dest}.zip`);
    if (fs.existsSync(file)) file = freeName(file); // an existing file is never silently replaced
  } else {
    const folder = companyFolder(getSettings().localDir, manifest.company.name, snap.uid);
    const base = type === 'manual' ? suggestedName(manifest.company.name, now) : `RRE_${type.replace(/(^|-)(\w)/g, (m, a, b) => (a ? '-' : '') + b.toUpperCase())}_${safePart(manifest.company.name)}_${stamp(now, true)}.zip`;
    file = freeName(path.join(folder, base));
  }
  writeVerified(file, bytes, password);
  remember(file, 'verified', null, !!dest);
  updateCatalog((c) => { c.state[number] = { ...(c.state[number] || {}), uid: snap.uid, last_backup_at: now.toISOString(), ...(type === 'manual' ? {} : { last_auto_at: now.toISOString(), fingerprint: before }) }; });

  const warnings = [];
  if (!dest && (ROTATED.has(type) || CAPPED.has(type))) {
    prune(path.dirname(file));
    const ext = getSettings().externalDir;
    if (ext) {
      try {
        if (!fs.existsSync(ext)) throw new Error('the drive or folder is not available');
        const free = freeSpace(ext);
        if (free != null && free < bytes.length + 20 * 1024 * 1024) throw new Error('there is not enough free space');
        const copy = freeName(path.join(companyFolder(ext, manifest.company.name, snap.uid), path.basename(file)));
        writeVerified(copy, bytes, password);
        remember(copy, 'verified');
        prune(path.dirname(copy));
      } catch (e) { warnings.push(`The copy to ${ext} could not be made: ${e.message}. The backup on this computer was made.`); }
    }
    updateCatalog((c) => { c.externalWarning = warnings[0] ? { message: warnings[0], at: now.toISOString() } : null; });
  }
  const st = fs.statSync(file);
  return { file, filename: path.basename(file), size: st.size, created_at: manifest.created_at, company: manifest.company, type, encrypted: !!password, status: 'verified', warnings };
}

function writeVerified(file, bytes, password) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const free = freeSpace(dir);
  if (free != null && free < bytes.length + 5 * 1024 * 1024) throw bad(`There is not enough free space in ${dir} for this backup.`, 507);
  const tmp = `${file}.partial`;
  try {
    const fd = fs.openSync(tmp, 'w');
    try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    readBackupBuffer(fs.readFileSync(tmp), password); // read back and checked before it is called a backup
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (x) { /* nothing was written */ }
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------------- reading and verifying a backup
/** The contents of a backup file, fully checked: ZIP CRCs, password, manifest, size and SHA-256 of every file. */
function readBackupBuffer(buf, password) {
  let files;
  try { files = zip.read(buf); } catch (e) { throw bad(e.message, 422, 'BACKUP_DAMAGED'); }
  const parse = (m) => {
    let j; try { j = JSON.parse(m.get('manifest.json').toString('utf8')); } catch (e) { throw bad('This ZIP file is not an RRE Tally company backup (it has no readable manifest).', 422, 'BACKUP_DAMAGED'); }
    if (!j || j.format !== FORMAT) throw bad('This ZIP file is not an RRE Tally company backup.', 422, 'BACKUP_DAMAGED');
    if (!(j.format_version <= FORMAT_VERSION)) throw bad('This backup was made by a newer version of RRE Tally. Update RRE Tally on this computer, then restore it.', 422, 'BACKUP_NEWER');
    return j;
  };
  let manifest = parse(files), encrypted = false;
  if (manifest.encrypted) {
    encrypted = true;
    const payload = files.get('payload.bin');
    if (!payload || payload.length !== manifest.payload.size || sha256(payload) !== manifest.payload.sha256) throw bad('The backup file is incomplete or damaged.', 422, 'BACKUP_DAMAGED');
    const inner = decrypt(payload, manifest.encrypted, password);
    try { files = zip.read(inner); } catch (e) { throw bad(e.message, 422, 'BACKUP_DAMAGED'); }
    manifest = parse(files);
  }
  if (!Array.isArray(manifest.files) || sha256(JSON.stringify(manifest.files)) !== manifest.checksum) throw bad('The backup manifest does not match its checksum.', 422, 'BACKUP_DAMAGED');
  const listed = new Set(manifest.files.map((f) => f.path));
  for (const f of manifest.files) {
    const d = files.get(f.path);
    if (!d) throw bad(`The backup is incomplete: ${f.path} is missing.`, 422, 'BACKUP_DAMAGED');
    if (d.length !== f.size || sha256(d) !== f.sha256) throw bad(`The backup is damaged: ${f.path} does not match its checksum.`, 422, 'BACKUP_DAMAGED');
  }
  for (const n of files.keys()) {
    if (n !== 'manifest.json' && !listed.has(n)) throw bad(`The backup contains a file that is not in its manifest (${n}).`, 422, 'BACKUP_DAMAGED');
    if (n !== 'manifest.json' && n !== 'company.db' && !n.startsWith('inventory/')) throw bad(`The backup contains a file that does not belong in a company backup (${n}).`, 422, 'BACKUP_DAMAGED');
  }
  if (!listed.has('company.db')) throw bad('The backup is incomplete: it has no company database.', 422, 'BACKUP_DAMAGED');
  return { manifest, files, encrypted };
}

const isOlderSnapshot = (file) => /\.sqlite\.bak$/i.test(file);

/** Reads a backup file of either kind (a company backup ZIP, or a .sqlite.bak snapshot made by earlier versions). */
function loadFile(file, password) {
  if (!file || !path.isAbsolute(file) || !/\.(zip|sqlite\.bak)$/i.test(file)) throw bad('Choose a backup file (.zip).');
  let buf;
  try { buf = fs.readFileSync(file); } catch (e) { throw bad(e.code === 'ENOENT' ? 'That backup file does not exist any more.' : `The backup file cannot be read: ${e.message}`, 404); }
  if (!isOlderSnapshot(file)) return readBackupBuffer(buf, password);
  return { manifest: null, files: new Map([['company.db', buf]]), encrypted: false };
}

/** Writes the files of a backup into an empty folder and checks the databases in it. Returns what company.db holds. */
async function stageInto(dir, loaded) {
  for (const [name, data] of loaded.files) {
    if (name === 'manifest.json') continue;
    const to = path.join(dir, ...name.split('/'));
    if (!path.resolve(to).startsWith(path.resolve(dir) + path.sep)) throw bad('The backup contains an unsafe file name.', 422);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, data);
  }
  const info = await examine(path.join(dir, 'company.db'));
  if (['company_info', 'ledgers', 'vouchers'].some((t) => info.tables[t] === undefined)) throw bad('The database in this backup is not an RRE Tally company.', 422, 'BACKUP_DAMAGED');
  if (loaded.manifest) {
    for (const [t, n] of Object.entries(loaded.manifest.counts || {})) {
      if (info.tables[t] !== n) throw bad(`The backup is incomplete: ${t} should have ${n} records and has ${info.tables[t] ?? 0}.`, 422, 'BACKUP_DAMAGED');
    }
  }
  if (loaded.files.has('inventory/stockpilot.db')) await examine(path.join(dir, 'inventory', 'stockpilot.db'));
  return info;
}

/** Full check of a backup file without touching any company. Records the outcome for the list on the Backup & Restore screen. */
async function verifyFile(file, password) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rre-verify-'));
  try {
    const loaded = loadFile(file, password);
    const info = await stageInto(work, loaded);
    remember(file, 'verified');
    return { loaded, info };
  } catch (e) {
    if (e.code !== 'PASSWORD_REQUIRED' && e.code !== 'PASSWORD_WRONG' && fs.existsSync(file)) remember(file, 'failed', e.message);
    throw e;
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}

// ---------------------------------------------------------------------------------------------------- the list of backups
const idOf = (file) => sha256(key(file)).slice(0, 24);

function describe(file, cat, companies) {
  let st; try { st = fs.statSync(file); } catch (e) { return null; }
  const known = cat.files[key(file)];
  const fresh = known && known.size === st.size && known.mtime === Math.round(st.mtimeMs);
  const row = { id: idOf(file), file, filename: path.basename(file), folder: path.dirname(file), size: st.size,
    created_at: st.mtime.toISOString(), type: 'older', type_label: TYPES.older, company: null, company_uid: null, company_number: null, encrypted: false,
    status: fresh ? known.status : 'pending', error: fresh ? known.error : null };
  if (isOlderSnapshot(file)) {
    const owner = companies.find((c) => key(path.join(companyDir(c.number), 'backups')) === key(path.dirname(file)));
    if (owner) { row.company_number = owner.number; row.company = owner.name; }
    if (/^pre-update/.test(row.filename)) { row.type = 'pre-update'; row.type_label = TYPES['pre-update']; }
    return row;
  }
  try {
    const raw = zip.readEntry(file, 'manifest.json');
    const m = raw && JSON.parse(raw.toString('utf8'));
    if (!m || m.format !== FORMAT) return null; // some other ZIP that happens to be in the folder
    Object.assign(row, { created_at: m.created_at, type: m.type, type_label: TYPES[m.type] || m.type, company: m.company && m.company.name,
      company_uid: m.company && m.company.uid, company_number: m.company && m.company.id, encrypted: !!m.encrypted });
  } catch (e) {
    if (!/^RRE_/.test(row.filename)) return null;
    Object.assign(row, { type_label: 'Unreadable', type: 'unknown', status: 'failed', error: e.message });
  }
  return row;
}

function listBackups() {
  const cat = catalog(), s = getSettings(), companies = companyList(), seen = new Map();
  const add = (f) => { if (!seen.has(key(f))) seen.set(key(f), path.resolve(f)); };
  for (const base of [s.localDir, s.externalDir].filter(Boolean)) {
    let dirs = [];
    try { dirs = fs.readdirSync(base, { withFileTypes: true }); } catch (e) { continue; }
    for (const d of dirs) {
      if (!d.isDirectory() || !/\[[0-9a-f-]{8}\]$/i.test(d.name)) continue;
      try { for (const f of fs.readdirSync(path.join(base, d.name))) if (/\.zip$/i.test(f)) add(path.join(base, d.name, f)); } catch (e) { /* unplugged meanwhile */ }
    }
  }
  for (const f of cat.extra) if (fs.existsSync(f)) add(f);
  for (const c of companies) {
    const d = path.join(companyDir(c.number), 'backups');
    try { for (const f of fs.readdirSync(d)) if (/\.sqlite\.bak$/i.test(f)) add(path.join(d, f)); } catch (e) { /* none */ }
  }
  return [...seen.values()].map((f) => describe(f, cat, companies)).filter(Boolean).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
}

function findBackup(id) {
  const row = listBackups().find((b) => b.id === id);
  if (!row) throw bad('That backup is not in the list any more.', 404);
  return row;
}

function deleteBackup(id) {
  const row = findBackup(id);
  fs.unlinkSync(row.file);
  updateCatalog((c) => { delete c.files[key(row.file)]; c.extra = c.extra.filter((p) => key(p) !== key(row.file)); });
  return row;
}

// ---------------------------------------------------------------------------------------------------- retention
function weekOf(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  return `${t.getUTCFullYear()}-W${Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7)}`;
}
/** Which of these automatic backups (newest first) the retention rule keeps: the newest of each of the last N days, weeks and months. */
function selectKept(rows, retention) {
  const keep = new Set();
  if (rows.length) keep.add(rows[0]);
  const buckets = [
    [retention.daily, (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`],
    [retention.weekly, weekOf],
    [retention.monthly, (d) => `${d.getFullYear()}-${d.getMonth()}`]
  ];
  for (const [n, of] of buckets) {
    const seen = new Set();
    for (const r of rows) {
      const b = of(new Date(r.created_at));
      if (seen.has(b)) continue;
      if (seen.size >= n) break;
      seen.add(b); keep.add(r);
    }
  }
  return keep;
}

/** Thins the automatic backups in one company folder. Manual backups and files that are not ours are never touched. */
function prune(folder) {
  const cat = catalog();
  let rows = [];
  try { rows = fs.readdirSync(folder).filter((f) => /\.zip$/i.test(f)).map((f) => describe(path.join(folder, f), cat, [])).filter(Boolean); } catch (e) { return []; }
  rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const good = rows.filter((r) => r.status === 'verified'); // only a verified backup can make another one unnecessary
  const rotated = good.filter((r) => ROTATED.has(r.type));
  const keep = selectKept(rotated, getSettings().retention);
  const drop = rotated.filter((r) => !keep.has(r));
  for (const t of CAPPED) drop.push(...good.filter((r) => r.type === t).slice(KEEP_CAPPED));
  if (drop.length >= good.length) return []; // never the only valid backup
  for (const r of drop) {
    try { fs.unlinkSync(r.file); } catch (e) { continue; }
    updateCatalog((c) => { delete c.files[key(r.file)]; });
  }
  return drop.map((r) => r.filename);
}

// ---------------------------------------------------------------------------------------------------- restoring
const JOURNAL = 'restore-journal.json';
const PARTS = ['company.db', 'company.db-wal', 'company.db-shm', 'company.db-journal', 'inventory/stockpilot.db', 'inventory/stockpilot.db-wal', 'inventory/stockpilot.db-shm', 'inventory/stockpilot.db-journal', 'inventory/uploads'];

async function renameRetry(from, to) {
  for (let i = 0; ; i++) {
    try { return fs.renameSync(from, to); } catch (e) {
      if (!['EBUSY', 'EPERM', 'EACCES'].includes(e.code) || i >= 25) throw e; // Windows keeps a just-closed file locked for a moment
      await sleep(120);
    }
  }
}

/** Puts a company folder back as it was before an unfinished restore. Safe to call at any time. */
async function undoRestore(dir) {
  const jf = path.join(dir, JOURNAL);
  const j = readJson(jf, null);
  if (!j) return false;
  const held = path.join(dir, j.held), staging = path.join(dir, j.staging);
  if (j.phase === 'swapping') {
    for (const p of PARTS) {
      const live = path.join(dir, p), old = path.join(held, p);
      if ((j.installed || []).includes(p) && fs.existsSync(live)) fs.rmSync(live, { recursive: true, force: true });
      if (fs.existsSync(old)) {
        if (fs.existsSync(live)) fs.rmSync(live, { recursive: true, force: true });
        fs.mkdirSync(path.dirname(live), { recursive: true });
        await renameRetry(old, live);
      }
    }
  }
  fs.rmSync(staging, { recursive: true, force: true });
  if (j.phase !== 'done' || !j.keep_held) fs.rmSync(held, { recursive: true, force: true });
  fs.unlinkSync(jf);
  return j.phase === 'swapping';
}

/** At start-up: any restore that was interrupted (power cut, crash) is rolled back before a database is opened. */
async function recoverInterruptedRestores() {
  const out = [];
  for (const c of companyList()) {
    const dir = companyDir(c.number);
    const j = readJson(path.join(dir, JOURNAL), null);
    if (j && (await undoRestore(dir))) out.push(c.number);
  }
  return out;
}

/** Swaps the staged files in for the company's files. The databases must be closed. All or nothing. */
async function swapIn(dir, staging, { keepInventory }) {
  const held = `.before-restore-${Date.now()}`;
  const jf = path.join(dir, JOURNAL);
  const parts = PARTS.filter((p) => !(keepInventory && p.startsWith('inventory/')));
  const installed = [];
  const journal = () => writeJson(jf, { phase: 'swapping', held, staging: path.basename(staging), installed, started_at: new Date().toISOString() });
  journal();
  try {
    for (const p of parts) {
      const live = path.join(dir, p);
      if (!fs.existsSync(live)) continue;
      fs.mkdirSync(path.dirname(path.join(dir, held, p)), { recursive: true });
      await renameRetry(live, path.join(dir, held, p));
    }
    for (const p of parts) {
      const from = path.join(staging, p);
      if (!fs.existsSync(from)) continue;
      fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
      installed.push(p); journal();
      await renameRetry(from, path.join(dir, p));
    }
  } catch (e) {
    await undoRestore(dir).catch((x) => { e.message += ` (and putting the previous files back also failed: ${x.message})`; });
    throw e;
  }
  return {
    commit: async () => {
      writeJson(jf, { phase: 'done', held, staging: path.basename(staging) });
      await undoRestore(dir);
    },
    rollback: () => undoRestore(dir)
  };
}

function compatible(info) {
  const known = new Set(require('./migrations').MIGRATIONS.map((m) => m.id));
  const unknown = info.migrations.filter((id) => !known.has(id));
  if (unknown.length) throw bad('This backup was made by a newer version of RRE Tally. Update RRE Tally on this computer, then restore it.', 422, 'BACKUP_NEWER');
}

/** Is this company still without any entries of its own? (a new installation, say) */
function isBlank(info) {
  return !info || (!info.tables.vouchers && !info.tables.stock_items && !info.tables.quotations);
}
const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

async function companiesInfo() {
  const out = [];
  for (const c of companyList()) {
    let info = null, error = null;
    const f = dbFileOf(c.number);
    if (fileHasContent(f)) {
      try {
        info = await withSqlite(f, false, async (q) => {
          const one = async (sql) => { try { return await q.get(sql); } catch (e) { if (/no such table/.test(e.message)) return null; throw e; } };
          const n = async (t) => ((await one(`SELECT COUNT(*) AS n FROM ${t}`)) || { n: 0 }).n;
          const ci = await one('SELECT name FROM company_info ORDER BY id LIMIT 1');
          const uid = await one("SELECT value FROM app_settings WHERE key = 'company_uid'");
          return { name: ci && ci.name, uid: uid && uid.value, tables: { vouchers: await n('vouchers'), stock_items: await n('stock_items'), quotations: await n('quotations') } };
        });
      } catch (e) { error = e.message; }
    }
    out.push({ number: c.number, name: (info && info.name) || c.name || `Company ${c.number}`, uid: info ? info.uid || null : null, vouchers: info ? info.tables.vouchers : null, blank: !error && isBlank(info), error });
  }
  return out;
}

/** May this backup replace this company? Returns null when it may, else the reason it may not. */
function refusal(source, target) {
  if (target.error) return null; // unreadable books: replacing them is the point (they are kept aside)
  if (source.uid && target.uid) {
    if (source.uid === target.uid) return null;
    return target.blank ? null : `This backup belongs to "${source.name}", which is a different company from "${target.name}". Restore it into "${source.name}", or as a new company.`;
  }
  if (target.blank || sameName(source.name, target.name)) return null;
  return `This backup is of "${source.name}". It will not be restored over "${target.name}". Choose the matching company, or restore it as a new company.`;
}

/** What the person sees before confirming: whose backup, from when, what is in it, and where it can go. */
async function inspect(file, password) {
  let loaded, info;
  try { ({ loaded, info } = await verifyFile(file, password)); } catch (e) {
    if (e.code === 'PASSWORD_REQUIRED') return { needs_password: true };
    throw e;
  }
  compatible(info);
  const source = { name: info.name, uid: info.uid };
  const companies = await companiesInfo();
  const st = fs.statSync(file);
  return {
    file, filename: path.basename(file), size: st.size, encrypted: loaded.encrypted, older: !loaded.manifest,
    created_at: loaded.manifest ? loaded.manifest.created_at : st.mtime.toISOString(),
    app: loaded.manifest ? loaded.manifest.app : null,
    company: { name: info.name, uid: info.uid },
    contents: { ledgers: info.tables.ledgers || 0, vouchers: info.tables.vouchers || 0, stock_items: info.tables.stock_items || 0, quotations: info.tables.quotations || 0, inventory_app: loaded.files.has('inventory/stockpilot.db') },
    targets: companies.map((c) => ({ ...c, refused: refusal(source, c), match: !!(info.uid && c.uid === info.uid) || sameName(info.name, c.name) })),
    can_create_new: !single()
  };
}

/**
 * Restores a backup file into a company (target = its number) or as a new company (target = 'new').
 * Nothing is changed until the backup has been verified and, for an existing company, a safety backup of it has been made.
 */
async function restore({ file, password = null, target, confirm = false }) {
  if (isPostgres()) throw bad('This installation keeps its books in a cloud database. Use the cloud backups in the Data menu.', 409);
  if (confirm !== true) throw bad('The restore was not confirmed.');
  const db = require('./db');
  const companies = require('./companies');
  const loaded = loadFile(file, password);

  const asNew = target === 'new';
  let number, safety = null;
  const all = await companiesInfo();
  if (asNew) {
    if (single()) throw bad('Creating companies is unavailable in single-folder mode.', 409);
    let max = 100000;
    for (const c of all) max = Math.max(max, parseInt(c.number, 10) || 0);
    for (const f of fs.readdirSync(root())) if (/^\d{6}$/.test(f)) max = Math.max(max, parseInt(f, 10));
    number = String(max + 1);
  } else {
    number = String(target);
    if (!all.some((c) => c.number === number)) throw bad('Company not found.', 404);
  }

  const dir = companyDir(number);
  if (fs.existsSync(path.join(dir, JOURNAL))) throw bad('An earlier restore of this company did not finish. Close RRE Tally and open it again first.', 409);
  fs.mkdirSync(dir, { recursive: true });
  const staging = path.join(dir, `.restore-staging-${Date.now()}`);
  fs.mkdirSync(staging);
  try {
    // 1. everything in the file is checked, on a copy
    const info = await stageInto(staging, loaded);
    compatible(info);

    let newName = info.name;
    if (asNew) {
      const taken = (n) => all.some((c) => sameName(c.name, n));
      for (let i = 1; taken(newName); i++) newName = `${info.name} (restored${i > 1 ? ' ' + i : ''})`;
      const copyOfExisting = info.uid && all.some((c) => c.uid === info.uid);
      await withSqlite(path.join(staging, 'company.db'), false, async (q) => {
        await q.run('UPDATE company_info SET company_number = ?, name = ?', [number, newName]);
        if (copyOfExisting) await q.run("UPDATE app_settings SET value = ? WHERE key = 'company_uid'", [crypto.randomUUID()]); // a second company, not the same one twice
      });
    } else {
      const t = all.find((c) => c.number === number);
      const no = refusal({ name: info.name, uid: info.uid }, t);
      if (no) throw bad(no, 409, 'WRONG_COMPANY');
      await withSqlite(path.join(staging, 'company.db'), false, (q) => q.run('UPDATE company_info SET company_number = ?', [number]));
      // 2. the books as they are now are backed up first; if that fails, nothing is restored
      if (fileHasContent(dbFileOf(number)) && !t.error) {
        safety = await createBackup({ company: number, type: 'pre-restore' });
      } else if (fileHasContent(dbFileOf(number))) {
        const kept = `${dbFileOf(number)}.damaged-${new Date().toISOString().replace(/[:.]/g, '-')}`;
        fs.copyFileSync(dbFileOf(number), kept);
        safety = { file: kept, filename: path.basename(kept) };
      }
    }

    // 3. swap, with the company closed and no request running against it
    const expected = (await examine(path.join(staging, 'company.db'))).tables;
    await companies.exclusive(async () => {
      const active = db.getActiveCompanyNumber() === number;
      try { await db.withCompany(number, () => require('./inventoryHost').stop()); } catch (e) { /* it was not running */ }
      if (active) await db.closeDb(); else await db.closeCompany(number);
      let swap = null;
      try {
        swap = await swapIn(dir, staging, { keepInventory: !loaded.manifest });
        const after = await examine(dbFileOf(number));
        for (const t of ['ledgers', 'vouchers', 'ledger_entries']) {
          if (after.tables[t] !== expected[t]) throw bad(`The restored company did not check out (${t}). Your previous books have been put back.`, 500);
        }
        if (active) {
          await db.reopenDb();
          await db.initDb();
          await require('./migrations').runMigrations();
          await require('./identity').preload();
        }
        await swap.commit();
      } catch (e) {
        if (active) await db.closeDb().catch(() => {});
        if (swap) await swap.rollback();
        if (active) { await db.reopenDb(); await db.initDb(); }
        throw e;
      }
    });

    if (asNew) {
      const reg = paths.readRegistry() || { active: db.getActiveCompanyNumber(), companies: [] };
      reg.companies.push({ number, name: newName, created_at: new Date().toISOString() });
      paths.writeRegistry(reg);
    }
    updateCatalog((c) => { if (c.state[number]) delete c.state[number].fingerprint; });
    return {
      company: { number, name: newName, created: asNew, active: db.getActiveCompanyNumber() === number },
      safety_backup: safety ? { file: safety.file, filename: safety.filename } : null,
      contents: { ledgers: expected.ledgers || 0, vouchers: expected.vouchers || 0, stock_items: expected.stock_items || 0 }
    };
  } catch (e) {
    if (asNew && !fileHasContent(dbFileOf(number))) fs.rmSync(dir, { recursive: true, force: true }); // the folder was made for this restore only
    throw e;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------------------------------- automatic backups
function fingerprint(number) {
  const dir = companyDir(number), parts = [];
  for (const f of ['company.db', 'company.db-wal', 'inventory/stockpilot.db', 'inventory/stockpilot.db-wal']) {
    try { const s = fs.statSync(path.join(dir, f)); parts.push(s.size ? `${f}:${s.size}:${Math.round(s.mtimeMs)}` : `${f}:0`); } catch (e) { parts.push(`${f}:-`); }
  }
  return parts.join('|');
}

async function autoBackup(number, type) {
  try { return await createBackup({ company: number, type }); } catch (e) {
    console.warn(`[Backup] ${type} backup of company ${number} failed: ${e.message}`);
    updateCatalog((c) => { c.lastFailure = { company: String(number), type, message: e.message, at: new Date().toISOString() }; });
    return null;
  }
}

/** One pass of the timer: backs up the companies that changed since their last automatic backup, when one is due. */
async function tick(now = new Date()) {
  if (isPostgres()) return [];
  const s = getSettings(), made = [];
  const every = s.auto.every30 ? 30 : s.auto.hourly ? 60 : null;
  if (!every && !s.auto.daily) return made;
  for (const c of companyList()) {
    if (!fileHasContent(dbFileOf(c.number))) continue;
    const st = catalog().state[c.number] || {};
    if (st.fingerprint === fingerprint(c.number)) continue; // nothing new was saved
    const last = st.last_auto_at ? new Date(st.last_auto_at) : null;
    const dueByInterval = every && (!last || now - last >= every * 60000);
    const dueByDay = s.auto.daily && (!last || last.toDateString() !== now.toDateString());
    if (!dueByInterval && !dueByDay) continue;
    const r = await autoBackup(c.number, 'automatic');
    if (r) made.push(r);
  }
  return made;
}

/** A company is being closed (the program quits, or another company is opened). */
async function onCompanyClose(number) {
  if (isPostgres() || !getSettings().auto.onClose) return null;
  if (!fileHasContent(dbFileOf(number))) return null;
  if ((catalog().state[String(number)] || {}).fingerprint === fingerprint(number)) return null;
  return autoBackup(String(number), 'on-close');
}

/** Before a reset, a demo reload or anything else that rewrites a company. */
async function beforeRepair(number) {
  if (isPostgres() || !enabled() || !getSettings().auto.beforeRepair || !fileHasContent(dbFileOf(number))) return null;
  return autoBackup(String(number), 'pre-repair');
}

/** Before an update is installed from inside the program. */
async function beforeUpdate() {
  const made = [];
  if (isPostgres() || !enabled() || !getSettings().auto.beforeUpdate) return made;
  for (const c of companyList()) if (fileHasContent(dbFileOf(c.number))) { const r = await autoBackup(c.number, 'pre-update'); if (r) made.push(r); }
  return made;
}

// Off in the automated tests (RRE_DATA_DIR) unless a test asks for it.
const enabled = () => !single() || process.env.RRE_AUTO_BACKUP === '1';

const sessionFile = () => path.join(root(), '.rre-session.json');
let timer = null;

/**
 * Called by the server BEFORE it opens or migrates the books:
 *  - rolls back a restore that was interrupted
 *  - notices that the program was not closed properly last time, and checks every company's database
 *  - backs up every company before a new version of the program touches it
 */
async function beforeStartup() {
  if (isPostgres()) return;
  try {
    for (const n of await recoverInterruptedRestores()) console.warn(`[Backup] A restore of company ${n} had been interrupted: its previous books were put back.`);
  } catch (e) { console.error('[Backup] Could not roll back an interrupted restore:', e.message); }
  if (!enabled()) return;

  const previous = readJson(sessionFile(), null);
  if (previous && previous.pid !== process.pid) {
    const report = { at: new Date().toISOString(), last_seen: previous.seen_at || previous.started_at || null, companies: [] };
    for (const c of companyList()) {
      if (!fileHasContent(dbFileOf(c.number))) continue;
      try { // opened read-write: SQLite finishes saved transactions from the write-ahead log and discards unfinished ones
        const info = await withSqlite(dbFileOf(c.number), false, async (q) => {
          const rows = (await q.all('PRAGMA integrity_check')).map((r) => r.integrity_check);
          if (rows.length !== 1 || rows[0] !== 'ok') throw new Error(rows.slice(0, 3).join('; '));
          const ci = await q.get('SELECT name FROM company_info ORDER BY id LIMIT 1').catch(() => null);
          return ci && ci.name;
        });
        report.companies.push({ number: c.number, name: info || c.name, ok: true });
      } catch (e) { report.companies.push({ number: c.number, name: c.name, ok: false, error: e.message }); }
    }
    updateCatalog((c) => { c.recovery = report; });
    console.warn('[Backup] RRE Tally was not closed properly last time. Database check:', JSON.stringify(report.companies));
  }

  const v = appVersion(), build = `${v.version}|${v.build}|${v.buildDate}`;
  const cat = catalog();
  const s = getSettings();
  const newBuild = cat.build !== build;
  let known = null;
  try { known = require('./migrations').MIGRATIONS.map((m) => m.id); } catch (e) { /* checked below */ }
  let allSafe = true;
  for (const c of companyList()) {
    const f = dbFileOf(c.number);
    if (!fileHasContent(f)) continue;
    let pending = false;
    if (known) {
      try {
        const done = new Set(await withSqlite(f, false, (q) => q.all('SELECT id FROM schema_migrations').then((r) => r.map((x) => x.id))));
        pending = done.size > 0 && known.some((id) => !done.has(id));
      } catch (e) { /* no migration table yet, or damaged: the normal start-up deals with it */ }
    }
    const type = pending && s.auto.beforeMigration ? 'pre-migration' : newBuild && s.auto.beforeUpdate ? 'pre-update' : null;
    if (type && !(await autoBackup(c.number, type))) allSafe = false;
  }
  if (newBuild && allSafe) updateCatalog((x) => { x.build = build; });
}

/** The program is running with its books open: remember that (so an unclean stop is noticed) and start the backup timer. */
function startSession() {
  if (isPostgres() || !enabled() || timer) return;
  const mark = () => { try { writeJson(sessionFile(), { pid: process.pid, seen_at: new Date().toISOString() }); } catch (e) { /* the marker is best effort */ } };
  mark();
  let busy = false;
  timer = setInterval(async () => {
    mark();
    if (busy) return;
    busy = true;
    try { await tick(); } catch (e) { console.warn('[Backup] timer:', e.message); } finally { busy = false; }
  }, 60000);
  if (timer.unref) timer.unref();
}

/** The program is closing normally. */
async function endSession() {
  if (timer) { clearInterval(timer); timer = null; }
  if (isPostgres() || !enabled()) return;
  try {
    const active = single() ? paths.DEFAULT_COMPANY : require('./db').getActiveCompanyNumber();
    await onCompanyClose(active);
  } finally {
    try { fs.unlinkSync(sessionFile()); } catch (e) { /* none */ }
  }
}

function status() {
  const cat = catalog(), s = getSettings(), warnings = [];
  if (s.externalDir && !fs.existsSync(s.externalDir)) warnings.push(`The external backup folder ${s.externalDir} is not available. Connect the drive, or choose another folder in Automatic backup settings.`);
  else if (cat.externalWarning) warnings.push(cat.externalWarning.message);
  for (const d of [s.localDir, s.externalDir].filter((x) => x && fs.existsSync(x))) {
    const free = freeSpace(d);
    if (free != null && free < 500 * 1024 * 1024) warnings.push(`Only ${Math.round(free / 1048576)} MB is free where backups are kept (${d}).`);
  }
  if (cat.lastFailure && Date.now() - Date.parse(cat.lastFailure.at) < 7 * 86400000) warnings.push(`An automatic backup failed on ${new Date(cat.lastFailure.at).toLocaleString()}: ${cat.lastFailure.message}`);
  return { settings: s, warnings, recovery: cat.recovery || null };
}
const dismissRecovery = () => updateCatalog((c) => { c.recovery = null; });

// ---------------------------------------------------------------------------------------------------- before the desktop program starts
/** Companies whose books are missing or not a database at all. Looked for before anything opens (and would re-create) a file. */
function findBrokenBooks() {
  const damaged = require('../desktop/damaged');
  const out = [];
  for (const c of companyList()) {
    const f = dbFileOf(c.number);
    if (damaged.isDamaged(f)) out.push({ ...c, file: f, problem: 'damaged' });
    else if (c.registered && !fileHasContent(f) && !fileHasContent(f + '-wal') && backupsFor(c).length) out.push({ ...c, file: f, problem: 'missing' });
  }
  return out;
}

/** The backups that can bring this company back, newest first (no password needed). */
function backupsFor(company) {
  const uid = (catalog().state[company.number] || {}).uid;
  return listBackups().filter((b) => {
    if (b.encrypted || b.status === 'failed' || b.type === 'unknown') return false;
    if (!b.company_uid) return /\.sqlite\.bak$/i.test(b.filename) && b.company_number === company.number; // a snapshot in this company's own folder
    return uid ? b.company_uid === uid : b.company_number === company.number && sameName(b.company, company.name);
  });
}

/** Puts the newest backup that verifies in place of missing or damaged books. A damaged file is renamed and kept. */
async function recoverBooks(company) {
  let last = null;
  for (const b of backupsFor(company)) {
    let loaded;
    try { ({ loaded } = await verifyFile(b.file, null)); } catch (e) { last = e; continue; }
    const dir = companyDir(company.number), f = dbFileOf(company.number);
    fs.mkdirSync(dir, { recursive: true });
    const staging = path.join(dir, `.restore-staging-${Date.now()}`);
    fs.mkdirSync(staging);
    try {
      await stageInto(staging, loaded);
      let kept = null;
      if (fs.existsSync(f)) {
        kept = `${f}.damaged-${new Date().toISOString().replace(/[:.]/g, '-')}`;
        fs.copyFileSync(f, kept);
        for (const x of ['-wal', '-shm', '-journal']) if (fs.existsSync(f + x)) fs.copyFileSync(f + x, kept + x);
      }
      const invPresent = fileHasContent(path.join(dir, 'inventory', 'stockpilot.db'));
      const swap = await swapIn(dir, staging, { keepInventory: invPresent || !loaded.manifest });
      await swap.commit();
      return { from: b, kept };
    } finally { fs.rmSync(staging, { recursive: true, force: true }); }
  }
  throw last || bad('No backup of this company was found.', 404);
}

module.exports = {
  TYPES, getSettings, saveSettings, companyList, companiesInfo, companyDir, suggestedName,
  createBackup, verifyFile, inspect, restore, listBackups, findBackup, deleteBackup, prune, selectKept,
  tick, onCompanyClose, beforeRepair, beforeUpdate, beforeStartup, startSession, endSession, status, dismissRecovery, enabled,
  recoverInterruptedRestores, findBrokenBooks, backupsFor, recoverBooks, fingerprint,
  _test: { swapIn, readBackupBuffer }
};
