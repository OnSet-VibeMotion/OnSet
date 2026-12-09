/**
 * stickman-handdrawn.js — 100% 离线确定性手绘线条抖动（Line Boil）、原语与逐笔进度调度引擎（纯 ESM）。
 *
 * - 零非确定性随机、零系统时钟、零外网依赖；
 * - 所有抖动由 (seed, boilFrame) 闭式求值，任意时刻 t 乱序 seek 逐像素一致；
 * - 所有手绘原语均支持 progress ∈ [0, 1] 逐笔绘制，并返回当前笔尖坐标 tip 供实时手绘（live-sketch）使用。
 */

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

export function signedNoise(index, frame, seed = 101) {
  return hash2d(index, frame, seed) * 2 - 1;
}

export function clamp(v, lo = 0, hi = 1) {
  return Math.max(lo, Math.min(hi, v));
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function smoothstep(edge0, edge1, x) {
  const u = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return u * u * (3 - 2 * u);
}

export function easeOutCubic(x) {
  const c = clamp(x, 0, 1);
  return 1 - (1 - c) ** 3;
}

export function easeInOutCubic(x) {
  const c = clamp(x, 0, 1);
  return c < 0.5 ? 4 * c * c * c : 1 - (-2 * c + 2) ** 3 / 2;
}

export function easeOutBack(x) {
  const c = clamp(x, 0, 1);
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * (c - 1) ** 3 + c1 * (c - 1) ** 2;
}

/**
 * 离散节拍量化（Hand-drawn Line Boil）：默认 8fps（也可指定 10fps），
 * 使手绘火柴人线条带有自然微颤呼吸感，同时保证同一时刻 t 100% 像素复现。
 */
export function quantizeBoil(t, fps = 8) {
  const safeFps = Math.max(1, Number(fps) || 8);
  const safeT = Math.max(0, Number(t) || 0);
  const frameIndex = Math.floor(safeT * safeFps + 1e-9);
  return { frameIndex, snappedT: frameIndex / safeFps, fps: safeFps };
}

/** 确定性生成手绘抖动线段采样点（纯数学函数，无 DOM 依赖）。 */
export function sampleWobblySegment(x1, y1, x2, y2, opts = {}) {
  const { wobble = 1.8, seed = 101, boilFrame = 0, segments = 0 } = opts;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 0.5) return [{ x: x1, y: y1 }, { x: x2, y: y2 }];
  const n = segments > 0 ? segments : Math.max(3, Math.min(18, Math.ceil(len / 28)));
  const nx = -dy / len;
  const ny = dx / len;
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const envelope = Math.sin(u * Math.PI);
    const jitter = signedNoise(i * 13 + 7, boilFrame, seed) * wobble * (0.35 + 0.65 * envelope);
    const along = signedNoise(i * 19 + 3, boilFrame, seed + 41) * wobble * 0.25 * envelope;
    pts.push({
      x: x1 + dx * u + nx * jitter + (dx / len) * along,
      y: y1 + dy * u + ny * jitter + (dy / len) * along,
    });
  }
  return pts;
}

/** 按 progress ∈ [0, 1] 截断折线并返回笔尖坐标与已绘长度。 */
export function slicePolylineByProgress(points, progress = 1) {
  if (!points || points.length === 0) return { points: [], tip: null, totalLength: 0, drawnLength: 0 };
  const p = clamp(progress, 0, 1);
  let totalLength = 0;
  const segLengths = [];
  for (let i = 1; i < points.length; i++) {
    const seg = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    segLengths.push(seg);
    totalLength += seg;
  }
  if (p <= 0 || totalLength <= 1e-6) {
    return { points: p > 0 ? [points[0]] : [], tip: p > 0 ? points[0] : null, totalLength, drawnLength: 0 };
  }
  if (p >= 1) {
    return { points: [...points], tip: points[points.length - 1], totalLength, drawnLength: totalLength };
  }
  const target = totalLength * p;
  const out = [points[0]];
  let acc = 0;
  let tip = points[0];
  for (let i = 0; i < segLengths.length; i++) {
    const seg = segLengths[i];
    if (acc + seg >= target) {
      const ratio = seg > 1e-6 ? (target - acc) / seg : 0;
      tip = {
        x: lerp(points[i].x, points[i + 1].x, ratio),
        y: lerp(points[i].y, points[i + 1].y, ratio),
      };
      out.push(tip);
      break;
    }
    acc += seg;
    out.push(points[i + 1]);
    tip = points[i + 1];
  }
  return { points: out, tip, totalLength, drawnLength: target };
}

function strokeSmoothPoints(ctx, pts) {
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  if (pts.length === 2) {
    ctx.lineTo(pts[1].x, pts[1].y);
  } else {
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i].x + pts[i + 1].x) * 0.5;
      const my = (pts[i].y + pts[i + 1].y) * 0.5;
      ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last.x, last.y);
  }
  ctx.stroke();
}

/** 绘制手绘抖动直线（支持 progress ∈ [0, 1] 逐笔绘制与双笔墨线）。 */
export function drawHandLine(ctx, x1, y1, x2, y2, opts = {}) {
  const {
    color = '#1b1d22',
    lineWidth = 4,
    wobble = 1.8,
    seed = 101,
    boilFrame = 0,
    progress = 1,
    doubleStroke = false,
    alpha = 1,
    dash = null,
  } = opts;
  const p = clamp(progress, 0, 1);
  if (p <= 0) return { tip: null, drawnLength: 0 };

  const rawPts = sampleWobblySegment(x1, y1, x2, y2, { wobble, seed, boilFrame });
  const sliced = slicePolylineByProgress(rawPts, p);
  if (sliced.points.length < 2) return { tip: sliced.tip, drawnLength: sliced.drawnLength };

  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (dash) ctx.setLineDash(dash);
  strokeSmoothPoints(ctx, sliced.points);
  if (doubleStroke) {
    const rawPts2 = sampleWobblySegment(x1, y1, x2, y2, { wobble: wobble * 1.15, seed: seed + 79, boilFrame });
    const sliced2 = slicePolylineByProgress(rawPts2, p);
    ctx.globalAlpha *= 0.42;
    ctx.lineWidth = Math.max(1, lineWidth * 0.72);
    strokeSmoothPoints(ctx, sliced2.points);
  }
  ctx.restore();
  return { tip: sliced.tip, drawnLength: sliced.drawnLength };
}

/** 绘制手绘折线或多边形（支持填充、闭合与 progress）。 */
export function drawHandPolyline(ctx, points, opts = {}) {
  const {
    color = '#1b1d22',
    fill = null,
    lineWidth = 4,
    wobble = 1.6,
    seed = 202,
    boilFrame = 0,
    closed = false,
    progress = 1,
    alpha = 1,
  } = opts;
  const p = clamp(progress, 0, 1);
  if (!points || points.length < 2 || p <= 0) return { tip: null };

  const expanded = [];
  const count = closed ? points.length : points.length - 1;
  for (let i = 0; i < count; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const segPts = sampleWobblySegment(a.x, a.y, b.x, b.y, { wobble, seed: seed + i * 37, boilFrame });
    if (i > 0) segPts.shift();
    expanded.push(...segPts);
  }

  ctx.save();
  ctx.globalAlpha *= alpha;
  if (fill && closed && p > 0.15) {
    const fillAlpha = smoothstep(0.15, 0.95, p);
    ctx.save();
    ctx.globalAlpha *= fillAlpha;
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(expanded[0].x, expanded[0].y);
    for (let i = 1; i < expanded.length; i++) ctx.lineTo(expanded[i].x, expanded[i].y);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  const sliced = slicePolylineByProgress(expanded, p);
  if (sliced.points.length >= 2) {
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    strokeSmoothPoints(ctx, sliced.points);
  }
  ctx.restore();
  return { tip: sliced.tip };
}

/** 采样手绘椭圆/圆控制点（略带有机不对称感与轻微起笔重合）。 */
export function sampleWobblyEllipse(cx, cy, rx, ry, opts = {}) {
  const { wobble = 1.8, seed = 303, boilFrame = 0, steps = 28, startAngle = -Math.PI * 0.65, overlap = 0.08 } = opts;
  const pts = [];
  const totalAngle = Math.PI * 2 * (1 + overlap);
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const angle = startAngle + u * totalAngle;
    const radialJitter = signedNoise(i * 11 + 5, boilFrame, seed) * wobble;
    const organic = Math.sin(angle * 2 + seed) * wobble * 0.35;
    pts.push({
      x: cx + Math.cos(angle) * (rx + radialJitter + organic),
      y: cy + Math.sin(angle) * (ry + radialJitter - organic),
    });
  }
  return pts;
}

/** 绘制手绘椭圆/圆（支持填充与 progress ∈ [0, 1] 逐笔绘制）。 */
export function drawHandEllipse(ctx, cx, cy, rx, ry, opts = {}) {
  const {
    color = '#1b1d22',
    fill = null,
    lineWidth = 4,
    wobble = 1.8,
    seed = 303,
    boilFrame = 0,
    progress = 1,
    alpha = 1,
    steps = 28,
    overlap = 0.06,
  } = opts;
  const p = clamp(progress, 0, 1);
  if (p <= 0) return { tip: null };

  const rawPts = sampleWobblyEllipse(cx, cy, rx, ry, { wobble, seed, boilFrame, steps, overlap });
  ctx.save();
  ctx.globalAlpha *= alpha;
  if (fill && p > 0.15) {
    ctx.save();
    ctx.globalAlpha *= smoothstep(0.15, 0.9, p);
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(rawPts[0].x, rawPts[0].y);
    for (let i = 1; i < rawPts.length; i++) ctx.lineTo(rawPts[i].x, rawPts[i].y);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  const sliced = slicePolylineByProgress(rawPts, p);
  if (sliced.points.length >= 2) {
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    strokeSmoothPoints(ctx, sliced.points);
  }
  ctx.restore();
  return { tip: sliced.tip };
}

export function drawHandCircle(ctx, cx, cy, r, opts = {}) {
  return drawHandEllipse(ctx, cx, cy, r, r, opts);
}

/** 绘制手绘框（可选圆角、出头草图笔触、填充与逐笔进度）。 */
export function drawHandRect(ctx, x, y, w, h, opts = {}) {
  const { radius = 10, overshoot = 0, fill = null, progress = 1, ...rest } = opts;
  const p = clamp(progress, 0, 1);
  if (p <= 0) return { tip: null };
  const r = Math.min(radius, w * 0.25, h * 0.25);
  const corners =
    r > 2
      ? [
          { x: x + r, y },
          { x: x + w - r, y },
          { x: x + w, y: y + r },
          { x: x + w, y: y + h - r },
          { x: x + w - r, y: y + h },
          { x: x + r, y: y + h },
          { x, y: y + h - r },
          { x, y: y + r },
        ]
      : [
          { x: x - overshoot, y },
          { x: x + w + overshoot, y },
          { x: x + w, y: y + h + overshoot },
          { x: x - overshoot, y: y + h },
        ];
  return drawHandPolyline(ctx, corners, { ...rest, fill, closed: true, progress: p });
}

/** 绘制手绘箭头（支持直线或微弧线 + 手绘箭头两翼 + progress）。 */
export function drawHandArrow(ctx, x1, y1, x2, y2, opts = {}) {
  const {
    color = '#d94436',
    lineWidth = 4,
    headSize = 16,
    curve = 0,
    wobble = 1.6,
    seed = 404,
    boilFrame = 0,
    progress = 1,
    alpha = 1,
  } = opts;
  const p = clamp(progress, 0, 1);
  if (p <= 0) return { tip: null };

  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.max(1, Math.hypot(dx, dy));
  const nx = -dy / len;
  const ny = dx / len;
  const mx = (x1 + x2) * 0.5 + nx * curve;
  const my = (y1 + y2) * 0.5 + ny * curve;

  const steps = Math.max(6, Math.min(20, Math.ceil(len / 24)));
  const shaft = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const inv = 1 - u;
    const px = inv * inv * x1 + 2 * inv * u * mx + u * u * x2;
    const py = inv * inv * y1 + 2 * inv * u * my + u * u * y2;
    const env = Math.sin(u * Math.PI);
    const j = signedNoise(i * 17 + 1, boilFrame, seed) * wobble * env;
    shaft.push({ x: px + nx * j, y: py + ny * j });
  }

  const shaftP = clamp(p / 0.78, 0, 1);
  const headP = clamp((p - 0.72) / 0.28, 0, 1);
  const sliced = slicePolylineByProgress(shaft, shaftP);
  let tip = sliced.tip;

  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (sliced.points.length >= 2) strokeSmoothPoints(ctx, sliced.points);

  if (headP > 0 && shaft.length >= 2) {
    const end = shaft[shaft.length - 1];
    const prev = shaft[shaft.length - 2];
    const ang = Math.atan2(end.y - prev.y, end.x - prev.x);
    const spread = 0.52;
    const left = { x: end.x - Math.cos(ang - spread) * headSize, y: end.y - Math.sin(ang - spread) * headSize };
    const right = { x: end.x - Math.cos(ang + spread) * headSize, y: end.y - Math.sin(ang + spread) * headSize };
    const wingA = drawHandLine(ctx, end.x, end.y, left.x, left.y, {
      color,
      lineWidth,
      wobble: wobble * 0.7,
      seed: seed + 17,
      boilFrame,
      progress: clamp(headP * 2, 0, 1),
    });
    const wingB = drawHandLine(ctx, end.x, end.y, right.x, right.y, {
      color,
      lineWidth,
      wobble: wobble * 0.7,
      seed: seed + 33,
      boilFrame,
      progress: clamp((headP - 0.45) * 2, 0, 1),
    });
    tip = wingB.tip || wingA.tip || tip;
  }
  ctx.restore();
  return { tip };
}

/** 绘制手绘斜线涂鸦填充（马克笔/彩铅斜影质感，支持 progress）。 */
export function drawScribbleFill(ctx, x, y, w, h, opts = {}) {
  const {
    color = 'rgba(245, 180, 65, 0.35)',
    spacing = 12,
    lineWidth = 5,
    wobble = 1.6,
    seed = 505,
    boilFrame = 0,
    progress = 1,
  } = opts;
  const p = clamp(progress, 0, 1);
  if (p <= 0 || w <= 1 || h <= 1) return { tip: null };

  const lines = [];
  const step = Math.max(5, spacing);
  for (let d = -h; d <= w + h; d += step) {
    const x1 = clamp(x + d, x, x + w);
    const y1 = y + Math.max(0, x1 - (x + d)) + Math.max(0, -(d));
    const x2 = clamp(x + d + h, x, x + w);
    const y2 = y + Math.min(h, x2 - (x + d));
    if (Math.hypot(x2 - x1, y2 - y1) > 4) lines.push({ x1, y1, x2, y2 });
  }
  if (lines.length === 0) return { tip: null };

  const scaled = p * lines.length;
  let tip = null;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  for (let i = 0; i < lines.length; i++) {
    const lp = clamp(scaled - i, 0, 1);
    if (lp <= 0) break;
    const ln = lines[i];
    const even = i % 2 === 0;
    const res = drawHandLine(ctx, even ? ln.x1 : ln.x2, even ? ln.y1 : ln.y2, even ? ln.x2 : ln.x1, even ? ln.y2 : ln.y1, {
      color,
      lineWidth,
      wobble,
      seed: seed + i * 29,
      boilFrame,
      progress: lp,
    });
    if (res.tip) tip = res.tip;
  }
  ctx.restore();
  return { tip };
}

/**
 * 逐笔进度时间表（strokeSchedule）：
 * 将一组带权重或显式起止时间的笔划编排到 [startT, endT]，
 * 按时间 t 确定性求值每个条目的 progress ∈ [0, 1]、active 状态与总进度。
 */
export function createStrokeSchedule(items, { startT = 0, endT = 4, overlap = 0 } = {}) {
  const span = Math.max(0.05, endT - startT);
  const explicit = items.every((it) => typeof it.start === 'number' && typeof it.duration === 'number');
  if (explicit) {
    return items.map((it) => ({
      id: it.id,
      start: it.start,
      duration: Math.max(1e-4, it.duration),
      end: it.start + Math.max(1e-4, it.duration),
    }));
  }
  const totalWeight = items.reduce((acc, it) => acc + Math.max(0.05, Number(it.weight) || 1), 0);
  let cursor = startT;
  return items.map((it, idx) => {
    const w = Math.max(0.05, Number(it.weight) || 1);
    const dur = (w / totalWeight) * span;
    const itemStart = Math.max(startT, cursor - (idx > 0 ? dur * clamp(overlap, 0, 0.45) : 0));
    const itemEnd = Math.min(endT, itemStart + dur);
    cursor += dur;
    return { id: it.id, start: itemStart, duration: Math.max(1e-4, itemEnd - itemStart), end: itemEnd };
  });
}

export function evaluateStrokeSchedule(schedule, t) {
  const safeT = Math.max(0, Number(t) || 0);
  const byId = {};
  const entries = [];
  let activeId = null;
  let sumProgress = 0;

  for (const item of schedule) {
    const raw = (safeT - item.start) / item.duration;
    const progress = clamp(raw, 0, 1);
    const active = progress > 0 && progress < 1;
    const done = progress >= 1;
    if (active) activeId = item.id;
    sumProgress += progress;
    const state = { id: item.id, progress, active, done };
    byId[item.id] = state;
    entries.push(state);
  }

  return {
    t: safeT,
    entries,
    byId,
    activeId,
    totalProgress: schedule.length > 0 ? sumProgress / schedule.length : 1,
    progressOf: (id) => byId[id]?.progress ?? 0,
  };
}
