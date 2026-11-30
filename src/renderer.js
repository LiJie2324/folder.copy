// renderer.js - 渲染层逻辑
// 负责：UI 交互、调用主进程、进度展示、结果渲染

const $ = (id) => document.getElementById(id);

const state = {
  dir1: null,
  dir2: null,
  diffs: [],
  extras: [],
  copyResults: null,
  deleteResults: null,
  ignoreRulesText: '',
  ignoreSource: '内置默认',  // '内置默认' | '源文件夹' | '自定义'
  ignoreExpanded: false,
  // 忽略规则保存状态：'saved' | 'dirty' | 'saving' | 'error'
  // dirty = 编辑了但还没存盘；saving = 防抖到点了正在写；saved = 已落盘；error = 写盘失败
  saveState: 'saved',
  lastSavedAt: null,  // 上次成功保存的时间（Date）
  // 文件夹关系
  profiles: [],
  activeProfileId: null,  // 当前绑定的关系 id
  // v2.0.1：命名表单的目标关系 id（双击 tab 名时记下）。
  //   表单只负责"重命名"，不再承担"新建"，保存时按这个 id 改名。
  renameProfileId: null,
  // v1.0.17：当前"UI 所属"的长任务（比对/拷贝/删除）。
  // 切换 tab 时置 null（作废），这样旧任务的进度事件和结果回写
  // 就不会再污染切换后的 tab 界面。
  activeTask: null,
  // v1.0.17：进度栅栏。
  //   lastProgressTaskId = 最近收到的进度事件携带的主进程任务 id
  //   progressFence     = 切 tab / 重置时把 lastProgressTaskId 抬高成栅栏，
  //                       之后凡是 taskId <= fence 的进度事件（属于已作废的旧任务）
  //                       一律丢弃，哪怕新任务已经开始了也不会被污染
  lastProgressTaskId: 0,
  progressFence: 0
};

// ---------- DOM 引用 ----------
const el = {
  dir1: $('dir1'),
  dir2: $('dir2'),
  btnPick1: $('btn-pick1'),
  btnPick2: $('btn-pick2'),
  btnOpen1: $('btn-open1'),  // v1.0.20：在资源管理器中打开源文件夹
  btnOpen2: $('btn-open2'),  // v1.0.20：在资源管理器中打开目标文件夹
  btnSwap: $('btn-swap'),
  btnCompare: $('btn-compare'),
  btnCopy: $('btn-copy'),
  btnDeleteExtras: $('btn-delete-extras'),
  btnReset: $('btn-reset'),
  btnOpenTarget: $('btn-open-target'),
  statusIcon: $('status-icon'),
  statusText: $('status-text'),
  progressFill: $('progress-fill'),
  progressInfo: $('progress-info'),
  diffList: $('diff-list'),
  statTotal: $('stat-total'),
  statMissing: $('stat-missing'),
  statChanged: $('stat-changed'),
  statExtra: $('stat-extra'),
  summaryCard: $('summary-card'),
  summaryTitle: $('summary-title'),
  summarySuccess: $('summary-success'),
  summaryFailed: $('summary-failed'),
  summaryTotal: $('summary-total'),
  // 忽略规则
  ignoreHeader: $('ignore-header'),
  ignoreBody: $('ignore-body'),
  ignoreBadge: $('ignore-badge'),
  ignoreSource: $('ignore-source'),
  ignoreSaveState: $('ignore-save-state'),
  ignoreToggleBtn: $('btn-ignore-toggle'),
  ignoreToggleIcon: $('ignore-toggle-icon'),
  ignoreToggleText: $('ignore-toggle-text'),
  ignoreTextarea: $('ignore-textarea'),
  btnIgnoreDefault: $('btn-ignore-default'),
  btnIgnoreLoad: $('btn-ignore-load'),
  btnIgnoreClear: $('btn-ignore-clear'),
  ignoreCard: document.querySelector('.ignore-card'),
  // 文件夹关系
  profileTabs: $('profile-tabs'),
  profileEmptyHint: $('profile-empty-hint'),
  profileNameForm: $('profile-name-form'),
  profileNameInput: $('profile-name-input'),
  profileNameOk: $('profile-name-ok'),
  profileNameCancel: $('profile-name-cancel'),
  btnProfileAdd: $('btn-profile-add'),
  btnProfileSave: $('btn-profile-save'),  // v1.0.15 新增：保存当前 tab 修改到当前关系
  profilePath: $('profile-path'),
  appVersion: $('app-version')  // v1.0.16：footer 版本号（从 package.json 动态读）
};

// ---------- 状态管理 ----------
function setStatus(icon, text, busy = false) {
  el.statusIcon.textContent = icon;
  el.statusText.textContent = text;
  el.statusIcon.classList.toggle('busy', busy);
}

function setProgress(percent, info = '') {
  if (percent === null) {
    // 不确定进度
    el.progressFill.classList.add('indeterminate');
    el.progressFill.style.width = '';
  } else {
    el.progressFill.classList.remove('indeterminate');
    el.progressFill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
  }
  el.progressInfo.textContent = info;
}

function resetProgress() {
  el.progressFill.classList.remove('indeterminate');
  el.progressFill.style.width = '0%';
  el.progressInfo.textContent = '';
}

function updateButtons() {
  const ready = state.dir1 && state.dir2 && state.dir1 !== state.dir2;
  el.btnCompare.disabled = !ready || (window.__busy === true);
  el.btnCopy.disabled = !state.diffs.length || (window.__busy === true);
  el.btnDeleteExtras.disabled = !state.extras.length || (window.__busy === true);
  // "+" 按钮：始终可点，点的时候检查状态给反馈（避免"按钮灰着没反应"的错觉）
  // 只要文件 IO 没冲突就不禁
  el.btnProfileAdd.disabled = window.__busy === true;
  // 📂 打开文件夹（v1.0.20）：按"是否已选目录"决定可用性。
  //    刻意不受 __busy 影响 —— 打开资源管理器是只读操作，
  //    拷贝/比对跑到一半时用户往往正想去目标目录里看看，锁掉反而是坏体验。
  el.btnOpen1.disabled = !state.dir1;
  el.btnOpen2.disabled = !state.dir2;
  el.btnOpen1.title = state.dir1
    ? `在资源管理器中打开源文件夹：${state.dir1}`
    : '请先选择源文件夹';
  el.btnOpen2.title = state.dir2
    ? `在资源管理器中打开目标文件夹：${state.dir2}`
    : '请先选择目标文件夹';
  // 💾 按钮（v1.0.15）：当前激活的关系存在 AND state.dir1/dir2 都已选 AND
  //   与当前关系的 dir1/dir2 不一致 → 视为"有未保存的修改"，可点。
  //   这样用户在 tab2 上改完 dir1/dir2，💾 按钮亮起，点一下就写回 P2。
  if (el.btnProfileSave) {
    const p = state.activeProfileId
      ? state.profiles.find((x) => x.id === state.activeProfileId)
      : null;
    const canSave = !!(
      p &&
      state.dir1 &&
      state.dir2 &&
      state.dir1 !== state.dir2 &&
      (p.dir1 !== state.dir1 || p.dir2 !== state.dir2) &&
      window.__busy !== true
    );
    el.btnProfileSave.disabled = !canSave;
    el.btnProfileSave.title = canSave
      ? `保存当前源/目标文件夹到关系"${p.name}"`
      : (p
          ? `当前关系"${p.name}"已是最新，无需保存`
          : '请先激活一个关系');
  }
}

function setBusy(busy) {
  window.__busy = busy;
  el.btnPick1.disabled = busy;
  el.btnPick2.disabled = busy;
  el.btnSwap.disabled = busy;
  updateButtons();
}

// ============================================================================
// v1.0.17：UI 任务归属（防止"比对/拷贝时切换 tab，任务被带入新 tab"）
// ============================================================================
// 每个长任务（比对/拷贝/删除）发起时记录一个 token，token 里带上发起时的
// profileId。onProgress 和 await 之后的"结果回写"都要先问 isUiTaskActive(token)：
//   - 切 tab 时 invalidateUiTask() 会把 state.activeTask 置 null
//   - 于是旧任务余下的进度事件、以及 await 完成后想写结果的动作，
//     都会被判定为"已作废"，直接丢弃，不碰新 tab 的界面
let uiTaskSeq = 0;

/** 开始一个 UI 任务，返回 token（同时把它登记为"当前唯一有效任务"） */
function beginUiTask(kind) {
  const token = { seq: ++uiTaskSeq, kind, profileId: state.activeProfileId };
  state.activeTask = token;
  return token;
}

/** token 是否仍是当前有效任务（没被切 tab 作废、没被新任务顶替） */
function isUiTaskActive(token) {
  return state.activeTask === token;
}

/** 作废当前 UI 任务（切换 tab / 重置 / 重置任务时调用） */
function invalidateUiTask() {
  state.activeTask = null;
}

// ---------- 文件夹选择 ----------
// v1.0.14：把 state.dir1/dir2 作为 defaultPath 传入，
// 让 dialog 默认打开"上次选的目录"；空时主进程会回退到平台根（不是 home）。
el.btnPick1.addEventListener('click', async () => {
  const path = await window.api.selectFolder(state.dir1);
  if (path) {
    state.dir1 = path;
    el.dir1.value = path;
    // 重置之前的比对结果
    state.diffs = [];
    state.extras = [];
    state.copyResults = null;
    state.deleteResults = null;
    el.summaryCard.classList.add('hidden');
    renderDiffList();
    updateDiffStats();
    resetProgress();
    setStatus('📁', `已选择源文件夹：${path}`);
    // v1.0.19：不再自动切换 tab（改动属于当前 tab）。刷新 UI 后，
    // 只有"空槽"关系会被自动填上目录；已有内容的关系等用户按 💾。
    refreshProfileUiAfterFolderChange();
    persistDirsToActiveProfile(false);
  }
});

el.btnPick2.addEventListener('click', async () => {
  const path = await window.api.selectFolder(state.dir2);
  if (path) {
    state.dir2 = path;
    el.dir2.value = path;
    state.diffs = [];
    state.extras = [];
    state.copyResults = null;
    state.deleteResults = null;
    el.summaryCard.classList.add('hidden');
    renderDiffList();
    updateDiffStats();
    resetProgress();
    setStatus('📁', `已选择目标文件夹：${path}`);
    // v1.0.19：同上，改动留在当前 tab；空槽会被自动填上目录。
    refreshProfileUiAfterFolderChange();
    persistDirsToActiveProfile(false);
  }
});

// ---------- 在资源管理器/访达中打开目录 ----------
// v1.0.20：源/目标输入框右侧各加一个 📂 按钮。
// 主进程返回 { ok, error }，失败时把原因显示到状态栏 ——
// 用户最常见的失败是"目录已经被删除或改名"，静默失败会让人以为是按钮坏了。
async function openFolderInShell(folderPath, label) {
  if (!folderPath) {
    setStatus('⚠️', `尚未选择${label}`);
    return;
  }
  try {
    const res = await window.api.openFolder(folderPath);
    if (res && res.ok === false) {
      setStatus('⚠️', `打开${label}失败：${res.error}`);
      return;
    }
    setStatus('📂', `已在文件管理器中打开${label}`);
  } catch (err) {
    setStatus('❌', `打开${label}失败：${err.message}`);
  }
}

el.btnOpen1.addEventListener('click', () => openFolderInShell(state.dir1, '源文件夹'));
el.btnOpen2.addEventListener('click', () => openFolderInShell(state.dir2, '目标文件夹'));

// ---------- 互换源/目标文件夹 ----------
el.btnSwap.addEventListener('click', async () => {
  if (window.__busy) return;
  if (!state.dir1 && !state.dir2) {
    setStatus('ℹ️', '尚未选择文件夹，无法互换');
    return;
  }

  // 交换两个文件夹路径
  const tmp = state.dir1;
  state.dir1 = state.dir2;
  state.dir2 = tmp;
  el.dir1.value = state.dir1 || '';
  el.dir2.value = state.dir2 || '';

  // 方向反转，之前的比对结果全部失效，清空
  state.diffs = [];
  state.extras = [];
  state.copyResults = null;
  state.deleteResults = null;
  el.summaryCard.classList.add('hidden');
  renderDiffList();
  updateDiffStats();
  resetProgress();

  if (state.dir1 && state.dir2) {
    setStatus('🔄', '已互换源/目标文件夹，请重新比对');
  } else {
    setStatus('🔄', '已互换（请补选缺失的文件夹）');
  }
  refreshProfileUiAfterFolderChange();
  // v1.0.18：互换后的新方向要持久化到当前激活的关系，
  // 否则重启后又回到互换前的方向。
  // v1.0.19：force=true —— 互换是明确的方向语义动作，非空槽也直接写回。
  await persistDirsToActiveProfile(true);
});

/** 把当前 state.dir1/dir2 写回当前激活的关系（落盘）。
 *
 * v1.0.18 引入（原名 persistSwappedDirection，只服务互换），
 * v1.0.19 泛化并把"是否强制"变成参数。
 *
 * @param {boolean} force
 *   true  —— 强制写回。用于"互换源/目标"这类明确的方向语义动作
 *            （用户报告过"调换源和目标后关系没保存下来"）。
 *   false —— 只在当前关系是**空槽**（dir1/dir2 都为 null）时写回。
 *            用于手选目录：新建的空槽 tab 选完两个目录就自动填上，
 *            而已有内容的关系**不自动改写** —— 避免用户"随手点点看"
 *            就把关系改坏了（v1.0.12 曾被抱怨"把第一个 tab 给修改了"）。
 *
 * 跳过规则（无论 force 与否）：
 *  1) 两边没选齐 / 两边相同 / 没有激活关系 / 关系不存在 → 跳过
 *  2) 已经与关系里存的值一致 → 跳过（无需写）
 *  3) force=false 且当前关系不是空槽 → 跳过（等用户按 💾 手动保存）
 *
 * 注意：本函数会 renderProfileTabs + updateButtons，
 * 因此调用方不需要再单独刷新（但幂等，重复调无害）。
 */
async function persistDirsToActiveProfile(force) {
  if (!state.dir1 || !state.dir2 || state.dir1 === state.dir2) return;
  const id = state.activeProfileId;
  if (!id) return;
  const p = state.profiles.find((x) => x.id === id);
  if (!p) return;
  if (p.dir1 === state.dir1 && p.dir2 === state.dir2) return; // 已一致，无需写
  const isBlankSlot = !p.dir1 && !p.dir2;
  if (!force && !isBlankSlot) return; // 非空槽的手选改动 → 等 💾
  try {
    // name 传 null → 主进程保持原名
    await window.api.updateProfile(p.id, null, state.dir1, state.dir2);
    const data = await window.api.listProfiles();
    state.profiles = data.profiles || [];
    state.__profileFilePath = data.filePath || '';
    renderProfileTabs();
    updateButtons();
    setStatus('💾', isBlankSlot
      ? `已把目录写入关系「${p.name}」`
      : `已保存到关系「${p.name}」`);
  } catch (err) {
    setStatus('❌', `保存关系失败：${err.message}`);
  }
}

// ---------- 比对 ----------
el.btnCompare.addEventListener('click', async () => {
  if (!state.dir1 || !state.dir2) return;
  if (state.dir1 === state.dir2) {
    setStatus('⚠️', '两个文件夹不能相同');
    return;
  }

  // v1.0.17：登记 UI 任务归属。若期间用户切了 tab，
  // token 会被 invalidate，下面的结果回写会被跳过。
  const token = beginUiTask('compare');

  setBusy(true);
  setStatus('🔍', '正在比对文件夹...', true);
  setProgress(null, '准备中...');

  try {
    const data = await window.api.compareFolders(state.dir1, state.dir2, state.ignoreRulesText);
    if (!isUiTaskActive(token)) return; // 已切换 tab → 丢弃结果，不碰新 tab 界面
    state.diffs = data.diffs;
    state.extras = data.extras || [];
    state.copyResults = null;
    state.deleteResults = null;
    el.summaryCard.classList.add('hidden');
    renderDiffList();
    updateDiffStats();
    const skipMsg = data.skippedCount > 0 ? `，忽略 ${data.skippedCount} 项` : '';
    const extraMsg = data.extraCount > 0 ? `，${data.extraCount} 个多余文件（仅目标存在）` : '';
    setProgress(100, `扫描 ${data.total1} / ${data.total2} 个文件${skipMsg}，发现 ${data.diffCount} 个差异${extraMsg}`);
    const hasDiff = data.diffCount > 0 || data.extraCount > 0;
    setStatus(hasDiff ? '⚠️' : '✅',
      hasDiff
        ? `发现 ${data.diffCount} 个差异文件、${data.extraCount} 个多余文件${skipMsg}`
        : '🎉 两个文件夹完全一致');
  } catch (err) {
    if (!isUiTaskActive(token)) return; // 已切换 tab → 错误也不写到新 tab
    if (err && err.message && err.message.indexOf('任务已取消') >= 0) {
      setStatus('⏹', '比对已取消（你切换了关系）');
      setProgress(0, '');
    } else {
      setStatus('❌', `比对失败：${err.message}`);
      setProgress(0, '');
    }
  } finally {
    // 只有 token 还是当前有效任务时才解锁/清 token；
    // 若已被切 tab 作废，切 tab 那一步已经处理过解锁了。
    if (isUiTaskActive(token)) {
      state.activeTask = null;
      setBusy(false);
    }
  }
});

// ---------- 拷贝 ----------
el.btnCopy.addEventListener('click', async () => {
  if (!state.diffs.length) return;

  // 二次确认
  const ok = confirm(
    `即将把 ${state.diffs.length} 个差异文件从源文件夹拷贝到目标文件夹。\n\n` +
    `目标：${state.dir2}\n\n` +
    `目标文件夹中同名文件将被覆盖。是否继续？`
  );
  if (!ok) return;

  // v1.0.17：登记 UI 任务归属 + 快照参数（避免切 tab 后 state 被清空）
  const token = beginUiTask('copy');
  const targetDir2 = state.dir2;
  const snapshotDiffs = state.diffs.slice();

  setBusy(true);
  setStatus('📋', '正在拷贝差异文件...', true);
  setProgress(0, '准备拷贝...');

  try {
    const result = await window.api.copyDiffs(targetDir2, snapshotDiffs);
    if (!isUiTaskActive(token)) return; // 已切换 tab → 丢弃结果
    state.copyResults = result;
    renderDiffList(); // 更新每项的拷贝状态
    showSummary(result, '📊 拷贝结果汇总');
    setProgress(100, `成功 ${result.successCount}，失败 ${result.failCount}`);
    setStatus(result.failCount === 0 ? '✅' : '⚠️',
      `拷贝完成：成功 ${result.successCount}，失败 ${result.failCount}`);
  } catch (err) {
    if (!isUiTaskActive(token)) return;
    if (err && err.message && err.message.indexOf('任务已取消') >= 0) {
      setStatus('⏹', '拷贝已取消（你切换了关系），已拷贝的文件不会回滚');
    } else {
      setStatus('❌', `拷贝失败：${err.message}`);
    }
  } finally {
    if (isUiTaskActive(token)) {
      state.activeTask = null;
      setBusy(false);
    }
  }
});

// ---------- 删除多余文件 ----------
el.btnDeleteExtras.addEventListener('click', async () => {
  if (!state.extras.length) return;

  // 二次确认（危险操作）
  const ok = confirm(
    `即将删除 ${state.extras.length} 个多余文件（仅存在于目标文件夹，源文件夹中没有）。\n\n` +
    `目标：${state.dir2}\n\n` +
    `⚠️ 文件将被移入系统回收站（可恢复），是否继续？`
  );
  if (!ok) return;

  // v1.0.17：登记 UI 任务归属 + 快照参数
  const token = beginUiTask('delete');
  const snapshotExtras = state.extras.slice();

  setBusy(true);
  setStatus('🗑', '正在删除多余文件...', true);
  setProgress(0, '准备删除...');

  try {
    const result = await window.api.deleteExtras(snapshotExtras);
    if (!isUiTaskActive(token)) return; // 已切换 tab → 丢弃结果
    state.deleteResults = result;
    renderDiffList(); // 更新每项的删除状态
    showSummary(result, '🗑 删除结果汇总');
    setProgress(100, `成功 ${result.successCount}，失败 ${result.failCount}`);
    setStatus(result.failCount === 0 ? '✅' : '⚠️',
      `删除完成：成功 ${result.successCount}，失败 ${result.failCount}`);
  } catch (err) {
    if (!isUiTaskActive(token)) return;
    if (err && err.message && err.message.indexOf('任务已取消') >= 0) {
      setStatus('⏹', '删除已取消（你切换了关系），已删除的文件在回收站中');
    } else {
      setStatus('❌', `删除失败：${err.message}`);
    }
  } finally {
    if (isUiTaskActive(token)) {
      state.activeTask = null;
      setBusy(false);
    }
  }
});

// ---------- 重置 ----------
el.btnReset.addEventListener('click', resetAll);
window.api.onReset(resetAll);

function resetAll() {
  // v1.0.17：重置时也作废当前 UI 任务（正在跑的任务结果不再回写），
  // 抬高进度栅栏挡住残余进度，并通知主进程取消。
  state.progressFence = state.lastProgressTaskId;
  invalidateUiTask();
  if (window.__busy) {
    window.api.cancelTask().catch(() => {});
  }
  state.dir1 = null;
  state.dir2 = null;
  state.diffs = [];
  state.extras = [];
  state.copyResults = null;
  state.deleteResults = null;
  el.dir1.value = '';
  el.dir2.value = '';
  el.summaryCard.classList.add('hidden');
  resetProgress();
  renderDiffList();
  updateDiffStats();
  setStatus('⏸', '请选择两个文件夹后开始比对');
  setBusy(false);
}

// ============================================================================
// 文件夹关系（profile）管理
// ============================================================================

/** 刷新关系 tab 列表，保留当前选中的 activeProfileId */
function renderProfileTabs() {
  const wrap = el.profileTabs;
  // 移除所有现有 tab 元素（保留 .profile-empty-hint 占位）
  wrap.querySelectorAll('.profile-tab').forEach((n) => n.remove());

  for (const p of state.profiles) {
    const tab = document.createElement('div');
    tab.className = 'profile-tab' + (p.id === state.activeProfileId ? ' active' : '');
    tab.dataset.id = p.id;
    tab.setAttribute('role', 'tab');
    // tooltip 里带上「双击名称可重命名」的提示，避免重命名入口藏得太深
    tab.title = `${p.name}\n源：${p.dir1 || '(未设置)'}\n目标：${p.dir2 || '(未设置)'}\n双击名称可重命名`;

    const name = document.createElement('span');
    name.className = 'tab-name';
    name.textContent = p.name;
    tab.appendChild(name);

    const close = document.createElement('button');
    close.className = 'tab-close';
    close.type = 'button';
    close.dataset.action = 'close';
    close.dataset.id = p.id;
    close.title = '删除此关系';
    close.setAttribute('aria-label', `关闭 ${p.name}`);
    close.textContent = '×';
    tab.appendChild(close);

    wrap.appendChild(tab);
  }

  // 暂无关系时显示占位
  el.profileEmptyHint.style.display = state.profiles.length === 0 ? '' : 'none';

  el.profilePath.textContent = state.__profileFilePath
    ? `关系文件：${state.__profileFilePath}`
    : '';
  el.profilePath.title = state.__profileFilePath || '';
}

/** 工具：从路径取最后一段（兼容 Windows/Posix） */
function baseName(p) {
  if (!p) return '';
  return p.split(/[\\/]/).pop() || p;
}

/** 用户手动选了文件夹（pick1/pick2/互换）后刷新关系 UI。
 *
 * v1.0.19 重要变更：**彻底移除"完美匹配 → 自动切换 tab"**。
 *
 * 旧行为（v1.0.12 ~ v1.0.18）：选完两个目录后，如果这一对路径正好等于
 * 某个已有关系，就把 activeProfileId 抢到那个关系上（高亮它的 tab）。
 *
 * 为什么必须删掉 —— 用户连续报告的两个 bug 都是它引起的：
 *   在新建的"空槽" tab 上选源/目标，只要这对目录恰好等于 tab1 的关系，
 *   激活态就被抢到 tab1。用户看到的是"我在新 tab 设的目录跑到 tab1 去了，
 *   新 tab 变空了"。
 *
 * 根因是**语义错位**：tab UI 下"切换关系"是用户点 tab 的显式动作，
 * 不该由"目录恰好相等"这种隐式巧合触发。用户的心理模型是
 * 「我在哪个 tab 操作，改动就属于哪个 tab」——这条已被验证过三次
 * （v1.0.12 的"把第一个 tab 给修改了"、v1.0.13 的空槽串台、本次两个 bug）。
 *
 * 现在这里只做一件事：刷新 tab 列表和按钮状态。激活态只由
 * 点击 tab（activateProfile）和新建（btnProfileAdd 立即创建）改变。
 *
 * 数据落盘由调用方另外调 persistDirsToActiveProfile()，且刻意不在这里调，
 * 避免 swap 场景下 refresh + force 写回两次并发写 profiles.json。
 */
function refreshProfileUiAfterFolderChange() {
  renderProfileTabs();
  updateButtons();
}

/** 从主进程拉取关系列表，自动应用上次的活动关系 */
async function loadProfiles() {
  try {
    const data = await window.api.listProfiles();
    state.profiles = data.profiles || [];
    state.activeProfileId = data.lastUsedProfileId || null;
    state.__profileFilePath = data.filePath || '';

    // 如果上次有活动关系且它仍然存在，自动填到 dir1/dir2
    if (state.activeProfileId) {
      const p = state.profiles.find((x) => x.id === state.activeProfileId);
      if (p) {
        state.dir1 = p.dir1;
        state.dir2 = p.dir2;
        el.dir1.value = p.dir1;
        el.dir2.value = p.dir2;
        setStatus('🔗', `已应用关系：${p.name}`);
      } else {
        state.activeProfileId = null;
      }
    }
    renderProfileTabs();
    updateButtons();
  } catch (err) {
    setStatus('❌', `加载关系列表失败：${err.message}`);
  }
}

/** 应用某个关系：填 dir1/dir2 + 写主进程 + 更新 UI */
async function activateProfile(id) {
  const p = state.profiles.find((x) => x.id === id);
  if (!p) return;

  // v1.0.17：切换 tab 前，若正有比对/拷贝/删除任务在跑，先取消 + 作废 UI 任务，
  // 避免"上一个 tab 正在处理的任务被带入切换后的 tab"：
  //   1) invalidateUiTask() → 旧任务余下的进度事件与结果回写全部被丢弃
  //   2) cancelTask()       → 通知主进程在下一个检查点退出，释放 isBusy
  //   3) setBusy(false)     → 立即解开渲染层按钮锁，新 tab 可正常操作
  //   4) 抬高进度栅栏       → 挡住旧任务残余进度（即使新任务已经发起）
  state.progressFence = state.lastProgressTaskId;
  if (window.__busy) {
    invalidateUiTask();
    window.api.cancelTask().catch(() => {});
    setBusy(false);
  }

  state.activeProfileId = id;
  // v1.0.13：profile.dir1/dir2 可能为 null（新建但未选目录的"空槽"），
  // 用 || 把 null/undefined 安全映射成空串再写回输入框，
  // 否则 el.dir1.value = null 会被 DOM 转成字符串 "null"。
  state.dir1 = p.dir1 || null;
  state.dir2 = p.dir2 || null;
  el.dir1.value = p.dir1 || '';
  el.dir2.value = p.dir2 || '';
  // 清掉旧结果（含上一个 tab 残留的比对/拷贝进度与结果）
  state.diffs = [];
  state.extras = [];
  state.copyResults = null;
  state.deleteResults = null;
  el.summaryCard.classList.add('hidden');
  renderDiffList();
  updateDiffStats();
  resetProgress();
  if (p.dir1 && p.dir2) {
    setStatus('🔗', `已切换到关系：${p.name}`);
  } else {
    setStatus('➕', `已新建关系"${p.name}"，请为它选择两个文件夹`);
  }
  renderProfileTabs();
  try {
    await window.api.setLastUsedProfile(id);
  } catch (err) {
    setStatus('❌', `设置活动关系失败：${err.message}`);
  }
  updateButtons();
}

/** 事件委托：tab 列表统一监听 click，分发到切换 / 删除 */
el.profileTabs.addEventListener('click', async (e) => {
  const closeBtn = e.target.closest('.tab-close');
  if (closeBtn) {
    e.stopPropagation();
    await deleteProfileById(closeBtn.dataset.id);
    return;
  }
  const tab = e.target.closest('.profile-tab');
  if (tab && tab.dataset.id) {
    if (tab.classList.contains('active')) return; // 当前已激活，不重复
    await activateProfile(tab.dataset.id);
  }
});

/** 双击 tab 名 → 重命名（v2.0.1 起，命名表单的唯一入口）。
 *  用 dataset.id 直接定位，不依赖 activeProfileId：dblclick 前会先派发两次
 *  click，activateProfile 内部会重建 tab DOM，旧节点可能已 detached。
 */
el.profileTabs.addEventListener('dblclick', (e) => {
  const nameEl = e.target.closest('.tab-name');
  if (!nameEl) return;
  const tab = nameEl.closest('.profile-tab');
  if (!tab || !tab.dataset.id) return;
  e.stopPropagation();
  const p = state.profiles.find((x) => x.id === tab.dataset.id);
  if (!p) return;

  state.renameProfileId = p.id;
  el.profileNameInput.value = p.name;
  el.profileNameForm.classList.remove('hidden');
  el.profileNameInput.focus();
  el.profileNameInput.select();
  setStatus('✏️', `重命名关系"${p.name}"，输入新名字后按保存`);
});

/** 按 id 删除关系（可独立调用） */
async function deleteProfileById(id) {
  if (!id) return;
  const p = state.profiles.find((x) => x.id === id);
  if (!p) return;
  if (!confirm(`确定要删除关系"${p.name}"吗？\n\n源：${p.dir1}\n目标：${p.dir2}`)) return;

  // v1.0.17：删除的是当前激活关系且正有任务在跑时，取消任务 + 作废 UI 归属，
  // 避免任务结果回写到一个已经不存在的 tab 上下文里。
  if (state.activeProfileId === id && window.__busy) {
    state.progressFence = state.lastProgressTaskId;
    invalidateUiTask();
    window.api.cancelTask().catch(() => {});
    setBusy(false);
  }

  try {
    await window.api.deleteProfile(id);
    if (state.activeProfileId === id) {
      state.activeProfileId = null;
      await window.api.setLastUsedProfile(null).catch(() => {});
    }
    const data = await window.api.listProfiles();
    state.profiles = data.profiles || [];
    state.__profileFilePath = data.filePath || '';
    renderProfileTabs();
    updateButtons();
    setStatus('🗑', `已删除关系：${p.name}`);
  } catch (err) {
    setStatus('❌', `删除关系失败：${err.message}`);
  }
}

/** "+" 按钮（v2.0.1）：**立即**在末尾新建一个空槽关系并切换过去。
 *
 * 修复的 bug：旧实现点 + 只展开内嵌命名表单，既不创建 tab、也不切换、
 * 更不清空界面 —— 源/目标输入框仍显示当前 tab 的目录，默认名还取当前
 * tab 的目录名，用户看到的就是"在当前标签上修改"；随后点 💾（或误以为
 * 表单里的"保存"就是新建）走的是 updateProfile(activeProfileId)，
 * 结果把当前 tab 的配置替换了，而不是在最后新建一个。
 *
 * 现在："新建"与"命名/保存"彻底解耦 ——
 *   1) 不依赖当前 tab 的任何目录状态（新建的是空槽），在任何 tab 上都能点
 *   2) 立即 push 新关系 → activateProfile 切过去 → 界面清空、新 tab 高亮
 *   3) 用户随后在新 tab 上选源/目标即可；想改名就双击 tab 名
 */
el.btnProfileAdd.addEventListener('click', async (e) => {
  e.stopPropagation(); // 防止冒泡到 #profile-tabs 的事件委托器
  if (window.__busy) return;
  cancelProfileNameForm(); // 收起可能残留的重命名表单

  // 默认名按序号递增，与后端 profile_save 的兜底规则一致
  const defaultName = `新建关系 ${state.profiles.length + 1}`;
  try {
    // 关键：dir1/dir2 传 null → 新关系以"空槽"落盘，不带当前 tab 的目录
    const res = await window.api.saveProfile(defaultName, null, null);
    if (!res || !res.profile || !res.profile.id) {
      throw new Error('后端未返回新关系 id');
    }
    // 重新拉一次列表，保证 UI 与磁盘一致（含 filePath 供状态栏显示）
    const data = await window.api.listProfiles();
    state.profiles = data.profiles || [];
    state.__profileFilePath = data.filePath || '';
    // activateProfile 会清空 dir1/dir2、清空比对结果、刷新 tab 列表、
    // 写 lastUsedProfile，并给出「已新建关系…请为它选择两个文件夹」提示
    await activateProfile(res.profile.id);
  } catch (err) {
    setStatus('❌', `新建关系失败：${err.message}`);
  }
});

/** 命名表单：保存按钮（v2.0.1 起改为「重命名」）
 *
 * 表单的唯一入口是双击 tab 名，目标 id 记在 state.renameProfileId。
 * 这里**只改名字**，绝不新建关系，也绝不碰别的 tab。
 *
 * 注意：后端 profile_update 会用传入的 dir1/dir2 直接覆盖存储值，
 * 而 api.js 里 `dir1 || null` 会把空值转成 null。所以必须把该关系
 * 当前的目录原样回传，否则重命名会把已设好的目录清空。
 */
el.profileNameOk.addEventListener('click', async () => {
  const name = (el.profileNameInput.value || '').trim();
  if (!name) {
    setStatus('⚠️', '名字不能为空');
    el.profileNameInput.focus();
    return;
  }
  const id = state.renameProfileId || state.activeProfileId;
  const p = id ? state.profiles.find((x) => x.id === id) : null;
  if (!p) {
    setStatus('⚠️', '未找到要重命名的关系');
    cancelProfileNameForm();
    return;
  }
  if (p.name === name) { // 没改名，直接收起
    cancelProfileNameForm();
    return;
  }
  try {
    // dir1/dir2 原样回传 → 后端只改 name，目录保持不变
    await window.api.updateProfile(p.id, name, p.dir1, p.dir2);
    const data = await window.api.listProfiles();
    state.profiles = data.profiles || [];
    state.__profileFilePath = data.filePath || '';
    cancelProfileNameForm();
    renderProfileTabs();
    updateButtons();
    setStatus('✏️', `关系已重命名为"${name}"`);
  } catch (err) {
    setStatus('❌', `重命名失败：${err.message}`);
  }
});

/** 命名表单：取消按钮 */
el.profileNameCancel.addEventListener('click', cancelProfileNameForm);

/** 命名表单：Enter 保存，Esc 取消 */
el.profileNameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    el.profileNameOk.click();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    cancelProfileNameForm();
  }
});

function cancelProfileNameForm() {
  el.profileNameForm.classList.add('hidden');
  el.profileNameInput.value = '';
  state.renameProfileId = null;
}

/** 💾 按钮（v1.0.15）：把 state.dir1/dir2 写回当前激活的关系
 *
 * 解决问题：在 tab2 改了 dir1/dir2 后，切走再切回看到的是 profile 创建时的
 * 旧值（旧实现根本没让 UI 修改回流到 profile 数据里）。现在：
 *   - 用户在激活的 profile 上改了 dir1/dir2 → 💾 自动亮起（updateButtons 判断）
 *   - 点 💾 → 调 profile:update 把 dir1/dir2 写回 profile 的数据
 *   - 写回后切走再切回，UI 输入框显示的才是修改后的值
 *
 * 与 `+` 按钮的关系（v2.0.1）：+ 立即在末尾新建空槽 tab 并切过去，
 * 💾 永远"保存当前 tab 的修改"，双击 tab 名可重命名。三者语义分开，不混用。
 * 因为 + 已经把 activeProfileId 切到新 tab，💾 不可能再误改到旧 tab 上。
 */
el.btnProfileSave.addEventListener('click', async () => {
  if (window.__busy) return;
  if (!state.activeProfileId) {
    setStatus('⚠️', '当前没有激活的关系');
    return;
  }
  const p = state.profiles.find((x) => x.id === state.activeProfileId);
  if (!p) return;
  if (!state.dir1 || !state.dir2) {
    setStatus('⚠️', '请先选择源和目标文件夹');
    return;
  }
  if (state.dir1 === state.dir2) {
    setStatus('⚠️', '源和目标不能是同一个文件夹');
    return;
  }
  if (p.dir1 === state.dir1 && p.dir2 === state.dir2) {
    setStatus('ℹ️', `当前关系"${p.name}"已是最新，无需保存`);
    return;
  }
  try {
    // name 传 null，让主进程保持原名
    await window.api.updateProfile(p.id, null, state.dir1, state.dir2);
    const data = await window.api.listProfiles();
    state.profiles = data.profiles || [];
    state.__profileFilePath = data.filePath || '';
    // 刷新 UI tab 列表（dir1/dir2 改变 → title 改变）
    renderProfileTabs();
    updateButtons();
    setStatus('💾', `已更新关系"${p.name}"的目录`);
  } catch (err) {
    setStatus('❌', `更新关系失败：${err.message}`);
  }
});

// ---------- 渲染差异列表 ----------
function renderDiffList() {
  const totalItems = state.diffs.length + state.extras.length;
  if (totalItems === 0) {
    el.diffList.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">📂</div>
        <p>暂无差异文件</p>
        <p class="empty-hint">选择两个文件夹后点击"开始比对"</p>
      </div>
    `;
    return;
  }

  // 拷贝结果索引：relPath -> { status, error }
  const copyMap = new Map();
  if (state.copyResults && state.copyResults.results) {
    state.copyResults.results.forEach((r) => copyMap.set(r.relPath, r));
  }
  // 删除结果索引：relPath -> { status, error }
  const deleteMap = new Map();
  if (state.deleteResults && state.deleteResults.results) {
    state.deleteResults.results.forEach((r) => deleteMap.set(r.relPath, r));
  }

  // 正向差异（源 → 目标拷贝）
  const diffHtml = state.diffs.map((d) => {
    const reasonClass =
      d.reason === '缺失' ? 'diff-reason-missing' :
      d.reason === '内容不同' ? 'diff-reason-changed' :
      'diff-reason-failed';
    const copyResult = copyMap.get(d.relPath);
    let statusHtml = '';
    if (copyResult) {
      statusHtml = copyResult.status === 'success'
        ? '<span class="diff-status diff-status-success">✓ 已拷贝</span>'
        : `<span class="diff-status diff-status-failed" title="${escapeHtml(copyResult.error || '')}">✕ 失败</span>`;
    }
    return `
      <div class="diff-item">
        <span class="diff-reason ${reasonClass}">${escapeHtml(d.reason)}</span>
        <span class="diff-path" title="${escapeHtml(d.relPath)}">${escapeHtml(d.relPath)}</span>
        ${statusHtml}
      </div>
    `;
  });

  // 反向差异（仅目标存在，将被删除）
  const extraHtml = state.extras.map((d) => {
    const deleteResult = deleteMap.get(d.relPath);
    let statusHtml = '';
    if (deleteResult) {
      statusHtml = deleteResult.status === 'success'
        ? '<span class="diff-status diff-status-success">✓ 已删除</span>'
        : `<span class="diff-status diff-status-failed" title="${escapeHtml(deleteResult.error || '')}">✕ 失败</span>`;
    }
    return `
      <div class="diff-item">
        <span class="diff-reason diff-reason-extra">多余</span>
        <span class="diff-path" title="${escapeHtml(d.relPath)}">${escapeHtml(d.relPath)}</span>
        ${statusHtml}
      </div>
    `;
  });

  el.diffList.innerHTML = diffHtml.concat(extraHtml).join('');
}

function updateDiffStats() {
  const total = state.diffs.length + state.extras.length;
  const missing = state.diffs.filter((d) => d.reason === '缺失').length;
  const changed = state.diffs.filter((d) => d.reason === '内容不同').length;
  const extra = state.extras.length;
  el.statTotal.textContent = total;
  el.statMissing.textContent = missing;
  el.statChanged.textContent = changed;
  el.statExtra.textContent = extra;
}

function showSummary(result, title) {
  el.summaryCard.classList.remove('hidden');
  if (title) el.summaryTitle.textContent = title;
  el.summarySuccess.textContent = result.successCount;
  el.summaryFailed.textContent = result.failCount;
  el.summaryTotal.textContent = result.successCount + result.failCount;
  // 滚动到汇总
  el.summaryCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ---------- 打开目标文件夹（汇总卡片里的按钮，复用上面的统一实现） ----------
el.btnOpenTarget.addEventListener('click', () => {
  openFolderInShell(state.dir2, '目标文件夹');
});

// ---------- 进度事件 ----------
window.api.onProgress((data) => {
  // v1.0.17 双重防护：
  //  1) 栅栏：taskId <= progressFence 的事件属于"切换 tab 时作废掉的旧任务"，
  //     直接丢弃——即便新任务已经发起，旧任务的残余进度也污染不了它。
  //  2) 归属：state.activeTask 为 null 时（切 tab 后还没有新任务）也不处理。
  if (typeof data.taskId === 'number') {
    state.lastProgressTaskId = data.taskId;
    if (data.taskId <= state.progressFence) return;
  }
  if (!state.activeTask) return;

  const { stage, phase } = data;

  if (stage === 'scan' && phase === 'start') {
    setProgress(null, data.message || '');
  } else if (stage === 'scan' && phase === 'progress') {
    setProgress(null, data.message || '');
  } else if (stage === 'compare') {
    if (phase === 'progress') {
      const pct = data.total > 0 ? (data.processed / data.total) * 100 : 0;
      setProgress(pct, `比对中 ${data.processed} / ${data.total}，已发现 ${data.diffCount} 个差异`);
    } else if (phase === 'done') {
      setProgress(100, data.message || '');
    }
  } else if (stage === 'copy') {
    if (phase === 'progress') {
      const pct = data.total > 0 ? (data.processed / data.total) * 100 : 0;
      setProgress(pct, `拷贝 ${data.processed} / ${data.total}：${data.currentFile || ''}`);
    } else if (phase === 'done') {
      setProgress(100, data.message || '');
    }
  } else if (stage === 'delete') {
    if (phase === 'progress') {
      const pct = data.total > 0 ? (data.processed / data.total) * 100 : 0;
      setProgress(pct, `删除 ${data.processed} / ${data.total}：${data.currentFile || ''}`);
    } else if (phase === 'done') {
      setProgress(100, data.message || '');
    }
  }
});

// ---------- 工具函数 ----------
function escapeHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 解析规则文本为有效规则数组（用于计数） */
function countValidRules(text) {
  if (!text) return 0;
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#')).length;
}

/** 更新忽略规则徽章和来源显示 */
let userIgnorePath = ''; // 启动时异步获取，持久化规则文件的实际路径

function updateIgnoreBadge() {
  const count = countValidRules(state.ignoreRulesText);
  el.ignoreBadge.textContent = `${count} 条`;
  const sourceLabel = state.ignoreSource
    ? `· 来源：${state.ignoreSource}${userIgnorePath ? ` · ${userIgnorePath}` : ''}`
    : (userIgnorePath ? `· ${userIgnorePath}` : '');
  el.ignoreSource.textContent = sourceLabel;
  el.ignoreSource.title = userIgnorePath || '';
}

// ---------- 忽略规则：展开/折叠 ----------
function setIgnoreExpanded(expanded) {
  state.ignoreExpanded = expanded;
  el.ignoreBody.classList.toggle('hidden', !expanded);
  el.ignoreToggleIcon.textContent = expanded ? '▲' : '▼';
  el.ignoreToggleText.textContent = expanded ? '收起' : '展开';
  el.ignoreCard.classList.toggle('collapsed', !expanded);
}

el.ignoreHeader.addEventListener('click', (e) => {
  // 防止 textarea 内的点击穿透
  if (e.target.closest('.ignore-body')) return;
  setIgnoreExpanded(!state.ignoreExpanded);
});
el.ignoreToggleBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  setIgnoreExpanded(!state.ignoreExpanded);
});

// ---------- 忽略规则：实时统计 ----------
let ignoreSaveTimer = null;

/** 更新保存状态徽章 */
function updateSaveState() {
  const el2 = el.ignoreSaveState;
  el2.classList.remove('saved', 'dirty', 'saving', 'error');
  el2.classList.add(state.saveState);
  if (state.saveState === 'saved') {
    if (state.lastSavedAt) {
      const hh = String(state.lastSavedAt.getHours()).padStart(2, '0');
      const mm = String(state.lastSavedAt.getMinutes()).padStart(2, '0');
      const ss = String(state.lastSavedAt.getSeconds()).padStart(2, '0');
      el2.textContent = `✓ 已保存 ${hh}:${mm}:${ss}`;
    } else {
      el2.textContent = '✓ 已保存';
    }
    el2.title = '规则已保存到本地文件';
  } else if (state.saveState === 'dirty') {
    el2.textContent = '● 未保存';
    el2.title = '有未保存的修改，停止编辑后会自动保存';
  } else if (state.saveState === 'saving') {
    el2.textContent = '⟳ 保存中…';
    el2.title = '正在写入本地文件';
  } else if (state.saveState === 'error') {
    el2.textContent = '⚠ 保存失败';
    el2.title = '写入本地文件失败，详见底部状态栏';
  }
}

/** 真正执行一次保存（被 schedule + persistNow 复用） */
async function doSaveUserIgnore() {
  const snapshot = el.ignoreTextarea.value; // 拍下保存时刻的内容
  state.saveState = 'saving';
  updateSaveState();
  try {
    const res = await window.api.saveUserIgnore(snapshot);
    // 只有当 textarea 内容没变（即期间用户没继续编辑）才标"已保存"
    // 否则用户在等保存完成期间又改了，状态应回到 dirty 让用户看到
    if (el.ignoreTextarea.value === snapshot) {
      state.saveState = 'saved';
      state.lastSavedAt = new Date();
    } else {
      state.saveState = 'dirty';
    }
    updateSaveState();
    return res;
  } catch (err) {
    state.saveState = el.ignoreTextarea.value === snapshot ? 'error' : 'dirty';
    updateSaveState();
    throw err;
  }
}

/** 把当前 textarea 内容持久化到本地（防抖，避免频繁写盘） */
function scheduleSaveUserIgnore(delay = 400) {
  clearTimeout(ignoreSaveTimer);
  // 进入 dirty：给用户即时反馈"我有未保存的改动"
  if (state.saveState !== 'dirty') {
    state.saveState = 'dirty';
    updateSaveState();
  }
  ignoreSaveTimer = setTimeout(() => {
    doSaveUserIgnore().catch(() => {
      /* doSaveUserIgnore 内部已设 error 状态 */
    });
  }, delay);
}

/** 立即持久化当前 textarea 内容到本地 */
function persistUserIgnoreNow() {
  clearTimeout(ignoreSaveTimer);
  return doSaveUserIgnore().catch(() => {
    /* 静默 */
  });
}

el.ignoreTextarea.addEventListener('input', () => {
  state.ignoreRulesText = el.ignoreTextarea.value;
  state.ignoreSource = '自定义';
  updateIgnoreBadge();
  // 编辑后自动保存，下次启动恢复
  scheduleSaveUserIgnore();
});

// ---------- 忽略规则：预设按钮 ----------
const PRESETS = {
  git: '.git/',
  node_modules: 'node_modules/',
  ds_store: '.DS_Store',
  logs: '*.log',
  build: 'dist/\nbuild/',
  ide: '.vscode/\n.idea/'
};

document.querySelectorAll('.preset-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const key = btn.getAttribute('data-preset');
    const pattern = PRESETS[key];
    if (!pattern) return;
    // 避免重复添加：检查每行
    const existing = el.ignoreTextarea.value
      .split(/\r?\n/)
      .map((l) => l.trim());
    const newLines = pattern.split(/\r?\n/).filter((l) => !existing.includes(l));
    if (newLines.length === 0) {
      setStatus('ℹ️', `预设 ${pattern.split('\n')[0]} 已存在`);
      return;
    }
    // 确保展开
    setIgnoreExpanded(true);
    // 追加到末尾（如果没有内容则直接设置）
    const cur = el.ignoreTextarea.value;
    if (cur.trim() === '') {
      el.ignoreTextarea.value = pattern;
    } else {
      el.ignoreTextarea.value = cur.replace(/\s*$/, '') + '\n' + newLines.join('\n');
    }
    state.ignoreRulesText = el.ignoreTextarea.value;
    state.ignoreSource = '自定义';
    updateIgnoreBadge();
    scheduleSaveUserIgnore(); // 预设按钮追加内容也持久化
    el.ignoreTextarea.focus();
  });
});

// ---------- 忽略规则：加载默认 ----------
el.btnIgnoreDefault.addEventListener('click', async () => {
  try {
    const text = await window.api.getDefaultIgnoreRules();
    el.ignoreTextarea.value = text;
    state.ignoreRulesText = text;
    state.ignoreSource = '内置默认';
    updateIgnoreBadge();
    setIgnoreExpanded(true);
    // 持久化：下次启动仍使用默认规则
    await persistUserIgnoreNow();
    setStatus('ℹ️', '已加载默认忽略规则');
  } catch (err) {
    setStatus('❌', `加载默认规则失败：${err.message}`);
  }
});

// ---------- 忽略规则：从源文件夹加载 ----------
el.btnIgnoreLoad.addEventListener('click', async () => {
  if (!state.dir1) {
    setStatus('⚠️', '请先选择源文件夹');
    return;
  }
  try {
    const text = await window.api.loadIgnoreFromFolder(state.dir1);
    if (text === null) {
      setStatus('ℹ️', '源文件夹中没有 .folderdiffignore 文件');
      return;
    }
    el.ignoreTextarea.value = text;
    state.ignoreRulesText = text;
    state.ignoreSource = '源文件夹';
    updateIgnoreBadge();
    setIgnoreExpanded(true);
    // 持久化：下次启动仍使用该规则
    await persistUserIgnoreNow();
    setStatus('✅', '已从源文件夹加载忽略规则');
  } catch (err) {
    setStatus('❌', `加载规则失败：${err.message}`);
  }
});

// ---------- 忽略规则：清空 ----------
el.btnIgnoreClear.addEventListener('click', async () => {
  if (el.ignoreTextarea.value.trim() === '') return;
  if (!confirm('确定要清空所有忽略规则吗？')) return;
  el.ignoreTextarea.value = '';
  state.ignoreRulesText = '';
  state.ignoreSource = '';
  updateIgnoreBadge();
  // 持久化清空状态：下次启动保持为空
  await persistUserIgnoreNow();
});

// ---------- 初始化 ----------
setStatus('⏸', '请选择两个文件夹后开始比对');
updateButtons();
setIgnoreExpanded(false);

// 启动时加载文件夹关系列表（如有上次活动关系会自动应用到 dir1/dir2）
loadProfiles();

// v1.0.16：把 footer 的版本号从主进程的 package.json 拉过来填上。
//   之前 HTML 里写死成 "v1.0"，跟实际 build 版本脱钩；改成启动时拉一次。
(async () => {
  try {
    const v = await window.api.getAppVersion();
    if (el.appVersion && v) {
      el.appVersion.textContent = `Folder Diff v${v} · 基于 SHA-256 内容哈希比对`;
    }
  } catch {
    /* 拉不到版本号就不更新，留占位符 */
  }
})();

// 启动时加载忽略规则：优先用户自定义（本地持久化），否则回退到内置默认
(async () => {
  try {
    // 先拿到规则文件实际路径，UI 上展示给用户
    try {
      userIgnorePath = await window.api.getUserIgnorePath();
    } catch {
      userIgnorePath = '';
    }

    const userText = await window.api.loadUserIgnore();
    if (userText !== null) {
      // 用户之前保存过自定义规则，优先使用
      el.ignoreTextarea.value = userText;
      state.ignoreRulesText = userText;
      state.ignoreSource = '自定义';
    } else {
      const text = await window.api.getDefaultIgnoreRules();
      el.ignoreTextarea.value = text;
      state.ignoreRulesText = text;
      state.ignoreSource = '内置默认';
    }
    updateIgnoreBadge();
    updateSaveState();
  } catch (err) {
    // 静默失败，不阻塞 UI
  }
})();