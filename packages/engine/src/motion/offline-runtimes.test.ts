import { describe, expect, it } from 'vitest';
import { createCloth, inferPinnedVerticesFromWeights } from '../../../../assets/runtime/cloth-sim.js';
import {
  applyPoseToSkeleton,
  createMotionPlayer,
  evaluateMotionClip,
  parseBVH as parseRuntimeBVH,
} from '../../../../assets/runtime/motion-bvh.js';
import { generateMotionClip, parseBVH, sampleMotionClip, serializeBVH } from './index';

interface FakeBone {
  name: string;
  quaternion: { values: number[]; set(...values: number[]): void };
  position: { values: number[]; set(...values: number[]): void };
}

function fakeBone(name: string): FakeBone {
  return {
    name,
    quaternion: {
      values: [],
      set(...values: number[]) {
        this.values = values;
      },
    },
    position: {
      values: [],
      set(...values: number[]) {
        this.values = values;
      },
    },
  };
}

describe('offline motion-bvh.js runtime', () => {
  it('matches engine sampling at exact times and applies poses through bone aliases', () => {
    const clip = generateMotionClip({ preset: 'walk', durationSec: 1, fps: 20, seed: 7 });
    const expected = sampleMotionClip(clip, 0.525);
    const actual = evaluateMotionClip(clip, 0.525);
    expect(actual.timeSec).toBeCloseTo(expected.timeSec, 12);
    expect(actual.values).toEqual(expected.values);
    const bones = clip.bones.map((bone) =>
      fakeBone(bone.name === 'LeftLowerArm' ? 'forearm.L' : `mixamorig:${bone.name}`),
    );
    expect(applyPoseToSkeleton({ bones }, actual)).toBe(21);
    expect(bones.every((bone) => bone.quaternion.values.length === 4)).toBe(true);
    expect(bones.every((bone) => bone.quaternion.values.every(Number.isFinite))).toBe(true);
    expect(bones[0]!.position.values).toEqual(expected.rootPosition);
  });

  it('parses BVH independently and creates a repeatable player', () => {
    const clip = generateMotionClip({ preset: 'wave-hello', durationSec: 0.5, fps: 12 });
    const text = serializeBVH(clip);
    const runtimeClip = parseRuntimeBVH(text);
    expect(runtimeClip.bones.map((bone: { name: string }) => bone.name)).toEqual(
      parseBVH(text).bones.map((bone) => bone.name),
    );
    const player = createMotionPlayer(text);
    expect(player.evaluate(0.25).values).toEqual(player.evaluate(0.25).values);
    expect(player.evaluate(0.25).values.every(Number.isFinite)).toBe(true);
    const bones = clip.bones.map((bone) => fakeBone(bone.name));
    expect(player.apply(bones, 0.25)).toBe(21);
    expect(() => evaluateMotionClip(clip, Number.NaN)).toThrow(/finite/);
  });
});

describe('deterministic cloth-sim.js runtime', () => {
  it('infers pin anchors from dense and influence-object skin weights', () => {
    expect(
      inferPinnedVerticesFromWeights(
        [
          [1, 0],
          [0.2, 0.8],
          [0.9, 0.1],
        ],
        { anchorBones: [0], threshold: 0.8 },
      ),
    ).toEqual([0, 2]);
    const influences = [
      [
        { bone: 2, weight: 0.9 },
        { bone: 0, weight: 0.1 },
      ],
      [{ bone: 0, weight: 1 }],
    ];
    expect(inferPinnedVerticesFromWeights(influences, { anchorBones: [2] })).toEqual([0]);
    expect(inferPinnedVerticesFromWeights({ array: [1, 0, 0, 0, 0, 1, 0, 0], itemSize: 4 }, [1])).toEqual([1]);
  });

  it('supports grid shapes and produces identical state across caller delta partitions', () => {
    const options = {
      shape: 'robe',
      columns: 4,
      rows: 4,
      width: 1.2,
      height: 1.5,
      origin: [0, 1.5, 0],
      fixedDeltaSec: 1 / 120,
      wind: [0.4, 0, 0.2],
      colliders: [{ type: 'sphere', center: [0, 0.8, 0], radius: 0.25 }],
    };
    const a = createCloth(options);
    const b = createCloth(options);
    expect(a.pinnedVertices).toEqual([0, 1, 2, 3, 4]);
    expect(a.indices.length).toBe(4 * 4 * 6);
    a.step(0.1);
    for (let i = 0; i < 10; i++) b.step(0.01);
    expect(Array.from(a.positions)).toEqual(Array.from(b.positions));
    expect(a.timeSec).toBeCloseTo(b.timeSec, 12);
    expect(Array.from(a.positions).every(Number.isFinite)).toBe(true);
  });

  it('resolves sphere/capsule contacts and reset removes all velocity and accumulator state', () => {
    const cloth = createCloth({
      shape: 'cape',
      columns: 3,
      rows: 5,
      origin: [0, 1.4, 0],
      colliders: [{ type: 'capsule', a: [0, 0.1, 0], b: [0, 1, 0], radius: 0.18 }],
    });
    const rest = Array.from(cloth.positions);
    expect(Array.from(cloth.previousPositions)).toEqual(rest);
    cloth.step(0.25);
    expect(cloth.timeSec).toBeGreaterThan(0);
    expect(Array.from(cloth.positions)).not.toEqual(rest);
    cloth.reset();
    expect(cloth.timeSec).toBe(0);
    expect(Array.from(cloth.positions)).toEqual(rest);
    expect(Array.from(cloth.previousPositions)).toEqual(rest);
    cloth.step(0.05);
    const fresh = createCloth({
      shape: 'cape',
      columns: 3,
      rows: 5,
      origin: [0, 1.4, 0],
      colliders: [{ type: 'capsule', a: [0, 0.1, 0], b: [0, 1, 0], radius: 0.18 }],
    });
    fresh.step(0.05);
    expect(Array.from(cloth.positions)).toEqual(Array.from(fresh.positions));
  });

  it('updates Three.js-compatible geometry attributes without a Three.js import', () => {
    const cloth = createCloth({ columns: 1, rows: 1 });
    const values: number[][] = Array.from({ length: 4 }, () => []);
    let normals = 0;
    const geometry = {
      attributes: {
        position: {
          count: 4,
          needsUpdate: false,
          setXYZ(index: number, ...xyz: number[]) {
            values[index] = xyz;
          },
        },
      },
      computeVertexNormals() {
        normals++;
      },
      computeBoundingSphere() {},
    };
    cloth.step(1 / 60);
    cloth.applyToGeometry(geometry);
    expect(geometry.attributes.position.needsUpdate).toBe(true);
    expect(values[3]).toHaveLength(3);
    expect(normals).toBe(1);
    expect(() => createCloth({ wind: [Number.NaN, 0, 0] })).toThrow(/finite/);
  });
});
