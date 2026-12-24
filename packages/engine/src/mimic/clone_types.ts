import type { MotionLevel, SeamType, StylePalette } from './types';

export type MimicMode = 'clone' | 'remix';

export interface MimicBrandKit {
  primary?: string;
  accent?: string;
  background?: string;
  ink?: string;
  brandName?: string;
  font?: string;
}

export interface CloneCanvas {
  width: number;
  height: number;
  fps: number;
  fpsRational: string;
  aspect: string;
  totalDurationSec: number;
}

export interface CloneShot {
  index: number;
  anchorType: 'frame' | 'srt_cue';
  startSec: number;
  endSec: number;
  durationSec: number;
  narrationText?: string;
  srtCueRange?: [number, number];
  motionLevel: MotionLevel;
  easing: string;
  transitionIn: SeamType;
  paletteHex: string[];
  layoutHint: string;
  directorPrompt: string;
}

export interface OnsetSceneSkeleton {
  id: string;
  duration_seconds: number;
  output: 'out.mp4';
  text: string;
  start_seconds: number;
  end_seconds: number;
  canvas: { width_px: number; height: number; fps: number };
  design: {
    palette: string[];
    motion_level: MotionLevel;
    easing: string;
    transition_in: SeamType;
    layout_hint: string;
  };
  prompt: string;
}

export interface ClonePlan {
  schemaVersion: 1;
  mode: MimicMode;
  source_assets_copied: false;
  canvas: CloneCanvas;
  palette: StylePalette;
  brandKit?: { name?: string; font?: string };
  wcagContrast: { ratio: number; minimum: 4.5; passed: boolean; adjusted: boolean };
  timing?: { source: 'voice.srt'; cadenceScale: number; wordAnchored: true };
  shots: CloneShot[];
  onsetSceneSkeletons: OnsetSceneSkeleton[];
}

export interface ClonePlanOptions {
  mode?: MimicMode;
  scriptText?: string;
  scriptFile?: string;
  srtPath?: string;
  brandKit?: MimicBrandKit;
  outDir?: string;
  maxShots?: number;
  sensitivity?: number;
  env?: Record<string, string>;
  signal?: AbortSignal;
}

export interface ClonePlanResult {
  plan: ClonePlan;
  outDir: string;
  clonePlanPath: string;
  cloneMDPath: string;
}
