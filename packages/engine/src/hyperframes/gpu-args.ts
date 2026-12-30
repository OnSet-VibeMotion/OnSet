// Hardware GPU WebGL backend selection, Chrome flag rewriting, and startup failure classification.
import fs from 'node:fs';
import path from 'node:path';
import { marshal } from '../gojson';

/** User/environment override for HyperFrames GPU WebGL mode (`auto|off|vulkan|egl|metal`). */
export const RenderGpuEnv = 'ONSET_RENDER_GPU';

/** Resolved backend passed to the Node preload hook (`render-hook.ts`). */
export const RenderGpuBackendEnv = 'ONSET_HYPERFRAMES_GPU_BACKEND';

/** JSON-encoded Chrome GPU flag list passed to the Node preload hook (`render-hook.ts`). */
export const RenderGpuChromeArgsEnv = 'ONSET_HYPERFRAMES_CHROME_GPU_ARGS';

export const GpuModes = ['auto', 'off', 'vulkan', 'egl', 'metal'] as const;
export type GpuMode = (typeof GpuModes)[number];
export type ResolvedGpuBackend = 'off' | 'vulkan' | 'egl' | 'metal' | 'd3d11';

export interface HostGpuProbe {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  existsSync?: (target: string) => boolean;
  readdirSync?: (target: string) => string[];
}

export interface ResolvedGpuPlan {
  requested: GpuMode;
  backend: ResolvedGpuBackend;
  hardware: boolean;
  reason: string;
  chromeArgs: string[];
  env: Record<string, string>;
}

const VALID_MODES = new Set<string>(GpuModes);

/** Validate and normalize a GPU mode string (`auto | off | vulkan | egl | metal`). */
export function parseGpuMode(raw: string | undefined): GpuMode {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === '') return 'auto';
  if (VALID_MODES.has(value)) return value as GpuMode;
  throw new Error(`Invalid GPU mode "${raw}" (expected: ${GpuModes.join(' | ')})`);
}

/** Precedence: explicit CLI `--gpu` flag > `ONSET_RENDER_GPU` > `'auto'`. */
export function resolveGpuModeFromEnv(cliFlag: string | undefined, env: Record<string, string | undefined>): GpuMode {
  const flagValue = (cliFlag ?? '').trim();
  if (flagValue !== '') return parseGpuMode(flagValue);
  const envValue = (env[RenderGpuEnv] ?? '').trim();
  if (envValue !== '') return parseGpuMode(envValue);
  return 'auto';
}

function safeReaddir(readdir: (target: string) => string[], dir: string): string[] {
  try {
    return readdir(dir);
  } catch {
    return [];
  }
}

function hasVulkanIcd(
  env: Record<string, string | undefined>,
  exists: (target: string) => boolean,
  readdir: (target: string) => string[],
): boolean {
  if ((env.VK_ICD_FILENAMES ?? '').trim() !== '') return true;
  for (const dir of ['/usr/share/vulkan/icd.d', '/etc/vulkan/icd.d']) {
    if (!exists(dir)) continue;
    if (safeReaddir(readdir, dir).some((name) => path.extname(name).toLowerCase() === '.json')) return true;
  }
  return false;
}

/** Safely detect host GPU capability without spawning subprocesses or requiring a physical GPU. */
export function detectHostGpu(probe: HostGpuProbe = {}): { backend: ResolvedGpuBackend; reason: string } {
  const platform = probe.platform ?? process.platform;
  const env = probe.env ?? process.env;
  const exists = probe.existsSync ?? fs.existsSync;
  const readdir = probe.readdirSync ?? ((dir: string) => fs.readdirSync(dir));

  if (platform === 'linux') {
    const hasNvidia = exists('/dev/nvidia0') || exists('/dev/nvidiactl');
    const hasDri = exists('/dev/dri') && safeReaddir(readdir, '/dev/dri').some((n) => /^(renderD|card)\d+/.test(n));
    if (!hasNvidia && !hasDri) {
      return { backend: 'off', reason: 'no /dev/dri or NVIDIA device detected on Linux' };
    }
    if (hasVulkanIcd(env, exists, readdir)) {
      return {
        backend: 'vulkan',
        reason: hasNvidia ? 'Linux NVIDIA + Vulkan ICD detected' : 'Linux DRI + Vulkan ICD detected',
      };
    }
    return {
      backend: 'egl',
      reason: hasNvidia ? 'Linux NVIDIA device detected (EGL)' : 'Linux /dev/dri render node detected (EGL)',
    };
  }
  if (platform === 'darwin') return { backend: 'metal', reason: 'macOS Metal ANGLE backend' };
  if (platform === 'win32') return { backend: 'd3d11', reason: 'Windows D3D11 ANGLE backend' };
  return { backend: 'off', reason: 'unsupported platform; using SwiftShader' };
}

/** Chrome headless ANGLE/WebGL launch flags for a resolved backend. */
export function chromeGpuArgsFor(backend: ResolvedGpuBackend): string[] {
  switch (backend) {
    case 'off':
      return ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu'];
    case 'vulkan':
      return [
        '--use-gl=angle',
        '--use-angle=vulkan',
        '--enable-features=Vulkan',
        '--ignore-gpu-blocklist',
        '--enable-gpu-rasterization',
        '--disable-gpu-watchdog',
      ];
    case 'egl':
      return [
        '--use-gl=angle',
        '--use-angle=gl-egl',
        '--ignore-gpu-blocklist',
        '--enable-gpu-rasterization',
        '--disable-gpu-watchdog',
      ];
    case 'metal':
      return [
        '--use-gl=angle',
        '--use-angle=metal',
        '--ignore-gpu-blocklist',
        '--enable-gpu-rasterization',
        '--disable-gpu-watchdog',
      ];
    case 'd3d11':
      return [
        '--use-gl=angle',
        '--use-angle=d3d11',
        '--ignore-gpu-blocklist',
        '--enable-gpu-rasterization',
        '--disable-gpu-watchdog',
      ];
  }
}

/** Build the complete GPU plan and child environment variables for HyperFrames. */
export function resolveGpuPlan(mode: GpuMode, probe?: HostGpuProbe): ResolvedGpuPlan {
  const detected = mode === 'auto' ? detectHostGpu(probe) : { backend: mode, reason: `explicit --gpu ${mode}` };
  const hardware = detected.backend !== 'off';
  const chromeArgs = chromeGpuArgsFor(detected.backend);
  return {
    requested: mode,
    backend: detected.backend,
    hardware,
    reason: detected.reason,
    chromeArgs,
    env: {
      [RenderGpuBackendEnv]: detected.backend,
      [RenderGpuChromeArgsEnv]: marshal(chromeArgs, { escapeHTML: false }),
      PRODUCER_BROWSER_GPU_MODE: hardware ? 'hardware' : 'software',
      PRODUCER_DISABLE_GPU: hardware ? 'false' : 'true',
    },
  };
}

const STRIPPED_EXACT_FLAGS = new Set([
  '--disable-gpu',
  '--disable-gpu-compositing',
  '--disable-software-rasterizer',
  '--enable-unsafe-swiftshader',
  '--enable-gpu-rasterization',
  '--disable-gpu-watchdog',
]);

function isStrippedGpuFlag(arg: string): boolean {
  return (
    STRIPPED_EXACT_FLAGS.has(arg) ||
    arg.startsWith('--use-gl=') ||
    arg.startsWith('--use-angle=') ||
    arg.startsWith('--use-vulkan=')
  );
}

/**
 * Rewrite an existing Chrome argv list for the selected backend without clobbering
 * unrelated `--enable-features=...` entries such as `CanvasDrawElement`.
 */
export function rewriteChromeGpuArgs(existingArgs: readonly string[], backend: ResolvedGpuBackend): string[] {
  const want = chromeGpuArgsFor(backend);
  const wantVulkan = backend === 'vulkan';
  const out: string[] = [];
  let featureIdx = -1;
  const features: string[] = [];

  for (const arg of existingArgs) {
    if (isStrippedGpuFlag(arg)) continue;
    if (arg.startsWith('--enable-features=')) {
      const items = arg
        .slice('--enable-features='.length)
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part !== '');
      for (const item of items) {
        if (backend === 'off' && item === 'Vulkan') continue;
        if (!features.includes(item)) features.push(item);
      }
      if (featureIdx < 0) {
        featureIdx = out.length;
        out.push('');
      }
      continue;
    }
    out.push(arg);
  }

  if (featureIdx >= 0) {
    if (wantVulkan && !features.includes('Vulkan')) features.push('Vulkan');
    if (features.length > 0) out[featureIdx] = `--enable-features=${features.join(',')}`;
    else out.splice(featureIdx, 1);
  }

  const seen = new Set(out);
  for (const flag of want) {
    if (flag === '--enable-features=Vulkan' && featureIdx >= 0) continue;
    if (!seen.has(flag)) {
      seen.add(flag);
      out.push(flag);
    }
  }
  return out;
}

const GPU_FAILURE_RE = new RegExp(
  [
    String.raw`failed to launch the browser(?:\s+process)?`,
    String.raw`browser(?:\s+process)?\s+(?:launch\s+failed|failed to (?:start|launch)|disconnected|exited|crashed)`,
    String.raw`targetcloseerror|target\s+closed`,
    String.raw`protocol error\s*\([^)]*(?:target|browser|page|webgl|gpu|frame)[^)]*\)`,
    String.raw`gpu[\s_-]?(?:process|sandbox|compositor)\s+(?:exited|crashed|failed|is not usable|isn't usable|launch failed|terminated|aborted|killed)`,
    String.raw`gpu[\s_-]?crash|failed to (?:initialize|create)\s+(?:gpu|gl|egl|vulkan|angle|webgl|direct3d|d3d11|metal|dxgi)`,
    String.raw`webgl(?:\s*(?:1|2|context))?\s*(?:is\s+not\s+available|unavailable|not\s+supported|context\s+lost|lost|creation\s+failed|failed|error|initialization\s+failed)`,
    String.raw`(?:failed to create|error creating)\s+(?:a\s+)?webgl`,
    String.raw`vkcreateinstance|vk_error_`,
    String.raw`(?:^|[\s:(\[])vulkan[\s_-]?(?:init(?:ialization)?|instance|device|driver)\s+(?:failed|error|missing|unavailable|not found)`,
    String.raw`lib(?:vulkan|egl|gl)\.so[^\n]*(?:cannot open|no such file|not found|missing|failed)`,
    String.raw`(?:^|[\s:(\[])(?:egl|glx|angle|ozone|gbm|dxgi|d3d11|metal)(?:[\s_-]+(?:init(?:ialization)?|display|context|surface|device|backend|swapchain|driver))?[\s:_-]+(?:failed|error|lost|unavailable|not\s+supported|unsupported|missing|crashed)`,
    String.raw`(?:cannot|could not|unable to|failed to)\s+(?:open|load|initialize|create)\s+(?:lib(?:vulkan|egl|gl)|egl|glx|vulkan|angle|gbm|ozone|d3d11|dxgi|metal|dri|render node)`,
    String.raw`bootstrap_check_in[^\n]*(?:failed|error|permission|denied)`,
    String.raw`chrome(?:[- ]headless[- ]shell)?\s+(?:exited|crashed|failed to start|terminated)`,
    String.raw`software_fallback|nvidia[\s_-]?xid|\bxid\s+\d+`,
  ].join('|'),
  'i',
);

const CRASH_EXIT_CODES = new Set([133, 134, 139]);

/** Return true when a failed render matches a browser/GPU/WebGL startup failure eligible for SwiftShader retry. */
export function isGpuStartupFailure(
  stderr: string,
  stdout: string,
  exitCode: number | null,
  _exitSignal?: NodeJS.Signals | null,
): boolean {
  if (exitCode === 0) return false;
  const combined = `${stderr}\n${stdout}`;
  if (exitCode === null) return GPU_FAILURE_RE.test(combined);
  if (CRASH_EXIT_CODES.has(exitCode)) return true;
  return GPU_FAILURE_RE.test(combined);
}
