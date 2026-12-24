// ========================================================
// PDF Engine — renders document HTML to a real PDF using:
//   1. Electron's bundled Chromium (desktop app), or
//   2. Headless Chromium / Chrome / Edge via CDP (web server / Docker).
// Calls are serialised and JS is disabled inside the rendered document.
// ========================================================
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { spawn } = require('child_process');

let cachedChrome = undefined;

function findBrowser() {
  if (cachedChrome !== undefined) return cachedChrome;
  const candidates = [
    process.env.RRE_CHROME_PATH,
    process.env.PUPPETEER_EXECUTABLE_PATH,
    process.env.CHROME_PATH
  ];
  if (process.platform === 'linux') {
    candidates.push('/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable');
  } else if (process.platform === 'win32') {
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
    candidates.push(
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe') : null,
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
    );
  }
  cachedChrome = candidates.find((p) => p && fs.existsSync(p)) || null;
  return cachedChrome;
}

function isElectronReady() {
  if (!process.versions.electron) return false;
  try {
    const { app } = require('electron');
    return !!(app && app.isReady && app.isReady());
  } catch (e) {
    return false;
  }
}

function isPdfAvailable() {
  if (process.env.RRE_DISABLE_PDF === '1') return false;
  if (isElectronReady()) return true;
  if (process.versions.electron) return false;
  return !!findBrowser();
}

let queue = Promise.resolve();

/** Serialised so we never spin up several hidden renderers at once. */
async function htmlToPdf(html, { landscape = false } = {}) {
  try { html = await require('./printDesign').apply(html, ''); } catch (e) { /* the document prints without the company's print design */ }
  const job = queue.then(() => (isElectronReady() ? renderElectronPdf(html, landscape) : renderBrowserPdf(html, landscape)));
  queue = job.catch(() => {});
  return job;
}

async function renderElectronPdf(html, landscape) {
  const { BrowserWindow } = require('electron');
  const tmp = path.join(os.tmpdir(), `rre-doc-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.html`);
  fs.writeFileSync(tmp, html, 'utf8');
  const win = new BrowserWindow({
    show: false,
    width: 900,
    height: 1200,
    webPreferences: { javascript: false, nodeIntegration: false, contextIsolation: true, sandbox: true }
  });
  try {
    await win.loadFile(tmp);
    return await win.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      landscape,
      margins: { marginType: 'none' },
      preferCSSPageSize: true
    });
  } finally {
    if (!win.isDestroyed()) win.destroy();
    fs.unlink(tmp, () => {});
  }
}

// ------------------------------------------------------------------ Headless Chromium / Edge via CDP
let browserState = null;

function killBrowser() {
  if (!browserState) return;
  const st = browserState;
  browserState = null;
  clearTimeout(st.idleTimer);
  try { st.ws && st.ws.close(); } catch (e) {}
  try { st.proc && st.proc.kill(); } catch (e) {}
  try { fs.rmSync(st.userDataDir, { recursive: true, force: true }); } catch (e) {}
}
process.once('exit', killBrowser);

function connectCdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();
    const waiters = new Map();
    const timer = setTimeout(() => reject(new Error('Chromium DevTools connection timed out.')), 15000);
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(client); });
    ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Chromium DevTools socket error.')); });
    ws.addEventListener('close', () => {
      for (const p of pending.values()) p.reject(new Error('Chromium closed unexpectedly.'));
      pending.clear();
      for (const w of waiters.values()) w.forEach((fn) => fn(null, true));
      waiters.clear();
    });
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch (e) { return; }
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id); pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || 'CDP error'));
        else p.resolve(msg.result);
      } else if (msg.method) {
        const key = `${msg.sessionId || ''}:${msg.method}`;
        const list = waiters.get(key);
        if (list) { waiters.delete(key); list.forEach((fn) => fn(msg.params)); }
      }
    });
    const client = {
      ws,
      send(method, params = {}, sessionId = undefined) {
        const id = nextId++;
        const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
        return new Promise((res, rej) => {
          pending.set(id, { resolve: res, reject: rej });
          ws.send(JSON.stringify(payload));
        });
      },
      waitFor(method, sessionId = '', timeoutMs = 15000) {
        const key = `${sessionId || ''}:${method}`;
        return new Promise((res, rej) => {
          const t = setTimeout(() => {
            const list = waiters.get(key);
            if (list) waiters.set(key, list.filter((x) => x !== cb));
            rej(new Error(`Timed out waiting for ${method}`));
          }, timeoutMs);
          const cb = (params, closed) => {
            clearTimeout(t);
            if (closed) rej(new Error('Chromium closed while rendering PDF.'));
            else res(params);
          };
          if (!waiters.has(key)) waiters.set(key, []);
          waiters.get(key).push(cb);
        });
      }
    };
  });
}

async function ensureBrowser() {
  if (browserState && browserState.proc && browserState.proc.exitCode === null && browserState.ws && browserState.ws.readyState === 1) {
    clearTimeout(browserState.idleTimer);
    return browserState;
  }
  killBrowser();
  const exe = findBrowser();
  if (!exe) throw new Error('No Chromium/Chrome/Edge browser found for PDF rendering.');
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rre-chrome-'));
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank'
  ];
  const proc = spawn(exe, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error('Timed out starting headless Chromium. ' + stderr.slice(-300))), 15000);
    proc.stderr.on('data', (chunk) => {
      stderr += String(chunk);
      const m = /DevTools listening on (ws:\/\/[^\s\r\n]+)/.exec(stderr);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Headless Chromium exited (${code}). ${stderr.slice(-300)}`));
    });
  }).catch((err) => {
    try { proc.kill(); } catch (e) {}
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (e) {}
    throw err;
  });
  const cdp = await connectCdp(wsUrl);
  browserState = { proc, userDataDir, ws: cdp.ws, cdp, idleTimer: null };
  proc.once('exit', () => { if (browserState && browserState.proc === proc) killBrowser(); });
  return browserState;
}

async function renderBrowserPdf(html, landscape) {
  const tmp = path.join(os.tmpdir(), `rre-doc-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.html`);
  fs.writeFileSync(tmp, html, 'utf8');
  let st = await ensureBrowser();
  let targetId = null;
  try {
    const { cdp } = st;
    ({ targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' }));
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Emulation.setScriptExecutionDisabled', { value: true }, sessionId);
    const loaded = cdp.waitFor('Page.loadEventFired', sessionId, 20000);
    await cdp.send('Page.navigate', { url: pathToFileURL(tmp).href }, sessionId);
    await loaded;
    await cdp.send('Emulation.setEmulatedMedia', { media: 'print' }, sessionId).catch(() => {});
    const { data } = await cdp.send('Page.printToPDF', {
      printBackground: true,
      landscape: !!landscape,
      paperWidth: 8.27,
      paperHeight: 11.69,
      marginTop: 0,
      marginBottom: 0,
      marginLeft: 0,
      marginRight: 0,
      preferCSSPageSize: true
    }, sessionId);
    return Buffer.from(data, 'base64');
  } finally {
    if (targetId && st && st.cdp && st.ws.readyState === 1) {
      await st.cdp.send('Target.closeTarget', { targetId }).catch(() => {});
    }
    if (browserState === st && st) {
      clearTimeout(st.idleTimer);
      st.idleTimer = setTimeout(killBrowser, 120000);
      if (st.idleTimer.unref) st.idleTimer.unref();
    }
    fs.unlink(tmp, () => {});
  }
}

module.exports = { htmlToPdf, isPdfAvailable };
