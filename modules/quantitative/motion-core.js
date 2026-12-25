/*
 * 行测数量关系 · 行程问题辅助助手 — 核心运动学模型与解析求解引擎
 *
 * 坐标系约定：
 *   一维直线坐标轴 x（单位由 UNIT_SYSTEMS 决定）：
 *   - 相遇模式 (meet)：甲从左端 A (x = 0) 向右 (+x) 出发；乙从右端 B (x = D) 向左 (-x) 出发。
 *   - 追及模式 (chase)：追赶者甲从 A (x = 0) 向右 (+x) 出发；被追者乙从 B (x = D, D >= 0) 向右 (+x) 出发。
 *
 * 严格使用精确分段解析解计算任意时刻位置与关键事件，避免时间步进累积误差。
 */
(function (global) {
  'use strict';

  const EPS = 1e-9;

  const UNIT_SYSTEMS = {
    kmh: {
      id: 'kmh',
      label: '千米 / 小时',
      shortLabel: 'km · h',
      dist: '千米',
      distShort: 'km',
      time: '小时',
      timeShort: 'h',
      speed: 'km/h',
      distMin: 0,
      distMax: 600,
      distStep: 10,
      speedMin: 5,
      speedMax: 150,
      speedStep: 5,
      timeMin: 0,
      timeMax: 10,
      timeStep: 0.5,
      previewSpan: 5,
      conversionTip: '换算提示：1 小时 = 60 分钟，1 千米/小时 ≈ 0.28 米/秒（除以 3.6）。',
    },
    mmin: {
      id: 'mmin',
      label: '米 / 分钟',
      shortLabel: 'm · min',
      dist: '米',
      distShort: 'm',
      time: '分钟',
      timeShort: 'min',
      speed: 'm/min',
      distMin: 0,
      distMax: 2400,
      distStep: 20,
      speedMin: 10,
      speedMax: 300,
      speedStep: 10,
      timeMin: 0,
      timeMax: 30,
      timeStep: 1,
      previewSpan: 10,
      conversionTip: '换算提示：1 分钟 = 60 秒，60 米/分钟 = 1 米/秒 = 3.6 千米/小时。',
    },
    ms: {
      id: 'ms',
      label: '米 / 秒',
      shortLabel: 'm · s',
      dist: '米',
      distShort: 'm',
      time: '秒',
      timeShort: 's',
      speed: 'm/s',
      distMin: 0,
      distMax: 1000,
      distStep: 10,
      speedMin: 1,
      speedMax: 50,
      speedStep: 1,
      timeMin: 0,
      timeMax: 60,
      timeStep: 1,
      previewSpan: 15,
      conversionTip: '换算提示：1 米/秒 = 3.6 千米/小时，常见行测速度陷阱需先统一单位。',
    },
  };

  const UNIT_ORDER = ['kmh', 'mmin', 'ms'];

  function gcd(a, b) {
    let x = Math.abs(Math.round(a));
    let y = Math.abs(Math.round(b));
    while (y !== 0) {
      const t = x % y;
      x = y;
      y = t;
    }
    return x || 1;
  }

  /**
   * 格式化数值，去掉浮点尾噪
   */
  function formatNumber(value, maxDecimals = 2) {
    if (!Number.isFinite(value)) return '—';
    const cleaned = Math.abs(value) < EPS ? 0 : value;
    const rounded = Number(cleaned.toFixed(maxDecimals));
    if (Math.abs(rounded - Math.round(rounded)) < 1e-7) {
      return String(Math.round(rounded));
    }
    return String(rounded);
  }

  /**
   * 若分子/分母可化为简明分数（且小数不能在 2 位内除尽），同时提供精确分数形式
   */
  function formatRatioValue(numerator, denominator) {
    if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || Math.abs(denominator) < EPS) {
      return { exact: '—', decimal: '—', display: '—', isFraction: false };
    }
    const val = numerator / denominator;
    const decimal = formatNumber(val, 2);
    // 判断是否为干净的 2 位以内有限小数
    if (Math.abs(val * 100 - Math.round(val * 100)) < 1e-6) {
      return { exact: decimal, decimal, display: decimal, isFraction: false };
    }
    // 尝试将分子分母放大至整数化简
    const scale = 1000;
    const nInt = Math.round(numerator * scale);
    const dInt = Math.round(denominator * scale);
    if (Math.abs(nInt / scale - numerator) < 1e-6 && Math.abs(dInt / scale - denominator) < 1e-6 && dInt !== 0) {
      const sign = (nInt < 0) !== (dInt < 0) ? '-' : '';
      const an = Math.abs(nInt);
      const ad = Math.abs(dInt);
      const g = gcd(an, ad);
      const p = an / g;
      const q = ad / g;
      if (q > 1 && q <= 60) {
        const exact = `${sign}${p}/${q}`;
        return { exact, decimal, display: `${exact}（约 ${decimal}）`, isFraction: true };
      }
    }
    return { exact: decimal, decimal, display: `约 ${decimal}`, isFraction: false };
  }

  /**
   * 格式化时间值，小时为非整数时附带分钟换算
   */
  function formatTimeText(value, unitId, numerator, denominator) {
    const u = UNIT_SYSTEMS[unitId] || UNIT_SYSTEMS.kmh;
    const base = (numerator !== undefined && denominator !== undefined)
      ? formatRatioValue(numerator, denominator).display
      : formatNumber(value, 2);
    let text = `${base} ${u.time}`;
    if (u.id === 'kmh' && Number.isFinite(value) && value > EPS) {
      const mins = value * 60;
      const isWholeHour = Math.abs(value - Math.round(value)) < 1e-6;
      if (!isWholeHour && Math.abs(mins - Math.round(mins)) < 1e-4) {
        text += `（${Math.round(mins)} 分钟）`;
      } else if (!isWholeHour && Math.abs(mins * 10 - Math.round(mins * 10)) < 1e-4) {
        text += `（${formatNumber(mins, 1)} 分钟）`;
      }
    }
    return text;
  }

  /**
   * 规范化配置（不抛出异常，非法值原样保留以便诊断）
   */
  function normalizeConfig(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const mode = src.mode === 'chase' ? 'chase' : 'meet';
    const timing = src.timing === 'async' ? 'async' : 'sync';
    const unit = UNIT_SYSTEMS[src.unit] ? src.unit : 'kmh';
    const distance = Number(src.distance);
    const vA = Number(src.vA);
    const vB = Number(src.vB);
    const rawTA = src.tA === undefined ? 0 : Number(src.tA);
    const rawTB = src.tB === undefined ? 0 : Number(src.tB);
    const effectiveTA = timing === 'sync' ? 0 : rawTA;
    const effectiveTB = timing === 'sync' ? 0 : rawTB;
    return {
      mode,
      timing,
      unit,
      distance,
      vA,
      vB,
      tA: rawTA,
      tB: rawTB,
      effectiveTA,
      effectiveTB,
    };
  }

  function buildKeyframes(cfg, sol) {
    const frames = [];
    const pushUnique = (frame) => {
      const existing = frames.find(f => Math.abs(f.t - frame.t) < 1e-6);
      if (existing) {
        if (frame.priority > existing.priority) {
          existing.label = frame.label;
          existing.kind = frame.kind;
          existing.priority = frame.priority;
          existing.id = frame.id;
        }
        return;
      }
      frames.push(frame);
    };

    pushUnique({ id: 'zero', t: 0, label: 't = 0 起点', kind: 'start', priority: 1 });

    if (sol.tStart > EPS) {
      const who = sol.leader === 'A' ? '甲出发' : (sol.leader === 'B' ? '乙出发' : '同时出发');
      pushUnique({ id: 'start-move', t: sol.tStart, label: who, kind: 'depart', priority: 2 });
    }

    if (sol.leadTime > EPS) {
      const lateWho = sol.follower === 'A' ? '甲出发（时间对齐）' : '乙出发（时间对齐）';
      // 如果在对齐前就已相遇/追上，对齐点仍在轴上标出但优先级低于事件点
      pushUnique({ id: 'align', t: sol.tAlign, label: lateWho, kind: 'align', priority: 3 });
    }

    if (sol.status === 'solved' && Number.isFinite(sol.tEvent)) {
      pushUnique({
        id: 'event',
        t: sol.tEvent,
        label: cfg.mode === 'meet' ? '相遇瞬间' : '追上瞬间',
        kind: 'event',
        priority: 5,
      });
    }

    frames.sort((a, b) => a.t - b.t);
    return frames;
  }

  /**
   * 精确求解行程问题
   */
  function solveMotion(rawConfig) {
    const cfg = normalizeConfig(rawConfig);
    const u = UNIT_SYSTEMS[cfg.unit];
    const issues = [];

    if (!Number.isFinite(cfg.distance) || cfg.distance < 0) {
      issues.push({ field: 'distance', message: '初始距离必须是不小于 0 的数值。' });
    }
    if (!Number.isFinite(cfg.vA) || cfg.vA <= 0) {
      issues.push({ field: 'vA', message: '甲的速度必须大于 0。' });
    }
    if (!Number.isFinite(cfg.vB) || cfg.vB <= 0) {
      issues.push({ field: 'vB', message: '乙的速度必须大于 0。' });
    }
    if (!Number.isFinite(cfg.effectiveTA) || cfg.effectiveTA < 0) {
      issues.push({ field: 'tA', message: '甲的出发时间不能为负数。' });
    }
    if (!Number.isFinite(cfg.effectiveTB) || cfg.effectiveTB < 0) {
      issues.push({ field: 'tB', message: '乙的出发时间不能为负数。' });
    }

    if (issues.length > 0) {
      return {
        status: 'invalid',
        config: cfg,
        unit: u,
        issues,
        tMax: u.previewSpan,
        xMin: 0,
        xMax: Math.max(100, Number.isFinite(cfg.distance) && cfg.distance > 0 ? cfg.distance : 100),
        keyframes: [{ id: 'zero', t: 0, label: 't = 0', kind: 'start', priority: 1 }],
      };
    }

    const { mode, distance: D, vA, vB, effectiveTA: tA, effectiveTB: tB } = cfg;
    const tStart = Math.min(tA, tB);
    const tAlign = Math.max(tA, tB);
    const leadTime = tAlign - tStart;
    const leader = leadTime <= EPS ? null : (tA < tB ? 'A' : 'B');
    const follower = leader === 'A' ? 'B' : (leader === 'B' ? 'A' : null);

    const base = {
      config: cfg,
      unit: u,
      issues: [],
      tStart,
      tAlign,
      leadTime,
      leader,
      follower,
      leadDist: 0,
      alignGap: D,
      relativeSpeed: mode === 'meet' ? (vA + vB) : (vA - vB),
      tShared: null,
      tEvent: null,
      xEvent: null,
      distA: 0,
      distB: 0,
      phase: leadTime > EPS ? 'async-standard' : 'sync-standard',
      specialNote: null,
      reason: null,
    };

    // --- 情况 A：相遇模式 ---
    if (mode === 'meet') {
      if (D <= EPS) {
        base.status = 'instant';
        base.tEvent = tStart;
        base.xEvent = 0;
        base.tShared = 0;
        base.alignGap = 0;
        base.phase = 'zero-distance';
        base.reason = 'zero-distance';
        base.tMax = Math.max(tAlign + u.previewSpan * 0.6, u.previewSpan * 0.6);
        base.xMin = -Math.max(vB * base.tMax * 0.6, 10);
        base.xMax = Math.max(vA * base.tMax * 0.6, 10);
        base.keyframes = buildKeyframes(cfg, base);
        return base;
      }

      if (leader === 'A') {
        base.leadDist = vA * leadTime;
        if (base.leadDist >= D - EPS) {
          // 甲在乙尚未出发前就走完了全程
          const soloTime = D / vA;
          base.status = 'solved';
          base.phase = 'solo-before-align';
          base.specialNote = 'early-meet';
          base.alignGap = 0;
          base.tShared = 0;
          base.tEvent = tA + soloTime;
          base.xEvent = D;
          base.distA = D;
          base.distB = 0;
          base.tMax = Math.max(tB, base.tEvent * 1.15);
          base.xMin = 0;
          base.xMax = D;
          base.keyframes = buildKeyframes(cfg, base);
          return base;
        }
        base.alignGap = D - base.leadDist;
      } else if (leader === 'B') {
        base.leadDist = vB * leadTime;
        if (base.leadDist >= D - EPS) {
          // 乙在甲尚未出发前就走完了全程
          const soloTime = D / vB;
          base.status = 'solved';
          base.phase = 'solo-before-align';
          base.specialNote = 'early-meet';
          base.alignGap = 0;
          base.tShared = 0;
          base.tEvent = tB + soloTime;
          base.xEvent = 0;
          base.distA = 0;
          base.distB = D;
          base.tMax = Math.max(tA, base.tEvent * 1.15);
          base.xMin = 0;
          base.xMax = D;
          base.keyframes = buildKeyframes(cfg, base);
          return base;
        }
        base.alignGap = D - base.leadDist;
      }

      base.status = 'solved';
      base.relativeSpeed = vA + vB;
      base.tShared = base.alignGap / base.relativeSpeed;
      base.tEvent = tAlign + base.tShared;
      base.distA = vA * (base.tEvent - tA);
      base.distB = vB * (base.tEvent - tB);
      base.xEvent = base.distA;
      base.tMax = Math.max(base.tEvent * 1.18, base.tEvent + 0.5);
      base.xMin = 0;
      base.xMax = D;
      base.keyframes = buildKeyframes(cfg, base);
      return base;
    }

    // --- 情况 B：追及模式（甲在 0 向右追，乙在 D 向右走）---
    if (D <= EPS && leadTime <= EPS) {
      // 同地同时出发
      base.status = 'instant-same-origin';
      base.reason = vA > vB + EPS ? 'a-faster' : (vA < vB - EPS ? 'b-faster' : 'equal-speed');
      base.tEvent = tA;
      base.xEvent = 0;
      base.alignGap = 0;
      base.tShared = 0;
      base.tMax = tA + u.previewSpan;
      base.xMin = 0;
      base.xMax = Math.max(vA, vB) * (base.tMax - tA) * 1.08 || 100;
      base.keyframes = buildKeyframes(cfg, base);
      return base;
    }

    if (D <= EPS && leader === 'A') {
      // 同地但追赶者甲先出发了
      base.status = 'already-ahead';
      base.reason = 'chaser-left-first-same-origin';
      base.leadDist = vA * leadTime;
      base.alignGap = -base.leadDist;
      base.tMax = tAlign + u.previewSpan;
      base.xMin = 0;
      base.xMax = Math.max(vA * (base.tMax - tA), vB * (base.tMax - tB), 100) * 1.08;
      base.keyframes = buildKeyframes(cfg, base);
      return base;
    }

    if (leader === 'A') {
      // 异地（D > 0）且甲先走：间距先缩小
      base.leadDist = vA * leadTime;
      if (base.leadDist >= D - EPS) {
        // 乙还没出发，甲已经到达 D 追上乙
        const soloTime = D / vA;
        base.status = 'solved';
        base.phase = 'solo-before-align';
        base.specialNote = 'early-chase';
        base.alignGap = 0;
        base.tShared = 0;
        base.tEvent = tA + soloTime;
        base.xEvent = D;
        base.distA = D;
        base.distB = 0;
        base.tMax = Math.max(tB + u.previewSpan * 0.3, base.tEvent * 1.25);
        base.xMin = 0;
        base.xMax = Math.max(D * 1.25, vA * (base.tMax - tA) * 1.05);
        base.keyframes = buildKeyframes(cfg, base);
        return base;
      }
      base.alignGap = D - base.leadDist;
    } else if (leader === 'B') {
      // 乙（被追者）先走：同地或异地，间距都会增大
      base.leadDist = vB * leadTime;
      base.alignGap = D + base.leadDist;
    } else {
      base.leadDist = 0;
      base.alignGap = D;
    }

    base.relativeSpeed = vA - vB;

    if (base.relativeSpeed <= EPS) {
      base.status = 'unreachable';
      base.reason = Math.abs(base.relativeSpeed) <= EPS ? 'equal-speed' : 'slower-chaser';
      base.tMax = tAlign + u.previewSpan;
      const endA = vA * Math.max(0, base.tMax - tA);
      const endB = D + vB * Math.max(0, base.tMax - tB);
      base.xMin = 0;
      base.xMax = Math.max(endA, endB, D * 1.2, 50) * 1.08;
      base.keyframes = buildKeyframes(cfg, base);
      return base;
    }

    base.status = 'solved';
    base.tShared = base.alignGap / base.relativeSpeed;
    base.tEvent = tAlign + base.tShared;
    base.distA = vA * (base.tEvent - tA);
    base.distB = vB * (base.tEvent - tB);
    base.xEvent = base.distA;
    base.tMax = Math.max(base.tEvent * 1.18, base.tEvent + 0.5);
    const maxA = vA * Math.max(0, base.tMax - tA);
    const maxB = D + vB * Math.max(0, base.tMax - tB);
    base.xMin = 0;
    base.xMax = Math.max(maxA, maxB, base.xEvent * 1.15, D * 1.1, 10) * 1.05;
    base.keyframes = buildKeyframes(cfg, base);
    return base;
  }

  /**
   * 采样任意时刻 t 的物理状态
   */
  function sampleMotion(sol, rawT) {
    const cfg = sol.config;
    const t = Math.max(0, Number.isFinite(rawT) ? rawT : 0);
    if (sol.status === 'invalid') {
      return {
        t,
        xA: 0,
        xB: Number.isFinite(cfg.distance) ? Math.max(0, cfg.distance) : 100,
        distA: 0,
        distB: 0,
        movingA: false,
        movingB: false,
        gap: Number.isFinite(cfg.distance) ? Math.max(0, cfg.distance) : 100,
        signedGap: Number.isFinite(cfg.distance) ? Math.max(0, cfg.distance) : 100,
        stage: 'invalid',
      };
    }

    const { mode, distance: D, vA, vB, effectiveTA: tA, effectiveTB: tB } = cfg;
    const dtA = Math.max(0, t - tA);
    const dtB = Math.max(0, t - tB);
    const distA = vA * dtA;
    const distB = vB * dtB;

    let xA;
    let xB;
    if (mode === 'meet') {
      xA = distA;
      xB = D - distB;
    } else {
      xA = distA;
      xB = D + distB;
    }

    const signedGap = xB - xA;
    const gap = Math.abs(signedGap);
    const movingA = t >= tA - EPS && dtA > 0;
    const movingB = t >= tB - EPS && dtB > 0;

    let stage = 'shared';
    if (t < sol.tStart - EPS) {
      stage = 'before-start';
    } else if (sol.status === 'solved' && Math.abs(t - sol.tEvent) < Math.max(1e-4, sol.tMax * 0.004)) {
      stage = 'at-event';
    } else if (sol.status === 'solved' && t > sol.tEvent) {
      stage = 'after-event';
    } else if (sol.leadTime > EPS && t < sol.tAlign - EPS) {
      stage = 'solo-lead';
    } else if (t <= EPS && sol.tStart <= EPS) {
      stage = 'ready';
    }

    return {
      t,
      xA,
      xB,
      distA,
      distB,
      movingA,
      movingB,
      gap,
      signedGap,
      stage,
    };
  }

  /**
   * 精选历年行测行程问题真题 / 经典改编示例库（6 道，由浅入深）
   */
  const PRESETS = [
    {
      id: 'meet-sync-intro',
      title: '入门 · 两车同时相向相遇',
      subtitle: '相遇 · 同时出发 · 300km · 速度和 100',
      tag: '基础相遇',
      note: '原创基础算例：A、B 两地相距 300 千米，甲 60 km/h、乙 40 km/h 同时相向出发。播放动画观察每小时距离缩短 100 千米，3 小时后在距 A 180 km 处相遇。',
      config: { mode: 'meet', timing: 'sync', unit: 'kmh', distance: 300, vA: 60, vB: 40, tA: 0, tB: 0 },
    },
    {
      id: 'chase-async-spec-demo',
      title: '任务书验收 · 乙先走半小时追及',
      subtitle: '追及 · 非同时 · 落后 30km · 甲晚 30 分钟',
      tag: '延迟追及',
      note: '任务书原创验收例题：甲起初落后 30 千米，甲速 80 km/h、乙速 60 km/h，甲晚出发 30 分钟（0.5 小时）。点「时间对齐」可见甲启动时相距 60 km，再过 3 小时追上，总时长 3.5 小时。',
      config: { mode: 'chase', timing: 'async', unit: 'kmh', distance: 30, vA: 80, vB: 60, tA: 0.5, tB: 0 },
    },
    {
      id: 'chase-async-stationery',
      title: '入门 · 同地异时追及（忘带文具）',
      subtitle: '追及 · 非同时 · 乙先走 8 分钟 · 4 分钟追上',
      tag: '同地追及',
      note: '公考常见同地不同时追及：小乙步行 60 m/min 先离家 8 分钟，小甲骑车 180 m/min 从家追赶。点击时间轴「时间对齐」可看到乙已先走出 480 米路程差。',
      config: { mode: 'chase', timing: 'async', unit: 'mmin', distance: 0, vA: 180, vB: 60, tA: 8, tB: 0 },
    },
    {
      id: 'chase-sync-highway',
      title: '经典 · 省考异地同时追及',
      subtitle: '追及 · 同时出发 · 相距 120km · 4 小时追上',
      tag: '异地追及',
      note: '两车相距 120 千米同向行驶，后车甲 80 km/h 追前车乙 50 km/h。注意速度差为 30 km/h，每小时缩近 30 千米，4 小时追上时甲共行 320 千米。',
      config: { mode: 'chase', timing: 'sync', unit: 'kmh', distance: 120, vA: 80, vB: 50, tA: 0, tB: 0 },
    },
    {
      id: 'meet-async-early',
      title: '高频 · 两车先后出发相遇',
      subtitle: '相遇 · 非同时 · 甲提前 1h · 化异为同',
      tag: '先后相遇',
      note: 'A、B 相距 420 千米，甲 60 km/h 先出发 1 小时后，乙 60 km/h 才从 B 出发。核心大招「化异为同」：先扣掉甲独走的 60 km，剩 360 km 由两人共同 3 小时走完。',
      config: { mode: 'meet', timing: 'async', unit: 'kmh', distance: 420, vA: 60, vB: 60, tA: 0, tB: 1 },
    },
    {
      id: 'chase-async-propaganda',
      title: '真题改编 · 宣传员先走后追及',
      subtitle: '追及 · 非同时 · 乙先走 1h · 40 分钟追上',
      tag: '分数换算',
      note: '改编自省考真题：乙骑摩托 20 km/h 先走 1 小时后，甲开车 50 km/h 从同地追赶。追及时间为 20/(50-20) = 2/3 小时（40 分钟），注意区分「甲出发耗时」与「总耗时」。',
      config: { mode: 'chase', timing: 'async', unit: 'kmh', distance: 0, vA: 50, vB: 20, tA: 1, tB: 0 },
    },
    {
      id: 'meet-early-spec-demo',
      title: '边界演示 · 乙未出发甲已到达',
      subtitle: '相遇 · 非同时 · 相距 30km · 乙晚 60 分钟',
      tag: '提前相遇',
      note: '任务书原创边界算例：两车相向、相距 30 千米，甲 60 km/h、乙 40 km/h，乙晚出发 60 分钟（1 小时）。第 30 分钟时甲就已独自到达乙的起点，不可误套双人公式！',
      config: { mode: 'meet', timing: 'async', unit: 'kmh', distance: 30, vA: 60, vB: 40, tA: 0, tB: 1 },
    },
    {
      id: 'chase-boundary-unreachable',
      title: '易错演示 · 为什么追不上？',
      subtitle: '追及 · 边界诊断 · 甲慢于乙 · 调参体验临界点',
      tag: '边界诊断',
      note: '甲 40 km/h 追乙 50 km/h，初始相距 100 km。点击播放或切换「S-t 图」观察两线发散；试着把甲的速度滑块拖过 50 km/h，体验「追不上 → 追得上」的临界质变！',
      config: { mode: 'chase', timing: 'sync', unit: 'kmh', distance: 100, vA: 40, vB: 50, tA: 0, tB: 0 },
    },
  ];

  global.QuantMotionCore = {
    EPS,
    UNIT_SYSTEMS,
    UNIT_ORDER,
    PRESETS,
    gcd,
    formatNumber,
    formatRatioValue,
    formatTimeText,
    normalizeConfig,
    solveMotion,
    sampleMotion,
  };
})(typeof window !== 'undefined' ? window : globalThis);
