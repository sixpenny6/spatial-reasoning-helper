/*
 * 行测立体图形理解助手 — 核心数据模型与正交投影
 *
 * 右手坐标系（固定世界方向）：
 *   +X = 右 (Right),  -X = 左 (Left)
 *   +Y = 后 (Back),   -Y = 前 (Front, 观察者站在 -Y 朝 +Y 看)
 *   +Z = 上 (Up),     -Z = 下 (Down)
 *
 * 索引顺序：index(x, y, z) = z * (W * D) + y * W + x
 * 状态编码：0 = 空(EMPTY), 1 = 黑(BLACK), 2 = 白(WHITE), 3 = 灰(GRAY)
 * 约束扩展：-1 = 未知(UNKNOWN)
 */
(function (global) {
  'use strict';

  const CELL = {
    UNKNOWN: -1,
    EMPTY: 0,
    BLACK: 1,
    WHITE: 2,
    GRAY: 3,
  };

  const CELL_META = {
    [CELL.UNKNOWN]: { key: 'unknown', label: '未知', short: '?', color: '#94a3b8' },
    [CELL.EMPTY]: { key: 'empty', label: '空位', short: '×', color: '#e2e8f0' },
    [CELL.BLACK]: { key: 'black', label: '黑块', short: '黑', color: '#2b303a' },
    [CELL.WHITE]: { key: 'white', label: '白块', short: '白', color: '#ffffff' },
    [CELL.GRAY]: { key: 'gray', label: '灰块', short: '灰', color: '#94a3b8' },
  };

  const VIEW_DEFS = {
    front: {
      id: 'front',
      name: '主视图',
      short: '主',
      face: 'F',
      axis: 'y',
      group: 'fb',
      labels: { top: '上', bottom: '下', left: '左', right: '右' },
      viewerDesc: '从前看（近→远）',
      size(w, d, h) { return { cols: w, rows: h }; },
      ray(w, d, h, r, c) {
        const x = c;
        const z = h - 1 - r;
        const list = [];
        for (let y = 0; y < d; y++) list.push([x, y, z]);
        return list;
      },
      coordLabel(w, d, h, r, c) {
        const x = c + 1;
        const z = h - r;
        return `列${x}·层${z}`;
      },
    },
    back: {
      id: 'back',
      name: '后视图',
      short: '后',
      face: 'B',
      axis: 'y',
      group: 'fb',
      labels: { top: '上', bottom: '下', left: '右', right: '左' },
      viewerDesc: '从后看（近→远）',
      size(w, d, h) { return { cols: w, rows: h }; },
      ray(w, d, h, r, c) {
        const x = w - 1 - c;
        const z = h - 1 - r;
        const list = [];
        for (let y = d - 1; y >= 0; y--) list.push([x, y, z]);
        return list;
      },
      coordLabel(w, d, h, r, c) {
        const x = w - c;
        const z = h - r;
        return `右起${c + 1}(列${x})·层${z}`;
      },
    },
    left: {
      id: 'left',
      name: '左视图',
      short: '左',
      face: 'L',
      axis: 'x',
      group: 'lr',
      labels: { top: '上', bottom: '下', left: '后', right: '前' },
      viewerDesc: '从左看（近→远）',
      size(w, d, h) { return { cols: d, rows: h }; },
      ray(w, d, h, r, c) {
        const y = d - 1 - c;
        const z = h - 1 - r;
        const list = [];
        for (let x = 0; x < w; x++) list.push([x, y, z]);
        return list;
      },
      coordLabel(w, d, h, r, c) {
        const y = d - 1 - c;
        const z = h - r;
        return `${rowName(y, d)}·层${z}`;
      },
    },
    right: {
      id: 'right',
      name: '右视图',
      short: '右',
      face: 'R',
      axis: 'x',
      group: 'lr',
      labels: { top: '上', bottom: '下', left: '前', right: '后' },
      viewerDesc: '从右看（近→远）',
      size(w, d, h) { return { cols: d, rows: h }; },
      ray(w, d, h, r, c) {
        const y = c;
        const z = h - 1 - r;
        const list = [];
        for (let x = w - 1; x >= 0; x--) list.push([x, y, z]);
        return list;
      },
      coordLabel(w, d, h, r, c) {
        const z = h - r;
        return `${rowName(c, d)}·层${z}`;
      },
    },
    top: {
      id: 'top',
      name: '俯视图',
      short: '俯',
      face: 'U',
      axis: 'z',
      group: 'ud',
      labels: { top: '后', bottom: '前', left: '左', right: '右' },
      viewerDesc: '从上看（上→下）',
      size(w, d, h) { return { cols: w, rows: d }; },
      ray(w, d, h, r, c) {
        const x = c;
        const y = d - 1 - r;
        const list = [];
        for (let z = h - 1; z >= 0; z--) list.push([x, y, z]);
        return list;
      },
      coordLabel(w, d, h, r, c) {
        const y = d - 1 - r;
        return `列${c + 1}·${rowName(y, d)}`;
      },
    },
    bottom: {
      id: 'bottom',
      name: '仰视图',
      short: '仰',
      face: 'D',
      axis: 'z',
      group: 'ud',
      labels: { top: '前', bottom: '后', left: '左', right: '右' },
      viewerDesc: '从下看（下→上）',
      size(w, d, h) { return { cols: w, rows: d }; },
      ray(w, d, h, r, c) {
        const x = c;
        const y = r;
        const list = [];
        for (let z = 0; z < h; z++) list.push([x, y, z]);
        return list;
      },
      coordLabel(w, d, h, r, c) {
        return `列${c + 1}·${rowName(r, d)}`;
      },
    },
  };

  const VIEW_ORDER = ['front', 'left', 'top', 'right', 'back', 'bottom'];

  function colLabel(x, w) {
    if (w === 1) return '中';
    if (w === 2) return x === 0 ? '左' : '右';
    if (w === 3) return ['左', '中', '右'][x];
    return `列${x + 1}`;
  }

  function depthLabel(y, d) {
    if (d === 1) return '中';
    if (d === 2) return y === 0 ? '前' : '后';
    if (d === 3) return ['前', '中', '后'][y];
    return `排${y + 1}`;
  }

  function rowName(y, d) {
    return d <= 3 ? depthLabel(y, d) + '排' : '前起第' + (y + 1) + '排';
  }

  function voxelName(x, y, z, w, d, h) {
    const cx = colLabel(x, w);
    const cy = depthLabel(y, d);
    return `${cx}${cy} · 第${z + 1}层`;
  }

  function voxelIndex(x, y, z, w, d) {
    return z * (w * d) + y * w + x;
  }

  function indexToCoord(idx, w, d) {
    const wd = w * d;
    const z = Math.floor(idx / wd);
    const rem = idx % wd;
    const y = Math.floor(rem / w);
    const x = rem % w;
    return [x, y, z];
  }

  class VoxelModel {
    constructor(w = 3, d = 3, h = 3, data = null) {
      this.w = w;
      this.d = d;
      this.h = h;
      this.cells = new Uint8Array(w * d * h);
      if (data) {
        for (let i = 0; i < Math.min(data.length, this.cells.length); i++) {
          this.cells[i] = data[i];
        }
      }
    }

    clone() {
      return new VoxelModel(this.w, this.d, this.h, this.cells);
    }

    inBounds(x, y, z) {
      return x >= 0 && x < this.w && y >= 0 && y < this.d && z >= 0 && z < this.h;
    }

    get(x, y, z) {
      if (!this.inBounds(x, y, z)) return CELL.EMPTY;
      return this.cells[voxelIndex(x, y, z, this.w, this.d)];
    }

    set(x, y, z, val) {
      if (!this.inBounds(x, y, z)) return;
      this.cells[voxelIndex(x, y, z, this.w, this.d)] = val;
    }

    fill(val) {
      this.cells.fill(val);
    }

    resize(newW, newD, newH, preserve = true) {
      const next = new Uint8Array(newW * newD * newH);
      if (preserve) {
        const mw = Math.min(this.w, newW);
        const md = Math.min(this.d, newD);
        const mh = Math.min(this.h, newH);
        for (let z = 0; z < mh; z++) {
          for (let y = 0; y < md; y++) {
            for (let x = 0; x < mw; x++) {
              next[voxelIndex(x, y, z, newW, newD)] = this.get(x, y, z);
            }
          }
        }
      }
      this.w = newW;
      this.d = newD;
      this.h = newH;
      this.cells = next;
    }

    counts() {
      let black = 0, white = 0, gray = 0, empty = 0;
      for (let i = 0; i < this.cells.length; i++) {
        const v = this.cells[i];
        if (v === CELL.BLACK) black++;
        else if (v === CELL.WHITE) white++;
        else if (v === CELL.GRAY) gray++;
        else empty++;
      }
      const total = black + white + gray;
      return { total, black, white, gray, empty, volume: this.cells.length };
    }

    signature() {
      let s = `${this.w}x${this.d}x${this.h}:`;
      for (let i = 0; i < this.cells.length; i++) s += this.cells[i];
      return s;
    }

    projectView(viewId) {
      const def = VIEW_DEFS[viewId];
      const { cols, rows } = def.size(this.w, this.d, this.h);
      const grid = [];
      for (let r = 0; r < rows; r++) {
        const row = [];
        for (let c = 0; c < cols; c++) {
          const ray = def.ray(this.w, this.d, this.h, r, c);
          let val = CELL.EMPTY;
          for (let i = 0; i < ray.length; i++) {
            const [x, y, z] = ray[i];
            const v = this.get(x, y, z);
            if (v !== CELL.EMPTY) {
              val = v;
              break;
            }
          }
          row.push(val);
        }
        grid.push(row);
      }
      return grid;
    }

    inspectRay(viewId, r, c) {
      const def = VIEW_DEFS[viewId];
      const ray = def.ray(this.w, this.d, this.h, r, c);
      let firstIdx = -1;
      const items = ray.map(([x, y, z], idx) => {
        const val = this.get(x, y, z);
        if (val !== CELL.EMPTY && firstIdx === -1) firstIdx = idx;
        return {
          x, y, z,
          val,
          order: idx,
          key: `${x},${y},${z}`,
          name: voxelName(x, y, z, this.w, this.d, this.h),
          status: val === CELL.EMPTY ? 'empty' : (idx === firstIdx ? 'visible' : 'occluded'),
        };
      });
      return {
        viewId,
        viewName: def.name,
        r, c,
        coordLabel: def.coordLabel(this.w, this.d, this.h, r, c),
        first: firstIdx >= 0 ? items[firstIdx] : null,
        occluded: firstIdx >= 0 ? items.slice(firstIdx + 1).filter(it => it.val !== CELL.EMPTY) : [],
        items,
      };
    }

    inspectVoxelVisibility(x, y, z) {
      const val = this.get(x, y, z);
      const results = [];
      for (const viewId of VIEW_ORDER) {
        const def = VIEW_DEFS[viewId];
        const { cols, rows } = def.size(this.w, this.d, this.h);
        let found = null;
        for (let r = 0; r < rows && !found; r++) {
          for (let c = 0; c < cols; c++) {
            const ray = def.ray(this.w, this.d, this.h, r, c);
            const pos = ray.findIndex(p => p[0] === x && p[1] === y && p[2] === z);
            if (pos >= 0) {
              let blocker = null;
              for (let k = 0; k < pos; k++) {
                const [bx, by, bz] = ray[k];
                const bv = this.get(bx, by, bz);
                if (bv !== CELL.EMPTY) {
                  blocker = { x: bx, y: by, z: bz, val: bv, name: voxelName(bx, by, bz, this.w, this.d, this.h) };
                  break;
                }
              }
              found = {
                viewId,
                viewName: def.name,
                r, c,
                coordLabel: def.coordLabel(this.w, this.d, this.h, r, c),
                visible: val !== CELL.EMPTY && !blocker,
                blocker,
              };
              break;
            }
          }
        }
        if (found) results.push(found);
      }
      return results;
    }

    isFullCuboid() {
      for (let i = 0; i < this.cells.length; i++) {
        if (this.cells[i] === CELL.EMPTY) return false;
      }
      return true;
    }

    hasSupport() {
      for (let z = 1; z < this.h; z++) {
        for (let y = 0; y < this.d; y++) {
          for (let x = 0; x < this.w; x++) {
            if (this.get(x, y, z) !== CELL.EMPTY && this.get(x, y, z - 1) === CELL.EMPTY) {
              return false;
            }
          }
        }
      }
      return true;
    }

    isConnected() {
      const first = this.cells.findIndex(v => v !== CELL.EMPTY);
      if (first === -1) return true;
      const total = this.cells.reduce((acc, v) => acc + (v !== CELL.EMPTY ? 1 : 0), 0);
      const visited = new Uint8Array(this.cells.length);
      const queue = [first];
      visited[first] = 1;
      let count = 0;
      const dirs = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
      while (queue.length > 0) {
        const cur = queue.pop();
        count++;
        const [x, y, z] = indexToCoord(cur, this.w, this.d);
        for (const [dx, dy, dz] of dirs) {
          const nx = x + dx, ny = y + dy, nz = z + dz;
          if (!this.inBounds(nx, ny, nz)) continue;
          const ni = voxelIndex(nx, ny, nz, this.w, this.d);
          if (!visited[ni] && this.cells[ni] !== CELL.EMPTY) {
            visited[ni] = 1;
            queue.push(ni);
          }
        }
      }
      return count === total;
    }

    diffPositions(other) {
      if (!other || other.w !== this.w || other.d !== this.d || other.h !== this.h) return [];
      const diffs = [];
      for (let i = 0; i < this.cells.length; i++) {
        if (this.cells[i] !== other.cells[i]) {
          const [x, y, z] = indexToCoord(i, this.w, this.d);
          diffs.push({ x, y, z, key: `${x},${y},${z}`, from: this.cells[i], to: other.cells[i] });
        }
      }
      return diffs;
    }

    missingOuterVoxels() {
      const missing = [];
      for (let z = 0; z < this.h; z++) {
        for (let y = 0; y < this.d; y++) {
          for (let x = 0; x < this.w; x++) {
            const onShell = x === 0 || x === this.w - 1 || y === 0 || y === this.d - 1 || z === 0 || z === this.h - 1;
            if (onShell && this.get(x, y, z) === CELL.EMPTY) {
              missing.push({ x, y, z, name: voxelName(x, y, z, this.w, this.d, this.h) });
            }
          }
        }
      }
      return missing;
    }

    toJSON() {
      return { w: this.w, d: this.d, h: this.h, cells: Array.from(this.cells) };
    }

    static fromJSON(obj) {
      return new VoxelModel(obj.w, obj.d, obj.h, obj.cells);
    }
  }

  class UndoHistory {
    constructor(limit = 60) {
      this.limit = limit;
      this.stack = [];
      this.index = -1;
    }

    push(model) {
      const snap = { w: model.w, d: model.d, h: model.h, cells: new Uint8Array(model.cells) };
      if (this.index < this.stack.length - 1) {
        this.stack.length = this.index + 1;
      }
      if (this.index >= 0) {
        const cur = this.stack[this.index];
        if (cur.w === snap.w && cur.d === snap.d && cur.h === snap.h) {
          let same = true;
          for (let i = 0; i < cur.cells.length; i++) {
            if (cur.cells[i] !== snap.cells[i]) { same = false; break; }
          }
          if (same) return;
        }
      }
      this.stack.push(snap);
      if (this.stack.length > this.limit) {
        this.stack.shift();
      } else {
        this.index++;
      }
    }

    canUndo() { return this.index > 0; }
    canRedo() { return this.index < this.stack.length - 1; }

    undo() {
      if (!this.canUndo()) return null;
      this.index--;
      const s = this.stack[this.index];
      return new VoxelModel(s.w, s.d, s.h, s.cells);
    }

    redo() {
      if (!this.canRedo()) return null;
      this.index++;
      const s = this.stack[this.index];
      return new VoxelModel(s.w, s.d, s.h, s.cells);
    }

    reset(model) {
      this.stack = [];
      this.index = -1;
      this.push(model);
    }
  }

  function makeGrid(rows, cols, fill = CELL.UNKNOWN) {
    return Array.from({ length: rows }, () => Array(cols).fill(fill));
  }

  function cloneGrid(grid) {
    return grid.map(r => r.slice());
  }

  function gridSignature(grid) {
    return grid.map(r => r.join('')).join('/');
  }

  function makeModelFromLayers(w, d, h, layers) {
    // layers[z] is array of strings of length d (row 0 = back y=d-1, row d-1 = front y=0)
    // characters: '.'=empty, 'B'=black, 'W'=white, 'G'=gray
    const m = new VoxelModel(w, d, h);
    const map = { '.': CELL.EMPTY, 'B': CELL.BLACK, 'W': CELL.WHITE, 'G': CELL.GRAY };
    for (let z = 0; z < h && z < layers.length; z++) {
      const layer = layers[z];
      for (let r = 0; r < d && r < layer.length; r++) {
        const y = d - 1 - r;
        const row = layer[r];
        for (let x = 0; x < w && x < row.length; x++) {
          m.set(x, y, z, map[row[x]] ?? CELL.EMPTY);
        }
      }
    }
    return m;
  }

  // 内置示例题库（严格对应产品计划中的三个场景与验收测试）
  const PRESETS = [
    {
      id: 'gansu-2025-demo',
      title: '2025 甘肃联考 · 75题思路演示',
      subtitle: '3×3×3 · 15白3黑 · 含3步推导高亮',
      mode: 'solve',
      grayEnabled: false,
      note: '这是改编练习。已知 15 白 3 黑，点「显示提示」逐步推理，或展开候选俯视图验证选项。',
      model: makeModelFromLayers(3, 3, 3, [
        // z=0 (底层，9满)
        ['WBW', 'WWW', 'WWB'],
        // z=1 (中层，7块，空2格：列1中排、列2中排)
        ['WWW', 'B.W', 'WW.'],
        // z=2 (顶层，2块白，y=1中排, x=0,1)
        ['...', 'WW.', '...'],
      ]),
      solveConfig: {
        dims: { w: 3, d: 3, h: 3 },
        activeViews: ['front', 'left'],
        views: {
          front: [
            [CELL.WHITE, CELL.WHITE, CELL.EMPTY],
            [CELL.WHITE, CELL.WHITE, CELL.WHITE],
            [CELL.WHITE, CELL.WHITE, CELL.BLACK],
          ],
          left: [
            [CELL.EMPTY, CELL.WHITE, CELL.EMPTY],
            [CELL.WHITE, CELL.BLACK, CELL.WHITE],
            [CELL.WHITE, CELL.WHITE, CELL.WHITE],
          ],
        },
        counts: { total: 18, black: 3, white: 15, gray: null },
        support: false,
        connected: false,
        fullCuboid: false,
      },
      // 预置一个可切换验证的俯视图候选（直接点击即可检验）
      candidateTopDemo: [
        [CELL.WHITE, CELL.BLACK, CELL.WHITE],
        [CELL.WHITE, CELL.WHITE, CELL.WHITE],
        [CELL.WHITE, CELL.WHITE, CELL.BLACK],
      ],
    },
    {
      id: 'jiangsu-2024-demo',
      title: '2024 江苏省考 · 90题遮挡观察',
      subtitle: '3×3×3 · 14块黑白 · 练习点击查射线',
      mode: 'build',
      grayEnabled: false,
      note: '这是一道改编练习。点右侧主视图的左下黑格，看看它挡住几块。',
      model: makeModelFromLayers(3, 3, 3, [
        // z=0 (8块)
        ['WBW', 'W.W', 'BWB'],
        // z=1 (4块)
        ['.W.', 'B.W', '.W.'],
        // z=2 (2块)
        ['...', 'W.B', '...'],
      ]),
    },
    {
      id: 'guokao-2024-demo',
      title: '2024 国考副省 · 80题展开演示',
      subtitle: '2×2×3 · 8白4灰 · 切换错位排法',
      mode: 'unfold',
      grayEnabled: true,
      note: '8 白 4 灰拼成 2×2×3 完整长方体演示。在「展开排法」里换一种排法，观察同一个方块的蓝框。',
      model: makeModelFromLayers(2, 2, 3, [
        // z=0 (底层)
        ['GW', 'WW'],
        // z=1 (中层)
        ['WG', 'GW'],
        // z=2 (顶层)
        ['WG', 'WW'],
      ]),
    },
    {
      id: 'accept-2x2x1-multi',
      title: '入门 · 2×2×1（3白）',
      subtitle: '主/左全白，共3块全白 → 4模型 / 4俯视图',
      mode: 'solve',
      grayEnabled: false,
      note: '四个角任选一个留空，主视图和左视图仍然都是两格白色。共 4 种摆法，对应 4 张俯视图。',
      model: makeModelFromLayers(2, 2, 1, [['WW', '.W']]),
      solveConfig: {
        dims: { w: 2, d: 2, h: 1 },
        activeViews: ['front', 'left'],
        views: {
          front: [[CELL.WHITE, CELL.WHITE]],
          left: [[CELL.WHITE, CELL.WHITE]],
        },
        counts: { total: 3, black: 0, white: 3, gray: null },
        support: false,
        connected: false,
        fullCuboid: false,
      },
    },
    {
      id: 'accept-2x2x1-unique',
      title: '入门 · 2×2×1（2白1黑）',
      subtitle: '主/左全白，共3块2白1黑 → 唯一模型',
      mode: 'solve',
      grayEnabled: false,
      note: '黑块只能在右后，右前与左后各放白块从两个方向挡住它，左前留空。预期：唯一解。',
      model: makeModelFromLayers(2, 2, 1, [['WB', '.W']]),
      solveConfig: {
        dims: { w: 2, d: 2, h: 1 },
        activeViews: ['front', 'left'],
        views: {
          front: [[CELL.WHITE, CELL.WHITE]],
          left: [[CELL.WHITE, CELL.WHITE]],
        },
        counts: { total: 3, black: 1, white: 2, gray: null },
        support: false,
        connected: false,
        fullCuboid: false,
      },
    },
    {
      id: 'accept-2x2x1-none',
      title: '入门 · 2×2×1（1白2黑）',
      subtitle: '主/左全白，共3块1白2黑 → 冲突诊断',
      mode: 'solve',
      grayEnabled: false,
      note: '仅主视图的两个不同列就至少需要 2 块白块，与题设「1 白」矛盾。预期：无解并指出原因。',
      model: makeModelFromLayers(2, 2, 1, [['..', '..']]),
      solveConfig: {
        dims: { w: 2, d: 2, h: 1 },
        activeViews: ['front', 'left'],
        views: {
          front: [[CELL.WHITE, CELL.WHITE]],
          left: [[CELL.WHITE, CELL.WHITE]],
        },
        counts: { total: 3, black: 2, white: 1, gray: null },
        support: false,
        connected: false,
        fullCuboid: false,
      },
    },
    {
      id: 'henan-2026-demo',
      title: '三色练习 · 黑白灰',
      subtitle: '3×3×3 · 白/灰/黑三色独立启用示例',
      mode: 'build',
      grayEnabled: true,
      note: '同时使用白、灰、黑三色。灰色作为独立实体颜色，不会与「未知 (?)」标记混淆。',
      model: makeModelFromLayers(3, 3, 3, [
        ['WGB', 'BWG', 'GBW'],
        ['.G.', 'W.B', '.W.'],
        ['...', 'G.W', '...'],
      ]),
    },
  ];

  global.SpatialCore = {
    CELL,
    CELL_META,
    VIEW_DEFS,
    VIEW_ORDER,
    colLabel,
    depthLabel,
    voxelName,
    voxelIndex,
    indexToCoord,
    VoxelModel,
    UndoHistory,
    makeGrid,
    cloneGrid,
    gridSignature,
    makeModelFromLayers,
    PRESETS,
  };
})(typeof window !== 'undefined' ? window : globalThis);
