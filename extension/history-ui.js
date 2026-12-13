/* global chrome, PastePreview, PasteHistory */
'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const state = $('captureState'), toggle = $('captureToggle'), forget = $('captureForget');
  const list = $('historyItems'), notice = $('historyState'), search = $('historySearch');
  let capture = null, rows = [], thumbs = [], busy = false, timer = null, version = 0;
  let autoOpened = false;
  function message(action) {
    return new Promise((resolve, reject) => chrome.runtime.sendMessage({ to: 'worker', action }, r => {
      const error = chrome.runtime.lastError;
      if (error || !r || r.error) reject(Error((error && error.message) || (r && r.error) || 'cannot check state'));
      else resolve(r);
    }));
  }
  function showState() {
    state.classList.toggle('is-active', !!capture?.running);
    state.textContent = !capture ? '无法检查状态。请关闭浏览器以确保停止捕获。' : !capture.supported ? '此版本浏览器仅支持手动粘贴。' : capture.running ? '自动捕获开启 · 仅保存在这台设备' : '自动捕获已暂停';
    toggle.textContent = capture?.running ? '暂停自动捕获' : '开启自动捕获';
    toggle.disabled = busy || !capture?.supported;
    forget.hidden = !(capture?.permission);
    forget.disabled = busy;
  }
  function requestAccess() {
    return new Promise(resolve => chrome.permissions.request({ permissions: ['clipboardRead'] }, ok => {
      void chrome.runtime.lastError; resolve(ok === true);
    }));
  }
  async function action(name) {
    if (busy) return;
    busy = true; showState();
    try {
      if (name === 'start' && !(await requestAccess())) { state.textContent = '未开启：没有授予剪贴板读取权限。'; return; }
      capture = await message(name); showState();
    } catch (err) { state.textContent = '未能执行。请重新打开工作台检查状态。'; }
    finally { busy = false; toggle.disabled = !capture?.supported; forget.disabled = false; }
  }
  function makeButton(label, fn) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'secondary'; b.textContent = label;
    b.addEventListener('click', () => Promise.resolve().then(fn).catch(() => { notice.textContent = '未能完成历史操作。'; }));
    return b;
  }
  function releaseThumbs() { thumbs.forEach(x => URL.revokeObjectURL(x)); thumbs = []; }
  async function copy(row) {
    try { await navigator.clipboard.writeText(row.text); notice.textContent = '已复制文本。'; }
    catch (_) { PastePreview.open(row); notice.textContent = '请从预览选中文字，再用复制快捷键。'; }
  }
  function save(row) {
    if (row.kind === 'image' && row.blob.type !== 'image/png') { PastePreview.open(row); notice.textContent = '已打开图片，请在预览中保存 PNG。'; return; }
    const link = document.createElement('a'); const url = URL.createObjectURL(row.blob);
    link.href = url; link.download = `clipboard-${new Date(row.at).toISOString().replace(/[:.]/g,'-')}.${row.kind === 'text' ? 'txt' : 'png'}`;
    document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    notice.textContent = '已向浏览器请求下载，请在下载记录查看结果。';
  }
  function render() {
    const query = search.value.trim().toLocaleLowerCase();
    const shown = rows.filter(row => !query || (row.kind === 'text' && row.text.toLocaleLowerCase().includes(query)));
    list.textContent = ''; releaseThumbs();
    notice.textContent = !rows.length ? '暂无捕获记录。' : !shown.length ? '没有匹配的历史文字。' : `显示 ${shown.length} 项 · 共 ${rows.length} 项`;
    for (const row of shown) {
      const li = document.createElement('li'); const title = document.createElement('span');
      li.dataset.key = row.key; title.className = 'history-title';
      if (row.kind === 'image') {
        const img = document.createElement('img'); img.className = 'history-thumb'; img.loading = 'lazy'; img.alt = '剪贴板图片'; img.draggable = false;
        img.src = URL.createObjectURL(row.blob); thumbs.push(img.src); li.append(img);
      }
      title.dir = 'auto'; title.textContent = (row.pinned ? '置顶 · ' : '') + (row.kind === 'text' ? row.text.slice(0, 140) : '图片 · ' + new Date(row.at).toLocaleTimeString());
      li.append(title, makeButton('预览', () => PastePreview.open(row)), makeButton(row.kind === 'text' ? '复制' : '保存 PNG', () => row.kind === 'text' ? copy(row) : save(row)),
        makeButton(row.pinned ? '取消置顶' : '置顶', async () => { await PasteHistory.pin(row.key); await refresh(); }),
        makeButton('删除', async () => {
          await PasteHistory.remove(row.key);
          await refresh();
        }));
      list.append(li);
    }
  }
  async function refresh() {
    const seq = ++version;
    try {
      const updated = await PasteHistory.list();
      if (seq !== version) return;
      if (PastePreview.key() && !updated.some(row => row.key === PastePreview.key())) PastePreview.clear();
      if (!autoOpened && updated.length) {
        autoOpened = true;
        if (PastePreview.empty()) PastePreview.open(updated.reduce((latest, row) => row.at > latest.at ? row : latest));
      }
      if (updated.map(x => `${x.key}:${x.pinned}:${x.at}`).join() !== rows.map(x => `${x.key}:${x.pinned}:${x.at}`).join()) { rows = updated; render(); }
      else if (!rows.length) notice.textContent = '暂无捕获记录。';
    } catch (_) { notice.textContent = '无法读取本地历史。'; }
  }
  toggle.addEventListener('click', () => action(capture?.running ? 'pause' : 'start'));
  forget.addEventListener('click', () => action('forget'));
  search.addEventListener('input', render);
  $('historyClear').addEventListener('click', () => { $('historyConfirm').hidden = false; $('historyConfirmBtn').focus(); });
  $('historyCancel').addEventListener('click', () => { $('historyConfirm').hidden = true; $('historyClear').focus(); });
  $('historyConfirmBtn').addEventListener('click', async () => {
    try { capture = await message('pause'); showState(); await PasteHistory.clear(); PastePreview.clear(); $('historyConfirm').hidden = true; await refresh(); }
    catch (_) { notice.textContent = '未能清空历史。'; }
  });
  async function refreshState() { if (busy) return; try { capture = await message('status'); showState(); } catch (_) { capture = null; showState(); } }
  function visible() {
    clearInterval(timer);
    if (!document.hidden) { refreshState(); refresh(); timer = setInterval(() => { refresh(); refreshState(); }, 1600); }
  }
  document.addEventListener('visibilitychange', visible);
  window.addEventListener('pagehide', () => { clearInterval(timer); version++; releaseThumbs(); });
  window.addEventListener('pageshow', visible);
})();
