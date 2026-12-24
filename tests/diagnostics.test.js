'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('../core.js');
require('../solver.js');
require('../diagnostics.js');

const { CELL, PRESETS } = global.SpatialCore;
const { WHITE: W, BLACK: B, EMPTY: E, UNKNOWN: U } = CELL;
const { explain } = global.SpatialDiagnosis;
const solve = (cfg, opts) => global.SpatialSolver.solveAsync(cfg, opts).promise;
const at = (viewId, r = 0, c = 0) => ({ viewId, r, c });

function question(front, left, extra = {}) {
  return {
    dims: { w: front[0].length, d: left[0].length, h: front.length },
    activeViews: ['front', 'left'], views: { front, left }, counts: {}, ...extra
  };
}

async function diagnose(cfg, options) {
  const before = structuredClone(cfg);
  const raw = await solve(cfg);
  assert.equal(raw.status, 'unsat');
  assert.ok(raw.exhaustive);
  const original = structuredClone(raw);
  const answer = await explain(cfg, raw, options);
  assert.deepEqual(cfg, before);
  assert.deepEqual(raw, original);
  assert.equal(answer.status, 'unsat');
  assert.ok(answer.conflict && answer.evidence);
  for (const cell of [...answer.evidence.cells, ...answer.evidence.context]) {
    assert.ok(cfg.activeViews.includes(cell.viewId));
    assert.ok([E, W, B, CELL.GRAY].includes(cfg.views[cell.viewId][cell.r][cell.c]));
  }
  return answer;
}

test('整条空视线排除两个位置，标出 × 和超出剩余容量的总数', async () => {
  const cfg = question([[E, U]], [[W, U]], { counts: { total: 3 } });
  const { evidence } = await diagnose(cfg);
  assert.deepEqual(evidence.cells, [at('front')]);
  assert.ok(evidence.counts.includes('total'));
  assert.ok((await solve({ ...cfg, counts: { total: 2 } })).groups.length);
});

test('高层白块只有一个名额时，能说明支撑条件和块数之间的冲突', async () => {
  const cfg = question([[W], [U]], [[W], [U]], { counts: { total: 1 }, support: true });
  const { evidence } = await diagnose(cfg);
  assert.ok(evidence.counts.includes('total'));
  assert.ok(evidence.options.includes('support'));
  assert.ok(evidence.cells.some(cell => cell.r === 0));
  assert.equal((await solve({ ...cfg, support: false })).status, 'unique');
});

test('空位迫使白块挡在黑块前面，标出两个不同方向的颜色要求', async () => {
  const cfg = question([[W, U]], [[E, B]]);
  const { evidence } = await diagnose(cfg);
  assert.deepEqual(new Set(evidence.cells), new Set([at('front'), at('left', 0, 1)]));
  assert.ok((await solve(question([[W, U]], [[E, W]]))).groups.length);
});

test('原预检已有两格异色证据时，保留原来的主冲突和辅助空位', async () => {
  const cfg = question([[E, W]], [[E, B]]);
  const raw = await solve(cfg);
  assert.equal(raw.evidence.cells.length, 2);
  assert.equal(raw.evidence.context.length, 2);
  assert.deepEqual((await explain(cfg, raw)).evidence, raw.evidence);
});

const diagonal = () => question([[W, W]], [[W, W]], { counts: { total: 2 }, connected: true });

test('两块只能放在对角，完整搜索无解后能定位面相连条件', async () => {
  const cfg = diagonal();
  const answer = await diagnose(cfg);
  assert.ok(answer.evidence.options.includes('connected'));
  assert.ok(answer.suggestion);
  assert.equal((await solve({ ...cfg, connected: false })).groups.length, 2);
});

test('两个白块之外还要一个黑块，单独调整总数即可找到可行模型', async () => {
  const cfg = question([[W, W]], [[B, W]], { counts: { total: 2 } });
  const answer = await diagnose(cfg);
  assert.ok(answer.evidence.counts.includes('total'));
  const feasible = [];
  for (let total = 0; total <= 4; total++) {
    if ((await solve({ ...cfg, counts: { total } })).groups.length) feasible.push(total);
  }
  assert.deepEqual(feasible, [3, 4]);
  assert.ok(feasible.some(n => answer.suggestion?.includes(String(n))));
});

test('甘肃候选图只改坏左后角并留一个未知格，比较时忽略 ? 且不修改已有分组', async () => {
  const preset = PRESETS.find(p => p.id === 'gansu-2025-demo');
  const base = await solve(preset.solveConfig);
  const before = JSON.stringify(base);
  const top = structuredClone(preset.candidateTopDemo);
  top[0][0] = B;
  top[2][2] = U;
  const cfg = { ...preset.solveConfig, activeViews: ['front', 'left', 'top'],
    views: { ...preset.solveConfig.views, top } };
  const answer = await diagnose(cfg, { candidateId: 'top', base });
  assert.deepEqual(answer.evidence.cells, [at('top')]);
  assert.ok(answer.suggestion);
  assert.equal(JSON.stringify(base), before);
  top[0][0] = W;
  const valid = await solve(cfg);
  assert.ok(valid.models.length);
  assert.ok(!(await explain(cfg, valid, { candidateId: 'top', base })).evidence);
});

test('未完成的排查或已找到可行解都不标红', async () => {
  const cfg = diagonal();
  const valid = { ...cfg, connected: false };
  for (const [input, options, status] of [
    [cfg, { maxNodes: 1 }, 'stopped'],
    [valid, { maxGroups: 1 }, 'partial'],
    [valid, {}, 'multi']
  ]) {
    const raw = await solve(input, options);
    assert.equal(raw.status, status);
    const answer = await explain(input, raw);
    assert.ok(!answer.evidence && !answer.suggestion && !answer.conflict);
  }
});

test('两图同一层相交时，定位无论放哪都会被看到的矛盾色', async () => {
  const cfg = question([[W,W]],[[B,B]]);
  const answer = await diagnose(cfg);
  assert.deepEqual(new Set(answer.evidence.cells), new Set([at('front'),at('left'),at('left',0,1)]));
  assert.match(answer.conflict,/左视图/);
});

test('不能只改一处时，红框条件单独取出仍然无解', async () => {
  const cfg = question([[W,W],[U,U]],[[W,W],[U,U]],{
    counts:{total:2,white:2,black:0},support:true,connected:true
  });
  const {evidence:e,suggestion} = await diagnose(cfg);
  assert.ok(!suggestion);
  const subset = question([[U,U],[U,U]],[[U,U],[U,U]]);
  for (const {viewId,r,c} of e.cells) subset.views[viewId][r][c] = cfg.views[viewId][r][c];
  for (const k of e.counts) subset.counts[k] = cfg.counts[k];
  for (const k of e.options) subset[k] = cfg[k];
  assert.equal((await solve(subset)).status,'unsat');
});

test('五排视图从前数排，主侧方向换位后不丢坐标', () => {
  const {VIEW_DEFS:v} = global.SpatialCore;
  for (const [id,col] of [['left',4],['right',0]]) {
    assert.equal(v[id].coordLabel(2,5,2,0,col),'前起第1排·层2');
  }
  assert.equal(v.top.coordLabel(2,5,2,4,0),'列1·前起第1排');
  assert.equal(v.bottom.coordLabel(2,5,2,0,0),'列1·前起第1排');
  assert.equal(v.left.coordLabel(2,2,2,0,1),'前排·层2');
});

test('开始前或试算中途取消诊断都不会追加旧标记', async () => {
  const cfg = diagonal();
  const raw = await solve(cfg);
  const original = structuredClone(raw);
  for (const before of [true, false]) {
    const controller = new AbortController();
    if (before) controller.abort();
    const pending = explain(cfg, raw, { signal: controller.signal });
    if (!before) controller.abort();
    assert.deepEqual(await pending, original);
  }
});
