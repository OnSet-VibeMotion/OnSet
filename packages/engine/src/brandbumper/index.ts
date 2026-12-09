export { BumperTruePeakCeilingDB, type SynthesizeBumperAudioResult, synthesizeBumperAudio } from './audio';
export { bumperCacheDir, bumperCacheKey, bumperCachePath, readBumperCache } from './cache';
export {
  cleanSourceNameFor,
  recordProjectBumperCleanSource,
  recoverPendingCommitUnlocked,
  recoverProjectBumperPending,
  type StagedCleanSource,
  stageProjectBumperCleanSourceUnlocked,
} from './clean_source';
export {
  type ApplyProjectBumpersOptions,
  applyProjectBrandBumpers,
  resolveContainedVideoTarget,
} from './project_apply';
export {
  acquireBumperLock,
  assertReceiptPathSafe,
  type BumperReceiptStore,
  deleteBumperReceipt,
  matchingBumperReceipt,
  type PendingBumperCommit,
  readBumperReceipt,
  readReceiptStore,
  sha256FileSync,
  withProjectBumperLock,
  writeBumperReceipt,
  writeReceiptStore,
} from './receipt';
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
