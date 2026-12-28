import { describe, expect, it } from 'vitest';
import { marshalIndent } from '../gojson';
import type { CameraMathSample } from './camera-math-probe';
import {
  clusterTemporalViolations,
  detectCameraViolations,
  projectDykstraHalfSpaces,
  repairCameraTrajectory,
} from './camera-repair';

function linearSamples(
  count: number,
  fps: number,
  posFn: (i: number) => [number, number, number],
  tgtFn: (i: number) => [number, number, number],
): CameraMathSample[] {
  return Array.from({ length: count }, (_, i) => ({
    frame: i,
    timeSec: i / fps,
    position: posFn(i),
    target: tgtFn(i),
    fov: 45,
  }));
}

describe('camera-repair solver and clustering', () => {
  it('projects accurately onto intersecting half-spaces with Dykstra algorithm', () => {
    const res = projectDykstraHalfSpaces(
      [1, -2, -3],
      [
        { normal: [0, 1, 0], offset: 0.5, source: 'floor' },
        { normal: [0, 0, 1], offset: 1.0, source: 'wall' },
      ],
    );
    expect(res.converged).toBe(true);
    expect(res.maxResidual).toBeLessThanOrEqual(1e-6);
    expect(res.point[0]).toBeCloseTo(1, 5);
    expect(res.point[1]).toBeCloseTo(0.5, 5);
    expect(res.point[2]).toBeCloseTo(1.0, 5);
  });

  it('clusters all 5 violation types into contiguous deterministic root-cause intervals', () => {
    const clusters = clusterTemporalViolations([
      { kind: 'penetration', frame: 5, timeSec: 0.5, severity: 1, objectId: 'box', message: 'a' },
      { kind: 'penetration', frame: 6, timeSec: 0.6, severity: 2, objectId: 'box', message: 'b' },
      { kind: 'offscreen', frame: 2, timeSec: 0.2, severity: 0.4, objectId: 'hero', message: 'c' },
      { kind: 'offscreen', frame: 3, timeSec: 0.3, severity: 0.8, objectId: 'hero', message: 'd' },
      { kind: 'occluded', frame: 8, timeSec: 0.8, severity: 1, objectId: 'hero:wall', message: 'e' },
      { kind: 'jump_cut', frame: 10, timeSec: 1.0, severity: 3, message: 'f' },
      { kind: 'static_stall', frame: 12, timeSec: 1.2, severity: 0.5, message: 'g' },
      { kind: 'static_stall', frame: 13, timeSec: 1.3, severity: 0.5, message: 'h' },
    ]);
    expect(clusters.map((c) => c.id)).toEqual([
      'offscreen:hero:2-3',
      'penetration:box:5-6',
      'occluded:hero:wall:8-8',
      'jump_cut:10-10',
      'static_stall:12-13',
    ]);
    expect(clusters[0]?.peakSeverity).toBe(0.8);
    expect(clusters[1]?.frameCount).toBe(2);
  });

  it('repairs penetration and floor violations while keeping pinned endpoints and obstacles intact', () => {
    const samples = linearSamples(
      12,
      10,
      (i) => (i >= 4 && i <= 7 ? [0, -0.4, 5] : [0, 1.2, 5]),
      () => [0, 1.0, 0],
    );
    const obstacle = { id: 'crate', min: [-1, -1, 4.5] as const, max: [1, 0.5, 5.5] as const, clearance: 0.2 };
    const obstacleSnap = marshalIndent(obstacle);
    const report = repairCameraTrajectory(samples, {
      constraints: { floorY: 0, floorClearance: 0.2, obstacles: [obstacle] },
      maxDegPerSec: 20,
      maxAccel: 5,
    });
    expect(report.clustersBefore.some((c) => c.kind === 'penetration')).toBe(true);
    expect(report.pinnedFrames).toEqual([0, 11]);
    expect(report.trajectory.samples[0]!.position).toEqual(samples[0]!.position);
    expect(report.trajectory.samples[11]!.position).toEqual(samples[11]!.position);
    for (const s of report.trajectory.samples) {
      expect(s.position[1]).toBeGreaterThanOrEqual(0.2 - 1e-4);
    }
    expect(report.violationsAfter.filter((v) => v.kind === 'penetration')).toHaveLength(0);
    expect(marshalIndent(obstacle)).toBe(obstacleSnap);
  });

  it('repairs occluded and offscreen subject frames via pullback and clearance planes', () => {
    const samples = linearSamples(
      9,
      10,
      () => [0, 1, 6],
      () => [8, 1, 0],
    );
    const report = repairCameraTrajectory(samples, {
      constraints: {
        subjects: [{ id: 'hero', center: [0, 1, 0], radius: 0.4, startFrame: 1, endFrame: 7 }],
        obstacles: [{ id: 'pillar', min: [-0.4, 0, 2.5], max: [0.4, 3, 3.5], clearance: 0.2 }],
        pinnedFrames: [0, 8],
      },
      maxDegPerSec: 120,
      maxAccel: 50,
      maxIterations: 50,
    });
    expect(report.violationsBefore.some((v) => v.kind === 'occluded')).toBe(true);
    expect(report.violationsBefore.some((v) => v.kind === 'offscreen')).toBe(true);
    expect(report.violationsAfter.length).toBeLessThan(report.violationsBefore.length);
  });

  it('smooths jump-cut and curvature spikes without bleeding across declared cuts', () => {
    const samples = linearSamples(
      14,
      10,
      (i) => {
        if (i === 3) return [0.9, 1.5, 5];
        if (i >= 7) return [4, 2, 6];
        return [i * 0.02, 1.5, 5];
      },
      (i) => {
        if (i === 3) return [1.2, 1.5, 0];
        if (i >= 7) return [4, 1.5, 0];
        return [0, 1.5, 0];
      },
    );
    const before = repairCameraTrajectory({ samples, declaredCuts: [7] }, { maxDegPerSec: 10, maxAccel: 0.05 });
    expect(before.metricsBefore.maxCurvature).toBeGreaterThan(before.metricsAfter.maxCurvature);
    expect(before.metricsBefore.maxAngularSpeedDegPerSec).toBeGreaterThan(before.metricsAfter.maxAngularSpeedDegPerSec);
    expect(before.pinnedFrames).toEqual([0, 6, 7, 13]);
    expect(before.trajectory.samples[6]!.position).toEqual(samples[6]!.position);
    expect(before.trajectory.samples[7]!.position).toEqual(samples[7]!.position);
  });

  it('detects static_stall and injects deterministic smooth micro-motion', () => {
    const samples = linearSamples(
      12,
      10,
      () => [0, 1, 5],
      () => [0, 1, 0],
    );
    const viols = detectCameraViolations(samples, {}, { minStaticFrames: 6, minStaticDurationSec: 0.4 });
    expect(viols.some((v) => v.kind === 'static_stall')).toBe(true);
    const r1 = repairCameraTrajectory(samples, { minStaticFrames: 6, minStaticDurationSec: 0.4, maxAccel: 2 });
    const r2 = repairCameraTrajectory(samples, { minStaticFrames: 6, minStaticDurationSec: 0.4, maxAccel: 2 });
    expect(r1.metricsAfter.maxDisplacementFromInput).toBeGreaterThan(0);
    expect(marshalIndent(r1)).toBe(marshalIndent(r2));
  });
});
