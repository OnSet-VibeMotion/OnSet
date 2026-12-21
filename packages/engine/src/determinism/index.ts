// Package determinism：静态扫描镜头合成源码，拦下会让渲染结果不可复现的写法。

export type {
  EngineContractIssue,
  EngineContractOptions,
  EngineContractReport,
  EngineDeviation,
} from './engine_contract';
export {
  checkEngineContract,
  formatEngineContractIssue,
  resolveSceneEngineContract,
} from './engine_contract';
export type { GlslBundleOptions, GlslBundleResult } from './glsl_bundle';
export { bundleGlsl } from './glsl_bundle';
export type { GlslCheckOptions, GlslContext, GlslIssue, GlslStage } from './glsl_check';
export { checkGlslSource, formatGlslIssue } from './glsl_check';
export type { ShaderLibCatalogEntry, ShaderLibItem, ShaderLibModule, ShaderLibrary } from './glsl_library';
export {
  defaultShaderLibDir,
  loadShaderLibrary,
  SHADER_LIB_MODULES,
  searchShaderLibrary,
} from './glsl_library';
export type {
  ShaderRatchetBaseline,
  ShaderRatchetOptions,
  ShaderRatchetReport,
  ShaderRatchetScanResult,
  ShaderRatchetViolation,
} from './glsl_ratchet';
export {
  checkShaderRatchet,
  loadShaderRatchetBaseline,
  SHADER_RATCHET_ALIASES,
  scanShaderRatchet,
} from './glsl_ratchet';
export type { GlslSceneOptions, GlslSceneReport } from './glsl_scene';
export { checkSceneGlsl } from './glsl_scene';
export type { Rule } from './rules';
export { AllowMarker, isIgnoredRef, isRemote, remoteProblem, ruleIDs, scriptRules } from './rules';
export type { Finding, Report } from './scan';
export { findingString, problems, ReportSchemaVersion, scan, writeJSON } from './scan';
