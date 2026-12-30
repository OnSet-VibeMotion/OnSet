/**
 * Wave 22A wrapper for `onset hyperframes render`:
 * - `--gpu auto|off|vulkan|egl|metal` / `ONSET_RENDER_GPU` with automatic one-time SwiftShader fallback
 * - `--shared-dir <path>` (repeatable) + project-root read-only `shared/` & `vendor/` auto-mount
 * - Global render lock queue visibility & stale-PID recovery (`--no-render-lock` opt-out)
 * - Millisecond static HyperFrames contract preflight (`--skip-preflight` opt-out)
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { marshal } from '@onset/engine/gojson';
import * as hyperframes from '@onset/engine/hyperframes';
import { renderBudgetArgs } from '@onset/engine/schedule';
import { windowsRenderMetrics } from '@onset/engine/windowsruntime';
import { ExitError, type Out } from './cobra';
import { RenderAdvice } from './hfsnapshot';
import { ParamError } from './ops/op';

const VALUE_TAKING_UPSTREAM_FLAGS = new Set([
  '-o',
  '--output',
  '--quality',
  '--workers',
  '--fps',
  '--format',
  '--crf',
  '--start',
  '--end',
  '--video-bitrate',
  '--audio-bitrate',
  '--browser-path',
  '--protocol-timeout',
  '--preset',
  '--resolution',
  '--output-resolution',
  '--concurrency',
  '--composition',
  '--compositions',
  '--ffmpeg-path',
  '--ffprobe-path',
]);

export interface ParsedRenderArgs {
  forwardedArgs: string[];
  gpuMode: hyperframes.GpuMode;
  sharedDirs: string[];
  skipPreflight: boolean;
  noRenderLock: boolean;
  targetPath: string;
  helpRequested: boolean;
}

/** Parse and strip OnSet wrapper flags before forwarding the rest to upstream `hyperframes render`. */
export function parseRenderWrapperArgs(
  argv: readonly string[],
  env: Record<string, string | undefined>,
  cwd = process.cwd(),
): ParsedRenderArgs {
  let gpuFlag: string | undefined;
  const sharedDirs: string[] = [];
  let skipPreflight = (env.ONSET_HYPERFRAMES_SKIP_PREFLIGHT ?? '').trim() === '1';
  let noRenderLock = (env[hyperframes.NoRenderLockEnv] ?? '').trim() === '1';
  const forwardedArgs: string[] = [argv[0] ?? 'render'];
  let afterDoubleDash = false;
  let positionalTarget = '';

  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!;
    if (afterDoubleDash) {
      forwardedArgs.push(arg);
      if (positionalTarget === '') positionalTarget = arg;
      continue;
    }
    if (arg === '--') {
      afterDoubleDash = true;
      forwardedArgs.push(arg);
      continue;
    }
    if (arg === '--gpu' || arg.startsWith('--gpu=')) {
      const value = arg === '--gpu' ? argv[++i] : arg.slice('--gpu='.length);
      if (value === undefined || value.trim() === '') {
        throw new ParamError(`--gpu requires a mode (${hyperframes.GpuModes.join(' | ')})`);
      }
      gpuFlag = value;
      continue;
    }
    if (arg === '--shared-dir' || arg.startsWith('--shared-dir=')) {
      const value = arg === '--shared-dir' ? argv[++i] : arg.slice('--shared-dir='.length);
      if (value === undefined || value.trim() === '') {
        throw new ParamError('--shared-dir requires a directory path (or alias=path)');
      }
      sharedDirs.push(value);
      continue;
    }
    if (arg === '--skip-preflight') {
      skipPreflight = true;
      continue;
    }
    if (arg === '--no-render-lock') {
      noRenderLock = true;
      continue;
    }
    forwardedArgs.push(arg);
    if (VALUE_TAKING_UPSTREAM_FLAGS.has(arg)) {
      if (i + 1 < argv.length) forwardedArgs.push(argv[++i]!);
      continue;
    }
    if (!arg.startsWith('-') && positionalTarget === '') {
      positionalTarget = arg;
    }
  }

  let gpuMode: hyperframes.GpuMode;
  try {
    gpuMode = hyperframes.resolveGpuModeFromEnv(gpuFlag, env);
  } catch (err) {
    throw new ParamError((err as Error).message);
  }

  return {
    forwardedArgs,
    gpuMode,
    sharedDirs,
    skipPreflight,
    noRenderLock,
    targetPath: positionalTarget === '' ? cwd : path.resolve(cwd, positionalTarget),
    helpRequested: forwardedArgs.includes('--help') || forwardedArgs.includes('-h'),
  };
}

/** Agent-readable help appendix for Wave 22A flags on `onset hyperframes render --help`. */
export function renderHelpSection(): string {
  return `
OnSet HyperFrames Render Extensions:
  --gpu <mode>            WebGL GPU backend: auto | off | vulkan | egl | metal
                          (default: $ONSET_RENDER_GPU or auto).
                          "off" preserves legacy SwiftShader software rendering.
                          On GPU startup failure, OnSet logs a warning and retries once with --gpu off.
  --shared-dir <path>     Mount an extra read-only shared directory (repeatable; supports alias=path).
                          Project-root shared/ and vendor/ directories are auto-mounted read-only
                          when rendering a shot inside an OnSet project.
                          Paths escaping scene/shared roots (traversal or symlinks) are rejected.
  --skip-preflight        Bypass millisecond static HTML contract preflight checks
                          (data-duration, timeline/seek hooks, stage positioning).
  --no-render-lock        Skip acquiring the global HyperFrames render queue lock.

Environment Variables:
  ONSET_RENDER_GPU                Default GPU mode (auto | off | vulkan | egl | metal)
  ONSET_HYPERFRAMES_LOCK_DIR      Override directory holding global render.lock
  ONSET_HYPERFRAMES_RENDER_LOCK   Override exact path to global render.lock
  ONSET_HYPERFRAMES_NO_RENDER_LOCK=1  Disable global render lock queueing
  ONSET_HYPERFRAMES_SKIP_PREFLIGHT=1  Skip static contract preflight

Examples:
  onset hyperframes render scenes/scene-001 --gpu auto --output scenes/scene-001/out.mp4
  onset hyperframes render scenes/scene-001 --gpu vulkan --shared-dir ./vendor --skip-preflight
  onset hyperframes render scenes/scene-001 --gpu off
`;
}

export function renderStandaloneHelp(): string {
  return (
    'Usage: onset hyperframes render [sceneDir] [options]\n\n' +
    'Render a HyperFrames composition using the pinned HyperFrames CLI (' +
    hyperframes.PinnedVersion +
    ').\n' +
    'Install the upstream CLI via `onset setup` to view upstream flags as well.\n' +
    renderHelpSection()
  );
}

interface ExecAttemptResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdoutTail: string;
  stderrTail: string;
}

function hasBackgroundFlag(forwardedArgs: readonly string[]): boolean {
  for (let i = 1; i < forwardedArgs.length; i++) {
    const arg = forwardedArgs[i]!;
    if (arg === '--') return false;
    if (arg === '--background') return true;
    if (arg.startsWith('--background=')) {
      const val = arg.slice('--background='.length).trim().toLowerCase();
      if (val !== 'false' && val !== '0' && val !== 'no') return true;
    }
    if (VALUE_TAKING_UPSTREAM_FLAGS.has(arg)) i++;
  }
  return false;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AbortError' || (err as NodeJS.ErrnoException).code === 'ABORT_ERR');
}

function throwForFailedResult(result: ExecAttemptResult): never {
  if (result.code !== null) throw new ExitError(result.code, `hyperframes 退出码 ${result.code}`);
  throw new Error(result.signal ? `signal: ${result.signal}` : 'signal: killed');
}

function runRenderSpec(
  spec: hyperframes.CLICommandSpec,
  out: Out,
  err: Out,
  signal: AbortSignal,
): Promise<ExecAttemptResult> {
  return new Promise<ExecAttemptResult>((resolve, reject) => {
    const child = spawn(spec.file, spec.args, { env: spec.env, stdio: ['inherit', 'pipe', 'pipe'], signal });
    let stdoutTail = '';
    let stderrTail = '';
    let settled = false;
    let deferredAbortErr: Error | null = null;
    if (process.platform === 'win32') {
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
    }
    child.stdout.on('data', (chunk) => {
      const text = String(chunk);
      stdoutTail = (stdoutTail + text).slice(-24_000);
      out.write(text);
    });
    child.stderr.on('data', (chunk) => {
      const text = String(chunk);
      stderrTail = (stderrTail + text).slice(-12_000);
      err.write(text);
    });
    child.on('error', (error) => {
      if (settled) return;
      // On abort after spawn, Node emits AbortError before the child terminates; wait for `close`
      // so the caller's render lock covers the full child shutdown window.
      if (isAbortError(error) && child.pid !== undefined) {
        deferredAbortErr = error;
        return;
      }
      settled = true;
      reject(error);
    });
    child.on('close', (code, exitSignal) => {
      if (settled) return;
      settled = true;
      if (deferredAbortErr) {
        reject(deferredAbortErr);
        return;
      }
      resolve({ code, signal: exitSignal, stdoutTail, stderrTail });
    });
  });
}

function writeWindowsMetrics(tail: string, env: Record<string, string>, out: Out): void {
  if (process.platform !== 'win32') return;
  const metrics = windowsRenderMetrics(tail);
  if (!metrics) return;
  out.write(
    `Windows 渲染：浏览器画面路径 ${metrics.browser_hardware.toUpperCase()}；取帧 ${metrics.seconds.capture ?? 0}s；编码 ${metrics.seconds.encode ?? 0}s\n`,
  );
  if (!env.ONSET_WINDOWS_RESOURCES_DIR) return;
  try {
    const log = path.join(env.ONSET_WINDOWS_RESOURCES_DIR, 'logs', 'hyperframes-performance.jsonl');
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.appendFileSync(
      log,
      marshal({ at: new Date().toISOString(), scene: path.basename(process.cwd()), ...metrics }) + '\n',
    );
  } catch {
    // Non-fatal auxiliary metrics write failure.
  }
}

export async function runHyperFramesRender(
  argv: readonly string[],
  env: Record<string, string>,
  ctx: { out: Out; err: Out; signal: AbortSignal },
): Promise<void> {
  const parsed = parseRenderWrapperArgs(argv, env);
  if (parsed.helpRequested) {
    const dir = hyperframes.cliDir(env, hyperframes.PinnedVersion);
    if (hyperframes.cliReady(dir, hyperframes.PinnedVersion)) {
      const spec = hyperframes.cliCommandFor(dir, env, parsed.forwardedArgs);
      const result = await runRenderSpec(spec, ctx.out, ctx.err, ctx.signal);
      if (result.code !== 0) throwForFailedResult(result);
      ctx.out.write(renderHelpSection());
    } else {
      ctx.out.write(renderStandaloneHelp());
    }
    return;
  }

  const background = hasBackgroundFlag(parsed.forwardedArgs);
  if (background && !parsed.noRenderLock) {
    throw new ParamError(
      '--background spawns a detached HyperFrames worker whose lifetime cannot be covered by the global render lock; omit --background to render under the lock, or pass --no-render-lock explicitly.',
    );
  }

  const budgetedArgs = renderBudgetArgs(parsed.forwardedArgs, env);
  const { sceneDir } = hyperframes.resolvePreflightEntry(parsed.targetPath);

  if (parsed.sharedDirs.length > 0 && fs.existsSync(sceneDir) && fs.statSync(sceneDir).isDirectory()) {
    try {
      hyperframes.resolveSharedMounts(sceneDir, { sharedDirs: parsed.sharedDirs, autoDetect: true });
    } catch (e) {
      throw new ParamError((e as Error).message);
    }
  } else if (parsed.sharedDirs.length > 0) {
    for (const rawSpec of parsed.sharedDirs) {
      const { dirPath } = hyperframes.parseSharedDirSpec(rawSpec);
      const abs = path.resolve(process.cwd(), dirPath);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
        throw new ParamError(`--shared-dir does not exist or is not a directory: ${rawSpec}`);
      }
    }
  }

  if (!parsed.skipPreflight) {
    const report = hyperframes.preflightHyperFramesScene(parsed.targetPath, { sharedDirs: parsed.sharedDirs });
    for (const warn of report.warnings) {
      ctx.err.write(`[hyperframes] preflight warning [${warn.code}]: ${warn.message}\n`);
    }
    if (!report.ok) {
      throw new ExitError(1, hyperframes.formatPreflightReport(report));
    }
  }

  let sharedMount: hyperframes.SharedMountConfig | undefined;
  if (fs.existsSync(sceneDir) && fs.statSync(sceneDir).isDirectory()) {
    sharedMount = hyperframes.resolveSharedMounts(sceneDir, { sharedDirs: parsed.sharedDirs, autoDetect: true });
  }

  const gpuPlan = hyperframes.resolveGpuPlan(parsed.gpuMode, { env });
  const dir = hyperframes.requireCLI(env);
  const lock = parsed.noRenderLock
    ? null
    : await hyperframes.acquireRenderLock({
        lockPath: hyperframes.defaultRenderLockPath(env),
        shot: path.basename(sceneDir),
        scene: sceneDir,
        env,
        signal: ctx.signal,
        stderr: ctx.err,
      });

  try {
    let spec = hyperframes.cliCommandFor(dir, env, budgetedArgs, { gpuPlan, sharedMount });
    let result = await runRenderSpec(spec, ctx.out, ctx.err, ctx.signal);

    if (
      (result.code !== 0 || result.signal !== null) &&
      !ctx.signal.aborted &&
      gpuPlan.hardware &&
      hyperframes.isGpuStartupFailure(result.stderrTail, result.stdoutTail, result.code, result.signal)
    ) {
      ctx.err.write(
        `[hyperframes] GPU backend "${gpuPlan.backend}" failed during browser/WebGL startup; retrying once with SwiftShader (--gpu off)\n`,
      );
      const fallbackPlan = hyperframes.resolveGpuPlan('off', { env });
      spec = hyperframes.cliCommandFor(dir, env, budgetedArgs, { gpuPlan: fallbackPlan, sharedMount });
      result = await runRenderSpec(spec, ctx.out, ctx.err, ctx.signal);
    }

    if (result.code === 0) {
      if (!background) {
        ctx.out.write(RenderAdvice + '\n');
        writeWindowsMetrics(result.stdoutTail, env, ctx.out);
      }
      return;
    }
    throwForFailedResult(result);
  } finally {
    lock?.release();
  }
}
