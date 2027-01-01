/**
 * Shared constants for Disney motion curves and the 7-stem psychoacoustic synth.
 * Inspired by MarcelinoBudiman/make-disney-animation (MIT). No upstream source was copied.
 */
export const PsychoSampleRate = 48_000;
export const PsychoBitDepth = 16 as const;
export const PsychoChannels = 2 as const;
export const VacuumHoldMinSec = 0.2;
export const VacuumHoldMaxSec = 0.3;
export const TremorHzMin = 60;
export const TremorHzMax = 140;
export const ImpactFlashFrames = 2;
/** -1 dBFS. The mix is scaled under this before it is written as 16-bit PCM. */
export const DefaultPeakCeiling = 10 ** (-1 / 20);

export const SevenStemNames = [
  'sub-bass',
  'anticipation-tremor',
  'vacuum',
  'impact-crack',
  'spring-tail',
  'whoosh',
  'room-ambience',
] as const;
export type SevenStemName = (typeof SevenStemNames)[number];

export function clampUnit(value: number, min: number, max: number, label: string): number {
  if (!Number.isFinite(value)) throw new Error(`${label} 必须是有限数字`);
  return Math.min(max, Math.max(min, value));
}
