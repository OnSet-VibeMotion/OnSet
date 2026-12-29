/**
 * Clean-room non-shell bridge for the optional `wrong-nebula/sculta` pure-Rust B-rep CAD engine.
 *
 * Design inspiration: `wrong-nebula/sculta` (MIT License as of v0.6.0, 2026-12-28).
 * Zero upstream code is copied. Subprocess calls use `execFile` without a shell, confine
 * all paths inside `workDir`, bound execution with SIGTERM/SIGKILL cleanup, and support
 * double-run byte-level SHA-256 determinism verification.
 */
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as envutil from '../envutil';
import type {
  ScultaBuildOptions,
  ScultaBuildResult,
  ScultaEnv,
  ScultaExecFn,
  ScultaExecOptions,
  ScultaExecResult,
  ScultaProbeOptions,
  ScultaProbeResult,
} from './types';

export const SCULTA_ENV_VAR = 'ONSET_SCULTA_BIN';
export const DEFAULT_PROBE_TIMEOUT_MS = 5_000;
export const DEFAULT_BUILD_TIMEOUT_MS = 60_000;
export const MIN_TIMEOUT_MS = 50;
export const MAX_BUILD_TIMEOUT_MS = 3_600_000;
const KILL_GRACE_MS = 250;
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;

export class ScultaPathError extends Error {
  override name = 'ScultaPathError';
}
export class ScultaBuildError extends Error {
  override name = 'ScultaBuildError';
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
  }
}
export class ScultaDeterminismError extends Error {
  override name = 'ScultaDeterminismError';
  constructor(
    readonly firstSha256: string,
    readonly secondSha256: string,
    readonly glbPath: string,
  ) {
    super(
      `sculta 确定性校验失败：两次构建的 GLB SHA-256 不一致（first=${firstSha256}, second=${secondSha256}, file=${glbPath}）`,
    );
  }
}

export function scultaInstallHint(platform: NodeJS.Platform = process.platform): string {
  const os = platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : 'Linux';
  return (
    `未检测到可选的 sculta B-rep CAD CLI（${os}）。` +
    `请从 https://github.com/wrong-nebula/sculta (MIT, v0.6.0+) 下载预编译二进制或运行 \`cargo install sculta\`，` +
    `也可将 ${SCULTA_ENV_VAR} 设为 sculta 可执行文件的绝对路径。未安装不影响其他 OnSet 工作流。`
  );
}

/** Default non-shell `execFile` runner with bounded timeout and SIGTERM -> SIGKILL cleanup. */
export const defaultScultaExecFile: ScultaExecFn = (exe, args, options: ScultaExecOptions) =>
  new Promise<ScultaExecResult>((resolve) => {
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
        timeout: options.timeoutMs,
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
        resolve({ stdout, stderr, code, timedOut, error: timedOut ? `sculta 命令超时或被终止：${exe}` : e.message });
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

export function parseScultaVersion(output: string): string | null {
  const labeled = /(?:^|\s)sculta\s+v?(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.]+)?)/im.exec(output);
  return labeled?.[1] ?? /^\s*v?(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.]+)?)\s*$/m.exec(output)?.[1] ?? null;
}

function insideRoot(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/** Validate and confine a script or output path inside `workDir`, rejecting traversal and symlink escapes. */
export function confineCadPath(rawPath: string, workDir: string, label: string, exts?: readonly string[]): string {
  if (rawPath.trim() === '') throw new ScultaPathError(`${label} 不能为空`);
  if (rawPath.includes('\0')) throw new ScultaPathError(`${label} 不能包含 NUL 字节`);
  if (rawPath.split(/[\\/]+/).includes('..')) throw new ScultaPathError(`${label} 不能包含目录遍历（..）：${rawPath}`);
  const absRoot = path.resolve(workDir);
  if (absRoot.includes('\0')) throw new ScultaPathError('工作目录不能包含 NUL 字节');
  let root = absRoot;
  try {
    root = fs.realpathSync(absRoot);
  } catch {
    // Non-existent workDir keeps resolved absolute path.
  }
  const resolved = path.resolve(root, rawPath);
  if (!insideRoot(root, resolved)) throw new ScultaPathError(`${label} 必须位于工作目录内：${root}`);
  let cursor = resolved;
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  if (fs.existsSync(cursor) && !insideRoot(root, fs.realpathSync(cursor))) {
    throw new ScultaPathError(`${label} 经符号链接越出工作目录：${resolved}`);
  }
  if (exts?.length) {
    const allowed = exts.map((e) => e.toLowerCase());
    if (!allowed.includes(path.extname(resolved).toLowerCase())) {
      throw new ScultaPathError(`${label} 必须是 ${allowed.join(' / ')} 文件：${rawPath}`);
    }
  }
  return resolved;
}

function resolveCandidates(env: ScultaEnv, platform: NodeJS.Platform, exists?: (file: string) => boolean) {
  const out: { path: string; source: 'env' | 'path' }[] = [];
  const seen = new Set<string>();
  const add = (value: string, source: 'env' | 'path') => {
    const trimmed = value.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push({ path: trimmed, source });
    }
  };
  if (env[SCULTA_ENV_VAR]?.trim()) add(env[SCULTA_ENV_VAR]!, 'env');
  const pathValue = env.PATH ?? '';
  try {
    add(envutil.lookPath('sculta', pathValue, platform, env.PATHEXT ?? ''), 'path');
  } catch {
    // Absent on PATH.
  }
  if (exists && pathValue) {
    const p = platform === 'win32' ? path.win32 : path.posix;
    const exts = platform === 'win32' ? (env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean) : [''];
    for (const dir of pathValue.split(platform === 'win32' ? ';' : ':')) {
      if (!dir) continue;
      for (const ext of exts) {
        const candidate = p.join(dir, `sculta${ext.toLowerCase()}`);
        if (exists(candidate)) add(candidate, 'path');
      }
    }
  }
  return out;
}

function clampTimeout(ms: number): number {
  if (!Number.isFinite(ms) || ms < MIN_TIMEOUT_MS || ms > MAX_BUILD_TIMEOUT_MS) {
    throw new ScultaBuildError(`超时时间必须在 ${MIN_TIMEOUT_MS}..${MAX_BUILD_TIMEOUT_MS} 毫秒之间`);
  }
  return Math.trunc(ms);
}

export function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function cliArgs(script: string, glb: string, step?: string, preview?: string, extra: readonly string[] = []) {
  const args = ['build', script, '--out', glb];
  if (step) args.push('--step', step);
  if (preview) args.push('--preview', preview);
  return extra.length > 0 ? [...args, ...extra] : args;
}

/** Probe optional local `sculta` CLI (`ONSET_SCULTA_BIN` + PATH + bounded `--version`). Never throws when absent. */
export async function probeSculta(opts: ScultaProbeOptions = {}): Promise<ScultaProbeResult> {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const execFn = opts.execFileFn ?? defaultScultaExecFile;
  const timeoutMs = clampTimeout(opts.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS);
  for (const c of resolveCandidates(env, platform, opts.existsSyncFn)) {
    if (opts.existsSyncFn && !opts.existsSyncFn(c.path)) continue;
    try {
      const res = await execFn(c.path, ['--version'], { env, timeoutMs, signal: opts.signal });
      if ((res.code ?? 0) !== 0 || res.timedOut) continue;
      const combined = `${res.stdout}\n${res.stderr}`;
      const version = parseScultaVersion(combined);
      if (!version && !/sculta/i.test(combined)) continue;
      return { ok: true, installed: true, version, binaryPath: c.path, installHint: '', source: c.source };
    } catch {
      // Try next candidate.
    }
  }
  return {
    ok: true,
    installed: false,
    version: null,
    binaryPath: null,
    installHint: scultaInstallHint(platform),
    source: null,
  };
}

/** Execute a non-shell `sculta` build with path confinement and optional double-run SHA-256 verification. */
export async function buildScultaAsset(opts: ScultaBuildOptions): Promise<ScultaBuildResult> {
  const startedAt = Date.now();
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const workDir = opts.workDir ?? process.cwd();
  const timeoutMs = clampTimeout(opts.timeoutMs ?? DEFAULT_BUILD_TIMEOUT_MS);
  const execFn = opts.execFileFn ?? defaultScultaExecFile;

  const scriptPath = confineCadPath(opts.scriptPath, workDir, '输入脚本');
  if (!fs.existsSync(scriptPath) || !fs.statSync(scriptPath).isFile()) {
    throw new ScultaPathError(`输入脚本不存在或不是文件：${scriptPath}`);
  }
  const glbPath = confineCadPath(opts.outGlbPath, workDir, '输出 GLB', ['.glb']);
  const stepPath = opts.outStepPath
    ? confineCadPath(opts.outStepPath, workDir, '输出 STEP', ['.step', '.stp'])
    : undefined;
  const previewPath = opts.previewPath ? confineCadPath(opts.previewPath, workDir, '预览图 PNG', ['.png']) : undefined;
  const extraArgs = opts.extraArgs ? [...opts.extraArgs] : [];
  if (extraArgs.some((arg) => arg.includes('\0'))) throw new ScultaPathError('extraArgs 不能包含 NUL 字节');

  let binaryPath = opts.binaryPath?.trim() || '';
  let version: string | null = null;
  if (!binaryPath) {
    const probe = await probeSculta({
      env,
      platform,
      signal: opts.signal,
      execFileFn: execFn,
      existsSyncFn: opts.existsSyncFn,
    });
    if (!probe.installed || !probe.binaryPath) throw new ScultaBuildError(probe.installHint, 127);
    binaryPath = probe.binaryPath;
    version = probe.version;
  }

  for (const outFile of [glbPath, stepPath, previewPath])
    if (outFile) fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const runBuild = async (args: string[], label: string) => {
    const res = await execFn(binaryPath, args, { env, cwd: workDir, timeoutMs, signal: opts.signal });
    if ((res.code ?? 0) !== 0 || res.timedOut) {
      throw new ScultaBuildError(
        `${label}：${res.error || res.stderr.trim() || res.stdout.trim() || `exit ${res.code}`}`,
        res.code ?? 1,
      );
    }
  };

  await runBuild(cliArgs(scriptPath, glbPath, stepPath, previewPath, extraArgs), 'sculta 构建失败');
  if (!fs.existsSync(glbPath)) throw new ScultaBuildError(`sculta 未生成目标 GLB 文件：${glbPath}`, 1);
  const stat = fs.statSync(glbPath);
  if (stat.size === 0) throw new ScultaBuildError(`sculta 生成的 GLB 文件为空：${glbPath}`, 1);

  const sha256 = sha256File(glbPath);
  const warnings: string[] = [];
  if (stepPath && !fs.existsSync(stepPath)) warnings.push(`未生成请求的可选 STEP 文件：${stepPath}`);
  if (previewPath && !fs.existsSync(previewPath)) warnings.push(`未生成请求的可选预览 PNG：${previewPath}`);

  let deterministicVerified = false;
  let secondRunSha256: string | undefined;
  if (opts.verifyDeterminism) {
    const verifyDir = fs.mkdtempSync(path.join(path.dirname(glbPath), '.sculta-verify-'));
    try {
      const verifyGlb = path.join(verifyDir, path.basename(glbPath));
      await runBuild(cliArgs(scriptPath, verifyGlb, undefined, undefined, extraArgs), 'sculta 确定性复验构建失败');
      if (!fs.existsSync(verifyGlb) || fs.statSync(verifyGlb).size === 0) {
        throw new ScultaBuildError('sculta 确定性复验未生成有效 GLB 文件', 1);
      }
      secondRunSha256 = sha256File(verifyGlb);
      if (secondRunSha256 !== sha256) throw new ScultaDeterminismError(sha256, secondRunSha256, glbPath);
      deterministicVerified = true;
    } finally {
      fs.rmSync(verifyDir, { recursive: true, force: true });
    }
  }

  return {
    ok: true,
    glbPath,
    ...(stepPath && fs.existsSync(stepPath) ? { stepPath } : {}),
    ...(previewPath && fs.existsSync(previewPath) ? { previewPath } : {}),
    byteSize: stat.size,
    sha256,
    deterministicVerified,
    ...(secondRunSha256 ? { secondRunSha256 } : {}),
    elapsedMs: Math.max(0, Date.now() - startedAt),
    binaryPath,
    version,
    warnings,
  };
}
