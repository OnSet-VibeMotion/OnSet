import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { bakeDualLightmaps, dualLightmapPythonSource, dualLightmapThreeSnippet } from './dual-lightmap-bridge';
import { injectDualLightmapFragment } from './dual-lightmap-script';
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
    expect(script).toContain('mode_set(mode="EDIT")');
    expect(script).toContain('mode_set(mode="OBJECT")');
    expect(script).toContain('use_selected_to_active=False');
    expect(script).toContain('target="IMAGE_TEXTURES"');
    expect(script).toContain('save_mode="INTERNAL"');
    expect(script).toContain('for slot in obj.material_slots');
    expect(script).toContain('__onset-lightmap-uv.json');
    expect(script).toContain('def unique_stems');
    expect(script).not.toContain('save_mainfile');
    expect(snippet).toContain('material.lightMap');
    expect(snippet).toContain('lightMapElectric');
    expect(snippet).toContain('lightMapElectricIntensity');
    expect(snippet).toContain('#include <lights_fragment_maps>');
    expect(snippet).not.toContain('#include <lightmap_fragment>');
    expect(snippet).toContain(injectDualLightmapFragment.toString());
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
            baked: [
              {
                mesh: 'Wall',
                daylight: 'Wall__daylight.png',
                electric: 'Wall__electric.png',
                uv: 'Wall__onset-lightmap-uv.json',
              },
            ],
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
    expect(manifest.meshes).toEqual([
      {
        mesh: 'Wall',
        daylight: 'Wall__daylight.png',
        electric: 'Wall__electric.png',
        uv: 'Wall__onset-lightmap-uv.json',
      },
    ]);
    expect(manifest.available).toBe(true);
  });

  it('injects the electric term into the built-in r187 standard, phong, and lambert shaders', () => {
    const threePath = fileURLToPath(new URL('../../../../assets/runtime/three/three.module.js', import.meta.url));
    const runtime = fs.readFileSync(threePath, 'utf8');
    const markers = [
      '#define LAMBERT\nuniform vec3 diffuse',
      '#define PHONG\nuniform vec3 diffuse',
      '#define STANDARD\n#ifdef PHYSICAL',
    ];
    for (const marker of markers) {
      const at = runtime.indexOf(marker);
      expect(at, marker).toBeGreaterThan(-1);
      const start = runtime.lastIndexOf('`', at);
      const end = runtime.indexOf('`', at);
      const fragment = runtime.slice(start + 1, end);
      expect(fragment).toContain('#include <lights_fragment_maps>');
      expect(fragment).not.toContain('#include <lightmap_fragment>');
      const injected = injectDualLightmapFragment(fragment);
      expect(injected).toContain('uniform sampler2D lightMapElectricMap;');
      expect(injected).toContain('onsetElectricTexel');
      expect(injected).toContain('lightMapElectricIntensity');
      expect(injected.indexOf('onsetElectricTexel')).toBeGreaterThan(
        injected.indexOf('#include <lights_fragment_maps>'),
      );
    }
  });

  it('gives colliding sanitized mesh names distinct lightmap stems', () => {
    const source = dualLightmapPythonSource();
    const start = source.indexOf('def safe_name(');
    const end = source.indexOf('\ndef snapshot_lights(');
    const pythonBin = process.platform === 'win32' ? 'python' : 'python3';
    const proc = spawnSync(
      pythonBin,
      ['-c', `import json\n${source.slice(start, end)}\nprint(json.dumps(unique_stems(["Wall A", "Wall_A"])))`],
      { encoding: 'utf8' },
    );
    expect(proc.status, proc.stderr).toBe(0);
    const stems = JSON.parse(proc.stdout) as Record<string, string>;
    expect(stems['Wall A']).not.toBe(stems.Wall_A);
    expect(new Set(Object.values(stems)).size).toBe(2);
  });
});
