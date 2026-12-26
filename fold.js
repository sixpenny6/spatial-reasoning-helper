/* 反向折叠。颜色固定在立体的外表面，换排法、基准面或旋转纸张时无需重画。 */
(function (global) {
  'use strict';
  const { CELL, VoxelModel } = global.SpatialCore;
  const { FACE_ORDER, FACE_BASES, getPresetsForModel, buildNet, orientationTransform } = global.SpatialUnfold;
  const SYMBOL_TYPES = ['arrow', 'triangle', 'circle', 'square', 'half'];

  function isPaperBox({w, d, h}) {
    return w === 1 && d === 1 && h === 1;
  }

  function validSymbol(type, turn) {
    return SYMBOL_TYPES.includes(type) && Number.isInteger(turn) && turn >= 0 && turn < 4;
  }

  // 面本身的“右”在纸上指向右、下、左、上，分别对应顺时针 0、1、2、3 个直角。
  function sheetTurn({faceId, u, v}) {
    const right = FACE_BASES[faceId].u;
    return [u, v, u.map(x => -x), v.map(x => -x)]
      .findIndex(dir => dir.every((x,i) => x === right[i]));
  }

  // 用户按纸面方向盖章，草稿按立体面方向记录。写入时保留撤销栈中的旧对象。
  function stamp(fold, face, type, turn = 0) {
    if (!isPaperBox(fold) || !FACE_ORDER.includes(face?.faceId)) return false;
    const id = face.faceId;
    const prev = fold.symbols?.[id];
    if (type === null) {
      if (!prev) return false;
      fold.symbols = {...fold.symbols};
      delete fold.symbols[id];
    } else {
      if (!validSymbol(type, turn)) return false;
      const storedTurn = (turn - sheetTurn(face) + 4) % 4;
      if (prev?.type === type && prev.turn === storedTurn) return false;
      fold.symbols = {...fold.symbols, [id]:{type, turn:storedTurn}};
    }
    return true;
  }

  function validSize(w, d, h) {
    return [w, d, h].every(v => Number.isInteger(v) && v >= 1 && v <= 5);
  }

  function create(w = 2, d = 2, h = 2) {
    if (!validSize(w, d, h)) throw Error('折叠模型的宽、深、高应为 1 至 5 的整数');
    return {
      w, d, h, presetId: getPresetsForModel(w, d, h)[0].id,
      baseFaceId: 'F', baseRotSteps: 0, globalRotSteps: 0, colors: {},
    };
  }

  // 只有一层时，同一块可能同时露出一对相反的面。
  function outerFaces({w, d, h}, point) {
    const dims = [w, d, h];
    if (point.length !== 3 || point.some((v, i) => !Number.isInteger(v) || v < 0 || v >= dims[i])) return [];
    return FACE_ORDER.filter(id => FACE_BASES[id].n.every((v, i) =>
      v === 0 || point[i] === (v > 0 ? dims[i] - 1 : 0)
    ));
  }

  function isRecord(obj) {
    return !!obj && typeof obj === 'object' &&
      [Object.prototype, null].includes(Object.getPrototypeOf(obj));
  }

  function restore(data) {
    if (!isRecord(data)) throw Error('折叠草图格式不正确');
    const {w, d, h, presetId, baseFaceId, baseRotSteps, globalRotSteps, colors} = data;
    if (!validSize(w, d, h) || !getPresetsForModel(w, d, h).some(p => p.id === presetId) ||
        !FACE_ORDER.includes(baseFaceId) ||
        ![baseRotSteps, globalRotSteps].every(n => Number.isInteger(n) && n >= 0 && n <= 3) ||
        !isRecord(colors)) throw Error('折叠草图的尺寸或排法不正确');
    const fold = {w, d, h, presetId, baseFaceId, baseRotSteps, globalRotSteps, colors: {}};
    for (const [key, val] of Object.entries(colors)) {
      if (!/^[FBLRUD]:[0-4],[0-4],[0-4]$/.test(key) ||
          !outerFaces(fold, key.slice(2).split(',').map(Number)).includes(key[0]) ||
          ![CELL.BLACK, CELL.GRAY].includes(val)) throw Error('折叠草图的面格或颜色不正确');
      fold.colors[key] = val;
    }
    if (data.symbols !== undefined) {
      if (!isRecord(data.symbols)) throw Error('纸盒图案格式不正确');
      fold.symbols = {};
      for (const [id, symbol] of Object.entries(data.symbols)) {
        if (!isPaperBox(fold) || !FACE_ORDER.includes(id) || !isRecord(symbol) ||
            !validSymbol(symbol.type, symbol.turn)) throw Error('纸盒图案或朝向不正确');
        fold.symbols[id] = {type:symbol.type, turn:symbol.turn};
      }
    }
    return fold;
  }

  function build(fold) {
    const {w, d, h, presetId, baseFaceId, baseRotSteps, globalRotSteps, colors} = fold;
    const model = new VoxelModel(w, d, h);
    model.fill(CELL.WHITE);
    const net = buildNet(model, presetId, baseFaceId, globalRotSteps, baseRotSteps);
    if (isPaperBox(fold) && fold.symbols) {
      for (const face of net.faces) {
        const symbol = fold.symbols[face.faceId];
        if (symbol) face.symbol = {type:symbol.type, turn:(symbol.turn + sheetTurn(face)) % 4};
      }
    }
    const conflicts = new Set();
    for (const [key, cells] of net.voxelToCells) {
      for (const cell of cells) {
        cell.faceKey = cell.faceId + ':' + key;
        cell.val = colors[cell.faceKey] ?? CELL.WHITE;
      }
      // 纸面可以自由绘画。仅在转为整块同色的手搭模型时才需要检查色差。
      const first = cells[0];
      if (cells.every(c => c.val === first.val)) model.set(first.vx, first.vy, first.vz, first.val);
      else conflicts.add(key);
    }
    return {model, net, conflicts};
  }

  function paint(fold, cell, val, linked = false) {
    if (![CELL.WHITE, CELL.BLACK, CELL.GRAY].includes(val)) return false;
    const point = [cell.vx, cell.vy, cell.vz];
    const faces = outerFaces(fold, point);
    if (!faces.includes(cell.faceId)) return false;
    let changed = false;
    for (const face of linked ? faces : [cell.faceId]) {
      const key = face + ':' + point.join(',');
      if ((fold.colors[key] ?? CELL.WHITE) === val) continue;
      if (val === CELL.WHITE) delete fold.colors[key];
      else fold.colors[key] = val;
      changed = true;
    }
    return changed;
  }

  function reorient(fold, w, d, h) {
    if (!validSize(w, d, h)) return null;
    const transform = orientationTransform(fold, w, d, h);
    if (!transform) return null;
    // 沿用六面展开的真实旋转。方向向量只受旋转影响，减去平移量即可。
    const origin = transform([0, 0, 0]);
    const faceMap = {};
    for (const id of FACE_ORDER) {
      const tip = transform(FACE_BASES[id].n);
      faceMap[id] = FACE_ORDER.find(next => FACE_BASES[next].n.every((v, i) => v === tip[i] - origin[i]));
    }
    const colors = {};
    for (const [key, val] of Object.entries(fold.colors)) {
      const point = transform(key.slice(2).split(',').map(Number));
      colors[faceMap[key[0]] + ':' + point.join(',')] = val;
    }
    return {...fold, w, d, h, colors};
  }

  global.SpatialFold = { create, restore, build, paint, stamp, reorient, isPaperBox };
})(typeof window !== 'undefined' ? window : globalThis);
