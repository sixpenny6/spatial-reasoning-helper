/*
 * 行测立体图形理解助手 — 精确约束传播与反推求解器
 *
 * 特点：
 *   1. 支持 2 视图（按缺失的第 3 张视图分组）与 3 视图（枚举不同三维模型）
 *   2. 严格区分「空位 ×」「未知 ?」「黑/白/灰」，灰色仅在启用时进入值域
 *   3. 精确传播：射线首块颜色约束、颜色数量上下界、下方支撑、全长方体
 *   4. 2 视图分组时，缺失视图确定后只找该组一个可行模型，隐藏格搜索也计入总预算。
 *   5. 结论可信度分级：exhaustive / stopped / limitHit，并给出可定位的冲突诊断
 *   6. 支持分步解题提示（如甘肃题：锁定顶层 → 剩余容量 → 俯视图最多缺格）
 */
(function (global) {
  'use strict';

  const {
    CELL,
    VIEW_DEFS,
    VoxelModel,
    voxelIndex,
    indexToCoord,
    voxelName,
    gridSignature,
  } = global.SpatialCore;

  // Domain bitmasks
  const BIT = {
    [CELL.EMPTY]: 1,
    [CELL.BLACK]: 2,
    [CELL.WHITE]: 4,
    [CELL.GRAY]: 8,
  };
  const FILLED_MASK_2 = BIT[CELL.BLACK] | BIT[CELL.WHITE];
  const FILLED_MASK_3 = BIT[CELL.BLACK] | BIT[CELL.WHITE] | BIT[CELL.GRAY];

  function bitCount(m) {
    let c = 0;
    while (m) { m &= (m - 1); c++; }
    return c;
  }

  function singleVal(m) {
    if (m === 1) return CELL.EMPTY;
    if (m === 2) return CELL.BLACK;
    if (m === 4) return CELL.WHITE;
    if (m === 8) return CELL.GRAY;
    return -1;
  }

  function missingViewFor(activeViews) {
    if (!Array.isArray(activeViews) || activeViews.length !== 2 || activeViews.some(v => !VIEW_DEFS[v]?.group)) return null;
    const groups = new Set(activeViews.map(v => VIEW_DEFS[v].group));
    if (groups.size !== 2) return null;
    if (!groups.has('ud')) return 'top';
    if (!groups.has('fb')) return 'front';
    if (!groups.has('lr')) return 'left';
    return null;
  }

  // 每项定位均直接来自约束，界面无需按中文提示猜测格子。
  function issue(conflict, { cells = [], context = [], counts = [], dims = [], options = [], views = false }) {
    const positions = rays => [...new Set(rays)].map(({ viewId, r, c }) => ({ viewId, r, c }));
    return { conflict, evidence: {
      cells: positions(cells), context: positions(context), counts, dims, options: [...new Set(options)], views,
    } };
  }

  // 不完整的录入与一个合法却无解的题目有不同的含义。
  function validateInput(cfg) {
    const { w, d, h } = cfg?.dims || {};
    const dims = ['w','d','h'].filter(key => {
      const n = cfg?.dims?.[key];
      return !Number.isInteger(n) || n < 1 || n > 5;
    });
    if (dims.length) return issue('宽、深、高都应是 1 到 5 之间的整数。', { dims });
    const { activeViews, views, counts, fixedVoxels } = cfg;
    if (!Array.isArray(activeViews) || ![2, 3].includes(activeViews.length)) {
      return issue('请先选择两张或三张已知视图。', { views: true });
    }
    const groups = new Set();
    for (const id of activeViews) {
      const def = VIEW_DEFS[id];
      if (!def?.group || groups.has(def.group)) {
        return issue('请从前后、左右、上下三个方向组中各选至多一张图。', { views: true });
      }
      groups.add(def.group);
      const grid = views?.[id];
      const { rows, cols } = def.size(w, d, h);
      if (!Array.isArray(grid) || grid.length !== rows || grid.some(row => !Array.isArray(row) || row.length !== cols)) {
        return issue(`${def.name}应有 ${rows} 行、${cols} 列，请核对尺寸或重新导入。`, { views: true });
      }
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const val = grid[r]?.[c];
          if (!Number.isInteger(val) || val < CELL.UNKNOWN || val > CELL.GRAY) {
            return issue(`${def.name}中有无法识别的格子，请重新填写。`, { cells: [{ viewId:id, r, c }] });
          }
        }
      }
    }
    for (const [key, label] of Object.entries({total:'总块数', black:'黑块数', white:'白块数', gray:'灰块数'})) {
      const n = counts?.[key];
      if (n != null && (!Number.isSafeInteger(n) || n < 0)) {
        return issue(`${label}应填写非负整数，不限制时请留空。`, { counts: [key] });
      }
    }
    if (fixedVoxels != null) {
      const locked = { options: ['fixedVoxels'] };
      if (!Array.isArray(fixedVoxels)) return issue('锁定方块的格式不正确，请重新导入。', locked);
      for (const item of fixedVoxels) {
        const { x, y, z, val } = item || {};
        if (![x, y, z].every(Number.isInteger) || x < 0 || y < 0 || z < 0 || x >= w || y >= d || z >= h) {
          return issue('锁定方块的位置超出当前尺寸，请重新导入。', locked);
        }
        if (![CELL.WHITE, CELL.BLACK, CELL.GRAY].includes(val)) return issue('锁定方块的颜色无效，请重新导入。', locked);
      }
    }
    return null;
  }
  // 每次任务持有自己的输入，防止界面修改与尚未完成的搜索混用。
  function snapshotConfig(cfg) {
    const activeViews = cfg.activeViews.slice();
    return {
      ...cfg,
      dims: { ...cfg.dims },
      counts: { ...cfg.counts },
      activeViews,
      views: Object.fromEntries(activeViews.map(id => [id, cfg.views[id].map(row => row.slice())])),
      fixedVoxels: (cfg.fixedVoxels || []).map(v => ({ ...v })),
    };
  }

  function buildConstraintRays(w, d, h, viewsMap, activeViews) {
    const rays = [];
    for (const viewId of activeViews) {
      const def = VIEW_DEFS[viewId];
      const grid = viewsMap[viewId];
      if (!grid) continue;
      const { cols, rows } = def.size(w, d, h);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const target = grid[r]?.[c] ?? CELL.UNKNOWN;
          if (target === CELL.UNKNOWN) continue;
          const indices = def.ray(w, d, h, r, c).map(([x, y, z]) => voxelIndex(x, y, z, w, d));
          rays.push({
            viewId,
            viewName: def.name,
            r, c,
            coordLabel: def.coordLabel(w, d, h, r, c),
            target,
            indices,
          });
        }
      }
    }
    return rays;
  }

  function buildViewRays(w, d, h, viewId) {
    const def = VIEW_DEFS[viewId];
    const { cols, rows } = def.size(w, d, h);
    const out = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const indices = def.ray(w, d, h, r, c).map(([x, y, z]) => voxelIndex(x, y, z, w, d));
        out.push({ r, c, indices });
      }
    }
    return { rows, cols, rays: out };
  }

  // 保留原有字符串接口。求解时同时返回这条提示所依据的输入项。
  function diagnosePrecheck(cfg, inputError = validateInput(cfg)?.conflict) {
    return inputError || precheckIssue(cfg)?.conflict || null;
  }

  function precheckIssue(cfg) {
    const { dims, activeViews, views, grayEnabled, fullCuboid, support } = cfg;
    const counts = cfg.counts || {};
    const { w, d, h } = dims;
    const vol = w * d * h;
    const size = ['w', 'd', 'h'];
    const rays = buildConstraintRays(w, d, h, views, activeViews);
    const colorNames = { [CELL.BLACK]: '黑', [CELL.WHITE]: '白', [CELL.GRAY]: '灰' };
    const colors = { black: CELL.BLACK, white: CELL.WHITE };
    if (grayEnabled) colors.gray = CELL.GRAY;
    const colorKeys = Object.keys(colors);
    const positive = colorKeys.filter(key => counts[key] > 0);
    const colorSum = positive.reduce((sum, key) => sum + counts[key], 0);
    const allSpecified = colorKeys.every(key => counts[key] != null);

    if (counts.total != null && counts.total > vol) {
      return issue(`总块数 ${counts.total} 超过了网格总容量 ${w}×${d}×${h} = ${vol}。`, { counts: ['total'], dims: size });
    }
    if (colorSum > vol) {
      return issue(`各颜色块数之和（${colorSum}）超过了网格容量（${vol}）。`, { counts: positive, dims: size });
    }
    if (counts.total != null && colorSum > counts.total) {
      return issue(`各颜色块数之和（${colorSum}）已大于总块数（${counts.total}）。`, { counts: ['total', ...positive] });
    }
    if (counts.total != null && allSpecified && colorSum !== counts.total) {
      return issue(`各颜色块数之和（${colorSum}）与总块数（${counts.total}）不相等。`, { counts: ['total', ...colorKeys] });
    }
    if (fullCuboid && counts.total != null && counts.total !== vol) {
      return issue(`勾选了「完整长方体」，需要填满 ${vol} 块，但总块数设为 ${counts.total}。`,
        { counts: ['total'], options: ['fullCuboid'], dims: size });
    }
    if (fullCuboid && allSpecified && colorSum !== vol) {
      return issue(`「完整长方体」需要填满 ${vol} 块，但各色合计只有 ${colorSum} 块。`,
        { counts: colorKeys, options: ['fullCuboid'], dims: size });
    }
    if (!grayEnabled) {
      const gray = rays.find(ray => ray.target === CELL.GRAY);
      if (gray) return issue(`${gray.viewName}（${gray.coordLabel}）使用了灰色，但尚未启用灰色。`,
        { cells: [gray], options: ['grayEnabled'] });
    }

    // 一张投影中，每个有色格至少占用一块不同的方块。先检查明确填写的上限，再看总数推导的上限。
    function checkMinimum(name, cells, values, options = []) {
      const n = values.length;
      for (const key of colorKeys) {
        if (counts[key] == null) continue;
        const val = colors[key];
        const need = values.filter(v => v === val).length;
        if (need > counts[key]) {
          return issue(`${name}至少需要 ${need} 块${colorNames[val]}块，但只填了 ${counts[key]} 块。`,
            { cells: cells.filter(ray => ray.target === val), counts: [key], options });
        }
      }
      const total = counts.total ?? (allSpecified ? colorSum : null);
      if (total != null && n > total) {
        return issue(`${name}至少需要 ${n} 块，但${counts.total == null ? '各色合计' : '总块数'}只有 ${total} 块。`,
          { cells, counts: counts.total == null ? colorKeys : ['total'], options });
      }
      for (const key of colorKeys) {
        if (counts[key] != null) continue;
        const val = colors[key];
        const need = values.filter(v => v === val).length;
        const left = (counts.total ?? vol) - colorSum;
        if (need > left) {
          return issue(`${name}至少需要 ${need} 块${colorNames[val]}块，扣除已填的其他颜色后最多只能放 ${left} 块。`,
            { cells: cells.filter(ray => ray.target === val), options,
              counts: counts.total == null ? positive : ['total', ...positive], dims: counts.total == null ? size : [] });
        }
      }
      return null;
    }
    for (const viewId of activeViews) {
      const cells = rays.filter(ray => ray.viewId === viewId && ray.target !== CELL.EMPTY);
      const failure = checkMinimum(VIEW_DEFS[viewId].name, cells, cells.map(ray => ray.target));
      if (failure) return failure;
    }

    const dom = initialDomain(cfg);
    const locked = new Map();
    for (const { x, y, z, val } of cfg.fixedVoxels || []) {
      if (!grayEnabled && val === CELL.GRAY) return issue('已锁定灰块，请先开启灰色。', { options: ['fixedVoxels', 'grayEnabled'] });
      const idx = voxelIndex(x, y, z, w, d);
      if (dom[idx] !== BIT[val]) {
        return issue(`${voxelName(x, y, z, w, d, h)} 被锁定为两种不同的颜色。`, { options: ['fixedVoxels'] });
      }
      locked.set(idx, val);
    }
    if (locked.size) {
      const failure = checkMinimum('已锁定的方块', [], [...locked.values()], ['fixedVoxels']);
      if (failure) return failure;
    }

    // 每个被排空的位置记住一条足以证明它为空的视线，避免标出不相干的 ×。
    const emptyBy = new Map();
    for (const ray of rays) {
      if (ray.target !== CELL.EMPTY) continue;
      for (const idx of ray.indices) {
        if (!(dom[idx] & BIT[CELL.EMPTY])) {
          const reason = fullCuboid ? '「完整长方体」要求每个位置都有方块' : '这条视线上有已锁定的方块';
          return issue(`${ray.viewName}（${ray.coordLabel}）标了 ×，但${reason}。`,
            { cells: [ray], options: [fullCuboid ? 'fullCuboid' : 'fixedVoxels'] });
        }
        if (!emptyBy.has(idx)) emptyBy.set(idx, ray);
        dom[idx] = BIT[CELL.EMPTY];
      }
    }
    // 只有一处能成为首块时，收集迫使它可见的空位、锁定或完整长方体条件。
    const firstBlocks = new Map();
    for (const ray of rays) {
      if (ray.target === CELL.EMPTY) continue;
      const bit = BIT[ray.target];
      const candidates = [], context = [], options = [];
      for (const idx of ray.indices) {
        if (emptyBy.has(idx)) context.push(emptyBy.get(idx));
        if (dom[idx] & bit) candidates.push(idx);
        if (!(dom[idx] & BIT[CELL.EMPTY])) {
          if (locked.has(idx)) options.push('fixedVoxels');
          else if (ray.indices.length > 1) options.push('fullCuboid');
          break;
        }
      }
      if (!candidates.length) {
        const reason = options.length ? '第一个能看见的位置已锁定为其他颜色' : '标 × 的格子排除了这条视线上的所有位置';
        return issue(`${ray.viewName}（${ray.coordLabel}）要求看到${colorNames[ray.target]}块，但${reason}。`,
          { cells: [ray, ...context], options });
      }
      if (candidates.length === 1) {
        const i = candidates[0];
        const prev = firstBlocks.get(i);
        if (prev && prev.ray.target !== ray.target) {
          const a = prev.ray;
          return issue(`${a.viewName}（${a.coordLabel}）和${ray.viewName}（${ray.coordLabel}）只能看到同一方块，却分别要求${colorNames[a.target]}色和${colorNames[ray.target]}色。请核对这两格。`,
            { cells: [a, ray], context: [...prev.context, ...context], options: [...prev.options, ...options] });
        }
        firstBlocks.set(i, { ray, context, options });
      }
    }

    if (support) {
      // 某格下方有 × 时，正上方的方块也无法获得支撑。
      for (const [idx, source] of [...emptyBy]) {
        for (let up = idx + w*d; up < vol; up += w*d) {
          if (locked.has(up)) {
            return issue(`${source.viewName}（${source.coordLabel}）标了 ×，上方的锁定方块没有支撑。`,
              { cells: [source], options: ['support', 'fixedVoxels'] });
          }
          if (!emptyBy.has(up)) emptyBy.set(up, source);
        }
      }
      for (const ray of rays) {
        if (ray.target === CELL.EMPTY) continue;
        if (ray.indices.every(idx => emptyBy.has(idx))) {
          return issue(`${ray.viewName}（${ray.coordLabel}）要求看到${colorNames[ray.target]}块，但标 × 的位置使它无法获得下方支撑。`,
            { cells: [ray, ...ray.indices.map(idx => emptyBy.get(idx))], options: ['support'] });
        }
      }
    }

    return null;
  }
  function initialDomain(cfg) {
    const { w, d, h } = cfg.dims;
    const dom = new Uint8Array(w * d * h);
    const filled = cfg.grayEnabled ? FILLED_MASK_3 : FILLED_MASK_2;
    dom.fill(cfg.fullCuboid ? filled : filled | BIT[CELL.EMPTY]);
    for (const { x, y, z, val } of cfg.fixedVoxels || []) {
      dom[voxelIndex(x, y, z, w, d)] &= BIT[val];
    }
    return dom;
  }

  function isConnectedDom(dom, w, d, h) {
    const n = dom.length;
    let firstMust = -1;
    let mustCount = 0;
    for (let i = 0; i < n; i++) {
      if ((dom[i] & BIT[CELL.EMPTY]) === 0) {
        if (firstMust === -1) firstMust = i;
        mustCount++;
      }
    }
    if (mustCount <= 1) return true;
    const visited = new Uint8Array(n);
    const queue = [firstMust];
    visited[firstMust] = 1;
    let reachedMust = 0;
    const dirs = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
    const filledMask = FILLED_MASK_3;
    while (queue.length > 0) {
      const cur = queue.pop();
      if ((dom[cur] & BIT[CELL.EMPTY]) === 0) reachedMust++;
      const [x, y, z] = indexToCoord(cur, w, d);
      for (const [dx, dy, dz] of dirs) {
        const nx = x + dx, ny = y + dy, nz = z + dz;
        if (nx < 0 || nx >= w || ny < 0 || ny >= d || nz < 0 || nz >= h) continue;
        const ni = voxelIndex(nx, ny, nz, w, d);
        if (!visited[ni] && (dom[ni] & filledMask) !== 0) {
          visited[ni] = 1;
          queue.push(ni);
        }
      }
    }
    return reachedMust === mustCount;
  }

  function extractExactCounts(cfg) {
    const { dims, grayEnabled, fullCuboid } = cfg;
    const counts = cfg.counts || {};
    const vol = dims.w * dims.d * dims.h;
    const black = counts.black ?? null;
    const white = counts.white ?? null;
    const gray = grayEnabled ? counts.gray ?? null : 0;
    const sum = [black, white, gray].includes(null) ? null : black + white + gray;
    const total = fullCuboid ? vol : counts.total ?? sum;
    const empty = total !== null ? vol - total : null;

    const req = {
      [CELL.EMPTY]: empty,
      [CELL.BLACK]: black,
      [CELL.WHITE]: white,
      [CELL.GRAY]: gray,
    };
    // Derive one missing color if total + others are given
    if (total !== null) {
      const colors = grayEnabled ? [CELL.BLACK, CELL.WHITE, CELL.GRAY] : [CELL.BLACK, CELL.WHITE];
      const missing = colors.filter(c => req[c] === null);
      if (missing.length === 1) {
        const sum = colors.reduce((acc, c) => acc + (req[c] ?? 0), 0);
        req[missing[0]] = total - sum;
      }
    }
    return { req, total };
  }

  function propagate(dom, w, d, h, rays, req, support, connected, grayEnabled) {
    const n = dom.length;
    const states = grayEnabled
      ? [CELL.EMPTY, CELL.BLACK, CELL.WHITE, CELL.GRAY]
      : [CELL.EMPTY, CELL.BLACK, CELL.WHITE];

    let changed = true;
    while (changed) {
      changed = false;

      // 1) Ray propagation
      for (let ri = 0; ri < rays.length; ri++) {
        const ray = rays[ri];
        const target = ray.target;
        const idxs = ray.indices;
        if (target === CELL.EMPTY) {
          for (let k = 0; k < idxs.length; k++) {
            const i = idxs[k];
            const prev = dom[i];
            if (prev === BIT[CELL.EMPTY]) continue;
            if ((prev & BIT[CELL.EMPTY]) === 0) return false;
            dom[i] = BIT[CELL.EMPTY];
            changed = true;
          }
          continue;
        }
        const tBit = BIT[target];
        // Find the first cell that could still be non-empty (firstCan)
        // and the first cell that is already forced non-empty (firstMust).
        let firstCan = idxs.length;
        let firstMust = idxs.length;
        for (let k = 0; k < idxs.length; k++) {
          const m = dom[idxs[k]];
          if (firstCan === idxs.length && m !== BIT[CELL.EMPTY]) {
            firstCan = k;
          }
          if ((m & BIT[CELL.EMPTY]) === 0) {
            firstMust = k;
            break;
          }
        }
        if (firstCan === idxs.length) return false;

        // Only the VERY FIRST potentially occupied cell (firstCan) is guaranteed
        // to be visible if filled, so strip other non-empty colors from firstCan ONLY!
        // Cells behind firstCan may be occluded and hold ANY color!
        {
          const i0 = idxs[firstCan];
          const prev0 = dom[i0];
          const allowed0 = firstCan === firstMust ? tBit : (BIT[CELL.EMPTY] | tBit);
          const next0 = prev0 & allowed0;
          if (next0 === 0) return false;
          if (next0 !== prev0) {
            dom[i0] = next0;
            changed = true;
          }
          // If firstCan just got forced EMPTY, re-run loop next pass
          if (next0 === BIT[CELL.EMPTY]) continue;
        }

        // Feasibility & single-candidate forcing across [firstCan .. firstMust]
        let canHold = 0;
        let lastHoldIdx = -1;
        for (let k = firstCan; k < idxs.length && k <= firstMust; k++) {
          if ((dom[idxs[k]] & tBit) !== 0) {
            canHold++;
            lastHoldIdx = idxs[k];
          }
        }
        if (canHold === 0) return false;
        if (canHold === 1) {
          if (dom[lastHoldIdx] !== tBit) {
            dom[lastHoldIdx] = tBit;
            changed = true;
          }
        }
      }

      // 2) Support propagation: occupied => cell directly below occupied; empty => all above empty
      if (support) {
        const filledMask = grayEnabled ? FILLED_MASK_3 : FILLED_MASK_2;
        for (let z = 1; z < h; z++) {
          for (let y = 0; y < d; y++) {
            for (let x = 0; x < w; x++) {
              const up = voxelIndex(x, y, z, w, d);
              const dn = voxelIndex(x, y, z - 1, w, d);
              if (dom[dn] === BIT[CELL.EMPTY]) {
                if ((dom[up] & BIT[CELL.EMPTY]) === 0) return false;
                if (dom[up] !== BIT[CELL.EMPTY]) {
                  dom[up] = BIT[CELL.EMPTY];
                  changed = true;
                }
              } else if ((dom[up] & BIT[CELL.EMPTY]) === 0) {
                const next = dom[dn] & filledMask;
                if (next === 0) return false;
                if (next !== dom[dn]) {
                  dom[dn] = next;
                  changed = true;
                }
              }
            }
          }
        }
      }

      // 3) Count propagation
      for (let si = 0; si < states.length; si++) {
        const s = states[si];
        const needed = req[s];
        if (needed === null || needed === undefined) continue;
        if (needed < 0) return false;
        const sBit = BIT[s];
        let fixed = 0;
        let possible = 0;
        for (let i = 0; i < n; i++) {
          const m = dom[i];
          if ((m & sBit) !== 0) {
            possible++;
            if (m === sBit) fixed++;
          }
        }
        if (fixed > needed || possible < needed) return false;
        if (fixed === needed && possible > fixed) {
          for (let i = 0; i < n; i++) {
            const m = dom[i];
            if (m !== sBit && (m & sBit) !== 0) {
              const next = m & ~sBit;
              if (next === 0) return false;
              dom[i] = next;
              changed = true;
            }
          }
        } else if (possible === needed && fixed < possible) {
          for (let i = 0; i < n; i++) {
            const m = dom[i];
            if (m !== sBit && (m & sBit) !== 0) {
              dom[i] = sBit;
              changed = true;
            }
          }
        }
      }

      // Check sum of remaining required colors against unfilled total slots
      if (req[CELL.EMPTY] === null) {
        const colorStates = grayEnabled ? [CELL.BLACK, CELL.WHITE, CELL.GRAY] : [CELL.BLACK, CELL.WHITE];
        let minFilled = 0;
        for (const s of colorStates) {
          if (req[s] !== null) minFilled += req[s];
        }
        let maxFilled = 0;
        for (let i = 0; i < n; i++) {
          if (dom[i] !== BIT[CELL.EMPTY]) maxFilled++;
        }
        if (minFilled > maxFilled) return false;
      }
    }

    if (connected && !isConnectedDom(dom, w, d, h)) return false;
    return true;
  }

  // 只在所有视线的首块均已确定时生成分组签名。
  function readMissingViewFromDom(dom, missingInfo) {
    const { rows, cols, rays } = missingInfo;
    const grid = Array.from({ length: rows }, () => Array(cols).fill(CELL.EMPTY));
    for (const { r, c, indices } of rays) {
      const first = indices.find(i => dom[i] !== BIT[CELL.EMPTY]);
      if (first != null) grid[r][c] = singleVal(dom[first]);
    }
    return grid;
  }

  // 验证某个候选模型是否严格符合所有约束
  function verifyModel(model, cfg) {
    const inputError = validateInput(cfg);
    if (inputError) return { ok: false, issues: [inputError.conflict] };
    const { activeViews, views, dims, grayEnabled, fullCuboid, support, connected } = cfg;
    if (model.w !== dims.w || model.d !== dims.d || model.h !== dims.h) {
      return { ok: false, issues: ['模型与视图的尺寸不一致。'] };
    }
    const counts = cfg.counts || {};
    const issues = [];
    for (const viewId of activeViews) {
      const def = VIEW_DEFS[viewId];
      const expected = views[viewId];
      const actual = model.projectView(viewId);
      for (let r = 0; r < expected.length; r++) {
        for (let c = 0; c < expected[r].length; c++) {
          const exp = expected[r][c];
          if (exp === CELL.UNKNOWN) continue;
          if (actual[r][c] !== exp) {
            issues.push(`${def.name} ${def.coordLabel(model.w, model.d, model.h, r, c)} 不符`);
          }
        }
      }
    }
    for (const { x, y, z, val } of cfg.fixedVoxels || []) {
      if (model.get(x, y, z) !== val) {
        issues.push(`${voxelName(x, y, z, model.w, model.d, model.h)} 与锁定颜色不符`);
      }
    }
    const cnt = model.counts();
    if (counts.total != null && cnt.total !== counts.total) issues.push(`总块数 ${cnt.total} ≠ ${counts.total}`);
    if (counts.black != null && cnt.black !== counts.black) issues.push(`黑块 ${cnt.black} ≠ ${counts.black}`);
    if (counts.white != null && cnt.white !== counts.white) issues.push(`白块 ${cnt.white} ≠ ${counts.white}`);
    if (grayEnabled && counts.gray != null && cnt.gray !== counts.gray) issues.push(`灰块 ${cnt.gray} ≠ ${counts.gray}`);
    if (!grayEnabled && cnt.gray > 0) issues.push('未启用灰色，但模型含灰块');
    if (fullCuboid && !model.isFullCuboid()) issues.push('未填满完整长方体');
    if (support && !model.hasSupport()) issues.push('存在悬空无支撑方块');
    if (connected && !model.isConnected()) issues.push('存在不相连的方块');
    return { ok: issues.length === 0, issues };
  }

  function prepareSearch(cfg) {
    const invalid = validateInput(cfg);
    if (invalid) return { ...invalid, invalid: true };
    const failure = precheckIssue(cfg);
    if (failure) return failure;
    const { w, d, h } = cfg.dims;
    const rays = buildConstraintRays(w, d, h, cfg.views, cfg.activeViews);
    const { req, total } = extractExactCounts(cfg);
    const rootDom = initialDomain(cfg);
    if (!propagate(rootDom, w, d, h, rays, req, cfg.support, cfg.connected, cfg.grayEnabled)) {
      return { conflict: '已知视图与块数或结构条件冲突，请核对空位、各色块数和额外限制。' };
    }
    return { rootDom, rays, req, total };
  }

  // 主求解器（异步分批，支持实时进度回调与取消）
  function solveAsync(cfg, options = {}) {
    const {
      onProgress = null,
      maxModels = 60,
      maxGroups = 80,
      maxNodes = 40000,
      chunkMs = 18,
    } = options;

    let cancelled = false;
    const cancel = () => { cancelled = true; };

    const promise = new Promise((resolve) => {
      const { conflict, invalid, evidence = null, rootDom, rays, req } = prepareSearch(cfg);
      const missingViewId = missingViewFor(cfg?.activeViews);
      const isGroupMode = Boolean(missingViewId && !options.forceModelEnumeration);
      if (conflict) {
        resolve({
          status: invalid ? 'invalid' : 'unsat',
          exhaustive: !invalid,
          stopped: false,
          limitHit: false,
          conflict,
          evidence,
          mode: isGroupMode ? 'group' : 'models',
          missingViewId,
          groups: [],
          models: [],
          nodes: 0,
        });
        return;
      }

      cfg = snapshotConfig(cfg);
      const { dims, grayEnabled, support, connected } = cfg;
      const { w, d, h } = dims;
      const n = w * d * h;
      const missingInfo = isGroupMode ? buildViewRays(w, d, h, missingViewId) : null;

      const stateOrder = grayEnabled
        ? [CELL.WHITE, CELL.BLACK, CELL.GRAY, CELL.EMPTY]
        : [CELL.WHITE, CELL.BLACK, CELL.EMPTY];

      const models = [];
      const groups = [];
      const seenGroups = new Set();

      // 同一个栈管理分组和隐藏格。每个分支都受时间片、取消和节点上限约束。
      const stack = [{ dom: rootDom, group: null }];
      let nodes = 0;
      let limitHit = false;

      function pickBranchVar(dom, findGroup) {
        if (findGroup) {
          let bestIdx = -1;
          let bestCost = 999;
          for (let k = 0; k < missingInfo.rays.length; k++) {
            const ray = missingInfo.rays[k].indices;
            for (let j = 0; j < ray.length; j++) {
              const i = ray[j];
              const m = dom[i];
              if (m === BIT[CELL.EMPTY]) continue;
              const bc = bitCount(m);
              if (bc > 1) {
                const cost = j * 4 + bc;
                if (cost < bestCost) {
                  bestCost = cost;
                  bestIdx = i;
                }
              }
              break; // stop at first non-empty-forced cell in this ray
            }
          }
          if (bestIdx !== -1) return bestIdx;
          return -1; // all missing view cells are determined!
        }

        // 2) Standard MRV: prefer unassigned voxel in the tightest colored constraint ray first
        for (let ri = 0; ri < rays.length; ri++) {
          const ray = rays[ri];
          if (ray.target === CELL.EMPTY) continue;
          const tBit = BIT[ray.target];
          let alreadySatisfied = false;
          let firstCand = -1;
          for (let k = 0; k < ray.indices.length; k++) {
            const i = ray.indices[k];
            const m = dom[i];
            if (m === BIT[CELL.EMPTY]) continue;
            if ((m & BIT[CELL.EMPTY]) === 0 && m === tBit) {
              alreadySatisfied = true;
              break;
            }
            if ((m & tBit) !== 0 && firstCand === -1) {
              firstCand = i;
            }
            if ((m & BIT[CELL.EMPTY]) === 0) break;
          }
          if (!alreadySatisfied && firstCand !== -1) return firstCand;
        }

        // 3) Fallback: MRV
        let pick = -1;
        let bestSize = 99;
        for (let i = 0; i < dom.length; i++) {
          const bc = bitCount(dom[i]);
          if (bc > 1 && bc < bestSize) {
            bestSize = bc;
            pick = i;
            if (bc === 2) break;
          }
        }
        return pick;
      }

      function finish() {
        const exhaustive = !cancelled && !limitHit;
        const count = isGroupMode ? groups.length : models.length;
        let status = 'multi';
        if (count === 0) status = exhaustive ? 'unsat' : 'stopped';
        else if (count === 1 && exhaustive) status = 'unique';
        else if (!exhaustive) status = 'partial';

        resolve({
          status,
          exhaustive,
          stopped: cancelled,
          limitHit,
          evidence: null,
          conflict: (count === 0 && exhaustive)
            ? '完整排查所有可能组合后，未找到同时满足全部视图和块数条件的立体模型。'
            : null,
          mode: isGroupMode ? 'group' : 'models',
          missingViewId,
          groups,
          models,
          nodes,
        });
      }

      function stepChunk() {
        if (cancelled) { finish(); return; }
        const start = performance.now();

        const firstNode = nodes;
        while (stack.length > 0) {
          // 时间片再短，也要先推进至少一个节点。
          if (nodes !== firstNode && performance.now() - start >= chunkMs) {
            if (onProgress) onProgress({ nodes, groups: groups.length, models: models.length, stackSize: stack.length });
            setTimeout(stepChunk, 0);
            return;
          }
          let { dom, group } = stack.pop();
          if (group && seenGroups.has(group.signature)) continue;
          if (nodes >= maxNodes || (isGroupMode ? groups.length >= maxGroups : models.length >= maxModels)) {
            limitHit = true;
            break;
          }
          nodes++;
          let pick = pickBranchVar(dom, isGroupMode && !group);
          if (pick === -1 && isGroupMode && !group) {
            const grid = readMissingViewFromDom(dom, missingInfo);
            const signature = gridSignature(grid);
            if (seenGroups.has(signature)) continue;
            group = { signature, viewId: missingViewId, grid };
            // 第三张图确定后再搜索隐藏格，找到该组任一解即可。
            pick = pickBranchVar(dom, false);
          }
          if (pick === -1) {
            const model = new VoxelModel(w, d, h);
            for (let i = 0; i < n; i++) model.cells[i] = singleVal(dom[i]);
            if (!verifyModel(model, cfg).ok) continue;
            if (group) {
              seenGroups.add(group.signature);
              groups.push({ ...group, witness: model });
            } else {
              models.push(model);
            }
            continue;
          }
          const mask = dom[pick];
          for (let si = stateOrder.length - 1; si >= 0; si--) {
            const s = stateOrder[si];
            if ((mask & BIT[s]) === 0) continue;
            const next = dom.slice();
            next[pick] = BIT[s];
            if (propagate(next, w, d, h, rays, req, support, connected, grayEnabled)) {
              stack.push({ dom: next, group });
            }
          }
        }

        finish();
      }

      setTimeout(stepChunk, 0);
    });

    return { promise, cancel };
  }

  // 生成确定性分步解题提示（仅在条件足以推出结论时给出）
  function buildGuidedHints(cfg) {
    const { conflict, total } = prepareSearch(cfg);
    if (conflict) return [{
      id: 'conflict',
      title: '先核对题目条件',
      prompt: '请先解决下方问题，再继续推理。',
      body: conflict,
      highlightType: 'none',
    }];
    const { dims, activeViews, views, grayEnabled, fullCuboid } = cfg;
    const { w, d, h } = dims;
    const hints = [];

    // Step 1: 检查顶层锁定（z = h - 1）
    if (h >= 2) {
      const topMask = new Uint8Array(w * d);
      topMask.fill(1); // 1 = possible, 0 = definitely empty
      let hasTopEvidence = false;

      for (const viewId of activeViews) {
        const def = VIEW_DEFS[viewId];
        const grid = views[viewId];
        if (!grid) continue;
        if (viewId === 'front' || viewId === 'back') {
          hasTopEvidence = true;
          const { cols } = def.size(w, d, h);
          for (let c = 0; c < cols; c++) {
            const x = viewId === 'front' ? c : (w - 1 - c);
            const v = grid[0]?.[c] ?? CELL.UNKNOWN;
            if (v === CELL.EMPTY) {
              for (let y = 0; y < d; y++) topMask[y * w + x] = 0;
            }
          }
        } else if (viewId === 'left' || viewId === 'right') {
          hasTopEvidence = true;
          const { cols } = def.size(w, d, h);
          for (let c = 0; c < cols; c++) {
            const y = viewId === 'left' ? (d - 1 - c) : c;
            const v = grid[0]?.[c] ?? CELL.UNKNOWN;
            if (v === CELL.EMPTY) {
              for (let x = 0; x < w; x++) topMask[y * w + x] = 0;
            }
          }
        }
      }

      const topSlots = [];
      for (let y = 0; y < d; y++) {
        for (let x = 0; x < w; x++) {
          if (topMask[y * w + x]) topSlots.push([x, y, h - 1]);
        }
      }

      // Check if every non-empty row/col on top has a single guaranteed slot
      // prepareSearch 已检查首块颜色冲突；按坐标去掉由两张视图重复锁定的格子。
      const uniqueExact = new Map();
      for (const viewId of activeViews) {
        const grid = views[viewId];
        if (!grid || (viewId !== 'front' && viewId !== 'back' && viewId !== 'left' && viewId !== 'right')) continue;
        const def = VIEW_DEFS[viewId];
        const { cols } = def.size(w, d, h);
        for (let c = 0; c < cols; c++) {
          const v = grid[0]?.[c] ?? CELL.UNKNOWN;
          if (v <= 0) continue;
          const ray = def.ray(w, d, h, 0, c);
          const avail = ray.filter(([x, y]) => topMask[y * w + x]);
          if (avail.length === 1) {
            const key = avail[0].join(',');
            uniqueExact.set(key, v);
          }
        }
      }

      if (hasTopEvidence && topSlots.length > 0 && topSlots.length < w * d) {
        const exactCount = uniqueExact.size;
        const colorName = v => v === CELL.WHITE ? '白' : v === CELL.BLACK ? '黑' : '灰';
        let body = `综合侧视/主视最高一层的空格，顶层最多只能落在 ${topSlots.length} 个位置`;
        if (exactCount === topSlots.length && exactCount > 0) {
          const desc = Array.from(uniqueExact.values(), colorName).join('、');
          body = `根据已知视图，顶层正好有 ${exactCount} 块（${desc}）。`;
        } else if (exactCount > 0) {
          body += `，其中 ${exactCount} 格的颜色和位置可以直接确定。`;
        } else {
          body += `。`;
        }

        hints.push({
          id: 'top-layer',
          title: '第一步 · 看顶层',
          prompt: '找出最高一行的空格，看看顶层还剩哪些位置可以放方块。',
          body,
          highlightType: 'layer-top',
          cells: topSlots,
        });

        // Step 2: 剩余容量分析（需要给定总块数且顶层数量已锁定）
        if (total !== null && !fullCuboid) {
          const lowerVol = w * d * (h - 1);
          const minTop = exactCount > 0 ? exactCount : 0;
          const maxTop = topSlots.length;
          if (minTop === maxTop) {
            const remBlocks = total - maxTop;
            const remEmpty = lowerVol - remBlocks;
            if (remBlocks >= 0 && remEmpty >= 0) {
              hints.push({
                id: 'remaining-cap',
                title: '第二步 · 算剩余空位',
                prompt: `已知总块数 ${total}，顶层已锁定 ${maxTop} 块，下面 ${h - 1} 层（共 ${lowerVol} 位）还剩几个空位？`,
                body: `${total} − ${maxTop} = ${remBlocks} 块放在下面 ${h - 1} 层。这几层共有 ${lowerVol} 个位置，只能空 ${remEmpty} 个。`,
                highlightType: 'lower-layers',
                remEmpty,
                lowerVol,
                remBlocks,
              });

              // Step 3: 回看俯视图最多缺格
              if (!activeViews.includes('top') && !activeViews.includes('bottom')) {
                const maxEmptyTopCols = Math.floor(remEmpty / (h - 1));
                const emptyColsDesc = maxEmptyTopCols === 0
                  ? '俯视图里不可能出现空位（必须满格）'
                  : `俯视图里一个真正的空位意味着整根竖列都空，至少占掉下面 ${h - 1} 层的 ${h - 1} 个空位，因此俯视图最多缺 ${maxEmptyTopCols} 格`;
                hints.push({
                  id: 'column-empty',
                  title: '第三步 · 判断俯视图最多能缺几格',
                  prompt: `下面 ${h - 1} 层最多只有 ${remEmpty} 个空位，俯视图最多可能空几格？`,
                  body: `${emptyColsDesc}。排除空位数超标的选项后，再逐格核对各列最上方能看到的颜色。`,
                  highlightType: 'columns',
                  maxEmptyTopCols,
                });
              }
            }
          }
        }
      }
    }

    // 全部已知视图都看不到某种颜色时，该色不能占据任一观察面最靠近人的一格。
    if (hints.length === 0) {
      const { req } = extractExactCounts(cfg);
      for (const color of [CELL.BLACK, CELL.WHITE, CELL.GRAY]) {
        if (req[color] !== 1) continue;
        if (!activeViews.every(id => views[id].every(row => row.every(v => v > 0 && v !== color)))) continue;
        const hidden = new Set(Array.from({ length: w * d * h }, (_, i) => i));
        for (const id of activeViews) {
          for (const ray of buildViewRays(w, d, h, id).rays) hidden.delete(ray.indices[0]);
        }
        if (hidden.size !== 1) continue;
        const coords = indexToCoord(hidden.values().next().value, w, d);
        const name = voxelName(...coords, w, d, h);
        const label = { [CELL.BLACK]: '黑', [CELL.WHITE]: '白', [CELL.GRAY]: '灰' }[color];
        hints.push({
          id: 'hidden-color',
          title: `找出藏住的${label}块`,
          prompt: `题目给了 1 块${label}块，为什么从这些方向都看不到它？`,
          body: `把每张视图中最靠近观察者的一排方块排除掉，只有「${name}」能藏住${label}块。再想想，哪些位置必须有方块挡住它？`,
          highlightType: 'none',
        });
      }
    }

    // 兜底提示：单色最少块数约束
    if (hints.length === 0) {
      const notes = [];
      for (const viewId of activeViews) {
        const grid = views[viewId];
        if (!grid) continue;
        const def = VIEW_DEFS[viewId];
        let b = 0, wt = 0, g = 0;
        for (const row of grid) {
          for (const v of row) {
            if (v === CELL.BLACK) b++;
            else if (v === CELL.WHITE) wt++;
            else if (v === CELL.GRAY) g++;
          }
        }
        if (b > 0 || wt > 0 || g > 0) {
          const parts = [];
          if (wt > 0) parts.push(`白≥${wt}`);
          if (b > 0) parts.push(`黑≥${b}`);
          if (grayEnabled && g > 0) parts.push(`灰≥${g}`);
          notes.push(`${def.name}（${parts.join('，')}）`);
        }
      }
      if (notes.length > 0) {
        hints.push({
          id: 'color-floor',
          title: '核对各色最少数量',
          prompt: '同一张视图中不同格子的视线互不相交，先数一数每种颜色至少需要几块。',
          body: `${notes.join('，')}。分别看每种颜色在哪张图里出现最多，实际块数至少要达到这个数。若题目刚好只给这么多块，那张图中就能看到这一色的全部方块。`,
          highlightType: 'none',
        });
      }
    }

    if (hints.length === 0) {
      hints.push({
        id: 'general',
        title: '推理建议',
        prompt: '试试先从「空位 ×」入手，排除整条视线。',
        body: '每个「×」都能排除整条视线上的位置。先把各张图能排除的位置都划掉，再结合总块数和颜色，找每条视线上最先看到的方块。',
        highlightType: 'none',
      });
    }

    return hints;
  }

  global.SpatialSolver = {
    missingViewFor,
    diagnosePrecheck,
    verifyModel,
    solveAsync,
    buildGuidedHints,
    buildViewRays,
  };
})(typeof window !== 'undefined' ? window : globalThis);
