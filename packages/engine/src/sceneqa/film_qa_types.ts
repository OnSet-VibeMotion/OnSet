// 全片连贯度（continuity）、节奏呼吸与动效曲线（rhythm）、3D 透视文字可读性（legibility）的共享数据模型。
import type { HeldSegment } from '../mediaprobe';
import type { SceneSessionOptions } from './cdp_session';

export interface TrackRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

// --- 1. Cross-Beat Continuity ---

export type TrackedElementKind = 'img' | 'svg' | 'canvas' | 'text' | 'box' | 'custom';

export interface TrackedElement {
  id: string;
  kind: TrackedElementKind;
  rect: TrackRect;
  opacity: number;
  area?: number;
  is_background?: boolean;
  /** 可选形变指纹（如圆角/宽高比/SVG 形态或 __onsetTrack 自定义 token），用于识别原地 morph。 */
  morph_signature?: string;
  role?: string;
}

export interface ContinuitySample {
  t: number;
  frame: number;
  elements: TrackedElement[];
}

export type BoundaryKind = 'carried' | 'anchored' | 'bare';
export type BoundaryExemptReason = 'end_card' | 'staccato_burst';

export interface BeatBoundary {
  index: number;
  t_start: number;
  t_end: number;
  t_mid: number;
  turnover_ratio: number;
  classification: BoundaryKind;
  exempt?: BoundaryExemptReason;
  carried_ids: string[];
  anchored_ids: string[];
  entering_ids: string[];
  exiting_ids: string[];
  max_carry_displacement_px: number;
  max_carry_scale_delta: number;
  note: string;
}

export interface ElementMotionPoint {
  t: number;
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
}

export interface ElementMotionTrack {
  id: string;
  kind: TrackedElementKind;
  samples: ElementMotionPoint[];
}

export interface ContinuityOptions {
  widthPx?: number;
  heightPx?: number;
  windowSeconds?: number;
  turnoverThreshold?: number;
  minBeatGapSeconds?: number;
  minCarryMovePx?: number;
  minCarryScaleDelta?: number;
  endCardTailSeconds?: number;
  staccatoMaxGapSeconds?: number;
  minCarryScore?: number;
}

export interface ContinuityReport {
  schema_version: number;
  ok: boolean;
  width_px: number;
  height_px: number;
  duration_seconds: number;
  samples_count: number;
  boundaries_total: number;
  considered_boundaries: number;
  exempt_boundaries: number;
  carried_count: number;
  anchored_count: number;
  bare_count: number;
  carry_score: number;
  min_carry_score: number;
  boundaries: BeatBoundary[];
  beat_durations_seconds: number[];
  summary: string;
}

export interface ProbeContinuityOptions extends SceneSessionOptions, ContinuityOptions {
  sampleHz?: number;
  maxSamples?: number;
}

export interface ProbeContinuityResult {
  report: ContinuityReport;
  samples: ContinuitySample[];
  tracks: ElementMotionTrack[];
}

// --- 2. Film Rhythm, Cadence & Motion-Curve Snap ---

export interface CadenceSummary {
  evaluated: boolean;
  ok: boolean;
  shot_count: number;
  mean_seconds: number;
  std_seconds: number;
  cv: number;
  min_seconds: number;
  max_seconds: number;
  min_cv_threshold: number;
  uniform_slideshow: boolean;
  durations_seconds: number[];
}

export type RestStatus = 'balanced' | 'breathless' | 'frozen';

export interface RestSummary {
  evaluated: boolean;
  ok: boolean;
  fps: number;
  total_frames: number;
  duration_seconds: number;
  dead_still_mad_threshold: number;
  dead_still_frames: number;
  dead_still_ratio: number;
  dead_still_percent: number;
  longest_quiet_stretch_seconds: number;
  quiet_stretch_count: number;
  status: RestStatus;
}

export type MotionCurveLabel = 'snappy' | 'moderate' | 'mushy';

export interface MotionMoveSample {
  id: string;
  t_start: number;
  t_end: number;
  duration_seconds: number;
  displacement_px: number;
  t80: number;
  label: MotionCurveLabel;
}

export interface MotionSnapSummary {
  evaluated: boolean;
  ok: boolean;
  moves_analyzed: number;
  mean_t80: number;
  median_t80: number;
  max_median_t80_threshold: number;
  snappy_count: number;
  moderate_count: number;
  mushy_count: number;
  snappy_ratio: number;
  mushy_ratio: number;
  moves: MotionMoveSample[];
}

export interface RhythmFilmMetricsInput {
  fps: number;
  total_frames: number;
  duration_seconds: number;
  held_frame_ratio: number;
  held_frames: number;
  held_segments: readonly HeldSegment[];
}

export interface RhythmInput {
  shotDurationsSeconds?: readonly number[];
  frameMotionMad?: readonly number[];
  fps?: number;
  filmMetrics?: RhythmFilmMetricsInput;
  elementTracks?: readonly ElementMotionTrack[];
}

export interface RhythmOptions {
  minShotsForCadence?: number;
  minCadenceCv?: number;
  deadStillMadThreshold?: number;
  minRestRatio?: number;
  maxRestRatio?: number;
  minQuietStretchSeconds?: number;
  minMoveDurationSeconds?: number;
  minMoveDistancePx?: number;
  moveSpeedThresholdPxPerSec?: number;
  maxMedianT80?: number;
}

export interface RhythmReport {
  schema_version: number;
  ok: boolean;
  cadence: CadenceSummary;
  rest: RestSummary;
  motion_snap: MotionSnapSummary;
  issues: string[];
  summary: string;
}

export interface ProbeVideoRhythmOptions extends RhythmOptions {
  fps?: number;
  scanWidth?: number;
  shotDurationsSeconds?: readonly number[];
  elementTracks?: readonly ElementMotionTrack[];
  signal?: AbortSignal;
}

// --- 3. 3D / Perspective Text Legibility & Safe-Zone Contract ---

export interface OverlaySafeZone {
  name: string;
  /** 归一化视口坐标 [x0, y0, x1, y1]，范围 0..1。 */
  rect: [number, number, number, number];
  /** 允许出现在该安全区内的角色（如 'subtitle' 可处于字幕带内）。 */
  exempt_roles?: string[];
}

export interface RawLegibleItem {
  id: string;
  text: string;
  rect: TrackRect;
  font_size_px?: number;
  em_height_px?: number;
  scale_x?: number;
  scale_y?: number;
  aspect_squash?: number;
  opacity?: number;
  role?: string;
  read_window?: [number, number];
  source?: 'dom' | 'hook';
}

export interface LegibilitySample {
  t: number;
  frame: number;
  items: RawLegibleItem[];
}

export type LegibilityIssueCode =
  'legibility.too_small' | 'legibility.aspect_squash' | 'legibility.out_of_frame' | 'legibility.safe_zone_collision';

export interface LegibilityIssue {
  code: LegibilityIssueCode;
  id: string;
  text: string;
  at_seconds: number;
  message: string;
  metric: Record<string, number | string | boolean>;
}

export interface SafeZoneCollision {
  zone: string;
  overlap_ratio: number;
  at_seconds: number;
}

export interface LegibilityItemReport {
  id: string;
  text: string;
  role: string;
  source: 'dom' | 'hook';
  read_window: [number, number];
  samples_in_window: number;
  min_em_height_1080p: number;
  median_em_height_1080p: number;
  min_aspect_squash: number;
  in_frame: boolean;
  safe_zone_collisions: SafeZoneCollision[];
  ok: boolean;
}

export interface LegibilityOptions {
  widthPx?: number;
  heightPx?: number;
  minEmHeightPx?: number;
  minAspectSquash?: number;
  frameTolerancePx?: number;
  safeZones?: readonly OverlaySafeZone[];
  safeZoneOverlapThreshold?: number;
  minOpacity?: number;
}

export interface LegibilityReport {
  schema_version: number;
  ok: boolean;
  width_px: number;
  height_px: number;
  duration_seconds: number;
  sample_hz: number;
  requested_sample_hz?: number;
  sampling_capped?: boolean;
  samples_count: number;
  thresholds: {
    min_em_height_px: number;
    min_aspect_squash: number;
    max_safe_zone_overlap: number;
  };
  safe_zones: OverlaySafeZone[];
  items_evaluated: number;
  passed_count: number;
  failed_count: number;
  items: LegibilityItemReport[];
  issues: LegibilityIssue[];
  summary: string;
}

export interface ProbeLegibilityOptions extends SceneSessionOptions, LegibilityOptions {
  sampleHz?: number;
  maxSamples?: number;
}

export interface ProbeLegibilityResult {
  report: LegibilityReport;
  samples: LegibilitySample[];
}
