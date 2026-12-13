/**
 * 单图语义分层与 2.5D 视差管线（layered25d）核心类型定义。
 */
import type { AlphaBBox, CropRect, PngAlphaReport } from '../mediaprobe';

export const SUPPORTED_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '9:16', '16:9'] as const;
export type SupportedRatio = (typeof SUPPORTED_RATIOS)[number];

export const RATIO_VALUES: Readonly<Record<SupportedRatio, number>> = {
  '1:1': 1,
  '2:3': 2 / 3,
  '3:2': 3 / 2,
  '3:4': 3 / 4,
  '4:3': 4 / 3,
  '9:16': 9 / 16,
  '16:9': 16 / 9,
};

export const LAYER_KINDS = ['extend', 'plate', 'cutout'] as const;
export type LayerKind = (typeof LAYER_KINDS)[number];

export type DepthSpec = boolean | string[] | { order: string[]; ignore?: string };

export interface LayerEntry {
  name: string;
  kind: LayerKind;
  subject?: string;
  remove?: string[];
  keep?: string;
  holes?: string;
  exclude?: string;
  look?: string;
  absent?: string;
  ratio?: SupportedRatio;
  transparent?: boolean;
  prompt?: string;
  refs?: string[];
  depth?: number;
}

export interface LayerPlan {
  style: string;
  ratio: SupportedRatio;
  depth?: DepthSpec;
  layers: LayerEntry[];
}

export interface SourceMeta {
  schema_version: 1;
  source_image: string;
  original_width: number;
  original_height: number;
  width: number;
  height: number;
  ratio: SupportedRatio;
  crop_rect: CropRect;
  crop_percent: number;
  created_at: string;
}

export interface PrepareSourceOptions {
  ratio?: SupportedRatio | 'auto';
  env?: Record<string, string>;
  signal?: AbortSignal;
}

export interface PrepareSourceResult {
  outDir: string;
  sourcePath: string;
  metaPath: string;
  planPath: string;
  planCreated: boolean;
  meta: SourceMeta;
}

export interface LayerImageRequest {
  name: string;
  kind: LayerKind | 'depth';
  prompt: string;
  aspectRatio: SupportedRatio;
  transparent: boolean;
  referencePaths: string[];
  outDir: string;
}

export interface ProviderRunOptions {
  env: Record<string, string>;
  unsafe?: boolean;
  retries?: number;
  retryBaseDelayMs?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ProviderAvailability {
  ok: boolean;
  binary?: string;
  reason?: string;
}

export interface LayerImageResult {
  name: string;
  kind: LayerKind | 'depth';
  rawPath: string;
  promptPath: string;
  resultPath: string;
  attempts: number;
  durationMs: number;
  alpha?: PngAlphaReport;
}

export interface LayerImageProvider {
  readonly name: string;
  checkAvailable(env: Record<string, string>): ProviderAvailability;
  generateImage(req: LayerImageRequest, opts: ProviderRunOptions): Promise<LayerImageResult>;
}

export interface PlannedLayerJob {
  name: string;
  kind: LayerKind | 'depth';
  aspectRatio: SupportedRatio;
  transparent: boolean;
  referencePaths: string[];
  prompt: string;
}

export interface GenerateLayersOptions {
  only?: string[];
  provider?: string | LayerImageProvider;
  concurrency?: number;
  retries?: number;
  retryBaseDelayMs?: number;
  dryRun?: boolean;
  unsafe?: boolean;
  env?: Record<string, string>;
  signal?: AbortSignal;
}

export interface GenerateLayersResult {
  outDir: string;
  provider: string;
  dryRun: boolean;
  jobs: PlannedLayerJob[];
  results: LayerImageResult[];
}

export interface AlignedLayerInfo {
  name: string;
  kind: LayerKind;
  raw_path: string;
  aligned_path: string;
  relative_path: string;
  width: number;
  height: number;
  depth: number;
  transparent: boolean;
  alpha_coverage: number;
  transparent_ratio: number;
  bbox: AlphaBBox | null;
}

export interface DepthMapStats {
  raw_path: string;
  aligned_path: string;
  relative_path: string;
  width: number;
  height: number;
  min_luma: number;
  max_luma: number;
  mean_luma: number;
}

export interface Scene25DCamera {
  focus_depth: number;
  focus_depth_end: number;
  push_scale: number;
  pan_x: number;
  pan_y: number;
  orbit_x: number;
  orbit_y: number;
  depth_displace: number;
  dof_strength: number;
  vignette: number;
  motes: number;
  seed: number;
}

export interface Scene25DLayer {
  name: string;
  kind: LayerKind;
  src: string;
  width: number;
  height: number;
  depth: number;
  parallax: number;
  sway: number;
  drift: number;
}

export interface Scene25DConfig {
  version: 1;
  mode: 'oneshot' | 'loop';
  duration_sec: number;
  fps: number;
  width: number;
  height: number;
  ratio: SupportedRatio;
  depth_map?: string;
  camera: Scene25DCamera;
  layers: Scene25DLayer[];
}

export interface AlignOptions {
  env?: Record<string, string>;
  signal?: AbortSignal;
}

export interface AlignResult {
  outDir: string;
  width: number;
  height: number;
  layers: AlignedLayerInfo[];
  depthMap: DepthMapStats | null;
  recompositionMad: number;
  qaCompositePath: string;
  qaSheetPath: string;
  qaDepthPath: string | null;
  sceneConfigPath: string;
  sceneConfig: Scene25DConfig;
}

export interface RenderLayeredOptions {
  mode?: 'loop' | 'oneshot';
  durationSec?: number;
  fps?: number;
  preview?: boolean;
  outPath?: string;
  env?: Record<string, string>;
  signal?: AbortSignal;
}

export interface RenderLayeredResult {
  outDir: string;
  sceneHtmlPath: string;
  outputPath: string;
  mode: 'loop' | 'oneshot';
  preview: boolean;
  width: number;
  height: number;
  fps: number;
  frames: number;
  durationSec: number;
}
