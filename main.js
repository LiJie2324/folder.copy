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
const os = require('os');

// ---------- 全局状态 ----------
let mainWindow = null;
let isBusy = false; // 防止并发执行

// v1.0.17：可取消任务机制。
// 用户报告"比对/拷贝时切换 tab，正在处理的任务被带入切换后的 tab"。
// 根因是任务在主进程里一旦启动就跑到底，渲染层切 tab 只能改 UI，
// 无法阻止旧任务的进度事件与结果回写污染新 tab。
// 现在给每个长任务挂一个 cancel flag，渲染层切 tab 时调 task:cancel，
// 任务在下一个检查点抛错退出（isBusy 也随之释放）。
let currentTaskCancel = null;
let taskIdSeq = 0; // v1.0.17：每个任务分配一个自增 id，进度事件带上它

/** 开始一个可取消任务，返回 cancel flag（含 id，用于进度事件的归属判定） */
function beginCancellableTask() {
  const flag = { cancelled: false, id: ++taskIdSeq };
  currentTaskCancel = flag;
  return flag;
}

/** 任务结束（正常或异常）时清空全局标记 */
function endCancellableTask() {
  currentTaskCancel = null;
}

/** 在任务的关键循环里调用；被取消时抛出带 code 的错误 */
function checkCancelled(flag) {
  if (flag && flag.cancelled) {
    const err = new Error('任务已取消');
    err.code = 'TASK_CANCELLED';
    throw err;
  }
}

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

/** 单实例锁：第二次启动 .exe/.bat 时，只聚焦已有窗口，不开新窗口
 *  否则 .bat 用 start "" 启动时如果被快速双击 / 多次双击，
 *  会启多个 Electron 进程，每个都是独立的 BrowserWindow——之前选择的 dir1/dir2 全没了
 */
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  // 已经有实例在跑，当前进程直接退出
  app.quit();
} else {
  // 主进程拿到锁：监听 second-instance 事件
  app.on('second-instance', (_e, _argv, _cwd) => {
    const wins = BrowserWindow.getAllWindows();
    if (wins.length > 0) {
      const main = wins[0];
      if (main.isMinimized()) main.restore();
      main.show();
      main.focus();
    }
  });
}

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

/** 递归遍历目录，返回相对路径 -> 绝对路径的映射（应用忽略规则）
 *  v1.0.17：新增 cancelFlag，每进入一个目录 + 每处理 200 个条目检查一次，
 *  支持中途取消（应对"单个超大有几万文件的目录"这种场景） */
async function walkDir(rootDir, ignoreRules = [], cancelFlag = null) {
  const result = new Map();
  const skipped = [];

  async function walk(current, relBase) {
    checkCancelled(cancelFlag);
    let entries;
    try {
      entries = await fsp.readdir(current, { withFileTypes: true });
    } catch (err) {
      throw new Error(`读取目录失败: ${current} - ${err.message}`);
    }
    let scanned = 0;
    for (const entry of entries) {
      if ((++scanned % 200) === 0) checkCancelled(cancelFlag);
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

/** 通过 IPC 发送进度（带 try/catch 防止窗口关闭后报错）
 *  v1.0.17：额外带上 taskId，渲染层用它判断"这条进度是否属于当前 tab 的任务"，
 *  彻底避免旧任务残余的进度事件污染切换后新任务的进度显示。 */
function sendProgress(stage, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    const taskId = currentTaskCancel ? currentTaskCancel.id : null;
    mainWindow.webContents.send('progress', { stage, ...payload, taskId });
  }
}

// ---------- IPC 处理 ----------

// 选择目录
// v1.0.14：支持 defaultPath 选项——
//   1) 传过来的路径存在 → 用它（让"已选过"的源/目标能接着从那个目录选）
//   2) 传入为空 / 路径已被删 → fallback 到平台根（Windows C:\  Mac/Linux /）
//   这样的语义正好对应用户需求：
//     - 已选过 → 默认打开原来选的目录（接着选）
//     - 未选过 → 默认从盘符 / Volumes 开始，而不是用户主目录（home）
ipcMain.handle('dialog:selectFolder', async (_event, defaultPath) => {
  let dp;
  if (defaultPath && typeof defaultPath === 'string' && defaultPath.trim()) {
    try {
      if (fs.existsSync(defaultPath)) dp = defaultPath;
    } catch {
      /* 路径不可访问 → 走 fallback */
    }
  }
  if (!dp) {
    dp = process.platform === 'win32'
      ? (process.env.SystemDrive || 'C:') + path.sep  // 'C:\'
      : path.sep;                                      // '/' (mac/Linux)
  }
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择文件夹',
    defaultPath: dp,
    properties: ['openDirectory', 'createDirectory']
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

// v1.0.16 新增：返回 app.getVersion()（自动从 package.json 读取），
// 给 UI footer 显示用。避免把版本号硬编码到 HTML，跟 build 版本脱钩。
ipcMain.handle('app:getVersion', () => {
  return app.getVersion();
});

// v1.0.17 新增：取消当前正在跑的长任务（比对/拷贝/删除）。
// 渲染层在"切换 tab"时调用，让旧任务尽快退出，
// 避免它的进度事件和结果回写污染切换后的 tab。
ipcMain.handle('task:cancel', () => {
  if (currentTaskCancel) {
    currentTaskCancel.cancelled = true;
    return { success: true, cancelled: true };
  }
  return { success: true, cancelled: false };
});

// 比对文件夹
ipcMain.handle('diff:compare', async (_event, { dir1, dir2, ignoreRulesText }) => {
  if (isBusy) throw new Error('任务进行中，请稍候');
  if (!dir1 || !dir2) throw new Error('请先选择两个文件夹');
  if (dir1 === dir2) throw new Error('两个文件夹不能相同');

  const ignoreRules = parseIgnoreRules(ignoreRulesText || '');

  isBusy = true;
  const cancelFlag = beginCancellableTask();
  try {
    // 1) 扫描（应用忽略规则）
    sendProgress('scan', { phase: 'start', message: '正在扫描文件夹 1...' });
    const map1 = await walkDir(dir1, ignoreRules, cancelFlag);
    checkCancelled(cancelFlag);
    sendProgress('scan', {
      phase: 'progress',
      message: `文件夹 1 扫描完成，共 ${map1.size} 个文件（忽略 ${map1.skipped.length} 项）`,
      count: map1.size
    });

    sendProgress('scan', { phase: 'progress', message: '正在扫描文件夹 2...' });
    const map2 = await walkDir(dir2, ignoreRules, cancelFlag);
    checkCancelled(cancelFlag);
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
      checkCancelled(cancelFlag);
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
      checkCancelled(cancelFlag);
      if (!map1.has(rel)) {
        extras.push({ relPath: rel, absTarget: abs2 });
      }
    }

    checkCancelled(cancelFlag);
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
    endCancellableTask();
  }
});

// 拷贝差异文件
ipcMain.handle('diff:copy', async (_event, { dir2, diffs }) => {
  if (isBusy) throw new Error('任务进行中，请稍候');
  if (!Array.isArray(diffs) || diffs.length === 0) {
    return { successCount: 0, failCount: 0, results: [] };
  }

  isBusy = true;
  const cancelFlag = beginCancellableTask();
  try {
    const results = [];
    let successCount = 0;
    let failCount = 0;
    const total = diffs.length;

    for (let i = 0; i < diffs.length; i++) {
      checkCancelled(cancelFlag);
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

    checkCancelled(cancelFlag);
    sendProgress('copy', {
      phase: 'done',
      message: `拷贝完成：成功 ${successCount}，失败 ${failCount}`,
      successCount,
      failCount
    });

    return { successCount, failCount, results };
  } finally {
    isBusy = false;
    endCancellableTask();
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
  const cancelFlag = beginCancellableTask();
  try {
    const results = [];
    let successCount = 0;
    let failCount = 0;
    const total = extras.length;

    for (let i = 0; i < extras.length; i++) {
      checkCancelled(cancelFlag);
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

    checkCancelled(cancelFlag);
    sendProgress('delete', {
      phase: 'done',
      message: `删除完成：成功 ${successCount}，失败 ${failCount}`,
      successCount,
      failCount
    });

    return { successCount, failCount, results };
  } finally {
    isBusy = false;
    endCancellableTask();
  }
});

// 打开文件夹（用于"在文件管理器中显示"）
// v1.0.20：返回结构化结果 { ok, error }，并在打开前先做存在性检查——
//   Electron 的 shell.openPath 在路径不存在时返回的错误串在各平台上
//   文案不一（且 macOS 上可能直接交给 Finder 而无提示），
//   这里统一成中文提示，让渲染层能明确告诉用户"文件夹不存在"。
ipcMain.handle('shell:openFolder', async (_event, folderPath) => {
  if (!folderPath || !String(folderPath).trim()) {
    return { ok: false, error: '尚未选择文件夹' };
  }
  let stat = null;
  try {
    stat = await fsp.stat(folderPath);
  } catch (err) {
    return { ok: false, error: `文件夹不存在或无法访问：${folderPath}` };
  }
  if (!stat.isDirectory()) {
    return { ok: false, error: `路径不是文件夹：${folderPath}` };
  }
  const { shell } = require('electron');
  const errMsg = await shell.openPath(folderPath);
  if (errMsg) return { ok: false, error: errMsg };
  return { ok: true };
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

/** 检测一个路径是不是在系统临时目录（Temp / tmp）下
 * electron-builder portable 模式下 .exe 是 SFX 自解压格式，
 * 双击后会被解压到 %TEMP%\Portable - ...\ 下面运行，
 * 导致 process.cwd() 和 path.dirname(process.execPath) 都指向 Temp 子目录。
 * 我们要识别并避开这种"陷阱路径"。
 */
function isInsideTmpDir(p) {
  if (!p) return false;
  try {
    const tmp = os.tmpdir(); // Windows: %TEMP%（通常 C:\Users\xxx\AppData\Local\Temp）
    const abs = path.resolve(p);
    const absTmp = path.resolve(tmp);
    // 规范化大小写（Windows 不区分大小写）
    const a = process.platform === 'win32' ? abs.toLowerCase() : abs;
    const t = process.platform === 'win32' ? absTmp.toLowerCase() : absTmp;
    return a.startsWith(t);
  } catch {
    return false;
  }
}

/** 从命令行参数里提取 --userdata-dir=<path>
 * Windows 下 .bat 用 start 传参时，引号可能被剥掉，统一处理
 */
function getDataDirFromArgv() {
  const argv = process.argv.slice(1);
  for (const raw of argv) {
    if (!raw) continue;
    // 既支持 --userdata-dir=xxx 也支持 --userdata-dir xxx（前者更稳）
    if (raw.startsWith('--userdata-dir=')) {
      let v = raw.slice('--userdata-dir='.length);
      // 去掉包裹的双引号（start "" "exe" --userdata-dir="C:\path" 会保留引号）
      if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
      if (v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1);
      return v || null;
    }
  }
  return null;
}

/** 解析数据目录——所有持久化文件的统一根目录
 *
 * 优先级：
 *   1. 环境变量 FOLDER_DIFF_DATA_DIR   — 最高优先级，CI/脚本友好
 *   2. 命令行 --userdata-dir=<path>    — 启动器 .bat 友好
 *   3. process.cwd()                   — 从启动器 / cmd 启动时 cwd
 *   4. path.dirname(process.execPath)  — dev 模式兜底
 *   5. app.getPath('userData')         — 最后回退到系统 userData
 *
 * 关键防护：步骤 3-4 中如果目录在系统 Temp 下（electron-builder portable SFX 陷阱），
 * 会跳过并尝试下一个候选。
 */
function resolveDataDir() {
  const envDir = process.env.FOLDER_DIFF_DATA_DIR;
  const argvDir = getDataDirFromArgv();

  const candidates = [
    envDir,
    argvDir,
    process.cwd(),
    path.dirname(process.execPath),
    app.getPath('userData'),
  ].filter(Boolean);

  for (const dir of candidates) {
    if (isInsideTmpDir(dir)) continue; // 避开 SFX 解压到 Temp 的陷阱
    try {
      fs.accessSync(dir, fs.constants.W_OK);
      return dir;
    } catch {
      // 该目录不可写，试下一个
    }
  }
  // 最后兜底：userData（绝对可写）
  return app.getPath('userData');
}

/** 用户自定义忽略规则的持久化路径 */
function getUserIgnorePath() {
  return path.join(resolveDataDir(), USER_IGNORE_FILE);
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

/** profile 持久化文件路径（与 ignore-rules.txt 共用 resolveDataDir） */
function getProfilePath() {
  return path.join(resolveDataDir(), PROFILE_FILE);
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
  // v1.0.13 放宽：允许 dir1/dir2 为空。新建的 profile 可以是"空槽"，
  // 让用户后续再为它单独选两个目录（避免一添加就把当前 tab 的目录带过去）。
  const hasDir1 = !!(dir1 && String(dir1).trim());
  const hasDir2 = !!(dir2 && String(dir2).trim());
  if (hasDir1 !== hasDir2) {
    throw new Error('源和目标文件夹必须同时指定或同时为空');
  }
  const data = await readProfileData();
  const now = new Date().toISOString();
  const finalDir1 = hasDir1 ? dir1 : null;
  const finalDir2 = hasDir2 ? dir2 : null;
  // 默认名：若两边都有，使用「A → B」；否则用「新建关系 N」
  const defaultName = hasDir1 && hasDir2
    ? `${path.basename(dir1)} → ${path.basename(dir2)}`
    : `新建关系 ${data.profiles.length + 1}`;
  const profile = {
    id: genProfileId(),
    name: (name || '').trim() || defaultName,
    dir1: finalDir1,
    dir2: finalDir2,
    createdAt: now,
    lastUsedAt: now
  };
  data.profiles.push(profile);
  data.lastUsedProfileId = profile.id;
  await writeProfileData(data);
  return { success: true, profile, filePath: getProfilePath() };
});

// v1.0.15 新增：把现有 profile 的 dir1/dir2/name 更新为新值
// （不修改 id/createdAt，name 允许为空 → 用默认名）
ipcMain.handle('profile:update', async (_event, { id, name, dir1, dir2 }) => {
  if (!id) throw new Error('缺少 profile id');
  const hasDir1 = !!(dir1 && String(dir1).trim());
  const hasDir2 = !!(dir2 && String(dir2).trim());
  if (hasDir1 !== hasDir2) {
    throw new Error('源和目标文件夹必须同时指定或同时为空');
  }
  const data = await readProfileData();
  const profile = data.profiles.find((p) => p.id === id);
  if (!profile) throw new Error('未找到该关系');
  profile.dir1 = hasDir1 ? dir1 : null;
  profile.dir2 = hasDir2 ? dir2 : null;
  // name 留空 → 维持原名；非空 → 用新名（trim 后）
  if (typeof name === 'string' && name.trim()) {
    profile.name = name.trim();
  }
  profile.lastUsedAt = new Date().toISOString();
  data.lastUsedProfileId = id;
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