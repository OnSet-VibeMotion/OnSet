export {
  type BlenderBridgeCommon,
  type BlenderEngine,
  type BlenderRenderPreset,
  type BlenderRunnerFn,
  type ExportGlbOptions,
  exportGlbForStage,
  type GlbAssetManifest,
  type GlbBounds,
  type RenderBlenderSceneOptions,
  renderBlenderToScene,
} from './bridge';
export {
  type BlenderCheckpoint,
  BlenderCheckpointDirectory,
  type CheckpointStoreOptions,
  listCheckpoints,
  type PruneCheckpointsOptions,
  pruneCheckpoints,
  type RestoreCheckpointResult,
  restoreCheckpoint,
  type SaveCheckpointOptions,
  saveCheckpoint,
} from './checkpoint';
export {
  type BlenderDaemonCapabilities,
  BlenderDaemonClient,
  type BlenderDaemonCommand,
  type BlenderDaemonOptions,
  type BlenderDaemonResponse,
  type BlenderDaemonStarted,
  type BlenderDaemonUnavailable,
  detectFastBridge,
  type FastBridgeCapability,
} from './daemon';
export { BlenderDaemonSentinel, blenderDaemonPythonSource, daemonPythonSource } from './daemon-script';
export {
  type BlenderDetection,
  type BlenderVersion,
  blenderInstallHint,
  blenderVersionSupported,
  type DetectBlenderOptions,
  detectBlender,
  parseBlenderVersion,
} from './detect';
export {
  compareDreamImages,
  DefaultDreamLoopIterations,
  DefaultDreamLoopScore,
  type DreamCriticHints,
  type DreamIteration,
  type DreamLoopEvalOptions,
  type DreamLoopEvaluation,
  type DreamLoopInitOptions,
  type DreamLoopPhase,
  type DreamLoopState,
  type DreamLoopStatus,
  type DreamMetrics,
  evaluateDreamIteration,
  getDreamLoopStatus,
  initDreamLoop,
} from './dream-loop';
export { type EncodeFramesOptions, encodeBlenderFrames, type RenderedFrame } from './encode';
export { type BlenderEnv, defaultExecFile, type ExecFileFn, type ExecFileOptions, type ExecFileResult } from './exec';
export {
  analyzeFlickerFrames,
  FilmFlickerAccumulator,
  type FilmScanOptions,
  type FilmScanReport,
  type FlickerAnalysis,
  type FlickerFrame,
  scanFilmFlicker,
} from './film-scan';
export {
  parseFrames,
  parseResolution,
  parseSafeArea,
  type SafeArea,
  safeAreaArgument,
} from './paths';
export { type BuiltinBlenderTool, BuiltinBlenderTools, isBuiltinBlenderTool } from './py_tools';
export {
  auditBlenderRig,
  RigAuditChecklist,
  type RigAuditOptions,
  type RigAuditReport,
  type RigAuditUnavailable,
  rigAuditPythonSource,
} from './rig-audit';
export {
  BlenderJsonSentinel,
  BlenderProcessError,
  type BlenderRunResult,
  DefaultBlenderTimeoutMs,
  parseBlenderJson,
  type RunBlenderOptions,
  runBlender,
} from './runner';
export { type BlenderSceneOptions, type BlenderSceneResult, writeBlenderScene } from './scene_wrapper';
export {
  calibrateLinearTiming,
  computeShotLockCropBoxes,
  DefaultShotLockBudgetSeconds,
  fstopFloorForSize,
  lockBlenderShot,
  MaxShotLockCropSize,
  MinShotLockReachSamples,
  parseShotLockContract,
  readShotLockContract,
  type ShotLockContract,
  type ShotLockCropBox,
  ShotLockCropFiles,
  type ShotLockCropTag,
  type ShotLockOptions,
  type ShotLockReceipt,
  type ShotLockResult,
  ShotLockRuleNames,
  type ShotLockTiming,
  type ShotLockUnavailable,
  type ShotSize,
  verifyShotLockReceipt,
} from './shot-lock';
export { ShotLockCropTags, shotLockPythonSource } from './shot-lock-script';
export {
  type CanonicalViewportView,
  CanonicalViewportViews,
  type CapturedViewport,
  captureBlenderViewports,
  captureViewportViews,
  type ViewportCaptureOptions,
  type ViewportCaptureResult,
  type ViewportCaptureUnavailable,
  viewportCapturePythonSource,
} from './viewport-capture';
