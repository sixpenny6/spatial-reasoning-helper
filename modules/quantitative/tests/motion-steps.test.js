'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('../motion-core.js');
require('../motion-steps.js');

const { solveMotion } = global.QuantMotionCore;
const { buildSolutionSteps, buildGuidedHints } = global.QuantMotionSteps;

test('非同时相遇生成完整 4 步「化异为同」公式推导、比例视角与 3 步启发提示', () => {
  const sol = solveMotion({
    mode: 'meet', timing: 'async', unit: 'kmh', distance: 420, vA: 60, vB: 60, tA: 0, tB: 1,
  });
  const data = buildSolutionSteps(sol);
  assert.equal(data.badge.tone, 'ok');
  assert.equal(data.diagnosis, null);
  assert.equal(data.steps.length, 4);
  assert.match(data.steps[0].title, /化异为同/);
  assert.match(data.steps[0].calc, /60/);
  assert.match(data.steps[0].calc, /360/);
  assert.ok(data.ratioInsight);
  assert.match(data.ratioInsight.text, /1 : 1/);

  const hints = buildGuidedHints(sol);
  assert.equal(hints.length, 3);
  assert.equal(hints[0].highlight, 'lead');
  assert.equal(hints[2].highlight, 'event-point');
});

test('追不上场景输出玫瑰红诊断、错误字段定位与一键修复参数', () => {
  const sol = solveMotion({
    mode: 'chase', timing: 'sync', unit: 'kmh', distance: 100, vA: 40, vB: 50, tA: 0, tB: 0,
  });
  const data = buildSolutionSteps(sol);
  assert.equal(data.badge.tone, 'error');
  assert.ok(data.diagnosis);
  assert.deepEqual(data.diagnosis.fields, ['vA', 'vB']);
  assert.ok(data.diagnosis.quickFix);
  assert.ok(data.diagnosis.quickFix.patch.vA > 50);

  // 验证按一键修复参数重算后确实可追上
  const fixed = solveMotion({ ...sol.config, ...data.diagnosis.quickFix.patch });
  assert.equal(fixed.status, 'solved');

  const hints = buildGuidedHints(sol);
  assert.equal(hints.length, 2);
  assert.equal(hints[0].highlight, 'divergence');
});

test('同地追及且甲先发时给出对调出发时间的一键修复建议', () => {
  const sol = solveMotion({
    mode: 'chase', timing: 'async', unit: 'mmin', distance: 0, vA: 180, vB: 60, tA: 0, tB: 5,
  });
  const data = buildSolutionSteps(sol);
  assert.equal(data.badge.tone, 'warn');
  assert.ok(data.diagnosis.quickFix);
  const fixed = solveMotion({ ...sol.config, ...data.diagnosis.quickFix.patch });
  assert.equal(fixed.status, 'solved');
});

test('提前单独相遇提示易错坑点，不误套双人公式', () => {
  const sol = solveMotion({
    mode: 'meet', timing: 'async', unit: 'kmh', distance: 100, vA: 60, vB: 40, tA: 0, tB: 3,
  });
  const data = buildSolutionSteps(sol);
  assert.equal(data.badge.tone, 'warn');
  assert.equal(data.steps.length, 2);
  assert.match(data.diagnosis.title, /还没出发/);
});
