export type {
  LoadedAsrEvidence,
  PronunciationFlag,
  PronunciationVerifyReport,
  VerifyAlignIrregular,
  VerifyAsrItem,
  VerifyChunkInput,
  VerifyPronunciationOptions,
} from './asr_verify';
export {
  loadAsrEvidence,
  loadSynthesisReportChunks,
  verifyPronunciation,
} from './asr_verify';
export { catalog } from './catalog';
export type {
  CachedChunkHit,
  CachedChunkMeta,
  ChunkCacheKeyInput,
  PlanChunksOptions,
  SynthesisChunk,
} from './chunk_cache';
export {
  computeChunkCacheKey,
  DefaultBreezeMaxChunkChars,
  DefaultChunkCacheRelDir,
  parseChunkIndexSelection,
  planSynthesisChunks,
  readCachedChunk,
  sha256File,
  splitLongSentenceParts,
  tencentParts,
  writeCachedChunk,
} from './chunk_cache';
export type { DesignOptions, DesignStatus, Draft } from './design';
export { design, designStatus, getDraft, SampleText } from './design';
export { DirEnv, defaultDir } from './dir';
export type { SaveOptions, Source, Voice, VoiceEntry } from './library';
export {
  defaultName,
  get,
  list,
  MaxReferenceSeconds,
  MaxTextRunes,
  MinReferenceSeconds,
  ReferenceFile,
  ReferenceSampleRate,
  remove,
  Sources,
  save,
  setDefault,
  validName,
} from './library';
export type {
  AppliedPronunciation,
  PronunciationApplyResult,
  PronunciationDictionary,
  PronunciationRule,
} from './pronunciation';
export {
  applyPronunciation,
  DefaultPronunciationFile,
  discoverPronunciationDictionary,
  loadPronunciationFile,
  parsePronunciationDictionary,
} from './pronunciation';
export type { SynthesisOptions, SynthesisResult } from './synthesis';
export {
  DefaultChapterPauseMs,
  DefaultParagraphPauseMs,
  MaxChapterPauseMs,
  MaxParagraphPauseMs,
  synthesize,
} from './synthesis';
export type { StitchOptions, StitchResult, StitchSegmentInput, StitchWavLayout } from './wav_stitch';
export {
  canStitchAsPcm16,
  DefaultStitchFadeMs,
  encodePcm16Wav,
  makeSilencePcm16Buffer,
  parseStitchWav,
  stitchPcm16Wavs,
} from './wav_stitch';
