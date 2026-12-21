/**
 * IEC 61966-2-1 exact sRGB <-> linear-light conversion LUTs and reusable
 * linear-light RGB24 frame accumulation for physical shutter motion blur.
 *
 * Pure Node.js, zero external dependencies.
 */

const SRGB_LINEAR_THRESHOLD = 0.04045;
const LINEAR_SRGB_THRESHOLD = 0.0031308;
const INV_GAMMA = 1 / 2.4;

/**
 * Resolution of the linear -> 8-bit sRGB lookup table.
 * Step size 1/16383 (~6.1e-5) yields <= 0.10 8-bit level max error even in the
 * steepest linear toe (slope 12.92), guaranteeing 100% bit-exact 256/256 round-trip.
 */
export const LINEAR_LUT_SIZE = 16384;
const LINEAR_LUT_MAX_INDEX = LINEAR_LUT_SIZE - 1;

/** IEC 61966-2-1 EOTF: 8-bit sRGB channel [0..255] -> linear light [0..1]. */
export function srgbToLinear(u8: number): number {
  const c = Math.max(0, Math.min(255, u8)) / 255;
  if (c <= SRGB_LINEAR_THRESHOLD) return c / 12.92;
  return ((c + 0.055) / 1.055) ** 2.4;
}

/** IEC 61966-2-1 OETF: linear light [0..1] -> 8-bit sRGB [0..255] with clamping & rounding. */
export function linearToSrgb(linear: number): number {
  if (!Number.isFinite(linear) || linear <= 0) return 0;
  if (linear >= 1) return 255;
  const s = linear <= LINEAR_SRGB_THRESHOLD ? 12.92 * linear : 1.055 * linear ** INV_GAMMA - 0.055;
  return Math.round(Math.max(0, Math.min(1, s)) * 255);
}

/** Precomputed 256-entry sRGB u8 -> float32 linear-light LUT. */
export const SRGB_TO_LINEAR_LUT: Float32Array = (() => {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) lut[i] = srgbToLinear(i);
  return lut;
})();

/** Precomputed 16384-entry float32 linear-light -> sRGB u8 LUT. */
export const LINEAR_TO_SRGB_LUT: Uint8Array = (() => {
  const lut = new Uint8Array(LINEAR_LUT_SIZE);
  for (let i = 0; i < LINEAR_LUT_SIZE; i++) {
    lut[i] = linearToSrgb(i / LINEAR_LUT_MAX_INDEX);
  }
  return lut;
})();

/** Fast LUT-backed linear [0..1] -> 8-bit sRGB [0..255] with clamping. */
export function linearToSrgbFast(linear: number): number {
  if (!(linear > 0)) return 0;
  if (linear >= 1) return 255;
  return LINEAR_TO_SRGB_LUT[Math.round(linear * LINEAR_LUT_MAX_INDEX)]!;
}

/**
 * Reusable linear-light RGB24 frame accumulator.
 * Allocates a single Float32Array once per render session to avoid GC churn
 * and memory spikes across long scenes.
 */
export class LinearFrameAccumulator {
  readonly byteLength: number;
  private readonly sum: Float32Array;
  private totalWeight = 0;

  constructor(width: number, height: number) {
    if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0) {
      throw new Error(`无效的线性光累加画幅尺寸：${width}x${height}`);
    }
    this.byteLength = width * height * 3;
    this.sum = new Float32Array(this.byteLength);
  }

  /** Clear accumulation buffer for the next output frame. */
  reset(): void {
    this.sum.fill(0);
    this.totalWeight = 0;
  }

  /** Accumulate one 8-bit RGB24 sub-frame into linear light with optional weight (default 1). */
  addFrame(rgb: Uint8Array, weight = 1): void {
    if (rgb.length !== this.byteLength) {
      throw new Error(`子帧字节长度不匹配：期望 ${this.byteLength}，实测 ${rgb.length}`);
    }
    if (!Number.isFinite(weight) || weight <= 0) {
      throw new Error(`子帧权重必须是有限正数：${weight}`);
    }
    const sum = this.sum;
    const s2l = SRGB_TO_LINEAR_LUT;
    const n = this.byteLength;
    if (weight === 1) {
      for (let i = 0; i < n; i++) {
        sum[i] += s2l[rgb[i]!]!;
      }
    } else {
      for (let i = 0; i < n; i++) {
        sum[i] += s2l[rgb[i]!]! * weight;
      }
    }
    this.totalWeight += weight;
  }

  /** Normalize linear sum by total weight and encode back to 8-bit sRGB RGB24. */
  resolve(out?: Uint8Array): Uint8Array {
    if (!(this.totalWeight > 0)) {
      throw new Error('线性光累加器尚未写入任何子帧');
    }
    const dst = out ?? new Uint8Array(this.byteLength);
    if (dst.length !== this.byteLength) {
      throw new Error(`输出缓冲字节长度不匹配：期望 ${this.byteLength}，实测 ${dst.length}`);
    }
    const invWeight = 1 / this.totalWeight;
    const sum = this.sum;
    const l2s = LINEAR_TO_SRGB_LUT;
    const maxIdx = LINEAR_LUT_MAX_INDEX;
    const n = this.byteLength;
    for (let i = 0; i < n; i++) {
      const lin = sum[i]! * invWeight;
      if (!(lin > 0)) {
        dst[i] = 0;
      } else if (lin >= 1) {
        dst[i] = 255;
      } else {
        dst[i] = l2s[(lin * maxIdx + 0.5) | 0]!;
      }
    }
    return dst;
  }
}

/**
 * Accumulate N 8-bit RGB24 sub-frames in linear light (IEC 61966-2-1) and convert
 * the weighted average back to 8-bit sRGB.
 */
export function accumulateLinearRgb(
  frames: readonly Uint8Array[],
  weights?: readonly number[],
  out?: Uint8Array,
): Uint8Array {
  if (frames.length === 0) throw new Error('线性光累加至少需要 1 个子帧');
  const byteLength = frames[0]!.length;
  if (byteLength === 0 || byteLength % 3 !== 0) {
    throw new Error(`无效的 RGB24 帧字节长度：${byteLength}`);
  }
  if (weights && weights.length !== frames.length) {
    throw new Error(`子帧权重数量（${weights.length}）与子帧数（${frames.length}）不一致`);
  }
  if (frames.length === 1 && !out) {
    return new Uint8Array(frames[0]!);
  }
  const acc = new LinearFrameAccumulator(byteLength / 3, 1);
  for (let i = 0; i < frames.length; i++) {
    acc.addFrame(frames[i]!, weights ? weights[i]! : 1);
  }
  return acc.resolve(out);
}
