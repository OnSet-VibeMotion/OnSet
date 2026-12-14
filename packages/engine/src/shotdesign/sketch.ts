/**
 * Safe persistence, validation, and PNG verification for per-scene user blockout sketches
 * stored under `<projectDir>/production/shot-sketches/<safeSceneId>.png`.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { goClean, goPathError, goTrimSpace } from '../gofmt';
import { withShotDesignLock } from './freeze';
import {
  persistRawShotDesigns,
  readRawShotDesignScenes,
  ShotDesignValidationError,
  validateReferenceAsset,
  validateSceneId,
  validateShotDesign,
  validateSketchPath,
} from './schema';
import { type ShotDesign, ShotSketchesRelDir } from './types';

export { ShotSketchesRelDir };
export const MaxSketchBytes = 2 * 1024 * 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';

/** Build a collision-resistant, filesystem-safe `.png` filename for a validated sceneId. */
export function safeSketchFileName(sceneId: string): string {
  const id = validateSceneId(sceneId);
  if (/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id) && id.length <= 96) {
    return `${id}.png`;
  }
  const stem = id
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  const hash = crypto.createHash('sha256').update(id, 'utf8').digest('hex').slice(0, 8);
  return `${stem || 'scene'}-${hash}.png`;
}

/** Canonical project-relative sketch path for a scene (`production/shot-sketches/<safeSceneId>.png`). */
export function defaultSketchRelPath(sceneId: string): string {
  return `${ShotSketchesRelDir}/${safeSketchFileName(sceneId)}`;
}

/** Verify buffer is a non-empty PNG within MaxSketchBytes (2 MB) via 8-byte PNG magic signature. */
export function verifyPngBuffer(buf: Buffer): void {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    throw new ShotDesignValidationError('草图 PNG 内容不能为空');
  }
  if (buf.length > MaxSketchBytes) {
    throw new ShotDesignValidationError(
      `草图 PNG 体积超限（上限 ${Math.round(MaxSketchBytes / (1024 * 1024))} MB，收到 ${(buf.length / (1024 * 1024)).toFixed(2)} MB）`,
    );
  }
  if (buf.length < PNG_MAGIC.length || !buf.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
    throw new ShotDesignValidationError('无效的 PNG 文件：文件头魔数校验失败（仅支持标准 PNG 图像）');
  }
}

/** Decode and strictly validate a `data:image/png;base64,...` sketch payload. */
export function decodeSketchDataUrl(dataUrl: string): Buffer {
  if (typeof dataUrl !== 'string') {
    throw new ShotDesignValidationError('草图数据必须是 data:image/png;base64,... 字符串');
  }
  const trimmed = goTrimSpace(dataUrl);
  if (!trimmed.toLowerCase().startsWith(PNG_DATA_URL_PREFIX)) {
    throw new ShotDesignValidationError('草图数据必须以 data:image/png;base64, 开头');
  }
  const b64 = trimmed.slice(PNG_DATA_URL_PREFIX.length).replace(/[\t\n\r ]+/g, '');
  if (!b64) {
    throw new ShotDesignValidationError('草图 base64 内容不能为空');
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4 === 1) {
    throw new ShotDesignValidationError('草图 base64 编码格式无效');
  }
  const estimatedBytes = Math.ceil((b64.length * 3) / 4);
  if (estimatedBytes > MaxSketchBytes + 4) {
    throw new ShotDesignValidationError(`草图 PNG 体积超限（上限 ${Math.round(MaxSketchBytes / (1024 * 1024))} MB）`);
  }
  const buf = Buffer.from(b64, 'base64');
  verifyPngBuffer(buf);
  return buf;
}

/** Ensure `targetAbs` stays strictly contained inside `projectDir` without symlink escape. */
function assertContainedNoSymlinkEscape(projectDir: string, targetAbs: string, label: string): void {
  const rootReal = fs.existsSync(projectDir) ? fs.realpathSync(projectDir) : path.resolve(projectDir);
  const rel = path.relative(path.resolve(projectDir), targetAbs);
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    throw new ShotDesignValidationError(`${label}越出项目目录：${targetAbs}`);
  }
  // Walk each ancestor from projectDir down to targetAbs checking existing components.
  const segments = rel.split(path.sep);
  let cur = path.resolve(projectDir);
  for (const seg of segments) {
    cur = path.join(cur, seg);
    if (!fs.existsSync(cur)) break;
    const st = fs.lstatSync(cur);
    if (st.isSymbolicLink()) {
      throw new ShotDesignValidationError(`${label}不允许经过符号链接：${rel.split(path.sep).join('/')}`);
    }
    const realCur = fs.realpathSync(cur);
    if (realCur !== rootReal && !realCur.startsWith(rootReal + path.sep)) {
      throw new ShotDesignValidationError(`${label}越出项目目录：${rel.split(path.sep).join('/')}`);
    }
  }
}

/** Resolve and validate the absolute path for a scene's sketch inside `projectDir`. */
export function resolveSketchAbsPath(projectDir: string, sketchRelPath: string): string {
  const validRel = validateSketchPath(sketchRelPath);
  const full = path.resolve(projectDir, validRel);
  assertContainedNoSymlinkEscape(projectDir, full, '草图路径');
  return full;
}

/**
 * Atomically save a verified PNG sketch buffer to `<projectDir>/production/shot-sketches/<safeSceneId>.png`
 * and update `sketchPath` on that scene's ShotDesign under the cross-process write lock.
 */
export function saveSceneSketch(
  projectDir: string,
  sceneId: string,
  pngBuffer: Buffer,
): { sketchPath: string; design: ShotDesign } {
  const id = validateSceneId(sceneId);
  verifyPngBuffer(pngBuffer);
  const relPath = defaultSketchRelPath(id);
  const absPath = resolveSketchAbsPath(projectDir, relPath);

  const saved = withShotDesignLock(projectDir, () => {
    assertContainedNoSymlinkEscape(projectDir, absPath, '草图路径');
    atomicWrite(absPath, pngBuffer, 0o644);
    const rawScenes = readRawShotDesignScenes(projectDir);
    const existingRaw = rawScenes[id];
    const base =
      existingRaw && typeof existingRaw === 'object' && !Array.isArray(existingRaw)
        ? { ...(existingRaw as Record<string, unknown>) }
        : {};
    const validated = validateShotDesign({ ...base, sceneId: id, sketchPath: relPath }, id);
    validated.updatedAt = new Date().toISOString();
    rawScenes[id] = validated;
    persistRawShotDesigns(projectDir, rawScenes);
    return validated;
  });

  return { sketchPath: relPath, design: saved };
}

/**
 * Safely delete a scene's sketch file under `production/shot-sketches/` and clear `sketchPath`
 * from `production/shot-designs.json` under the cross-process write lock.
 */
export function deleteSceneSketch(
  projectDir: string,
  sceneId: string,
): { removed: boolean; design: ShotDesign | null } {
  const id = validateSceneId(sceneId);
  return withShotDesignLock(projectDir, () => {
    const rawScenes = readRawShotDesignScenes(projectDir);
    const existingRaw = rawScenes[id];
    const existingObj =
      existingRaw && typeof existingRaw === 'object' && !Array.isArray(existingRaw)
        ? (existingRaw as Record<string, unknown>)
        : null;

    const candidates = new Set<string>([defaultSketchRelPath(id)]);
    if (existingObj && typeof existingObj.sketchPath === 'string' && existingObj.sketchPath.trim()) {
      try {
        candidates.add(validateSketchPath(existingObj.sketchPath));
      } catch {
        // Ignore invalid stored path; we still clear the field below.
      }
    }

    let removedFile = false;
    for (const rel of candidates) {
      try {
        const abs = resolveSketchAbsPath(projectDir, rel);
        if (fs.existsSync(abs) && fs.lstatSync(abs).isFile()) {
          fs.rmSync(abs, { force: true });
          removedFile = true;
        }
      } catch {
        // Never follow symlinks or delete outside project.
      }
    }

    let updatedDesign: ShotDesign | null = null;
    let clearedField = false;
    if (existingObj) {
      if ('sketchPath' in existingObj && existingObj.sketchPath) {
        clearedField = true;
        const nextObj = { ...existingObj };
        delete nextObj.sketchPath;
        const validated = validateShotDesign({ ...nextObj, sceneId: id }, id);
        validated.updatedAt = new Date().toISOString();
        rawScenes[id] = validated;
        persistRawShotDesigns(projectDir, rawScenes);
        updatedDesign = validated;
      } else {
        try {
          updatedDesign = validateShotDesign(existingObj, id);
        } catch {
          updatedDesign = null;
        }
      }
    }

    return { removed: removedFile || clearedField, design: updatedDesign };
  });
}

/**
 * Validate a project-relative PNG sketch source path (blocking traversal/symlinks) and copy it
 * safely into `production/shot-sketches/<safeSceneId>.png` if not already stored there.
 * Returns the canonical `production/shot-sketches/...` path for storing on `ShotDesign.sketchPath`.
 */
export function stageSceneSketchFile(projectDir: string, sceneId: string, sourceRelPath: string): string {
  const id = validateSceneId(sceneId);
  const cleanedSource = validateReferenceAsset(sourceRelPath);
  const srcAbs = path.resolve(projectDir, cleanedSource);
  assertContainedNoSymlinkEscape(projectDir, srcAbs, '草图源路径');

  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(srcAbs);
  } catch (err) {
    throw new ShotDesignValidationError(`读取草图文件失败：${goPathError('open', cleanedSource, err)}`);
  }
  if (!stat.isFile()) {
    throw new ShotDesignValidationError(`草图路径不是普通文件：${cleanedSource}`);
  }
  if (stat.size > MaxSketchBytes) {
    throw new ShotDesignValidationError(
      `草图 PNG 体积超限（上限 ${Math.round(MaxSketchBytes / (1024 * 1024))} MB，收到 ${(stat.size / (1024 * 1024)).toFixed(2)} MB）`,
    );
  }
  const buf = fs.readFileSync(srcAbs);
  verifyPngBuffer(buf);

  const canonical = goClean(cleanedSource);
  const targetRel = defaultSketchRelPath(id);
  const targetAbs = resolveSketchAbsPath(projectDir, targetRel);
  if (canonical === targetRel) {
    return targetRel;
  }
  atomicWrite(targetAbs, buf, 0o644);
  return targetRel;
}
