import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assetsBase } from '../assets';

// biome-ignore lint/suspicious/noExplicitAny: untyped browser runtime modules
type Any = any;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-three-live-'));
let THREE: Any;
let sidecar: Any;
let config: Any;
let materials: Any;
let ibl: Any;

beforeAll(async () => {
  const runtime = path.join(assetsBase(), 'assets', 'runtime');
  const threeURL = pathToFileURL(path.join(runtime, 'three', 'three.module.js')).href;
  for (const file of ['ibl-studio.js', 'studio-config.js']) {
    const source = fs
      .readFileSync(path.join(runtime, 'stage', file), 'utf8')
      .replaceAll('"three"', JSON.stringify(threeURL))
      .replaceAll("'three'", JSON.stringify(threeURL));
    fs.writeFileSync(path.join(temp, file), source);
  }
  for (const file of ['studio-sidecar.js', 'daylight-materials.js']) {
    fs.copyFileSync(path.join(runtime, 'stage', file), path.join(temp, file));
  }
  THREE = await import(threeURL);
  const load = (file: string) => import(pathToFileURL(path.join(temp, file)).href);
  [sidecar, config, materials, ibl] = await Promise.all([
    load('studio-sidecar.js'),
    load('studio-config.js'),
    load('daylight-materials.js'),
    load('ibl-studio.js'),
  ]);
});

afterAll(() => fs.rmSync(temp, { recursive: true, force: true }));

describe('Three-Live studio sidecar PR #475', () => {
  it('derives only model/script sibling URLs and never directory or opaque-URL probes', () => {
    expect(sidecar.deriveSidecarUrl('/models/arena.glb')).toBe('/models/arena.studio.json');
    expect(sidecar.deriveSidecarUrl('https://example.test/a.scene.gltf?q=1#view')).toBe(
      'https://example.test/a.scene.studio.json',
    );
    expect(sidecar.deriveSidecarUrl('./stage.mjs')).toBe('./stage.studio.json');
    expect(sidecar.deriveSidecarUrl('https://arena.glb/models/hero.glb')).toBe(
      'https://arena.glb/models/hero.studio.json',
    );
    for (const value of [
      'https://arena.glb',
      '//arena.glb',
      '/models/',
      '/models/arena',
      'blob:https://example.test/id',
      'data:text/plain,x',
      'ftp://x/a.glb',
    ]) {
      expect(sidecar.deriveSidecarUrl(value)).toBeNull();
    }
  });

  it('parses bounded JSON and keeps display state without executable or credential fields', () => {
    const parsed = sidecar.parseStudioSidecar(
      JSON.stringify({
        title: 'Arena',
        camera: { orbit: [1, 2, 3], target: [0, 1, 0], eval: 'alert(1)' },
        viewer: {
          renderer: 'webgl2',
          shadowIntensity: 0,
          timeOfDay: 'dusk',
          token: 'secret',
          solar: { latitude: 31.2, longitude: '121.5', northYawDeg: 10, command: 'run' },
        },
        entry: './payload.js',
        watch: true,
        __proto__: { polluted: true },
      }),
    );
    expect(parsed).toEqual({
      title: 'Arena',
      camera: { orbit: [1, 2, 3], target: [0, 1, 0] },
      viewer: {
        renderer: 'webgl2',
        shadowIntensity: 0,
        timeOfDay: 'dusk',
        solar: { latitude: 31.2, longitude: 121.5, northYawDeg: 10 },
      },
    });
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    expect(() => sidecar.parseStudioSidecar('{')).toThrow();
    expect(() => sidecar.parseStudioSidecar(`"${'x'.repeat(sidecar.STUDIO_SIDECAR_MAX_BYTES + 1)}"`)).toThrow(/64 KB/);
    expect(() => sidecar.parseStudioSidecar(`"${'é'.repeat(40000)}"`)).toThrow(/64 KB/);
  });
});

describe('Three-Live daylight and Web defaults PRs #476/#477/#478', () => {
  it('provides exactly six named solar presets and numeric-slider resolution', () => {
    expect(config.SOLAR_LIGHTING_PRESETS.map((item: Any) => item.id)).toEqual([
      'dawn',
      'sunrise',
      'noon',
      'sunset',
      'dusk',
      'night',
    ]);
    expect(config.DAYLIGHT_PRESETS).toBe(config.SOLAR_LIGHTING_PRESETS);
    expect(config.resolveSolarMood('sunset')).toMatchObject({ hour: 18.25, iblPreset: 'golden-hour' });
    expect(config.resolveSolarMood(13.5)).toMatchObject({ id: null, hour: 13.5, timeOfDay: '13.5' });
    expect(config.resolveSolarMood(99).hour).toBe(24);
    expect(() => config.resolveSolarMood('morning')).toThrow(/Unknown solar/);
  });

  it('defaults deferred Web shadows to 0.82 while preserving explicit opt-outs', () => {
    expect(config.resolveWebShadowDefaults()).toEqual({ shadowIntensity: 0.82 });
    expect(config.resolveWebShadowDefaults({}, { includeHeavy: false })).toEqual({});
    expect(config.resolveWebShadowDefaults({ shadowIntensity: 0 })).toEqual({ shadowIntensity: 0 });
    expect(config.resolveWebShadowDefaults({ shadowMaps: 'off' })).toEqual({ shadowMaps: 'off' });
    const renderer = { shadowMap: { enabled: true } };
    const light = new THREE.DirectionalLight();
    expect(config.applyWebShadowDefaults(renderer, {}, {}, light)).toEqual({ shadowIntensity: 0.82 });
    expect(renderer.shadowMap).toEqual({ enabled: true });
    expect(light.shadow.intensity).toBe(0.82);
    config.applyWebShadowDefaults(renderer, { shadowIntensity: 0.3 }, {}, light);
    expect(light.shadow.intensity).toBe(0.3);
    expect(renderer.shadowMap.enabled).toBe(true);
    config.applyWebShadowDefaults(renderer, { shadowIntensity: 0 }, {}, light);
    expect(renderer.shadowMap.enabled).toBe(false);
    expect(light.shadow.intensity).toBe(0);
  });

  it('skips glass attenuation for opaque metal without changing its environment intensity', () => {
    const metal = { metalness: 0.9, roughness: 0.05, transparent: false, envMapIntensity: 1.7 };
    expect(materials.glassEnvAttenuation(metal)).toMatchObject({
      skipped: true,
      reason: 'opaque-metallic',
      envMapIntensity: 1.7,
    });
    expect(materials.applyGlassEnvAttenuation(metal, { scale: 0.1 }).multiplier).toBe(1);
    expect(metal.envMapIntensity).toBe(1.7);
    const glass = { metalness: 0, roughness: 0.05, transmission: 1, transparent: true, envMapIntensity: 2 };
    const adjusted = materials.applyGlassEnvAttenuation(glass, { scale: 0.5 });
    expect(adjusted.skipped).toBe(false);
    expect(glass.envMapIntensity).toBeCloseTo(0.47, 10);
    expect(materials.daylightMetalEnvironmentIntensity(2, 1)).toBe(2);
  });

  it('restores the live rig shadow switch in either disposal order', () => {
    for (const options of [{ shadowMaps: 'off' }, { shadowIntensity: 0 }]) {
      for (const innerFirst of [true, false]) {
        const scene = new THREE.Scene();
        const renderer = { shadowMap: { enabled: true }, toneMappingExposure: 1 };
        const textures: Any[] = [];
        const make = (rigOptions = {}) => {
          const target = { texture: new THREE.Texture(), dispose() {} };
          textures.push(target.texture);
          return ibl.applyIBLStudio(renderer, scene, {
            ...rigOptions,
            pmremFactory: () => ({ fromScene: () => target, dispose() {} }),
          });
        };
        const outer = make();
        const inner = make(options);
        expect(renderer.shadowMap.enabled).toBe(false);
        if (innerFirst) {
          inner.dispose();
          expect(renderer.shadowMap.enabled).toBe(true);
          outer.dispose();
          expect(renderer.shadowMap.enabled).toBe(true);
        } else {
          outer.dispose();
          expect(renderer.shadowMap.enabled).toBe(false);
          inner.dispose();
          expect(renderer.shadowMap.enabled).toBe(true);
        }
        for (const texture of textures) texture.dispose();
      }
    }
  });

  it('connects the deferred default to the actual IBL key light', () => {
    const scene = new THREE.Scene();
    const renderer = { shadowMap: { enabled: false, intensity: 1 }, toneMappingExposure: 1 };
    const target = { texture: new THREE.Texture(), dispose() {} };
    const rig = ibl.applyIBLStudio(renderer, scene, {
      pmremFactory: () => ({ fromScene: () => target, dispose() {} }),
    });
    expect(rig.lights.key.castShadow).toBe(true);
    expect(rig.lights.key.shadow.intensity).toBe(0.82);
    expect(renderer.shadowMap.enabled).toBe(true);
    rig.dispose();
    target.texture.dispose();
  });
});
