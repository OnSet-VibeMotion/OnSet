/**
 * FFmpeg single-pass rawvideo grayscale directional smear verification probe.
 *
 * All FFmpeg invocations remain centralized inside packages/engine/src/mediaprobe
 * with zero Python / OpenCV dependencies.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import { videoFPS } from './mediaprobe';
import { firstLine, runStream } from './run';
import { estimateDominantMotion, frameMad, measureDirectionalSmearRatio } from './smear_core';
import {
  DefaultSmearBlurredThreshold,
  DefaultSmearChangePixelThreshold,
  DefaultSmearEdgeMinGrad,
  DefaultSmearMinCoherence,
  DefaultSmearMinSpeedPx,
  DefaultSmearMotionMadThreshold,
  DefaultSmearScanWidth,
  DefaultSmearStrobingThreshold,
  type SmearAnalyzerConfig,
  type SmearFrameSample,
  type SmearFrameVerdict,
  type SmearOverallVerdict,
  SmearProbeSchemaVersion,
  type SmearReport,
} from './smear_types';
import type { Toolchain } from './toolchain';

export { estimateDominantMotion, measureDirectionalSmearRatio } from './smear_core';
export * from './smear_types';

export interface SmearProbeOptions extends Partial<Omit<SmearAnalyzerConfig, 'width' | 'height' | 'fps'>> {
  video: string;
  fps?: number;
  scanWidth?: number;
  outPath?: string;
  signal?: AbortSignal;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function medianOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) * 0.5;
}

function hashFileSha256(file: string): string | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, 'r');
    const hash = crypto.createHash('sha256');
    const buf = Buffer.allocUnsafe(1 << 20);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      hash.update(buf.subarray(0, n));
    }
    return hash.digest('hex');
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

function computeScanSize(srcW: number, srcH: number, targetW: number): { width: number; height: number } {
  const width = Math.max(32, Math.min(srcW, Math.trunc(targetW / 2) * 2));
  const rawH = Math.round((width * srcH) / Math.max(1, srcW));
  const height = Math.max(32, rawH % 2 === 0 ? rawH : rawH + 1);
  return { width, height };
}

/** O(1)-memory streaming directional smear analyzer over grayscale frames. */
export class SmearAccumulator {
  readonly width: number;
  readonly height: number;
  readonly frameBytes: number;
  readonly fps: number;
  private readonly motionMadThreshold: number;
  private readonly minSpeedPx: number;
  private readonly strobingThreshold: number;
  private readonly blurredThreshold: number;
  private readonly changePixelThreshold: number;
  private readonly edgeMinGrad: number;
  private readonly minCoherence: number;

  private prev: Uint8Array | null = null;
  private curr: Uint8Array | null = null;
  private frameCount = 0;
  private readonly samples: SmearFrameSample[] = [];

  constructor(cfg: SmearAnalyzerConfig) {
    this.width = cfg.width;
    this.height = cfg.height;
    this.frameBytes = cfg.width * cfg.height;
    this.fps = cfg.fps;
    this.motionMadThreshold = cfg.motionMadThreshold ?? DefaultSmearMotionMadThreshold;
    this.minSpeedPx = cfg.minSpeedPx ?? DefaultSmearMinSpeedPx;
    this.strobingThreshold = cfg.strobingThreshold ?? DefaultSmearStrobingThreshold;
    this.blurredThreshold = cfg.blurredThreshold ?? DefaultSmearBlurredThreshold;
    this.changePixelThreshold = cfg.changePixelThreshold ?? DefaultSmearChangePixelThreshold;
    this.edgeMinGrad = cfg.edgeMinGrad ?? DefaultSmearEdgeMinGrad;
    this.minCoherence = cfg.minCoherence ?? DefaultSmearMinCoherence;
  }

  pushFrame(buf: Uint8Array, offset = 0): void {
    const next = new Uint8Array(this.frameBytes);
    next.set(buf.subarray(offset, offset + this.frameBytes));
    const nextIdx = this.frameCount;
    this.frameCount++;
    if (this.prev && this.curr) this.evaluateCenter(nextIdx - 1, this.prev, this.curr, next);
    this.prev = this.curr;
    this.curr = next;
  }

  private evaluateCenter(frameIndex: number, prev: Uint8Array, curr: Uint8Array, next: Uint8Array): void {
    const mad = Math.max(frameMad(prev, curr), frameMad(curr, next));
    if (mad < this.motionMadThreshold) return;

    const estPrev = estimateDominantMotion(prev, curr, this.width, this.height);
    const estNext = estimateDominantMotion(curr, next, this.width, this.height);
    const motion =
      estPrev && estNext
        ? estPrev.coherence * estPrev.speedPx >= estNext.coherence * estNext.speedPx
          ? estPrev
          : estNext
        : (estPrev ?? estNext);
    if (!motion || motion.speedPx < this.minSpeedPx || motion.coherence < this.minCoherence) return;

    const smear = measureDirectionalSmearRatio(
      prev,
      curr,
      next,
      this.width,
      this.height,
      motion.dirX,
      motion.dirY,
      this.changePixelThreshold,
      this.edgeMinGrad,
    );
    if (!smear) return;

    const verdict: SmearFrameVerdict =
      smear.smearRatio >= this.strobingThreshold
        ? 'strobing'
        : smear.smearRatio < this.blurredThreshold
          ? 'blurred'
          : 'borderline';

    this.samples.push({
      frame: frameIndex,
      time_seconds: round4(frameIndex / this.fps),
      mad: round4(mad),
      motion_vx: round4(motion.vx),
      motion_vy: round4(motion.vy),
      motion_speed_px: round4(motion.speedPx),
      motion_angle_deg: round4(motion.angleDeg),
      coherence: round4(motion.coherence),
      changed_pixels: smear.changedPixels,
      along_energy: round4(smear.alongEnergy),
      cross_energy: round4(smear.crossEnergy),
      smear_ratio: round4(smear.smearRatio),
      verdict,
    });
  }

  finalize(meta: { path: string; videoSha256?: string }): SmearReport {
    const ratios = this.samples.map((s) => s.smear_ratio);
    const blurredFrames = this.samples.filter((s) => s.verdict === 'blurred').length;
    const borderlineFrames = this.samples.filter((s) => s.verdict === 'borderline').length;
    const strobingFrames = this.samples.filter((s) => s.verdict === 'strobing').length;
    const highCount = this.samples.length;

    const meanRatio = highCount > 0 ? round4(ratios.reduce((a, b) => a + b, 0) / highCount) : null;
    const medianRatio = highCount > 0 ? round4(medianOf(ratios)!) : null;
    let minVal = Number.POSITIVE_INFINITY;
    let maxVal = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < ratios.length; i++) {
      const r = ratios[i]!;
      if (r < minVal) minVal = r;
      if (r > maxVal) maxVal = r;
    }
    const minRatio = highCount > 0 ? round4(minVal) : null;
    const maxRatio = highCount > 0 ? round4(maxVal) : null;
    const meanSpeed = highCount > 0 ? round4(this.samples.reduce((a, s) => a + s.motion_speed_px, 0) / highCount) : 0;
    const strobingRatio = highCount > 0 ? round4(strobingFrames / highCount) : 0;

    let verdict: SmearOverallVerdict;
    let passed: boolean;
    if (highCount === 0) {
      verdict = 'no_high_motion';
      passed = true;
    } else if (medianRatio! >= this.strobingThreshold || strobingRatio >= 0.5) {
      verdict = 'strobing';
      passed = false;
    } else if (medianRatio! < this.blurredThreshold) {
      verdict = 'blurred';
      passed = true;
    } else {
      verdict = 'borderline';
      passed = true;
    }

    return {
      schema_version: SmearProbeSchemaVersion,
      path: meta.path,
      ...(meta.videoSha256 ? { video_sha256: meta.videoSha256 } : {}),
      fps: this.fps,
      scan_width: this.width,
      scan_height: this.height,
      strobing_threshold: this.strobingThreshold,
      blurred_threshold: this.blurredThreshold,
      passed,
      summary: {
        total_frames: this.frameCount,
        high_motion_frames: highCount,
        blurred_frames: blurredFrames,
        borderline_frames: borderlineFrames,
        strobing_frames: strobingFrames,
        mean_smear_ratio: meanRatio,
        median_smear_ratio: medianRatio,
        min_smear_ratio: minRatio,
        max_smear_ratio: maxRatio,
        mean_speed_px: meanSpeed,
        strobing_ratio: strobingRatio,
        verdict,
      },
      high_motion_samples: this.samples,
    };
  }
}

/** Pure-Node batch helper for unit tests and in-memory grayscale frame sequences. */
export function analyzeSmearFrames(
  frames: readonly Uint8Array[],
  width: number,
  height: number,
  opts: Partial<Omit<SmearAnalyzerConfig, 'width' | 'height'>> & { path?: string } = {},
): SmearReport {
  const acc = new SmearAccumulator({
    width,
    height,
    fps: opts.fps ?? 30,
    motionMadThreshold: opts.motionMadThreshold,
    minSpeedPx: opts.minSpeedPx,
    strobingThreshold: opts.strobingThreshold,
    blurredThreshold: opts.blurredThreshold,
    changePixelThreshold: opts.changePixelThreshold,
    edgeMinGrad: opts.edgeMinGrad,
    minCoherence: opts.minCoherence,
  });
  for (const f of frames) {
    if (f.length !== width * height) {
      throw new Error(`灰度帧字节长度不匹配：期望 ${width * height}，实测 ${f.length}`);
    }
    acc.pushFrame(f);
  }
  return acc.finalize({ path: opts.path ?? '<memory>' });
}

/** Atomically write smear-probe.json report. */
export function writeSmearReportJSON(report: SmearReport, target: string): void {
  atomicWrite(target, Buffer.from(marshalIndent(report) + '\n', 'utf8'), 0o644);
}

/**
 * Run single-pass FFmpeg rawvideo grayscale decoding and compute directional motion
 * smear verification metrics (`smear_ratio = along_motion / cross_motion`) on high-motion windows.
 */
export async function analyzeDirectionalSmear(t: Toolchain, opts: SmearProbeOptions): Promise<SmearReport> {
  const media = t.probe(opts.video);
  if (!media.video) throw new Error(`方向拖影探针失败：视频没有视频流（${opts.video}）`);
  const fps = opts.fps && opts.fps > 0 ? opts.fps : videoFPS(media.video);
  if (!(fps > 0)) throw new Error(`方向拖影探针需要有效帧率，无法从 ${opts.video} 确定`);

  const targetW = opts.scanWidth && opts.scanWidth > 0 ? opts.scanWidth : DefaultSmearScanWidth;
  const { width, height } = computeScanSize(media.video.width_px, media.video.height_px, targetW);
  const acc = new SmearAccumulator({
    width,
    height,
    fps,
    motionMadThreshold: opts.motionMadThreshold,
    minSpeedPx: opts.minSpeedPx,
    strobingThreshold: opts.strobingThreshold,
    blurredThreshold: opts.blurredThreshold,
    changePixelThreshold: opts.changePixelThreshold,
    edgeMinGrad: opts.edgeMinGrad,
    minCoherence: opts.minCoherence,
  });

  let pending = Buffer.alloc(0);
  const res = await runStream(
    t.ffmpegPath(),
    [
      '-hide_banner',
      '-nostats',
      '-nostdin',
      '-i',
      opts.video,
      '-an',
      '-sn',
      '-dn',
      '-vf',
      `scale=${width}:${height}:flags=area,format=gray`,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'gray',
      'pipe:1',
    ],
    t.env,
    {
      signal: opts.signal,
      onStdout: (chunk) => {
        const combined = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk;
        let offset = 0;
        while (offset + acc.frameBytes <= combined.length) {
          acc.pushFrame(combined, offset);
          offset += acc.frameBytes;
        }
        pending = offset < combined.length ? Buffer.from(combined.subarray(offset)) : Buffer.alloc(0);
      },
    },
  );
  if (res.error) {
    throw new Error(`方向拖影探针扫描失败：${opts.video}（${firstLine(res.stderrTail || res.error)}）`);
  }
  const sha = hashFileSha256(opts.video) ?? undefined;
  const report = acc.finalize({ path: opts.video, videoSha256: sha });
  if (opts.outPath) writeSmearReportJSON(report, opts.outPath);
  return report;
}
