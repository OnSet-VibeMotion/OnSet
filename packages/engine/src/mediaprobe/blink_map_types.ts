/**
 * blink_map 时序频闪与亮度/色度突变探针的数据结构与默认阈值常量。
 */

export const BlinkMapSchemaVersion = 1;
export const DefaultBlinkScanWidth = 160;
export const DefaultSpikeDeltaThreshold = 38;
export const DefaultChromaSpikeThreshold = 36;
export const DefaultReturnTolerance = 18;
export const DefaultReturnMadTolerance = 24;
export const DefaultWhiteFlashLuma = 215;
export const DefaultBlackFlashLuma = 22;
export const DefaultFlickerStepThreshold = 18;
export const DefaultFlickerWindowFrames = 8;
export const DefaultMinAlternations = 3;
export const DefaultFailScoreThreshold = 15;

export type BlinkEventKind =
  | 'single_frame_white_flash'
  | 'single_frame_black_flash'
  | 'two_frame_flash'
  | 'alternating_flicker'
  | 'temporal_pop';

export interface BlinkMapEvent {
  kind: BlinkEventKind;
  start_frame: number;
  end_frame: number;
  peak_frame: number;
  peak_delta: number;
  chroma_delta: number;
  peak_luma: number;
  duration_frames: number;
  message: string;
}

export interface BlinkMapSummary {
  passed: boolean;
  maxDelta: number;
  maxLumaDelta: number;
  maxChromaDelta: number;
  flickerFramesCount: number;
  flickerScore: number;
  eventCount: number;
  summary: string;
}

export interface BlinkMapReport {
  schema_version: number;
  path: string;
  video_sha256?: string;
  fps: number;
  total_frames: number;
  scan_width: number;
  scan_height: number;
  maxDelta: number;
  maxLumaDelta: number;
  maxChromaDelta: number;
  flickerFrames: number[];
  flickerScore: number;
  passed: boolean;
  events: BlinkMapEvent[];
  summary: string;
  contactStripPath?: string;
  reportPath?: string;
}

export interface BlinkAnalyzerConfig {
  width: number;
  height: number;
  fps: number;
  knownCutFrames?: readonly number[];
  spikeDeltaThreshold?: number;
  chromaSpikeThreshold?: number;
  returnTolerance?: number;
  returnMadTolerance?: number;
  whiteFlashLuma?: number;
  blackFlashLuma?: number;
  flickerStepThreshold?: number;
  flickerWindowFrames?: number;
  minAlternations?: number;
  failScoreThreshold?: number;
}

export function summarizeBlinkMap(report: BlinkMapReport): BlinkMapSummary {
  return {
    passed: report.passed,
    maxDelta: report.maxDelta,
    maxLumaDelta: report.maxLumaDelta,
    maxChromaDelta: report.maxChromaDelta,
    flickerFramesCount: report.flickerFrames.length,
    flickerScore: report.flickerScore,
    eventCount: report.events.length,
    summary: report.summary,
  };
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function rgbMeanStats(
  buf: Uint8Array,
  offset: number,
  pixelCount: number,
): { y: number; cb: number; cr: number } {
  let sumY = 0;
  let sumCb = 0;
  let sumCr = 0;
  const end = offset + pixelCount * 3;
  for (let i = offset; i < end; i += 3) {
    const r = buf[i]!;
    const g = buf[i + 1]!;
    const b = buf[i + 2]!;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    sumY += y;
    sumCb += b - y;
    sumCr += r - y;
  }
  const denom = Math.max(1, pixelCount);
  return { y: sumY / denom, cb: sumCb / denom, cr: sumCr / denom };
}

export function rgbMAD(a: Uint8Array, b: Uint8Array, bOffset: number, byteLen: number): number {
  let sum = 0;
  for (let i = 0; i < byteLen; i++) {
    sum += Math.abs(a[i]! - b[bOffset + i]!);
  }
  return sum / Math.max(1, byteLen);
}
