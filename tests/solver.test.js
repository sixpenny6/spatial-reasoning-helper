// 在项目目录运行 node --test tests/solver.test.js，无需安装依赖。
const test = require('node:test');
const assert = require('node:assert/strict');
require('../core.js');
require('../solver.js');

const { CELL, VIEW_DEFS, VoxelModel, PRESETS, makeGrid, gridSignature } = global.SpatialCore;
const { solveAsync, verifyModel, buildGuidedHints } = global.SpatialSolver;
const { WHITE: W, BLACK: B, EMPTY: E, UNKNOWN: U, GRAY: G } = CELL;
const solve = (cfg, opts) => solveAsync(cfg, opts).promise;
const preset = id => PRESETS.find(p => p.id === id);
const config = (w = 2, d = 2, h = 2, activeViews = ['front', 'left']) => {
  const views = {};
  for (const id of activeViews) {
    const { rows, cols } = VIEW_DEFS[id].size(w, d, h);
    views[id] = makeGrid(rows, cols, U);
  }
  return { dims: { w, d, h }, views, activeViews, counts: {} };
};

test('两张全白的 2×1 视图随块数变为多解、唯一、无解', async () => {
  for (const [name, expected, n] of [['multi', 'multi', 4], ['unique', 'unique', 1], ['none', 'unsat', 0]]) {
    const cfg = preset('accept-2x2x1-' + name).solveConfig;
    const result = await solve(cfg);
    assert.equal(result.status, expected);
    assert.equal(result.exhaustive, true);
    assert.equal(result.groups.length, n);
    for (const group of result.groups) assert.ok(verifyModel(group.witness, cfg).ok);
    if (n === 1) assert.match(buildGuidedHints(cfg)[0].body, /右后/);
    if (!n) {
      assert.match(result.conflict, /至少需要 2 块白块/);
      assert.equal(buildGuidedHints(cfg)[0].id, 'conflict');
    }
  }
});

test('唯一俯视图仍可对应八种三维模型', async () => {
  const cfg = config();
  cfg.counts = { total: 7, white: 7, black: 0 };
  cfg.views.front = cfg.views.left = [[W, W], [W, W]];
  const result = await solve(cfg);
  assert.equal(result.mode, 'group');
  assert.equal(result.groups.length, 1);
  cfg.activeViews.push('top');
  cfg.views.top = result.groups[0].grid;
  const models = await solve(cfg);
  assert.equal(models.mode, 'models');
  assert.equal(models.models.length, 8);
  assert.ok(models.exhaustive);
});

test('甘肃演示的 29 个视图组、827 个模型、14 个选项实例及三步提示', async () => {
  const { solveConfig: cfg, candidateTopDemo } = preset('gansu-2025-demo');
  const grouped = await solve(cfg);
  assert.equal(grouped.groups.length, 29);
  assert.ok(grouped.exhaustive);
  const all = await solve(cfg, { forceModelEnumeration: true, maxModels: 1000 });
  assert.equal(all.models.length, 827);
  assert.ok(all.exhaustive);
  const third = await solve({
    ...cfg, activeViews: [...cfg.activeViews, 'top'], views: { ...cfg.views, top: candidateTopDemo },
  });
  assert.equal(third.models.length, 14);
  const hints = buildGuidedHints(cfg);
  assert.deepEqual(hints.map(h => h.id), ['top-layer', 'remaining-cap', 'column-empty']);
  assert.equal(hints[1].remEmpty, 2);
  assert.equal(hints[2].maxEmptyTopCols, 1);
});

test('主、左视图强制同一格两种颜色时只提示冲突，不宣称已锁定颜色', async () => {
  const cfg = config();
  cfg.views.front[0] = [E, W];
  cfg.views.left[0] = [E, B];
  const result = await solve(cfg);
  assert.equal(result.status, 'unsat');
  assert.match(result.conflict, /主视图.*左视图.*同一方块/);
  const hints = buildGuidedHints(cfg);
  assert.deepEqual(hints.map(h => h.id), ['conflict']);
  assert.equal(hints[0].body, result.conflict);
});

test('视图缺失、错尺寸、非法格子、分数、负数和错误的锁定坐标均不误判为无解', async () => {
  const cfg = config();
  for (const invalid of [
    { views: {} },
    { views: { ...cfg.views, front: [[U], [U]] } },
    { views: { ...cfg.views, left: [[W, W], [W, W], [W, W]] } },
    { views: { ...cfg.views, left: [[W, W], [W, 6]] } },
    { counts: { total: 1.5 } },
    { counts: { white: -1 } },
    { fixedVoxels: [{ x: 5, y: 1, z: 1, val: W }] },
  ]) {
    const current = { ...cfg, ...invalid };
    const result = await solve(current);
    assert.equal(result.status, 'invalid');
    assert.equal(result.exhaustive, false);
    assert.ok(result.conflict);
    assert.ok(!verifyModel(new VoxelModel(2, 2, 2), current).ok);
    assert.equal(buildGuidedHints(current)[0].id, 'conflict');
  }
});

test('每一轴都可到 5 格，支持 1×1×5 顶层单白和 5×5×5 全白导入', async () => {
  for (const [w, d, h] of [[1, 1, 5], [5, 1, 1], [1, 5, 1], [5, 5, 5]]) {
    const original = new VoxelModel(w, d, h);
    if (w === 1 && d === 1) original.set(0, 0, 4, W);
    else original.fill(W);
    const cfg = config(w, d, h);
    cfg.counts = original.counts();
    for (const id of cfg.activeViews) cfg.views[id] = original.projectView(id);
    const result = await solve(cfg);
    assert.equal(result.status, 'unique');
    assert.equal(result.groups[0].witness.signature(), original.signature());
  }
});

test('补全只填空位，隐藏的右后底块和其它锁定色完全保留', async () => {
  const cfg = config(2, 2, 2, ['front', 'left', 'top']);
  cfg.fullCuboid = true;
  cfg.fixedVoxels = [];
  for (let z = 0; z < 2; z++) for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) {
    if (z === 1 && !x && !y) continue;
    cfg.fixedVoxels.push({ x, y, z, val: x && y && !z ? B : W });
  }
  const result = await solve(cfg);
  assert.equal(result.models.length, 2);
  assert.ok(result.exhaustive);
  for (const model of result.models) {
    assert.equal(model.get(1, 1, 0), B);
    assert.equal(model.counts().total, 8);
    assert.ok(verifyModel(model, cfg).ok);
  }
  const changed = result.models[0].clone();
  changed.set(1, 1, 0, W);
  assert.ok(!verifyModel(changed, cfg).ok);
  cfg.views.front[0][1] = B;
  assert.equal((await solve(cfg)).status, 'unsat');
});

test('异步搜索隔离后续编辑，支持三色固定块和矛盾诊断', async () => {
  const cfg = config(1, 1, 1);
  cfg.grayEnabled = true;
  cfg.fixedVoxels = [{ x: 0, y: 0, z: 0, val: G }];
  const pending = solve(cfg);
  cfg.views.front[0][0] = B;
  cfg.fixedVoxels[0].val = W;
  const result = await pending;
  assert.equal(result.groups[0].witness.get(0, 0, 0), G);
  assert.equal((await solve(cfg)).status, 'unsat');
  cfg.fixedVoxels.push({ x: 0, y: 0, z: 0, val: B });
  assert.match((await solve(cfg)).conflict, /锁定为两种/);
});

test('已知整个顶面后，隐藏块仍受节点预算、取消和分批调度约束', async () => {
  const cfg = config(5, 5, 5);
  cfg.fixedVoxels = Array.from({ length: 25 }, (_, i) => ({ x: i % 5, y: Math.floor(i / 5), z: 4, val: W }));
  const limited = await solve(cfg, { maxNodes: 1 });
  assert.equal(limited.nodes, 1);
  assert.equal(limited.limitHit, true);
  assert.equal(limited.exhaustive, false);
  assert.equal(limited.groups.length, 0);
  assert.equal(limited.conflict, null);
  const task = solveAsync(cfg, { chunkMs: 0, onProgress: () => task.cancel() });
  const cancelled = await task.promise;
  assert.ok(cancelled.stopped && !cancelled.exhaustive);
  const complete = await solve(cfg);
  assert.equal(complete.groups.length, 1);
  assert.ok(complete.exhaustive);
  assert.deepEqual(complete.groups[0].grid, makeGrid(5, 5, W));
  const three = { ...cfg, activeViews: [...cfg.activeViews, 'top'], views: { ...cfg.views, top: makeGrid(5, 5, W) } };
  const partial = await solve(three, { maxModels: 2 });
  assert.equal(partial.models.length, 2);
  assert.ok(partial.limitHit && !partial.exhaustive);
});

test('各视角与结构条件下，分组结果和逐格穷举一致', async () => {
  const cfg = config(2, 2, 2);
  cfg.grayEnabled = true;
  cfg.fixedVoxels = [{ x: 0, y: 0, z: 0, val: G }, { x: 1, y: 1, z: 1, val: B }];
  const possible = [];
  for (let i = 0; i < 4 ** 6; i++) {
    const cells = [G, ...Array.from({ length: 6 }, (_, n) => (i >> (2 * n)) & 3), B];
    possible.push(new VoxelModel(2, 2, 2, cells));
  }
  for (const [a, b, missing] of [['front', 'left', 'top'], ['back', 'bottom', 'left'], ['right', 'top', 'front']]) {
    const sample = possible[2598];
    cfg.activeViews = [a, b];
    cfg.views = { [a]: sample.projectView(a), [b]: sample.projectView(b) };
    cfg.views[a][0][0] = U;
    cfg.views[b][1][1] = U;
    for (let mask = 0; mask < 8; mask++) {
      cfg.support = Boolean(mask & 1);
      cfg.connected = Boolean(mask & 2);
      cfg.fullCuboid = Boolean(mask & 4);
      const expected = new Set(possible.filter(m => verifyModel(m, cfg).ok).map(m => gridSignature(m.projectView(missing))));
      const result = await solve(cfg, { maxGroups: 300 });
      assert.ok(result.exhaustive);
      assert.deepEqual(new Set(result.groups.map(g => g.signature)), expected);
    }
  }
});
