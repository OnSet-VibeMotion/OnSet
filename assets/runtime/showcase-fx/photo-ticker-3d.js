/**
 * showcase-fx/photo-ticker-3d.js — Infinite 3D Perspective Photo/Card Ticker Wall.
 * Smooth multi-column tilted 3D scrolling card wall with depth fog, configurable column
 * directions/speeds, and seamless deterministic modulo loop (pure Canvas2D projection).
 */
import {
  clamp,
  createPRNG,
  drawRoundedRect,
  get2DContext,
  lerp,
  mountCanvas,
  normalizeTime,
  resolveSize,
  SYSTEM_MONO,
  SYSTEM_SANS,
} from './common.js';

const PALETTES = [
  ['#1e3a8a', '#38bdf8', 'MOTION FRAME'],
  ['#4c1d95', '#a78bfa', 'SHADER PASS'],
  ['#064e3b', '#34d399', 'CLEAN-ROOM FX'],
  ['#7c2d12', '#fb923c', 'TYNDALL BLOOM'],
  ['#831843', '#f472b6', 'DOLLY ZOOM'],
  ['#1e293b', '#facc15', 'BLINK PROBE'],
];

function buildProceduralCard(index, seed) {
  const rand = createPRNG(seed + index * 31);
  const [bg, accent, tag] = PALETTES[index % PALETTES.length];
  const cv = document.createElement('canvas');
  cv.width = 420;
  cv.height = 280;
  const ctx = get2DContext(cv);

  drawRoundedRect(ctx, 4, 4, 412, 272, 22);
  const grad = ctx.createLinearGradient(0, 0, 420, 280);
  grad.addColorStop(0, bg);
  grad.addColorStop(1, '#090d16');
  ctx.fillStyle = grad;
  ctx.fill();

  // Procedural geometric thumbnail artwork
  ctx.save();
  drawRoundedRect(ctx, 20, 20, 380, 164, 14);
  ctx.clip();
  ctx.fillStyle = 'rgba(2,6,23,0.45)';
  ctx.fillRect(20, 20, 380, 164);
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = `${accent}${i === 0 ? '44' : '26'}`;
    ctx.beginPath();
    ctx.arc(70 + rand() * 280, 50 + rand() * 110, 24 + rand() * 48, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.strokeStyle = `${accent}88`;
  ctx.lineWidth = 3;
  ctx.beginPath();
  for (let x = 20; x <= 400; x += 20) {
    const y = 112 + Math.sin(x * 0.03 + index) * 32 * (0.6 + rand() * 0.25);
    if (x === 20) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.restore();

  ctx.fillStyle = '#f8fafc';
  ctx.font = `700 24px ${SYSTEM_SANS}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(`${tag} #${String(index + 1).padStart(2, '0')}`, 24, 218);
  ctx.fillStyle = accent;
  ctx.font = `600 15px ${SYSTEM_MONO}`;
  ctx.fillText('100% OFFLINE • DETERMINISTIC', 24, 248);

  drawRoundedRect(ctx, 4, 4, 412, 272, 22);
  ctx.strokeStyle = `${accent}99`;
  ctx.lineWidth = 3;
  ctx.stroke();
  return cv;
}

/** Rotate 3D point (x, y, z) by Euler XYZ and project into 2D screen space. */
function projectPoint(x, y, z, rotX, rotY, rotZ, camDist, fovPx, cx, cy) {
  const cy1 = Math.cos(rotY);
  const sy1 = Math.sin(rotY);
  const x1 = x * cy1 + z * sy1;
  const z1 = -x * sy1 + z * cy1;

  const cx2 = Math.cos(rotX);
  const sx2 = Math.sin(rotX);
  const y2 = y * cx2 - z1 * sx2;
  const z2 = y * sx2 + z1 * cx2;

  const cz3 = Math.cos(rotZ);
  const sz3 = Math.sin(rotZ);
  const x3 = x1 * cz3 - y2 * sz3;
  const y3 = x1 * sz3 + y2 * cz3;

  const depth = camDist + z2;
  if (depth <= 80) return null;
  const scale = fovPx / depth;
  return { sx: cx + x3 * scale, sy: cy + y3 * scale, depth, scale };
}

/** Draw source card onto projected quad using 2-triangle affine texture mapping. */
function drawProjectedCard(ctx, img, p0, p1, p2, p3, alpha) {
  const w = img.width || 420;
  const h = img.height || 280;
  const drawTri = (u0, v0, u1, v1, u2, v2, x0, y0, x1, y1, x2, y2) => {
    const det = u0 * (v1 - v2) - v0 * (u1 - u2) + (u1 * v2 - u2 * v1);
    if (Math.abs(det) < 1e-6) return;
    const a = (x0 * (v1 - v2) - v0 * (x1 - x2) + (x1 * v2 - x2 * v1)) / det;
    const b = (y0 * (v1 - v2) - v0 * (y1 - y2) + (y1 * v2 - y2 * v1)) / det;
    const c = (u0 * (x1 - x2) - x0 * (u1 - u2) + (u1 * x2 - u2 * x1)) / det;
    const d = (u0 * (y1 - y2) - y0 * (u1 - u2) + (u1 * y2 - u2 * y1)) / det;
    const e = (u0 * (v1 * x2 - v2 * x1) - v0 * (u1 * x2 - u2 * x1) + x0 * (u1 * v2 - u2 * v1)) / det;
    const f = (u0 * (v1 * y2 - v2 * y1) - v0 * (u1 * y2 - u2 * y1) + y0 * (u1 * v2 - u2 * v1)) / det;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.closePath();
    ctx.clip();
    ctx.transform(a, b, c, d, e, f);
    ctx.drawImage(img, 0, 0, w, h);
    ctx.restore();
  };
  drawTri(0, 0, w, 0, w, h, p0.sx, p0.sy, p1.sx, p1.sy, p2.sx, p2.sy);
  drawTri(0, 0, w, h, 0, h, p0.sx, p0.sy, p2.sx, p2.sy, p3.sx, p3.sy);
}

export function createPhotoTicker3D(container, config = {}) {
  let { width, height, fps } = resolveSize(container, config);
  const { canvas, owned } = mountCanvas(container, width, height, config.canvas || null);
  const ctx = get2DContext(canvas);
  const seed = config.seed ?? 404;

  const customCards = Array.isArray(config.cards) && config.cards.length > 0 ? config.cards : null;
  const proceduralCards = customCards || Array.from({ length: 12 }, (_, i) => buildProceduralCard(i, seed));

  function render(tInput) {
    const t = normalizeTime(tInput, fps);
    const portrait = height > width;
    const columns = config.columns ?? (portrait ? 3 : 4);
    const rowsPerCol = config.rowsPerColumn ?? 6;
    const cardW = config.cardWidth ?? (portrait ? 300 : 380);
    const cardH = Math.round(cardW * (config.cardAspect ?? 0.667));
    const colGap = Math.round(cardW * 0.14);
    const rowGap = Math.round(cardH * 0.16);
    const pitchX = cardW + colGap;
    const pitchY = cardH + rowGap;
    const loopSpan = rowsPerCol * pitchY;

    const rotX = config.tiltX ?? 0.24;
    const rotY = config.tiltY ?? -0.28 + Math.sin(t * 0.35) * 0.05;
    const rotZ = config.tiltZ ?? -0.09;
    const camDist = config.cameraDistance ?? Math.max(width, height) * 0.95;
    const fovPx = Math.max(width, height) * 0.92;
    const cx = width * 0.5;
    const cy = height * 0.5;

    const bg = ctx.createLinearGradient(0, 0, width, height);
    bg.addColorStop(0, config.backdropStart || '#050814');
    bg.addColorStop(1, config.backdropEnd || '#111827');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const drawList = [];
    for (let col = 0; col < columns; col++) {
      const dir = config.directions?.[col] ?? (col % 2 === 0 ? -1 : 1);
      const speed = config.speeds?.[col] ?? 135 + (col % 3) * 24;
      const worldX = (col - (columns - 1) * 0.5) * pitchX;
      const shift = (((t * speed * dir) % loopSpan) + loopSpan) % loopSpan;

      for (let row = 0; row < rowsPerCol; row++) {
        let worldY = row * pitchY + shift;
        if (worldY > loopSpan * 0.5) worldY -= loopSpan;
        const hw = cardW * 0.5;
        const hh = cardH * 0.5;
        const p0 = projectPoint(worldX - hw, worldY - hh, 0, rotX, rotY, rotZ, camDist, fovPx, cx, cy);
        const p1 = projectPoint(worldX + hw, worldY - hh, 0, rotX, rotY, rotZ, camDist, fovPx, cx, cy);
        const p2 = projectPoint(worldX + hw, worldY + hh, 0, rotX, rotY, rotZ, camDist, fovPx, cx, cy);
        const p3 = projectPoint(worldX - hw, worldY + hh, 0, rotX, rotY, rotZ, camDist, fovPx, cx, cy);
        if (!p0 || !p1 || !p2 || !p3) continue;
        const avgDepth = (p0.depth + p1.depth + p2.depth + p3.depth) * 0.25;
        const fog = clamp(1 - (avgDepth - camDist * 0.72) / (camDist * 1.15), 0.16, 1);
        const cardIdx = (col * rowsPerCol + row) % proceduralCards.length;
        drawList.push({ img: proceduralCards[cardIdx], p0, p1, p2, p3, avgDepth, alpha: fog });
      }
    }

    // Painter's order back-to-front
    drawList.sort((a, b) => b.avgDepth - a.avgDepth);
    for (const item of drawList) {
      drawProjectedCard(ctx, item.img, item.p0, item.p1, item.p2, item.p3, item.alpha);
    }

    // Soft top & bottom depth fog vignette
    const fogColor = config.fogColor || '#050814';
    const fadeH = Math.round(height * 0.22);
    const topFog = ctx.createLinearGradient(0, 0, 0, fadeH);
    topFog.addColorStop(0, fogColor);
    topFog.addColorStop(1, 'rgba(5,8,20,0)');
    ctx.fillStyle = topFog;
    ctx.fillRect(0, 0, width, fadeH);

    const botFog = ctx.createLinearGradient(0, height - fadeH, 0, height);
    botFog.addColorStop(0, 'rgba(5,8,20,0)');
    botFog.addColorStop(1, fogColor);
    ctx.fillStyle = botFog;
    ctx.fillRect(0, height - fadeH, width, fadeH);

    return { time: t, renderedCards: drawList.length, columns };
  }

  function resize(w, h) {
    width = Math.max(64, Math.round(w));
    height = Math.max(64, Math.round(h));
    canvas.width = width;
    canvas.height = height;
  }

  function dispose() {
    if (owned && canvas.parentNode) canvas.parentNode.removeChild(canvas);
  }

  return { canvas, render, resize, dispose };
}
