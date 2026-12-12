const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('betterdesktop', {
  canControl: () => ipcRenderer.invoke('input:capable'),
  sendInput: (ev) => ipcRenderer.send('input:event', ev),
  canPad: () => ipcRenderer.invoke('pad:capable'),
  setPadPreference: (pref) => ipcRenderer.invoke('pad:setPreference', pref),
  openDriverPage: () => ipcRenderer.invoke('pad:openDriverPage'),
  sendPad: (st) => ipcRenderer.send('pad:state', st),
  releasePads: (sessionNo) => ipcRenderer.send('pad:releaseSession', sessionNo),
  attention: () => ipcRenderer.send('app:attention'),
  platform: process.platform,
});
