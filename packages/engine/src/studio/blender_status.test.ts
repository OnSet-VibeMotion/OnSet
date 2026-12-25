import './testsupport';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MinimumBlenderVersion, probeBlender, setBlenderStatusProbeForTesting } from './blender_status';
import { startStudio, studioRequest, tempDir } from './testsupport';

const checkedAt = () => new Date('2026-12-24T00:00:00.000Z');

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
        throw new Error('ENOENT');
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
        if (file !== app) throw new Error('ENOENT');
        return 'Blender 4.2.3';
      },
    });
    expect(status).toMatchObject({ state: 'installed', source: 'standard', executable: app, version: '4.2.3' });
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
        if (file !== executable) throw new Error('ENOENT');
        return 'Blender 4.10.0';
      },
    });
    expect(status).toMatchObject({ state: 'installed', source: 'standard', executable, version: '4.10.0' });
  });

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
  });
});

describe('GET /api/setup/blender', () => {
  it('works without an open project, caches checks, refreshes, and returns all three states', async () => {
    const installed = await probeBlender({ env: { BLENDER_EXE: 'b' }, run: async () => 'Blender 4.5.0' });
    const missing = await probeBlender({
      env: {},
      platform: 'linux',
      exists: () => false,
      run: async () => {
        throw new Error('ENOENT');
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
});
