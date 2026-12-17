// Package beat：无配音卡点的时间契约。

export type { Media, Writer } from './analyze';
export { analyze, doctor, pythonFor, writeClick, writeDraftAndClick } from './analyze';
export type {
  AnchorROI,
  AnchorSfxBinding,
  AnchorSpec,
  AnchorsFileData,
  AnchorType,
  AnchorVisual,
  AnchorVisualMetric,
  ResolveAnchorsOptions,
  ResolvedAnchor,
  ResolvedAnchorTable,
  ResolvedSfxCue,
  SfxPeakTiming,
} from './anchors';
export {
  AnchorsSchemaVersion,
  hasAnchors,
  loadAnchors,
  loadAndResolveAnchors,
  parseAnchorsData,
  readAnchorsFile,
  resolveAnchors,
  resolveSfxPeakTiming,
} from './anchors';
export type {
  AnalyzeAudioCuesOptions,
  AnalyzePcmAudioCuesOptions,
  AudioCueEvent,
  AudioCuesReport,
  BandWeights,
  CueBand,
  EnergyEnvelopeBin,
} from './audio_cues';
export {
  AudioCuesEnvelopeBinSec,
  AudioCuesFftSize,
  AudioCuesHopSize,
  AudioCuesLowMaxHz,
  AudioCuesMidMaxHz,
  AudioCuesSampleRate,
  AudioCuesSchemaVersion,
  analyzeAudioCues,
  analyzePcmAudioCues,
  DefaultMinRegularityForBpm,
  deriveGridFromAudioCues,
  fftInPlace,
  writeAudioCuesJSON,
} from './audio_cues';
export type { Cue, Local, LocalHit } from './cue';
export { CueDataFile, cueToJSON, cueType, encodeLocal, findRoot, gridRef, gridSHA, sliceGrid, verifyCue } from './cue';
export type { DemoGrooveOptions, DemoGroovePcm, DemoGrooveResult, DemoGrooveStyle } from './demo_groove';
export {
  DefaultDemoGrooveBpm,
  DefaultDemoGrooveDurationSec,
  DemoGrooveChannels,
  DemoGrooveSampleRate,
  generateDemoGroove,
  MaxDemoGroovePeakLinear,
  synthesizeDemoGroovePcm,
  TargetDemoGrooveRmsDbfs,
} from './demo_groove';
export type { EnvOptions } from './env';
export {
  BasePythonEnv,
  DefaultCheckpoint,
  EnvDirEnv,
  ensureEnv,
  envDir,
  envPython,
  envReady,
  hasBasePython,
  requireEnv,
  UVPythonVersion,
  uvPythonDir,
} from './env';
export type { Bar, Grid, Summary } from './grid';
export {
  checkTrack,
  confirm,
  frameOf,
  gridBars,
  gridProblems,
  gridToJSON,
  loadGrid,
  newGrid,
  readDraft,
  regrid,
  saveDraft,
  summarize,
  summaryString,
  totalFrames,
} from './grid';
export type { Plan, PlannedShot, Segment } from './plan';
export { cutFrames, layout, loadPlan } from './plan';
export type { Config } from './store';
export {
  AnalysisFile,
  AnalyzerVersion,
  AnchorsFile,
  ClickFile,
  ConfigFile,
  CuesFile,
  DefaultConfig,
  DraftFile,
  enabled,
  GridFile,
  isNotExist,
  loadConfig,
  localPath,
  PlanFile,
  Store,
  TrackFile,
} from './store';
export type { MediaChecker, Track } from './track';
export { importTrack, loadTrack, trackAudioPath, trackToJSON } from './track';
