import type { SceneSessionOptions } from './cdp_session';
import type { TileInspectionReport } from './tile-inspect';

export const LookdevProbeSchemaVersion = 1;

export interface UnstylizedMesh {
  name: string;
  material: string;
  reason: string;
  cast_shadow: boolean;
  receive_shadow: boolean;
  lighting_participation: boolean;
}

export interface LookdevGeometry {
  found: boolean;
  mesh_count: number;
  vertex_count: number;
  triangle_count: number;
  draw_calls: number;
  material_count: number;
  shadow_caster_count: number;
  shadow_receiver_count: number;
  unstylized_count: number;
  unstylized_ratio: number;
  unstylized_meshes: UnstylizedMesh[];
}

export interface PaletteSwatch {
  hex: string;
  rgb: [number, number, number];
  ratio: number;
}

export interface LookdevLuminance {
  width: number;
  height: number;
  histogram: number[];
  mean: number;
  stddev: number;
  p5: number;
  median: number;
  p95: number;
  contrast_spread: number;
  crushed_black_ratio: number;
  blown_highlight_ratio: number;
  dominant_colors: PaletteSwatch[];
}

export interface LookdevRuntime {
  errors: string[];
  webgl_errors: string[];
}

export type LookdevAAADiagnosticCode =
  | 'missing_ibl_environment'
  | 'flat_tone_mapping'
  | 'bare_plastic_materials'
  | 'missing_contact_shadow'
  | 'washed_out_or_crushed_exposure';

export interface LookdevAAADiagnostic {
  code: LookdevAAADiagnosticCode;
  severity: 'error' | 'warn';
  message: string;
  repair: string;
  meshes?: string[];
}

/** Camel-case names are part of the lookdev JSON contract and mirror the browser audit. */
export interface LookdevAAAReport {
  applicable: boolean;
  ok: boolean;
  hasEnvironmentIBL: boolean;
  environmentIntensity: number | null;
  toneMapping: string | null;
  toneMappingExposure: number | null;
  shadowMapEnabled: boolean;
  cinemaStage: unknown | null;
  pbrMeshCount: number;
  pbrDetailCoverage: number;
  barePlasticMeshes: string[];
  contactShadowDetected: boolean;
  diagnostics: LookdevAAADiagnostic[];
}

/** Optional fields keep old mock sessions and pre-AAA browser audits readable. */
export interface LookdevAAABrowserTelemetry {
  found?: boolean;
  meshCount?: number;
  hasEnvironmentIBL?: boolean;
  environmentIntensity?: number | null;
  toneMapping?: string | number | null;
  toneMappingExposure?: number | null;
  shadowMapEnabled?: boolean;
  rendererShadows?: boolean;
  cinemaStage?: unknown;
  pbrMeshCount?: number;
  pbrDetailCoverage?: number;
  barePlasticMeshes?: string[];
  contactShadowDetected?: boolean;
}

export interface LookdevContactSheet {
  path: string;
  width: number;
  height: number;
  columns: number;
  rows: number;
  angles: number[];
}

export interface LookdevBeforeDelta {
  source: string;
  crushed_black_ratio: number;
  blown_highlight_ratio: number;
  contrast_spread: number;
  unstylized_ratio?: number;
  vertex_count?: number;
  mean_absolute_pixel_difference?: number;
  same_dimensions?: boolean;
}

export interface LookdevReport {
  schema_version: number;
  ok: boolean;
  scene: string;
  entry?: string;
  geometry: LookdevGeometry;
  luminance: LookdevLuminance;
  aaaLookdev: LookdevAAAReport;
  runtime: LookdevRuntime;
  warnings: string[];
  contact_sheet?: LookdevContactSheet;
  tiles?: TileInspectionReport;
  before?: LookdevBeforeDelta;
  attribution: { lookdev: string; camera_and_shadows: string };
}

export interface ProbeLookdevOptions extends SceneSessionOptions {
  sampleTimeSeconds?: number;
  contactSheetPath?: string;
  tilesDir?: string;
  tileMaxEdge?: number;
  orbitAngles?: readonly number[];
  before?: string;
  paletteSize?: number;
  /** Opt in to the AAA PBR/IBL/tone-mapping gate; telemetry is always collected. */
  aaa?: boolean;
}
