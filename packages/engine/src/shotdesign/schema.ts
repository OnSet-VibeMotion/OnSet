/**
 * Schema validation, path-traversal guards, and atomic persistence for
 * `<projectDir>/production/shot-designs.json`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { goClean, goPathError, goTrimSpace } from '../gofmt';
import { marshal, sortedKeys } from '../gojson';
import { getShotPattern, searchShotPatterns } from '../shotpatterns';
import { getShowcaseFx, suggestEnumValue } from './catalog';
import { withShotDesignLock } from './freeze';
import {
  CAMERA_MOVES,
  FrozenShotDesignRefsDir,
  LAYOUT_BLOCK_ROLES,
  type NormalizedBox,
  PACING_MOODS,
  SHOT_SUBJECTS,
  SHOWCASE_FX_IDS,
  type ShotDesign,
  type ShotDesignsFile,
  type ShotLayoutBlock,
  ShotSketchesRelDir,
  TEXT_DENSITIES,
  TRANSITIONS_IN,
} from './types';

export const ShotDesignsRelPath = 'production/shot-designs.json';
const MAX_NOTES_CHARS = 600;
const MAX_LABEL_CHARS = 80;
const MAX_BLOCKS = 12;
const MAX_REFS = 12;

export class ShotDesignValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ShotDesignValidationError';
  }
}

export function validateSceneId(raw: string): string {
  const id = goTrimSpace(raw);
  if (!id) throw new ShotDesignValidationError('sceneId 不能为空');
  if (id.length > 128) throw new ShotDesignValidationError(`sceneId 过长（上限 128 字符）：${id.slice(0, 32)}...`);
  if (/[/\\]/.test(id) || id.includes('..') || /[\x00-\x1f]/.test(id)) {
    throw new ShotDesignValidationError(`sceneId 包含非法路径字符：${id}`);
  }
  return id;
}

function assertEnum<T extends string>(field: string, value: unknown, allowed: readonly T[]): T {
  if (typeof value !== 'string') {
    throw new ShotDesignValidationError(`${field} 必须是字符串（可选：${allowed.join(' | ')}）`);
  }
  const trimmed = goTrimSpace(value);
  if ((allowed as readonly string[]).includes(trimmed)) return trimmed as T;
  const suggestion = suggestEnumValue(trimmed, allowed);
  const hint = suggestion ? ` Did you mean "${suggestion}"?` : '';
  throw new ShotDesignValidationError(`无效的 ${field} "${trimmed}"。${hint} 可选：${allowed.join(' | ')}`);
}

function roundCoord(v: number): number {
  return Math.round(v * 10000) / 10000;
}

export function validateNormalizedBox(raw: unknown, field: string): NormalizedBox {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ShotDesignValidationError(`${field} 必须是包含 { x, y, w, h } 的归一化坐标对象`);
  }
  const obj = raw as Record<string, unknown>;
  const x = Number(obj.x);
  const y = Number(obj.y);
  const w = Number(obj.w);
  const h = Number(obj.h);
  if (![x, y, w, h].every((n) => Number.isFinite(n))) {
    throw new ShotDesignValidationError(`${field} 的 x/y/w/h 必须是有限数字`);
  }
  if (x < 0 || x > 1 || y < 0 || y > 1) {
    throw new ShotDesignValidationError(`${field} 的 x/y 必须在 0..1 之间（收到 x=${x}, y=${y}）`);
  }
  if (w <= 0 || w > 1 || h <= 0 || h > 1) {
    throw new ShotDesignValidationError(`${field} 的 w/h 必须在 (0, 1] 之间（收到 w=${w}, h=${h}）`);
  }
  if (x + w > 1.001 || y + h > 1.001) {
    throw new ShotDesignValidationError(`${field} 超出画布范围（x+w=${x + w}, y+h=${y + h}，须 <= 1）`);
  }
  return {
    x: roundCoord(x),
    y: roundCoord(y),
    w: roundCoord(Math.min(w, 1 - x)),
    h: roundCoord(Math.min(h, 1 - y)),
  };
}

export function validateLayoutBlocks(raw: unknown): ShotLayoutBlock[] {
  if (!Array.isArray(raw)) throw new ShotDesignValidationError('layoutBlocks 必须是数组');
  if (raw.length > MAX_BLOCKS) {
    throw new ShotDesignValidationError(`layoutBlocks 数量超限（最多 ${MAX_BLOCKS} 块，收到 ${raw.length}）`);
  }
  const seenIds = new Set<string>();
  return raw.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ShotDesignValidationError(`layoutBlocks[${idx}] 必须是对象`);
    }
    const obj = item as Record<string, unknown>;
    const rawId = typeof obj.id === 'string' && goTrimSpace(obj.id) ? goTrimSpace(obj.id) : `block-${idx + 1}`;
    if (seenIds.has(rawId)) throw new ShotDesignValidationError(`layoutBlocks 存在重复 id："${rawId}"`);
    seenIds.add(rawId);
    const role = assertEnum(`layoutBlocks[${idx}].role`, obj.role, LAYOUT_BLOCK_ROLES);
    const box = validateNormalizedBox(obj, `layoutBlocks[${idx}]`);
    const label = typeof obj.label === 'string' ? goTrimSpace(obj.label) : '';
    if ([...label].length > MAX_LABEL_CHARS) {
      throw new ShotDesignValidationError(`layoutBlocks[${idx}].label 超出 ${MAX_LABEL_CHARS} 字上限`);
    }
    return {
      id: rawId,
      role,
      ...box,
      ...(label ? { label } : {}),
    };
  });
}

/**
 * Validate a project-relative reference asset path and block absolute paths,
 * drive-letter paths, null bytes, and `..` traversal segments.
 */
export function validateReferenceAsset(raw: string): string {
  if (typeof raw !== 'string') throw new ShotDesignValidationError('referenceAssets 每项必须是字符串路径');
  if (raw.includes('\0') || /[\r\n]/.test(raw)) {
    throw new ShotDesignValidationError(`参考素材路径包含非法控制字符：${JSON.stringify(raw)}`);
  }
  const trimmed = goTrimSpace(raw);
  if (!trimmed) throw new ShotDesignValidationError('参考素材路径不能为空');
  if (trimmed.includes('\\') && /^[a-zA-Z]:/.test(trimmed)) {
    throw new ShotDesignValidationError(`参考素材路径必须为项目内相对路径，禁止绝对路径：${trimmed}`);
  }
  const slashed = trimmed.replaceAll('\\', '/');
  if (slashed.startsWith('/') || path.isAbsolute(trimmed) || /^[a-zA-Z]:\//.test(slashed)) {
    throw new ShotDesignValidationError(`参考素材路径必须为项目内相对路径，禁止绝对路径：${trimmed}`);
  }
  const rawSegments = slashed.split('/');
  if (rawSegments.some((seg) => seg === '..')) {
    throw new ShotDesignValidationError(`参考素材路径禁止越界目录跳转（..）：${trimmed}`);
  }
  const cleaned = goClean(slashed);
  if (cleaned === '.' || cleaned === '..' || cleaned.startsWith('../') || cleaned.startsWith('/')) {
    throw new ShotDesignValidationError(`参考素材路径不合法或越出项目根目录：${trimmed}`);
  }
  return cleaned;
}

/**
 * Validate a `sketchPath` value. Strictly requires a single `.png` file directly under
 * `production/shot-sketches/` (or `.onset-shot-refs/production/shot-sketches/` when reading
 * frozen audition snapshots).
 */
export function validateSketchPath(raw: string, opts: { allowFrozen?: boolean } = {}): string {
  const cleaned = validateReferenceAsset(raw);
  const allowedPrefixes = opts.allowFrozen
    ? [`${ShotSketchesRelDir}/`, `${FrozenShotDesignRefsDir}/${ShotSketchesRelDir}/`]
    : [`${ShotSketchesRelDir}/`];
  const matchedPrefix = allowedPrefixes.find((prefix) => cleaned.startsWith(prefix));
  if (!matchedPrefix) {
    throw new ShotDesignValidationError(`草图路径必须位于 ${ShotSketchesRelDir}/ 目录下（收到：${raw}）`);
  }
  const rest = cleaned.slice(matchedPrefix.length);
  if (!rest || rest.includes('/') || rest.startsWith('.') || !rest.toLowerCase().endsWith('.png')) {
    throw new ShotDesignValidationError(`草图路径必须是 ${ShotSketchesRelDir}/ 下的单层 .png 文件（收到：${raw}）`);
  }
  return cleaned;
}

export function validateShotDesign(
  input: unknown,
  sceneIdOverride?: string,
  opts: { allowFrozen?: boolean } = {},
): ShotDesign {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ShotDesignValidationError('ShotDesign 必须是 JSON 对象');
  }
  const obj = input as Record<string, unknown>;
  const sceneId = validateSceneId(sceneIdOverride ?? (typeof obj.sceneId === 'string' ? obj.sceneId : ''));
  const out: ShotDesign = { sceneId };

  if (obj.patternId !== undefined && obj.patternId !== null && obj.patternId !== '') {
    if (typeof obj.patternId !== 'string') throw new ShotDesignValidationError('patternId 必须是字符串');
    const pid = goTrimSpace(obj.patternId);
    const pat = getShotPattern(pid);
    if (!pat) {
      const similar = searchShotPatterns(pid, { limit: 3 })
        .map((h) => h.pattern.id)
        .join('、');
      const hint = similar ? ` 相近模式：${similar}` : '';
      throw new ShotDesignValidationError(`未知的镜头模式 patternId "${pid}"。${hint}`);
    }
    out.patternId = pat.id;
  }

  if (obj.fxComponent !== undefined && obj.fxComponent !== null && obj.fxComponent !== '') {
    const fxId = assertEnum('fxComponent', obj.fxComponent, SHOWCASE_FX_IDS);
    if (!getShowcaseFx(fxId)) throw new ShotDesignValidationError(`未知的特效组件 fxComponent "${fxId}"`);
    out.fxComponent = fxId;
  }

  if (obj.subject !== undefined && obj.subject !== null && obj.subject !== '') {
    out.subject = assertEnum('subject', obj.subject, SHOT_SUBJECTS);
  }
  if (obj.cameraMove !== undefined && obj.cameraMove !== null && obj.cameraMove !== '') {
    out.cameraMove = assertEnum('cameraMove', obj.cameraMove, CAMERA_MOVES);
  }
  if (obj.pacingMood !== undefined && obj.pacingMood !== null && obj.pacingMood !== '') {
    out.pacingMood = assertEnum('pacingMood', obj.pacingMood, PACING_MOODS);
  }
  if (obj.textDensity !== undefined && obj.textDensity !== null && obj.textDensity !== '') {
    out.textDensity = assertEnum('textDensity', obj.textDensity, TEXT_DENSITIES);
  }
  if (obj.transitionIn !== undefined && obj.transitionIn !== null && obj.transitionIn !== '') {
    out.transitionIn = assertEnum('transitionIn', obj.transitionIn, TRANSITIONS_IN);
  }
  if (obj.layoutBlocks !== undefined && obj.layoutBlocks !== null) {
    const blocks = validateLayoutBlocks(obj.layoutBlocks);
    if (blocks.length > 0) out.layoutBlocks = blocks;
  }
  if (obj.focusStart !== undefined && obj.focusStart !== null) {
    out.focusStart = validateNormalizedBox(obj.focusStart, 'focusStart');
  }
  if (obj.focusEnd !== undefined && obj.focusEnd !== null) {
    out.focusEnd = validateNormalizedBox(obj.focusEnd, 'focusEnd');
  }
  if (obj.referenceAssets !== undefined && obj.referenceAssets !== null) {
    if (!Array.isArray(obj.referenceAssets)) throw new ShotDesignValidationError('referenceAssets 必须是路径数组');
    if (obj.referenceAssets.length > MAX_REFS) {
      throw new ShotDesignValidationError(`referenceAssets 数量超限（最多 ${MAX_REFS} 个）`);
    }
    const dedup = [...new Set(obj.referenceAssets.map((item) => validateReferenceAsset(String(item))))];
    if (dedup.length > 0) out.referenceAssets = dedup;
  }
  if (obj.sketchPath !== undefined && obj.sketchPath !== null && obj.sketchPath !== '') {
    if (typeof obj.sketchPath !== 'string') throw new ShotDesignValidationError('sketchPath 必须是字符串路径');
    out.sketchPath = validateSketchPath(obj.sketchPath, opts);
  }
  if (obj.notes !== undefined && obj.notes !== null) {
    if (typeof obj.notes !== 'string') throw new ShotDesignValidationError('notes 必须是字符串');
    const trimmed = goTrimSpace(obj.notes);
    if ([...trimmed].length > MAX_NOTES_CHARS) {
      throw new ShotDesignValidationError(`notes 超出 ${MAX_NOTES_CHARS} 字上限`);
    }
    if (trimmed) out.notes = trimmed;
  }
  if (typeof obj.updatedAt === 'string' && goTrimSpace(obj.updatedAt)) {
    out.updatedAt = goTrimSpace(obj.updatedAt);
  }

  return out;
}

export function shotDesignsFilePath(projectDir: string): string {
  return path.join(projectDir, ShotDesignsRelPath);
}

/**
 * Read raw `<projectDir>/production/shot-designs.json` scenes map without dropping
 * malformed entries of unrelated scenes so writes never silently wipe recoverable data.
 */
export function readRawShotDesignScenes(projectDir: string): Record<string, unknown> {
  const file = shotDesignsFilePath(projectDir);
  if (!fs.existsSync(file)) return {};
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`读取镜头视觉设计失败：${goPathError('open', file, err)}`, { cause: err });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new ShotDesignValidationError(`解析 ${ShotDesignsRelPath} 失败：${(err as Error).message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ShotDesignValidationError(`${ShotDesignsRelPath} 根结构必须是对象`);
  }
  const rec = parsed as Record<string, unknown>;
  if (rec.schema !== 1) {
    throw new ShotDesignValidationError(`${ShotDesignsRelPath} 不支持的 schema 版本：${String(rec.schema)}`);
  }
  const scenesRaw = rec.scenes;
  if (!scenesRaw || typeof scenesRaw !== 'object' || Array.isArray(scenesRaw)) {
    throw new ShotDesignValidationError(`${ShotDesignsRelPath} 的 scenes 字段必须是对象`);
  }
  return { ...(scenesRaw as Record<string, unknown>) };
}

/** Read `<projectDir>/production/shot-designs.json`; returns empty schema-1 container if absent. */
export function readShotDesigns(projectDir: string): ShotDesignsFile {
  const scenesRaw = readRawShotDesignScenes(projectDir);
  const scenes: Record<string, ShotDesign> = {};
  for (const [key, val] of Object.entries(scenesRaw)) {
    try {
      const validated = validateShotDesign(val, key);
      scenes[validated.sceneId] = validated;
    } catch {
      // 容错展示：跳过损坏单条记录以免阻塞分镜页加载（写入路径使用 readRawShotDesignScenes 保留原记录）。
    }
  }
  return { schema: 1, scenes };
}

/** Safe single-scene lookup; returns null if file or scene entry does not exist or is unreadable. */
export function readSceneShotDesign(projectDir: string, sceneId: string): ShotDesign | null {
  try {
    const store = readShotDesigns(projectDir);
    return store.scenes[sceneId] ?? null;
  } catch {
    return null;
  }
}

export function persistRawShotDesigns(projectDir: string, rawScenes: Record<string, unknown>): void {
  const file = shotDesignsFilePath(projectDir);
  const ordered = {
    schema: 1,
    scenes: sortedKeys(rawScenes),
  };
  const json = marshal(ordered, { indent: '  ', escapeHTML: false }) + '\n';
  atomicWrite(file, json, 0o644);
}

/** Validate and atomically save one scene's ShotDesign under a cross-process project lock. */
export function writeSceneShotDesign(projectDir: string, input: ShotDesign): ShotDesign {
  const validated = validateShotDesign(input);
  validated.updatedAt = new Date().toISOString();
  withShotDesignLock(projectDir, () => {
    const rawScenes = readRawShotDesignScenes(projectDir);
    rawScenes[validated.sceneId] = validated;
    persistRawShotDesigns(projectDir, rawScenes);
  });
  return validated;
}

/** Remove one scene's custom ShotDesign back to AI default under a cross-process project lock. */
export function clearSceneShotDesign(projectDir: string, sceneId: string): { removed: boolean } {
  const id = validateSceneId(sceneId);
  return withShotDesignLock(projectDir, () => {
    const rawScenes = readRawShotDesignScenes(projectDir);
    if (!Object.hasOwn(rawScenes, id)) return { removed: false };
    delete rawScenes[id];
    persistRawShotDesigns(projectDir, rawScenes);
    return { removed: true };
  });
}
