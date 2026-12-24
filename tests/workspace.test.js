'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('../core.js');
require('../solver.js');
require('../unfold.js');
require('../workspace.js');
const { VoxelModel, UndoHistory, CELL, VIEW_ORDER, VIEW_DEFS, makeGrid } = global.SpatialCore;
const { loadQuestion, pack, restore } = global.SpatialWorkspace;

function workspace() {
  return {
    mode:'solve', grayEnabled:true, showAllSixViews:true, currentLayer:1,
    buildModel:new VoxelModel(2, 2, 2), history:new UndoHistory(),
    solve:{views:{}, counts:{total:null,white:null,black:null,gray:null}, result:null, hasPreview:false},
    unfold:{presetId:'cuboid-offset', baseFaceId:'F', baseRotSteps:1, globalRotSteps:3, showCreases:false}
  };
}
function original() {
  const w = workspace();
  w.buildModel.set(0,0,1,CELL.GRAY);
  loadQuestion(w.solve, {
    dims:{w:5,d:1,h:5}, activeViews:['front','left'], views:{front:makeGrid(5,5,CELL.WHITE)},
    counts:{total:25}, fixedVoxels:[{x:4,y:0,z:4,val:CELL.WHITE}], fullCuboid:true,
    candidateExpanded:true, candidateGrid:[[2,2,2,2,-1]], candidateDemo:[[2,2,2,2,2]]
  });
  w.solve.result = {status:'unique'};
  w.solve.candidateOutcome = {style:'ok'};
  w.solve.hasPreview = true;
  w.solve.display.fill(CELL.WHITE);
  return w;
}

test('刷新后分开还原手搭模型、反推条件、候选图和展开方向，不恢复旧结论', () => {
  const draft = JSON.parse(JSON.stringify(pack(original())));
  const w = workspace();
  restore(w, draft);
  assert.equal(w.mode,'solve');
  assert.equal(w.currentLayer,1);
  assert.equal(w.buildModel.get(0,0,1),CELL.GRAY);
  assert.equal(w.buildModel.counts().total,1);
  for (const id of VIEW_ORDER) {
    const {rows,cols} = VIEW_DEFS[id].size(5,1,5);
    assert.equal(w.solve.views[id].length,rows);
    assert.equal(w.solve.views[id][0].length,cols);
  }
  assert.deepEqual(w.solve.counts, {total:25,white:null,black:null,gray:null});
  assert.equal(w.solve.fullCuboid,true);
  assert.equal(w.solve.candidateExpanded,true);
  assert.deepEqual(w.solve.candidateGrid,[[2,2,2,2,-1]]);
  assert.equal(w.solve.fixedVoxels[0].z,4);
  assert.equal(w.solve.display.counts().total,0);
  assert.equal(w.solve.hasPreview,false);
  assert.equal(w.solve.result,null);
  assert.equal(w.solve.candidateOutcome,undefined);
  assert.equal(w.unfold.globalRotSteps,3);
  assert.equal(w.unfold.showCreases,false);
});

test('修改原题或恢复后的工作台不会改写已留存的快照', () => {
  const a = original();
  const draft = pack(a);
  const b = workspace();
  restore(b,draft);
  const saved = JSON.stringify(draft);
  for (const w of [a,b]) {
    w.buildModel.fill(CELL.BLACK);
    w.solve.views.front[0][0] = CELL.BLACK;
    w.solve.fixedVoxels[0].val = CELL.BLACK;
    w.solve.candidateGrid[0][2] = CELL.BLACK;
    w.solve.activeViews.push('top');
    w.solve.counts.total = 2;
    assert.equal(JSON.stringify(draft),saved);
  }
});

test('不打开损坏的网格、锁定坐标或模型存档', () => {
  for (const corrupt of [
    d => d.model.w = 6, d => d.model.cells.pop(), d => d.model.cells[0] = 4,
    d => d.question.dims.h = 6, d => d.question.views.left[0].push(2),
    d => d.question.candidateGrid[0][0] = -2, d => d.question.fixedVoxels[0].z = 5
  ]) {
    const draft = pack(original());
    corrupt(draft);
    assert.throws(() => restore(workspace(),draft));
  }
});
