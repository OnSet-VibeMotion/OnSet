import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { assetsBase } from '../assets';
import { AspectRatios, computeAutoFrame, FocalLengthPresets, normalizeFrameBounds } from './auto-frame';

const box = { min: [-2, -1, -3] as const, max: [4, 5, 2] as const };

describe('deterministic auto-frame', () => {
  it('keeps all eight box corners inside the exact Three.js frustum for every preset and aspect', async () => {
    // biome-ignore lint/suspicious/noExplicitAny: vendored untyped runtime
    const THREE = (await import(pathToFileURL(`${assetsBase()}/assets/runtime/three/three.module.js`).href)) as any;
    // biome-ignore lint/suspicious/noExplicitAny: untyped browser distribution
    const browser = (await import(pathToFileURL(`${assetsBase()}/assets/runtime/stage/auto-frame.js`).href)) as any;
    for (const aspect of Object.keys(AspectRatios)) {
      for (const focal of Object.keys(FocalLengthPresets)) {
        for (const tiltShiftY of [-0.2, 0, 0.25]) {
          const frame = computeAutoFrame(box, {
            aspect: aspect as '16:9',
            focal: focal as 'standard-50mm',
            tiltShiftY,
          });
          const camera = new THREE.PerspectiveCamera(frame.fov, frame.aspect, frame.near, frame.far);
          camera.position.fromArray(frame.position);
          camera.lookAt(new THREE.Vector3().fromArray(frame.target));
          camera.setViewOffset(
            frame.view_offset.full_width,
            frame.view_offset.full_height,
            0,
            -tiltShiftY * 1024,
            frame.view_offset.full_width,
            frame.view_offset.full_height,
          );
          camera.updateProjectionMatrix();
          camera.updateMatrixWorld(true);
          const frustum = new THREE.Frustum().setFromProjectionMatrix(
            new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
          );
          for (const x of [box.min[0], box.max[0]]) {
            for (const y of [box.min[1], box.max[1]]) {
              for (const z of [box.min[2], box.max[2]]) {
                expect(
                  frustum.containsPoint(new THREE.Vector3(x, y, z)),
                  `${aspect}/${focal}/shift=${tiltShiftY}: ${x},${y},${z}`,
                ).toBe(true);
              }
            }
          }
          expect(frame.fov).toBeCloseTo(
            (2 * Math.atan(12 / FocalLengthPresets[focal as 'standard-50mm']) * 180) / Math.PI,
          );
          expect(
            computeAutoFrame(box, { aspect: aspect as '16:9', focal: focal as 'standard-50mm', tiltShiftY }),
          ).toEqual(frame);
          expect(
            browser.computeAutoFrame(box, { aspect, focal, tiltShiftY }),
            `${aspect}/${focal}/shift=${tiltShiftY}: browser parity`,
          ).toEqual(frame);
        }
      }
    }
  });

  it('matches Three.js lookAt for exact top-down and bottom-up cameras', async () => {
    // biome-ignore lint/suspicious/noExplicitAny: vendored untyped runtime
    const THREE = (await import(pathToFileURL(`${assetsBase()}/assets/runtime/three/three.module.js`).href)) as any;
    // biome-ignore lint/suspicious/noExplicitAny: untyped browser distribution
    const browser = (await import(pathToFileURL(`${assetsBase()}/assets/runtime/stage/auto-frame.js`).href)) as any;
    const verticalBox = { min: [0, -1, 0] as const, max: [4, 1, 0.2] as const };
    for (const direction of [[0, 1, 0] as const, [0, -1, 0] as const]) {
      const frame = computeAutoFrame(verticalBox, { direction, aspect: '9:16' });
      const camera = new THREE.PerspectiveCamera(frame.fov, frame.aspect, frame.near, frame.far);
      camera.position.fromArray(frame.position);
      camera.lookAt(new THREE.Vector3(...frame.target));
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld(true);
      const frustum = new THREE.Frustum().setFromProjectionMatrix(
        new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
      );
      for (const x of [verticalBox.min[0], verticalBox.max[0]]) {
        for (const y of [verticalBox.min[1], verticalBox.max[1]]) {
          for (const z of [verticalBox.min[2], verticalBox.max[2]]) {
            expect(frustum.containsPoint(new THREE.Vector3(x, y, z)), `${direction}: ${x},${y},${z}`).toBe(true);
          }
        }
      }
      expect(browser.computeAutoFrame(verticalBox, { direction, aspect: '9:16' })).toEqual(frame);
    }
  });

  it('keeps a translated degenerate bound beyond the near plane after float rounding', async () => {
    // biome-ignore lint/suspicious/noExplicitAny: vendored untyped runtime
    const THREE = (await import(pathToFileURL(`${assetsBase()}/assets/runtime/three/three.module.js`).href)) as any;
    // biome-ignore lint/suspicious/noExplicitAny: untyped browser distribution
    const browser = (await import(pathToFileURL(`${assetsBase()}/assets/runtime/stage/auto-frame.js`).href)) as any;
    const point = { min: [1, 0, 0] as const, max: [1, 0, 0] as const };
    const frame = computeAutoFrame(point, { direction: [1, 0, 0], padding: 0 });
    const camera = new THREE.PerspectiveCamera(frame.fov, frame.aspect, frame.near, frame.far);
    camera.position.fromArray(frame.position);
    camera.lookAt(new THREE.Vector3(...frame.target));
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    const viewTarget = new THREE.Vector3(...frame.target).applyMatrix4(camera.matrixWorldInverse);
    expect(-viewTarget.z).toBeGreaterThan(frame.near);
    expect(new THREE.Vector3(...frame.target).project(camera).z).toBeGreaterThan(-1);
    expect(browser.computeAutoFrame(point, { direction: [1, 0, 0], padding: 0 })).toEqual(frame);
  });

  it('accepts Box3-like vectors, vertical cameras, degenerate bounds and numeric aspect ratios', () => {
    expect(normalizeFrameBounds({ min: { x: -1, y: -2, z: -3 }, max: { x: 4, y: 5, z: 6 } })).toEqual({
      min: [-1, -2, -3],
      max: [4, 5, 6],
    });
    for (const direction of [[0, 1, 0] as const, [0, -1, 0] as const, [1, 2, 3] as const]) {
      const frame = computeAutoFrame({ min: [0, 0, 0], max: [0, 0, 0] }, { direction, aspect: 1, padding: 0 });
      expect(frame.near).toBeGreaterThan(0);
      expect(frame.far).toBeGreaterThan(frame.near);
      expect(frame.position.every(Number.isFinite)).toBe(true);
    }
    expect(() => computeAutoFrame(box, { focal: '18mm' as 'standard-50mm' })).toThrow('焦距');
    expect(() => computeAutoFrame(box, { padding: 1 })).toThrow('padding');
    expect(() => computeAutoFrame(box, { tiltShiftY: 0.5 })).toThrow('tiltShiftY');
    expect(() => computeAutoFrame({ min: [1, 0, 0], max: [0, 1, 1] })).toThrow('bounds');
  });
});
