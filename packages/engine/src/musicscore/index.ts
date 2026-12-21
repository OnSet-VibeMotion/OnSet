/**
 * 离线多轨代码编曲引擎（@onset/engine/musicscore）。
 *
 * 100% 洁净室纯 TypeScript：
 * - 声明式多轨乐谱 DSL（小节门控 during、动态情绪强度 intensityCurve + minIntensity、欧几里得节奏与和弦记法）
 * - 12 种离线合成音色（kick/snare/hihat/clap/bass/sub/keys/epiano/pad/pluck/arp/bell）
 * - 共享空间混响总线与事件驱动侧链闪避（无缝复用 PR #63 foley/room_reverb 与 foley/ducking）
 * - 确定性 48kHz 16-bit 立体声 WAV 导出与纯 TS BS.1770-4 自动响度归一化（-16/-14 LUFS，零削波）
 */
export { compileScore } from './compiler';
export {
  addPannedSample,
  adsrEnvelope,
  applyBiquadStereoInPlace,
  applySoftPeakLimiter,
  type BiquadCoeffs,
  blepPulse,
  blepSaw,
  designBiquad,
  measureIntegratedLufs,
  polyBlep,
} from './dsp';
export {
  collectPatternAtoms,
  type ExpandedPatternHit,
  expandPatternCycle,
  type PatternNode,
  parsePattern,
} from './pattern';
export {
  buildPresetScore,
  isScorePreset,
  ScorePresetCatalog,
  type ScorePresetMeta,
  type ScorePresetOverrides,
} from './presets';
export { renderScore } from './renderer';
export {
  bjorklund,
  isBarInRanges,
  midiToFreq,
  parseChord,
  parseDuringRanges,
  parseNoteName,
  parsePitchClass,
  parseScaleDegree,
  parseTimeSignature,
  resolveKeyScale,
  ScaleIntervals,
} from './theory';
export {
  type ArpMode,
  ArpModes,
  type BarRange,
  type CompiledEvent,
  type CompiledScore,
  type CompiledTrack,
  DefaultBgmTargetLufs,
  DefaultScoreSeed,
  DefaultScoreTruePeakCeilingDb,
  DefaultStandaloneTargetLufs,
  DrumInstruments,
  type InstrumentId,
  InstrumentIds,
  type IntensityPointInput,
  MusicScoreChannels,
  MusicScoreError,
  type MusicScoreErrorDetail,
  MusicScoreSampleRate,
  MusicScoreSchemaVersion,
  type NormalizedIntensityPoint,
  type RenderScoreOptions,
  type RenderScoreResult,
  type ScorePresetId,
  ScorePresetIds,
  type ScoreSpec,
  type TrackDuckConfig,
  type TrackDuckInput,
  type TrackSpec,
} from './types';
export { evaluateIntensity, evaluateLayerGain } from './validate';
