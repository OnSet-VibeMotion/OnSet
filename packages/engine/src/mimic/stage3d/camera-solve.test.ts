import { describe, expect, it } from 'vitest';
import { leaveOneOutCheck, type StageCorrespondence, solveStageCamera } from './camera-solve';
import type { Vec3 } from './types';

const imageSize = { width: 1280, height: 720 };
const position: Vec3 = [6, -8, 5];
const target: Vec3 = [0, 0, 1];
const focalPx = 1200;

function unit(value: Vec3): Vec3 {
  const length = Math.hypot(...value);
  return value.map((item) => item / length) as Vec3;
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot(a: Vec3, b: Vec3): number {
  return a.reduce((sum, value, index) => sum + value * b[index]!, 0);
}

const forward = unit(target.map((value, index) => value - position[index]!) as Vec3);
const right = unit(cross(forward, [0, 0, 1]));
const down = cross(forward, right);
const rotation = [right, down, forward];

function syntheticCorrespondences(): StageCorrespondence[] {
  const worlds: Vec3[] = [
    [-2, -1, 0],
    [2, -1, 0],
    [2, 2, 0],
    [-2, 2, 0],
    [-2, -1, 3],
    [2, -1, 3],
    [2, 2, 3],
    [-2, 2, 3],
    [0.4, 0.7, 1.2],
  ];
  return worlds.map((world, index) => {
    const relative = world.map((value, axis) => value - position[axis]!) as Vec3;
    const camera = rotation.map((row) => dot(row, relative));
    return {
      id: `p${index}`,
      world,
      pixel: [640 + (focalPx * camera[0]!) / camera[2]!, 360 + (focalPx * camera[1]!) / camera[2]!],
      label: `corner-${index}`,
    };
  });
}

describe('Stage3D normalized DLT camera solver', () => {
  it('recovers an exact synthetic camera and per-point reprojection errors', () => {
    const solution = solveStageCamera(syntheticCorrespondences(), imageSize);
    expect(solution.rmsPx).toBeLessThan(1e-6);
    expect(solution.maxPx).toBeLessThan(1e-6);
    expect(solution.focalPx).toBeCloseTo(focalPx, 5);
    expect(solution.principalPoint[0]).toBeCloseTo(640, 5);
    expect(solution.principalPoint[1]).toBeCloseTo(360, 5);
    expect(solution.fovDeg).toBeCloseTo((2 * Math.atan(1280 / 2400) * 180) / Math.PI, 8);
    solution.position.forEach((value, index) => expect(value).toBeCloseTo(position[index]!, 5));
    solution.target.forEach((value, index) => expect(value).toBeCloseTo(position[index]! + forward[index]!, 5));
    expect(solution.points).toHaveLength(9);
    expect(solution.points.every((point) => point.depth > 0)).toBe(true);
  });

  it('flags only the injected correspondence with deterministic leave-one-out checks', () => {
    const points = syntheticCorrespondences();
    points[4]!.pixel = [points[4]!.pixel[0] + 180, points[4]!.pixel[1] - 110];
    const solution = solveStageCamera(points, imageSize, { leaveOneOut: true, outlierThresholdPx: 5 });
    expect(solution.leaveOneOut?.outliers).toEqual(['p4']);
    const outlier = solution.leaveOneOut?.checks.find((check) => check.id === 'p4');
    expect(outlier?.holdOutErrorPx).toBeGreaterThan(100);
    expect(outlier?.retainedRmsPx).toBeLessThan(1e-6);
    expect(outlier?.positionDriftM).toBeGreaterThan(1);
    expect(solution.leaveOneOut?.checks.map((check) => check.id)).toEqual(points.map((point) => point.id).sort());
    expect(leaveOneOutCheck(points, imageSize, { outlierThresholdPx: 5 }).outliers).toEqual(['p4']);
  });

  it('honors focal bounds and rejects insufficient or non-finite input', () => {
    const points = syntheticCorrespondences();
    const bounded = solveStageCamera(points, imageSize, { focalBounds: { minPx: 900, maxPx: 1000 } });
    expect(bounded.focalPx).toBe(1000);
    expect(Number.isFinite(bounded.rmsPx)).toBe(true);
    expect(() => solveStageCamera(points.slice(0, 5), imageSize)).toThrow('至少需要 6');
    points[0]!.world[0] = Number.NaN;
    expect(() => solveStageCamera(points, imageSize)).toThrow('有限数字');
    expect(() => leaveOneOutCheck(points.slice(0, 6), imageSize)).toThrow('至少需要 7');
  });
});
