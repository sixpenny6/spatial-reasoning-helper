/*
 * 行测数量关系 · 行程问题辅助助手 — 主应用控制器
 */
(function () {
  'use strict';

  const {
    EPS,
    UNIT_SYSTEMS,
    PRESETS,
    formatNumber,
    solveMotion,
    sampleMotion,
  } = window.QuantMotionCore;

  const {
    buildSolutionSteps,
    buildGuidedHints,
  } = window.QuantMotionSteps;

  const { MotionStage } = window.QuantMotionCanvas;
  const workspace = window.QuantMotionWorkspace;

  const $ = sel => document.querySelector(sel);
  const $$ = sel => Array.from(document.querySelectorAll(sel));

  const state = {
    config: { ...PRESETS[0].config },
    viewMode: 'split',
    playbackRate: 1,
    pauseAtEvent: true,
    showGapBracket: true,
    showLeadShade: true,
    currentTime: 0,
    playing: false,
    solution: null,
    stepData: null,
    hints: [],
    revealedHints: 0,
    activeHighlight: null,
    activeStepIdx: -1,
    activePresetId: '',
  };

  let rafId = null;
  let lastFrameTs = 0;
  let toastTimer = null;
  let tour = null;
  let initializing = true;
  let isPreviewExample = false;

  const stage = new MotionStage($('#motionCanvas'), {
    onScrubTime(t) {
      pausePlayback();
      setCurrentTime(t, { fromUserScrub: true });
    },
    onJumpTime(t, label) {
      pausePlayback();
      setCurrentTime(t);
      if (state.solution && state.solution.status === 'solved' && Math.abs(t - state.solution.tEvent) < 1e-4) {
        signalLesson('jumped-event');
      }
      if (label) showToast(`已定位到：${label}`);
    },
  });

  function showToast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2400);
  }

  function persistDraft() {
    if (initializing || tour || isPreviewExample) return;
    const ok = workspace.saveDraft(workspace.pack(state));
    $('#saveStatus').textContent = ok ? '草稿已保存到本机' : '草稿未保存，可下载文件';
  }

  function pausePlayback() {
    state.playing = false;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    updatePlayButton();
  }

  function updatePlayButton() {
    const btn = $('#btnPlayPause');
    btn.textContent = state.playing ? '⏸ 暂停' : '▶ 播放';
    btn.setAttribute('aria-pressed', state.playing ? 'true' : 'false');
  }

  function startPlayback() {
    if (!state.solution || state.solution.status === 'invalid') {
      showToast('请先修正不合法的红框参数。');
      return;
    }
    const sol = state.solution;
    // 若已在末尾，自动从头播放
    if (state.currentTime >= sol.tMax - 1e-4) {
      state.currentTime = 0;
    }
    // 若当前正好停在相遇/追上点，继续向后演示反超/擦肩；若再次接近末尾会复位
    state.playing = true;
    lastFrameTs = performance.now();
    updatePlayButton();
    signalLesson('played');

    const tick = (now) => {
      if (!state.playing) return;
      const dtReal = Math.min(0.1, (now - lastFrameTs) / 1000);
      lastFrameTs = now;
      const baseDurationSec = 6.0; // 默认 1× 约 6 秒播完整程
      const simSpeed = (sol.tMax / baseDurationSec) * state.playbackRate;
      const prevT = state.currentTime;
      let nextT = prevT + dtReal * simSpeed;

      // 到达相遇/追上瞬间自动暂停，便于观察精确数值
      if (state.pauseAtEvent && sol.status === 'solved' && Number.isFinite(sol.tEvent) &&
          prevT < sol.tEvent - 1e-6 && nextT >= sol.tEvent) {
        nextT = sol.tEvent;
        setCurrentTime(nextT);
        pausePlayback();
        showToast(sol.config.mode === 'meet' ? '已到达相遇瞬间！再点播放可继续观察擦肩而过。' : '已到达追上瞬间！再点播放可继续观察反超。');
        return;
      }

      if (nextT >= sol.tMax) {
        setCurrentTime(sol.tMax);
        pausePlayback();
        return;
      }

      setCurrentTime(nextT);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  function setCurrentTime(t, opts = {}) {
    if (!state.solution) return;
    const clamped = Math.max(0, Math.min(state.solution.tMax, Number.isFinite(t) ? t : 0));
    state.currentTime = clamped;
    const ratio = state.solution.tMax > EPS ? clamped / state.solution.tMax : 0;
    $('#timelineSlider').value = String(Math.round(ratio * 1000));
    renderTimeReadout();
    renderLiveInspector();
    stage.setState({ currentTime: clamped });
    if (opts.fromUserScrub) {
      signalLesson('scrubbed');
    }
  }

  function setHighlight(kind, label, focusTime) {
    state.activeHighlight = kind;
    const bar = $('#clearHighlightBar');
    if (kind) {
      $('#clearHighlightLabel').textContent = label || '正在高亮对应分析区域';
      bar.classList.remove('hidden');
      $('#btnClearHintHighlight').classList.remove('hidden');
      if (Number.isFinite(focusTime)) {
        pausePlayback();
        setCurrentTime(focusTime);
      }
    } else {
      bar.classList.add('hidden');
      $('#btnClearHintHighlight').classList.add('hidden');
      state.activeStepIdx = -1;
      $$('#stepsList .step-card').forEach(c => c.classList.remove('active'));
      $$('#hintContent .hint-step').forEach(c => c.classList.remove('active'));
    }
    stage.setState({ options: { activeHighlight: kind } });
  }

  function syncUnitLabelsAndRanges() {
    const u = UNIT_SYSTEMS[state.config.unit];
    $$('[data-unit-dist]').forEach(el => { el.textContent = u.distShort; });
    $$('[data-unit-speed]').forEach(el => { el.textContent = u.speed; });
    $$('[data-unit-time]').forEach(el => { el.textContent = u.timeShort; });

    const setRange = (sliderId, numId, min, max, step, val) => {
      const slider = $(sliderId);
      const num = $(numId);
      const dynMax = Math.max(max, Number.isFinite(val) ? Math.ceil(val * 1.4 / step) * step : max);
      slider.min = String(min);
      slider.max = String(dynMax);
      slider.step = String(step);
      num.step = String(step);
      slider.value = String(Number.isFinite(val) ? val : min);
      if (document.activeElement !== num) {
        num.value = Number.isFinite(val) ? String(val) : '';
      }
    };

    setRange('#rngDistance', '#numDistance', u.distMin, u.distMax, u.distStep, state.config.distance);
    setRange('#rngVA', '#numVA', u.speedMin, u.speedMax, u.speedStep, state.config.vA);
    setRange('#rngVB', '#numVB', u.speedMin, u.speedMax, u.speedStep, state.config.vB);
    setRange('#rngTA', '#numTA', u.timeMin, u.timeMax, u.timeStep, state.config.tA);
    setRange('#rngTB', '#numTB', u.timeMin, u.timeMax, u.timeStep, state.config.tB);
  }

  function syncLeftPanelUI() {
    const cfg = state.config;
    const isMeet = cfg.mode === 'meet';
    const isAsync = cfg.timing === 'async';

    $$('.mode-tab').forEach(btn => {
      const active = btn.dataset.mode === cfg.mode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    $$('[data-timing]').forEach(btn => {
      const active = btn.dataset.timing === cfg.timing;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    $$('[data-unit]').forEach(btn => {
      const active = btn.dataset.unit === cfg.unit;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    $('#scenarioBadge').textContent = `${isMeet ? '相遇' : '追及'} · ${isAsync ? '非同时' : '同时'}`;
    $('#modeBriefText').textContent = isMeet
      ? '甲从左端 A 向右，乙从右端 B 向左，相向而行。'
      : '甲从起点 A 向右追赶，乙在前方距 A 为 D 处同向向右（D = 0 表示同地出发）。';
    $('#lblDistance').textContent = isMeet ? '两地初始距离 D' : '初始距离 D（0 同地）';
    $('#lblVA').textContent = isMeet ? '甲速度（A → 右）' : '甲速度（追赶）';
    $('#lblVB').textContent = isMeet ? '乙速度（B → 左）' : '乙速度（被追）';

    $('#rowTA').classList.toggle('hidden', !isAsync);
    $('#rngTA').classList.toggle('hidden', !isAsync);
    $('#rowTB').classList.toggle('hidden', !isAsync);
    $('#rngTB').classList.toggle('hidden', !isAsync);
    $('#asyncQuickBar').classList.toggle('hidden', !isAsync);

    syncUnitLabelsAndRanges();
  }

  function renderTimeReadout() {
    const sol = state.solution;
    const u = sol.unit;
    $('#timeReadout').textContent = `t = ${formatNumber(state.currentTime, 2)} / ${formatNumber(sol.tMax, 2)} ${u.time}`;
  }

  function renderKeyframes() {
    const sol = state.solution;
    const markers = $('#keyframeMarkers');
    markers.innerHTML = '';

    for (const kf of sol.keyframes) {
      const pct = sol.tMax > EPS ? Math.max(0, Math.min(100, (kf.t / sol.tMax) * 100)) : 0;
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = `kf-dot ${kf.kind}`;
      dot.style.left = `${pct}%`;
      dot.title = `${kf.label}（t = ${formatNumber(kf.t, 2)} ${sol.unit.time}）`;
      dot.setAttribute('aria-label', dot.title);
      dot.addEventListener('click', () => {
        pausePlayback();
        setCurrentTime(kf.t);
        if (kf.id === 'align') signalLesson('jumped-align');
        if (kf.id === 'event') signalLesson('jumped-event');
      });
      markers.appendChild(dot);
    }

    const alignBtn = $('#btnJumpAlign');
    const eventBtn = $('#btnJumpEvent');

    if (sol.leadTime > EPS) {
      alignBtn.classList.remove('hidden');
      alignBtn.textContent = `时间对齐 (t=${formatNumber(sol.tAlign, 2)})`;
    } else {
      alignBtn.classList.add('hidden');
    }

    if (sol.status === 'solved' && Number.isFinite(sol.tEvent)) {
      eventBtn.classList.remove('hidden');
      const word = sol.config.mode === 'meet' ? '相遇瞬间' : '追上瞬间';
      eventBtn.textContent = `跳到${word} (t=${formatNumber(sol.tEvent, 2)})`;
    } else {
      eventBtn.classList.add('hidden');
    }
  }

  function renderLiveInspector() {
    const sol = state.solution;
    const u = sol.unit;
    const metricsEl = $('#liveMetrics');
    const noteEl = $('#inspectorNote');

    if (sol.status === 'invalid') {
      metricsEl.innerHTML = '<span class="live-chip">请先修正左侧红色标记的参数</span>';
      noteEl.textContent = sol.issues.map(i => i.message).join(' ');
      return;
    }

    const s = sampleMotion(sol, state.currentTime);
    const isMeet = sol.config.mode === 'meet';
    const gapLabel = s.stage === 'at-event'
      ? (isMeet ? '★ 已相遇（间距 0）' : '★ 已追上（间距 0）')
      : (s.signedGap < -EPS
        ? (isMeet ? `已擦肩相距 ${formatNumber(s.gap)} ${u.distShort}` : `甲已反超 ${formatNumber(s.gap)} ${u.distShort}`)
        : `当前相距 ${formatNumber(s.gap)} ${u.distShort}`);

    metricsEl.innerHTML =
      `<span class="live-chip a">甲位置 ${formatNumber(s.xA)} ${u.distShort}（已走 ${formatNumber(s.distA)}）</span>` +
      `<span class="live-chip b">乙位置 ${formatNumber(s.xB)} ${u.distShort}（已走 ${formatNumber(s.distB)}）</span>` +
      `<span class="live-chip ${s.stage === 'at-event' ? 'event' : 'gap'}">${gapLabel}</span>`;

    let desc = '';
    if (s.stage === 'before-start') {
      desc = '两车均尚未出发，等待最早出发时刻到来。';
    } else if (s.stage === 'solo-lead') {
      const who = sol.leader === 'A' ? '甲' : '乙';
      const other = sol.follower === 'A' ? '甲' : '乙';
      desc = `【独行阶段】${who}已先出发，${other}尚未动身；两车间距仅按${who}的速度变化。`;
    } else if (s.stage === 'at-event') {
      desc = isMeet
        ? `【相遇瞬间】甲走 ${formatNumber(s.distA)} ${u.dist} + 乙走 ${formatNumber(s.distB)} ${u.dist} = 总路程 ${formatNumber(sol.config.distance)} ${u.dist}。`
        : `【追上瞬间】甲走 ${formatNumber(s.distA)} ${u.dist} − 乙走 ${formatNumber(s.distB)} ${u.dist} = 初始间距 ${formatNumber(sol.config.distance)} ${u.dist}。`;
    } else if (s.stage === 'after-event') {
      desc = isMeet
        ? '两车已擦肩而过并继续各自匀速前行，可将时间轴拖回绿点复盘相遇瞬间。'
        : '甲已经反超乙并继续拉大领先优势，可将时间轴拖回绿点复盘追上瞬间。';
    } else if (sol.status === 'unreachable') {
      desc = sol.reason === 'equal-speed'
        ? `双方速度相等（${formatNumber(sol.config.vA)} ${u.speed}），间距恒定不变。`
        : `甲慢于乙，每 ${u.time} 距离反增 ${formatNumber(sol.config.vB - sol.config.vA)} ${u.dist}，永远无法追上。`;
    } else {
      desc = isMeet
        ? `【共同相向阶段】每 ${u.time} 两车合计靠近 ${formatNumber(sol.relativeSpeed)} ${u.dist}（速度和）。`
        : `【共同追及阶段】每 ${u.time} 甲净追近乙 ${formatNumber(sol.relativeSpeed)} ${u.dist}（速度差）。`;
    }
    noteEl.textContent = desc;
  }

  function renderRightPanel() {
    const sol = state.solution;
    const data = state.stepData;

    // 1. 状态徽章
    const badge = $('#statusBadge');
    badge.textContent = data.badge.text;
    badge.className = `cred-badge ${data.badge.tone}`;

    // 2. 冲突红框标记（左栏）
    $$('[data-field]').forEach(el => el.classList.remove('conflict-target'));
    if (data.diagnosis && Array.isArray(data.diagnosis.fields)) {
      for (const field of data.diagnosis.fields) {
        const el = document.querySelector(`[data-field="${field}"]`);
        if (el) el.classList.add('conflict-target');
      }
    }

    // 3. 指标卡
    const grid = $('#metricsGrid');
    grid.innerHTML = '';
    for (const m of data.metrics) {
      const box = document.createElement('div');
      box.className = `metric-box${m.accent ? ' accent' : ''}${m.danger ? ' danger' : ''}`;
      const lbl = document.createElement('div');
      lbl.className = 'metric-label';
      lbl.textContent = m.label;
      const val = document.createElement('div');
      val.className = 'metric-val';
      val.textContent = m.value;
      box.append(lbl, val);
      grid.appendChild(box);
    }

    // 4. 边界诊断卡
    const diagBox = $('#diagnosisBox');
    if (data.diagnosis) {
      diagBox.classList.remove('hidden');
      diagBox.classList.toggle('warn', data.badge.tone === 'warn');
      diagBox.innerHTML = '';
      const strong = document.createElement('strong');
      strong.textContent = data.diagnosis.title;
      const p = document.createElement('div');
      p.textContent = data.diagnosis.text;
      diagBox.append(strong, p);
      if (data.diagnosis.suggestion) {
        const sug = document.createElement('div');
        sug.className = 'diag-suggestion';
        sug.textContent = data.diagnosis.suggestion;
        diagBox.appendChild(sug);
      }
      if (data.diagnosis.quickFix) {
        const fixBtn = document.createElement('button');
        fixBtn.type = 'button';
        fixBtn.className = 'btn-sm btn-accent-soft';
        fixBtn.textContent = data.diagnosis.quickFix.label;
        fixBtn.addEventListener('click', () => {
          applyConfigPatch(data.diagnosis.quickFix.patch, { resetTime: true });
          showToast('已按建议调整参数，可播放动画观察变化。');
        });
        diagBox.appendChild(fixBtn);
      }
    } else {
      diagBox.classList.add('hidden');
    }

    // 5. 分步提示
    renderHintsUI();

    // 6. 完整解题步骤
    const list = $('#stepsList');
    list.innerHTML = '';
    if (data.steps.length === 0) {
      list.innerHTML = '<p class="hint-intro">修正参数后这里会展示对应的计算公式与代入步骤。</p>';
    } else {
      data.steps.forEach((step, idx) => {
        const card = document.createElement('div');
        card.className = `step-card${idx === state.activeStepIdx ? ' active' : ''}`;
        card.innerHTML =
          `<div class="step-head"><span class="step-num">${step.stepNo}</span><span class="step-title"></span></div>` +
          `<div class="formula-pill"></div>` +
          `<div class="step-calc"></div>`;
        card.querySelector('.step-title').textContent = step.title;
        card.querySelector('.formula-pill').textContent = step.formula;
        card.querySelector('.step-calc').textContent = step.calc;
        card.addEventListener('click', () => {
          state.activeStepIdx = idx;
          $$('#stepsList .step-card').forEach((c, i) => c.classList.toggle('active', i === idx));
          setHighlight(step.highlight, `步骤 ${step.stepNo}：${step.title}`, step.focusTime);
        });
        list.appendChild(card);
      });
    }

    // 7. 比例法视角
    const ratioBox = $('#ratioBox');
    if (data.ratioInsight) {
      ratioBox.classList.remove('hidden');
      ratioBox.innerHTML = '';
      const strong = document.createElement('strong');
      strong.textContent = data.ratioInsight.title;
      const body = document.createElement('div');
      body.textContent = data.ratioInsight.text;
      ratioBox.append(strong, body);
    } else {
      ratioBox.classList.add('hidden');
    }

    // 8. 单位换算提示
    $('#unitTip').textContent = sol.unit.conversionTip;
  }

  function renderHintsUI() {
    const container = $('#hintContent');
    const hints = state.hints;
    const nextBtn = $('#btnNextHint');

    if (hints.length === 0) {
      container.innerHTML = '<p class="hint-intro">当前无可展示的分步提示。</p>';
      nextBtn.disabled = true;
      nextBtn.textContent = '显示提示';
      return;
    }

    if (state.revealedHints === 0) {
      container.innerHTML = '<p class="hint-intro">先别急着看下方公式，试着自己想一想，点「显示提示」逐步核对关键突破口。</p>';
      nextBtn.disabled = false;
      nextBtn.textContent = `显示第 1 步提示（共 ${hints.length} 步）`;
      return;
    }

    container.innerHTML = '';
    for (let i = 0; i < state.revealedHints && i < hints.length; i++) {
      const h = hints[i];
      const div = document.createElement('div');
      div.className = `hint-step${i === state.revealedHints - 1 && state.activeHighlight === h.highlight ? ' active' : ''}`;
      const strong = document.createElement('strong');
      strong.textContent = h.title;
      const q = document.createElement('div');
      q.className = 'hint-q';
      q.textContent = '思考：' + h.question;
      const a = document.createElement('div');
      a.className = 'hint-a';
      a.textContent = h.answer;
      div.append(strong, q, a);
      div.addEventListener('click', () => {
        $$('#hintContent .hint-step').forEach(el => el.classList.remove('active'));
        div.classList.add('active');
        setHighlight(h.highlight, h.title, h.focusTime);
      });
      container.appendChild(div);
    }

    if (state.revealedHints >= hints.length) {
      nextBtn.disabled = true;
      nextBtn.textContent = '已展示全部提示';
    } else {
      nextBtn.disabled = false;
      nextBtn.textContent = `显示第 ${state.revealedHints + 1} 步提示`;
    }
  }

  function recompute(opts = {}) {
    const prevSol = state.solution;
    state.solution = solveMotion(state.config);
    state.stepData = buildSolutionSteps(state.solution);
    state.hints = buildGuidedHints(state.solution);
    if (opts.resetHints) {
      state.revealedHints = 0;
      state.activeHighlight = null;
      state.activeStepIdx = -1;
      $('#clearHighlightBar').classList.add('hidden');
      $('#btnClearHintHighlight').classList.add('hidden');
    } else {
      state.revealedHints = Math.min(state.revealedHints, state.hints.length);
    }

    if (opts.resetTime) {
      state.currentTime = 0;
    } else if (prevSol && prevSol.tMax > EPS) {
      state.currentTime = Math.min(state.currentTime, state.solution.tMax);
    }

    syncLeftPanelUI();
    renderKeyframes();
    renderRightPanel();
    stage.setState({
      solution: state.solution,
      currentTime: state.currentTime,
      viewMode: state.viewMode,
      options: {
        showGapBracket: state.showGapBracket,
        showLeadShade: state.showLeadShade,
        activeHighlight: state.activeHighlight,
      },
    });
    setCurrentTime(state.currentTime);
    persistDraft();
  }

  function applyConfigPatch(patch, opts = {}) {
    pausePlayback();
    state.config = { ...state.config, ...patch };
    recompute({ resetTime: Boolean(opts.resetTime), resetHints: Boolean(opts.resetHints) });

    // 检查新手跟练条件
    if (tour) {
      if (tour.id === 'meet' && state.config.vA >= 85) signalLesson('va-increased');
      if (tour.id === 'chase' && state.solution.status === 'solved') signalLesson('chase-solved');
    }
  }

  function loadPreset(presetId, { keepTour = false } = {}) {
    const preset = PRESETS.find(p => p.id === presetId);
    if (!preset) return;
    if (!keepTour && !isPreviewExample) {
      workspace.backupBeforeExample(workspace.pack(state));
    }
    pausePlayback();
    state.activePresetId = preset.id;
    state.config = { ...preset.config };
    $('#presetSelect').value = preset.id;
    $('#contextBannerTitle').textContent = preset.title;
    $('#contextBannerDesc').textContent = preset.note;
    $('#contextBanner').classList.remove('hidden');
    recompute({ resetTime: true, resetHints: true });
  }

  // =========================================================
  // Guided Interactive Lessons (新手跟练)
  // =========================================================
  function clearLessonFocus() {
    $$('.lesson-focus').forEach(el => el.classList.remove('lesson-focus'));
  }

  function startLesson(lessonId) {
    const def = workspace.LESSONS[lessonId];
    if (!def) return;
    const savedBefore = workspace.pack(state);
    const prevPreset = state.activePresetId;
    tour = {
      id: lessonId,
      def,
      stepIdx: 0,
      stepDone: false,
      savedBefore,
      prevPreset,
    };
    $('#guideDialog').close();
    loadPreset(def.presetId, { keepTour: true });
    $('#lesson').classList.remove('hidden');
    renderLessonStep();
  }

  function renderLessonStep() {
    if (!tour) return;
    clearLessonFocus();
    const step = tour.def.steps[tour.stepIdx];
    $('#lessonStep').textContent = `练习 ${tour.stepIdx + 1}/${tour.def.steps.length}`;
    $('#lessonCopy').textContent = tour.stepDone ? step.doneCopy : step.copy;
    $('#lessonDemo').classList.toggle('hidden', tour.stepDone);
    const isLast = tour.stepIdx === tour.def.steps.length - 1;
    $('#lessonNext').textContent = isLast ? '完成练习' : '下一步';
    $('#lessonNext').disabled = !tour.stepDone;

    const target = $(step.target);
    if (target) {
      target.classList.add('lesson-focus');
      target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  function signalLesson(eventName) {
    if (!tour || tour.stepDone) return;
    const step = tour.def.steps[tour.stepIdx];
    if (step.event === eventName) {
      tour.stepDone = true;
      renderLessonStep();
    }
  }

  function runLessonDemo() {
    if (!tour) return;
    const step = tour.def.steps[tour.stepIdx];
    switch (step.demoAction) {
      case 'play-to-event':
        startPlayback();
        break;
      case 'set-va-90':
        applyConfigPatch({ vA: 95 });
        break;
      case 'show-split':
        setViewMode('st');
        break;
      case 'play-preview':
        startPlayback();
        break;
      case 'set-va-75':
        applyConfigPatch({ vA: 75 });
        break;
      case 'jump-event':
        if (state.solution.status === 'solved') {
          pausePlayback();
          setCurrentTime(state.solution.tEvent);
          signalLesson('jumped-event');
        }
        break;
      case 'jump-align':
        pausePlayback();
        setCurrentTime(state.solution.tAlign);
        signalLesson('jumped-align');
        break;
      case 'show-hint':
        revealNextHint();
        break;
      case 'scrub-to-event':
        pausePlayback();
        setCurrentTime(state.solution.tEvent * 0.75, { fromUserScrub: true });
        break;
      default:
        break;
    }
  }

  function finishLesson() {
    if (!tour) return;
    const restoreSnap = tour.savedBefore;
    tour = null;
    clearLessonFocus();
    $('#lesson').classList.add('hidden');
    pausePlayback();
    try {
      workspace.restore(state, restoreSnap);
    } catch { /* fallback keep current */ }
    $('#contextBanner').classList.add('hidden');
    $('#presetSelect').value = '';
    setViewMode(state.viewMode, { silent: true });
    recompute({ resetTime: true, resetHints: true });
    showToast('已退出跟练并恢复原工作台。');
  }

  function setViewMode(mode, { silent = false } = {}) {
    state.viewMode = mode;
    $$('#viewSwitchBar .cam-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.view === mode);
    });
    stage.setState({ viewMode: mode });
    if (!silent) {
      persistDraft();
      if (mode === 'st' || mode === 'split') signalLesson('view-st');
    }
  }

  function revealNextHint() {
    if (state.revealedHints >= state.hints.length) return;
    const hint = state.hints[state.revealedHints];
    state.revealedHints += 1;
    renderHintsUI();
    setHighlight(hint.highlight, hint.title, hint.focusTime);
    signalLesson('hint-shown');
  }

  // =========================================================
  // Library Dialog (我的存档)
  // =========================================================
  function renderLibraryDialog() {
    const listEl = $('#saveList');
    const notice = $('#saveNotice');
    notice.textContent = '';
    listEl.innerHTML = '';

    const backup = workspace.loadBackup();
    if (backup && backup.config) {
      const row = document.createElement('div');
      row.className = 'save-item save-backup';
      const meta = document.createElement('div');
      meta.className = 'save-meta';
      const title = document.createElement('strong');
      title.textContent = '切换示例前的草稿备份';
      const sub = document.createElement('small');
      sub.textContent = `${backup.config.mode === 'meet' ? '相遇' : '追及'} · D=${backup.config.distance} · v甲=${backup.config.vA} · v乙=${backup.config.vB}`;
      meta.append(title, sub);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-sm btn-accent-soft';
      btn.textContent = '恢复草稿';
      btn.addEventListener('click', () => {
        workspace.restore(state, backup);
        isPreviewExample = false;
        $('#contextBanner').classList.add('hidden');
        $('#presetSelect').value = '';
        recompute({ resetTime: true, resetHints: true });
        $('#libraryDialog').close();
        showToast('已恢复切换示例前的草稿。');
      });
      row.append(meta, btn);
      listEl.appendChild(row);
    }

    const saves = workspace.listSaves();
    if (saves.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'hint-micro';
      empty.textContent = '还没有命名存档。可以在上方输入题名后点「保存题目」。';
      listEl.appendChild(empty);
      return;
    }

    for (const item of saves) {
      const row = document.createElement('div');
      row.className = 'save-item';
      const meta = document.createElement('div');
      meta.className = 'save-meta';
      const title = document.createElement('strong');
      title.textContent = item.name;
      const cfg = item.snapshot.config;
      const sub = document.createElement('small');
      sub.textContent = `${cfg.mode === 'meet' ? '相遇' : '追及'} · ${cfg.timing === 'async' ? '非同时' : '同时'} · D=${cfg.distance} · v甲=${cfg.vA} · v乙=${cfg.vB}`;
      meta.append(title, sub);

      const actions = document.createElement('div');
      actions.className = 'save-actions';
      const loadBtn = document.createElement('button');
      loadBtn.type = 'button';
      loadBtn.className = 'btn-xs btn-accent-soft';
      loadBtn.textContent = '载入';
      loadBtn.addEventListener('click', () => {
        try {
          workspace.restore(state, item.snapshot);
          isPreviewExample = false;
          $('#contextBanner').classList.add('hidden');
          $('#presetSelect').value = '';
          recompute({ resetTime: true, resetHints: true });
          $('#libraryDialog').close();
          showToast(`已载入：${item.name}`);
        } catch (err) {
          notice.textContent = err.message;
        }
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-xs';
      delBtn.textContent = '删除';
      delBtn.addEventListener('click', () => {
        if (delBtn.dataset.confirm !== '1') {
          delBtn.dataset.confirm = '1';
          delBtn.textContent = '确认删除?';
          return;
        }
        workspace.deleteNamed(item.id);
        renderLibraryDialog();
      });

      actions.append(loadBtn, delBtn);
      row.append(meta, actions);
      listEl.appendChild(row);
    }
  }

  // =========================================================
  // Event Binding
  // =========================================================
  function populatePresets() {
    const sel = $('#presetSelect');
    for (const p of PRESETS) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.title;
      sel.appendChild(opt);
    }
  }

  function bindEvents() {
    // Mode Tabs
    $$('.mode-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode;
        if (mode === state.config.mode) return;
        const patch = { mode };
        // 从追及切相遇时若 D=0，自动给一个合理距离方便立即观看
        if (mode === 'meet' && state.config.distance === 0) {
          patch.distance = state.config.unit === 'kmh' ? 300 : 600;
        }
        // 从相遇切追及时若 vA <= vB 且默认体验，保持原值方便考生直接观察变化
        applyConfigPatch(patch, { resetTime: true, resetHints: true });
      });
    });

    // Timing & Unit
    $$('[data-timing]').forEach(btn => {
      btn.addEventListener('click', () => {
        const timing = btn.dataset.timing;
        const patch = { timing };
        if (timing === 'async' && Math.abs(state.config.tA - state.config.tB) < EPS) {
          const step = UNIT_SYSTEMS[state.config.unit].timeStep * 2;
          if (state.config.mode === 'chase') {
            patch.tB = 0;
            patch.tA = step;
          } else {
            patch.tA = 0;
            patch.tB = step;
          }
        }
        applyConfigPatch(patch, { resetTime: true, resetHints: true });
      });
    });

    $$('[data-unit]').forEach(btn => {
      btn.addEventListener('click', () => {
        const unit = btn.dataset.unit;
        if (unit === state.config.unit) return;
        const defaults = {
          kmh: { distance: state.config.mode === 'meet' ? 300 : 120, vA: 80, vB: 50, tA: state.config.timing === 'async' ? (state.config.mode === 'chase' ? 1 : 0) : 0, tB: state.config.timing === 'async' ? (state.config.mode === 'meet' ? 1 : 0) : 0 },
          mmin: { distance: state.config.mode === 'meet' ? 1200 : 480, vA: 180, vB: 60, tA: state.config.timing === 'async' ? (state.config.mode === 'chase' ? 5 : 0) : 0, tB: state.config.timing === 'async' ? (state.config.mode === 'meet' ? 4 : 0) : 0 },
          ms: { distance: state.config.mode === 'meet' ? 400 : 150, vA: 15, vB: 10, tA: state.config.timing === 'async' ? (state.config.mode === 'chase' ? 6 : 0) : 0, tB: state.config.timing === 'async' ? (state.config.mode === 'meet' ? 5 : 0) : 0 },
        };
        applyConfigPatch({ unit, ...defaults[unit] }, { resetTime: true, resetHints: true });
        showToast(`已切换单位为 ${UNIT_SYSTEMS[unit].label}`);
      });
    });

    // Numeric & Range Parameter Binding
    const bindParam = (numSel, rngSel, field) => {
      const num = $(numSel);
      const rng = $(rngSel);
      num.addEventListener('input', () => {
        const raw = num.value.trim();
        const val = raw === '' ? NaN : Number(raw);
        if (Number.isFinite(val)) {
          if (val > Number(rng.max)) rng.max = String(val);
          rng.value = String(val);
        }
        applyConfigPatch({ [field]: val });
      });
      rng.addEventListener('input', () => {
        const val = Number(rng.value);
        num.value = String(val);
        applyConfigPatch({ [field]: val });
      });
    };

    bindParam('#numDistance', '#rngDistance', 'distance');
    bindParam('#numVA', '#rngVA', 'vA');
    bindParam('#numVB', '#rngVB', 'vB');
    bindParam('#numTA', '#rngTA', 'tA');
    bindParam('#numTB', '#rngTB', 'tB');

    // Quick Async Buttons
    $('#btnALead').addEventListener('click', () => {
      const step = UNIT_SYSTEMS[state.config.unit].timeStep * 2;
      applyConfigPatch({ timing: 'async', tA: 0, tB: step }, { resetTime: true });
    });
    $('#btnBLead').addEventListener('click', () => {
      const step = UNIT_SYSTEMS[state.config.unit].timeStep * 2;
      applyConfigPatch({ timing: 'async', tA: step, tB: 0 }, { resetTime: true });
    });
    $('#btnSwapTimes').addEventListener('click', () => {
      applyConfigPatch({ tA: state.config.tB, tB: state.config.tA }, { resetTime: true });
    });

    $('#btnResetParams').addEventListener('click', () => {
      $('#contextBanner').classList.add('hidden');
      $('#presetSelect').value = '';
      state.activePresetId = '';
      applyConfigPatch({ ...PRESETS[0].config }, { resetTime: true, resetHints: true });
      showToast('已恢复默认参数。');
    });

    // Preset Selector & Banner
    $('#presetSelect').addEventListener('change', (e) => {
      if (!e.target.value) return;
      loadPreset(e.target.value);
    });
    $('#btnCloseBanner').addEventListener('click', () => {
      $('#contextBanner').classList.add('hidden');
    });

    // View Modes & Canvas Toggles
    $$('#viewSwitchBar .cam-btn').forEach(btn => {
      btn.addEventListener('click', () => setViewMode(btn.dataset.view));
    });
    $('#chkGapBracket').addEventListener('change', (e) => {
      state.showGapBracket = e.target.checked;
      stage.setState({ options: { showGapBracket: state.showGapBracket } });
      persistDraft();
    });
    $('#chkLeadShade').addEventListener('change', (e) => {
      state.showLeadShade = e.target.checked;
      stage.setState({ options: { showLeadShade: state.showLeadShade } });
      persistDraft();
    });
    $('#chkPauseAtEvent').addEventListener('change', (e) => {
      state.pauseAtEvent = e.target.checked;
      persistDraft();
    });

    // Playback Controls
    $('#btnPlayPause').addEventListener('click', () => {
      if (state.playing) pausePlayback();
      else startPlayback();
    });
    $('#btnResetTime').addEventListener('click', () => {
      pausePlayback();
      setCurrentTime(0);
    });
    $$('.speed-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.playbackRate = Number(btn.dataset.rate);
        $$('.speed-btn').forEach(b => b.classList.toggle('active', b === btn));
        persistDraft();
      });
    });

    $('#timelineSlider').addEventListener('input', (e) => {
      pausePlayback();
      const ratio = Number(e.target.value) / 1000;
      setCurrentTime(ratio * state.solution.tMax, { fromUserScrub: true });
    });

    $('#btnJumpZero').addEventListener('click', () => {
      pausePlayback();
      setCurrentTime(0);
    });
    $('#btnJumpAlign').addEventListener('click', () => {
      pausePlayback();
      setCurrentTime(state.solution.tAlign);
      signalLesson('jumped-align');
    });
    $('#btnJumpEvent').addEventListener('click', () => {
      if (state.solution.status !== 'solved') return;
      pausePlayback();
      setCurrentTime(state.solution.tEvent);
      signalLesson('jumped-event');
    });

    // Hints & Highlights
    $('#btnNextHint').addEventListener('click', revealNextHint);
    $('#btnResetHints').addEventListener('click', () => {
      state.revealedHints = 0;
      setHighlight(null);
      renderHintsUI();
    });
    $('#btnClearHighlight').addEventListener('click', () => setHighlight(null));
    $('#btnClearHintHighlight').addEventListener('click', () => setHighlight(null));

    // Guided Lessons Modal
    $('#btnGuide').addEventListener('click', () => $('#guideDialog').showModal());
    $$('[data-close]').forEach(btn => {
      btn.addEventListener('click', () => btn.closest('dialog').close());
    });
    $$('.lesson-choice').forEach(btn => {
      btn.addEventListener('click', () => startLesson(btn.dataset.lesson));
    });
    $('#lessonDemo').addEventListener('click', runLessonDemo);
    $('#lessonNext').addEventListener('click', () => {
      if (!tour) return;
      if (tour.stepIdx < tour.def.steps.length - 1) {
        tour.stepIdx += 1;
        tour.stepDone = false;
        renderLessonStep();
      } else {
        finishLesson();
      }
    });
    $('#lessonEnd').addEventListener('click', finishLesson);

    // Library Modal
    $('#btnLibrary').addEventListener('click', () => {
      renderLibraryDialog();
      $('#libraryDialog').showModal();
    });
    $('#saveModel').addEventListener('click', () => {
      try {
        const item = workspace.saveNamed($('#saveName').value, workspace.pack(state));
        $('#saveName').value = '';
        renderLibraryDialog();
        $('#saveNotice').textContent = `已保存「${item.name}」。`;
      } catch (err) {
        $('#saveNotice').textContent = err.message;
      }
    });
    $('#exportModel').addEventListener('click', () => {
      try {
        const json = workspace.exportFilePayload(workspace.pack(state));
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `行程题目-${state.config.mode === 'meet' ? '相遇' : '追及'}.json`;
        a.click();
        URL.revokeObjectURL(url);
        $('#saveNotice').textContent = '已导出题目 JSON 文件。';
      } catch (err) {
        $('#saveNotice').textContent = err.message;
      }
    });
    $('#importModel').addEventListener('click', () => $('#modelFile').click());
    $('#modelFile').addEventListener('change', (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const snap = workspace.parseFilePayload(reader.result);
          workspace.restore(state, snap);
          isPreviewExample = false;
          $('#contextBanner').classList.add('hidden');
          $('#presetSelect').value = '';
          recompute({ resetTime: true, resetHints: true });
          $('#libraryDialog').close();
          showToast('已导入行程题目文件。');
        } catch (err) {
          $('#saveNotice').textContent = '导入失败：' + err.message;
        }
      };
      reader.readAsText(file);
    });

    // Resize & Keyboard Shortcuts
    window.addEventListener('resize', () => stage.render());
    window.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || $('dialog[open]')) return;
      if (e.key === 'Escape' && tour) {
        finishLesson();
        return;
      }
      if (e.key === ' ') {
        e.preventDefault();
        if (state.playing) pausePlayback();
        else startPlayback();
        return;
      }
      if (e.key === 'r' || e.key === 'R') {
        pausePlayback();
        setCurrentTime(0);
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        pausePlayback();
        setCurrentTime(state.currentTime - state.solution.tMax * 0.025, { fromUserScrub: true });
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        pausePlayback();
        setCurrentTime(state.currentTime + state.solution.tMax * 0.025, { fromUserScrub: true });
        return;
      }
      if (e.key === '1') setViewMode('track');
      if (e.key === '2') setViewMode('st');
      if (e.key === '3') setViewMode('split');
    });
  }

  // Initialize App
  populatePresets();
  bindEvents();

  const urlPreset = new URLSearchParams(window.location.search).get('preset');
  const draft = workspace.loadDraft();
  if (urlPreset && PRESETS.some(p => p.id === urlPreset)) {
    isPreviewExample = true;
    loadPreset(urlPreset, { keepTour: true });
    $('#saveStatus').textContent = '示例预览 · 可另存';
  } else if (draft) {
    try {
      workspace.restore(state, draft);
      $('#chkGapBracket').checked = state.showGapBracket;
      $('#chkLeadShade').checked = state.showLeadShade;
      $('#chkPauseAtEvent').checked = state.pauseAtEvent;
      $$('.speed-btn').forEach(b => b.classList.toggle('active', Number(b.dataset.rate) === state.playbackRate));
      setViewMode(state.viewMode, { silent: true });
      recompute({ resetTime: true, resetHints: true });
    } catch {
      recompute({ resetTime: true, resetHints: true });
    }
  } else {
    recompute({ resetTime: true, resetHints: true });
  }

  initializing = false;
  if (!isPreviewExample) persistDraft();
})();
