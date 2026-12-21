/**
 * onset-fx/env-spread.js — 无闪烁像素级环境色阶渐进过渡工具（零依赖 ESM）。
 *
 * 设计参考：受 MIT 许可项目 xikhar/pixelcore v0.3.0 的 environmentSpread 思路启发，
 * 解决低色深/色板量化/风格化场景在切换环境光照（如白天→黄昏→夜景）时整屏同时跨越量化台阶导致的
 * 闪烁脉冲（whole-screen flicker pulse）问题。
 *
 * 原理：
 * - 为每个像素坐标 (x, y) 分配确定性有序阈值 threshold(x, y) ∈ [0, 1)（支持 bayer4 / bayer8 / blue-hash / radial-dither）；
 * - 随着 progress ∈ [0, 1] 推进，各像素按单调阈值波前逐批跨越目标环境色阶，整体平均照度严格单调变化，零整屏跳变。
 */

export const SPREAD_MODES = Object.freeze(['bayer4', 'bayer8', 'blue-hash', 'radial-dither']);

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

function buildBayer8() {
  const out = new Float32Array(64);
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const qx = x >> 2;
      const qy = y >> 2;
      const sub = BAYER4[((y & 3) << 2) | (x & 3)];
      const quad = BAYER4[(qy << 2) | qx] >> 2;
      out[(y << 3) | x] = (sub * 4 + quad + 0.5) / 64;
    }
  }
  return out;
}

const BAYER8 = buildBayer8();

function clamp01(v) {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

/** 确定性整像素坐标哈希（纯整数位运算，无浮点 GPU 差异、无 Math.random）。 */
function pixelHash01(x, y, seed) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return ((h >>> 0) + 0.5) / 4294967296;
}

/** 将 hex 字符串或 [r,g,b] 数组标准化为 [0, 1] 三元组。 */
export function hexToRgb01(color, fallback = [0.5, 0.5, 0.5]) {
  if (Array.isArray(color) && color.length >= 3) {
    const scale = color[0] > 1 || color[1] > 1 || color[2] > 1 ? 255 : 1;
    return [clamp01(color[0] / scale), clamp01(color[1] / scale), clamp01(color[2] / scale)];
  }
  if (typeof color === 'string') {
    const hex = color.trim().replace(/^#/, '');
    if (/^[0-9a-f]{6}$/i.test(hex)) {
      return [
        parseInt(hex.slice(0, 2), 16) / 255,
        parseInt(hex.slice(2, 4), 16) / 255,
        parseInt(hex.slice(4, 6), 16) / 255,
      ];
    }
  }
  return [...fallback];
}

/** 计算给定像素坐标 (x, y) 在指定模式下的确定性阈值 ∈ (0, 1)。 */
export function evaluateSpreadThreshold(x, y, { mode = 'bayer8', seed = 1337, width = 64, height = 64 } = {}) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  if (mode === 'bayer4') {
    const idx = (((iy & 3) << 2) | (ix & 3)) & 15;
    return (BAYER4[idx] + 0.5) / 16;
  }
  if (mode === 'blue-hash') {
    const b = BAYER8[(((iy & 7) << 3) | (ix & 7)) & 63];
    const h = pixelHash01(ix, iy, seed);
    return clamp01(b * 0.72 + h * 0.28);
  }
  if (mode === 'radial-dither') {
    const cx = Math.max(1, width) * 0.5;
    const cy = Math.max(1, height) * 0.5;
    const maxR = Math.hypot(cx, cy) || 1;
    const r = clamp01(Math.hypot(ix - cx, iy - cy) / maxR);
    const b = BAYER8[(((iy & 7) << 3) | (ix & 7)) & 63];
    return clamp01(r * 0.75 + b * 0.25);
  }
  return BAYER8[(((iy & 7) << 3) | (ix & 7)) & 63];
}

/**
 * 创建无闪烁渐变环境色阶扩散控制器（environmentSpread）。
 *
 * @param {object} options
 * @param {string|number[]} [options.from='#38bdf8'] 起始环境主色
 * @param {string|number[]} [options.to='#1e1b4b'] 目标环境主色
 * @param {'bayer4'|'bayer8'|'blue-hash'|'radial-dither'} [options.mode='bayer8'] 有序阈值分布模式
 * @param {number} [options.seed=1337] 确定性随机种子
 * @param {number} [options.width=64] 网格参考宽度（用于 radial-dither）
 * @param {number} [options.height=64] 网格参考高度（用于 radial-dither）
 * @param {number} [options.spreadWidth=0.0] 单像素过渡带宽（0 = 硬阈值像素级抖动渐进，>0 = 窄带柔滑渐进）
 * @param {number} [options.steps=0] 可选环境色阶离散步数（0 = 连续像素权重，>=2 = 阶梯量化）
 */
export function createEnvironmentSpread({
  from = '#38bdf8',
  to = '#1e1b4b',
  mode = 'bayer8',
  seed = 1337,
  width = 64,
  height = 64,
  spreadWidth = 0.0,
  steps = 0,
} = {}) {
  const safeMode = SPREAD_MODES.includes(mode) ? mode : 'bayer8';
  const safeSeed = (Math.floor(Number(seed) || 0) >>> 0);
  const safeW = Math.max(1, Math.round(Number(width) || 64));
  const safeH = Math.max(1, Math.round(Number(height) || 64));
  const band = clamp01(Number(spreadWidth) || 0);
  const quantSteps = Math.max(0, Math.round(Number(steps) || 0));
  const fromRgb = hexToRgb01(from, [0.22, 0.74, 0.97]);
  const toRgb = hexToRgb01(to, [0.12, 0.11, 0.29]);

  const thresholdAt = (x, y) =>
    evaluateSpreadThreshold(x, y, { mode: safeMode, seed: safeSeed, width: safeW, height: safeH });

  /** 返回像素 (x, y) 在进度 progress ∈ [0, 1] 下的单调过渡权重 ∈ [0, 1]。 */
  const maskAt = (x, y, progress) => {
    const p = clamp01(Number(progress) || 0);
    if (p <= 0) return 0;
    if (p >= 1) return 1;
    const th = thresholdAt(x, y);
    let w;
    if (band <= 1e-6) {
      w = p >= th ? 1 : 0;
    } else {
      const scaled = p * (1 + band) - th;
      const t = clamp01(scaled / band);
      w = t * t * (3 - 2 * t);
    }
    if (quantSteps >= 2) {
      w = Math.round(w * (quantSteps - 1)) / (quantSteps - 1);
    }
    return w;
  };

  /** 返回像素 (x, y) 在 progress 下的 RGB 颜色（[0, 1]）。 */
  const sampleColor = (x, y, progress) => {
    const w = maskAt(x, y, progress);
    return [
      fromRgb[0] + (toRgb[0] - fromRgb[0]) * w,
      fromRgb[1] + (toRgb[1] - fromRgb[1]) * w,
      fromRgb[2] + (toRgb[2] - fromRgb[2]) * w,
    ];
  };

  /** 计算整帧网格权重分布及平均过渡比例（供 QA 与单调性测试使用）。 */
  const evaluateGrid = (progress, gridW = safeW, gridH = safeH) => {
    const gw = Math.max(1, Math.round(gridW));
    const gh = Math.max(1, Math.round(gridH));
    const weights = new Float32Array(gw * gh);
    let sum = 0;
    let active = 0;
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        const w = maskAt(x, y, progress);
        weights[y * gw + x] = w;
        sum += w;
        if (w >= 0.5) active++;
      }
    }
    const total = gw * gh;
    return { weights, meanWeight: sum / total, activeRatio: active / total };
  };

  /** 将两帧 RGBA 像素缓冲按无闪烁有序阈值波前渐进混合写入 outRgba。 */
  const applyToImageData = (fromRgba, toRgba, outRgba, imgW, imgH, progress) => {
    const out = outRgba || new Uint8ClampedArray(imgW * imgH * 4);
    for (let y = 0; y < imgH; y++) {
      for (let x = 0; x < imgW; x++) {
        const idx = (y * imgW + x) * 4;
        const w = maskAt(x, y, progress);
        out[idx] = Math.round(fromRgba[idx] + (toRgba[idx] - fromRgba[idx]) * w);
        out[idx + 1] = Math.round(fromRgba[idx + 1] + (toRgba[idx + 1] - fromRgba[idx + 1]) * w);
        out[idx + 2] = Math.round(fromRgba[idx + 2] + (toRgba[idx + 2] - fromRgba[idx + 2]) * w);
        out[idx + 3] = Math.round(fromRgba[idx + 3] + (toRgba[idx + 3] - fromRgba[idx + 3]) * w);
      }
    }
    return out;
  };

  /** 导出可直接喂给 THREE.ShaderMaterial({ uniforms }) 的标准 uniform 包装对象。 */
  const toShaderUniforms = (progress) => ({
    uSpreadProgress: { value: clamp01(Number(progress) || 0) },
    uSpreadWidth: { value: band },
    uSpreadSeed: { value: safeSeed },
    uEnvFrom: { value: [...fromRgb] },
    uEnvTo: { value: [...toRgb] },
  });

  return {
    mode: safeMode,
    seed: safeSeed,
    width: safeW,
    height: safeH,
    thresholdAt,
    maskAt,
    sampleColor,
    evaluateGrid,
    applyToImageData,
    toShaderUniforms,
  };
}
