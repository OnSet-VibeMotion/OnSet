import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { assetsBase } from '../../assets';

const temps: string[] = [];
const threeURL = pathToFileURL(path.join(assetsBase(), 'assets', 'runtime', 'three', 'three.module.js')).href;
const pixelAssets = path.join(assetsBase(), 'assets', 'plugins', 'pixel-worlds-styles', 'pixel-worlds');

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function loadPixelModules() {
  const dir = tempDir('onset-pixel-runtime-');
  const rewriteThree = (source: string) => source.replaceAll("'three'", JSON.stringify(threeURL));
  for (const file of ['diorama-cave.js', 'pixelart-pass.js']) {
    fs.writeFileSync(path.join(dir, file), rewriteThree(fs.readFileSync(path.join(pixelAssets, file), 'utf8')));
  }
  fs.writeFileSync(
    path.join(dir, 'materials.js'),
    `import * as THREE from ${JSON.stringify(threeURL)};
     export function createOutlineMesh(source) {
       const shell = new THREE.Mesh(source.geometry, new THREE.MeshBasicMaterial());
       shell.name = source.name + '_outline';
       return shell;
     }`,
  );
  const kit = rewriteThree(fs.readFileSync(path.join(pixelAssets, 'diorama-kit.js'), 'utf8')).replaceAll(
    "'onset-fx/materials.js'",
    "'./materials.js'",
  );
  fs.writeFileSync(path.join(dir, 'diorama-kit.js'), kit);
  // biome-ignore lint/suspicious/noExplicitAny: dynamic Three.js runtime module
  const THREE = (await import(threeURL)) as any;
  // biome-ignore lint/suspicious/noExplicitAny: dynamic pixel runtime module
  const cave = (await import(pathToFileURL(path.join(dir, 'diorama-cave.js')).href)) as any;
  // biome-ignore lint/suspicious/noExplicitAny: dynamic pixel runtime module
  const pixel = (await import(pathToFileURL(path.join(dir, 'pixelart-pass.js')).href)) as any;
  // biome-ignore lint/suspicious/noExplicitAny: dynamic pixel runtime module
  const kitModule = (await import(pathToFileURL(path.join(dir, 'diorama-kit.js')).href)) as any;
  return { THREE, ...cave, ...pixel, ...kitModule };
}

async function loadStageHost() {
  const dir = tempDir('onset-stage-hook-');
  fs.writeFileSync(
    path.join(dir, 'three-stub.js'),
    `export * from ${JSON.stringify(threeURL)};
     export const renders = [];
     export class WebGLRenderer {
       constructor() { this.shadowMap = {}; }
       setPixelRatio() {}
       setSize() {}
       render(scene, camera) { renders.push({ scene, camera }); }
       getContext() { return { flush() {} }; }
       dispose() {}
     }`,
  );
  for (const [file, symbol] of [
    ['budget-guard.js', 'createStageBudgetGuard'],
    ['post.js', 'createPostPipeline'],
    ['texture-cache.js', 'createProceduralTextureCache'],
  ]) {
    fs.writeFileSync(path.join(dir, file), `export function ${symbol}() { throw new Error('unused in hook test'); }`);
  }
  const source = fs
    .readFileSync(path.join(assetsBase(), 'assets', 'runtime', 'onset-fx', 'stage-host.js'), 'utf8')
    .replace("'three'", "'./three-stub.js'");
  fs.writeFileSync(path.join(dir, 'stage-host.js'), source);
  // biome-ignore lint/suspicious/noExplicitAny: dynamic stage runtime module
  const host = (await import(pathToFileURL(path.join(dir, 'stage-host.js')).href)) as any;
  // biome-ignore lint/suspicious/noExplicitAny: dynamic renderer test double
  const fake = (await import(pathToFileURL(path.join(dir, 'three-stub.js')).href)) as any;
  return { ...host, fake };
}

describe('pixel-worlds real geometry, shader setup and camera framing', () => {
  it('leaves every cave mouth open and exposes all crystals to outside rays', async () => {
    const { THREE, buildCutawayCube } = await loadPixelModules();
    const caves = [0, 1, 2, 3].map((f) => ({ f, y: -3.3, w: 1.7, h: 1.6, d: 1.4, crystals: 3 }));
    const cube = buildCutawayCube({ size: 6.4, depth: 4.25, seed: 7, caves });
    cube.updateMatrixWorld(true);
    expect(cube.userData.caveOpenings).toHaveLength(4);

    for (const opening of cube.userData.caveOpenings) {
      const angle = (opening.face * Math.PI) / 2;
      const outward = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));
      const tangent = new THREE.Vector3(-Math.sin(angle), 0, Math.cos(angle));
      const origin = outward.clone().multiplyScalar(5.2);
      origin.y = opening.bottom + opening.height / 2;
      const ray = new THREE.Raycaster(origin, outward.clone().negate());
      const first = ray.intersectObject(cube, true)[0]?.object;
      expect(first?.name).toMatch(/pixel-worlds-cave-(back|crystal)/);
      expect(first?.userData.caveFace).toBe(opening.face);

      const sideOrigin = outward
        .clone()
        .multiplyScalar(5.2)
        .addScaledVector(tangent, opening.width * 0.75);
      sideOrigin.y = origin.y;
      const sideRay = new THREE.Raycaster(sideOrigin, outward.clone().negate());
      expect(sideRay.intersectObject(cube, true)[0]?.object.name).toBe('pixel-worlds-rock-jamb');
    }

    const crystals: any[] = [];
    cube.traverse((object: { name: string }) => {
      if (object.name === 'pixel-worlds-cave-crystal') crystals.push(object);
    });
    expect(crystals).toHaveLength(12);
    for (const crystal of crystals) {
      const position = crystal.getWorldPosition(new THREE.Vector3());
      const angle = (crystal.userData.caveFace * Math.PI) / 2;
      const outward = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));
      const tangent = new THREE.Vector3(-Math.sin(angle), 0, Math.cos(angle));
      const origin = outward.clone().multiplyScalar(5.2).addScaledVector(tangent, position.dot(tangent));
      origin.y = position.y;
      const ray = new THREE.Raycaster(origin, outward.clone().negate());
      expect(ray.intersectObject(cube, true)[0]?.object).toBe(crystal);
    }
  });

  it('uses two-stage outlining and fits animated bounds using aspect and FOV', async () => {
    const { THREE, addCelOutlines, buildCutawayCube, fitPerspectiveDistance } = await loadPixelModules();
    const cube = buildCutawayCube({ caves: [] });
    let sourceMeshes = 0;
    cube.traverse((object: { isMesh?: boolean }) => {
      if (object.isMesh) sourceMeshes++;
    });
    addCelOutlines(cube);
    let outlines = 0;
    cube.traverse((object: { name: string }) => {
      if (object.name.endsWith('_outline')) outlines++;
    });
    expect(outlines).toBe(sourceMeshes);
    const template = fs.readFileSync(path.join(pixelAssets, 'template-cel-3d.html'), 'utf8');
    expect(template).toContain('addCelOutlines(cube');
    expect(template).not.toContain('cube.traverse');

    const bounds = new THREE.Box3(new THREE.Vector3(-3.2, -5.4, -3.2), new THREE.Vector3(3.2, 3.6, 3.2));
    const target = new THREE.Vector3(0, 0.15, 0);
    const distances: number[] = [];
    for (const [aspect, fov] of [
      [16 / 9, 32],
      [9 / 16, 37],
      [3 / 4, 36],
    ]) {
      const distance = fitPerspectiveDistance(bounds, target, { fov, aspect, padding: 1.08, margin: 0.65 });
      distances.push(distance);
      const camera = new THREE.PerspectiveCamera(fov, aspect, 0.1, 200);
      for (const angle of [-0.28, 0, 0.28]) {
        const direction = new THREE.Vector3(Math.sin(angle) * 14.2, 7.5, Math.cos(angle) * 14.2).normalize();
        camera.position.copy(target).addScaledVector(direction, distance);
        camera.lookAt(target);
        camera.updateMatrixWorld(true);
        for (const x of [-3.2, 3.2]) {
          for (const y of [-5.4, 3.6]) {
            for (const z of [-3.2, 3.2]) {
              const point = new THREE.Vector3(x, y, z).project(camera);
              expect(Math.abs(point.x)).toBeLessThanOrEqual(1);
              expect(Math.abs(point.y)).toBeLessThanOrEqual(1);
              expect(point.z).toBeLessThan(1);
            }
          }
        }
      }
    }
    expect(distances[1]).toBeGreaterThan(distances[0]);
    expect(distances[1]).toBeGreaterThan(distances[2]);
  });

  it('uses low-resolution Bayer coordinates and Oklab nearest-color distances', async () => {
    const { createPixelartPass, linearSrgbToOklab } = await loadPixelModules();
    const pass = createPixelartPass({}, { pixelScale: 3, palette: ['#000000', '#ffffff'], ditherStrength: 0 });
    pass.setSize(12, 9);
    expect([pass.target.width, pass.target.height]).toEqual([4, 3]);
    expect(pass.material.uniforms.uLowResolution.value.toArray()).toEqual([4, 3]);
    expect(pass.material.fragmentShader).toContain('bayer4(floor(vUv * uLowResolution))');
    expect(pass.material.fragmentShader).not.toContain('bayer4(gl_FragCoord');
    expect(pass.material.fragmentShader).toContain('delta = lab - uPaletteLab[i]');

    const gray = linearSrgbToOklab(0.2, 0.2, 0.2);
    const black = linearSrgbToOklab(0, 0, 0);
    const white = linearSrgbToOklab(1, 1, 1);
    const distance = (a: number[], b: number[]) => a.reduce((sum, value, i) => sum + (value - b[i]) ** 2, 0);
    expect(distance(gray, white)).toBeLessThan(distance(gray, black));
    pass.dispose();
  });

  it('runs renderHook through seek instead of the default renderer', async () => {
    const { createStageHost, fake } = await loadStageHost();
    const calls: Array<{ time: number; seekTime: number }> = [];
    const stage = createStageHost({
      canvas: { parentNode: {} },
      width: 320,
      height: 180,
      fps: 30,
      duration: 2,
      shadows: false,
      textureCache: false,
      registerQA: false,
      renderHook: ({ scene, time }: { scene: { userData: { seekTime: number } }; time: number }) => {
        calls.push({ time, seekTime: scene.userData.seekTime });
      },
    });
    stage.onSeek((time: number) => {
      stage.scene.userData.seekTime = time;
    });
    stage.seek(1.25);
    stage.render(0.5);
    expect(calls).toEqual([
      { time: 1.25, seekTime: 1.25 },
      { time: 0.5, seekTime: 1.25 },
    ]);
    expect(fake.renders).toEqual([]);
    stage.dispose();

    const template = fs.readFileSync(path.join(pixelAssets, 'template-pixel-3d.html'), 'utf8');
    expect(template).toContain('renderHook:');
    expect(template).not.toContain('stage.render =');
  });
});
