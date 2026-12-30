import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  chromeGpuArgsFor,
  detectHostGpu,
  isGpuStartupFailure,
  parseGpuMode,
  resolveGpuModeFromEnv,
  resolveGpuPlan,
  rewriteChromeGpuArgs,
  writeRenderHook,
} from './index';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-hf-gpu-'));
  dirs.push(dir);
  return dir;
}

describe('hyperframes gpu-args', () => {
  it('parses GPU modes and enforces flag > ONSET_RENDER_GPU > auto precedence', () => {
    expect(parseGpuMode(undefined)).toBe('auto');
    expect(parseGpuMode('')).toBe('auto');
    expect(parseGpuMode('  VULKAN ')).toBe('vulkan');
    expect(parseGpuMode('egl')).toBe('egl');
    expect(parseGpuMode('metal')).toBe('metal');
    expect(parseGpuMode('off')).toBe('off');
    expect(() => parseGpuMode('cuda')).toThrow(/Invalid GPU mode/);

    expect(resolveGpuModeFromEnv(undefined, {})).toBe('auto');
    expect(resolveGpuModeFromEnv(undefined, { ONSET_RENDER_GPU: 'egl' })).toBe('egl');
    expect(resolveGpuModeFromEnv('off', { ONSET_RENDER_GPU: 'vulkan' })).toBe('off');
  });

  it('detects host GPU safely across Linux, macOS, Windows, and headless hosts', () => {
    // Linux NVIDIA + Vulkan ICD -> vulkan
    expect(
      detectHostGpu({
        platform: 'linux',
        env: {},
        existsSync: (p) => p === '/dev/nvidia0' || p === '/usr/share/vulkan/icd.d',
        readdirSync: (p) => (p === '/usr/share/vulkan/icd.d' ? ['nvidia_icd.json'] : []),
      }).backend,
    ).toBe('vulkan');

    // Linux DRI render node without Vulkan ICD -> egl
    expect(
      detectHostGpu({
        platform: 'linux',
        env: {},
        existsSync: (p) => p === '/dev/dri',
        readdirSync: (p) => (p === '/dev/dri' ? ['renderD128', 'card0'] : []),
      }).backend,
    ).toBe('egl');

    // Linux DRI + VK_ICD_FILENAMES env -> vulkan
    expect(
      detectHostGpu({
        platform: 'linux',
        env: { VK_ICD_FILENAMES: '/etc/vulkan/custom.json' },
        existsSync: (p) => p === '/dev/dri',
        readdirSync: (p) => (p === '/dev/dri' ? ['renderD128'] : []),
      }).backend,
    ).toBe('vulkan');

    // Linux headless without GPU device -> off (SwiftShader)
    expect(
      detectHostGpu({
        platform: 'linux',
        env: {},
        existsSync: () => false,
        readdirSync: () => [],
      }).backend,
    ).toBe('off');

    expect(detectHostGpu({ platform: 'darwin', env: {} }).backend).toBe('metal');
    expect(detectHostGpu({ platform: 'win32', env: {} }).backend).toBe('d3d11');
    expect(detectHostGpu({ platform: 'freebsd', env: {} }).backend).toBe('off');
  });

  it('generates hardware vs SwiftShader flags and rewrites argv without clobbering --enable-features', () => {
    const offPlan = resolveGpuPlan('off');
    expect(offPlan.hardware).toBe(false);
    expect(offPlan.chromeArgs).toContain('--disable-gpu');
    expect(offPlan.chromeArgs).toContain('--use-angle=swiftshader');
    expect(offPlan.env.PRODUCER_BROWSER_GPU_MODE).toBe('software');
    expect(offPlan.env.PRODUCER_DISABLE_GPU).toBe('true');

    const vulkanPlan = resolveGpuPlan('vulkan');
    expect(vulkanPlan.hardware).toBe(true);
    expect(vulkanPlan.chromeArgs).not.toContain('--disable-gpu');
    expect(vulkanPlan.chromeArgs).toContain('--use-angle=vulkan');
    expect(vulkanPlan.env.PRODUCER_BROWSER_GPU_MODE).toBe('hardware');
    expect(vulkanPlan.env.PRODUCER_DISABLE_GPU).toBe('false');

    const rewrittenVulkan = rewriteChromeGpuArgs(
      [
        '--no-sandbox',
        '--enable-features=CanvasDrawElement',
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--disable-gpu',
        '--disable-gpu-compositing',
      ],
      'vulkan',
    );
    expect(rewrittenVulkan).toContain('--no-sandbox');
    expect(rewrittenVulkan).toContain('--enable-features=CanvasDrawElement,Vulkan');
    expect(rewrittenVulkan).not.toContain('--disable-gpu');
    expect(rewrittenVulkan).not.toContain('--disable-gpu-compositing');
    expect(rewrittenVulkan).not.toContain('--use-angle=swiftshader');
    expect(rewrittenVulkan).not.toContain('--enable-unsafe-swiftshader');
    expect(rewrittenVulkan).toContain('--use-angle=vulkan');

    const rewrittenOff = rewriteChromeGpuArgs(
      ['--enable-features=CanvasDrawElement,Vulkan', '--use-angle=vulkan', '--enable-gpu-rasterization'],
      'off',
    );
    expect(rewrittenOff).toContain('--enable-features=CanvasDrawElement');
    expect(rewrittenOff).toContain('--disable-gpu');
    expect(rewrittenOff).toContain('--use-angle=swiftshader');
    expect(rewrittenOff).not.toContain('--use-angle=vulkan');
    expect(rewrittenOff).not.toContain('--enable-gpu-rasterization');
  });

  it('classifies browser/WebGL startup failures vs unrelated errors accurately', () => {
    expect(isGpuStartupFailure('', '', 0)).toBe(false);
    expect(isGpuStartupFailure('Failed to launch the browser process', '', 1)).toBe(true);
    expect(isGpuStartupFailure('GPU process exited unexpectedly', '', 1)).toBe(true);
    expect(isGpuStartupFailure('vkCreateInstance failed: libvulkan.so.1 missing', '', 1)).toBe(true);
    expect(isGpuStartupFailure('WebGL context lost during startup', '', 1)).toBe(true);
    expect(isGpuStartupFailure('', '', 139)).toBe(true);
    expect(isGpuStartupFailure('GPU process crashed', '', null, 'SIGSEGV')).toBe(true);

    // Signal exits without GPU startup evidence must propagate without SwiftShader retry.
    expect(isGpuStartupFailure('', '', null)).toBe(false);
    expect(isGpuStartupFailure('', '', null, 'SIGTERM')).toBe(false);
    expect(isGpuStartupFailure('', '', null, 'SIGINT')).toBe(false);

    // Ordinary paths/names in stdout must not trigger retries on unrelated failures.
    expect(isGpuStartupFailure('ENOSPC: no space left on device', 'Scene: /tmp/vulkan/index.html', 1)).toBe(false);
    expect(isGpuStartupFailure('Error: ENOENT', 'Loaded metal.glb and angle.png via chrome-headless-shell', 1)).toBe(
      false,
    );
    expect(isGpuStartupFailure('Unknown option: --bogus', '', 1)).toBe(false);
    expect(isGpuStartupFailure('SyntaxError: Unexpected token', '', 1)).toBe(false);
    expect(isGpuStartupFailure('ENOSPC: no space left on device', '', 1)).toBe(false);
  });

  it('rewrites Chrome launch flags in ESM child_process imports via node --require preload hook', () => {
    const dir = tempDir();
    const hook = writeRenderHook(dir);
    const fakeChrome = path.join(dir, 'chrome-headless-shell');
    fs.writeFileSync(fakeChrome, `#!${process.execPath}\nconsole.log(JSON.stringify(process.argv.slice(2)));\n`, {
      mode: 0o755,
    });
    const entry = path.join(dir, 'entry.mjs');
    fs.writeFileSync(
      entry,
      `import { execFileSync } from 'node:child_process';
const args = ['--enable-features=CanvasDrawElement', '--use-gl=angle', '--use-angle=swiftshader', '--disable-gpu', '--disable-gpu-compositing'];
process.stdout.write(execFileSync(${JSON.stringify(fakeChrome)}, args, { encoding: 'utf8' }));
`,
    );
    const plan = resolveGpuPlan('vulkan');
    const run = spawnSync(process.execPath, ['--require', hook, entry], {
      encoding: 'utf8',
      env: { ...process.env, ...plan.env },
    });
    expect(run.status, run.stderr).toBe(0);
    const received = JSON.parse(run.stdout.trim()) as string[];
    expect(received).toContain('--enable-features=CanvasDrawElement,Vulkan');
    expect(received).toContain('--use-angle=vulkan');
    expect(received).not.toContain('--disable-gpu');
    expect(received).not.toContain('--use-angle=swiftshader');
    expect(chromeGpuArgsFor('egl')).toContain('--use-angle=gl-egl');
  });
});
