// Package concat：把镜头产物按顺序拼成静音母版，刻意不提供重定时。

export type { Input, Plan, SeamBlend, Target } from './concat';
export { analyze, DefaultCodec, DefaultPixelFormat, newRunner, Runner, SeamBlendSeconds } from './concat';
export type {
  ConcatReceipt,
  ConcatSmoothedSeam,
  ConcatUnverifiedHandoff,
  MuxLineageReceipt,
  ReadConcatReceiptOptions,
  ReadConcatReceiptResult,
  SeamReportEntry,
  SeamsReport,
} from './receipt';
export {
  ConcatReceiptSchemaVersion,
  DefaultConcatReceiptName,
  DefaultMuxLineageName,
  DefaultSeamsReportRel,
  hashVideoSha256Sync,
  readConcatReceiptForVideo,
  readSeamsReport,
  SeamsReportSchemaVersion,
  writeConcatReceiptJSON,
  writeMuxLineageJSON,
  writeSeamsReportJSON,
} from './receipt';
export type {
  CinemaTransitionPrimitive,
  FallbackTransitionPrimitive,
  SeamTransitionMode,
  StylizedTransitionPrimitive,
  TransitionBoundaryInput,
  TransitionDecision,
  TransitionDispatchOptions,
  TransitionEngine,
  TransitionPrimitive,
} from './transitions';
export {
  clampSeamDuration,
  collectRestraintWarnings,
  computeHalfWindowFrames,
  DefaultSeamDurationSeconds,
  isSeamTransitionMode,
  MaxCinemaSoftDissolvePerFilm,
  MaxCinemaWhipPanPerFilm,
  MaxSeamDurationSeconds,
  MinSeamDurationSeconds,
  resolveTransitionDecision,
  SeamTransitionModes,
} from './transitions';
