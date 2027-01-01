import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { renderBlenderToScene } from './bridge';
import type { BlenderDetection } from './detect';
import {
  buildCyclesDevicePrologue,
  cyclesDeviceHelperPython,
  LowVram8GbBudget,
  normalizeDevicePresetConfig,
  parseDenoisePreset,
  parseDevicePreset,
  parseVramProfile,
} from './device-presets';
import { compileOpBatchScript } from './ops-script';
import { builtinPythonSource, userPythonSource } from './py_tools';
import { runBlender } from './runner';

const pythonBin = process.platform === 'win32' ? 'python' : 'python3';
const hasPython3 = spawnSync(pythonBin, ['--version'], { stdio: 'ignore' }).status === 0;

const dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-device-presets-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const mockDetection: BlenderDetection = {
  installed: true,
  executable: '/mock/blender',
  version: { major: 5, minor: 3, patch: 1, raw: '5.3.1' },
  supported: true,
  installHint: '',
};

function runMockedPython(
  scenario: {
    platform: string;
    availableBackends: Record<string, string[]>;
    rejectOptixDenoiser?: boolean;
  },
  device: string,
  denoise: string,
): { result: Record<string, unknown>; stderr: string } {
  const harness = `
import json, sys, types
sys.platform = ${JSON.stringify(scenario.platform)}
available = ${JSON.stringify(scenario.availableBackends)}
reject_optix_denoiser = ${scenario.rejectOptixDenoiser ? 'True' : 'False'}

class FakeDevice:
    def __init__(self, dtype, name):
        self.type = dtype
        self.name = name
        self.use = False

class FakeCyclesPrefs:
    def __init__(self):
        self.compute_device_type = "NONE"
        self.devices = []
    def refresh_devices(self):
        names = available.get(self.compute_device_type, [])
        if names is None:
            raise RuntimeError("backend unavailable: " + self.compute_device_type)
        self.devices = [FakeDevice(self.compute_device_type, n) for n in names]

class FakeCycles:
    def __init__(self):
        self.device = "CPU"
        self.use_denoising = False
        self._denoiser = "OPENIMAGEDENOISE"
    @property
    def denoiser(self):
        return self._denoiser
    @denoiser.setter
    def denoiser(self, value):
        if reject_optix_denoiser and value == "OPTIX":
            raise TypeError("OPTIX denoiser unsupported")
        self._denoiser = value

bpy = types.ModuleType("bpy")
prefs = FakeCyclesPrefs()
cycles = FakeCycles()
bpy.context = types.SimpleNamespace(
    scene=types.SimpleNamespace(cycles=cycles),
    preferences=types.SimpleNamespace(addons={"cycles": types.SimpleNamespace(preferences=prefs)}),
)
sys.modules["bpy"] = bpy

${cyclesDeviceHelperPython()}
res = _onset_configure_cycles_device(${JSON.stringify(device)}, ${JSON.stringify(denoise)})
print(json.dumps({"res": res, "scene_device": cycles.device, "use_denoising": cycles.use_denoising, "denoiser": cycles.denoiser, "compute_device_type": prefs.compute_device_type, "enabled": [d.name for d in prefs.devices if d.use]}))
`;
  const proc = spawnSync(pythonBin, ['-c', harness], { encoding: 'utf8' });
  expect(proc.status, proc.stderr).toBe(0);
  return { result: JSON.parse(proc.stdout.trim()) as Record<string, unknown>, stderr: proc.stderr };
}

describe('Blender GPU device and denoiser presets', () => {
  it('parses valid presets and rejects unsupported values', () => {
    expect(parseDevicePreset()).toBe('auto');
    expect(parseDevicePreset(' OPTIX ')).toBe('optix');
    expect(parseDevicePreset('metal')).toBe('metal');
    expect(parseDenoisePreset()).toBe('auto');
    expect(parseDenoisePreset('OIDN')).toBe('oidn');
    expect(parseDenoisePreset('off')).toBe('off');
    expect(normalizeDevicePresetConfig({ device: 'cuda', denoise: 'oidn' })).toEqual({
      device: 'cuda',
      denoise: 'oidn',
    });
    expect(() => parseDevicePreset('rocm')).toThrow(/--device/);
    expect(() => parseDenoisePreset('magic')).toThrow(/--denoise/);
  });

  it('embeds helper cleanly in built-in tools, user scripts, and op batch compiler', () => {
    const prologue = buildCyclesDevicePrologue({ device: 'optix', denoise: 'auto' });
    expect(prologue).toContain('def _onset_configure_cycles_device');
    expect(prologue).toContain('"optix", "auto"');

    const builtin = builtinPythonSource();
    expect(builtin).toContain('_onset_configure_cycles_device');
    expect(builtin).toContain('_onset_apply_vram_profile');
    expect(builtin).toContain('--device');
    expect(builtin).toContain('--denoise');
    expect(builtin).toContain('--vram-profile');
    expect(builtin).toContain('use_adaptive_sampling');
    expect(builtin).toContain('use_persistent_data');
    expect(builtin).toContain(String(LowVram8GbBudget.tileSize));
    expect(builtin).toContain(LowVram8GbBudget.textureLimit);
    expect(builtin).toContain('texture_limit_render');
    expect(builtin).toContain('use_simplify');

    const wrapped = userPythonSource('/tmp/s.py', undefined, true, { device: 'metal', denoise: 'oidn' });
    expect(wrapped).toContain('_onset_configure_cycles_device("metal", "oidn")');

    const opPy = compileOpBatchScript(
      { version: 1, ops: [{ op: 'scene.configure', engine: 'CYCLES', device: 'cuda', denoise: 'oidn' }] },
      { device: 'cuda', denoise: 'oidn' },
    );
    expect(opPy).toContain('_onset_configure_cycles_device');
    expect(opPy).toContain('\\"device\\":\\"cuda\\"');
    expect(opPy).toContain('\\"denoise\\":\\"oidn\\"');
  });

  it.skipIf(!hasPython3)('executes Python helper across GPU backends and CPU fallback via real python3', () => {
    const optix = runMockedPython({ platform: 'linux', availableBackends: { OPTIX: ['RTX 4090'] } }, 'optix', 'auto');
    expect(optix.result).toMatchObject({
      scene_device: 'GPU',
      use_denoising: true,
      denoiser: 'OPTIX',
      compute_device_type: 'OPTIX',
      enabled: ['RTX 4090'],
      res: { fallback: false, backend: 'OPTIX' },
    });
    expect(optix.stderr).toBe('');

    const cuda = runMockedPython({ platform: 'linux', availableBackends: { CUDA: ['RTX 3080'] } }, 'auto', 'auto');
    expect(cuda.result).toMatchObject({
      scene_device: 'GPU',
      denoiser: 'OPENIMAGEDENOISE',
      compute_device_type: 'CUDA',
      res: { fallback: false, backend: 'CUDA' },
    });

    const metal = runMockedPython({ platform: 'darwin', availableBackends: { METAL: ['Apple M4'] } }, 'metal', 'oidn');
    expect(metal.result).toMatchObject({
      scene_device: 'GPU',
      denoiser: 'OPENIMAGEDENOISE',
      compute_device_type: 'METAL',
      enabled: ['Apple M4'],
    });

    const fallback = runMockedPython({ platform: 'linux', availableBackends: {} }, 'optix', 'optix');
    expect(fallback.result).toMatchObject({
      scene_device: 'CPU',
      use_denoising: true,
      denoiser: 'OPENIMAGEDENOISE',
      compute_device_type: 'NONE',
      res: { fallback: true, device: 'CPU', denoiser: 'OPENIMAGEDENOISE' },
    });
    expect(fallback.stderr).toContain('falling back to CPU + OPENIMAGEDENOISE');

    const cpuOff = runMockedPython({ platform: 'linux', availableBackends: { OPTIX: ['RTX 4090'] } }, 'cpu', 'off');
    expect(cpuOff.result).toMatchObject({
      scene_device: 'CPU',
      use_denoising: false,
      res: { fallback: false, denoiser: 'OFF' },
    });
    expect(cpuOff.stderr).toBe('');

    const optixDenoiseFail = runMockedPython(
      { platform: 'linux', availableBackends: { OPTIX: ['RTX 4090'] }, rejectOptixDenoiser: true },
      'optix',
      'optix',
    );
    expect(optixDenoiseFail.result).toMatchObject({
      scene_device: 'GPU',
      denoiser: 'OPENIMAGEDENOISE',
      res: { fallback: true, denoiser: 'OPENIMAGEDENOISE' },
    });
    expect(optixDenoiseFail.stderr).toContain('OPENIMAGEDENOISE');
  });

  it('forwards explicit device/denoise flags in runBlender and renderBlenderToScene', async () => {
    const root = tempDir();
    let seenRunArgs: readonly string[] = [];
    const runRes = await runBlender({
      tool: 'env_report',
      empty: true,
      device: 'metal',
      denoise: 'oidn',
      detection: mockDetection,
      tempRoot: root,
      execFileFn: async (_file, args) => {
        seenRunArgs = args;
        return { stdout: 'ONSET_BLENDER_JSON:{"ok":true}\n', stderr: '' };
      },
    });
    expect(runRes.ok).toBe(true);
    expect(seenRunArgs).toContain('--device');
    expect(seenRunArgs).toContain('metal');
    expect(seenRunArgs).toContain('--denoise');
    expect(seenRunArgs).toContain('oidn');

    const blend = path.join(root, 'shot.blend');
    const outDir = path.join(root, 'frames');
    fs.writeFileSync(blend, 'blend');
    let seenBridgeArgs: readonly string[] = [];
    const rendered = await renderBlenderToScene({
      blend,
      out: outDir,
      width: 64,
      height: 48,
      fps: 30,
      frames: '1',
      device: 'optix',
      denoise: 'optix',
      runnerFn: async (opts) => {
        seenBridgeArgs = opts.args ?? [];
        fs.mkdirSync(outDir, { recursive: true });
        const f = path.join(outDir, 'frame-000001.png');
        fs.writeFileSync(f, 'png');
        return {
          ok: true,
          code: 0,
          data: { ok: true, outputs: [{ frame: 1, path: f }], cycles_device: { device: 'GPU', backend: 'OPTIX' } },
          stdout: '',
          stderr: '',
          executable: '/mock/blender',
        };
      },
      execFileFn: async (_file, args) => {
        fs.writeFileSync(args.at(-1)!, 'mp4');
        return { stdout: '', stderr: '' };
      },
    });
    expect(seenBridgeArgs.slice(-4)).toEqual(['--device', 'optix', '--denoise', 'optix']);
    const manifest = JSON.parse(fs.readFileSync(rendered.manifestPath, 'utf8'));
    expect(manifest).toMatchObject({ device: 'optix', denoise: 'optix', cycles_device: { backend: 'OPTIX' } });
  });

  it('parses the 8GB profile and forwards it on the render command', async () => {
    expect(parseVramProfile(' 8GB ')).toBe('8gb');
    expect(parseVramProfile()).toBe('auto');
    expect(() => parseVramProfile('4gb')).toThrow(/--vram-profile/);
    const root = tempDir();
    const blend = path.join(root, 'shot.blend');
    const outDir = path.join(root, 'frames');
    fs.writeFileSync(blend, 'blend');
    let seen: readonly string[] = [];
    const rendered = await renderBlenderToScene({
      blend,
      out: outDir,
      width: 64,
      height: 48,
      fps: 30,
      frames: '1',
      vramProfile: '8gb',
      runnerFn: async (opts) => {
        seen = opts.args ?? [];
        fs.mkdirSync(outDir, { recursive: true });
        const frame = path.join(outDir, 'frame-000001.png');
        fs.writeFileSync(frame, 'png');
        return {
          ok: true,
          code: 0,
          data: {
            ok: true,
            outputs: [{ frame: 1, path: frame }],
            vram_profile: { profile: '8gb', tile_size: LowVram8GbBudget.tileSize, persistent_data: false },
          },
          stdout: '',
          stderr: '',
          executable: '/mock/blender',
        };
      },
      execFileFn: async (_file, args) => {
        fs.writeFileSync(args.at(-1)!, 'mp4');
        return { stdout: '', stderr: '' };
      },
    });
    expect(seen.slice(-2)).toEqual(['--vram-profile', '8gb']);
    const manifest = JSON.parse(fs.readFileSync(rendered.manifestPath, 'utf8'));
    expect(manifest.vram_profile).toBe('8gb');
    expect(manifest.cycles_vram).toMatchObject({ profile: '8gb', persistent_data: false });
  });

  it.skipIf(!hasPython3)('applies the 8GB ceilings on a fake Cycles scene', () => {
    const harness = `
import json, types
class Box:
    pass
cycles = Box()
cycles.use_adaptive_sampling = False
cycles.adaptive_threshold = 0.0
cycles.adaptive_min_samples = 0
cycles.max_bounces = 0
cycles.diffuse_bounces = 0
cycles.glossy_bounces = 0
cycles.transmission_bounces = 0
cycles.volume_bounces = 0
cycles.transparent_max_bounces = 0
cycles.texture_limit = "OFF"
cycles.texture_limit_render = "OFF"
cycles.use_tiling = False
cycles.tile_size = 0
render = Box()
render.use_persistent_data = True
render.use_simplify = False
render.simplify_subdivision = 0
render.simplify_subdivision_render = 0
render.simplify_child_particles = 0.0
render.simplify_child_particles_render = 0.0
render.simplify_volumes = 0.25
bpy = types.ModuleType("bpy")
bpy.context = types.SimpleNamespace(scene=types.SimpleNamespace(cycles=cycles, render=render))
import sys
sys.modules["bpy"] = bpy
${cyclesDeviceHelperPython()}
print(json.dumps(_onset_apply_vram_profile("8gb")))
print(json.dumps({"persistent": render.use_persistent_data, "tile": getattr(cycles, "tile_size", None), "bounces": cycles.max_bounces, "limit": cycles.texture_limit, "render_limit": cycles.texture_limit_render, "adaptive": cycles.use_adaptive_sampling, "simplify": render.use_simplify, "subdiv": render.simplify_subdivision_render, "particles": render.simplify_child_particles_render, "volumes": render.simplify_volumes}))
cycles.texture_limit = "OFF"
cycles.texture_limit_render = "OFF"
render.use_simplify = False
render.simplify_subdivision_render = 1
render.simplify_child_particles = 0.2
render.simplify_volumes = 0.25
before = {"limit": cycles.texture_limit, "render_limit": cycles.texture_limit_render, "simplify": render.use_simplify, "subdiv": render.simplify_subdivision_render, "particles": render.simplify_child_particles, "volumes": render.simplify_volumes}
auto = _onset_apply_vram_profile("auto")
after_auto = {"limit": cycles.texture_limit, "render_limit": cycles.texture_limit_render, "simplify": render.use_simplify, "subdiv": render.simplify_subdivision_render, "particles": render.simplify_child_particles, "volumes": render.simplify_volumes}
_onset_apply_vram_profile("16gb")
sixteen = {"render_limit": cycles.texture_limit_render, "simplify": render.use_simplify, "subdiv": render.simplify_subdivision_render, "volumes": render.simplify_volumes}
print(json.dumps({"auto_applied": auto["applied"], "before": before, "after_auto": after_auto, "sixteen": sixteen}))
`;
    const proc = spawnSync(pythonBin, ['-c', harness], { encoding: 'utf8' });
    expect(proc.status, proc.stderr).toBe(0);
    const [appliedLine, sceneLine, profileLine] = proc.stdout.trim().split('\n');
    expect(JSON.parse(appliedLine!)).toMatchObject({
      profile: '8gb',
      tile_size: 256,
      texture_limit: '1024',
      texture_limit_render: '1024',
      use_simplify: true,
      persistent_data: false,
      denoiser_pairing: 'optix-or-oidn',
    });
    expect(JSON.parse(sceneLine!)).toMatchObject({
      persistent: false,
      tile: 256,
      bounces: 8,
      limit: '1024',
      render_limit: '1024',
      adaptive: true,
      simplify: true,
      subdiv: 6,
      particles: 1,
      volumes: 1,
    });
    const profiles = JSON.parse(profileLine!);
    expect(profiles.auto_applied).toBe(false);
    expect(profiles.after_auto).toEqual(profiles.before);
    expect(profiles.sixteen).toMatchObject({ render_limit: '2048', simplify: true, subdiv: 6, volumes: 1 });
  });
});
