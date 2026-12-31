'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('baseApi', {
  copyText: (text) => ipcRenderer.invoke('base:copy', text),
  readClipboard: () => ipcRenderer.invoke('base:read-clipboard'),
  saveText: (text, defaultName) => ipcRenderer.invoke('base:save-text', { text, defaultName }),
  pickBatchFiles: () => ipcRenderer.invoke('base:pick-batch-files'),
  runBatch: (payload) => ipcRenderer.invoke('base:run-batch', payload),
  openExternal: (url) => ipcRenderer.invoke('base:open-external', url),
});
