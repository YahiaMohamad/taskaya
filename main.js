const { app, BrowserWindow, ipcMain, shell, dialog, Menu, Tray, nativeImage, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');

if (!app.requestSingleInstanceLock()) { app.quit(); }

const dataDir = app.getPath('userData');
const dataFile = path.join(dataDir, 'taskaya-data.json');
const backupDir = path.join(dataDir, 'backups');
const stateFile = path.join(dataDir, 'window-state.json');
let win = null;
let tray = null;
let quitting = false;
let prefs = { closeToTray: true, openAtLogin: false, quickKey: 'CommandOrControl+Alt+N' };
let activeKey = null;
function registerQuickKey() {
  if (activeKey === (prefs.quickKey || '')) return;
  if (activeKey) globalShortcut.unregister(activeKey);
  activeKey = null;
  if (!prefs.quickKey) return;
  let ok = false;
  try { ok = globalShortcut.register(prefs.quickKey, () => { showWin(); win && win.webContents.send('quick-add'); }); } catch { ok = false; }
  if (ok) activeKey = prefs.quickKey; else if (win) win.webContents.send('quick-key-failed', prefs.quickKey);
}
app.setAppUserModelId('app.taskaya.notes');

function showWin() { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
function trayMenu() {
  if (!tray) return;
  const en = prefs.lang === 'en';
  tray.setToolTip(en ? 'Taskaya' : 'تاسكاية');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: en ? 'Open Taskaya' : 'فتح تاسكاية', click: showWin },
    { type: 'separator' },
    { label: en ? 'Quit' : 'خروج', click: () => { quitting = true; app.quit(); } }
  ]));
}
function ensureTray() {
  if (tray || !prefs.closeToTray) return;
  const img = nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.png')).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  trayMenu();
  tray.on('click', showWin);
}
ipcMain.on('prefs', (_e, p) => {
  prefs = { ...prefs, ...p };
  registerQuickKey();
  if (prefs.closeToTray) { ensureTray(); trayMenu(); } else if (tray) { tray.destroy(); tray = null; }
  if (app.isPackaged) { try { app.setLoginItemSettings({ openAtLogin: !!prefs.openAtLogin, args: ['--hidden'] }); } catch { /* ignore */ } }
});
ipcMain.on('focus', showWin);
ipcMain.handle('version', () => app.getVersion());
ipcMain.on('open-url', (_e, url) => { if (/^https:\/\/(github\.com|objects\.githubusercontent\.com)\//.test(String(url))) shell.openExternal(url); });
ipcMain.on('flash', () => { if (win && !win.isFocused()) win.flashFrame(true); });

function writeAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, file);
}

function dailyBackup(content) {
  try {
    fs.mkdirSync(backupDir, { recursive: true });
    const d = new Date();
    const name = `taskaya-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.json`;
    fs.writeFileSync(path.join(backupDir, name), content, 'utf8');
    const files = fs.readdirSync(backupDir).filter(f => f.startsWith('taskaya-')).sort();
    while (files.length > 30) fs.unlinkSync(path.join(backupDir, files.shift()));
  } catch (e) { console.error('backup failed', e); }
}

function save(content) {
  if (typeof content !== 'string' || !content.startsWith('{')) return false;
  writeAtomic(dataFile, content);
  dailyBackup(content);
  return true;
}

ipcMain.handle('load', () => {
  try { return fs.existsSync(dataFile) ? fs.readFileSync(dataFile, 'utf8') : null; }
  catch (e) { console.error(e); return null; }
});
ipcMain.handle('save', (_e, content) => save(content));
ipcMain.on('save-sync', (e, content) => { try { e.returnValue = save(content); } catch { e.returnValue = false; } });
ipcMain.handle('open-data', () => shell.openPath(dataDir));
ipcMain.handle('export', async (_e, name, content) => {
  const ext = path.extname(name).slice(1) || 'txt';
  const r = await dialog.showSaveDialog(win, { defaultPath: name, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
  if (r.canceled || !r.filePath) return false;
  fs.writeFileSync(r.filePath, ext === 'txt' ? '\ufeff' + content : content, 'utf8');
  return true;
});

function loadBounds() {
  try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return { width: 1100, height: 780 }; }
}

function createWindow() {
  const b = loadBounds();
  win = new BrowserWindow({
    ...b,
    minWidth: 420, minHeight: 360,
    title: 'Taskaya',
    backgroundColor: '#f6f5f2',
    show: !process.argv.includes('--hidden'),
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, spellcheck: false }
  });
  if (b.maximized) win.maximize();
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  const keep = () => {
    try { writeAtomic(stateFile, JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() })); } catch { /* ignore */ }
  };
  win.on('close', e => {
    keep();
    if (prefs.closeToTray && !quitting) { e.preventDefault(); win.hide(); }
  });
  win.on('focus', () => win.flashFrame(false));
  if (process.argv.includes('--hidden')) win.once('ready-to-show', () => win.hide());
}

// minimal menu so zoom / devtools shortcuts keep working without a visible menu bar
Menu.setApplicationMenu(Menu.buildFromTemplate([
  { label: 'View', submenu: [{ role: 'zoomIn', accelerator: 'CmdOrCtrl+=' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { role: 'togglefullscreen' }, { role: 'toggleDevTools', accelerator: 'F12' }] },
  { label: 'Edit', submenu: [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] }
]));

app.on('second-instance', showWin);
app.on('before-quit', () => { quitting = true; });
app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => globalShortcut.unregisterAll());
