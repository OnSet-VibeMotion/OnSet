/**
 * Streaming FFmpeg X-T slit-scan runner & in-memory temporal analysis facade.
 *
 * Inspired by NVIDIA NVlabs/nanolize (harness/kit/qc/temporal.py), Apache-2.0.
 * Follows docs/dev/media-checks.md: all FFmpeg / ffprobe calls live in packages/engine/src/mediaprobe.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { compareBytes } from '../gojson';
import { drawTileBadge } from './bitmap_badge';
import { encodeRgbImageToJpeg } from './layer_media';
import { encodePngRgb, type RgbImage } from './png_codec';
import { decodeRgbFrames } from './rgb_frames';
import type { Toolchain } from './toolchain';
import {
  analyzeRun,
  computeMonotoneSafeSwingGrid,
  DefaultXtFlickerCodes,
  DefaultXtGridCols,
  DefaultXtGridRows,
  DefaultXtPopCodes,
  DefaultXtScanWidth,
  emptyRun,
  meanEv,
  regionMeans,
  type XtSlitScanOptions,
  type XtSlitScanReport,
  type XtTemporalFinding,
} from './xt_slitscan_core';

export * from './xt_slitscan_core';

function fillRect(img: RgbImage, x0: number, y0: number, w: number, h: number, r: number, g: number, b: number): void {
  for (let y = Math.max(0, y0); y < Math.min(img.height, y0 + h); y++) {
    for (let x = Math.max(0, x0); x < Math.min(img.width, x0 + w); x++) {
      const idx = (y * img.width + x) * 3;
      img.rgb[idx] = r;
      img.rgb[idx + 1] = g;
      img.rgb[idx + 2] = b;
    }
  }
}

/** Render 3-row (y = 25%, 50%, 75%) time-down X-T slit-scan RGB image with amber cut & red finding markers. */
export function renderXtSlitScanImage(
  scanlines: readonly Uint8Array[],
  frameWidth: number,
  opts: { cuts?: readonly number[]; flaggedFrames?: readonly number[] } = {},
): RgbImage {
  const count = scanlines.length;
  const scale = Math.max(1, Math.min(8, Math.floor(240 / Math.max(1, count))));
  const headerH = 32;
  const marginLeft = 56;
  const gutter = 12;
  const width = Math.max(420, marginLeft + frameWidth * 3 + gutter * 2 + 8);
  const height = headerH + Math.max(1, count) * scale + 8;
  const img: RgbImage = { width, height, rgb: new Uint8Array(width * height * 3) };
  fillRect(img, 0, 0, width, height, 0x1c, 0x1e, 0x24);
  drawTileBadge(img, 4, 4, width - 8, headerH - 4, 'X-T SLITSCAN Y=25% 50% 75% AMBER=CUT RED=POP');

  const cutSet = new Set(opts.cuts ?? []);
  const flagSet = new Set(opts.flaggedFrames ?? []);
  const labelEvery = Math.max(1, Math.ceil(16 / scale));
  for (let f = 0; f < count; f++) {
    const y0 = headerH + f * scale;
    const line = scanlines[f]!;
    if (cutSet.has(f)) fillRect(img, 42, y0, 10, scale, 0xf5, 0x9e, 0x0b);
    else if (flagSet.has(f)) fillRect(img, 42, y0, 10, scale, 0xef, 0x44, 0x44);
    if (f === 0 || f % labelEvery === 0) {
      drawTileBadge(img, 2, Math.max(headerH, y0 - 2), 38, Math.min(18, height - y0), `F${f}`);
    }
    for (let s = 0; s < scale; s++) {
      for (let k = 0; k < 3; k++) {
        const dstX = marginLeft + k * (frameWidth + gutter);
        const srcOff = k * frameWidth * 3;
        img.rgb.set(line.subarray(srcOff, srcOff + frameWidth * 3), ((y0 + s) * width + dstX) * 3);
      }
      if (cutSet.has(f) && s === 0) {
        for (let k = 0; k < 3; k++) {
          fillRect(img, marginLeft + k * (frameWidth + gutter), y0, Math.min(8, frameWidth), 1, 0xf5, 0x9e, 0x0b);
        }
      }
    }
  }
  return img;
}

export class XtAccumulator {
  private readonly rows: number;
  private readonly cols: number;
  private readonly cells: number;
  readonly scanlines: Uint8Array[] = [];
  readonly findings: XtTemporalFinding[] = [];
  private readonly cutSet: Set<number>;
  private run = emptyRun(0);
  private prev: Uint8Array | null = null;
  private prev2: Uint8Array | null = null;
  frameCount = 0;

  constructor(
    readonly width: number,
    readonly height: number,
    readonly opts: XtSlitScanOptions = {},
  ) {
    this.rows = Math.max(1, Math.min(height, opts.gridRows ?? DefaultXtGridRows));
    this.cols = Math.max(1, Math.min(width, opts.gridCols ?? DefaultXtGridCols));
    this.cells = this.rows * this.cols;
    this.cutSet = new Set((opts.cuts ?? []).filter((c) => Number.isSafeInteger(c) && c > 0));
  }

  push(rgb: Uint8Array): void {
    const f = this.frameCount++;
    const line = new Uint8Array(this.width * 3 * 3);
    const ys = [Math.floor(this.height * 0.25), Math.floor(this.height * 0.5), Math.floor(this.height * 0.75)];
    for (let k = 0; k < 3; k++) {
      const yOff = ys[k]! * this.width * 3;
      line.set(rgb.subarray(yOff, yOff + this.width * 3), k * this.width * 3);
    }
    this.scanlines.push(line);
    if (this.cutSet.has(f) && this.run.evs.length > 0) {
      analyzeRun(
        this.run,
        this.cells,
        this.opts.popCodes ?? DefaultXtPopCodes,
        this.opts.flickerCodes ?? DefaultXtFlickerCodes,
        this.findings,
      );
      this.run = emptyRun(f);
      this.prev = null;
      this.prev2 = null;
    }
    const copy = new Uint8Array(rgb);
    this.run.evs.push(meanEv(copy));
    if (this.prev) {
      const signed = new Float32Array(copy.length);
      const absDiff = new Float32Array(copy.length);
      for (let i = 0; i < copy.length; i++) {
        const d = copy[i]! - this.prev[i]!;
        signed[i] = d;
        absDiff[i] = Math.abs(d);
      }
      this.run.deltas.push(regionMeans(signed, this.width, this.height, this.rows, this.cols));
      this.run.changes.push(regionMeans(absDiff, this.width, this.height, this.rows, this.cols));
    }
    if (this.prev2 && this.prev) {
      this.run.swings.push(
        computeMonotoneSafeSwingGrid(this.prev2, this.prev, copy, this.width, this.height, this.rows, this.cols),
      );
      const across = new Float32Array(copy.length);
      for (let i = 0; i < copy.length; i++) across[i] = Math.abs(copy[i]! - this.prev2[i]!);
      const am = regionMeans(across, this.width, this.height, this.rows, this.cols);
      const collapsed = new Float32Array(this.cells);
      for (let c = 0; c < this.cells; c++) collapsed[c] = Math.max(am[c * 3]!, am[c * 3 + 1]!, am[c * 3 + 2]!);
      this.run.acrossMax.push(collapsed);
    }
    this.prev2 = this.prev;
    this.prev = copy;
  }

  finish(): XtSlitScanReport {
    analyzeRun(
      this.run,
      this.cells,
      this.opts.popCodes ?? DefaultXtPopCodes,
      this.opts.flickerCodes ?? DefaultXtFlickerCodes,
      this.findings,
    );
    this.findings.sort((a, b) => a.peak_frame - b.peak_frame || a.kind.localeCompare(b.kind));
    const pop = [...new Set(this.findings.filter((f) => f.kind === 'pop').map((f) => f.peak_frame))].sort(
      (a, b) => a - b,
    );
    const pump = [...new Set(this.findings.filter((f) => f.kind === 'pump').map((f) => f.peak_frame))].sort(
      (a, b) => a - b,
    );
    const flick = [...new Set(this.findings.filter((f) => f.kind === 'flicker').map((f) => f.peak_frame))].sort(
      (a, b) => a - b,
    );
    return {
      ok: true,
      frame_count: this.frameCount,
      scan_width: this.width,
      scan_height: this.height,
      cuts: [...this.cutSet].filter((c) => c < this.frameCount).sort((a, b) => a - b),
      pop_frames: pop,
      pump_frames: pump,
      flicker_frames: flick,
      flagged_frames: [...new Set([...pop, ...pump, ...flick])].sort((a, b) => a - b),
      findings: this.findings,
    };
  }
}

/** Pure in-memory temporal analysis + optional slit-scan image builder for unit tests. */
export function analyzeXtSlitScanFrames(
  frames: readonly RgbImage[],
  opts: XtSlitScanOptions = {},
): { report: XtSlitScanReport; image: RgbImage | null } {
  if (frames.length === 0) {
    return {
      report: {
        ok: true,
        frame_count: 0,
        scan_width: 0,
        scan_height: 0,
        cuts: [],
        pop_frames: [],
        pump_frames: [],
        flicker_frames: [],
        flagged_frames: [],
        findings: [],
      },
      image: null,
    };
  }
  const { width, height } = frames[0]!;
  const acc = new XtAccumulator(width, height, opts);
  for (const frame of frames) {
    if (frame.width !== width || frame.height !== height) throw new Error('所有分析帧尺寸必须一致');
    acc.push(frame.rgb);
  }
  const report = acc.finish();
  const image = renderXtSlitScanImage(acc.scanlines, width, {
    cuts: report.cuts,
    flaggedFrames: report.flagged_frames,
  });
  return { report, image };
}

/** Stream a video file or PNG sequence directory through FFmpeg and optionally write `xt.jpg` / `xt.png`. */
export async function runXtSlitScan(
  t: Toolchain,
  inputPath: string,
  opts: XtSlitScanOptions = {},
): Promise<XtSlitScanReport> {
  const abs = path.resolve(inputPath);
  if (!fs.existsSync(abs)) throw new Error(`输入不存在：${abs}`);
  const isDir = fs.statSync(abs).isDirectory();
  const tmp = isDir ? fs.mkdtempSync(path.join(os.tmpdir(), 'onset-xt-scan-')) : '';
  try {
    let source = abs;
    if (isDir) {
      const files = fs
        .readdirSync(abs)
        .filter((n) => n.toLowerCase().endsWith('.png'))
        .sort(compareBytes);
      if (files.length === 0) throw new Error('PNG 序列目录为空');
      const seqDir = path.join(tmp, 'seq');
      fs.mkdirSync(seqDir);
      files.forEach((name, idx) => {
        const src = fs.realpathSync(path.join(abs, name));
        const dst = path.join(seqDir, `${String(idx + 1).padStart(6, '0')}.png`);
        try {
          fs.linkSync(src, dst);
        } catch {
          fs.copyFileSync(src, dst);
        }
      });
      source = path.join(seqDir, '%06d.png');
    }
    const media = t.probe(isDir ? path.join(tmp, 'seq', '000001.png') : source);
    if (!media.video) throw new Error(`输入不包含视频流：${abs}`);
    const scanW = Math.max(8, Math.min(media.video.width_px, opts.scanWidth ?? DefaultXtScanWidth));
    const rawH = Math.max(8, Math.round((scanW * media.video.height_px) / media.video.width_px));
    const scanH = rawH % 2 === 0 ? rawH : rawH + 1;

    const acc = new XtAccumulator(scanW, scanH, opts);
    await decodeRgbFrames(t, source, scanW, scanH, (frame) => acc.push(frame.rgb), opts.signal);
    const report = acc.finish();
    if (opts.xtPath) {
      const xtOut = path.resolve(opts.xtPath);
      fs.mkdirSync(path.dirname(xtOut), { recursive: true });
      const image = renderXtSlitScanImage(acc.scanlines, scanW, {
        cuts: report.cuts,
        flaggedFrames: report.flagged_frames,
      });
      const ext = path.extname(xtOut).toLowerCase();
      if (ext === '.jpg' || ext === '.jpeg') await encodeRgbImageToJpeg(t, image, xtOut, 2, opts.signal);
      else atomicWrite(xtOut, encodePngRgb(image), 0o644);
      report.xt_path = xtOut;
    }
    return report;
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
}
