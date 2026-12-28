/**
 * Pure-Node visual spectrogram sheet PNG renderer (zero Python/matplotlib/FFmpeg dependency).
 * Renders log-frequency 20Hz-20kHz STFT spectrogram, event/onset markers, stereo pan strip,
 * and RMS/peak/clipping annotations so vision-only agents can inspect audio visually.
 * Inspired by NVIDIA NVlabs/nanolize, Apache-2.0.
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { drawTileBadge } from '../mediaprobe/bitmap_badge';
import { encodePngRgb, type RgbImage } from '../mediaprobe/png_codec';
import { parsePcm16Wav, radix2FftInPlace } from './pcm_wav';
import { detectAudioOnsetsEnergy } from './sound_audit';

export interface SoundSheetEventMarker {
  time_s: number;
  matched?: boolean;
  expected_pan?: number;
  label?: string;
}

export interface RenderSoundSheetOptions {
  wav?: Buffer;
  left?: Float32Array | Float64Array;
  right?: Float32Array | Float64Array;
  mono?: Float32Array | Float64Array;
  sampleRate?: number;
  title?: string;
  width?: number;
  events?: readonly SoundSheetEventMarker[];
  onsetsSeconds?: readonly number[];
  loopLagSeconds?: number;
  floorDb?: number;
}

export interface SoundSheetRenderResult {
  png: Buffer;
  width: number;
  height: number;
  duration_s: number;
  sample_rate: number;
  peak_db: number;
  clipping_samples: number;
  onset_count: number;
}

const LO_HZ = 20;
const HI_HZ = 20_000;
const SPLIT_HZ = 400;
const SHORT_WIN = 2048;
const LONG_WIN = 4096;
const MARGIN_LEFT = 88;
const MARGIN_RIGHT = 12;
const HEADER_H = 24;
const TICK_H = 16;
const SPEC_H = 140;
const LEVEL_H = 44;
const PAN_H = 52;
const FOOTER_H = 24;
const GAP = 6;

const BG: [number, number, number] = [16, 16, 20];
const WHITE: [number, number, number] = [242, 242, 246];
const DIM: [number, number, number] = [56, 56, 64];
const RED: [number, number, number] = [255, 58, 58];
const MAGENTA: [number, number, number] = [255, 70, 255];
const CYAN: [number, number, number] = [40, 235, 255];
const YELLOW: [number, number, number] = [255, 218, 60];
const ORANGE: [number, number, number] = [255, 150, 50];
const RAMP: readonly [number, number, number][] = [
  [0, 0, 0],
  [22, 12, 78],
  [92, 22, 124],
  [182, 54, 92],
  [240, 122, 34],
  [250, 212, 70],
  [255, 255, 255],
];

function setPixel(img: RgbImage, x: number, y: number, color: readonly [number, number, number]): void {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  const i = (y * img.width + x) * 3;
  img.rgb[i] = color[0];
  img.rgb[i + 1] = color[1];
  img.rgb[i + 2] = color[2];
}

function fillRect(
  img: RgbImage,
  x0: number,
  y0: number,
  w: number,
  h: number,
  color: readonly [number, number, number],
): void {
  const xEnd = Math.min(img.width, x0 + w);
  const yEnd = Math.min(img.height, y0 + h);
  for (let y = Math.max(0, y0); y < yEnd; y++) {
    for (let x = Math.max(0, x0); x < xEnd; x++) setPixel(img, x, y, color);
  }
}

function drawVLine(img: RgbImage, x: number, y0: number, y1: number, color: readonly [number, number, number]): void {
  const a = Math.min(y0, y1);
  const b = Math.max(y0, y1);
  for (let y = a; y <= b; y++) setPixel(img, x, y, color);
}

function colorForDb(db: number, floorDb: number): [number, number, number] {
  const norm = Math.max(0, Math.min(1, (db - floorDb) / Math.max(1, -floorDb)));
  const scaled = norm * (RAMP.length - 1);
  const idx = Math.min(RAMP.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  const c0 = RAMP[idx]!;
  const c1 = RAMP[idx + 1]!;
  return [
    Math.round(c0[0] + (c1[0] - c0[0]) * frac),
    Math.round(c0[1] + (c1[1] - c0[1]) * frac),
    Math.round(c0[2] + (c1[2] - c0[2]) * frac),
  ];
}

function hannWindow(size: number): { win: Float64Array; scale: number } {
  const win = new Float64Array(size);
  let sum = 0;
  for (let i = 0; i < size; i++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1)));
    win[i] = w;
    sum += w;
  }
  return { win, scale: 2 / Math.max(1, sum) };
}

function extractAudio(options: RenderSoundSheetOptions): {
  left: Float64Array;
  right: Float64Array;
  mono: Float64Array;
  sampleRate: number;
} {
  if (options.wav) {
    const parsed = parsePcm16Wav(options.wav, 'sound-sheet');
    const left = new Float64Array(parsed.frames);
    const right = new Float64Array(parsed.frames);
    const mono = new Float64Array(parsed.frames);
    const srcL = parsed.channel_data[0]!;
    const srcR = parsed.channels >= 2 ? parsed.channel_data[1]! : srcL;
    for (let i = 0; i < parsed.frames; i++) {
      left[i] = srcL[i]! / 32768;
      right[i] = srcR[i]! / 32768;
      mono[i] = (left[i]! + right[i]!) * 0.5;
    }
    return { left, right, mono, sampleRate: parsed.sample_rate };
  }
  const sampleRate = options.sampleRate ?? 48_000;
  if (options.left && options.right) {
    const n = Math.min(options.left.length, options.right.length);
    const left = new Float64Array(n);
    const right = new Float64Array(n);
    const mono = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      left[i] = options.left[i]!;
      right[i] = options.right[i]!;
      mono[i] = (left[i]! + right[i]!) * 0.5;
    }
    return { left, right, mono, sampleRate };
  }
  if (options.mono) {
    const mono = Float64Array.from(options.mono);
    return { left: new Float64Array(mono), right: new Float64Array(mono), mono, sampleRate };
  }
  throw new Error('renderSoundSheetPng 需要 wav、left/right 或 mono 输入');
}

function rowForHz(hz: number, rows: number): number {
  const r = Math.floor((Math.log(Math.max(LO_HZ, hz) / LO_HZ) / Math.log(HI_HZ / LO_HZ)) * rows);
  return rows - 1 - Math.max(0, Math.min(rows - 1, r));
}

export function renderSoundSheetPng(options: RenderSoundSheetOptions): SoundSheetRenderResult {
  const { left, right, mono, sampleRate } = extractAudio(options);
  const n = mono.length;
  if (n === 0) throw new Error('声音采样为空，无法生成声谱图');
  const plotW = Math.max(120, Math.min(1600, Math.trunc(options.width ?? 640)));
  const floorDb = options.floorDb ?? -90;
  const durationS = n / sampleRate;
  const width = MARGIN_LEFT + plotW + MARGIN_RIGHT;
  const tickY = HEADER_H;
  const specY = tickY + TICK_H;
  const levelY = specY + SPEC_H + GAP;
  const panY = levelY + LEVEL_H + GAP;
  const footY = panY + PAN_H + 4;
  const height = footY + FOOTER_H;
  const img: RgbImage = { width, height, rgb: new Uint8Array(width * height * 3) };
  fillRect(img, 0, 0, width, height, BG);

  let peakAbs = 0;
  let clippingSamples = 0;
  for (let i = 0; i < n; i++) {
    const mag = Math.max(Math.abs(left[i]!), Math.abs(right[i]!));
    if (mag > peakAbs) peakAbs = mag;
    if (mag >= 0.999) clippingSamples++;
  }
  const peakDb = peakAbs <= 1e-9 ? -120 : 20 * Math.log10(peakAbs);
  const colOf = (t: number) =>
    Math.max(0, Math.min(plotW - 1, Math.round((t / Math.max(1e-9, durationS)) * (plotW - 1))));

  // Precompute Hann windows and FFT scratch buffers.
  const shortH = hannWindow(SHORT_WIN);
  const longH = hannWindow(LONG_WIN);
  const sReal = new Float64Array(SHORT_WIN);
  const sImag = new Float64Array(SHORT_WIN);
  const lReal = new Float64Array(LONG_WIN);
  const lImag = new Float64Array(LONG_WIN);
  const sMag = new Float64Array(SHORT_WIN / 2 + 1);
  const lMag = new Float64Array(LONG_WIN / 2 + 1);
  const edges = new Float64Array(SPEC_H + 1);
  for (let r = 0; r <= SPEC_H; r++) edges[r] = LO_HZ * (HI_HZ / LO_HZ) ** (r / SPEC_H);

  // Compute contiguous overlapping STFT frames and max-pool per pixel column so short bursts never fall between gaps.
  const shortHop = SHORT_WIN >> 1;
  const longHop = LONG_WIN >> 1;
  const runFftMaxPool = (
    colStart: number,
    colEnd: number,
    winLen: number,
    hop: number,
    win: Float64Array,
    scale: number,
    re: Float64Array,
    im: Float64Array,
    magOut: Float64Array,
  ) => {
    magOut.fill(0);
    const evalFrame = (center: number) => {
      const half = winLen >> 1;
      for (let i = 0; i < winLen; i++) {
        const idx = center - half + i;
        re[i] = idx >= 0 && idx < n ? mono[idx]! * win[i]! : 0;
        im[i] = 0;
      }
      radix2FftInPlace(re, im);
      for (let b = 0; b <= half; b++) {
        const m = Math.hypot(re[b]!, im[b]!) * scale;
        if (m > magOut[b]!) magOut[b] = m;
      }
    };
    if (colEnd - colStart <= hop) {
      evalFrame(Math.floor((colStart + colEnd) / 2));
      return;
    }
    let lastCenter = colStart;
    for (let center = colStart; center < colEnd; center += hop) {
      evalFrame(center);
      lastCenter = center;
    }
    if (colEnd - 1 - lastCenter > hop >> 1) evalFrame(colEnd - 1);
  };
  for (let c = 0; c < plotW; c++) {
    const colStart = Math.floor((c * n) / plotW);
    const colEnd = Math.max(colStart + 1, Math.min(n, Math.floor(((c + 1) * n) / plotW)));
    runFftMaxPool(colStart, colEnd, SHORT_WIN, shortHop, shortH.win, shortH.scale, sReal, sImag, sMag);
    runFftMaxPool(colStart, colEnd, LONG_WIN, longHop, longH.win, longH.scale, lReal, lImag, lMag);
    for (let r = 0; r < SPEC_H; r++) {
      const useLong = edges[r + 1]! <= SPLIT_HZ;
      const winLen = useLong ? LONG_WIN : SHORT_WIN;
      const mag = useLong ? lMag : sMag;
      const a = Math.max(0, Math.min(mag.length - 1, Math.ceil((edges[r]! * winLen) / sampleRate)));
      const b = Math.max(0, Math.min(mag.length, Math.ceil((edges[r + 1]! * winLen) / sampleRate)));
      let val = 0;
      if (b > a) {
        for (let k = a; k < b; k++) if (mag[k]! > val) val = mag[k]!;
      } else {
        const kf = (Math.sqrt(edges[r]! * edges[r + 1]!) * winLen) / sampleRate;
        const idx = Math.max(0, Math.min(mag.length - 2, Math.floor(kf)));
        const frac = Math.max(0, Math.min(1, kf - idx));
        val = mag[idx]! * (1 - frac) + mag[idx + 1]! * frac;
      }
      const db = 20 * Math.log10(Math.max(val, 1e-6));
      setPixel(img, MARGIN_LEFT + c, specY + (SPEC_H - 1 - r), colorForDb(db, floorDb));
    }
  }

  // Frequency ticks on left margin.
  for (const [hz, label] of [
    [100, '100'],
    [1000, '1K'],
    [10000, '10K'],
  ] as const) {
    const py = specY + rowForHz(hz, SPEC_H);
    fillRect(img, MARGIN_LEFT - 5, py, 5, 1, WHITE);
    drawTileBadge(img, 4, py - 8, MARGIN_LEFT - 12, 18, label);
  }
  if (options.loopLagSeconds && options.loopLagSeconds > 0) {
    for (let k = 1; k * options.loopLagSeconds <= durationS && k <= 200; k++) {
      fillRect(img, MARGIN_LEFT + colOf(k * options.loopLagSeconds), specY + SPEC_H - 5, 2, 5, ORANGE);
    }
  }

  // Event & onset marker strip.
  fillRect(img, MARGIN_LEFT, tickY, plotW, TICK_H, [10, 10, 14]);
  for (const ev of options.events ?? []) {
    if (ev.time_s < 0 || ev.time_s > durationS) continue;
    fillRect(img, MARGIN_LEFT + colOf(ev.time_s), tickY + 1, 2, 6, ev.matched === false ? RED : WHITE);
  }
  const onsetsS =
    options.onsetsSeconds ?? detectAudioOnsetsEnergy(mono, sampleRate).map((sample) => sample / sampleRate);
  for (const t of onsetsS) {
    if (t < 0 || t > durationS) continue;
    fillRect(img, MARGIN_LEFT + colOf(t), tickY + 9, 2, 6, MAGENTA);
  }

  // Level & clipping strip + stereo pan strip.
  fillRect(img, MARGIN_LEFT, levelY, plotW, LEVEL_H, [8, 8, 12]);
  fillRect(img, MARGIN_LEFT, panY, plotW, PAN_H, [8, 8, 12]);
  fillRect(img, MARGIN_LEFT, panY + (PAN_H >> 1), plotW, 1, DIM);
  let prevRmsY = -1;
  let prevPanY = -1;
  for (let c = 0; c < plotW; c++) {
    const a = Math.floor((c * n) / plotW);
    const b = Math.max(a + 1, Math.min(n, Math.floor(((c + 1) * n) / plotW)));
    let eL = 0;
    let eR = 0;
    let pk = 0;
    let clipped = false;
    for (let i = a; i < b; i++) {
      eL += left[i]! * left[i]!;
      eR += right[i]! * right[i]!;
      const m = Math.max(Math.abs(left[i]!), Math.abs(right[i]!));
      if (m > pk) pk = m;
      if (m >= 0.999) clipped = true;
    }
    const rmsDb = 10 * Math.log10(Math.max((eL + eR) / (2 * (b - a)), 1e-12));
    const pkDb = 20 * Math.log10(Math.max(pk, 1e-6));
    const yRms = levelY + Math.round((1 - Math.max(0, Math.min(1, (rmsDb + 70) / 70))) * (LEVEL_H - 1));
    const yPk = levelY + Math.round((1 - Math.max(0, Math.min(1, (pkDb + 70) / 70))) * (LEVEL_H - 1));
    setPixel(img, MARGIN_LEFT + c, yPk, CYAN);
    if (prevRmsY >= 0) drawVLine(img, MARGIN_LEFT + c, prevRmsY, yRms, WHITE);
    else setPixel(img, MARGIN_LEFT + c, yRms, WHITE);
    prevRmsY = yRms;
    if (clipped) drawVLine(img, MARGIN_LEFT + c, levelY, levelY + LEVEL_H - 1, RED);
    if (eL + eR > 1e-7) {
      const pan = (eR - eL) / (eR + eL);
      const yP = panY + Math.round((1 - (pan + 1) * 0.5) * (PAN_H - 1));
      if (prevPanY >= 0) drawVLine(img, MARGIN_LEFT + c, prevPanY, yP, WHITE);
      else setPixel(img, MARGIN_LEFT + c, yP, WHITE);
      prevPanY = yP;
    }
  }
  for (const ev of options.events ?? []) {
    if (ev.expected_pan === undefined || ev.time_s < 0 || ev.time_s > durationS) continue;
    const cx = MARGIN_LEFT + colOf(ev.time_s);
    const cy = panY + Math.round((1 - (Math.max(-1, Math.min(1, ev.expected_pan)) + 1) * 0.5) * (PAN_H - 1));
    fillRect(img, cx - 2, cy - 2, 5, 5, YELLOW);
  }

  // Labels & footer time axis.
  const headerText = `${options.title ?? 'SOUND SHEET'} PK ${peakDb.toFixed(1)}DB CLIP ${clippingSamples}`;
  drawTileBadge(img, 2, 1, width - 4, HEADER_H - 2, headerText);
  drawTileBadge(img, 4, levelY + 2, MARGIN_LEFT - 8, 22, 'LVL/CLIP');
  drawTileBadge(img, 4, panY + 2, MARGIN_LEFT - 8, 22, 'PAN L-R');
  fillRect(img, MARGIN_LEFT, footY, plotW, 1, DIM);
  const stepS = [0.2, 0.5, 1, 2, 5, 10, 30, 60].find((s) => durationS / s <= 8) ?? 120;
  for (let t = 0; t <= durationS + 1e-6; t += stepS) {
    const cx = MARGIN_LEFT + colOf(Math.min(durationS, t));
    fillRect(img, cx, footY, 1, 4, WHITE);
    drawTileBadge(img, Math.max(0, cx - 12), footY + 4, 48, 18, `${Number(t.toFixed(1))}s`);
  }

  return {
    png: encodePngRgb(img),
    width,
    height,
    duration_s: Number(durationS.toFixed(4)),
    sample_rate: sampleRate,
    peak_db: Number(peakDb.toFixed(2)),
    clipping_samples: clippingSamples,
    onset_count: onsetsS.length,
  };
}

export function writeSoundSheetPng(outPath: string, options: RenderSoundSheetOptions): SoundSheetRenderResult {
  const result = renderSoundSheetPng(options);
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  atomicWrite(path.resolve(outPath), result.png, 0o644);
  return result;
}
