import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  acquireRenderLock,
  defaultRenderLockPath,
  formatLockWaitMessage,
  isPidAlive,
  RenderLockDirEnv,
  RenderLockPathEnv,
  readRenderLockMeta,
} from './index';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-hf-lock-'));
  dirs.push(dir);
  return dir;
}

describe('hyperframes render-lock', () => {
  it('resolves lock path from env overrides and writes structured JSON metadata', async () => {
    expect(defaultRenderLockPath({ [RenderLockPathEnv]: '/tmp/custom.lock' })).toBe(path.resolve('/tmp/custom.lock'));
    expect(defaultRenderLockPath({ [RenderLockDirEnv]: '/tmp/locks' })).toBe(
      path.join(path.resolve('/tmp/locks'), 'render.lock'),
    );

    const lockPath = path.join(tempDir(), 'render.lock');
    const handle = await acquireRenderLock({ lockPath, shot: 'scene-001', scene: '/proj/scenes/scene-001' });
    const parsed = readRenderLockMeta(lockPath);
    expect(parsed?.meta).toMatchObject({
      pid: process.pid,
      shot: 'scene-001',
      scene: path.resolve('/proj/scenes/scene-001'),
      token: handle.meta.token,
    });
    expect(parsed?.meta?.startedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(parsed?.meta?.host).not.toBe('');

    handle.release();
    handle.release(); // idempotent
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it('emits contention logs immediately and periodically until the holder releases', async () => {
    const lockPath = path.join(tempDir(), 'render.lock');
    const holder = await acquireRenderLock({ lockPath, shot: 'scene-alpha', host: 'node-a' });
    const logs: string[] = [];
    const waiter = acquireRenderLock({
      lockPath,
      shot: 'scene-beta',
      host: 'node-a',
      heartbeatIntervalMs: 40,
      pollIntervalMs: 15,
      stderr: { write: (chunk) => logs.push(chunk) },
    });

    await new Promise((r) => setTimeout(r, 110));
    holder.release();
    const acquired = await waiter;
    try {
      const waitLines = logs.filter((line) => line.includes('waiting for render lock'));
      expect(waitLines.length).toBeGreaterThanOrEqual(2);
      expect(waitLines[0]).toContain(`pid=${process.pid}`);
      expect(waitLines[0]).toContain('shot=scene-alpha');
      expect(logs.some((line) => line.includes('acquired render lock'))).toBe(true);
    } finally {
      acquired.release();
    }
    expect(formatLockWaitMessage(null, 12.9)).toBe(
      '[hyperframes] waiting for render lock (pid=unknown, shot=unknown, waiting=12s)',
    );
  });

  it('detects dead local PID locks and reclaims them atomically under concurrency', async () => {
    const lockPath = path.join(tempDir(), 'render.lock');
    const deadPid = 999999;
    expect(isPidAlive(deadPid)).toBe(false);
    expect(isPidAlive(process.pid)).toBe(true);

    fs.writeFileSync(
      lockPath,
      JSON.stringify({
        pid: deadPid,
        shot: 'crashed-shot',
        scene: '/proj/crashed',
        startedAt: '2026-01-01T00:00:00.000Z',
        host: os.hostname(),
        token: 'dead-token',
      }) + '\n',
    );

    const logsA: string[] = [];
    const logsB: string[] = [];
    const pA = acquireRenderLock({
      lockPath,
      shot: 'shot-a',
      pollIntervalMs: 15,
      heartbeatIntervalMs: 500,
      stderr: { write: (c) => logsA.push(c) },
    });
    const pB = acquireRenderLock({
      lockPath,
      shot: 'shot-b',
      pollIntervalMs: 15,
      heartbeatIntervalMs: 500,
      stderr: { write: (c) => logsB.push(c) },
    });

    const winner = await Promise.race([pA.then((h) => ({ who: 'a', h })), pB.then((h) => ({ who: 'b', h }))]);
    await new Promise((r) => setTimeout(r, 40));
    const current = readRenderLockMeta(lockPath);
    expect(current?.meta?.token).toBe(winner.h.meta.token);
    expect(
      [...logsA, ...logsB].some((l) => l.includes('reclaimed stale render lock') && l.includes('crashed-shot')),
    ).toBe(true);

    winner.h.release();
    const second = winner.who === 'a' ? await pB : await pA;
    second.release();
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it('aborts cleanly while waiting and never deletes another owner lock on release', async () => {
    const lockPath = path.join(tempDir(), 'render.lock');
    const holder = await acquireRenderLock({ lockPath, shot: 'holder' });
    const ac = new AbortController();
    const logs: string[] = [];
    const waiter = acquireRenderLock({
      lockPath,
      shot: 'waiter',
      pollIntervalMs: 20,
      heartbeatIntervalMs: 500,
      signal: ac.signal,
      stderr: { write: (c) => logs.push(c) },
    });
    setTimeout(() => ac.abort(new Error('cancelled')), 50);
    await expect(waiter).rejects.toThrow(/cancelled/);
    expect(fs.existsSync(lockPath)).toBe(true);

    // Replace lock file externally; original handle must not remove the new owner's lock.
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: process.pid, shot: 'other', scene: '/other', startedAt: '', host: '', token: 'other-tok' }),
    );
    holder.release();
    expect(readRenderLockMeta(lockPath)?.meta?.token).toBe('other-tok');
  });
});
