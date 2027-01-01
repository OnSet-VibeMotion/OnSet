import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { assetsBase } from '../assets';
import {
  createTerrainSurface,
  listTerrainProfiles,
  TERRAIN_RUNTIME_MODULE,
  TERRAIN_SURFACE_IDS,
  type TerrainSurfaceId,
} from './natural-terrain-presets';

const runtime = () => import(pathToFileURL(`${assetsBase()}/${TERRAIN_RUNTIME_MODULE}`).href);

describe('natural terrain presets', () => {
  it('exposes the eight ground surfaces and deterministic height, normal, wetness, and wear', () => {
    expect(listTerrainProfiles().map((item) => item.id)).toEqual([...TERRAIN_SURFACE_IDS]);
    for (const id of TERRAIN_SURFACE_IDS) {
      const a = createTerrainSurface(id);
      const b = createTerrainSurface(id);
      for (const [x, z] of [
        [0, 0],
        [1.25, -0.4],
        [-2.2, 3.1],
      ] as const) {
        expect(a.sampleHeight(x, z)).toBe(b.sampleHeight(x, z));
        const normal = a.sampleNormal(x, z);
        expect(Math.hypot(...normal)).toBeCloseTo(1, 8);
        expect(normal[1]).toBeGreaterThan(0);
        expect(a.sampleWetness(x, z)).toBeGreaterThanOrEqual(0);
        expect(a.sampleWetness(x, z)).toBeLessThanOrEqual(1);
        expect(a.sampleWear(x, z)).toBeGreaterThanOrEqual(0);
        expect(a.sampleWear(x, z)).toBeLessThanOrEqual(1);
        expect(a.sample(x, z).height).toBe(a.sampleHeight(x, z));
      }
    }
    let asphalt = 0;
    let sand = 0;
    for (let i = 0; i < 12; i++) {
      asphalt = Math.max(asphalt, Math.abs(createTerrainSurface('wet_asphalt').sampleHeight(i * 0.37, i * 0.19)));
      sand = Math.max(sand, Math.abs(createTerrainSurface('sand').sampleHeight(i * 0.37, i * 0.19)));
    }
    expect(asphalt).toBeLessThan(0.03);
    expect(sand).toBeGreaterThan(asphalt);
  });

  it('shares footprint and tire-rut deformation between height samples and the buffers', () => {
    const mesh = createTerrainSurface('mud');
    const before = mesh.sampleHeight(0, 0);
    const beforeWear = mesh.sampleWear(0, 0);
    mesh.stamp({ kind: 'foot', x: 0, z: 0, radius: 0.45, depth: 0.08 });
    const after = mesh.sampleHeight(0, 0);
    expect(after).toBeLessThan(before - 0.02);
    expect(mesh.sampleHeight(0, 0)).toBe(after);
    expect(mesh.sampleWear(0, 0)).toBeGreaterThan(beforeWear);
    expect(mesh.displacement.some((value) => value < 0)).toBe(true);
    expect(mesh.wearAdd.some((value) => value > 0)).toBe(true);

    const far = createTerrainSurface('sand');
    const untouched = far.sampleHeight(0, 0);
    far.stamp({ kind: 'foot', x: 6, z: 6, radius: 0.2, depth: 0.1 });
    expect(far.sampleHeight(0, 0)).toBe(untouched);

    const road = createTerrainSurface('wet_asphalt');
    const plain = createTerrainSurface('wet_asphalt');
    road.stamp({ kind: 'tire', x: 0, z: 0, yaw: 0, radius: 0.2, depth: 0.08, length: 2, width: 0.45 });
    expect(road.sampleHeight(0.8, 0)).toBeLessThan(plain.sampleHeight(0.8, 0) - 0.01);
    expect(road.sampleHeight(0, 0.8)).toBeCloseTo(plain.sampleHeight(0, 0.8), 8);
    expect(() => road.stamp({ kind: 'foot', x: 0, z: 0, radius: 0, depth: 0.1 })).toThrow(/正数/);
  });

  it('matches the cinema runtime helper', async () => {
    const browser = (await runtime()) as {
      createTerrainSurface: (id: TerrainSurfaceId) => {
        sampleHeight(x: number, z: number): number;
        sampleNormal(x: number, z: number): number[];
        stamp(mark: { kind: 'foot'; x: number; z: number; radius: number; depth: number }): void;
        sampleWear(x: number, z: number): number;
      };
    };
    for (const id of TERRAIN_SURFACE_IDS) {
      const engine = createTerrainSurface(id);
      const stage = browser.createTerrainSurface(id);
      expect(stage.sampleHeight(1.7, -0.8)).toBe(engine.sampleHeight(1.7, -0.8));
      expect(stage.sampleNormal(-0.4, 2.2)).toEqual(engine.sampleNormal(-0.4, 2.2));
      engine.stamp({ kind: 'foot', x: 0.3, z: -0.2, radius: 0.35, depth: 0.05 });
      stage.stamp({ kind: 'foot', x: 0.3, z: -0.2, radius: 0.35, depth: 0.05 });
      expect(stage.sampleHeight(0.3, -0.2)).toBe(engine.sampleHeight(0.3, -0.2));
      expect(stage.sampleWear(0.3, -0.2)).toBe(engine.sampleWear(0.3, -0.2));
    }
  });
});
