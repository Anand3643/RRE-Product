/**
 * RRE Tally — Backup & Restore API. Mounted at /api/backup/company (so it is administrators-only, see core/routeGuard.js).
 *
 * Anything that names a file or folder on this computer's disk, or opens a Windows dialog, is accepted only from this computer itself.
 */
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const router = express.Router();
const backup = require('../../core/companyBackup');
const db = require('../../core/db');
const tools = require('../../core/dataTools');
const googleSheets = require('../../core/googleSheets');
const { logActivity } = require('../../core/auth');

const bad = (m, s = 400) => Object.assign(new Error(m), { status: s });
const handle = (fn) => async (req, res) => {
  try { res.json({ success: true, data: await fn(req, res) }); } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message, ...(err.code && /^(PASSWORD|BACKUP|WRONG)/.test(err.code) ? { code: err.code } : {}) });
  }
};
const { isDirect: isLocal } = require('../../core/security');
const localOnly = (req) => { if (!isLocal(req)) throw bad('This can only be done on the computer RRE Tally is installed on.', 403); };
function electron() {
  if (!process.versions.electron) return null;
  try { const e = require('electron'); return e && e.dialog ? e : null; } catch (x) { return null; }
}
const audit = (req, action, details) => logActivity({ user: req.user, action, entity: 'backup', details }).catch(() => {});

// Uploaded backup files from remote web browsers (stored briefly in os.tmpdir(), never arbitrary server paths)
const uploads = new Map();
function pruneUploads() {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [id, u] of uploads) {
    if (u.at < cutoff) { uploads.delete(id); try { fs.unlinkSync(u.file); } catch (e) {} }
  }
}
function getUpload(id) {
  pruneUploads();
  const u = uploads.get(String(id || ''));
  if (!u || !fs.existsSync(u.file)) throw bad('The uploaded backup file has expired. Please choose the file again.', 410);
  return u;
}
process.once('exit', () => { for (const u of uploads.values()) { try { fs.unlinkSync(u.file); } catch (e) {} } uploads.clear(); });

// A company that asks for sign-in keeps its people to its own books: they see and restore only this company's backups.
const login = require('../../core/companyLogin');
const ownBackup = async (row) => {
  const me = (await backup.companiesInfo()).find((c) => c.number === String(db.getActiveCompanyNumber()));
  return !!me && (row.company_uid ? row.company_uid === me.uid : row.company_number === me.number);
};
const mustBeOwn = async (id) => { if (login.isolated() && !(await ownBackup(backup.findBackup(String(id))))) throw bad('That backup belongs to another company.', 403); };
router.use(async (req, res, next) => {
  if (!login.isolated()) return next();
  try {
    const b = req.body || {};
    const active = String(db.getActiveCompanyNumber());
    if (b.company && String(b.company) !== active) throw bad('Sign in to that company to back it up.', 403);
    if (b.target && !['new', active].includes(String(b.target))) throw bad('Sign in to that company to restore it.', 403);
    const id = b.id || (/^\/download\/(.+)$/.exec(req.path) || [])[1];
    if (id) await mustBeOwn(decodeURIComponent(String(id)));
    else if (req.path === '/restore' && !b.uploadId) throw bad('Choose one of this company\'s own backups.', 403);
    next();
  } catch (e) { res.status(e.status || 500).json({ success: false, error: e.message }); }
});

router.get('/', handle(async (req) => {
  const active = String(db.getActiveCompanyNumber());
  if (db.isPostgres()) {
    const rows = await db.pgCompanyRows();
    const list = rows.filter((r) => !login.isolated() || String(r.company_no) === active)
      .map((r) => ({ number: String(r.company_no), name: r.name || ('Company ' + r.company_no), active: String(r.company_no) === active }));
    return { available: true, cloud: true, desktop: false, local: isLocal(req), active, companies: list, backups: [], warnings: [], recovery: null };
  }
  const companies = await backup.companiesInfo();
  const backups = backup.listBackups().map((b) => {
    const owner = companies.find((c) => (b.company_uid ? c.uid === b.company_uid : c.number === b.company_number));
    return { ...b, company: b.company || (owner && owner.name) || 'Unknown company' };
  });
  const mine = [];
  for (const b of backups) if (!login.isolated() || (await ownBackup(b))) mine.push(b);
  return { available: true, cloud: false, desktop: !!electron(), local: isLocal(req), active,
    companies: companies.filter((c) => !login.isolated() || c.number === active).map((c) => ({ number: c.number, name: c.name, active: c.number === active, suggested: backup.suggestedName(c.name) })),
    backups: mine, ...backup.status() };
}));

router.get('/cloud-download', async (req, res) => {
  let tmpOut = null;
  try {
    if (!db.isPostgres()) return res.status(400).json({ success: false, error: 'Cloud download is only used in PostgreSQL cloud mode.' });
    const url = process.env.DATABASE_URL;
    if (!url) return res.status(500).json({ success: false, error: 'DATABASE_URL is not configured.' });
    const active = String(db.getActiveCompanyNumber());
    const company = req.query.company ? String(req.query.company) : (login.isolated() ? active : null);
    if (login.isolated() && company !== active) return res.status(403).json({ success: false, error: 'Sign in to that company to back it up.' });
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    const filename = `rre-cloud-${company || 'all'}-${stamp}.json.gz`;
    tmpOut = path.join(os.tmpdir(), `rre-pgbk-${crypto.randomUUID()}.json.gz`);
    await require('../../scripts/pg-backup').backup(url, { out: tmpOut, companies: company ? [company] : null, log: () => {}, shared: true });
    audit(req, 'CLOUD_BACKUP_DOWNLOAD', { company: company || 'all', file: filename });
    res.download(tmpOut, filename, () => { try { fs.unlinkSync(tmpOut); } catch (e) {} });
  } catch (err) {
    if (tmpOut) { try { fs.unlinkSync(tmpOut); } catch (e) {} }
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

router.post('/upload', express.raw({ type: ['application/zip', 'application/octet-stream'], limit: '150mb' }), handle(async (req) => {
  if (db.isPostgres()) throw bad('File backup upload is not used in PostgreSQL cloud mode.', 409);
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw bad('Choose a backup file to upload.');
  const rawName = path.basename(String(req.headers['x-filename'] || 'backup.zip'));
  const ext = path.extname(rawName).toLowerCase();
  if (!['.zip', '.bak'].includes(ext)) throw bad('Only .zip or .bak backup files are accepted.');
  pruneUploads();
  const uploadId = crypto.randomUUID();
  const file = path.join(os.tmpdir(), `rre-upload-${uploadId}${ext}`);
  fs.writeFileSync(file, req.body);
  uploads.set(uploadId, { file, filename: rawName, at: Date.now() });
  return { uploadId, filename: rawName, size: req.body.length };
}));

router.post('/create', handle(async (req) => {
  const { company, dest, password } = req.body || {};
  if (dest) localOnly(req);
  const r = await backup.createBackup({ company: String(company || db.getActiveCompanyNumber()), type: 'manual', dest: dest || null, password: password || null });
  audit(req, 'COMPANY_BACKUP', { company: r.company.id, file: r.filename, encrypted: r.encrypted });
  return r;
}));

router.post('/inspect', handle(async (req) => {
  const { id, uploadId, file, password } = req.body || {};
  if (!id && !uploadId) localOnly(req);
  const src = id ? backup.findBackup(String(id)).file : uploadId ? getUpload(uploadId).file : String(file || '');
  return backup.inspect(src, password || null);
}));

router.post('/restore', handle(async (req) => {
  const { id, uploadId, file, password, target, confirm } = req.body || {};
  if (!id && !uploadId) localOnly(req);
  const src = id ? backup.findBackup(String(id)).file : uploadId ? getUpload(uploadId).file : String(file || '');
  const r = await backup.restore({ file: src, password: password || null, target, confirm });
  if (uploadId) {
    const u = uploads.get(String(uploadId));
    uploads.delete(String(uploadId));
    if (u) { try { fs.unlinkSync(u.file); } catch (e) {} }
  }
  audit(req, 'COMPANY_RESTORE', { company: r.company.number, file: path.basename(src), safety: r.safety_backup && r.safety_backup.filename });
  return r;
}));

router.post('/verify', handle(async (req) => {
  const row = backup.findBackup(String((req.body || {}).id || ''));
  try {
    await backup.verifyFile(row.file, (req.body || {}).password || null);
    return { status: 'verified' };
  } catch (e) {
    if (e.code === 'PASSWORD_REQUIRED' || e.code === 'PASSWORD_WRONG') throw e;
    return { status: 'failed', error: e.message };
  }
}));

router.post('/delete', handle(async (req) => {
  if ((req.body || {}).confirm !== true) throw bad('The deletion was not confirmed.');
  const row = backup.deleteBackup(String(req.body.id || ''));
  audit(req, 'COMPANY_BACKUP_DELETE', { file: row.filename });
  return { deleted: row.filename };
}));

router.post('/export', handle(async (req) => {
  localOnly(req);
  const row = backup.findBackup(String((req.body || {}).id || ''));
  const dest = String((req.body || {}).dest || '');
  if (!path.isAbsolute(dest) || !/\.(zip|sqlite\.bak)$/i.test(dest)) throw bad('Choose a full path for the copy.');
  if (fs.existsSync(dest)) throw bad('A file with that name already exists there. Choose another name.', 409);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(row.file, dest, fs.constants.COPYFILE_EXCL);
  return { file: dest };
}));

router.get('/download/:id', (req, res) => {
  try {
    const row = backup.findBackup(String(req.params.id));
    res.download(row.file, row.filename);
  } catch (e) { res.status(e.status || 500).json({ success: false, error: e.message }); }
});

router.post('/open-folder', handle(async (req) => {
  localOnly(req);
  const e = electron();
  const id = (req.body || {}).id;
  const target = id ? backup.findBackup(String(id)).file : backup.getSettings().localDir;
  if (!e) return { opened: false, folder: id ? path.dirname(target) : target };
  if (id) e.shell.showItemInFolder(target); else { fs.mkdirSync(target, { recursive: true }); e.shell.openPath(target); }
  return { opened: true };
}));

/** The Windows "Save as" / "Open" / "Choose folder" dialog. Outside the desktop program the screen asks for the path as text. */
router.post('/pick', handle(async (req) => {
  localOnly(req);
  const e = electron();
  if (!e) return { supported: false };
  const { kind, suggested } = req.body || {};
  const win = e.BrowserWindow.getFocusedWindow() || e.BrowserWindow.getAllWindows()[0];
  const zipFilter = [{ name: 'RRE Tally backup', extensions: ['zip'] }];
  if (kind === 'save') {
    const r = await e.dialog.showSaveDialog(win, { title: 'Save the backup', defaultPath: path.join(e.app.getPath('desktop'), path.basename(String(suggested || 'RRE_Backup.zip'))), filters: zipFilter });
    return { supported: true, path: r.canceled ? null : r.filePath };
  }
  if (kind === 'open') {
    const r = await e.dialog.showOpenDialog(win, { title: 'Choose a backup file', properties: ['openFile'], filters: [...zipFilter, { name: 'Older RRE Tally snapshot', extensions: ['bak'] }] });
    return { supported: true, path: r.canceled ? null : r.filePaths[0] };
  }
  if (kind === 'open-db') {
    const r = await e.dialog.showOpenDialog(win, { title: 'Choose the company.db of the older company', properties: ['openFile'], filters: [{ name: 'RRE Tally company data', extensions: ['db', 'sqlite', 'bak'] }] });
    return { supported: true, path: r.canceled ? null : r.filePaths[0] };
  }
  if (kind === 'folder') {
    const r = await e.dialog.showOpenDialog(win, { title: 'Choose a folder for backups', properties: ['openDirectory', 'createDirectory'] });
    return { supported: true, path: r.canceled ? null : r.filePaths[0] };
  }
  throw bad('Unknown dialog.');
}));

// Data > Troubleshooting
router.get('/tools/exceptions', handle(() => tools.exceptions()));
router.post('/tools/repair', handle(async (req) => {
  const r = await tools.repair({ confirm: (req.body || {}).confirm });
  audit(req, 'COMPANY_REPAIR', { ok: r.ok, safety: r.safety.filename });
  return r;
}));
router.get('/tools/migrate', handle(() => tools.migrationStatus()));
router.post('/tools/migrate', handle((req) => { localOnly(req); return tools.prepareMigration(String((req.body || {}).file || '')); }));

router.put('/settings', handle(async (req) => {
  const b = req.body || {};
  if (b.localDir !== undefined || b.externalDir !== undefined) localOnly(req);
  return backup.saveSettings(b);
}));

router.post('/recovery/dismiss', handle(async () => { backup.dismissRecovery(); return {}; }));

// Google Sheets live mirror sync
router.get('/sheets/status', handle(() => googleSheets.status()));
router.post('/sheets/config', handle(async (req) => {
  const b = req.body || {};
  const r = googleSheets.saveConfig({ sheetId: b.sheetId, serviceAccountJson: b.serviceAccountJson, autoSync: b.autoSync });
  audit(req, 'GSHEET_CONFIG', { sheetId: r.sheetId, autoSync: r.autoSync });
  return r;
}));
router.delete('/sheets/config', handle((req) => {
  const r = googleSheets.clearConfig();
  audit(req, 'GSHEET_DISCONNECT', {});
  return r;
}));
router.post('/sheets/test', handle(() => googleSheets.testConnection()));
router.post('/sheets/sync', handle(async (req) => {
  const r = await googleSheets.syncNow();
  audit(req, 'GSHEET_SYNC', { title: r.title, counts: r.counts });
  return r;
}));

module.exports = router;
