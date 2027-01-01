import { describe, expect, it } from 'vitest';
import type { ContactObjectInput } from './bvh-contact-lint';
import { ContactLintError, lintContactGraph, parseContactScene } from './bvh-contact-lint';

function box(
  id: string,
  min: [number, number, number],
  max: [number, number, number],
  support = false,
): ContactObjectInput {
  return { id, support, aabb: { min, max } };
}

function move(object: ContactObjectInput, delta: [number, number, number]): ContactObjectInput {
  const aabb = object.aabb!;
  return {
    ...object,
    aabb: {
      min: [aabb.min[0] + delta[0], aabb.min[1] + delta[1], aabb.min[2] + delta[2]],
      max: [aabb.max[0] + delta[0], aabb.max[1] + delta[1], aabb.max[2] + delta[2]],
    },
  };
}

describe('BVH contact graph', () => {
  it('treats a box sitting on the ground or on a support as clean', () => {
    expect(lintContactGraph({ objects: [box('hero', [0, 0, 0], [1, 1, 1])] }).clean).toBe(true);
    const stacked = lintContactGraph({
      objects: [box('table', [0, 0, 0], [2, 1, 2], true), box('hero', [0.2, 1, 0.2], [1, 2, 1])],
    });
    expect(stacked.clean).toBe(true);
    expect(stacked.bvhNodeCount).toBeGreaterThan(0);
  });

  it('reports floating above the nearest support with a negative deltaY', () => {
    const ground = lintContactGraph({ objects: [box('hero', [0, 0.2, 0], [1, 1.2, 1])] });
    expect(ground.counts).toEqual({ floating: 1, sinking: 0, interpenetration: 0 });
    expect(ground.edges[0]).toMatchObject({ kind: 'floating', subject: 'hero', other: 'ground', deltaY: -0.2 });

    const table = lintContactGraph({
      objects: [box('table', [0, 0, 0], [2, 1, 2], true), box('hero', [0.2, 1.25, 0.2], [1, 2, 1])],
    });
    expect(table.edges).toHaveLength(1);
    expect(table.edges[0]).toMatchObject({ other: 'table', depth: 0.25, deltaY: -0.25 });
    expect(table.edges[0]!.action).toContain('deltaY=-0.25');
  });

  it('reports ground sinking and pairwise interpenetration, and the delta clears the issue', () => {
    const boot = box('boot', [0, -0.04, 0], [0.3, 0.2, 0.3]);
    const sunk = lintContactGraph({ objects: [boot] });
    expect(sunk.edges[0]).toMatchObject({ kind: 'sinking', other: 'ground', deltaY: 0.04 });
    expect(lintContactGraph({ objects: [move(boot, sunk.edges[0]!.delta)] }).clean).toBe(true);

    const left = box('a', [0, 0, 0], [1, 1, 1]);
    const right = box('b', [0.7, 0, 0], [1.7, 1, 1]);
    const pair = lintContactGraph({ objects: [left, right] });
    expect(pair.counts.interpenetration).toBe(1);
    expect(pair.edges[0]!.depth).toBeCloseTo(0.3);
    expect(pair.edges[0]!.axis).toBe('x');
    const repaired = lintContactGraph({
      objects: [
        move(left, pair.edges[0]!.subject === 'a' ? pair.edges[0]!.delta : [0, 0, 0]),
        move(right, pair.edges[0]!.subject === 'b' ? pair.edges[0]!.delta : [0, 0, 0]),
      ],
    });
    expect(repaired.counts.interpenetration).toBe(0);
  });

  it('derives an AABB from mesh positions and parses scene tolerances', () => {
    const report = lintContactGraph({
      objects: [{ id: 'rock', mesh: { positions: [0, 0.5, 0, 1, 0.5, 0, 0, 1.5, 1] } }],
    });
    expect(report.edges[0]).toMatchObject({ kind: 'floating', depth: 0.5, deltaY: -0.5 });
    const scene = parseContactScene({
      ground_y: 1,
      float_tolerance: 0.2,
      objects: [{ id: 'cup', aabb: { min: [0, 1.1, 0], max: [0.2, 1.3, 0.2] } }],
    });
    expect(lintContactGraph(scene).clean).toBe(true);
    expect(lintContactGraph({ ...scene, floatTolerance: 0.02 }).counts.floating).toBe(1);
  });

  it('rejects invalid scenes and stays deterministic', () => {
    expect(() => lintContactGraph({ objects: [{ id: 'a' }] })).toThrow(ContactLintError);
    expect(() => lintContactGraph({ objects: [box('ground', [0, 0, 0], [1, 1, 1])] })).toThrow(/ground/);
    expect(() => parseContactScene([])).toThrow(ContactLintError);
    const objects = [box('b', [0, 0.1, 0], [1, 1, 1]), box('a', [0.5, 0, 0], [1.2, 1, 1])];
    const left = lintContactGraph({ objects });
    const right = lintContactGraph({ objects: [...objects].reverse() });
    expect(left.edges).toEqual(right.edges);
  });

  it('lints a few hundred boxes in well under a second', () => {
    const objects: ContactObjectInput[] = [];
    for (let i = 0; i < 400; i++) {
      const x = (i % 20) * 2;
      const z = Math.floor(i / 20) * 2;
      objects.push(box(`b${i}`, [x, 0, z], [x + 0.8, 1, z + 0.8]));
    }
    objects.push(box('floater', [0.1, 1.2, 0.1], [0.5, 2, 0.5]));
    const report = lintContactGraph({ objects });
    expect(report.counts.floating).toBe(1);
    expect(report.edges[0]).toMatchObject({ subject: 'floater', other: 'b0' });
    expect(report.edges[0]?.deltaY).toBeCloseTo(-0.2, 6);
    expect(report.elapsedMs).toBeLessThan(100);
  });
});
