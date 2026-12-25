import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { assetsBase } from '../../assets';
import { PinnedCommit, PinnedVersion, RuntimeFiles2D, RuntimeFiles3D } from './papercraft';

const pluginRoot = path.join(assetsBase(), 'assets', 'plugins', 'papercraft-styles');
const load = (file: string) => import(pathToFileURL(path.join(pluginRoot, 'papercraft', file)).href);
const threeURL = pathToFileURL(path.join(assetsBase(), 'assets', 'runtime', 'three', 'three.module.js')).href;

describe('papercraft v0.8.1 gallery transitions', () => {
  it('pins the release and delivers six deterministic sound-paired transitions in both modes', async () => {
    expect(PinnedVersion).toBe('papercraft@0.8.1');
    expect(PinnedCommit).toBe('0419b9c66057f4aa0a2a6e32846393755433b123');
    for (const files of [RuntimeFiles2D, RuntimeFiles3D]) {
      expect(files).toContain('papercraft/paper-transitions.js');
      expect(files).toContain('papercraft/paper-review.js');
    }
    const mod = await load('paper-transitions.js');
    expect(mod.PAPER_TRANSITION_NAMES).toEqual([
      'nested-folds',
      'match-cut',
      'bridge-opening',
      'telescoping-layers',
      'carried-scenery',
      'camera-pass-through',
    ]);
    for (const id of mod.PAPER_TRANSITION_NAMES) {
      const transition = mod.createPaperTransition(id);
      expect(transition.soundCues).toEqual([transition.soundCue]);
      expect(transition.soundCue.sound).toMatch(/^paper-/);
      expect(transition.soundCue.at).toBeGreaterThan(0);
      expect(transition.soundCue.at).toBeLessThan(transition.duration);
      expect(transition.sample(0)).toEqual(transition.sample(-1));
      expect(transition.sample(transition.duration)).toEqual(transition.sample(transition.duration * 2));
      expect(transition.guidance.length).toBeGreaterThan(20);
    }
    const match = mod.createPaperTransition('match-cut', { duration: 2 });
    expect(match.sample(0.49).cut).toBe(0);
    expect(match.sample(1).cut).toBe(1);
    expect(match.soundCue.at).toBe(1);
    expect(() => mod.createPaperTransition('unknown')).toThrow(/Unknown papercraft transition/);

    const motion = await load('paper-motion.js');
    expect(motion.PAPER_FILM_TRANSITIONS).toHaveLength(6);
    expect(motion.checkSightlines).toBeTypeOf('function');
    expect(motion.checkLoopSeam).toBeTypeOf('function');
  });

  it('distinguishes intentional angle wrapping from a real loop seam', async () => {
    const { checkLoopSeam } = await load('paper-review.js');
    expect(checkLoopSeam((t: number) => ({ pos: [1, 2, 3], yaw: t ? Math.PI * 2 : 0 }), { duration: 10 }).ok).toBe(
      true,
    );
    const broken = checkLoopSeam((t: number) => ({ pos: [t, 0, 0], pitchDeg: t * 2 }), { duration: 1 });
    expect(broken.ok).toBe(false);
    expect(broken.issues.map((issue: { kind: string }) => issue.kind)).toEqual(['pos', 'pitchDeg']);
  });
});

describe('papercraft v0.8.1 sightline review', () => {
  it('uses camera projection, hierarchy visibility and actual foreground bounds', async () => {
    const THREE = await import(threeURL);
    const { checkSightlines } = await load('paper-review.js');
    const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 100);
    camera.position.set(0, 0, 5);
    camera.lookAt(0, 0, 0);
    const target = new THREE.Vector3(0, 0, 0);
    expect(checkSightlines(camera, { hero: target }).ok).toBe(true);

    const blocker = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 1), new THREE.MeshBasicMaterial());
    blocker.name = 'foreground-card';
    blocker.position.z = 2;
    const blocked = checkSightlines(camera, { hero: target }, [blocker]);
    expect(blocked.issues).toEqual([{ name: 'hero', kind: 'blocked', by: 'foreground-card' }]);

    blocker.visible = false;
    expect(checkSightlines(camera, { hero: target }, [blocker]).ok).toBe(true);
    const offscreen = checkSightlines(camera, { hero: new THREE.Vector3(100, 0, 0) });
    expect(offscreen.issues[0].kind).toBe('offscreen');
    blocker.geometry.dispose();
    blocker.material.dispose();
  });
});

describe('papercraft review regressions', () => {
  it('snapshots reused state and compares partial or non-finite endpoints safely', async () => {
    const { checkLoopSeam } = await load('paper-review.js');
    for (const objectPosition of [false, true]) {
      const state = { pos: objectPosition ? { x: 0, y: 0, z: 0 } : [0, 0, 0] };
      const result = checkLoopSeam(
        (t: number) => {
          if (Array.isArray(state.pos)) state.pos[0] = t;
          else state.pos.x = t;
          return state;
        },
        { duration: 1 },
      );
      expect(result.ok).toBe(false);
      expect(result.issues[0].kind).toBe('pos');
    }
    for (const field of ['y', 'z']) {
      expect(checkLoopSeam((t: number) => ({ [field]: t }), { duration: 1 }).ok).toBe(false);
    }
    for (const endpoint of [
      { pos: [Number.NaN, 0, 0] },
      { pos: { x: Number.NaN, y: 0, z: 0 } },
      { yaw: Number.NaN },
      { dist: Number.POSITIVE_INFINITY },
    ]) {
      const result = checkLoopSeam((t: number) => (t ? endpoint : { pos: [0, 0, 0], yaw: 0, dist: 1 }), {
        duration: 1,
      });
      expect(result.ok).toBe(false);
      expect(result.issues[0].delta).toBe(Number.POSITIVE_INFINITY);
    }
  });

  it('checks layers only on the target or mesh itself, never on a parent Group', async () => {
    const THREE = await import(threeURL);
    const { checkSightlines } = await load('paper-review.js');
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
    camera.position.set(0, 0, 5);
    camera.lookAt(0, 0, 0);
    camera.layers.set(1);
    const target = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    target.layers.set(1);
    const targetParent = new THREE.Group();
    targetParent.add(target);
    expect(checkSightlines(camera, { hero: target }).ok).toBe(true);

    const blocker = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 1), new THREE.MeshBasicMaterial());
    blocker.name = 'layer-one-card';
    blocker.position.z = 2;
    blocker.layers.set(1);
    const blockerParent = new THREE.Group();
    blockerParent.add(blocker);
    expect(checkSightlines(camera, { hero: target }, [blockerParent]).issues).toEqual([
      { name: 'hero', kind: 'blocked', by: 'layer-one-card' },
    ]);
  });

  it('keeps visible material groups and ignores hidden groups during occlusion', async () => {
    const THREE = await import(threeURL);
    const { checkSightlines } = await load('paper-review.js');
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
    camera.position.set(0, 0, 5);
    camera.lookAt(0, 0, 0);
    const targetMaterials = Array.from({ length: 6 }, () => new THREE.MeshBasicMaterial());
    targetMaterials[0].visible = false;
    const target = new THREE.Mesh(new THREE.BoxGeometry(), targetMaterials);
    expect(checkSightlines(camera, { hero: target }).ok).toBe(true);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 0, 1, 0, 9, -1, 0, 11, -1, 0, 10, 1, 0], 3),
    );
    geometry.addGroup(0, 3, 0);
    geometry.addGroup(3, 3, 1);
    const materials = [
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
    ];
    const blocker = new THREE.Mesh(geometry, materials);
    blocker.position.z = 2;
    materials[1].visible = false;
    expect(checkSightlines(camera, { hero: new THREE.Vector3() }, [blocker]).issues[0].kind).toBe('blocked');
    materials[0].visible = false;
    materials[1].visible = true;
    expect(checkSightlines(camera, { hero: new THREE.Vector3() }, [blocker]).ok).toBe(true);
  });

  it('uses actual triangle geometry after bounds culling so holes stay visible', async () => {
    const THREE = await import(threeURL);
    const { checkSightlines } = await load('paper-review.js');
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
    camera.position.set(0, 0, 5);
    camera.lookAt(0, 0, 0);
    const shape = new THREE.Shape();
    shape.moveTo(-2, -2);
    shape.lineTo(2, -2);
    shape.lineTo(2, 2);
    shape.lineTo(-2, 2);
    shape.closePath();
    const hole = new THREE.Path();
    hole.moveTo(-0.5, -0.5);
    hole.lineTo(0.5, -0.5);
    hole.lineTo(0.5, 0.5);
    hole.lineTo(-0.5, 0.5);
    hole.closePath();
    shape.holes.push(hole);
    const blocker = new THREE.Mesh(
      new THREE.ShapeGeometry(shape),
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
    );
    blocker.name = 'die-cut-card';
    blocker.position.z = 2;
    expect(checkSightlines(camera, { hero: new THREE.Vector3() }, [blocker]).ok).toBe(true);
    const solid = checkSightlines(camera, { hero: new THREE.Vector3(1, 0, 0) }, [blocker]);
    expect(solid.issues).toEqual([{ name: 'hero', kind: 'blocked', by: 'die-cut-card' }]);
  });
});
