// api.js - Tauri 2.0 IPC 门面（替代 Electron preload.js 的 contextBridge）
//
// 目标：向 renderer.js 提供**与 Electron 版 preload.js 完全相同**的 window.api
// 接口面，使 renderer.js（1267 行）零改动完成迁移。
//
// 实现说明：
//  - Tauri 2 以 withGlobalTauri 注入 window.__TAURI__，无需打包器
//  - 命令名从 Electron 的 `namespace:action` 改为 Tauri 的 snake_case
//  - 统一把 invoke 的 rejection 归一化为 Error 对象：
//      renderer.js 大量使用 `err.message`，而 Tauri 对 `Result<_, String>`
//      的拒绝值是裸字符串，必须包一层 new Error(...)
//      （尤其「任务已取消」的判定依赖 err.message.indexOf('任务已取消')）
(function () {
  'use strict';

  if (!window.__TAURI__ || !window.__TAURI__.core) {
    // 非 Tauri 环境（例如直接用浏览器打开 index.html 调样式）时给个明确报错，
    // 避免一堆 "window.__TAURI__ is undefined" 的连锁错误
    window.api = new Proxy({}, {
      get() {
        return function () {
          return Promise.reject(new Error('应用未在 Tauri 环境中运行'));
        };
      }
    });
    return;
  }

  var core = window.__TAURI__.core;
  var eventApi = window.__TAURI__.event;
  var invoke = core.invoke;
  var listen = eventApi.listen;

  /** 把 Tauri invoke 的拒绝值归一化为 Error（保证 err.message 可用） */
  function normalizeError(e) {
    if (e instanceof Error) return e;
    if (typeof e === 'string') return new Error(e);
    if (e && typeof e.message === 'string') return new Error(e.message);
    return new Error(String(e));
  }

  /** invoke 包装：统一错误归一化 */
  function call(cmd, args) {
    return invoke(cmd, args).catch(function (e) {
      throw normalizeError(e);
    });
  }

  window.api = {
    // ---------- 应用 ----------
    // 获取应用版本号（footer 显示，动态读 tauri.conf.json version）
    getAppVersion: function () {
      return call('app_get_version');
    },

    // 取消当前正在跑的长任务（切换 tab 时调用）
    cancelTask: function () {
      return call('task_cancel');
    },

    // ---------- 文件夹选择 / 打开 ----------
    // 选择目录（defaultPath 存在则从那里打开；空则回退平台根）
    selectFolder: function (defaultPath) {
      return call('select_folder', { defaultPath: defaultPath || null });
    },

    // 在文件管理器中打开目录，返回 { ok, error? }
    openFolder: function (folderPath) {
      return call('open_folder', { folderPath: folderPath || null });
    },

    // ---------- 比对 / 拷贝 / 删除 ----------
    // 比对文件夹，返回 { diffs, extras, total1, total2, diffCount, extraCount, skippedCount, ruleCount }
    compareFolders: function (dir1, dir2, ignoreRulesText) {
      return call('diff_compare', {
        dir1: dir1,
        dir2: dir2,
        ignoreRulesText: ignoreRulesText || ''
      });
    },

    // 拷贝差异文件（dir2 仅保留兼容 Electron 版签名，主进程不再需要）
    copyDiffs: function (_dir2, diffs) {
      return call('diff_copy', { diffs: diffs });
    },

    // 删除多余文件（移入系统回收站）
    deleteExtras: function (extras) {
      return call('diff_delete_extras', { extras: extras });
    },

    // ---------- 忽略规则 ----------
    // 获取内置默认规则文本（编译期嵌入二进制）
    getDefaultIgnoreRules: function () {
      return call('ignore_get_default');
    },

    // 读取用户自定义忽略规则（不存在返回 null）
    loadUserIgnore: function () {
      return call('ignore_load_user');
    },

    // 用户忽略规则文件的实际路径（UI 展示用）
    getUserIgnorePath: function () {
      return call('ignore_get_path');
    },

    // 保存用户自定义忽略规则（防抖后自动落盘）
    saveUserIgnore: function (content) {
      return call('ignore_save_user', { content: content || '' });
    },

    // 从源文件夹读取 .folderdiffignore（不存在返回 null）
    loadIgnoreFromFolder: function (folderPath) {
      return call('ignore_load_from_folder', { folderPath: folderPath });
    },

    // ---------- 事件 ----------
    // 监听进度事件（返回值与 Electron 版一致：调用方未使用，直接 fire-and-forget）
    onProgress: function (callback) {
      listen('progress', function (event) {
        callback(event.payload);
      });
    },

    // 监听菜单「重新开始」
    onReset: function (callback) {
      listen('action:reset', function () {
        callback();
      });
    },

    // ---------- 文件夹关系（profile）----------
    listProfiles: function () {
      return call('profile_list');
    },

    saveProfile: function (name, dir1, dir2) {
      return call('profile_save', {
        name: name || null,
        dir1: dir1 || null,
        dir2: dir2 || null
      });
    },

    updateProfile: function (id, name, dir1, dir2) {
      return call('profile_update', {
        id: id,
        name: name || null,
        dir1: dir1 || null,
        dir2: dir2 || null
      });
    },

    deleteProfile: function (id) {
      return call('profile_delete', { id: id });
    },

    setLastUsedProfile: function (id) {
      return call('profile_set_last_used', { id: id || null });
    },

    getProfilePath: function () {
      return call('profile_get_path');
    }
  };
})();
