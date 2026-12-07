/**
 * 纯 Node 恒定 2 帧内存的单遍灰度视觉指标累加器（film_metrics 核心数学引擎）。
 *
 * 算法参考 MIT 协议的 `qianqiucn/Chiakis-video-skill/scripts/film_metrics.py`：
 * 计算静止帧占比（支持 attention_hold 意图注解）、闪白/黑场占比、四角暗角比、
 * Sobel/Laplacian 边缘密度与中心聚焦比，以及内部切点前后 2 帧运动连续性。
 */
import {
  type AttentionHoldRange,
  type CutBoundaryInput,
  type CutMotionContinuity,
  DefaultBlackoutLumaThreshold,
  DefaultCenterBoxFraction,
  DefaultEdgeGradThreshold,
  DefaultFlashLumaThreshold,
  DefaultHeldMadThreshold,
  DefaultVignetteCornerFraction,
  type FilmMetricsOptions,
  type FilmMetricsReport,
  FilmMetricsSchemaVersion,
  type FilmMetricsSummary,
  type HeldSegment,
} from './film_metrics_types';
import { goRound } from './gofmt';

const round3 = (v: number): number => goRound(v * 1000) / 1000;
const round4 = (v: number): number => goRound(v * 10000) / 10000;

function inAttentionHold(
  frame: number,
  atSeconds: number,
  ranges: readonly AttentionHoldRange[],
  hook?: (frame: number, atSeconds: number) => boolean,
): boolean {
  if (hook?.(frame, atSeconds)) return true;
  for (const r of ranges) {
    if (frame >= r.start_frame && frame <= r.end_frame) return true;
  }
  return false;
}

export interface AccumulatorConfig {
  width: number;
  height: number;
  fps: number;
  heldMadThreshold?: number;
  flashLumaThreshold?: number;
  blackoutLumaThreshold?: number;
  edgeGradThreshold?: number;
  attentionHolds?: readonly AttentionHoldRange[];
  isAttentionHold?: (frame: number, atSeconds: number) => boolean;
}

/** 恒定 2 帧内存的单遍灰度帧指标累加器。 */
export class FilmMetricsAccumulator {
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly frameBytes: number;
  private readonly heldMadTh: number;
  private readonly flashTh: number;
  private readonly blackoutTh: number;
  private readonly edgeGradTh: number;
  private readonly attentionHolds: readonly AttentionHoldRange[];
  private readonly isAttentionHold?: (frame: number, atSeconds: number) => boolean;
  private readonly cornerW: number;
  private readonly cornerH: number;
  private readonly cx0: number;
  private readonly cx1: number;
  private readonly cy0: number;
  private readonly cy1: number;

  private prevFrame: Uint8Array | null = null;
  private frameCount = 0;
  private heldFrames = 0;
  private intentionalHoldFrames = 0;
  private flashFrames = 0;
  private blackoutFrames = 0;
  private lumaSum = 0;
  private vignetteSum = 0;
  private vignetteSamples = 0;
  private edgeDensitySum = 0;
  private lapVarSum = 0;
  private centerFocusSum = 0;
  private motionSum = 0;
  /** motionSeries[f] = mad(frame[f-1], frame[f])，索引 0 固定为 0。 */
  readonly motionSeries: number[] = [];
  private readonly heldSegments: HeldSegment[] = [];
  private openHeld: HeldSegment | null = null;

  constructor(cfg: AccumulatorConfig) {
    if (!Number.isInteger(cfg.width) || cfg.width < 8 || !Number.isInteger(cfg.height) || cfg.height < 8) {
      throw new Error(`film_metrics 扫描尺寸至少为 8×8，收到 ${cfg.width}×${cfg.height}`);
    }
    this.width = cfg.width;
    this.height = cfg.height;
    this.fps = cfg.fps > 0 ? cfg.fps : 30;
    this.frameBytes = cfg.width * cfg.height;
    this.heldMadTh = cfg.heldMadThreshold ?? DefaultHeldMadThreshold;
    this.flashTh = cfg.flashLumaThreshold ?? DefaultFlashLumaThreshold;
    this.blackoutTh = cfg.blackoutLumaThreshold ?? DefaultBlackoutLumaThreshold;
    this.edgeGradTh = cfg.edgeGradThreshold ?? DefaultEdgeGradThreshold;
    this.attentionHolds = cfg.attentionHolds ?? [];
    this.isAttentionHold = cfg.isAttentionHold;

    this.cornerW = Math.max(1, Math.round(cfg.width * DefaultVignetteCornerFraction));
    this.cornerH = Math.max(1, Math.round(cfg.height * DefaultVignetteCornerFraction));
    const halfMargin = (1 - DefaultCenterBoxFraction) / 2;
    this.cx0 = Math.floor(cfg.width * halfMargin);
    this.cx1 = Math.max(this.cx0 + 1, Math.ceil(cfg.width * (1 - halfMargin)));
    this.cy0 = Math.floor(cfg.height * halfMargin);
    this.cy1 = Math.max(this.cy0 + 1, Math.ceil(cfg.height * (1 - halfMargin)));
  }

  /** 输入单帧灰度像素（长度 ≥ width * height）。 */
  pushFrame(buf: Uint8Array, offset = 0): void {
    const w = this.width;
    const h = this.height;
    const n = this.frameBytes;
    const frameIdx = this.frameCount;

    let sumAll = 0;
    let cornerSum = 0;
    let cornerCount = 0;
    let centerSum = 0;
    let centerCount = 0;
    let diffSum = 0;
    const prev = this.prevFrame;

    for (let y = 0; y < h; y++) {
      const row = offset + y * w;
      const inCornerY = y < this.cornerH || y >= h - this.cornerH;
      const inCenterY = y >= this.cy0 && y < this.cy1;
      for (let x = 0; x < w; x++) {
        const v = buf[row + x]!;
        sumAll += v;
        if (inCornerY && (x < this.cornerW || x >= w - this.cornerW)) {
          cornerSum += v;
          cornerCount++;
        }
        if (inCenterY && x >= this.cx0 && x < this.cx1) {
          centerSum += v;
          centerCount++;
        }
        if (prev) diffSum += Math.abs(v - prev[y * w + x]!);
      }
    }

    const meanLuma = sumAll / n;
    this.lumaSum += meanLuma;
    if (meanLuma > this.flashTh) this.flashFrames++;
    if (meanLuma < this.blackoutTh) this.blackoutFrames++;

    const centerMean = centerCount > 0 ? centerSum / centerCount : 0;
    if (centerMean > 1e-6 && cornerCount > 0) {
      this.vignetteSum += cornerSum / cornerCount / centerMean;
      this.vignetteSamples++;
    }

    let edgePixels = 0;
    let interiorPixels = 0;
    let lapSum = 0;
    let lapSqSum = 0;
    let gradAbsSum = 0;
    let centerGradSum = 0;
    let centerGradCount = 0;
    const gradThresholdScaled = this.edgeGradTh * 8;

    for (let y = 1; y < h - 1; y++) {
      const rowUp = offset + (y - 1) * w;
      const rowMid = offset + y * w;
      const rowDn = offset + (y + 1) * w;
      const inCenterY = y >= this.cy0 && y < this.cy1;
      for (let x = 1; x < w - 1; x++) {
        const tl = buf[rowUp + x - 1]!;
        const tc = buf[rowUp + x]!;
        const tr = buf[rowUp + x + 1]!;
        const ml = buf[rowMid + x - 1]!;
        const mc = buf[rowMid + x]!;
        const mr = buf[rowMid + x + 1]!;
        const bl = buf[rowDn + x - 1]!;
        const bc = buf[rowDn + x]!;
        const br = buf[rowDn + x + 1]!;

        const gx = -tl + tr - 2 * ml + 2 * mr - bl + br;
        const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
        if (Math.abs(gx) + Math.abs(gy) >= gradThresholdScaled) edgePixels++;

        const lap = ml + mr + tc + bc - 4 * mc;
        const absLap = Math.abs(lap);
        lapSum += lap;
        lapSqSum += lap * lap;
        gradAbsSum += absLap;
        if (inCenterY && x >= this.cx0 && x < this.cx1) {
          centerGradSum += absLap;
          centerGradCount++;
        }
        interiorPixels++;
      }
    }

    if (interiorPixels > 0) {
      this.edgeDensitySum += edgePixels / interiorPixels;
      const lapMean = lapSum / interiorPixels;
      this.lapVarSum += Math.max(0, lapSqSum / interiorPixels - lapMean * lapMean);
      const fullGradMean = gradAbsSum / interiorPixels;
      const centerGradMean = centerGradCount > 0 ? centerGradSum / centerGradCount : 0;
      this.centerFocusSum += fullGradMean > 1e-6 ? centerGradMean / fullGradMean : 0;
    }

    if (prev) {
      const mad = diffSum / n;
      this.motionSeries.push(mad);
      this.motionSum += mad;
      if (mad < this.heldMadTh) {
        this.heldFrames++;
        const intentional = inAttentionHold(frameIdx, frameIdx / this.fps, this.attentionHolds, this.isAttentionHold);
        if (intentional) this.intentionalHoldFrames++;
        if (this.openHeld && this.openHeld.attention_hold === intentional && this.openHeld.end_frame === frameIdx - 1) {
          this.openHeld.end_frame = frameIdx;
          this.openHeld.frames++;
        } else {
          if (this.openHeld) this.heldSegments.push(this.openHeld);
          this.openHeld = { start_frame: frameIdx, end_frame: frameIdx, frames: 1, attention_hold: intentional };
        }
      } else if (this.openHeld) {
        this.heldSegments.push(this.openHeld);
        this.openHeld = null;
      }
      prev.set(buf.subarray(offset, offset + n));
    } else {
      this.motionSeries.push(0);
      this.prevFrame = new Uint8Array(n);
      this.prevFrame.set(buf.subarray(offset, offset + n));
    }
    this.frameCount++;
  }

  /** 计算各切点前后 2 帧运动连续性并汇总最终报告。 */
  finalize(meta: { path: string; videoSha256?: string; cuts?: readonly CutBoundaryInput[] }): FilmMetricsReport {
    if (this.openHeld) {
      this.heldSegments.push(this.openHeld);
      this.openHeld = null;
    }
    const total = this.frameCount;
    const transitions = Math.max(0, total - 1);
    const unintentionalHeld = this.heldFrames - this.intentionalHoldFrames;
    const cutContinuity = computeCutContinuity(this.motionSeries, meta.cuts ?? [], this.fps, this.heldMadTh);
    const abruptCount = cutContinuity.filter((c) => c.abrupt).length;
    const meanCutCont =
      cutContinuity.length > 0
        ? cutContinuity.reduce((acc, c) => acc + c.continuity_ratio, 0) / cutContinuity.length
        : undefined;

    const summary: FilmMetricsSummary = {
      total_frames: total,
      held_frame_ratio: transitions > 0 ? round4(this.heldFrames / transitions) : 0,
      unintentional_held_ratio: transitions > 0 ? round4(unintentionalHeld / transitions) : 0,
      held_frames: this.heldFrames,
      intentional_hold_frames: this.intentionalHoldFrames,
      flash_ratio: total > 0 ? round4(this.flashFrames / total) : 0,
      flash_frames: this.flashFrames,
      blackout_ratio: total > 0 ? round4(this.blackoutFrames / total) : 0,
      blackout_frames: this.blackoutFrames,
      mean_luma: total > 0 ? round3(this.lumaSum / total) : 0,
      vignette_ratio: this.vignetteSamples > 0 ? round4(this.vignetteSum / this.vignetteSamples) : 1,
      edge_density: total > 0 ? round4(this.edgeDensitySum / total) : 0,
      laplacian_variance: total > 0 ? round3(this.lapVarSum / total) : 0,
      center_focus_ratio: total > 0 ? round4(this.centerFocusSum / total) : 0,
      mean_motion_mad: transitions > 0 ? round4(this.motionSum / transitions) : 0,
      ...(cutContinuity.length > 0
        ? {
            cut_count: cutContinuity.length,
            abrupt_cut_count: abruptCount,
            mean_cut_continuity: round4(meanCutCont!),
          }
        : {}),
    };

    return {
      schema_version: FilmMetricsSchemaVersion,
      path: meta.path,
      ...(meta.videoSha256 ? { video_sha256: meta.videoSha256 } : {}),
      fps: this.fps,
      total_frames: total,
      duration_seconds: total > 0 ? round3(total / this.fps) : 0,
      scan_width: this.width,
      scan_height: this.height,
      summary,
      held_segments: this.heldSegments,
      cut_continuity: cutContinuity,
    };
  }
}

/** 计算每个内部切点前 2 帧与后 2 帧的运动连续性。 */
export function computeCutContinuity(
  motionSeries: readonly number[],
  cuts: readonly CutBoundaryInput[],
  fps: number,
  heldMadThreshold = DefaultHeldMadThreshold,
): CutMotionContinuity[] {
  const n = motionSeries.length;
  const out: CutMotionContinuity[] = [];
  for (const cut of cuts) {
    const c = cut.frame;
    if (!Number.isInteger(c) || c < 1 || c >= n) continue;
    const beforeSamples: number[] = [];
    if (c - 2 >= 1) beforeSamples.push(motionSeries[c - 2]!);
    if (c - 1 >= 1) beforeSamples.push(motionSeries[c - 1]!);
    const afterSamples: number[] = [];
    if (c + 1 < n) afterSamples.push(motionSeries[c + 1]!);
    if (c + 2 < n) afterSamples.push(motionSeries[c + 2]!);

    const motionBefore = beforeSamples.length > 0 ? beforeSamples.reduce((a, b) => a + b, 0) / beforeSamples.length : 0;
    const motionAfter = afterSamples.length > 0 ? afterSamples.reduce((a, b) => a + b, 0) / afterSamples.length : 0;
    const cutDiff = motionSeries[c]!;
    const motionDelta = Math.abs(motionAfter - motionBefore);
    const ratio =
      motionBefore < heldMadThreshold && motionAfter < heldMadThreshold
        ? 1
        : Math.min(motionBefore, motionAfter) / Math.max(motionBefore, motionAfter, 1e-6);
    out.push({
      frame: c,
      at_seconds: round3(c / (fps > 0 ? fps : 30)),
      ...(cut.from ? { from: cut.from } : {}),
      ...(cut.to ? { to: cut.to } : {}),
      motion_before: round4(motionBefore),
      cut_diff: round4(cutDiff),
      motion_after: round4(motionAfter),
      motion_delta: round4(motionDelta),
      continuity_ratio: round4(ratio),
      abrupt: motionDelta >= 4 && ratio < 0.25,
    });
  }
  return out;
}

/** 直接对内存中的灰度帧序列执行 film_metrics 分析（适合单测与离线校验）。 */
export function analyzeFilmFrames(
  frames: readonly Uint8Array[],
  width: number,
  height: number,
  opts: Omit<FilmMetricsOptions, 'video' | 'scanWidth' | 'outPath' | 'signal'> & { path?: string } = {},
): FilmMetricsReport {
  const acc = new FilmMetricsAccumulator({
    width,
    height,
    fps: opts.fps ?? 30,
    heldMadThreshold: opts.heldMadThreshold,
    flashLumaThreshold: opts.flashLumaThreshold,
    blackoutLumaThreshold: opts.blackoutLumaThreshold,
    edgeGradThreshold: opts.edgeGradThreshold,
    attentionHolds: opts.attentionHolds,
    isAttentionHold: opts.isAttentionHold,
  });
  for (const frame of frames) acc.pushFrame(frame);
  return acc.finalize({ path: opts.path ?? '<memory>', cuts: opts.cuts });
}
