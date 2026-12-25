'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('../motion-core.js');

const {
  PRESETS,
  formatNumber,
  formatRatioValue,
  formatTimeText,
  solveMotion,
  sampleMotion,
} = global.QuantMotionCore;

function approx(actual, expected, tol = 1e-6) {
  assert.ok(Math.abs(actual - expected) <= tol, `期望约等于 ${expected}，实际为 ${actual}`);
}

test('同时出发直线相遇：精确计算相遇时间、相遇位置及采样连续性', () => {
  const sol = solveMotion({
    mode: 'meet',
    timing: 'sync',
    unit: 'kmh',
    distance: 300,
    vA: 60,
    vB: 40,
    tA: 2, // timing=sync 时应忽略 tA/tB 统一按 0 计算
    tB: 5,
  });
  assert.equal(sol.status, 'solved');
  assert.equal(sol.phase, 'sync-standard');
  approx(sol.relativeSpeed, 100);
  approx(sol.tEvent, 3);
  approx(sol.xEvent, 180);
  approx(sol.distA, 180);
  approx(sol.distB, 120);

  const mid = sampleMotion(sol, 1.5);
  approx(mid.xA, 90);
  approx(mid.xB, 240);
  approx(mid.gap, 150);

  const atMeet = sampleMotion(sol, 3);
  approx(atMeet.xA, 180);
  approx(atMeet.xB, 180);
  approx(atMeet.gap, 0);
  assert.equal(atMeet.stage, 'at-event');
});

test('非同时出发直线相遇：甲先出发与乙先出发均正确化异为同', () => {
  // 甲提前 1h 出发
  const solA = solveMotion({
    mode: 'meet',
    timing: 'async',
    unit: 'kmh',
    distance: 420,
    vA: 60,
    vB: 60,
    tA: 0,
    tB: 1,
  });
  assert.equal(solA.status, 'solved');
  assert.equal(solA.leader, 'A');
  approx(solA.leadDist, 60);
  approx(solA.alignGap, 360);
  approx(solA.tShared, 3);
  approx(solA.tEvent, 4);
  approx(solA.xEvent, 240);

  // 乙提前 2min 出发（m/min）
  const solB = solveMotion({
    mode: 'meet',
    timing: 'async',
    unit: 'mmin',
    distance: 1000,
    vA: 80,
    vB: 100,
    tA: 2,
    tB: 0,
  });
  assert.equal(solB.status, 'solved');
  assert.equal(solB.leader, 'B');
  approx(solB.leadDist, 200);
  approx(solB.alignGap, 800);
  approx(solB.tShared, 800 / 180);
  approx(solB.distA + solB.distB, 1000);
});

test('非同时相遇边界：先行者在对方尚未出发前已经走完全程', () => {
  const sol = solveMotion({
    mode: 'meet',
    timing: 'async',
    unit: 'kmh',
    distance: 100,
    vA: 60,
    vB: 50,
    tA: 0,
    tB: 3, // 甲 100/60 = 1.667h 就到达 B 地，早于乙出发时刻 3h
  });
  assert.equal(sol.status, 'solved');
  assert.equal(sol.phase, 'solo-before-align');
  assert.equal(sol.specialNote, 'early-meet');
  approx(sol.tEvent, 100 / 60);
  approx(sol.xEvent, 100);
  approx(sol.distA, 100);
  approx(sol.distB, 0);
});

test('直线追及：同时异地、同地乙先走、异地甲先走、出发前已追上全覆盖', () => {
  // 1. 异地同时追及
  const sync = solveMotion({
    mode: 'chase', timing: 'sync', unit: 'kmh', distance: 120, vA: 80, vB: 50, tA: 0, tB: 0,
  });
  assert.equal(sync.status, 'solved');
  approx(sync.tEvent, 4);
  approx(sync.xEvent, 320);
  approx(sync.distA - sync.distB, 120);

  // 2. 同地不同时（乙先走 1h）
  const sameOrigin = solveMotion({
    mode: 'chase', timing: 'async', unit: 'kmh', distance: 0, vA: 50, vB: 20, tA: 1, tB: 0,
  });
  assert.equal(sameOrigin.status, 'solved');
  approx(sameOrigin.alignGap, 20);
  approx(sameOrigin.tShared, 2 / 3);
  approx(sameOrigin.tEvent, 5 / 3);
  approx(sameOrigin.xEvent, 100 / 3);

  // 3. 异地但追赶者甲提前出发（未在乙出发前追上）
  const chaserEarly = solveMotion({
    mode: 'chase', timing: 'async', unit: 'kmh', distance: 150, vA: 60, vB: 40, tA: 0, tB: 1,
  });
  assert.equal(chaserEarly.status, 'solved');
  approx(chaserEarly.leadDist, 60);
  approx(chaserEarly.alignGap, 90);
  approx(chaserEarly.tShared, 4.5);
  approx(chaserEarly.tEvent, 5.5);
  approx(chaserEarly.xEvent, 330);

  // 4. 异地且甲提前出发在乙动身前就已追上
  const earlyCatch = solveMotion({
    mode: 'chase', timing: 'async', unit: 'kmh', distance: 60, vA: 60, vB: 40, tA: 0, tB: 2,
  });
  assert.equal(earlyCatch.status, 'solved');
  assert.equal(earlyCatch.phase, 'solo-before-align');
  assert.equal(earlyCatch.specialNote, 'early-chase');
  approx(earlyCatch.tEvent, 1);
  approx(earlyCatch.xEvent, 60);
  approx(earlyCatch.distB, 0);
});

test('追及边界与非法参数诊断：追不上、等速、同地同时、同地甲先发、非法输入', () => {
  const slower = solveMotion({ mode: 'chase', timing: 'sync', unit: 'kmh', distance: 100, vA: 40, vB: 50 });
  assert.equal(slower.status, 'unreachable');
  assert.equal(slower.reason, 'slower-chaser');
  // 随时间推移间距增大
  assert.ok(sampleMotion(slower, 2).gap > sampleMotion(slower, 0).gap);

  const equal = solveMotion({ mode: 'chase', timing: 'sync', unit: 'kmh', distance: 100, vA: 50, vB: 50 });
  assert.equal(equal.status, 'unreachable');
  assert.equal(equal.reason, 'equal-speed');
  approx(sampleMotion(equal, 3).gap, 100);

  const sameSync = solveMotion({ mode: 'chase', timing: 'sync', unit: 'kmh', distance: 0, vA: 60, vB: 40 });
  assert.equal(sameSync.status, 'instant-same-origin');

  const ahead = solveMotion({ mode: 'chase', timing: 'async', unit: 'kmh', distance: 0, vA: 60, vB: 40, tA: 0, tB: 1 });
  assert.equal(ahead.status, 'already-ahead');

  const invalid = solveMotion({ mode: 'meet', timing: 'async', unit: 'kmh', distance: -10, vA: 0, vB: -5, tA: -1, tB: NaN });
  assert.equal(invalid.status, 'invalid');
  assert.equal(invalid.issues.length, 5);
});

test('有理数分数与小时分钟换算格式化准确', () => {
  assert.equal(formatNumber(3.00000001), '3');
  assert.equal(formatNumber(1.25), '1.25');
  const r = formatRatioValue(20, 30);
  assert.equal(r.isFraction, true);
  assert.equal(r.exact, '2/3');
  const tText = formatTimeText(2 / 3, 'kmh', 20, 30);
  assert.match(tText, /2\/3/);
  assert.match(tText, /40 分钟/);
});

test('内置 8 道精选预设与任务书全部 5 个原创验收算例精确一致', () => {
  assert.equal(PRESETS.length, 8);
  const byId = Object.fromEntries(PRESETS.map(p => [p.id, solveMotion(p.config)]));

  // 1. 任务书 · 同时相向（300km, 60 vs 40）
  approx(byId['meet-sync-intro'].tEvent, 3);
  approx(byId['meet-sync-intro'].xEvent, 180);
  approx(sampleMotion(byId['meet-sync-intro'], 1).gap, 200);

  // 2. 任务书 · 乙先出发（落后 30km, 80 vs 60, 甲晚 30 分钟=0.5h）
  const specAsync = byId['chase-async-spec-demo'];
  assert.equal(specAsync.status, 'solved');
  approx(specAsync.alignGap, 60);
  approx(specAsync.tShared, 3);
  approx(specAsync.tEvent, 3.5);
  approx(sampleMotion(specAsync, 0.5).gap, 60);
  // 从任意时刻拖回起点再采样与直接采样严格一致
  approx(sampleMotion(specAsync, 0).gap, 30);

  // 3. 任务书 · 同时追及（60km, 80 vs 60 -> 3h 追上）
  const specSyncChase = solveMotion({
    mode: 'chase', timing: 'sync', unit: 'kmh', distance: 60, vA: 80, vB: 60, tA: 0, tB: 0,
  });
  approx(specSyncChase.relativeSpeed, 20);
  approx(specSyncChase.tEvent, 3);

  // 4. 任务书 · 无法追上（20km, 50 vs 60 -> 1h 后间距 30km；同速间距保持 20km）
  const specUnreach = solveMotion({
    mode: 'chase', timing: 'sync', unit: 'kmh', distance: 20, vA: 50, vB: 60, tA: 0, tB: 0,
  });
  assert.equal(specUnreach.status, 'unreachable');
  approx(sampleMotion(specUnreach, 1).gap, 30);
  const specEqual = solveMotion({
    mode: 'chase', timing: 'sync', unit: 'kmh', distance: 20, vA: 60, vB: 60, tA: 0, tB: 0,
  });
  assert.equal(specEqual.status, 'unreachable');
  approx(sampleMotion(specEqual, 2).gap, 20);

  // 5. 任务书 · 提前相遇（30km, 60 vs 40, 乙晚 60 分钟=1h -> 30 分钟甲到达乙起点）
  const specEarly = byId['meet-early-spec-demo'];
  assert.equal(specEarly.status, 'solved');
  assert.equal(specEarly.phase, 'solo-before-align');
  approx(specEarly.tEvent, 0.5);
  approx(specEarly.xEvent, 30);
  approx(specEarly.distB, 0);

  // 其余精选预设校验
  approx(byId['chase-async-stationery'].tShared, 4);
  approx(byId['chase-async-stationery'].tEvent, 12);
  approx(byId['chase-async-stationery'].xEvent, 720);

  approx(byId['chase-sync-highway'].tEvent, 4);
  approx(byId['chase-sync-highway'].xEvent, 320);

  approx(byId['meet-async-early'].tShared, 3);
  approx(byId['meet-async-early'].tEvent, 4);
  approx(byId['meet-async-early'].xEvent, 240);

  approx(byId['chase-async-propaganda'].tShared, 2 / 3);
  approx(byId['chase-async-propaganda'].xEvent, 100 / 3);

  assert.equal(byId['chase-boundary-unreachable'].status, 'unreachable');
});
