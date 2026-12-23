process.env.NODE_ENV = process.env.NODE_ENV || 'production';
const { app, BrowserWindow, Menu, dialog, shell, globalShortcut, ipcMain, protocol, net } = require('electron');
const path = require('path');
// "Trial demo" edition (edition.json is added only when that separate installer is built): its own data folder and profile, so it never shares books
// with the regular RRE Tally, and sign-in is always on (the 48-hour free trial needs it). The regular program has no edition.json and is unchanged.
let EDITION = null;
try { EDITION = require('./edition.json'); } catch (e) { /* the regular program */ }
const EDITION_ROOT = EDITION && EDITION.dataFolder ? path.join(process.env.APPDATA || path.join(process.env.USERPROFILE || '.', 'AppData', 'Roaming'), EDITION.dataFolder) : null;
if (EDITION_ROOT) {
  if (!process.env.RRE_DATA_ROOT) process.env.RRE_DATA_ROOT = path.join(EDITION_ROOT, 'data');
  app.setPath('userData', path.join(EDITION_ROOT, 'profile'));
  // the demo runs 48 hours WITHOUT sign-in, then locks (core/demoTrial.js); a license key from the administrator unlocks it
  if (EDITION.demoTrial) { process.env.RRE_DEMO_TRIAL = '1'; if (EDITION.trialMinutes && !process.env.RRE_DEMO_TRIAL_MINUTES) process.env.RRE_DEMO_TRIAL_MINUTES = String(EDITION.trialMinutes); if (EDITION.contactEmail && !process.env.RRE_ADMIN_EMAIL) process.env.RRE_ADMIN_EMAIL = EDITION.contactEmail; }
  else if (process.env.RRE_ENFORCE_AUTH === undefined) process.env.RRE_ENFORCE_AUTH = '1';
}
const fs = require('fs');

// Ensure Windows taskbar grouping uses official App ID
try {
  app.setAppUserModelId(EDITION && EDITION.appUserModelId ? EDITION.appUserModelId : 'com.rre.tally');
} catch (e) {}

// Hardware acceleration fallback - prevents blank screen on PCs without modern GPU/DirectX drivers
try {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('disable-software-rasterizer');
} catch (e) {}

let mainWindow = null;
let serverInfo = { port: 4000, host: '127.0.0.1' };
let remoteUrl = null;      // the RRE server this app works with (null: its own server on this computer)
let localFallback = false; // the saved server could not be reached and the person chose this computer's books for now

// Runtime File Logging in %APPDATA%\TallyPrimeGold\desktop_runtime.log
const appDataRoot = process.env.APPDATA || (process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'AppData', 'Roaming') : '.');
// Extract-and-run copy (portable.flag beside the program): which books it opens, see desktop/portable.js
const portable = require('./desktop/portable');
const appDir = path.dirname(process.execPath);
const isPortableCopy = app.isPackaged && !EDITION && portable.isPortable(appDir); // the demo edition always keeps its own data folder
// run straight from inside the ZIP, Windows unpacks to a temporary folder: nothing is created, the person is told to extract it first
const insideZip = isPortableCopy && portable.inTempFolder(appDir, app.getPath('temp'));
const portableId = isPortableCopy && !insideZip ? portable.resolve(appDir, appDataRoot) : null;
if (portableId) {
  const home = portable.homeFor(appDataRoot, portableId);
  process.env.RRE_DATA_ROOT = path.join(home, 'data');
  // books of an earlier copy keep their own window settings; the shared books keep the usual ones, so that two copies of the program
  // never open them at the same time
  if (portableId !== portable.INSTALLED) app.setPath('userData', path.join(home, 'profile'));
}
if (isPortableCopy) process.env.RRE_PORTABLE = '1';
const logDir = isPortableCopy ? (portableId ? portable.homeFor(appDataRoot, portableId) : portable.portableRoot(appDataRoot)) : (EDITION_ROOT || path.join(appDataRoot, 'TallyPrimeGold'));
try { if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true }); } catch (e) {}
const logFilePath = path.join(logDir, 'desktop_runtime.log');

function logDesktop(...args) {
  const line = `[${new Date().toISOString()}] ${args.map(a => (typeof a === 'object' ? JSON.stringify(a) : a)).join(' ')}\n`;
  try { fs.appendFileSync(logFilePath, line); } catch (e) {}
  console.log(...args);
}

const connection = require('./desktop/connection');

// what the server prints (database errors and the like) goes into the log too: it is the only record on another computer
for (const level of ['warn', 'error']) {
  const original = console[level].bind(console);
  console[level] = (...args) => {
    original(...args);
    try { fs.appendFileSync(logFilePath, `[${new Date().toISOString()}] [${level}] ${args.map((a) => (a && a.stack) || String(a)).join(' ').slice(0, 2000)}\n`); } catch (e) { /* logging must never stop the program */ }
  };
}
let serverProblem = null; // why this computer's server cannot be used
/** Is the server really answering, with the books readable? (asked the same way the screens ask) */
function checkServer(info) {
  return new Promise((resolve) => {
    const to = info.pipe ? { socketPath: info.pipe } : { host: '127.0.0.1', port: info.port };
    const req = require('http').get({ ...to, path: '/api/masters/groups', timeout: 20000 }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        if (res.statusCode === 401) return resolve(null); // the company asks for sign-in: the server is answering
        try { const j = JSON.parse(body); if (j && (j.code === 'AUTH_REQUIRED' || j.code === 'TRIAL_EXPIRED')) return resolve(null); /* the server answered (sign-in is enforced, or the trial demo is over): the screen itself shows the sign-in / the 'free trial is over' popup */ /* sign-in is enforced: the server answered, the books are read after sign-in */ resolve(j.success && j.data.length ? null : j.error || 'The account groups are empty.'); } catch (e) { resolve(`Unexpected answer (${res.statusCode}) from the local server.`); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('No answer within 20 seconds.')));
    req.on('error', (e) => resolve(e.message));
  });
}
async function reportServerProblem() {
  logDesktop('[Electron] The server is not usable:', serverProblem);
  for (;;) {
    const { response } = await dialog.showMessageBox({ type: 'error', title: 'RRE Tally', message: 'RRE Tally could not start properly.',
      detail: serverProblem + '\n\nRRE Tally ' + app.getVersion() + '\n\nNothing has been deleted. Try again; if it stays, send the log file:\n' + logFilePath, buttons: ['Try again', 'Show the log file', 'Close'], defaultId: 0, cancelId: 2, noLink: true });
    if (response === 1) { shell.showItemInFolder(logFilePath); continue; }
    if (response === 0) app.relaunch();
    return app.exit(0);
  }
}

process.on('uncaughtException', (err) => {
  logDesktop('[FATAL UNCAUGHT]', err.stack || err.message);
});

process.on('unhandledRejection', (reason) => {
  logDesktop('[UNHANDLED REJECTION]', reason);
});

/**
 * A company whose books are missing or damaged, and which has a backup: the newest backup is offered BEFORE anything opens the file
 * (opening a missing database would create an empty one in its place). false = the person closed the program.
 */
async function offerBackupRecovery() {
  const backup = require('./core/companyBackup');
  let broken = [];
  try { broken = backup.findBrokenBooks(); } catch (e) { logDesktop('[Electron] Could not check the books: ' + e.message); return true; }
  for (const company of broken) {
    let found = [];
    try { found = backup.backupsFor(company); } catch (e) { logDesktop('[Electron] Could not list backups: ' + e.message); }
    if (!found.length) continue; // no backup: the older "set it aside" question below
    const name = company.name || 'Company ' + company.number;
    logDesktop(`[Electron] Books of "${name}" are ${company.problem}: ${company.file}`);
    for (;;) {
      const missing = company.problem === 'missing';
      const { response } = await dialog.showMessageBox({ type: 'error', title: 'RRE Tally',
        message: missing ? `The books of "${name}" are missing.` : `The books of "${name}" are damaged and cannot be opened.`,
        detail: company.file + '\n\nThe latest backup of this company is from ' + new Date(found[0].created_at).toLocaleString() + '.\nRRE Tally can check that backup and restore it. Entries saved after that date are not in it.'
          + (missing ? '' : '\n\nThe damaged file is kept, renamed to end in ".damaged-<date>". Nothing is deleted.'),
        buttons: ['Restore the latest backup', 'Show the folder', 'Close'], defaultId: 0, cancelId: 2, noLink: true });
      if (response === 1) { shell.openPath(path.dirname(company.file)); continue; }
      if (response !== 0) return false;
      try {
        const r = await backup.recoverBooks(company);
        logDesktop(`[Electron] Restored "${name}" from ${r.from.file}` + (r.kept ? `; the damaged file is kept as ${r.kept}` : ''));
        await dialog.showMessageBox({ type: 'info', title: 'RRE Tally', message: `"${name}" has been restored.`, buttons: ['Continue'],
          detail: 'From the backup of ' + new Date(r.from.created_at).toLocaleString() + '. Please check the Day Book for anything entered after that.' + (r.kept ? '\n\nThe damaged file was kept:\n' + r.kept : '') });
        break;
      } catch (e) {
        logDesktop('[Electron] Recovery failed: ' + e.message);
        dialog.showErrorBox('RRE Tally', 'The backup could not be restored: ' + e.message + '\n\nNothing has been deleted.');
        return false;
      }
    }
  }
  return true;
}

/** a damaged books file is offered to be set aside (renamed, never deleted) before the server opens anything. false = the person closed. */
function checkDamagedBooks() {
  const damaged = require('./desktop/damaged');
  const files = damaged.find(require('./core/paths').ROOT);
  if (!files.length) return true;
  logDesktop('[Electron] Damaged books file(s): ' + files.join(', '));
  for (;;) {
    const response = dialog.showMessageBoxSync({ type: 'error', title: 'RRE Tally', message: 'A books file is damaged and cannot be opened.',
      detail: files.join('\n') + '\n\nRRE Tally can set it aside and start. Nothing is deleted: the file is only renamed to end in ".damaged-<date>", in the same folder. That company then starts empty, and you can restore a backup from the Data screen (Alt+Y).',
      buttons: ['Set it aside and start', 'Show the file', 'Close'], defaultId: 0, cancelId: 2, noLink: true });
    if (response === 1) { shell.showItemInFolder(files[0]); continue; }
    if (response !== 0) return false;
    try { logDesktop('[Electron] Set aside: ' + damaged.setAside(files).join(', ')); } catch (e) {
      logDesktop('[Electron] Could not set aside: ' + e.message);
      dialog.showErrorBox('RRE Tally', 'The damaged file could not be renamed: ' + e.message);
      return false;
    }
    return true;
  }
}

/** the port ranges Windows keeps for itself, written to the log (reading them needs no administrator rights) */
function logPortRules() {
  require('child_process').execFile('netsh', ['int', 'ipv4', 'show', 'excludedportrange', 'protocol=tcp'], { windowsHide: true, timeout: 10000 },
    (err, out) => logDesktop('[Electron] Windows excluded port ranges:', err ? err.message : out.trim()));
}

async function startBackendServer() {
  logDesktop('[Electron] Initializing in-process backend server on loopback 127.0.0.1...');
  try {
    // a HOST or PORT setting that some other software left in Windows must not decide where the installed program listens
    if (app.isPackaged) { delete process.env.HOST; delete process.env.PORT; }
    logDesktop(`[Electron] version=${app.getVersion()} pid=${process.pid} exe=${process.execPath} cwd=${process.cwd()}`);
    const backend = require('./server.js');
    serverInfo = await backend.startServer(4000, '127.0.0.1', { pipeFallback: true });
    if (serverInfo.port) process.env.PORT = String(serverInfo.port); // another copy may hold 4000: the inventory module must come back to this one
    if (serverInfo.pipe) {
      require('./desktop/pipeBridge').install(protocol, net, serverInfo.pipe);
      logPortRules(); // why no port could be used, for whoever reads the log
    }
    serverProblem = serverInfo.error || serverInfo.dbError || await checkServer(serverInfo);
    logDesktop(serverInfo.pipe ? '[Electron] Backend server is active through a local pipe (no network port).' : `[Electron] Backend server is active at http://${serverInfo.host}:${serverInfo.port}`);
  } catch (err) {
    logDesktop('[Electron] Backend startup failed:', err.stack || err.message);
    serverProblem = err.message;
  }
}

/** the loading screen: up from the first moment until the program's screen is ready */
let splashWindow = null;
async function openSplash() {
  splashWindow = new BrowserWindow({ width: 420, height: 280, frame: false, resizable: false, maximizable: false, fullscreenable: false, center: true, show: false,
    title: 'RRE Entries', icon: path.join(__dirname, 'rre_icon.ico'), backgroundColor: '#0a192f', webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  splashWindow.on('closed', () => { splashWindow = null; });
  try {
    await splashWindow.loadFile(path.join(__dirname, 'desktop', 'splash.html'));
    splashWindow.show();
  } catch (e) { logDesktop('[Electron] Could not show the loading screen: ' + e.message); }
}
function closeSplash() {
  if (splashWindow && !splashWindow.isDestroyed()) splashWindow.destroy();
  splashWindow = null;
}

/**
 * The window stays hidden until the screen has stopped loading for a moment: on start the program may still move on to the sign-in
 * page, and showing each step looked like a glitch. Shown after 20 seconds whatever happens.
 */
function revealWhenSettled(win) {
  let timer = null;
  const reveal = () => {
    clearTimeout(timer); clearTimeout(limit);
    if (!win.isDestroyed() && !win.isVisible()) { win.show(); win.focus(); }
    closeSplash();
  };
  const limit = setTimeout(reveal, 20000);
  win.webContents.on('did-start-loading', () => clearTimeout(timer));
  win.webContents.on('did-stop-loading', () => { clearTimeout(timer); if (!win.isVisible()) timer = setTimeout(reveal, 900); });
  win.on('closed', () => { clearTimeout(timer); clearTimeout(limit); });
  return reveal;
}

async function createWindow() {
  logDesktop('[Electron] Creating application window...');
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 820,
    minWidth: 1024,
    minHeight: 700,
    title: 'RRE Entries',
    icon: path.join(__dirname, 'rre_icon.ico'),
    backgroundColor: '#0a192f',
    show: false, // shown by revealWhenSettled, the loading screen is up until then
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      spellcheck: false
    },
    autoHideMenuBar: false
  });
  try { mainWindow.maximize(); } catch (e) { /* the window keeps its normal size */ } // opens filling the screen (taskbar and window controls stay); Ctrl+Shift+F is full screen

  // Native application menu
  const menuTemplate = [
    {
      label: 'Gateway',
      submenu: [
        {
          label: 'Main Gateway (Esc)',
          accelerator: 'Esc',
          click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.showGateway && window.showGateway(); if(window.closeModal) window.closeModal();')
        },
        {
          label: 'Toggle Modern Dashboard (Alt+D)',
          accelerator: 'Alt+D',
          click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.toggleDashboard && window.toggleDashboard()')
        },
        { type: 'separator' },
        {
          label: 'Alter Company Profile (F3)',
          accelerator: 'F3',
          click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.openAlterCompany ? window.openAlterCompany() : window.openModal("alterCompanyModal")')
        },
        ...(process.env.RRE_ENFORCE_AUTH === '1' ? [{
          label: 'Users and Passwords',
          accelerator: 'Alt+K',
          click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.openUserManagement && window.openUserManagement()')
        }] : []),
        {
          label: 'Start Clean Slate (₹0 Books)',
          click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.startCleanSlate && window.startCleanSlate()')
        },
        { type: 'separator' },
        {
          label: 'Export Compatible XML (Alt+E)',
          accelerator: 'Alt+E',
          click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.exportTallyXml && window.exportTallyXml()')
        },
        { type: 'separator' },
        {
          label: 'Exit RRE Entries',
          accelerator: 'Ctrl+Q',
          click: () => app.quit()
        }
      ]
    },
    {
      label: 'Vouchers',
      submenu: [
        { label: 'Contra (F4)', accelerator: 'F4', click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.openVoucherScreen && window.openVoucherScreen("Contra")') },
        { label: 'Payment (F5)', accelerator: 'F5', click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.openVoucherScreen && window.openVoucherScreen("Payment")') },
        { label: 'Receipt (F6)', accelerator: 'F6', click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.openVoucherScreen && window.openVoucherScreen("Receipt")') },
        { label: 'Journal (F7)', accelerator: 'F7', click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.openVoucherScreen && window.openVoucherScreen("Journal")') },
        { label: 'Sales (F8)', accelerator: 'F8', click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.openVoucherScreen && window.openVoucherScreen("Sales")') },
        { label: 'Purchase (F9)', accelerator: 'F9', click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.openVoucherScreen && window.openVoucherScreen("Purchase")') },
        { type: 'separator' },
        { label: 'Debit Note (Alt+F5)', accelerator: 'Alt+F5', click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.openVoucherScreen && window.openVoucherScreen("Debit Note")') },
        { label: 'Credit Note (Alt+F6)', accelerator: 'Alt+F6', click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.openVoucherScreen && window.openVoucherScreen("Credit Note")') }
      ]
    },
    {
      label: 'Reports',
      submenu: [
        { label: 'Balance Sheet (B)', click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.openReport && window.openReport("balance-sheet")') },
        { label: 'Profit & Loss (P)', click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.openReport && window.openReport("profit-loss")') },
        { label: 'Trial Balance (T)', click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.openReport && window.openReport("trial-balance")') },
        { label: 'Stock Summary (S)', click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.openReport && window.openReport("stock-summary")') },
        { label: 'Day Book (D)', click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.openReport && window.openReport("day-book")') },
        { label: 'Ratio Analysis (R)', click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.openReport && window.openReport("ratio-analysis")') },
        { label: 'GST Portal (G)', click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.openReport && window.openReport("gst-portal")') },
        { label: 'Outstandings (O)', click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.openReport && window.openReport("outstandings")') },
        { label: 'Bank Reconciliation (K)', click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.openReport && window.openReport("brs")') },
        { type: 'separator' },
        { label: 'Quotations & Follow-ups (E)', click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.openQuotations && window.openQuotations()') },
        { label: 'New Quotation (Alt+N)', click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.openQuotationEditor && window.openQuotationEditor()') },
        { label: 'Report Center — PDF / CSV (G)', click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.openReportCenter && window.openReportCenter()') }
      ]
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Theme & Appearance (Alt+T)',
          accelerator: 'Alt+T',
          click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.openThemeSelectorModal && window.openThemeSelectorModal()')
        },
        {
          label: 'Cycle Next Color Palette',
          click: () => mainWindow && mainWindow.webContents.executeJavaScript('window.cycleNextTheme && window.cycleNextTheme()')
        },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'forceReload' },
        {
          label: 'Toggle Developer Tools',
          accelerator: 'F12',
          click: () => mainWindow && mainWindow.webContents.toggleDevTools()
        },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen', accelerator: 'Ctrl+Shift+F' } // F11 belongs to the application (Features), not to full screen
      ]
    },
    {
      label: 'Connection',
      submenu: [
        { label: remoteUrl ? 'Connected to ' + remoteUrl : localFallback ? 'This computer only (server not reachable)' : 'Books on this computer only', enabled: false },
        { type: 'separator' },
        { label: 'Connect to a server…', click: () => openConnectWindow(false) },
        { label: 'Use this computer only', enabled: !!(remoteUrl || connection.readServerUrl(logDir)), click: () => useThisComputerOnly() }
      ]
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'Check for Updates...',
          click: () => {
            mainWindow && mainWindow.webContents.executeJavaScript('window.openHelpModal && window.openHelpModal(); setTimeout(() => window.checkForUpdates && window.checkForUpdates(), 300);');
          }
        },
        { type: 'separator' },
        {
          label: 'About RRE Entries',
          click: () => {
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: 'About RRE Entries',
              message: 'RRE Entries (V5 Edition) — Enterprise Suite',
              detail: 'RRE Entries (V5 Edition)\n' + (remoteUrl ? 'Mode: connected to ' + remoteUrl + '\nData Storage: the server\'s central database' : 'Mode: this computer (works offline)\nData Storage: Local PC SQLite (company.db)') + '\nCompany No: 100000 | Tamil Nadu (33)\nXML Data Sync Port: 9000 (Open Interoperability)\nFull double-entry integrity & Indian GST statutory compliance.\n\nLegal Notice: Tally, TallyPrime, and Tally.ERP 9 are registered trademarks of Tally Solutions Pvt. Ltd. RRE Entries is an independent product developed by RRE and is not affiliated with or endorsed by Tally Solutions Pvt. Ltd.'
            });
          }
        },
        {
          label: 'Open Company Data Folder (Local PC)',
          click: () => {
            const dataDir = require('./core/paths').ROOT; // wherever this copy keeps its books
            shell.openPath(dataDir);
          }
        },
        {
          label: 'View Desktop Runtime Log',
          click: () => {
            shell.openPath(logFilePath);
          }
        }
      ]
    }
  ];

  const menu = Menu.buildFromTemplate(menuTemplate);
  Menu.setApplicationMenu(menu);

  const targetUrl = remoteUrl || (serverInfo.pipe ? require('./desktop/pipeBridge').ORIGIN : `http://${serverInfo.host}:${serverInfo.port}`);
  mainWindow.setTitle(remoteUrl ? `RRE Entries — ${new URL(remoteUrl).host}` : localFallback ? 'RRE Entries — this computer only (server not reachable)' : 'RRE Entries');
  const sameOrigin = (u) => { try { return new URL(u).origin === new URL(targetUrl).origin; } catch (e) { return false; } };
  mainWindow.webContents.on('will-navigate', (e, u) => { if (!sameOrigin(u) && !u.startsWith('file:')) { e.preventDefault(); shell.openExternal(u); } });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // Company menu > Connect / Disconnect / Browser Access: native windows, so the page itself gets no new powers
    if (sameOrigin(url) && url.endsWith('#rre-connect')) { openConnectWindow(false); return { action: 'deny' }; }
    if (sameOrigin(url) && url.endsWith('#rre-disconnect')) { useThisComputerOnly(); return { action: 'deny' }; }
    if (sameOrigin(url) && url.endsWith('#rre-browser')) { shell.openExternal(url.split('#')[0]); return { action: 'deny' }; }
    if (sameOrigin(url)) return { action: 'allow' }; shell.openExternal(url); return { action: 'deny' }; });
  let loadRetries = 0;
  const reveal = revealWhenSettled(mainWindow);

  // Auto-retry UI load on slow initial cold boot (up to 4 retries, then fallback to local file)
  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, url, isMainFrame) => {
    // -3 (aborted) is not a failure: the page moved on by itself (to the sign-in page). Reloading it then made the screen jump back and forth.
    if (errorCode === -3 || isMainFrame === false) return;
    logDesktop(`[Electron] UI load did-fail-load (${errorCode}: ${errorDescription}), attempt ${loadRetries + 1}`);
    if (loadRetries < 4) {
      loadRetries++;
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          logDesktop(`[Electron] Retrying loadURL(${targetUrl})...`);
          mainWindow.loadURL(targetUrl);
        }
      }, 1000);
    } else if (remoteUrl) {
      logDesktop('[Electron] The server stopped answering.');
      reveal();
      dialog.showMessageBox(mainWindow, { type: 'warning', title: 'Server not reachable', message: 'The server ' + remoteUrl + ' is not answering.', detail: 'Check the internet connection, then use View > Reload. Nothing was saved on this computer.' });
    } else {
      // (the page used to be opened from the file instead: it looked like the program but had no data at all)
      serverProblem = `The screen could not be loaded: ${errorDescription} (${errorCode}).`;
      reportServerProblem();
    }
  });

  mainWindow.webContents.on('did-finish-load', () => {
    logDesktop('[Electron] UI loaded successfully!');
  });

  mainWindow.webContents.on('console-message', (event, level, message, line, sourceId) => {
    if (level >= 2) {
      logDesktop(`[Renderer Console] ${message} (${sourceId}:${line})`);
    }
  });

  mainWindow.webContents.on('render-process-gone', (event, details) => {
    logDesktop('[Electron] Renderer process terminated:', details);
  });

  logDesktop(`[Electron] Loading target URL: ${targetUrl}`);
  mainWindow.loadURL(targetUrl);

  mainWindow.on('closed', () => {
    logDesktop('[Electron] mainWindow closed.');
    mainWindow = null;
  });
}

async function useThisComputerOnly() {
  const saved = !!(remoteUrl || connection.readServerUrl(logDir));
  const { response } = await dialog.showMessageBox(mainWindow, saved
    ? { type: 'question', buttons: ['Use this computer', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true, message: 'Stop using the server and open the books kept on this computer?', detail: 'Nothing on the server is changed. RRE restarts.' }
    : { type: 'info', buttons: ['OK'], message: 'Not connected to a server.', detail: 'The books on this computer are open.' });
  if (saved && response === 0) { connection.saveServerUrl(logDir, null); app.relaunch(); app.exit(0); }
}

let connectWindow = null;
/** the "Connect to a server" window (desktop/connect.html). startup: no main window behind it yet (quit when it is closed unsaved) */
function openConnectWindow(startup) {
  return new Promise((resolve) => {
    if (connectWindow && !connectWindow.isDestroyed()) { connectWindow.focus(); return resolve(); }
    connectWindow = new BrowserWindow({ width: 560, height: 430, resizable: false, minimizable: false, maximizable: false, title: 'Connect to a server',
      parent: startup ? undefined : mainWindow || undefined, modal: !startup && !!mainWindow, backgroundColor: '#0a192f', autoHideMenuBar: true,
      icon: path.join(__dirname, 'rre_icon.ico'), webPreferences: { preload: path.join(__dirname, 'desktop', 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
    connectWindow.setMenu(null);
    connectWindow.loadFile(path.join(__dirname, 'desktop', 'connect.html'));
    connectWindow.on('closed', () => { connectWindow = null; if (startup && !mainWindow) app.quit(); resolve(); });
  });
}
function registerConnectionIpc() {
  ipcMain.handle('rre:get-connection', () => ({ server_url: remoteUrl || connection.readServerUrl(logDir) || null }));
  ipcMain.handle('rre:test-server', (e, url) => connection.probeServer(url));
  ipcMain.handle('rre:save-server', async (e, url) => {
    if (url) { const r = await connection.probeServer(url); if (!r.ok) return r; connection.saveServerUrl(logDir, r.url); logDesktop('[Electron] Server saved: ' + r.url); }
    else { connection.saveServerUrl(logDir, null); logDesktop('[Electron] Server removed: this computer only'); }
    app.relaunch(); app.exit(0);
    return { ok: true };
  });
}

// Single instance lock
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  logDesktop('[Electron] Another instance already running. Exiting secondary instance.');
  app.quit();
} else {
  app.on('second-instance', () => {
    logDesktop('[Electron] Second instance requested. Focusing existing window.');
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    logDesktop('[Electron] App ready event fired.');
    if (insideZip) {
      dialog.showMessageBoxSync({ type: 'error', title: 'RRE Tally', message: 'Extract the ZIP first', detail: 'Right-click the ZIP file, choose "Extract All", then open "RRE Tally.exe" from the extracted folder.' });
      return app.exit(0);
    }
    registerConnectionIpc();
    await openSplash();
    const saved = connection.readServerUrl(logDir);
    if (saved) {
      // connected to a server: its books, not this computer's (the local server and database are not started)
      for (;;) {
        logDesktop('[Electron] Checking the server ' + saved + ' ...');
        const r = await connection.probeServer(saved);
        if (r.ok) { remoteUrl = r.url; logDesktop('[Electron] Using the server ' + r.url); break; }
        logDesktop('[Electron] Server not reachable: ' + r.error);
        const { response } = await dialog.showMessageBox({ type: 'warning', title: 'Server not reachable', message: 'RRE cannot reach your server.',
          detail: r.error + '\n\nRetry, choose another server, or open the books kept on THIS computer for now (they are separate from the server\'s).',
          buttons: ['Retry', 'Change server…', 'Use this computer for now', 'Quit'], defaultId: 0, cancelId: 3, noLink: true });
        if (response === 0) continue;
        if (response === 1) { const done = openConnectWindow(true); closeSplash(); await done; return; }
        if (response === 2) { localFallback = true; break; }
        app.quit(); return;
      }
    }
    if (!remoteUrl && !(await offerBackupRecovery())) return app.exit(0);
    if (!remoteUrl && !checkDamagedBooks()) return app.exit(0);
    if (!remoteUrl) await startBackendServer();
    if (serverProblem) return reportServerProblem();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  // closing normally: the open company is backed up if anything changed, and the "running" marker is removed
  let closing = false;
  app.on('before-quit', (event) => {
    logDesktop('[Electron] before-quit event fired.');
    if (closing || remoteUrl || serverProblem) return;
    closing = true;
    event.preventDefault();
    const work = Promise.resolve().then(() => require('./core/companyBackup').endSession());
    Promise.race([work, new Promise((r) => setTimeout(r, 30000))])
      .catch((e) => logDesktop('[Electron] Backup on close: ' + e.message))
      .finally(() => app.quit());
  });

  app.on('window-all-closed', () => {
    logDesktop('[Electron] window-all-closed event fired. Quitting application.');
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
