/**
 * 单图预处理（最近比例匹配、居中裁切、meta.json / plan.json 模板）、plan.json 严格校验与 Clean-Room 提示词构造。
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import { type CropRect, cropImageToPng, newToolchain, probeImageDimensions } from '../mediaprobe';
import {
  type DepthSpec,
  LAYER_KINDS,
  type LayerEntry,
  type LayerKind,
  type LayerPlan,
  type PrepareSourceOptions,
  type PrepareSourceResult,
  RATIO_VALUES,
  type SourceMeta,
  SUPPORTED_RATIOS,
  type SupportedRatio,
} from './types';

const SafeSlugRe = /^[a-zA-Z0-9_-]+$/;
const ReservedLayerNames = new Set(['depth', 'source']);
const WindowsReservedDeviceRe = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const MinLayers = 1;
const MaxLayers = 8;

/** 返回与源图宽高比最接近的 Nano Banana 3 支持画幅比例（按对数比例误差对称匹配）。 */
export function nearestSupportedRatio(width: number, height: number): SupportedRatio {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error(`无效图片尺寸：${width}×${height}`);
  }
  const actual = width / height;
  let best: SupportedRatio = '16:9';
  let bestErr = Number.POSITIVE_INFINITY;
  for (const ratio of SUPPORTED_RATIOS) {
    const err = Math.abs(Math.log(actual / RATIO_VALUES[ratio]));
    if (err < bestErr) {
      bestErr = err;
      best = ratio;
    }
  }
  return best;
}

/** 校验并解析显式画幅字符串。 */
export function parseSupportedRatio(raw: string): SupportedRatio {
  const trimmed = raw.trim();
  if ((SUPPORTED_RATIOS as readonly string[]).includes(trimmed)) {
    return trimmed as SupportedRatio;
  }
  throw new Error(`不支持的画幅比例 "${raw}"（可选：${SUPPORTED_RATIOS.join(' | ')}）`);
}

function evenFloor(v: number, min = 2): number {
  const floored = Math.floor(v);
  if (floored <= min) return Math.max(1, floored);
  return floored % 2 === 0 ? floored : floored - 1;
}

/** 计算将源图居中裁切到目标比例的像素矩形与裁切面积百分比。 */
export function computeCenterCrop(
  width: number,
  height: number,
  ratio: SupportedRatio,
): { rect: CropRect; cropPercent: number } {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 2 || height < 2) {
    throw new Error(`源图尺寸必须为 ≥ 2 的整数像素：${width}×${height}`);
  }
  const target = RATIO_VALUES[ratio];
  const actual = width / height;
  let w = width;
  let h = height;
  if (actual > target) {
    w = Math.min(width, evenFloor(height * target, 2));
    h = evenFloor(height, 2);
  } else if (actual < target) {
    w = evenFloor(width, 2);
    h = Math.min(height, evenFloor(width / target, 2));
  } else {
    w = evenFloor(width, 2);
    h = evenFloor(height, 2);
  }
  const x = Math.max(0, Math.floor((width - w) / 2));
  const y = Math.max(0, Math.floor((height - h) / 2));
  const croppedArea = w * h;
  const origArea = width * height;
  const cropPercent = Math.round(((origArea - croppedArea) / origArea) * 10000) / 100;
  return { rect: { x, y, w, h }, cropPercent };
}

/** 生成 3 层起步 plan.json 模板，方便用户或 Agent 在 prepare 后直接填写各层语义。 */
export function buildStarterPlan(ratio: SupportedRatio): LayerPlan {
  return {
    style: 'Match the exact visual medium, lighting, palette, brushstroke texture, and lens feel of source.png',
    ratio,
    depth: {
      order: ['foreground hero subject (closest)', 'midground scene elements', 'distant background horizon (farthest)'],
      ignore: 'surface brightness, white highlights, snow, or sunlit clouds (encode physical camera distance only)',
    },
    layers: [
      {
        name: 'bg_extend',
        kind: 'extend',
        subject: 'distant background sky and horizon extending beyond the visible frame for parallax pan margin',
        depth: 0.1,
      },
      {
        name: 'mid_plate',
        kind: 'plate',
        remove: ['foreground hero subject'],
        keep: 'midground environment, lighting, and perspective',
        depth: 0.45,
      },
      {
        name: 'fg_subject',
        kind: 'cutout',
        subject: 'foreground hero subject isolated cleanly with occluded edges completed',
        transparent: true,
        depth: 0.85,
      },
    ],
  };
}

/** 预处理单张输入图：探测尺寸、居中裁切到最近支持画幅、写入 source.png / meta.json 与起步 plan.json。 */
export async function prepareSourceImage(
  imagePath: string,
  outDir: string,
  opts: PrepareSourceOptions = {},
): Promise<PrepareSourceResult> {
  const absImage = path.resolve(imagePath);
  if (!fs.existsSync(absImage) || !fs.statSync(absImage).isFile()) {
    throw new Error(`找不到源图文件：${imagePath}`);
  }
  const absOut = path.resolve(outDir);
  fs.mkdirSync(absOut, { recursive: true });

  const tc = newToolchain(opts.env ?? (process.env as Record<string, string>));
  const orig = probeImageDimensions(tc, absImage);
  const ratio =
    !opts.ratio || opts.ratio === 'auto'
      ? nearestSupportedRatio(orig.width, orig.height)
      : parseSupportedRatio(opts.ratio);
  const planPath = path.join(absOut, 'plan.json');
  if (fs.existsSync(planPath)) {
    let existingRatio: string | undefined;
    try {
      const parsed = JSON.parse(fs.readFileSync(planPath, 'utf8')) as { ratio?: unknown };
      if (typeof parsed?.ratio === 'string') existingRatio = parsed.ratio.trim();
    } catch {
      // 用户自定义的 plan.json 若暂未写完，不阻止同目录覆盖；只有显式记录了不同画幅时拦截。
    }
    if (existingRatio && existingRatio !== ratio) {
      throw new Error(
        `已有分层计划 ${planPath} 的画幅为 ${existingRatio}，与本次准备的目标画幅 ${ratio} 不一致；请更换新的输出目录，或先修改 plan.json 中的 ratio 再重跑`,
      );
    }
  }
  const { rect, cropPercent } = computeCenterCrop(orig.width, orig.height, ratio);

  const sourcePath = path.join(absOut, 'source.png');
  await cropImageToPng(tc, absImage, rect, sourcePath, opts.signal);

  const meta: SourceMeta = {
    schema_version: 1,
    source_image: absImage,
    original_width: orig.width,
    original_height: orig.height,
    width: rect.w,
    height: rect.h,
    ratio,
    crop_rect: rect,
    crop_percent: cropPercent,
    created_at: new Date().toISOString(),
  };
  const metaPath = path.join(absOut, 'meta.json');
  atomicWrite(metaPath, marshalIndent(meta, '  ', false) + '\n');

  let planCreated = false;
  if (!fs.existsSync(planPath)) {
    atomicWrite(planPath, marshalIndent(buildStarterPlan(ratio), '  ', false) + '\n');
    planCreated = true;
  }

  return { outDir: absOut, sourcePath, metaPath, planPath, planCreated, meta };
}

function validateSafeRefPath(refPath: string, outDir?: string): string {
  const trimmed = refPath.trim();
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('\\')) {
    throw new Error(`layer.refs 包含非法路径字符：${refPath}`);
  }
  if (path.isAbsolute(trimmed) || /^[a-zA-Z]:/.test(trimmed)) {
    throw new Error(`layer.refs 不允许绝对路径：${refPath}`);
  }
  const segments = trimmed.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    throw new Error(`layer.refs 不允许路径穿越或空段：${refPath}`);
  }
  if (outDir) {
    const base = path.resolve(outDir);
    const resolved = path.resolve(base, trimmed);
    const rel = path.relative(base, resolved);
    if (rel === '' || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
      throw new Error(`layer.refs 逃出工作目录：${refPath}`);
    }
  }
  return trimmed;
}

function validateDepthSpec(raw: unknown): DepthSpec | undefined {
  if (raw === undefined) return true;
  if (typeof raw === 'boolean') return raw;
  if (Array.isArray(raw)) {
    if (raw.length === 0 || !raw.every((item) => typeof item === 'string' && item.trim() !== '')) {
      throw new Error('plan.depth 数组必须包含至少一条非空近到远描述');
    }
    return raw.map((item) => item.trim());
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (
      !Array.isArray(obj.order) ||
      obj.order.length === 0 ||
      !obj.order.every((v) => typeof v === 'string' && v.trim() !== '')
    ) {
      throw new Error('plan.depth.order 必须是非空字符串数组（从最近到最远）');
    }
    if (obj.ignore !== undefined && typeof obj.ignore !== 'string') {
      throw new Error('plan.depth.ignore 必须是字符串');
    }
    return {
      order: obj.order.map((v) => v.trim()),
      ...(obj.ignore && obj.ignore.trim() !== '' ? { ignore: obj.ignore.trim() } : {}),
    };
  }
  throw new Error('plan.depth 必须是 boolean、string[] 或 { order: string[], ignore?: string }');
}

function optString(val: unknown, field: string): string | undefined {
  if (val === undefined) return undefined;
  if (typeof val !== 'string') throw new Error(`${field} 必须是字符串`);
  const trimmed = val.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** 严格校验 plan.json 结构、图层 slug 唯一性、合法 kind 与 refs 路径边界。 */
export function validateLayerPlan(raw: unknown, outDir?: string): LayerPlan {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('plan.json 根节点必须是 JSON 对象');
  }
  const obj = raw as Record<string, unknown>;
  const style = optString(obj.style, 'plan.style');
  if (!style) throw new Error('plan.style 不能为空（请描述贯穿所有图层的统一画风与媒介）');
  if (typeof obj.ratio !== 'string') throw new Error('plan.ratio 必须是合法画幅字符串');
  const ratio = parseSupportedRatio(obj.ratio);
  const depth = validateDepthSpec(obj.depth);

  if (!Array.isArray(obj.layers) || obj.layers.length < MinLayers || obj.layers.length > MaxLayers) {
    throw new Error(`plan.layers 必须包含 ${MinLayers} 到 ${MaxLayers} 个图层（推荐 3–6 层）`);
  }

  const seen = new Set<string>();
  const layers: LayerEntry[] = obj.layers.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`plan.layers[${idx}] 必须是对象`);
    }
    const rec = item as Record<string, unknown>;
    if (typeof rec.name !== 'string' || !SafeSlugRe.test(rec.name)) {
      throw new Error(`plan.layers[${idx}].name 必须是安全 slug（仅含字母、数字、_、-）：${String(rec.name)}`);
    }
    const lowerName = rec.name.toLowerCase();
    if (ReservedLayerNames.has(lowerName) || WindowsReservedDeviceRe.test(rec.name)) {
      throw new Error(`plan.layers[${idx}].name 不能使用保留名 "${rec.name}"`);
    }
    if (seen.has(lowerName)) {
      throw new Error(`plan.layers 存在重复图层名（不区分大小写）："${rec.name}"`);
    }
    seen.add(lowerName);

    if (typeof rec.kind !== 'string' || !(LAYER_KINDS as readonly string[]).includes(rec.kind)) {
      throw new Error(`图层 "${rec.name}" 的 kind 非法（可选：${LAYER_KINDS.join(' | ')}）`);
    }
    const kind = rec.kind as LayerKind;

    let remove: string[] | undefined;
    if (rec.remove !== undefined) {
      if (!Array.isArray(rec.remove) || !rec.remove.every((v) => typeof v === 'string' && v.trim() !== '')) {
        throw new Error(`图层 "${rec.name}" 的 remove 必须是非空字符串数组`);
      }
      remove = rec.remove.map((v) => v.trim());
    }

    let refs: string[] | undefined;
    if (rec.refs !== undefined) {
      if (!Array.isArray(rec.refs) || !rec.refs.every((v) => typeof v === 'string')) {
        throw new Error(`图层 "${rec.name}" 的 refs 必须是相对路径字符串数组`);
      }
      refs = rec.refs.map((r) => validateSafeRefPath(r, outDir));
    }

    let layerRatio: SupportedRatio | undefined;
    if (rec.ratio !== undefined) {
      if (typeof rec.ratio !== 'string') throw new Error(`图层 "${rec.name}" 的 ratio 必须是字符串`);
      layerRatio = parseSupportedRatio(rec.ratio);
    }

    if (rec.transparent !== undefined && typeof rec.transparent !== 'boolean') {
      throw new Error(`图层 "${rec.name}" 的 transparent 必须是布尔值`);
    }

    let layerDepth: number | undefined;
    if (rec.depth !== undefined) {
      if (typeof rec.depth !== 'number' || !Number.isFinite(rec.depth) || rec.depth < 0 || rec.depth > 1) {
        throw new Error(`图层 "${rec.name}" 的 depth 必须是 0 到 1 之间的有限数字`);
      }
      layerDepth = rec.depth;
    }

    return {
      name: rec.name,
      kind,
      subject: optString(rec.subject, `layers[${idx}].subject`),
      remove,
      keep: optString(rec.keep, `layers[${idx}].keep`),
      holes: optString(rec.holes, `layers[${idx}].holes`),
      exclude: optString(rec.exclude, `layers[${idx}].exclude`),
      look: optString(rec.look, `layers[${idx}].look`),
      absent: optString(rec.absent, `layers[${idx}].absent`),
      ratio: layerRatio,
      transparent: rec.transparent as boolean | undefined,
      prompt: optString(rec.prompt, `layers[${idx}].prompt`),
      refs,
      depth: layerDepth,
    };
  });

  return { style, ratio, depth, layers };
}

/** 读取并校验 <outDir>/plan.json。 */
export function loadLayerPlan(outDir: string): LayerPlan {
  const planPath = path.join(path.resolve(outDir), 'plan.json');
  if (!fs.existsSync(planPath)) {
    throw new Error(`找不到分层计划文件：${planPath}（请先运行 onset layer prepare 或创建 plan.json）`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(planPath, 'utf8'));
  } catch (err) {
    throw new Error(`plan.json 不是合法 JSON：${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
  return validateLayerPlan(parsed, outDir);
}

export { buildDepthPrompt, buildLayerPrompt, layerNeedsTransparency } from './prompts';
