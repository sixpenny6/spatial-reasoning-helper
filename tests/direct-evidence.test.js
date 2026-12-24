'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('../core.js');
require('../solver.js');

const { CELL, makeGrid, VIEW_DEFS, PRESETS } = global.SpatialCore;
const { solveAsync, diagnosePrecheck } = global.SpatialSolver;
const { WHITE: W, BLACK: B, GRAY: G, EMPTY: E, UNKNOWN: U } = CELL;
const at = (viewId, r = 0, c = 0) => ({ viewId, r, c });
function question(w = 2, d = 2, h = 2, activeViews = ['front','left']) {
  const views = {};
  for (const id of activeViews) {
    const { rows, cols } = VIEW_DEFS[id].size(w,d,h);
    views[id] = makeGrid(rows,cols,U);
  }
  return { dims: { w,d,h }, activeViews, views, counts: {} };
}

async function check(cfg, expected, status = 'unsat') {
  const result = await solveAsync(cfg).promise;
  assert.equal(result.status, status);
  assert.equal(result.conflict, diagnosePrecheck(cfg));
  assert.ok(result.conflict);
  assert.deepEqual(result.evidence, {
    cells: [], context: [], counts: [], dims: [], options: [], views: false, ...expected
  });
  for (const {viewId,r,c} of [...result.evidence.cells, ...result.evidence.context]) {
    assert.ok(cfg.activeViews.includes(viewId));
    assert.notEqual(cfg.views[viewId][r][c], U);
  }
}

test('视图所需数量不足时只标记对应颜色和相关数量', async () => {
  const cfg = PRESETS.find(p => p.id === 'accept-2x2x1-none').solveConfig;
  const cells = [at('front'),at('front',0,1)];
  await check(cfg, { cells, counts:['white'] });
  await check({...cfg, counts:{total:1}}, { cells, counts:['total'] });
  await check({...cfg, counts:{total:3, black:2}}, { cells, counts:['total','black'] });
  const colored = question();
  colored.views.left[0] = [G,B];
  colored.views.left[1] = [W,G];
  colored.grayEnabled = true;
  colored.counts.gray = 1;
  await check(colored,{ cells:[at('left'),at('left',1,1)], counts:['gray'] });
});

test('数量不符、尺寸上限、结构约束及录入错误分别指向对应的输入框', async () => {
  const cfg = question();
  const size = ['w','d','h'];
  await check({...cfg, counts:{total:9}}, {counts:['total'], dims:size});
  await check({...cfg, counts:{black:9,white:0}}, {counts:['black'], dims:size});
  await check({...cfg, counts:{total:3,black:1,white:1}}, {counts:['total','black','white']});
  await check({...cfg, counts:{total:1,black:2}}, {counts:['total','black']});
  await check({...cfg, counts:{total:7}, fullCuboid:true}, {counts:['total'], dims:size, options:['fullCuboid']});
  await check({...cfg, counts:{total:2.5}}, {counts:['total']}, 'invalid');
  await check({...cfg, dims:{w:0,d:3,h:6}}, {dims:['w','h']}, 'invalid');
  await check({...cfg, activeViews:['back']}, {views:true}, 'invalid');
  cfg.views.left[1][1] = 7;
  await check(cfg, {cells:[at('left',1,1)]}, 'invalid');
});

test('同一块颜色矛盾突出两个有色格，另列迫使它们相交的空位', async () => {
  const cfg = question();
  cfg.views.front[0] = [E,W];
  cfg.views.left[0] = [E,B];
  cfg.views.left[1] = [E,E];
  await check(cfg, {
    cells:[at('front',0,1),at('left',0,1)], context:[at('left'),at('front')]
  });
  const third = question(1,1,1,['back','right','bottom']);
  third.views.right[0][0] = W;
  third.views.bottom[0][0] = B;
  await check(third,{cells:[at('right'),at('bottom')]});
});

test('空视线与颜色、完整长方体、锁定块冲突时仅标出参与的条件', async () => {
  const cfg = question();
  cfg.views.front[0] = [E,E];
  cfg.views.left[0] = [B,U];
  cfg.views.left[1] = [E,U];
  await check(cfg, {cells:[at('left'),at('front'),at('front',0,1)]});
  await check({...cfg, fullCuboid:true}, {cells:[at('front')], options:['fullCuboid']});
  const fixedVoxels = [{x:0,y:0,z:1,val:W}];
  await check({...cfg,fixedVoxels}, {cells:[at('front')],options:['fixedVoxels']});
  const locked = {...question(),fixedVoxels};
  locked.views.front[0][0] = B;
  await check(locked, {cells:[at('front')],options:['fixedVoxels']});
  locked.views.front[0][0] = U;
  await check({...locked,counts:{white:0}}, {options:['fixedVoxels'],counts:['white']});
});

test('悬空时标明上格、阻断支撑的下格和支撑条件，重复来源去重', async () => {
  const cfg = question(2,3,3);
  cfg.support = true;
  cfg.views.front[0][1] = W;
  cfg.views.front[2] = [E,E];
  await check(cfg, {cells:[at('front',0,1),at('front',2,1)], options:['support']});
  cfg.views.front[0][1] = U;
  cfg.fixedVoxels = [{x:1,y:2,z:2,val:W}];
  await check(cfg, {cells:[at('front',2,1)],options:['support','fixedVoxels']});
});

test('可摆出的模型和未完成的搜索均没有误标', async () => {
  const cfg = question(2,2,1);
  cfg.views.front[0] = [W,W];
  cfg.views.left[0] = [W,W];
  cfg.counts = {total:3,white:2,black:1};
  const valid = await solveAsync(cfg).promise;
  assert.equal(valid.status,'unique');
  assert.equal(valid.evidence,null);
  const incomplete = await solveAsync(question(),{maxNodes:0}).promise;
  assert.equal(incomplete.status,'stopped');
  assert.equal(incomplete.evidence,null);
  assert.equal(incomplete.conflict,null);
});
