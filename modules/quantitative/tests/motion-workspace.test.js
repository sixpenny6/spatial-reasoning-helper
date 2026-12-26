'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

require('../motion-core.js');
require('../motion-workspace.js');

const { PRESETS } = global.QuantMotionCore;
const {
  LESSONS,
  pack,
  restore,
  exportFilePayload,
  parseFilePayload,
} = global.QuantMotionWorkspace;

function makeState() {
  return {
    config: { mode: 'chase', timing: 'async', unit: 'mmin', distance: 0, vA: 180, vB: 60, tA: 8, tB: 0 },
    viewMode: 'st',
    playbackRate: 2,
    pauseAtEvent: false,
    showGapBracket: false,
    showLeadShade: true,
  };
}

test('草稿打包与还原保持完整字段且隔离后续修改', () => {
  const orig = makeState();
  const snap = pack(orig);
  const target = {
    config: { mode: 'meet', timing: 'sync', unit: 'kmh', distance: 100, vA: 50, vB: 50, tA: 0, tB: 0 },
    viewMode: 'split',
    playbackRate: 1,
    pauseAtEvent: true,
    showGapBracket: true,
    showLeadShade: true,
  };

  restore(target, snap);
  assert.deepEqual(target.config, orig.config);
  assert.equal(target.viewMode, 'st');
  assert.equal(target.playbackRate, 2);
  assert.equal(target.pauseAtEvent, false);
  assert.equal(target.showGapBracket, false);

  // 修改原状态或目标状态均不影响快照
  const saved = JSON.stringify(snap);
  orig.config.vA = 999;
  target.config.distance = 888;
  assert.equal(JSON.stringify(snap), saved);
});

test('导出与导入 JSON 文件往返准确，且拦截损坏数据', () => {
  const snap = pack(makeState());
  const jsonText = exportFilePayload(snap);
  const parsed = parseFilePayload(jsonText);
  assert.deepEqual(parsed.config, snap.config);

  const corruptCases = [
    d => { d.version = 99; },
    d => { d.config.mode = 'fly'; },
    d => { d.config.timing = 'unknown'; },
    d => { d.config.unit = 'mph'; },
    d => { d.config.distance = -5; },
    d => { d.config.vA = 0; },
    d => { d.config.vB = -10; },
    d => { d.config.tA = -1; },
  ];

  for (const corrupt of corruptCases) {
    const copy = JSON.parse(JSON.stringify(snap));
    corrupt(copy);
    assert.throws(() => restore(makeState(), copy));
  }
  assert.throws(() => parseFilePayload('{not-json'));
});

test('全部 3 节互动跟练引用的预设 ID 与页面 DOM 目标全部真实存在', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const presetIds = new Set(PRESETS.map(p => p.id));

  for (const lesson of Object.values(LESSONS)) {
    assert.ok(presetIds.has(lesson.presetId), `缺少跟练预设: ${lesson.presetId}`);
    assert.ok(lesson.steps.length >= 3, `跟练 ${lesson.id} 至少应有 3 步`);
    for (const step of lesson.steps) {
      assert.ok(step.target.startsWith('#'), `跟练目标应为明确 ID: ${step.target}`);
      const id = step.target.slice(1);
      assert.ok(html.includes(`id="${id}"`), `index.html 中未找到元素 id="${id}"`);
    }
  }
});
