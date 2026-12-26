/* Local workbench drafts and portable model / painted net snapshots. */
(function (global) {
  'use strict';
  const { VoxelModel } = global.SpatialCore;
  const prefix = 'spatial-helper.v1.';
  const byId = id => global.document?.getElementById(id);
  const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
  let temporaryBackup = null;

  function read(key) {
    return JSON.parse(global.localStorage.getItem(prefix + key) ?? 'null');
  }

  function readDraft(key) {
    try {
      const data = read(key);
      return isObject(data) ? data : null;
    } catch {
      return null;
    }
  }

  function saveDraft(data) {
    let saved = false;
    try {
      if (isObject(data)) {
        global.localStorage.setItem(prefix + 'draft', JSON.stringify(data));
        saved = true;
      }
    } catch { /* Private mode and disk quotas may block storage. */ }
    const status = byId('saveStatus');
    if (status) status.textContent = saved ? '草稿已保存到本机' : '草稿未保存，请下载模型';
    return saved;
  }

  function backupDraft(data) {
    if (!isObject(data)) return false;
    try {
      const snapshot = JSON.stringify(data);
      // Keep a detached copy for this tab if local storage is full or disabled.
      temporaryBackup = JSON.parse(snapshot);
      global.localStorage.setItem(prefix + 'backup', snapshot);
      temporaryBackup = null;
      return true;
    } catch {
      return false;
    }
  }

  function validModel(data) {
    return isObject(data) &&
      [data.w, data.d, data.h].every(n => Number.isInteger(n) && n >= 1 && n <= 5) &&
      Array.isArray(data.cells) && data.cells.length === data.w * data.d * data.h &&
      data.cells.every(n => Number.isInteger(n) && n >= 0 && n <= 3);
  }

  // A voxel cannot encode different colours on its three visible faces.
  // Keep the whole painted net and distinguish it from legacy voxel JSON.
  function readSnapshot(data) {
    if (isObject(data) && data.type === 'fold' && data.version === 1 &&
        isObject(data.fold) && !('cells' in data)) {
      return { type: 'fold', version: 1, fold: global.SpatialFold.restore(data.fold) };
    }
    if (validModel(data) && !('type' in data) && !('fold' in data)) return data;
    throw new Error('Invalid model snapshot');
  }

  function entries() {
    const list = read('models') ?? [];
    if (!Array.isArray(list) || !list.every(entry => isObject(entry) &&
        typeof entry.name === 'string' && Number.isSafeInteger(entry.id))) {
      // Avoid overwriting an unreadable collection with an empty one.
      throw new Error('Invalid model collection');
    }
    return list.map(entry => ({ ...entry, model: readSnapshot(entry.model) }));
  }

  function init({ getModel, openModel, restoreDraft, getFold, openFold }) {
    const dialog = byId('libraryDialog');
    const list = byId('saveList');
    const name = byId('saveName');
    const notice = byId('saveNotice');
    const note = byId('storageNote');
    const defaultNote = note.textContent;
    const save = byId('saveModel');
    const download = byId('exportModel');
    const fileInput = byId('modelFile');
    const build = (tag, className, text = '') => {
      const el = global.document.createElement(tag);
      el.className = className;
      el.textContent = text;
      return el;
    };
    const button = (text, handler, danger = false) => {
      const el = build('button', danger ? 'btn-sm btn-danger-ghost' : 'btn-sm', text);
      el.type = 'button';
      el.addEventListener('click', handler);
      return el;
    };
    const size = m => [m.w, m.d, m.h].join('×');
    const defaultName = m => m.fold ? size(m.fold) + ' 折叠图' : size(m) + ' 模型';
    const modelName = m => name.value.trim() || defaultName(m);

    function currentSnapshot() {
      const fold = getFold?.();
      if (fold == null) return getModel()?.toJSON();
      try {
        return readSnapshot({ type: 'fold', version: 1, fold });
      } catch {
        return null;
      }
    }

    function openSnapshot(data) {
      if (data.type === 'fold') {
        if (!openFold) {
          notice.textContent = '当前版本不支持折叠图，请刷新后重试。';
          return;
        }
        open(openFold, data.fold);
      } else open(openModel, VoxelModel.fromJSON(data));
    }

    function open(action, data) {
      if (action(data) === false) {
        notice.textContent = '无法打开该记录，请检查存档。';
        return;
      }
      dialog.close();
    }

    function updateList(edit, confirmation) {
      try {
        // Read again at commit time to include changes from other open tabs.
        const items = edit(entries());
        global.localStorage.setItem(prefix + 'models', JSON.stringify(items));
      } catch {
        notice.textContent = '未能写入本机存档。请检查浏览器存储空间，或下载模型文件。';
        return;
      }
      render();
      notice.textContent = confirmation;
      return true;
    }

    function addRow(title, description, onOpen, id) {
      const isBackup = id === undefined;
      const row = build('div', isBackup ? 'save-item save-backup' : 'save-item');
      const meta = build('div', 'save-meta');
      meta.append(build('strong', '', title), build('small', '', description));
      const actions = build('div', 'save-actions');
      const openButton = button(isBackup ? '恢复草稿' : '打开', onOpen);
      actions.append(openButton);
      if (!isBackup) {
        const remove = button('删除', () => {
          const cancel = button('取消', () => {
            actions.replaceChildren(openButton, remove);
            remove.focus();
          });
          const confirm = button('确认删除', () => {
            updateList(items => items.filter(entry => entry.id !== id), '已删除该版本。');
          }, true);
          actions.replaceChildren(confirm, cancel);
          cancel.focus();
        }, true);
        actions.append(remove);
      }
      row.append(meta, actions);
      list.append(row);
    }

    function render() {
      list.replaceChildren();
      const m = currentSnapshot();
      download.disabled = save.disabled = !m;
      name.placeholder = m ? defaultName(m) : '请先搭建或选中一个模型';
      note.textContent = m?.fold ? '保存折叠图会保留尺寸、展开排法、朝向、各面颜色和纸盒图案。' : defaultNote;
      notice.textContent = m ? '' : '当前没有可保存的模型，可以打开已有存档或模型文件。';
      const backup = temporaryBackup || readDraft('backup');
      if (backup) {
        addRow('切换示例前的草稿', temporaryBackup ? '仅在此标签页中保留' : '包含当时的工作台设置',
          () => open(restoreDraft, backup));
      }
      let records;
      try {
        records = entries();
      } catch {
        save.disabled = true;
        note.textContent = '无法读取本机存档，仍可下载或打开模型文件。';
        return;
      }
      if (!records.length) list.append(build('p', 'save-empty', '还没有命名存档。'));
      for (const { id, name: title, model } of records) {
        const date = new Date(id).toLocaleString('zh-CN', { hour12: false });
        addRow(title, defaultName(model) + ' · ' + date, () => openSnapshot(model), id);
      }
    }

    byId('btnLibrary').addEventListener('click', () => {
      name.value = '';
      render();
      dialog.showModal();
    });
    name.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.isComposing && !e.repeat) save.click();
    });
    save.addEventListener('click', () => {
      const m = currentSnapshot();
      if (!m) return;
      const saved = updateList(items => {
        const id = Math.max(Date.now(), (items[0]?.id || 0) + 1);
        return [{ id, name: modelName(m), model: m }, ...items];
      }, '已保存为新版本。');
      if (saved) name.value = '';
    });
    download.addEventListener('click', () => {
      const m = currentSnapshot();
      if (!m) return;
      const blob = new Blob([JSON.stringify(m)], { type: 'application/json' });
      const link = global.document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = '立体模型-' + modelName(m).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') + '.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    });
    byId('importModel').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files[0];
      if (!file) return;
      fileInput.value = '';
      let data;
      try {
        if (file.size <= 65536) data = readSnapshot(JSON.parse((await file.text()).replace(/^\uFEFF/, '')));
      } catch { /* Show the same message for malformed and unreadable files. */ }
      if (!dialog.open) return;
      if (!data) {
        notice.textContent = '模型文件无效。请选择助手下载的 JSON 文件，每边须为 1 到 5 格。';
        return;
      }
      openSnapshot(data);
    });
  }

  global.SpatialLibrary = { init, saveDraft, loadDraft: () => readDraft('draft'), backupDraft };
})(typeof window !== 'undefined' ? window : globalThis);
