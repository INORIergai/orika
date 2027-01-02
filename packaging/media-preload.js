'use strict';
const { contextBridge, ipcRenderer } = require('electron');
if (process.isMainFrame && location.pathname === '/library.html') {
    contextBridge.exposeInMainWorld('chooseMediaDirectory', () => ipcRenderer.invoke('orika:choose-media-directory'));
}
