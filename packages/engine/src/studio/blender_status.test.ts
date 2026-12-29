import './testsupport';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MinimumBlenderVersion, probeBlender, setBlenderStatusProbeForTesting } from './blender_status';
import { startStudio, studioRequest, tempDir } from './testsupport';

const checkedAt = () => new Date('2026-12-24T00:00:00.000Z');
const launchError = (code: string) => Object.assign(new Error(code), { code });

function pathCandidate() {
  const directory = tempDir();
  const platform = process.platform;
  const executable = path.join(directory, platform === 'win32' ? 'blender.exe' : 'blender');
  fs.writeFileSync(executable, '', { mode: 0o755 });
  return { directory, executable, platform };
}

function standardCandidate(platform: NodeJS.Platform): { file: string; env: NodeJS.ProcessEnv } {
  if (platform === 'darwin') return { file: '/Applications/Blender.app/Contents/MacOS/Blender', env: {} };
  if (platform === 'win32') {
    const root = 'C:\\Users\\test\\AppData\\Local';
    return { file: path.win32.join(root, 'Blender Foundation', 'Blender', 'blender.exe'), env: { LOCALAPPDATA: root } };
  }
  return { file: '/usr/bin/blender', env: {} };
}

afterEach(() => setBlenderStatusProbeForTesting());

describe('standalone Blender probe', () => {
  it('honors BLENDER_EXE and accepts a supported headless installation', async () => {
    const run = vi.fn().mockResolvedValue('Blender 4.5.1\n\tbuild date: 2026-01-01');
    const status = await probeBlender({
      env: { BLENDER_EXE: '/opt/Blender Custom' },
      platform: 'linux',
      now: checkedAt,
      run,
    });
    expect(run).toHaveBeenCalledExactlyOnceWith('/opt/Blender Custom');
    expect(status).toMatchObject({
      state: 'installed',
      installed: true,
      supported: true,
      optional: true,
      version: '4.5.1',
      executable: '/opt/Blender Custom',
      source: 'override',
      minimum_version: MinimumBlenderVersion,
      checked_at: '2026-12-24T00:00:00.000Z',
      fallback: 'threejs-cinema-pbr',
    });
  });

  it('resolves PATH candidates with the selected environment', async () => {
    const { directory, executable, platform } = pathCandidate();
    const run = vi.fn().mockResolvedValue('Blender 4.5.1');
    const status = await probeBlender({
      env: { PATH: directory },
      platform,
      exists: () => false,
      run,
    });

    expect(run).toHaveBeenCalledExactlyOnceWith(executable);
    expect(status).toMatchObject({ state: 'installed', source: 'path', executable, version: '4.5.1' });
  });

  it.each([
    ['4.2.0', 'installed', true],
    ['4.10.0', 'installed', true],
    ['4.1.9', 'unsupported', false],
    ['3.6.0', 'unsupported', false],
  ])('compares semantic versions: %s', async (version, state, supported) => {
    const status = await probeBlender({
      env: { BLENDER_EXE: 'blender-test' },
      run: async () => `Blender ${version}`,
    });
    expect(status.state).toBe(state);
    expect(status.supported).toBe(supported);
    expect(status.version).toBe(version);
  });

  it('reports missing without turning the optional backend into a setup failure', async () => {
    const status = await probeBlender({
      env: {},
      platform: 'linux',
      exists: () => false,
      run: async () => {
        throw launchError('ENOENT');
      },
    });
    expect(status).toMatchObject({ state: 'missing', installed: false, supported: false, executable: null });
    expect(status.message).toContain('不安装也能用 Three.js 回退');
    expect(status.install.map((item) => item.platform)).toEqual(['darwin', 'win32', 'linux']);
  });

  it('discovers the standard macOS application after PATH misses', async () => {
    const app = '/Applications/Blender.app/Contents/MacOS/Blender';
    const status = await probeBlender({
      env: {},
      platform: 'darwin',
      exists: (file) => file === app,
      run: async (file) => {
        if (file !== app) throw launchError('ENOENT');
        return 'Blender 4.2.3';
      },
    });
    expect(status).toMatchObject({ state: 'installed', source: 'standard', executable: app, version: '4.2.3' });
  });

  it('continues past an unsupported PATH install to a supported standard install', async () => {
    const { directory, executable: pathExecutable, platform } = pathCandidate();
    const standard = standardCandidate(platform);
    const app = standard.file;
    const run = vi.fn(async (file: string) => {
      if (file === pathExecutable) return 'Blender 3.6.0';
      if (file === app) return 'Blender 4.5.0';
      throw launchError('ENOENT');
    });
    const status = await probeBlender({
      env: { PATH: directory, ...standard.env },
      platform,
      exists: (file) => file === app,
      run,
    });

    expect(run.mock.calls.map(([file]) => file)).toEqual([pathExecutable, app]);
    expect(status).toMatchObject({ state: 'installed', source: 'standard', executable: app, version: '4.5.0' });
  });

  it('discovers versioned Windows installation directories, newest first', async () => {
    const foundation = 'C:\\Program Files\\Blender Foundation';
    const executable = path.win32.join(foundation, 'Blender 4.10', 'blender.exe');
    const status = await probeBlender({
      env: { PROGRAMFILES: 'C:\\Program Files' },
      platform: 'win32',
      list: (directory) => (directory === foundation ? ['Blender 4.2', 'Blender 4.10'] : []),
      exists: (file) => file === executable,
      run: async (file) => {
        if (file !== executable) throw launchError('ENOENT');
        return 'Blender 4.10.0';
      },
    });
    expect(status).toMatchObject({ state: 'installed', source: 'standard', executable, version: '4.10.0' });
  });

  it('classifies launch errors by code and still recovers with a later candidate', async () => {
    const missing = await probeBlender({
      env: { BLENDER_EXE: '/missing/blender' },
      run: async () => {
        throw launchError('ENOENT');
      },
    });
    expect(missing).toMatchObject({ state: 'missing', installed: false, executable: null });

    const { directory, platform } = pathCandidate();
    const denied = await probeBlender({
      env: { PATH: directory },
      platform,
      exists: () => false,
      run: async () => {
        throw launchError('EACCES');
      },
    });
    expect(denied).toMatchObject({ state: 'unsupported', installed: false });
    expect(denied.message).toContain('EACCES');

    const standard = standardCandidate(platform);
    const app = standard.file;
    const recovered = await probeBlender({
      env: { PATH: directory, ...standard.env },
      platform,
      exists: (file) => file === app,
      run: async (file) => {
        if (file !== app) throw launchError('EACCES');
        return 'Blender 4.5.0';
      },
    });
    expect(recovered).toMatchObject({ state: 'installed', executable: app, version: '4.5.0' });
  });

  it.skipIf(process.platform === 'win32')(
    'preserves timeout diagnostics when SIGTERM terminates the child',
    async () => {
      const executable = path.join(tempDir(), 'sigterm-blender');
      fs.writeFileSync(executable, '#!/usr/bin/env node\nsetInterval(() => {}, 1000);\n', { mode: 0o755 });

      const started = Date.now();
      const status = await probeBlender({ env: { BLENDER_EXE: executable }, timeoutMs: 2_000, killGraceMs: 100 });
      expect(Date.now() - started).toBeLessThan(6_000);
      expect(status).toMatchObject({ state: 'unsupported', installed: false });
      expect(status.message).toContain('已终止探测');
    },
  );

  it.skipIf(process.platform === 'win32')(
    'bounds a SIGTERM-ignoring real child and preserves normal execution',
    async () => {
      const dir = tempDir();
      const working = path.join(dir, 'working-blender');
      const stuck = path.join(dir, 'stuck-blender');
      fs.writeFileSync(working, '#!/usr/bin/env node\nconsole.log("Blender 4.5.1");\n', { mode: 0o755 });
      fs.writeFileSync(stuck, '#!/usr/bin/env node\nprocess.on("SIGTERM", () => {});\nsetInterval(() => {}, 1000);\n', {
        mode: 0o755,
      });

      const installed = await probeBlender({ env: { BLENDER_EXE: working }, timeoutMs: 5_000, killGraceMs: 20 });
      expect(installed).toMatchObject({ state: 'installed', version: '4.5.1' });

      const started = Date.now();
      const timedOut = await probeBlender({ env: { BLENDER_EXE: stuck }, timeoutMs: 2_000, killGraceMs: 100 });
      expect(Date.now() - started).toBeLessThan(6_000);
      expect(timedOut).toMatchObject({ state: 'unsupported', installed: false });
      expect(timedOut.message).toContain('已终止探测');
    },
  );

  it('distinguishes an unusable explicit binary and an unrecognized version', async () => {
    const failed = await probeBlender({
      env: { BLENDER_EXE: '/broken/blender' },
      run: async () => {
        throw new Error('cannot start');
      },
    });
    expect(failed).toMatchObject({ state: 'unsupported', installed: false, supported: false });
    expect(failed.message).toContain('无法启动');

    const unknown = await probeBlender({
      env: { BLENDER_EXE: '/unknown/blender' },
      run: async () => 'unknown output',
    });
    expect(unknown).toMatchObject({ state: 'unsupported', installed: true, supported: false, version: null });
    expect(unknown.extensions).toMatchObject({ installed: true, probe_method: 'none', detected: [] });

    const outdated = await probeBlender({
      env: { BLENDER_EXE: '/old/blender' },
      run: async () => 'Blender 3.6.0',
    });
    expect(outdated).toMatchObject({ state: 'unsupported', installed: true, supported: false, version: '3.6.0' });
    expect(outdated.extensions).toMatchObject({ installed: true, probe_method: 'none', detected: [] });
  });

  it.skipIf(process.platform === 'win32')(
    'force-kills SIGTERM-ignoring extension probes and degrades to unknown extension status',
    async () => {
      const executable = path.join(tempDir(), 'stuck-ext-blender');
      fs.writeFileSync(
        executable,
        [
          '#!/usr/bin/env node',
          'if (process.argv.includes("--version")) { console.log("Blender 4.4.0"); process.exit(0); }',
          'process.on("SIGTERM", () => {});',
          'setInterval(() => {}, 1000);',
        ].join('\n'),
        { mode: 0o755 },
      );

      const started = Date.now();
      const status = await probeBlender({ env: { BLENDER_EXE: executable }, timeoutMs: 700, killGraceMs: 100 });
      expect(Date.now() - started).toBeLessThan(4_500);
      expect(status).toMatchObject({ state: 'installed', installed: true, supported: true, version: '4.4.0' });
      expect(status.extensions).toMatchObject({ installed: true, probe_method: 'none', detected: [] });
    },
  );
});

describe('GET /api/setup/blender', () => {
  it('works without an open project, caches checks, refreshes, and returns all three states', async () => {
    const installed = await probeBlender({ env: { BLENDER_EXE: 'b' }, run: async () => 'Blender 4.5.0' });
    const missing = await probeBlender({
      env: {},
      platform: 'linux',
      exists: () => false,
      run: async () => {
        throw launchError('ENOENT');
      },
    });
    const unsupported = await probeBlender({ env: { BLENDER_EXE: 'b' }, run: async () => 'Blender 3.6.0' });
    const probe = vi
      .fn()
      .mockResolvedValueOnce(installed)
      .mockResolvedValueOnce(missing)
      .mockResolvedValueOnce(unsupported);
    setBlenderStatusProbeForTesting(probe);
    const studio = startStudio({ configPath: path.join(tempDir(), 'projects.json') });

    expect((await studioRequest(studio, 'GET', '/api/setup/blender')).body).toMatchObject({ state: 'installed' });
    expect((await studioRequest(studio, 'GET', '/api/setup/blender')).body).toMatchObject({ state: 'installed' });
    expect(probe).toHaveBeenCalledTimes(1);

    expect((await studioRequest(studio, 'GET', '/api/setup/blender?refresh=1')).body).toMatchObject({
      state: 'missing',
    });
    expect((await studioRequest(studio, 'GET', '/api/setup/blender?refresh=1')).body).toMatchObject({
      state: 'unsupported',
    });
    expect(probe).toHaveBeenCalledTimes(3);
    expect((await studioRequest(studio, 'POST', '/api/setup/blender')).status).toBe(405);
  });

  it('returns a structured error if the probe itself fails', async () => {
    setBlenderStatusProbeForTesting(async () => {
      throw new Error('probe test failure');
    });
    const studio = startStudio({ configPath: path.join(tempDir(), 'projects.json') });
    const response = await studioRequest(studio, 'GET', '/api/setup/blender');
    expect(response.status).toBe(500);
    expect(response.body).toMatchObject({ code: 'blender_probe_failed', message: 'probe test failure' });
  });

  it('exposes detected extensions and official install hints on /api/setup/blender/extensions', async () => {
    const installed = await probeBlender({
      env: { BLENDER_EXE: 'b' },
      run: async () => 'Blender 4.4.0',
      probeExtensions: async () => ({
        installed: true,
        probe_method: 'extension-cli',
        detected: [
          {
            id: 'vrm_format',
            catalog_id: 'vrm',
            name: 'VRM Add-on for Blender',
            version: '2.20.80',
            enabled: true,
            capabilities: ['vrm-avatar', 'spring-bone'],
            license: 'MIT',
            official_url: 'https://extensions.blender.org/add-ons/vrm-format/',
          },
        ],
        missing_recommended: [
          {
            id: 'camera_shakify',
            name: 'Camera Shakify',
            capabilities: ['handheld-camera'],
            license: 'GPL-3.0-or-later',
            license_notice: 'Read-only runtime detection only.',
            official_url: 'https://extensions.blender.org/add-ons/camera-shakify/',
            install_command: 'blender --command extension install camera_shakify',
            summary: 'Handheld camera presets.',
          },
        ],
        capabilities: ['spring-bone', 'vrm-avatar'],
      }),
    });
    const missing = await probeBlender({
      env: {},
      platform: 'linux',
      exists: () => false,
      run: async () => {
        throw launchError('ENOENT');
      },
    });
    setBlenderStatusProbeForTesting(vi.fn().mockResolvedValueOnce(installed).mockResolvedValueOnce(missing));
    const studio = startStudio({ configPath: path.join(tempDir(), 'projects.json') });

    const ext = await studioRequest(studio, 'GET', '/api/setup/blender/extensions');
    expect(ext.status).toBe(200);
    expect(ext.body.probe_method).toBe('extension-cli');
    expect(ext.body.detected[0]).toMatchObject({ catalog_id: 'vrm', version: '2.20.80' });
    expect(ext.body.missing_recommended[0]).toMatchObject({
      id: 'camera_shakify',
      install_command: 'blender --command extension install camera_shakify',
    });

    const refreshed = await studioRequest(studio, 'GET', '/api/setup/blender/extensions?refresh=1');
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.installed).toBe(false);
    expect(refreshed.body.detected).toEqual([]);
    expect(refreshed.body.missing_recommended.length).toBeGreaterThan(0);
    expect((await studioRequest(studio, 'POST', '/api/setup/blender/extensions')).status).toBe(405);
  });
});
