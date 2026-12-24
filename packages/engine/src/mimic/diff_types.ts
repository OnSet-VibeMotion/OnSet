import type { MimicBrandKit, MimicMode } from './clone_types';

export interface MimicDiffOptions {
  mode?: MimicMode;
  minScore?: number;
  outDir?: string;
  brandKit?: MimicBrandKit;
  sensitivity?: number;
  env?: Record<string, string>;
  signal?: AbortSignal;
}

export interface DiffShotDiagnostic {
  index: number;
  referenceStartSec: number;
  candidateSampleSec: number | null;
  cutOffsetMs: number | null;
  rgbSimilarity: number | null;
  paletteDistance: number;
  visualScore: number;
  verdict: 'pass' | 'warn' | 'repair';
  reasons: Array<'cut_offset_high' | 'palette_drift' | 'frame_mismatch' | 'missing_candidate_frame'>;
}

export interface CutAlignment {
  medianOffsetMs: number;
  maxOffsetMs: number;
  matchedCuts: number;
  missingCuts: number[];
  extraCuts: number[];
  cutScore: number;
}

export interface FrameSimilarity {
  rgbScore: number | null;
  paletteScore: number;
  referenceFramesAvailable: boolean;
  sampleCount: number;
}

export interface PaletteAdherence {
  score: number;
  distance: number;
  moodMatch: boolean;
  referenceMood: 'dark' | 'light';
  candidateMood: 'dark' | 'light';
}

export interface CadenceAdherence {
  score: number;
  medianShotSec: number;
  referenceMedianShotSec: number;
  cutsPerMinute: number;
  referenceCutsPerMinute: number;
  pacingMatch: boolean;
}

export interface MotionAdherence {
  score: number;
  averageEnergy: number;
  referenceAverageEnergy: number;
  distribution: Record<string, number>;
  referenceDistribution: Record<string, number>;
}

export interface SeamCleanliness {
  score: number;
  deadBlackFrames: number[];
  checkedFrames: number;
}

export interface CloneDeliveryGates {
  durationToleranceSec: number;
  fpsTolerance: number;
  referenceCanvas: { width: number; height: number; fps: number };
  failures: Array<'duration_delta_exceeded' | 'canvas_mismatch' | 'fps_mismatch'>;
}

export interface MimicDiffReport {
  schemaVersion: 1;
  mode: MimicMode;
  source_assets_copied: false;
  reference: { kind: 'video' | 'probe'; path: string };
  candidate: { path: string; width: number; height: number; fps: number; durationSec: number; shotCount: number };
  minScore: number;
  overallScore: number;
  passed: boolean;
  durationDeltaSec?: number;
  durationScore?: number;
  deliveryGates?: CloneDeliveryGates;
  cutAlignment?: CutAlignment;
  visualScore?: number;
  frameSimilarity?: FrameSimilarity;
  cadenceScore?: number;
  shots?: DiffShotDiagnostic[];
  paletteAdherence?: PaletteAdherence;
  cadenceAdherence?: CadenceAdherence;
  motionAdherence?: MotionAdherence;
  seamCleanliness?: SeamCleanliness;
  reportPath?: string;
  stripPath?: string;
}

export interface MimicDiffResult {
  report: MimicDiffReport;
  reportPath?: string;
  stripPath?: string;
}
