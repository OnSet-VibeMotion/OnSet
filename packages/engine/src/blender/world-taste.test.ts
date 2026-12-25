import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { assetsBase } from '../assets';

const file = path.join(assetsBase(), 'assets', 'runtime', 'world-taste.js');
const source = fs.readFileSync(file, 'utf8');

async function runtime() {
  return import(pathToFileURL(file).href);
}

class Vector3 {
  constructor(
    public x = 0,
    public y = 0,
    public z = 0,
  ) {}
  copy(other: Vector3) {
    this.x = other.x;
    this.y = other.y;
    this.z = other.z;
    return this;
  }
  set(x: number, y: number, z: number) {
    this.x = x;
    this.y = y;
    this.z = z;
    return this;
  }
}
class Quaternion {
  constructor(
    public x = 0,
    public y = 0,
    public z = 0,
    public w = 1,
  ) {}
  set(x: number, y: number, z: number, w: number) {
    this.x = x;
    this.y = y;
    this.z = z;
    this.w = w;
    return this;
  }
  toArray() {
    return [this.x, this.y, this.z, this.w];
  }
}
class DirectionalLight {
  position = new Vector3();
  constructor(
    public color: string,
    public intensity: number,
  ) {}
}
const THREE = {
  Vector3,
  DirectionalLight,
  Color: class {
    constructor(public value: string) {}
  },
  FogExp2: class {
    constructor(
      public color: string,
      public density: number,
    ) {}
  },
};

function sceneFixture() {
  const original = { name: 'original-child' };
  const children: unknown[] = [original];
  const scene = {
    background: 'old',
    fog: 'old-fog',
    add(item: unknown) {
      children.push(item);
    },
    remove(item: unknown) {
      children.splice(children.indexOf(item), 1);
    },
  };
  const renderer = { toneMappingExposure: 1 };
  const camera = {
    position: new Vector3(1, 2, 3),
    quaternion: new Quaternion(1, 2, 3, 4),
    fov: 50,
    lookAt(..._args: number[]) {
      this.quaternion.set(9, 9, 9, 9);
    },
    updateProjectionMatrix: () => {},
  };
  return { original, children, scene, renderer, camera };
}

describe('offline world-taste runtime', () => {
  it('ships twenty unique validated presets using only Wave 14 IBL ids', async () => {
    const mod = await runtime();
    const presets = mod.listWorldTastePresets();
    const ibl = new Set([
      'studio-softbox',
      'golden-hour',
      'blue-hour',
      'overcast-diffused',
      'dramatic-rim',
      'museum-gallery',
      'neon-noir',
    ]);
    expect(presets).toHaveLength(20);
    expect(new Set(presets.map((item: { id: string }) => item.id)).size).toBe(20);
    for (const item of presets) {
      expect(ibl.has(item.ibl)).toBe(true);
      expect(item.camera.position).toHaveLength(3);
      expect(item.key[1]).toBeGreaterThan(0);
      expect(mod.worldTasteReferenceFrame(item.id).preset).toBe(item.id);
    }
    expect(() => mod.getWorldTastePreset('missing')).toThrow('未知');
  });

  it('has no imports, remote URLs, random source, or bundled Three.js', () => {
    expect(source).not.toMatch(/^\s*import\s/m);
    expect(source).not.toContain('https://');
    expect(source).not.toContain('Math.random');
    expect(source).not.toContain('fetch(');
    expect(source.length).toBeLessThan(30_000);
  });

  it('applies deterministic lights through injected THREE and restores scene state', async () => {
    const { applyWorldTaste } = await runtime();
    const children: unknown[] = [];
    const scene = {
      background: 'old',
      fog: 'old-fog',
      environmentIntensity: 1,
      add(item: unknown) {
        children.push(item);
      },
      remove(item: unknown) {
        children.splice(children.indexOf(item), 1);
      },
    };
    const renderer = { toneMappingExposure: 1 };
    let iblDisposed = false;
    const camera = {
      position: new Vector3(1, 2, 3),
      quaternion: new Quaternion(1, 2, 3, 4),
      fov: 50,
      lookAt(..._args: number[]) {
        this.quaternion.set(9, 9, 9, 9);
      },
      updateProjectionMatrix: () => {},
    };
    const first = applyWorldTaste({
      THREE,
      scene,
      camera,
      renderer,
      preset: 'neon-rain-alley',
      hooks: {
        applyIBL: () => ({
          dispose: () => {
            iblDisposed = true;
          },
        }),
      },
    });
    expect(children).toHaveLength(3);
    expect(renderer.toneMappingExposure).toBe(0.84);
    expect(camera.position.x).toBe(4);
    first.dispose();
    first.dispose();
    expect(children).toHaveLength(0);
    expect(scene.background).toBe('old');
    expect(scene.fog).toBe('old-fog');
    expect(renderer.toneMappingExposure).toBe(1);
    expect(iblDisposed).toBe(true);
    expect(camera.position).toMatchObject({ x: 1, y: 2, z: 3 });
    expect(camera.quaternion.toArray()).toEqual([1, 2, 3, 4]);
    expect(camera.fov).toBe(50);
  });

  it('freezes nested light and fog arrays across preset and hook access', async () => {
    const mod = await runtime();
    const preset = mod.getWorldTastePreset('paper-archive');
    const names = ['fog', 'key', 'fill', 'rim'];
    const original = Object.fromEntries(names.map((name) => [name, [...preset[name]]]));
    for (const name of names) expect(Object.isFrozen(preset[name])).toBe(true);
    expect(() => {
      preset.key[1] = 0;
    }).toThrow(TypeError);
    let applied: any;
    mod.applyWorldTaste({
      scene: {},
      preset: 'paper-archive',
      hooks: {
        apply: ({ preset: value }: { preset: unknown }) => {
          applied = value;
          return { dispose: () => {} };
        },
      },
    });
    for (const name of names) expect(applied[name]).toEqual(original[name]);
  });

  it('keeps the active preset when old handles dispose and restores in either order', async () => {
    const { applyWorldTaste } = await runtime();
    for (const order of [
      ['first', 'second'],
      ['second', 'first'],
    ] as const) {
      const { original, children, scene, renderer, camera } = sceneFixture();
      const first = applyWorldTaste({ THREE, scene, renderer, camera, preset: 'neon-rain-alley' });
      const second = applyWorldTaste({ THREE, scene, renderer, camera, preset: 'soft-cell-animation' });
      const activeBackground = scene.background;
      const activeFog = scene.fog;
      expect(renderer.toneMappingExposure).toBe(1.05);
      expect(children).toHaveLength(7);
      if (order[0] === 'first') {
        first.dispose();
        expect(renderer.toneMappingExposure).toBe(1.05);
        expect(scene.background).toBe(activeBackground);
        expect(scene.fog).toBe(activeFog);
        expect(camera.position.x).toBe(6);
        expect(children).toHaveLength(4);
        second.dispose();
      } else {
        second.dispose();
        expect(renderer.toneMappingExposure).toBe(0.84);
        expect(camera.position.x).toBe(4);
        expect(children).toHaveLength(4);
        first.dispose();
      }
      expect(children).toEqual([original]);
      expect(scene.background).toBe('old');
      expect(scene.fog).toBe('old-fog');
      expect(renderer.toneMappingExposure).toBe(1);
      expect(camera.position).toMatchObject({ x: 1, y: 2, z: 3 });
      expect(camera.quaternion.toArray()).toEqual([1, 2, 3, 4]);
      expect(camera.fov).toBe(50);
    }
  });

  it('restores local state and rethrows when IBL disposal fails', async () => {
    const { applyWorldTaste } = await runtime();
    const { original, children, scene, renderer, camera } = sceneFixture();
    const failure = new Error('IBL disposal failed');
    const handle = applyWorldTaste({
      THREE,
      scene,
      renderer,
      camera,
      preset: 'neon-rain-alley',
      hooks: {
        applyIBL: () => ({
          dispose: () => {
            throw failure;
          },
        }),
      },
    });
    expect(() => handle.dispose()).toThrow(failure);
    expect(() => handle.dispose()).not.toThrow();
    expect(children).toEqual([original]);
    expect(scene.background).toBe('old');
    expect(scene.fog).toBe('old-fog');
    expect(renderer.toneMappingExposure).toBe(1);
    expect(camera.position).toMatchObject({ x: 1, y: 2, z: 3 });
    expect(camera.quaternion.toArray()).toEqual([1, 2, 3, 4]);
    expect(camera.fov).toBe(50);
  });

  it('rolls back every mutation when IBL fails and permits a clean retry', async () => {
    const { applyWorldTaste } = await runtime();
    const original = { name: 'original-child' };
    const children: unknown[] = [original];
    const scene = {
      background: 'old',
      fog: 'old-fog',
      add(item: unknown) {
        children.push(item);
      },
      remove(item: unknown) {
        children.splice(children.indexOf(item), 1);
      },
    };
    const renderer = { toneMappingExposure: 1 };
    const camera = {
      position: new Vector3(1, 2, 3),
      quaternion: new Quaternion(1, 2, 3, 4),
      fov: 50,
      lookAt(..._args: number[]) {
        this.quaternion.set(9, 9, 9, 9);
      },
      updateProjectionMatrix: () => {},
    };
    const failure = new Error('PMREM failed');
    let caught: unknown;
    try {
      applyWorldTaste({
        THREE,
        scene,
        camera,
        renderer,
        preset: 'neon-rain-alley',
        hooks: {
          applyIBL: () => {
            throw failure;
          },
        },
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(failure);
    expect(children).toEqual([original]);
    expect(scene.background).toBe('old');
    expect(scene.fog).toBe('old-fog');
    expect(renderer.toneMappingExposure).toBe(1);
    expect(camera.position).toMatchObject({ x: 1, y: 2, z: 3 });
    expect(camera.quaternion.toArray()).toEqual([1, 2, 3, 4]);
    expect(camera.fov).toBe(50);

    const retry = applyWorldTaste({
      THREE,
      scene,
      camera,
      renderer,
      preset: 'neon-rain-alley',
      hooks: { applyIBL: () => ({ dispose: () => {} }) },
    });
    expect(children).toHaveLength(4);
    retry.dispose();
    expect(children).toEqual([original]);
    expect(scene.background).toBe('old');
    expect(camera.position).toMatchObject({ x: 1, y: 2, z: 3 });
  });

  it('supports dependency-free host hooks and serializable references', async () => {
    const { applyWorldTaste } = await runtime();
    let received = '';
    const handle = applyWorldTaste({
      scene: {},
      preset: 'paper-archive',
      hooks: {
        apply: ({ reference }: { reference: { ibl: string } }) => {
          received = reference.ibl;
          return { dispose: () => {} };
        },
      },
    });
    expect(received).toBe('museum-gallery');
    expect(handle).toHaveProperty('dispose');
  });
});
