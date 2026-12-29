/**
 * Bounded cross-platform process-group execution for optional Blender status & extension probes.
 * Reuses `procgroup` so timeouts/aborts terminate the whole process tree (SIGTERM -> grace -> SIGKILL)
 * and never leave background probes hanging indefinitely.
 */
import type { ExecFileOptions, ExecFileResult } from '../blender';
import { abortReason, ExitError, start as startGroup } from '../procgroup';

export interface BoundedExecOptions extends ExecFileOptions {
  killGraceMs?: number;
}

/**
 * Execute an executable without a shell, collecting bounded stdout/stderr.
 * On timeout, kills the full process group/tree, escalates to SIGKILL after `killGraceMs`,
 * and resolves with `{ code: 1, error: 'ETIMEDOUT' }`.
 * On caller `signal` abort, kills the tree and rejects with an AbortError.
 */
export async function runBoundedExecFile(
  executable: string,
  args: readonly string[],
  options: BoundedExecOptions = {},
): Promise<ExecFileResult> {
  const timeoutMs = options.timeoutMs ?? 8_000;
  const killGraceMs = options.killGraceMs ?? 1_000;
  const maxBuffer = options.maxBuffer ?? 16 * 1024 * 1024;
  const ctrl = new AbortController();
  let timedOut = false;
  let overflowed = false;

  const onCallerAbort = () => ctrl.abort(options.signal?.reason);
  if (options.signal?.aborted) throw abortReason(options.signal);
  options.signal?.addEventListener('abort', onCallerAbort, { once: true });

  const timeoutTimer = setTimeout(() => {
    timedOut = true;
    ctrl.abort(Object.assign(new Error(`${executable} exceeded ${timeoutMs}ms`), { code: 'ETIMEDOUT' }));
  }, timeoutMs);

  let started: Awaited<ReturnType<typeof startGroup>> | undefined;
  try {
    started = await startGroup(
      executable,
      [...args],
      {
        env: options.env as NodeJS.ProcessEnv | undefined,
        cwd: options.cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        signal: ctrl.signal,
      },
      killGraceMs,
    );
  } catch (err) {
    clearTimeout(timeoutTimer);
    options.signal?.removeEventListener('abort', onCallerAbort);
    if (options.signal?.aborted) throw abortReason(options.signal);
    const errno = err as NodeJS.ErrnoException;
    const code = errno?.code === 'ENOENT' ? 2 : 1;
    return { stdout: '', stderr: '', code, error: errno?.code || errno?.message || 'UNKNOWN' };
  }

  const outChunks: Buffer[] = [];
  const errChunks: Buffer[] = [];
  let totalBytes = 0;
  const onChunk = (target: Buffer[]) => (chunk: Buffer | string) => {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    totalBytes += buf.byteLength;
    if (totalBytes > maxBuffer) {
      if (!overflowed) {
        overflowed = true;
        ctrl.abort(new Error(`${executable} output exceeded maxBuffer (${maxBuffer})`));
      }
      return;
    }
    target.push(buf);
  };
  started.child.stdout?.on('data', onChunk(outChunks));
  started.child.stderr?.on('data', onChunk(errChunks));

  let waitErr: unknown;
  try {
    await started.wait();
  } catch (err) {
    waitErr = err;
  } finally {
    clearTimeout(timeoutTimer);
    options.signal?.removeEventListener('abort', onCallerAbort);
  }

  const stdout = Buffer.concat(outChunks).toString('utf8');
  const stderr = Buffer.concat(errChunks).toString('utf8');
  if (options.signal?.aborted) throw abortReason(options.signal);
  if (timedOut) {
    return { stdout, stderr, code: 1, error: 'ETIMEDOUT' };
  }
  if (overflowed) {
    return { stdout, stderr, code: 1, error: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' };
  }
  if (waitErr) {
    const code = waitErr instanceof ExitError && waitErr.code > 0 ? waitErr.code : 1;
    const message = waitErr instanceof Error ? waitErr.message : String(waitErr);
    return { stdout, stderr, code, error: message };
  }
  return { stdout, stderr, code: 0 };
}
