/*
 * 行测立体图形理解助手 — 高精度 3D 体素 Canvas 渲染器
 *
 * 特性：
 *   - 精确正交投影（可切换轻透视），零外部依赖，离线秒开
 *   - 严格按照相机前向轴（back-to-front）排序，永无穿模或 Z-fighting
 *   - 按屏幕方向连续自由旋转 + 一键吸附 前/后/左/右/上/下/等轴
 *   - 世界空间固定方向标（前 / 后 / 左 / 右），旋转镜头绝不混淆题面方向
 *   - 射线遮挡高亮（突出首见块、半透明淡化被挡块、标出射线顺序编号）
 *   - 支持逐层切片、空槽幽灵网格、解题步骤高亮、多解差异高亮、悬停与精准点击拾取
 */
(function (global) {
  'use strict';

  const { CELL, VIEW_DEFS } = global.SpatialCore;

  // Standard camera presets (azimuth around Z, elevation from XY plane)
  // Using viewer at -Y looking +Y as FRONT (yaw = 0, pitch = 0)
  const CAMERA_PRESETS = {
    iso:    { yaw: -0.62, pitch: 0.56, label: '等轴' },
    front:  { yaw: 0,     pitch: 0,    label: '前 F' },
    back:   { yaw: Math.PI, pitch: 0,  label: '后 B' },
    left:   { yaw: -Math.PI / 2, pitch: 0, label: '左 L' },
    right:  { yaw: Math.PI / 2,  pitch: 0, label: '右 R' },
    top:    { yaw: 0,     pitch: Math.PI / 2, label: '上 U' },
    bottom: { yaw: 0,     pitch: -Math.PI / 2, label: '下 D' },
  };

  // Unit quaternion [x,y,z,w] rotating the front-view frame into world space.
  // At identity, screen right = +X, screen up = +Z, and the viewer is at -Y.
  const RADIANS_PER_PIXEL = 0.0085;

  function unit(q) {
    const length = Math.hypot(...q);
    return q.map(v => v / length);
  }

  function compose([x,y,z,w], [a,b,c,d]) {
    return unit([
      w*a + x*d + y*c - z*b,
      w*b - x*c + y*d + z*a,
      w*c + x*b - y*a + z*d,
      w*d - x*a - y*b - z*c
    ]);
  }

  function presetOrientation({yaw,pitch}) {
    return compose([0,0,Math.sin(yaw/2),Math.cos(yaw/2)], [-Math.sin(pitch/2),0,0,Math.cos(pitch/2)]);
  }

  function cornerOrientation(x,y,z) {
    return presetOrientation({yaw:Math.atan2(x,-y),pitch:Math.atan2(z,Math.SQRT2)});
  }

  // Align the screen with the actual paper, including any rotation of the sheet.
  function sheetOrientation(net) {
    const root = net.faces.find(f => f.faceId === net.baseFaceId);
    const view = Object.keys(VIEW_DEFS).find(k => VIEW_DEFS[k].face === root.faceId);
    const {u,v} = global.SpatialUnfold.FACE_BASES[root.faceId];
    const dot = a => a.reduce((sum,x,i) => sum+x*root.u[i],0);
    const half = Math.atan2(dot(v),dot(u))/2;
    return compose(presetOrientation(CAMERA_PRESETS[view]),[0,Math.sin(half),0,Math.cos(half)]);
  }

  function interpolate(from,to,t) {
    const sign = from.reduce((sum,v,i) => sum+v*to[i],0) < 0 ? -1 : 1;
    const p = t*t*(3-2*t);
    return unit(from.map((v,i) => v*(1-p) + to[i]*sign*p));
  }

  function dragOrientation(dx,dy) {
    const distance = Math.hypot(dx,dy);
    const half = distance * RADIANS_PER_PIXEL / 2;
    const k = -Math.sin(half) / distance;
    return [dy*k,0,dx*k,Math.cos(half)];
  }

  // Directional face colors for crisp readability (adjacent same-color cubes still read clearly!)
  const FACE_PALETTE = {
    [CELL.WHITE]: {
      top: '#ffffff', side: '#f1f4f9', shade: '#dfe5ef', stroke: '#64748b',
    },
    [CELL.BLACK]: {
      top: '#3e4656', side: '#282e39', shade: '#191e27', stroke: '#5c677b',
    },
    [CELL.GRAY]: {
      top: '#b3bfcf', side: '#94a3b8', shade: '#74849a', stroke: '#475569',
    },
  };

  // Unit cube face definitions in right-handed (X=right, Y=back, Z=up)
  const CUBE_FACES = [
    { id: 'front',  normal: [0, -1, 0], verts: [[0,0,0],[1,0,0],[1,0,1],[0,0,1]], light: 0.92 },
    { id: 'back',   normal: [0, 1, 0],  verts: [[1,1,0],[0,1,0],[0,1,1],[1,1,1]], light: 0.72 },
    { id: 'left',   normal: [-1, 0, 0], verts: [[0,1,0],[0,0,0],[0,0,1],[0,1,1]], light: 0.80 },
    { id: 'right',  normal: [1, 0, 0],  verts: [[1,0,0],[1,1,0],[1,1,1],[1,0,1]], light: 0.88 },
    { id: 'top',    normal: [0, 0, 1],  verts: [[0,0,1],[1,0,1],[1,1,1],[0,1,1]], light: 1.00 },
    { id: 'bottom', normal: [0, 0, -1], verts: [[0,1,0],[1,1,0],[1,0,0],[0,0,0]], light: 0.65 },
  ];

  function pointInPoly(px, py, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0], yi = poly[i][1];
      const xj = poly[j][0], yj = poly[j][1];
      const intersect = ((yi > py) !== (yj > py)) &&
        (px < (xj - xi) * (py - yi) / ((yj - yi) || 1e-9) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  class Viewport3D {
    constructor(canvas, callbacks = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.callbacks = callbacks;

      this.model = null;
      this.orientation = presetOrientation(CAMERA_PRESETS.iso);
      this.targetOrientation = this.orientation;
      this._animationFrame = null;
      this._zoom = 1;

      // Display options
      this.options = {
        showEmptySlots: false,
        showDirectionMarkers: true,
        showGridFloor: true,
        perspective: false,
        sliceLayer: -1, // -1 = show all layers, otherwise 0..h-1
        highlightOnlyLayer: false,
        selectedVoxel: null,   // "x,y,z"
        faceColors: null,      // Optional outer surface colors, e.g. { 'F:0,0,1': CELL.BLACK }
        selectedFaceKey: null, // One square of the folded net
        foldNet: null, foldProgress: 1,
        rayHighlight: null,    // { firstKey, occludedKeys:Set, ordered:[{key,order,status,val}] }
        diffKeys: null,        // Set of "x,y,z"
        hintHighlight: null,   // { type: 'layer-top'|'lower-layers'|'columns', cells:Set }
        unfoldFaceHighlight: null, // 'F'|'B'|'L'|'R'|'U'|'D'
        activePresetView: 'iso',
        voxelBadges: null,     // Map "x,y,z" -> short text
      };

      this.hoverHit = null;
      this.hitPolys = []; // front-to-back order for accurate picking

      // Interaction state
      this.width = 600;
      this.height = 460;
      this.dpr = 1;

      this._bindEvents();
      this.resize();
    }

    setModel(model) {
      this.model = model;
      this.render();
    }

    setOptions(partial) {
      Object.assign(this.options, partial);
      this.render();
    }

    getZoom() {
      return this._zoom;
    }

    setZoom(factor) {
      if (!Number.isFinite(factor)) return this._zoom;
      const next = Math.max(0.5, Math.min(2, factor));
      if (next !== this._zoom) {
        this._zoom = next;
        this.hoverHit = null;
        this.render();
        this.callbacks.onZoomChange?.(next);
      }
      return this._zoom;
    }

    captureView() {
      const { activePresetView, perspective, showDirectionMarkers, showEmptySlots } = this.options;
      const snapping = this._animationFrame !== null;
      return {
        orientation:(snapping ? this.targetOrientation : this.orientation).slice(),
        zoom:this._zoom, activePresetView, perspective, showDirectionMarkers, showEmptySlots,
      };
    }

    restoreView({ orientation, yaw, pitch, zoom, activePresetView, perspective, showDirectionMarkers, showEmptySlots }) {
      if (this._animationFrame !== null) cancelAnimationFrame(this._animationFrame);
      this._animationFrame = null;
      this.hoverHit = null;
      this.orientation = orientation ? orientation.slice() : presetOrientation({yaw,pitch});
      this.targetOrientation = this.orientation;
      this.setZoom(zoom);
      this.setOptions({ activePresetView, perspective, showDirectionMarkers, showEmptySlots });
    }

    snapTo(presetId) {
      const p = CAMERA_PRESETS[presetId] || CAMERA_PRESETS.iso;
      this.options.activePresetView = presetId;
      this.targetOrientation = presetOrientation(p);
      this._startAnim();
    }

    snapToCorner(xSign, ySign, zSign) {
      // Equal view weights for all three faces of the chosen corner.
      this.options.activePresetView = null;
      this.targetOrientation = cornerOrientation(xSign,ySign,zSign);
      this._startAnim();
    }

    setFoldProgress(net,t,corner) {
      if (this._animationFrame !== null) cancelAnimationFrame(this._animationFrame);
      this._animationFrame = null;
      this.hoverHit = null;
      const previous = this.options.foldProgress;
      if (corner || !this.foldView || this.foldView.current !== this.orientation) {
        // After a manual orbit keep that viewing angle as the new end of the
        // camera move. Scrubbing back to zero still shows the exact flat net.
        this.foldView = {
          end:corner ? cornerOrientation(...corner) : this.orientation,
          until:corner ? 1 : previous
        };
      }
      const {end,until} = this.foldView;
      this.orientation = t >= until && t > 0 ? end :
        interpolate(sheetOrientation(net),end,t/Math.max(until,.0001));
      this.foldView.current = this.targetOrientation = this.orientation;
      this.setOptions({foldNet:net, foldProgress:t, activePresetView:null});
    }

    _notifyCameraChange() {
      if (!this.callbacks.onCameraChange) return;
      const { camPos:[x,y,z] } = this._getBasis();
      this.callbacks.onCameraChange(Math.atan2(x,-y),Math.atan2(z,Math.hypot(x,y)));
    }

    _startAnim() {
      if (this._animationFrame !== null) return;
      const tick = () => {
        const from = this.orientation, to = this.targetOrientation;
        // q and -q represent the same pose. Interpolate along the shorter arc.
        const dot = from.reduce((sum,v,i) => sum + v * to[i],0);
        if (Math.abs(dot) > 1 - 2e-6) {
          this.orientation = to;
          this._animationFrame = null;
          this.render();
          this._notifyCameraChange();
          return;
        }
        const weight = dot < 0 ? -0.24 : 0.24;
        this.orientation = unit(from.map((v,i) => 0.76*v + weight*to[i]));
        this.render();
        this._animationFrame = requestAnimationFrame(tick);
      };
      this._animationFrame = requestAnimationFrame(tick);
    }

    resize() {
      const rect = this.canvas.parentElement?.getBoundingClientRect();
      if (!rect) return;
      this.width = Math.max(240, Math.floor(rect.width));
      this.height = Math.max(240, Math.floor(rect.height));
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.canvas.width = Math.floor(this.width * this.dpr);
      this.canvas.height = Math.floor(this.height * this.dpr);
      this.canvas.style.width = `${this.width}px`;
      this.canvas.style.height = `${this.height}px`;
      this.render();
    }

    _getBasis() {
      // Rotate all three axes together, including at the poles and upside down.
      const [x,y,z,w] = this.orientation;
      return {
        right:  [1-2*(y*y+z*z), 2*(x*y+w*z), 2*(x*z-w*y)],
        up:     [2*(x*z+w*y), 2*(y*z-w*x), 1-2*(x*x+y*y)],
        camPos: [2*(w*z-x*y), 2*(x*x+z*z)-1, -2*(y*z+w*x)]
      };
    }

    _bindEvents() {
      const c = this.canvas;
      const pointers = new Map();
      let rotated = false;
      let pinching = false;
      let lastDistance = 0;
      const distance = () => {
        const [a, b] = pointers.values();
        return Math.max(10, Math.hypot(a.x - b.x, a.y - b.y));
      };
      // Hit polygons are in CSS canvas units. Account for scaled parents,
      // keeping native device pixels out of the input calculations.
      const pickEvent = (e) => {
        const rect = c.getBoundingClientRect();
        const mx = (e.clientX - rect.left) * this.width / (rect.width || this.width);
        const my = (e.clientY - rect.top) * this.height / (rect.height || this.height);
        return this._pick(mx, my);
      };

      c.addEventListener('wheel', (e) => {
        // In the stacked layout users scroll through the page across the canvas.
        // Leave browser zoom shortcuts and horizontal gestures alone as well.
        if (window.innerWidth <= 960 || pointers.size || e.ctrlKey || e.metaKey ||
            e.altKey || e.shiftKey || !e.deltaY || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
        e.preventDefault();
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.height : 1;
        const pixels = Math.max(-180, Math.min(180, e.deltaY * unit));
        this.setZoom(this._zoom * Math.exp(-pixels * 0.0018));
      }, { passive: false });

      c.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || pointers.size >= 2) return;
        if (this._animationFrame !== null) {
          cancelAnimationFrame(this._animationFrame);
          this._animationFrame = null;
        }
        c.setPointerCapture(e.pointerId);
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pointers.size === 2) {
          pinching = true;
          lastDistance = distance();
        }
        c.style.cursor = 'grabbing';
      });

      c.addEventListener('pointermove', (e) => {
        if (pointers.size) {
          const point = pointers.get(e.pointerId);
          if (!point) return;
          const dx = e.clientX - point.x;
          const dy = e.clientY - point.y;
          // Keep a tap within 4 px stationary, especially in orthographic views.
          if (!pinching && !rotated && Math.hypot(dx, dy) <= 4) return;
          point.x = e.clientX;
          point.y = e.clientY;
          if (pinching) {
            if (pointers.size === 2) {
              const current = distance();
              this.setZoom(this._zoom * current / lastDistance);
              lastDistance = current;
            }
            return;
          }
          rotated = true;
          this.hoverHit = null;
          if (!dx && !dy) return;
          // Compose in screen space so the near face follows the drag at any orientation.
          this.orientation = compose(this.orientation,dragOrientation(dx,dy));
          this.options.activePresetView = null;
          this.render();
          this._notifyCameraChange();
          return;
        }

        const hit = pickEvent(e);
        const prevKey = this.hoverHit ? `${this.hoverHit.x},${this.hoverHit.y},${this.hoverHit.z},${this.hoverHit.faceId}` : null;
        const nextKey = hit ? `${hit.x},${hit.y},${hit.z},${hit.faceId}` : null;
        if (prevKey !== nextKey) {
          this.hoverHit = hit;
          c.style.cursor = hit ? 'pointer' : 'grab';
          this.render();
          if (this.callbacks.onHover) this.callbacks.onHover(hit);
        }
      });

      const endDrag = (e) => {
        const point = pointers.get(e.pointerId);
        if (!point) return;
        pointers.delete(e.pointerId);
        if (pointers.size) return;
        // A pinch stays a pinch until both fingers have lifted. Cancellation
        // or loss of capture must never paint or delete a block.
        const isTap = e.type === 'pointerup' && !rotated && !pinching &&
          Math.hypot(e.clientX - point.x, e.clientY - point.y) <= 4;
        rotated = pinching = false;
        c.style.cursor = this.hoverHit ? 'pointer' : 'grab';
        if (isTap) {
          const hit = pickEvent(e);
          if (hit && this.callbacks.onClick) {
            this.callbacks.onClick(hit, e);
          } else if (!hit && this.callbacks.onClickEmpty) {
            this.callbacks.onClickEmpty();
          }
        }
      };

      c.addEventListener('pointerup', endDrag);
      c.addEventListener('pointercancel', endDrag);
      c.addEventListener('lostpointercapture', endDrag);
      c.addEventListener('pointerleave', () => {
        if (!pointers.size && this.hoverHit) {
          this.hoverHit = null;
          this.render();
          if (this.callbacks.onHover) this.callbacks.onHover(null);
        }
      });
    }

    _pick(mx, my) {
      for (let i = 0; i < this.hitPolys.length; i++) {
        const hp = this.hitPolys[i];
        if (pointInPoly(mx, my, hp.poly)) return hp;
      }
      return null;
    }

    render() {
      const ctx = this.ctx;
      if (!ctx || !this.model) return;
      const m = this.model;
      const { w, d, h } = m;
      const W = this.width;
      const H = this.height;

      ctx.save();
      ctx.scale(this.dpr, this.dpr);

      // Clean subtle paper-radial background
      const bg = ctx.createRadialGradient(W * 0.5, H * 0.44, 20, W * 0.5, H * 0.5, Math.max(W, H) * 0.72);
      bg.addColorStop(0, '#ffffff');
      bg.addColorStop(1, '#f1f4f8');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);

      if (this.options.foldNet) {
        this.hitPolys = global.SpatialFoldView.draw(this, FACE_PALETTE);
        ctx.restore();
        return;
      }

      const { camPos, right, up } = this._getBasis();
      const maxDim = Math.max(w, d, h, 2);
      const scale = Math.min(W, H) * 0.45 / maxDim * this._zoom;
      const cx0 = W * 0.5;
      const cy0 = H * 0.51;
      const ox = w * 0.5, oy = d * 0.5, oz = h * 0.5;
      const persp = this.options.perspective ? 0.085 : 0;

      const project = (px, py, pz) => {
        const rx = px - ox;
        const ry = py - oy;
        const rz = pz - oz;
        const sx = rx * right[0] + ry * right[1] + rz * right[2];
        const sy = rx * up[0] + ry * up[1] + rz * up[2];
        const depth = rx * camPos[0] + ry * camPos[1] + rz * camPos[2];
        const factor = persp > 0 ? 1 / Math.max(0.45, 1 - depth * persp) : 1;
        return [cx0 + sx * scale * factor, cy0 - sy * scale * factor, depth];
      };

      // Draw subtle ground grid plate at z = 0
      if (this.options.showGridFloor) {
        ctx.save();
        // Base shadow plate
        const p00 = project(0, 0, 0);
        const p10 = project(w, 0, 0);
        const p11 = project(w, d, 0);
        const p01 = project(0, d, 0);
        ctx.beginPath();
        ctx.moveTo(p00[0], p00[1]);
        ctx.lineTo(p10[0], p10[1]);
        ctx.lineTo(p11[0], p11[1]);
        ctx.lineTo(p01[0], p01[1]);
        ctx.closePath();
        ctx.fillStyle = 'rgba(226, 232, 240, 0.34)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(100, 116, 139, 0.38)';
        ctx.lineWidth = 1.25;
        ctx.stroke();

        // Grid lines
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.38)';
        ctx.lineWidth = 1;
        for (let x = 1; x < w; x++) {
          const a = project(x, 0, 0), b = project(x, d, 0);
          ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
        }
        for (let y = 1; y < d; y++) {
          const a = project(0, y, 0), b = project(w, y, 0);
          ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
        }
        ctx.restore();

        // Bounding box subtle edges for empty volume reference
        ctx.save();
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1;
        const edges = [
          [[0,0,h],[w,0,h]],[[w,0,h],[w,d,h]],[[w,d,h],[0,d,h]],[[0,d,h],[0,0,h]],
          [[0,0,0],[0,0,h]],[[w,0,0],[w,0,h]],[[w,d,0],[w,d,h]],[[0,d,0],[0,d,h]],
        ];
        for (const [e0, e1] of edges) {
          const a = project(e0[0], e0[1], e0[2]);
          const b = project(e1[0], e1[1], e1[2]);
          ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
        }
        ctx.restore();
      }

      // Draw world-fixed "前" highlighted edge strip on floor
      if (this.options.showDirectionMarkers) {
        const f0 = project(0, 0, 0);
        const f1 = project(w, 0, 0);
        ctx.save();
        ctx.strokeStyle = '#2563eb';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(f0[0], f0[1]);
        ctx.lineTo(f1[0], f1[1]);
        ctx.stroke();
        ctx.restore();
      }

      // Collect visible voxels + optional empty ghost slots
      const items = [];
      const rayH = this.options.rayHighlight;
      const hintH = this.options.hintHighlight;
      const sliceLayer = this.options.sliceLayer;
      const { faceColors, selectedFaceKey } = this.options;

      for (let z = 0; z < h; z++) {
        if (this.options.highlightOnlyLayer && sliceLayer >= 0 && z > sliceLayer) continue;
        for (let y = 0; y < d; y++) {
          for (let x = 0; x < w; x++) {
            const val = m.get(x, y, z);
            const key = `${x},${y},${z}`;
            const isHintSlot = hintH && hintH.cells && hintH.cells.has(key);
            const isRayEmpty = rayH && rayH.emptyKeys && rayH.emptyKeys.has(key);
            const showSlot = (val === CELL.EMPTY) && (
              (this.options.showEmptySlots && (sliceLayer < 0 || z === sliceLayer)) ||
              isHintSlot ||
              (this.options.diffKeys && this.options.diffKeys.has(key))
            );
            if (val === CELL.EMPTY && !showSlot && !isRayEmpty) continue;
            const cDepth = (x + 0.5 - ox) * camPos[0] + (y + 0.5 - oy) * camPos[1] + (z + 0.5 - oz) * camPos[2];
            items.push({ x, y, z, val, key, cDepth, isGhost: val === CELL.EMPTY, isHintSlot, isRayEmpty });
          }
        }
      }

      // Draw fixed world-space directional markers around the baseplate
      const drawMarkers = (onlyBack) => {
        if (!this.options.showDirectionMarkers) return;
        const pad = 0.72;
        const markers = [
          { text: '前', pos: [w * 0.5, -pad, 0], accent: true },
          { text: '后', pos: [w * 0.5, d + pad, 0], accent: false },
          { text: '左', pos: [-pad, d * 0.5, 0], accent: false },
          { text: '右', pos: [w + pad, d * 0.5, 0], accent: false },
        ];
        ctx.save();
        ctx.font = '700 11.5px "Microsoft YaHei UI", "PingFang SC", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (const mk of markers) {
          const p = project(mk.pos[0], mk.pos[1], mk.pos[2]);
          const isBack = p[2] < 0;
          if (isBack !== onlyBack) continue;
          const bw = 23, bh = 21;
          ctx.globalAlpha = onlyBack ? 0.82 : 1.0;
          ctx.fillStyle = mk.accent ? '#2563eb' : 'rgba(255,255,255,0.95)';
          ctx.strokeStyle = mk.accent ? '#1d4ed8' : '#cbd5e1';
          ctx.lineWidth = 1.2;
          roundRect(ctx, p[0] - bw / 2, p[1] - bh / 2, bw, bh, 6);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = mk.accent ? '#ffffff' : '#334155';
          ctx.fillText(mk.text, p[0], p[1] + 0.5);
        }
        ctx.restore();
      };

      // Draw far-side directional markers behind the cubes so they never float over faces
      drawMarkers(true);

      // Sort strictly back-to-front (smaller dot with camPos = farther away)
      items.sort((a, b) => a.cDepth - b.cDepth);

      const newHits = [];
      const visibleFaces = CUBE_FACES.filter(f =>
        f.normal[0] * camPos[0] + f.normal[1] * camPos[1] + f.normal[2] * camPos[2] > -1e-4
      );

      for (let idx = 0; idx < items.length; idx++) {
        const it = items[idx];
        const { x, y, z, val, key, isGhost, isHintSlot, isRayEmpty } = it;

        // Compute opacity & highlight flags
        let alpha = 1.0;
        let outlineColor = null;
        let outlineWidth = 1.1;

        const isSelected = !selectedFaceKey && this.options.selectedVoxel === key;
        const isHovered = this.hoverHit && this.hoverHit.key === key;
        const isDiff = this.options.diffKeys && this.options.diffKeys.has(key);

        if (rayH) {
          if (rayH.firstKey === key) {
            alpha = 1.0;
            outlineColor = '#2563eb';
            outlineWidth = 2.8;
          } else if (rayH.occludedKeys && rayH.occludedKeys.has(key)) {
            alpha = 0.72;
            outlineColor = '#d97706';
            outlineWidth = 2.2;
          } else if (isRayEmpty) {
            alpha = 0.35;
            outlineColor = '#2563eb';
            outlineWidth = 1.2;
          } else {
            alpha = 0.14;
          }
        } else if (hintH) {
          if (hintH.type === 'layer-top') {
            if (isHintSlot) { alpha = 1.0; outlineColor = '#2563eb'; outlineWidth = 2.4; }
            else if (z === h - 1) alpha = 0.15;
            else alpha = 0.28;
          } else if (hintH.type === 'lower-layers') {
            if (z < h - 1) {
              alpha = val === CELL.EMPTY ? 0.85 : 0.92;
              if (val === CELL.EMPTY) { outlineColor = '#e11d48'; outlineWidth = 1.8; }
            } else {
              alpha = 0.25;
            }
          } else if (hintH.type === 'columns') {
            if (isHintSlot) { alpha = 1.0; outlineColor = '#059669'; outlineWidth = 2.2; }
            else alpha = 0.35;
          }
        } else if (sliceLayer >= 0 && z !== sliceLayer && !this.options.highlightOnlyLayer) {
          alpha = z < sliceLayer ? 0.36 : 0.08;
        }

        if (isDiff && !rayH) {
          outlineColor = '#e11d48';
          outlineWidth = 2.5;
        }
        if (isSelected) {
          outlineColor = '#2563eb';
          outlineWidth = 2.9;
        } else if (isHovered && !faceColors && !selectedFaceKey) {
          outlineColor = outlineColor || '#3b82f6';
          outlineWidth = Math.max(outlineWidth, 2.0);
        }

        // Draw faces of this voxel
        if (isGhost) {
          ctx.save();
          ctx.globalAlpha = isHintSlot ? 0.9 : (isDiff ? 0.8 : (isRayEmpty ? 0.45 : 0.38));
          const gap = 0.06;
          const p000 = project(x + gap, y + gap, z + gap);
          const topPoly = [
            project(x + gap, y + gap, z + 1 - gap),
            project(x + 1 - gap, y + gap, z + 1 - gap),
            project(x + 1 - gap, y + 1 - gap, z + 1 - gap),
            project(x + gap, y + 1 - gap, z + 1 - gap),
          ];
          void p000;
          if (isHintSlot || isDiff) {
            ctx.fillStyle = isDiff ? 'rgba(225, 29, 72, 0.16)' : 'rgba(37, 99, 235, 0.18)';
            ctx.strokeStyle = isDiff ? '#e11d48' : '#2563eb';
            ctx.lineWidth = isDiff ? 2 : 1.6;
            ctx.setLineDash([4, 3]);
            for (const f of visibleFaces) {
              const poly = f.verts.map(v => project(x + gap + v[0] * (1 - 2 * gap), y + gap + v[1] * (1 - 2 * gap), z + gap + v[2] * (1 - 2 * gap)));
              ctx.beginPath();
              ctx.moveTo(poly[0][0], poly[0][1]);
              for (let i = 1; i < 4; i++) ctx.lineTo(poly[i][0], poly[i][1]);
              ctx.closePath();
              ctx.fill();
              ctx.stroke();
            }
          } else {
            ctx.strokeStyle = isRayEmpty ? '#2563eb' : 'rgba(100, 116, 139, 0.5)';
            ctx.lineWidth = 1;
            ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(topPoly[0][0], topPoly[0][1]);
            for (let i = 1; i < 4; i++) ctx.lineTo(topPoly[i][0], topPoly[i][1]);
            ctx.closePath();
            ctx.stroke();
          }
          ctx.restore();
          continue;
        }

        ctx.save();
        ctx.globalAlpha = alpha;

        for (let fi = 0; fi < visibleFaces.length; fi++) {
          const f = visibleFaces[fi];
          // A corner can carry three independent colors. Never paint an internal face.
          const [nx, ny, nz] = f.normal;
          const outer = !m.inBounds(x + nx, y + ny, z + nz);
          if (faceColors) {
            if (!outer && m.get(x + nx, y + ny, z + nz) !== CELL.EMPTY) continue;
            // With perspective the eye is at camPos / persp relative to the model
            // center. Cull back-facing side strips that would cover a painted edge.
            const facing = nx * camPos[0] + ny * camPos[1] + nz * camPos[2];
            const offset = nx * (x + .5 - ox) + ny * (y + .5 - oy) + nz * (z + .5 - oz) + .5;
            if (facing <= persp * offset + 1e-8) continue;
          }
          const face = VIEW_DEFS[f.id].face;
          const faceKey = outer ? `${face}:${key}` : null;
          const faceVal = (outer && faceColors) ? (faceColors[faceKey] ?? val) : val;
          const palette = FACE_PALETTE[faceVal] || FACE_PALETTE[CELL.WHITE];
          const selected = outer && selectedFaceKey === faceKey;
          const hovered = isHovered && this.hoverHit.faceId === f.id;
          const poly = f.verts.map(v => project(x + v[0], y + v[1], z + v[2]));

          ctx.beginPath();
          ctx.moveTo(poly[0][0], poly[0][1]);
          ctx.lineTo(poly[1][0], poly[1][1]);
          ctx.lineTo(poly[2][0], poly[2][1]);
          ctx.lineTo(poly[3][0], poly[3][1]);
          ctx.closePath();

          // Face shade
          let fill = palette.side;
          if (f.id === 'top') fill = palette.top;
          else if (f.id === 'bottom' || f.id === 'back' || f.id === 'left') fill = palette.shade;
          ctx.fillStyle = fill;
          ctx.fill();

          // Subtle unfold face tint if hovering/selecting face in unfold mode
          if (outer && face === this.options.unfoldFaceHighlight) {
            ctx.fillStyle = 'rgba(37, 99, 235, 0.22)';
            ctx.fill();
          }

          // Edge stroke
          ctx.strokeStyle = selected ? '#2563eb' : outlineColor || palette.stroke;
          ctx.lineWidth = selected ? 3 : outlineColor ? outlineWidth : 1.0;
          ctx.lineJoin = 'round';
          ctx.stroke();

          // Subtle hover face highlight
          if (hovered && !rayH && !selected) {
            ctx.fillStyle = 'rgba(37, 99, 235, 0.14)';
            ctx.fill();
          }

          // Record hit polygon (skip faded background voxels during ray mode unless clicked)
          if (alpha > 0.2) {
            newHits.push({ x, y, z, key, faceId: f.id, faceKey, normal: f.normal, val: faceVal, poly });
          }
        }

        // Draw badge (voxel index or ray order number)
        let badgeText = null;
        let badgeColor = '#1e293b';
        let badgeBg = 'rgba(255,255,255,0.92)';
        if (rayH && rayH.orderMap && rayH.orderMap.has(key)) {
          const info = rayH.orderMap.get(key);
          badgeText = String(info.order + 1);
          badgeBg = info.status === 'visible' ? '#2563eb' : '#d97706';
          badgeColor = '#ffffff';
        } else if (this.options.voxelBadges && this.options.voxelBadges.has(key)) {
          badgeText = this.options.voxelBadges.get(key);
          badgeBg = 'rgba(15, 23, 42, 0.85)';
          badgeColor = '#ffffff';
        }
        if (badgeText) {
          const center = project(x + 0.5, y + 0.5, z + 0.5);
          ctx.globalAlpha = 1.0;
          ctx.fillStyle = badgeBg;
          ctx.beginPath();
          ctx.arc(center[0], center[1], 10, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.4;
          ctx.stroke();
          ctx.fillStyle = badgeColor;
          ctx.font = '700 11px ui-sans-serif, system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(badgeText, center[0], center[1] + 0.5);
        }

        ctx.restore();
      }

      // Draw ray arrow line if rayHighlight is active
      if (rayH && rayH.ordered && rayH.ordered.length >= 2) {
        const pts = rayH.ordered.map(it => project(it.x + 0.5, it.y + 0.5, it.z + 0.5));
        ctx.save();
        ctx.strokeStyle = 'rgba(37, 99, 235, 0.72)';
        ctx.lineWidth = 2.4;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.stroke();
        ctx.restore();
      }

      // Draw near-side directional markers in front of the cubes
      drawMarkers(false);

      // Store hits in front-to-back order for accurate picking
      this.hitPolys = newHits.reverse();
      ctx.restore();
    }
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  global.SpatialRenderer3D = {
    CAMERA_PRESETS,
    Viewport3D,
  };
})(typeof window !== 'undefined' ? window : globalThis);
