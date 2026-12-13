/**
 * Cross-process project file lock for shot-designs.json read-modify-write safety,
 * plus per-scene frozen ShotDesign snapshot helpers for deterministic Auditions.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { marshal } from '../gojson';
import { formatShotDesignForPrompt } from './prompt';
import { readSceneShotDesign, validateShotDesign } from './schema';
import type { ShotDesign } from './types';

/** Frozen per-scene ShotDesign snapshot written inside audition/episode contestant directories. */
export const FrozenShotDesignFile = '.onset-shot-design.json';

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
      try {
        const stat = fs.statSync(lockFile);
        if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
          fs.rmSync(lockFile, { force: true });
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`等待镜头设计写锁超时（${LOCK_REL_PATH} 正被另一进程占用），请稍后重试`);
      }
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
          return validateShotDesign(parsed.design, sceneId);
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
 * Freeze the scene's current ShotDesign (or explicit `null` when unconfigured) into `targetDir`
 * so all audition contestants / replayed episodes see the exact same frozen design.
 */
export function freezeSceneShotDesign(sourceSceneDir: string, sceneId: string, targetDir: string): void {
  const design = resolveEffectiveShotDesign(sourceSceneDir, sceneId);
  const payload = { frozen: true, schema: 1, sceneId, design };
  const body = marshal(payload, { indent: '  ', escapeHTML: false }) + '\n';
  atomicWrite(path.join(targetDir, FrozenShotDesignFile), body, 0o644);
}

/** Deterministic SHA-256 digest of a scene's effective ShotDesign prompt contract (or '' when absent). */
export function shotDesignDigest(sceneDir: string, sceneId: string): string {
  const design = resolveEffectiveShotDesign(sceneDir, sceneId);
  if (!design) return '';
  return crypto.createHash('sha256').update(formatShotDesignForPrompt(design), 'utf8').digest('hex');
}
