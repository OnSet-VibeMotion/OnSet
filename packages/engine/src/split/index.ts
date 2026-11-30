// Package split：长视频零重渲拆分成多集（Split into Episodes）。
// 统一由 production/split-plan.json 驱动形态 A（极速无损多集导出）与形态 B（一键升格原生 Series 多集子项目）。

export { analyzeSplitCandidates, buildDefaultSplitPlan, buildSplitPlanFromCuts } from './analyze';
export {
  type SliceAudioAndTimingOptions,
  type SliceAudioAndTimingResult,
  sliceAlignItems,
  sliceEpisodeAudioAndTiming,
  sliceScriptMarkdown,
} from './audio_slice';
export {
  type CloneTreeOptions,
  cloneOrLinkFile,
  cloneTreeNoSymlinks,
  findSymlinks,
  pathsOverlap,
  resolvePathWithExistingAncestors,
} from './clone_fs';
export {
  type RawCueSheet,
  type RemapCueSheetOptions,
  remapCueSheetForEpisode,
  resolveEpisodeMixCues,
} from './cues_remap';
export { type ExportSplitOptions, exportSplitEpisodes } from './export';
export { type OutroCardOptions, renderOutroCard } from './outro_card';
export { type PromoteSplitOptions, promoteSplitToSeries } from './promote_series';
export {
  buildSplitSuggestPrompt,
  parseSplitSuggestion,
  type RunSplitSuggestOptions,
  type SplitSuggestInput,
  SplitSuggestRejected,
  type SplitSuggestResult,
  suggestSplitPlan,
} from './suggest';
export {
  type BoundaryGrade,
  DefaultAudioMicroFadeMs,
  DefaultBoundaryVisualFadeFrames,
  DefaultClosingHoldFrames,
  DefaultExportsSubdir,
  DefaultOutroCardFrames,
  defaultSplitOptions,
  loadSplitPlan,
  type SplitAnalysis,
  type SplitBoundaryCandidate,
  type SplitEpisodeBoundarySummary,
  type SplitEpisodeSpec,
  type SplitExportEpisodeResult,
  type SplitExportResult,
  type SplitModeStage,
  type SplitOptions,
  type SplitOutroCardOptions,
  type SplitPlan,
  SplitPlanFile,
  SplitPlanSchema,
  type SplitPromoteEpisodeResult,
  type SplitPromoteResult,
  type SplitReuseStrategy,
  type SplitSceneBrief,
  type SplitSourceFingerprint,
  sanitizeEpisodeTitle,
  saveSplitPlan,
  slugifyEpisode,
  validateSplitPlan,
} from './types';
export {
  type AssembleEpisodeVideoOptions,
  type AssembleEpisodeVideoResult,
  assembleEpisodeVideo,
  renderBoundaryPreviewClip,
} from './video_assemble';
export { parseWavHeader, probeWavValley, type WavHeaderInfo, type WavValleyProbe } from './wav_rms';
