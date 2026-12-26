/* The question and the editable model are separate. Persist source data, never a search verdict. */
(function (global) {
  'use strict';
  const { VoxelModel, VIEW_ORDER, VIEW_DEFS, makeGrid, cloneGrid } = global.SpatialCore;
  const lessons = {
    build: [
      ['#layerGrid button:first-child', '点橙框里的上格，放下一个黑块。上方是后排。', 'back', '后排放好了。'],
      ['#layerGrid button:last-child', '点分层网格的下格，在它前面再放一块。', 'front', '前后各有一块了。'],
      ['#layerGrid button:last-child', '再点一次下格，把前面的黑块变白。', 'white', '从正面看，白块会挡住后面的黑块。'],
      ['#buildOrthoViews .ortho-card:first-child button', '点主视图里唯一的白格，查看从前往后的顺序。', 'blocked', '看底部的顺序，前白挡住后黑。试着拖动模型，从侧面看。']
    ],
    solve: [
      ['#solveViewEditors', '看主视图和左视图，两张图都只看到白色。实际有 2 白 1 黑，猜猜黑块藏在哪个角。', null],
      ['#btnRunSolve', '点「开始反推」，看看有没有符合条件的摆法。', 'solved', '右前和左后两块白色正好挡住右后的黑块。'],
      ['#btnEnumGroupModels', '点「查看同组其他摆法」，确认这一张俯视图背后有几种模型。', 'group', '本题只有一种摆法。其他题里，一张俯视图也可能对应多个模型。'],
      ['[data-cam="top"]', '点画布上方的「上」，把模型和右侧的俯视图对照。', 'camera-top', '从上往下看，右后是黑色，左前是空位。']
    ],
    fold: [
      ['#foldThumbs', '选一张不同的展开图。蓝色标出基准面。', 'fold-layout', '排法选好了。现在可以按题目给六个面上色。'],
      ['#foldGrid', '点展开图上的一个白格，把它涂黑。', 'fold-paint', '这一格属于一个面。同一角块的其他面可以单独涂色。'],
      ['#foldGenerate', '点「生成立体图」，看六个面沿蓝色虚线折起。', 'fold-generate', '注意连在侧面的那一片。侧面转动时，它也跟着移动。'],
      ['#foldPlayer', '拖动折叠进度条，停在一半看看。', 'fold-scrub', '可以往回拖，也能暂停后旋转模型，换个方向看折痕。'],
      ['.canvas-stage', '点立体图上的一个小格，看展开图上哪一格亮起。', 'fold-locate', '蓝框标出同一格。整块都是一种颜色的题，也可以开启「同块联涂」。']
    ],
    unfold: [
      ['#netStage', '左前顶角已选中。找一找展开图上同时亮起的 3 格，它们属于同一个方块。', null],
      ['.canvas-stage', '点立体图中间一层的任意方块，观察展开图的蓝框。', 'net-2', '长棱中段只露出两个面，所以联动 2 格。'],
      ['#netThumbGrid', '在「展开排法」中选另一种排法，观察蓝框怎样移动。', 'layout', '剪开的位置变了，同一方块露出的面仍然相同。'],
      ['#btnRotateNet', '点「旋转 90°」转动整张平面图。', 'rotate', '相同字母表示折回后重合的边。把鼠标移到字母上，就能看见配对。']
    ]
  };

  function pack(state) {
    const s = state.solve;
    const { presetId, baseFaceId, baseRotSteps, globalRotSteps, showCreases, showFaceLabels,
            showEdgePairs, showCornerIds } = state.unfold;
    return {
      version:1, mode:state.mode, model:state.buildModel.toJSON(),
      gray:state.grayEnabled, currentLayer:state.currentLayer, all:state.showAllSixViews,
      fold:state.fold && global.SpatialFold.restore(state.fold),
      foldLinked:state.foldUI?.linked, foldLabels:state.foldUI?.labels,
      unfold:{presetId, baseFaceId, baseRotSteps, globalRotSteps, showCreases, showFaceLabels, showEdgePairs, showCornerIds},
      question:{
        dims:{...s.dims}, activeViews:[...s.activeViews], counts:{...s.counts},
        views:Object.fromEntries(VIEW_ORDER.map(id => [id,cloneGrid(s.views[id])])),
        support:s.support, connected:s.connected, fullCuboid:s.fullCuboid,
        fixedVoxels:s.fixedVoxels.map(voxel => ({...voxel})),
        candidateGrid:s.candidateGrid && cloneGrid(s.candidateGrid),
        candidateExpanded:s.candidateExpanded,
        candidateDemo:s.candidateDemo && cloneGrid(s.candidateDemo),
      }
    };
  }
  function validDims({w,d,h}) {return [w,d,h].every(n => Number.isInteger(n) && n>0 && n<=5);}
  function loadQuestion(s, question) {
    const {w,d,h} = question.dims;
    if (!validDims(question.dims)) throw Error('尺寸不正确');
    s.dims = {w,d,h};
    s.activeViews = [...new Set(question.activeViews.filter(id=>VIEW_ORDER.includes(id)))];
    const grid = (id, data) => {
      const {rows, cols} = VIEW_DEFS[id].size(w,d,h);
      if (!data) return makeGrid(rows,cols);
      if (!Array.isArray(data) || data.length !== rows ||
          data.some(r => !Array.isArray(r) || r.length !== cols || r.some(v => ![-1,0,1,2,3].includes(v)))) {
        throw Error('视图数据不正确');
      }
      return cloneGrid(data);
    };
    for (const id of VIEW_ORDER) s.views[id] = grid(id,question.views[id]);
    for (const k of Object.keys(s.counts)) {
      const n = question.counts?.[k];
      s.counts[k] = Number.isFinite(n) ? n : null;
    }
    for (const k of ['support','connected','fullCuboid','candidateExpanded']) s[k] = !!question[k];
    const locks = question.fixedVoxels ?? [];
    if (!Array.isArray(locks) || locks.length > w*d*h ||
        locks.some(v => !v || ![v.x,v.y,v.z].every(Number.isInteger) ||
          v.x<0 || v.x>=w || v.y<0 || v.y>=d || v.z<0 || v.z>=h || ![1,2,3].includes(v.val))) {
      throw Error('锁定的方块数据不正确');
    }
    s.fixedVoxels = locks.map(({x,y,z,val}) => ({x,y,z,val}));
    s.candidateGrid = s.candidateDemo = null;
    const missing = global.SpatialSolver.missingViewFor(s.activeViews);
    if (missing) {
      s.candidateGrid = grid(missing,question.candidateGrid);
      if (question.candidateDemo) s.candidateDemo = grid(missing,question.candidateDemo);
    }
    s.display = new VoxelModel(w,d,h);
  }
  function restore(target, data) {
    const m = data.model;
    if (data.version !== 1 || !validDims(m) || !Array.isArray(m.cells) ||
        m.cells.length !== m.w*m.d*m.h || !m.cells.every(v=>[0,1,2,3].includes(v))) throw Error('存档不正确');
    target.buildModel = VoxelModel.fromJSON(m);
    target.history.reset(target.buildModel);
    target.grayEnabled = !!data.gray || m.cells.includes(3);
    target.currentLayer = Math.min(Math.max(0, data.currentLayer | 0), m.h-1);
    target.showAllSixViews = !!data.all;
    const u = data.unfold || {};
    for (const k of ['showFaceLabels','showCreases','showEdgePairs','showCornerIds']) {
      if (typeof u[k] === 'boolean') target.unfold[k] = u[k];
    }
    if (global.SpatialUnfold.FACE_ORDER.includes(u.baseFaceId)) target.unfold.baseFaceId = u.baseFaceId;
    if (typeof u.presetId === 'string') target.unfold.presetId = u.presetId;
    for (const k of ['baseRotSteps','globalRotSteps']) target.unfold[k] = u[k]&3;
    loadQuestion(target.solve,data.question);
    target.mode = ['build','solve','unfold'].includes(data.mode) ? data.mode : 'build';
    if (data.fold) {
      target.fold = global.SpatialFold.restore(data.fold);
      if (Object.values(target.fold.colors).includes(global.SpatialCore.CELL.GRAY)) target.grayEnabled = true;
      if (target.foldUI) {
        target.foldUI.linked = data.foldLinked === true;
        target.foldUI.labels = data.foldLabels !== false;
      }
      if (data.mode === 'fold') target.mode = 'fold';
    }
  }
  global.SpatialWorkspace = {lessons, pack, restore, loadQuestion};
})(typeof window !== 'undefined' ? window : globalThis);
