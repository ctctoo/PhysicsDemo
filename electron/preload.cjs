/**
 * 预加载脚本：只向渲染进程暴露最小的文件能力，不开放 Node。
 * sandbox 模式下 preload 仍可使用 electron 的 ipcRenderer / contextBridge。
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('physicsdemo', {
  isDesktop: true,
  openFile: () => ipcRenderer.invoke('file:open'),
  readFile: (path) => ipcRenderer.invoke('file:read', path),
  saveFile: (options) => ipcRenderer.invoke('file:save', options),
  saveExisting: (options) => ipcRenderer.invoke('file:save-existing', options),
  showItemInFolder: (path) => ipcRenderer.invoke('file:reveal', path),
  fileMtime: (path) => ipcRenderer.invoke('file:mtime', path),
  recentFiles: () => ipcRenderer.invoke('file:recent'),
  clearRecentFiles: () => ipcRenderer.invoke('file:clear-recent'),
  onOpenFile: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('file:opened', listener);
    return () => ipcRenderer.removeListener('file:opened', listener);
  },
  onMenu: (callback) => {
    const listener = (_event, action) => callback(action);
    ipcRenderer.on('menu:action', listener);
    return () => ipcRenderer.removeListener('menu:action', listener);
  },
});
