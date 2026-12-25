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

function runtimeURL(entry = 'fire-fx'): string {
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
  return pathToFileURL(path.join(dir, `${entry}.mjs`)).href;
}

interface FireState {
  variant: string;
  seed: number;
  timeSeconds: number;
  intensity: number;
  emberCount: number;
}

interface FireMaterial {
  depthTest: boolean;
  uniforms: Record<string, { value: unknown }>;
}

interface FireRig {
  group: { children: unknown[]; updateMatrixWorld: (force?: boolean) => void };
  mesh: {
    material: FireMaterial;
    onBeforeRender: (renderer: unknown, scene: unknown, camera: unknown) => void;
  };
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
    expect(mod.FIRE_FX_VARIANTS).toEqual(['fire', 'embers', 'exhaust', 'lava', 'coal', 'oil', 'steam']);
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
      if (['lava', 'coal', 'oil', 'steam'].includes(variant)) expect(rig.points).toBeNull();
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

  it('copies scene depth with local rays and restores viewport state on every path', async () => {
    const mod = (await import(runtimeURL())) as FireModule;
    const rig = mod.createFireFx({ variant: 'fire', seed: 5, size: [2, 2, 2] });
    rig.group.updateMatrixWorld(true);
    const sourceTarget = { width: 640, height: 360 };
    const bindings = { read: sourceTarget as unknown, draw: sourceTarget as unknown };
    const blits: unknown[][] = [];
    const targetCalls: unknown[][] = [];
    const expectedViewport = { x: 320, y: 0, z: 320, w: 360 };
    const expectedScissor = { x: 340, y: 20, z: 260, w: 300 };
    const viewport = { ...expectedViewport };
    const pixelViewport = { ...expectedViewport };
    const scissor = { ...expectedScissor };
    let scissorTest = true;
    let activeTarget: unknown = sourceTarget;
    const gl = {
      READ_FRAMEBUFFER_BINDING: 1,
      DRAW_FRAMEBUFFER_BINDING: 2,
      DEPTH_BUFFER_BIT: 256,
      NEAREST: 9728,
      getParameter: (key: number) => (key === 1 ? bindings.read : bindings.draw),
      bindFramebuffer: (target: number, value: unknown) => {
        if (target === 1) bindings.read = value;
        else bindings.draw = value;
      },
      blitFramebuffer: (...args: unknown[]) => blits.push(args),
    };
    const renderer = {
      getContext: () => gl,
      getRenderTarget: () => activeTarget,
      getActiveCubeFace: () => 2,
      getActiveMipmapLevel: () => 1,
      getDrawingBufferSize: (size: { x: number; y: number }) => {
        size.x = 640;
        size.y = 360;
      },
      getViewport: (target: object) => Object.assign(target, viewport),
      getCurrentViewport: (target: object) => Object.assign(target, pixelViewport),
      getScissor: (target: object) => Object.assign(target, scissor),
      getScissorTest: () => scissorTest,
      setViewport: (value: object) => {
        Object.assign(viewport, value);
        Object.assign(pixelViewport, value);
      },
      setScissor: (value: object) => Object.assign(scissor, value),
      setScissorTest: (value: boolean) => {
        scissorTest = value;
      },
      setRenderTarget: (...args: unknown[]) => {
        targetCalls.push(args);
        activeTarget = args[0];
        bindings.read = args[0];
        bindings.draw = args[0];
        const target = args[0] as { width: number; height: number } | null;
        const full = { x: 0, y: 0, z: target?.width || 640, w: target?.height || 360 };
        Object.assign(viewport, full);
        Object.assign(pixelViewport, full);
        Object.assign(scissor, full);
        scissorTest = false;
      },
    };
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const camera = {
      isOrthographicCamera: true,
      matrixWorld: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 3, 5, 1] },
      projectionMatrixInverse: { elements: identity },
      getWorldPosition: (target: { set: (x: number, y: number, z: number) => unknown }) => target.set(2, 3, 5),
      getWorldDirection: (target: { set: (x: number, y: number, z: number) => unknown }) => target.set(0, 0, -1),
    };
    const expectStateRestored = () => {
      expect(activeTarget).toBe(sourceTarget);
      expect(viewport).toEqual(expectedViewport);
      expect(scissor).toEqual(expectedScissor);
      expect(scissorTest).toBe(true);
      expect(bindings.read).toBe(sourceTarget);
    };

    expect(rig.mesh.material.depthTest).toBe(false);
    rig.mesh.onBeforeRender(renderer, {}, camera);
    const uniforms = rig.mesh.material.uniforms;
    expect(uniforms.uOrthographic.value).toBe(1);
    expect(uniforms.uCameraLocal.value).toMatchObject({ x: 2, y: 2, z: 5 });
    expect(uniforms.uRayDirectionLocal.value).toMatchObject({ x: 0, y: 0, z: -1 });
    expect(uniforms.uHasSceneDepth.value).toBe(1);
    expect(uniforms.uDepthResolution.value).toMatchObject({ x: 640, y: 360 });
    expect(uniforms.uViewport.value).toMatchObject(expectedViewport);
    expect(uniforms.tSceneDepth.value).not.toBeNull();
    expect(rig.mesh.material.depthTest).toBe(false);
    expect(blits).toHaveLength(1);
    expect(blits[0]?.slice(-2)).toEqual([gl.DEPTH_BUFFER_BIT, gl.NEAREST]);
    expectStateRestored();
    expect(targetCalls[targetCalls.length - 1]).toEqual([sourceTarget, 2, 1]);

    camera.isOrthographicCamera = false;
    rig.mesh.onBeforeRender(renderer, {}, camera);
    expect(uniforms.uOrthographic.value).toBe(0);
    expect(uniforms.uCameraLocal.value).toMatchObject({ x: 2, y: 2, z: 5 });
    expect(blits).toHaveLength(2);
    expectStateRestored();

    gl.blitFramebuffer = () => {
      throw new Error('depth blit failed');
    };
    expect(() => rig.mesh.onBeforeRender(renderer, {}, camera)).toThrow('depth blit failed');
    expectStateRestored();
    rig.dispose();

    const shaders = (await import(runtimeURL('fire-shaders'))) as { FIRE_VOLUME_FRAG: string };
    expect(shaders.FIRE_VOLUME_FRAG).toContain('vFireLocal - ray * 4.0');
    expect(shaders.FIRE_VOLUME_FRAG).toContain('(gl_FragCoord.xy - uViewport.xy) / max(uViewport.zw, vec2(1.0))');
    expect(shaders.FIRE_VOLUME_FRAG).toContain('uProjectionInverse * vec4(viewportUv * 2.0 - 1.0');
    expect(shaders.FIRE_VOLUME_FRAG).toContain('farT = min(farT, dot(sceneLocal - origin, ray));');
    expect(shaders.FIRE_VOLUME_FRAG).toContain('onsetThermalDensity(origin + ray * t)');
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
