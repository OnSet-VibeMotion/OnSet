export { BumperTruePeakCeilingDB, type SynthesizeBumperAudioResult, synthesizeBumperAudio } from './audio';
export { bumperCacheDir, bumperCacheKey, bumperCachePath, readBumperCache } from './cache';
export { type EnsureBumperOptions, ensureBrandBumper, resolveBumperBrowser } from './render';
export {
  type ApplyProjectBumpersOptions,
  applyProjectBrandBumpers,
  matchingBumperReceipt,
  readBumperReceipt,
  type StitchBumpersOptions,
  type StitchBumpersResult,
  shiftSrtTimestamps,
  stitchVideoWithBumpers,
  writeBumperReceipt,
} from './stitch';
export { buildBumperHtml, formatAspectHudLabel } from './template';
export {
  BumperCacheDirEnv,
  type BumperCacheEntry,
  BumperChannels,
  BumperCodec,
  BumperDurations,
  type BumperKind,
  BumperPixelFormat,
  type BumperReceipt,
  BumperReceiptRelPath,
  BumperSampleRate,
  BumperScheme,
  type BumperSpec,
  BumperVersion,
  bumperDurationSeconds,
  bumperFrameCount,
} from './types';
