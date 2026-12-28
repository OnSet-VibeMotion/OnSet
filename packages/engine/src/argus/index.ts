// Package argus: unified white-box critic suite, millisecond post-write gate, and cross-platform shot fingerprinting.

export {
  compareShotFingerprints,
  computeShotFingerprint,
  DefaultFingerprintRelativePath,
  DefaultQuantizeStep,
  defaultFingerprintPath,
  loadBaselineFingerprint,
  loadShotFingerprint,
  quantizeFloat,
  saveShotFingerprint,
} from './fingerprint';
export {
  type ActivityRollbackReceipt,
  type CheckpointRollbackReceipt,
  DefaultMaxFarPixelsPct,
  DefaultMinDetailRatio,
  DefaultMinLumaRatio,
  evaluateKeepOrRevert,
  type KeepOrRevertOptions,
  type KeepOrRevertReason,
  type KeepOrRevertReasonCode,
  type KeepOrRevertReport,
  type KeepOrRevertRollbackReceipt,
  type KeepOrRevertVerdict,
} from './keep-or-revert';
export { type PostWriteRoutePlan, routeModifiedFiles, runPostWriteGate } from './post-write-gate';
export { runArgusPreflightSync, runArgusSuite } from './suite';
export {
  ArgusAllChecks,
  type ArgusCheckName,
  type ArgusCheckSummary,
  type ArgusInputs,
  type ArgusIssue,
  type ArgusIssueSeverity,
  type ArgusMode,
  type ArgusPreflightCheckName,
  ArgusPreflightChecks,
  type ArgusSkippedCheck,
  type ArgusSuiteOptions,
  type ArgusSuiteReport,
  type CompareFingerprintOptions,
  type ComputeFingerprintOptions,
  type FileDiff,
  type FingerprintComparison,
  type FingerprintFileEntry,
  type FrameDrift,
  type FrameWindow,
  type PostWriteGateOptions,
  type PostWriteGateReport,
  type ShotFingerprint,
} from './types';
