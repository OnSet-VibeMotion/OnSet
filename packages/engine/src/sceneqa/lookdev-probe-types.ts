import type { SceneSessionOptions } from './cdp_session';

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
  runtime: LookdevRuntime;
  warnings: string[];
  contact_sheet?: LookdevContactSheet;
  before?: LookdevBeforeDelta;
  attribution: { lookdev: string; camera_and_shadows: string };
}

export interface ProbeLookdevOptions extends SceneSessionOptions {
  sampleTimeSeconds?: number;
  contactSheetPath?: string;
  orbitAngles?: readonly number[];
  before?: string;
  paletteSize?: number;
}
