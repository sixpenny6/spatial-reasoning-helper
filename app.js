/*
 * 行测立体图形理解助手 — 主应用控制器
 */
(function () {
  'use strict';

  const {
    CELL,
    CELL_META,
    VIEW_DEFS,
    VIEW_ORDER,
    voxelName,
    VoxelModel,
    UndoHistory,
    makeGrid,
    cloneGrid,
    PRESETS,
  } = window.SpatialCore;

  const {
    missingViewFor,
    verifyModel,
    solveAsync,
    buildGuidedHints,
  } = window.SpatialSolver;

  const {
    FACE_ORDER,
    getPresetsForModel,
    buildNet,
    verifyNet,
  } = window.SpatialUnfold;

  const { Viewport3D } = window.SpatialRenderer3D;
  const conflictUI = window.SpatialConflictUI;

  // =========================================================
  // Shared Application State
  // =========================================================
  function initialState() { return {
    mode: 'build', // 'build' | 'solve' | 'unfold' | 'fold'
    grayEnabled: false,
    buildModel: new VoxelModel(3, 3, 3),
    fold: SpatialFold.create(),
    foldUI: SpatialFoldEditor.initialUI(),
    get model() {
      if (this.mode === 'fold') return this.foldUI.result.model;
      return this.mode === 'solve' ? this.solve.display : this.buildModel;
    },
    set model(value) {
      if (this.mode === 'solve') this.solve.display = value;
      else this.buildModel = value;
    },
    history: new UndoHistory(60),

    // Build mode state
    buildBrush: 'cycle', // 'cycle' | '0' | '1' | '2' | '3' | 'inspect'
    currentLayer: 0,
    highlightOnlyLayer: false,
    showAllSixViews: false,
    selectedVoxel: null, // "x,y,z"
    activeRay: null,     // { viewId, r, c }

    // Solve mode state
    solve: {
      dims: { w: 3, d: 3, h: 3 },
      activeViews: ['front', 'left'],
      views: {
        front: makeGrid(3, 3, CELL.UNKNOWN),
        back: makeGrid(3, 3, CELL.UNKNOWN),
        left: makeGrid(3, 3, CELL.UNKNOWN),
        right: makeGrid(3, 3, CELL.UNKNOWN),
        top: makeGrid(3, 3, CELL.UNKNOWN),
        bottom: makeGrid(3, 3, CELL.UNKNOWN),
      },
      brush: 'cycle',
      counts: { total: null, white: null, black: null, gray: null },
      support: false,
      connected: false,
      fullCuboid: false,

      display: new VoxelModel(3, 3, 3),
      hasPreview: false,
      fixedVoxels: [],
      running: false,
      cancelFn: null,
      result: null,
      selectedGroupIdx: -1,
      selectedModelIdx: -1,
      groupModels: null,     // models inside currently expanded group
      selectedGroupModelIdx: -1,
      prevDisplayedModel: null,

      // Candidate 3rd view verification
      candidateExpanded: false,
      candidateGrid: null,
      candidateDemo: null,
      candidateDirty: false,
      candidateOutcome: null,

      // Hints
      hints: [],
      revealedHints: 0,
      activeHintIdx: -1,
    },

    // Unfold mode state
    unfold: {
      presetId: 'cuboid-offset',
      baseFaceId: 'F',
      baseRotSteps: 0,
      globalRotSteps: 0,
      showFaceLabels: true,
      showCreases: true,
      showEdgePairs: true,
      showCornerIds: false,
      selectedVoxelKey: null,
      hoverEdgeId: null,
      net: null,
    },
  }; }
  let state = initialState();
  state.history.reset(state.model);
  let tour = null;
  let activity = 0;
  let initializing = true;
  let activeExample = false;
  let protectBackup = false;
  const library = window.SpatialLibrary;

  // =========================================================
  // DOM Helpers
  // =========================================================
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  let toastTimer = null;
  function showToast(msg, ms = 2400) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
  }

  function cellCssClass(val) {
    if (val === CELL.WHITE) return 'v-white';
    if (val === CELL.BLACK) return 'v-black';
    if (val === CELL.GRAY) return 'v-gray';
    if (val === CELL.EMPTY) return 'v-empty';
    return 'v-unknown';
  }

  function cellText(val, showEmptyCross = false) {
    if (val === CELL.UNKNOWN) return '?';
    if (val === CELL.EMPTY) return showEmptyCross ? '×' : '';
    if (val === CELL.GRAY) return '灰';
    return '';
  }

  function nextBuildCycle(val) {
    if (val === CELL.EMPTY) return CELL.BLACK;
    if (val === CELL.BLACK) return CELL.WHITE;
    if (val === CELL.WHITE) return state.grayEnabled ? CELL.GRAY : CELL.EMPTY;
    return CELL.EMPTY;
  }

  function nextSolveCycle(val) {
    const order = state.grayEnabled
      ? [CELL.UNKNOWN, CELL.WHITE, CELL.BLACK, CELL.GRAY, CELL.EMPTY]
      : [CELL.UNKNOWN, CELL.WHITE, CELL.BLACK, CELL.EMPTY];
    const idx = order.indexOf(val);
    return order[(idx + 1) % order.length];
  }

  // =========================================================
  // Initialize 3D Viewport
  // =========================================================
  const viewport = new Viewport3D($('#canvas3d'), {
    onClick: handleCanvasClick,
    onZoomChange: updateZoom,
    onCameraChange: () => {
      if (viewport.options.activePresetView === null) $$('.cam-btn').forEach(b => b.classList.remove('active'));
    },
    onClickEmpty: () => {
      if (state.mode === 'fold') return foldEditor.select(null);
      if (state.activeRay || state.selectedVoxel || state.unfold.selectedVoxelKey) {
        clearHighlights();
      }
    },
  });

  window.addEventListener('resize', () => viewport.resize());
  new ResizeObserver(() => viewport.resize()).observe($('.canvas-stage'));
  function updateZoom(factor) {
    $('#zoomFit').textContent = Math.round(factor * 100) + '%';
    $('#zoomOut').disabled = factor <= 0.5;
    $('#zoomIn').disabled = factor >= 2;
  }
  function setCamera(cam) {
    if (state.mode === 'fold') {
      foldEditor.pause();
      // A side view of flat paper would be a single line.
      if (state.foldUI.result && state.foldUI.progress === 0 && cam !== 'iso') foldEditor.seek(1);
    }
    $$('#cameraSnaps .cam-btn').forEach(b => b.classList.toggle('active', b.dataset.cam === cam));
    if (cam === 'iso') viewport.setZoom(1);
    viewport.snapTo(cam);
    signalLesson('camera-' + cam);
  }

  function handleCanvasClick(hit) {
    const key = hit.key;
    if (state.mode === 'fold') {
      foldEditor.select(hit.faceKey);
      if (hit.faceKey) signalLesson('fold-locate');
      return;
    }
    if (tour?.mode === 'build') {
      applyBuildCell(hit.x, hit.y, hit.z);
      refreshBuildUI();
      return;
    }
    if (state.mode === 'build') {
      if (state.buildBrush === 'inspect') {
        state.activeRay = null;
        state.selectedVoxel = state.selectedVoxel === key ? null : key;
        syncViewportHighlights();
        renderInspector();
        return;
      }
      let nextVal;
      if (state.buildBrush === 'cycle') nextVal = nextBuildCycle(state.model.get(hit.x, hit.y, hit.z));
      else nextVal = Number(state.buildBrush);

      state.model.set(hit.x, hit.y, hit.z, nextVal);
      state.history.push(state.model);
      state.activeRay = null;
      state.selectedVoxel = nextVal === CELL.EMPTY ? null : key;
      refreshBuildUI();
      return;
    }

    if (state.mode === 'unfold') {
      state.unfold.selectedVoxelKey = state.unfold.selectedVoxelKey === key ? null : key;
      signalLesson('net-' + (state.unfold.net.voxelToCells.get(key)?.length || 0));
      state.selectedVoxel = state.unfold.selectedVoxelKey;
      renderUnfoldNet();
      syncViewportHighlights();
      renderInspector();
      return;
    }

    // Solve mode: inspect clicked voxel visibility
    state.activeRay = null;
    state.selectedVoxel = state.selectedVoxel === key ? null : key;
    syncViewportHighlights();
    renderInspector();
  }

  function clearHighlights() {
    state.activeRay = null;
    state.selectedVoxel = null;
    state.solve.activeHintIdx = -1;
    state.unfold.selectedVoxelKey = null;
    viewport.setOptions({
      rayHighlight: null,
      selectedVoxel: null,
      hintHighlight: null,
      diffKeys: null,
    });
    if (state.mode === 'build') renderBuildOrthoViews();
    if (state.mode === 'unfold') renderUnfoldNet();
    if (state.mode === 'solve') renderHintsUI();
    renderInspector();
    updateClearBar();
  }

  function updateClearBar() {
    const bar = $('#clearHighlightBar');
    const lbl = $('#clearHighlightLabel');
    if (state.activeRay) {
      const def = VIEW_DEFS[state.activeRay.viewId];
      lbl.textContent = `高亮视线：${def.name} ${def.coordLabel(state.model.w, state.model.d, state.model.h, state.activeRay.r, state.activeRay.c)}`;
      bar.classList.remove('hidden');
    } else if (state.solve.activeHintIdx >= 0 && state.mode === 'solve') {
      const h = state.solve.hints[state.solve.activeHintIdx];
      lbl.textContent = `提示高亮：${h ? h.title : ''}`;
      bar.classList.remove('hidden');
    } else if (state.selectedVoxel) {
      const [x, y, z] = state.selectedVoxel.split(',').map(Number);
      lbl.textContent = `已选中：${voxelName(x, y, z, state.model.w, state.model.d, state.model.h)}`;
      bar.classList.remove('hidden');
    } else {
      bar.classList.add('hidden');
    }
  }

  function syncViewportHighlights() {
    renderStageHelp();
    const opts = {
      foldNet: state.mode === 'fold' ? state.foldUI.result.net : null,
      foldProgress: state.mode === 'fold' ? state.foldUI.progress : 1,
      faceColors: state.mode === 'fold' ? state.fold.colors : null,
      selectedFaceKey: state.mode === 'fold' ? state.foldUI.selected : null,
      selectedVoxel: state.selectedVoxel,
      rayHighlight: null,
      hintHighlight: null,
      diffKeys: null,
      sliceLayer: (state.mode === 'build' && state.highlightOnlyLayer) ? state.currentLayer : -1,
      highlightOnlyLayer: state.mode === 'build' && state.highlightOnlyLayer,
      voxelBadges: null,
    };

    if (state.activeRay && state.mode === 'build') {
      const info = state.model.inspectRay(state.activeRay.viewId, state.activeRay.r, state.activeRay.c);
      const occludedKeys = new Set(info.occluded.map(it => it.key));
      const emptyKeys = new Set(info.items.filter(it => it.val === CELL.EMPTY).map(it => it.key));
      const orderMap = new Map();
      for (const it of info.items) {
        if (it.val !== CELL.EMPTY) orderMap.set(it.key, { order: it.order, status: it.status });
      }
      opts.rayHighlight = {
        firstKey: info.first ? info.first.key : null,
        occludedKeys,
        emptyKeys,
        ordered: info.items,
        orderMap,
      };
    }

    if (state.mode === 'solve' && state.solve.activeHintIdx >= 0) {
      const hint = state.solve.hints[state.solve.activeHintIdx];
      if (hint && hint.highlightType !== 'none') {
        const cellSet = new Set();
        if (hint.highlightType === 'layer-top' && hint.cells) {
          hint.cells.forEach(([x, y, z]) => cellSet.add(`${x},${y},${z}`));
        } else if (hint.highlightType === 'columns') {
          for (let y = 0; y < state.model.d; y++) {
            for (let x = 0; x < state.model.w; x++) {
              let colEmpty = true;
              for (let z = 0; z < state.model.h; z++) {
                if (state.model.get(x, y, z) !== CELL.EMPTY) { colEmpty = false; break; }
              }
              if (colEmpty) {
                for (let z = 0; z < state.model.h; z++) cellSet.add(`${x},${y},${z}`);
              }
            }
          }
        }
        opts.hintHighlight = { type: hint.highlightType, cells: cellSet };
      }
    }

    if (state.mode === 'solve' && state.solve.prevDisplayedModel) {
      const diffs = state.model.diffPositions(state.solve.prevDisplayedModel);
      if (diffs.length > 0) {
        opts.diffKeys = new Set(diffs.map(d => d.key));
      }
    }

    if (state.mode === 'unfold' && state.unfold.showCornerIds) {
      const badges = new Map();
      const { w, d, h } = state.model;
      let idx = 1;
      for (const z of [0, h - 1]) {
        for (const y of [0, d - 1]) {
          for (const x of [0, w - 1]) {
            badges.set(`${x},${y},${z}`, String(idx++));
          }
        }
      }
      opts.voxelBadges = badges;
    }

    viewport.setOptions(opts);
    viewport.setModel(state.model);
    updateClearBar();
  }

  // =========================================================
  // Inspector Strip (Bottom of 3D Canvas)
  // =========================================================
  function renderInspector() {
    const strip = $('#inspectorStrip');
    if (state.mode === 'fold') {
      strip.textContent = foldEditor.inspector();
      return;
    }

    // Ray inspection
    if (state.activeRay && state.mode === 'build') {
      const info = state.model.inspectRay(state.activeRay.viewId, state.activeRay.r, state.activeRay.c);
      const header = info.first
        ? `<strong>${info.viewName} · ${info.coordLabel}</strong>：从近到远最先看到 <span style="color:var(--accent);font-weight:700">${info.first.name}（${CELL_META[info.first.val].label}）</span>${info.occluded.length > 0 ? `，挡住 ${info.occluded.length} 块` : '，后方无遮挡'}。`
        : `<strong>${info.viewName} · ${info.coordLabel}</strong>：整条视线为空，没有任何方块。`;

      const chips = info.items.map((it, i) => {
        const arrow = i > 0 ? '<span class="ray-arrow">→</span>' : '';
        const dot = it.val === CELL.EMPTY ? '' : `<span class="swatch-dot ${CELL_META[it.val].key}"></span>`;
        const tag = it.status === 'visible' ? '首见' : (it.status === 'occluded' ? '被挡' : '空');
        return `${arrow}<span class="ray-chip ${it.status}">${dot}${it.name} · ${tag}</span>`;
      }).join('');

      strip.innerHTML = `<div style="font-size:12px">${header}</div><div class="ray-strip">${chips}</div>`;
      return;
    }

    // Selected voxel inspection
    if (state.selectedVoxel) {
      const [x, y, z] = state.selectedVoxel.split(',').map(Number);
      const val = state.model.get(x, y, z);
      const vName = voxelName(x, y, z, state.model.w, state.model.d, state.model.h);

      if (state.mode === 'unfold' && state.unfold.net) {
        const linked = state.unfold.net.voxelToCells.get(state.selectedVoxel) || [];
        const faceList = linked.map(c => `${c.faceId}面(行${c.r + 1},列${c.c + 1})`).join('、');
        const kind = linked.length > 3 ? '多面外露' : linked.length === 3 ? '角块（3 面外露）' : (linked.length === 2 ? '棱块（2 面外露）' : (linked.length === 1 ? '面心块（1 面外露）' : '内部块（无外露面）'));
        strip.innerHTML = `<div style="font-size:12px"><strong>${vName}</strong>（${CELL_META[val].label}）· ${kind}：在展开图上联动 <strong>${linked.length}</strong> 格 → ${faceList || '无'}</div>`;
        return;
      }

      if (val === CELL.EMPTY) {
        strip.innerHTML = `<div class="inspector-empty">选中的位置 ${vName} 当前为空位。</div>`;
        return;
      }

      const vis = state.model.inspectVoxelVisibility(x, y, z);
      const chips = vis.map(v => {
        if (v.visible) {
          return `<span class="vis-chip seen">${v.viewName}可见</span>`;
        }
        return `<span class="vis-chip blocked">${v.viewName}被挡（${v.blocker ? v.blocker.name : ''}）</span>`;
      }).join('');
      strip.innerHTML = `<div style="font-size:12px"><strong>${vName}</strong>（${CELL_META[val].label}）各方向可见性：</div><div class="vis-chips">${chips}</div>`;
      return;
    }

    if (state.mode === 'build' && state.model.counts().total === 0) {
      strip.innerHTML = '<div class="inspector-empty">点一个格子放方块。第 1 层在最下面，网格下方是模型的前面。</div>';
      return;
    }

    if (state.mode === 'solve' && state.solve.prevDisplayedModel) {
      const diffs = state.model.diffPositions(state.solve.prevDisplayedModel);
      if (diffs.length > 0) {
        strip.innerHTML = `<div style="font-size:12px">与上一个模型相比，共有 <strong style="color:var(--rose)">${diffs.length}</strong> 个位置发生变化（已在三维图中用红框标出）：${diffs.slice(0, 6).map(d => voxelName(d.x, d.y, d.z, state.model.w, state.model.d, state.model.h)).join('、')}${diffs.length > 6 ? ' 等' : ''}。</div>`;
        return;
      }
    }

    if (currentProblem()) {
      strip.textContent = currentProblem() === state.solve.result
        ? '按题目核对后，点「开始反推」再算一次。'
        : '核对已知条件和候选图后，点「检验此选项」再试。';
      return;
    }
    const tips = {
      build: state.buildBrush === 'inspect' ? '点立体方块看哪些方向能看到它。点右侧投影格，查看谁挡住了谁。' : '点右侧视图格看遮挡。点模型会改色，只想观察请选「查看」。',
      solve: state.solve.hasPreview ? '这是当前选中的摆法。点击方块看可见方向，复制后可在手动搭建中试改。' : '反推只显示预览，手动搭建区的模型已保留。',
      unfold: '点模型或展开图中的方块，查看它的所有外露面。移到相同字母上查看配对边。'
    };
    strip.innerHTML = '<div class="inspector-empty">' + tips[state.mode] + '</div>';
  }

  // =========================================================
  // Mode Switching
  // =========================================================
  function switchMode(mode) {
    const changed = mode !== state.mode;
    if (tour && mode !== tour.mode) return;
    foldEditor.pause();
    if (changed && state.mode === 'solve' && state.solve.cancelFn) cancelSearch();
    if (changed && (['solve','fold'].includes(state.mode) || ['solve','fold'].includes(mode))) state.selectedVoxel = null;
    state.mode = mode;
    state.unfold.selectedVoxelKey = state.selectedVoxel;
    document.body.dataset.mode = mode;
    if (changed) {
      $$('.panel').forEach(panel => { panel.scrollTop = 0; });
      hideExampleNotice();
    }
    $$('.mode-tab').forEach(btn => {
      const active = btn.dataset.mode === mode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    $$('[data-mode-panel]').forEach(sec => {
      sec.classList.toggle('hidden', sec.dataset.modePanel !== mode);
    });

    if (changed) state.activeRay = null;
    if (mode === 'build') {
      refreshBuildUI();
    } else if (mode === 'solve') {
      refreshSolveUI();
    } else if (mode === 'unfold') {
      ensureValidUnfoldPreset();
      refreshUnfoldUI();
    } else if (mode === 'fold') {
      foldEditor.render();
    }
    syncViewportHighlights();
    renderInspector();
    viewport.resize();
    if (changed) saveDraft();
  }

  // =========================================================
  // Gray Mode Toggle
  // =========================================================
  function syncGrayUI() {
    $('#btnGrayToggle').classList.toggle('active', state.grayEnabled);
    $$('.gray-only').forEach(el => el.classList.toggle('hidden', !state.grayEnabled));
  }

  function setGrayEnabled(enabled) {
    if (!enabled && Object.values(state.fold.colors).includes(CELL.GRAY)) {
      showToast('折成立体里还有灰格，请先用白色或黑色覆盖。');
      return;
    }
    if (!enabled && state.grayEnabled && (state.buildModel.counts().gray ||
      Object.values(state.solve.views).some(grid => grid.some(row => row.includes(CELL.GRAY))) ||
      state.solve.candidateGrid?.some(row => row.includes(CELL.GRAY)) ||
      state.solve.fixedVoxels.some(v => v.val === CELL.GRAY))) {
      showToast('当前有灰块，请先清除灰色方块或灰色视图格。');
      return;
    }
    state.grayEnabled = enabled;
    syncGrayUI();
    if (!enabled) {
      if (state.buildBrush === '3') state.buildBrush = 'cycle';
      if (state.solve.brush === '3') state.solve.brush = 'cycle';
      state.solve.counts.gray = null;
      $('#cntGray').value = '';
    }
    updateBrushBars();
    if (state.mode === 'build') refreshBuildUI();
    invalidateQuestion();
    if (state.mode === 'solve') refreshSolveUI();
    if (state.mode === 'unfold') renderUnfoldNet();
    if (state.mode === 'fold') foldEditor.updateControls();
  }

  function updateBrushBars() {
    $$('#buildBrushBar .brush-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.brush === state.buildBrush);
    });
    $$('#solveBrushBar .brush-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.sbrush === state.solve.brush);
    });
  }

  // =========================================================
  // BUILD MODE
  // =========================================================
  function refreshBuildUI() {
    const m = state.model;
    $('#dimSummary').textContent = `${m.w}×${m.d}×${m.h}`;
    $('#dimW').value = m.w;
    $('#dimD').value = m.d;
    $('#dimH').value = m.h;
    if (state.currentLayer >= m.h) state.currentLayer = m.h - 1;

    $('#btnUndo').disabled = !state.history.canUndo();
    $('#btnRedo').disabled = !state.history.canRedo();

    renderLayerTabs();
    renderLayerGrid();
    renderBuildStats();
    renderBuildOrthoViews();
    syncViewportHighlights();
    renderInspector();
    saveDraft();
    if (tour) renderLesson();
  }

  function renderLayerTabs() {
    const wrap = $('#layerTabs');
    wrap.innerHTML = '';
    for (let z = 0; z < state.model.h; z++) {
      const btn = document.createElement('button');
      btn.className = `layer-tab ${z === state.currentLayer ? 'active' : ''}`;
      btn.textContent = `第 ${z + 1} 层`;
      btn.addEventListener('click', () => {
        state.currentLayer = z;
        saveDraft();
        renderLayerTabs();
        renderLayerGrid();
        syncViewportHighlights();
        if (tour) renderLesson();
      });
      wrap.appendChild(btn);
    }
  }

  let paintingBuild = false;
  window.addEventListener('pointerup', () => {
    paintingBuild = false;
    paintingSolve = false;
  });

  function applyBuildCell(x, y, z, btn) {
    if (tour?.mode === 'build') {
      const action = y === 1 ? 'back' : state.model.get(x,y,z) === CELL.EMPTY ? 'front' : 'white';
      if (!expectLesson(action)) {
        showToast(tour.done ? '点「下一步」继续。' : '请点橙框里的格子。', 1300);
        return;
      }
    }
    if (state.buildBrush === 'inspect') {
      state.activeRay = null;
      state.selectedVoxel = state.model.get(x,y,z) ? `${x},${y},${z}` : null;
      syncViewportHighlights();
      renderInspector();
      return;
    }
    const cur = state.model.get(x, y, z);
    const next = state.buildBrush === 'cycle' ? nextBuildCycle(cur) : Number(state.buildBrush);
    if (next === cur) return;
    state.model.set(x, y, z, next);
    state.selectedVoxel = null;
    if (tour?.mode === 'build' && state.model.w === 1 && state.model.d === 2) {
      if (state.model.get(0,1,0) === CELL.BLACK && y === 1) signalLesson('back');
      if (state.model.get(0,1,0) === CELL.BLACK && y === 0) signalLesson(next === CELL.WHITE ? 'white' : next === CELL.BLACK ? 'front' : '');
    }
    state.history.push(state.model);
    if (btn) {
      btn.className = `voxel-cell-btn ${cellCssClass(next)}`;
      btn.textContent = cellText(next, false);
    }
    $('#btnUndo').disabled = !state.history.canUndo();
    $('#btnRedo').disabled = !state.history.canRedo();
    renderBuildStats();
    renderBuildOrthoViews();
    syncViewportHighlights();
    renderInspector();
    saveDraft();
  }

  function renderLayerGrid() {
    const grid = $('#layerGrid');
    const { w, d } = state.model;
    const z = state.currentLayer;
    grid.style.gridTemplateColumns = `repeat(${w}, 36px)`;
    grid.innerHTML = '';

    // Row 0 = Back (y = d - 1), Row d-1 = Front (y = 0)
    for (let r = 0; r < d; r++) {
      const y = d - 1 - r;
      for (let x = 0; x < w; x++) {
        const val = state.model.get(x, y, z);
        const btn = document.createElement('button');
        btn.className = `voxel-cell-btn ${cellCssClass(val)}`;
        btn.textContent = cellText(val, false);
        btn.title = `${voxelName(x, y, z, w, d, state.model.h)}（单击或拖涂）`;
        btn.addEventListener('click', e => { if (e.detail === 0) applyBuildCell(x, y, z, btn); });
        btn.addEventListener('pointerdown', (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          paintingBuild = true;
          applyBuildCell(x, y, z, btn);
        });
        btn.addEventListener('pointerenter', () => {
          if (paintingBuild && state.buildBrush !== 'cycle' && state.buildBrush !== 'inspect') {
            applyBuildCell(x, y, z, btn);
          }
        });
        grid.appendChild(btn);
      }
    }
  }

  function renderBuildStats() {
    const c = state.model.counts();
    const box = $('#buildStats');
    const items = [
      { num: c.total, lbl: `总数 / ${c.volume}` },
      { num: c.white, lbl: '白块' },
      { num: c.black, lbl: '黑块' },
      state.grayEnabled ? { num: c.gray, lbl: '灰块' } : { num: c.empty, lbl: '空位' },
    ];
    box.innerHTML = items.map(it =>
      `<div class="stat-box"><div class="num">${it.num}</div><div class="lbl">${it.lbl}</div></div>`
    ).join('');
  }

  function renderBuildOrthoViews() {
    const container = $('#buildOrthoViews');
    container.classList.toggle('wide', Math.max(state.model.w,state.model.d) >= 4);
    const list = state.showAllSixViews ? VIEW_ORDER : ['front', 'left', 'top'];
    container.innerHTML = '';
    for (const viewId of list) {
      const def = VIEW_DEFS[viewId];
      const proj = state.model.projectView(viewId);
      const rows = proj.length;
      const cols = proj[0].length;

      const card = document.createElement('div');
      card.className = 'ortho-card';
      card.innerHTML = `
        <div class="ortho-title">${def.name}</div>
        <div class="ortho-frame">
          <span class="edge-label edge-top">${def.labels.top}</span>
          <span class="edge-label edge-bottom">${def.labels.bottom}</span>
          <span class="edge-label edge-left">${def.labels.left}</span>
          <span class="edge-label edge-right">${def.labels.right}</span>
          <div class="ortho-grid" style="grid-template-columns:repeat(${cols}, ${cols >= 4 ? 20 : 28}px)"></div>
        </div>
      `;
      const gridEl = card.querySelector('.ortho-grid');
      const cs = cols >= 4 ? 20 : 25;
      gridEl.style.gridTemplateColumns = `repeat(${cols}, ${cs}px)`;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const val = proj[r][c];
          const isActive = state.activeRay && state.activeRay.viewId === viewId && state.activeRay.r === r && state.activeRay.c === c;
          const cell = document.createElement('button');
          cell.className = `voxel-cell-btn ${cols >= 4 ? 'xs' : 'sm'} ${cellCssClass(val)} ${isActive ? 'active-cell' : ''}`;
          cell.textContent = cellText(val, false);
          cell.title = `${def.name} ${def.coordLabel(state.model.w, state.model.d, state.model.h, r, c)}（点击查看遮挡）`;
          cell.addEventListener('click', () => {
            if (tour?.mode === 'build' && (viewId !== 'front' || !expectLesson('blocked'))) {
              showToast(tour.done ? '可以继续下一步，或拖动模型观察。' : '请先点橙框里的格子。', 1300);
              return;
            }
            if (isActive) {
              state.activeRay = null;
            } else {
              state.selectedVoxel = null;
              state.activeRay = { viewId, r, c };
              if (state.model.inspectRay(viewId,r,c).occluded.length) signalLesson('blocked');
            }
            renderBuildOrthoViews();
            syncViewportHighlights();
            renderInspector();
          });
          gridEl.appendChild(cell);
        }
      }
      container.appendChild(card);
    }
  }

  function resizeModel(w, d, h) {
    w = Math.max(1, Math.min(5, w | 0));
    d = Math.max(1, Math.min(5, d | 0));
    h = Math.max(1, Math.min(5, h | 0));
    const copy = state.model.clone();
    copy.resize(w, d, h, true);
    if (!allowResize(copy)) { refreshBuildUI(); return; }
    state.model = copy;
    state.history.push(copy);
    state.activeRay = null;
    state.selectedVoxel = null;
    refreshBuildUI();
    renderInspector();
  }

  // =========================================================
  // SOLVE MODE
  // =========================================================
  function resizeSolveDims(w, d, h) {
    [w, d, h] = [w, d, h].map(n => Math.max(1, Math.min(5, n | 0)));
    const oldDims = state.solve.dims;
    if (oldDims.w === w && oldDims.d === d && oldDims.h === h) return refreshSolveUI();
    if (state.solve.fixedVoxels.length && !window.confirm('修改尺寸会解除原方块锁定。仍要修改尺寸吗？')) return refreshSolveUI();
    state.solve.fixedVoxels = [];
    state.solve.candidateDemo = null;
    state.solve.dims = { w, d, h };
    for (const vid of VIEW_ORDER) {
      const def = VIEW_DEFS[vid];
      const { cols, rows } = def.size(w, d, h);
      const next = makeGrid(rows, cols, CELL.UNKNOWN);
      const old = state.solve.views[vid];
      if (old) {
        for (let r = 0; r < Math.min(rows, old.length); r++) {
          for (let c = 0; c < Math.min(cols, old[0].length); c++) {
            // Align the cropped grid to the same physical bottom, front and left.
            const bottom = def.labels.bottom === '下' || def.labels.bottom === '前';
            const right = def.labels.right === '前' || def.labels.right === '左';
            next[bottom ? rows-1-r : r][right ? cols-1-c : c] =
              old[bottom ? old.length-1-r : r][right ? old[0].length-1-c : c];
          }
        }
      }
      state.solve.views[vid] = next;
    }
    state.solve.candidateGrid = null;
    invalidateQuestion();
    refreshSolveUI();
  }

  function getSolveConfig() {
    const s = state.solve;
    const views = {};
    for (const vid of s.activeViews) views[vid] = cloneGrid(s.views[vid]);
    return {
      dims: { ...s.dims },
      activeViews: s.activeViews.slice(),
      views,
      counts: {
        total: s.counts.total,
        white: s.counts.white,
        black: s.counts.black,
        gray: state.grayEnabled ? s.counts.gray : null,
      },
      grayEnabled: state.grayEnabled,
      support: s.support,
      connected: s.connected,
      fullCuboid: s.fullCuboid,
      fixedVoxels: s.fixedVoxels.slice(),
    };
  }

  function refreshSolveUI() {
    const s = state.solve;
    $('#solveW').value = s.dims.w;
    $('#solveD').value = s.dims.d;
    $('#solveH').value = s.dims.h;
    $('#activeViewCount').textContent = `已选 ${s.activeViews.length} 张`;

    $$('.solve-view-check').forEach(chk => {
      chk.checked = s.activeViews.includes(chk.value);
    });

    $('#cntTotal').value = s.counts.total ?? '';
    $('#cntWhite').value = s.counts.white ?? '';
    $('#cntBlack').value = s.counts.black ?? '';
    $('#cntGray').value = s.counts.gray ?? '';
    $('#optSupport').checked = s.support;
    $('#optConnected').checked = s.connected;
    $('#optFullCuboid').checked = s.fullCuboid;
    if (s.fullCuboid || s.support || s.connected) $('#structureOptions').open = true;

    renderSolveViewEditors();
    renderActiveConditions();
    renderHintsUI();
    renderCandidateCard();
    renderSolveResults();
  }

  let paintingSolve = false;

  function renderSolveViewEditors() {
    const wrap = $('#solveViewEditors');
    const s = state.solve;
    const { w, d, h } = s.dims;
    wrap.innerHTML = '';

    for (const vid of s.activeViews) {
      const def = VIEW_DEFS[vid];
      const grid = s.views[vid];
      const rows = grid.length;
      const cols = grid[0].length;

      const box = document.createElement('div');
      box.className = 'solve-editor-box';
      box.innerHTML = `
        <div class="ortho-title">${def.name}</div>
        <div class="ortho-frame">
          <span class="edge-label edge-top">${def.labels.top}</span>
          <span class="edge-label edge-bottom">${def.labels.bottom}</span>
          <span class="edge-label edge-left">${def.labels.left}</span>
          <span class="edge-label edge-right">${def.labels.right}</span>
          <div class="ortho-grid" style="grid-template-columns:repeat(${cols}, 28px)"></div>
        </div>
      `;
      const gridEl = box.querySelector('.ortho-grid');
      const cs = cols >= 4 ? 27 : 25;
      box.style.minWidth = (cols * (cs + 2) + 40) + 'px';
      gridEl.style.gridTemplateColumns = `repeat(${cols}, ${cs}px)`;
      const paintCell = (r, c, el) => {
        if (tour?.mode === 'solve') return;
        const cur = grid[r][c];
        const next = s.brush === 'cycle' ? nextSolveCycle(cur) : Number(s.brush);
        if (next === cur) return;
        grid[r][c] = next;
        el.className = `voxel-cell-btn sm ${cellCssClass(next)}`;
        el.textContent = cellText(next, true);
        invalidateQuestion();
      };

      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const val = grid[r][c];
          const cell = document.createElement('button');
          cell.className = `voxel-cell-btn sm ${cellCssClass(val)}`;
          cell.textContent = cellText(val, true);
          cell.title = `${def.name} ${def.coordLabel(w, d, h, r, c)}`;
          cell.dataset.clue = conflictUI.cellKey({viewId:vid,r,c});
          cell.addEventListener('click', e => { if (e.detail === 0) paintCell(r,c,cell); });
          cell.addEventListener('pointerdown', (e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            paintingSolve = true;
            paintCell(r, c, cell);
          });
          cell.addEventListener('pointerenter', () => {
            if (paintingSolve && s.brush !== 'cycle') paintCell(r, c, cell);
          });
          gridEl.appendChild(cell);
        }
      }
      wrap.appendChild(box);
    }
  }

  function renderActiveConditions() {
    const s = state.solve;
    const chips = [];
    chips.push(`尺寸 ${s.dims.w}×${s.dims.d}×${s.dims.h}`);
    chips.push(`视图 ${s.activeViews.map(v => VIEW_DEFS[v].name).join(' + ')}`);
    if (s.counts.total !== null) chips.push(`总数 ${s.counts.total}`);
    if (s.counts.white !== null) chips.push(`白 ${s.counts.white}`);
    if (s.counts.black !== null) chips.push(`黑 ${s.counts.black}`);
    if (state.grayEnabled && s.counts.gray !== null) chips.push(`灰 ${s.counts.gray}`);
    if (state.grayEnabled) chips.push('已启用灰色');
    if (s.support) chips.push('下方有支撑');
    if (s.connected) chips.push('面相连');
    if (s.fullCuboid) chips.push('完整长方体');
    if (s.fixedVoxels.length) chips.push('锁定 ' + s.fixedVoxels.length + ' 块');
    $('#unlockBlocks').classList.toggle('hidden', !s.fixedVoxels.length);
    $('#activeConditionChips').innerHTML = chips.map(c => `<span class="cond-chip">${c}</span>`).join('');
  }

  function renderHintsUI() {
    const s = state.solve;
    s.hints = buildGuidedHints(getSolveConfig());
    const content = $('#hintContent');
    const blocked = s.result?.conflict || s.hints[0]?.id === 'conflict';
    $('#btnNextHint').classList.toggle('hidden', !!blocked || !s.hints.length);
    if (blocked || !s.hints.length) {
      content.textContent = blocked ? '请先检查视图和数量是否一致。' : '先选择两张或三张图，再填写已知条件。';
      $('#btnClearHintHighlight').classList.add('hidden');
      return;
    }
    if (s.revealedHints === 0) {
      content.innerHTML = `<p class="hint-intro">有 ${s.hints.length} 步提示，点击逐步查看。</p>`;
      $('#btnNextHint').textContent = '显示提示';
      $('#btnNextHint').disabled = false;
      $('#btnClearHintHighlight').classList.add('hidden');
      return;
    }

    const shown = s.hints.slice(0, s.revealedHints);
    content.innerHTML = shown.map((h, i) => `
      <div class="hint-step ${i === s.activeHintIdx ? 'active-hint' : ''}" data-hint-idx="${i}" style="cursor:pointer">
        <strong>${h.title}</strong>
        <div class="hint-q">想一想：${h.prompt}</div>
        <div>${h.body}</div>
      </div>
    `).join('');

    content.querySelectorAll('.hint-step').forEach(el => {
      el.addEventListener('click', () => {
        s.activeHintIdx = Number(el.dataset.hintIdx);
        renderHintsUI();
        syncViewportHighlights();
      });
    });

    const more = s.revealedHints < s.hints.length;
    $('#btnNextHint').textContent = more ? `下一步提示（${s.revealedHints}/${s.hints.length}）` : '已显示全部提示';
    $('#btnNextHint').disabled = !more;
    $('#btnClearHintHighlight').classList.toggle('hidden', s.activeHintIdx < 0);
  }

  function renderCandidateCard() {
    const s = state.solve;
    const missingId = s.activeViews.length === 2 ? missingViewFor(s.activeViews) : null;
    const card = $('#candidateCard');
    if (!missingId) {
      card.classList.add('hidden');
      return;
    }
    card.classList.remove('hidden');
    const def = VIEW_DEFS[missingId];
    $('#candidateTitle').textContent = `检验候选${def.name}（直接当第 3 张图）`;
    $('#btnToggleCandidate').textContent = s.candidateExpanded ? '收起' : '展开';
    $('#candidateBody').classList.toggle('hidden', !s.candidateExpanded);
    $('#btnFillDemoCandidate').classList.toggle('hidden', !s.candidateDemo);

    const { cols, rows } = def.size(s.dims.w, s.dims.d, s.dims.h);
    if (!s.candidateGrid || s.candidateGrid.length !== rows || s.candidateGrid[0].length !== cols) {
      s.candidateGrid = makeGrid(rows, cols, CELL.UNKNOWN);
    }

    const wrap = $('#candidateEditorWrap');
    wrap.innerHTML = `
      <div class="solve-editor-box">
        <div class="ortho-title">${def.name}</div>
        <div class="ortho-frame">
          <span class="edge-label edge-top">${def.labels.top}</span>
          <span class="edge-label edge-bottom">${def.labels.bottom}</span>
          <span class="edge-label edge-left">${def.labels.left}</span>
          <span class="edge-label edge-right">${def.labels.right}</span>
          <div class="ortho-grid" style="grid-template-columns:repeat(${cols}, 28px)"></div>
        </div>
      </div>`;
    const gridEl = wrap.querySelector('.ortho-grid');
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const val = s.candidateGrid[r][c];
        const btn = document.createElement('button');
        btn.className = `voxel-cell-btn sm ${cellCssClass(val)}`;
        btn.textContent = cellText(val, true);
        btn.title = '候选' + def.name + ' ' + def.coordLabel(s.dims.w,s.dims.d,s.dims.h,r,c);
        btn.dataset.clue = conflictUI.cellKey({viewId:missingId,r,c});
        btn.addEventListener('click', () => {
          const next = s.brush === 'cycle' ? nextSolveCycle(s.candidateGrid[r][c]) : Number(s.brush);
          s.candidateGrid[r][c] = next;
          btn.className = `voxel-cell-btn sm ${cellCssClass(next)}`;
          btn.textContent = cellText(next, true);
          invalidateCandidate();
        });
        gridEl.appendChild(btn);
      }
    }
  }

  // Editing a question invalidates every answer derived from it. Late results are discarded.
  function busy(kind) {
    const s = state.solve;
    s.running = kind;
    $('#btnRunSolve').classList.toggle('hidden', !!kind);
    $('#btnCancelSolve').classList.toggle('hidden', !kind);
    $('#solveProgressBar').classList.toggle('hidden', !kind);
    $('#solveProgressText').textContent = '正在逐项核对…';
    if (tour) $('#lessonNext').disabled = !!kind;
    $('#btnCheckCandidate').disabled = !!kind;
    $('#btnEnumGroupModels').disabled = !!kind;
  }

  function cancelSearch() {
    activity++;
    const s = state.solve;
    s.cancelFn?.();
    s.cancelFn = null;
    if (s.running === 'candidate') setCandidateOutcome(null);
    busy(false);
  }

  function setCandidateOutcome(outcome) {
    state.solve.candidateOutcome = outcome;
    const el = $('#candidateResult');
    el.className = 'candidate-result ' + (outcome ? outcome.style : 'hidden');
    el.textContent = outcome?.message || '';
  }

  function clearPreview() {
    const s = state.solve;
    s.hasPreview = false;
    s.prevDisplayedModel = null;
    s.selectedGroupIdx = s.selectedGroupModelIdx = s.selectedModelIdx = -1;
    s.groupModels = null;
    s.candidatePreview = false;
    s.candidateDirty = false;
    setCandidateOutcome(null);
    s.display = new VoxelModel(s.dims.w, s.dims.d, s.dims.h);
    if (state.mode === 'solve') state.selectedVoxel = null;
  }

  function invalidateQuestion() {
    cancelSearch();
    const s = state.solve;
    clearPreview();
    s.result = null;
    s.activeHintIdx = -1;
    s.revealedHints = 0;
    if (state.mode === 'solve') {
      hideExampleNotice();
      renderActiveConditions();
      renderHintsUI();
      renderSolveResults();
      syncViewportHighlights();
      renderInspector();
    }
    saveDraft();
  }

  function invalidateCandidate() {
    const s = state.solve;
    if (s.running === 'candidate' || s.running === 'group') cancelSearch();
    clearPreview();
    s.candidateDirty = true;
    renderSolveResults();
    syncViewportHighlights();
    renderInspector();
    saveDraft();
  }

  function search(kind, cfg, options, finish) {
    cancelSearch();
    const s = state.solve;
    const id = activity;
    busy(kind);
    const task = solveAsync(cfg, {
      ...options,
      onProgress: p => {
        if (id === activity) $('#solveProgressText').textContent =
          '已排查 ' + p.nodes + ' 个分支，已找到 ' + (p.groups || p.models || 0) + ' 个结果';
      },
    });
    const controller = new AbortController();
    const candidateId = kind === 'candidate' ? missingViewFor(s.activeViews) : null;
    s.cancelFn = () => { controller.abort(); task.cancel(); };
    task.promise.then(async res => {
      if (id !== activity) return;
      if (res.status === 'unsat' && !res.evidence && kind !== 'group') {
        $('#solveProgressText').textContent = '已确认无解，正在定位原因…';
        res = await window.SpatialDiagnosis.explain(cfg,res,{candidateId,base:s.result,signal:controller.signal});
        if (id !== activity) return;
      }
      busy(false);
      s.cancelFn = null;
      finish(res);
      renderHintsUI();
      renderActiveConditions();
      syncViewportHighlights();
      renderInspector();
      if (currentProblem()) conflictUI.revealInputs();
      saveDraft();
    }).catch(error => {
      if (id !== activity) return;
      console.error(error);
      invalidateQuestion();
      showToast('本次计算未完成，请核对输入后重试。');
    });
  }

  function runSolve() {
    const s = state.solve;
    if (s.running) return;
    clearPreview();
    s.result = null;
    s.activeHintIdx = -1;
    renderSolveResults();
    $('#solveCredBadge').textContent = '搜索中';
    $('#resultsSummary').textContent = '正在计算可行模型…';
    search('main', getSolveConfig(), { maxGroups: 80, maxModels: 60, maxNodes: 45000 }, res => {
      s.result = res;
      if (res.groups.length) selectSolveGroup(0);
      else if (res.models.length) selectSolveModel(0);
      else renderSolveResults();
      if (s.hasPreview) signalLesson('solved');
      if (!tour && window.matchMedia('(max-width: 960px)').matches) {
        $('.viewport-center').scrollIntoView({block:'start'});
      }
      renderLesson();
    });
    syncViewportHighlights();
    renderInspector();
    $('#rightPanel').scrollTop = 0;
  }

  function displayModel(model, candidate = false) {
    const s = state.solve;
    s.prevDisplayedModel = s.hasPreview ? s.display : null;
    s.display = model.clone();
    s.hasPreview = true;
    s.candidatePreview = candidate;
    state.selectedVoxel = null;
    s.candidateDirty = false;
    if (!candidate) setCandidateOutcome(null);
    renderSolveResults();
    syncViewportHighlights();
    renderInspector();
  }

  function selectSolveGroup(idx) {
    const s = state.solve;
    const grp = s.result?.groups[idx];
    if (!grp) return;
    if (s.running) cancelSearch();
    s.selectedGroupIdx = idx;
    s.groupModels = null;
    s.selectedGroupModelIdx = -1;
    displayModel(grp.witness);
  }

  function selectSolveModel(idx) {
    const s = state.solve;
    const model = (s.groupModels || s.result?.models)?.[idx];
    if (!model) return;
    if (s.running) cancelSearch();
    if (s.groupModels) s.selectedGroupModelIdx = idx;
    else s.selectedModelIdx = idx;
    displayModel(model);
  }

  function renderMiniViewHTML(grid, label) {
    const cols = grid[0].length;
    const cells = grid.flat().map(val =>
      `<div class="voxel-cell-btn xs ${cellCssClass(val)}" style="pointer-events:none">${cellText(val, true)}</div>`
    ).join('');
    return `<div class="ortho-grid" style="grid-template-columns:repeat(${cols}, 20px)" title="${label}">${cells}</div>`;
  }

  function renderSolveResults() {
    const s = state.solve;
    const res = s.result;
    const badge = $('#solveCredBadge');
    const summary = $('#resultsSummary');
    const listEl = $('#resultsList');
    const conflictBox = $('#conflictBox');

    $('#btnCopyToBuild').classList.toggle('hidden', !s.hasPreview);
    $('#btnCopyToNet').classList.toggle('hidden', !s.hasPreview || s.display.missingOuterVoxels().length > 0);
    $('#btnEnumGroupModels').classList.toggle('hidden', !(s.selectedGroupIdx >= 0 && res?.mode === 'group'));
    $('#resultsTitle').textContent = '反推结果';

    if (!res) {
      badge.className = 'cred-badge idle';
      badge.textContent = s.candidatePreview ? '候选可行' : '待计算';
      summary.textContent = s.candidateOutcome?.diagnosis ? '当前检验的是候选图。仍可点「开始反推」单独检查已知视图。' :
        s.candidatePreview ? '当前显示检验过的候选模型。' :
        tour ? '条件已填好，点「开始反推」。' : '填好条件后，点「开始反推」。';
      listEl.innerHTML = '';
      conflictBox.classList.add('hidden');
      return;
    }

    // Badge
    if (res.status === 'invalid') {
      badge.className = 'cred-badge unsat';
      badge.textContent = '请检查输入';
    } else if (res.status === 'unique') {
      badge.className = 'cred-badge unique';
      badge.textContent = res.mode === 'group' ? '仅 1 种' + VIEW_DEFS[res.missingViewId].name : '模型唯一（已穷举）';
    } else if (res.status === 'unsat') {
      badge.className = 'cred-badge unsat';
      badge.textContent = '无解（已证实）';
    } else if (res.status === 'partial' || res.status === 'stopped') {
      badge.className = 'cred-badge partial';
      badge.textContent = res.stopped ? '已停止 · 未搜完' : '达上限 · 未搜完';
    } else {
      badge.className = 'cred-badge multi';
      badge.textContent = res.exhaustive ? '已完整排查' : '多解（部分）';
    }

    if (res.conflict) {
      conflictBox.textContent = `冲突原因：${res.conflict}`;
      conflictBox.classList.remove('hidden');
    } else {
      conflictBox.classList.add('hidden');
    }

    listEl.innerHTML = '';
    if (res.status === 'invalid') {
      summary.textContent = '请修正红框中的输入后再反推。';
      return;
    }

    if (res.mode === 'group') {
      const mName = res.missingViewId ? VIEW_DEFS[res.missingViewId].name : '缺失视图';
      $('#resultsTitle').textContent = `不同的${mName}分组`;
      if (res.groups.length === 0) {
        summary.textContent = res.exhaustive ? '不存在满足条件的缺失视图。' : '尚未找到可行结果。';
        return;
      }
      summary.textContent = (res.exhaustive ? '共 ' : '已找到 ') + res.groups.length + ' 种' + mName +
        '。' + (res.exhaustive ? '同一张图可以对应多种内部摆法。' : '还未搜完，其他选项仍可能成立。');

      res.groups.forEach((g, i) => {
        const card = document.createElement('button');
        card.className = `result-item ${i === s.selectedGroupIdx ? 'active' : ''}`;
        card.innerHTML = `
          ${renderMiniViewHTML(g.grid, `${mName} #${i + 1}`)}
          <div class="r-label">${mName} #${i + 1}</div>
        `;
        card.addEventListener('click', () => selectSolveGroup(i));
        listEl.appendChild(card);
      });

      // If expanded group models exist, show them right beneath
      if (s.groupModels && s.groupModels.length > 0) {
        const divider = document.createElement('div');
        divider.className = 'group-title';
        divider.textContent = mName + ' #' + (s.selectedGroupIdx + 1) + ' 的摆法 · ' +
          (s.groupComplete ? '共 ' : '仅展示前 ') + s.groupModels.length + ' 种' +
          (s.groupComplete ? '' : '，未搜完');
        listEl.appendChild(divider);

        s.groupModels.forEach((m, mi) => {
          const cnt = m.counts();
          const btn = document.createElement('button');
          btn.className = `result-item ${mi === s.selectedGroupModelIdx ? 'active' : ''}`;
          btn.innerHTML = `<div class="r-label">摆法 #${mi + 1}</div><div class="r-sub">${cnt.white}白${cnt.black}黑${cnt.gray ? cnt.gray + '灰' : ''}</div>`;
          btn.addEventListener('click', () => selectSolveModel(mi));
          listEl.appendChild(btn);
        });
      }
    } else {
      $('#resultsTitle').textContent = '可行三维模型';
      if (res.models.length === 0) {
        summary.textContent = res.exhaustive ? '无解：没有满足全部条件的立体模型。' : '尚未找到可行模型。';
        return;
      }
      summary.textContent = `${res.exhaustive ? '共找出' : '已找到'} ${res.models.length} 个不同三维模型（切换时红框标出变化位置）：`;
      res.models.forEach((m, i) => {
        const cnt = m.counts();
        const topView = m.projectView('top');
        const btn = document.createElement('button');
        btn.className = `result-item ${i === s.selectedModelIdx ? 'active' : ''}`;
        btn.innerHTML = `
          ${renderMiniViewHTML(topView, `模型 #${i + 1}`)}
          <div class="r-label">模型 #${i + 1}</div>
          <div class="r-sub">${cnt.white}白 ${cnt.black}黑${cnt.gray ? cnt.gray + '灰' : ''}</div>
        `;
        btn.addEventListener('click', () => selectSolveModel(i));
        listEl.appendChild(btn);
      });
    }
  }

  function enumCurrentGroupModels() {
    const s = state.solve;
    const grp = s.result?.groups[s.selectedGroupIdx];
    if (!grp) return;
    const cfg = getSolveConfig();
    cfg.activeViews.push(grp.viewId);
    cfg.views[grp.viewId] = cloneGrid(grp.grid);
    search('group', cfg, { forceModelEnumeration: true, maxModels: 30, maxNodes: 30000 }, res => {
      if (!res.models.length) return showToast(res.conflict || '搜索提前结束，暂未列出摆法。');
      s.groupModels = res.models;
      s.groupComplete = res.exhaustive;
      selectSolveModel(0);
      const first = $('#resultsList .group-title');
      if (first) first.scrollIntoView({block:'nearest'});
      signalLesson('group');
    });
  }

  function checkCandidateOption() {
    const s = state.solve;
    const missingId = missingViewFor(s.activeViews);
    if (!missingId || !s.candidateGrid) return;
    const cfg = getSolveConfig();
    cfg.activeViews.push(missingId);
    cfg.views[missingId] = cloneGrid(s.candidateGrid);
    const partial = s.candidateGrid.some(row => row.includes(CELL.UNKNOWN));
    if (s.running) cancelSearch();
    clearPreview();
    renderSolveResults();
    syncViewportHighlights();
    renderInspector();
    setCandidateOutcome({style:'', message:'正在检验…'});
    search('candidate', cfg, {forceModelEnumeration: true, maxModels: 1, maxNodes: 35000}, res => {
      if (res.models.length) {
        const m = res.models[0];
        const sig = SpatialCore.gridSignature(m.projectView(missingId));
        s.selectedGroupIdx = s.result?.groups.findIndex(g => SpatialCore.gridSignature(g.grid) === sig) ?? -1;
        displayModel(m, true);
        setCandidateOutcome({style:'ok', message:partial
          ? '已填的部分可行。还有 ? 未指定，当前只展示其中一种补法。'
          : '✓ 此选项可行。中间已显示一种符合全部条件的摆法。'});
      } else {
        const problem = res.status === 'invalid' || res.status === 'unsat';
        setCandidateOutcome({style:problem ? 'fail' : '', diagnosis:problem ? res : null,
          message:problem ? res.conflict : '搜索未完成，还无法判断此选项。'});
        renderSolveResults();
        if (problem && window.matchMedia('(max-width: 960px)').matches) {
          $('.viewport-center').scrollIntoView({block:'start'});
        }
      }
    });
    renderStageHelp();
  }

  // =========================================================
  // UNFOLD MODE
  // =========================================================
  function ensureValidUnfoldPreset() {
    const presets = getPresetsForModel(state.model.w, state.model.d, state.model.h);
    if (!presets.some(p => p.id === state.unfold.presetId)) {
      state.unfold.presetId = presets[0].id;
    }
  }

  function refreshUnfoldUI() {
    const m = state.model;
    $('#unfoldDimBadge').textContent = `${m.w}×${m.d}×${m.h}`;
    const totalFacesCells = 2 * (m.w * m.d + m.w * m.h + m.d * m.h);
    $('#unfoldSurfaceSummary').textContent = `完整外表面共 6 个面，合计 ${totalFacesCells} 个小方格。`;

    ensureValidUnfoldPreset();
    renderNetThumbnails();

    $$('#baseFacePicker .pill-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.baseFace === state.unfold.baseFaceId);
    });
    $('#btnToggleCornerIds').classList.toggle('active', state.unfold.showCornerIds);
    $('#chkFaceLabels').checked = state.unfold.showFaceLabels;
    $('#chkCreases').checked = state.unfold.showCreases;
    $('#chkEdgePairs').checked = state.unfold.showEdgePairs;

    renderUnfoldNet();
  }

  function renderNetThumbnails() {
    const m = state.model;
    $('#unfoldLayoutCount').textContent = getPresetsForModel(m.w,m.d,m.h).length + ' 种';
    drawThumbnails($('#netThumbGrid'),m,state.unfold,id => {
      state.unfold.presetId = id;
      signalLesson('layout');
      renderNetThumbnails();
      renderUnfoldNet();
    });
  }

  function drawThumbnails(grid, m, options, onChoose) {
    const presets = getPresetsForModel(m.w, m.d, m.h);
    grid.innerHTML = '';

    for (const p of presets) {
      const btn = document.createElement('button');
      btn.className = `net-thumb-btn ${p.id === options.presetId ? 'active' : ''}`;
      btn.setAttribute('aria-pressed',p.id === options.presetId);
      const sheet = buildNet(m,p.id,options.baseFaceId,options.globalRotSteps,options.baseRotSteps);
      const s = 36 / Math.max(sheet.sheetW,sheet.sheetH);
      const vw = sheet.sheetW*s+4, vh = sheet.sheetH*s+4;
      const rects = sheet.faces.map(face => {
        const isRoot = face.faceId === options.baseFaceId;
        return `<rect x="${2+face.x*s}" y="${2+face.y*s}" width="${face.cols*s-.7}" height="${face.rows*s-.7}" rx=".8" fill="${isRoot ? '#2563eb' : '#cbd5e1'}" stroke="#64748b" stroke-width="0.6"/>`;
      }).join('');
      btn.innerHTML = `
        <svg viewBox="0 0 ${vw} ${vh}" width="44" height="32">${rects}</svg>
        <span>${p.name}</span>
      `;
      btn.title = p.desc || p.name;
      btn.addEventListener('click', () => onChoose(p.id));
      grid.appendChild(btn);
    }
  }

  function renderUnfoldNet() {
    const m = state.model;
    const u = state.unfold;
    const net = buildNet(m, u.presetId, u.baseFaceId, u.globalRotSteps, u.baseRotSteps);
    u.net = net;
    const report = verifyNet(net, m);

    const missing = net.missingOuter.length;
    $$('[data-unfold-dim]').forEach(b => b.classList.toggle('active', b.dataset.unfoldDim === [m.w, m.d, m.h].join(',')));
    $('#btnExportPng').disabled = !!missing || !report.passed;
    $('#btnCompleteCuboidSolve').disabled = !m.counts().total;
    // Missing outer block warning
    const warn = $('#unfoldWarning');
    if (net.missingOuter.length > 0) {
      warn.classList.remove('hidden');
      warn.querySelector('.warn-text').textContent =
        m.counts().total ? '这里只是外壳预览。还缺 ' + missing + ' 块，斜线处是空位。补全后可导出。' : '还没有方块。点中间的「填满白块」或返回手动搭建。';
    } else {
      warn.classList.add('hidden');
    }

    // Verification bar
    $('#netVerifyBar').innerHTML = `
      <span class="${report.passed ? 'ok-tag' : 'bad-tag'}">${report.passed ? '✓ 完整展开图' : missing ? '外壳预览 · 缺 ' + missing + ' 块' : '⚠ 校验异常'}</span>
      <span>${report.faceCount} 面 · ${report.cellCount}/${report.expectedCells} 格</span>
      <span>折线 ${report.creasePairs} 条 · 外缝 ${report.seamPairs} 对</span>
      <span>零重叠：${report.overlapCount === 0 ? '是' : '否'}</span>
    `;

    // Render crisp SVG
    const svg = $('#netSvg');
    const S = 44; // unit cell px
    const pad = 34;
    const vbW = net.sheetW * S + pad * 2;
    const vbH = net.sheetH * S + pad * 2;
    svg.setAttribute('viewBox', `0 0 ${vbW} ${vbH}`);

    const SVG_NS = 'http://www.w3.org/2000/svg';
    const mk = (tag, attrs = {}) => {
      const el = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
      return el;
    };
    svg.innerHTML = '';

    // Background
    svg.appendChild(mk('rect', { x: 0, y: 0, width: vbW, height: vbH, fill: '#f8fafc', rx: 8 }));

    // Pattern for empty/missing cells
    const defs = mk('defs');
    const pat = mk('pattern', { id: 'missingHatch', width: 8, height: 8, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' });
    pat.appendChild(mk('line', { x1: 0, y1: 0, x2: 0, y2: 8, stroke: '#cbd5e1', 'stroke-width': 2 }));
    defs.appendChild(pat);
    svg.appendChild(defs);

    const gCells = mk('g');
    const gOutlines = mk('g');
    const gEdges = mk('g');
    const gArc = mk('g');
    const gLabels = mk('g');

    // Compute corner numbering map if enabled
    const cornerIdMap = new Map();
    if (u.showCornerIds) {
      let idx = 1;
      for (const z of [0, m.h - 1]) {
        for (const y of [0, m.d - 1]) {
          for (const x of [0, m.w - 1]) {
            cornerIdMap.set(`${x},${y},${z}`, String(idx++));
          }
        }
      }
    }

    const colorFill = (val) => {
      if (val === CELL.WHITE) return '#ffffff';
      if (val === CELL.BLACK) return '#272d38';
      if (val === CELL.GRAY) return '#94a3b8';
      return 'url(#missingHatch)';
    };

    const selKey = u.selectedVoxelKey && m.get(...u.selectedVoxelKey.split(',').map(Number)) ? u.selectedVoxelKey : null;

    for (const f of net.faces) {
      for (const cell of f.cells) {
        const rx = pad + cell.gx * S;
        const ry = pad + cell.gy * S;
        const isLinked = selKey && cell.voxelKey === selKey;

        const rect = mk('rect', {
          x: rx, y: ry, width: S, height: S,
          fill: colorFill(cell.val),
          stroke: cell.val === CELL.EMPTY ? '#cbd5e1' : '#94a3b8',
          'stroke-width': 1,
          'stroke-dasharray': cell.val === CELL.EMPTY ? '3,2' : 'none',
          style: cell.val === CELL.EMPTY ? 'cursor:default' : 'cursor:pointer',
        });

        rect.addEventListener('click', () => {
          if (cell.val === CELL.EMPTY) return showToast('这里还没有方块，请先补齐。');
          signalLesson('net-' + net.voxelToCells.get(cell.voxelKey).length);
          u.selectedVoxelKey = (u.selectedVoxelKey === cell.voxelKey) ? null : cell.voxelKey;
          state.selectedVoxel = u.selectedVoxelKey;
          renderUnfoldNet();
          syncViewportHighlights();
          renderInspector();
        });
        gCells.appendChild(rect);

        if (isLinked) {
          gOutlines.appendChild(mk('rect', {
            x: rx + 1.5, y: ry + 1.5, width: S - 3, height: S - 3,
            fill: 'rgba(37, 99, 235, 0.24)',
            stroke: '#2563eb',
            'stroke-width': 2.8,
            rx: 3,
            style: 'pointer-events:none',
          }));
        }

        // Corner ID badge
        if (cell.val && u.showCornerIds && cornerIdMap.has(cell.voxelKey)) {
          const idTxt = cornerIdMap.get(cell.voxelKey);
          const bg = cell.val === CELL.BLACK ? 'rgba(255,255,255,0.92)' : 'rgba(15,23,42,0.85)';
          const fg = cell.val === CELL.BLACK ? '#0f172a' : '#ffffff';
          gLabels.appendChild(mk('circle', {
            cx: rx + S / 2, cy: ry + S / 2, r: 9.5, fill: bg, style: 'pointer-events:none',
          }));
          const t = mk('text', {
            x: rx + S / 2, y: ry + S / 2 + 0.5,
            fill: fg, 'font-size': 11, 'font-weight': 700,
            'text-anchor': 'middle', 'dominant-baseline': 'middle',
            style: 'pointer-events:none',
          });
          t.textContent = idTxt;
          gLabels.appendChild(t);
        }
      }

      // Face outer border
      gOutlines.appendChild(mk('rect', {
        x: pad + f.x * S, y: pad + f.y * S, width: f.cols * S, height: f.rows * S,
        fill: 'none', stroke: '#334155', 'stroke-width': 1.8, style: 'pointer-events:none',
      }));

      // Face name badge
      if (u.showFaceLabels) {
        const cx = pad + (f.x + f.cols / 2) * S;
        const cy = pad + (f.y + f.rows / 2) * S;
        const badge = mk('g', { style: 'pointer-events:none' });
        badge.appendChild(mk('rect', {
          x: cx - 12, y: cy - 10, width: 24, height: 20, rx: 5,
          fill: f.faceId === u.baseFaceId ? 'rgba(37, 99, 235, 0.9)' : 'rgba(15, 23, 42, 0.62)',
        }));
        const tx = mk('text', {
          x: cx, y: cy + 0.5,
          fill: '#fff', 'font-size': 12, 'font-weight': 800,
          'text-anchor': 'middle', 'dominant-baseline': 'middle',
        });
        tx.textContent = f.faceId;
        badge.appendChild(tx);
        gLabels.appendChild(badge);
      }
    }

    // Internal crease lines
    if (u.showCreases) {
      for (const cr of net.creases) {
        gEdges.appendChild(mk('line', {
          x1: pad + cr.x1 * S, y1: pad + cr.y1 * S,
          x2: pad + cr.x2 * S, y2: pad + cr.y2 * S,
          stroke: '#0f172a', 'stroke-width': 2.0, 'stroke-dasharray': '5,3',
          style: 'pointer-events:none',
        }));
      }
    }

    // Keep the SVG nodes stable during pointer movement, especially near a fold.
    if (u.showEdgePairs) {
      const pairs = [];
      function hoverPair(current) {
        gArc.replaceChildren();
        for (const { seam, line, label } of pairs) {
          const match = current === seam;
          line.setAttribute('stroke-width', match ? 6 : 3.2);
          label.setAttribute('font-size', match ? 12 : 9.5);
          line.setAttribute('opacity', current && !match ? 0.3 : 0.92);
          label.setAttribute('opacity', current && !match ? 0.3 : 1);
        }
        if (!current || current.sides.length !== 2) return;
        const [a,b] = current.sides;
        const ax = pad + a.midX * S, ay = pad + a.midY * S;
        const bx = pad + b.midX * S, by = pad + b.midY * S;
        gArc.appendChild(mk('path', {
          d: `M ${ax} ${ay} Q ${(ax+bx)/2} ${(ay+by)/2-22} ${bx} ${by}`,
          fill:'none', stroke:current.color, 'stroke-width':2.5, 'stroke-dasharray':'5,4',
          style:'pointer-events:none',
        }));
      }
      for (const seam of net.seams) {
        for (const side of seam.sides) {
          const line = mk('line', {
            x1:pad+side.x1*S, y1:pad+side.y1*S, x2:pad+side.x2*S, y2:pad+side.y2*S,
            stroke:seam.color,'stroke-width':3.2,'stroke-linecap':'round',style:'cursor:pointer',
          });
          const label = mk('text', {
            x:pad + side.midX*S + (side.side==='left'?-11:side.side==='right'?11:0),
            y:pad + side.midY*S + (side.side==='top'?-11:side.side==='bottom'?11:0),
            fill:seam.color,'font-size':9.5,'font-weight':800,'text-anchor':'middle',
            'dominant-baseline':'middle',style:'cursor:pointer',
          });
          label.textContent = seam.label;
          pairs.push({seam,line,label});
          for (const node of [line,label]) {
            node.addEventListener('pointerenter', () => hoverPair(seam));
            node.addEventListener('pointerleave', () => hoverPair(null));
          }
          gEdges.appendChild(line);
          gLabels.appendChild(label);
        }
      }
    }

    svg.appendChild(gCells);
    svg.appendChild(gOutlines);
    svg.appendChild(gEdges);
    svg.appendChild(gArc);
    svg.appendChild(gLabels);

    // Update linked info card
    const badgeEl = $('#unfoldSelBadge');
    const infoEl = $('#unfoldLinkInfo');
    if (selKey) {
      const [x, y, z] = selKey.split(',').map(Number);
      const linked = net.voxelToCells.get(selKey) || [];
      badgeEl.textContent = `${voxelName(x, y, z, m.w, m.d, m.h)} · 联动 ${linked.length} 格`;
      infoEl.innerHTML = linked.length > 0
        ? `当前选中方块出现在 <strong>${linked.length}</strong> 个外表面上：${linked.map(c => `<span class="cond-chip">${c.faceId}面 (${c.r + 1},${c.c + 1})</span>`).join(' ')}。<br>切换左侧任意展开排法时，选中状态会一直保留！`
        : '该方块在长方体内部，没有外露面。';
    } else {
      badgeEl.textContent = '未选中方块';
      infoEl.textContent = '点模型或平面格查看同一块的外露面。相同字母的边在折回后相接。';
    }
    renderInspector();
    renderStageHelp();
    saveDraft();
  }

  function exportNetPng() {
    const svg = $('#netSvg');
    const vb = svg.getAttribute('viewBox').split(' ').map(Number);
    const scale = 3;
    const width = vb[2] * scale;
    const height = vb[3] * scale;

    const serializer = new XMLSerializer();
    const svgStr = serializer.serializeToString(svg);
    const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);

    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      URL.revokeObjectURL(url);

      const pngUrl = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = pngUrl;
      a.download = `六面展开_${state.model.w}x${state.model.d}x${state.model.h}_${state.unfold.presetId}.png`;
      a.click();
      showToast('已请求下载 PNG，请在浏览器下载列表查看。');
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      showToast('导出未完成，请重新尝试。');
    };
    img.src = url;
  }

  // =========================================================
  // Preset Loader
  // =========================================================
  function populatePresets() {
    const sel = $('#presetSelect');
    for (const p of PRESETS) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = `${p.title}`;
      sel.appendChild(opt);
    }
  }

  const workspace = window.SpatialWorkspace;
  const foldEditor = SpatialFoldEditor.init({
    getState: () => state,
    thumbnails:drawThumbnails, showToast, signalLesson, setCamera,
    enableGray() { state.grayEnabled = true; syncGrayUI(); },
    refresh(save = true) {
      syncViewportHighlights();
      renderInspector();
      if (save) saveDraft();
    },
    showFrame(net,t,corner) {
      if (viewport.options.activePresetView) $$('.cam-btn').forEach(btn => btn.classList.remove('active'));
      viewport.setFoldProgress(net,t,corner);
    },
    focusPreview() {
      viewport.setZoom(1);
      $('.viewport-center').scrollIntoView({block:'nearest'});
    },
    copyModel(model) {
      state.buildModel = model;
      state.history.push(model);
      state.buildBrush = 'inspect';
      state.currentLayer = 0;
      state.highlightOnlyLayer = false;
      $('#btnToggleSliceMode').textContent = '高亮当前层';
      updateBrushBars();
      const {presetId,baseFaceId,baseRotSteps,globalRotSteps} = state.fold;
      Object.assign(state.unfold,{presetId,baseFaceId,baseRotSteps,globalRotSteps});
      switchMode('build');
      showToast('已复制，原展开图仍保留。可撤销恢复旧模型。');
    }
  });
  $('#canvas3d').addEventListener('pointerdown',foldEditor.pause);
  $('#btnGuide').addEventListener('click',foldEditor.pause);
  $('#btnLibrary').addEventListener('click',foldEditor.pause);

  function openFold(fold) {
    backupCurrent();
    protectBackup = false;
    activeExample = false;
    if (state.mode !== 'fold') switchMode('fold');
    foldEditor.replace(fold);
    foldEditor.generate(false);
  }

  function editCurrentNet() {
    const {net,presetId,baseFaceId,baseRotSteps,globalRotSteps} = state.unfold;
    const {w,d,h} = state.buildModel;
    const colors = {};
    for (const cell of net.allCells) {
      if (cell.val === CELL.BLACK || cell.val === CELL.GRAY) colors[cell.faceId + ':' + cell.voxelKey] = cell.val;
    }
    switchMode('fold');
    foldEditor.replace({w,d,h,presetId,baseFaceId,baseRotSteps,globalRotSteps,colors});
    showToast(net.isComplete ? '已复制六面的图案，涂色不会修改原模型。' : '已把空位补成白格，原模型保留。');
  }

  function saveDraft() {
    if (!initializing && !tour && !activeExample) library.saveDraft({...workspace.pack(state), protectBackup});
  }
  function hideExampleNotice() {
    $('#contextBanner').classList.add('hidden');
    $('#presetSelect').value = '';
  }

  function activate(next) {
    foldEditor.pause();
    cancelSearch();
    const before = initializing;
    initializing = true;
    state = next;
    hideExampleNotice();
    setCandidateOutcome(state.solve.candidateOutcome);
    $('#structureOptions').open = false;
    $('#chkAllSixViews').checked = state.showAllSixViews;
    $('#btnToggleSliceMode').textContent = state.highlightOnlyLayer ? '显示全部层' : '高亮当前层';
    syncGrayUI();
    updateBrushBars();
    $('#leftPanel').scrollTop = $('#rightPanel').scrollTop = 0;
    setCamera('iso');
    switchMode(state.mode);
    initializing = before;
  }
  function backupCurrent() {
    if (!activeExample && !tour && !protectBackup) library.backupDraft(workspace.pack(state));
  }

  function restoreDraft(data, startup = false) {
    const next = initialState();
    try { workspace.restore(next,data); } catch { return false; }
    if (!startup) {
      protectBackup = false;
      backupCurrent();
    } else protectBackup = Boolean(data.protectBackup);
    activeExample = false;
    activate(next);
    saveDraft();
    return true;
  }
  function openModel(model) {
    backupCurrent();
    protectBackup = false;
    const next = initialState();
    next.buildModel = model;
    next.grayEnabled = model.counts().gray > 0;
    keepFold(next);
    next.history.reset(model);
    next.buildBrush = 'inspect';
    activeExample = false;
    activate(next);
    saveDraft();
    showToast('已打开模型，当前为查看模式。');
  }
  function keepFold(next) {
    next.fold = state.fold;
    next.foldUI = state.foldUI;
    if (Object.values(next.fold.colors).includes(CELL.GRAY)) next.grayEnabled = true;
  }
  function allowResize(model) {
    const loss = state.model.counts().total - model.counts().total;
    return loss <= 0 || window.confirm('改为 ' + [model.w,model.d,model.h].join('×') +
      ' 将裁掉 ' + loss + ' 个方块。要继续吗？可在手动搭建中撤销。');
  }

  function currentProblem() {
    const s = state.solve;
    if (state.mode !== 'solve' || s.running || s.hasPreview) return null;
    if (s.result?.status === 'invalid' || s.result?.status === 'unsat') return s.result;
    return s.candidateOutcome?.diagnosis || null;
  }

  function renderStageHelp() {
    const box = $('#stageHelp');
    conflictUI.clear();
    const problem = currentProblem();
    if (problem) {
      box.classList.remove('hidden');
      $('#viewportStatus').classList.add('hidden');
      $('.zoom-tools').classList.add('hidden');
      const candidateId = problem === state.solve.result ? null : missingViewFor(state.solve.activeViews);
      conflictUI.render(state.solve,problem,candidateId,() => $('#btnToggleCandidate').click());
      return;
    }
    const s = state.solve;
    let title = '', tip = '', buttons = '';
    if (state.mode === 'solve' && !s.hasPreview) {
      const err = s.result?.status;
      if (s.running) {
        title = '正在核对条件…';
        tip = '可以随时停止。';
      } else if (s.candidateOutcome) {
        title = '候选图还未确认';
        tip = '搜索未完成。可补充条件，再点「检验此选项」。';
      } else if (s.candidateDirty || s.result?.groups.length) {
        title = s.candidateDirty ? '候选图已修改' : '选一种视图查看模型';
        tip = '点「检验此选项」核对候选图' + (s.result?.groups.length ? '，或点已算出的视图查看对应模型。' : '。');
      } else if (err) {
        title = '搜索还没完成';
        tip = '目前无法判断有没有解。可以补充已知条件，或直接检验一个选项。';
      } else if (tour?.mode === 'solve') {
        title = '黑块藏在哪一角？';
        tip = '两张图都只能看到白色。点「开始反推」查看立体摆法。';
      } else {
        title = '从两张视图开始';
        tip = '在已知视图上涂格子。白格是方块，× 是空位，? 表示未知。';
        if (s.activeViews.length === 2) buttons = '<button class="btn-sm" data-tour="solve">跟练一题</button>';
      }
    } else if (state.mode !== 'solve' && !state.model.counts().total) {
      if (state.mode === 'unfold') {
        title = '先准备一个完整的盒子';
        tip = '选好尺寸，一键填满后就能切换展开排法。';
        buttons = '<button class="btn-primary" data-fill>填满白块</button>';
      } else {
        title = tour ? '点上格，放下第一块' : '点格子，放下第一块';
        tip = '第 ' + (state.currentLayer + 1) + ' 层 · 上方是后排，下方是前排';
        const { w, d } = state.model;
        buttons = '<div class="starter-grid" style="grid-template-columns:repeat(' + w + ',1fr)">' +
          Array.from({length:w*d},(_,i) => '<button data-place="' + i + '" aria-label="放置' +
            voxelName(i%w,d-1-Math.floor(i/w),state.currentLayer,w,d,state.model.h) + '">＋</button>').join('') + '</div>';
        if (!tour) buttons += '<button class="link-btn" data-tour="build">第一次用？跟我搭一排 →</button>';
      }
    }
    box.classList.toggle('hidden', !title);
    $('#viewportStatus').classList.toggle('hidden', !!title || !!state.selectedVoxel || !!state.activeRay);
    $('.zoom-tools').classList.toggle('hidden', !!title);
    const key = [title, tip, buttons].join('|');
    if (box.dataset.key === key) return;
    box.dataset.key = key;
    box.innerHTML = title ? '<strong>'+title+'</strong><p>'+tip+'</p>'+buttons : '';
  }

  function loadPreset(presetId, practice = false) {
    const p = PRESETS.find(x => x.id === presetId);
    if (!p) return;
    if (!practice) {
      backupCurrent();
      protectBackup = true;
    }
    const next = initialState();
    next.mode = p.mode || 'build';
    next.grayEnabled = Boolean(p.grayEnabled);
    if (p.solveConfig) {
      workspace.loadQuestion(next.solve, p.solveConfig);
      if (p.candidateTopDemo) next.solve.candidateDemo = cloneGrid(p.candidateTopDemo);
      if (!practice) {
        next.buildModel = state.buildModel;
        next.history = state.history;
        if (next.buildModel.counts().gray) next.grayEnabled = true;
      } else next.history.reset(next.buildModel);
    } else {
      next.buildModel = p.model.clone();
      next.buildBrush = 'inspect';
      next.history.reset(next.model);
    }
    if (next.mode === 'unfold') next.selectedVoxel = next.unfold.selectedVoxelKey = '0,0,2';
    if (!practice) keepFold(next);
    activate(next);
    if (practice) return;
    $('#presetSelect').value = p.id;
    $('#contextBannerTitle').textContent = p.title;
    $('#contextBannerDesc').textContent = p.note;
    $('#contextBanner').classList.remove('hidden');
    if (p.mode === 'solve') runSolve();
    saveDraft();
  }

  function lessonStep() {
    return tour && workspace.lessons[tour.mode][tour.index];
  }
  function renderLesson(scroll = false) {
    $$('.lesson-focus').forEach(el => el.classList.remove('lesson-focus'));
    $('#lesson').classList.toggle('hidden', !tour);
    document.body.classList.toggle('learning', !!tour);
    for (const el of $$('.mode-tab, #presetSelect, #btnGrayToggle, #btnLibrary, #btnGuide'))
      el.disabled = !!tour;
    if (!tour) return;
    const [selector, instruction, event, done] = lessonStep();
    const size = workspace.lessons[tour.mode].length;
    $('#lessonStep').textContent = '跟练 ' + (tour.index+1) + ' / ' + size;
    $('#lessonCopy').textContent = tour.done && done ? done : instruction;
    $('#lessonNext').textContent = event && !tour.done ? '帮我演示' : tour.index === size-1 ? '完成并返回' : '下一步';
    $('#lessonNext').disabled = !!state.solve.running;
    const target = $(selector);
    if (!target || tour.done) return;
    target.classList.add('lesson-focus');
    if (scroll) target.scrollIntoView({block:'nearest'});
  }
  function expectLesson(event) {
    if (!tour) return false;
    if (tour.done || !lessonStep()[2]) {
      const next = workspace.lessons[tour.mode][tour.index + 1];
      if (next?.[2] !== event) return false;
      tour.index++;
      tour.done = false;
    }
    return lessonStep()[2] === event;
  }
  function signalLesson(event) {
    if (!tour || (event === 'layout' && state.unfold.presetId === tour.lastLayout)) return;
    if (event === 'layout') tour.lastLayout = state.unfold.presetId;
    if (!expectLesson(event)) return;
    tour.done = true;
    renderLesson();
  }
  function beginLesson(mode) {
    if (tour) return;
    cancelSearch();
    tour = {mode,index:0,done:false,previous:state,example:activeExample,
      view:viewport.captureView(), banner:$('#contextBanner').classList.contains('hidden') ? '' : $('#presetSelect').value};
    if (mode === 'build') {
      const next = initialState();
      next.buildModel = new VoxelModel(1,2,1);
      next.history.reset(next.model);
      activate(next);
    } else if (mode === 'fold') {
      const next = initialState();
      next.history.reset(next.buildModel);
      next.mode = 'fold';
      activate(next);
    } else loadPreset(mode === 'solve' ? 'accept-2x2x1-unique' : 'guokao-2024-demo',true);
    tour.lastLayout = state.unfold.presetId;
    $('#saveStatus').textContent = '练习中 · 不影响草稿';
    renderLesson(true);
  }
  function finishLesson() {
    const old = tour;
    if (!old) return;
    tour = null;
    renderLesson();
    activeExample = old.example;
    activate(old.previous);
    viewport.restoreView(old.view);
    $$('#cameraSnaps .cam-btn').forEach(b => b.classList.toggle('active', b.dataset.cam === old.view.activePresetView));
    $('#chkPersp').checked = old.view.perspective;
    $('#chkDirMarkers').checked = old.view.showDirectionMarkers;
    $('#chkEmptySlots').checked = old.view.showEmptySlots;
    if (old.banner) {
      $('#presetSelect').value = old.banner;
      $('#contextBanner').classList.remove('hidden');
    }
    if (activeExample) $('#saveStatus').textContent = '示例预览 · 可另存';
    else saveDraft();
    showToast('已回到练习前的工作台。');
  }
  function nextLesson() {
    const event = lessonStep()[2];
    if (tour.done || !event) {
      if (tour.index+1 >= workspace.lessons[tour.mode].length) return finishLesson();
      tour.index++;
      tour.done = false;
      renderLesson(true);
      return;
    }
    if (tour.mode === 'build') {
      state.buildBrush = 'cycle';
      updateBrushBars();
      state.model = new VoxelModel(1,2,1);
      state.model.set(0,1,0,CELL.BLACK);
      if (event !== 'back') state.model.set(0,0,0,event === 'front' ? CELL.BLACK : CELL.WHITE);
      state.history.push(state.model);
      state.selectedVoxel = null;
      state.activeRay = event === 'blocked' ? {viewId:'front',r:0,c:0} : null;
      refreshBuildUI();
      signalLesson(event);
    } else if (tour.mode === 'fold') {
      if (event === 'fold-layout') $('#foldThumbs .net-thumb-btn:not(.active)').click();
      if (event === 'fold-paint') $('#foldGrid [data-face-key^="F:"]').click();
      if (event === 'fold-generate') $('#foldGenerate').click();
      if (event === 'fold-scrub') {
        $('#foldProgress').value = 50;
        $('#foldProgress').dispatchEvent(new Event('input'));
      }
      if (event === 'fold-locate') {
        const cell = state.foldUI.result.net.allCells.find(c => c.val === CELL.BLACK);
        const key = cell?.faceKey || state.foldUI.result.net.allCells[0].faceKey;
        if (state.foldUI.selected === key) state.foldUI.selected = null;
        handleCanvasClick({faceKey:key});
      }
    } else if (event === 'solved' || event === 'group') {
      if (event === 'group' && state.solve.selectedGroupIdx >= 0) enumCurrentGroupModels();
      else {
        loadPreset('accept-2x2x1-unique',true);
        if (event === 'group') tour.index = 1;
        runSolve();
      }
    } else if (event === 'camera-top') setCamera('top');
    else if (event === 'net-2') {
      if (state.model.h !== 3 || !state.model.get(0,0,1)) loadPreset('guokao-2024-demo',true);
      state.unfold.selectedVoxelKey = null;
      handleCanvasClick({key:'0,0,1'});
    } else if (event === 'layout') {
      $('#netThumbGrid .net-thumb-btn:not(.active)').click();
    } else if (event === 'rotate') $('#btnRotateNet').click();
  }

  function bindWorkspace() {
    $('#zoomOut').onclick = () => viewport.setZoom(viewport.getZoom() - 0.2);
    $('#zoomIn').onclick = () => viewport.setZoom(viewport.getZoom() + 0.2);
    $('#zoomFit').onclick = () => viewport.setZoom(1);
    $('#stageHelp').onclick = e => {
      const {place, tour:mode, fill} = e.target.dataset;
      if (mode) return beginLesson(mode);
      if (fill !== undefined) {
        state.model.fill(CELL.WHITE);
        state.history.push(state.model);
        refreshUnfoldUI();
        syncViewportHighlights();
      }
      if (place !== undefined) {
        if (['0','inspect'].includes(state.buildBrush)) {
          state.buildBrush = 'cycle';
          updateBrushBars();
        }
        const {w,d} = state.model;
        applyBuildCell(+place % w, d-1-Math.floor(+place/w),state.currentLayer);
        refreshBuildUI();
      }
    };
    $('#btnGuide').onclick = () => $('#guideDialog').showModal();
    $$('[data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());
    $$('[data-lesson]').forEach(b => b.onclick = () => {
      $('#guideDialog').close();
      beginLesson(b.dataset.lesson);
    });
    $('#lessonNext').onclick = nextLesson;
    $('#lessonEnd').onclick = finishLesson;
    $('#backToBuild').onclick = () => switchMode('build');
    $('#btnResetQuestion').onclick = () => {
      backupCurrent();
      protectBackup = false;
      cancelSearch();
      state.solve = initialState().solve;
      $('#structureOptions').open = false;
      invalidateQuestion();
      refreshSolveUI();
    };
    $('#unlockBlocks').onclick = () => {
      state.solve.fixedVoxels = [];
      invalidateQuestion();
    };
    $('#btnFinishEmpty').onclick = () => {
      for (const id of state.solve.activeViews) {
        for (const row of state.solve.views[id]) {
          for (let i = 0; i < row.length; i++) if (row[i] === CELL.UNKNOWN) row[i] = CELL.EMPTY;
        }
      }
      invalidateQuestion();
      refreshSolveUI();
    };
    library.init({
      getModel: () => state.mode === 'solve' && !state.solve.hasPreview ? null : state.model,
      getFold: () => state.mode === 'fold' ? state.fold : null,
      openModel, openFold, restoreDraft
    });
  }

  function editHistory(action) {
    if (state.mode === 'fold') return foldEditor.history(action);
    const m = state.history[action]();
    if (!m) return;
    state.buildModel = m;
    state.activeRay = state.selectedVoxel = state.unfold.selectedVoxelKey = null;
    if (m.counts().gray && !state.grayEnabled) setGrayEnabled(true);
    if (state.mode === 'unfold') {
      refreshUnfoldUI();
      syncViewportHighlights();
    } else refreshBuildUI();
  }

  function fillModel(value) {
    state.model.fill(value);
    if (!value) {
      state.currentLayer = 0;
      state.buildBrush = 'cycle';
      updateBrushBars();
    }
    state.history.push(state.model);
    state.activeRay = state.selectedVoxel = null;
    refreshBuildUI();
  }

  function useCurrentModel(fillMissing = false) {
    const m = state.buildModel;
    if (!fillMissing && !m.counts().total) return showToast('手动搭建区还没有方块，请先搭模型。');
    const ids = fillMissing ? ['front','left','top'] : state.solve.activeViews.slice();
    if (ids.length < 2) return showToast('请先勾选两张或三张视图。');
    cancelSearch();
    const q = initialState().solve;
    state.solve = q;
    const counts = m.counts();
    const views = {};
    for (const id of ids) {
      const def = VIEW_DEFS[id];
      const grid = m.projectView(id);
      if (fillMissing) {
        // Only keep colors on the original boundary. Interior blocks are pinned separately.
        grid.forEach((row,r) => row.forEach((_,c) => {
          const [x,y,z] = def.ray(m.w,m.d,m.h,r,c)[0];
          row[c] = m.get(x,y,z) || CELL.UNKNOWN;
        }));
      }
      views[id] = grid;
    }
    const fixedVoxels = [];
    if (fillMissing) {
      m.cells.forEach((val,i) => {
        if (val) {
          const [x,y,z] = SpatialCore.indexToCoord(i,m.w,m.d);
          fixedVoxels.push({x,y,z,val});
        }
      });
    }
    workspace.loadQuestion(q,{
      dims:{w:m.w,d:m.d,h:m.h}, activeViews:ids, views, fixedVoxels, fullCuboid:fillMissing,
      counts:fillMissing ? {total:m.cells.length} : { ...counts, gray:state.grayEnabled ? counts.gray : null },
    });
    invalidateQuestion();
    switchMode('solve');
    $('#structureOptions').open = fillMissing;
    if (fillMissing) runSolve();
    else showToast('已导入手动搭建区的视图与数量。');
  }

  function changeUnfoldSize(w,d,h) {
    const m = state.model;
    let next = SpatialUnfold.reorientModel(m,w,d,h);
    let selection = null;
    if (next) {
      if (state.selectedVoxel) {
        const coords = SpatialUnfold.reorientPoint(m,w,d,h,state.selectedVoxel.split(',').map(Number));
        if (coords) selection = coords.join(',');
      }
      if (m.w !== w || m.d !== d || m.h !== h) showToast('已转动模型，原方块和颜色全部保留。');
    } else {
      next = m.clone();
      next.resize(w,d,h,true);
      if (!allowResize(next)) return;
    }
    state.model = next;
    state.history.push(next);
    state.selectedVoxel = state.unfold.selectedVoxelKey = selection;
    hideExampleNotice();
    refreshUnfoldUI();
    syncViewportHighlights();
  }

  // =========================================================
  // Bind DOM Events
  // =========================================================
  function bindEvents() {
    bindWorkspace();
    // Mode tabs
    $$('.mode-tab').forEach(btn => {
      btn.addEventListener('click', () => switchMode(btn.dataset.mode));
    });

    // Presets & Gray toggle
    populatePresets();
    $('#presetSelect').addEventListener('change', (e) => {
      if (e.target.value) loadPreset(e.target.value);
    });
    $('#btnGrayToggle').addEventListener('click', () => setGrayEnabled(!state.grayEnabled));
    $('#btnCloseBanner').addEventListener('click', () => $('#contextBanner').classList.add('hidden'));

    // Build dimensions
    $$('[data-dim-preset]').forEach(btn => {
      btn.addEventListener('click', () => {
        const [w, d, h] = btn.dataset.dimPreset.split(',').map(Number);
        resizeModel(w, d, h);
      });
    });
    ['dimW', 'dimD', 'dimH'].forEach(id => {
      $('#' + id).addEventListener('change', () => {
        resizeModel(Number($('#dimW').value), Number($('#dimD').value), Number($('#dimH').value));
      });
    });

    $('#btnFillWhite').onclick = () => fillModel(CELL.WHITE);
    $('#btnFillBlack').onclick = () => fillModel(CELL.BLACK);
    $('#btnFillGray').onclick = () => fillModel(CELL.GRAY);
    $('#btnClearModel').onclick = () => fillModel(CELL.EMPTY);
    $('#btnUndo').onclick = () => editHistory('undo');
    $('#btnRedo').onclick = () => editHistory('redo');

    // Build brushes
    $$('#buildBrushBar .brush-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.buildBrush = btn.dataset.brush;
        updateBrushBars();
        renderInspector();
      });
    });

    $('#btnToggleSliceMode').addEventListener('click', () => {
      state.highlightOnlyLayer = !state.highlightOnlyLayer;
      $('#btnToggleSliceMode').textContent = state.highlightOnlyLayer ? '显示全部层' : '高亮当前层';
      syncViewportHighlights();
    });

    $('#chkAllSixViews').addEventListener('change', (e) => {
      state.showAllSixViews = e.target.checked;
      saveDraft();
      renderBuildOrthoViews();
      if (tour) renderLesson();
    });

    $('#btnSendToUnfold').addEventListener('click', () => switchMode('unfold'));

    // Camera snaps & viewport toggles
    $$('#cameraSnaps .cam-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        setCamera(btn.dataset.cam);
      });
    });
    $('#chkEmptySlots').addEventListener('change', (e) => viewport.setOptions({ showEmptySlots: e.target.checked }));
    $('#chkDirMarkers').addEventListener('change', (e) => viewport.setOptions({ showDirectionMarkers: e.target.checked }));
    $('#chkPersp').addEventListener('change', (e) => viewport.setOptions({ perspective: e.target.checked }));
    $('#btnClearHighlight').addEventListener('click', clearHighlights);

    // Solve dimensions
    $$('[data-solve-dim]').forEach(btn => {
      btn.addEventListener('click', () => {
        const [w, d, h] = btn.dataset.solveDim.split(',').map(Number);
        resizeSolveDims(w, d, h);
      });
    });
    ['solveW', 'solveD', 'solveH'].forEach(id => {
      $('#' + id).addEventListener('change', () => {
        resizeSolveDims(Number($('#solveW').value), Number($('#solveD').value), Number($('#solveH').value));
      });
    });

    // Solve view selection (enforce at most 1 per axis group, max 3 views)
    $$('.solve-view-check').forEach(chk => {
      chk.addEventListener('change', () => {
        const vid = chk.value;
        const grp = VIEW_DEFS[vid].group;
        if (chk.checked) {
          // Remove opposite view from same axis group
          state.solve.activeViews = state.solve.activeViews.filter(v => VIEW_DEFS[v].group !== grp);
          state.solve.activeViews.push(vid);
        } else {
          state.solve.activeViews = state.solve.activeViews.filter(v => v !== vid);
        }
        state.solve.candidateGrid = null;
        state.solve.candidateDemo = null;
        invalidateQuestion();
        refreshSolveUI();
      });
    });

    $$('#solveBrushBar .brush-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.solve.brush = btn.dataset.sbrush;
        updateBrushBars();
      });
    });

    const bindCount = (id, key) => {
      $('#' + id).addEventListener('input', (e) => {
        const raw = e.target.value.trim();
        state.solve.counts[key] = raw === '' ? null : Number(raw);
        invalidateQuestion();
      });
    };
    bindCount('cntTotal', 'total');
    bindCount('cntWhite', 'white');
    bindCount('cntBlack', 'black');
    bindCount('cntGray', 'gray');

    $('#btnClearCounts').addEventListener('click', () => {
      state.solve.counts = { total: null, white: null, black: null, gray: null };
      state.solve.support = false;
      state.solve.connected = false;
      state.solve.fullCuboid = false;
      state.solve.fixedVoxels = [];
      invalidateQuestion();
      refreshSolveUI();
    });

    $('#optSupport').addEventListener('change', (e) => { state.solve.support = e.target.checked; invalidateQuestion(); });
    $('#optConnected').addEventListener('change', (e) => { state.solve.connected = e.target.checked; invalidateQuestion(); });
    $('#optFullCuboid').addEventListener('change', (e) => { state.solve.fullCuboid = e.target.checked; invalidateQuestion(); });

    $('#btnRunSolve').addEventListener('click', runSolve);
    $('#btnCancelSolve').addEventListener('click', () => {
      if (state.solve.cancelFn) state.solve.cancelFn();
    });

    $('#btnUseCurrentViews').onclick = () => useCurrentModel();

    // Hints
    $('#btnNextHint').addEventListener('click', () => {
      const s = state.solve;
      if (s.revealedHints < s.hints.length) {
        s.activeHintIdx = s.revealedHints;
        s.revealedHints++;
        renderHintsUI();
        syncViewportHighlights();
      }
    });
    $('#btnResetHints').addEventListener('click', () => {
      state.solve.revealedHints = 0;
      state.solve.activeHintIdx = -1;
      renderHintsUI();
      syncViewportHighlights();
    });
    $('#btnClearHintHighlight').addEventListener('click', () => {
      state.solve.activeHintIdx = -1;
      renderHintsUI();
      syncViewportHighlights();
    });

    // Candidate 3rd view verification
    $('#btnToggleCandidate').addEventListener('click', () => {
      state.solve.candidateExpanded = !state.solve.candidateExpanded;
      saveDraft();
      renderCandidateCard();
      renderStageHelp();
    });
    $('#btnClearCandidate').addEventListener('click', () => {
      if (!state.solve.candidateGrid) return;
      state.solve.candidateGrid.forEach(r => r.fill(CELL.UNKNOWN));
      invalidateCandidate();
      renderCandidateCard();
    });
    $('#btnFillDemoCandidate').addEventListener('click', () => {
      if (state.solve.candidateDemo) {
        state.solve.candidateGrid = cloneGrid(state.solve.candidateDemo);
        invalidateCandidate();
        renderCandidateCard();
      }
    });
    $('#btnCheckCandidate').addEventListener('click', checkCandidateOption);

    // Solve result helpers
    $('#btnEnumGroupModels').addEventListener('click', enumCurrentGroupModels);
    function copyPreview(target) {
      if (!state.solve.hasPreview) return;
      state.buildModel = state.solve.display.clone();
      state.history.push(state.buildModel);
      state.buildBrush = 'inspect';
      updateBrushBars();
      state.currentLayer = 0;
      switchMode(target);
      showToast('已复制模型，原反推条件仍保留。');
    }
    $('#btnCopyToBuild').onclick = () => copyPreview('build');
    $('#btnCopyToNet').onclick = () => copyPreview('unfold');

    // Unfold controls
    $('#netToFold').onclick = editCurrentNet;
    $$('[data-unfold-dim]').forEach(btn => {
      btn.addEventListener('click', () => {
        const [w, d, h] = btn.dataset.unfoldDim.split(',').map(Number);
        changeUnfoldSize(w,d,h);
      });
    });

    $$('#baseFacePicker .pill-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.unfold.baseFaceId = btn.dataset.baseFace;
        renderNetThumbnails();
        $$('#baseFacePicker .pill-btn').forEach(b => b.classList.toggle('active', b === btn));
        renderUnfoldNet();
      });
    });

    $('#btnRotateBase').addEventListener('click', () => {
      state.unfold.baseRotSteps = (state.unfold.baseRotSteps + 1) % 4;
      renderNetThumbnails();
      renderUnfoldNet();
    });
    $('#btnRotateNet').addEventListener('click', () => {
      state.unfold.globalRotSteps = (state.unfold.globalRotSteps + 1) % 4;
      renderNetThumbnails();
      signalLesson('rotate');
      renderUnfoldNet();
    });
    $('#btnToggleCornerIds').addEventListener('click', () => {
      state.unfold.showCornerIds = !state.unfold.showCornerIds;
      $('#btnToggleCornerIds').classList.toggle('active', state.unfold.showCornerIds);
      renderUnfoldNet();
      syncViewportHighlights();
    });
    $('#btnExportPng').addEventListener('click', exportNetPng);

    $('#chkFaceLabels').addEventListener('change', (e) => { state.unfold.showFaceLabels = e.target.checked; renderUnfoldNet(); });
    $('#chkCreases').addEventListener('change', (e) => { state.unfold.showCreases = e.target.checked; renderUnfoldNet(); });
    $('#chkEdgePairs').addEventListener('change', (e) => { state.unfold.showEdgePairs = e.target.checked; renderUnfoldNet(); });

    $('#btnCompleteCuboidSolve').onclick = () => useCurrentModel(true);

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || $('dialog[open]')) return;
      if (tour && e.key === 'Escape') return finishLesson();
      if (tour && state.mode === 'build' && ((e.ctrlKey || e.metaKey) || /^[bwge]$/i.test(e.key))) return;
      if (state.mode === 'solve' && (e.ctrlKey || e.metaKey)) {
        if (e.key === 'Enter') { e.preventDefault(); runSolve(); }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        editHistory(e.shiftKey ? 'redo' : 'undo');
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        editHistory('redo');
        return;
      }
      const camMap = { '1': 'front', '2': 'back', '3': 'left', '4': 'right', '5': 'top', '6': 'bottom', 'r': 'iso', 'R': 'iso' };
      if (camMap[e.key]) {
        setCamera(camMap[e.key]);
      }
      if (state.mode === 'build') {
        if (e.key === 'b' || e.key === 'B') { state.buildBrush = '1'; updateBrushBars(); }
        if (e.key === 'w' || e.key === 'W') { state.buildBrush = '2'; updateBrushBars(); }
        if ((e.key === 'g' || e.key === 'G') && state.grayEnabled) { state.buildBrush = '3'; updateBrushBars(); }
        if (e.key === 'e' || e.key === 'E') { state.buildBrush = '0'; updateBrushBars(); }
      }
    });
  }

  bindEvents();
  const initialPreset = new URLSearchParams(window.location.search).get('preset');
  const draft = library.loadDraft();
  if (initialPreset && PRESETS.some(p => p.id === initialPreset)) {
    activeExample = true;
    loadPreset(initialPreset);
    $('#saveStatus').textContent = '示例预览 · 可另存';
  } else if (!draft || !restoreDraft(draft, true)) {
    activate(state);
  }
  if (!activeExample && new URLSearchParams(window.location.search).get('mode') === 'fold') switchMode('fold');
  initializing = false;
  if (!activeExample) saveDraft();
})();
