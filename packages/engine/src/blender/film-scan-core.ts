import type { RgbFrame } from '../mediaprobe/rgb_frames';

export interface FlickerFrame {
  frame: number;
  mad: number;
  mean_luma: number;
  luma_acceleration: number;
  reasons: string[];
}

export interface FlickerAnalysis {
  frames: FlickerFrame[];
  median_mad: number;
  threshold: number;
  suspicious_frames: number[];
}

function rounded(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function meanLuma(rgb: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < rgb.length; i += 3) sum += 0.2126 * rgb[i]! + 0.7152 * rgb[i + 1]! + 0.0722 * rgb[i + 2]!;
  return sum / (rgb.length / 3);
}

function adjacentMad(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length) throw new Error('闪烁扫描要求一致的 RGB 帧尺寸');
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i]! - b[i]!);
  return sum / a.length;
}

/** Streaming adjacent-frame RGB MAD and Rec.709 luma; no frame buffers beyond the previous frame. */
export class FilmFlickerAccumulator {
  private previous?: RgbFrame;
  private readonly values: Array<{ frame: number; mad: number; luma: number }> = [];

  constructor(
    readonly madMult = 4,
    readonly lumaThreshold = 12,
  ) {
    if (!Number.isFinite(madMult) || madMult <= 0) throw new Error('madMult 必须为正数');
    if (!Number.isFinite(lumaThreshold) || lumaThreshold < 0) throw new Error('lumaThreshold 不能为负数');
  }

  push(frame: RgbFrame): void {
    const luma = meanLuma(frame.rgb);
    const mad = this.previous ? adjacentMad(this.previous.rgb, frame.rgb) : 0;
    this.values.push({ frame: frame.frame, mad, luma });
    this.previous = { ...frame, rgb: frame.rgb.slice() };
  }

  finish(): FlickerAnalysis {
    const mads = this.values
      .slice(1)
      .map((item) => item.mad)
      .sort((a, b) => a - b);
    const medianMad =
      mads.length === 0
        ? 0
        : mads.length % 2
          ? mads[(mads.length - 1) / 2]!
          : (mads[mads.length / 2 - 1]! + mads[mads.length / 2]!) / 2;
    const threshold = this.madMult * medianMad + 4;
    const frames = this.values.map((item, index) => {
      const before = this.values[index - 1];
      const after = this.values[index + 1];
      const acceleration = before && after ? Math.abs(before.luma - 2 * item.luma + after.luma) : 0;
      const reasons: string[] = [];
      if (index > 0 && item.mad > threshold) reasons.push('rgb_mad');
      if (acceleration > this.lumaThreshold) reasons.push('luma_acceleration');
      return {
        frame: item.frame,
        mad: rounded(item.mad),
        mean_luma: rounded(item.luma),
        luma_acceleration: rounded(acceleration),
        reasons,
      };
    });
    return {
      frames,
      median_mad: rounded(medianMad),
      threshold: rounded(threshold),
      suspicious_frames: frames.filter((frame) => frame.reasons.length > 0).map((frame) => frame.frame),
    };
  }
}

export function analyzeFlickerFrames(frames: readonly RgbFrame[], madMult = 4, lumaThreshold = 12): FlickerAnalysis {
  const accumulator = new FilmFlickerAccumulator(madMult, lumaThreshold);
  for (const frame of frames) accumulator.push(frame);
  return accumulator.finish();
}
