import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assetsBase } from '../../assets';
import { validateVfxSpec } from './vfx_presets';

// biome-ignore lint/suspicious/noExplicitAny: untyped deterministic browser runtime
type Any = any;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-upstream-vfx-'));
let plumeModule: Any;
let vfx: Any;
let THREE: Any;

beforeAll(async () => {
  const runtime = path.join(assetsBase(), 'assets', 'runtime');
  const threeURL = pathToFileURL(path.join(runtime, 'three', 'three.module.js')).href;
  for (const file of ['fire-shaders.js', 'vfx-shaders.js', 'fire-fx.js', 'stack-plume.js', 'vfx-primitives.js']) {
    const source = fs
      .readFileSync(path.join(runtime, 'onset-fx', file), 'utf8')
      .replaceAll('"three"', JSON.stringify(threeURL))
      .replaceAll("'three'", JSON.stringify(threeURL));
    fs.writeFileSync(path.join(temp, file), source);
  }
  THREE = await import(threeURL);
  plumeModule = await import(pathToFileURL(path.join(temp, 'stack-plume.js')).href);
  vfx = await import(pathToFileURL(path.join(temp, 'vfx-primitives.js')).href);
});

afterAll(() => fs.rmSync(temp, { recursive: true, force: true }));

function plumeSnapshot(plume: Any) {
  return plume.rigs.map((rig: Any) => ({
    state: rig.getState(),
    time: rig.materials[0].uniforms.uTime.value,
    seed: rig.materials[0].uniforms.uSeed.value,
    wind: rig.materials[0].uniforms.uWind.value.toArray(),
    core: rig.materials[0].uniforms.uCore.value.getHexString(),
    body: rig.materials[0].uniforms.uBody.value.getHexString(),
    embers: rig.points,
  }));
}

describe('FireyJS PR #3 deterministic long-stack plumes', () => {
  it('supports chimney, ship, factory and locomotive stacks without sparks or a bright flame core', () => {
    const plume = plumeModule.createStackPlume({
      kind: 'coal',
      seed: 42,
      stacks: [
        { position: [0, 3, 0], width: 2, heading: 0 },
        { position: [4, 2, 1], width: 1.2, heading: Math.PI / 2 },
      ],
    });
    expect(plumeModule.stackKinds).toEqual(['coal', 'oil', 'steam']);
    expect(plume.getState()).toMatchObject({ kind: 'coal', seed: 42, stackCount: 2, timeSeconds: 0 });
    expect(plume.group.name).toBe('onset_stack_plume_coal');
    for (const rig of plume.rigs) {
      expect(rig.points).toBeNull();
      expect(rig.getState().emberCount).toBe(0);
      expect(rig.materials[0].uniforms.uKind.value).toBe(2);
      expect(rig.materials[0].uniforms.uCore.value.getHexString()).toBe(
        rig.materials[0].uniforms.uBody.value.getHexString(),
      );
      expect(rig.group.userData.stack.height).toBeGreaterThanOrEqual(20);
    }
    plume.seek(12);
    const expected = plumeSnapshot(plume);
    plume.seek(0);
    plume.seek(30);
    plume.seek(12);
    expect(plumeSnapshot(plume)).toEqual(expected);
    plume.set({ wind: [4, 0, -2], density: 0.6 });
    expect(plume.getState()).toMatchObject({ density: 0.6, wind: [4, 0, -2] });
    expect(plume.materials[0].uniforms.uWind.value.toArray()).toEqual([0.14, -0.07]);
    plume.dispose();
  });

  it('provides oil and warm-steam variants with absolute-time seeking and no ember override', () => {
    for (const kind of ['oil', 'warm-steam']) {
      const plume = plumeModule.createStackPlume({ kind, emberCount: 200, timeSeconds: 2 });
      expect(plume.getState().kind).toBe(kind === 'warm-steam' ? 'steam' : kind);
      expect(plume.getState().timeSeconds).toBe(2);
      expect(plume.materials[0].uniforms.uCore.value.getHexString()).toBe(
        plume.materials[0].uniforms.uBody.value.getHexString(),
      );
      expect(plume.rigs[0].points).toBeNull();
      if (kind === 'warm-steam') expect(plume.materials[0].uniforms.uSteam.value).toBe(1);
      plume.reset();
      expect(plume.getState().timeSeconds).toBe(0);
      plume.dispose();
    }
    const shader = fs.readFileSync(path.join(assetsBase(), 'assets', 'runtime', 'onset-fx', 'fire-shaders.js'), 'utf8');
    expect(shader).toContain('if (uKind < 1.5) color = mix(color, uCore');
  });

  it('preserves black tints, intensity clamps, and public rig state through updates', () => {
    for (const tint of [0, '#000000']) {
      const plume = plumeModule.createStackPlume({ tint });
      expect(plume.materials[0].uniforms.uEdge.value.getHex()).toBe(0);
      plume.set({ density: 0.6 });
      expect(plume.materials[0].uniforms.uIntensity.value).toBe(0.6);
      expect(plume.rigs[0].getState().intensity).toBe(0.6);
      expect(plume.rigs[0].seek(2).intensity).toBe(0.6);
      plume.dispose();
    }
    const clamped = plumeModule.createStackPlume({ density: 2, stacks: [{ strength: 3 }] });
    expect(clamped.materials[0].uniforms.uIntensity.value).toBe(4);
    clamped.set({});
    expect(clamped.materials[0].uniforms.uIntensity.value).toBe(4);
    clamped.set({ wind: [2, 0, 3] });
    expect(clamped.materials[0].uniforms.uIntensity.value).toBe(4);
    expect(clamped.rigs[0].getState().intensity).toBe(4);
    clamped.dispose();
  });

  it('uses a Three camera only for deterministic back-to-front stack ordering', () => {
    const plume = plumeModule.createStackPlume({
      stacks: [{ position: [0, 0, 0] }, { position: [0, 0, -10] }],
    });
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 0, 5);
    camera.updateMatrixWorld(true);
    plume.update(1, camera);
    expect(plume.group.children.map((child: Any) => child.userData.stack.index)).toEqual([1, 0]);
    plume.dispose();
  });
});

describe('Eteru v2026.12.24 sound cues and full-frame flash guard', () => {
  it('trims and preserves soundCue through schema validation and primitive metadata', () => {
    const spec = validateVfxSpec({ kind: 'energy-ring', soundCue: '  impact-ring  ' });
    expect(spec.soundCue).toBe('impact-ring');
    expect(() => validateVfxSpec({ kind: 'energy-ring', soundCue: '  ' })).toThrow(/soundCue/);
    const primitive = vfx.createVfxPrimitive(spec);
    expect(primitive.soundCue).toBe('impact-ring');
    expect(primitive.spec.soundCue).toBe('impact-ring');
    expect(primitive.group.userData.soundCue).toBe('impact-ring');
    expect(vfx.normalizeVfxSpec({ soundCue: '  whoosh ' }).soundCue).toBe('whoosh');
    expect(vfx.normalizeVfxSpec({ soundCue: ' ' }).soundCue).toBeUndefined();
    primitive.dispose();
  });

  it('blocks strictly above 98% near-white coverage, including RGBA frame input', () => {
    expect(vfx.FULL_FRAME_WHITE_FLASH_LIMIT).toBe(0.98);
    expect(vfx.guardFullFrameWhiteFlash(0.98)).toMatchObject({ ok: true, blocked: false, intensityScale: 1 });
    expect(vfx.guardFullFrameWhiteFlash(0.980001)).toMatchObject({ ok: false, blocked: true, intensityScale: 0 });
    const pixels = new Uint8Array(100 * 4);
    for (let i = 0; i < 100; i++) {
      pixels[i * 4 + 3] = 255;
      if (i < 99) pixels.set([255, 255, 255], i * 4);
    }
    expect(vfx.guardFullFrameWhiteFlash(pixels).whiteCoverage).toBe(0.99);
    expect(vfx.guardFullFrameWhiteFlash(pixels).blocked).toBe(true);
    pixels.set([0, 0, 0], 98 * 4);
    expect(vfx.guardFullFrameWhiteFlash(pixels).whiteCoverage).toBe(0.98);
    expect(vfx.guardFullFrameWhiteFlash(pixels).blocked).toBe(false);
    const transparent = new Uint8Array(100 * 4);
    for (let i = 0; i < 97; i++) transparent.set([255, 255, 255, 255], i * 4);
    expect(vfx.guardFullFrameWhiteFlash(transparent)).toMatchObject({ whiteCoverage: 1, blocked: true });
    expect(vfx.guardFullFrameWhiteFlash(new Uint8Array(16))).toMatchObject({ whiteCoverage: 0, blocked: false });
  });
});
