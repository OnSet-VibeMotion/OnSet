/**
 * Pixelcore 色板量化与像素纯度自检（移植自 MIT xikhar/pixelcore v0.2.0 scripts/look.mjs）。
 */

export interface RGBAImage {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
}

export interface PaletteFitOptions {
  /** 允许的最大独立 RGB 颜色数（pixelcore 硬上限 256）。 */
  maxColors?: number;
  /** 可选目标色板（0xRRGGBB 数组）；传入后逐像素核对是否严格落入色板。 */
  palette?: readonly number[];
  /** 与目标色板比对的每通道容差（0–255，默认 2，兼容无损/轻微数值舍入）。 */
  paletteTolerance?: number;
  /** 允许偏离目标色板的像素占比上限（%，默认 0.5）。 */
  maxOffPalettePct?: number;
  /** 允许的孤立单像素（与 4 邻域均不同色）占比上限（%，look.mjs 默认 2.5）。 */
  maxIsolatedPct?: number;
  /** 是否在统计前先自动检测并还原 2×..8× 整数像素放大（默认 true）。 */
  decimateUpscale?: boolean;
}

export interface PaletteFitResult {
  ok: boolean;
  pixelScale: number;
  nativeWidth: number;
  nativeHeight: number;
  distinctColors: number;
  maxColors: number;
  isolatedPct: number;
  maxIsolatedPct: number;
  offPalettePct: number;
  maxChannelError: number;
  findings: string[];
}

const round3 = (v: number): number => Math.round(v * 1000) / 1000;

/** 检测整数像素放大倍率 k（2..8，1 表示原生像素分辨率），源自 look.mjs pixelScale()。 */
export function detectPixelScale(img: RGBAImage): number {
  const { width: W, height: H, data: d } = img;
  for (let k = 8; k >= 2; k--) {
    if (W % k !== 0 || H % k !== 0 || W / k < 16 || H / k < 16) continue;
    let ok = true;
    for (let by = 0; by < H && ok; by += k) {
      for (let bx = 0; bx < W && ok; bx += k) {
        const p0 = (by * W + bx) * 4;
        for (let y = by; y < by + k && ok; y++) {
          for (let x = bx; x < bx + k; x++) {
            const p = (y * W + x) * 4;
            if (d[p] !== d[p0] || d[p + 1] !== d[p0 + 1] || d[p + 2] !== d[p0 + 2]) {
              ok = false;
              break;
            }
          }
        }
      }
    }
    if (ok) return k;
  }
  return 1;
}

/** 对整数倍放大图取每个 k×k 块的左上角像素还原为原生像素分辨率，源自 look.mjs decimate()。 */
export function decimatePixels(img: RGBAImage, k: number): RGBAImage {
  if (k <= 1) return img;
  const w = Math.floor(img.width / k);
  const h = Math.floor(img.height / k);
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = (y * k * img.width + x * k) * 4;
      const t = (y * w + x) * 4;
      out[t] = img.data[s];
      out[t + 1] = img.data[s + 1];
      out[t + 2] = img.data[s + 2];
      out[t + 3] = img.data[s + 3];
    }
  }
  return { width: w, height: h, data: out };
}

/** 统计图像中去重后的 RGB 颜色数量，源自 look.mjs countColours()。 */
export function countDistinctColors(img: RGBAImage): number {
  const seen = new Set<number>();
  const d = img.data;
  for (let p = 0; p < d.length; p += 4) {
    seen.add((d[p] << 16) | (d[p + 1] << 8) | d[p + 2]);
  }
  return seen.size;
}

/**
 * 色板量化与像素纯度自检（移植自 look.mjs）：
 * 检查独立颜色数（≤256）、目标色板贴合误差（捕捉未量化渐变或双线性模糊泄漏）及孤立单像素占比（≤2.5%）。
 */
export function checkPaletteFit(img: RGBAImage, opts: PaletteFitOptions = {}): PaletteFitResult {
  const maxColors = opts.maxColors ?? 256;
  const paletteTolerance = opts.paletteTolerance ?? 2;
  const maxOffPalettePct = opts.maxOffPalettePct ?? 0.5;
  const maxIsolatedPct = opts.maxIsolatedPct ?? 2.5;
  const scale = opts.decimateUpscale === false ? 1 : detectPixelScale(img);
  const native = decimatePixels(img, scale);
  const { width: W, height: H, data: d } = native;
  const N = W * H;

  const keys = new Int32Array(N);
  const uniqueColors = new Set<number>();
  for (let i = 0, p = 0; i < N; i++, p += 4) {
    const k = (d[p] << 16) | (d[p + 1] << 8) | d[p + 2];
    keys[i] = k;
    uniqueColors.add(k);
  }

  let isolated = 0;
  let inner = 0;
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const k = keys[i];
      inner++;
      if (k !== keys[i - 1] && k !== keys[i + 1] && k !== keys[i - W] && k !== keys[i + W]) {
        isolated++;
      }
    }
  }
  const isolatedPct = inner > 0 ? round3((100 * isolated) / inner) : 0;

  let offPalettePct = 0;
  let maxChannelError = 0;
  if (opts.palette && opts.palette.length > 0 && N > 0) {
    const palRgb = opts.palette.map((c) => [(c >> 16) & 255, (c >> 8) & 255, c & 255] as const);
    const cache = new Map<number, number>();
    let offCount = 0;
    for (let i = 0; i < N; i++) {
      const k = keys[i];
      let err = cache.get(k);
      if (err === undefined) {
        const r = (k >> 16) & 255;
        const g = (k >> 8) & 255;
        const b = k & 255;
        let best = 255;
        for (let j = 0; j < palRgb.length; j++) {
          const pr = palRgb[j]!;
          const e = Math.max(Math.abs(r - pr[0]), Math.abs(g - pr[1]), Math.abs(b - pr[2]));
          if (e < best) best = e;
          if (best === 0) break;
        }
        err = best;
        cache.set(k, err);
      }
      if (err > maxChannelError) maxChannelError = err;
      if (err > paletteTolerance) offCount++;
    }
    offPalettePct = round3((100 * offCount) / N);
  }

  const findings: string[] = [];
  if (uniqueColors.size > maxColors) {
    findings.push(
      `独立颜色数 ${uniqueColors.size} 超过色板上限 ${maxColors}（请确认已启用 Oklab 色板量化且无模糊重采样）`,
    );
  }
  if (opts.palette && opts.palette.length > 0 && offPalettePct > maxOffPalettePct) {
    findings.push(
      `色板外像素占比 ${offPalettePct}% 超过上限 ${maxOffPalettePct}%（最大通道偏差 ${maxChannelError}，容差 ${paletteTolerance}）`,
    );
  }
  if (isolatedPct > maxIsolatedPct) {
    findings.push(
      `孤立单像素噪点占比 ${isolatedPct}% 超过上限 ${maxIsolatedPct}%（请使用 2px 以上色块并降低 lights.dither）`,
    );
  }

  return {
    ok: findings.length === 0,
    pixelScale: scale,
    nativeWidth: W,
    nativeHeight: H,
    distinctColors: uniqueColors.size,
    maxColors,
    isolatedPct,
    maxIsolatedPct,
    offPalettePct,
    maxChannelError,
    findings,
  };
}
