// preload.js - 安全桥接
// 通过 contextBridge 暴露受限 API 给渲染层
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // 获取应用版本号（v1.0.16：动态从 package.json 读，不再硬编码到 HTML）
  getAppVersion: () => ipcRenderer.invoke('app:getVersion'),

  // 取消当前正在跑的长任务（v1.0.17：切换 tab 时调用，避免任务被带入新 tab）
  cancelTask: () => ipcRenderer.invoke('task:cancel'),

  // 选择目录（v1.0.14 起接受 defaultPath，渲染层用来指定起点目录）
  selectFolder: (defaultPath) => ipcRenderer.invoke('dialog:selectFolder', defaultPath),

  // 比对文件夹（传入 ignoreRulesText 字符串）
  compareFolders: (dir1, dir2, ignoreRulesText) =>
    ipcRenderer.invoke('diff:compare', { dir1, dir2, ignoreRulesText }),

  // 拷贝差异文件
  copyDiffs: (dir2, diffs) =>
    ipcRenderer.invoke('diff:copy', { dir2, diffs }),

  // 删除多余文件（目标独有，移入回收站）
  deleteExtras: (extras) =>
    ipcRenderer.invoke('diff:deleteExtras', { extras }),

  // 在文件管理器中打开
  openFolder: (folderPath) =>
    ipcRenderer.invoke('shell:openFolder', folderPath),

  // 获取默认忽略规则文本
  getDefaultIgnoreRules: () => ipcRenderer.invoke('ignore:getDefault'),

  // 读取用户自定义忽略规则（本地持久化，不存在返回 null）
  loadUserIgnore: () => ipcRenderer.invoke('ignore:loadUser'),

  // 获取用户忽略规则文件实际路径
  getUserIgnorePath: () => ipcRenderer.invoke('ignore:getPath'),

  // 保存用户自定义忽略规则（本地持久化）
  saveUserIgnore: (content) => ipcRenderer.invoke('ignore:saveUser', content),

  // 从源文件夹读取 .folderdiffignore（不存在返回 null）
  loadIgnoreFromFolder: (folderPath) =>
    ipcRenderer.invoke('ignore:loadFromFolder', folderPath),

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
  },

  // ----- 文件夹关系（profile）-----
  listProfiles: () => ipcRenderer.invoke('profile:list'),
  saveProfile: (name, dir1, dir2) =>
    ipcRenderer.invoke('profile:save', { name, dir1, dir2 }),
  updateProfile: (id, name, dir1, dir2) =>
    ipcRenderer.invoke('profile:update', { id, name, dir1, dir2 }),
  deleteProfile: (id) => ipcRenderer.invoke('profile:delete', id),
  setLastUsedProfile: (id) => ipcRenderer.invoke('profile:setLastUsed', id),
  getProfilePath: () => ipcRenderer.invoke('profile:getPath')
});