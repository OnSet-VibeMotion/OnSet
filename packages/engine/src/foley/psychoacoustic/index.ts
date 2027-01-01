/** Public API for Disney motion curves and the 7-stem psychoacoustic synthesizer. */

export type { AnticipationSample, ScaleAxis, VacuumWindow, VolumeScales } from './disney-curves';
export {
  anticipationCurve,
  impactFlash,
  impactRecoil,
  vacuumHoldWindow,
  volumePreservingScales,
} from './disney-curves';
export type { SevenStemOptions, SevenStemResult, SevenStemTimeline } from './seven-stem-synth';
export { resolveSevenStemTimeline, synthesizeSevenStemSfx } from './seven-stem-synth';
export type { SevenStemName } from './types';
export {
  DefaultPeakCeiling,
  ImpactFlashFrames,
  PsychoBitDepth,
  PsychoChannels,
  PsychoSampleRate,
  SevenStemNames,
  TremorHzMax,
  TremorHzMin,
  VacuumHoldMaxSec,
  VacuumHoldMinSec,
} from './types';
