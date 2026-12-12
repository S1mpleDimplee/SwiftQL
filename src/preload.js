'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');
const inv = (c, ...a) => ipcRenderer.invoke(c, ...a);
contextBridge.exposeInMainWorld('sq', {
  init: () => inv('init'),
  setSettings: (p) => inv('settings:set', p),
  pickFiles: () => inv('pick:files'),
  pickFolder: () => inv('pick:folder'),
  pathFor: (file) => webUtils.getPathForFile(file),
  isVideo: (p) => inv('isVideo', p),
  thumb: (p, d) => inv('thumb', p, d),
  probe: (p) => inv('probe', p),
  encode: (job) => inv('encode', job),
  cancel: (id) => inv('encode:cancel', id),
  show: (p) => inv('show', p),
  open: (p) => inv('open', p),
  exists: (p) => inv('exists', p),
  win: (a) => ipcRenderer.send('win', a),
  onProgress: (cb) => ipcRenderer.on('encode:progress', (_e, d) => cb(d)),
  onEncoders: (cb) => ipcRenderer.on('encoders', (_e, d) => cb(d)),
  onWinState: (cb) => ipcRenderer.on('win:state', (_e, d) => cb(d)),
});
