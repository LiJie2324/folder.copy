// preload.js - 安全桥接
// 通过 contextBridge 暴露受限 API 给渲染层
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // 选择目录
  selectFolder: () => ipcRenderer.invoke('dialog:selectFolder'),

  // 比对文件夹
  compareFolders: (dir1, dir2) =>
    ipcRenderer.invoke('diff:compare', { dir1, dir2 }),

  // 拷贝差异文件
  copyDiffs: (dir2, diffs) =>
    ipcRenderer.invoke('diff:copy', { dir2, diffs }),

  // 在文件管理器中打开
  openFolder: (folderPath) =>
    ipcRenderer.invoke('shell:openFolder', folderPath),

  // 监听进度事件
  onProgress: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('progress', handler);
    return () => ipcRenderer.removeListener('progress', handler);
  },

  // 监听重置事件
  onReset: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('action:reset', handler);
    return () => ipcRenderer.removeListener('action:reset', handler);
  }
});