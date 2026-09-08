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
 * 默认忽略规则（首次启动时内置）
 * 类 .gitignore 语法
 */
const DEFAULT_IGNORE_RULES = `# Folder Diff 默认忽略规则
# 语法说明：
#   #      - 注释行
#   *      - 匹配除 / 外的任意字符
#   **     - 匹配任意字符（含 /）
#   ?      - 匹配除 / 外的一个字符
#   [abc]  - 字符集
#   /开头  - 锚定到源文件夹根目录
#   /结尾  - 仅匹配目录

################################################################################
# IDE / Editor
################################################################################
*.name
.idea/
.vs/
.vscode/
*.iml
*.iws
*.ipr
.project
.classpath
.c9/
*.launch
.settings/
*.sublime-workspace
.editorconfig
################################################################################
# .NET (legacy paths)
################################################################################
obj/
bin/
Logs
publish
/src/Vwfs.Fc.Ccg.Api/Properties/PublishProfiles
/src/Vwfs.Fc.Ccg.Api/Vwfs.Fc.Ccg.Api.csproj.user
/src/Vwfs.Fc.Ccg.Api/.config/dotnet-tools.json
/src/nuget.config
################################################################################
# Java / Maven
################################################################################
**/target/
*.class
*.jar.original
*.war
*.ear
################################################################################
# Python
################################################################################
__pycache__/
*.py[cod]
*$py.class
.Python
*.egg-info/
.eggs/
dist/
build/
################################################################################
# Bundled local tooling (use srcjava/mvnw instead)
################################################################################
/tools/
srcjava/mvn/
srcjava/apache-maven-*.zip
################################################################################
# Java migration tooling & local build artifacts
################################################################################
srcjava/*.txt
srcjava/*.py
srcjava/ccg-api/startup-output.txt
srcjava/migration-diff-audit.json
################################################################################
# Build / output directories
################################################################################
/build/
/out/
################################################################################
# Dependencies & local caches
################################################################################
/lib/
/libs/
.m2/
.gradle/
gradle/
*.gradle
################################################################################
# Logs & temp files
################################################################################
*.log
logs/
*.tmp
*.temp
*.bak
*~
.DS_Store
Thumbs.db
################################################################################
# Environment & secrets
################################################################################
.env
.env.local
################################################################################
# Local code index (optional dev tool)
################################################################################
.codegraph/
.mvn/
`;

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

/** 获取默认规则文本 */
ipcMain.handle('ignore:getDefault', async () => {
  return DEFAULT_IGNORE_RULES;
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

/** 保存规则到源文件夹的 .folderdiffignore */
ipcMain.handle('ignore:saveToFolder', async (_event, { folderPath, content }) => {
  if (!folderPath) throw new Error('文件夹路径为空');
  const ignoreFile = path.join(folderPath, IGNORE_FILE_NAME);
  try {
    await fsp.writeFile(ignoreFile, content || '', 'utf-8');
    return { success: true, path: ignoreFile };
  } catch (err) {
    throw new Error(`保存忽略规则失败: ${err.message}`);
  }
});