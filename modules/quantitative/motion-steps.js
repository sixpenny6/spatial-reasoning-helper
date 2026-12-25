/*
 * 行测数量关系 · 行程问题辅助助手 — 解题公式、步骤推导、比例视角与分步提示
 */
(function (global) {
  'use strict';

  const {
    EPS,
    formatNumber,
    formatRatioValue,
    formatTimeText,
  } = global.QuantMotionCore;

  function personName(key) {
    return key === 'A' ? '甲' : '乙';
  }

  /**
   * 简化整数速度比（如 60:40 -> 3:2）
   */
  function simplifyPair(a, b) {
    const scale = 100;
    const ia = Math.round(a * scale);
    const ib = Math.round(b * scale);
    if (ia <= 0 || ib <= 0) return null;
    const g = global.QuantMotionCore.gcd(ia, ib);
    const pa = ia / g;
    const pb = ib / g;
    if (pa > 200 || pb > 200) return null;
    return { a: pa, b: pb, sum: pa + pb, diff: Math.abs(pa - pb) };
  }

  /**
   * 生成完整的结构化解题过程、关键指标、边界诊断与比例视角
   */
  function buildSolutionSteps(sol) {
    const cfg = sol.config;
    const u = sol.unit;
    const { mode, distance: D, vA, vB, effectiveTA: tA, effectiveTB: tB } = cfg;

    // 1. 输入有误
    if (sol.status === 'invalid') {
      return {
        badge: { text: '参数有误', tone: 'error' },
        metrics: [],
        steps: [],
        ratioInsight: null,
        diagnosis: {
          title: '参数不合法，请核对红框输入',
          text: sol.issues.map(i => i.message).join(' '),
          fields: sol.issues.map(i => i.field),
          suggestion: '确保速度大于 0，距离和出发时间不小于 0。',
          quickFix: null,
        },
      };
    }

    // 2. 相遇且初始距离为 0
    if (sol.status === 'instant') {
      return {
        badge: { text: '起点即相遇', tone: 'warn' },
        metrics: [
          { label: '相遇时刻', value: formatTimeText(sol.tEvent, cfg.unit), accent: true },
          { label: '相遇位置', value: `0 ${u.dist}` },
          { label: '初始距离', value: `0 ${u.dist}` },
        ],
        steps: [
          {
            stepNo: 1,
            title: '判断初始位置',
            formula: 'D = 0',
            calc: `甲、乙初始间距为 0 ${u.dist}，在出发瞬间（t = ${formatNumber(sol.tEvent)} ${u.time}）即处于同一位置。`,
            highlight: 'event-point',
            focusTime: sol.tEvent,
          },
        ],
        ratioInsight: null,
        diagnosis: {
          title: '两地初始距离为 0',
          text: `相遇问题通常要求两地有一定距离。当前 D = 0，两车从同一点出发，无需相向行驶即相遇。`,
          fields: ['distance'],
          suggestion: `可以把初始距离调大（例如设为 ${u.id === 'kmh' ? 300 : 600} ${u.dist}）再观察相向相遇过程。`,
          quickFix: {
            label: `设为相距 ${u.id === 'kmh' ? 300 : 600} ${u.dist}`,
            patch: { distance: u.id === 'kmh' ? 300 : 600 },
          },
        },
      };
    }

    // 3. 追及 · 同地同时出发
    if (sol.status === 'instant-same-origin') {
      const desc = vA > vB + EPS
        ? `甲速度（${formatNumber(vA)}）大于乙（${formatNumber(vB)}），同时同地出发后甲会立刻领先乙，不存在「追赶」过程。`
        : (vA < vB - EPS
          ? `甲速度（${formatNumber(vA)}）小于乙（${formatNumber(vB)}），同时同地出发后乙会立刻甩开甲。`
          : `甲、乙速度完全相同（${formatNumber(vA)} ${u.speed}），同地同时出发后会始终并排行进。`);
      return {
        badge: { text: '同地同时重合', tone: 'warn' },
        metrics: [
          { label: '初始距离差', value: `0 ${u.dist}` },
          { label: '速度差', value: `${formatNumber(vA - vB)} ${u.speed}` },
        ],
        steps: [
          {
            stepNo: 1,
            title: '检查追及条件',
            formula: 'S_差 = D + 先行距离 = 0',
            calc: desc,
            highlight: 'relative-speed',
            focusTime: 0,
          },
        ],
        ratioInsight: null,
        diagnosis: {
          title: '缺少初始路程差，无法构成追及过程',
          text: desc,
          fields: ['distance', 'tA', 'tB'],
          suggestion: '构成追及需要被追者（乙）先领先一段距离：可以增大「初始距离」，或者切换「非同时出发」让乙先出发。',
          quickFix: {
            label: '让乙提前出发（形成路程差）',
            patch: { timing: 'async', tB: 0, tA: u.id === 'kmh' ? 1 : 5 },
          },
        },
      };
    }

    // 4. 追及 · 同地但追赶者甲先出发
    if (sol.status === 'already-ahead') {
      return {
        badge: { text: '甲已领先', tone: 'warn' },
        metrics: [
          { label: '对齐时甲位置', value: `${formatNumber(sol.leadDist)} ${u.dist}` },
          { label: '对齐时乙位置', value: `0 ${u.dist}` },
        ],
        steps: [
          {
            stepNo: 1,
            title: '计算先行路程',
            formula: 'S_甲先 = v_甲 × (t_乙 - t_甲)',
            calc: `甲提前 ${formatNumber(sol.leadTime)} ${u.time} 出发，当乙在 t = ${formatNumber(tB)} ${u.time} 动身时，甲已经领先乙 ${formatNumber(sol.leadDist)} ${u.dist}。`,
            highlight: 'lead',
            focusTime: sol.tAlign,
          },
        ],
        ratioInsight: null,
        diagnosis: {
          title: '同地出发时，追赶者（甲）反而先出发了',
          text: `甲和乙都在起点 0，但甲比乙早出发 ${formatNumber(sol.leadTime)} ${u.time}，此时甲本来就在乙前面，不需要追乙。`,
          fields: ['tA', 'tB'],
          suggestion: '在同地追及题中，通常是「慢者（乙）先走，快者（甲）后追」。可点击下方一键对调甲乙出发时间。',
          quickFix: {
            label: '对调出发时间（改为乙先走）',
            patch: { tA: tB, tB: tA },
          },
        },
      };
    }

    // 5. 追及 · 追不上（vA <= vB）
    if (sol.status === 'unreachable') {
      const equal = sol.reason === 'equal-speed';
      const steps = [];
      let stepNo = 1;
      if (sol.leadTime > EPS) {
        const who = personName(sol.leader);
        const signText = sol.leader === 'B' ? '拉开' : '缩短';
        const op = sol.leader === 'B' ? '+' : '-';
        steps.push({
          stepNo: stepNo++,
          title: `时间对齐：${who}先行阶段`,
          formula: `S_齐 = D ${op} v_${who} × Δt`,
          calc: `${who}先走 ${formatNumber(sol.leadTime)} ${u.time}，行进 ${formatNumber(sol.leadDist)} ${u.dist}，使两车间距${signText}至 ${formatNumber(sol.alignGap)} ${u.dist}。`,
          highlight: 'lead',
          focusTime: sol.tAlign,
        });
      }
      steps.push({
        stepNo: stepNo++,
        title: '比较双方速度（计算速度差）',
        formula: 'v_差 = v_甲 - v_乙',
        calc: equal
          ? `v_甲 - v_乙 = ${formatNumber(vA)} - ${formatNumber(vB)} = 0 ${u.speed}，双方速度相同，间距将永远保持 ${formatNumber(sol.alignGap)} ${u.dist}。`
          : `v_甲 - v_乙 = ${formatNumber(vA)} - ${formatNumber(vB)} = ${formatNumber(vA - vB)} ${u.speed} < 0，甲反而比乙慢，每 ${u.time} 距离会再拉大 ${formatNumber(vB - vA)} ${u.dist}。`,
        highlight: 'divergence',
        focusTime: sol.tMax * 0.7,
      });

      const suggestedVA = Math.min(u.speedMax, Math.round((vB + u.speedStep * 4) * 10) / 10);
      return {
        badge: { text: '永远追不上', tone: 'error' },
        metrics: [
          { label: '追及结论', value: '无解（追不上）', danger: true },
          { label: '对齐时间距', value: `${formatNumber(sol.alignGap)} ${u.dist}` },
          { label: '速度差 (v甲 - v乙)', value: `${formatNumber(vA - vB)} ${u.speed}`, danger: true },
        ],
        steps,
        ratioInsight: null,
        diagnosis: {
          title: equal ? '甲乙速度相等，距离永远不变' : '追赶者速度小于被追者，越追越远',
          text: equal
            ? `对齐时刻乙领先甲 ${formatNumber(sol.alignGap)} ${u.dist}，且 v_甲 = v_乙 = ${formatNumber(vA)} ${u.speed}，两车在 S-t 图上是两条平行线，永不相交。`
            : `追及成立的必要条件是「追赶者速度 > 被追者速度」。当前 v_甲 (${formatNumber(vA)}) < v_乙 (${formatNumber(vB)})，两车只会越拉越远。`,
          fields: ['vA', 'vB'],
          suggestion: `试着把「甲速度」调高到超过 ${formatNumber(vB)} ${u.speed}，观察 S-t 图中两线由发散变为相交！`,
          quickFix: {
            label: `将甲速度调至 ${formatNumber(suggestedVA)} ${u.speed}`,
            patch: { vA: suggestedVA },
          },
        },
      };
    }

    // 6. 特殊有解：在后出发者尚未动身前就已经相遇 / 追上
    if (sol.phase === 'solo-before-align') {
      const isMeet = mode === 'meet';
      const who = personName(sol.leader);
      const other = personName(sol.follower);
      const vLeader = sol.leader === 'A' ? vA : vB;
      const tLeader = sol.leader === 'A' ? tA : tB;
      const tFollower = sol.follower === 'A' ? tA : tB;
      const soloRatio = formatRatioValue(D, vLeader);
      const steps = [
        {
          stepNo: 1,
          title: `检查先行者（${who}）独行能否走完全程`,
          formula: `S_${who}先 = v_${who} × Δt`,
          calc: `${other}在 t = ${formatNumber(tFollower)} ${u.time} 才出发，期间${who}最多可独自走 ${formatNumber(vLeader)} × ${formatNumber(sol.leadTime)} = ${formatNumber(sol.leadDist)} ${u.dist} ≥ 初始距离 ${formatNumber(D)} ${u.dist}！`,
          highlight: 'lead',
          focusTime: sol.tEvent,
        },
        {
          stepNo: 2,
          title: `直接按单人匀速公式求${isMeet ? '相遇' : '追上'}时刻`,
          formula: `t_独 = D ÷ v_${who}`,
          calc: `不需要套用双人公式！${who}独自走完 ${formatNumber(D)} ${u.dist} 用时 ${formatNumber(D)} ÷ ${formatNumber(vLeader)} = ${soloRatio.display} ${u.time}，于 t = ${formatTimeText(sol.tEvent, cfg.unit, tLeader * vLeader + D, vLeader)} 在 ${other}的起点处${isMeet ? '碰面' : '追上原地未动的' + other}。`,
          highlight: 'event-point',
          focusTime: sol.tEvent,
        },
      ];
      return {
        badge: { text: isMeet ? '提前单独相遇' : '出发前已追上', tone: 'warn' },
        metrics: [
          { label: isMeet ? '相遇时刻' : '追上时刻', value: formatTimeText(sol.tEvent, cfg.unit, tLeader * vLeader + D, vLeader), accent: true },
          { label: `${who}独自耗时`, value: formatTimeText(sol.tEvent - tLeader, cfg.unit, D, vLeader) },
          { label: `${isMeet ? '相遇' : '追上'}位置`, value: `距 A ${formatNumber(sol.xEvent)} ${u.dist}` },
          { label: `${other}已走路程`, value: `0 ${u.dist}（尚未出发）` },
        ],
        steps,
        ratioInsight: null,
        diagnosis: {
          title: `行测易错坑点：${other}还没出发就已经${isMeet ? '碰面' : '被追上'}！`,
          text: `很多人会习惯性直接代双人公式，结果算出负数或错解。遇到「非同时出发」时，务必先算一步先行距离，确认是否已经超过初始距离 D。`,
          fields: [sol.follower === 'A' ? 'tA' : 'tB'],
          suggestion: null,
          quickFix: null,
        },
      };
    }

    // 7. 标准有解（同时出发 / 非同时出发化异为同）
    const isMeet = mode === 'meet';
    const steps = [];
    let stepNo = 1;
    const relNum = sol.alignGap;
    const relDen = sol.relativeSpeed;
    const tSharedFmt = formatTimeText(sol.tShared, cfg.unit, relNum, relDen);
    const tEventNum = sol.tAlign * relDen + relNum;
    const tEventFmt = formatTimeText(sol.tEvent, cfg.unit, tEventNum, relDen);
    const distAFmt = formatRatioValue(vA * (tEventNum - tA * relDen), relDen);
    const distBFmt = formatRatioValue(vB * (tEventNum - tB * relDen), relDen);

    if (sol.leadTime > EPS) {
      const who = personName(sol.leader);
      const other = personName(sol.follower);
      const vLead = sol.leader === 'A' ? vA : vB;
      if (isMeet) {
        steps.push({
          stepNo: stepNo++,
          title: `化异为同：扣除${who}先走的路程`,
          formula: `S_先 = v_${who} × Δt，  S_余 = D - S_先`,
          calc: `${who}比${other}提前 ${formatNumber(sol.leadTime)} ${u.time} 出发，先走了 ${formatNumber(vLead)} × ${formatNumber(sol.leadTime)} = ${formatNumber(sol.leadDist)} ${u.dist}；当${other}在 t = ${formatNumber(sol.tAlign)} ${u.time} 出发时，剩余相向距离 S_余 = ${formatNumber(D)} - ${formatNumber(sol.leadDist)} = ${formatNumber(sol.alignGap)} ${u.dist}。`,
          highlight: 'lead',
          focusTime: sol.tAlign,
        });
      } else if (sol.leader === 'B') {
        const prefix = D <= EPS ? `同地出发，乙先走 ${formatNumber(sol.leadTime)} ${u.time} 拉开追及路程差：` : `初始已有间距 ${formatNumber(D)} ${u.dist}，乙又先走 ${formatNumber(sol.leadTime)} ${u.time}：`;
        steps.push({
          stepNo: stepNo++,
          title: '化异为同：计算对齐时刻的追及路程差',
          formula: D <= EPS ? 'S_差 = v_乙 × Δt' : 'S_差 = D + v_乙 × Δt',
          calc: `${prefix}乙先走 ${formatNumber(vB)} × ${formatNumber(sol.leadTime)} = ${formatNumber(sol.leadDist)} ${u.dist}，当甲在 t = ${formatNumber(sol.tAlign)} ${u.time} 出发时，初始追及差 S_差 = ${D <= EPS ? '' : formatNumber(D) + ' + '}${formatNumber(sol.leadDist)} = ${formatNumber(sol.alignGap)} ${u.dist}。`,
          highlight: 'lead',
          focusTime: sol.tAlign,
        });
      } else {
        steps.push({
          stepNo: stepNo++,
          title: '化异为同：甲提前出发先缩短一段距离',
          formula: 'S_差 = D - v_甲 × Δt',
          calc: `甲比乙早走 ${formatNumber(sol.leadTime)} ${u.time}，先独自追近了 ${formatNumber(vA)} × ${formatNumber(sol.leadTime)} = ${formatNumber(sol.leadDist)} ${u.dist}；当乙在 t = ${formatNumber(sol.tAlign)} ${u.time} 启动时，剩余追及差 S_差 = ${formatNumber(D)} - ${formatNumber(sol.leadDist)} = ${formatNumber(sol.alignGap)} ${u.dist}。`,
          highlight: 'lead',
          focusTime: sol.tAlign,
        });
      }
    }

    steps.push({
      stepNo: stepNo++,
      title: isMeet ? '求速度和（相向而行，距离每单位时间共同缩短）' : '求速度差（同向追及，甲每单位时间净追近）',
      formula: isMeet ? 'v_和 = v_甲 + v_乙' : 'v_差 = v_甲 - v_乙',
      calc: isMeet
        ? `v_和 = ${formatNumber(vA)} + ${formatNumber(vB)} = ${formatNumber(sol.relativeSpeed)} ${u.speed}（每 ${u.time} 间距缩短 ${formatNumber(sol.relativeSpeed)} ${u.dist}）。`
        : `v_差 = ${formatNumber(vA)} - ${formatNumber(vB)} = ${formatNumber(sol.relativeSpeed)} ${u.speed}（每 ${u.time} 甲比乙多走 ${formatNumber(sol.relativeSpeed)} ${u.dist}）。`,
      highlight: 'relative-speed',
      focusTime: sol.tAlign + sol.tShared * 0.45,
    });

    const timeNote = sol.leadTime > EPS
      ? `注意考场问法区分：从后发者（${personName(sol.follower)}）出发算起用时 ${tSharedFmt}；从 t = 0 算起相遇/追上时刻为 ${tEventFmt}。`
      : `两人同时出发，从出发到${isMeet ? '相遇' : '追上'}共耗时 ${tSharedFmt}。`;

    steps.push({
      stepNo: stepNo++,
      title: isMeet ? '代入相遇公式求共同运动时间' : '代入追及公式求追及时间',
      formula: isMeet
        ? (sol.leadTime > EPS ? 't_共 = S_余 ÷ (v_甲 + v_乙)' : 't = D ÷ (v_甲 + v_乙)')
        : 't_追 = S_差 ÷ (v_甲 - v_乙)',
      calc: `t = ${formatNumber(sol.alignGap)} ÷ ${formatNumber(sol.relativeSpeed)} = ${tSharedFmt}。${timeNote}`,
      highlight: 'align-gap',
      focusTime: sol.tEvent,
    });

    steps.push({
      stepNo: stepNo++,
      title: `求${isMeet ? '相遇' : '追上'}位置与各自路程`,
      formula: 'S_甲 = v_甲 × (t_总 - t_甲)，  S_乙 = v_乙 × (t_总 - t_乙)',
      calc: isMeet
        ? `甲共行 ${distAFmt.display} ${u.dist}，乙共行 ${distBFmt.display} ${u.dist}（合走 ${formatNumber(D)} ${u.dist}）；相遇点距 A 地 ${distAFmt.display} ${u.dist}、距 B 地 ${distBFmt.display} ${u.dist}。`
        : `甲共行 ${distAFmt.display} ${u.dist}，乙共行 ${distBFmt.display} ${u.dist}；追上点距起点 A ${distAFmt.display} ${u.dist}（甲比乙多走 ${formatNumber(sol.distA - sol.distB)} ${u.dist}，恰好等于初始间距 ${formatNumber(D)} ${u.dist}）。`,
      highlight: 'event-point',
      focusTime: sol.tEvent,
    });

    // 比例法视角（行测提速大招）
    let ratioInsight = null;
    const pair = simplifyPair(vA, vB);
    if (pair) {
      if (isMeet) {
        const shareDistA = formatRatioValue(sol.alignGap * pair.a, pair.sum).display;
        const shareDistB = formatRatioValue(sol.alignGap * pair.b, pair.sum).display;
        ratioInsight = {
          title: '比例法速算视角（时间相同时，路程与速度成正比）',
          text: sol.leadTime > EPS
            ? `在两人共同行进的 ${formatNumber(sol.alignGap)} ${u.dist} 中，时间相同，v_甲 : v_乙 = ${pair.a} : ${pair.b}，把剩余路程分成 ${pair.a} + ${pair.b} = ${pair.sum} 份：甲走 ${pair.a} 份（${shareDistA} ${u.dist}），乙走 ${pair.b} 份（${shareDistB} ${u.dist}），再加上先走段即得各自总路程。`
            : `两人同时出发到相遇用时相同，因此 S_甲 : S_乙 = v_甲 : v_乙 = ${pair.a} : ${pair.b}。把全程 ${formatNumber(D)} ${u.dist} 分成 ${pair.sum} 份，甲占 ${pair.a}/${pair.sum}（${shareDistA} ${u.dist}），乙占 ${pair.b}/${pair.sum}（${shareDistB} ${u.dist}），无需先算时间也能秒出相遇点！`,
        };
      } else if (pair.diff > 0) {
        const sharedA = formatRatioValue(sol.alignGap * pair.a, pair.diff).display;
        const sharedB = formatRatioValue(sol.alignGap * pair.b, pair.diff).display;
        ratioInsight = {
          title: '比例法速算视角（共同追及阶段，路程差对应速度份数差）',
          text: `共同追及阶段两人用时相等，v_甲 : v_乙 = ${pair.a} : ${pair.b}，甲比乙多走 ${pair.a} - ${pair.b} = ${pair.diff} 份，恰好对应追及路程差 ${formatNumber(sol.alignGap)} ${u.dist}。由此立得：共同阶段甲走 ${pair.a} 份（${sharedA} ${u.dist}），乙走 ${pair.b} 份（${sharedB} ${u.dist}）。`,
        };
      }
    }

    const metrics = [
      {
        label: sol.leadTime > EPS ? `${personName(sol.follower)}出发后耗时` : (isMeet ? '相遇时间' : '追及时间'),
        value: tSharedFmt,
        accent: true,
      },
      {
        label: isMeet ? '相遇时刻 (t)' : '追上时刻 (t)',
        value: tEventFmt,
      },
      {
        label: isMeet ? '速度和 (v甲+v乙)' : '速度差 (v甲-v乙)',
        value: `${formatNumber(sol.relativeSpeed)} ${u.speed}`,
      },
      {
        label: isMeet ? '相遇位置（距A）' : '追上位置（距A）',
        value: `${distAFmt.display} ${u.dist}`,
      },
    ];

    return {
      badge: { text: isMeet ? '相遇已求解' : '追及已求解', tone: 'ok' },
      metrics,
      steps,
      ratioInsight,
      diagnosis: null,
    };
  }

  /**
   * 生成 3 步递进式分步启发提示（复刻立体图形助手「先提问再揭示 + 联动画布高亮」）
   */
  function buildGuidedHints(sol) {
    const cfg = sol.config;
    const u = sol.unit;
    const { mode, distance: D, vA, vB } = cfg;
    const isMeet = mode === 'meet';

    if (sol.status === 'invalid') return [];

    if (sol.status === 'unreachable') {
      return [
        {
          title: '第 1 步：比较双方速度大小',
          question: `追赶者甲的速度是 ${formatNumber(vA)} ${u.speed}，被追者乙是 ${formatNumber(vB)} ${u.speed}，甲每 ${u.time} 能拉近还是会被甩开？`,
          answer: vA === vB
            ? `两者速度完全相等，速度差为 0，间距始终锁定在 ${formatNumber(sol.alignGap)} ${u.dist}。`
            : `甲比乙慢 ${formatNumber(vB - vA)} ${u.speed}，不仅追不上，每 ${u.time} 距离还会多拉大 ${formatNumber(vB - vA)} ${u.dist}。`,
          highlight: 'divergence',
          focusTime: sol.tMax * 0.6,
        },
        {
          title: '第 2 步：找到追及成立的临界条件',
          question: '要把甲的速度调到多少以上，才可能追上乙？',
          answer: `只要甲速度严格大于 ${formatNumber(vB)} ${u.speed}（哪怕只多 1 ${u.speed}），在足够长的时间内都一定能追上！`,
          highlight: 'relative-speed',
          focusTime: sol.tAlign,
        },
      ];
    }

    if (sol.status !== 'solved') {
      return [
        {
          title: '第 1 步：检查初始间距与出发顺序',
          question: '当前场景为什么没有标准的运动追及/相遇过程？',
          answer: '标准相遇需要两地相距 D > 0；标准追及需要被追者（乙）在追赶者（甲）出发时处于前方（D > 0 或乙先出发）。',
          highlight: 'event-point',
          focusTime: 0,
        },
      ];
    }

    if (sol.phase === 'solo-before-align') {
      const who = personName(sol.leader);
      const other = personName(sol.follower);
      return [
        {
          title: `第 1 步：算一算${who}独行阶段走了多远`,
          question: `在${other}出发前的 ${formatNumber(sol.leadTime)} ${u.time} 里，${who}最多能走多少 ${u.dist}？`,
          answer: `${who}可走 ${formatNumber(sol.leadDist)} ${u.dist}，已经不小于初始距离 ${formatNumber(D)} ${u.dist}，说明${other}还没动身就结束了！`,
          highlight: 'lead',
          focusTime: sol.tEvent,
        },
        {
          title: '第 2 步：退回最基础公式 S = v × t',
          question: `既然${other}还没出发，实际用时应该怎么算？`,
          answer: `直接用 ${formatNumber(D)} ÷ ${formatNumber(sol.leader === 'A' ? vA : vB)} = ${formatTimeText(sol.tEvent - sol.tStart, cfg.unit)}，总时刻为 ${formatTimeText(sol.tEvent, cfg.unit)}。`,
          highlight: 'event-point',
          focusTime: sol.tEvent,
        },
      ];
    }

    const hints = [];
    if (sol.leadTime > EPS) {
      const who = personName(sol.leader);
      hints.push({
        title: '第 1 步：先「化异为同」，对齐时间点',
        question: `${who}提前出发了 ${formatNumber(sol.leadTime)} ${u.time}，当后出发者刚动身时，两人还相距多少？`,
        answer: `${who}独自走了 ${formatNumber(sol.leadDist)} ${u.dist}（画布斜纹阴影段）。时间对齐瞬间，两人相距 ${formatNumber(sol.alignGap)} ${u.dist}，之后就变成标准的同时${isMeet ? '相遇' : '追及'}问题了！`,
        highlight: 'lead',
        focusTime: sol.tAlign,
      });
    } else {
      hints.push({
        title: '第 1 步：锁定运动方向，选对「和」与「差」',
        question: `本题是${isMeet ? '相向而行' : '同向追及'}，两人每过 1 ${u.time}，间距会缩短多少？`,
        answer: isMeet
          ? `面对面靠近，每 ${u.time} 共同缩短 v_甲 + v_乙 = ${formatNumber(vA)} + ${formatNumber(vB)} = ${formatNumber(sol.relativeSpeed)} ${u.dist}。`
          : `同向追赶，甲每 ${u.time} 比乙多跑 v_甲 - v_乙 = ${formatNumber(vA)} - ${formatNumber(vB)} = ${formatNumber(sol.relativeSpeed)} ${u.dist}，这就是每 ${u.time} 缩近的距离。`,
        highlight: 'relative-speed',
        focusTime: sol.tEvent * 0.35,
      });
    }

    hints.push({
      title: `第 2 步：用${isMeet ? '路程和 ÷ 速度和' : '路程差 ÷ 速度差'}求时间`,
      question: `要把 ${formatNumber(sol.alignGap)} ${u.dist} 的间距缩成 0，以每 ${u.time} 缩近 ${formatNumber(sol.relativeSpeed)} ${u.dist} 计算，需要多久？`,
      answer: `${formatNumber(sol.alignGap)} ÷ ${formatNumber(sol.relativeSpeed)} = ${formatTimeText(sol.tShared, cfg.unit, sol.alignGap, sol.relativeSpeed)}。${sol.leadTime > EPS ? `加上先行时间后，总时刻为 ${formatTimeText(sol.tEvent, cfg.unit)}。` : ''}`,
      highlight: 'align-gap',
      focusTime: sol.tEvent,
    });

    hints.push({
      title: `第 3 步：核对${isMeet ? '相遇' : '追上'}点位置与速度比`,
      question: `谁走得更快？${isMeet ? '相遇点更靠近 A 还是更靠近 B？' : '追上时甲一共走了多少路程？'}`,
      answer: isMeet
        ? `${vA > vB ? '甲更快，所以相遇点更靠近 B 地' : (vA < vB ? '乙更快，所以相遇点更靠近 A 地' : '两人速度相等')}。最终在距 A 地 ${formatNumber(sol.xEvent)} ${u.dist} 处相遇（甲走 ${formatNumber(sol.distA)} ${u.dist}，乙走 ${formatNumber(sol.distB)} ${u.dist}）。`
        : `追上点距起点 A ${formatNumber(sol.xEvent)} ${u.dist}：甲共行 ${formatNumber(sol.distA)} ${u.dist}，乙共行 ${formatNumber(sol.distB)} ${u.dist}。`,
      highlight: 'event-point',
      focusTime: sol.tEvent,
    });

    return hints;
  }

  global.QuantMotionSteps = {
    buildSolutionSteps,
    buildGuidedHints,
    simplifyPair,
  };
})(typeof window !== 'undefined' ? window : globalThis);
