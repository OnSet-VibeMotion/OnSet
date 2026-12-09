/**
 * stickman-stage.js — 火柴人风格舞台布景、双画幅安全区布局、CRT / 剧场灯光 / 分栏看板 / 笔尖与 HyperFrames 宿主绑定（纯 ESM）。
 *
 * - 原生适配横屏 16:9 与竖屏 9:16（严格避开底部字幕安全区与竖屏右侧互动栏）；
 * - 内置 6 套风格的专属舞台视觉层：手绘纸纹/黑板、柔和彩绘场景、复古 CRT 显像管扫描线、求生短剧聚光灯与警示框、分栏解说看板、实时逐笔笔尖；
 * - 零非确定性随机、零系统时钟、零外网资源，原生绑定 window.__hf.buildReady 与 hf-seek。
 */
import {
  clamp,
  createSeededRng,
  drawHandCircle,
  drawHandEllipse,
  drawHandLine,
  drawHandRect,
  drawScribbleFill,
  easeOutCubic,
  hash2d,
  quantizeBoil,
} from './stickman-handdrawn.js';

export const STAGE_LAYOUT_MODES = Object.freeze([
  'center',
  'split-explainer',
  'dramatic-stage',
  'crt-screen',
  'sketch-canvas',
]);

/**
 * 计算 16:9 横屏与 9:16 竖屏自适应安全区布局（严格避开字幕区与边缘裁切）。
 * 纯数学函数，无 DOM 依赖，便于单元测试校验所有模式的安全边界。
 */
export function computeSafeLayout(width, height, mode = 'center', opts = {}) {
  const w = Math.max(320, Number(width) || 1920);
  const h = Math.max(320, Number(height) || 1080);
  const portrait = h > w;

  const leftPad = Math.round(w * (opts.leftSafe ?? (portrait ? 0.06 : 0.055)));
  const rightPad = Math.round(w * (opts.rightSafe ?? (portrait ? 0.11 : 0.055)));
  const topPad = Math.round(h * (opts.topSafe ?? (portrait ? 0.085 : 0.075)));
  const bottomPad = Math.round(h * (opts.bottomSafe ?? (portrait ? 0.19 : 0.16)));

  const safe = {
    x: leftPad,
    y: topPad,
    w: w - leftPad - rightPad,
    h: h - topPad - bottomPad,
    bottomLimit: h - bottomPad,
    subtitleBand: { x: leftPad, y: h - bottomPad, w: w - leftPad - rightPad, h: bottomPad },
  };

  const baseScale = Math.round(Math.min(safe.w, safe.h) * (portrait ? 0.25 : 0.26));

  if (mode === 'split-explainer') {
    const gap = Math.round(Math.min(safe.w, safe.h) * 0.04);
    if (portrait) {
      const boardH = Math.round((safe.h - gap) * 0.56);
      const hostH = safe.h - gap - boardH;
      const board = { x: safe.x, y: safe.y, w: safe.w, h: boardH };
      const host = { x: safe.x, y: safe.y + boardH + gap, w: safe.w, h: hostH };
      return {
        mode,
        portrait,
        width: w,
        height: h,
        safe,
        host,
        board,
        groundY: host.y + host.h * 0.9,
        heroX: host.x + host.w * 0.32,
        heroScale: Math.round(Math.min(host.w * 0.34, host.h * 0.38)),
      };
    }
    const hostW = Math.round((safe.w - gap) * 0.35);
    const boardW = safe.w - gap - hostW;
    const host = { x: safe.x, y: safe.y, w: hostW, h: safe.h };
    const board = { x: safe.x + hostW + gap, y: safe.y, w: boardW, h: safe.h };
    return {
      mode,
      portrait,
      width: w,
      height: h,
      safe,
      host,
      board,
      groundY: host.y + host.h * 0.88,
      heroX: host.x + host.w * 0.48,
      heroScale: Math.round(Math.min(host.w * 0.42, host.h * 0.34)),
    };
  }

  if (mode === 'crt-screen') {
    const bezelX = Math.round(w * (portrait ? 0.05 : 0.045));
    const bezelY = Math.round(h * (portrait ? 0.065 : 0.055));
    const screen = {
      x: bezelX,
      y: bezelY,
      w: w - bezelX * 2,
      h: h - bezelY * 2,
      innerSafeBottom: safe.bottomLimit,
    };
    return {
      mode,
      portrait,
      width: w,
      height: h,
      safe,
      screen,
      groundY: Math.min(safe.bottomLimit - 24, safe.y + safe.h * (portrait ? 0.84 : 0.86)),
      heroX: safe.x + safe.w * 0.5,
      heroScale: baseScale,
    };
  }

  return {
    mode,
    portrait,
    width: w,
    height: h,
    safe,
    groundY: safe.y + safe.h * (portrait ? 0.84 : 0.86),
    heroX: safe.x + safe.w * 0.5,
    heroScale: baseScale,
  };
}

/** 确定性微镜头抖动（求生短剧/反转冲击用，纯闭式 f(t)）。 */
export function computeCameraShake(t, triggerAt = 0.8, { intensity = 12, decay = 5.5, freq = 42, seed = 909 } = {}) {
  const dt = t - triggerAt;
  if (dt < 0) return { dx: 0, dy: 0, rot: 0 };
  const amp = intensity * Math.exp(-dt * decay);
  if (amp < 0.05) return { dx: 0, dy: 0, rot: 0 };
  const phase = dt * freq;
  const dx = Math.sin(phase + seed) * amp;
  const dy = Math.cos(phase * 1.27 + seed * 0.7) * amp * 0.72;
  const rot = Math.sin(phase * 0.9 + seed) * (amp / 900);
  return { dx, dy, rot };
}

/**
 * 绘制手绘纸纹/黑板/暗舞台背景（theme: 'paper' | 'warm-pastel' | 'chalkboard' | 'dark-stage' | 'crt-night'）。
 */
export function drawPaperBackground(ctx, width, height, opts = {}) {
  const { theme = 'paper', seed = 401, grid = false, grainCount = 420 } = opts;
  const palettes = {
    paper: { bg: '#faf8f3', vig: 'rgba(138, 121, 93, 0.14)', grain: 'rgba(54, 48, 40, 0.05)', line: 'rgba(148, 163, 184, 0.16)' },
    'warm-pastel': { bg: '#fff7e8', vig: 'rgba(217, 155, 86, 0.16)', grain: 'rgba(120, 82, 48, 0.05)', line: 'rgba(217, 155, 86, 0.12)' },
    chalkboard: { bg: '#1e2b27', vig: 'rgba(7, 13, 11, 0.45)', grain: 'rgba(240, 245, 242, 0.06)', line: 'rgba(240, 245, 242, 0.08)' },
    'dark-stage': { bg: '#121318', vig: 'rgba(0, 0, 0, 0.62)', grain: 'rgba(255, 255, 255, 0.04)', line: 'rgba(255, 255, 255, 0.05)' },
    'crt-night': { bg: '#0b1018', vig: 'rgba(0, 0, 0, 0.68)', grain: 'rgba(186, 230, 253, 0.05)', line: 'rgba(56, 189, 248, 0.06)' },
  };
  const pal = palettes[theme] || palettes.paper;

  ctx.save();
  ctx.fillStyle = opts.bg || pal.bg;
  ctx.fillRect(0, 0, width, height);

  if (grid) {
    const step = Math.round(Math.min(width, height) * 0.045);
    ctx.strokeStyle = pal.line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = step; x < width; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    for (let y = step; y < height; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.stroke();
  }

  // 确定性柔和纸纤维点阵（非随机、不闪烁）
  const rng = createSeededRng(seed);
  ctx.fillStyle = pal.grain;
  for (let i = 0; i < grainCount; i++) {
    const gx = rng() * width;
    const gy = rng() * height;
    const gw = 1 + rng() * 3.5;
    const gh = 1 + rng() * 1.8;
    ctx.fillRect(gx, gy, gw, gh);
  }

  // 柔和暗角收口
  const rad = ctx.createRadialGradient(width * 0.5, height * 0.46, Math.min(width, height) * 0.25, width * 0.5, height * 0.5, Math.hypot(width, height) * 0.58);
  rad.addColorStop(0, 'rgba(0,0,0,0)');
  rad.addColorStop(1, pal.vig);
  ctx.fillStyle = rad;
  ctx.fillRect(0, 0, width, height);
  ctx.restore();
}

/** B2 彩色手绘故事：温暖柔和彩铅天空、小山丘、云朵与窗光布景层。 */
export function drawWarmEnvironmentLayer(ctx, layout, t = 0, opts = {}) {
  const { width, height, groundY } = layout;
  const boilFrame = opts.boilFrame ?? quantizeBoil(t, 8).frameIndex;
  const ink = opts.ink || '#3b2f2f';

  ctx.save();
  // 暖杏色远景柔光天穹
  const sky = ctx.createLinearGradient(0, 0, 0, groundY);
  sky.addColorStop(0, '#ffe9cc');
  sky.addColorStop(0.65, '#fff7e8');
  sky.addColorStop(1, '#f7ead2');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, groundY);

  // 柔和太阳光晕
  const sunX = width * (layout.portrait ? 0.78 : 0.84);
  const sunY = layout.safe.y + layout.safe.h * 0.14;
  const sunR = Math.min(width, height) * 0.06;
  drawHandCircle(ctx, sunX, sunY, sunR, { color: '#e69f4c', fill: '#ffe082', lineWidth: 3.5, wobble: 1.8, boilFrame, seed: 311 });

  // 缓飘手绘云朵
  for (let i = 0; i < 3; i++) {
    const drift = ((t * (14 + i * 5) + i * 340) % (width + 260)) - 130;
    const cy = layout.safe.y + layout.safe.h * (0.1 + i * 0.08);
    drawHandEllipse(ctx, drift, cy, 56 + i * 12, 22 + i * 4, { color: '#c4a484', fill: 'rgba(255,255,255,0.86)', lineWidth: 2.4, wobble: 1.5, boilFrame, seed: 320 + i * 7 });
  }

  // 柔和双层彩铅小山丘
  ctx.fillStyle = '#dcecd4';
  ctx.beginPath();
  ctx.moveTo(0, groundY);
  ctx.quadraticCurveTo(width * 0.25, groundY - height * 0.16, width * 0.56, groundY - height * 0.06);
  ctx.quadraticCurveTo(width * 0.82, groundY - height * 0.18, width, groundY - height * 0.05);
  ctx.lineTo(width, groundY);
  ctx.closePath();
  ctx.fill();

  // 地面草坡色块与手绘地平线
  ctx.fillStyle = '#f2e1c1';
  ctx.fillRect(0, groundY, width, height - groundY);
  drawHandLine(ctx, 0, groundY, width, groundY, { color: ink, lineWidth: 4, wobble: 2.2, boilFrame, seed: 333 });
  ctx.restore();
}

/** B3 复古 CRT 电视悬疑：扫描线、荧光暗角、信号微扰、圆角显像管边框与频道印记。 */
export function drawCrtOverlay(ctx, width, height, t = 0, opts = {}) {
  const { channel = 'CH-03', recText = 'REC', scanlineAlpha = 0.2, seed = 707 } = opts;
  const frameBucket = Math.floor(t * 16);

  ctx.save();
  // 1. 水平扫描线
  ctx.fillStyle = `rgba(4, 8, 14, ${scanlineAlpha})`;
  const step = Math.max(3, Math.round(height / 240));
  for (let y = 0; y < height; y += step * 2) {
    ctx.fillRect(0, y, width, step);
  }

  // 2. 缓慢滚动的微弱显像管刷新带
  const bandY = ((t * 115) % (height + 160)) - 80;
  const bandGrad = ctx.createLinearGradient(0, bandY - 50, 0, bandY + 50);
  bandGrad.addColorStop(0, 'rgba(148, 210, 255, 0)');
  bandGrad.addColorStop(0.5, 'rgba(148, 210, 255, 0.065)');
  bandGrad.addColorStop(1, 'rgba(148, 210, 255, 0)');
  ctx.fillStyle = bandGrad;
  ctx.fillRect(0, bandY - 50, width, 100);

  // 3. 确定性雪花微扰噪点与偶发细水平信号条
  for (let i = 0; i < 160; i++) {
    const sx = hash2d(i, frameBucket, seed) * width;
    const sy = hash2d(i + 409, frameBucket, seed + 13) * height;
    const a = 0.04 + hash2d(i, frameBucket + 7, seed + 29) * 0.08;
    ctx.fillStyle = `rgba(220, 238, 255, ${a.toFixed(3)})`;
    ctx.fillRect(sx, sy, 2.5, 1.5);
  }
  const glitchTrig = hash2d(frameBucket, 3, seed + 51);
  if (glitchTrig > 0.72) {
    const gy = hash2d(frameBucket, 19, seed + 61) * height * 0.75 + height * 0.1;
    ctx.fillStyle = 'rgba(186, 230, 253, 0.09)';
    ctx.fillRect(0, gy, width, 3 + glitchTrig * 4);
  }

  // 4. 荧光管深暗角与复古电视圆角内框
  const vig = ctx.createRadialGradient(width * 0.5, height * 0.5, Math.min(width, height) * 0.28, width * 0.5, height * 0.5, Math.hypot(width, height) * 0.55);
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(0.75, 'rgba(2, 6, 14, 0.28)');
  vig.addColorStop(1, 'rgba(1, 3, 8, 0.78)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, width, height);

  const m = Math.round(Math.min(width, height) * 0.025);
  ctx.strokeStyle = 'rgba(148, 197, 255, 0.16)';
  ctx.lineWidth = Math.max(4, m * 0.35);
  ctx.beginPath();
  ctx.roundRect(m, m, width - m * 2, height - m * 2, m * 1.4);
  ctx.stroke();

  // 5. 电视左上角 REC 闪烁红点与右上角频道印记（严格在安全区顶部）
  const topY = Math.round(height * 0.055);
  const leftX = Math.round(width * 0.055);
  const rightX = Math.round(width * (height > width ? 0.88 : 0.94));
  const blink = Math.floor(t * 2) % 2 === 0;
  ctx.font = `700 ${Math.round(Math.min(width, height) * 0.024)}px "JetBrains Mono", "SF Mono", monospace`;
  ctx.textBaseline = 'middle';
  if (recText) {
    ctx.fillStyle = blink ? '#ef4444' : 'rgba(239, 68, 68, 0.28)';
    ctx.beginPath();
    ctx.arc(leftX, topY, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(226, 232, 240, 0.82)';
    ctx.textAlign = 'left';
    ctx.fillText(recText, leftX + 16, topY + 1);
  }
  if (channel) {
    ctx.fillStyle = 'rgba(134, 239, 172, 0.78)';
    ctx.textAlign = 'right';
    ctx.fillText(channel, rightX, topY + 1);
  }
  ctx.restore();
}

/** B4 求生短剧：锥形剧场聚光灯、尘埃微粒与危机警示红/琥珀标牌。 */
export function drawDramaStageOverlay(ctx, layout, t = 0, opts = {}) {
  const { width, height, safe, groundY } = layout;
  const spotX = opts.spotX ?? layout.heroX;
  const spotColor = opts.spotColor || 'rgba(245, 190, 96, 0.20)';
  const alertText = opts.alertText || '';
  const dangerLevel = clamp(opts.dangerLevel ?? 0.65, 0, 1);
  const boilFrame = opts.boilFrame ?? quantizeBoil(t, 8).frameIndex;

  ctx.save();
  // 顶部斜向聚光灯锥
  const beam = ctx.createLinearGradient(spotX, 0, spotX, groundY + 40);
  beam.addColorStop(0, spotColor);
  beam.addColorStop(0.85, 'rgba(245, 190, 96, 0.06)');
  beam.addColorStop(1, 'rgba(245, 190, 96, 0)');
  ctx.fillStyle = beam;
  const topW = Math.min(width, height) * 0.11;
  const botW = Math.min(width, height) * 0.44;
  ctx.beginPath();
  ctx.moveTo(spotX - topW, 0);
  ctx.lineTo(spotX + topW, 0);
  ctx.lineTo(spotX + botW, groundY + 30);
  ctx.lineTo(spotX - botW, groundY + 30);
  ctx.closePath();
  ctx.fill();

  // 光柱内漂浮尘埃（确定性闭式运动）
  for (let i = 0; i < 22; i++) {
    const rx = hash2d(i, 3, 811) * 2 - 1;
    const ry = hash2d(i, 7, 811);
    const px = spotX + rx * botW * 0.72 + Math.sin(t * (0.9 + (i % 4) * 0.25) + i) * 18;
    const py = ((ry * groundY - t * (16 + (i % 5) * 6)) % groundY + groundY) % groundY;
    ctx.fillStyle = 'rgba(255, 228, 178, 0.34)';
    ctx.beginPath();
    ctx.arc(px, py, 1.5 + (i % 3) * 0.8, 0, Math.PI * 2);
    ctx.fill();
  }

  // 危机脉动红边警示
  if (dangerLevel > 0) {
    const pulse = (0.25 + 0.75 * (0.5 + 0.5 * Math.sin(t * 5.2))) * dangerLevel;
    ctx.strokeStyle = `rgba(230, 57, 70, ${(0.42 * pulse).toFixed(3)})`;
    ctx.lineWidth = Math.max(6, Math.min(width, height) * 0.012);
    ctx.strokeRect(10, 10, width - 20, height - 20);
  }

  // 顶部紧凑危机警示盒（留出边缘与底字幕安全区）
  if (alertText) {
    const bw = Math.min(safe.w * 0.76, 460);
    const bh = 54;
    const bx = safe.x + (safe.w - bw) * 0.5;
    const by = safe.y;
    drawHandRect(ctx, bx, by, bw, bh, {
      color: '#e63946',
      fill: 'rgba(28, 14, 18, 0.88)',
      lineWidth: 3.2,
      wobble: 1.3,
      boilFrame,
      radius: 6,
      seed: 823,
    });
    ctx.fillStyle = '#fde047';
    ctx.font = '800 24px "Noto Sans SC", "PingFang SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(alertText, bx + bw * 0.5, by + bh * 0.5 + 1, bw - 28);
  }
  ctx.restore();
}

/** B5 角色解说分栏：手绘白板看板与渐进步骤/数据条目。 */
export function drawExplainerBoard(ctx, rect, opts = {}) {
  const {
    title = '',
    items = [],
    t = 0,
    boilFrame = quantizeBoil(t, 8).frameIndex,
    ink = '#1e293b',
    accent = '#2563eb',
    highlight = '#f59e0b',
    paper = '#ffffff',
  } = opts;

  ctx.save();
  // 白板硬边手绘阴影 + 主面板
  drawHandRect(ctx, rect.x + 8, rect.y + 8, rect.w, rect.h, {
    color: 'rgba(15, 23, 42, 0.14)',
    fill: 'rgba(15, 23, 42, 0.12)',
    lineWidth: 2,
    wobble: 1.2,
    boilFrame,
    radius: 14,
    seed: 911,
  });
  drawHandRect(ctx, rect.x, rect.y, rect.w, rect.h, {
    color: ink,
    fill: paper,
    lineWidth: 4,
    wobble: 1.6,
    boilFrame,
    radius: 14,
    seed: 913,
  });

  const padX = Math.round(rect.w * 0.065);
  let cursorY = rect.y + Math.round(rect.h * 0.12);
  if (title) {
    drawScribbleFill(ctx, rect.x + padX - 8, cursorY - 22, Math.min(rect.w - padX * 2 + 16, 360), 42, {
      color: 'rgba(245, 158, 11, 0.26)',
      spacing: 10,
      lineWidth: 6,
      boilFrame,
      seed: 917,
      progress: easeOutCubic(clamp(t / 0.45, 0, 1)),
    });
    ctx.fillStyle = ink;
    ctx.font = `800 ${Math.round(Math.min(rect.w * 0.048, 34))}px "LXGW WenKai", "Noto Sans SC", sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(title, rect.x + padX, cursorY, rect.w - padX * 2);
    cursorY += Math.round(rect.h * 0.12);
    drawHandLine(ctx, rect.x + padX, cursorY - 12, rect.x + rect.w - padX, cursorY - 12, {
      color: 'rgba(30, 41, 59, 0.25)',
      lineWidth: 2.5,
      wobble: 1.2,
      boilFrame,
      seed: 919,
    });
  }

  const rowH = Math.max(54, Math.floor((rect.y + rect.h - cursorY - 24) / Math.max(1, items.length)));
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const startAt = it.revealAt ?? 0.3 + i * 0.65;
    const p = easeOutCubic(clamp((t - startAt) / 0.45, 0, 1));
    if (p <= 0.01) continue;
    const ry = cursorY + i * rowH + rowH * 0.42;
    const badgeR = Math.min(20, rowH * 0.28);
    ctx.save();
    ctx.globalAlpha *= p;
    drawHandCircle(ctx, rect.x + padX + badgeR, ry, badgeR, {
      color: ink,
      fill: i === items.length - 1 ? highlight : accent,
      lineWidth: 2.8,
      wobble: 1,
      boilFrame,
      seed: 930 + i * 5,
    });
    ctx.fillStyle = '#ffffff';
    ctx.font = `800 ${Math.round(badgeR * 1.1)}px "Noto Sans SC", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(i + 1), rect.x + padX + badgeR, ry + 1);

    ctx.fillStyle = ink;
    ctx.font = `700 ${Math.round(Math.min(rect.w * 0.036, 26))}px "LXGW WenKai", "Noto Sans SC", sans-serif`;
    ctx.textAlign = 'left';
    ctx.fillText(it.label || '', rect.x + padX + badgeR * 2 + 18, ry - (it.bar ? 12 : 0), rect.w - padX * 2 - badgeR * 2 - 24);

    if (typeof it.bar === 'number') {
      const barX = rect.x + padX + badgeR * 2 + 18;
      const barW = (rect.w - padX * 2 - badgeR * 2 - 36) * clamp(it.bar, 0.05, 1) * p;
      drawHandRect(ctx, barX, ry + 10, Math.max(12, barW), 14, {
        color: ink,
        fill: it.color || accent,
        lineWidth: 2,
        radius: 5,
        wobble: 0.9,
        boilFrame,
        seed: 960 + i * 7,
      });
    }
    ctx.restore();
  }
  ctx.restore();
}

/** B9 实时逐笔手绘：停驻在当前笔划末端的倾斜手绘马克笔/钢笔笔尖。 */
export function drawPenNib(ctx, x, y, opts = {}) {
  if (x === null || x === undefined || y === null || y === undefined) return;
  const { scale = 1, color = '#1f2937', accent = '#d94436', angle = -0.68 } = opts;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(scale, scale);

  // 笔尖锥体
  ctx.fillStyle = '#f8fafc';
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(24, -10);
  ctx.lineTo(24, 10);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // 笔尖墨点
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(9, -4);
  ctx.lineTo(9, 4);
  ctx.closePath();
  ctx.fill();

  // 笔杆
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.roundRect(24, -11, 74, 22, 5);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/** 绑定 HyperFrames hf-seek 与 window.__hf.buildReady 的确定性 Canvas2D 宿主。 */
export function bindStickmanStage(canvas, drawFrame, { key = 'onsetStickman' } = {}) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const root = document.querySelector('[data-composition-id]');
  const width = Number(root?.dataset?.width) || canvas.width || 1920;
  const height = Number(root?.dataset?.height) || canvas.height || 1080;
  const duration = Number(root?.dataset?.duration) || 4;
  canvas.width = width;
  canvas.height = height;

  const renderAt = (seconds = 0) => {
    const t = Math.max(0, Number(seconds) || 0);
    ctx.save();
    ctx.clearRect(0, 0, width, height);
    drawFrame(ctx, t, { width, height, duration });
    ctx.restore();
  };

  const hf = (window.__hf = window.__hf || {});
  hf.buildReady = hf.buildReady || {};
  hf.buildReady[key] = (async () => {
    if (document.fonts && document.fonts.size) await document.fonts.ready;
    renderAt(0);
  })();

  window.addEventListener('hf-seek', (ev) => {
    const t = Number(ev?.detail?.time ?? ev?.detail?.seconds ?? 0);
    renderAt(t);
  });

  return { ctx, width, height, duration, seek: renderAt };
}
