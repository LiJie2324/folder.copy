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

/** 递归遍历目录，返回相对路径 -> 绝对路径的映射 */
async function walkDir(rootDir) {
  const result = new Map();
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
      if (entry.isDirectory()) {
        await walk(abs, rel);
      } else if (entry.isFile()) {
        result.set(rel, abs);
      }
      // 符号链接等忽略，避免循环
    }
  }
  await walk(rootDir, '');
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
ipcMain.handle('diff:compare', async (_event, { dir1, dir2 }) => {
  if (isBusy) throw new Error('任务进行中，请稍候');
  if (!dir1 || !dir2) throw new Error('请先选择两个文件夹');
  if (dir1 === dir2) throw new Error('两个文件夹不能相同');

  isBusy = true;
  try {
    // 1) 扫描
    sendProgress('scan', { phase: 'start', message: '正在扫描文件夹 1...' });
    const map1 = await walkDir(dir1);
    sendProgress('scan', {
      phase: 'progress',
      message: `文件夹 1 扫描完成，共 ${map1.size} 个文件`,
      count: map1.size
    });

    sendProgress('scan', { phase: 'progress', message: '正在扫描文件夹 2...' });
    const map2 = await walkDir(dir2);
    sendProgress('scan', {
      phase: 'progress',
      message: `文件夹 2 扫描完成，共 ${map2.size} 个文件`,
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

    sendProgress('compare', {
      phase: 'done',
      message: `比对完成，发现 ${diffs.length} 个差异文件`,
      diffCount: diffs.length
    });

    return {
      diffs,
      total1: map1.size,
      total2: map2.size,
      diffCount: diffs.length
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

// 打开文件夹（用于"在文件管理器中显示"）
ipcMain.handle('shell:openFolder', async (_event, folderPath) => {
  if (!folderPath) return false;
  const { shell } = require('electron');
  return shell.openPath(folderPath);
});