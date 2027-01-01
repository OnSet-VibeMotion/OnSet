import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type BlenderDetection, blenderChildEnv, type DetectBlenderOptions, detectBlender } from './detect';
import {
  type BlenderDenoisePreset,
  type BlenderDevicePreset,
  parseDenoisePreset,
  parseDevicePreset,
} from './device-presets';
import { defaultExecFile, type ExecFileFn, resultCode, resultError } from './exec';
import { existingFile, outputPath, safePath } from './paths';
import { builtinPythonSource, isBuiltinBlenderTool, userPythonSource } from './py_tools';

export const BlenderJsonSentinel = 'ONSET_BLENDER_JSON:';
export const DefaultBlenderTimeoutMs = 120_000;

export interface RunBlenderOptions extends Omit<DetectBlenderOptions, 'execFileFn'> {
  /** Exactly one of script or tool is required. Built-in tool names take precedence. */
  script?: string;
  tool?: string;
  blend?: string;
  /** Default true when opening a .blend file; set false only to explicitly opt out of --disable-autoexec. */
  disableAutoexec?: boolean;
  empty?: boolean;
  save?: string;
  device?: BlenderDevicePreset;
  denoise?: BlenderDenoisePreset;
  requirePass?: boolean;
  args?: readonly string[];
  timeoutMs?: number;
  signal?: AbortSignal;
  executable?: string;
  detection?: BlenderDetection;
  externalSkillsPath?: string;
  pythonExecutable?: string;
  execFileFn?: ExecFileFn;
  tempRoot?: string;
}

export interface BlenderRunResult {
  ok: boolean;
  /** Normalized protocol status: 0 success, 1 execution error, 2 unavailable, 3 QA rejected. */
  code: 0 | 1 | 2 | 3;
  data: Record<string, unknown> | null;
  stdout: string;
  stderr: string;
  error?: string;
  executable: string | null;
  installHint?: string;
}

export class BlenderProcessError extends Error {
  constructor(
    readonly code: 1 | 2 | 3,
    message: string,
    readonly result?: BlenderRunResult,
  ) {
    super(message);
  }
}

export function parseBlenderJson(stdout: string): Record<string, unknown> | null {
  const lines = stdout.split(/\r?\n/);
  let fallback: Record<string, unknown> | null = null;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim();
    if (!line) continue;
    const sentinel = line.indexOf(BlenderJsonSentinel);
    const candidate = sentinel >= 0 ? line.slice(sentinel + BlenderJsonSentinel.length) : line;
    if (!candidate.startsWith('{')) continue;
    try {
      const value = JSON.parse(candidate) as unknown;
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        if (sentinel >= 0) return value as Record<string, unknown>;
        fallback ??= value as Record<string, unknown>;
      }
    } catch {
      // Blender and user scripts may print arbitrary logs; only complete JSON objects count.
    }
  }
  return fallback;
}

function validateToolArgs(args: readonly string[]): void {
  const pathFlags = new Set(['--out', '--save', '--blend', '--script', '--to-scene']);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.includes('\0')) throw new Error('Blender 工具参数不能包含 NUL 字节');
    const equal = arg.indexOf('=');
    const flag = equal >= 0 ? arg.slice(0, equal) : arg;
    if (pathFlags.has(flag)) {
      const value = equal >= 0 ? arg.slice(equal + 1) : args[++i];
      if (value === undefined) throw new Error(`${flag} 缺少路径参数`);
      safePath(value, `工具参数 ${flag}`);
    }
  }
}

function unavailable(detection: BlenderDetection): BlenderRunResult {
  return {
    ok: false,
    code: 2,
    data: null,
    stdout: '',
    stderr: '',
    error: detection.supported ? 'Blender 不可用' : detection.installHint,
    executable: detection.executable,
    installHint: detection.installHint,
  };
}

function scriptInvocation(
  opts: RunBlenderOptions,
  detection: BlenderDetection,
  script: string,
): { file: string; args: string[] } {
  const args = ['--background', '--factory-startup'];
  if (opts.blend) {
    if (opts.disableAutoexec !== false) args.push('--disable-autoexec');
    args.push(existingFile(opts.blend, '--blend', '.blend'));
  }
  args.push('--python-exit-code', '1', '--python', script, '--');
  if (opts.tool) {
    args.push('--tool', opts.tool);
    if (opts.empty) args.push('--empty');
    if (opts.save) args.push('--save', outputPath(opts.save, '--save', '.blend'));
    if (opts.device) args.push('--device', opts.device);
    if (opts.denoise) args.push('--denoise', opts.denoise);
  }
  args.push(...(opts.args ?? []));
  return { file: detection.executable!, args };
}

function externalInvocation(opts: RunBlenderOptions, runner: string): { file: string; args: string[] } {
  const file = opts.pythonExecutable || opts.env?.PYTHON || (opts.platform === 'win32' ? 'python' : 'python3');
  const args = [runner];
  if (opts.blend) args.push('--blend', existingFile(opts.blend, '--blend', '.blend'));
  if (opts.empty) args.push('--empty');
  args.push('--tool', opts.tool!);
  if (opts.save) args.push('--save', outputPath(opts.save, '--save', '.blend'));
  if (opts.requirePass) args.push('--require-pass');
  if ((opts.args ?? []).length > 0) args.push('--', ...(opts.args ?? []));
  return { file, args };
}

function normalizedResult(
  code: number,
  stdout: string,
  stderr: string,
  executable: string,
  requirePass: boolean,
  processError?: string,
): BlenderRunResult {
  const data = parseBlenderJson(stdout);
  let status: 0 | 1 | 2 | 3 = code === 0 ? 0 : code === 2 ? 2 : code === 3 ? 3 : 1;
  if (status === 0 && data?.ok === false) status = 1;
  if (status === 0 && requirePass && data?.pass !== true) status = 3;
  const ok = status === 0;
  return {
    ok,
    code: status,
    data,
    stdout,
    stderr,
    ...(ok
      ? {}
      : {
          error:
            status === 3
              ? '--require-pass 未通过：最终结果缺少 pass=true'
              : resultError(
                  { stdout, stderr, code: status, error: processError },
                  `Blender 执行失败（退出码 ${status}）`,
                ),
        }),
    executable,
  };
}

/** Run one isolated headless job. Every spawned invocation uses execFile with an argv array. */
export async function runBlender(opts: RunBlenderOptions): Promise<BlenderRunResult> {
  if (Boolean(opts.script) === Boolean(opts.tool)) throw new Error('必须且只能指定 --script 或 --tool');
  if (opts.blend && opts.empty) throw new Error('--blend 与 --empty 不能同时使用');
  if (opts.tool && !/^[a-z][a-z0-9_]*$/.test(opts.tool)) throw new Error('--tool 名称只能包含小写字母、数字和下划线');
  if (opts.device !== undefined) parseDevicePreset(opts.device);
  if (opts.denoise !== undefined) parseDenoisePreset(opts.denoise);
  if (
    opts.timeoutMs !== undefined &&
    (!Number.isInteger(opts.timeoutMs) || opts.timeoutMs < 1 || opts.timeoutMs > 3_600_000)
  ) {
    throw new Error('timeoutMs 必须是 1..3600000 的整数');
  }
  validateToolArgs(opts.args ?? []);
  const exec = opts.execFileFn ?? defaultExecFile;
  const env = blenderChildEnv({ ...(opts.env ?? process.env) }, opts.skipGpu);
  if (opts.executable) env.BLENDER_EXE = opts.executable;
  const detection =
    opts.detection ??
    (await detectBlender({
      env,
      platform: opts.platform,
      execFileFn: exec,
      existsSyncFn: opts.existsSyncFn,
      readdirSyncFn: opts.readdirSyncFn,
      projectDir: opts.projectDir,
      skipGpu: opts.skipGpu,
    }));
  if (!detection.installed || !detection.supported || !detection.executable) return unavailable(detection);
  env.BLENDER_EXE = detection.executable;
  let temporary = '';
  try {
    let invocation: { file: string; args: string[] };
    if (opts.tool && !isBuiltinBlenderTool(opts.tool)) {
      const external = opts.externalSkillsPath ?? detection.externalSkillsPath;
      if (!external) {
        return {
          ...unavailable(detection),
          error: `未安装 @el4cteo/blender-skills，无法运行外部工具 ${opts.tool}；可使用内置 env_report、export_glb_qa、render_batch 或 --script。`,
        };
      }
      invocation = externalInvocation(opts, existingFile(external, 'externalSkillsPath', '.py'));
    } else {
      temporary = fs.mkdtempSync(path.join(opts.tempRoot ?? os.tmpdir(), 'onset-blender-'));
      const generated = path.join(temporary, 'tool.py');
      const source = opts.tool
        ? builtinPythonSource()
        : userPythonSource(
            existingFile(opts.script!, '--script', '.py'),
            opts.save ? outputPath(opts.save, '--save', '.blend') : undefined,
            opts.empty,
            opts.device || opts.denoise ? { device: opts.device, denoise: opts.denoise } : undefined,
          );
      fs.writeFileSync(generated, source, { mode: 0o600 });
      invocation = scriptInvocation(opts, detection, generated);
    }
    const result = await exec(invocation.file, invocation.args, {
      env,
      cwd: opts.projectDir,
      timeoutMs: opts.timeoutMs ?? DefaultBlenderTimeoutMs,
      signal: opts.signal,
    });
    return normalizedResult(
      resultCode(result),
      result.stdout,
      result.stderr,
      detection.executable,
      Boolean(opts.requirePass),
      result.error,
    );
  } finally {
    if (temporary) fs.rmSync(temporary, { recursive: true, force: true });
  }
}
