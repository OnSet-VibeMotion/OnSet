/**
 * Clean-room barrel export for OnSet's optional `wrong-nebula/sculta` (MIT, v0.6.0+)
 * pure-Rust B-rep CAD bridge and deterministic GLB-to-Stage planner.
 */

export type {
  ContactAabb,
  ContactAxis,
  ContactEdge,
  ContactIssueKind,
  ContactLintInput,
  ContactLintOptions,
  ContactLintReport,
  ContactObjectInput,
  Vec3,
} from './bvh-contact-lint';
export {
  CONTACT_SCHEMA_VERSION,
  ContactLintError,
  DEFAULT_FLOAT_TOLERANCE,
  DEFAULT_GROUND_Y,
  DEFAULT_OVERLAP_TOLERANCE,
  DEFAULT_SINK_TOLERANCE,
  lintContactGraph,
  parseContactScene,
} from './bvh-contact-lint';
export type {
  Quick3dBuildOptions,
  Quick3dBuildResult,
  Quick3dExecFn,
  Quick3dFaceSelector,
  Quick3dProbeOptions,
  Quick3dProbeResult,
  Quick3dSetupGuidance,
} from './quick3d-bridge';
export {
  buildQuick3dAsset,
  defaultQuick3dExecFile,
  normalizeFaceSelectors,
  parseQuick3dVersion,
  probeQuick3d,
  QUICK3D_ENV_VAR,
  QUICK3D_FACE_SELECTORS,
  Quick3dBuildError,
  Quick3dDeterminismError,
  Quick3dPathError,
  quick3dInstallHint,
  quick3dSetupGuidance,
  runQuick3dCheck,
} from './quick3d-bridge';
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
