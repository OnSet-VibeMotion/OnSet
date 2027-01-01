import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type BlenderEnv, defaultExecFile, type ExecFileFn, resultCode } from './exec';

/** Recommended `@el4cteo/blender-skills` release verified on Blender 5.3.1 CI. */
export const RecommendedBlenderSkillsVersion = '2.1.4';

/**
 * blender-skills skips Cycles GPU enumeration when this is `1`
 * (`env_report` and other headless probes). That avoids a native crash on machines
 * without a graphics context.
 */
export const BlenderSkipGpuEnv = 'BAS_SKIP_GPU';

export interface BlenderVersion {
  major: number;
  minor: number;
  patch: number;
  raw: string;
}

export interface BlenderDetection {
  installed: boolean;
  executable: string | null;
  version: BlenderVersion | null;
  supported: boolean;
  externalSkillsPath?: string;
  installHint: string;
}

export interface DetectBlenderOptions {
  env?: BlenderEnv;
  platform?: NodeJS.Platform;
  execFileFn?: ExecFileFn;
  existsSyncFn?: (file: string) => boolean;
  readdirSyncFn?: (dir: string) => string[];
  projectDir?: string;
  /**
   * Headless probe GPU policy. `true` sets `BAS_SKIP_GPU=1`. `false` strips it.
   * Omit to pass through a caller-supplied `BAS_SKIP_GPU` unchanged.
   * `detectBlender` defaults this to `true`: `--version` does not enumerate GPUs.
   */
  skipGpu?: boolean;
}

/** Copy `env`, then apply the skip-GPU option without mutating the caller's object. */
export function blenderChildEnv(env: BlenderEnv, skipGpu?: boolean): BlenderEnv {
  if (skipGpu === true) return { ...env, [BlenderSkipGpuEnv]: '1' };
  if (skipGpu === false) {
    if (env[BlenderSkipGpuEnv] === undefined) return env;
    const next = { ...env };
    delete next[BlenderSkipGpuEnv];
    return next;
  }
  return env;
}

export function parseBlenderVersion(output: string): BlenderVersion | null {
  const match = /(?:^|\s)Blender\s+(\d+)\.(\d+)(?:\.(\d+))?/im.exec(output);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3] ?? 0);
  return { major, minor, patch, raw: `${major}.${minor}.${patch}` };
}

export function blenderVersionSupported(version: BlenderVersion): boolean {
  return version.major > 4 || (version.major === 4 && version.minor >= 2);
}

export function blenderInstallHint(platform: NodeJS.Platform = process.platform): string {
  const target = platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : 'Linux';
  return `未检测到 Blender 4.2+；请从 https://www.blender.org/download/ 安装 ${target} 版，或将 BLENDER_EXE 设为 Blender 可执行文件的绝对路径。可选的 @el4cteo/blender-skills 建议 ${RecommendedBlenderSkillsVersion}（Blender 5.3.x）。无 GPU 的无头探测可设 ${BlenderSkipGpuEnv}=1。Blender 为可选依赖，不影响其他 OnSet 工作流。`;
}

function homeOf(env: BlenderEnv, platform: NodeJS.Platform): string {
  return (platform === 'win32' ? env.USERPROFILE : env.HOME) || env.HOME || os.homedir();
}

function externalSkills(
  env: BlenderEnv,
  platform: NodeJS.Platform,
  projectDir: string,
  exists: (file: string) => boolean,
): string | undefined {
  const p = platform === 'win32' ? path.win32 : path;
  const relative = ['skills', 'blender-core', 'scripts', 'run_in_blender.py'];
  const roots = [p.join(projectDir, '.agents'), p.join(projectDir, '.claude')];
  const home = homeOf(env, platform);
  if (home) roots.push(p.join(home, '.agents'), p.join(home, '.claude'), home);
  for (const root of roots) {
    const candidate = p.join(root, ...relative);
    if (exists(candidate)) return candidate;
  }
  return undefined;
}

function windowsCandidates(
  env: BlenderEnv,
  exists: (file: string) => boolean,
  read: (dir: string) => string[],
): string[] {
  const roots = [env.ProgramFiles, env['ProgramFiles(x86)']].filter((v): v is string => Boolean(v));
  const candidates: { dir: string; version: number[] }[] = [];
  for (const root of roots) {
    const base = path.win32.join(root, 'Blender Foundation');
    let entries: string[];
    try {
      entries = read(base);
    } catch {
      continue;
    }
    for (const dir of entries) {
      const match = /^Blender(?:\s+(\d+)(?:\.(\d+))?(?:\.(\d+))?)?$/i.exec(dir);
      if (!match || dir.toLowerCase() === 'blender') continue;
      const executable = path.win32.join(base, dir, 'blender.exe');
      if (exists(executable)) {
        candidates.push({
          dir: executable,
          version: [Number(match[1] ?? 0), Number(match[2] ?? 0), Number(match[3] ?? 0)],
        });
      }
    }
  }
  return candidates
    .sort((a, b) => {
      for (let i = 0; i < 3; i++) if (a.version[i] !== b.version[i]) return b.version[i]! - a.version[i]!;
      return a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0;
    })
    .map((entry) => entry.dir);
}

function candidates(opts: DetectBlenderOptions, env: BlenderEnv, platform: NodeJS.Platform): string[] {
  const exists = opts.existsSyncFn ?? fs.existsSync;
  const p = platform === 'win32' ? path.win32 : path.posix;
  const out: string[] = [];
  const explicit = env.BLENDER_EXE?.trim();
  if (explicit) out.push(explicit);
  const pathValue = env.PATH ?? '';
  for (const dir of pathValue.split(platform === 'win32' ? ';' : ':')) {
    if (!dir) continue;
    const name = platform === 'win32' ? 'blender.exe' : 'blender';
    const candidate = p.join(dir, name);
    if (exists(candidate)) out.push(candidate);
  }
  if (platform === 'darwin') {
    out.push('/Applications/Blender.app/Contents/MacOS/Blender');
    const home = homeOf(env, platform);
    if (home) out.push(p.join(home, 'Applications/Blender.app/Contents/MacOS/Blender'));
  } else if (platform === 'win32') {
    out.push(...windowsCandidates(env, exists, opts.readdirSyncFn ?? ((dir) => fs.readdirSync(dir))));
  } else {
    out.push('/usr/bin/blender', '/usr/local/bin/blender', '/snap/bin/blender');
  }
  return [...new Set(out)].filter((candidate) => candidate === explicit || exists(candidate));
}

/** Detection is deliberately total: a missing or broken optional Blender never blocks other work. */
export async function detectBlender(opts: DetectBlenderOptions = {}): Promise<BlenderDetection> {
  const env = blenderChildEnv(opts.env ?? process.env, opts.skipGpu ?? true);
  const platform = opts.platform ?? process.platform;
  const exec = opts.execFileFn ?? defaultExecFile;
  const exists = opts.existsSyncFn ?? fs.existsSync;
  const projectDir = opts.projectDir ?? process.cwd();
  const externalSkillsPath = externalSkills(env, platform, projectDir, exists);
  const missing = (): BlenderDetection => ({
    installed: false,
    executable: null,
    version: null,
    supported: false,
    ...(externalSkillsPath ? { externalSkillsPath } : {}),
    installHint: blenderInstallHint(platform),
  });
  for (const executable of candidates(opts, env, platform)) {
    try {
      const result = await exec(executable, ['--version'], { env, timeoutMs: 10_000 });
      if (resultCode(result) !== 0) continue;
      const version = parseBlenderVersion(result.stdout);
      if (!version) {
        return {
          installed: true,
          executable,
          version: null,
          supported: false,
          ...(externalSkillsPath ? { externalSkillsPath } : {}),
          installHint: `无法解析 Blender 版本：${executable}；请安装 Blender 4.2 或更新版本。`,
        };
      }
      return {
        installed: true,
        executable,
        version,
        supported: blenderVersionSupported(version),
        ...(externalSkillsPath ? { externalSkillsPath } : {}),
        installHint: blenderVersionSupported(version)
          ? ''
          : `检测到 Blender ${version.raw}，但 OnSet 需要 4.2+；请升级或设置 BLENDER_EXE。`,
      };
    } catch {
      // Try the next deterministic candidate; discovery must never throw.
    }
  }
  return missing();
}
