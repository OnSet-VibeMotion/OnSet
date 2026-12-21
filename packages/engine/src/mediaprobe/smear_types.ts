/**
 * Types and default thresholds for the directional motion smear verification probe.
 */

export const SmearProbeSchemaVersion = 1 as const;
export const DefaultSmearScanWidth = 480;
export const DefaultSmearMotionMadThreshold = 1.5;
export const DefaultSmearMinSpeedPx = 3.0;
export const DefaultSmearStrobingThreshold = 0.85;
export const DefaultSmearBlurredThreshold = 0.78;
export const DefaultSmearChangePixelThreshold = 10;
export const DefaultSmearEdgeMinGrad = 6.0;
export const DefaultSmearMinCoherence = 0.35;
export const DefaultSmearMinEdgePixels = 16;

export type SmearFrameVerdict = 'static' | 'blurred' | 'borderline' | 'strobing';
export type SmearOverallVerdict = 'no_high_motion' | 'blurred' | 'borderline' | 'strobing';

export interface SmearFrameSample {
  frame: number;
  time_seconds: number;
  mad: number;
  motion_vx: number;
  motion_vy: number;
  motion_speed_px: number;
  motion_angle_deg: number;
  coherence: number;
  changed_pixels: number;
  along_energy: number;
  cross_energy: number;
  smear_ratio: number;
  verdict: SmearFrameVerdict;
}

export interface SmearSummary {
  total_frames: number;
  high_motion_frames: number;
  blurred_frames: number;
  borderline_frames: number;
  strobing_frames: number;
  mean_smear_ratio: number | null;
  median_smear_ratio: number | null;
  min_smear_ratio: number | null;
  max_smear_ratio: number | null;
  mean_speed_px: number;
  strobing_ratio: number;
  verdict: SmearOverallVerdict;
}

export interface SmearReport {
  schema_version: typeof SmearProbeSchemaVersion;
  path: string;
  video_sha256?: string;
  fps: number;
  scan_width: number;
  scan_height: number;
  strobing_threshold: number;
  blurred_threshold: number;
  passed: boolean;
  summary: SmearSummary;
  high_motion_samples: SmearFrameSample[];
}

export interface SmearAnalyzerConfig {
  width: number;
  height: number;
  fps: number;
  motionMadThreshold?: number;
  minSpeedPx?: number;
  strobingThreshold?: number;
  blurredThreshold?: number;
  changePixelThreshold?: number;
  edgeMinGrad?: number;
  minCoherence?: number;
}

export interface MotionEstimate {
  vx: number;
  vy: number;
  dirX: number;
  dirY: number;
  speedPx: number;
  angleDeg: number;
  coherence: number;
  matchedBlocks: number;
}
