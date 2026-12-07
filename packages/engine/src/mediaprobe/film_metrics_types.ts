/**
 * 渲染后视觉指标探针（film_metrics）数据结构与默认阈值。
 *
 * 算法与指标口径参考 MIT 协议的 `qianqiucn/Chiakis-video-skill/scripts/film_metrics.py`，
 * 采用纯 Node + FFmpeg rawvideo 单遍流式实现，零 Python / OpenCV 依赖。
 */

export const FilmMetricsSchemaVersion = 1;
export const DefaultFilmMetricsWidth = 320;
export const DefaultHeldMadThreshold = 0.35;
export const DefaultFlashLumaThreshold = 230;
export const DefaultBlackoutLumaThreshold = 8;
export const DefaultEdgeGradThreshold = 20;
export const DefaultVignetteCornerFraction = 0.12;
export const DefaultCenterBoxFraction = 0.3;

/** 显式标注的有意停留区间（attention_hold），用于区分刻意定格与意外静止帧。 */
export interface AttentionHoldRange {
  /** 起始帧（0 基，含）。 */
  start_frame: number;
  /** 结束帧（0 基，含）。 */
  end_frame: number;
  scene_id?: string;
  reason?: string;
}

/** 内部切点定义（用于计算切点前后各 2 帧的运动连续性）。 */
export interface CutBoundaryInput {
  /** 切点帧号（后一镜头首帧，0 基）。 */
  frame: number;
  from?: string;
  to?: string;
}

/** 连续静止帧段落记录。 */
export interface HeldSegment {
  start_frame: number;
  end_frame: number;
  frames: number;
  attention_hold: boolean;
}

/** 单个内部切点前后 2 帧的运动连续性分析结果（供 scene_seams / review 使用）。 */
export interface CutMotionContinuity {
  frame: number;
  at_seconds: number;
  from?: string;
  to?: string;
  /** 切点前 2 帧相邻平均帧差（MAD，0–255）。 */
  motion_before: number;
  /** 切点本身跨帧绝对差（MAD，0–255）。 */
  cut_diff: number;
  /** 切点后 2 帧相邻平均帧差（MAD，0–255）。 */
  motion_after: number;
  /** 前后运动速率绝对差。 */
  motion_delta: number;
  /** 前后运动连续性比值（0–1，越接近 1 越顺滑）。 */
  continuity_ratio: number;
  /** 是否命中突兀运动断裂（motion_delta >= 4 且 continuity_ratio < 0.25）。 */
  abrupt: boolean;
}

/** 成片级视觉质量指标汇总（可安全透出至 review.json）。 */
export interface FilmMetricsSummary {
  total_frames: number;
  held_frame_ratio: number;
  unintentional_held_ratio: number;
  held_frames: number;
  intentional_hold_frames: number;
  flash_ratio: number;
  flash_frames: number;
  blackout_ratio: number;
  blackout_frames: number;
  mean_luma: number;
  vignette_ratio: number;
  edge_density: number;
  laplacian_variance: number;
  center_focus_ratio: number;
  mean_motion_mad: number;
  cut_count?: number;
  abrupt_cut_count?: number;
  mean_cut_continuity?: number;
}

/** 完整的 film-metrics.json 机器可读报告。 */
export interface FilmMetricsReport {
  schema_version: number;
  path: string;
  video_sha256?: string;
  fps: number;
  total_frames: number;
  duration_seconds: number;
  scan_width: number;
  scan_height: number;
  summary: FilmMetricsSummary;
  held_segments: HeldSegment[];
  cut_continuity: CutMotionContinuity[];
}

export interface FilmMetricsOptions {
  video: string;
  fps?: number;
  scanWidth?: number;
  heldMadThreshold?: number;
  flashLumaThreshold?: number;
  blackoutLumaThreshold?: number;
  edgeGradThreshold?: number;
  /** 声明有意 attention_hold 的帧区间列表。 */
  attentionHolds?: readonly AttentionHoldRange[];
  /** 可选意图判定钩子：返回 true 时该帧计为有意 attention_hold 而非意外静止。 */
  isAttentionHold?: (frame: number, atSeconds: number) => boolean;
  /** 内部切点列表，用于计算切点前后 2 帧运动连续性。 */
  cuts?: readonly CutBoundaryInput[];
  /** 若提供则原子写出 film-metrics.json。 */
  outPath?: string;
  signal?: AbortSignal;
}
