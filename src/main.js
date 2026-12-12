'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, Notification, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');
const E = require('./encoder');

const ffmpeg = E.binPath('ffmpeg', process.resourcesPath);
const ffprobe = E.binPath('ffprobe', process.resourcesPath);

const DEFAULTS = {
  preset: 'boost', shortSide: 1440, bitrate: 30, encoder: 'auto', sharpen: false, hdrToSdr: true, twoPass: true,
  look: 'glass', material: 'none', accent: 'blue', destDir: '', notify: true,
};
let settingsFile, settings = { ...DEFAULTS };
function loadSettings() {
  settingsFile = path.join(app.getPath('userData'), 'settings.json');
  try { settings = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')) }; } catch {}
}
function saveSettings() {
  try { fs.mkdirSync(path.dirname(settingsFile), { recursive: true }); fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2)); } catch {}
}

let win, encoders = { nvenc: false, hevcNvenc: false, x264: true, zscale: false };
const jobs = new Map();

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

function createWindow() {
  const iconPath = path.join(__dirname, '..', 'build', 'icon.png');
  win = new BrowserWindow({
    width: 1080, height: 700, minWidth: 880, minHeight: 560,
    frame: false, show: false, backgroundColor: '#0a101d', title: 'SwiftQL',
    icon: fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : undefined,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.on('maximize', () => win.webContents.send('win:state', { maximized: true }));
  win.on('unmaximize', () => win.webContents.send('win:state', { maximized: false }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('close', (e) => {
    if (jobs.size && !win.__forceClose) {
      e.preventDefault();
      const r = dialog.showMessageBoxSync(win, {
        type: 'question', buttons: ['Keep converting', 'Quit and cancel'], defaultId: 0, cancelId: 0,
        title: 'SwiftQL', message: 'A conversion is still running.', detail: 'Quitting will cancel it and delete the partial file.',
      });
      if (r === 1) { for (const j of jobs.values()) j.cancel(); win.__forceClose = true; win.close(); }
    }
  });
}

function applyMaterial(m) {
  if (!win || process.platform !== 'win32') return;
  try { win.setBackgroundMaterial(m === 'mica' || m === 'acrylic' ? m : 'none'); } catch {}
  win.setBackgroundColor(m === 'none' ? '#0a101d' : '#00000000');
}

app.whenReady().then(async () => {
  loadSettings();
  createWindow();
  applyMaterial(settings.material);
  encoders = await E.detectEncoders(ffmpeg);
  win.webContents.send('encoders', encoders);
});
app.on('window-all-closed', () => app.quit());

const VIDEO_EXT = /\.(mp4|mov|m4v|mkv|webm|avi|wmv|flv|mpg|mpeg|mts|m2ts|3gp|ts)$/i;
ipcMain.handle('init', () => ({ settings, encoders, platform: process.platform, version: app.getVersion() }));
ipcMain.handle('settings:set', (_e, patch) => {
  settings = { ...settings, ...patch }; saveSettings();
  if ('material' in patch) applyMaterial(settings.material);
  return settings;
});
ipcMain.handle('pick:files', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Add videos', properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Videos', extensions: ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'wmv', 'flv', 'mpg', 'mpeg', 'mts', 'm2ts', '3gp', 'ts'] }, { name: 'All files', extensions: ['*'] }] });
  return r.canceled ? [] : r.filePaths;
});
ipcMain.handle('pick:folder', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose output folder', properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('probe', async (_e, file) => {
  try { return { ok: true, info: await E.probe(ffprobe, file) }; } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('thumb', (_e, file, dur) => E.thumbnail(ffmpeg, file, dur));
ipcMain.handle('isVideo', (_e, file) => VIDEO_EXT.test(file));

ipcMain.handle('encode', async (_e, { id, input, info, opts }) => {
  const destDir = settings.destDir && fs.existsSync(settings.destDir) ? settings.destDir : path.dirname(input);
  const attempt = (o) => {
    const job = E.encode(ffmpeg, { input, destDir, info, opts: o }, (p) => win?.webContents.send('encode:progress', { id, ...p }));
    jobs.set(id, job);
    return job.promise;
  };
  try {
    let o = { ...opts }, note = '';
    if (o.encoder === 'auto') o.encoder = encoders.nvenc ? 'h264_nvenc' : 'libx264';
    if (o.encoder === 'h264_nvenc' && !encoders.nvenc) o.encoder = 'libx264';
    if (o.encoder === 'hevc_nvenc' && !encoders.hevcNvenc) o.encoder = 'libx264';
    if (o.hdrToSdr && !(info.hdr && encoders.zscale)) o.hdrToSdr = false;
    let res;
    try { res = await attempt(o); }
    catch (e) {
      if (e.cancelled || !/nvenc/.test(o.encoder)) throw e;
      note = 'GPU encoder failed, used CPU instead.';
      o = { ...o, encoder: 'libx264' };
      res = await attempt(o);
    }
    jobs.delete(id);
    if (settings.notify && Notification.isSupported() && !win.isFocused()) {
      new Notification({ title: 'SwiftQL', body: `${path.basename(res.output)} is ready.` }).show();
    }
    return { ok: true, output: res.output, size: res.size, encoder: o.encoder, note };
  } catch (e) {
    jobs.delete(id);
    return { ok: false, cancelled: !!e.cancelled, error: e.message, log: e.log || '' };
  }
});
ipcMain.handle('encode:cancel', (_e, id) => { jobs.get(id)?.cancel(); });
ipcMain.handle('show', (_e, file) => shell.showItemInFolder(file));
ipcMain.handle('open', (_e, file) => shell.openPath(file));
ipcMain.handle('exists', (_e, file) => fs.existsSync(file));
ipcMain.on('win', (_e, action) => {
  if (!win) return;
  if (action === 'min') win.minimize();
  else if (action === 'max') (win.isMaximized() ? win.unmaximize() : win.maximize());
  else if (action === 'close') win.close();
});
