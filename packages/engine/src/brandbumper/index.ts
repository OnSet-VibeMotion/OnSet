export { BumperTruePeakCeilingDB, type SynthesizeBumperAudioResult, synthesizeBumperAudio } from './audio';
export { bumperCacheDir, bumperCacheKey, bumperCachePath, readBumperCache } from './cache';
export {
  type ApplyProjectBumpersOptions,
  applyProjectBrandBumpers,
  deleteBumperReceipt,
  matchingBumperReceipt,
  readBumperReceipt,
  recordProjectBumperCleanSource,
  resolveContainedVideoTarget,
  writeBumperReceipt,
} from './project_apply';
export { type EnsureBumperOptions, ensureBrandBumper, resolveBumperBrowser } from './render';
export {
  type StitchBumpersOptions,
  type StitchBumpersResult,
  shiftSrtTimestamps,
  stitchVideoWithBumpers,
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
