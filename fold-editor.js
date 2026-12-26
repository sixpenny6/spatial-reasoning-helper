/* The drawing stays separate from the uniformly coloured blocks in the build workspace. */
(function (global) {
  'use strict';

  const { CELL, CELL_META } = global.SpatialCore;
  const { FACE_BASES, getPresetsForModel } = global.SpatialUnfold;
  const Fold = global.SpatialFold;
  const shapes = {arrow:'箭头',triangle:'三角形',circle:'圆形',square:'方框',half:'半面阴影',erase:'擦图'};
  const svgNS = 'http://www.w3.org/2000/svg';
  function icon(symbol) {
    const svg = document.createElementNS(svgNS,'svg');
    svg.setAttribute('viewBox','0 0 1 1');
    svg.setAttribute('aria-hidden','true');
    const shape = document.createElementNS(svgNS,'polygon');
    shape.setAttribute('points',SpatialFoldView.symbolPoints(symbol).join(' '));
    shape.setAttribute('fill',symbol.type === 'square' ? 'none' : 'currentColor');
    if (symbol.type === 'square') {
      shape.setAttribute('stroke','currentColor');
      shape.setAttribute('stroke-width','.045');
    }
    svg.append(shape);
    return svg;
  }
  const faceViews = { F:'front', B:'back', L:'left', R:'right', U:'top', D:'bottom' };
  const faceName = id => FACE_BASES[id].name[0] + '面';
  const describe = cell => faceName(cell.faceId) + ' · 第 ' + (cell.r+1) + ' 行第 ' + (cell.c+1) + ' 列';
  const $ = id => document.getElementById(id);

  function initialUI() {
    return {
      undo:[], redo:[], brush:'cycle', linked:false, labels:true,
      selected:null, checkBlocks:false, result:null, symbol:null, turn:0, progress:1
    };
  }

  function init({ getState, refresh, thumbnails, showToast, signalLesson, setCamera, focusPreview, showFrame, copyModel, enableGray }) {
    const grid = $('foldGrid');
    const ui = () => getState().foldUI;
    const drawing = () => getState().fold;
    const cellAt = key => ui().result.net.allCells.find(c => c.faceKey === key);
    let stroke = null;
    let frame = null;
    const slider = $('foldProgress');

    function playerUI() {
      const percent = Math.round(ui().progress*100);
      slider.value = percent;
      slider.setAttribute('aria-valuetext',percent+'%');
      slider.style.setProperty('--progress',percent+'%');
      $('foldPercent').textContent = percent+'%';
      $('foldPlay').textContent = frame !== null ? '暂停' :
        ui().progress === 1 ? '播放折叠' : ui().progress === 0 ? '开始折叠' : '继续折叠';
    }

    function pause() {
      if (frame === null) return;
      cancelAnimationFrame(frame);
      frame = null;
      playerUI();
    }

    function seek(value,corner) {
      ui().progress = value;
      playerUI();
      showFrame(ui().result.net,value,corner);
    }

    function play(restart) {
      pause();
      if (restart || ui().progress === 1) seek(0,bestCorner());
      const start = ui().progress;
      let then = null;
      const tick = now => {
        if (then === null) then = now;
        const t = Math.min(1,start+(now-then)/4600);
        frame = t < 1 ? requestAnimationFrame(tick) : null;
        seek(t);
      };
      frame = requestAnimationFrame(tick);
      playerUI();
    }
    $('foldPlay').onclick = () => frame === null ? play(false) : pause();
    $('foldFlat').onclick = () => { pause(); seek(0,bestCorner()); };
    $('foldClosed').onclick = () => { pause(); seek(1); };
    slider.onpointerdown = pause;
    slider.oninput = () => {
      const value = slider.valueAsNumber;
      pause();
      seek(value/100);
      signalLesson('fold-scrub');
    };
    document.addEventListener('visibilitychange',() => { if (document.hidden) pause(); });

    function remember(previous) {
      const { undo, redo } = ui();
      undo.push(previous);
      if (undo.length > 60) undo.shift();
      redo.length = 0;
    }

    function history(action) {
      const from = ui()[action];
      if (!from.length || stroke) return;
      ui()[action === 'undo' ? 'redo' : 'undo'].push(drawing());
      replace(from.pop(), false);
    }

    function replace(next, savePrevious = true) {
      pause();
      const prev = drawing();
      const layoutChanged = ['w','d','h','baseFaceId','presetId','globalRotSteps','baseRotSteps'].some(key => prev[key] !== next[key]);
      if (savePrevious) remember({...drawing(),colors:{...drawing().colors}});
      getState().fold = next;
      ui().selected = null;
      ui().checkBlocks = false;
      if (Object.values(next.colors).includes(CELL.GRAY) && !getState().grayEnabled) enableGray();
      render();
      if (layoutChanged && ui().progress < 1) seek(ui().progress,bestCorner());
      refresh();
    }

    function resize(w,d,h) {
      const prev = drawing();
      if (prev.w === w && prev.d === d && prev.h === h) return;
      const rotated = Fold.reorient(prev,w,d,h);
      const next = rotated || Fold.create(w,d,h);
      if (!rotated && getPresetsForModel(w,d,h).some(p => p.id === prev.presetId)) {
        next.presetId = prev.presetId;
      }
      replace(next);
      if (Object.keys(prev.colors).length || Object.keys(prev.symbols || {}).length) showToast(rotated ? '已转动模型，图案随模型换向。' : '新尺寸从白纸开始，点「撤销」可恢复。');
    }

    function render() {
      const fold = drawing();
      const {w,d,h} = fold;
      ui().result = Fold.build(fold);
      const net = ui().result.net;
      const paper = Fold.isPaperBox(fold);
      if (!paper) ui().symbol = null;
      $('foldSymbols').classList.toggle('hidden',!paper);
      $('foldLinked').closest('label').classList.toggle('hidden',paper);
      const sizes = new Map();
      for (const face of net.faces) {
        const size = [face.rows,face.cols].sort((a,b) => a-b).join('×');
        sizes.set(size,1+(sizes.get(size) || 0));
      }
      $('foldSizeHelp').textContent = paper ? '每面一个图案，适合练习纸盒折叠。' :
        Array.from(sizes,([size,count]) => count+' 个面是 '+size+' 格').join('，')+'。';
      playerUI();
      $('foldSize').textContent = [w,d,h].join('×');
      for (const btn of document.querySelectorAll('[data-fold-size]')) {
        const active = btn.dataset.foldSize === [w,d,h].join(',');
        btn.classList.toggle('active',active);
        btn.setAttribute('aria-pressed',active);
      }
      $('foldW').value = w;
      $('foldD').value = d;
      $('foldH').value = h;
      $('foldBase').value = fold.baseFaceId;
      $('foldLayoutCount').textContent = getPresetsForModel(w,d,h).length + ' 种';
      thumbnails($('foldThumbs'), ui().result.model, fold, id => {
        if (id === drawing().presetId) return;
        replace({...drawing(),presetId:id});
        signalLesson('fold-layout');
      });
      grid.style.setProperty('--cols',net.sheetW);
      grid.style.setProperty('--rows',net.sheetH);
      grid.style.setProperty('--ratio',net.sheetW/net.sheetH);
      grid.replaceChildren();
      for (const face of net.faces) {
        const group = document.createElement('div');
        group.className = 'fold-face';
        group.setAttribute('role','group');
        group.setAttribute('aria-label',faceName(face.faceId));
        group.style.gridArea = [face.y+1,face.x+1,face.y+face.rows+1,face.x+face.cols+1].join('/');
        group.style.gridTemplateColumns = 'repeat(' + face.cols + ',1fr)';
        group.style.gridTemplateRows = 'repeat(' + face.rows + ',1fr)';
        for (const cell of face.cells) {
          const button = document.createElement('button');
          button.className = 'fold-cell';
          button.dataset.faceKey = cell.faceKey;
          if (cell.r === 0 && cell.c === 0) {
            const label = document.createElement('span');
            label.textContent = faceName(face.faceId)[0];
            button.append(label);
          }
          group.append(button);
        }
        grid.append(group);
      }
      const creases = document.createElementNS(svgNS,'svg');
      creases.setAttribute('viewBox','0 0 '+net.sheetW+' '+net.sheetH);
      creases.setAttribute('aria-hidden','true');
      for (const e of net.creases) {
        const line = document.createElementNS(svgNS,'line');
        for (const key of ['x1','y1','x2','y2']) line.setAttribute(key,e[key]);
        creases.append(line);
      }
      grid.append(creases);
      updateControls();
      updateCells();
    }

    function updateControls() {
      const editor = ui();
      if (!getState().grayEnabled && editor.brush === '3') editor.brush = 'cycle';
      for (const b of $('foldBrushes').children) {
        const active = !editor.symbol && b.dataset.foldBrush === editor.brush;
        b.classList.toggle('active',active);
        b.setAttribute('aria-pressed',active);
      }
      for (const b of $('foldSymbols').querySelectorAll('[data-symbol]')) {
        const type = b.dataset.symbol;
        b.setAttribute('aria-pressed',editor.symbol === type);
        if (type !== 'erase') b.replaceChildren(icon({type,turn:editor.turn}));
      }
      $('foldLinked').checked = editor.linked;
      $('foldLabels').checked = editor.labels;
      grid.classList.toggle('no-labels',!editor.labels);
      const action = editor.brush === 'cycle' ? '点格子切换黑白，也可拖涂。' :
        editor.brush === '2' ? '白笔可擦掉底色。想涂黑请选「黑」。' :
        '点按或拖动，涂成' + CELL_META[editor.brush].short + '色。';
      if (Fold.isPaperBox(drawing())) {
        $('foldHelp').textContent = editor.symbol === 'erase' ? '点一个面，擦掉图案。' :
          editor.symbol ? '点面放上'+shapes[editor.symbol]+'。点「转向」后再盖一次可改方向。' : action+'也可以选图案，点面放置。';
        return;
      }
      $('foldHelp').textContent = action + (editor.linked
        ? '同一小方块露出的各面一起变色。'
        : '各面独立上色，未涂的格子为白色。');
    }

    // Keep the buttons stable while dragging. Each stroke is a single undo step.
    function updateCells() {
      const editor = ui();
      const {net, conflicts} = editor.result;
      const symbols = net.faces.filter(f => f.symbol);
      const paper = Fold.isPaperBox(drawing());
      if (!conflicts.size) editor.checkBlocks = false;
      const cells = grid.querySelectorAll('.fold-cell');
      let black = 0, gray = 0;
      net.allCells.forEach((cell,i) => {
        const button = cells[i];
        const flagged = editor.checkBlocks && conflicts.has(cell.voxelKey);
        const symbol = paper && symbols.find(f => f.faceId === cell.faceId)?.symbol;
        if (paper) {
          button.querySelector('svg')?.remove();
          if (symbol) button.prepend(icon(symbol));
        }
        const desc = describe(cell) + ' · ' + CELL_META[cell.val].short + (symbol ? ' · '+shapes[symbol.type] : '') + (flagged ? '，同块异色' : '');
        button.dataset.value = cell.val;
        button.title = desc;
        button.setAttribute('aria-label',desc);
        button.classList.toggle('selected',editor.selected === cell.faceKey);
        button.classList.toggle('conflicting',flagged);
        if (cell.val === CELL.BLACK) black++;
        if (cell.val === CELL.GRAY) gray++;
      });
      $('foldStats').textContent = '黑 ' + black + '　白 ' + (net.totalCells-black-gray) + (gray ? '　灰 ' + gray : '') + '　共 ' + net.totalCells + ' 格';
      $('foldLook').disabled = !editor.selected;
      $('foldLook').textContent = editor.selected ? '查看' + faceName(editor.selected[0]) + ' →' : '查看所选面';
      $('foldClear').disabled = !(black+gray+symbols.length);
      $('foldTransfer').classList.toggle('paper',paper);
      if (paper) $('foldStats').textContent = '已放图案 '+symbols.length+' / 6 面';
      $('foldUndo').disabled = !editor.undo.length;
      $('foldRedo').disabled = !editor.redo.length;
      $('foldConflict').classList.toggle('hidden',!editor.checkBlocks);
      $('foldConflict').textContent = editor.checkBlocks
        ? '可以正常折叠。红框标出的 ' + conflicts.size + ' 个小方块有不同颜色的面，手动搭建只支持整块同色。勾选「同块联涂」，为每组重新上色后再复制。' : '';
      $('foldCopyHint').textContent = conflicts.size ? '各面可异色，复制时需整块同色'
        : Math.min(drawing().w,drawing().d,drawing().h) > 2 ? '复制时，内部不可见的方块填白' : '保留展开图，可在手动搭建中撤销';
    }

    function select(key) {
      ui().selected = key && key !== ui().selected && cellAt(key) ? key : null;
      updateCells();
      refresh(false);
    }
    function inspector() {
      const selected = cellAt(ui().selected);
      return selected ? describe(selected) + ' · ' + CELL_META[selected.val].short + '色。点立体图上的其他格子，可在展开图上定位。'
        : '沿蓝色虚线折叠，浅蓝色是纸背。拖动进度条可回看，点模型上的格子可在展开图上定位。';
    }

    function drawCell(button, path) {
      const key = button.dataset.faceKey;
      if (path.visited.has(key)) return;
      path.visited.add(key);
      const cell = cellAt(key);
      if (path.color === null) {
        path.color = ui().brush === 'cycle' ? (cell.val === CELL.BLACK ? CELL.WHITE : CELL.BLACK) : Number(ui().brush);
      }
      const changed = ui().symbol
        ? Fold.stamp(drawing(),ui().result.net.faces.find(f => f.faceId === cell.faceId),
            ui().symbol === 'erase' ? null : ui().symbol,ui().turn)
        : Fold.paint(drawing(),cell,path.color,ui().linked && !Fold.isPaperBox(drawing()));
      if (changed && !path.changed) {
        remember(path.before);
        path.changed = true;
      }
      ui().selected = key;
      if (changed) ui().result = Fold.build(drawing());
      updateCells();
      refresh(changed);
      if (changed) signalLesson('fold-paint');
    }
    function beginStroke(button) {
      pause();
      const path = {before:{...drawing(),colors:{...drawing().colors}},color:null,visited:new Set()};
      drawCell(button,path);
      return path;
    }
    grid.addEventListener('pointerdown', e => {
      const button = e.target.closest('.fold-cell');
      if (!button || e.button !== 0 || stroke) return;
      e.preventDefault();
      grid.setPointerCapture(e.pointerId);
      stroke = {...beginStroke(button),id:e.pointerId,x:e.clientX,y:e.clientY};
    });
    grid.addEventListener('pointermove', e => {
      if (!stroke || stroke.id !== e.pointerId) return;
      const dx = e.clientX-stroke.x, dy = e.clientY-stroke.y;
      const steps = Math.max(1,Math.ceil(Math.hypot(dx,dy)/6));
      for (let i=1; i<=steps; i++) {
        const button = document.elementFromPoint(stroke.x+dx*i/steps,stroke.y+dy*i/steps)?.closest('.fold-cell');
        if (button && grid.contains(button)) drawCell(button,stroke);
      }
      stroke.x = e.clientX;
      stroke.y = e.clientY;
    });
    for (const event of ['pointerup','pointercancel','lostpointercapture']) {
      grid.addEventListener(event,e => { if (stroke?.id === e.pointerId) stroke = null; });
    }
    grid.addEventListener('click',e => {
      const button = e.target.closest('.fold-cell');
      if (!e.detail && button) beginStroke(button); // keyboard and assistive activation
    });

    // Choose the three visible sides containing the most ink. Prefer the last edit on ties.
    function bestCorner() {
      const counts = {F:0,B:0,L:0,R:0,U:0,D:0};
      for (const key of Object.keys(drawing().colors)) counts[key[0]]++;
      for (const key of Object.keys(drawing().symbols || {})) counts[key]++;
      if (ui().selected) counts[ui().selected[0]] += .5;
      counts[drawing().baseFaceId] += .25;
      return [counts.R > counts.L ? 1 : -1, counts.B > counts.F ? 1 : -1, counts.D > counts.U ? -1 : 1];
    }

    function generate(animate) {
      pause();
      if (animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) play(true);
      else seek(1,bestCorner());
      focusPreview();
      ui().selected = null;
      ui().checkBlocks = false;
      updateCells();
      refresh(false);
      signalLesson('fold-generate');
    }

    for (const button of document.querySelectorAll('[data-fold-size]')) {
      button.onclick = () => resize(...button.dataset.foldSize.split(',').map(Number));
    }
    $('foldDims').onsubmit = e => {
      e.preventDefault();
      resize(...['foldW','foldD','foldH'].map(id => $(id).valueAsNumber));
    };
    $('foldBase').onchange = e => replace({...drawing(),baseFaceId:e.target.value});
    $('foldRotateBase').onclick = () => replace({...drawing(),baseRotSteps:(drawing().baseRotSteps+1)%4});
    $('foldRotate').onclick = () => replace({...drawing(),globalRotSteps:(drawing().globalRotSteps+1)%4});
    $('foldBrushes').onclick = e => {
      const button = e.target.closest('[data-fold-brush]');
      if (button) { ui().symbol = null; ui().brush = button.dataset.foldBrush; updateControls(); }
    };
    $('foldSymbols').onclick = e => {
      const button = e.target.closest('button');
      if (!button) return;
      if (button.id === 'foldTurn') {
        ui().turn = (ui().turn+1)%4;
        if (!ui().symbol || ui().symbol === 'erase') ui().symbol = 'arrow';
      } else ui().symbol = button.dataset.symbol;
      updateControls();
    };
    $('foldLinked').onchange = e => { ui().linked = e.target.checked; updateControls(); refresh(); };
    $('foldLabels').onchange = e => { ui().labels = e.target.checked; updateControls(); refresh(); };
    $('foldUndo').onclick = () => history('undo');
    $('foldRedo').onclick = () => history('redo');
    $('foldClear').onclick = () => replace({...drawing(),colors:{},symbols:{}});
    $('foldGenerate').onclick = () => generate(true);
    $('foldLook').onclick = () => {
      if (!ui().selected) return;
      pause();
      seek(1);
      setCamera(faceViews[ui().selected[0]]);
      document.querySelector('.viewport-center').scrollIntoView({block:'nearest'});
    };
    $('foldCopy').onclick = () => {
      const {model,conflicts} = ui().result;
      if (!conflicts.size) return copyModel(model.clone());
      ui().checkBlocks = true;
      updateCells();
      $('foldConflict').scrollIntoView({block:'nearest'});
    };
    return {render, replace, history, select, inspector, updateControls, pause, generate, seek};
  }
  global.SpatialFoldEditor = {initialUI, init};
})(window);
