// renderer.js - 渲染层逻辑
// 负责：UI 交互、调用主进程、进度展示、结果渲染

const $ = (id) => document.getElementById(id);

const state = {
  dir1: null,
  dir2: null,
  diffs: [],
  copyResults: null,
  ignoreRulesText: '',
  ignoreSource: '内置默认',  // '内置默认' | '源文件夹' | '自定义'
  ignoreExpanded: false
};

// ---------- DOM 引用 ----------
const el = {
  dir1: $('dir1'),
  dir2: $('dir2'),
  btnPick1: $('btn-pick1'),
  btnPick2: $('btn-pick2'),
  btnCompare: $('btn-compare'),
  btnCopy: $('btn-copy'),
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
  summaryCard: $('summary-card'),
  summarySuccess: $('summary-success'),
  summaryFailed: $('summary-failed'),
  summaryTotal: $('summary-total'),
  // 忽略规则
  ignoreHeader: $('ignore-header'),
  ignoreBody: $('ignore-body'),
  ignoreBadge: $('ignore-badge'),
  ignoreSource: $('ignore-source'),
  ignoreToggleBtn: $('btn-ignore-toggle'),
  ignoreToggleIcon: $('ignore-toggle-icon'),
  ignoreToggleText: $('ignore-toggle-text'),
  ignoreTextarea: $('ignore-textarea'),
  btnIgnoreDefault: $('btn-ignore-default'),
  btnIgnoreLoad: $('btn-ignore-load'),
  btnIgnoreSave: $('btn-ignore-save'),
  btnIgnoreClear: $('btn-ignore-clear'),
  ignoreCard: document.querySelector('.ignore-card')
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
}

function setBusy(busy) {
  window.__busy = busy;
  el.btnPick1.disabled = busy;
  el.btnPick2.disabled = busy;
  updateButtons();
}

// ---------- 文件夹选择 ----------
el.btnPick1.addEventListener('click', async () => {
  const path = await window.api.selectFolder();
  if (path) {
    state.dir1 = path;
    el.dir1.value = path;
    // 重置之前的比对结果
    state.diffs = [];
    state.copyResults = null;
    el.summaryCard.classList.add('hidden');
    renderDiffList();
    updateDiffStats();
    resetProgress();
    setStatus('📁', `已选择源文件夹：${path}`);
    updateButtons();
  }
});

el.btnPick2.addEventListener('click', async () => {
  const path = await window.api.selectFolder();
  if (path) {
    state.dir2 = path;
    el.dir2.value = path;
    state.diffs = [];
    state.copyResults = null;
    el.summaryCard.classList.add('hidden');
    renderDiffList();
    updateDiffStats();
    resetProgress();
    setStatus('📁', `已选择目标文件夹：${path}`);
    updateButtons();
  }
});

// ---------- 比对 ----------
el.btnCompare.addEventListener('click', async () => {
  if (!state.dir1 || !state.dir2) return;
  if (state.dir1 === state.dir2) {
    setStatus('⚠️', '两个文件夹不能相同');
    return;
  }

  setBusy(true);
  setStatus('🔍', '正在比对文件夹...', true);
  setProgress(null, '准备中...');

  try {
    const data = await window.api.compareFolders(state.dir1, state.dir2, state.ignoreRulesText);
    state.diffs = data.diffs;
    state.copyResults = null;
    el.summaryCard.classList.add('hidden');
    renderDiffList();
    updateDiffStats();
    const skipMsg = data.skippedCount > 0 ? `，忽略 ${data.skippedCount} 项` : '';
    setProgress(100, `扫描 ${data.total1} / ${data.total2} 个文件${skipMsg}，发现 ${data.diffCount} 个差异`);
    setStatus(data.diffCount > 0 ? '⚠️' : '✅',
      data.diffCount > 0
        ? `发现 ${data.diffCount} 个差异文件${skipMsg}`
        : '🎉 两个文件夹完全一致');
  } catch (err) {
    setStatus('❌', `比对失败：${err.message}`);
    setProgress(0, '');
  } finally {
    setBusy(false);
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

  setBusy(true);
  setStatus('📋', '正在拷贝差异文件...', true);
  setProgress(0, '准备拷贝...');

  try {
    const result = await window.api.copyDiffs(state.dir2, state.diffs);
    state.copyResults = result;
    renderDiffList(); // 更新每项的拷贝状态
    showSummary(result);
    setProgress(100, `成功 ${result.successCount}，失败 ${result.failCount}`);
    setStatus(result.failCount === 0 ? '✅' : '⚠️',
      `拷贝完成：成功 ${result.successCount}，失败 ${result.failCount}`);
  } catch (err) {
    setStatus('❌', `拷贝失败：${err.message}`);
  } finally {
    setBusy(false);
  }
});

// ---------- 重置 ----------
el.btnReset.addEventListener('click', resetAll);
window.api.onReset(resetAll);

function resetAll() {
  state.dir1 = null;
  state.dir2 = null;
  state.diffs = [];
  state.copyResults = null;
  el.dir1.value = '';
  el.dir2.value = '';
  el.summaryCard.classList.add('hidden');
  resetProgress();
  renderDiffList();
  updateDiffStats();
  setStatus('⏸', '请选择两个文件夹后开始比对');
  setBusy(false);
}

// ---------- 渲染差异列表 ----------
function renderDiffList() {
  if (!state.diffs.length) {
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

  const html = state.diffs.map((d) => {
    const reasonClass =
      d.reason === '缺失' ? 'diff-reason-missing' :
      d.reason === '内容不同' ? 'diff-reason-changed' :
      'diff-reason-failed';
    const copyResult = copyMap.get(d.relPath);
    let copyStatusHtml = '';
    if (copyResult) {
      if (copyResult.status === 'success') {
        copyStatusHtml = '<span class="diff-status diff-status-success">✓ 已拷贝</span>';
      } else {
        copyStatusHtml = `<span class="diff-status diff-status-failed" title="${escapeHtml(copyResult.error || '')}">✕ 失败</span>`;
      }
    }
    return `
      <div class="diff-item">
        <span class="diff-reason ${reasonClass}">${escapeHtml(d.reason)}</span>
        <span class="diff-path" title="${escapeHtml(d.relPath)}">${escapeHtml(d.relPath)}</span>
        ${copyStatusHtml}
      </div>
    `;
  }).join('');

  el.diffList.innerHTML = html;
}

function updateDiffStats() {
  const total = state.diffs.length;
  const missing = state.diffs.filter((d) => d.reason === '缺失').length;
  const changed = state.diffs.filter((d) => d.reason === '内容不同').length;
  el.statTotal.textContent = total;
  el.statMissing.textContent = missing;
  el.statChanged.textContent = changed;
}

function showSummary(result) {
  el.summaryCard.classList.remove('hidden');
  el.summarySuccess.textContent = result.successCount;
  el.summaryFailed.textContent = result.failCount;
  el.summaryTotal.textContent = result.successCount + result.failCount;
  // 滚动到汇总
  el.summaryCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ---------- 打开目标文件夹 ----------
el.btnOpenTarget.addEventListener('click', () => {
  if (state.dir2) {
    window.api.openFolder(state.dir2);
  }
});

// ---------- 进度事件 ----------
window.api.onProgress((data) => {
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
function updateIgnoreBadge() {
  const count = countValidRules(state.ignoreRulesText);
  el.ignoreBadge.textContent = `${count} 条`;
  el.ignoreSource.textContent = state.ignoreSource ? `· 来源：${state.ignoreSource}` : '';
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
el.ignoreTextarea.addEventListener('input', () => {
  state.ignoreRulesText = el.ignoreTextarea.value;
  state.ignoreSource = '自定义';
  updateIgnoreBadge();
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
    setStatus('✅', '已从源文件夹加载忽略规则');
  } catch (err) {
    setStatus('❌', `加载规则失败：${err.message}`);
  }
});

// ---------- 忽略规则：保存到源文件夹 ----------
el.btnIgnoreSave.addEventListener('click', async () => {
  if (!state.dir1) {
    setStatus('⚠️', '请先选择源文件夹');
    return;
  }
  try {
    const result = await window.api.saveIgnoreToFolder(state.dir1, el.ignoreTextarea.value);
    state.ignoreSource = '源文件夹';
    updateIgnoreBadge();
    setStatus('✅', `已保存到 ${result.path}`);
  } catch (err) {
    setStatus('❌', `保存失败：${err.message}`);
  }
});

// ---------- 忽略规则：清空 ----------
el.btnIgnoreClear.addEventListener('click', () => {
  if (el.ignoreTextarea.value.trim() === '') return;
  if (!confirm('确定要清空所有忽略规则吗？')) return;
  el.ignoreTextarea.value = '';
  state.ignoreRulesText = '';
  state.ignoreSource = '内置默认';
  updateIgnoreBadge();
});

// ---------- 初始化 ----------
setStatus('⏸', '请选择两个文件夹后开始比对');
updateButtons();
setIgnoreExpanded(false);

// 启动时加载默认规则到 textarea（但不应用，仅供参考）
(async () => {
  try {
    const text = await window.api.getDefaultIgnoreRules();
    el.ignoreTextarea.value = text;
    state.ignoreRulesText = text;
    updateIgnoreBadge();
  } catch (err) {
    // 静默失败，不阻塞 UI
  }
})();