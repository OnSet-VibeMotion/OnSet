/**
 * 纯 Node 低清（32×18 RGB24）镜间过渡剖面分析核心算法（join-profile-core）。
 *
 * 干净自研实现，设计受 MIT `Phantom-Con-Artist/unparalleled-motion-design` 的 `join-profile` 启发：
 * 仅在内存滑动窗口中计算相邻帧像素差与窗口前后画面全局差异，零像素落盘、O(1) 内存上限，
 * 精确区分“镜内连续运动（前后同场景）”与“真实硬切 / 软过渡（前后场景大面积变化）”。
 */
import { goRound } from '../gofmt';
import type { JoinSegmentComparison } from './join-profile-compare';

export * from './join-profile-compare';

export const JoinProfileSchemaVersion = 1;
export const DefaultJoinProfileWidth = 32;
export const DefaultJoinProfileHeight = 18;
export const DefaultHardCutPeakThreshold = 0.16;
export const DefaultActiveDeltaThreshold = 0.008;
export const DefaultMinSceneDelta = 0.14;
export const DefaultMinChangedCellRatio = 0.35;
export const DefaultCellDiffThreshold = 0.1;
export const DefaultGapToleranceFrames = 3;
export const DefaultMaxSoftJoinSeconds = 3.0;
export const DefaultHardCutMaxFrames = 2;

export type JoinKind = 'hard_cut' | 'soft_join';

export interface JoinEvent {
  index: number;
  startFrame: number;
  endFrame: number;
  startSec: number;
  endSec: number;
  durationMs: number;
  kind: JoinKind;
  peakAdjDelta: number;
  deltaBeforeAfter: number;
  changedCellRatio: number;
}

export interface JoinProfileSummary {
  totalFrames: number;
  fps: number;
  durationSec: number;
  width: number;
  height: number;
  totalJoins: number;
  hardCutCount: number;
  softJoinCount: number;
  inShotMotionBursts: number;
  hardCutRatio: number;
  softJoinRatio: number;
  meanSoftJoinMs: number | null;
  maxSoftJoinMs: number | null;
  meanAdjDelta: number;
  maxAdjDelta: number;
}

export interface JoinProfileReport {
  schema_version: number;
  path?: string;
  video_sha256?: string;
  joins: JoinEvent[];
  summary: JoinProfileSummary;
  segment_comparison?: JoinSegmentComparison;
}

export interface JoinProfileConfig {
  width: number;
  height: number;
  fps: number;
  hardCutPeakThreshold?: number;
  activeDeltaThreshold?: number;
  minSceneDelta?: number;
  minChangedCellRatio?: number;
  cellDiffThreshold?: number;
  gapToleranceFrames?: number;
  maxSoftJoinSeconds?: number;
  hardCutMaxFrames?: number;
}

function round4(n: number): number {
  return goRound(n * 10000) / 10000;
}

function round3(n: number): number {
  return goRound(n * 1000) / 1000;
}

/** 计算两帧同尺寸 RGB24 的归一化平均绝对差（[0, 1]）与变化像素单元占比（[0, 1]）。 */
export function compareRgbFrames(
  a: Uint8Array,
  b: Uint8Array,
  cellDiffThreshold = DefaultCellDiffThreshold,
): { mad: number; changedCellRatio: number } {
  const len = Math.min(a.length, b.length);
  const cells = Math.floor(len / 3);
  if (cells <= 0) return { mad: 0, changedCellRatio: 0 };
  const cellThreshSum = cellDiffThreshold * 3 * 255;
  let totalAbs = 0;
  let changed = 0;
  for (let i = 0; i < cells * 3; i += 3) {
    const d = Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(a[i + 2]! - b[i + 2]!);
    totalAbs += d;
    if (d >= cellThreshSum) changed++;
  }
  return {
    mad: totalAbs / (cells * 3 * 255),
    changedCellRatio: changed / cells,
  };
}

interface PendingBurst {
  startFrame: number;
  lastActiveFrame: number;
  peakAdjDelta: number;
  beforeFrame: Uint8Array;
  quietStreak: number;
  hadGlobalChange: boolean;
  globalChangeOnsetFrame: number | null;
  stableAfterChangeStreak: number;
  stableAnchorFrame: Uint8Array | null;
  lastGlobalChangeFrame: number | null;
}

function newBurst(startFrame: number, beforeFrame: Uint8Array, peakAdjDelta: number): PendingBurst {
  return {
    startFrame,
    lastActiveFrame: startFrame,
    peakAdjDelta,
    beforeFrame,
    quietStreak: 0,
    hadGlobalChange: false,
    globalChangeOnsetFrame: null,
    stableAfterChangeStreak: 0,
    stableAnchorFrame: null,
    lastGlobalChangeFrame: null,
  };
}

interface RingEntry {
  frameIndex: number;
  rgb: Uint8Array;
}

/**
 * 流式镜间过渡剖面累加器：保留有界滑动窗口（常数内存、零像素落盘），
 * 合并连续高差值帧避免将短渐变误拆为多次硬切，并在持续局部运动期间滚动更新锚点以防吞并后续软过渡。
 */
export class JoinProfileAccumulator {
  readonly width: number;
  readonly height: number;
  readonly frameBytes: number;
  readonly fps: number;
  private readonly hardCutPeak: number;
  private readonly activeDelta: number;
  private readonly minSceneDelta: number;
  private readonly minChangedCellRatio: number;
  private readonly cellDiffThreshold: number;
  private readonly gapToleranceFrames: number;
  private readonly maxSoftJoinFrames: number;
  private readonly hardCutMaxFrames: number;
  private readonly ringCap: number;

  private totalFrames = 0;
  private prevFrame: Uint8Array | null = null;
  private readonly ring: RingEntry[] = [];
  private sumAdjDelta = 0;
  private adjCount = 0;
  private maxAdjDelta = 0;
  private inShotMotionBursts = 0;
  private readonly joins: JoinEvent[] = [];
  private activeBurst: PendingBurst | null = null;

  constructor(cfg: JoinProfileConfig) {
    this.width = cfg.width;
    this.height = cfg.height;
    this.frameBytes = cfg.width * cfg.height * 3;
    this.fps = cfg.fps > 0 ? cfg.fps : 30;
    this.hardCutPeak = cfg.hardCutPeakThreshold ?? DefaultHardCutPeakThreshold;
    this.activeDelta = cfg.activeDeltaThreshold ?? DefaultActiveDeltaThreshold;
    this.minSceneDelta = cfg.minSceneDelta ?? DefaultMinSceneDelta;
    this.minChangedCellRatio = cfg.minChangedCellRatio ?? DefaultMinChangedCellRatio;
    this.cellDiffThreshold = cfg.cellDiffThreshold ?? DefaultCellDiffThreshold;
    this.gapToleranceFrames = Math.max(0, cfg.gapToleranceFrames ?? DefaultGapToleranceFrames);
    const maxSec = cfg.maxSoftJoinSeconds ?? DefaultMaxSoftJoinSeconds;
    this.maxSoftJoinFrames = Math.max(4, Math.ceil(maxSec * this.fps));
    this.hardCutMaxFrames = Math.max(1, cfg.hardCutMaxFrames ?? DefaultHardCutMaxFrames);
    this.ringCap = this.maxSoftJoinFrames + this.gapToleranceFrames + 6;
  }

  /** 推入一帧 RGB24 原始数据（内部拷贝必要帧，调用方可复用缓冲区）。 */
  pushFrame(buf: Uint8Array, offset = 0): void {
    const frameIndex = this.totalFrames;
    const frame = new Uint8Array(this.frameBytes);
    frame.set(buf.subarray(offset, offset + this.frameBytes));
    this.totalFrames++;
    this.ring.push({ frameIndex, rgb: frame });
    if (this.ring.length > this.ringCap) this.ring.shift();

    if (!this.prevFrame) {
      this.prevFrame = frame;
      return;
    }

    const adj = compareRgbFrames(this.prevFrame, frame, this.cellDiffThreshold).mad;
    this.sumAdjDelta += adj;
    this.adjCount++;
    if (adj > this.maxAdjDelta) this.maxAdjDelta = adj;

    // 低运动脉冲中突然出现单帧硬切尖峰时，先结算前面的局部运动段，避免微动吞并真实硬切。
    if (
      this.activeBurst &&
      adj >= this.hardCutPeak &&
      this.activeBurst.peakAdjDelta < this.hardCutPeak * 0.5 &&
      !this.activeBurst.hadGlobalChange
    ) {
      this.closeBurst(this.prevFrame);
    }

    if (adj >= this.activeDelta) {
      if (!this.activeBurst) {
        this.activeBurst = newBurst(frameIndex, this.prevFrame, adj);
      } else {
        this.activeBurst.lastActiveFrame = frameIndex;
        this.activeBurst.quietStreak = 0;
        if (adj > this.activeBurst.peakAdjDelta) this.activeBurst.peakAdjDelta = adj;
      }
      this.inspectOngoingBurst(frameIndex, frame);
    } else if (this.activeBurst) {
      this.activeBurst.quietStreak++;
      if (this.activeBurst.quietStreak > this.gapToleranceFrames) {
        this.closeBurst(frame);
      }
    }

    this.prevFrame = frame;
  }

  /** 在持续活动脉冲期间检测全局场景切换与局部长运动滚动窗口，防止长动画吞并后续渐变。 */
  private inspectOngoingBurst(frameIndex: number, frame: Uint8Array): void {
    const b = this.activeBurst;
    if (!b) return;
    const cmp = compareRgbFrames(b.beforeFrame, frame, this.cellDiffThreshold);
    const isGlobalChange = cmp.mad >= this.minSceneDelta && cmp.changedCellRatio >= this.minChangedCellRatio;

    if (isGlobalChange) {
      if (!b.hadGlobalChange) {
        b.hadGlobalChange = true;
        b.globalChangeOnsetFrame = this.locateOnsetFrame(b.beforeFrame, b.startFrame, frameIndex);
        b.stableAnchorFrame = frame;
        b.stableAfterChangeStreak = 0;
        b.lastGlobalChangeFrame = frameIndex;
      } else if (b.stableAnchorFrame) {
        const settleCmp = compareRgbFrames(b.stableAnchorFrame, frame, this.cellDiffThreshold);
        if (settleCmp.mad < this.minSceneDelta * 0.35 && settleCmp.changedCellRatio < this.minChangedCellRatio * 0.5) {
          b.stableAfterChangeStreak++;
          if (b.stableAfterChangeStreak > this.gapToleranceFrames) {
            const endF = b.lastGlobalChangeFrame ?? b.lastActiveFrame;
            const startF = b.globalChangeOnsetFrame ?? b.startFrame;
            const finalCmp = compareRgbFrames(b.beforeFrame, frame, this.cellDiffThreshold);
            const span = endF - startF + 1;
            const kind: JoinKind =
              span <= this.hardCutMaxFrames && b.peakAdjDelta >= this.hardCutPeak * 0.85 ? 'hard_cut' : 'soft_join';
            this.emitJoin(startF, endF, kind, b.peakAdjDelta, finalCmp.mad, finalCmp.changedCellRatio);
            this.activeBurst = newBurst(frameIndex, frame, 0);
            return;
          }
        } else {
          b.stableAnchorFrame = frame;
          b.stableAfterChangeStreak = 0;
          b.lastGlobalChangeFrame = frameIndex;
        }
      }
      return;
    }

    // 尚未出现全局换景且脉冲超过最大软过渡窗口：确认为持续局部镜内运动，滚动推进锚点而非丢弃后续帧。
    if (!b.hadGlobalChange && frameIndex - b.startFrame + 1 > this.maxSoftJoinFrames) {
      this.inShotMotionBursts++;
      const keepBack = Math.min(Math.max(4, Math.floor(this.fps * 0.25)), this.ring.length - 1);
      const anchor = this.ring[this.ring.length - 1 - keepBack] ?? this.ring[0]!;
      b.beforeFrame = anchor.rgb;
      b.startFrame = anchor.frameIndex + 1;
      b.peakAdjDelta = 0;
    }
  }

  /** 在环缓冲中向前追溯全局背景开始明显偏离 beforeFrame 的起始帧，精确定位渐变起点。 */
  private locateOnsetFrame(beforeFrame: Uint8Array, burstStart: number, currentFrame: number): number {
    let onset = currentFrame;
    for (let i = this.ring.length - 1; i >= 0; i--) {
      const entry = this.ring[i]!;
      if (entry.frameIndex < burstStart) break;
      const cmp = compareRgbFrames(beforeFrame, entry.rgb, this.cellDiffThreshold);
      if (
        cmp.changedCellRatio >= Math.max(0.15, this.minChangedCellRatio * 0.45) ||
        cmp.mad >= this.minSceneDelta * 0.35
      ) {
        onset = entry.frameIndex;
      } else {
        break;
      }
    }
    return onset;
  }

  private closeBurst(afterFrame: Uint8Array): void {
    const burst = this.activeBurst;
    this.activeBurst = null;
    if (!burst) return;
    const startF = burst.globalChangeOnsetFrame ?? burst.startFrame;
    const endF = burst.lastActiveFrame;
    const spanFrames = endF - startF + 1;
    if (spanFrames > this.maxSoftJoinFrames) {
      this.inShotMotionBursts++;
      return;
    }
    const cmp = compareRgbFrames(burst.beforeFrame, afterFrame, this.cellDiffThreshold);
    if (cmp.mad >= this.minSceneDelta && cmp.changedCellRatio >= this.minChangedCellRatio) {
      const kind: JoinKind =
        spanFrames <= this.hardCutMaxFrames && burst.peakAdjDelta >= this.hardCutPeak * 0.85 ? 'hard_cut' : 'soft_join';
      this.emitJoin(startF, endF, kind, burst.peakAdjDelta, cmp.mad, cmp.changedCellRatio);
    } else {
      this.inShotMotionBursts++;
    }
  }

  private emitJoin(
    startFrame: number,
    endFrame: number,
    kind: JoinKind,
    peakAdjDelta: number,
    deltaBeforeAfter: number,
    changedCellRatio: number,
  ): void {
    const startSec = startFrame / this.fps;
    const endSec = (endFrame + 1) / this.fps;
    const durationMs = kind === 'hard_cut' ? 0 : Math.max(1, goRound(((endFrame - startFrame + 1) / this.fps) * 1000));
    this.joins.push({
      index: this.joins.length + 1,
      startFrame,
      endFrame,
      startSec: round3(startSec),
      endSec: round3(endSec),
      durationMs,
      kind,
      peakAdjDelta: round4(peakAdjDelta),
      deltaBeforeAfter: round4(deltaBeforeAfter),
      changedCellRatio: round4(changedCellRatio),
    });
  }

  finalize(meta: { path?: string; videoSha256?: string } = {}): JoinProfileReport {
    if (this.activeBurst && this.prevFrame) this.closeBurst(this.prevFrame);

    const hardCutCount = this.joins.filter((j) => j.kind === 'hard_cut').length;
    const softJoins = this.joins.filter((j) => j.kind === 'soft_join');
    const softJoinCount = softJoins.length;
    const totalJoins = this.joins.length;
    const meanSoftJoinMs =
      softJoinCount > 0 ? goRound(softJoins.reduce((a, b) => a + b.durationMs, 0) / softJoinCount) : null;
    const maxSoftJoinMs = softJoinCount > 0 ? Math.max(...softJoins.map((j) => j.durationMs)) : null;

    return {
      schema_version: JoinProfileSchemaVersion,
      ...(meta.path ? { path: meta.path } : {}),
      ...(meta.videoSha256 ? { video_sha256: meta.videoSha256 } : {}),
      joins: this.joins,
      summary: {
        totalFrames: this.totalFrames,
        fps: this.fps,
        durationSec: round3(this.totalFrames / this.fps),
        width: this.width,
        height: this.height,
        totalJoins,
        hardCutCount,
        softJoinCount,
        inShotMotionBursts: this.inShotMotionBursts,
        hardCutRatio: totalJoins > 0 ? round4(hardCutCount / totalJoins) : 0,
        softJoinRatio: totalJoins > 0 ? round4(softJoinCount / totalJoins) : 0,
        meanSoftJoinMs,
        maxSoftJoinMs,
        meanAdjDelta: this.adjCount > 0 ? round4(this.sumAdjDelta / this.adjCount) : 0,
        maxAdjDelta: round4(this.maxAdjDelta),
      },
    };
  }
}

/** 内存 RGB24 帧数组直接运行镜间过渡剖面分析（供单元测试与纯函数调用）。 */
export function analyzeJoinProfileFrames(
  frames: readonly Uint8Array[],
  cfg: Partial<JoinProfileConfig> = {},
): JoinProfileReport {
  const width = cfg.width ?? DefaultJoinProfileWidth;
  const height = cfg.height ?? DefaultJoinProfileHeight;
  const acc = new JoinProfileAccumulator({ ...cfg, width, height, fps: cfg.fps ?? 30 });
  for (const frame of frames) acc.pushFrame(frame);
  return acc.finalize();
}
