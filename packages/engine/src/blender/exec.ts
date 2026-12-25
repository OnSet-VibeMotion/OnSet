import { execFile } from 'node:child_process';

export type BlenderEnv = Record<string, string | undefined>;

export interface ExecFileOptions {
  env?: BlenderEnv;
  cwd?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxBuffer?: number;
}

export interface ExecFileResult {
  stdout: string;
  stderr: string;
  /** Undefined means success for lightweight injected mocks. */
  code?: number;
  error?: string;
}

export type ExecFileFn = (
  executable: string,
  args: readonly string[],
  options: ExecFileOptions,
) => Promise<ExecFileResult>;

/** The only child-process primitive used by this package. No shell is ever involved. */
export const defaultExecFile: ExecFileFn = (executable, args, options) =>
  new Promise<ExecFileResult>((resolve, reject) => {
    execFile(
      executable,
      [...args],
      {
        env: options.env as NodeJS.ProcessEnv | undefined,
        cwd: options.cwd,
        timeout: options.timeoutMs,
        signal: options.signal,
        maxBuffer: options.maxBuffer ?? 16 * 1024 * 1024,
        encoding: 'utf8',
        windowsHide: true,
        killSignal: 'SIGTERM',
      },
      (error, stdout, stderr) => {
        if (!error) return resolve({ stdout, stderr, code: 0 });
        if (options.signal?.aborted || (error as Error).name === 'AbortError') return reject(error);
        const errno = error as NodeJS.ErrnoException & { code?: string | number; killed?: boolean };
        const code = typeof errno.code === 'number' ? errno.code : errno.code === 'ENOENT' ? 2 : 1;
        resolve({
          stdout,
          stderr,
          code,
          error: errno.killed ? `命令超时或被终止：${executable}` : error.message,
        });
      },
    );
  });

export function resultCode(result: ExecFileResult): number {
  return result.code ?? 0;
}

export function resultError(result: ExecFileResult, fallback: string): string {
  const detail = result.error || result.stderr.trim() || result.stdout.trim();
  return detail ? `${fallback}：${detail}` : fallback;
}
