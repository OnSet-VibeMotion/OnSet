import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assetsBase } from '../assets';

// biome-ignore lint/suspicious/noExplicitAny: untyped browser runtime and deterministic WebGL fakes
type Any = any;
let THREE: Any;
let ibl: Any;
let pbr: Any;
let cinema: Any;
let shaders: Any;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-cinema-review-'));

beforeAll(async () => {
  const source = path.join(assetsBase(), 'assets', 'runtime');
  const threeURL = pathToFileURL(path.join(source, 'three', 'three.module.js')).href;
  const files = [
    'stage/contact-shadow.js',
    'stage/ibl-studio.js',
    'stage/studio-config.js',
    'stage/pbr-materials.js',
    'stage/cinema-renderer.js',
    'stage/cinema-shaders.js',
    'onset-fx/texture-cache.js',
    'onset-fx/cinematic-dof.js',
    'onset-fx/cinematic-dof-shader.js',
  ];
  for (const file of files) {
    const output = path.join(temp, file);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    const code = fs
      .readFileSync(path.join(source, file), 'utf8')
      .replaceAll('"three"', JSON.stringify(threeURL))
      .replaceAll("'three'", JSON.stringify(threeURL));
    fs.writeFileSync(output, code);
  }
  THREE = await import(threeURL);
  const load = (file: string) => import(pathToFileURL(path.join(temp, file)).href);
  [ibl, pbr, cinema, shaders] = await Promise.all([
    load('stage/ibl-studio.js'),
    load('stage/pbr-materials.js'),
    load('stage/cinema-renderer.js'),
    load('stage/cinema-shaders.js'),
  ]);
});

afterAll(() => {
  pbr?.disposePBRTextureCache();
  fs.rmSync(temp, { recursive: true, force: true });
});

function pmremStub() {
  let targetDisposals = 0;
  let generatorDisposals = 0;
  const target = {
    texture: new THREE.Texture(),
    dispose: () => {
      targetDisposals++;
    },
  };
  const factory = () => ({
    fromScene: () => target,
    dispose: () => {
      generatorDisposals++;
    },
  });
  return { target, factory, counts: () => [targetDisposals, generatorDisposals] };
}

function rendererStub(width = 160, height = 90, initialTarget: Any = null) {
  let target: Any = null;
  let scissorTest = false;
  const viewport = new THREE.Vector4(0, 0, width, height);
  const scissor = new THREE.Vector4(0, 0, width, height);
  const rendered: Any[] = [];
  const applyTarget = (next: Any) => {
    target = next;
    if (next) {
      viewport.copy(next.viewport);
      scissor.copy(next.scissor);
      scissorTest = next.scissorTest;
    } else {
      viewport.set(0, 0, width, height);
      scissor.set(0, 0, width, height);
      scissorTest = false;
    }
  };
  const renderer: Any = {
    shadowMap: { enabled: false },
    toneMapping: 0,
    toneMappingExposure: 1,
    outputColorSpace: null,
    autoClear: false,
    failRender: false,
    pixelRatio: 1,
    getDrawingBufferSize: (out: Any) => out.set(width, height),
    getSize: (out: Any) => out.set(width, height),
    getPixelRatio: () => renderer.pixelRatio,
    setPixelRatio: (value: number) => {
      renderer.pixelRatio = value;
    },
    setSize: (w: number, h: number) => {
      width = w;
      height = h;
    },
    getRenderTarget: () => target,
    setRenderTarget: applyTarget,
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    getCurrentViewport: (out: Any) => out.copy(viewport),
    setViewport: (value: Any) => viewport.copy(value),
    setScissor: (value: Any) => scissor.copy(value),
    setScissorTest: (value: boolean) => {
      scissorTest = value;
    },
    clear: () => {},
    render: (scene: Any, camera: Any) => {
      if (renderer.failRender) throw new Error('injected render failure');
      rendered.push({ scene, camera });
    },
    getContext: () => ({
      SCISSOR_BOX: 0x0c10,
      SCISSOR_TEST: 0x0c11,
      getParameter: () => scissor.toArray(),
      isEnabled: () => scissorTest,
      flush: () => {},
    }),
  };
  if (initialTarget) applyTarget(initialTarget);
  return {
    renderer,
    rendered,
    state: () => ({ viewport: viewport.toArray(), scissor: scissor.toArray(), scissorTest }),
  };
}

function disposeMaterial(material: Any) {
  const textures = new Set();
  for (const key of ['normalMap', 'roughnessMap', 'map', 'aoMap']) {
    if (material[key]) textures.add(material[key]);
  }
  for (const texture of textures) (texture as Any).dispose();
  material.dispose();
}

describe('CodeRabbit cinema review regressions', () => {
  it('validates DoF before mutation and rolls back all late initialization state', () => {
    const { renderer } = rendererStub();
    renderer.toneMapping = 123;
    renderer.toneMappingExposure = 0.7;
    const scene = new THREE.Scene();
    const environment = new THREE.Texture();
    scene.environment = environment;
    let factoryCalls = 0;
    expect(() =>
      cinema.createCinemaStage({
        renderer,
        scene,
        camera: new THREE.OrthographicCamera(-1, 1, 1, -1),
        dof: true,
        pmremFactory: () => {
          factoryCalls++;
          return pmremStub().factory();
        },
      }),
    ).toThrow('PerspectiveCamera');
    expect(factoryCalls).toBe(0);
    expect(scene.environment).toBe(environment);
    expect(scene.children).toHaveLength(0);
    expect(renderer.toneMapping).toBe(123);
    expect(renderer.outputColorSpace).toBeNull();

    const lateScene = new THREE.Scene();
    const lateEnvironment = new THREE.Texture();
    const lateFog = new THREE.FogExp2('#223344', 0.02);
    lateScene.environment = lateEnvironment;
    lateScene.environmentIntensity = 0.61;
    lateScene.fog = lateFog;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    lateScene.add(mesh);
    const camera = new THREE.PerspectiveCamera(40, 1.5, 0.1, 100);
    const pmrem = pmremStub();
    renderer.toneMapping = 123;
    renderer.toneMappingExposure = 0.71;
    const failingCache = {
      getOrCreate: () => {
        throw new Error('cache boom');
      },
    };
    expect(() =>
      cinema.createCinemaStage({
        renderer,
        scene: lateScene,
        camera,
        pmremFactory: pmrem.factory,
        pbrCache: failingCache,
      }),
    ).toThrow('cache boom');
    expect(pmrem.counts()).toEqual([1, 1]);
    expect(lateScene.environment).toBe(lateEnvironment);
    expect(lateScene.environmentIntensity).toBe(0.61);
    expect(lateScene.fog).toBe(lateFog);
    expect(lateScene.children).toEqual([mesh]);
    expect(lateScene.userData.onsetCinemaStage).toBeUndefined();
    expect(renderer.toneMapping).toBe(123);
    expect(renderer.toneMappingExposure).toBe(0.71);
    expect(renderer.outputColorSpace).toBeNull();
    expect(renderer.shadowMap.enabled).toBe(false);
    expect(camera.aspect).toBe(1.5);
    expect(mesh.material.normalMap).toBeNull();
    mesh.geometry.dispose();
    mesh.material.dispose();
    environment.dispose();
    lateEnvironment.dispose();
  });

  it('restores nearest live IBL state in either disposal order, including identical scalar values', () => {
    const scene = new THREE.Scene();
    const originalEnvironment = new THREE.Texture();
    const originalFog = new THREE.FogExp2('#334455', 0.01);
    scene.environment = originalEnvironment;
    scene.environmentIntensity = 0.63;
    scene.fog = originalFog;
    const renderer = { toneMappingExposure: 0.77, shadowMap: {} };
    const pmremA = pmremStub();
    const pmremB = pmremStub();
    const a = ibl.applyIBLStudio(renderer, scene, { preset: 'golden-hour', pmremFactory: pmremA.factory });
    const b = ibl.applyIBLStudio(renderer, scene, { preset: 'golden-hour', pmremFactory: pmremB.factory });
    a.dispose();
    expect(scene.environment).toBe(b.envMap);
    expect(scene.environmentIntensity).toBe(b.preset.environmentIntensity);
    expect(scene.fog).toBe(b.fog);
    expect(renderer.toneMappingExposure).toBe(b.preset.exposure);
    b.dispose();
    expect(scene.environment).toBe(originalEnvironment);
    expect(scene.environmentIntensity).toBe(0.63);
    expect(scene.fog).toBe(originalFog);
    expect(renderer.toneMappingExposure).toBe(0.77);
    expect(pmremA.counts()).toEqual([1, 1]);
    expect(pmremB.counts()).toEqual([1, 1]);

    const pmremC = pmremStub();
    const pmremD = pmremStub();
    const c = ibl.applyIBLStudio(renderer, scene, { preset: 'golden-hour', pmremFactory: pmremC.factory });
    const d = ibl.applyIBLStudio(renderer, scene, { preset: 'blue-hour', pmremFactory: pmremD.factory });
    d.dispose();
    expect(scene.environment).toBe(c.envMap);
    expect(scene.fog).toBe(c.fog);
    expect(renderer.toneMappingExposure).toBe(c.preset.exposure);
    c.dispose();
    expect(scene.environment).toBe(originalEnvironment);
    expect(scene.fog).toBe(originalFog);
    expect(scene.environmentIntensity).toBe(0.63);
    expect(renderer.toneMappingExposure).toBe(0.77);
    originalEnvironment.dispose();
  });

  it('applies generated base roughness once and preserves caller roughness maps', () => {
    const factoryMaterial = pbr.createPBRMaterial('brushed-metal', { cache: false, textureSize: 8 });
    expect(factoryMaterial.roughness).toBe(1);
    expect(factoryMaterial.userData.onsetPBR.baseRoughness).toBe(0.34);
    const values = factoryMaterial.roughnessMap.image.data.filter((_: number, index: number) => index % 4 === 1);
    const average = values.reduce((sum: number, value: number) => sum + value / 255, 0) / values.length;
    expect(average).toBeCloseTo(0.34, 1);
    disposeMaterial(factoryMaterial);

    const customMap = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
    const callerMaterial = pbr.createPBRMaterial('brushed-metal', {
      cache: false,
      textureSize: 8,
      roughness: 0.47,
      roughnessMap: customMap,
    });
    expect(callerMaterial.roughness).toBe(0.47);
    expect(callerMaterial.roughnessMap).toBe(customMap);
    disposeMaterial(callerMaterial);

    const bare = new THREE.MeshStandardMaterial({ roughness: 0.62 });
    const withCallerMap = new THREE.MeshStandardMaterial({ roughness: 0.41, roughnessMap: customMap });
    const scene = new THREE.Scene();
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(), bare), new THREE.Mesh(new THREE.BoxGeometry(), withCallerMap));
    expect(pbr.enforceScenePBR(scene, { cache: false, textureSize: 8 }).upgradedMeshes).toBe(2);
    expect(bare.roughness).toBe(1);
    expect(bare.userData.onsetPBR.baseRoughness).toBe(0.62);
    expect(withCallerMap.roughness).toBe(0.41);
    expect(withCallerMap.roughnessMap).toBe(customMap);
    const normal = bare.normalMap;
    const roughness = bare.roughnessMap;
    expect(pbr.enforceScenePBR(scene, { cache: false, textureSize: 8 }).upgradedMeshes).toBe(0);
    expect(bare.normalMap).toBe(normal);
    expect(bare.roughnessMap).toBe(roughness);
    expect(bare.userData.onsetPBR.baseRoughness).toBe(0.62);
    disposeMaterial(bare);
    disposeMaterial(withCallerMap);
    customMap.dispose();
  });

  it('generates neutral albedo detail without applying preset color twice', () => {
    const warm = pbr.generateSurfaceTextures({ size: 8, seed: 11, pattern: 'wood', albedo: true, color: '#8a5a36' });
    const cool = pbr.generateSurfaceTextures({ size: 8, seed: 11, pattern: 'wood', albedo: true, color: '#285a8a' });
    expect(Buffer.from(warm.map.image.data).equals(Buffer.from(cool.map.image.data))).toBe(true);
    for (let i = 0; i < warm.map.image.data.length; i += 4) {
      const [r, g, b] = warm.map.image.data.slice(i, i + 3);
      expect(r).toBe(g);
      expect(g).toBe(b);
      expect(r).toBeGreaterThanOrEqual(240);
    }
    const material = pbr.createPBRMaterial('warm-wood', { cache: false, textureSize: 8 });
    expect(material.color.getHex()).toBe(new THREE.Color(pbr.PBR_MATERIAL_PRESETS['warm-wood'].color).getHex());
    expect(material.map.image.data[0]).toBe(material.map.image.data[1]);
    disposeMaterial(material);
    for (const maps of [warm, cool]) {
      for (const key of ['normalMap', 'roughnessMap', 'map']) maps[key].dispose();
    }
  });

  it('restores offscreen regions on success/error and preserves linear HDR output mode', () => {
    const previous = new THREE.WebGLRenderTarget(64, 64);
    const output = new THREE.WebGLRenderTarget(32, 32, { type: THREE.HalfFloatType });
    const { renderer, rendered, state } = rendererStub(160, 90, previous);
    renderer.setViewport(new THREE.Vector4(5, 6, 40, 30));
    renderer.setScissor(new THREE.Vector4(7, 8, 20, 18));
    renderer.setScissorTest(true);
    const expected = { viewport: [5, 6, 40, 30], scissor: [7, 8, 20, 18], scissorTest: true };
    const pmrem = pmremStub();
    const stage = cinema.createCinemaStage({
      renderer,
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(40, 16 / 9, 0.1, 100),
      bloom: false,
      enforcePBR: false,
      pmremFactory: pmrem.factory,
    });
    stage.render(2, output);
    const composite = rendered.at(-1).scene.children[0].material;
    expect(composite.uniforms.uSdrOutput.value).toBe(0);
    expect(state()).toEqual(expected);
    stage.render(3);
    expect(composite.uniforms.uSdrOutput.value).toBe(1);
    expect(state()).toEqual(expected);
    renderer.failRender = true;
    expect(() => stage.render(4)).toThrow('injected render failure');
    expect(state()).toEqual(expected);
    expect(stage.getTelemetry().lastFrame).toBe(3);
    expect(shaders.CINEMA_COMPOSITE_FRAGMENT).toContain('max(gl_FragColor.rgb + grain, vec3(0.0))');
    expect(shaders.CINEMA_COMPOSITE_FRAGMENT).toContain('clamp(gl_FragColor.rgb + grain, 0.0, 1.0)');
    stage.dispose();
    previous.dispose();
    output.dispose();
  });
});
