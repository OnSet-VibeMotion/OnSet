/**
 * onset-noir-comic.js — OnSet 黑白悬疑漫剧（noir-comic-2d）纯离线 Canvas2D 确定性分镜引擎（纯 ESM）。
 *
 * 特性：
 * - 多格漫画分镜与破格特写布局（layoutPanels：three-strip / splash-inset / noir-grid / diagonal-breakout / dialogue-duel）；
 * - 高对比墨黑与冷白 + 单一叙事强调色（血红 #D92638 或琥珀黄 #EAB308）；
 * - 程序化半调网点（computeHalftoneDots / drawHalftoneRegion）、百叶窗斜光阴影（drawVenetianBlinds）；
 * - 确定性雨丝与胶片颗粒（computeRainStreaks / drawNoirRain / drawFilmGrain）；
 * - 硬边漫画对白框、旁白方框与拟声字冲击爆发（drawComicBubble / drawNarrationCaption / drawComicSfx）；
 * - 零外网、零 Math.random()、纯时间 t 闭式求值，原生接入 HyperFrames hf-seek。
 */

export const NOIR_PANEL_LAYOUTS = Object.freeze([
  'three-strip',
  'splash-inset',
  'noir-grid',
  'diagonal-breakout',
  'dialogue-duel',
]);

export const NOIR_ACCENTS = Object.freeze({
  crimson: '#d92638',
  amber: '#eab308',
  cyan: '#38bdf8',
});

export function createSeededRng(seed = 2026) {
  let state = (Number(seed) >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hash2d(x, y, seed = 2026) {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function easeOutCubic(x) {
  const c = Math.max(0, Math.min(1, x));
  return 1 - (1 - c) ** 3;
}

/**
 * 计算漫画多格分镜几何（支持横屏 16:9 与竖屏 9:16/3:4 自适应，避开底部字幕安全区）。
 * 每格包含多边形顶点 polygon（允许斜切/破格）、包围盒 bounds 与入场时间 revealAt。
 */
export function layoutPanels(width, height, preset = 'diagonal-breakout', { margin = 0.04, gutter = 0.018, bottomSafe = 0.14 } = {}) {
  const mx = Math.round(width * margin);
  const my = Math.round(height * margin);
  const g = Math.round(Math.min(width, height) * gutter);
  const safeBottom = Math.round(height * bottomSafe);
  const innerW = width - mx * 2;
  const innerH = height - my - Math.max(my, safeBottom);
  const portrait = height > width;

  const rectPanel = (id, x, y, w, h, revealAt, role = 'panel') => ({
    id,
    role,
    revealAt,
    bounds: { x, y, w, h },
    polygon: [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
    ],
  });

  if (preset === 'three-strip') {
    if (portrait) {
      const h1 = Math.round((innerH - g * 2) * 0.34);
      const h2 = Math.round((innerH - g * 2) * 0.36);
      const h3 = innerH - g * 2 - h1 - h2;
      return [
        rectPanel('p1', mx, my, innerW, h1, 0),
        rectPanel('p2', mx, my + h1 + g, innerW, h2, 0.35),
        rectPanel('p3', mx, my + h1 + h2 + g * 2, innerW, h3, 0.7),
      ];
    }
    const w1 = Math.round((innerW - g * 2) * 0.32);
    const w2 = Math.round((innerW - g * 2) * 0.38);
    const w3 = innerW - g * 2 - w1 - w2;
    return [
      rectPanel('p1', mx, my, w1, innerH, 0),
      rectPanel('p2', mx + w1 + g, my, w2, innerH, 0.35),
      rectPanel('p3', mx + w1 + w2 + g * 2, my, w3, innerH, 0.7),
    ];
  }

  if (preset === 'splash-inset') {
    const main = rectPanel('splash', mx, my, innerW, innerH, 0, 'splash');
    const iw = Math.round(innerW * (portrait ? 0.56 : 0.36));
    const ih = Math.round(innerH * (portrait ? 0.3 : 0.42));
    const inset = rectPanel('inset', mx + innerW - iw - g * 1.4, my + g * 1.4, iw, ih, 0.55, 'breakout');
    return [main, inset];
  }

  if (preset === 'noir-grid') {
    const hw = Math.round((innerW - g) * 0.5);
    const hh = Math.round((innerH - g) * 0.5);
    return [
      rectPanel('tl', mx, my, hw, hh, 0),
      rectPanel('tr', mx + hw + g, my, innerW - hw - g, hh, 0.25),
      rectPanel('bl', mx, my + hh + g, hw, innerH - hh - g, 0.5),
      rectPanel('br', mx + hw + g, my + hh + g, innerW - hw - g, innerH - hh - g, 0.75),
    ];
  }

  if (preset === 'dialogue-duel') {
    const slant = Math.round(Math.min(innerW, innerH) * 0.08);
    if (portrait) {
      const midY = my + Math.round(innerH * 0.5);
      return [
        {
          id: 'speaker-a',
          role: 'panel',
          revealAt: 0,
          bounds: { x: mx, y: my, w: innerW, h: midY - my + slant },
          polygon: [
            [mx, my],
            [mx + innerW, my],
            [mx + innerW, midY - slant - g * 0.5],
            [mx, midY + slant - g * 0.5],
          ],
        },
        {
          id: 'speaker-b',
          role: 'panel',
          revealAt: 0.4,
          bounds: { x: mx, y: midY - slant, w: innerW, h: my + innerH - (midY - slant) },
          polygon: [
            [mx, midY + slant + g * 0.5],
            [mx + innerW, midY - slant + g * 0.5],
            [mx + innerW, my + innerH],
            [mx, my + innerH],
          ],
        },
      ];
    }
    const midX = mx + Math.round(innerW * 0.5);
    return [
      {
        id: 'speaker-a',
        role: 'panel',
        revealAt: 0,
        bounds: { x: mx, y: my, w: midX - mx + slant, h: innerH },
        polygon: [
          [mx, my],
          [midX + slant - g * 0.5, my],
          [midX - slant - g * 0.5, my + innerH],
          [mx, my + innerH],
        ],
      },
      {
        id: 'speaker-b',
        role: 'panel',
        revealAt: 0.4,
        bounds: { x: midX - slant, y: my, w: mx + innerW - (midX - slant), h: innerH },
        polygon: [
          [midX + slant + g * 0.5, my],
          [mx + innerW, my],
          [mx + innerW, my + innerH],
          [midX - slant + g * 0.5, my + innerH],
        ],
      },
    ];
  }

  // 默认 diagonal-breakout：左侧斜切广角 + 右上监控/线索格 + 右下破格特写
  const splitX = mx + Math.round(innerW * (portrait ? 0.52 : 0.58));
  const slant = Math.round(innerW * 0.045);
  const topH = Math.round((innerH - g) * 0.46);
  const leftPoly = [
    [mx, my],
    [splitX + slant, my],
    [splitX - slant, my + innerH],
    [mx, my + innerH],
  ];
  const rightTopPoly = [
    [splitX + slant + g, my],
    [mx + innerW, my],
    [mx + innerW, my + topH],
    [splitX + slant * 0.1 + g, my + topH],
  ];
  const rightBotPoly = [
    [splitX + slant * 0.1 + g, my + topH + g],
    [mx + innerW, my + topH + g],
    [mx + innerW, my + innerH],
    [splitX - slant + g, my + innerH],
  ];
  return [
    { id: 'wide', role: 'panel', revealAt: 0, bounds: { x: mx, y: my, w: splitX + slant - mx, h: innerH }, polygon: leftPoly },
    {
      id: 'clue',
      role: 'panel',
      revealAt: 0.35,
      bounds: { x: splitX + g, y: my, w: mx + innerW - (splitX + g), h: topH },
      polygon: rightTopPoly,
    },
    {
      id: 'closeup',
      role: 'breakout',
      revealAt: 0.65,
      bounds: { x: splitX - slant + g, y: my + topH + g, w: mx + innerW - (splitX - slant + g), h: innerH - topH - g },
      polygon: rightBotPoly,
    },
  ];
}

/** 确定性计算半调网点分布（纯数学函数，便于无头测试与浏览器 Canvas2D 共用）。 */
export function computeHalftoneDots({ x, y, w, h, spacing = 12, angle = Math.PI / 6, direction = 'vertical', minR = 0.6, maxR = 4.6 }) {
  const dots = [];
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const cx = x + w * 0.5;
  const cy = y + h * 0.5;
  const diag = Math.hypot(w, h) * 0.55;
  for (let gy = -diag; gy <= diag; gy += spacing) {
    for (let gx = -diag; gx <= diag; gx += spacing) {
      const px = cx + gx * cos - gy * sin;
      const py = cy + gx * sin + gy * cos;
      if (px < x - spacing || px > x + w + spacing || py < y - spacing || py > y + h + spacing) continue;
      const u = Math.max(0, Math.min(1, (px - x) / Math.max(1, w)));
      const v = Math.max(0, Math.min(1, (py - y) / Math.max(1, h)));
      const k = direction === 'horizontal' ? u : direction === 'radial' ? Math.hypot(u - 0.5, v - 0.5) * 1.4 : v;
      const r = minR + Math.max(0, Math.min(1, k)) * (maxR - minR);
      if (r >= 0.45) dots.push({ x: Math.round(px * 10) / 10, y: Math.round(py * 10) / 10, r: Math.round(r * 100) / 100 });
    }
  }
  return dots;
}

/** 在指定区域绘制程序化半调网点阴影。 */
export function drawHalftoneRegion(ctx, opts) {
  const { color = 'rgba(11, 13, 17, 0.78)' } = opts;
  const dots = computeHalftoneDots(opts);
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const d of dots) {
    ctx.moveTo(d.x + d.r, d.y);
    ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
  }
  ctx.fill();
  ctx.restore();
  return dots.length;
}

/** 绘制黑色电影百叶窗斜光条纹。 */
export function drawVenetianBlinds(ctx, { x, y, w, h, slats = 7, angle = -0.26, ratio = 0.46, color = 'rgba(8, 10, 14, 0.72)', drift = 0 }) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.translate(x + w * 0.5, y + h * 0.5);
  ctx.rotate(angle);
  const span = Math.hypot(w, h) * 1.25;
  const step = span / Math.max(2, slats);
  ctx.fillStyle = color;
  for (let i = -2; i <= slats + 2; i++) {
    const sy = -span * 0.5 + i * step + ((drift % step) + step) % step;
    ctx.fillRect(-span * 0.6, sy, span * 1.2, step * ratio);
  }
  ctx.restore();
}

/** 确定性计算雨丝坐标（闭式 f(t)，乱序 seek 一致）。 */
export function computeRainStreaks({ x, y, w, h, count = 90, t = 0, seed = 88, slant = -0.22, speed = 780 }) {
  const rng = createSeededRng(seed);
  const streaks = [];
  for (let i = 0; i < count; i++) {
    const rx = rng() * w;
    const ry0 = rng() * h;
    const len = 18 + rng() * 36;
    const spd = speed * (0.72 + rng() * 0.56);
    const py = y + ((((ry0 + t * spd) % (h + len)) + (h + len)) % (h + len)) - len;
    const px = x + ((((rx + t * spd * slant) % (w + 60)) + (w + 60)) % (w + 60)) - 30;
    streaks.push({ x1: px, y1: py, x2: px + len * slant, y2: py + len, alpha: 0.18 + rng() * 0.34 });
  }
  return streaks;
}

export function drawNoirRain(ctx, opts) {
  const streaks = computeRainStreaks(opts);
  ctx.save();
  ctx.lineWidth = opts.lineWidth || 1.4;
  ctx.lineCap = 'round';
  for (const s of streaks) {
    ctx.strokeStyle = `rgba(235, 240, 246, ${s.alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(s.x1, s.y1);
    ctx.lineTo(s.x2, s.y2);
    ctx.stroke();
  }
  ctx.restore();
}

/** 确定性胶片噪点与细微竖向划痕。 */
export function drawFilmGrain(ctx, width, height, t = 0, { count = 260, seed = 512, alpha = 0.09 } = {}) {
  const frameBucket = Math.floor(t * 24);
  ctx.save();
  for (let i = 0; i < count; i++) {
    const gx = hash2d(i, frameBucket, seed) * width;
    const gy = hash2d(i + 713, frameBucket, seed + 17) * height;
    const bright = hash2d(i, frameBucket + 19, seed + 31) > 0.5;
    ctx.fillStyle = bright ? `rgba(248, 246, 240, ${alpha})` : `rgba(8, 10, 14, ${alpha * 1.4})`;
    ctx.fillRect(gx, gy, 2, 2);
  }
  // 极淡的垂直胶片划痕
  const scratchX = hash2d(frameBucket, 7, seed + 91) * width;
  ctx.strokeStyle = `rgba(242, 239, 233, ${alpha * 0.7})`;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(scratchX, 0);
  ctx.lineTo(scratchX + (hash2d(frameBucket, 13, seed) - 0.5) * 6, height);
  ctx.stroke();
  ctx.restore();
}

/** 裁剪并绘制单格漫画边框（含硬边偏移墨影与时间驱动揭示）。 */
export function withComicPanel(ctx, panel, t, drawContent, { borderWidth = 5, ink = '#0b0d11', paper = '#f2efe9' } = {}) {
  const p = easeOutCubic((t - panel.revealAt) / 0.28);
  if (p <= 0.01) return;
  const pts = panel.polygon;
  const trace = () => {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath();
  };

  ctx.save();
  const cx = panel.bounds.x + panel.bounds.w * 0.5;
  const cy = panel.bounds.y + panel.bounds.h * 0.5;
  const scale = 0.94 + p * 0.06;
  ctx.globalAlpha = p;
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);
  ctx.translate(-cx, -cy);

  // 破格面板加硬边重影突出层次
  if (panel.role === 'breakout') {
    ctx.save();
    ctx.translate(10, 10);
    trace();
    ctx.fillStyle = ink;
    ctx.fill();
    ctx.restore();
  }

  trace();
  ctx.fillStyle = paper;
  ctx.fill();

  ctx.save();
  trace();
  ctx.clip();
  drawContent(panel.bounds, p);
  ctx.restore();

  trace();
  ctx.lineWidth = borderWidth;
  ctx.strokeStyle = ink;
  ctx.lineJoin = 'miter';
  ctx.stroke();
  ctx.restore();
}

/** 绘制硬边漫画对白框（带尖角指向尾标）或叙事旁白条。 */
export function drawComicBubble(ctx, { x, y, w, h, text = '', tail = null, bg = '#f7f4ec', ink = '#0b0d11', fontSize = 24 }) {
  ctx.save();
  ctx.fillStyle = ink;
  ctx.fillRect(x + 5, y + 5, w, h);
  ctx.fillStyle = bg;
  ctx.strokeStyle = ink;
  ctx.lineWidth = 4;
  ctx.fillRect(x, y, w, h);
  ctx.strokeRect(x, y, w, h);

  if (tail) {
    ctx.beginPath();
    ctx.moveTo(tail.fromX, tail.fromY);
    ctx.lineTo(tail.toX, tail.toY);
    ctx.lineTo(tail.fromX + 20, tail.fromY);
    ctx.closePath();
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.stroke();
  }

  if (text) {
    ctx.fillStyle = ink;
    ctx.font = `900 ${fontSize}px "Noto Sans SC", "PingFang SC", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + w * 0.5, y + h * 0.5 + 1, w - 24);
  }
  ctx.restore();
}

/** 绘制漫画拟声字冲击爆发（放射锯齿星芒 + 确定性震动）。 */
export function drawComicSfx(ctx, { x, y, text = 'BANG!', t = 0, triggerAt = 0.8, accent = NOIR_ACCENTS.crimson, ink = '#0b0d11', size = 56 }) {
  const dt = t - triggerAt;
  if (dt < 0) return;
  const pop = easeOutCubic(Math.min(1, dt / 0.16));
  const shake = Math.exp(-dt * 7.5) * Math.sin(dt * 52) * 8;
  const spikes = 12;
  const rOuter = size * 1.45 * (0.7 + pop * 0.35);
  const rInner = rOuter * 0.58;

  ctx.save();
  ctx.translate(x + shake, y - shake * 0.4);
  ctx.rotate(-0.14);
  ctx.beginPath();
  for (let i = 0; i < spikes * 2; i++) {
    const r = i % 2 === 0 ? rOuter : rInner;
    const a = (i / (spikes * 2)) * Math.PI * 2;
    const px = Math.cos(a) * r;
    const py = Math.sin(a) * r * 0.72;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = accent;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = ink;
  ctx.stroke();

  ctx.font = `900 ${Math.round(size * (0.85 + pop * 0.15))}px "Noto Sans SC", "Impact", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 8;
  ctx.strokeStyle = ink;
  ctx.strokeText(text, 0, 2);
  ctx.fillStyle = '#f8f5ee';
  ctx.fillText(text, 0, 2);
  ctx.restore();
}

/** 绑定 HyperFrames hf-seek 与 window.__hf.buildReady 的确定性 Canvas2D 宿主。 */
export function bindNoirStage(canvas, drawFrame, { key = 'onsetNoirComic' } = {}) {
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
