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
  checkMotionContinuity,
  type FinalFrameContractOptions,
  type FinalFrameContractReport,
  type MotionContinuityOptions,
  type MotionContinuityReport,
  type MotionFrameMetric,
  verifyFinalFrameContract,
} from './contract';
export {
  type CustomBrandAsset,
  type LoadBrandLogoOptions,
  loadBrandLogoFile,
  MaxBrandLogoBytes,
  resolveCustomBrandAsset,
  SupportedBrandLogoExts,
} from './logo_analyze';
export {
  type AccentAnalysis,
  DefaultBrandAccent,
  parseCssColor,
  perceivedLuminance,
  type RgbSample,
  rgbToHex,
  rgbToHsl,
  selectDominantAccentColor,
} from './logo_color';
export { inspectRasterLogo, type RasterLogoInfo } from './logo_raster';
export { MaxSvgTextBytes, type SanitizedBrandSvg, type SvgSemanticPart, sanitizeBrandSvg } from './logo_svg';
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
export {
  type EnsureBumperOptions,
  ensureBrandBumper,
  type NormalizedBumperSpec,
  resolveBumperBrowser,
} from './render';
export {
  type StitchBumpersOptions,
  type StitchBumpersResult,
  shiftSrtTimestamps,
  stitchVideoWithBumpers,
} from './stitch';
export { buildBumperHtml, formatAspectHudLabel } from './template';
export { buildCustomBumperHtml } from './template_custom';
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
  CustomBumperVersion,
} from './types';
