import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { assetsBase } from '../../assets';
import * as determinism from '../../determinism';
import { envMap, lookPath } from '../../envutil';

const env = envMap();
let gitPath: string | null = null;
try {
  gitPath = lookPath('git', env.PATH ?? '');
} catch {
  gitPath = null;
}

const temps: string[] = [];
const runtimeFiles = [
  'cinematic-dof-shader.js',
  'cinematic-dof.js',
  'fire-shaders.js',
  'vfx-shaders.js',
  'fire-fx.js',
  'stack-plume.js',
  'index.js',
];

afterAll(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function loadRuntime(): { dir: string; url: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-wave12-dof-'));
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
  return { dir, url: pathToFileURL(path.join(dir, 'index.mjs')).href };
}

interface DofState {
  amount?: number;
  focusDistance: number;
  fStop: number;
  aperture: number;
  maxBlur: number;
  blades?: number;
  anamorphicSqueeze?: number;
}

interface DofPipeline {
  target: { texture: object; width: number; height: number };
  material: object;
  uniforms: Record<string, { value: unknown }>;
  update: (params: Record<string, number>) => DofState;
  seek: (progress: number, options?: Record<string, number>) => DofState;
  getState: () => DofState;
  setSize: (width: number, height: number) => void;
  render: () => void;
  dispose: () => void;
}

interface RuntimeModule {
  createCinematicDoF: (
    renderer: unknown,
    scene: unknown,
    camera: unknown,
    options?: Record<string, unknown>,
  ) => DofPipeline;
  dofPullCurve: (progress: number, options?: Record<string, number>) => DofState;
  createFireFx: unknown;
  createThermalPlume: unknown;
  createStackPlume: unknown;
  CINEMATIC_DOF_FRAG: string;
}

describe('cinematic optical DoF and DoF Pull', () => {
  it('exports clean runtime APIs and evaluates the cut curve as a pure function', async () => {
    const mod = (await import(loadRuntime().url)) as RuntimeModule;
    expect(typeof mod.createCinematicDoF).toBe('function');
    expect(typeof mod.createFireFx).toBe('function');
    expect(typeof mod.createThermalPlume).toBe('function');
    expect(typeof mod.createStackPlume).toBe('function');
    expect(mod.CINEMATIC_DOF_FRAG).toContain('onsetDofApertureRadius');
    expect(mod.CINEMATIC_DOF_FRAG).toContain('uPixelRatio');

    expect(mod.dofPullCurve(0).amount).toBe(0);
    expect(mod.dofPullCurve(1).amount).toBe(0);
    expect(mod.dofPullCurve(0.5).amount).toBe(1);
    expect(mod.dofPullCurve(0.5).maxBlur).toBe(28);
    expect(mod.dofPullCurve(0.2).amount).toBe(0);
    expect(mod.dofPullCurve(0.8).amount).toBe(0);

    const order = [90, 0, 45, 90, 12];
    const expected = new Map<number, DofState>();
    for (const frame of order) {
      const value = mod.dofPullCurve(frame / 90, { cutMaxBlur: 32, cutFocusDistance: 0.5 });
      if (expected.has(frame)) expect(value).toEqual(expected.get(frame));
      else expected.set(frame, value);
    }
    expect(mod.dofPullCurve(90 / 90, { cutMaxBlur: 32, cutFocusDistance: 0.5 })).toEqual(expected.get(90));
  });

  it('updates every lens control without rebuilding and survives out-of-order seeks', async () => {
    const mod = (await import(loadRuntime().url)) as RuntimeModule;
    const calls: string[] = [];
    const clears: unknown[][] = [];
    const targetCalls: unknown[][] = [];
    const previousTarget = { name: 'previous-target' };
    let flushes = 0;
    const renderer = {
      autoClear: false,
      domElement: { width: 320, height: 180 },
      getSize: (size: { x: number; y: number }) => {
        size.x = 320;
        size.y = 180;
        return size;
      },
      getDrawingBufferSize: (size: { x: number; y: number }) => {
        size.x = 640;
        size.y = 360;
        return size;
      },
      getPixelRatio: () => 2,
      getRenderTarget: () => previousTarget,
      getActiveCubeFace: () => 2,
      getActiveMipmapLevel: () => 3,
      setRenderTarget: (...args: unknown[]) => targetCalls.push(args),
      clear: (...args: unknown[]) => clears.push(args),
      render: () => calls.push('render'),
      getContext: () => ({ flush: () => flushes++ }),
    };
    const camera = { isPerspectiveCamera: true, near: 0.1, far: 120, focus: 9, getFocalLength: () => 65 };
    const pipeline = mod.createCinematicDoF(renderer, {}, camera, { blades: 6, maxBlur: 20 });
    const originalTarget = pipeline.target;
    const originalMaterial = pipeline.material;
    expect(originalTarget.width).toBe(640);
    expect(originalTarget.height).toBe(360);
    expect(pipeline.uniforms.uResolution.value).toMatchObject({ x: 640, y: 360 });
    expect(pipeline.uniforms.uPixelRatio.value).toBe(2);
    expect(pipeline.uniforms.tDiffuse.value).toBe(originalTarget.texture);
    expect(pipeline.uniforms.tDepth.value).not.toBeNull();

    expect(pipeline.seek(0)).toMatchObject({ focusDistance: 9, maxBlur: 20 });
    pipeline.update({ focusDistance: 7, fStop: 4, maxBlur: 5 });
    expect(pipeline.seek(0)).toMatchObject({ focusDistance: 7, fStop: 4, maxBlur: 5 });
    pipeline.update({ focusDistance: 8, fStop: 2.8, maxBlur: 20 });

    const order = [90, 0, 45, 90, 12];
    const expected = new Map<number, DofState>();
    for (const frame of order) {
      const state = pipeline.seek(frame / 90, { maxBlur: 2, cutMaxBlur: 30, cutFStop: 0.8 });
      if (expected.has(frame)) expect(state).toEqual(expected.get(frame));
      else expected.set(frame, state);
      expect(pipeline.target).toBe(originalTarget);
      expect(pipeline.material).toBe(originalMaterial);
    }
    expect(expected.get(0)?.maxBlur).toBe(2);
    expect(expected.get(45)?.maxBlur).toBe(30);
    expect(expected.get(45)?.fStop).toBe(0.8);

    const changed = pipeline.update({ aperture: 0.5, blades: 8.2, anamorphicSqueeze: 1.8, maxBlur: 17 });
    expect(changed.fStop).toBe(2);
    expect(changed.aperture).toBe(0.5);
    expect(changed.blades).toBe(8);
    expect(changed.anamorphicSqueeze).toBe(1.8);
    expect(pipeline.seek(0)).toMatchObject({ focusDistance: 8, fStop: 2, maxBlur: 17 });
    expect(pipeline.target).toBe(originalTarget);
    pipeline.setSize(640, 360);
    pipeline.render();
    expect(calls.filter((call) => call === 'render')).toHaveLength(2);
    expect(clears).toEqual([[true, true, false]]);
    expect(renderer.autoClear).toBe(false);
    expect(targetCalls[0]?.[0]).toBe(originalTarget);
    expect(targetCalls[targetCalls.length - 1]).toEqual([previousTarget, 2, 3]);
    expect(flushes).toBe(1);
    pipeline.dispose();
  });

  it('rejects reversed-depth buffers and non-perspective cameras before allocating', async () => {
    const mod = (await import(loadRuntime().url)) as RuntimeModule;
    const perspective = { isPerspectiveCamera: true };
    expect(() => mod.createCinematicDoF({ capabilities: { reversedDepthBuffer: true } }, {}, perspective)).toThrow(
      'does not support reversed depth buffers',
    );
    expect(() => mod.createCinematicDoF({}, {}, { isPerspectiveCamera: false })).toThrow(
      'requires a PerspectiveCamera',
    );
  });

  it('passes GLSL checks, deterministic scanning and offline URL checks', () => {
    const fxDir = path.join(assetsBase(), 'assets', 'runtime', 'onset-fx');
    const glsl = determinism.checkSceneGlsl(fxDir, { files: runtimeFiles });
    expect(glsl.ok, JSON.stringify(glsl.errors)).toBe(true);
    expect(glsl.shaders_checked).toBeGreaterThanOrEqual(8);

    const loaded = loadRuntime();
    fs.writeFileSync(path.join(loaded.dir, 'index.html'), '<script type="module">import "./index.mjs";</script>');
    const scan = determinism.scan(loaded.dir);
    expect(scan.ok, JSON.stringify(scan.findings)).toBe(true);
    for (const file of runtimeFiles) {
      const source = fs.readFileSync(path.join(fxDir, file), 'utf8');
      expect(source).not.toMatch(/https?:\/\//);
      expect(source).not.toMatch(/\bfetch\s*\(/);
    }
  });

  it.skipIf(!gitPath)('keeps exactly one vendored Three.js module when Git is available', () => {
    const copies = execFileSync(gitPath!, ['ls-files', '**/three.module.js'], {
      cwd: assetsBase(),
      encoding: 'utf8',
    })
      .trim()
      .split('\n')
      .filter(Boolean);
    expect(copies).toEqual(['assets/runtime/three/three.module.js']);
  });
});
