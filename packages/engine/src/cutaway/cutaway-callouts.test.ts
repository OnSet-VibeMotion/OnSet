import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { assetsBase } from '../assets';

async function load() {
  // biome-ignore lint/suspicious/noExplicitAny: vendored untyped runtime
  const THREE = (await import(pathToFileURL(`${assetsBase()}/assets/runtime/three/three.module.js`).href)) as any;
  // biome-ignore lint/suspicious/noExplicitAny: standalone browser runtime
  const runtime = (await import(pathToFileURL(`${assetsBase()}/assets/runtime/cutaway-callouts.js`).href)) as any;
  return { THREE, runtime };
}
function camera(THREE: any) {
  const value = new THREE.PerspectiveCamera(45, 800 / 600, 0.1, 100);
  value.position.set(0, 0, 8);
  value.lookAt(0, 0, 0);
  value.updateMatrixWorld(true);
  return value;
}

describe('offline cutaway primitive and clipping builders', () => {
  it('creates declarative primitives and applies one plane throughout a hierarchy', async () => {
    const { THREE, runtime } = await load();
    const outer = runtime.createPrimitive(THREE, { id: 'housing', geometryType: 'box', size: [2, 1, 3] });
    const inner = runtime.createPrimitive(THREE, { id: 'rotor', type: 'cylinder', radius: 0.3, height: 1 });
    outer.add(inner);
    expect(outer.name).toBe('housing');
    expect(outer.geometry.parameters).toMatchObject({ width: 2, height: 1, depth: 3 });
    const renderer = {};
    const section = runtime.createCutawaySection(THREE, outer, { axis: 'x', offset: 0.25, keep: 'negative', renderer });
    expect(section.clippingPlane.constant).toBe(0.25);
    expect(section.normal[0]).toBe(-1);
    expect(section.clippingPlane.distanceToPoint(new THREE.Vector3(0, 0, 0))).toBeGreaterThanOrEqual(0);
    expect(section.clippingPlane.distanceToPoint(new THREE.Vector3(1, 0, 0))).toBeLessThan(0);
    expect(outer.material.clippingPlanes).toEqual([section.clippingPlane]);
    expect(inner.material.clippingPlanes).toEqual([section.clippingPlane]);
    expect(renderer).toMatchObject({ localClippingEnabled: true });
  });

  it('retains the requested positive half-space and defaults to the negative half-space', async () => {
    const { THREE, runtime } = await load();
    const positive = runtime.createCutawaySection(THREE, new THREE.Object3D(), {
      axis: 'x',
      offset: 0.25,
      keep: 'positive',
    });
    expect(positive.clippingPlane.distanceToPoint(new THREE.Vector3(1, 0, 0))).toBeGreaterThanOrEqual(0);
    expect(positive.clippingPlane.distanceToPoint(new THREE.Vector3(0, 0, 0))).toBeLessThan(0);
    const fallback = runtime.createCutawaySection(THREE, new THREE.Object3D(), { axis: 'x', offset: 0.25 });
    expect(fallback.keep).toBe('negative');
    expect(fallback.clippingPlane.distanceToPoint(new THREE.Vector3(0, 0, 0))).toBeGreaterThanOrEqual(0);
    expect(fallback.clippingPlane.distanceToPoint(new THREE.Vector3(1, 0, 0))).toBeLessThan(0);
  });

  it('rejects unknown primitives and non-finite transforms without importing a renderer', async () => {
    const { THREE, runtime } = await load();
    expect(() => runtime.createPrimitive(THREE, { type: 'unknown' })).toThrow('Unsupported');
    expect(() => runtime.createPrimitive(THREE, { size: [1, Number.NaN, 1] })).toThrow('positive');
    const source = fs.readFileSync(`${assetsBase()}/assets/runtime/cutaway-callouts.js`, 'utf8');
    expect(source).not.toMatch(/^import\s/m);
    expect(source).not.toMatch(/\bfetch\s*\(/);
    expect(source).not.toMatch(/\bMath\.random\s*\(/);
  });
});

describe('world-space callout projection and layout', () => {
  it('reprojects every call, resolves margin-column overlaps, and marks behind-camera anchors', async () => {
    const { THREE, runtime } = await load();
    const cam = camera(THREE);
    const objects: Record<string, any> = {};
    for (const [id, y] of [
      ['a', -0.1],
      ['b', 0],
      ['c', 0.1],
    ] as const) {
      objects[id] = new THREE.Object3D();
      objects[id].position.set(-1, y, 0);
    }
    objects.right = new THREE.Object3D();
    objects.right.position.set(1, 0, 0);
    objects.behind = new THREE.Object3D();
    objects.behind.position.set(0, 0, 12);
    const first = runtime.projectCallouts(objects, cam, { width: 800, height: 600 }, { THREE });
    const left = first
      .filter((item: any) => item.visible && item.side === 'left')
      .sort((a: any, b: any) => a.labelY - b.labelY);
    for (let index = 1; index < left.length; index++)
      expect(left[index].labelY - left[index - 1].labelY).toBeGreaterThanOrEqual(32);
    expect(first.find((item: any) => item.id === 'right').side).toBe('right');
    expect(first.find((item: any) => item.id === 'behind')).toMatchObject({
      status: 'behind-camera',
      visible: false,
      leader: null,
    });
    const before = first.find((item: any) => item.id === 'a').anchor.x;
    objects.a.position.x += 1;
    const second = runtime.projectCallouts(objects, cam, { width: 800, height: 600 }, { THREE });
    expect(second.find((item: any) => item.id === 'a').anchor.x).not.toBe(before);
    for (const item of second.filter((entry: any) => entry.visible)) {
      expect(item.leader.from).toEqual(item.anchor);
      expect(item.leader.points).toHaveLength(3);
    }
  });

  it('detects geometric occlusion and invokes a custom occlusion probe', async () => {
    const { THREE, runtime } = await load();
    const cam = camera(THREE);
    const target = new THREE.Object3D();
    const blocker = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 0.1), new THREE.MeshBasicMaterial());
    blocker.position.set(0, 0, 3);
    blocker.updateMatrixWorld(true);
    const occluded = runtime.projectCallouts(
      { target },
      cam,
      { width: 800, height: 600 },
      { THREE, occluders: [blocker] },
    );
    expect(occluded[0]).toMatchObject({ occluded: true, status: 'occluded', visible: false });
    const custom = runtime.projectCallouts(
      { target },
      cam,
      { width: 800, height: 600 },
      {
        isOccluded: ({ id }: { id: string }) => id === 'target',
      },
    );
    expect(custom[0].occluded).toBe(true);
  });

  it('updates camera ancestors before the first projection', async () => {
    const { THREE, runtime } = await load();
    const cam = camera(THREE);
    const rig = new THREE.Group();
    rig.add(cam);
    rig.updateMatrixWorld(true);
    const target = new THREE.Object3D();
    const viewport = { width: 800, height: 600 };
    expect(runtime.projectCallouts({ target }, cam, viewport, { THREE })[0].anchor.x).toBeCloseTo(400, 6);
    rig.position.x = 2;
    const moved = runtime.projectCallouts({ target }, cam, viewport, { THREE })[0];
    expect(cam.matrixWorld.elements[12]).toBe(2);
    expect(moved.anchor.x).not.toBeCloseTo(400, 6);
  });

  it('uses parallel orthographic occlusion rays through each anchor', async () => {
    const { THREE, runtime } = await load();
    const cam = new THREE.OrthographicCamera(-4, 4, 3, -3, 0.1, 100);
    cam.position.set(0, 0, 8);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld(true);
    const target = new THREE.Object3D();
    target.position.set(2, 0, 0);
    target.updateMatrixWorld(true);
    const blocker = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), new THREE.MeshBasicMaterial());
    blocker.position.set(1, 0, 4);
    blocker.updateMatrixWorld(true);
    const viewport = { width: 800, height: 600 };
    const clear = runtime.projectCallouts({ target }, cam, viewport, { THREE, occluders: [blocker] });
    expect(clear[0]).toMatchObject({ visible: true, occluded: false });
    blocker.position.x = 2;
    blocker.updateMatrixWorld(true);
    const blocked = runtime.projectCallouts({ target }, cam, viewport, { THREE, occluders: [blocker] });
    expect(blocked[0]).toMatchObject({ visible: false, occluded: true });
  });

  it('ignores clipped occluder hits and honors clipIntersection', async () => {
    const { THREE, runtime } = await load();
    const cam = camera(THREE);
    const target = new THREE.Object3D();
    const material = new THREE.MeshBasicMaterial();
    const blocker = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 0.1), material);
    blocker.position.set(0, 0, 3);
    blocker.updateMatrixWorld(true);
    material.clippingPlanes = [new THREE.Plane(new THREE.Vector3(0, 0, 1), -4)];
    const options = { THREE, occluders: [blocker] };
    const viewport = { width: 800, height: 600 };
    expect(runtime.projectCallouts({ target }, cam, viewport, options)[0].visible).toBe(true);
    material.clippingPlanes.push(new THREE.Plane(new THREE.Vector3(1, 0, 0), 5));
    material.clipIntersection = true;
    expect(runtime.projectCallouts({ target }, cam, viewport, options)[0].visible).toBe(false);
    material.clipIntersection = false;
    expect(runtime.projectCallouts({ target }, cam, viewport, options)[0].visible).toBe(true);
  });

  it('uses the hit face material when filtering multi-material occluders', async () => {
    const { THREE, runtime } = await load();
    const clipped = new THREE.MeshBasicMaterial();
    clipped.clippingPlanes = [new THREE.Plane(new THREE.Vector3(0, 0, 1), -4)];
    const blocker = new THREE.Mesh(new THREE.BoxGeometry(), [clipped, new THREE.MeshBasicMaterial()]);
    const target = new THREE.Object3D();
    const project = (materialIndex: number) => {
      const raycaster = {
        set: () => undefined,
        intersectObjects: () => [
          { distance: 5, point: new THREE.Vector3(0, 0, 3), object: blocker, face: { materialIndex } },
        ],
      };
      return runtime.projectCallouts(
        { target },
        camera(THREE),
        { width: 800, height: 600 },
        { THREE, occluders: [blocker], raycaster },
      )[0];
    };
    expect(project(0).visible).toBe(true);
    expect(project(1).visible).toBe(false);
  });
});
