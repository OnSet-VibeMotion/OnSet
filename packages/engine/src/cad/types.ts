/**
 * Clean-room TypeScript bridge types for optional `wrong-nebula/sculta` B-rep CAD engine integration.
 *
 * Design inspiration: `wrong-nebula/sculta` (MIT License as of v0.6.0, 2026-12-28) —
 * a lightweight (~1.2 MB) pure-Rust deterministic B-rep 3D CAD engine with CLI/MCP
 * interfaces, zero-GPU studio PBR preview, and byte-deterministic watertight GLB/STEP output.
 * This module contains zero upstream source code; it only defines OnSet's bridge contracts.
 */

export type ScultaEnv = Record<string, string | undefined>;

export interface ScultaExecOptions {
  env?: ScultaEnv;
  cwd?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxBuffer?: number;
}

export interface ScultaExecResult {
  stdout: string;
  stderr: string;
  code?: number;
  timedOut?: boolean;
  error?: string;
}

export type ScultaExecFn = (
  executable: string,
  args: readonly string[],
  options: ScultaExecOptions,
) => Promise<ScultaExecResult>;

export interface ScultaProbeOptions {
  env?: ScultaEnv;
  platform?: NodeJS.Platform;
  timeoutMs?: number;
  signal?: AbortSignal;
  execFileFn?: ScultaExecFn;
  existsSyncFn?: (file: string) => boolean;
}

/**
 * Total, non-throwing detection result for the optional local `sculta` CLI binary.
 * When absent, `ok` remains `true` with `installed: false` and an actionable MIT `installHint`.
 */
export interface ScultaProbeResult {
  ok: true;
  installed: boolean;
  version: string | null;
  binaryPath: string | null;
  installHint: string;
  source?: 'env' | 'path' | null;
}

export interface ScultaBuildOptions {
  /** Input CAD script or spec path (must be confined inside `workDir`). */
  scriptPath: string;
  /** Output watertight GLB path (must be confined inside `workDir`, `.glb`). */
  outGlbPath: string;
  /** Optional STEP export path (must be confined inside `workDir`, `.step`/`.stp`). */
  outStepPath?: string;
  /** Optional zero-GPU studio PBR preview PNG path (must be confined inside `workDir`, `.png`). */
  previewPath?: string;
  /** Run a second isolated build and verify byte-level SHA-256 identity of the GLB output. */
  verifyDeterminism?: boolean;
  /** Execution timeout in milliseconds (bounded to 1s..3600s). */
  timeoutMs?: number;
  /** Safe confinement root directory for script and output paths (defaults to `process.cwd()`). */
  workDir?: string;
  env?: ScultaEnv;
  platform?: NodeJS.Platform;
  /** Optional explicit binary path override (e.g. from an earlier `probeSculta` call). */
  binaryPath?: string;
  /** Optional extra CLI arguments forwarded directly without a shell. */
  extraArgs?: readonly string[];
  signal?: AbortSignal;
  execFileFn?: ScultaExecFn;
  existsSyncFn?: (file: string) => boolean;
}

export interface ScultaBuildResult {
  ok: true;
  glbPath: string;
  stepPath?: string;
  previewPath?: string;
  byteSize: number;
  sha256: string;
  deterministicVerified: boolean;
  secondRunSha256?: string;
  elapsedMs: number;
  binaryPath: string;
  version: string | null;
  warnings: string[];
}

export type CadStageTarget = 'threejs_cinema_pbr' | 'blender_cycles';

export type CadStageDomain =
  'mechanical' | 'cutaway' | 'scientific' | 'architectural' | 'product' | 'organic' | 'general';

export type CadUnits = 'mm' | 'cm' | 'm';

export interface CadStageRequest {
  /** Short description of the asset or shot subject. */
  subject: string;
  /** Optional explicit domain classification; inferred from `subject` and flags when omitted. */
  domain?: CadStageDomain;
  precisionMechanical?: boolean;
  cutaway?: boolean;
  organic?: boolean;
  /** Optional explicit destination stage renderer. */
  preferredTarget?: CadStageTarget;
  glbPath?: string;
  stepPath?: string;
  previewPath?: string;
  scultaAvailable?: boolean;
  blenderAvailable?: boolean;
  units?: CadUnits;
  materialHint?: string;
}

export interface CadTransformBinding {
  scale: number;
  position: [number, number, number];
  rotationDeg: [number, number, number];
  upAxis: 'Y' | 'Z';
  sourceUnits: CadUnits;
}

export interface CadMaterialSlotBinding {
  slot: string;
  role: string;
  /** Preset name matching OnSet's `assets/runtime/stage/pbr-materials.js` `PBR_MATERIAL_PRESETS`. */
  threejsPreset: string;
  /** Descriptive material label for Blender Cycles Principled BSDF setup. */
  blenderMaterial: string;
}

export interface CadToStagePlan {
  schema_version: 1;
  kind: 'onset-cad-to-stage-plan';
  subject: string;
  detectedDomain: CadStageDomain;
  recommendedSource: 'sculta_glb' | 'blender_procedural' | 'threejs_procedural';
  target: CadStageTarget;
  fallbackUsed: boolean;
  glbPath: string | null;
  stepPath: string | null;
  previewPath: string | null;
  stageModules: string[];
  transform: CadTransformBinding;
  materialSlots: CadMaterialSlotBinding[];
  lightingPreset: string;
  notes: string[];
  fallbackInstructions: string[];
  snippet: string;
}
