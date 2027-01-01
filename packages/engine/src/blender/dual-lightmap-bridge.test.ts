import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bakeDualLightmaps, dualLightmapPythonSource, dualLightmapThreeSnippet } from './dual-lightmap-bridge';
import type { RunBlenderOptions } from './runner';

const dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-lightmap-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('dual lightmap bake bridge', () => {
  it('ships a daylight/electric script and a Three.js lightMap mix', () => {
    const script = dualLightmapPythonSource();
    const snippet = dualLightmapThreeSnippet();
    expect(script).toContain('daylight');
    expect(script).toContain('electric');
    expect(script).toContain('type="DIFFUSE"');
    expect(script).not.toContain('save_mainfile');
    expect(snippet).toContain('material.lightMap');
    expect(snippet).toContain('lightMapElectric');
    expect(snippet).toContain('lightMapElectricIntensity');
  });

  it('writes the manifest contract on dry-run without calling Blender', async () => {
    const root = tempDir();
    const blend = path.join(root, 'room.blend');
    const out = path.join(root, 'lightmaps');
    fs.writeFileSync(blend, 'blend-bytes');
    let called = false;
    const manifest = await bakeDualLightmaps({
      blend,
      out,
      resolution: 512,
      dryRun: true,
      runner: async () => {
        called = true;
        throw new Error('dry-run must not launch Blender');
      },
    });
    expect(called).toBe(false);
    expect(manifest.channels).toEqual({ lightMap: 'daylight', lightMapElectric: 'electric' });
    const written = JSON.parse(fs.readFileSync(manifest.manifestPath, 'utf8'));
    expect(written).toMatchObject({ kind: 'onset-dual-lightmap', dry_run: true, resolution: 512 });
    expect(fs.readFileSync(path.join(out, 'three-lightmap-snippet.js'), 'utf8')).toContain('lightMapElectric');
    expect(fs.readFileSync(path.join(out, 'dual-lightmap-bake.py'), 'utf8')).toContain('OnsetLightmap');
  });

  it('bakes with --disable-autoexec and keeps the blend bytes', async () => {
    const root = tempDir();
    const blend = path.join(root, 'room.blend');
    const out = path.join(root, 'lightmaps');
    fs.writeFileSync(blend, 'blend-bytes');
    let seen: RunBlenderOptions | undefined;
    const manifest = await bakeDualLightmaps({
      blend,
      out,
      runner: async (options) => {
        seen = options;
        return {
          ok: true,
          code: 0,
          data: {
            ok: true,
            daylightLights: ['Sun'],
            electricLights: ['DeskLamp'],
            baked: [{ mesh: 'Wall', daylight: 'Wall__daylight.png', electric: 'Wall__electric.png' }],
          },
          stdout: '',
          stderr: '',
          executable: '/mock/blender',
        };
      },
    });
    expect(seen?.disableAutoexec).toBe(true);
    expect(seen?.args).toEqual(['--out', out, '--resolution', '1024', '--margin', '4']);
    expect(fs.readFileSync(blend, 'utf8')).toBe('blend-bytes');
    expect(manifest.meshes).toEqual([{ mesh: 'Wall', daylight: 'Wall__daylight.png', electric: 'Wall__electric.png' }]);
    expect(manifest.available).toBe(true);
  });
});
