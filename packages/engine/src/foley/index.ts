/**
 * 程序化离线拟音与氛围音床引擎（@onset/engine/foley）。
 *
 * 严格守住单镜 `AudioAbsent` 不变量：镜头只输出纯静态 `sfx-events.json`，
 * 由本包离线合成为单条 48kHz 16-bit 立体声 `foley-bed.wav` 喂入 `audio_mix`。
 */
export { type AmbienceRenderOptions, renderAmbienceBed } from './ambience';
export {
  type ApplySeamAudioBridgesOptions,
  type ApplySeamAudioBridgesResult,
  applySeamAudioBridgesToCues,
  type BridgableAudioCue,
  DefaultSeamAudioBridgeSeconds,
  isSeamAudioBridgeMode,
  MaxSeamAudioBridgeSeconds,
  MinSeamAudioBridgeSeconds,
  measureVoiceoverOverlapMs,
  type SeamAudioBridgeMode,
  SeamAudioBridgeModes,
  type SeamAudioBridgeRecord,
  type VoiceoverSpan,
} from './audio_bridge';
export {
  type AutoFoleyEvent,
  type AutoFoleyEventsDocument,
  type AutoFoleyInput,
  type AutoFoleyRenderResult,
  AutoFoleySchemaVersion,
  analyzeAndDraftAutoFoley,
  draftAutoFoleyEvents,
  renderAutoFoley,
  serializeAutoFoleyEvents,
} from './auto_foley';
export {
  type AudioTransient,
  type AVSyncMatch,
  type AVSyncSummary,
  DefaultAVSyncSearchAfterMs,
  DefaultAVSyncSearchBeforeMs,
  detectAudioTransients,
  type MotionAudioSyncReport,
  matchMotionTransients,
  rmsEnvelope,
  type SpectralBalanceBand,
  summarizeSpectralBalance,
  type VerifyMotionAudioSyncOptions,
  verifyMotionAudioSync,
} from './av_sync_verify';
export {
  applyDuckEnvelopeInPlace,
  applyDucking,
  buildDuckEnvelope,
  DefaultDuckProfiles,
  type DuckApplyResult,
  type DuckEnvelopeOptions,
  type DuckEvent,
  type DuckEventKind,
  DuckEventKinds,
  type DuckKindDefaults,
  extractDuckEventsFromFoleyTraces,
  extractDuckEventsFromMixCues,
  isDuckEventKind,
  parseDuckEvents,
  readDuckEventsFile,
} from './ducking';
export {
  DefaultFoleyLoudnessToleranceLU,
  DefaultFoleyTargetLUFS,
  type FoleyLoudnessEvaluation,
  type FoleyLoudnessMeasurer,
  processFoleyLoudness,
} from './loudness';
export {
  type FoleyEventTrace,
  type FoleyRenderReport,
  type FoleySceneSummary,
  type RenderFoleyBedOptions,
  type RenderFoleyBedResult,
  renderFoleyBed,
  type SceneFoleyInput,
  synthesizeFoleyEvent,
} from './mixer';
export {
  type AutoFoleyPaletteId,
  AutoFoleyPaletteIds,
  isAutoFoleyPalette,
  midiToHz,
  pentatonicMidiForIndex,
  pentatonicNoteForIndex,
  synthesizePentatonicHit,
} from './pentatonic_synth';
export { renderPaperPreset } from './presets_paper';
export { type PresetRenderOptions, renderUiPreset, type StereoBuffer } from './presets_ui';
export {
  applyRoomReverb,
  applyRoomReverbInPlace,
  extendSpansForRoom,
  getRoomPreset,
  isRoomPreset,
  type RoomPresetId,
  RoomPresetIds,
  type RoomPresetSpec,
  RoomPresets,
  type RoomReverbOptions,
  roomTailSeconds,
} from './room_reverb';
export {
  type AmbiencePresetId,
  AmbiencePresetIds,
  DefaultAmbienceBedRelPath,
  DefaultFoleyBedRelPath,
  DefaultFoleyReportRelPath,
  type FoleyPresetId,
  FoleyPresetIds,
  isAmbiencePreset,
  isFoleyPreset,
  isPaperPreset,
  isUiPreset,
  type PaperPresetId,
  PaperPresetIds,
  parseAmbienceConfig,
  parseSfxEvents,
  readSfxEventsFile,
  type SfxAmbienceConfig,
  type SfxEvent,
  type SfxEventsDocument,
  SfxEventsFile,
  SfxEventsSchemaVersion,
  type UiPresetId,
  UiPresetIds,
  type ZzfxParamsInput,
  type ZzfxParamsObject,
  ZzfxPresetId,
  type ZzfxShapeName,
  type ZzfxWaveShape,
} from './schema';
export {
  computeTelemetryModulation,
  parseTelemetryTrack,
  type SfxTelemetryTrack,
  sampleTelemetryCurve,
  stitchSceneTelemetry,
  type TelemetryModulation,
} from './telemetry';
export {
  createPrng,
  hashSeed,
  type NormalizedZzfxParams,
  normalizeZzfxParams,
  synthesizeZzfx,
  type ZzfxSynthesizeOptions,
} from './zzfx';
