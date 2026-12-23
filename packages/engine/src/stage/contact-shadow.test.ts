import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { assetsBase } from '../assets';

const runtime = (file: string) => pathToFileURL(`${assetsBase()}/assets/runtime/stage/${file}`).href;

describe('stage browser runtime helpers', () => {
  it('browser auto-frame matches engine math without importing a second THREE', async () => {
    // biome-ignore lint/suspicious/noExplicitAny: untyped vendored browser modules
    const browser = (await import(runtime('auto-frame.js'))) as any;
    // biome-ignore lint/suspicious/noExplicitAny: untyped vendored browser modules
    const THREE = (await import(pathToFileURL(`${assetsBase()}/assets/runtime/three/three.module.js`).href)) as any;
    const bounds = new THREE.Box3(new THREE.Vector3(-3, 0, -2), new THREE.Vector3(4, 6, 1));
    const frame = browser.computeAutoFrame(bounds, { aspect: '9:16', focal: 'portrait-85mm', tiltShiftY: 0.12 });
    const camera = new THREE.PerspectiveCamera(frame.fov, frame.aspect, frame.near, frame.far);
    camera.position.fromArray(frame.position);
    camera.lookAt(new THREE.Vector3(...frame.target));
    camera.setViewOffset(
      frame.view_offset.full_width,
      frame.view_offset.full_height,
      0,
      -0.12 * 1024,
      frame.view_offset.full_width,
      frame.view_offset.full_height,
    );
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    const frustum = new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    );
    expect(frustum.intersectsBox(bounds)).toBe(true);
    expect(browser.computeAutoFrame(bounds, { aspect: '9:16', focal: 'portrait-85mm', tiltShiftY: 0.12 })).toEqual(
      frame,
    );
  });

  it('contact-shadow selects visible lights and restores effective offscreen renderer state', async () => {
    // biome-ignore lint/suspicious/noExplicitAny: untyped browser runtime
    const helper = (await import(runtime('contact-shadow.js'))) as any;
    // biome-ignore lint/suspicious/noExplicitAny: untyped browser runtime
    const THREE = (await import(pathToFileURL(`${assetsBase()}/assets/runtime/three/three.module.js`).href)) as any;
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1.5, 0.1, 100);
    const weak = new THREE.DirectionalLight(0xffffff, 0.5);
    weak.castShadow = true;
    const strong = new THREE.DirectionalLight(0xffffff, 1.5);
    strong.position.set(2, 4, 3);
    strong.castShadow = true;
    scene.add(weak, strong, strong.target, new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
    const callerViewport = new THREE.Vector4(10, 20, 300, 200);
    const callerScissor = new THREE.Vector4(12, 24, 120, 80);
    const originalTarget = {
      id: 'original',
      viewport: new THREE.Vector4(0, 0, 640, 480),
      scissor: new THREE.Vector4(0, 0, 640, 480),
      scissorTest: false,
    };
    let currentTarget = originalTarget;
    const effectiveViewport = callerViewport.clone();
    const effectiveScissor = callerScissor.clone();
    let effectiveScissorTest = true;
    const calls: string[] = [];
    let failSceneRender = false;
    const applyTarget = (target: typeof originalTarget) => {
      currentTarget = target;
      effectiveViewport.copy(target.viewport);
      effectiveScissor.copy(target.scissor);
      effectiveScissorTest = target.scissorTest;
    };
    const assertCallerRegion = () => {
      expect(currentTarget).toBe(originalTarget);
      expect(effectiveViewport.toArray()).toEqual(callerViewport.toArray());
      expect(effectiveScissor.toArray()).toEqual(callerScissor.toArray());
      expect(effectiveScissorTest).toBe(true);
    };
    const gl = {
      SCISSOR_BOX: 0x0c10,
      SCISSOR_TEST: 0x0c11,
      getParameter: (parameter: number) => {
        expect(parameter).toBe(0x0c10);
        return effectiveScissor.toArray();
      },
      isEnabled: (capability: number) => {
        expect(capability).toBe(0x0c11);
        return effectiveScissorTest;
      },
    };
    const renderer = {
      autoClear: false,
      autoClearDepth: false,
      getDrawingBufferSize: (v: { x: number; y: number }) => ({ ...v, x: 640, y: 480 }),
      getRenderTarget: () => currentTarget,
      getActiveCubeFace: () => 2,
      getActiveMipmapLevel: () => 3,
      getCurrentViewport: (out: typeof callerViewport) => out.copy(effectiveViewport),
      getContext: () => gl,
      setRenderTarget: (target: typeof originalTarget, face = 0, mip = 0) => {
        applyTarget(target);
        calls.push(target === originalTarget ? `restore:${face}:${mip}` : 'depth');
      },
      setViewport: (value: typeof callerViewport) => effectiveViewport.copy(value),
      setScissor: (value: typeof callerScissor) => effectiveScissor.copy(value),
      setScissorTest: (value: boolean) => {
        effectiveScissorTest = value;
      },
      clearDepth: () => {
        expect(currentTarget).not.toBe(originalTarget);
        calls.push('clearDepth');
      },
      render: (s: unknown) => {
        if (s === scene && failSceneRender) throw new Error('render failed');
        if (s !== scene) assertCallerRegion();
        calls.push(s === scene ? 'scene' : 'shadow');
      },
    };
    const shadow = helper.createContactShadow(THREE, renderer, scene, camera, { width: 64, height: 48 });
    expect(shadow.depthTarget.width).toBe(64);
    expect(shadow.depthTarget.height).toBe(48);
    expect(shadow.material.fragmentShader).toContain('uLightDirection');
    expect(shadow.render()).toBe(true);
    expect(calls).toEqual(['depth', 'clearDepth', 'scene', 'restore:2:3', 'shadow', 'restore:2:3']);
    assertCallerRegion();
    expect(renderer.autoClear).toBe(false);
    expect(renderer.autoClearDepth).toBe(false);
    failSceneRender = true;
    expect(() => shadow.render()).toThrow('render failed');
    expect(calls.slice(-3)).toEqual(['depth', 'clearDepth', 'restore:2:3']);
    assertCallerRegion();
    expect(renderer.autoClear).toBe(false);
    failSceneRender = false;
    const direction = helper.primaryDirectionalLightViewDirection(THREE, scene, camera);
    expect(direction.length()).toBeCloseTo(1);
    strong.layers.set(1);
    expect(helper.primaryDirectionalLightViewDirection(THREE, scene, camera).toArray()).toEqual([0, 1, 0]);
    weak.layers.set(1);
    expect(helper.primaryDirectionalLightViewDirection(THREE, scene, camera)).toBeNull();
    expect(shadow.render()).toBe(false);
    shadow.setIntensity(0);
    expect(shadow.render()).toBe(false);
    shadow.dispose();
    expect(() => shadow.render()).toThrow('已释放');
  });
});
