export type {
  AVBacktestAnchor,
  AVBacktestAnchorReport,
  AVBacktestOptions,
  AVBacktestReport,
  AVBacktestROI,
  AVBacktestSfxRef,
  AVBacktestSfxResult,
  AVBacktestSummary,
  AVBacktestVerdict,
} from './av_backtest';
export {
  AVBacktestSchemaVersion,
  DefaultAVToleranceFrames,
  DefaultAVVisualWindowFrames,
  MaxAVToleranceFrames,
  runAVBacktest,
  writeAVBacktestReportJSON,
} from './av_backtest';
export {
  computeMeasuredOutputOffset,
  DefaultAudioSampleRate,
  DefaultAudioSearchWindowSeconds,
  DefaultMaxOffsetSpreadSeconds,
  DefaultMinAudioCorrelation,
  DefaultMinReliableMatchesForOffset,
  DefaultMinVisualDelta,
  detectVisualPeak,
  locateEnergyPeakInStem,
  matchAudioTemplate,
} from './av_backtest_signal';
export type { DecodeMonoFloat32Options } from './beat';
export { decodeMonoFloat32PCM, writeWAV } from './beat';
export { drawTileBadge, sanitizeBadgeText } from './bitmap_badge';
export type {
  BlinkAnalyzerConfig,
  BlinkEventKind,
  BlinkMapEvent,
  BlinkMapOptions,
  BlinkMapReport,
  BlinkMapSummary,
} from './blink_map';
export {
  analyzeBlinkFrames,
  analyzeBlinkMap,
  BlinkMapAccumulator,
  BlinkMapSchemaVersion,
  DefaultBlackFlashLuma,
  DefaultBlinkScanWidth,
  DefaultChromaSpikeThreshold,
  DefaultFailScoreThreshold,
  DefaultFlickerStepThreshold,
  DefaultFlickerWindowFrames,
  DefaultMinAlternations,
  DefaultReturnMadTolerance,
  DefaultReturnTolerance,
  DefaultSpikeDeltaThreshold,
  DefaultWhiteFlashLuma,
  readBlinkMapForVideo,
  summarizeBlinkMap,
  writeBlinkMapReportJSON,
} from './blink_map';
export type { BumperStreamLayout, ConcatBumperPartsOptions, EncodeBumperMp4Options, MediaChapter } from './bumper';
export {
  addSilentAudioTrack,
  alignMainAudioToVideoDuration,
  concatBumperParts,
  conformBumperClip,
  encodeBumperVideoFromPngPipe,
  probeBumperStreamLayout,
  stripBumperAudio,
} from './bumper';
export * from './bumper_meta';
export { contactSheetImages, contactSheetPadding, cropImage } from './contact';
export type {
  ContactSheetOptions,
  ContactSheetResult,
  ContactSheetTileInput,
  ContactSheetTileMeta,
  VideoContactSample,
} from './contact_sheet';
export {
  composeContactSheet,
  defaultContactSheetColumns,
  formatTileBadge,
  labeledContactSheetFromVideo,
  writeLabeledContactSheet,
} from './contact_sheet';
export type {
  AccumulatorConfig,
  AttentionHoldRange,
  CutBoundaryInput,
  CutMotionContinuity,
  FilmMetricsOptions,
  FilmMetricsReport,
  FilmMetricsSummary,
  HeldSegment,
} from './film_metrics';
export {
  analyzeFilmFrames,
  computeCutContinuity,
  DefaultBlackoutLumaThreshold,
  DefaultCenterBoxFraction,
  DefaultEdgeGradThreshold,
  DefaultFilmMetricsWidth,
  DefaultFlashLumaThreshold,
  DefaultHeldMadThreshold,
  DefaultVignetteCornerFraction,
  FilmMetricsAccumulator,
  FilmMetricsSchemaVersion,
  measureSeamMotionContinuity,
  readFilmMetricsForVideo,
  runFilmMetrics,
  writeFilmMetricsReportJSON,
} from './film_metrics';
export type {
  FrameQCAudioSummary,
  FrameQCEdge,
  FrameQCIssue,
  FrameQCKind,
  FrameQCOptions,
  FrameQCReport,
  FrameQCScene,
  FrameQCSeverity,
  FrameQCSummary,
  FrameQCVerdict,
} from './frame_qc';
export {
  DefaultAudioClipPeakDB,
  DefaultBlackMinFrames,
  DefaultBlackPixelThreshold,
  DefaultEdgeBandRatio,
  DefaultFlashDelta,
  DefaultFlashNeighborTolerance,
  DefaultFlatRangeThreshold,
  DefaultFrameQCWidth,
  DefaultFreezeFailMultiplier,
  DefaultFreezeNoise,
  DefaultFreezeSeconds,
  DefaultFreezeWarnMultiplier,
  DefaultMinEdgeFrames,
  DefaultSilenceMinSeconds,
  FrameQCSchemaVersion,
  mapFrameRangeToScenes,
  readFrameQCForVideo,
  readFrameQCSummary,
  runFrameQC,
  summarizeFrameQC,
  writeFrameQCReportJSON,
} from './frame_qc';
export type { CropRect } from './image';
export { cropImages, pngSize, shrinkPNG } from './image';
export type {
  BoundaryComparison,
  BoundaryVerdict,
  CompareJoinsOptions,
  JoinEvent,
  JoinKind,
  JoinProfileConfig,
  JoinProfileOptions,
  JoinProfileReport,
  JoinProfileSummary,
  JoinSegmentComparison,
  RestraintAdvisory,
  RestraintAdvisoryCode,
  SegmentTransitionSpec,
} from './join-profile';
export {
  analyzeJoinProfile,
  analyzeJoinProfileFrames,
  compareJoinsAgainstSegments,
  compareRgbFrames,
  DefaultActiveDeltaThreshold,
  DefaultCellDiffThreshold,
  DefaultGapToleranceFrames,
  DefaultHardCutMaxFrames,
  DefaultHardCutPeakThreshold,
  DefaultJoinProfileHeight,
  DefaultJoinProfileWidth,
  DefaultMaxSoftJoinSeconds,
  DefaultMinChangedCellRatio,
  DefaultMinSceneDelta,
  isCheesyPresetTransitionEffect,
  isTransitionMotionEffect,
  JoinProfileAccumulator,
  JoinProfileSchemaVersion,
  MaxRecommendedWhipPanCount,
  writeJoinProfileReportJSON,
} from './join-profile';
export {
  convertImageToPngRgba,
  cropImageToPng,
  encodeRgbImageToJpeg,
  probeImageDimensions,
} from './layer_media';
export type { AudioLevels, EbuR128Loudness, ProgramLoudness } from './loudness';
export {
  measureAudioLevels,
  measureEbur128Loudness,
  measureEbur128WavBuffer,
  parseEbur128Summary,
  rmsToDB,
  SilenceFloorDB,
} from './loudness';
export type {
  MasterPeakMeasurement,
  MasterPeakRepairAttempt,
  MasterPeakRepairResult,
  MasterPeakRepairStatus,
  RepairMasterTruePeakOptions,
} from './master_peak_repair';
export {
  computeTruePeakFromFloatPcm,
  DefaultMasterPeakCeilingDbtp,
  DefaultRepairAudioBitrate,
  MasterPeakMarginDb,
  MaxMasterPeakAttenuationDb,
  MaxMasterPeakRepairAttempts,
  measureMasterTruePeak,
  reencodeAudioAttenuated,
  repairMasterTruePeak,
} from './master_peak_repair';
export type {
  Audio,
  AudioStream,
  ExtractedFrame,
  FrameReport,
  FrameStats,
  Media,
  Region,
  Report,
  Spec,
  VideoStream,
} from './mediaprobe';
export {
  AudioAbsent,
  AudioIgnore,
  AudioPresent,
  audioStream,
  checkSpec,
  frameReportToJSON,
  isBlank,
  isDark,
  isFlat,
  meanAbsoluteDifference,
  mediaToJSON,
  ReportSchemaVersion,
  reportToJSON,
  validateSpec,
  videoFPS,
  videoResolution,
  videoStream,
  writeFrameReportJSON,
  writeReportJSON,
} from './mediaprobe';
export type { CueClampRecord, MixCue, MixOptions } from './mix';
export {
  buildLimiterFilter,
  DefaultCuePeakCeilingDB,
  DefaultMixIntegratedLUFS,
  DefaultMixLoudnessTolerance,
  DefaultMixTruePeakMax,
  decodedSamples,
  MixOutputs,
  MixSampleRate,
  mixProgram,
  parseEbur128TruePeak,
} from './mix';
export type { MixStemDspResult } from './mix_dsp';
export {
  applyEventDuckingToStem,
  applyMixStemDsp,
  applyRoomReverbToStem,
  decodeStereoFloat32PCM,
  encodeStereoFloat32Wav,
} from './mix_dsp';
export type { MotionEnergyFrame, MotionPeak, MotionPeakAnalysis, MotionPeakOptions } from './motion_peaks';
export {
  DefaultMotionAnalysisHeight,
  DefaultMotionAnalysisWidth,
  DefaultMotionPeakDistanceFrames,
  DefaultMotionPeakProminence,
  DefaultSceneChangeEnergy,
  detectMotionPeaks,
  pickMotionPeaks,
  sampleAtFrame,
  samplesPerFrame,
} from './motion_peaks';
export type { RgbImage } from './png_codec';
export { decodePngRgb, encodePngRgb, resizeRgb } from './png_codec';
export type { EncodePreviewMp4Options } from './preview_encode';
export {
  computePreviewDimensions,
  DefaultPreviewCRF,
  encodePreviewVideoFromPngPipe,
  PreviewX264Preset,
  transcodeHalfResPreview,
} from './preview_encode';
export type { EncodeRawRgbaMp4Options, EncodeRawRgbMp4Options } from './raw_encode';
export {
  DefaultRawEncodeCRF,
  DefaultRawEncodePreset,
  DefaultRawRgbaEncodeCRF,
  DefaultRawRgbaEncodePreset,
  encodeRawRgbaVideoFromPipe,
  encodeRawRgbVideoFromPipe,
} from './raw_encode';
export * from './review_preview';
export type { RgbFrame } from './rgb_frames';
export { decodeRgbFrames, extractExactPngs } from './rgb_frames';
export type { AlphaBBox, PngAlphaReport, RgbaImage } from './rgba_image';
export { analyzePngAlpha, analyzeRgbaAlpha, decodePngRgba, encodePngRgba, resizeRgba } from './rgba_image';
export type { SeamPairStats, SeamSheetOptions, SeamSheetReport } from './seam_sheet';
export {
  buildSeamSheet,
  DefaultBoardMaxColumns,
  DefaultBoardSampleCount,
  DefaultSeamTileWidth,
} from './seam_sheet';
export type {
  InspectSfxAudioOptions,
  NormalizeSfxAudioOptions,
  NormalizeSfxAudioResult,
  PcmAcousticSummary,
  SfxAcousticProfile,
  SfxSilenceRecommendation,
  SfxTailCharacter,
  SfxTailEnergyProfile,
  SfxTailSegment,
} from './sfx_audio';
export {
  analyzeInterleavedPcm16,
  computeRecommendedSfxGain,
  DefaultSfxSilenceThresholdDB,
  DefaultSfxTargetLUFS,
  DefaultSfxTruePeakMaxDB,
  inspectSfxAudio,
  normalizeSfxAudio,
} from './sfx_audio';
export type {
  SmearAnalyzerConfig,
  SmearFrameSample,
  SmearFrameVerdict,
  SmearOverallVerdict,
  SmearProbeOptions,
  SmearReport,
  SmearSummary,
} from './smear';
export {
  analyzeDirectionalSmear,
  analyzeSmearFrames,
  DefaultSmearBlurredThreshold,
  DefaultSmearChangePixelThreshold,
  DefaultSmearEdgeMinGrad,
  DefaultSmearMinCoherence,
  DefaultSmearMinEdgePixels,
  DefaultSmearMinSpeedPx,
  DefaultSmearMotionMadThreshold,
  DefaultSmearScanWidth,
  DefaultSmearStrobingThreshold,
  estimateDominantMotion,
  measureDirectionalSmearRatio,
  SmearAccumulator,
  SmearProbeSchemaVersion,
  writeSmearReportJSON,
} from './smear';
export type { VerifyOptions } from './toolchain';
export { newToolchain, Toolchain } from './toolchain';
export type {
  BridgeTargetSpec,
  ClipBridgeSlice,
  SpliceClipBridgesOptions,
  SynthesizeBridgeOptions,
  TransitionBridgePrimitive,
} from './transition_bridge';
export { buildBridgeFilterGraph, spliceClipWithBridges, synthesizeTransitionBridge } from './transition_bridge';
export * from './visual_diff';
export { patchVoice } from './voicepatch';
export * from './xt_slitscan';
