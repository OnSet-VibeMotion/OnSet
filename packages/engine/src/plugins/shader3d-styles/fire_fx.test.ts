import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { assetsBase } from '../../assets';
import * as determinism from '../../determinism';

const temps: string[] = [];
const runtimeFiles = ['fire-shaders.js', 'vfx-shaders.js', 'fire-fx.js'];

afterAll(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function runtimeURL(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-wave12-fire-'));
  temps.push(dir);
  const runtimeDir = path.join(assetsBase(), 'assets', 'runtime');
  const threeURL = pathToFileURL(path.join(runtimeDir, 'three', 'three.module.js')).href;
  for (const file of runtimeFiles) {
    const source = fs
      .readFileSync(path.join(runtimeDir, 'onset-fx', file), 'utf8')
      .replace("from 'three'", `from ${JSON.stringify(threeURL)}`)
      .replace(/from '(\.[^']+)\.js'/g, "from '$1.mjs'");
    fs.writeFileSync(path.join(dir, file.replace(/\.js$/, '.mjs')), source);
  }
  return pathToFileURL(path.join(dir, 'fire-fx.mjs')).href;
}

interface FireState {
  variant: string;
  seed: number;
  timeSeconds: number;
  intensity: number;
  emberCount: number;
}

interface FireMaterial {
  uniforms: Record<string, { value: unknown }>;
}

interface FireRig {
  group: { children: unknown[] };
  materials: FireMaterial[];
  points: { geometry: { getAttribute: (name: string) => { array: Float32Array } } } | null;
  seek: (timeSeconds: number) => FireState;
  reset: () => FireState;
  getState: () => FireState;
  dispose: () => void;
}

interface FireModule {
  FIRE_FX_VARIANTS: readonly string[];
  createFireFx: (options?: Record<string, unknown>) => FireRig;
  createThermalPlume: (options?: Record<string, unknown>) => FireRig;
}

function snapshot(rig: FireRig): unknown {
  return {
    uniforms: rig.materials.map((material) =>
      Object.fromEntries(
        Object.entries(material.uniforms)
          .filter(([name]) => name === 'uTime' || name === 'uSeed')
          .map(([name, uniform]) => [name, uniform.value]),
      ),
    ),
    embers: rig.points ? Array.from(rig.points.geometry.getAttribute('aEmber').array) : null,
  };
}

describe('procedural fire, ember, lava and thermal plume primitives', () => {
  it('is deterministic for every variant under out-of-order frames and seed changes', async () => {
    const mod = (await import(runtimeURL())) as FireModule;
    expect(mod.FIRE_FX_VARIANTS).toEqual(['fire', 'embers', 'exhaust', 'lava']);
    const order = [90, 0, 45, 90, 12];

    for (const variant of mod.FIRE_FX_VARIANTS) {
      const rig = mod.createFireFx({ variant, seed: 2026, intensity: 1.2 });
      const sameSeed = mod.createFireFx({ variant, seed: 2026, intensity: 1.2 });
      const otherSeed = mod.createFireFx({ variant, seed: 9001, intensity: 1.2 });
      const expected = new Map<number, unknown>();
      for (const frame of order) {
        rig.seek(frame / 30);
        const value = snapshot(rig);
        if (expected.has(frame)) expect(value, `${variant} repeated frame ${frame}`).toEqual(expected.get(frame));
        else expected.set(frame, value);
      }
      for (const frame of [0, 45, 90, 12]) {
        rig.seek(frame / 30);
        sameSeed.seek(frame / 30);
        expect(snapshot(rig), `${variant} same-seed replay ${frame}`).toEqual(expected.get(frame));
        expect(snapshot(sameSeed), `${variant} independent instance ${frame}`).toEqual(expected.get(frame));
      }
      rig.seek(1.5);
      otherSeed.seek(1.5);
      expect(snapshot(otherSeed), `${variant} seed must change procedural state`).not.toEqual(snapshot(rig));
      expect(rig.getState().timeSeconds).toBe(1.5);
      rig.reset();
      expect(snapshot(rig)).toEqual(expected.get(0));
      expect(rig.group.children.length).toBeGreaterThan(0);
      if (variant === 'lava') expect(rig.points).toBeNull();
      else expect(rig.points).not.toBeNull();
      rig.dispose();
      sameSeed.dispose();
      otherSeed.dispose();
    }
  });

  it('provides rocket exhaust defaults and bounded deterministic options', async () => {
    const mod = (await import(runtimeURL())) as FireModule;
    const plume = mod.createThermalPlume({ seed: 77, timeSeconds: 2.5 });
    expect(plume.getState()).toEqual({ variant: 'exhaust', seed: 77, timeSeconds: 2.5, intensity: 1, emberCount: 56 });
    plume.seek(-10);
    expect(plume.getState().timeSeconds).toBe(0);
    plume.seek(Number.NaN);
    expect(plume.getState().timeSeconds).toBe(0);
    plume.dispose();

    const embers = mod.createFireFx({ variant: 'embers', emberCount: 1000, seed: -1 });
    expect(embers.getState().emberCount).toBe(256);
    expect(embers.getState().seed).toBe(4294967295);
    const first = embers.points?.geometry.getAttribute('aEmber').array[0];
    expect(first).toBeGreaterThanOrEqual(0);
    expect(first).toBeLessThan(1);
    embers.dispose();
  });

  it('meets static GLSL, shader-ratchet and offline determinism rules', () => {
    const fxDir = path.join(assetsBase(), 'assets', 'runtime', 'onset-fx');
    const report = determinism.checkSceneGlsl(fxDir, { files: runtimeFiles });
    expect(report.ok, JSON.stringify(report.errors)).toBe(true);
    expect(report.shaders_checked).toBeGreaterThanOrEqual(6);

    const ratchet = determinism.checkShaderRatchet();
    expect(ratchet.ok, ratchet.regressions.join('\n')).toBe(true);
    for (const file of ['fire-fx.js', 'fire-shaders.js', 'cinematic-dof.js', 'cinematic-dof-shader.js']) {
      expect(ratchet.countsByFile[`assets/runtime/onset-fx/${file}`] ?? 0).toBe(0);
      const source = fs.readFileSync(path.join(fxDir, file), 'utf8');
      expect(source).not.toMatch(/Math\.random\s*\(/);
      expect(source).not.toMatch(/https?:\/\//);
    }

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-wave12-fire-scan-'));
    temps.push(dir);
    for (const file of [...runtimeFiles, 'cinematic-dof.js', 'cinematic-dof-shader.js']) {
      fs.copyFileSync(path.join(fxDir, file), path.join(dir, file));
    }
    fs.writeFileSync(
      path.join(dir, 'index.html'),
      '<script type="module">import "./fire-fx.js"; import "./cinematic-dof.js";</script>',
    );
    const scan = determinism.scan(dir);
    expect(scan.ok, JSON.stringify(scan.findings)).toBe(true);
  });
});
