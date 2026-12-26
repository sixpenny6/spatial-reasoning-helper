'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
require('../core.js');
require('../unfold.js');
require('../fold.js');

const {CELL, VIEW_DEFS, VoxelModel} = globalThis.SpatialCore;
const {getPresetsForModel, buildNet, reorientModel, FACE_BASES} = globalThis.SpatialUnfold;
const {create, restore, paint, stamp, build, reorient} = globalThis.SpatialFold;

test('纸盒每面一格，换图案和擦除都不改变底色、其他面或之前的快照', () => {
  const draft = create(1,1,1);
  const {net} = build(draft);
  assert.equal(net.totalCells, 6);
  assert.ok(net.faces.every(face => face.cells.length === 1 && !face.symbol));
  const [front, right] = net.faces;
  paint(draft, front.cells[0], CELL.BLACK);
  assert.equal(stamp(draft, front, 'arrow', 2), true);
  assert.equal(stamp(draft, front, 'arrow', 2), false);
  assert.equal(stamp(draft, right, 'triangle'), true);
  const snapshot = {...draft};
  assert.equal(stamp(draft, front, 'circle'), true);
  assert.equal(build(draft).net.faces[0].symbol.type, 'circle');
  assert.equal(stamp(draft, front, null), true);
  assert.equal(stamp(draft, front, null), false);
  const next = build(draft).net.faces;
  assert.equal(next[0].symbol, undefined);
  assert.equal(next[0].cells[0].val, CELL.BLACK);
  assert.deepEqual(next[1].symbol, {type:'triangle',turn:0});
  assert.deepEqual(build(snapshot).net.faces[0].symbol, {type:'arrow',turn:2});
  assert.equal(stamp(create(1,1,2), front, 'arrow'), false);
});

test('纸盒换排法、基准面与纸张朝向后，六个图案仍指向相同的空间方向', () => {
  const draft = create(1,1,1);
  const types = ['arrow','triangle','circle','square','half','arrow'];
  const direction = ({u,v}, turn) => (turn % 2 ? v : u).map(x => (turn < 2 ? x : -x) || 0);
  const expected = {};
  const net = build({...draft, presetId:'cube-222',baseFaceId:'D',globalRotSteps:1}).net;
  net.faces.forEach((face, i) => {
    stamp(draft, face, types[i], i%4);
    expected[face.faceId] = [types[i], direction(face, i%4)];
  });
  for (const [id, symbol] of Object.entries(draft.symbols)) {
    assert.deepEqual([symbol.type, direction(FACE_BASES[id], symbol.turn)], expected[id]);
  }
  for (const {id} of getPresetsForModel(1,1,1)) for (const base of Object.keys(FACE_BASES)) {
    for (let spin = 0; spin < 4; spin++) for (let turn = 0; turn < 4; turn++) {
      const paper = build({...draft, presetId:id, baseFaceId:base, baseRotSteps:spin, globalRotSteps:turn});
      for (const f of paper.net.faces) {
        assert.deepEqual([f.symbol.type, direction(f, f.symbol.turn)], expected[f.faceId]);
      }
    }
  }
});

test('纸盒存档兼容没有图案的旧档，拒绝错误的类型、面、尺寸或角度', () => {
  const draft = create(1,1,1);
  assert.deepEqual(restore(draft), draft);
  const face = build(draft).net.faces[0];
  const valid = {type:'half',turn:3};
  for (const bad of [null, [], {X:valid}, {F:null}, {D:[]}, JSON.parse('{"__proto__":{}}')]) {
    assert.throws(() => restore({...draft, symbols:bad}));
  }
  for (const bad of [{type:'line', turn:0}, ...[-1,0.1,'1',null,4].map(turn => ({type:'arrow',turn}))]) {
    assert.throws(() => restore({...draft, symbols:{U:bad}}));
    assert.equal(stamp(draft, face, bad.type, bad.turn), false);
  }
  assert.throws(() => restore({...create(2,2,2), symbols:{R:valid}}));
  draft.symbols = {R:valid};
  const copy = restore(draft);
  assert.deepEqual(copy, draft);
  copy.symbols.R.turn = 0;
  assert.equal(draft.symbols.R.turn, 3);
});

test('一块的三个面可独立着色，整块联动能补齐或擦除相邻面', () => {
  const draft = create();
  const {net} = build(draft);
  assert.equal(net.preset.id, 'cube-cross');
  assert.equal(net.totalCells, 24);
  assert.ok(net.allCells.every(cell => cell.val === CELL.WHITE));
  const at = (x, y) => net.allCells.find(c => c.gx === x && c.gy === y);
  const front = at(2,2), top = at(2,1), left = at(1,2);
  assert.deepEqual([front.faceKey, top.faceKey, left.faceKey], ['F:0,0,1', 'U:0,0,1', 'L:0,0,1']);
  assert.equal(paint(draft, front, CELL.BLACK), true);
  assert.equal(paint(draft, front, CELL.BLACK), false);
  assert.equal(paint(draft, top, CELL.GRAY), true);
  assert.equal(paint(draft, left, CELL.EMPTY), false);
  const result = build(draft);
  assert.deepEqual(result.conflicts, new Set(['0,0,1']));
  assert.equal(result.model.get(0,0,1), CELL.WHITE);
  assert.deepEqual(result.net.voxelToCells.get('0,0,1').map(c => c.val).sort(), [1,2,3]);
  assert.equal(paint(draft, front, CELL.BLACK, true), true);
  const linked = build(draft);
  assert.equal(linked.conflicts.size, 0);
  assert.equal(linked.model.get(0,0,1), CELL.BLACK);
  assert.deepEqual(draft.colors, {'F:0,0,1':1, 'L:0,0,1':1, 'U:0,0,1':1});
  assert.equal(paint(draft, top, CELL.WHITE, true), true);
  assert.deepEqual(draft.colors, {});
});

test('所有 2784 种排法与旋转组合都保留原图案，基准面各格与正交视图一致', () => {
  let count = 0;
  for (const dims of [[2,2,2], [2,2,3], [2,3,2], [3,2,2]]) {
    const draft = create(...dims);
    const views = new Map();
    for (const {face, size, ray} of Object.values(VIEW_DEFS)) {
      const {rows, cols} = size(...dims);
      let grid = Array.from({length:rows}, (_,r) => Array.from({length:cols}, (_,c) => {
        const key = face + ':' + ray(...dims,r,c)[0].join(',');
        draft.colors[key] = r === 0 && c === 0 ? CELL.BLACK : CELL.GRAY;
        return key;
      }));
      const turns = [];
      for (let i = 0; i < 4; i++) {
        turns.push(grid.flat());
        grid = grid[0].map((_,c) => grid.map(row => row[c]).reverse());
      }
      views.set(face, turns);
    }
    const keys = new Set(Object.keys(draft.colors));
    for (const {id} of getPresetsForModel(...dims)) for (const [base, turns] of views) {
      for (let spin = 0; spin < 4; spin++) for (let turn = 0; turn < 4; turn++) {
        const {net} = build({...draft, presetId:id, baseFaceId:base, baseRotSteps:spin, globalRotSteps:turn});
        assert.equal(net.preset.id, id);
        assert.deepEqual(new Set(net.allCells.map(c => c.faceKey)), keys);
        const root = net.faces.find(f => f.faceId === base);
        assert.deepEqual(root.cells.map(c => c.faceKey), turns[(spin + turn) % 4]);
        assert.ok(net.allCells.every(c => c.val === draft.colors[c.faceKey]));
        count++;
      }
    }
  }
  assert.equal(count, 2784);
});

test('六面展开再折回可还原每一个外块，隐藏的内部格默认为白', () => {
  for (const dims of [[1,1,1], [1,5,3], [2,2,3], [3,4,5], [5,5,5]]) {
    const source = new VoxelModel(...dims);
    source.cells.forEach((_,i) => {source.cells[i] = i % 2 ? CELL.BLACK : CELL.GRAY;});
    const draft = create(...dims);
    const surface = buildNet(source, draft.presetId);
    for (const cells of surface.voxelToCells.values()) paint(draft, cells[0], cells[0].val, true);
    assert.equal(Object.keys(draft.colors).length, surface.totalCells);
    const {model, conflicts} = build(draft);
    assert.equal(conflicts.size, 0);
    for (const {vx,vy,vz,val} of surface.allCells) assert.equal(model.get(vx,vy,vz), val);
    assert.equal(model.counts().white, model.cells.length - surface.voxelToCells.size);
  }
});

test('换向时坐标和法线一起旋转，即使仅厚一格也能正确区分正反两面', () => {
  const draft = create(2,2,3);
  draft.colors = {'F:0,0,2':CELL.BLACK, 'U:0,0,2':CELL.GRAY};
  const rotated = reorient(draft, 2,3,2);
  assert.deepEqual(rotated.colors, {'U:0,2,1':CELL.BLACK, 'B:0,2,1':CELL.GRAY});
  assert.deepEqual(reorient(rotated, 2,2,3), draft);
  assert.equal(reorient(draft, 3,4,1), null);
  const thin = create(1,2,3);
  const cells = build(thin).net.allCells;
  cells.forEach((c,i) => paint(thin,c,i % 2 ? CELL.BLACK : CELL.GRAY));
  for (const to of [[1,2,3], [1,3,2], [2,1,3], [2,3,1], [3,1,2], [3,2,1]]) {
    const result = reorient(thin, ...to);
    assert.notEqual(result.colors, thin.colors);
    assert.equal(Object.keys(result.colors).length, cells.length);
    assert.deepEqual(result, restore(result));
    assert.deepEqual(build(result).model, reorientModel(build(thin).model, ...to));
    assert.deepEqual(reorient(result, 1,2,3), thin);
  }
});

test('恢复折叠草图校验尺寸、排法、颜色和外表面坐标，返回独立的纯数据', () => {
  const data = {...create(), presetId:'cube-33', baseFaceId:'B', baseRotSteps:1, globalRotSteps:3,
    colors:{'F:0,0,1':1, 'D:1,0,0':3}};
  const copy = restore(JSON.parse(JSON.stringify(data)));
  assert.deepEqual(copy, data);
  copy.colors['F:0,0,1'] = CELL.GRAY;
  assert.equal(data.colors['F:0,0,1'], CELL.BLACK);
  for (const bad of [0, -1, 1.5, 6, '2', null]) assert.throws(() => create(2,bad,2));
  for (const patch of [
    {w:0}, {d:6}, {h:1.5}, {h:3}, {presetId:'cuboid-cross'}, {baseFaceId:'front'},
    {baseRotSteps:0.5}, {globalRotSteps:4}, {colors:null}, {colors:[]}, {colors:{'F:0,1,1':1}},
    {colors:{'D:2,0,0':1}}, {colors:{'F:0,0,1':2}}, {colors:{'F:0,0,1':0}},
    {colors:{'X:0,0,1':3}}, {colors:JSON.parse('{"__proto__":{"polluted":true}}')},
    {colors:Object.create({'F:0,0,1':3})}, {colors:{constructor:1}},
  ]) assert.throws(() => restore({...data, ...patch}));
});
