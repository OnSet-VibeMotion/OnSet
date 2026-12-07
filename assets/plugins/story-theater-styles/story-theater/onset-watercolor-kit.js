/**
 * onset-watercolor-kit.js — OnSet 水彩手绘绘本（watercolor-storybook-2d）纯离线 Canvas2D 引擎（纯 ESM）。
 *
 * 湿画法边缘颜料积聚（wet-edge pigment pooling）与冷压水彩纸纹叠加思路参考 MIT 开源项目
 * mattatz/THREE.Watercolor（见 THIRD_PARTY_NOTICES.md）；全部纸纹、多层渲染、2.5D 视差山峦树影
 * 与萤火虫/光斑均由确定性 seeded PRNG 与纯时间参数 t 闭式求值，零外链、零 Math.random()。
 */

export function createSeededRng(seed = 1984) {
  let state = (Number(seed) >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hash2d(x, y, seed = 1984) {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function clampByte(v) {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function hexToRgb(hex) {
  const clean = String(hex || '#f7f1e3').replace('#', '');
  const full = clean.length === 3 ? clean.replace(/(.)/g, '$1$1') : clean.padEnd(6, '0').slice(0, 6);
  const n = Number.parseInt(full, 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbaStr(hex, alpha, shade = 1) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${clampByte(r * shade)}, ${clampByte(g * shade)}, ${clampByte(b * shade)}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

/**
 * 确定性生成冷压水彩纸纹像素块（RGBA Uint8Array，默认 128×128，无缝平铺）。
 * 混合低频纸面凹凸、纤维条纹与微暖米白基调，既可在浏览器中叠加，也可在 Node 单测逐字节验证。
 */
export function generateColdPressPaperPixels(size = 128, seed = 1984, baseHex = '#f6efe2') {
  const [br, bg, bb] = hexToRgb(baseHex);
  const buf = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const gx = x >> 2;
      const gy = y >> 2;
      const fx = (x & 3) / 4;
      const fy = (y & 3) / 4;
      const n00 = hash2d(gx % (size >> 2), gy % (size >> 2), seed);
      const n10 = hash2d((gx + 1) % (size >> 2), gy % (size >> 2), seed);
      const n01 = hash2d(gx % (size >> 2), (gy + 1) % (size >> 2), seed);
      const n11 = hash2d((gx + 1) % (size >> 2), (gy + 1) % (size >> 2), seed);
      const coarse = (n00 * (1 - fx) + n10 * fx) * (1 - fy) + (n01 * (1 - fx) + n11 * fx) * fy;
      const fine = hash2d(x, y, seed + 37);
      const fiber = Math.sin((x * 0.45 + y * 0.12) + coarse * 3.1) * 0.5 + 0.5;
      const delta = (coarse - 0.5) * 18 + (fine - 0.5) * 10 + (fiber - 0.5) * 6;
      const idx = (y * size + x) * 4;
      buf[idx] = clampByte(br + delta);
      buf[idx + 1] = clampByte(bg + delta * 0.95);
      buf[idx + 2] = clampByte(bb + delta * 0.85);
      buf[idx + 3] = 255;
    }
  }
  return buf;
}

/** 创建可平铺的离线冷压水彩纸 Canvas 图案。 */
export function createPaperPattern(ctx, { size = 128, seed = 1984, baseHex = '#f6efe2' } = {}) {
  const pixels = generateColdPressPaperPixels(size, seed, baseHex);
  const tile = document.createElement('canvas');
  tile.width = size;
  tile.height = size;
  const tctx = tile.getContext('2d', { willReadFrequently: true });
  const img = tctx.createImageData(size, size);
  img.data.set(pixels);
  tctx.putImageData(img, 0, 0);
  return { canvas: tile, pattern: ctx.createPattern(tile, 'repeat'), pixels };
}

/** 计算 2.5D 绘本视差层在时刻 t 的确定性位移与缓推缩放（纯函数）。 */
export function evaluateParallaxCamera(t = 0, duration = 6, { panX = 95, panY = -14, zoomRange = 0.085 } = {}) {
  const u = Math.max(0, Math.min(1, t / Math.max(0.1, duration)));
  const smooth = u * u * (3 - 2 * u);
  const breath = Math.sin(t * 0.9) * 0.004;
  return {
    progress: smooth,
    zoom: 1 + smooth * zoomRange + breath,
    offsetX: (smooth - 0.5) * panX,
    offsetY: (smooth - 0.5) * panY,
    layerTransform(depth = 0.5) {
      const d = Math.max(0, Math.min(1.6, depth));
      return {
        tx: (smooth - 0.5) * panX * d,
        ty: (smooth - 0.5) * panY * d,
        scale: 1 + (smooth * zoomRange + breath) * (0.45 + d * 0.55),
      };
    },
  };
}

/** 确定性生成不规则水彩有机边缘顶点（用于湿画法晕染与水痕轮廓）。 */
export function buildWatercolorPolygon(cx, cy, rx, ry, { sides = 24, wobble = 0.14, seed = 101 } = {}) {
  const pts = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    const n1 = hash2d(i, 1, seed) - 0.5;
    const n2 = Math.sin(a * 3 + seed * 0.37) * 0.5;
    const rScale = 1 + (n1 * 1.1 + n2 * 0.5) * wobble;
    pts.push([cx + Math.cos(a) * rx * rScale, cy + Math.sin(a) * ry * rScale]);
  }
  return pts;
}

function traceSmoothClosed(ctx, pts) {
  if (pts.length < 3) return;
  const last = pts[pts.length - 1];
  const first = pts[0];
  ctx.beginPath();
  ctx.moveTo((last[0] + first[0]) * 0.5, (last[1] + first[1]) * 0.5);
  for (let i = 0; i < pts.length; i++) {
    const cur = pts[i];
    const next = pts[(i + 1) % pts.length];
    ctx.quadraticCurveTo(cur[0], cur[1], (cur[0] + next[0]) * 0.5, (cur[1] + next[1]) * 0.5);
  }
  ctx.closePath();
}

/**
 * 绘制湿画法水彩晕染块（多层半透明叠加 + 边缘颜料深色积聚边线，模拟水彩干涸水痕）。
 */
export function drawWatercolorBlob(
  ctx,
  { cx, cy, rx, ry, color = '#6ba3be', layers = 4, alpha = 0.24, edgePooling = 0.36, seed = 101, bleed = 1.0 } = {},
) {
  ctx.save();
  for (let i = 0; i < layers; i++) {
    const grow = (0.86 + i * 0.08) * bleed;
    const pts = buildWatercolorPolygon(cx + (i - 1.5) * 4, cy + (i % 2 === 0 ? -3 : 3), rx * grow, ry * grow, {
      sides: 22,
      wobble: 0.16,
      seed: seed + i * 19,
    });
    traceSmoothClosed(ctx, pts);
    ctx.fillStyle = rgbaStr(color, alpha * (1 - i * 0.12), 1 + (i - 1) * 0.04);
    ctx.fill();
    if (i === layers - 1 && edgePooling > 0) {
      ctx.lineWidth = 2.6;
      ctx.strokeStyle = rgbaStr(color, edgePooling, 0.72);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/** 绘制水彩渐变天空底色与柔和云团晕染。 */
export function drawWatercolorSky(ctx, width, height, { top = '#8bbad8', mid = '#d6e3df', bottom = '#f8e3c5', seed = 31 } = {}) {
  const grad = ctx.createLinearGradient(0, 0, 0, height);
  grad.addColorStop(0, top);
  grad.addColorStop(0.55, mid);
  grad.addColorStop(1, bottom);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // 叠加柔软水彩晕染云团与淡暖霞光
  drawWatercolorBlob(ctx, { cx: width * 0.24, cy: height * 0.22, rx: width * 0.2, ry: height * 0.11, color: '#fff8ec', alpha: 0.3, edgePooling: 0.12, seed: seed + 1 });
  drawWatercolorBlob(ctx, { cx: width * 0.72, cy: height * 0.18, rx: width * 0.24, ry: height * 0.12, color: '#fff5e4', alpha: 0.28, edgePooling: 0.1, seed: seed + 2 });
  drawWatercolorBlob(ctx, { cx: width * 0.55, cy: height * 0.36, rx: width * 0.32, ry: height * 0.16, color: '#f3b78b', alpha: 0.16, edgePooling: 0.08, seed: seed + 3 });
}

/** 绘制多层水彩起伏山丘（带湿边深色脊线）。 */
export function drawWatercolorHill(ctx, width, height, { baseY, amp = 70, freq = 0.0028, phase = 0, color = '#789e8c', alpha = 0.78, seed = 77 } = {}) {
  const steps = 42;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(-40, height + 40);
  for (let i = 0; i <= steps; i++) {
    const px = -40 + ((width + 80) * i) / steps;
    const wave =
      Math.sin(px * freq + phase) * amp +
      Math.cos(px * freq * 2.1 - phase * 0.7) * (amp * 0.35) +
      (hash2d(i, 3, seed) - 0.5) * 14;
    ctx.lineTo(px, baseY + wave);
  }
  ctx.lineTo(width + 40, height + 40);
  ctx.closePath();

  const grad = ctx.createLinearGradient(0, baseY - amp, 0, height);
  grad.addColorStop(0, rgbaStr(color, alpha, 1.05));
  grad.addColorStop(1, rgbaStr(color, Math.min(1, alpha + 0.16), 0.78));
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.lineWidth = 3.2;
  ctx.strokeStyle = rgbaStr(color, alpha * 0.55, 0.65);
  ctx.stroke();
  ctx.restore();
}

/** 绘制水彩手绘童话树木（细笔墨枝干 + 多层水彩晕染树冠）。 */
export function drawWatercolorTree(ctx, { x, y, scale = 1, canopyColor = '#5d8e6c', accentColor = '#93b87a', seed = 201 } = {}) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);

  // 手绘微曲树干与枝桠
  ctx.strokeStyle = '#5a4236';
  ctx.lineWidth = 10;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.quadraticCurveTo(-5, -55, 2, -115);
  ctx.stroke();

  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(0, -68);
  ctx.quadraticCurveTo(-24, -92, -38, -114);
  ctx.moveTo(1, -78);
  ctx.quadraticCurveTo(22, -98, 34, -118);
  ctx.stroke();

  drawWatercolorBlob(ctx, { cx: -28, cy: -130, rx: 52, ry: 44, color: canopyColor, alpha: 0.36, edgePooling: 0.42, seed: seed + 1 });
  drawWatercolorBlob(ctx, { cx: 28, cy: -136, rx: 48, ry: 40, color: accentColor, alpha: 0.34, edgePooling: 0.38, seed: seed + 2 });
  drawWatercolorBlob(ctx, { cx: 0, cy: -162, rx: 58, ry: 48, color: canopyColor, alpha: 0.34, edgePooling: 0.4, seed: seed + 3 });
  ctx.restore();
}

/** 确定性计算漂浮萤火虫/暖色光斑（闭式 f(t)）。 */
export function computeFireflies({ width, height, count = 36, t = 0, seed = 409 } = {}) {
  const rng = createSeededRng(seed);
  const motes = [];
  for (let i = 0; i < count; i++) {
    const x0 = rng() * width;
    const y0 = height * (0.18 + rng() * 0.68);
    const freq = 0.7 + rng() * 1.4;
    const phase = rng() * Math.PI * 2;
    const radius = 3.5 + rng() * 7.5;
    const x = x0 + Math.sin(t * freq + phase) * 34;
    const y = y0 + Math.cos(t * freq * 0.85 + phase) * 22 - t * (6 + rng() * 8);
    const wrappedY = ((((y % height) + height) % height));
    const glow = 0.32 + 0.68 * (0.5 + 0.5 * Math.sin(t * (2.2 + rng() * 2.4) + phase));
    motes.push({ x, y: wrappedY, r: radius, glow });
  }
  return motes;
}

export function drawFireflies(ctx, opts) {
  const motes = computeFireflies(opts);
  ctx.save();
  for (const m of motes) {
    const grad = ctx.createRadialGradient(m.x, m.y, 0.5, m.x, m.y, m.r * 2.6);
    grad.addColorStop(0, `rgba(255, 248, 200, ${(0.88 * m.glow).toFixed(3)})`);
    grad.addColorStop(0.45, `rgba(255, 214, 120, ${(0.42 * m.glow).toFixed(3)})`);
    grad.addColorStop(1, 'rgba(255, 214, 120, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(m.x, m.y, m.r * 2.6, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
  return motes.length;
}

/** 叠加冷压水彩纸纹与柔和绘本四边暗角收口。 */
export function drawPaperOverlay(ctx, width, height, paperPattern, { strength = 0.28, vignette = 0.22 } = {}) {
  ctx.save();
  if (paperPattern) {
    ctx.globalCompositeOperation = 'multiply';
    ctx.globalAlpha = strength;
    ctx.fillStyle = paperPattern;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  const grad = ctx.createRadialGradient(width * 0.5, height * 0.48, Math.min(width, height) * 0.34, width * 0.5, height * 0.5, Math.max(width, height) * 0.72);
  grad.addColorStop(0, 'rgba(246, 239, 226, 0)');
  grad.addColorStop(1, `rgba(92, 68, 52, ${vignette})`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);
  ctx.restore();
}

/** 绑定 HyperFrames hf-seek 与 window.__hf.buildReady 的确定性水彩绘本 Canvas2D 宿主。 */
export function bindWatercolorStage(canvas, drawFrame, { key = 'onsetWatercolorStorybook', paperSeed = 1984 } = {}) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const root = document.querySelector('[data-composition-id]');
  const width = Number(root?.dataset?.width) || canvas.width || 1920;
  const height = Number(root?.dataset?.height) || canvas.height || 1080;
  const duration = Number(root?.dataset?.duration) || 6;
  canvas.width = width;
  canvas.height = height;
  const paper = createPaperPattern(ctx, { seed: paperSeed });

  const renderAt = (seconds = 0) => {
    const t = Math.max(0, Number(seconds) || 0);
    const cam = evaluateParallaxCamera(t, duration);
    ctx.save();
    ctx.clearRect(0, 0, width, height);
    drawFrame(ctx, t, { width, height, duration, cam, paper });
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

  return { ctx, width, height, duration, paper, seek: renderAt };
}
