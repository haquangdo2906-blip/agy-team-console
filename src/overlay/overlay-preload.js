'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overlayApi', {
  onSnapshot: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on('overlay:snapshot', handler);
    return () => ipcRenderer.removeListener('overlay:snapshot', handler);
  },
  onRepoChange: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on('overlay:repo-change', handler);
    return () => ipcRenderer.removeListener('overlay:repo-change', handler);
  },
  onVisibility: (cb) => {
    const handler = (_event, visible) => cb(Boolean(visible));
    ipcRenderer.on('overlay:visibility', handler);
    return () => ipcRenderer.removeListener('overlay:visibility', handler);
  },
});
