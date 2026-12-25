/*
 * 行测数量关系 · 行程问题辅助助手 — 草稿持久化、存档管理与新手跟练配置
 *
 * 与立体图形助手严格隔离：使用独立前缀 quant-motion.v1.，不读写主站任何 key。
 */
(function (global) {
  'use strict';

  const { UNIT_SYSTEMS } = global.QuantMotionCore;
  const STORAGE_PREFIX = 'quant-motion.v1.';
  const isObject = v => v && typeof v === 'object' && !Array.isArray(v);
  const finiteNonNeg = v => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  const finitePos = v => typeof v === 'number' && Number.isFinite(v) && v > 0;

  let memoryBackup = null;

  /**
   * 3 节互动式新手引导课程（对标主站「橙框定位 + 帮我演示 + 退出恢复原工作台」）
   */
  const LESSONS = {
    meet: {
      id: 'meet',
      title: '看懂「速度和」与相遇点偏移',
      presetId: 'meet-sync-intro',
      steps: [
        {
          target: '#btnPlayPause',
          copy: '这是一道 300 km 的同时相遇题（甲 60、乙 40 km/h）。点橙框里的「播放」，观察两车靠近的过程。',
          event: 'played',
          doneCopy: '两车每小时共缩短 60 + 40 = 100 km，3 小时后正好在距 A 180 km 处相遇。',
          demoAction: 'play-to-event',
        },
        {
          target: '#ctrlVA',
          copy: '现在把「甲速度」调快（例如拖到 90 km/h 以上），观察相遇点和相遇时间会怎么变。',
          event: 'va-increased',
          doneCopy: '甲越快，速度和越大，相遇用时越短，而且相遇点会明显向慢车乙那边偏移！',
          demoAction: 'set-va-90',
        },
        {
          target: '#viewSwitchBar',
          copy: '点「双图联动」或「S-t 图」，看两条斜线在交点处相遇的几何意义。',
          event: 'view-st',
          doneCopy: '在 S-t 图里，斜率就是速度，两条线交点的横坐标就是相遇时刻、纵坐标就是相遇位置。',
          demoAction: 'show-split',
        },
      ],
    },
    chase: {
      id: 'chase',
      title: '跨过「追及临界点」：从追不上到追得上',
      presetId: 'chase-boundary-unreachable',
      steps: [
        {
          target: '#diagnosisBox',
          copy: '当前甲 40 km/h 追乙 50 km/h，右侧红框已标出无法追上。先点「播放」亲眼看看两车如何越拉越远。',
          event: 'played',
          doneCopy: '甲比乙慢，每小时间距反增 10 km。在追及问题里，追赶者必须比被追者快！',
          demoAction: 'play-preview',
        },
        {
          target: '#ctrlVA',
          copy: '现在拖动「甲速度」超过乙的 50 km/h（例如调到 70 km/h 以上），感受跨越临界点的瞬间。',
          event: 'chase-solved',
          doneCopy: '速度差变成正数了！现在每小时都能净追近一段距离，一定能够追上。',
          demoAction: 'set-va-75',
        },
        {
          target: '#btnJumpEvent',
          copy: '点时间轴下方的「跳到追上瞬间」，核对甲、乙各自走过的路程差是否正好等于初始相距 100 km。',
          event: 'jumped-event',
          doneCopy: '甲多走的路程严格等于初始追及差，这就是公式「路程差 = 速度差 × 追及时间」的本质。',
          demoAction: 'jump-event',
        },
      ],
    },
    async: {
      id: 'async',
      title: '一招破解「非同时出发」：化异为同',
      presetId: 'meet-async-early',
      steps: [
        {
          target: '#btnJumpAlign',
          copy: '甲比乙提前 1 小时出发。先点橙框里的「时间对齐」按钮，把画面定格在乙刚要动身的那一刻。',
          event: 'jumped-align',
          doneCopy: '看画布上的斜纹阴影段：甲已经独自走了 60 km，两车此刻还剩 360 km 未走。',
          demoAction: 'jump-align',
        },
        {
          target: '#btnNextHint',
          copy: '点右侧的「显示提示」，一步步对照画布高亮，把剩余 360 km 转化为标准同时相遇。',
          event: 'hint-shown',
          doneCopy: '记住口诀「化异为同」：先算先走距离，更新剩余距离和/追及差，再套标准公式！',
          demoAction: 'show-hint',
        },
        {
          target: '#timelineSlider',
          copy: '左右拖动下方时间轴，反复对比「独行阶段」和「共同阶段」两车间距的变化速度。',
          event: 'scrubbed',
          doneCopy: '太棒了！独行阶段间距只按甲速度缩小，对齐后两车合力缩小速度翻倍。你已掌握第一阶段全部核心方法！',
          demoAction: 'scrub-to-event',
        },
      ],
    },
  };

  /**
   * 校验配置数据结构，拒绝损坏数据
   */
  function validateConfig(cfg) {
    if (!isObject(cfg)) throw new Error('无效配置：不是对象');
    if (cfg.mode !== 'meet' && cfg.mode !== 'chase') throw new Error('无效模式');
    if (cfg.timing !== 'sync' && cfg.timing !== 'async') throw new Error('无效出发方式');
    if (!UNIT_SYSTEMS[cfg.unit]) throw new Error('无效单位体系');
    if (!finiteNonNeg(cfg.distance)) throw new Error('无效初始距离');
    if (!finitePos(cfg.vA) || !finitePos(cfg.vB)) throw new Error('无效速度');
    if (!finiteNonNeg(cfg.tA) || !finiteNonNeg(cfg.tB)) throw new Error('无效出发时间');
    return {
      mode: cfg.mode,
      timing: cfg.timing,
      unit: cfg.unit,
      distance: cfg.distance,
      vA: cfg.vA,
      vB: cfg.vB,
      tA: cfg.tA,
      tB: cfg.tB,
    };
  }

  function pack(state) {
    const validView = ['track', 'st', 'split'].includes(state.viewMode) ? state.viewMode : 'split';
    const validSpeed = [0.5, 1, 2, 4].includes(state.playbackRate) ? state.playbackRate : 1;
    return {
      version: 1,
      config: {
        mode: state.config.mode,
        timing: state.config.timing,
        unit: state.config.unit,
        distance: state.config.distance,
        vA: state.config.vA,
        vB: state.config.vB,
        tA: state.config.tA,
        tB: state.config.tB,
      },
      viewMode: validView,
      playbackRate: validSpeed,
      pauseAtEvent: Boolean(state.pauseAtEvent),
      showGapBracket: Boolean(state.showGapBracket),
      showLeadShade: Boolean(state.showLeadShade),
    };
  }

  function restore(targetState, snapshot) {
    if (!isObject(snapshot) || snapshot.version !== 1) {
      throw new Error('不支持的草稿格式或版本');
    }
    const cleanConfig = validateConfig(snapshot.config);
    targetState.config = cleanConfig;
    if (['track', 'st', 'split'].includes(snapshot.viewMode)) {
      targetState.viewMode = snapshot.viewMode;
    }
    if ([0.5, 1, 2, 4].includes(snapshot.playbackRate)) {
      targetState.playbackRate = snapshot.playbackRate;
    }
    if (typeof snapshot.pauseAtEvent === 'boolean') {
      targetState.pauseAtEvent = snapshot.pauseAtEvent;
    }
    if (typeof snapshot.showGapBracket === 'boolean') {
      targetState.showGapBracket = snapshot.showGapBracket;
    }
    if (typeof snapshot.showLeadShade === 'boolean') {
      targetState.showLeadShade = snapshot.showLeadShade;
    }
    return targetState;
  }

  function getStorage() {
    try {
      return global.localStorage || null;
    } catch {
      return null;
    }
  }

  function loadDraft() {
    const st = getStorage();
    if (!st) return null;
    try {
      const raw = st.getItem(STORAGE_PREFIX + 'draft');
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return isObject(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  function saveDraft(snapshot) {
    const st = getStorage();
    if (!st || !isObject(snapshot)) return false;
    try {
      st.setItem(STORAGE_PREFIX + 'draft', JSON.stringify(snapshot));
      return true;
    } catch {
      return false;
    }
  }

  function backupBeforeExample(snapshot) {
    if (!isObject(snapshot)) return false;
    const text = JSON.stringify(snapshot);
    memoryBackup = text;
    const st = getStorage();
    if (st) {
      try {
        st.setItem(STORAGE_PREFIX + 'backup', text);
      } catch { /* ignore quota error */ }
    }
    return true;
  }

  function loadBackup() {
    const st = getStorage();
    if (st) {
      try {
        const raw = st.getItem(STORAGE_PREFIX + 'backup');
        if (raw) return JSON.parse(raw);
      } catch { /* fallback to memory */ }
    }
    if (memoryBackup) {
      try {
        return JSON.parse(memoryBackup);
      } catch { return null; }
    }
    return null;
  }

  function listSaves() {
    const st = getStorage();
    if (!st) return [];
    try {
      const raw = st.getItem(STORAGE_PREFIX + 'saves');
      const arr = JSON.parse(raw || '[]');
      return Array.isArray(arr) ? arr.filter(isObject) : [];
    } catch {
      return [];
    }
  }

  function saveNamed(name, snapshot) {
    const cleanName = String(name || '').trim().slice(0, 40);
    if (!cleanName) throw new Error('请输入题目名称');
    validateConfig(snapshot.config);
    const list = listSaves();
    const item = {
      id: 'save-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      name: cleanName,
      savedAt: Date.now(),
      snapshot: JSON.parse(JSON.stringify(snapshot)),
    };
    list.unshift(item);
    const st = getStorage();
    if (!st) throw new Error('当前浏览器禁用了本地存储，请使用下载题目文件保存。');
    st.setItem(STORAGE_PREFIX + 'saves', JSON.stringify(list.slice(0, 40)));
    return item;
  }

  function deleteNamed(id) {
    const st = getStorage();
    if (!st) return false;
    const next = listSaves().filter(item => item.id !== id);
    st.setItem(STORAGE_PREFIX + 'saves', JSON.stringify(next));
    return true;
  }

  function exportFilePayload(snapshot) {
    validateConfig(snapshot.config);
    return JSON.stringify({
      app: 'spatial-reasoning-helper:quantitative-motion',
      version: 1,
      exportedAt: new Date().toISOString(),
      snapshot,
    }, null, 2);
  }

  function parseFilePayload(text) {
    const parsed = JSON.parse(String(text || ''));
    const snap = isObject(parsed) && isObject(parsed.snapshot) ? parsed.snapshot : parsed;
    if (!isObject(snap) || snap.version !== 1) {
      throw new Error('文件格式不匹配，无法导入行程题目。');
    }
    validateConfig(snap.config);
    return snap;
  }

  global.QuantMotionWorkspace = {
    STORAGE_PREFIX,
    LESSONS,
    validateConfig,
    pack,
    restore,
    loadDraft,
    saveDraft,
    backupBeforeExample,
    loadBackup,
    listSaves,
    saveNamed,
    deleteNamed,
    exportFilePayload,
    parseFilePayload,
  };
})(typeof window !== 'undefined' ? window : globalThis);
