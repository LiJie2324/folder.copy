// main.js - Electron 主进程
// 负责：窗口创建、文件夹选择对话框、文件遍历、哈希比对、文件拷贝、IPC 通信
const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  Menu: ElectronMenu
} = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');

// ---------- 全局状态 ----------
let mainWindow = null;
let isBusy = false; // 防止并发执行

// ---------- 窗口 ----------
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 760,
    minWidth: 900,
    minHeight: 600,
    title: 'Folder Diff - 文件夹差异比对',
    backgroundColor: '#f5f6fa',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));

  // 开发时打开 DevTools（可选）
  // mainWindow.webContents.openDevTools();

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ---------- 应用生命周期 ----------
app.whenReady().then(() => {
  // 自定义应用菜单（macOS 友好）
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac
      ? [{
          label: app.name,
          submenu: [
            { role: 'about', label: '关于 Folder Diff' },
            { type: 'separator' },
            { role: 'quit', label: '退出' }
          ]
        }]
      : []),
    {
      label: '文件',
      submenu: [
        {
          label: '重新开始',
          accelerator: 'CmdOrCtrl+R',
          click: () => mainWindow?.webContents.send('action:reset')
        },
        { type: 'separator' },
        isMac ? { role: 'close', label: '关闭窗口' } : { role: 'quit', label: '退出' }
      ]
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' }
      ]
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' }
      ]
    }
  ];
  ElectronMenu.setApplicationMenu(ElectronMenu.buildFromTemplate(template));

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ---------- 工具函数 ----------
/** 计算文件 SHA-256（流式，避免大文件爆内存） */
function hashFile(absPath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(absPath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * 解析规则文本：去掉注释、空行、修剪空白
 */
function parseIgnoreRules(text) {
  if (!text) return [];
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

/**
 * 将 .gitignore 风格的 glob 转换为正则表达式
 */
function globToRegex(pattern) {
  let p = pattern;
  let dirOnly = false;
  let anchored = false;

  // 末尾 / 表示仅匹配目录
  if (p.endsWith('/')) {
    dirOnly = true;
    p = p.slice(0, -1);
  }

  // 开头 / 表示锚定到根目录
  if (p.startsWith('/')) {
    anchored = true;
    p = p.slice(1);
  }

  // 转换 glob 为正则源字符串
  let regexStr = '';
  let i = 0;
  while (i < p.length) {
    const c = p[i];

    if (c === '*') {
      if (p[i + 1] === '*') {
        // ** 匹配任意字符（含 /）
        // 跳过 /**
        if (p[i + 2] === '/') i += 3;
        else i += 2;
        regexStr += '.*';
      } else {
        // * 匹配除 / 外的任意字符
        regexStr += '[^/]*';
        i++;
      }
    } else if (c === '?') {
      regexStr += '[^/]';
      i++;
    } else if (c === '[') {
      // 字符集：保留原始形式作为正则
      const end = p.indexOf(']', i);
      if (end === -1) {
        regexStr += '\\[';
        i++;
      } else {
        regexStr += p.substring(i, end + 1);
        i = end + 1;
      }
    } else if ('.+^$()|{}\\!'.includes(c)) {
      // 需要转义的特殊字符
      regexStr += '\\' + c;
      i++;
    } else {
      regexStr += c;
      i++;
    }
  }

  // 锚定处理
  if (anchored) {
    regexStr = '^' + regexStr + '$';
  } else {
    // 非锚定规则：匹配任意层级中的同名路径
    regexStr = '(^|/)' + regexStr + '(/.*)?$';
  }

  return { regex: new RegExp(regexStr), dirOnly };
}

/**
 * 检查路径是否被忽略规则匹配
 */
function isPathIgnored(relPath, isDir, rules) {
  if (!rules || rules.length === 0) return false;
  const normalized = relPath.split(path.sep).join('/');
  for (const rule of rules) {
    const { regex, dirOnly } = globToRegex(rule);
    if (dirOnly && !isDir) continue;
    if (regex.test(normalized)) return true;
  }
  return false;
}

/** 递归遍历目录，返回相对路径 -> 绝对路径的映射（应用忽略规则） */
async function walkDir(rootDir, ignoreRules = []) {
  const result = new Map();
  const skipped = [];

  async function walk(current, relBase) {
    let entries;
    try {
      entries = await fsp.readdir(current, { withFileTypes: true });
    } catch (err) {
      throw new Error(`读取目录失败: ${current} - ${err.message}`);
    }
    for (const entry of entries) {
      const abs = path.join(current, entry.name);
      const rel = relBase ? path.join(relBase, entry.name) : entry.name;
      const isDir = entry.isDirectory();

      if (isPathIgnored(rel, isDir, ignoreRules)) {
        skipped.push({ relPath: rel, isDir });
        continue;
      }

      if (isDir) {
        await walk(abs, rel);
      } else if (entry.isFile()) {
        result.set(rel, abs);
      }
    }
  }
  await walk(rootDir, '');

  result.skipped = skipped;
  return result;
}

/** 通过 IPC 发送进度（带 try/catch 防止窗口关闭后报错） */
function sendProgress(stage, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('progress', { stage, ...payload });
  }
}

// ---------- IPC 处理 ----------

// 选择目录
ipcMain.handle('dialog:selectFolder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择文件夹',
    properties: ['openDirectory', 'createDirectory']
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

// 比对文件夹
ipcMain.handle('diff:compare', async (_event, { dir1, dir2, ignoreRulesText }) => {
  if (isBusy) throw new Error('任务进行中，请稍候');
  if (!dir1 || !dir2) throw new Error('请先选择两个文件夹');
  if (dir1 === dir2) throw new Error('两个文件夹不能相同');

  const ignoreRules = parseIgnoreRules(ignoreRulesText || '');

  isBusy = true;
  try {
    // 1) 扫描（应用忽略规则）
    sendProgress('scan', { phase: 'start', message: '正在扫描文件夹 1...' });
    const map1 = await walkDir(dir1, ignoreRules);
    sendProgress('scan', {
      phase: 'progress',
      message: `文件夹 1 扫描完成，共 ${map1.size} 个文件（忽略 ${map1.skipped.length} 项）`,
      count: map1.size
    });

    sendProgress('scan', { phase: 'progress', message: '正在扫描文件夹 2...' });
    const map2 = await walkDir(dir2, ignoreRules);
    sendProgress('scan', {
      phase: 'progress',
      message: `文件夹 2 扫描完成，共 ${map2.size} 个文件（忽略 ${map2.skipped.length} 项）`,
      count: map2.size
    });

    // 2) 比对差异：folder2 中不存在或哈希不同的文件
    const diffs = [];
    const total = map1.size;
    let processed = 0;

    for (const [rel, abs1] of map1.entries()) {
      processed++;
      const abs2 = path.join(dir2, rel);
      let isDiff = false;
      let reason = '';

      if (!map2.has(rel)) {
        isDiff = true;
        reason = '缺失';
      } else {
        try {
          const [h1, h2] = await Promise.all([hashFile(abs1), hashFile(abs2)]);
          if (h1 !== h2) {
            isDiff = true;
            reason = '内容不同';
          }
        } catch (err) {
          // 哈希失败（如权限），按缺失处理
          isDiff = true;
          reason = '无法读取';
        }
      }

      if (isDiff) {
        diffs.push({
          relPath: rel,
          absSource: abs1,
          absTarget: abs2,
          reason
        });
      }

      // 每 50 个文件汇报一次进度，避免 IPC 风暴
      if (processed % 50 === 0 || processed === total) {
        sendProgress('compare', {
          phase: 'progress',
          processed,
          total,
          diffCount: diffs.length
        });
      }
    }

    // 3) 检测多余文件：目标中有但源中没有的
    const extras = [];
    for (const [rel, abs2] of map2.entries()) {
      if (!map1.has(rel)) {
        extras.push({ relPath: rel, absTarget: abs2 });
      }
    }

    sendProgress('compare', {
      phase: 'done',
      message: `比对完成：${diffs.length} 个差异文件（源→目标），${extras.length} 个多余文件（仅目标存在）`,
      diffCount: diffs.length,
      extraCount: extras.length
    });

    // 合并两边跳过项去重
    const skippedSet = new Set();
    map1.skipped.forEach((s) => skippedSet.add(s.relPath));
    map2.skipped.forEach((s) => skippedSet.add(s.relPath));

    return {
      diffs,
      extras,
      total1: map1.size,
      total2: map2.size,
      diffCount: diffs.length,
      extraCount: extras.length,
      skippedCount: skippedSet.size,
      ruleCount: ignoreRules.length
    };
  } finally {
    isBusy = false;
  }
});

// 拷贝差异文件
ipcMain.handle('diff:copy', async (_event, { dir2, diffs }) => {
  if (isBusy) throw new Error('任务进行中，请稍候');
  if (!Array.isArray(diffs) || diffs.length === 0) {
    return { successCount: 0, failCount: 0, results: [] };
  }

  isBusy = true;
  try {
    const results = [];
    let successCount = 0;
    let failCount = 0;
    const total = diffs.length;

    for (let i = 0; i < diffs.length; i++) {
      const diff = diffs[i];
      const { absSource, absTarget, relPath } = diff;
      const targetDir = path.dirname(absTarget);
      let status = 'success';
      let errorMsg = null;

      try {
        await fsp.mkdir(targetDir, { recursive: true });
        await fsp.copyFile(absSource, absTarget);
        successCount++;
      } catch (err) {
        status = 'failed';
        errorMsg = err.message;
        failCount++;
      }

      results.push({ relPath, status, error: errorMsg });

      // 实时进度
      sendProgress('copy', {
        phase: 'progress',
        processed: i + 1,
        total,
        successCount,
        failCount,
        currentFile: relPath
      });
    }

    sendProgress('copy', {
      phase: 'done',
      message: `拷贝完成：成功 ${successCount}，失败 ${failCount}`,
      successCount,
      failCount
    });

    return { successCount, failCount, results };
  } finally {
    isBusy = false;
  }
});

// 删除多余文件（移入回收站，可恢复）
ipcMain.handle('diff:deleteExtras', async (_event, { extras }) => {
  if (isBusy) throw new Error('任务进行中，请稍候');
  if (!Array.isArray(extras) || extras.length === 0) {
    return { successCount: 0, failCount: 0, results: [] };
  }

  const { shell } = require('electron');
  isBusy = true;
  try {
    const results = [];
    let successCount = 0;
    let failCount = 0;
    const total = extras.length;

    for (let i = 0; i < extras.length; i++) {
      const { absTarget, relPath } = extras[i];
      let status = 'success';
      let errorMsg = null;

      try {
        // 移入系统回收站（macOS 废纸篓 / Windows 回收站），可恢复
        await shell.trashItem(absTarget);
        successCount++;
      } catch (err) {
        status = 'failed';
        errorMsg = err.message;
        failCount++;
      }

      results.push({ relPath, status, error: errorMsg });

      sendProgress('delete', {
        phase: 'progress',
        processed: i + 1,
        total,
        successCount,
        failCount,
        currentFile: relPath
      });
    }

    sendProgress('delete', {
      phase: 'done',
      message: `删除完成：成功 ${successCount}，失败 ${failCount}`,
      successCount,
      failCount
    });

    return { successCount, failCount, results };
  } finally {
    isBusy = false;
  }
});

// 打开文件夹（用于"在文件管理器中显示"）
ipcMain.handle('shell:openFolder', async (_event, folderPath) => {
  if (!folderPath) return false;
  const { shell } = require('electron');
  return shell.openPath(folderPath);
});

// ---------- 忽略规则相关 IPC ----------

const IGNORE_FILE_NAME = '.folderdiffignore';
const DEFAULT_IGNORE_FILE = '.folderdiffignore.default';

// 启动后只读一次磁盘；进程内缓存，用户改文件后重启应用即生效。
// 解析失败时降级为空字符串（让 UI 显示空白，由用户手动粘贴规则或恢复文件）。
let cachedDefaultRules = null;
let defaultRulesLoaded = false;

/** 加载应用内置的默认忽略规则文件。失败时返回空串并打印错误。 */
async function loadDefaultIgnoreRules() {
  if (defaultRulesLoaded) return cachedDefaultRules;
  try {
    const filePath = path.join(__dirname, DEFAULT_IGNORE_FILE);
    cachedDefaultRules = await fsp.readFile(filePath, 'utf-8');
  } catch (err) {
    console.error(
      `[ignore] 无法读取默认规则文件 ${DEFAULT_IGNORE_FILE}:`,
      err.message
    );
    cachedDefaultRules = '';
  }
  defaultRulesLoaded = true;
  return cachedDefaultRules;
}

/** 获取默认规则文本（从 .folderdiffignore.default 文件读取） */
ipcMain.handle('ignore:getDefault', async () => {
  return await loadDefaultIgnoreRules();
});

// 用户自定义规则持久化：存放在程序文件夹（便携版 exe 同级），跨会话保留。
// 优先级：用户自定义 > 内置默认；启动时若存在用户规则则优先加载。
const USER_IGNORE_FILE = 'ignore-rules.txt';

/** 用户自定义忽略规则的持久化路径
 *
 * 优先级（找到一个能写的就停）：
 *   1. process.cwd()                  — 双击 .exe 时 cwd 通常就是 .exe 所在目录（最直观）
 *   2. path.dirname(process.execPath) — dev 模式 / macOS .app / 一些边缘场景
 *   3. app.getPath('userData')        — 上面都不可写时（如 macOS 装到 /Applications）
 *
 * 说明：electron-builder 的 portable 模式会把 .exe 解压到临时目录运行，
 * 此时 process.execPath 指向临时目录，文件不可见；用 process.cwd() 才能
 * 把规则真正写到用户双击 .exe 那个目录。
 */
function getUserIgnorePath() {
  const candidates = [process.cwd(), path.dirname(process.execPath)];
  for (const dir of candidates) {
    try {
      fs.accessSync(dir, fs.constants.W_OK);
      return path.join(dir, USER_IGNORE_FILE);
    } catch {
      // 该目录不可写，试下一个
    }
  }
  return path.join(app.getPath('userData'), USER_IGNORE_FILE);
}

/** 读取用户自定义忽略规则（不存在返回 null） */
ipcMain.handle('ignore:loadUser', async () => {
  try {
    return await fsp.readFile(getUserIgnorePath(), 'utf-8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`读取用户忽略规则失败: ${err.message}`);
  }
});

/** 获取用户忽略规则文件的当前路径（用于 UI 展示） */
ipcMain.handle('ignore:getPath', () => {
  return getUserIgnorePath();
});

/** 保存用户自定义忽略规则 */
ipcMain.handle('ignore:saveUser', async (_event, content) => {
  try {
    const p = getUserIgnorePath();
    await fsp.mkdir(path.dirname(p), { recursive: true });
    await fsp.writeFile(p, content || '', 'utf-8');
    return { success: true, path: p };
  } catch (err) {
    throw new Error(`保存用户忽略规则失败: ${err.message}`);
  }
});

/** 从源文件夹读取 .folderdiffignore（不存在则返回 null） */
ipcMain.handle('ignore:loadFromFolder', async (_event, folderPath) => {
  if (!folderPath) throw new Error('文件夹路径为空');
  const ignoreFile = path.join(folderPath, IGNORE_FILE_NAME);
  try {
    const stat = await fsp.stat(ignoreFile);
    if (!stat.isFile()) return null;
    const content = await fsp.readFile(ignoreFile, 'utf-8');
    return content;
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`读取忽略规则失败: ${err.message}`);
  }
});

// ============================================================================
// 文件夹关系（profile）持久化
// ============================================================================
// 数据结构：{ version, profiles: [...], lastUsedProfileId }
//   profile: { id, name, dir1, dir2, createdAt, lastUsedAt }
const PROFILE_FILE = 'profiles.json';
const PROFILE_VERSION = 1;

/** profile 持久化文件路径（与 ignore-rules.txt 一致：cwd 优先 → userData） */
function getProfilePath() {
  const candidates = [process.cwd(), path.dirname(process.execPath)];
  for (const dir of candidates) {
    try {
      fs.accessSync(dir, fs.constants.W_OK);
      return path.join(dir, PROFILE_FILE);
    } catch {
      // 不可写，试下一个
    }
  }
  return path.join(app.getPath('userData'), PROFILE_FILE);
}

/** 默认空 profile 数据 */
function emptyProfileData() {
  return { version: PROFILE_VERSION, profiles: [], lastUsedProfileId: null };
}

/** 读取 profile 数据（不存在或损坏则返回空数据） */
async function readProfileData() {
  const p = getProfilePath();
  try {
    const raw = await fsp.readFile(p, 'utf-8');
    const data = JSON.parse(raw);
    // 简单校验
    if (!data || !Array.isArray(data.profiles)) return emptyProfileData();
    return data;
  } catch (err) {
    if (err.code === 'ENOENT') return emptyProfileData();
    // 损坏也不阻塞用户，备份原文件后回退到空
    try {
      await fsp.copyFile(p, p + '.bak.' + Date.now());
    } catch {}
    return emptyProfileData();
  }
}

/** 写入 profile 数据 */
async function writeProfileData(data) {
  const p = getProfilePath();
  await fsp.mkdir(path.dirname(p), { recursive: true });
  await fsp.writeFile(p, JSON.stringify(data, null, 2), 'utf-8');
  return p;
}

/** 生成 profile id */
function genProfileId() {
  return 'p_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

ipcMain.handle('profile:list', async () => {
  const data = await readProfileData();
  return {
    profiles: data.profiles,
    lastUsedProfileId: data.lastUsedProfileId,
    filePath: getProfilePath()
  };
});

ipcMain.handle('profile:save', async (_event, { name, dir1, dir2 }) => {
  if (!dir1 || !dir2) throw new Error('必须同时指定源和目标文件夹');
  const data = await readProfileData();
  const now = new Date().toISOString();
  const profile = {
    id: genProfileId(),
    name: (name || '').trim() || `${path.basename(dir1)} → ${path.basename(dir2)}`,
    dir1,
    dir2,
    createdAt: now,
    lastUsedAt: now
  };
  data.profiles.push(profile);
  data.lastUsedProfileId = profile.id;
  await writeProfileData(data);
  return { success: true, profile, filePath: getProfilePath() };
});

ipcMain.handle('profile:delete', async (_event, id) => {
  if (!id) throw new Error('缺少 profile id');
  const data = await readProfileData();
  const before = data.profiles.length;
  data.profiles = data.profiles.filter((p) => p.id !== id);
  if (data.profiles.length === before) {
    throw new Error('未找到该关系');
  }
  if (data.lastUsedProfileId === id) {
    data.lastUsedProfileId = null;
  }
  await writeProfileData(data);
  return { success: true, filePath: getProfilePath() };
});

ipcMain.handle('profile:setLastUsed', async (_event, id) => {
  const data = await readProfileData();
  if (id !== null && id !== undefined) {
    const exists = data.profiles.some((p) => p.id === id);
    if (!exists) throw new Error('关系不存在');
    // 更新 lastUsedAt
    const profile = data.profiles.find((p) => p.id === id);
    profile.lastUsedAt = new Date().toISOString();
  }
  data.lastUsedProfileId = id || null;
  await writeProfileData(data);
  return { success: true };
});

ipcMain.handle('profile:getPath', () => {
  return getProfilePath();
});