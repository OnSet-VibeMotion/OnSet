/** Public, deterministic Style DNA schema written by onset mimic probe. */
export const StyleDNASchemaVersion = 1;

export type Mood = 'dark' | 'light';
export type MotionLevel = 'static' | 'gentle' | 'kinetic' | 'whip';
export type SeamType = 'none' | 'hard_cut' | 'soft_dissolve' | 'flash_cut' | 'whip_or_motion_cut';
export type Direction = 'static' | 'left' | 'right' | 'up' | 'down' | 'mixed';

export interface Oklab {
  l: number;
  a: number;
  b: number;
}

export interface PaletteSwatch {
  hex: string;
  share: number;
  oklab: [number, number, number];
}

export interface StylePalette {
  background: string;
  surface: string;
  primary: string;
  secondary: string;
  accent: string;
  ink: string;
  inkMuted: string;
  mood: Mood;
  contrastRatio: number;
  swatches: PaletteSwatch[];
}

export interface AudioEnergyProfile {
  rmsDb: number;
  dynamicRangeDb: number;
  onsetRatePerSec: number;
}

export interface Cadence {
  shotCount: number;
  avgShotSec: number;
  medianShotSec: number;
  minShotSec: number;
  maxShotSec: number;
  cutsPerMinute: number;
  pacing: 'fast' | 'medium' | 'measured';
  bpmHint?: number;
  audioEnergyProfile?: AudioEnergyProfile;
}

export interface ShotMotion {
  level: MotionLevel;
  energy: number;
  entranceWindowSec: number;
  exitWindowSec: number;
  dominantDirection: Direction;
  centerOfMassDrift: [number, number];
  easing: string;
  peakFrame: number;
}

export interface MotionProfile {
  averageEnergy: number;
  dominantDirection: Direction;
  recommendedEasing: string;
  entranceWindowSec: number;
  exitWindowSec: number;
}

export interface MimicTransition {
  atFrame: number;
  atSec: number;
  type: Exclude<SeamType, 'none'>;
  score: number;
  seamSheetPath: string;
}

export interface TransitionBreakdown {
  hard_cut: number;
  soft_dissolve: number;
  flash_cut: number;
  whip_or_motion_cut: number;
  cuts: MimicTransition[];
}

export interface TypographyProfile {
  captionBandPresent: boolean;
  captionBand: 'top' | 'center' | 'bottom' | 'none';
  displayWeight: 'regular' | 'semibold' | 'bold';
  bodyLineHeight: number;
}

export interface LayoutProfile {
  topInk: number;
  centerInk: number;
  bottomInk: number;
  letterboxDetected: boolean;
  safeZone: { top: number; right: number; bottom: number; left: number };
}

/** endFrame is exclusive. All seconds are rational frame time floored to six decimals. */
export interface MimicShot {
  index: number;
  startFrame: number;
  endFrame: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  paletteHex: string[];
  motionLevel: MotionLevel;
  motion: ShotMotion;
  seamInType: SeamType;
  keyframePath: string;
  burstPath: string;
  seamSheetPath: string;
}

export interface StyleDNA {
  schema_version: typeof StyleDNASchemaVersion;
  source_assets_copied: false;
  source: {
    filename: string;
    width: number;
    height: number;
    fps: number;
    fpsRational: string;
    durationSec: number;
    frameCount: number;
    aspect: string;
    hasAudio: boolean;
  };
  palette: StylePalette;
  cadence: Cadence;
  motion: MotionProfile;
  transitions: TransitionBreakdown;
  typography: TypographyProfile;
  layout: LayoutProfile;
  shots: MimicShot[];
}

export interface ProbeOptions {
  outDir?: string;
  maxShots?: number;
  sensitivity?: number;
  env?: Record<string, string>;
  signal?: AbortSignal;
}

export interface ProbeResult {
  dna: StyleDNA;
  outDir: string;
  styleDNAPath: string;
  videoMDPath: string;
}
