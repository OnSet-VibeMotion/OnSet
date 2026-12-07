/**
 * Pixelcore 远景光照刚性（稳定性）自检（移植自 MIT xikhar/pixelcore v0.2.0 scripts/rigid.mjs）。
 */
import type { RGBAImage } from './qa-palette';

export interface BackgroundLayerSpec {
  name: string;
  z: number;
  parallax: number | [number, number];
}

export interface BackgroundStabilityOptions {
  frameA: RGBAImage;
  frameB: RGBAImage;
  /** 景深数据：RGBA 深度图（灰度 1 - z）或归一化 Float32Array（0=近, 1=空/天空）。 */
  depthA: RGBAImage | Float32Array;
  depthB: RGBAImage | Float32Array;
  camA: { x: number; y: number };
  camB: { x: number; y: number };
  layers?: readonly BackgroundLayerSpec[];
  /** 可选反照率图，用于把本身内容动画（scene）与非法光照重算（light）分开归因。 */
  albedoA?: RGBAImage | null;
  albedoB?: RGBAImage | null;
  /** 可选关闭 bloom 后的画面，用于把前景灯晕外溢（bloom）与背景光照重算分开归因。 */
  noBloomA?: RGBAImage | null;
  noBloomB?: RGBAImage | null;
  /** 每通道差异阈值（0–255，rigid.mjs 默认 2）。 */
  eps?: number;
  /** 景深归层容差（rigid.mjs 默认 0.045）。 */
  depthTol?: number;
  /** 单层最小可测量像素数（rigid.mjs 默认 200）。 */
  minLayerPx?: number;
  /** 允许的非法背景光照重算占比上限（%，rigid.mjs 默认 0.30）。 */
  maxLightPct?: number;
  /** 允许的背景总变化占比上限（%，含 bloom/scene，rigid.mjs 默认 7.0）。 */
  maxTotalPct?: number;
}

export interface LayerStabilityRow {
  layer: string;
  z: number;
  parallax: number;
  pixels: number;
  skipped: boolean;
  shift: [number, number];
  expectedShift: [number, number];
  changedPct: number;
  lightPct: number;
  bloomPct: number;
  scenePct: number;
  pass: boolean;
}

export interface BackgroundStabilityResult {
  /** true=通过，false=存在非法背景光照重算，null=画面无可见背景层（NO BACKGROUND）。 */
  pass: boolean | null;
  hasBackground: boolean;
  noBackgroundReason?: string;
  layers: LayerStabilityRow[];
  worstLightPct: number;
  worstChangedPct: number;
  findings: string[];
}

/** rigid.mjs 默认背景层回退表。 */
export const FALLBACK_BG_LAYERS: readonly BackgroundLayerSpec[] = [
  { name: 'bg1', z: 0.68, parallax: 0.75 },
  { name: 'bg2', z: 0.8, parallax: 0.5 },
  { name: 'bg3', z: 0.92, parallax: 0.25 },
  { name: 'sky', z: 1.0, parallax: 0.25 },
];

const round3 = (v: number): number => Math.round(v * 1000) / 1000;

/** 将 pixelcore 深度图（灰度 1 - z，洋红或纯黑视为空/天空 z = 1）解码为 Float32Array。 */
export function decodeDepthMap(depth: RGBAImage | Float32Array): Float32Array {
  if (depth instanceof Float32Array) return depth;
  const n = depth.width * depth.height;
  const z = new Float32Array(n);
  const d = depth.data;
  for (let i = 0; i < n; i++) {
    const r = d[i * 4];
    const g = d[i * 4 + 1];
    z[i] = r > 90 && g < 10 ? 1 : 1 - r / 255;
  }
  return z;
}

interface NormalizedLayer {
  name: string;
  z: number;
  px: number;
  py: number;
}

function normalizeLayers(layers?: readonly BackgroundLayerSpec[]): NormalizedLayer[] {
  const src = layers && layers.length > 0 ? layers : FALLBACK_BG_LAYERS;
  return src.map((L) => {
    const px = Array.isArray(L.parallax) ? Number(L.parallax[0]) : Number(L.parallax);
    const py = Array.isArray(L.parallax) ? Number(L.parallax[1] ?? px) : px;
    return { name: L.name, z: Number(L.z), px, py };
  });
}

function classifyByDepth(z: Float32Array, layers: readonly NormalizedLayer[], tol: number): Int16Array {
  const out = new Int16Array(z.length).fill(-1);
  let far = -1;
  let sky = -1;
  for (let i = 0; i < layers.length; i++) {
    const L = layers[i]!;
    if (L.px < 1 && (far < 0 || L.z > layers[far]!.z)) far = i;
    if (L.z >= 0.96 && (sky < 0 || L.z > layers[sky]!.z)) sky = i;
  }
  for (let i = 0; i < z.length; i++) {
    const zz = z[i];
    if (zz >= 0.999) {
      out[i] = sky >= 0 ? sky : far;
      continue;
    }
    let best = -1;
    let bestDist = tol;
    for (let k = 0; k < layers.length; k++) {
      const dist = Math.abs(layers[k]!.z - zz);
      if (dist <= bestDist) {
        bestDist = dist;
        best = k;
      }
    }
    out[i] = best;
  }
  return out;
}

function pixelDiffers(
  a: Uint8Array | Uint8ClampedArray,
  p: number,
  b: Uint8Array | Uint8ClampedArray,
  q: number,
  eps: number,
): boolean {
  return Math.abs(a[p] - b[q]) > eps || Math.abs(a[p + 1] - b[q + 1]) > eps || Math.abs(a[p + 2] - b[q + 2]) > eps;
}

function registerLayerShift(
  A: RGBAImage,
  B: RGBAImage,
  cA: Int16Array,
  cB: Int16Array,
  layerIdx: number,
  ex: number,
  ey: number,
  searchX: boolean,
  searchY: boolean,
  eps: number,
): { sx: number; sy: number; n: number; ch: number } | null {
  const W = A.width;
  const H = A.height;
  let best: { sx: number; sy: number; n: number; ch: number } | null = null;
  const rx = searchX ? 2 : 0;
  const ry = searchY ? 2 : 0;
  for (let sy = ey - ry; sy <= ey + ry; sy++) {
    for (let sx = ex - rx; sx <= ex + rx; sx++) {
      let n = 0;
      let ch = 0;
      const y0 = Math.max(0, sy);
      const y1 = Math.min(H, H + sy);
      const x0 = Math.max(0, sx);
      const x1 = Math.min(W, W + sx);
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = y * W + x;
          if (cA[i] !== layerIdx) continue;
          const j = (y - sy) * W + (x - sx);
          if (cB[j] !== layerIdx) continue;
          n++;
          if (pixelDiffers(A.data, i * 4, B.data, j * 4, eps)) ch++;
        }
      }
      if (
        n > 0 &&
        (!best ||
          ch / n < best.ch / best.n ||
          (ch / n === best.ch / best.n &&
            Math.abs(sx - ex) + Math.abs(sy - ey) < Math.abs(best.sx - ex) + Math.abs(best.sy - ey)))
      ) {
        best = { sx, sy, n, ch };
      }
    }
  }
  return best;
}

/**
 * 远景光照刚性（稳定性）自检（移植自 rigid.mjs）：
 * 在两帧相机位移后按各背景层（parallax < 1）预期视差配准，统计非法重算光照（lightPct）与总变化（changedPct）。
 */
export function checkBackgroundLightStability(opts: BackgroundStabilityOptions): BackgroundStabilityResult {
  const { frameA, frameB, camA, camB } = opts;
  const W = frameA.width;
  const H = frameA.height;
  if (frameB.width !== W || frameB.height !== H) {
    throw new Error(`背景光照稳定性检查要求两帧尺寸一致：${W}x${H} vs ${frameB.width}x${frameB.height}`);
  }
  const eps = opts.eps ?? 2;
  const tol = opts.depthTol ?? 0.045;
  const minLayerPx = opts.minLayerPx ?? 200;
  const maxLightPct = opts.maxLightPct ?? 0.3;
  const maxTotalPct = opts.maxTotalPct ?? 7.0;

  const layers = normalizeLayers(opts.layers);
  const bgLayers = layers.map((L, i) => ({ ...L, i })).filter((L) => L.px < 1);
  const cA = classifyByDepth(decodeDepthMap(opts.depthA), layers, tol);
  const cB = classifyByDepth(decodeDepthMap(opts.depthB), layers, tol);
  const dcx = camB.x - camA.x;
  const dcy = camB.y - camA.y;

  const rows: LayerStabilityRow[] = [];
  const findings: string[] = [];
  let measured = 0;
  let worstLightPct = 0;
  let worstChangedPct = 0;
  let allPass = true;

  for (const L of bgLayers) {
    const ex = Math.floor(camB.x * L.px) - Math.floor(camA.x * L.px);
    const ey = Math.floor(camB.y * L.py) - Math.floor(camA.y * L.py);
    const regA = opts.albedoA && opts.albedoB ? opts.albedoA : frameA;
    const regB = opts.albedoA && opts.albedoB ? opts.albedoB : frameB;
    const reg = registerLayerShift(regA, regB, cA, cB, L.i, ex, ey, dcx !== 0, dcy !== 0, eps);
    if (!reg || reg.n < minLayerPx) {
      rows.push({
        layer: L.name,
        z: L.z,
        parallax: L.px,
        pixels: reg ? reg.n : 0,
        skipped: true,
        shift: [ex, ey],
        expectedShift: [ex, ey],
        changedPct: 0,
        lightPct: 0,
        bloomPct: 0,
        scenePct: 0,
        pass: true,
      });
      continue;
    }

    measured++;
    const { sx, sy } = reg;
    let total = 0;
    let changed = 0;
    let light = 0;
    let bloom = 0;
    let scene = 0;
    const y0 = Math.max(0, sy);
    const y1 = Math.min(H, H + sy);
    const x0 = Math.max(0, sx);
    const x1 = Math.min(W, W + sx);
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = y * W + x;
        if (cA[i] !== L.i) continue;
        const j = (y - sy) * W + (x - sx);
        if (cB[j] !== L.i) continue;
        total++;
        const p = i * 4;
        const q = j * 4;
        if (!pixelDiffers(frameA.data, p, frameB.data, q, eps)) continue;
        changed++;
        if (opts.albedoA && opts.albedoB && pixelDiffers(opts.albedoA.data, p, opts.albedoB.data, q, eps)) {
          scene++;
        } else if (opts.noBloomA && opts.noBloomB && !pixelDiffers(opts.noBloomA.data, p, opts.noBloomB.data, q, eps)) {
          bloom++;
        } else {
          light++;
        }
      }
    }

    const pct = (v: number) => (total > 0 ? round3((100 * v) / total) : 0);
    const changedPct = pct(changed);
    const lightPct = pct(light);
    const bloomPct = pct(bloom);
    const scenePct = pct(scene);
    const pass = lightPct <= maxLightPct && changedPct <= maxTotalPct;
    if (!pass) {
      allPass = false;
      findings.push(
        `背景层 ${L.name}（parallax=${L.px}）光照稳定性未达标：light=${lightPct}%（上限 ${maxLightPct}%），total=${changedPct}%（上限 ${maxTotalPct}%）`,
      );
    }
    if (lightPct > worstLightPct) worstLightPct = lightPct;
    if (changedPct > worstChangedPct) worstChangedPct = changedPct;
    rows.push({
      layer: L.name,
      z: L.z,
      parallax: L.px,
      pixels: total,
      skipped: false,
      shift: [sx, sy],
      expectedShift: [ex, ey],
      changedPct,
      lightPct,
      bloomPct,
      scenePct,
      pass,
    });
  }

  if (measured === 0) {
    return {
      pass: null,
      hasBackground: false,
      noBackgroundReason:
        bgLayers.length === 0
          ? '图层表不包含 parallax < 1 的背景层，无背景可检'
          : `画面中没有达到最小可测面积（${minLayerPx} px）的背景层`,
      layers: rows,
      worstLightPct: 0,
      worstChangedPct: 0,
      findings: [],
    };
  }

  return {
    pass: allPass,
    hasBackground: true,
    layers: rows,
    worstLightPct,
    worstChangedPct,
    findings,
  };
}
