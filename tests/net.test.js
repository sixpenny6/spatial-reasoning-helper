'use strict';

// Run standalone with node tests/net.test.js or with the Node test runner.
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../core.js');
require('../unfold.js');

const { VoxelModel, CELL, PRESETS, VIEW_DEFS } = globalThis.SpatialCore;
const { buildNet, verifyNet, FACE_ORDER, getPresetsForModel, reorientModel, reorientPoint } = globalThis.SpatialUnfold;
const orientations = [[2, 2, 3], [2, 3, 2], [3, 2, 2]];

function numberedModel(dims) {
  const model = new VoxelModel(...dims);
  // Distinct test labels expose a flip or a duplicated cell even on a symmetric box.
  model.cells.forEach((_, index) => { model.cells[index] = index + 1; });
  return model;
}

test('changing orientation never resizes, crops, mirrors, or mutates the source', () => {
  const permutations = [[2,3,4], [2,4,3], [3,2,4], [3,4,2], [4,2,3], [4,3,2]];
  for (const choices of [orientations, permutations, [[2,2,2]]]) {
    for (const from of choices) {
      const source = numberedModel(from);
      const before = source.clone();
      for (const to of choices) {
        const result = reorientModel(source, ...to);
        assert.notEqual(result, source);
        assert.notEqual(result.cells, source.cells);
        assert.deepEqual([result.w, result.d, result.h], to);
        assert.deepEqual(reorientModel(result, ...from), before);
        const map = p => reorientPoint(source, ...to, p);
        const origin = map([0, 0, 0]);
        const [[a,b,c], [d,e,f], [g,h,i]] = [[1,0,0], [0,1,0], [0,0,1]]
          .map(p => map(p).map((v,k) => v - origin[k]));
        assert.equal(a*(e*i-f*h) - b*(d*i-f*g) + c*(d*h-e*g), 1, 'rotation must preserve handedness');
        for (let z = 0; z < source.h; z++) {
          for (let y = 0; y < source.d; y++) {
            for (let x = 0; x < source.w; x++) {
              const point = map([x,y,z]);
              assert.deepEqual(point, [
                origin[0] + a*x + d*y + g*z, origin[1] + b*x + e*y + h*z, origin[2] + c*x + f*y + i*z,
              ]);
              assert.equal(result.get(...point), source.get(x,y,z));
            }
          }
        }
      }
      assert.deepEqual(source, before);
    }
  }
  const demo = PRESETS.find(p => p.id === 'guokao-2024-demo').model;
  const rotated = reorientModel(demo, 3, 2, 2);
  assert.deepEqual(rotated.counts(), demo.counts());
  assert.equal(rotated.counts().total, 12);
  assert.equal(reorientModel(demo, 2, 2, 2), null);
  assert.equal(reorientModel(demo, 1, 3, 4), null); // same volume, different edges
  assert.equal(reorientPoint(demo, 3, 2, 2, [0,0,3]), null);
  const flat = new VoxelModel(2, 2, 1, [CELL.WHITE, CELL.EMPTY, CELL.GRAY, CELL.BLACK]);
  assert.deepEqual(reorientModel(reorientModel(flat, 1, 2, 2), 2, 2, 1), flat);
});

function shapeKey(cells) {
  const transforms = [];
  for (const flip of [1, -1]) {
    let points = cells.map(([x,y]) => [flip*x, y]);
    for (let k = 0; k < 4; k++) {
      points = points.map(([x,y]) => [-y,x]);
      const minX = Math.min(...points.map(([x]) => x));
      const minY = Math.min(...points.map(([,y]) => y));
      transforms.push(points.map(([x,y]) => [x-minX,y-minY].join(',')).sort().join('|'));
    }
  }
  return transforms.sort()[0];
}

function quarterTurn(grid) {
  return grid[0].map((_,c) => grid.map(row => row[c]).reverse());
}

function sideLabels(face, side) {
  return face.cells.filter(cell => ({
    top: cell.r === 0, bottom: cell.r === face.rows - 1,
    left: cell.c === 0, right: cell.c === face.cols - 1,
  })[side]).map(cell => cell.val);
}

test('all 2,784 layouts preserve the six projections, shared edges, and corner identities', () => {
  let checked = 0;
  for (const dims of [[2,2,2], ...orientations]) {
    const model = numberedModel(dims);
    const layouts = getPresetsForModel(...dims);
    const isCube = dims.every(n => n === 2);
    assert.equal(layouts.length, isCube ? 11 : 6);
    assert.equal(new Set(layouts.map(layout => shapeKey(layout.cells))).size, layouts.length);
    const labelsByEdge = new Map();
    const allowed = new Map();
    for (const [viewId, view] of Object.entries(VIEW_DEFS)) {
      let grid = model.projectView(viewId);
      const turns = [];
      for (let k = 0; k < 4; k++) {
        turns.push(JSON.stringify(grid));
        grid = quarterTurn(grid);
      }
      allowed.set(view.face, turns);
    }
    for (const layout of layouts) for (const base of FACE_ORDER) {
      for (let turn = 0; turn < 4; turn++) for (let spin = 0; spin < 4; spin++) {
        const net = buildNet(model, layout.id, base, turn, spin);
        assert.equal(verifyNet(net, model).passed, true);
        assert.equal(net.totalCells, isCube ? 24 : 32);
        assert.equal(new Set(net.allCells.map(c => [c.gx,c.gy].join(','))).size, net.totalCells);
        assert.ok(net.allCells.every(c => c.gx >= 0 && c.gx < net.sheetW && c.gy >= 0 && c.gy < net.sheetH));
        assert.equal(net.voxelToCells.size, model.cells.length);
        const byId = new Map();
        for (const face of net.faces) {
          byId.set(face.faceId, face);
          const grid = Array.from({length: face.rows}, () => []);
          for (const cell of face.cells) grid[cell.r][cell.c] = cell.val;
          const views = allowed.get(face.faceId);
          assert.ok(views.includes(JSON.stringify(grid)), 'each face matches an unmirrored view');
          if (face.faceId === base) assert.equal(JSON.stringify(grid), views[(turn + spin) % 4]);
        }
        assert.equal(net.seams.length, 7);
        assert.equal(net.internalCreases.length, 5);
        assert.equal(new Set(net.allMacroEdges.map(e => e.label)).size, 12);
        for (const edge of net.allMacroEdges) {
          const [a,b] = edge.sides;
          const key = [a.c1.join(','), a.c2.join(',')].sort().join('|');
          assert.equal([b.c1.join(','), b.c2.join(',')].sort().join('|'), key);
          if (!labelsByEdge.has(key)) labelsByEdge.set(key, edge.label);
          assert.equal(edge.label, labelsByEdge.get(key));
          const first = sideLabels(byId.get(a.faceId), a.side);
          const second = sideLabels(byId.get(b.faceId), b.side);
          if (a.c1.join() !== b.c1.join()) second.reverse();
          assert.deepEqual(first, second);
        }
        checked++;
      }
    }
  }
  assert.equal(checked, 2784);
});

test('a missing corner can preview a layout but cannot pass as a complete surface', () => {
  const model = new VoxelModel(2,2,3);
  model.fill(CELL.WHITE);
  model.set(0,0,0,CELL.EMPTY);
  const net = buildNet(model, 'cuboid-cross');
  assert.equal(net.missingOuter.length, 1);
  assert.equal(net.allCells.filter(c => c.val === CELL.EMPTY).length, 3);
  assert.equal(verifyNet(net, model).geometryPassed, true);
  assert.equal(verifyNet(net, model).passed, false);
  const single = new VoxelModel(1,1,1,[CELL.BLACK]);
  const cube = buildNet(single, 'cube-cross');
  assert.equal(cube.voxelToCells.get('0,0,0').length, 6);
  assert.equal(verifyNet(cube, single).passed, true);
});
