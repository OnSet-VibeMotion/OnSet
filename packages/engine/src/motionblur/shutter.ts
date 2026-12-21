/**
 * Physical shutter-angle temporal window math & adaptive inter-frame luma MAD
 * velocity gating for clean-room motion blur rendering.
 */

export type MotionBlurMode = 'off' | 'auto' | '4x' | '8x';
export type ShutterAlignment = 'centered' | 'trailing';

/** Standard cinema 180-degree shutter (exposure = 0.5 / fps). */
export const DefaultShutterAngle = 180;
/** Default inter-frame downscaled luma MAD threshold (0..255) for mode='auto'. */
export const DefaultAutoMadThreshold = 2.5;
/** Default downscaled grid width for cheap adaptive velocity gating. */
export const DefaultAutoGateWidth = 160;

export const MotionBlurModes: readonly MotionBlurMode[] = ['off', 'auto', '4x', '8x'];

export interface MotionBlurConfig {
  mode: MotionBlurMode;
  /** Shutter angle in degrees (0, 360], default 180 (exposure = 0.5 / fps). */
  shutterAngle?: number;
  /** Temporal alignment around nominal frame timestamp t: 'centered' (default) or 'trailing'. */
  alignment?: ShutterAlignment;
  /** Sub-frame sample count (defaults: off -> 1, auto/4x -> 4, 8x -> 8). */
  samples?: number;
  /** Inter-frame downscaled luma MAD threshold (0..255) for mode='auto', default 2.5. */
  madThreshold?: number;
}

export interface ResolvedMotionBlurConfig {
  mode: MotionBlurMode;
  shutterAngle: number;
  alignment: ShutterAlignment;
  samples: number;
  madThreshold: number;
}

export interface DownscaledLumaGrid {
  width: number;
  height: number;
  luma: Uint8Array;
}

export interface VelocityGateDecision {
  triggered: boolean;
  mad: number;
  prevMad: number;
  nextMad: number;
}

/** Parse and validate a motion blur mode string ('off' | 'auto' | '4x' | '8x'). */
export function parseMotionBlurMode(raw: string): MotionBlurMode {
  const normalized = raw.trim().toLowerCase();
  if (normalized === '' || normalized === 'off') return 'off';
  if (normalized === 'auto' || normalized === '4x' || normalized === '8x') return normalized;
  throw new Error(`无效的 motion_blur 模式：${raw}（可选值：off | auto | 4x | 8x）`);
}

/** Validate shutter angle in degrees: must be finite and within (0, 360]. */
export function validateShutterAngle(angle: number): number {
  if (!Number.isFinite(angle) || angle <= 0 || angle > 360) {
    throw new Error(`无效的 shutter_angle：${angle}（必须是 (0, 360] 之间的有限数字，缺省 180）`);
  }
  return angle;
}

/** Resolve partial motion blur config into validated concrete parameters. */
export function resolveMotionBlurConfig(input?: Partial<MotionBlurConfig>): ResolvedMotionBlurConfig {
  const mode = input?.mode ? parseMotionBlurMode(input.mode) : 'off';
  const shutterAngle = validateShutterAngle(input?.shutterAngle ?? DefaultShutterAngle);
  const alignment: ShutterAlignment = input?.alignment === 'trailing' ? 'trailing' : 'centered';
  const defaultSamples = mode === 'off' ? 1 : mode === '8x' ? 8 : 4;
  const samples = input?.samples ?? defaultSamples;
  if (!Number.isSafeInteger(samples) || samples < 1 || samples > 32) {
    throw new Error(`无效的 motion_blur 子采样数：${samples}（必须是 1..32 的整数）`);
  }
  const madThreshold = input?.madThreshold ?? DefaultAutoMadThreshold;
  if (!Number.isFinite(madThreshold) || madThreshold < 0 || madThreshold > 255) {
    throw new Error(`无效的自适应运动阈值 madThreshold：${madThreshold}（必须是 0..255 的有限数字）`);
  }
  return {
    mode,
    shutterAngle,
    alignment,
    samples: mode === 'off' ? 1 : samples,
    madThreshold,
  };
}

/**
 * Compute deterministic stratified midpoint sub-frame timestamps (seconds) for
 * physical box-shutter integration on frame `frameIndex`.
 *
 * - Exposure duration: `E = (shutterAngle / 360) / fps`
 * - Centered window: `[t - E/2, t + E/2]` (default 180° -> `[t - 0.25/fps, t + 0.25/fps]`)
 * - Trailing window: `[t - E, t]`
 * - Timestamps are clamped into `[0, maxTime]` to remain strictly within scene bounds.
 */
export function shutterSampleTimes(
  frameIndex: number,
  fps: number,
  totalFrames: number,
  opts: { shutterAngle?: number; samples?: number; alignment?: ShutterAlignment } = {},
): number[] {
  if (!Number.isFinite(fps) || fps <= 0) throw new Error(`无效帧率：${fps}`);
  if (!Number.isSafeInteger(totalFrames) || totalFrames < 1) throw new Error(`无效总帧数：${totalFrames}`);
  if (!Number.isSafeInteger(frameIndex) || frameIndex < 0 || frameIndex >= totalFrames) {
    throw new Error(`帧号越界：${frameIndex}（有效范围 0..${totalFrames - 1}）`);
  }
  const shutterAngle = validateShutterAngle(opts.shutterAngle ?? DefaultShutterAngle);
  const samples = opts.samples ?? 4;
  if (!Number.isSafeInteger(samples) || samples < 1) throw new Error(`无效子采样数：${samples}`);
  const alignment: ShutterAlignment = opts.alignment === 'trailing' ? 'trailing' : 'centered';

  const t = frameIndex / fps;
  const maxTime = (totalFrames - 1) / fps;
  if (samples === 1) return [Math.max(0, Math.min(maxTime, t))];

  const exposure = shutterAngle / 360 / fps;
  const start = alignment === 'trailing' ? t - exposure : t - exposure * 0.5;
  const times: number[] = [];
  for (let k = 0; k < samples; k++) {
    const raw = start + ((k + 0.5) / samples) * exposure;
    times.push(Math.max(0, Math.min(maxTime, raw)));
  }
  return times;
}

/**
 * Downsample an RGB24 frame directly into a compact Rec.709 luma grid for
 * fast inter-frame motion gating. Uses nearest-center sampling for O(targetW*targetH) speed.
 */
export function downsampleLumaGrid(
  rgb: Uint8Array,
  width: number,
  height: number,
  targetWidth = DefaultAutoGateWidth,
): DownscaledLumaGrid {
  if (rgb.length !== width * height * 3) {
    throw new Error(`RGB 缓冲尺寸不匹配：期望 ${width * height * 3}，实测 ${rgb.length}`);
  }
  const dstW = Math.max(8, Math.min(width, Math.trunc(targetWidth)));
  const dstH = Math.max(8, Math.min(height, Math.max(8, Math.round((dstW * height) / Math.max(1, width)))));
  const luma = new Uint8Array(dstW * dstH);
  const stepX = width / dstW;
  const stepY = height / dstH;
  let out = 0;
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(height - 1, Math.floor((y + 0.5) * stepY));
    const rowOff = sy * width * 3;
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(width - 1, Math.floor((x + 0.5) * stepX));
      const idx = rowOff + sx * 3;
      const r = rgb[idx]!;
      const g = rgb[idx + 1]!;
      const b = rgb[idx + 2]!;
      luma[out++] = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
    }
  }
  return { width: dstW, height: dstH, luma };
}

/** Compute Mean Absolute Difference (0..255) between two equal-sized luma grids. */
export function lumaGridMad(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length) throw new Error(`亮度网格长度不匹配：${a.length} vs ${b.length}`);
  if (a.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += Math.abs(a[i]! - b[i]!);
  }
  return sum / a.length;
}

/**
 * Adaptive velocity gate for frame `i` using downscaled luma grids of `[i-1, i, i+1]`.
 * Only frames with `max(MAD(i-1, i), MAD(i, i+1)) >= threshold` trigger multi-sample
 * linear-light shutter supersampling; static/slow frames stay at 1 sample/frame.
 */
export function shouldSupersampleFrame(
  prevLuma: Uint8Array | null,
  currLuma: Uint8Array,
  nextLuma: Uint8Array | null,
  threshold = DefaultAutoMadThreshold,
): VelocityGateDecision {
  const prevMad = prevLuma ? lumaGridMad(prevLuma, currLuma) : 0;
  const nextMad = nextLuma ? lumaGridMad(currLuma, nextLuma) : 0;
  const mad = Math.max(prevMad, nextMad);
  return { triggered: mad >= threshold, mad, prevMad, nextMad };
}
