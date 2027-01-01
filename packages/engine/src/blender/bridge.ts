import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { formatG } from '../gofmt';
import { marshalIndent } from '../gojson';
import type { BlenderDetection } from './detect';
import {
  type BlenderDenoisePreset,
  type BlenderDevicePreset,
  type BlenderVramProfile,
  parseDenoisePreset,
  parseDevicePreset,
  parseVramProfile,
} from './device-presets';
import { encodeBlenderFrames, type RenderedFrame } from './encode';
import type { BlenderEnv, ExecFileFn } from './exec';
import {
  absolutePath,
  containedOutputDirectory,
  outputPath,
  parseFrames,
  parseSafeArea,
  safeAreaArgument,
} from './paths';
import { BlenderProcessError, type BlenderRunResult, type RunBlenderOptions, runBlender } from './runner';
import { type BlenderSceneResult, writeBlenderScene } from './scene_wrapper';

export type BlenderEngine = 'CYCLES' | 'BLENDER_EEVEE' | 'BLENDER_WORKBENCH';
export type BlenderRenderPreset = 'preview' | 'final' | 'product';
export type BlenderRunnerFn = (opts: RunBlenderOptions) => Promise<BlenderRunResult>;

export interface BlenderBridgeCommon {
  env?: BlenderEnv;
  platform?: NodeJS.Platform;
  projectDir?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  executable?: string;
  detection?: BlenderDetection;
  externalSkillsPath?: string;
  execFileFn?: ExecFileFn;
  existsSyncFn?: (file: string) => boolean;
  readdirSyncFn?: (dir: string) => string[];
  runnerFn?: BlenderRunnerFn;
  ffmpegPath?: string;
}

export interface ExportGlbOptions extends BlenderBridgeCommon {
  blend: string;
  out: string;
  objects?: string[];
  maxTriangles?: number;
  requirePass?: boolean;
}

export interface GlbBounds {
  min: [number, number, number];
  max: [number, number, number];
}

export interface GlbAssetManifest {
  schema_version: 1;
  kind: 'onset-blender-glb-asset';
  glb: string;
  bounds: GlbBounds;
  triangleCount: number;
  hasUVs: boolean;
  hasMaterials: boolean;
  missingTextures: string[];
  recommended: { scale: number; groundOffset: number; upAxis: 'Y' };
}

function commonRunOptions(
  opts: BlenderBridgeCommon,
): Pick<
  RunBlenderOptions,
  | 'env'
  | 'platform'
  | 'projectDir'
  | 'signal'
  | 'timeoutMs'
  | 'executable'
  | 'detection'
  | 'externalSkillsPath'
  | 'execFileFn'
  | 'existsSyncFn'
  | 'readdirSyncFn'
> {
  return {
    env: opts.env,
    platform: opts.platform,
    projectDir: opts.projectDir,
    signal: opts.signal,
    timeoutMs: opts.timeoutMs,
    executable: opts.executable,
    detection: opts.detection,
    externalSkillsPath: opts.externalSkillsPath,
    execFileFn: opts.execFileFn,
    existsSyncFn: opts.existsSyncFn,
    readdirSyncFn: opts.readdirSyncFn,
  };
}

async function invoke(opts: BlenderBridgeCommon, run: RunBlenderOptions): Promise<BlenderRunResult> {
  const result = await (opts.runnerFn ?? runBlender)({ ...commonRunOptions(opts), ...run });
  if (result.code !== 0) {
    throw new BlenderProcessError(result.code, result.error ?? `Blender 退出码 ${result.code}`, result);
  }
  return result;
}

function vector(value: unknown, label: string): [number, number, number] {
  if (!Array.isArray(value) || value.length !== 3 || value.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
    throw new BlenderProcessError(3, `GLB QA 缺少有效 ${label} 向量`);
  }
  return value as [number, number, number];
}

function numberField(data: Record<string, unknown>, ...names: string[]): number {
  for (const name of names) if (typeof data[name] === 'number') return data[name] as number;
  return 0;
}

function cinemaSnippet(manifest: GlbAssetManifest): string {
  return `import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createCinemaStage, enforceScenePBR } from './vendor/stage/index.js';

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(38, canvas.width / canvas.height, 0.01, 200);
camera.position.set(4, 2.6, 5);
camera.lookAt(0, 0.8, 0);
const stage = createCinemaStage({ renderer, scene, camera, preset: 'studio-softbox', enforcePBR: false });

new GLTFLoader().load('./${manifest.glb}', ({ scene: asset }) => {
  asset.scale.setScalar(${formatG(manifest.recommended.scale)});
  asset.position.y += ${formatG(manifest.recommended.groundOffset)};
  asset.traverse((node) => { if (node.isMesh) { node.castShadow = true; node.receiveShadow = true; } });
  scene.add(asset);
  enforceScenePBR(scene);
  stage.prepareScene();
});

export function renderBlenderAsset(frame = 0) { stage.renderAt(frame); }
`;
}

export async function exportGlbForStage(opts: ExportGlbOptions): Promise<{
  glbPath: string;
  manifestPath: string;
  snippetPath: string;
  manifest: GlbAssetManifest;
  result: BlenderRunResult;
}> {
  if (opts.maxTriangles !== undefined && (!Number.isInteger(opts.maxTriangles) || opts.maxTriangles < 1)) {
    throw new Error('--max-triangles 必须是正整数');
  }
  const glbPath = outputPath(opts.out, '--out', '.glb');
  fs.mkdirSync(path.dirname(glbPath), { recursive: true });
  const args = ['--out', glbPath];
  if (opts.objects?.length) args.push('--objects', ...opts.objects);
  if (opts.maxTriangles) args.push('--max-triangles', String(opts.maxTriangles));
  const result = await invoke(opts, {
    tool: 'export_glb_qa',
    blend: opts.blend,
    requirePass: opts.requirePass,
    args,
  });
  const data = result.data ?? {};
  if (data.pass !== true) throw new BlenderProcessError(3, 'GLB 重新导入 QA 未通过', result);
  if (!fs.existsSync(glbPath) || fs.statSync(glbPath).size === 0) {
    throw new BlenderProcessError(1, `GLB 导出后不存在或为空：${glbPath}`, result);
  }
  const rawBounds = data.bounds as { min?: unknown; max?: unknown } | undefined;
  const bounds: GlbBounds = { min: vector(rawBounds?.min, 'bounds.min'), max: vector(rawBounds?.max, 'bounds.max') };
  const dimensions = bounds.max.map((value, i) => Math.abs(value - bounds.min[i]!));
  const scale = Math.max(...dimensions) > 0 ? 2 / Math.max(...dimensions) : 1;
  const manifest: GlbAssetManifest = {
    schema_version: 1,
    kind: 'onset-blender-glb-asset',
    glb: path.basename(glbPath),
    bounds,
    triangleCount: numberField(data, 'triangle_count', 'triangleCount'),
    hasUVs:
      data.has_uvs === true || data.hasUVs === true || (Array.isArray(data.uv_layers) && data.uv_layers.length > 0),
    hasMaterials:
      data.has_materials === true ||
      data.hasMaterials === true ||
      (Array.isArray(data.materials) && data.materials.length > 0),
    missingTextures: Array.isArray(data.missing_textures) ? data.missing_textures.map(String) : [],
    recommended: { scale, groundOffset: -bounds.min[2] * scale, upAxis: 'Y' },
  };
  const manifestPath = path.join(path.dirname(glbPath), 'asset-manifest.json');
  const snippetPath = path.join(path.dirname(glbPath), 'three-stage-snippet.js');
  atomicWrite(manifestPath, `${marshalIndent(manifest)}\n`);
  atomicWrite(snippetPath, cinemaSnippet(manifest));
  return { glbPath, manifestPath, snippetPath, manifest, result };
}

export interface RenderBlenderSceneOptions extends BlenderBridgeCommon {
  blend: string;
  out: string;
  engine?: BlenderEngine;
  preset?: BlenderRenderPreset;
  device?: BlenderDevicePreset;
  denoise?: BlenderDenoisePreset;
  vramProfile?: BlenderVramProfile;
  width: number;
  height: number;
  fps?: number;
  frames?: string;
  samples?: number;
  transparent?: boolean;
  safeArea?: string | readonly number[];
  toScene?: string;
  alphaFormat?: 'webm' | 'png';
}

function renderedFrames(result: BlenderRunResult, outDir: string, expected: number[]): RenderedFrame[] {
  const raw = result.data?.outputs;
  const frames = Array.isArray(raw)
    ? raw.map((item) => {
        const row = item as Record<string, unknown>;
        return {
          frame: Number(row.frame),
          path: path.resolve(outDir, String(row.path)),
          ...(typeof row.sec_per_image === 'number' ? { sec_per_image: row.sec_per_image } : {}),
        };
      })
    : expected.map((frame) => ({ frame, path: path.join(outDir, `frame-${String(frame).padStart(6, '0')}.png`) }));
  if (frames.map((item) => item.frame).join(',') !== expected.join(',')) {
    throw new BlenderProcessError(1, 'Blender 返回帧号与 --frames 不一致', result);
  }
  return frames;
}

export async function renderBlenderToScene(opts: RenderBlenderSceneOptions): Promise<{
  outDir: string;
  videoPath: string;
  manifestPath: string;
  frames: RenderedFrame[];
  result: BlenderRunResult;
  scene?: BlenderSceneResult;
}> {
  const engine = opts.engine ?? 'CYCLES';
  const preset = opts.preset ?? 'final';
  const fps = opts.fps ?? 30;
  const device = opts.device !== undefined ? parseDevicePreset(opts.device) : undefined;
  const denoise = opts.denoise !== undefined ? parseDenoisePreset(opts.denoise) : undefined;
  const vramProfile = opts.vramProfile !== undefined ? parseVramProfile(opts.vramProfile) : undefined;
  if (!['CYCLES', 'BLENDER_EEVEE', 'BLENDER_WORKBENCH'].includes(engine))
    throw new Error(`不支持 Blender 引擎：${engine}`);
  if (!['preview', 'final', 'product'].includes(preset)) throw new Error(`不支持渲染预设：${preset}`);
  if (!Number.isInteger(opts.width) || !Number.isInteger(opts.height) || opts.width < 2 || opts.height < 2) {
    throw new Error('渲染画布 width/height 必须是至少为 2 的整数');
  }
  if (opts.width % 2 || opts.height % 2) throw new Error('MP4/WebM 编码要求偶数画布尺寸');
  if (!Number.isInteger(fps) || fps < 1 || fps > 240) throw new Error('fps 必须是 1..240 的整数');
  if (opts.samples !== undefined && (!Number.isInteger(opts.samples) || opts.samples < 1))
    throw new Error('--samples 必须是正整数');
  const expected = parseFrames(opts.frames ?? '1');
  const outDir = absolutePath(opts.out, '--out');
  const safeArea = parseSafeArea(opts.safeArea);
  const sceneDir = opts.toScene ? containedOutputDirectory(opts.toScene, opts.projectDir ?? process.cwd()) : undefined;
  if (sceneDir && opts.alphaFormat === 'png') throw new Error('PNG 序列 alpha plate 不能直接作为 HyperFrames 视频镜头');
  fs.mkdirSync(outDir, { recursive: true });
  const args = [
    '--out',
    outDir,
    '--engine',
    engine,
    '--preset',
    preset,
    '--res',
    String(opts.width),
    String(opts.height),
    '--frames',
    opts.frames ?? '1',
  ];
  if (opts.samples) args.push('--samples', String(opts.samples));
  if (opts.transparent) args.push('--transparent');
  if (safeArea) args.push('--safe-area', safeAreaArgument(safeArea));
  if (device !== undefined) args.push('--device', device);
  if (denoise !== undefined) args.push('--denoise', denoise);
  if (vramProfile !== undefined) args.push('--vram-profile', vramProfile);
  const result = await invoke(opts, { tool: 'render_batch', blend: opts.blend, args });
  const frames = renderedFrames(result, outDir, expected);
  const output = sceneDir
    ? path.join(sceneDir, opts.transparent ? 'blender.webm' : 'blender.mp4')
    : path.join(outDir, opts.transparent ? 'blender.webm' : 'blender.mp4');
  const videoPath = await encodeBlenderFrames({
    frames,
    output,
    fps,
    transparent: Boolean(opts.transparent),
    alphaFormat: opts.alphaFormat,
    ffmpegPath: opts.ffmpegPath,
    env: opts.env,
    signal: opts.signal,
    execFileFn: opts.execFileFn,
  });
  const manifestPath = path.join(outDir, 'render-manifest.json');
  atomicWrite(
    manifestPath,
    `${marshalIndent({
      schema_version: 1,
      kind: 'onset-blender-render',
      engine,
      preset,
      device: device ?? 'auto',
      denoise: denoise ?? 'auto',
      vram_profile: vramProfile ?? 'auto',
      ...(result.data?.cycles_device ? { cycles_device: result.data.cycles_device } : {}),
      ...(result.data?.vram_profile && typeof result.data.vram_profile === 'object'
        ? { cycles_vram: result.data.vram_profile }
        : {}),
      fps,
      width: opts.width,
      height: opts.height,
      transparent: Boolean(opts.transparent),
      safe_area: safeArea,
      video: videoPath,
      frames,
    })}\n`,
  );
  const scene = sceneDir
    ? writeBlenderScene({
        sceneDir,
        sourceBlend: opts.blend,
        engine,
        fps,
        frameCount: expected.length,
        width: opts.width,
        height: opts.height,
        videoPath,
        transparent: Boolean(opts.transparent),
        safeArea,
      })
    : undefined;
  return { outDir, videoPath, manifestPath, frames, result, ...(scene ? { scene } : {}) };
}
