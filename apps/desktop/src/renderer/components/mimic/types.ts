export interface MimicPalette {
  background: string;
  surface: string;
  primary: string;
  secondary: string;
  accent: string;
  ink: string;
  inkMuted: string;
  mood: 'dark' | 'light';
  contrastRatio: number;
  swatches: Array<{ hex: string; share: number; oklab: [number, number, number] }>;
}

export interface MimicCadence {
  shotCount: number;
  avgShotSec: number;
  medianShotSec: number;
  cutsPerMinute: number;
  pacing: 'fast' | 'medium' | 'measured';
  bpmHint?: number;
  audioEnergyProfile?: { rmsDb: number; dynamicRangeDb: number; onsetRatePerSec: number };
}

export interface MimicShot {
  index: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  motionLevel: 'static' | 'gentle' | 'kinetic' | 'whip';
  keyframePath: string;
  burstPath: string;
}

export interface MimicDNA {
  source: { filename: string; width: number; height: number; durationSec: number; aspect: string; hasAudio: boolean };
  palette: MimicPalette;
  cadence: MimicCadence;
  shots: MimicShot[];
}

export interface MimicProbeResult {
  runId: string;
  dna: MimicDNA;
  videoMd: string;
  artifacts: { keyframes: string[]; bursts: string[]; seams: string[] };
}

export interface MimicStyleSummary {
  id: string;
  slug: string;
  title: string;
  styleKey: string;
  palette?: MimicPalette;
  pacing?: MimicCadence['pacing'];
  createdAt?: string;
}

export const MimicStylesChangedEvent = 'onset:mimic-styles-changed';

export function announceMimicStyleChange(): void {
  window.dispatchEvent(new Event(MimicStylesChangedEvent));
}
