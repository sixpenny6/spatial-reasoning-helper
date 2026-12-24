/* Explain proven contradictions. Diagnostic trials operate on copies and never change an answer. */
(function (global) {
  'use strict';
  const {CELL, CELL_META, VIEW_DEFS, voxelIndex, indexToCoord, cloneGrid} = global.SpatialCore;
  const {solveAsync, verifyModel} = global.SpatialSolver;
  const names = {total:'总块数',white:'白块数',black:'黑块数',gray:'灰块数',
    support:'每块下方有支撑',connected:'所有块通过面相连',fullCuboid:'完整长方体',fixedVoxels:'锁定原方块'};
  const label = v => v === CELL.EMPTY ? '空位 ×' : CELL_META[v].label;
  function position(cfg,{viewId,r,c}) {
    const {w,d,h} = cfg.dims;
    const def = VIEW_DEFS[viewId];
    return def.name + '（' + def.coordLabel(w,d,h,r,c) + '）';
  }
  function evidence(cells = [], other = {}) {
    return {cells:cells.map(({viewId,r,c})=>({viewId,r,c})),counts:[],options:[],dims:[],context:[],views:false,...other};
  }

  function clues(cfg) {
    const {w,d,h} = cfg.dims;
    const cells = [];
    for (const viewId of cfg.activeViews) {
      cfg.views[viewId].forEach((row,r) => row.forEach((value,c) => {
        if (value === CELL.UNKNOWN) return;
        const indices = VIEW_DEFS[viewId].ray(w,d,h,r,c).map(([x,y,z]) => voxelIndex(x,y,z,w,d));
        cells.push({viewId,r,c,value,indices});
      }));
    }
    return cells;
  }

  // Each × eliminates the whole line, even if only one red cell is visible in that view.
  function geometry(cfg, cells, candidateId) {
    const {w,d,h} = cfg.dims;
    const volume = w*d*h;
    const empty = cells.filter(cell => cell.value === CELL.EMPTY);
    const excluded = new Map();
    for (const cell of empty) for (const idx of cell.indices) excluded.set(idx,cell);
    const visible = cells.filter(cell => cell.value > 0);
    const open = cell => cell.indices.filter(i => !excluded.has(i));

    // A block that is forced into one location can obscure every deeper block on another ray.
    for (const a of visible) {
      const available = open(a);
      if (available.length !== 1) continue;
      const idx = available[0];
      const b = visible.find(other => other.value !== a.value && open(other)[0] === idx);
      if (!b) continue;
      const [x,y,z] = indexToCoord(idx,w,d);
      const before = b.indices.slice(0,b.indices.indexOf(idx));
      const context = [...new Set([...a.indices,...before].map(i => excluded.get(i)).filter(Boolean))];
      return {
        evidence:evidence([a,b],{context:evidence(context).cells}),
        conflict:position(cfg,a) + '的' + label(a.value) + '只能放在第 ' + (z+1) + ' 层、从左数第 ' + (x+1) +
          ' 列、从前数第 ' + (y+1) + ' 排。从' + position(cfg,b) + '看，最先看到的也是它，不能是' + label(b.value) + '。'
      };
    }

    // If a target color were placed anywhere along A it would be immediately visible
    // in a crossing view that requires a different color at that exact position.
    for (const a of visible) {
      const positions = open(a);
      if (!positions.length) continue;
      const blockers = positions.map(idx => visible.find(b => b.value !== a.value && open(b)[0] === idx));
      if (blockers.some(b => !b)) continue;
      const required = new Set(blockers.map(b => b.value));
      const from = [...new Set(blockers.map(b => VIEW_DEFS[b.viewId].name))].join('、');
      const prior = blockers.flatMap((b,i) => b.indices.slice(0,b.indices.indexOf(positions[i])));
      const context = [...new Set([...a.indices,...prior].map(i => excluded.get(i)).filter(Boolean))];
      const focus = a.viewId === candidateId;
      const secondary = focus ? [...blockers,...context] : context;
      return {evidence:evidence(focus ? [a] : [a,...blockers],{context:evidence(secondary).cells}),
        conflict:position(cfg,a) + '需要' + label(a.value) + '。但在这条视线上，无论放在哪个可用位置，都会被' +
          from + '直接看到，而对应格' + (required.size === 1 ? '都要求' + label(blockers[0].value) : '都要求其他颜色') + '。'};
    }

    const counts = cfg.counts || {};
    const colors = ['black','white','gray'].filter(k => counts[k] > 0 && (k !== 'gray' || cfg.grayEnabled));
    const sum = colors.reduce((n,k)=>n+counts[k],0);
    const need = Math.max(sum,counts.total || 0);
    const fields = counts.total >= need ? ['total'] : colors;
    if (volume - excluded.size < need) {
      // Drop redundant lines. Only show the × cells needed to prove the upper bound.
      let proof = empty;
      const capacity = set => volume - new Set(set.flatMap(c => c.indices)).size;
      for (const cell of empty) {
        const trial = proof.filter(c => c !== cell);
        if (capacity(trial) < need) proof = trial;
      }
      const max = capacity(proof);
      return {evidence:evidence(proof,{counts:fields}),trialTotal:max,
        conflict:'红框中的 × 要求整条视线为空，排除了 ' + (volume-max) + ' 个位置。最多还能放 ' +
          max + ' 块，题设却需要' + (fields[0] === 'total' ? ' ' : '至少 ') + need + ' 块。'};
    }
    if (counts.total != null) {
      const minima = [CELL.WHITE,CELL.BLACK,CELL.GRAY].map(value => {
        const groups = cfg.activeViews.map(id => visible.filter(c => c.viewId === id && c.value === value));
        return groups.sort((a,b) => b.length-a.length)[0];
      }).filter(group => group.length);
      const lower = minima.flat().length;
      if (lower > counts.total) {
        const reasons = minima.map(group => VIEW_DEFS[group[0].viewId].name + '至少要 ' + group.length + ' 块' + label(group[0].value));
        return {evidence:evidence(minima.flat(),{counts:['total']}),trialTotal:lower,
          conflict:reasons.join('，') + '。同一块不能有两种颜色，合起来至少需要 ' + lower + ' 块，但总数只有 ' + counts.total + ' 块。'};
      }
    }
    if (cfg.support && counts.total != null) {
      const high = visible.find(c => c.indices.every(idx => Math.floor(idx/(w*d)) >= counts.total));
      if (high) {
        const layers = Math.min(...high.indices.map(idx => Math.floor(idx/(w*d)))) + 1;
        return {evidence:evidence([high],{counts:['total'],options:['support']}),trialTotal:layers,
          conflict:position(cfg,high) + '有方块。要从底层支撑到第 ' + layers + ' 层，至少需要 ' +
            layers + ' 块，但总数只有 ' + counts.total + ' 块。'};
      }
    }
    return null;
  }

  function describeChange(cfg,cell,value) {
    return position(cfg,cell) + '从' + label(cell.value) + '改为' + label(value);
  }

  // Existing groups are already verified. Compare only specified cells, never the unknowns.
  function compareCandidate(cfg, cells, candidateId, base) {
    if (!candidateId || base?.missingViewId !== candidateId || !base.groups?.length) return null;
    const known = cells.filter(c => c.viewId === candidateId);
    let best;
    for (const [i,group] of base.groups.entries()) {
      const diff = known.filter(c => group.grid[c.r][c.c] !== c.value);
      if (!best || best.diff.length > diff.length) best = {diff,grid:group.grid,index:i+1};
    }
    if (!best?.diff.length) return null;
    const {grid,diff} = best;
    const message = base.exhaustive ? '所有可行选项都与已填的格子不符，最少相差 ' + diff.length + ' 格。'
      : '这个选项与已知条件冲突。红框标出它与一种可行摆法相差的 ' + diff.length + ' 格。';
    const changes = diff.map(c => describeChange(cfg,c,grid[c.r][c.c]));
    return {evidence:evidence(diff),conflict:message,
      suggestion:diff.length <= 2 ? '一种可行改法是把' + changes.join('，把') + '。'
        : '可对照结果列表里的「' + VIEW_DEFS[candidateId].name + ' #' + best.index + '」。红框标出了与这张图不同的格子。'};
  }

  function without(cfg, items) {
    const relaxed = {...cfg, counts:{...cfg.counts}, views:{...cfg.views}};
    for (const {option,count,viewId,r,c} of items) {
      if (option) relaxed[option] = option === 'fixedVoxels' ? [] : false;
      else if (count) relaxed.counts[count] = null;
      else {
        if (relaxed.views[viewId] === cfg.views[viewId]) relaxed.views[viewId] = cloneGrid(cfg.views[viewId]);
        relaxed.views[viewId][r][c] = CELL.UNKNOWN;
      }
    }
    return relaxed;
  }

  // If no direct proof was found, relax one input at a time. A witness is required before
  // displaying any suggested change. Timeouts and cancellations never count as contradictions.
  async function findRepair(cfg,cells,candidateId,signal) {
    const counts = Object.keys(cfg.counts || {}).filter(k => cfg.counts[k] != null && (k !== 'gray' || cfg.grayEnabled));
    const options = ['connected','support','fullCuboid'].filter(k => cfg[k]);
    const trials = [
      ...cells.filter(c => c.viewId === candidateId),
      ...options.map(option => ({option})), ...counts.map(count => ({count})),
      ...cells.filter(c => c.viewId !== candidateId)
    ];
    const deadline = performance.now() + 550;
    let budget = 5200;
    async function probe(excluded) {
      if (signal?.aborted || performance.now() >= deadline || budget <= 0) return null;
      const relaxed = without(cfg,excluded);
      const task = solveAsync(relaxed,{forceModelEnumeration:true,maxModels:1,maxNodes:Math.min(budget,350),chunkMs:8});
      signal?.addEventListener('abort',task.cancel,{once:true});
      const answer = await task.promise;
      signal?.removeEventListener('abort',task.cancel);
      if (signal?.aborted) return null;
      budget -= answer.nodes;
      const model = answer.models[0];
      return {impossible:answer.status === 'unsat' && answer.exhaustive,
        witness:model && verifyModel(model,relaxed).ok ? model : null};
    }

    const excluded = [];
    for (const item of trials) {
      const answer = await probe([item]);
      if (!answer) break;
      if (answer.impossible && !excluded.length) excluded.push(item);
      const model = answer.witness;
      if (!model) continue;
      const {option,count,viewId,r,c} = item;
      if (option) {
        const reason = {connected:'方块无法全部通过面连在一起',support:'有方块下方缺少支撑',fullCuboid:'无法把所有位置填满'};
        const pair = group => {
          const rows = cells.filter(c => c.value > 0 && VIEW_DEFS[c.viewId].group === group);
          return new Set(rows.map(cell => cell.c)).size >= 2 ? rows : [];
        };
        const width = pair('fb'), depth = pair('lr');
        const diagonal = option === 'connected' && cfg.counts?.total === 2 && width.length && depth.length;
        return {evidence:diagonal ? evidence([...width,...depth],{options:[option],counts:['total']}) : evidence([],{options:[option]}),
          conflict:diagonal ? '两块要占两列，还要占前后两排，只能斜着摆。它们无法通过一个面相连。' :
            '在其余条件不变时，' + reason[option] + '。',
          suggestion:'已验证，取消「' + names[option] + '」后可以摆出模型。请先确认题目是否要求这一项。'};
      }
      if (count) return {evidence:evidence([],{counts:[count]}),
        conflict:'按其余条件摆放时，' + names[count] + '不能等于 ' + cfg.counts[count] + '。',
        suggestion:'已验证，把' + names[count] + '改为 ' + model.counts()[count] + ' 可以摆出来。'};
      const replacement = model.projectView(viewId)[r][c];
      if (replacement !== item.value) return {evidence:evidence([item]),
        conflict:'保持其余条件不变，' + position(cfg,item) + '不可能是' + label(item.value) + '。',
        suggestion:'已验证，这一格改为' + label(replacement) + '可以摆出来。'};
    }
    // Several independent contradictions can require more than one edit. Discard a clue
    // only after verifying the remaining subset is itself impossible, even at a limit.
    if (cfg.fixedVoxels?.length) trials.push({option:'fixedVoxels'});
    const sets = [
      ...cfg.activeViews.map(id => trials.filter(item => item.viewId === id)),
      ...trials.map(item => [item])
    ];
    for (const group of sets) {
      const drop = group.filter(item => !excluded.includes(item));
      if (!drop.length) continue;
      const answer = await probe([...excluded,...drop]);
      if (!answer) break;
      if (answer.impossible) excluded.push(...drop);
    }
    const keep = trials.filter(item => !excluded.includes(item));
    if (!keep.length || signal?.aborted) return null;
    const marked = keep.filter(item => item.viewId);
    const fields = keep.filter(item => item.count).map(item => item.count);
    const rules = keep.filter(item => item.option).map(item => item.option);
    return {evidence:evidence(marked,{counts:fields,options:rules}),
      conflict:'红框中的条件合在一起就已经无解，不能据此判断某一格填错。请一起核对这些条件。'};
  }

  async function explain(cfg,result,{candidateId,base,signal} = {}) {
    if (result.status !== 'unsat' || !result.exhaustive || signal?.aborted || result.evidence) return result;
    const cells = clues(cfg);
    const alternative = compareCandidate(cfg,cells,candidateId,base);
    const problem = geometry(cfg,cells,candidateId) || alternative || await findRepair(cfg,cells,candidateId,signal);
    if (alternative?.evidence.cells.length === 1 && problem !== alternative) {
      const fix = alternative.evidence.cells[0];
      if (problem.evidence.cells.some(cell => cell.viewId === fix.viewId && cell.r === fix.r && cell.c === fix.c)) {
        problem.suggestion = alternative.suggestion;
      }
    }
    if (problem?.trialTotal != null && !candidateId && !signal?.aborted) {
      // A bound is not a guarantee. Only show a correction if all the other inputs still match.
      const corrected = {...cfg,counts:{...cfg.counts,total:problem.trialTotal}};
      const trial = solveAsync(corrected,{forceModelEnumeration:true,maxModels:1,maxNodes:350,chunkMs:8});
      signal?.addEventListener('abort',trial.cancel,{once:true});
      const model = (await trial.promise).models[0];
      signal?.removeEventListener('abort',trial.cancel);
      if (model && verifyModel(model,corrected).ok) {
        problem.suggestion = '已验证，把总块数改为 ' + model.counts().total + ' 可以摆出来。';
      }
    }
    if (problem) delete problem.trialTotal;
    if (signal?.aborted) return result;
    return problem ? {...result,...problem} : {...result,
      conflict:'所有条件放在一起没有可行摆法。暂时无法定位到某一格，请先核对空位、块数和附加条件。'};
  }
  global.SpatialDiagnosis = {explain};
})(typeof window !== 'undefined' ? window : globalThis);
