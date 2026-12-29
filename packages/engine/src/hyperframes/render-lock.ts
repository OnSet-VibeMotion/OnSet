// Global HyperFrames render queue lock with JSON metadata, contention heartbeats, and stale-PID recovery.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { marshal } from '../gojson';
import { abortReason } from '../procgroup';
import { defaultCacheDir } from './cache';
import { CLIDirEnv } from './cli-command';
import type { Writer } from './progress';
import { errorText } from './util';

export const RenderLockPathEnv = 'ONSET_HYPERFRAMES_RENDER_LOCK';
export const RenderLockDirEnv = 'ONSET_HYPERFRAMES_LOCK_DIR';
export const NoRenderLockEnv = 'ONSET_HYPERFRAMES_NO_RENDER_LOCK';

export const DefaultLockHeartbeatMs = 10_000;
export const DefaultLockPollMs = 250;
export const DefaultLockStaleMs = 2 * 60 * 60 * 1000;
const DEFAULT_CORRUPT_GRACE_MS = 5_000;
const RECLAIM_GUARD_STALE_MS = 10_000;

export interface RenderLockMeta {
  pid: number;
  shot: string;
  scene: string;
  startedAt: string;
  host: string;
  token: string;
}

export interface RenderLockOptions {
  lockPath?: string;
  env?: Record<string, string | undefined>;
  shot?: string;
  scene?: string;
  host?: string;
  signal?: AbortSignal;
  stderr?: Writer;
  heartbeatIntervalMs?: number;
  pollIntervalMs?: number;
  staleTimeoutMs?: number;
  corruptGraceMs?: number;
  isPidAlive?: (pid: number) => boolean;
  now?: () => number;
}

export interface RenderLockHandle {
  readonly lockPath: string;
  readonly meta: RenderLockMeta;
  readonly waitedMs: number;
  release(): void;
}

/** Check whether a local PID is still alive (`EPERM` counts as alive; `ESRCH` is dead). */
export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'EPERM';
  }
}

/** Resolve the global render lock file path from env overrides or cache directory. */
export function defaultRenderLockPath(env: Record<string, string | undefined>): string {
  const explicitFile = (env[RenderLockPathEnv] ?? '').trim();
  if (explicitFile !== '') return path.resolve(explicitFile);
  const explicitDir = (env[RenderLockDirEnv] ?? '').trim();
  if (explicitDir !== '') return path.join(path.resolve(explicitDir), 'render.lock');
  const cliDirOverride = (env[CLIDirEnv] ?? '').trim();
  if (cliDirOverride !== '') return path.join(path.dirname(path.resolve(cliDirOverride)), 'render.lock');
  const cacheDir = defaultCacheDir(env);
  if (cacheDir !== '') return path.join(cacheDir, 'render.lock');
  return path.join(os.tmpdir(), 'onset-hyperframes-render.lock');
}

/** Read and parse metadata from an existing render lock file; returns `null` if absent. */
export function readRenderLockMeta(
  lockPath: string,
): { meta: RenderLockMeta | null; mtimeMs: number; raw: string } | null {
  let raw: string;
  let stat: fs.Stats;
  try {
    stat = fs.statSync(lockPath);
    raw = fs.readFileSync(lockPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  const trimmed = raw.trim();
  if (trimmed === '') return { meta: null, mtimeMs: stat.mtimeMs, raw };
  try {
    const parsed = JSON.parse(trimmed) as Partial<RenderLockMeta>;
    if (parsed && typeof parsed === 'object' && typeof parsed.pid === 'number' && Number.isInteger(parsed.pid)) {
      return {
        meta: {
          pid: parsed.pid,
          shot: typeof parsed.shot === 'string' && parsed.shot !== '' ? parsed.shot : 'unknown',
          scene: typeof parsed.scene === 'string' ? parsed.scene : 'unknown',
          startedAt: typeof parsed.startedAt === 'string' ? parsed.startedAt : '',
          host: typeof parsed.host === 'string' ? parsed.host : '',
          token: typeof parsed.token === 'string' ? parsed.token : '',
        },
        mtimeMs: stat.mtimeMs,
        raw,
      };
    }
  } catch {
    // Legacy numeric PID lock fallback below.
  }
  if (/^\d+$/.test(trimmed)) {
    return {
      meta: { pid: Number(trimmed), shot: 'unknown', scene: 'unknown', startedAt: '', host: '', token: '' },
      mtimeMs: stat.mtimeMs,
      raw,
    };
  }
  return { meta: null, mtimeMs: stat.mtimeMs, raw };
}

/** Format a human/agent-readable lock contention heartbeat message. */
export function formatLockWaitMessage(meta: RenderLockMeta | null, elapsedSeconds: number): string {
  const pid = meta && meta.pid > 0 ? String(meta.pid) : 'unknown';
  const shot = meta?.shot || 'unknown';
  const parts = [`pid=${pid}`, `shot=${shot}`];
  if (meta?.host) parts.push(`host=${meta.host}`);
  if (meta?.startedAt) parts.push(`started=${meta.startedAt}`);
  parts.push(`waiting=${Math.max(0, Math.floor(elapsedSeconds))}s`);
  return `[hyperframes] waiting for render lock (${parts.join(', ')})`;
}

function tryCreateLock(lockPath: string, payload: string, token: string): boolean {
  if (process.platform !== 'win32') {
    const tmp = `${lockPath}.${process.pid}.${token}.tmp`;
    try {
      fs.writeFileSync(tmp, payload, { flag: 'wx', mode: 0o644 });
      fs.linkSync(tmp, lockPath);
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') return false;
      if (code !== 'EXDEV' && code !== 'EPERM' && code !== 'ENOSYS') {
        throw new Error(`Failed to create render lock ${lockPath}: ${errorText(err)}`, { cause: err });
      }
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
  try {
    const fd = fs.openSync(lockPath, 'wx', 0o644);
    try {
      fs.writeSync(fd, payload);
    } finally {
      fs.closeSync(fd);
    }
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw new Error(`Failed to create render lock ${lockPath}: ${errorText(err)}`, { cause: err });
  }
}

function tryReclaimStaleLock(
  lockPath: string,
  inspected: { meta: RenderLockMeta | null; mtimeMs: number; raw: string },
  reason: string,
  nowMs: number,
  stderr?: Writer,
): boolean {
  const reclaimPath = `${lockPath}.reclaim`;
  let fd: number;
  try {
    fd = fs.openSync(reclaimPath, 'wx', 0o644);
    fs.writeSync(fd, `${process.pid}\n`);
    fs.closeSync(fd);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      try {
        if (nowMs - fs.statSync(reclaimPath).mtimeMs > RECLAIM_GUARD_STALE_MS) {
          fs.rmSync(reclaimPath, { force: true });
        }
      } catch {
        // Another waiter already cleared it.
      }
    }
    return false;
  }
  try {
    const current = readRenderLockMeta(lockPath);
    if (!current) return true;
    if (current.raw !== inspected.raw || current.mtimeMs !== inspected.mtimeMs) return false;
    fs.rmSync(lockPath, { force: true });
    const pidText = inspected.meta?.pid ? String(inspected.meta.pid) : 'unknown';
    const shotText = inspected.meta?.shot || 'unknown';
    stderr?.write(`[hyperframes] reclaimed stale render lock (${reason}, pid=${pidText}, shot=${shotText})\n`);
    return true;
  } finally {
    fs.rmSync(reclaimPath, { force: true });
  }
}

function staleReason(
  inspected: { meta: RenderLockMeta | null; mtimeMs: number },
  host: string,
  nowMs: number,
  staleTimeoutMs: number,
  corruptGraceMs: number,
  checkAlive: (pid: number) => boolean,
): string | null {
  const { meta, mtimeMs } = inspected;
  if (meta && (!meta.host || meta.host === host) && meta.pid > 0 && !checkAlive(meta.pid)) {
    return 'dead pid';
  }
  if (!meta && nowMs - mtimeMs > corruptGraceMs) return 'corrupt lock';
  if (nowMs - mtimeMs > staleTimeoutMs) return 'expired lock';
  return null;
}

/** Acquire the global HyperFrames render lock with periodic stderr queue logs and stale-PID takeover. */
export async function acquireRenderLock(opts: RenderLockOptions = {}): Promise<RenderLockHandle> {
  const env = opts.env ?? process.env;
  const lockPath = opts.lockPath ? path.resolve(opts.lockPath) : defaultRenderLockPath(env);
  const scene = opts.scene ? path.resolve(opts.scene) : process.cwd();
  const shot = opts.shot || path.basename(scene) || 'unknown';
  const host = opts.host || os.hostname();
  const heartbeatIntervalMs = opts.heartbeatIntervalMs ?? DefaultLockHeartbeatMs;
  const pollIntervalMs = opts.pollIntervalMs ?? DefaultLockPollMs;
  const staleTimeoutMs = opts.staleTimeoutMs ?? DefaultLockStaleMs;
  const corruptGraceMs = opts.corruptGraceMs ?? DEFAULT_CORRUPT_GRACE_MS;
  const checkAlive = opts.isPidAlive ?? isPidAlive;
  const now = opts.now ?? Date.now;
  const { signal, stderr } = opts;

  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const token = crypto.randomBytes(12).toString('hex');
  const startedMs = now();
  const meta: RenderLockMeta = {
    pid: process.pid,
    shot,
    scene,
    startedAt: new Date(startedMs).toISOString(),
    host,
    token,
  };
  const payload = marshal(meta, { escapeHTML: false }) + '\n';
  let contended = false;
  let lastLogAt = -Infinity;

  for (;;) {
    if (signal?.aborted) throw abortReason(signal);
    if (tryCreateLock(lockPath, payload, token)) {
      const waitedMs = Math.max(0, now() - startedMs);
      if (contended) {
        stderr?.write(`[hyperframes] acquired render lock after ${Math.floor(waitedMs / 1000)}s (shot=${meta.shot})\n`);
      }
      let released = false;
      return {
        lockPath,
        meta,
        waitedMs,
        release: () => {
          if (released) return;
          released = true;
          try {
            const current = readRenderLockMeta(lockPath);
            if (current?.meta?.token === token) fs.rmSync(lockPath, { force: true });
          } catch {
            // Lock already removed or unreadable on teardown.
          }
        },
      };
    }

    const nowMs = now();
    const inspected = readRenderLockMeta(lockPath);
    if (!inspected) continue;

    const reason = staleReason(inspected, host, nowMs, staleTimeoutMs, corruptGraceMs, checkAlive);
    if (reason !== null) {
      if (tryReclaimStaleLock(lockPath, inspected, reason, nowMs, stderr)) continue;
    }

    contended = true;
    if (nowMs - lastLogAt >= heartbeatIntervalMs) {
      lastLogAt = nowMs;
      stderr?.write(formatLockWaitMessage(inspected.meta, (nowMs - startedMs) / 1000) + '\n');
    }

    if (signal?.aborted) throw abortReason(signal);
    try {
      await sleep(pollIntervalMs, undefined, { signal });
    } catch {
      throw abortReason(signal!);
    }
  }
}
