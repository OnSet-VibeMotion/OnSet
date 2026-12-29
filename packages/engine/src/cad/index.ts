/**
 * Clean-room barrel export for OnSet's optional `wrong-nebula/sculta` (MIT, v0.6.0+)
 * pure-Rust B-rep CAD bridge and deterministic GLB-to-Stage planner.
 */
export {
  buildScultaAsset,
  confineCadPath,
  DEFAULT_BUILD_TIMEOUT_MS,
  DEFAULT_PROBE_TIMEOUT_MS,
  defaultScultaExecFile,
  MAX_BUILD_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
  parseScultaVersion,
  probeSculta,
  SCULTA_ENV_VAR,
  ScultaBuildError,
  ScultaDeterminismError,
  ScultaPathError,
  scultaInstallHint,
  sha256File,
} from './sculta-bridge';
export { classifyCadDomain, defaultMaterialSlots, planCadToStage } from './sculta-router';
export type {
  CadMaterialSlotBinding,
  CadStageDomain,
  CadStageRequest,
  CadStageTarget,
  CadToStagePlan,
  CadTransformBinding,
  CadUnits,
  ScultaBuildOptions,
  ScultaBuildResult,
  ScultaEnv,
  ScultaExecFn,
  ScultaExecOptions,
  ScultaExecResult,
  ScultaProbeOptions,
  ScultaProbeResult,
} from './types';
