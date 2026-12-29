/** Optional Blender discovery for the desktop; deliberately independent of the CLI adapter. */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  type BlenderExtensionsReport,
  CuratedBlenderExtensions,
  detectBlenderExtensions,
  parseBlenderVersion,
} from '../blender';
import { lookPath, MissingToolError } from '../envutil';
import { methodNotAllowed, writeError, writeJSON } from './http';

export const MinimumBlenderVersion = '4.2.0';

export interface BlenderInstallHint {
  platform: 'darwin' | 'win32' | 'linux';
  label: string;
  command: string;
}

export interface BlenderExtensionChip {
  id: string;
  catalog_id: string | null;
  name: string;
  version: string | null;
  enabled: boolean;
  capabilities: string[];
  license?: string;
  official_url?: string;
}

export interface BlenderRecommendedExtension {
  id: string;
  name: string;
  capabilities: string[];
  license: string;
  license_notice: string;
  official_url: string;
  install_command: string;
  summary: string;
}

export interface BlenderExtensionsStatus {
  installed: boolean;
  probe_method: 'extension-cli' | 'addon-utils' | 'none';
  detected: BlenderExtensionChip[];
  missing_recommended: BlenderRecommendedExtension[];
  capabilities: string[];
}

export interface BlenderStatus {
  state: 'installed' | 'missing' | 'unsupported';
  optional: true;
  installed: boolean;
  supported: boolean;
  version: string | null;
  executable: string | null;
  source: 'override' | 'path' | 'standard' | null;
  platform: NodeJS.Platform;
  minimum_version: typeof MinimumBlenderVersion;
  checked_at: string;
  message: string;
  install: BlenderInstallHint[];
  download_url: 'https://www.blender.org/download/';
  skills_command: 'npx @el4cteo/blender-skills --project .';
  skills_url: 'https://github.com/EL4CTEO/blender-skills';
  fallback: 'threejs-cinema-pbr';
  extensions: BlenderExtensionsStatus;
}

export interface BlenderProbeOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
  now?: () => Date;
  exists?: (file: string) => boolean;
  list?: (directory: string) => string[];
  run?: (executable: string) => Promise<string>;
  probeExtensions?: (
    executable: string,
    version: string | null,
  ) => Promise<BlenderExtensionsReport | BlenderExtensionsStatus>;
  timeoutMs?: number;
  killGraceMs?: number;
}

type Probe = () => Promise<BlenderStatus>;

const installHints: BlenderInstallHint[] = [
  { platform: 'darwin', label: 'macOS · Homebrew', command: 'brew install --cask blender' },
  { platform: 'win32', label: 'Windows · WinGet', command: 'winget install --id BlenderFoundation.Blender --exact' },
  { platform: 'linux', label: 'Linux · Snap', command: 'sudo snap install blender --classic' },
];

function versionAtLeast(version: string, minimum = MinimumBlenderVersion): boolean {
  const left = version.split('.').map((part) => Number(part));
  const right = minimum.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const a = left[i] ?? 0;
    const b = right[i] ?? 0;
    if (a !== b) return a > b;
  }
  return true;
}

function runVersion(executable: string, timeoutMs = 8_000, killGraceMs = 1_000): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timedOut = false;
    let terminateTimer: NodeJS.Timeout | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    const finish = (error: Error | null, output = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(terminateTimer);
      clearTimeout(killTimer);
      if (error) reject(error);
      else resolve(output);
    };
    const child = execFile(
      executable,
      ['--version'],
      { windowsHide: true, maxBuffer: 64 * 1024 },
      (error, out, err) => {
        const timeout =
          timedOut && error
            ? Object.assign(new Error(`Blender --version exceeded ${timeoutMs}ms`), { code: 'ETIMEDOUT' })
            : null;
        finish(timeout ?? error, `${out}\n${err}`);
      },
    );
    const kill = (signal: NodeJS.Signals) => {
      try {
        child.kill(signal);
      } catch {
        // The bounded rejection below still runs if the child exited between checks.
      }
    };
    terminateTimer = setTimeout(() => {
      timedOut = true;
      kill('SIGTERM');
      killTimer = setTimeout(() => {
        kill('SIGKILL');
        finish(
          Object.assign(new Error(`Blender --version exceeded ${timeoutMs + killGraceMs}ms`), { code: 'ETIMEDOUT' }),
        );
      }, killGraceMs);
    }, timeoutMs);
  });
}

function candidates(options: BlenderProbeOptions): { file: string; source: NonNullable<BlenderStatus['source']> }[] {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  if (env.BLENDER_EXE?.trim()) return [{ file: env.BLENDER_EXE.trim(), source: 'override' }];
  const home = options.home ?? os.homedir();
  const platformPath = platform === 'win32' ? path.win32 : path.posix;
  const standard: string[] = [];
  if (platform === 'darwin') {
    standard.push('/Applications/Blender.app/Contents/MacOS/Blender');
    standard.push(platformPath.join(home, 'Applications', 'Blender.app', 'Contents', 'MacOS', 'Blender'));
  } else if (platform === 'win32') {
    const list = options.list ?? ((directory: string) => fs.readdirSync(directory));
    for (const root of [env.PROGRAMFILES, env['ProgramFiles'], env.LOCALAPPDATA]) {
      if (!root) continue;
      const foundation = platformPath.join(root, 'Blender Foundation');
      try {
        const versions = list(foundation)
          .filter((name) => /^Blender\s+\d/.test(name))
          .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
        for (const name of versions) standard.push(platformPath.join(foundation, name, 'blender.exe'));
      } catch {
        // A missing or unreadable install parent is just another discovery miss.
      }
      standard.push(platformPath.join(foundation, 'Blender', 'blender.exe'));
    }
  } else {
    standard.push('/usr/bin/blender', '/usr/local/bin/blender', '/snap/bin/blender');
  }
  const all = [
    { file: platform === 'win32' ? 'blender.exe' : 'blender', source: 'path' as const },
    ...standard.map((file) => ({ file, source: 'standard' as const })),
  ];
  return all.filter((item, index) => all.findIndex((other) => other.file === item.file) === index);
}

function defaultExtensionsStatus(installed = false): BlenderExtensionsStatus {
  return {
    installed,
    probe_method: 'none',
    detected: [],
    missing_recommended: CuratedBlenderExtensions.filter((e) => e.recommended).map((e) => ({
      id: e.id,
      name: e.name,
      capabilities: [...e.capabilities],
      license: e.license,
      license_notice: e.licenseNotice,
      official_url: e.officialUrl,
      install_command: e.installCommand,
      summary: e.summary,
    })),
    capabilities: [],
  };
}

function normalizeExtensionsStatus(input: BlenderExtensionsReport | BlenderExtensionsStatus): BlenderExtensionsStatus {
  if ('probe_method' in input) return input;
  return {
    installed: input.installed,
    probe_method: input.probeMethod,
    detected: input.detected.map((item) => ({
      id: item.id,
      catalog_id: item.catalogId,
      name: item.name,
      version: item.version,
      enabled: item.enabled,
      capabilities: [...item.capabilities],
      ...(item.license ? { license: item.license } : {}),
      ...(item.officialUrl ? { official_url: item.officialUrl } : {}),
    })),
    missing_recommended: input.missingRecommended.map((e) => ({
      id: e.id,
      name: e.name,
      capabilities: [...e.capabilities],
      license: e.license,
      license_notice: e.licenseNotice,
      official_url: e.officialUrl,
      install_command: e.installCommand,
      summary: e.summary,
    })),
    capabilities: [...input.capabilities],
  };
}

function baseStatus(options: BlenderProbeOptions): BlenderStatus {
  return {
    state: 'missing',
    optional: true,
    installed: false,
    supported: false,
    version: null,
    executable: null,
    source: null,
    platform: options.platform ?? process.platform,
    minimum_version: MinimumBlenderVersion,
    checked_at: (options.now ?? (() => new Date()))().toISOString(),
    message: '未找到 Blender。它只用于可选的 3D 风格；不安装也能用 Three.js 回退完成视频。',
    install: installHints.map((hint) => ({ ...hint })),
    download_url: 'https://www.blender.org/download/',
    skills_command: 'npx @el4cteo/blender-skills --project .',
    skills_url: 'https://github.com/EL4CTEO/blender-skills',
    fallback: 'threejs-cinema-pbr',
    extensions: defaultExtensionsStatus(false),
  };
}

/** Probe --version only: fast, headless and safe without a project or graphics context. */
export async function probeBlender(options: BlenderProbeOptions = {}): Promise<BlenderStatus> {
  const status = baseStatus(options);
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const run = options.run ?? ((file: string) => runVersion(file, options.timeoutMs, options.killGraceMs));
  const exists = options.exists ?? fs.existsSync;
  let launchFailure: string | null = null;
  let unsupported: BlenderStatus | null = null;
  for (const candidate of candidates(options)) {
    if (candidate.source === 'standard' && !exists(candidate.file)) continue;
    let executable = candidate.file;
    if (candidate.source === 'path') {
      try {
        executable = lookPath(candidate.file, env.PATH ?? '', platform, env.PATHEXT ?? '');
      } catch (cause) {
        if (cause instanceof MissingToolError) continue;
        throw cause;
      }
    }
    let output = '';
    try {
      output = await run(executable);
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException | undefined)?.code;
      if (code !== 'ENOENT') launchFailure ??= code ?? 'UNKNOWN';
      continue;
    }
    const match = /Blender\s+(\d+\.\d+(?:\.\d+)?)/i.exec(output);
    status.installed = true;
    status.supported = false;
    status.version = null;
    status.executable = executable;
    status.source = candidate.source;
    if (!match) {
      status.state = 'unsupported';
      status.message = '找到了 Blender，但无法识别版本。请安装 4.2 或更新版本，或用 BLENDER_EXE 指定程序。';
      unsupported ??= { ...status };
      continue;
    }
    status.version = match[1]!;
    status.supported = versionAtLeast(status.version);
    status.state = status.supported ? 'installed' : 'unsupported';
    status.message = status.supported
      ? `Blender ${status.version} 已就绪；它是可选项，不影响其他制作功能。`
      : `Blender ${status.version} 低于支持的 ${MinimumBlenderVersion}；请升级，或继续使用 Three.js 回退。`;
    if (status.supported) {
      if (options.probeExtensions) {
        try {
          status.extensions = normalizeExtensionsStatus(await options.probeExtensions(executable, status.version));
        } catch {
          status.extensions = defaultExtensionsStatus(true);
        }
      } else if (!options.run) {
        try {
          const parsed = parseBlenderVersion(`Blender ${status.version}`);
          const report = await detectBlenderExtensions({
            env,
            platform,
            timeoutMs: options.timeoutMs ?? 15_000,
            detection: {
              installed: true,
              executable,
              version: parsed,
              supported: true,
              installHint: '',
            },
          });
          status.extensions = normalizeExtensionsStatus(report);
        } catch {
          status.extensions = defaultExtensionsStatus(true);
        }
      } else {
        status.extensions = defaultExtensionsStatus(true);
      }
      return status;
    }
    unsupported ??= { ...status };
  }
  if (unsupported) return unsupported;
  if (launchFailure) {
    status.state = 'unsupported';
    status.message =
      launchFailure === 'ETIMEDOUT'
        ? 'Blender 版本检查超时，已终止探测。请检查安装或 BLENDER_EXE；Three.js 回退仍可使用。'
        : `Blender 候选程序无法启动${launchFailure === 'UNKNOWN' ? '' : `（${launchFailure}）`}。请检查安装或 BLENDER_EXE；Three.js 回退仍可使用。`;
  }
  return status;
}

let cached: Promise<BlenderStatus> | null = null;
let activeProbe: Probe = () => probeBlender();

/** Test isolation, matching the other Studio module-level task hooks. */
export function setBlenderStatusProbeForTesting(probe?: Probe): void {
  activeProbe = probe ?? (() => probeBlender());
  cached = null;
}

export function getBlenderStatus(refresh = false): Promise<BlenderStatus> {
  if (refresh || !cached) cached = activeProbe();
  return cached;
}

/** GET /api/setup/blender; no project is opened or required. ?refresh=1 bypasses the cache. */
export async function blenderStatusAPI(request: Request): Promise<Response> {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const refresh = new URL(request.url).searchParams.get('refresh') === '1';
    return writeJSON(200, await getBlenderStatus(refresh));
  } catch (error) {
    return writeError(500, 'blender_probe_failed', error instanceof Error ? error.message : String(error));
  }
}

/** GET /api/setup/blender/extensions; returns detected extensions and official install hints. */
export async function blenderExtensionsAPI(request: Request): Promise<Response> {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const refresh = new URL(request.url).searchParams.get('refresh') === '1';
    const status = await getBlenderStatus(refresh);
    return writeJSON(200, status.extensions ?? defaultExtensionsStatus(status.installed));
  } catch (error) {
    return writeError(500, 'blender_extensions_probe_failed', error instanceof Error ? error.message : String(error));
  }
}
