'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
require('../core.js');
require('../unfold.js');
require('../fold.js');
require('../fold-motion.js');

const {VoxelModel} = globalThis.SpatialCore;
const {FACE_ORDER, getPresetsForModel, buildNet} = globalThis.SpatialUnfold;
const {pose} = globalThis.SpatialFoldMotion;

function near(a,b) {
  if (Math.abs(a-b) < 1e-9) return;
  assert.fail(`${a} 与 ${b} 不相等`);
}
function samePoint(a,b) {
  for (let i=0; i<3; i++) near(a[i],b[i]);
}
function point(f,x,y) {
  return f.pStart.map((v,i) => v + (x-f.x)*f.u[i] + (y-f.y)*f.v[i]);
}
const dot = (a,b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];

test('十字形折到一半，右面转 45°，后面随右面累计转 90°，图案始终固定在原格', () => {
  const draft = SpatialFold.create();
  draft.colors['B:1,1,1'] = SpatialCore.CELL.BLACK;
  const {net} = SpatialFold.build(draft);
  const original = structuredClone(net.faces);
  const halfway = pose(net,0.5);
  const right = halfway.find(f => f.faceId === 'R');
  const back = halfway.find(f => f.faceId === 'B');
  samePoint(right.pStart,[2,0,2]);
  samePoint(right.u,[Math.SQRT1_2,Math.SQRT1_2,0]);
  samePoint(back.pStart,[2+Math.SQRT2,Math.SQRT2,2]);
  samePoint(back.u,[0,1,0]);
  samePoint(back.n,[1,0,0]);
  assert.equal(back.cells[0].faceKey,'B:1,1,1');
  assert.equal(back.cells[0].val,SpatialCore.CELL.BLACK);
  assert.deepEqual(pose(net,1.1),original);
  assert.deepEqual(pose(net,-1),pose(net,0));
  assert.deepEqual(pose(net,0.5),halfway);
  assert.deepEqual(net.faces,original);
});

test('所有模板、基准面和转向的平铺坐标与纸面一致，闭合前连续抵达成品坐标', () => {
  for (const dims of [[2,2,2],[2,2,3],[1,3,5]]) {
    const model = new VoxelModel(...dims);
    for (const {id} of getPresetsForModel(...dims)) for (const base of FACE_ORDER) {
      for (let rot=0; rot<4; rot++) for (let spin=0; spin<4; spin++) {
        const net = buildNet(model,id,base,rot,spin);
        const root = net.faces.find(f => f.faceId === base);
        const flat = pose(net,0), closing = pose(net,1-1e-12);
        net.faces.forEach((f,i) => {
          assert.equal(flat[i].faceId,f.faceId);
          samePoint(flat[i].pStart,point(root,f.x,f.y));
          samePoint(closing[i].pStart,f.pStart);
          for (const axis of ['u','v','n']) {
            samePoint(flat[i][axis],root[axis]);
            samePoint(closing[i][axis],f[axis]);
          }
        });
      }
    }
  }
});

test('拖动进度时基准面固定，各面保持正交与朝向，每条折痕两端重合且夹角符合进度', () => {
  for (const dims of [[1,1,1],[3,2,2],[2,3,2],[5,1,4]]) {
    const model = new VoxelModel(...dims);
    for (const {id} of getPresetsForModel(...dims)) for (const base of FACE_ORDER) {
      const net = buildNet(model,id,base,1,3);
      for (const t of [0.05,0.66,0.25,0.98,1]) {
        const faces = new Map(pose(net,t).map(f => [f.faceId,f]));
        const root = net.faces.find(f => f.faceId === base);
        for (const k of ['pStart','u','v','n']) samePoint(faces.get(base)[k],root[k]);
        for (const {u,v,n} of faces.values()) {
          near(dot(u,u),1);
          near(dot(v,v),1);
          near(dot(u,v),0);
          samePoint([v[1]*u[2]-v[2]*u[1],v[2]*u[0]-v[0]*u[2],v[0]*u[1]-v[1]*u[0]],n);
        }
        for (const {faces:[a,b], x1,y1,x2,y2} of net.creases) {
          const p = faces.get(a), q = faces.get(b);
          samePoint(point(p,x1,y1),point(q,x1,y1));
          samePoint(point(p,x2,y2),point(q,x2,y2));
          const bridge = id === 'cuboid-stair' && b === net.creases[2].faces[1];
          near(dot(p.n,q.n),Math.cos((bridge ? t+t*t*(1-t) : t)*Math.PI/2));
        }
      }
    }
  }
});

test('长方体两排阶梯的两端在闭合前不会互相穿过，旋转纸张也不改变折叠顺序', () => {
  for (let w=1; w<=5; w++) for (let d=1; d<=5; d++) for (let h=1; h<=5; h++) {
    if (w === d && d === h) continue;
    const model = new VoxelModel(w,d,h);
    for (let rot=0; rot<4; rot++) {
      const net = buildNet(model,'cuboid-stair','F',rot);
      for (const t of [0.1,0.4,0.7,0.85,0.9,0.95,0.99,0.999,1]) {
        const faces = pose(net,t);
        const left = faces.find(f => f.faceId === 'L');
        const top = faces.find(f => f.faceId === 'U');
        // 上面四角均在左面所在平面的内侧，故上面整体都不可能穿过左面。
        for (const x of [top.x,top.x+top.cols]) for (const y of [top.y,top.y+top.rows]) {
          const delta = point(top,x,y).map((v,i) => v - left.pStart[i]);
          assert.ok(dot(delta,left.n) <= 1e-9);
        }
      }
    }
  }
});
