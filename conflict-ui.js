/* Link an explanation to the actual editable controls without changing the question. */
(function(global) {
  'use strict';
  const {VIEW_DEFS, CELL_META, CELL} = global.SpatialCore;
  const $ = selector => document.querySelector(selector);
  const cellKey = ({viewId,r,c}) => viewId + '-' + r + '-' + c;
  const controls = {
    total:['#cntTotal','总块数'], white:['#cntWhite','白块'],black:['#cntBlack','黑块'],gray:['#cntGray','灰块'],
    w:['#solveW','宽'],d:['#solveD','深'],h:['#solveH','高'],
    fullCuboid:['#optFullCuboid','完整长方体'],support:['#optSupport','下方有支撑'],
    connected:['#optConnected','面相连'],fixedVoxels:['#unlockBlocks','锁定的方块'],
    grayEnabled:['#btnGrayToggle','灰色开关'],views:['.view-select-grid','已知视图']
  };

  function create(tag, cls, text) {
    const el = document.createElement(tag);
    el.className = cls;
    if (text) el.textContent = text;
    return el;
  }
  function clear() {
    document.querySelectorAll('.conflict-target,.conflict-context').forEach(el => {
      el.classList.remove('conflict-target','conflict-context');
      el.removeAttribute('aria-describedby');
    });
    $('#stageHelp').classList.remove('diagnosis');
  }
  function mark(el, context = false) {
    if (!el) return;
    el.classList.add(context ? 'conflict-context' : 'conflict-target');
    el.setAttribute('aria-describedby','diagnosisText');
  }
  function locate(selector) {
    const el = $(selector);
    if (!el) return;
    const details = el.closest('details');
    if (details) details.open = true;
    const focus = el.matches('button,input') ? el : el.querySelector('button,input');
    focus?.focus({preventScroll:true});
    el.scrollIntoView({block:'center',inline:'nearest'});
  }
  function render(state, result, candidateId, openCandidate) {
    const box = $('#stageHelp');
    const {conflict, evidence} = result;
    const invalid = result.status === 'invalid';
    const title = invalid ? '请检查输入' : candidateId ? '这个选项摆不出来' : '这些条件不能同时满足';
    box.classList.add('diagnosis');
    delete box.dataset.key;
    const heading = create('strong','diagnosis-title',title);
    const reason = create('p','diagnosis-text',conflict);
    reason.id = 'diagnosisText';
    reason.setAttribute('role','status');
    const body = create('div','diagnosis-body');
    body.append(heading,reason);
    box.replaceChildren(body);
    if (!evidence) return;
    const {cells,context,counts,options,dims,views} = evidence;
    const red = new Set(cells.map(cellKey));
    const extra = new Set(context.map(cellKey));
    const cellSelector = key => '[data-clue="' + key + '"]';
    for (const key of red) mark($(cellSelector(key)));
    for (const key of extra) if (!red.has(key)) mark($(cellSelector(key)), true);
    const diagrams = create('div','diagnosis-views');
    const ids = [...new Set([...cells,...context].map(cell=>cell.viewId))];
    for (const viewId of ids) {
      const candidate = candidateId === viewId;
      const grid = candidate ? state.candidateGrid : state.views[viewId];
      const name = (candidate ? '候选' : '') + VIEW_DEFS[viewId].name;
      const first = [...cells,...context].find(cell => cell.viewId === viewId);
      const button = create('button','clue-diagram');
      button.type = 'button';
      button.setAttribute('aria-label','定位' + name + '的相关格子');
      button.append(create('span','clue-name',name));
      const frame = create('span','clue-grid');
      frame.setAttribute('aria-hidden','true');
      frame.style.gridTemplateColumns = 'repeat(' + grid[0].length + ',1fr)';
      grid.forEach((row,r) => row.forEach((value,c) => {
        const key = cellKey({viewId,r,c});
        const cls = red.has(key) ? ' red' : extra.has(key) ? ' extra' : '';
        const cell = create('span','clue-square v-' + CELL_META[value].key + cls,
          value === CELL.EMPTY ? '×' : value === CELL.UNKNOWN ? '?' : '');
        frame.append(cell);
      }));
      button.append(frame);
      button.onclick = () => {
        if (candidate && !state.candidateExpanded) openCandidate();
        locate(cellSelector(cellKey(first)));
      };
      diagrams.append(button);
    }
    if (diagrams.childElementCount) body.append(diagrams);
    const fields = create('div','diagnosis-fields');
    const keys = [...counts,...options,...dims,...(views ? ['views'] : [])];
    for (const key of keys) {
      const [selector,label] = controls[key];
      const input = $(selector);
      const container = input.closest('label');
      if (container && input.type === 'checkbox') mark(container);
      mark(input);
      const value = input.type === 'number' ? ' ' + input.value : '';
      const button = create('button','clue-field',label + value);
      button.type = 'button';
      button.setAttribute('aria-label','定位' + label + value);
      button.onclick = () => locate(selector);
      fields.append(button);
    }
    if (fields.childElementCount) body.append(fields);
    if (result.suggestion) body.append(create('p','diagnosis-suggestion',result.suggestion));
    if (ids.length || keys.length) {
      const tip = extra.size ? '红框标出冲突，虚线框给出判断依据。' : '';
      body.append(create('small','diagnosis-tip',tip + '点击上方' + (ids.length && keys.length ? '小图或条件' : ids.length ? '小图' : '条件') + '，回到填写位置。'));
    }
    box.scrollTop = 0;
  }
  // Keep relevant fields above the sticky action bar when they fit together.
  function revealInputs() {
    if (window.matchMedia('(max-width: 960px)').matches) return;
    const left = $('#leftPanel');
    if ($('#structureOptions .conflict-target')) $('#structureOptions').open = true;
    const targets = [...left.querySelectorAll('.conflict-target')].filter(el=>el.offsetHeight);
    if (!targets.length) return;
    const top = left.getBoundingClientRect().top + 16;
    const bottom = $('.solve-actions').getBoundingClientRect().top - 16;
    const first = targets[0].getBoundingClientRect().top;
    const last = targets.at(-1).getBoundingClientRect().bottom;
    if (first < top || last-first > bottom-top) left.scrollTop += first-top;
    else if (last > bottom) left.scrollTop += last-bottom;
  }
  global.SpatialConflictUI = {clear,render,cellKey,revealInputs};
})(window);
