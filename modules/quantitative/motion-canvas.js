/*
 * 行测数量关系 · 行程问题辅助助手 — 高精度 2D Canvas 可视化渲染器
 *
 * 支持三种视图模式：
 *   - 'split' : 双图联动（上方动态路程线段图 + 下方同步 S-t 折线图）
 *   - 'track' : 专注路程线段图（含先走斜纹段、实时间距括号、相遇/追上旗帜、分步高亮）
 *   - 'st'    : 专注 S-t 路程-时间图像（斜率即速度，交点即相遇/追上，支持直接拖拽时间线）
 */
(function (global) {
  'use strict';

  const { EPS, formatNumber, sampleMotion } = global.QuantMotionCore;

  const COLORS = {
    ink: '#152d47',
    secondary: '#475569',
    muted: '#64748b',
    grid: '#e2e8f0',
    roadBg: '#e2e8f0',
    roadLine: '#94a3b8',
    a: '#185cc3',
    aLight: '#dbeafe',
    aFill: 'rgba(24, 92, 195, 0.22)',
    b: '#d97706',
    bLight: '#fef3c7',
    bFill: 'rgba(217, 119, 6, 0.22)',
    emerald: '#059669',
    emeraldBg: '#ecfdf5',
    rose: '#dc1838',
    roseBg: '#fff1f3',
    amber: '#d97706',
    highlight: '#f59e0b',
    highlightFill: 'rgba(245, 158, 11, 0.14)',
  };

  /**
   * 生成美观坐标刻度步长（1 / 2 / 5 × 10^k）
   */
  function niceStep(range, targetTicks) {
    if (!Number.isFinite(range) || range <= 0) return 10;
    const raw = range / Math.max(2, targetTicks);
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const norm = raw / mag;
    if (norm <= 1.2) return 1 * mag;
    if (norm <= 2.4) return 2 * mag;
    if (norm <= 5.5) return 5 * mag;
    return 10 * mag;
  }

  function roundedRect(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }

  function drawHatchedRect(ctx, x, y, w, h, strokeColor, fillColor) {
    if (w <= 1 || h <= 1) return;
    ctx.save();
    roundedRect(ctx, x, y, w, h, 4);
    ctx.fillStyle = fillColor;
    ctx.fill();
    ctx.clip();
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 1.25;
    ctx.globalAlpha = 0.5;
    const step = 7;
    for (let sx = x - h; sx < x + w + h; sx += step) {
      ctx.beginPath();
      ctx.moveTo(sx, y + h);
      ctx.lineTo(sx + h, y);
      ctx.stroke();
    }
    ctx.restore();
    ctx.save();
    roundedRect(ctx, x, y, w, h, 4);
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();
  }

  function drawArrowHead(ctx, x, y, dir, size, color) {
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - dir * size, y - size * 0.55);
    ctx.lineTo(x - dir * size, y + size * 0.55);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawPillTag(ctx, cx, cy, text, bg, border, textColor, fontSize = 11.5) {
    ctx.save();
    ctx.font = `700 ${fontSize}px "Microsoft YaHei UI", "PingFang SC", sans-serif`;
    const padX = 8;
    const w = ctx.measureText(text).width + padX * 2;
    const h = fontSize + 9;
    const x = cx - w / 2;
    const y = cy - h / 2;
    roundedRect(ctx, x, y, w, h, h / 2);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.strokeStyle = border;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.fillStyle = textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, cx, cy + 0.5);
    ctx.restore();
    return { x, y, w, h };
  }

  class MotionStage {
    constructor(canvas, callbacks = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.callbacks = callbacks;
      this.solution = null;
      this.currentTime = 0;
      this.viewMode = 'split';
      this.options = {
        showGapBracket: true,
        showLeadShade: true,
        activeHighlight: null,
      };
      this.stPlotRect = null;
      this.draggingSt = false;
      this.hitZones = [];
      this.bindPointer();
    }

    bindPointer() {
      const getLocal = (e) => {
        const rect = this.canvas.getBoundingClientRect();
        return { x: e.clientX - rect.left, y: e.clientY - rect.top };
      };

      const scrubFromSt = (pt) => {
        if (!this.stPlotRect || !this.solution) return false;
        const r = this.stPlotRect;
        if (pt.y < r.y - 12 || pt.y > r.y + r.h + 16) return false;
        const ratio = Math.max(0, Math.min(1, (pt.x - r.x) / Math.max(1, r.w)));
        const t = ratio * this.solution.tMax;
        if (this.callbacks.onScrubTime) this.callbacks.onScrubTime(t);
        return true;
      };

      this.canvas.addEventListener('pointerdown', (e) => {
        const pt = getLocal(e);
        // 优先命中画布上的关键点热区（如相遇旗帜）
        for (const zone of this.hitZones) {
          if (pt.x >= zone.x && pt.x <= zone.x + zone.w && pt.y >= zone.y && pt.y <= zone.y + zone.h) {
            if (this.callbacks.onJumpTime) this.callbacks.onJumpTime(zone.t, zone.label);
            return;
          }
        }
        if (this.stPlotRect && pt.x >= this.stPlotRect.x - 10 && pt.x <= this.stPlotRect.x + this.stPlotRect.w + 10
            && pt.y >= this.stPlotRect.y - 10 && pt.y <= this.stPlotRect.y + this.stPlotRect.h + 14) {
          this.draggingSt = true;
          this.canvas.setPointerCapture(e.pointerId);
          scrubFromSt(pt);
        }
      });

      this.canvas.addEventListener('pointermove', (e) => {
        const pt = getLocal(e);
        if (this.draggingSt) {
          scrubFromSt(pt);
          return;
        }
        let cursor = 'default';
        for (const zone of this.hitZones) {
          if (pt.x >= zone.x && pt.x <= zone.x + zone.w && pt.y >= zone.y && pt.y <= zone.y + zone.h) {
            cursor = 'pointer';
            break;
          }
        }
        if (cursor === 'default' && this.stPlotRect &&
            pt.x >= this.stPlotRect.x && pt.x <= this.stPlotRect.x + this.stPlotRect.w &&
            pt.y >= this.stPlotRect.y && pt.y <= this.stPlotRect.y + this.stPlotRect.h) {
          cursor = 'ew-resize';
        }
        this.canvas.style.cursor = cursor;
      });

      const endDrag = (e) => {
        if (!this.draggingSt) return;
        this.draggingSt = false;
        try { this.canvas.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      };
      this.canvas.addEventListener('pointerup', endDrag);
      this.canvas.addEventListener('pointercancel', endDrag);
    }

    setState({ solution, currentTime, viewMode, options }) {
      if (solution !== undefined) this.solution = solution;
      if (currentTime !== undefined) this.currentTime = currentTime;
      if (viewMode !== undefined) this.viewMode = viewMode;
      if (options) this.options = { ...this.options, ...options };
      this.render();
    }

    resize() {
      const rect = this.canvas.parentElement.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(260, Math.floor(rect.width));
      const h = Math.max(220, Math.floor(rect.height));
      if (this.canvas.width !== Math.floor(w * dpr) || this.canvas.height !== Math.floor(h * dpr)) {
        this.canvas.width = Math.floor(w * dpr);
        this.canvas.height = Math.floor(h * dpr);
      }
      this.width = w;
      this.height = h;
      this.dpr = dpr;
    }

    render() {
      if (!this.solution) return;
      this.resize();
      const ctx = this.ctx;
      const w = this.width;
      const h = this.height;
      ctx.save();
      ctx.scale(this.dpr, this.dpr);
      ctx.clearRect(0, 0, w, h);

      this.stPlotRect = null;
      this.hitZones = [];

      if (this.solution.status === 'invalid') {
        this.drawInvalidNotice(ctx, w, h);
        ctx.restore();
        return;
      }

      const sample = sampleMotion(this.solution, this.currentTime);

      if (this.viewMode === 'track') {
        this.drawTrackPanel(ctx, { x: 0, y: 0, w, h }, sample, false);
      } else if (this.viewMode === 'st') {
        this.drawStPanel(ctx, { x: 0, y: 0, w, h }, sample, false);
      } else {
        const splitY = Math.round(h * 0.54);
        this.drawTrackPanel(ctx, { x: 0, y: 0, w, h: splitY }, sample, true);
        // 分隔线
        ctx.strokeStyle = '#dce5ef';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(16, splitY);
        ctx.lineTo(w - 16, splitY);
        ctx.stroke();
        this.drawStPanel(ctx, { x: 0, y: splitY, w, h: h - splitY }, sample, true);
      }

      ctx.restore();
    }

    drawInvalidNotice(ctx, w, h) {
      ctx.fillStyle = '#fff1f3';
      roundedRect(ctx, w / 2 - 170, h / 2 - 44, 340, 88, 12);
      ctx.fill();
      ctx.strokeStyle = '#fecdd3';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = '#9f1239';
      ctx.font = '700 15px "Microsoft YaHei UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('输入参数有误，请修正左侧红框数值', w / 2, h / 2 - 6);
      ctx.font = '12.5px "Microsoft YaHei UI", sans-serif';
      ctx.fillStyle = '#7f1229';
      ctx.fillText('速度需大于 0，初始距离与出发时间需 ≥ 0', w / 2, h / 2 + 18);
    }

    drawTrackPanel(ctx, box, sample, compact) {
      const sol = this.solution;
      const cfg = sol.config;
      const u = sol.unit;
      const isMeet = cfg.mode === 'meet';
      const padL = 44;
      const padR = 44;
      const trackW = Math.max(120, box.w - padL - padR);
      const roadY = box.y + Math.round(box.h * (compact ? 0.54 : 0.50));

      // 计算坐标映射范围（确保 A、B、当前位置和事件点都在可视区间内）
      let xMin = Math.min(0, sol.xMin, sample.xA, sample.xB);
      let xMax = Math.max(cfg.distance, sol.xMax, sample.xA, sample.xB, 10);
      const span = Math.max(10, xMax - xMin);
      const margin = span * 0.04;
      xMin -= margin * (xMin < 0 ? 1 : 0);
      xMax += margin;
      const mapX = val => padL + ((val - xMin) / (xMax - xMin)) * trackW;

      // 标题角标（右上角，避开左侧悬浮提示条）
      ctx.save();
      ctx.font = '700 11.5px "Microsoft YaHei UI", sans-serif';
      ctx.fillStyle = COLORS.muted;
      ctx.textAlign = 'right';
      ctx.fillText(`路程线段图（单位：${u.dist}）`, box.w - 16, box.y + 22);
      ctx.restore();

      // 公路轨道主体
      const roadH = 10;
      roundedRect(ctx, padL - 6, roadY - roadH / 2, trackW + 12, roadH, 5);
      ctx.fillStyle = '#e5edf7';
      ctx.fill();
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 1;
      ctx.stroke();

      // 公路中心虚线
      ctx.save();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([7, 7]);
      ctx.beginPath();
      ctx.moveTo(padL, roadY);
      ctx.lineTo(padL + trackW, roadY);
      ctx.stroke();
      ctx.restore();

      // 独立底部坐标标尺（位于乙速度胶囊下方，彻底杜绝遮挡）
      const scaleY = roadY + (compact ? 45 : 54);
      ctx.save();
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, scaleY);
      ctx.lineTo(padL + trackW, scaleY);
      ctx.stroke();

      const step = niceStep(xMax - xMin, Math.min(8, Math.floor(trackW / 75)));
      const firstTick = Math.ceil(xMin / step) * step;
      ctx.font = '10.5px "Microsoft YaHei UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = COLORS.muted;
      for (let v = firstTick; v <= xMax + EPS; v += step) {
        const px = mapX(v);
        if (px < padL - 2 || px > padL + trackW + 2) continue;
        ctx.beginPath();
        ctx.moveTo(px, scaleY);
        ctx.lineTo(px, scaleY + 4);
        ctx.stroke();
        ctx.fillText(formatNumber(v, 1), px, scaleY + 15);
      }
      ctx.restore();

      // 起点 A 与 起点 B 地标（竖线贯通，文字放在标尺下方独立一行）
      const drawMilestone = (xVal, label, sub, color) => {
        const px = mapX(xVal);
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.6;
        ctx.globalAlpha = 0.55;
        ctx.beginPath();
        ctx.moveTo(px, roadY - 18);
        ctx.lineTo(px, scaleY);
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(px, roadY, 3.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = '700 10.5px "Microsoft YaHei UI", sans-serif';
        ctx.textAlign = 'center';
        const tag = sub ? `${label}(${sub})` : label;
        ctx.fillText(tag, px, scaleY + 28);
        ctx.restore();
      };

      drawMilestone(0, 'A', '0', COLORS.a);
      if (cfg.distance > EPS) {
        drawMilestone(cfg.distance, 'B', `${formatNumber(cfg.distance)}${u.distShort}`, COLORS.b);
      }

      // 分层已走路程轨迹条（甲在上、乙在下）
      const barH = 9;
      const barAY = roadY - 16;
      const barBY = roadY + 7;
      const xA0 = mapX(0);
      const xACur = mapX(sample.xA);
      const xB0 = mapX(cfg.distance);
      const xBCur = mapX(sample.xB);

      // 非同时出发先走阴影段计算
      const showLead = this.options.showLeadShade && sol.leadTime > EPS;
      const leadHighlighted = this.options.activeHighlight === 'lead';

      // 甲轨迹条（始终从 0 向右）
      if (sample.distA > EPS) {
        const totalW = Math.max(0, xACur - xA0);
        if (showLead && sol.leader === 'A') {
          const leadProg = Math.min(sample.distA, sol.leadDist);
          const xLeadEnd = mapX(leadProg);
          const leadW = Math.max(0, xLeadEnd - xA0);
          drawHatchedRect(ctx, xA0, barAY, leadW, barH, COLORS.a, 'rgba(24, 92, 195, 0.18)');
          if (totalW > leadW + 1) {
            roundedRect(ctx, xLeadEnd, barAY, totalW - leadW, barH, 3);
            ctx.fillStyle = 'rgba(24, 92, 195, 0.34)';
            ctx.fill();
          }
          // 仅当先走段中心距离甲车体足够远时标注在上方，否则放至左侧避免与速度胶囊重叠
          if (leadW > 26) {
            const centerLead = xA0 + leadW / 2;
            const nearAgent = Math.abs(centerLead - xACur) < 42;
            const labelX = nearAgent ? Math.max(padL + 24, xA0 + 24) : centerLead;
            const labelY = nearAgent ? barAY - 24 : barAY - 5;
            ctx.save();
            ctx.font = '700 10px "Microsoft YaHei UI", sans-serif';
            ctx.fillStyle = '#0f3c85';
            ctx.textAlign = 'center';
            ctx.fillText(`先走 ${formatNumber(leadProg)}`, labelX, labelY);
            ctx.restore();
          }
        } else {
          roundedRect(ctx, xA0, barAY, totalW, barH, 4);
          ctx.fillStyle = COLORS.aFill;
          ctx.fill();
          ctx.strokeStyle = COLORS.a;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }

      // 乙轨迹条（相遇向左，追及向右）
      if (sample.distB > EPS) {
        const left = Math.min(xB0, xBCur);
        const totalW = Math.abs(xBCur - xB0);
        if (showLead && sol.leader === 'B') {
          const leadProg = Math.min(sample.distB, sol.leadDist);
          const xLeadPos = isMeet ? (cfg.distance - leadProg) : (cfg.distance + leadProg);
          const xLeadPx = mapX(xLeadPos);
          const leadLeft = Math.min(xB0, xLeadPx);
          const leadW = Math.abs(xLeadPx - xB0);
          drawHatchedRect(ctx, leadLeft, barBY, leadW, barH, COLORS.b, 'rgba(217, 119, 6, 0.2)');
          if (totalW > leadW + 1) {
            const remLeft = isMeet ? xBCur : xLeadPx;
            roundedRect(ctx, remLeft, barBY, totalW - leadW, barH, 3);
            ctx.fillStyle = 'rgba(217, 119, 6, 0.34)';
            ctx.fill();
          }
          if (leadW > 26) {
            const centerLead = leadLeft + leadW / 2;
            const nearAgent = Math.abs(centerLead - xBCur) < 42;
            const labelX = nearAgent ? (isMeet ? Math.min(padL + trackW - 24, xB0 - 24) : Math.max(padL + 24, xB0 + 24)) : centerLead;
            ctx.save();
            ctx.font = '700 10px "Microsoft YaHei UI", sans-serif';
            ctx.fillStyle = '#92400e';
            ctx.textAlign = 'center';
            ctx.fillText(`先走 ${formatNumber(leadProg)}`, labelX, barBY + barH + 11);
            ctx.restore();
          }
        } else {
          roundedRect(ctx, left, barBY, totalW, barH, 4);
          ctx.fillStyle = COLORS.bFill;
          ctx.fill();
          ctx.strokeStyle = COLORS.b;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }

      // 若分步提示高亮「先行段」，给先行区间加醒目橙色虚线框
      if (leadHighlighted && sol.leadTime > EPS && sol.leadDist > EPS) {
        const lStart = sol.leader === 'A' ? 0 : cfg.distance;
        const lEnd = sol.leader === 'A'
          ? Math.min(sol.leadDist, isMeet ? cfg.distance : sol.leadDist)
          : (isMeet ? Math.max(0, cfg.distance - sol.leadDist) : cfg.distance + sol.leadDist);
        const rx = Math.min(mapX(lStart), mapX(lEnd)) - 4;
        const rw = Math.abs(mapX(lEnd) - mapX(lStart)) + 8;
        const ry = sol.leader === 'A' ? barAY - 6 : barBY - 4;
        ctx.save();
        ctx.strokeStyle = COLORS.highlight;
        ctx.fillStyle = COLORS.highlightFill;
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 4]);
        roundedRect(ctx, rx, ry, Math.max(20, rw), 22, 6);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      // 预测 / 达成相遇或追上旗帜标
      if (sol.status === 'solved' && Number.isFinite(sol.xEvent)) {
        const ex = mapX(sol.xEvent);
        const reached = sample.t >= sol.tEvent - Math.max(1e-4, sol.tMax * 0.004);
        const flagHighlighted = this.options.activeHighlight === 'event-point';
        const flagY = roadY - (compact ? 64 : 74);
        ctx.save();
        ctx.strokeStyle = reached || flagHighlighted ? COLORS.emerald : '#94a3b8';
        ctx.lineWidth = reached || flagHighlighted ? 2.2 : 1.4;
        ctx.setLineDash(reached ? [] : [4, 4]);
        ctx.beginPath();
        ctx.moveTo(ex, flagY + 10);
        ctx.lineTo(ex, scaleY);
        ctx.stroke();
        ctx.restore();

        const flagText = isMeet
          ? (reached ? `★ 相遇点 ${formatNumber(sol.xEvent)}${u.distShort}` : `预计相遇 ${formatNumber(sol.xEvent)}${u.distShort}`)
          : (reached ? `★ 追上点 ${formatNumber(sol.xEvent)}${u.distShort}` : `预计追上 ${formatNumber(sol.xEvent)}${u.distShort}`);

        const zone = drawPillTag(
          ctx,
          Math.max(padL + 56, Math.min(box.w - padR - 56, ex)),
          flagY,
          flagText,
          reached || flagHighlighted ? COLORS.emeraldBg : '#ffffff',
          reached || flagHighlighted ? COLORS.emerald : '#cbd5e1',
          reached || flagHighlighted ? '#065f46' : COLORS.secondary,
          11
        );
        this.hitZones.push({ ...zone, t: sol.tEvent, label: isMeet ? '相遇瞬间' : '追上瞬间' });
      }

      // 动态间距双向括号 ΔS(t)
      const showGap = this.options.showGapBracket || this.options.activeHighlight === 'align-gap' || this.options.activeHighlight === 'divergence';
      if (showGap && sample.gap > EPS) {
        const gx1 = Math.min(xACur, xBCur);
        const gx2 = Math.max(xACur, xBCur);
        const gy = roadY - (compact ? 42 : 48);
        const isGapFocus = this.options.activeHighlight === 'align-gap' || this.options.activeHighlight === 'divergence';
        const isUnreach = sol.status === 'unreachable';
        const col = isUnreach ? COLORS.rose : (isGapFocus ? COLORS.highlight : COLORS.secondary);
        if (gx2 - gx1 > 16) {
          ctx.save();
          ctx.strokeStyle = col;
          ctx.lineWidth = isGapFocus ? 2.2 : 1.4;
          ctx.beginPath();
          ctx.moveTo(gx1 + 4, gy);
          ctx.lineTo(gx2 - 4, gy);
          ctx.stroke();
          drawArrowHead(ctx, gx1 + 1, gy, -1, 5.5, col);
          drawArrowHead(ctx, gx2 - 1, gy, 1, 5.5, col);
          ctx.restore();
        }
        const atAlign = sol.leadTime > EPS && Math.abs(sample.t - sol.tAlign) < Math.max(1e-3, sol.tMax * 0.015);
        const prefix = atAlign
          ? (isMeet ? '对齐剩余 ' : '初始追及差 ')
          : (sample.signedGap < -EPS ? '已反超/错开 ' : '当前相距 ');
        drawPillTag(
          ctx,
          Math.max(padL + 48, Math.min(box.w - padR - 48, (gx1 + gx2) / 2)),
          gy - 1,
          `${prefix}${formatNumber(sample.gap)} ${u.distShort}`,
          isUnreach ? COLORS.roseBg : (isGapFocus ? '#fffbeb' : '#ffffff'),
          col,
          isUnreach ? '#9f1239' : (isGapFocus ? '#92400e' : COLORS.ink),
          11
        );
      }

      // 绘制运动主体甲 & 乙
      const drawAgent = (px, py, label, speedText, dir, color, bg, moving, waiting) => {
        ctx.save();
        // 速度方向箭头
        const speedHighlighted = this.options.activeHighlight === 'relative-speed';
        const arrowLen = speedHighlighted ? 34 : 22;
        if (moving || speedHighlighted) {
          ctx.strokeStyle = color;
          ctx.lineWidth = speedHighlighted ? 3 : 2;
          ctx.beginPath();
          ctx.moveTo(px + dir * 12, py);
          ctx.lineTo(px + dir * (12 + arrowLen), py);
          ctx.stroke();
          drawArrowHead(ctx, px + dir * (15 + arrowLen), py, dir, 5.5, color);
        }

        // 车体圆形徽章
        ctx.beginPath();
        ctx.arc(px, py, 12, 0, Math.PI * 2);
        ctx.fillStyle = waiting ? '#ffffff' : color;
        ctx.fill();
        ctx.lineWidth = 2.2;
        ctx.strokeStyle = color;
        ctx.stroke();

        ctx.fillStyle = waiting ? color : '#ffffff';
        ctx.font = '700 11.5px "Microsoft YaHei UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, px, py + 0.5);

        // 速度/等待状态小标签（位于轨迹条之外、刻度尺之上）
        const tagText = waiting ? `${label} 待出发` : `${speedText}`;
        const tagY = label === '甲' ? roadY - 27 : roadY + 27;
        ctx.font = '700 10px "Microsoft YaHei UI", sans-serif';
        const tw = ctx.measureText(tagText).width + 10;
        const clampedTagX = Math.max(padL + tw / 2 - 12, Math.min(box.w - padR - tw / 2 + 12, px));
        roundedRect(ctx, clampedTagX - tw / 2, tagY - 8.5, tw, 17, 8.5);
        ctx.fillStyle = waiting ? '#f8fafc' : bg;
        ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = color;
        ctx.fillText(tagText, clampedTagX, tagY + 0.5);
        ctx.restore();
      };

      const overlap = Math.abs(xACur - xBCur) < 22;
      const yA = overlap ? roadY - 9 : roadY;
      const yB = overlap ? roadY + 9 : roadY;
      const waitA = sample.t < cfg.effectiveTA - EPS;
      const waitB = sample.t < cfg.effectiveTB - EPS;

      drawAgent(xACur, yA, '甲', `${formatNumber(cfg.vA)}${u.speed}`, 1, COLORS.a, COLORS.aLight, sample.movingA, waitA);
      drawAgent(xBCur, yB, '乙', `${formatNumber(cfg.vB)}${u.speed}`, isMeet ? -1 : 1, COLORS.b, COLORS.bLight, sample.movingB, waitB);

      // 相遇/追上瞬间的光环特效
      if (sol.status === 'solved' && sample.stage === 'at-event') {
        const ex = mapX(sol.xEvent);
        ctx.save();
        ctx.strokeStyle = COLORS.emerald;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(ex, roadY, 21, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    drawStPanel(ctx, box, sample, compact) {
      const sol = this.solution;
      const cfg = sol.config;
      const u = sol.unit;
      const isMeet = cfg.mode === 'meet';

      const padL = 56;
      const padR = 26;
      const padT = compact ? 30 : 58;
      const padB = 34;
      const plotW = Math.max(100, box.w - padL - padR);
      const plotH = Math.max(70, box.h - padT - padB);
      const x0 = box.x + padL;
      const y0 = box.y + padT;
      this.stPlotRect = { x: x0, y: y0, w: plotW, h: plotH };

      const tMax = Math.max(0.5, sol.tMax);
      const sMin = Math.min(0, sol.xMin);
      const sMax = Math.max(10, sol.xMax, cfg.distance);
      const mapT = t => x0 + (t / tMax) * plotW;
      const mapS = s => y0 + plotH - ((s - sMin) / (sMax - sMin)) * plotH;

      // 顶部标题与图例（放在绘图区外上方，绝不压到折线或顶部状态条）
      const headerY = y0 - 11;
      ctx.save();
      ctx.font = '700 11px "Microsoft YaHei UI", sans-serif';
      ctx.fillStyle = COLORS.a;
      ctx.fillRect(x0, headerY - 4, 12, 3);
      ctx.fillText('甲', x0 + 16, headerY + 1);
      ctx.fillStyle = COLORS.b;
      ctx.fillRect(x0 + 38, headerY - 4, 12, 3);
      ctx.fillText('乙', x0 + 54, headerY + 1);
      if (sol.status === 'solved') {
        ctx.fillStyle = COLORS.emerald;
        ctx.beginPath();
        ctx.arc(x0 + 80, headerY - 2, 3.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillText('交点', x0 + 87, headerY + 1);
      }
      ctx.fillStyle = COLORS.muted;
      ctx.textAlign = 'right';
      ctx.fillText('S-t 路程时间图（可拖动时间线）', x0 + plotW, headerY + 1);
      ctx.restore();

      // 绘图背景与网格
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x0, y0, plotW, plotH);

      const tStep = niceStep(tMax, Math.min(7, Math.floor(plotW / 68)));
      const sStep = niceStep(sMax - sMin, Math.min(4, Math.floor(plotH / 34)));

      ctx.save();
      ctx.strokeStyle = '#eef2f7';
      ctx.lineWidth = 1;
      ctx.font = '10.5px "Microsoft YaHei UI", sans-serif';
      ctx.fillStyle = COLORS.muted;

      ctx.textAlign = 'center';
      for (let t = 0; t <= tMax + EPS; t += tStep) {
        const px = mapT(t);
        ctx.beginPath();
        ctx.moveTo(px, y0);
        ctx.lineTo(px, y0 + plotH);
        ctx.stroke();
        ctx.fillText(`${formatNumber(t, 1)}`, px, y0 + plotH + 14);
      }

      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let s = Math.ceil(sMin / sStep) * sStep; s <= sMax + EPS; s += sStep) {
        const py = mapS(s);
        ctx.beginPath();
        ctx.moveTo(x0, py);
        ctx.lineTo(x0 + plotW, py);
        ctx.stroke();
        ctx.fillText(formatNumber(s, 0), x0 - 6, py);
      }
      ctx.restore();

      // 坐标轴线与轴标签
      ctx.save();
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x0, y0 + plotH);
      ctx.lineTo(x0 + plotW, y0 + plotH);
      ctx.stroke();

      ctx.font = '11px "Microsoft YaHei UI", sans-serif';
      ctx.fillStyle = COLORS.secondary;
      ctx.textAlign = 'right';
      ctx.fillText(`时间 t (${u.timeShort})`, x0 + plotW, y0 + plotH + 28);
      ctx.textAlign = 'left';
      ctx.fillText(`位置 x (${u.distShort})`, x0 + 4, y0 + 11);
      ctx.restore();

      // 非同时出发的先行区间淡底色
      if (sol.leadTime > EPS) {
        const lx1 = mapT(sol.tStart);
        const lx2 = mapT(sol.tAlign);
        ctx.save();
        ctx.fillStyle = this.options.activeHighlight === 'lead'
          ? 'rgba(245, 158, 11, 0.22)'
          : 'rgba(245, 158, 11, 0.08)';
        ctx.fillRect(lx1, y0, Math.max(0, lx2 - lx1), plotH);
        ctx.strokeStyle = '#f59e0b';
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(lx2, y0);
        ctx.lineTo(lx2, y0 + plotH);
        ctx.stroke();
        ctx.restore();
      }

      // 裁剪在绘图区内部绘制甲乙折线
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0, y0, plotW, plotH);
      ctx.clip();

      const drawCurve = (color, startVal, tDepart, vel, dir) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(mapT(0), mapS(startVal));
        if (tDepart > EPS) {
          ctx.lineTo(mapT(tDepart), mapS(startVal));
        }
        const endVal = startVal + dir * vel * Math.max(0, tMax - tDepart);
        ctx.lineTo(mapT(tMax), mapS(endVal));
        ctx.stroke();
      };

      drawCurve(COLORS.a, 0, cfg.effectiveTA, cfg.vA, 1);
      drawCurve(COLORS.b, cfg.distance, cfg.effectiveTB, cfg.vB, isMeet ? -1 : 1);

      // 交点（相遇/追上点）标记
      if (sol.status === 'solved' && Number.isFinite(sol.tEvent)) {
        const ix = mapT(sol.tEvent);
        const iy = mapS(sol.xEvent);
        ctx.save();
        ctx.strokeStyle = COLORS.emerald;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(ix, iy);
        ctx.lineTo(ix, y0 + plotH);
        ctx.moveTo(ix, iy);
        ctx.lineTo(x0, iy);
        ctx.stroke();
        ctx.restore();

        ctx.beginPath();
        ctx.arc(ix, iy, 5.5, 0, Math.PI * 2);
        ctx.fillStyle = COLORS.emerald;
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }

      // 当前时间垂直扫描线
      const curX = mapT(Math.min(tMax, sample.t));
      ctx.save();
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(curX, y0);
      ctx.lineTo(curX, y0 + plotH);
      ctx.stroke();
      ctx.restore();

      // 扫描线上的当前位置圆点
      const curYA = mapS(sample.xA);
      const curYB = mapS(sample.xB);
      ctx.beginPath();
      ctx.arc(curX, curYA, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = COLORS.a;
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(curX, curYB, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = COLORS.b;
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.restore();
    }
  }

  global.QuantMotionCanvas = {
    MotionStage,
    niceStep,
  };
})(typeof window !== 'undefined' ? window : globalThis);
