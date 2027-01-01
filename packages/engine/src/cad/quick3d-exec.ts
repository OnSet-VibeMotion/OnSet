/**
 * Non-shell `execFile` runner for the optional quick3d CLI.
 * Timeouts send SIGTERM, then SIGKILL after a short grace period.
 */
import { execFile } from 'node:child_process';
import type { Quick3dExecFn, Quick3dExecOptions, Quick3dExecResult } from './quick3d-types';

const KILL_GRACE_MS = 250;
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;

export const defaultQuick3dExecFile: Quick3dExecFn = (exe, args, options: Quick3dExecOptions) =>
  new Promise<Quick3dExecResult>((resolve) => {
    let settled = false;
    let aborted = false;
    let killTimer: NodeJS.Timeout | undefined;
    let hardTimer: NodeJS.Timeout | undefined;
    const safeKill = (sig: NodeJS.Signals) => {
      try {
        child.kill(sig);
      } catch {
        // Already exited.
      }
    };
    const terminate = () => {
      aborted = true;
      safeKill('SIGTERM');
      if (!killTimer) {
        killTimer = setTimeout(() => !settled && safeKill('SIGKILL'), KILL_GRACE_MS);
        killTimer.unref?.();
      }
    };
    const onAbort = () => terminate();
    const child = execFile(
      exe,
      [...args],
      {
        shell: false,
        env: options.env as NodeJS.ProcessEnv | undefined,
        cwd: options.cwd,
        maxBuffer: options.maxBuffer ?? MAX_BUFFER_BYTES,
        encoding: 'utf8',
        windowsHide: true,
        killSignal: 'SIGTERM',
      },
      (error, stdout, stderr) => {
        if (settled) return;
        settled = true;
        if (killTimer) clearTimeout(killTimer);
        if (hardTimer) clearTimeout(hardTimer);
        options.signal?.removeEventListener('abort', onAbort);
        if (!error) return resolve({ stdout, stderr, code: 0 });
        const e = error as NodeJS.ErrnoException & { code?: string | number; killed?: boolean };
        const timedOut = Boolean(e.killed) || aborted;
        const code = typeof e.code === 'number' ? e.code : e.code === 'ENOENT' ? 127 : 1;
        resolve({
          stdout,
          stderr,
          code,
          timedOut,
          error: timedOut ? `quick3d 命令超时或被终止：${exe}` : e.message,
        });
      },
    );
    if (options.signal) {
      if (options.signal.aborted) terminate();
      else options.signal.addEventListener('abort', onAbort, { once: true });
    }
    if (options.timeoutMs && options.timeoutMs > 0) {
      hardTimer = setTimeout(terminate, options.timeoutMs);
      hardTimer.unref?.();
    }
  });

export function parseQuick3dVersion(output: string): string | null {
  const labeled = /(?:^|\s)quick3d\s+v?(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.]+)?)/im.exec(output);
  return labeled?.[1] ?? /^\s*v?(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.]+)?)\s*$/m.exec(output)?.[1] ?? null;
}
