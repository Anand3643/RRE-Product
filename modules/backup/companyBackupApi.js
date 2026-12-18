/**
 * RRE Tally — Backup & Restore API. Mounted at /api/backup/company (so it is administrators-only, see core/routeGuard.js).
 *
 * Anything that names a file or folder on this computer's disk, or opens a Windows dialog, is accepted only from this computer itself.
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const router = express.Router();
const backup = require('../../core/companyBackup');
const db = require('../../core/db');
const tools = require('../../core/dataTools');
const { logActivity } = require('../../core/auth');

const bad = (m, s = 400) => Object.assign(new Error(m), { status: s });
const handle = (fn) => async (req, res) => {
  try { res.json({ success: true, data: await fn(req, res) }); } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message, ...(err.code && /^(PASSWORD|BACKUP|WRONG)/.test(err.code) ? { code: err.code } : {}) });
  }
};
const isLocal = (req) => /^(::1|127\.|::ffff:127\.)/.test(String(req.socket.remoteAddress || '')) && !req.headers['x-forwarded-for'];
const localOnly = (req) => { if (!isLocal(req)) throw bad('This can only be done on the computer RRE Tally is installed on.', 403); };
function electron() {
  if (!process.versions.electron) return null;
  try { const e = require('electron'); return e && e.dialog ? e : null; } catch (x) { return null; }
}
const audit = (req, action, details) => logActivity({ user: req.user, action, entity: 'backup', details }).catch(() => {});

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
    else if (req.path === '/restore') throw bad('Choose one of this company\'s own backups.', 403);
    next();
  } catch (e) { res.status(e.status || 500).json({ success: false, error: e.message }); }
});

router.get('/', handle(async (req) => {
  if (db.isPostgres()) return { available: false, reason: 'This installation keeps its books in a cloud database. Use the cloud backups in the Data menu.' };
  const companies = await backup.companiesInfo();
  const active = String(db.getActiveCompanyNumber());
  const backups = backup.listBackups().map((b) => {
    const owner = companies.find((c) => (b.company_uid ? c.uid === b.company_uid : c.number === b.company_number));
    return { ...b, company: b.company || (owner && owner.name) || 'Unknown company' };
  });
  const mine = [];
  for (const b of backups) if (!login.isolated() || (await ownBackup(b))) mine.push(b);
  return { available: true, desktop: !!electron(), local: isLocal(req), active,
    companies: companies.filter((c) => !login.isolated() || c.number === active).map((c) => ({ number: c.number, name: c.name, active: c.number === active, suggested: backup.suggestedName(c.name) })),
    backups: mine, ...backup.status() };
}));

router.post('/create', handle(async (req) => {
  const { company, dest, password } = req.body || {};
  if (dest) localOnly(req);
  const r = await backup.createBackup({ company: String(company || db.getActiveCompanyNumber()), type: 'manual', dest: dest || null, password: password || null });
  audit(req, 'COMPANY_BACKUP', { company: r.company.id, file: r.filename, encrypted: r.encrypted });
  return r;
}));

router.post('/inspect', handle(async (req) => {
  const { id, file, password } = req.body || {};
  if (!id) localOnly(req);
  return backup.inspect(id ? backup.findBackup(String(id)).file : String(file || ''), password || null);
}));

router.post('/restore', handle(async (req) => {
  const { id, file, password, target, confirm } = req.body || {};
  if (!id) localOnly(req);
  const src = id ? backup.findBackup(String(id)).file : String(file || '');
  const r = await backup.restore({ file: src, password: password || null, target, confirm });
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

module.exports = router;
