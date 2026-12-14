/**
 * Cross-process project file lock for shot-designs.json read-modify-write safety,
 * plus per-scene frozen ShotDesign snapshot & content-digest helpers for Auditions,
 * render fingerprints, and Studio stale detection.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { compareBytes, marshal } from '../gojson';
import { formatShotDesignForPrompt } from './prompt';
import { readSceneShotDesign, validateShotDesign } from './schema';
import { FrozenShotDesignRefsDir, type ShotDesign } from './types';

/** Frozen per-scene ShotDesign snapshot written inside audition/episode contestant directories. */
export const FrozenShotDesignFile = '.onset-shot-design.json';

export { FrozenShotDesignRefsDir };

const LOCK_REL_PATH = path.join('production', '.shot-designs.lock');
const LOCK_STALE_MS = 30_000;
const LOCK_TIMEOUT_MS = 4_000;
const WAIT_BUF = new Int32Array(new SharedArrayBuffer(4));

function sleepMs(ms: number): void {
  Atomics.wait(WAIT_BUF, 0, 0, Math.max(1, ms));
}

/**
 * Execute `fn` while holding an exclusive cross-process lockfile at
 * `<projectDir>/production/.shot-designs.lock`, guaranteeing release on error.
 */
export function withShotDesignLock<T>(projectDir: string, fn: () => T): T {
  const lockFile = path.join(projectDir, LOCK_REL_PATH);
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let fd: number | null = null;
  let attempt = 0;

  while (fd === null) {
    try {
      fd = fs.openSync(lockFile, 'wx', 0o644);
      fs.writeFileSync(fd, `${process.pid}\n`, 'utf8');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw err;
      let staleRemoved = false;
      try {
        const stat = fs.statSync(lockFile);
        if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
          fs.rmSync(lockFile, { force: true });
          staleRemoved = true;
        }
      } catch (statOrRmErr) {
        const errCode = (statOrRmErr as NodeJS.ErrnoException).code;
        if (errCode !== 'ENOENT') throw statOrRmErr;
        staleRemoved = true;
      }
      if (Date.now() >= deadline) {
        throw new Error(`等待镜头设计写锁超时（${LOCK_REL_PATH} 正被另一进程占用），请稍后重试`);
      }
      if (staleRemoved) continue;
      attempt++;
      sleepMs(Math.min(120, 8 * attempt));
    }
  }

  try {
    return fn();
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // ignore close errors
    }
    try {
      fs.rmSync(lockFile, { force: true });
    } catch {
      // ignore unlink errors
    }
  }
}

/** Walk up from a scene directory to find the nearest OnSet project root (onset.conf / production/). */
function walkUpProjectRoot(startDir: string): string | null {
  let cur = path.resolve(startDir);
  for (let i = 0; i < 40; i++) {
    if (
      fs.existsSync(path.join(cur, 'onset.conf')) ||
      fs.existsSync(path.join(cur, 'production', 'shot-designs.json'))
    ) {
      return cur;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function resolveContainedAssetPath(baseDir: string, rel: string, allowMissing = false): string | null {
  const baseAbs = path.resolve(baseDir);
  const full = path.resolve(baseAbs, rel);
  const back = path.relative(baseAbs, full);
  if (back === '' || back === '..' || back.startsWith('..' + path.sep) || path.isAbsolute(back)) return null;

  let baseReal: string;
  try {
    baseReal = fs.realpathSync(baseAbs);
  } catch {
    return null;
  }

  const segments = back.split(path.sep);
  let cur = baseAbs;
  for (const seg of segments) {
    cur = path.join(cur, seg);
    if (!fs.existsSync(cur)) {
      return allowMissing ? full : null;
    }
    try {
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink()) return null;
      const realCur = fs.realpathSync(cur);
      if (realCur !== baseReal && !realCur.startsWith(baseReal + path.sep)) return null;
    } catch {
      return null;
    }
  }
  return full;
}

function readContainedRegularFile(baseDir: string, rel: string): Buffer | null {
  const full = resolveContainedAssetPath(baseDir, rel, false);
  if (!full) return null;
  try {
    const st = fs.lstatSync(full);
    if (!st.isFile() || st.isSymbolicLink()) return null;
    return fs.readFileSync(full);
  } catch {
    return null;
  }
}

/**
 * Resolve the effective ShotDesign for a scene directory:
 * 1. If a frozen `.onset-shot-design.json` exists in `sceneDir` (e.g. audition contestant dir),
 *    strictly honor it (including frozen `null` = unconfigured state) so live project edits
 *    never leak into an active audition.
 * 2. Otherwise read the live project's `production/shot-designs.json`.
 */
export function resolveEffectiveShotDesign(sceneDir: string, sceneId: string): ShotDesign | null {
  if (sceneDir) {
    const frozenPath = path.join(sceneDir, FrozenShotDesignFile);
    if (fs.existsSync(frozenPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(frozenPath, 'utf8')) as {
          frozen?: boolean;
          design?: unknown;
        };
        if (parsed && typeof parsed === 'object' && parsed.frozen === true) {
          if (parsed.design === null || parsed.design === undefined) return null;
          return validateShotDesign(parsed.design, sceneId, { allowFrozen: true });
        }
      } catch {
        return null;
      }
    }
  }
  const root = sceneDir ? walkUpProjectRoot(sceneDir) : null;
  if (!root) return null;
  return readSceneShotDesign(root, sceneId);
}

/**
 * Freeze the scene's ShotDesign (or explicit `null` when unconfigured) into `targetDir`
 * and materialize any referenced project assets inside `targetDir/.onset-shot-refs/`
 * so sandboxed audition contestants read only frozen local files.
 */
export function freezeSceneShotDesign(
  sourceSceneDir: string,
  sceneId: string,
  targetDir: string,
  preCapturedDesign?: ShotDesign | null,
): void {
  const baseDesign =
    preCapturedDesign !== undefined ? preCapturedDesign : resolveEffectiveShotDesign(sourceSceneDir, sceneId);
  let frozenDesign: ShotDesign | null = baseDesign ? { ...baseDesign } : null;

  const materializeRel = (sourceRoot: string | null, rel: string): string => {
    const normalized = rel.startsWith(FrozenShotDesignRefsDir + '/')
      ? rel.slice(FrozenShotDesignRefsDir.length + 1)
      : rel;
    const targetRel = `${FrozenShotDesignRefsDir}/${normalized}`;
    if (sourceRoot) {
      const data = readContainedRegularFile(sourceRoot, rel);
      const dstFull = resolveContainedAssetPath(targetDir, targetRel, true);
      if (data && dstFull) {
        fs.mkdirSync(path.dirname(dstFull), { recursive: true });
        atomicWrite(dstFull, data, 0o644);
      }
    }
    return targetRel;
  };

  if (
    frozenDesign &&
    ((frozenDesign.referenceAssets && frozenDesign.referenceAssets.length > 0) || frozenDesign.sketchPath)
  ) {
    const sourceRoot = fs.existsSync(path.join(sourceSceneDir, FrozenShotDesignFile))
      ? sourceSceneDir
      : walkUpProjectRoot(sourceSceneDir);
    if (frozenDesign.referenceAssets && frozenDesign.referenceAssets.length > 0) {
      frozenDesign = {
        ...frozenDesign,
        referenceAssets: frozenDesign.referenceAssets.map((rel) => materializeRel(sourceRoot, rel)),
      };
    }
    if (frozenDesign.sketchPath) {
      frozenDesign = {
        ...frozenDesign,
        sketchPath: materializeRel(sourceRoot, frozenDesign.sketchPath),
      };
    }
  }

  const payload = { frozen: true, schema: 1, sceneId, design: frozenDesign };
  const body = marshal(payload, { indent: '  ', escapeHTML: false }) + '\n';
  atomicWrite(path.join(targetDir, FrozenShotDesignFile), body, 0o644);
}

/**
 * Deterministic SHA-256 digest of a scene's effective ShotDesign prompt contract AND
 * the file contents of any declared `referenceAssets` (or `''` when no design is active).
 */
export function shotDesignDigest(sceneDir: string, sceneId: string, preCapturedDesign?: ShotDesign | null): string {
  const design = preCapturedDesign !== undefined ? preCapturedDesign : resolveEffectiveShotDesign(sceneDir, sceneId);
  if (!design) return '';
  const hash = crypto.createHash('sha256');
  hash.update(formatShotDesignForPrompt(design), 'utf8');
  const isFrozen = Boolean(sceneDir && fs.existsSync(path.join(sceneDir, FrozenShotDesignFile)));
  const baseDir = isFrozen ? sceneDir : sceneDir ? walkUpProjectRoot(sceneDir) : null;
  if (design.referenceAssets && design.referenceAssets.length > 0) {
    for (const rel of [...design.referenceAssets].sort(compareBytes)) {
      hash.update('\0ref\0' + rel + '\0');
      const buf = baseDir ? readContainedRegularFile(baseDir, rel) : null;
      if (buf) {
        hash.update(String(buf.length) + '\0');
        hash.update(buf);
      } else {
        hash.update('missing\0');
      }
    }
  }
  if (design.sketchPath) {
    hash.update('\0sketch\0' + design.sketchPath + '\0');
    const buf = baseDir ? readContainedRegularFile(baseDir, design.sketchPath) : null;
    if (buf) {
      hash.update(String(buf.length) + '\0');
      hash.update(buf);
    } else {
      hash.update('missing\0');
    }
  }
  return hash.digest('hex');
}
