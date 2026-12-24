import { goRound } from '../gofmt';
import { decodeRgbFrames, type RgbFrame } from '../mediaprobe/rgb_frames';
import type { Toolchain } from '../mediaprobe/toolchain';
import type { Direction, MimicTransition, SeamType } from './types';

export interface FrameMetric {
  frame: number;
  mad: number;
  histogram: number;
  tile: number;
  luma: number;
  driftX: number;
  driftY: number;
  bands: [number, number, number];
  letterbox: boolean;
}

export interface VideoScan {
  width: number;
  height: number;
  metrics: FrameMetric[];
  paletteFrames: RgbFrame[];
}

export interface ScanOptions {
  sensitivity: number;
  scanWidth?: number;
  maxPaletteFrames?: number;
  signal?: AbortSignal;
}

export function floor6(value: number): number {
  return Math.floor((value + 1e-10) * 1e6) / 1e6 + 0;
}

export function frameSeconds(frame: number, fps: number): number {
  return floor6(frame / fps);
}

function rounded6(value: number): number {
  return goRound(value * 1e6) / 1e6 + 0;
}

function histogramOf(luma: Uint8Array): number[] {
  const bins = new Array<number>(16).fill(0);
  for (const value of luma) bins[Math.min(15, value >> 4)]!++;
  return bins.map((n) => n / luma.length);
}

function bandInk(luma: Uint8Array, width: number, height: number): [number, number, number] {
  const sums = [0, 0, 0];
  const counts = [0, 0, 0];
  for (let y = 0; y < height; y++) {
    const band = Math.min(2, Math.floor((y * 3) / height));
    for (let x = 1; x < width; x++) {
      const i = y * width + x;
      if (Math.abs(luma[i]! - luma[i - 1]!) > 24) sums[band]!++;
      counts[band]!++;
    }
  }
  return sums.map((sum, i) => sum / Math.max(1, counts[i]!)) as [number, number, number];
}

function hasLetterbox(luma: Uint8Array, width: number, height: number): boolean {
  const rows = Math.max(1, Math.floor(height * 0.06));
  const darkRows = (from: number, to: number): boolean => {
    let sum = 0;
    let square = 0;
    let count = 0;
    for (let y = from; y < to; y++) {
      for (let x = 0; x < width; x++) {
        const value = luma[y * width + x]!;
        sum += value;
        square += value * value;
        count++;
      }
    }
    const mean = sum / count;
    return mean < 12 && square / count - mean * mean < 16;
  };
  return darkRows(0, rows) && darkRows(height - rows, height);
}

function metricFor(frame: RgbFrame, previous: RgbFrame | undefined): FrameMetric {
  const { width, height, rgb } = frame;
  const pixels = width * height;
  const luma = new Uint8Array(pixels);
  const previousLuma = new Uint8Array(pixels);
  let lumaSum = 0;
  let mad = 0;
  let histogramDelta = 0;
  let tile = 0;
  let driftX = 0;
  let driftY = 0;
  let weight = 0;
  const tileSize = 4;
  const tileSums = new Array<number>(tileSize * tileSize).fill(0);
  for (let i = 0; i < pixels; i++) {
    const j = i * 3;
    const y = Math.floor(i / width);
    const x = i - y * width;
    luma[i] = Math.max(0, Math.min(255, goRound(rgb[j]! * 0.2126 + rgb[j + 1]! * 0.7152 + rgb[j + 2]! * 0.0722)));
    lumaSum += luma[i]!;
    if (previous) {
      const delta =
        (Math.abs(rgb[j]! - previous.rgb[j]!) +
          Math.abs(rgb[j + 1]! - previous.rgb[j + 1]!) +
          Math.abs(rgb[j + 2]! - previous.rgb[j + 2]!)) /
        3;
      mad += delta;
      previousLuma[i] = goRound(
        previous.rgb[j]! * 0.2126 + previous.rgb[j + 1]! * 0.7152 + previous.rgb[j + 2]! * 0.0722,
      );
      const lightDelta = luma[i]! - previousLuma[i]!;
      driftX += ((x / Math.max(1, width - 1)) * 2 - 1) * lightDelta;
      driftY += ((y / Math.max(1, height - 1)) * 2 - 1) * lightDelta;
      weight += Math.abs(lightDelta);
      tileSums[Math.floor((y * tileSize) / height) * tileSize + Math.floor((x * tileSize) / width)]! += delta;
    }
  }
  if (previous) {
    mad /= pixels * 255;
    const before = histogramOf(previousLuma);
    const after = histogramOf(luma);
    for (let i = 0; i < 16; i++) histogramDelta += Math.abs(after[i]! - before[i]!) * 0.5;
    const tilePixels = pixels / (tileSize * tileSize);
    const tiles = tileSums.map((sum) => sum / tilePixels / 255);
    const changed = tiles.filter((value) => value > 0.08).length / tiles.length;
    tile = Math.max(...tiles) * Math.sqrt(changed);
    driftX = weight > 0 ? driftX / weight : 0;
    driftY = weight > 0 ? driftY / weight : 0;
  }
  return {
    frame: frame.frame,
    mad: rounded6(mad),
    histogram: rounded6(histogramDelta),
    tile: rounded6(tile),
    luma: rounded6(lumaSum / pixels / 255),
    driftX: rounded6(driftX),
    driftY: rounded6(driftY),
    bands: bandInk(luma, width, height).map(rounded6) as [number, number, number],
    letterbox: hasLetterbox(luma, width, height),
  };
}

export async function scanVideo(
  t: Toolchain,
  video: string,
  sourceWidth: number,
  sourceHeight: number,
  frameCount: number,
  options: ScanOptions,
): Promise<VideoScan> {
  const width = Math.max(32, goRound((options.scanWidth ?? 96) / 2) * 2);
  const height = Math.max(32, goRound((sourceHeight * width) / sourceWidth / 2) * 2);
  const sampleStride = Math.max(1, Math.ceil(frameCount / (options.maxPaletteFrames ?? 48)));
  const metrics: FrameMetric[] = [];
  const paletteFrames: RgbFrame[] = [];
  let previous: RgbFrame | undefined;
  await decodeRgbFrames(
    t,
    video,
    width,
    height,
    (frame) => {
      metrics.push(metricFor(frame, previous));
      if (frame.frame % sampleStride === 0 || frame.frame === frameCount - 1) {
        paletteFrames.push({ ...frame, rgb: frame.rgb.slice() });
      }
      previous = { ...frame, rgb: frame.rgb.slice() };
      options.signal?.throwIfAborted();
    },
    options.signal,
  );
  return { width, height, metrics, paletteFrames };
}

export function cutScore(metric: FrameMetric, sensitivity: number): number {
  const hard = 0.34 - sensitivity * 0.22;
  const histogram = 0.45 - sensitivity * 0.3;
  const tile = 0.2 - sensitivity * 0.13;
  return Math.max(metric.mad / hard, metric.histogram / histogram, metric.tile / tile);
}

function seamType(metrics: FrameMetric[], index: number, score: number): Exclude<SeamType, 'none'> {
  const current = metrics[index]!;
  const previous = metrics[index - 1]!;
  const before = metrics[index - 2];
  const next = metrics[index + 1];
  const brightFlash = current.luma > 0.92 && previous.luma < 0.72 && next !== undefined && next.luma < 0.72;
  const priorFlash = previous.luma > 0.92 && before !== undefined && before.luma < 0.72 && current.luma < 0.72;
  if (brightFlash || priorFlash) return 'flash_cut';
  const recent = metrics.slice(Math.max(1, index - 3), index);
  const motion = recent.reduce((sum, m) => sum + m.mad, 0) / Math.max(1, recent.length);
  const drift = recent.reduce((sum, m) => sum + Math.abs(m.driftX), 0) / Math.max(1, recent.length);
  if (motion > 0.025 && drift > 0.04) return 'whip_or_motion_cut';
  if (recent.length >= 2 && recent.every((m) => m.mad > 0.008) && score < 1.5) return 'soft_dissolve';
  return 'hard_cut';
}

export function detectCuts(scan: VideoScan, fps: number, sensitivity: number, minShotSec = 0.4): MimicTransition[] {
  if (!(sensitivity >= 0 && sensitivity <= 1)) throw new Error('sensitivity 必须在 0..1 之间');
  const minimum = Math.max(1, goRound(minShotSec * fps));
  const cuts: MimicTransition[] = [];
  let lastCut = 0;
  for (let i = 1; i < scan.metrics.length; i++) {
    const metric = scan.metrics[i]!;
    const score = cutScore(metric, sensitivity);
    if (score < 1 || metric.frame - lastCut < minimum) continue;
    const next = scan.metrics[i + 1];
    if (next && cutScore(next, sensitivity) > score && next.frame - lastCut >= minimum) continue;
    cuts.push({
      atFrame: metric.frame,
      atSec: frameSeconds(metric.frame, fps),
      type: seamType(scan.metrics, i, score),
      score: rounded6(score),
      seamSheetPath: '',
    });
    lastCut = metric.frame;
  }
  return cuts;
}

export function directionOf(x: number, y: number): Direction {
  if (Math.hypot(x, y) < 0.015) return 'static';
  if (Math.abs(x) > Math.abs(y) * 1.4) return x > 0 ? 'right' : 'left';
  if (Math.abs(y) > Math.abs(x) * 1.4) return y > 0 ? 'down' : 'up';
  return 'mixed';
}
