/**
 * 分层归一化对齐、Alpha 杂点清理、深度标定、QA 视觉质检产物与 scene-25d.json 生成器。
 * 100% 纯 Node + FFmpeg（零 Python / 零 OpenCV）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import {
  analyzeRgbaAlpha,
  convertImageToPngRgba,
  decodePngRgba,
  encodePngRgba,
  newToolchain,
  type RgbaImage,
  resizeRgba,
  type Toolchain,
} from '../mediaprobe';
import { layerNeedsTransparency, loadLayerPlan } from './plan';
import { generateQaArtifacts, normalizeDepthImage, type QaLayerInput } from './qa';
import type {
  AlignedLayerInfo,
  AlignOptions,
  AlignResult,
  DepthMapStats,
  LayerEntry,
  LayerPlan,
  Scene25DCamera,
  Scene25DConfig,
  Scene25DLayer,
} from './types';

const RawImageExts = ['.png', '.webp', '.jpg', '.jpeg'] as const;
const AlphaSpeckThreshold = 16;

function findRawLayerFile(rawDir: string, name: string): string | null {
  const resultJson = path.join(rawDir, `${name}.result.json`);
  if (fs.existsSync(resultJson)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(resultJson, 'utf8')) as { raw_path?: unknown };
      if (typeof parsed?.raw_path === 'string' && parsed.raw_path.trim() !== '') {
        const realRawDir = fs.realpathSync(rawDir);
        const candidate = path.resolve(rawDir, parsed.raw_path);
        if (fs.existsSync(candidate)) {
          const realCandidate = fs.realpathSync(candidate);
          const rel = path.relative(realRawDir, realCandidate);
          if (
            rel &&
            rel !== '..' &&
            !rel.startsWith('..' + path.sep) &&
            !path.isAbsolute(rel) &&
            fs.statSync(realCandidate).isFile()
          ) {
            return realCandidate;
          }
        }
      }
    } catch {
      // 回退至后缀扫描
    }
  }
  for (const ext of RawImageExts) {
    const candidate = path.join(rawDir, `${name}${ext}`);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

async function loadImageAsRgba(t: Toolchain, file: string, signal?: AbortSignal): Promise<RgbaImage> {
  if (path.extname(file).toLowerCase() === '.png') {
    try {
      return decodePngRgba(fs.readFileSync(file));
    } catch {
      // 交错 / 16-bit PNG 回退 FFmpeg 归一化
    }
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-align-decode-'));
  try {
    const pngPath = path.join(tmpDir, 'decoded.png');
    await convertImageToPngRgba(t, file, pngPath, { signal });
    return decodePngRgba(fs.readFileSync(pngPath));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/** 清理透明图层中 alpha < 16 的游离杂点，并把完全透明像素的 RGB 归零以消除边缘渗色。 */
export function stripStrayAlphaSpecks(img: RgbaImage, threshold = AlphaSpeckThreshold): RgbaImage {
  const rgba = new Uint8Array(img.rgba);
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3]! < threshold) {
      rgba[i] = 0;
      rgba[i + 1] = 0;
      rgba[i + 2] = 0;
      rgba[i + 3] = 0;
    }
  }
  return { width: img.width, height: img.height, rgba };
}

/** 为 extend 层计算保留视差余量的目标尺寸（不压扁宽幅外延），其余层严格对齐至 source 尺寸。 */
export function computeAlignedDimensions(
  rawW: number,
  rawH: number,
  targetW: number,
  targetH: number,
  kind: LayerEntry['kind'],
): { width: number; height: number } {
  if (kind !== 'extend') return { width: targetW, height: targetH };
  const rawAspect = rawW / Math.max(1, rawH);
  const targetAspect = targetW / Math.max(1, targetH);
  if (Math.abs(rawAspect - targetAspect) < 0.02) {
    return { width: targetW, height: targetH };
  }
  if (rawAspect > targetAspect) {
    const wider = Math.max(targetW, Math.round(targetH * rawAspect));
    return { width: wider % 2 === 0 ? wider : wider + 1, height: targetH };
  }
  const taller = Math.max(targetH, Math.round(targetW / rawAspect));
  return { width: targetW, height: taller % 2 === 0 ? taller : taller + 1 };
}

/** 为未显式填写 depth 的图层按由远及近语义自动标定 0–1 深度值。 */
export function calibrateLayerDepths(layers: readonly LayerEntry[]): number[] {
  const extendIndices: number[] = [];
  const plateIndices: number[] = [];
  const cutoutIndices: number[] = [];

  layers.forEach((l, i) => {
    if (l.kind === 'extend') extendIndices.push(i);
    else if (l.kind === 'plate') plateIndices.push(i);
    else cutoutIndices.push(i);
  });

  const spread = (indices: readonly number[], lo: number, hi: number, single: number): Map<number, number> => {
    const map = new Map<number, number>();
    if (indices.length === 1) {
      map.set(indices[0]!, single);
    } else if (indices.length > 1) {
      indices.forEach((idx, pos) => {
        const t = pos / (indices.length - 1);
        map.set(idx, Math.round((lo + (hi - lo) * t) * 1000) / 1000);
      });
    }
    return map;
  };

  const extMap = spread(extendIndices, 0.06, 0.16, 0.1);
  const plateMap = spread(plateIndices, 0.36, 0.52, 0.45);
  const cutMap = spread(cutoutIndices, 0.65, 0.94, 0.84);

  return layers.map((layer, idx) => {
    if (typeof layer.depth === 'number' && Number.isFinite(layer.depth)) {
      return Math.round(Math.max(0, Math.min(1, layer.depth)) * 1000) / 1000;
    }
    return extMap.get(idx) ?? plateMap.get(idx) ?? cutMap.get(idx) ?? 0.5;
  });
}

function defaultCamera(layers: readonly AlignedLayerInfo[], hasDepthMap: boolean): Scene25DCamera {
  const cutout = layers.find((l) => l.kind === 'cutout');
  const focus = cutout ? cutout.depth : layers.length > 0 ? layers[layers.length - 1]!.depth : 0.72;
  return {
    focus_depth: Math.round(focus * 1000) / 1000,
    focus_depth_end: Math.round(Math.min(0.95, focus + 0.08) * 1000) / 1000,
    push_scale: 0.045,
    pan_x: 0.028,
    pan_y: 0.015,
    orbit_x: 0.03,
    orbit_y: 0.016,
    depth_displace: hasDepthMap ? 0.014 : 0,
    dof_strength: 0.32,
    vignette: 0.24,
    motes: 24,
    seed: 1337,
  };
}

function buildScene25DConfig(
  plan: LayerPlan,
  width: number,
  height: number,
  layers: readonly AlignedLayerInfo[],
  depthMap: DepthMapStats | null,
  existing: Partial<Scene25DConfig> | null,
): Scene25DConfig {
  const prevByName = new Map((existing?.layers ?? []).map((l) => [l.name, l]));
  const sceneLayers: Scene25DLayer[] = layers.map((layer) => {
    const prev = prevByName.get(layer.name);
    const defaultParallax = layer.kind === 'extend' ? 0.65 : layer.kind === 'plate' ? 1.0 : 1.25;
    const defaultSway = layer.kind === 'cutout' ? 0.004 : 0;
    const defaultDrift = layer.kind === 'extend' ? 0.008 : 0;
    return {
      name: layer.name,
      kind: layer.kind,
      src: layer.relative_path,
      width: layer.width,
      height: layer.height,
      depth: prev?.depth ?? layer.depth,
      parallax: prev?.parallax ?? defaultParallax,
      sway: prev?.sway ?? defaultSway,
      drift: prev?.drift ?? defaultDrift,
    };
  });

  const baseCam = defaultCamera(layers, depthMap !== null);
  return {
    version: 1,
    mode: existing?.mode === 'loop' ? 'loop' : 'oneshot',
    duration_sec: typeof existing?.duration_sec === 'number' && existing.duration_sec > 0 ? existing.duration_sec : 2.5,
    fps: typeof existing?.fps === 'number' && existing.fps > 0 ? existing.fps : 30,
    width,
    height,
    ratio: plan.ratio,
    ...(depthMap ? { depth_map: depthMap.relative_path } : {}),
    camera: { ...baseCam, ...(existing?.camera ?? {}) },
    layers: sceneLayers,
  };
}

/**
 * 归一化所有已生成原始分层至 layers/aligned/，清理 Alpha 杂点，产出 3 份 QA 图与 scene-25d.json。
 */
export async function alignLayers(outDir: string, opts: AlignOptions = {}): Promise<AlignResult> {
  const absOut = path.resolve(outDir);
  const plan = loadLayerPlan(absOut);
  const sourcePath = path.join(absOut, 'source.png');
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`找不到预处理源图：${sourcePath}（请先运行 onset layer prepare）`);
  }
  const rawDir = path.join(absOut, 'layers', 'raw');
  const layersDir = path.join(absOut, 'layers');
  const alignedDir = path.join(layersDir, 'aligned');
  fs.mkdirSync(layersDir, { recursive: true });
  const stageRoot = fs.mkdtempSync(path.join(layersDir, '.align-stage-'));
  const stageAlignedDir = path.join(stageRoot, 'layers', 'aligned');
  fs.mkdirSync(stageAlignedDir, { recursive: true });

  const env = opts.env ?? (process.env as Record<string, string>);
  const tc = newToolchain(env);
  try {
    const sourceImg = await loadImageAsRgba(tc, sourcePath, opts.signal);
    const targetW = sourceImg.width;
    const targetH = sourceImg.height;

    const depths = calibrateLayerDepths(plan.layers);
    const alignedInfos: AlignedLayerInfo[] = [];
    const qaInputs: QaLayerInput[] = [];
    const stagedPngFiles: Array<{ staged: string; dest: string }> = [];

    for (let i = 0; i < plan.layers.length; i++) {
      opts.signal?.throwIfAborted();
      const layer = plan.layers[i]!;
      const rawFile = findRawLayerFile(rawDir, layer.name);
      if (!rawFile) {
        throw new Error(`找不到图层 "${layer.name}" 的原始产物（期望目录：${rawDir}，请先运行 onset layer generate）`);
      }
      const rawImg = await loadImageAsRgba(tc, rawFile, opts.signal);
      const dims = computeAlignedDimensions(rawImg.width, rawImg.height, targetW, targetH, layer.kind);
      let normalized = resizeRgba(rawImg, dims.width, dims.height);
      const transparent = layerNeedsTransparency(layer);
      if (transparent) {
        normalized = stripStrayAlphaSpecks(normalized, AlphaSpeckThreshold);
      }

      const stagedPng = path.join(stageAlignedDir, `${layer.name}.png`);
      const alignedPath = path.join(alignedDir, `${layer.name}.png`);
      atomicWrite(stagedPng, encodePngRgba(normalized));
      stagedPngFiles.push({ staged: stagedPng, dest: alignedPath });

      const alphaStats = analyzeRgbaAlpha(normalized, AlphaSpeckThreshold);
      const info: AlignedLayerInfo = {
        name: layer.name,
        kind: layer.kind,
        raw_path: rawFile,
        aligned_path: alignedPath,
        relative_path: `layers/aligned/${layer.name}.png`,
        width: normalized.width,
        height: normalized.height,
        depth: depths[i]!,
        transparent,
        alpha_coverage: Math.round(alphaStats.opaqueRatio * 10000) / 10000,
        transparent_ratio: Math.round(alphaStats.transparentRatio * 10000) / 10000,
        bbox: alphaStats.bbox,
      };
      alignedInfos.push(info);
      qaInputs.push({ info, image: normalized });
    }

    let depthStats: DepthMapStats | null = null;
    let depthImage: RgbaImage | null = null;
    const rawDepthFile = findRawLayerFile(rawDir, 'depth');
    if (rawDepthFile) {
      const loadedDepth = await loadImageAsRgba(tc, rawDepthFile, opts.signal);
      const normDepth = normalizeDepthImage(loadedDepth, targetW, targetH);
      const stagedDepthPng = path.join(stageAlignedDir, 'depth.png');
      const alignedDepthPath = path.join(alignedDir, 'depth.png');
      atomicWrite(stagedDepthPng, encodePngRgba(normDepth.image));
      stagedPngFiles.push({ staged: stagedDepthPng, dest: alignedDepthPath });
      depthImage = normDepth.image;
      depthStats = {
        raw_path: rawDepthFile,
        aligned_path: alignedDepthPath,
        relative_path: 'layers/aligned/depth.png',
        width: targetW,
        height: targetH,
        min_luma: normDepth.minLuma,
        max_luma: normDepth.maxLuma,
        mean_luma: normDepth.meanLuma,
      };
    }

    const qa = await generateQaArtifacts({
      toolchain: tc,
      outDir: stageRoot,
      source: sourceImg,
      layers: qaInputs,
      depthImage,
      depthStats,
      signal: opts.signal,
    });

    // 全部图层与 QA 产物成功后再统一发布，避免中途失败污染上一版 scene-25d.json 正在引用的文件。
    fs.mkdirSync(alignedDir, { recursive: true });
    for (const file of stagedPngFiles) {
      fs.renameSync(file.staged, file.dest);
    }
    const qaCompositePath = path.join(layersDir, 'qa-composite.jpg');
    const qaSheetPath = path.join(layersDir, 'qa-sheet.jpg');
    const qaDepthPath = qa.qaDepthPath ? path.join(layersDir, 'qa-depth.jpg') : null;
    fs.renameSync(qa.qaCompositePath, qaCompositePath);
    fs.renameSync(qa.qaSheetPath, qaSheetPath);
    if (qa.qaDepthPath && qaDepthPath) {
      fs.renameSync(qa.qaDepthPath, qaDepthPath);
    }

    const sceneConfigPath = path.join(absOut, 'scene-25d.json');
    let existingSpec: Partial<Scene25DConfig> | null = null;
    if (fs.existsSync(sceneConfigPath)) {
      try {
        existingSpec = JSON.parse(fs.readFileSync(sceneConfigPath, 'utf8')) as Partial<Scene25DConfig>;
      } catch {
        existingSpec = null;
      }
    }
    const sceneConfig = buildScene25DConfig(plan, targetW, targetH, alignedInfos, depthStats, existingSpec);
    atomicWrite(sceneConfigPath, marshalIndent(sceneConfig, '  ', false) + '\n');

    return {
      outDir: absOut,
      width: targetW,
      height: targetH,
      layers: alignedInfos,
      depthMap: depthStats,
      recompositionMad: qa.recompositionMad,
      qaCompositePath,
      qaSheetPath,
      qaDepthPath,
      sceneConfigPath,
      sceneConfig,
    };
  } finally {
    fs.rmSync(stageRoot, { recursive: true, force: true });
  }
}
