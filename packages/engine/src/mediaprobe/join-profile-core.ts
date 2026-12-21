/**
 * 纯 Node 低清（32×18 RGB24）镜间过渡剖面分析核心算法（join-profile-core）。
 *
 * 干净自研实现，设计受 MIT `Phantom-Con-Artist/unparalleled-motion-design` 的 `join-profile` 启发：
 * 仅在内存滑动窗口中计算相邻帧像素差与窗口前后画面全局差异，零像素落盘、O(1) 内存上限，
 * 精确区分“镜内连续运动（前后同场景）”与“真实硬切 / 软过渡（前后场景大面积变化）”。
 */
import { goRound } from '../gofmt';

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
  endFrame: number;
  peakAdjDelta: number;
  beforeFrame: Uint8Array;
  quietStreak: number;
  lastActiveFrame: number;
  abandoned: boolean;
}

/**
 * 流式镜间过渡剖面累加器：仅保留极小滑动锚点帧，零像素落盘、常数内存。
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

  private totalFrames = 0;
  private prevFrame: Uint8Array | null = null;
  private prevPrevFrame: Uint8Array | null = null;
  private sumAdjDelta = 0;
  private adjCount = 0;
  private maxAdjDelta = 0;
  private inShotMotionBursts = 0;
  private readonly joins: JoinEvent[] = [];

  private pendingHardCut: { frame: number; peakDelta: number; beforeFrame: Uint8Array } | null = null;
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
  }

  /** 推入一帧 RGB24 原始数据（内部拷贝必要锚点，调用方可复用缓冲区）。 */
  pushFrame(buf: Uint8Array, offset = 0): void {
    const frameIndex = this.totalFrames;
    const frame = new Uint8Array(this.frameBytes);
    frame.set(buf.subarray(offset, offset + this.frameBytes));
    this.totalFrames++;

    if (!this.prevFrame) {
      this.prevFrame = frame;
      return;
    }

    const adj = compareRgbFrames(this.prevFrame, frame, this.cellDiffThreshold).mad;
    this.sumAdjDelta += adj;
    this.adjCount++;
    if (adj > this.maxAdjDelta) this.maxAdjDelta = adj;

    // 1. 先核验上一帧登记的候选硬切：用当前帧作为切后稳定锚点，剔除 1 帧闪白/闪黑。
    if (this.pendingHardCut) {
      const hc = this.pendingHardCut;
      this.pendingHardCut = null;
      const cmp = compareRgbFrames(hc.beforeFrame, frame, this.cellDiffThreshold);
      if (cmp.mad >= this.minSceneDelta && cmp.changedCellRatio >= this.minChangedCellRatio) {
        this.emitJoin(hc.frame, hc.frame, 'hard_cut', hc.peakDelta, cmp.mad, cmp.changedCellRatio);
      } else {
        this.inShotMotionBursts++;
      }
    }

    // 2. 硬切尖峰优先切分：避免镜内微动吞并真实硬切。
    const isHardSpike = adj >= this.hardCutPeak;
    if (isHardSpike) {
      if (this.activeBurst) {
        this.closeBurst(this.prevFrame);
      }
      const anchorBefore = this.prevPrevFrame ?? this.prevFrame;
      this.pendingHardCut = { frame: frameIndex, peakDelta: adj, beforeFrame: anchorBefore };
      this.prevPrevFrame = this.prevFrame;
      this.prevFrame = frame;
      return;
    }

    // 3. 软过渡 / 镜内运动脉冲追踪
    if (adj >= this.activeDelta) {
      if (!this.activeBurst) {
        this.activeBurst = {
          startFrame: frameIndex,
          endFrame: frameIndex,
          peakAdjDelta: adj,
          beforeFrame: this.prevFrame,
          quietStreak: 0,
          lastActiveFrame: frameIndex,
          abandoned: false,
        };
      } else {
        this.activeBurst.lastActiveFrame = frameIndex;
        this.activeBurst.endFrame = frameIndex;
        this.activeBurst.quietStreak = 0;
        if (adj > this.activeBurst.peakAdjDelta) this.activeBurst.peakAdjDelta = adj;
        if (frameIndex - this.activeBurst.startFrame + 1 > this.maxSoftJoinFrames) {
          this.activeBurst.abandoned = true;
        }
      }
    } else if (this.activeBurst) {
      this.activeBurst.quietStreak++;
      if (this.activeBurst.quietStreak > this.gapToleranceFrames) {
        this.closeBurst(frame);
      }
    }

    this.prevPrevFrame = this.prevFrame;
    this.prevFrame = frame;
  }

  private closeBurst(afterFrame: Uint8Array): void {
    const burst = this.activeBurst;
    this.activeBurst = null;
    if (!burst) return;
    if (burst.abandoned) {
      this.inShotMotionBursts++;
      return;
    }
    const spanFrames = burst.lastActiveFrame - burst.startFrame + 1;
    const cmp = compareRgbFrames(burst.beforeFrame, afterFrame, this.cellDiffThreshold);
    if (cmp.mad >= this.minSceneDelta && cmp.changedCellRatio >= this.minChangedCellRatio) {
      const kind: JoinKind =
        spanFrames <= this.hardCutMaxFrames && burst.peakAdjDelta >= this.hardCutPeak * 0.85 ? 'hard_cut' : 'soft_join';
      this.emitJoin(burst.startFrame, burst.lastActiveFrame, kind, burst.peakAdjDelta, cmp.mad, cmp.changedCellRatio);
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
    if (this.pendingHardCut && this.prevFrame) {
      const hc = this.pendingHardCut;
      this.pendingHardCut = null;
      const cmp = compareRgbFrames(hc.beforeFrame, this.prevFrame, this.cellDiffThreshold);
      if (cmp.mad >= this.minSceneDelta && cmp.changedCellRatio >= this.minChangedCellRatio) {
        this.emitJoin(hc.frame, hc.frame, 'hard_cut', hc.peakDelta, cmp.mad, cmp.changedCellRatio);
      } else {
        this.inShotMotionBursts++;
      }
    }
    if (this.activeBurst && this.prevFrame) {
      this.closeBurst(this.prevFrame);
    }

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
  const acc = new JoinProfileAccumulator({
    ...cfg,
    width,
    height,
    fps: cfg.fps ?? 30,
  });
  for (const frame of frames) acc.pushFrame(frame);
  return acc.finalize();
}
