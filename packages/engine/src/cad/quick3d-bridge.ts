/**
 * Clean-room non-shell bridge for the optional `quickagent-lab/quick3d` CLI.
 *
 * Design attribution: quickagent-lab/quick3d (Apache-2.0). Zero upstream code is
 * copied. Subprocess calls use `execFile` without a shell, confine every path
 * inside `workDir`, and forward the 13 semantic face selectors in canonical order.
 * When the binary is absent, probe returns a structured setup card instead of throwing.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as envutil from '../envutil';
import { defaultQuick3dExecFile, parseQuick3dVersion } from './quick3d-exec';
import {
  normalizeFaceSelectors,
  Quick3dPathError as PathError,
  QUICK3D_DEFAULT_BUILD_TIMEOUT_MS,
  QUICK3D_DEFAULT_PROBE_TIMEOUT_MS,
  QUICK3D_ENV_VAR,
  QUICK3D_FACE_SELECTORS,
  QUICK3D_MAX_TIMEOUT_MS,
  QUICK3D_MIN_TIMEOUT_MS,
  Quick3dBuildError,
  type Quick3dBuildOptions,
  type Quick3dBuildResult,
  Quick3dDeterminismError,
  type Quick3dEnv,
  type Quick3dExecResult,
  type Quick3dFaceSelector,
  type Quick3dProbeOptions,
  type Quick3dProbeResult,
  quick3dInstallHint,
  quick3dSetupGuidance,
} from './quick3d-types';
import { confineCadPath, ScultaPathError } from './sculta-bridge';

export type {
  Quick3dBuildOptions,
  Quick3dBuildResult,
  Quick3dExecFn,
  Quick3dFaceSelector,
  Quick3dProbeOptions,
  Quick3dProbeResult,
  Quick3dSetupGuidance,
} from './quick3d-types';
export {
  normalizeFaceSelectors,
  QUICK3D_ENV_VAR,
  QUICK3D_FACE_SELECTORS,
  Quick3dBuildError,
  Quick3dDeterminismError,
  Quick3dPathError,
  quick3dInstallHint,
  quick3dSetupGuidance,
} from './quick3d-types';
export { defaultQuick3dExecFile, parseQuick3dVersion };

const INPUT_EXTS = ['.obj', '.glb', '.gltf'] as const;

function clampTimeout(ms: number): number {
  if (!Number.isFinite(ms) || ms < QUICK3D_MIN_TIMEOUT_MS || ms > QUICK3D_MAX_TIMEOUT_MS) {
    throw new Quick3dBuildError(`超时时间必须在 ${QUICK3D_MIN_TIMEOUT_MS}..${QUICK3D_MAX_TIMEOUT_MS} 毫秒之间`);
  }
  return Math.trunc(ms);
}

function confine(rawPath: string, workDir: string, label: string, exts?: readonly string[]): string {
  try {
    return confineCadPath(rawPath, workDir, label, exts);
  } catch (err) {
    if (err instanceof ScultaPathError) throw new PathError(err.message);
    throw err;
  }
}

function resolveCandidates(env: Quick3dEnv, platform: NodeJS.Platform, exists?: (file: string) => boolean) {
  const out: { path: string; source: 'env' | 'path' }[] = [];
  const seen = new Set<string>();
  const add = (value: string, source: 'env' | 'path') => {
    const trimmed = value.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push({ path: trimmed, source });
    }
  };
  if (env[QUICK3D_ENV_VAR]?.trim()) add(env[QUICK3D_ENV_VAR], 'env');
  const pathValue = env.PATH ?? '';
  try {
    add(envutil.lookPath('quick3d', pathValue, platform, env.PATHEXT ?? ''), 'path');
  } catch {
    // Absent on PATH.
  }
  if (exists && pathValue) {
    const p = platform === 'win32' ? path.win32 : path.posix;
    const exts = platform === 'win32' ? (env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean) : [''];
    for (const dir of pathValue.split(platform === 'win32' ? ';' : ':')) {
      if (!dir) continue;
      for (const ext of exts) {
        const candidate = p.join(dir, `quick3d${ext.toLowerCase()}`);
        if (exists(candidate)) add(candidate, 'path');
      }
    }
  }
  return out;
}

function absentProbe(platform: NodeJS.Platform): Quick3dProbeResult {
  return {
    ok: true,
    installed: false,
    version: null,
    binaryPath: null,
    source: null,
    installHint: quick3dInstallHint(platform),
    setup: quick3dSetupGuidance(platform),
    selectors: QUICK3D_FACE_SELECTORS,
    binaryCheck: null,
  };
}

/** Detect `quick3d` and, by default, invoke `quick3d check`. Never throws when the binary is absent. */
export async function probeQuick3d(opts: Quick3dProbeOptions = {}): Promise<Quick3dProbeResult> {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const execFn = opts.execFileFn ?? defaultQuick3dExecFile;
  const timeoutMs = clampTimeout(opts.timeoutMs ?? QUICK3D_DEFAULT_PROBE_TIMEOUT_MS);
  for (const candidate of resolveCandidates(env, platform, opts.existsSyncFn)) {
    if (opts.existsSyncFn && !opts.existsSyncFn(candidate.path)) continue;
    const versionRes = await execFn(candidate.path, ['--version'], { env, timeoutMs, signal: opts.signal }).catch(
      () => null,
    );
    if (!versionRes || (versionRes.code ?? 0) !== 0 || versionRes.timedOut) continue;
    const combined = `${versionRes.stdout}\n${versionRes.stderr}`;
    const version = parseQuick3dVersion(combined);
    if (!version && !/quick3d/i.test(combined)) continue;
    const found: Quick3dProbeResult = {
      ok: true,
      installed: true,
      version,
      binaryPath: candidate.path,
      source: candidate.source,
      installHint: '',
      setup: null,
      selectors: QUICK3D_FACE_SELECTORS,
      binaryCheck: null,
    };
    if (opts.runCheck === false) return found;
    const checkRes = await execFn(candidate.path, ['check'], { env, timeoutMs, signal: opts.signal }).catch(
      (err): Quick3dExecResult => ({
        stdout: '',
        stderr: err instanceof Error ? err.message : String(err),
        code: 1,
        timedOut: false,
      }),
    );
    found.binaryCheck = {
      ok: (checkRes.code ?? 1) === 0 && !checkRes.timedOut,
      code: checkRes.code ?? 1,
      stdout: checkRes.stdout,
      stderr: checkRes.stderr,
    };
    return found;
  }
  return absentProbe(platform);
}

/** Alias used by `onset cad quick3d check`: probe plus the binary `check` subcommand. */
export function runQuick3dCheck(opts: Quick3dProbeOptions = {}): Promise<Quick3dProbeResult> {
  return probeQuick3d({ ...opts, runCheck: opts.runCheck ?? true });
}

interface OutputSet {
  glb?: string;
  obj?: string;
  exr?: string;
}

function buildArgs(
  inputPath: string,
  outputs: OutputSet,
  selectors: readonly Quick3dFaceSelector[],
  seed: number,
  extra: readonly string[],
) {
  const args = ['build', '--input', inputPath, '--seed', String(seed)];
  for (const selector of selectors) args.push('--selector', selector);
  if (outputs.glb) args.push('--out-glb', outputs.glb);
  if (outputs.obj) args.push('--out-obj', outputs.obj);
  if (outputs.exr) args.push('--out-exr', outputs.exr);
  return extra.length > 0 ? [...args, ...extra] : args;
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

/** Invoke `quick3d build` for `.glb` / `.obj` / `.exr` outputs and the requested face selectors. */
export async function buildQuick3dAsset(opts: Quick3dBuildOptions): Promise<Quick3dBuildResult> {
  const startedAt = Date.now();
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const workDir = opts.workDir ?? process.cwd();
  const timeoutMs = clampTimeout(opts.timeoutMs ?? QUICK3D_DEFAULT_BUILD_TIMEOUT_MS);
  const execFn = opts.execFileFn ?? defaultQuick3dExecFile;
  const selectors = normalizeFaceSelectors(opts.selectors);
  const seed = opts.seed ?? 1;
  if (!Number.isInteger(seed) || seed < 0 || seed > 2_147_483_647) {
    throw new Quick3dBuildError('seed 必须是 0..2147483647 的整数');
  }

  const inputPath = confine(opts.inputPath, workDir, '输入网格', INPUT_EXTS);
  if (!fs.existsSync(inputPath) || !fs.statSync(inputPath).isFile()) {
    throw new PathError(`输入网格不存在或不是文件：${inputPath}`);
  }
  const outputs: OutputSet = {
    glb: opts.outGlbPath ? confine(opts.outGlbPath, workDir, '输出 GLB', ['.glb']) : undefined,
    obj: opts.outObjPath ? confine(opts.outObjPath, workDir, '输出 OBJ', ['.obj']) : undefined,
    exr: opts.outExrPath ? confine(opts.outExrPath, workDir, '输出 EXR', ['.exr']) : undefined,
  };
  const requested = [outputs.glb, outputs.obj, outputs.exr].filter((file): file is string => Boolean(file));
  if (requested.length === 0) throw new Quick3dBuildError('至少指定一个输出：.glb、.obj 或 .exr');
  const extraArgs = opts.extraArgs ? [...opts.extraArgs] : [];
  if (extraArgs.some((arg) => arg.includes('\0'))) throw new PathError('extraArgs 不能包含 NUL 字节');

  let binaryPath = opts.binaryPath?.trim() || '';
  let version: string | null = null;
  if (!binaryPath) {
    const probe = await probeQuick3d({
      env,
      platform,
      signal: opts.signal,
      execFileFn: execFn,
      existsSyncFn: opts.existsSyncFn,
      runCheck: false,
    });
    if (!probe.installed || !probe.binaryPath) {
      throw new Quick3dBuildError(
        `${probe.installHint}\n${probe.setup?.steps.join('\n') ?? ''}`,
        127,
        probe.setup ?? undefined,
      );
    }
    binaryPath = probe.binaryPath;
    version = probe.version;
  }

  for (const file of requested) fs.mkdirSync(path.dirname(file), { recursive: true });
  const runBuild = async (args: string[], label: string) => {
    const res = await execFn(binaryPath, args, { env, cwd: workDir, timeoutMs, signal: opts.signal });
    if ((res.code ?? 0) !== 0 || res.timedOut) {
      throw new Quick3dBuildError(
        `${label}：${res.error || res.stderr.trim() || res.stdout.trim() || `exit ${res.code}`}`,
        res.code ?? 1,
      );
    }
  };

  const args = buildArgs(inputPath, outputs, selectors, seed, extraArgs);
  await runBuild(args, 'quick3d 构建失败');
  for (const file of requested) {
    if (!fs.existsSync(file) || fs.statSync(file).size === 0) {
      throw new Quick3dBuildError(`quick3d 未生成有效输出：${file}`, 1);
    }
  }

  const outputSha256: Record<string, string> = {};
  for (const file of requested) outputSha256[file] = sha256File(file);
  const primary = requested[0]!;
  let deterministicVerified = false;
  if (opts.verifyDeterminism) {
    const verifyDir = fs.mkdtempSync(path.join(path.dirname(primary), '.quick3d-verify-'));
    try {
      const mapped: OutputSet = {
        glb: outputs.glb ? path.join(verifyDir, path.basename(outputs.glb)) : undefined,
        obj: outputs.obj ? path.join(verifyDir, path.basename(outputs.obj)) : undefined,
        exr: outputs.exr ? path.join(verifyDir, path.basename(outputs.exr)) : undefined,
      };
      await runBuild(buildArgs(inputPath, mapped, selectors, seed, extraArgs), 'quick3d 确定性复验构建失败');
      for (const [orig, copy] of [
        [outputs.glb, mapped.glb],
        [outputs.obj, mapped.obj],
        [outputs.exr, mapped.exr],
      ] as const) {
        if (!orig || !copy) continue;
        const again = sha256File(copy);
        if (again !== outputSha256[orig]) throw new Quick3dDeterminismError(outputSha256[orig]!, again, orig);
      }
      deterministicVerified = true;
    } finally {
      fs.rmSync(verifyDir, { recursive: true, force: true });
    }
  }

  return {
    ok: true,
    inputPath,
    ...(outputs.glb ? { glbPath: outputs.glb } : {}),
    ...(outputs.obj ? { objPath: outputs.obj } : {}),
    ...(outputs.exr ? { exrPath: outputs.exr } : {}),
    selectors,
    seed,
    sha256: outputSha256[primary]!,
    outputSha256,
    deterministicVerified,
    elapsedMs: Math.max(0, Date.now() - startedAt),
    binaryPath,
    version,
    warnings: [],
  };
}
