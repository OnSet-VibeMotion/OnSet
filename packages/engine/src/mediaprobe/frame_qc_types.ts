// FFmpeg 全流帧检（frame_qc）的类型、常量、边缘分析、镜头映射、音轨解析与汇总。
import type { IgnoredFrameRange } from './bumper_meta';
import { goRound } from './gofmt';

export const FrameQCSchemaVersion = 1;
export const DefaultFrameQCWidth = 480;
export const DefaultFreezeSeconds = 1.2;
export const DefaultFreezeWarnMultiplier = 2;
export const DefaultFreezeFailMultiplier = 4;
export const DefaultFreezeNoise = 0.003;
export const DefaultBlackMinFrames = 2;
export const DefaultBlackPixelThreshold = 0.1;
export const DefaultFlashDelta = 45;
export const DefaultFlashNeighborTolerance = 35;
export const DefaultFlatRangeThreshold = 4;
export const DefaultEdgeBandRatio = 0.02;
export const DefaultMinEdgeFrames = 3;
export const DefaultAudioClipPeakDB = -0.1;
export const DefaultSilenceMinSeconds = 3.0;

/** 边缘窄带采样尺寸：四边各缩为 120×4 灰度条，纵向拼成 120×16（1920 字节/帧）。 */
export const EdgeStripWidth = 120;
export const EdgeStripThickness = 4;
export const EdgeStripBytes = EdgeStripWidth * EdgeStripThickness;
export const EdgeFrameBytes = EdgeStripBytes * 4;

export type FrameQCSeverity = 'info' | 'warn' | 'fail';
export type FrameQCVerdict = 'pass' | FrameQCSeverity;
export type FrameQCEdge = 'top' | 'bottom' | 'left' | 'right';
export type FrameQCKind = 'black' | 'blank' | 'flash' | 'edge_clip' | 'freeze' | 'audio_clip' | 'audio_silence';

export interface FrameQCScene {
  id: string;
  /** 镜头起始帧（0 基，含）。 */
  startFrame: number;
  /** 镜头结束帧（默认半开 [startFrame, endFrame)；仅在 inclusive=true 时按闭区间处理）。 */
  endFrame: number;
  /** 显式标记 endFrame 为闭区间端点（含）；省略或 false 表示半开区间 [startFrame, endFrame)。 */
  inclusive?: boolean;
}

export interface FrameQCIssue {
  kind: FrameQCKind;
  severity: FrameQCSeverity;
  start_frame: number;
  end_frame: number;
  start_seconds: number;
  end_seconds: number;
  duration_seconds: number;
  scene_id?: string;
  scene_ids?: string[];
  edge?: FrameQCEdge;
  message: string;
  metrics?: Record<string, number>;
}

export interface FrameQCAudioSummary {
  integrated_lufs: number;
  true_peak_dbtp: number;
  range_lu: number;
  silence_seconds: number;
}

export interface FrameQCSummary {
  verdict: FrameQCVerdict;
  issue_count: number;
  fail_count: number;
  warn_count: number;
  info_count: number;
  by_kind: Partial<Record<FrameQCKind, number>>;
}

export interface FrameQCReport {
  schema_version: number;
  path: string;
  /** 扫描目标视频文件的 SHA-256，用于在 review 附加摘要前核对报告与视频一致。 */
  video_sha256?: string;
  fps: number;
  total_frames: number;
  duration_seconds: number;
  scan_width: number;
  verdict: FrameQCVerdict;
  summary: FrameQCSummary;
  audio?: FrameQCAudioSummary;
  /** 本次帧检自动或显式排除的帧区间（官方品牌片头/片尾、--ignore-head-ms / --ignore-tail-ms）。 */
  ignored_ranges?: IgnoredFrameRange[];
  issues: FrameQCIssue[];
}

export interface SignalFrame {
  frame: number;
  ptsTime: number;
  ymin: number;
  yavg: number;
  ymax: number;
}

export interface TimeInterval {
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
}

export interface EdgeClipMetrics {
  stddev: number;
  range: number;
  maxGrad: number;
  clipped: boolean;
}

export type EdgeFrameResult = Record<FrameQCEdge, EdgeClipMetrics>;

const severityRank: Record<FrameQCVerdict, number> = { pass: 0, info: 1, warn: 2, fail: 3 };
/** 把 [startFrame, endFrame] 闭区间映射到镜头 ID 列表（默认镜头为半开区间 [startFrame, endFrame)，除非显式 inclusive=true）。 */
export function mapFrameRangeToScenes(
  startFrame: number,
  endFrame: number,
  scenes: readonly FrameQCScene[],
  _totalFrames: number,
): string[] {
  if (scenes.length === 0) return [];
  const ids: string[] = [];
  for (const scene of scenes) {
    const effectiveEnd = scene.inclusive ? scene.endFrame : scene.endFrame - 1;
    if (effectiveEnd < scene.startFrame) continue;
    if (startFrame <= effectiveEnd && endFrame >= scene.startFrame) ids.push(scene.id);
  }
  return ids;
}

export function round3(value: number): number {
  return goRound(value * 1000) / 1000;
}

export function clampFrame(frame: number, totalFrames: number): number {
  if (totalFrames <= 0) return Math.max(0, frame);
  return Math.max(0, Math.min(totalFrames - 1, frame));
}

export function withScenes(
  base: Omit<FrameQCIssue, 'scene_id' | 'scene_ids'>,
  scenes: readonly FrameQCScene[],
  totalFrames: number,
): FrameQCIssue {
  const matched = mapFrameRangeToScenes(base.start_frame, base.end_frame, scenes, totalFrames);
  const issue: FrameQCIssue = { ...base };
  if (matched.length >= 1) issue.scene_id = matched[0];
  if (matched.length > 1) issue.scene_ids = matched;
  return issue;
}

/** 统计全部告警的数量分布并计算最终 verdict（pass / info / warn / fail）。 */
export function summarizeFrameQC(issues: readonly FrameQCIssue[]): FrameQCSummary {
  let verdict: FrameQCVerdict = 'pass';
  let failCount = 0;
  let warnCount = 0;
  let infoCount = 0;
  const byKind: Partial<Record<FrameQCKind, number>> = {};
  for (const issue of issues) {
    if (severityRank[issue.severity] > severityRank[verdict]) verdict = issue.severity;
    if (issue.severity === 'fail') failCount++;
    else if (issue.severity === 'warn') warnCount++;
    else infoCount++;
    byKind[issue.kind] = (byKind[issue.kind] ?? 0) + 1;
  }
  return {
    verdict,
    issue_count: issues.length,
    fail_count: failCount,
    warn_count: warnCount,
    info_count: infoCount,
    by_kind: byKind,
  };
}

export function makeIssue(
  params: { fps: number; totalFrames: number; scenes: readonly FrameQCScene[] },
  spec: Pick<FrameQCIssue, 'kind' | 'severity' | 'edge' | 'message' | 'metrics'> & {
    startFrame: number;
    endFrame: number;
    durationSeconds?: number;
  },
): FrameQCIssue {
  const { fps, totalFrames, scenes } = params;
  const count = spec.endFrame - spec.startFrame + 1;
  return withScenes(
    {
      kind: spec.kind,
      severity: spec.severity,
      ...(spec.edge ? { edge: spec.edge } : {}),
      start_frame: spec.startFrame,
      end_frame: spec.endFrame,
      start_seconds: round3(spec.startFrame / fps),
      end_seconds: round3((spec.endFrame + 1) / fps),
      duration_seconds: round3(spec.durationSeconds ?? count / fps),
      message: spec.message,
      ...(spec.metrics ? { metrics: spec.metrics } : {}),
    },
    scenes,
    totalFrames,
  );
}

export { analyzeEdgeFrame, parseAudioQC } from './frame_qc_analyze';
