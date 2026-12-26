/*
 * 行测立体图形理解助手 — 精确六面展开引擎
 *
 * 使用 3D 正交基 (n, u2, v2) 沿着真实公共棱逐面展开：
 *   - n  : 该面朝向长方体外侧的单位法向量
 *   - u2 : 展开图上向右 (+col) 对应的 3D 方向向量
 *   - v2 : 展开图上向下 (+row) 对应的 3D 方向向量
 * 恒满足 u2 × v2 = -n，保证图案绝不镜像反转！
 *
 * 覆盖：
 *   - 正方体（含 2×2×2）：全部 11 种经典展开外形
 *   - 长方体（含 2×2×3 / 2×3×2 / 3×2×2 等）：常规十字、上下错位、两排阶梯、T型错位、Z型展开、3-2-1阶梯
 *   - 支持更换基准面 (F/B/L/R/U/D)、整图 90° 旋转、公共棱配对编号、角块/棱块联动映射
 */
(function (global) {
  'use strict';

  const { VoxelModel, voxelName } = global.SpatialCore;

  // 为换向保留长宽高相同的轴，尤其是两条边等长的 2×2×3 长方体。
  // 三轴循环置换本身就是旋转；只交换两轴会得到镜像，还要反向其中一轴。
  function orientationTransform(model, w, d, h) {
    const from = [model.w, model.d, model.h];
    const to = [w, d, h];
    const axes = to.map((length, i) => length === from[i] ? i : -1);
    for (let i = 0; i < 3; i++) {
      if (axes[i] !== -1) continue;
      const axis = from.findIndex((length, j) => length === to[i] && !axes.includes(j));
      if (axis === -1) return null;
      axes[i] = axis;
    }
    // 对调时选择缩短的轴反向，使换回原尺寸的变换恰好是逆变换。
    const changed = axes.filter((axis, i) => axis !== i);
    const flip = changed.length === 2 ? to.findIndex((length, i) => length < from[i]) : -1;
    return point => axes.map((axis, i) =>
      i === flip ? to[i] - 1 - point[axis] : point[axis]
    );
  }

  function reorientPoint(model, w, d, h, point) {
    const transform = orientationTransform(model, w, d, h);
    return transform && model.inBounds(...point) ? transform(point) : null;
  }

  function reorientModel(model, w, d, h) {
    const transform = orientationTransform(model, w, d, h);
    if (!transform) return null;
    const result = new VoxelModel(w, d, h);
    for (let z = 0; z < model.h; z++) {
      for (let y = 0; y < model.d; y++) {
        for (let x = 0; x < model.w; x++) {
          result.set(...transform([x, y, z]), model.get(x, y, z));
        }
      }
    }
    return result;
  }

  // 基准面的标准正交基（与主/后/左/右/俯/仰观察方向一致）
  const FACE_BASES = {
    F: { name: '前 F', n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, -1] },
    B: { name: '后 B', n: [0, 1, 0], u: [-1, 0, 0], v: [0, 0, -1] },
    L: { name: '左 L', n: [-1, 0, 0], u: [0, -1, 0], v: [0, 0, -1] },
    R: { name: '右 R', n: [1, 0, 0], u: [0, 1, 0], v: [0, 0, -1] },
    U: { name: '上 U', n: [0, 0, 1], u: [1, 0, 0], v: [0, -1, 0] },
    D: { name: '下 D', n: [0, 0, -1], u: [1, 0, 0], v: [0, 1, 0] },
  };

  const FACE_ORDER = ['F', 'B', 'L', 'R', 'U', 'D'];

  const DIR_DELTAS = {
    R: [1, 0],
    L: [-1, 0],
    D: [0, 1],
    U: [0, -1],
  };

  function neg(v) { return [-v[0], -v[1], -v[2]]; }
  function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function scale(v, s) { return [v[0] * s, v[1] * s, v[2] * s]; }

  function normalToFace(n) {
    if (n[1] === -1) return 'F';
    if (n[1] === 1) return 'B';
    if (n[0] === -1) return 'L';
    if (n[0] === 1) return 'R';
    if (n[2] === 1) return 'U';
    return 'D';
  }

  function dimAlong(vec, w, d, h) {
    return Math.abs(vec[0]) * w + Math.abs(vec[1]) * d + Math.abs(vec[2]) * h;
  }

  function faceOriginCorner(n, w, d, h) {
    // 盒体角点坐标范围 [0..w] x [0..d] x [0..h]
    // 给定某个面上的单位方向，从面中心推导出任意正交基的起点角点
    const p = [0, 0, 0];
    if (n[0] === 1) p[0] = w;
    if (n[1] === 1) p[1] = d;
    if (n[2] === 1) p[2] = h;
    return p;
  }

  // 计算以 (0,0) 为左上角、方向为 (u,v) 的面，在角点空间中的左上角坐标 P0
  function topLeftCorner3D(n, u, v, w, d, h) {
    // 对于每个非零轴，如果 u 或 v 的该分量为 -1，说明起点在该轴的最大端
    const p = faceOriginCorner(n, w, d, h);
    const dims = [w, d, h];
    for (let i = 0; i < 3; i++) {
      if (n[i] !== 0) continue;
      if (u[i] === -1 || v[i] === -1) p[i] = dims[i];
      else p[i] = 0;
    }
    return p;
  }

  // 由 6 个面的二维树状拓扑定义（使用相对根目录的格坐标 {x, y}，自动推导出连接边和 3D 朝向！）
  // 全部 11 种经典正方体展开图（1-4-1 六种，2-3-1 三种，2-2-2 一种，3-3 一种）
  const CUBE_NET_PRESETS = [
    {
      id: 'cube-cross',
      name: '1-4-1 十字型',
      category: '1-4-1',
      cells: [[1,0],[0,1],[1,1],[2,1],[3,1],[1,2]],
      root: [1,1],
    },
    {
      id: 'cube-offset-1',
      name: '1-4-1 错位一',
      category: '1-4-1',
      cells: [[0,0],[0,1],[1,1],[2,1],[3,1],[0,2]],
      root: [1,1],
    },
    {
      id: 'cube-offset-2',
      name: '1-4-1 错位二',
      category: '1-4-1',
      cells: [[0,0],[0,1],[1,1],[2,1],[3,1],[1,2]],
      root: [1,1],
    },
    {
      id: 'cube-offset-3',
      name: '1-4-1 错位三',
      category: '1-4-1',
      cells: [[0,0],[0,1],[1,1],[2,1],[3,1],[2,2]],
      root: [1,1],
    },
    {
      id: 'cube-offset-4',
      name: '1-4-1 错位四',
      category: '1-4-1',
      cells: [[0,0],[0,1],[1,1],[2,1],[3,1],[3,2]],
      root: [1,1],
    },
    {
      id: 'cube-offset-5',
      name: '1-4-1 对称错位',
      category: '1-4-1',
      cells: [[1,0],[0,1],[1,1],[2,1],[3,1],[2,2]],
      root: [1,1],
    },
    {
      id: 'cube-231-a',
      name: '2-3-1 型 A',
      category: '2-3-1',
      cells: [[0,0],[1,0],[1,1],[2,1],[3,1],[1,2]],
      root: [1,1],
    },
    {
      id: 'cube-231-b',
      name: '2-3-1 型 B',
      category: '2-3-1',
      cells: [[0,0],[1,0],[1,1],[2,1],[3,1],[2,2]],
      root: [1,1],
    },
    {
      id: 'cube-231-c',
      name: '2-3-1 型 C',
      category: '2-3-1',
      cells: [[0,0],[1,0],[1,1],[2,1],[3,1],[3,2]],
      root: [1,1],
    },
    {
      id: 'cube-222',
      name: '2-2-2 阶梯',
      category: '2-2-2',
      cells: [[0,0],[1,0],[1,1],[2,1],[2,2],[3,2]],
      root: [1,1],
    },
    {
      id: 'cube-33',
      name: '3-3 两排错位',
      category: '3-3',
      cells: [[0,0],[1,0],[2,0],[2,1],[3,1],[4,1]],
      root: [1,0],
    },
  ];

  // 长方体展开图（按真实边长拼接，覆盖产品计划全部三类排法 + 扩展）
  const CUBOID_NET_PRESETS = [
    {
      id: 'cuboid-cross',
      name: '常规十字',
      category: '1-4-1',
      desc: 'U 在 F 上，D 在 F 下，L-F-R-B 横排',
      cells: [[1,0],[0,1],[1,1],[2,1],[3,1],[1,2]],
      root: [1,1],
    },
    {
      id: 'cuboid-offset',
      name: '上下错位',
      category: '1-4-1',
      desc: 'U 在 F 上，D 错位接在 R 下（国考常见排法）',
      cells: [[1,0],[0,1],[1,1],[2,1],[3,1],[2,2]],
      root: [1,1],
    },
    {
      id: 'cuboid-stair',
      name: '两排阶梯',
      category: '3-3',
      desc: 'L-F-R 与 D-B-U 阶梯相连',
      cells: [[0,0],[1,0],[2,0],[2,1],[3,1],[4,1]],
      root: [1,0],
    },
    {
      id: 'cuboid-offset-left',
      name: '两端错位',
      category: '1-4-1',
      desc: 'U 接在 L 上，D 接在 B 下',
      cells: [[0,0],[0,1],[1,1],[2,1],[3,1],[3,2]],
      root: [1,1],
    },
    {
      id: 'cuboid-231',
      name: '2-3-1 错位',
      category: '2-3-1',
      desc: '上二中三下一，适合观察隔远同块',
      cells: [[0,0],[1,0],[1,1],[2,1],[3,1],[2,2]],
      root: [1,1],
    },
    {
      id: 'cuboid-222',
      name: '2-2-2 阶梯',
      category: '2-2-2',
      desc: '三排两两错位拼接',
      cells: [[0,0],[1,0],[1,1],[2,1],[2,2],[3,2]],
      root: [1,1],
    },
  ];

  function getPresetsForModel(w, d, h) {
    if (w === d && d === h) return CUBE_NET_PRESETS;
    return CUBOID_NET_PRESETS;
  }

  // 把基准面朝向旋转 rot90 次 (每次顺时针90°)
  function rotateBasis90(u, v, steps) {
    let cu = u.slice();
    let cv = v.slice();
    const s = ((steps % 4) + 4) % 4;
    for (let i = 0; i < s; i++) {
      // 顺时针旋转 90°：新向右 = 旧向上 (-v)，新向下 = 旧向右 (u)
      const nu = neg(cv);
      const nv = cu;
      cu = nu;
      cv = nv;
    }
    return { u: cu, v: cv };
  }

  // 给 12 条长方体棱分配稳定的 ID 与颜色，方便公共边配对高亮
  const EDGE_PALETTE = [
    '#e11d48', '#2563eb', '#059669', '#d97706',
    '#7c3aed', '#0891b2', '#db2777', '#65a30d',
    '#ea580c', '#4f46e5', '#0d9488', '#ca8a04',
  ];

  // 以棱的方向和另外两轴的高低端编号，换排法、基准面或旋转后仍指同一条棱。
  function cuboidEdgeInfo(a, b) {
    const axis = a.findIndex((value, i) => value !== b[i]);
    const side1 = a[(axis + 1) % 3] > 0 ? 1 : 0;
    const side2 = a[(axis + 2) % 3] > 0 ? 1 : 0;
    const fixed = a.slice();
    fixed[axis] = 't';
    return { edge3dId: `${axis}:${fixed.join(',')}`, badgeIdx: 4 * axis + 2 * side1 + side2 };
  }

  // 核心展开函数：给定模型尺寸、预设布局、基准面、整体旋转角度 (0/90/180/270)
  function buildNet(model, presetId, baseFaceId = 'F', globalRotSteps = 0, baseRotSteps = 0) {
    const { w, d, h } = model;
    const presets = getPresetsForModel(w, d, h);
    const preset = presets.find(p => p.id === presetId) || presets[0];

    const baseDef = FACE_BASES[baseFaceId] || FACE_BASES.F;
    const { u: rootU, v: rootV } = rotateBasis90(baseDef.u, baseDef.v, baseRotSteps);

    const cellKey = (cx, cy) => `${cx},${cy}`;
    const cellSet = new Set(preset.cells.map(([cx, cy]) => cellKey(cx, cy)));
    const [rx, ry] = preset.root;

    const placed = new Map();
    const rootFace = {
      gridPos: [rx, ry],
      faceId: baseFaceId,
      name: FACE_BASES[baseFaceId].name,
      n: baseDef.n.slice(),
      u: rootU,
      v: rootV,
      px: 0,
      py: 0,
      parentDir: null,
      parentFaceId: null,
    };
    rootFace.cols = dimAlong(rootFace.u, w, d, h);
    rootFace.rows = dimAlong(rootFace.v, w, d, h);
    placed.set(cellKey(rx, ry), rootFace);

    const creases = []; // 内部折线（相邻展开面之间的公共边）
    const queue = [rootFace];

    while (queue.length > 0) {
      const A = queue.shift();
      for (const [dir, [dx, dy]] of Object.entries(DIR_DELTAS)) {
        const nx = A.gridPos[0] + dx;
        const ny = A.gridPos[1] + dy;
        const nk = cellKey(nx, ny);
        if (!cellSet.has(nk) || placed.has(nk)) continue;

        let nB, uB, vB, px, py;
        if (dir === 'R') {
          nB = A.u.slice();
          uB = neg(A.n);
          vB = A.v.slice();
          px = A.px + A.cols;
          py = A.py;
        } else if (dir === 'L') {
          nB = neg(A.u);
          uB = A.n.slice();
          vB = A.v.slice();
          const colsB = dimAlong(uB, w, d, h);
          px = A.px - colsB;
          py = A.py;
        } else if (dir === 'D') {
          nB = A.v.slice();
          uB = A.u.slice();
          vB = neg(A.n);
          px = A.px;
          py = A.py + A.rows;
        } else {
          // dir === 'U'
          nB = neg(A.v);
          uB = A.u.slice();
          vB = A.n.slice();
          const rowsB = dimAlong(vB, w, d, h);
          px = A.px;
          py = A.py - rowsB;
        }

        const faceId = normalToFace(nB);
        const cols = dimAlong(uB, w, d, h);
        const rows = dimAlong(vB, w, d, h);
        const B = {
          gridPos: [nx, ny],
          faceId,
          name: FACE_BASES[faceId].name,
          n: nB,
          u: uB,
          v: vB,
          px,
          py,
          cols,
          rows,
          parentDir: dir,
          parentFaceId: A.faceId,
        };
        placed.set(nk, B);
        queue.push(B);

        // Record crease line segment in raw coordinates
        if (dir === 'R') {
          creases.push({ x1: B.px, y1: B.py, x2: B.px, y2: B.py + B.rows, faces: [A.faceId, B.faceId] });
        } else if (dir === 'L') {
          creases.push({ x1: A.px, y1: A.py, x2: A.px, y2: A.py + A.rows, faces: [A.faceId, B.faceId] });
        } else if (dir === 'D') {
          creases.push({ x1: B.px, y1: B.py, x2: B.px + B.cols, y2: B.py, faces: [A.faceId, B.faceId] });
        } else {
          creases.push({ x1: A.px, y1: A.py, x2: A.px + A.cols, y2: A.py, faces: [A.faceId, B.faceId] });
        }
      }
    }

    const facesRaw = Array.from(placed.values());

    // Normalize bounding box to (0,0)
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const f of facesRaw) {
      minX = Math.min(minX, f.px);
      minY = Math.min(minY, f.py);
      maxX = Math.max(maxX, f.px + f.cols);
      maxY = Math.max(maxY, f.py + f.rows);
    }
    const rawW = maxX - minX;
    const rawH = maxY - minY;

    // Apply whole-sheet 90° rotation around bounding box
    const rot = ((globalRotSteps % 4) + 4) % 4;
    function rotPoint(x, y) {
      const lx = x - minX;
      const ly = y - minY;
      if (rot === 0) return [lx, ly];
      if (rot === 1) return [rawH - ly, lx];
      if (rot === 2) return [rawW - lx, rawH - ly];
      return [ly, rawW - lx];
    }

    const sheetW = (rot % 2 === 0) ? rawW : rawH;
    const sheetH = (rot % 2 === 0) ? rawH : rawW;

    const faces = facesRaw.map(f => {
      const p00 = rotPoint(f.px, f.py);
      const p10 = rotPoint(f.px + f.cols, f.py);
      const p01 = rotPoint(f.px, f.py + f.rows);
      const p11 = rotPoint(f.px + f.cols, f.py + f.rows);
      const x = Math.min(p00[0], p10[0], p01[0], p11[0]);
      const y = Math.min(p00[1], p10[1], p01[1], p11[1]);
      const fw = Math.max(p00[0], p10[0], p01[0], p11[0]) - x;
      const fh = Math.max(p00[1], p10[1], p01[1], p11[1]) - y;

      // Rotate face's cell basis matching the sheet rotation
      const { u: ru, v: rv } = rotateBasis90(f.u, f.v, rot);
      const pStart = topLeftCorner3D(f.n, ru, rv, w, d, h);

      // Build every exposed cell (r, c) -> exact 3D voxel & corner coordinates
      const cells = [];
      for (let r = 0; r < fh; r++) {
        for (let c = 0; c < fw; c++) {
          const c3 = add(pStart, add(scale(ru, c), scale(rv, r)));
          // Voxel sits inside the box along -n
          const vx = c3[0] + (ru[0] < 0 ? -1 : 0) + (rv[0] < 0 ? -1 : 0) + (f.n[0] === 1 ? -1 : 0);
          const vy = c3[1] + (ru[1] < 0 ? -1 : 0) + (rv[1] < 0 ? -1 : 0) + (f.n[1] === 1 ? -1 : 0);
          const vz = c3[2] + (ru[2] < 0 ? -1 : 0) + (rv[2] < 0 ? -1 : 0) + (f.n[2] === 1 ? -1 : 0);
          const val = model.get(vx, vy, vz);
          cells.push({
            faceId: f.faceId,
            r, c,
            gx: x + c,
            gy: y + r,
            vx, vy, vz,
            voxelKey: `${vx},${vy},${vz}`,
            voxelName: voxelName(vx, vy, vz, w, d, h),
            val,
          });
        }
      }

      // Compute the 4 boundary macro-edges of this face in 3D & 2D
      const faceEdges = [
        // Top
        { side: 'top', x1: x, y1: y, x2: x + fw, y2: y, len: fw, c1: pStart, c2: add(pStart, scale(ru, fw)) },
        // Right
        { side: 'right', x1: x + fw, y1: y, x2: x + fw, y2: y + fh, len: fh, c1: add(pStart, scale(ru, fw)), c2: add(pStart, add(scale(ru, fw), scale(rv, fh))) },
        // Bottom
        { side: 'bottom', x1: x, y1: y + fh, x2: x + fw, y2: y + fh, len: fw, c1: add(pStart, scale(rv, fh)), c2: add(pStart, add(scale(ru, fw), scale(rv, fh))) },
        // Left
        { side: 'left', x1: x, y1: y, x2: x, y2: y + fh, len: fh, c1: pStart, c2: add(pStart, scale(rv, fh)) },
      ].map(e => ({
        ...e,
        faceId: f.faceId,
        ...cuboidEdgeInfo(e.c1, e.c2),
      }));

      return {
        faceId: f.faceId,
        name: f.name,
        n: f.n,
        u: ru,
        v: rv,
        x, y,
        cols: fw,
        rows: fh,
        cells,
        edges: faceEdges,
        pStart,
      };
    });

    const rotCreases = creases.map(cr => {
      const a = rotPoint(cr.x1, cr.y1);
      const b = rotPoint(cr.x2, cr.y2);
      return { x1: a[0], y1: a[1], x2: b[0], y2: b[1], faces: cr.faces };
    });

    // Build 2D occupancy map to check zero overlap!
    const occupied = new Map();
    let overlapCount = 0;
    const voxelToCells = new Map();
    const allCells = [];
    for (const f of faces) {
      for (const cell of f.cells) {
        const key = `${cell.gx},${cell.gy}`;
        if (occupied.has(key)) overlapCount++;
        occupied.set(key, cell);
        allCells.push(cell);
        if (!voxelToCells.has(cell.voxelKey)) voxelToCells.set(cell.voxelKey, []);
        voxelToCells.get(cell.voxelKey).push(cell);
      }
    }

    // Collect macro edges paired by canonical 3D cuboid edge ID
    const cuboidEdgeMap = new Map();
    for (const f of faces) {
      for (const e of f.edges) {
        if (!cuboidEdgeMap.has(e.edge3dId)) {
          const badgeIdx = e.badgeIdx;
          cuboidEdgeMap.set(e.edge3dId, {
            id: e.edge3dId,
            label: String.fromCharCode(65 + badgeIdx), // A..L
            color: EDGE_PALETTE[badgeIdx % EDGE_PALETTE.length],
            sides: [],
            isCrease: false,
          });
        }
        const entry = cuboidEdgeMap.get(e.edge3dId);
        // Determine if this edge overlaps in 2D with another face (crease)
        const midX = (e.x1 + e.x2) / 2;
        const midY = (e.y1 + e.y2) / 2;
        entry.sides.push({
          ...e,
          midX, midY,
          badge: entry.label,
          color: entry.color,
        });
      }
    }

    const seams = [];
    const internalCreases = [];
    for (const entry of cuboidEdgeMap.values()) {
      if (entry.sides.length === 2) {
        const [s1, s2] = entry.sides;
        const same2D = (
          Math.min(s1.x1, s1.x2) === Math.min(s2.x1, s2.x2) &&
          Math.max(s1.x1, s1.x2) === Math.max(s2.x1, s2.x2) &&
          Math.min(s1.y1, s1.y2) === Math.min(s2.y1, s2.y2) &&
          Math.max(s1.y1, s1.y2) === Math.max(s2.y1, s2.y2)
        );
        if (same2D) {
          entry.isCrease = true;
          internalCreases.push(entry);
        } else {
          seams.push(entry);
        }
      }
    }

    const expectedCells = 2 * (w * d + w * h + d * h);
    const missingOuter = model.missingOuterVoxels();

    return {
      preset,
      baseFaceId,
      rotSteps: rot,
      sheetW,
      sheetH,
      faces,
      allCells,
      voxelToCells,
      creases: rotCreases,
      internalCreases,
      seams,
      allMacroEdges: Array.from(cuboidEdgeMap.values()),
      totalCells: allCells.length,
      expectedCells,
      overlapCount,
      missingOuter,
      isComplete: missingOuter.length === 0,
      valid: overlapCount === 0 && faces.length === 6 && allCells.length === expectedCells,
    };
  }

  // 生成用于验收的自检报告（检查每条展开图零重叠、面数、格数、角块3联、长棱中块2联）
  function verifyNet(net, model) {
    const { w, d, h } = model;
    const expectedCells = 2 * (w * d + w * h + d * h);
    let allCornersTriple = true;
    let allEdgeMidsDouble = true;
    let allCellsMapped = true;
    for (let z = 0; z < h; z++) {
      for (let y = 0; y < d; y++) {
        for (let x = 0; x < w; x++) {
          const onFaces =
            (x === 0 ? 1 : 0) + (x === w - 1 ? 1 : 0) +
            (y === 0 ? 1 : 0) + (y === d - 1 ? 1 : 0) +
            (z === 0 ? 1 : 0) + (z === h - 1 ? 1 : 0);
          if (onFaces === 0) continue;
          const mapped = net.voxelToCells.get(`${x},${y},${z}`) || [];
          if (onFaces === 3 && mapped.length !== 3) allCornersTriple = false;
          if (onFaces === 2 && mapped.length !== 2) allEdgeMidsDouble = false;
          if (mapped.length !== onFaces || new Set(mapped.map(cell => cell.faceId)).size !== onFaces) {
            allCellsMapped = false;
          }
        }
      }
    }
    const geometryPassed =
      net.faces.length === 6 &&
      new Set(net.faces.map(face => face.faceId)).size === 6 &&
      net.totalCells === expectedCells &&
      net.overlapCount === 0 &&
      net.seams.length === 7 &&
      net.internalCreases.length === 5 &&
      allCellsMapped;
    return {
      presetId: net.preset.id,
      name: net.preset.name,
      faceCount: net.faces.length,
      cellCount: net.totalCells,
      expectedCells,
      overlapCount: net.overlapCount,
      seamPairs: net.seams.length,
      creasePairs: net.internalCreases.length,
      allCornersTriple,
      allEdgeMidsDouble,
      geometryPassed,
      passed: geometryPassed && net.isComplete,
    };
  }

  global.SpatialUnfold = {
    orientationTransform,
    reorientModel,
    reorientPoint,
    FACE_BASES,
    FACE_ORDER,
    CUBE_NET_PRESETS,
    CUBOID_NET_PRESETS,
    getPresetsForModel,
    buildNet,
    verifyNet,
  };
})(typeof window !== 'undefined' ? window : globalThis);
