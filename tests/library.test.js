'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
require('../core.js');
const { VoxelModel, CELL } = globalThis.SpatialCore;
const source = fs.readFileSync(require.resolve('../library.js'), 'utf8');

function fixture(storage = new Map()) {
  const elements = {}, opened = [], restored = [], downloads = [];
  const model = new VoxelModel(2, 2, 1, [0, 2, 2, 1]);
  const element = tag => ({
    children: [], value: '', textContent: '', handlers: {},
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    addEventListener(key, fn) { this.handlers[key] = fn; },
    click() { if (!this.disabled) return this.handlers.click?.(); },
    focus() {},
    showModal() { this.open = true; },
    close() { this.open = false; },
  });
  const context = {
    SpatialCore, Blob, setTimeout: fn => fn(),
    URL: { createObjectURL: blob => downloads.push(blob), revokeObjectURL() {} },
    document: {
      getElementById: id => elements[id] ??= element(),
      createElement: element,
    },
    localStorage: {
      setItem: (key, val) => storage.set(key, val),
      getItem: key => storage.get(key),
    },
  };
  vm.runInNewContext(source, context);
  const library = context.SpatialLibrary;
  library.init({
    getModel: () => model,
    openModel: m => opened.push(m),
    restoreDraft: data => restored.push(data),
  });
  const el = context.document.getElementById;
  const row = (i = 0) => el('saveList').children[i];
  const actions = (i = 0) => row(i).children[1].children;
  const importText = async (input, size = input.length) => {
    el('modelFile').files = [{ size, text: async () => input }];
    await el('modelFile').handlers.change();
  };
  return { library, model, el, opened, restored, downloads, row, actions, importText };
}

test('workbench draft and pre-example backup are independent across reloads', () => {
  const store = new Map();
  const { library, el } = fixture(store);
  assert.equal(library.loadDraft(), null);
  const draft = { dims: [2, 2, 3], counts: { white: 3 } };
  assert.equal(library.backupDraft(draft), true);
  draft.counts.white = 9;
  assert.equal(library.saveDraft(draft), true);
  assert.match(el('saveStatus').textContent, /已保存/);
  const next = fixture(store);
  assert.deepEqual(structuredClone(next.library.loadDraft()), draft);
  next.el('btnLibrary').click();
  next.actions()[0].click();
  assert.equal(next.restored[0].counts.white, 3);
  assert.equal(next.el('libraryDialog').open, false);
});

test('named versions retain original colors and deletion needs explicit confirmation', () => {
  const store = new Map();
  const { model, el, row, actions, opened } = fixture(store);
  const title = '<i>保留原文</i>';
  el('btnLibrary').click();
  const initial = model.signature();
  el('saveName').value = title;
  el('saveModel').click();
  model.fill(CELL.GRAY);
  el('saveName').value = title;
  el('saveName').handlers.keydown({ key: 'Enter' });
  assert.equal(el('saveList').children.length, 2);
  assert.equal(row().children[0].children[0].textContent, title);
  actions(1)[0].click();
  assert.equal(opened[0].signature(), initial);
  el('btnLibrary').click();
  actions()[1].click();
  assert.equal(actions()[0].textContent, '确认删除');
  actions()[1].click();
  assert.equal(el('saveList').children.length, 2);
  actions()[1].click();
  actions()[0].click();
  const reload = fixture(store);
  reload.el('btnLibrary').click();
  assert.equal(reload.el('saveList').children.length, 1);
  reload.actions()[0].click();
  assert.equal(reload.opened[0].signature(), initial);
});

test('storage blocked: available backup and JSON file round trip still work', async () => {
  const fail = () => { throw new Error('Storage blocked'); };
  const { model, library, el, actions, restored, downloads, importText, opened } = fixture({ get: fail, set: fail });
  assert.equal(library.saveDraft({}), false);
  assert.equal(library.loadDraft(), null);
  assert.match(el('saveStatus').textContent, /未保存/);
  const draft = { answer: 12 };
  assert.equal(library.backupDraft(draft), false);
  draft.answer = 0;
  el('btnLibrary').click();
  assert.equal(el('saveModel').disabled, true);
  actions()[0].click();
  assert.equal(restored[0].answer, 12);
  el('btnLibrary').click();
  model.set(0, 1, 0, CELL.GRAY);
  el('exportModel').click();
  await importText(await downloads[0].text());
  assert.equal(opened[0].signature(), model.signature());
});

test('bad files do not replace the workbench or silently coerce cells', async () => {
  const { model, el, importText, opened } = fixture();
  el('btnLibrary').click();
  for (const update of [
    { w: 0 }, { w: 1.5 }, { h: 6, cells: Array(24).fill(1) }, { d: '2' },
    { cells: [1] }, { cells: [0, 2, 1, -1] }, { cells: [1, 1, 2, 4] },
    { cells: [1, 1, 2, '1'] }, { cells: [1, 1, 2, 0.1] },
  ]) {
    await importText(JSON.stringify({ ...model.toJSON(), ...update }));
    assert.match(el('saveNotice').textContent, /无效/);
  }
  await importText('{');
  await importText(JSON.stringify(model), 65537);
  assert.equal(opened.length, 0);
  assert.equal(el('libraryDialog').open, true);
  await importText('\uFEFF' + JSON.stringify(model));
  assert.equal(opened.length, 1);
});
