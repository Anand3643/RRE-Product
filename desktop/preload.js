// Bridge for the "Connect to a server" window only: three calls, nothing else of the main process is exposed.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('rreDesktop', {
  getConnection: () => ipcRenderer.invoke('rre:get-connection'),
  testServer: (url) => ipcRenderer.invoke('rre:test-server', String(url || '')),
  saveServer: (url) => ipcRenderer.invoke('rre:save-server', String(url || ''))
});
