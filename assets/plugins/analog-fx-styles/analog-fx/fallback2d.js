/**
 * analog-fx/fallback2d.js — 确定性 Canvas 2D 软件回退管线。
 *
 * 当无头环境或老旧驱动不提供 WebGL 2 时，使用与 WebGL 2 相同的确定性种子噪声表逐 Pass 处理像素缓冲，
 * 保证 8 个模拟滤镜与转场在任意环境下 100% 离线、确定性、无黑帧输出。
 */

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/**
 * 生成 256x256 确定性 RGBA 噪声纹理表（R/G/B = 独立均匀白噪，A = Bayer 4x4 有序阈值）。
 * WebGL2 (uNoiseTex) 与 Canvas2D 回退共用同一张表。
 */
export function buildNoiseTable(seed = 1337, size = 256) {
  const rand = mulberry32(seed);
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      data[idx] = Math.floor(rand() * 256);
      data[idx + 1] = Math.floor(rand() * 256);
      data[idx + 2] = Math.floor(rand() * 256);
      data[idx + 3] = Math.round((BAYER4[((y & 3) << 2) | (x & 3)] / 16) * 255);
    }
  }
  return { size, data };
}

function clampByte(v) {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

function sampleNoise(table, u, v) {
  const s = table.size;
  const x = ((Math.floor(u * s) % s) + s) % s;
  const y = ((Math.floor(v * s) % s) + s) % s;
  const idx = (y * s + x) * 4;
  return [
    table.data[idx] / 255,
    table.data[idx + 1] / 255,
    table.data[idx + 2] / 255,
    table.data[idx + 3] / 255,
  ];
}

function sampleRGB(src, w, h, x, y) {
  const cx = x < 0 ? 0 : x >= w ? w - 1 : x | 0;
  const cy = y < 0 ? 0 : y >= h ? h - 1 : y | 0;
  const idx = (cy * w + cx) * 4;
  return [src[idx] / 255, src[idx + 1] / 255, src[idx + 2] / 255];
}

/**
 * 在 RGBA 像素缓冲上按顺序执行所有声明的模拟滤镜 Pass（纯 CPU 确定性实现）。
 */
export function applyFallbackPasses(srcRgba, width, height, passes, { time = 0, seed = 1337, noiseTable = null } = {}) {
  const table = noiseTable || buildNoiseTable(seed);
  let cur = new Uint8ClampedArray(srcRgba);
  let next = new Uint8ClampedArray(srcRgba.length);
  const frame = Math.floor(Math.max(0, Number(time) || 0) * 30);

  for (const pass of passes) {
    const p = pass.params;
    const id = pass.id;

    for (let y = 0; y < height; y++) {
      const ny = y / Math.max(1, height - 1);
      const nLine = sampleNoise(table, (seed * 0.0137 + frame * 0.071) % 1, ny * 0.75);

      for (let x = 0; x < width; x++) {
        const nx = x / Math.max(1, width - 1);
        const outIdx = (y * width + x) * 4;
        let r = cur[outIdx] / 255;
        let g = cur[outIdx + 1] / 255;
        let b = cur[outIdx + 2] / 255;

        if (id === 'vhs-tape') {
          const rollPos = (time * 0.22 + seed * 0.017) % 1;
          const trackBand = Math.exp(-Math.pow((ny - rollPos) * 18, 2)) * p.track;
          const shiftX = Math.round(((nLine[2] - 0.5) * 0.0045 * p.jitter + (nLine[0] - 0.5) * 0.028 * trackBand) * width);
          const chromaPx = Math.max(1, Math.round((0.002 + p.chroma * 0.011) * width));
          const c0 = sampleRGB(cur, width, height, x + shiftX, y);
          const cR = sampleRGB(cur, width, height, x + shiftX + chromaPx, y);
          const cL = sampleRGB(cur, width, height, x + shiftX - chromaPx, y);
          const nG = sampleNoise(table, nx * 2.4 + (frame * 0.193) % 1, ny * 1.8);
          r = c0[0] * 0.65 + cR[0] * 0.35 + (nG[1] - 0.5) * 0.08 * p.wear;
          g = c0[1] + (nG[1] - 0.5) * 0.08 * p.wear;
          b = c0[2] * 0.65 + cL[2] * 0.35 + (nG[1] - 0.5) * 0.08 * p.wear;
          if (nG[0] > 0.84 - trackBand * 0.38) {
            const snow = trackBand * 0.55;
            r += snow;
            g += snow;
            b += snow;
          }
        } else if (id === 'crt-tube') {
          const cx = nx * 2 - 1;
          const cy = ny * 2 - 1;
          const denom = 5.8 - p.curvature * 2.8;
          const offX = cy / denom;
          const offY = cx / denom;
          const u = (cx + cx * offX * offX * (p.curvature * 1.85)) * 0.5 + 0.5;
          const v = (cy + cy * offY * offY * (p.curvature * 1.85)) * 0.5 + 0.5;
          if (u < 0 || u > 1 || v < 0 || v > 1) {
            r = 0.015;
            g = 0.018;
            b = 0.025;
          } else {
            const sx = Math.round(u * (width - 1));
            const sy = Math.round(v * (height - 1));
            const beamPx = Math.max(1, Math.round(0.0014 * (0.4 + p.mask) * width));
            const scanWave = 0.5 + 0.5 * Math.sin(v * Math.max(180, height * 0.5) * Math.PI + time * 2);
            const scanMul = 1 - p.scanline * 0.42 * (1 - scanWave);
            const vig = Math.max(0.25, Math.min(1.08, 1 - (cx * cx + cy * cy) * 0.34 * p.vignette));
            const triad = x % 3;
            const mR = 1 + (triad === 0 ? 0.12 : -0.14) * p.mask * 0.72;
            const mG = 1 + (triad === 1 ? 0.12 : -0.14) * p.mask * 0.72;
            const mB = 1 + (triad === 2 ? 0.12 : -0.14) * p.mask * 0.72;
            r = sampleRGB(cur, width, height, sx + beamPx, sy)[0] * scanMul * vig * mR;
            g = sampleRGB(cur, width, height, sx, sy)[1] * scanMul * vig * mG;
            b = sampleRGB(cur, width, height, sx - beamPx, sy)[2] * scanMul * vig * mB;
          }
        } else if (id === 'chroma-lens') {
          const dx = nx - 0.5;
          const dy = ny - 0.5;
          const r2 = dx * dx + dy * dy;
          const warpMul = 1 + p.distortion * r2 * 1.45;
          const wx = (0.5 + dx * warpMul) * (width - 1);
          const wy = (0.5 + dy * warpMul) * (height - 1);
          const caX = dx * p.aberration * 0.022 * (0.45 + r2 * 2.2) * width;
          const caY = dy * p.aberration * 0.022 * (0.45 + r2 * 2.2) * height;
          const fall = Math.pow(Math.max(0.25, 1 - r2 * 0.9), 1 + p.falloff * 2.4);
          const mul = 1 - p.falloff + p.falloff * fall;
          r = sampleRGB(cur, width, height, Math.round(wx + caX), Math.round(wy + caY))[0] * mul;
          g = sampleRGB(cur, width, height, Math.round(wx), Math.round(wy))[1] * mul;
          b = sampleRGB(cur, width, height, Math.round(wx - caX), Math.round(wy - caY))[2] * mul;
        } else if (id === 'film-grain') {
          if (p.halation > 0.005) {
            const rad = Math.max(1, Math.round(4 + p.halation * 6));
            const s1 = sampleRGB(cur, width, height, x + rad, y);
            const s2 = sampleRGB(cur, width, height, x - rad, y);
            const s3 = sampleRGB(cur, width, height, x, y + rad);
            const s4 = sampleRGB(cur, width, height, x, y - rad);
            const hr =
              Math.max(0, s1[0] - 0.65) +
              Math.max(0, s2[0] - 0.65) +
              Math.max(0, s3[0] - 0.65) +
              Math.max(0, s4[0] - 0.65);
            const hg =
              Math.max(0, s1[1] - 0.65) +
              Math.max(0, s2[1] - 0.65) +
              Math.max(0, s3[1] - 0.65) +
              Math.max(0, s4[1] - 0.65);
            const hb =
              Math.max(0, s1[2] - 0.65) +
              Math.max(0, s2[2] - 0.65) +
              Math.max(0, s3[2] - 0.65) +
              Math.max(0, s4[2] - 0.65);
            const hGain = p.halation * 0.35;
            r += hr * 0.95 * hGain;
            g += hg * 0.32 * hGain;
            b += hb * 0.12 * hGain;
          }
          const f24 = Math.floor(Math.max(0, time) * 24);
          const n = sampleNoise(table, x / (256 * p.size) + (f24 * 0.271) % 1, y / (256 * p.size) + (f24 * 0.619) % 1);
          const luma = r * 0.2126 + g * 0.7152 + b * 0.0722;
          const mw = 1 - Math.abs(luma * 2 - 1) * 0.55;
          const gr = p.amount * 0.22 * mw;
          r = (r + (n[0] - 0.5) * gr) * (1 + p.warmth * 0.16);
          g = (g + (n[1] - 0.5) * gr) * (1 + p.warmth * 0.03);
          b = (b + (n[2] - 0.5) * gr) * (1 - p.warmth * 0.14);
        } else if (id === 'scan-synth') {
          const baseLuma = r * 0.299 + g * 0.587 + b * 0.114;
          const carrier = Math.sin(nx * 18 + time * (1.5 + p.phase * 6) + seed) * 0.008 * p.phase;
          const dispNy = Math.max(0, Math.min(1, ny + (baseLuma - 0.5) * 0.055 * p.displacement + carrier));
          const disp = sampleRGB(cur, width, height, x, Math.round(dispNy * (height - 1)));
          const luma = disp[0] * 0.299 + disp[1] * 0.587 + disp[2] * 0.114;
          const lines = 36 + p.density * 140;
          const wave = 0.5 + 0.5 * Math.cos((ny + (luma - 0.5) * 0.035 * p.displacement + carrier) * lines * Math.PI * 2);
          const beam = 0.35 + wave * 0.65;
          r = (disp[0] * (1 - p.tint * 0.65) + (0.16 + luma * 0.82) * p.tint * 0.65) * beam;
          g = (disp[1] * (1 - p.tint * 0.65) + (0.88 - luma * 0.16) * p.tint * 0.65) * beam;
          b = (disp[2] * (1 - p.tint * 0.65) + (0.94 - luma * 0.7) * p.tint * 0.65) * beam;
        } else if (id === 'tape-glitch-wipe') {
          const env = Math.sin(Math.max(0, Math.min(1, p.progress)) * Math.PI);
          const rowId = Math.floor(ny * (10 + p.blocks * 26)) / 36;
          const nRow = sampleNoise(table, rowId + seed * 0.019, frame * 0.137 + p.progress * 0.7);
          const trigger = nRow[0] >= 1 - (0.22 + p.blocks * 0.55) * env ? 1 : 0;
          const shiftPx = Math.round((nRow[1] - 0.5) * 0.26 * env * trigger * width);
          const caPx = Math.round((0.008 + p.desync * 0.028) * env * width);
          r = sampleRGB(cur, width, height, x + shiftPx + caPx, y)[0];
          g = sampleRGB(cur, width, height, x + shiftPx, y)[1];
          b = sampleRGB(cur, width, height, x + shiftPx - caPx, y)[2];
        } else if (id === 'signal-dropout') {
          const bandY = Math.floor(ny * 140) / 140;
          const nBand = sampleNoise(table, frame * 0.173 + seed * 0.023, bandY);
          if (nBand[0] >= 1 - p.rate * 0.14) {
            const segStart = nBand[1] * 0.72;
            const segLen = 0.06 + p.streak * 0.38 * nBand[2];
            if (nx >= segStart && nx <= segStart + segLen) {
              const drop = nBand[3] >= 0.32 ? 0.92 : 0.04;
              const k = p.intensity * 0.85;
              r = r * (1 - k) + drop * k;
              g = g * (1 - k) + drop * k;
              b = b * (1 - k) + drop * k;
            }
          }
        } else if (id === 'anamorphic-bloom') {
          const stepPx = Math.max(1, Math.round(3.5 + p.streak * 14));
          const cL = sampleRGB(cur, width, height, x - stepPx, y);
          const cR = sampleRGB(cur, width, height, x + stepPx, y);
          const hiL = Math.max(0, Math.max(cL[0], cL[1], cL[2]) - p.threshold);
          const hiR = Math.max(0, Math.max(cR[0], cR[1], cR[2]) - p.threshold);
          const flare = (hiL + hiR) * 0.5 * p.intensity;
          const tR = p.tint >= 0 ? 1 - p.tint * 0.42 : 1 + -p.tint * 0.18;
          const tB = p.tint >= 0 ? 1 + p.tint * 0.18 : 1 - -p.tint * 0.46;
          r += flare * tR;
          g += flare * 0.9;
          b += flare * tB;
        }

        next[outIdx] = clampByte(r * 255);
        next[outIdx + 1] = clampByte(g * 255);
        next[outIdx + 2] = clampByte(b * 255);
        next[outIdx + 3] = 255;
      }
    }

    const swap = cur;
    cur = next;
    next = swap;
  }

  return cur;
}
