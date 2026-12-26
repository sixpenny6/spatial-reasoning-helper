'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('../core.js');
require('../unfold.js');
require('../fold.js');
require('../fold-motion.js');
require('../fold-view.js');
require('../renderer3d.js');
const { CELL, VoxelModel, VIEW_DEFS } = globalThis.SpatialCore;
const { Viewport3D } = globalThis.SpatialRenderer3D;
const {create,build,stamp} = globalThis.SpatialFold;

const quarterTurn = Math.PI / 2 / 0.0085;
function assertBasis(actual, expected) {
  for (const axis of ['camPos', 'right', 'up']) {
    assert.ok(actual[axis].every((v,i) => Math.abs(v - expected[axis][i]) < 1e-6),
      axis + ' ' + actual[axis] + ' ≈ ' + expected[axis]);
  }
}

// The real projection and hit polygons run without needing a native canvas.
function fixture() {
  const clicks = [], zooms = [], listeners = {}, frames = new Map();
  let frameId = 0;
  global.window = { devicePixelRatio: 2, innerWidth: 1280 };
  global.requestAnimationFrame = fn => { frames.set(++frameId, fn); return frameId; };
  global.cancelAnimationFrame = id => frames.delete(id);
  const flush = () => {
    for (const [id, fn] of frames) {
      frames.delete(id);
      fn();
    }
  };
  const noop = () => {};
  const ctx = new Proxy({ createRadialGradient: () => ({ addColorStop: noop }) },
    { get: (obj, name) => obj[name] ?? noop });
  const canvas = {
    style: {},
    parentElement: { getBoundingClientRect: () => ({ width: 400, height: 400 }) },
    getBoundingClientRect: () => ({ left: 25, top: 40, width: 300, height: 300 }),
    getContext: () => ctx,
    setPointerCapture: noop,
    addEventListener: (type, fn) => { listeners[type] = fn; },
  };
  const viewport = new Viewport3D(canvas, {
    onZoomChange: value => zooms.push(value),
    onClick: hit => clicks.push(hit.key),
    onClickEmpty: () => clicks.push(null),
  });
  const model = new VoxelModel(2, 2, 2);
  model.fill(CELL.WHITE);
  viewport.setModel(model);
  const pointer = (type, clientX, clientY, pointerId = 1) =>
    listeners[type]({ type, clientX, clientY, pointerId, button: 0 });
  const drag = (dx,dy) => {
    pointer('pointerdown',175,193);
    pointer('pointermove',175+dx,193+dy);
    pointer('pointerup',175+dx,193+dy);
  };
  const wheel = (deltaY, opts = {}) => {
    let prevented = false;
    listeners.wheel({ deltaY, ...opts, preventDefault: () => { prevented = true; } });
    return prevented;
  };
  return { viewport, clicks, zooms, model, flush, pointer, drag, wheel };
}

test('进度零时即使从侧面切入，所有基准面、转纸和基准面旋转都与涂色网格逐格对齐', () => {
  const {viewport:v,flush} = fixture();
  const fold = create(2,2,3);
  fold.presetId = 'cuboid-stair';
  v.snapTo('right');
  flush();
  for (const baseFaceId of globalThis.SpatialUnfold.FACE_ORDER) {
    for (let baseRotSteps=0; baseRotSteps<4; baseRotSteps++) for (let globalRotSteps=0; globalRotSteps<4; globalRotSteps++) {
      const {net} = build({...fold,baseFaceId,globalRotSteps,baseRotSteps});
      v.setFoldProgress(net,0);
      const root = net.faces[0];
      assertBasis(v._getBasis(),{camPos:root.n,right:root.u,up:root.v.map(x => -x)});
      assert.equal(v.hitPolys.length, net.totalCells);
      const [a,b] = v.hitPolys[0].poly;
      const pitch = b[0]-a[0];
      for (const cell of net.allCells) {
        const x = 200 + (cell.gx+.5-net.sheetW/2)*pitch;
        const y = 200 + (cell.gy+.5-net.sheetH/2)*pitch;
        assert.equal(v._pick(x,y).faceKey,cell.faceKey);
      }
    }
  }
});

test('折叠可以来回拖动。半折时能点中面格，最后只显示朝向观察者的纸盒图案', () => {
  const {viewport:v,drag} = fixture();
  const paper = create(1,1,1);
  for (const face of build(paper).net.faces) stamp(paper,face,'arrow',1);
  const {net} = build(paper);
  v.setFoldProgress(net,0,[1,-1,1]);
  v.setFoldProgress(net,.5);
  const middle = v.hitPolys;
  const front = middle.find(h => h.faceId === 'front');
  const centre = [0,1].map(i => front.poly.reduce((s,p) => s+p[i]/4,0));
  assert.equal(v._pick(...centre).faceKey,'F:0,0,0');
  v.setFoldProgress(net,1);
  assert.deepEqual(v.hitPolys.map(h => h.faceId).sort(),['front','right','top']);
  v.setFoldProgress(net,.5);
  assert.deepEqual(v.hitPolys,middle);
  drag(150,65);
  const manual = v._getBasis();
  v.setFoldProgress(net,.7);
  assertBasis(v._getBasis(), manual);
  v.setFoldProgress(net,0);
  assert.equal(v.hitPolys.length,6);
  v.setOptions({foldNet:null,foldProgress:1});
  assert.equal(v._pick(200,200).faceId,'front');
});

test('播放各类展开图时，正交与透视下画面均包含全部面，遮挡时拾取最近的外表面', () => {
  const {viewport:v} = fixture();
  for (const dims of [[1,1,1],[2,2,2],[2,2,3],[1,5,3]]) {
    for (const {id:presetId} of globalThis.SpatialUnfold.getPresetsForModel(...dims)) {
      const {net} = build({...create(...dims),presetId});
      for (const perspective of [true,false]) {
        v.setOptions({perspective});
        v.setFoldProgress(net,0,[1,-1,1]);
        for (const t of [.04,.4,.66,.93,.999,1]) {
          v.setFoldProgress(net,t);
          assert.ok(v.hitPolys.length);
          for (const hit of v.hitPolys) for (const [x,y,z] of hit.poly) {
            assert.ok(x>=0 && x<=400 && y>=0 && y<=400 && Number.isFinite(z));
          }
          if (t < .99) continue;
          for (const hit of v.hitPolys.filter(h => ['front','right','top'].includes(h.faceId))) {
            const center = [0,1].map(i => hit.poly.reduce((s,p) => s+p[i]/4,0));
            assert.equal(v._pick(...center).faceKey,hit.faceKey);
          }
        }
      }
    }
  }
});

test('按住向上、下、左、右各转两圈，每过 90° 都保持正确朝向', () => {
  const {viewport:v, pointer, clicks, flush} = fixture();
  for (const [dx,dy] of [[0,-1],[0,1],[-1,0],[1,0]]) {
    v.snapTo('front');
    flush();
    pointer('pointerdown',175,193);
    for (let step=1; step<=8; step++) {
      pointer('pointermove',175 + dx*step*quarterTurn,193 + dy*step*quarterTurn);
      const angle = step * Math.PI / 2;
      const c = Math.cos(angle), s = Math.sin(angle);
      assertBasis(v._getBasis(), {
        camPos:[-dx*s, -c, dy*s],
        right:dx ? [c,-dx*s,0] : [1,0,0],
        up:dy ? [0,dy*s,c] : [0,0,1],
      });
    }
    pointer('pointerup',175 + dx*8*quarterTurn,193 + dy*8*quarterTurn);
  }
  assert.deepEqual(clicks,[]);
});

test('退出跟练可以找回原来的视角、缩放、辅助开关和自由旋转角度', () => {
  const {viewport:v, drag, flush} = fixture();
  v.setZoom(1.4);
  v.setOptions({perspective:true, showDirectionMarkers:false, showEmptySlots:true});
  v.snapTo('front');
  const front = v.captureView();
  v.snapTo('top');
  v.restoreView(front);
  flush();
  assert.deepEqual(v.captureView(), front);
  assert.equal(v.options.activePresetView, 'front');
  drag(0,1.4*quarterTurn);
  drag(55,0);
  drag(20,45);
  const rotated = v.captureView();
  const basis = v._getBasis();
  assert.equal(rotated.activePresetView, null);
  v.snapTo('iso');
  v.setZoom(1);
  v.setOptions({perspective:false, showDirectionMarkers:true, showEmptySlots:false});
  v.restoreView(rotated);
  flush();
  assert.deepEqual(v.captureView(), rotated);
  assertBasis(v._getBasis(),basis);
});

test('zoom controls, wheel and narrow-screen scroll use consistent limits', () => {
  const { viewport: v, wheel, zooms } = fixture();
  assert.equal(v.getZoom(), 1);
  assert.equal(v.setZoom(0.1), 0.5);
  assert.equal(v.setZoom(4), 2);
  assert.equal(v.setZoom(NaN), 2);
  assert.deepEqual(zooms, [0.5, 2]);
  assert.equal(wheel(3, { deltaMode: 1 }), true);
  assert.ok(v.getZoom() < 2 && v.getZoom() > 1);
  assert.equal(v.getZoom(), zooms.at(-1));
  const previous = v.getZoom();
  assert.equal(wheel(-20, { ctrlKey: true }), false);
  global.window.innerWidth = 390;
  assert.equal(wheel(-120), false);
  assert.equal(v.getZoom(), previous);
});

test('all six fixed views preserve zoom and select the nearest block on a scaled canvas', () => {
  const { viewport: v, model, clicks, pointer, drag, flush } = fixture();
  model.set(0, 0, 1, CELL.EMPTY);
  for (const zoom of [0.5, 1, 1.75, 2]) {
    v.setZoom(zoom);
    v.resize();
    for (const view of Object.keys(VIEW_DEFS)) {
      drag(0,1.25*quarterTurn);
      drag(-60,30);
      assert.deepEqual(clicks,[]);
      v.snapTo(view);
      flush();
      assert.equal(v.getZoom(), zoom);
      for (let r = 0; r < 2; r++) for (let c = 0; c < 2; c++) {
        const x = 25 + 300 * (0.5 + (c - 0.5) * 0.45 * zoom / 2);
        const y = 40 + 300 * (0.51 + (r - 0.5) * 0.45 * zoom / 2);
        pointer('pointerdown', x, y);
        pointer('pointermove', x + 1, y + 1);
        pointer('pointerup', x + 1, y + 1);
        assert.equal(clicks.pop(), model.inspectRay(view, r, c).first.key);
        assert.equal(v.options.activePresetView, view);
      }
    }
  }
});

test('折成立体后，六个面左上角的涂色与点击坐标均和视图一致', () => {
  const {viewport: v, flush} = fixture();
  const model = new VoxelModel(2, 2, 3);
  model.fill(CELL.WHITE);
  v.setModel(model);
  const faceColors = {};
  for (const [view, def] of Object.entries(VIEW_DEFS)) {
    const key = model.inspectRay(view, 0, 0).first.key;
    faceColors[`${def.face}:${key}`] = CELL.BLACK;
  }
  v.setOptions({faceColors});
  for (const [view, def] of Object.entries(VIEW_DEFS)) {
    v.snapTo(view);
    flush();
    const {cols, rows} = def.size(model.w, model.d, model.h);
    const unit = 400 * 0.45 / 3;
    for (let r=0; r<rows; r++) for (let c=0; c<cols; c++) {
      const hit = v._pick(200 + (c+.5-cols/2)*unit, 204 + (r+.5-rows/2)*unit);
      const key = model.inspectRay(view, r, c).first.key;
      assert.equal(hit.faceId, view);
      assert.equal(hit.faceKey, `${def.face}:${key}`);
      assert.equal(hit.val, r === 0 && c === 0 ? CELL.BLACK : CELL.WHITE);
    }
  }
});

test('八个角的立体视角展示对应三面，保留缩放并可复位', () => {
  const {viewport: v, flush} = fixture();
  const original = v._getBasis();
  v.setZoom(1.3);
  for (const x of [-1,1]) for (const y of [-1,1]) for (const z of [-1,1]) {
    v.snapToCorner(x,y,z);
    flush();
    assert.equal(v.getZoom(), 1.3);
    assert.equal(v.options.activePresetView, null);
    const expected = new Set([x < 0 ? 'left' : 'right', y < 0 ? 'front' : 'back', z < 0 ? 'bottom' : 'top']);
    assert.deepEqual(new Set(v.hitPolys.map(p => p.faceId)), expected);
    const corner = [x,y,z].map(sign => sign < 0 ? 0 : 1).join(',');
    const visible = v.hitPolys.filter(p => p.key === corner && p.faceKey);
    assert.equal(visible.length, 3);
    for (const polygon of visible) {
      const [px,py] = [0,1].map(axis => polygon.poly.reduce((sum, point) => sum + point[axis]/4, 0));
      assert.equal(v._pick(px,py).faceKey, polygon.faceKey);
    }
  }
  v.snapTo('iso');
  flush();
  assertBasis(v._getBasis(), original);
  assert.equal(v.options.activePresetView, 'iso');
});

test('透视下正对某个面时，侧面的颜色和拾取范围不会盖住边缘', () => {
  const {viewport: v, flush} = fixture();
  v.setOptions({faceColors:{'F:0,0,1':CELL.BLACK}, perspective:true});
  for (const view of Object.keys(VIEW_DEFS)) {
    v.snapTo(view);
    flush();
    assert.equal(v.hitPolys.length, 4);
    assert.ok(v.hitPolys.every(hit => hit.faceId === view && hit.faceKey));
  }
});

test('同一角块可三面异色，选中时仅描边一格，退出后恢复方块原色', () => {
  const {viewport: v, model} = fixture();
  model.fill(CELL.BLACK);
  const faceColors = {'F:0,0,1': CELL.WHITE, 'L:0,0,1': CELL.GRAY};
  const outlines = [];
  v.ctx.stroke = () => {
    if (v.ctx.strokeStyle === '#2563eb') outlines.push(v.ctx.fillStyle);
  };
  v.setOptions({faceColors, selectedFaceKey:'L:0,0,1', showDirectionMarkers:false});
  assert.deepEqual(outlines, ['#74849a']); // Gray on the left face, blue stroke only.
  const corner = () => Object.fromEntries(v.hitPolys.filter(hit => hit.key === '0,0,1')
    .map(hit => [hit.faceId, hit.val]));
  assert.deepEqual(corner(), {front:CELL.WHITE, left:CELL.GRAY, top:CELL.BLACK});
  assert.equal(model.get(0,0,1), CELL.BLACK);
  v.setOptions({faceColors:null, selectedFaceKey:null});
  assert.deepEqual(corner(), {front:CELL.BLACK, left:CELL.BLACK, top:CELL.BLACK});
  assert.equal(outlines.length, 1);
});

test('缺口中露出的内侧表面不会被套用展开图的外侧颜色', () => {
  const {viewport: v, model, flush} = fixture();
  model.set(0,0,1, CELL.EMPTY);
  v.setOptions({faceColors:{'F:0,1,1': CELL.BLACK}});
  v.snapTo('front');
  flush();
  const hit = v._pick(155,159);
  assert.equal(hit.key, '0,1,1');
  assert.equal(hit.faceKey, null);
  assert.equal(hit.val, CELL.WHITE);
});

test('侧面、俯仰、倒置或斜角时，可见方块均跟随鼠标左右和上下移动', () => {
  const {viewport: v, drag, clicks, flush} = fixture();
  const model = new VoxelModel(3, 3, 3);
  model.fill(CELL.WHITE);
  v.setModel(model);
  for (const perspective of [false, true]) {
    v.setOptions({perspective});
    for (const view of ['front','back','left','right','top','bottom','iso','inverted']) {
      for (const [dx,dy] of [[24,0],[-24,0],[0,24],[0,-24]]) {
        v.snapTo(view === 'inverted' ? 'front' : view);
        flush();
        if (view === 'inverted') drag(0,2*quarterTurn);
        // Follow the same face under the pointer, independent of the camera angle convention.
        const hit = v._pick(200,204);
        const axis = dx ? 0 : 1;
        const center = () => {
          const face = v.hitPolys.find(p => p.key === hit.key && p.faceId === hit.faceId);
          return face.poly.reduce((sum,point) => sum + point[axis], 0) / face.poly.length;
        };
        const start = center();
        drag(dx,dy);
        assert.equal(Math.sign(center()-start),Math.sign(dx || dy),view + ' drag ' + [dx,dy]);
      }
    }
  }
  assert.deepEqual(clicks,[]);
});

test('rotating interrupts a snap, and neither dragging nor cancellation edits', () => {
  const { viewport: v, pointer, clicks, flush } = fixture();
  v.snapTo('front');
  const initial = v._getBasis();
  pointer('pointerdown', 140, 160);
  pointer('pointermove', 160, 160);
  pointer('pointerup', 160, 160);
  const rotated = v._getBasis();
  assert.notDeepEqual(rotated.camPos, initial.camPos);
  flush();
  assertBasis(v._getBasis(),rotated);
  for (const end of ['pointercancel', 'lostpointercapture']) {
    pointer('pointerdown', 140, 160);
    pointer(end, 140, 160);
    pointer('pointerup', 140, 160);
  }
  assert.deepEqual(clicks, []);
  pointer('pointerdown', 30, 45);
  pointer('pointerup', 30, 45);
  assert.deepEqual(clicks, [null]);
});

test('two fingers change zoom without a spurious click or camera rotation', () => {
  const { viewport: v, pointer, clicks, zooms } = fixture();
  const initial = v._getBasis();
  pointer('pointerdown', 100, 150);
  pointer('pointerdown', 200, 150, 2);
  pointer('pointermove', 250, 150, 2);
  pointer('pointerup', 250, 150, 2);
  pointer('pointermove', 140, 150);
  pointer('pointerup', 140, 150);
  assertBasis(v._getBasis(),initial);
  assert.deepEqual(zooms, [1.5]);
  assert.deepEqual(clicks, []);
  pointer('pointerdown', 175, 193);
  pointer('pointerup', 175, 193);
  assert.ok(clicks[0]);
});
