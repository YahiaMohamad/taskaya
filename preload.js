const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  load: () => ipcRenderer.invoke('load'),
  save: json => ipcRenderer.invoke('save', json),
  saveSync: json => ipcRenderer.sendSync('save-sync', json),
  openDataFolder: () => ipcRenderer.invoke('open-data'),
  exportFile: (name, content) => ipcRenderer.invoke('export', name, content),
  setPrefs: prefs => ipcRenderer.send('prefs', prefs),
  focus: () => ipcRenderer.send('focus'),
  flash: () => ipcRenderer.send('flash'),
  onQuickAdd: cb => ipcRenderer.on('quick-add', () => cb()),
  onQuickKeyFailed: cb => ipcRenderer.on('quick-key-failed', (_e, k) => cb(k))
});
