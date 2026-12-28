/**
 * Zero-AI mathematical camera trajectory auto-repair entry point.
 * Clean-room MIT inspiration: nurikw3/kinoform — no upstream source copied.
 */
import type { CameraMathSample, CameraTrajectory } from './camera-math-probe';
import { dist3 } from './camera-repair-geometry';
import {
  type CameraRepairOptions,
  type CameraRepairReport,
  type CameraRepairViolation,
  type CameraTrajectoryMetrics,
  type CameraViolationKind,
  clusterTemporalViolations,
  computeCameraTrajectoryMetrics,
  detectCameraViolations,
  type TemporalViolationCluster,
} from './camera-repair-metrics';
import {
  type CameraObstacleConstraint,
  type CameraRepairConstraints,
  type CameraSubjectConstraint,
  type DykstraProjectionResult,
  type HalfSpace3D,
  projectDykstraHalfSpaces,
  solveSegmentTrajectory,
} from './camera-repair-solver';

export type {
  CameraObstacleConstraint,
  CameraRepairConstraints,
  CameraRepairOptions,
  CameraRepairReport,
  CameraRepairViolation,
  CameraSubjectConstraint,
  CameraTrajectoryMetrics,
  CameraViolationKind,
  DykstraProjectionResult,
  HalfSpace3D,
  TemporalViolationCluster,
};
export { clusterTemporalViolations, computeCameraTrajectoryMetrics, detectCameraViolations, projectDykstraHalfSpaces };

export const CameraRepairSchemaVersion = 1;

const finiteVec = (v: readonly number[]): boolean =>
  Array.isArray(v) && v.length === 3 && v.every((x) => Number.isFinite(x));

function validateTrajectory(samples: readonly CameraMathSample[]): void {
  if (!Array.isArray(samples) || samples.length === 0) {
    throw new Error('Camera repair requires at least 1 trajectory sample');
  }
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]!;
    if (!Number.isSafeInteger(s.frame) || s.frame < 0 || !Number.isFinite(s.timeSec)) {
      throw new Error(`Invalid camera frame/time at index ${i}`);
    }
    if (!finiteVec(s.position) || !finiteVec(s.target)) {
      throw new Error(`Non-finite camera vector at frame ${s.frame}`);
    }
    if (dist3(s.position, s.target) <= 1e-8) {
      throw new Error(`Degenerate zero-length look vector at frame ${s.frame}`);
    }
    if (s.fov !== undefined && (!Number.isFinite(s.fov) || s.fov <= 0 || s.fov >= 180)) {
      throw new Error(`Invalid camera fov at frame ${s.frame}`);
    }
    if (i > 0 && s.timeSec <= samples[i - 1]!.timeSec) {
      throw new Error(`Camera timeSec must strictly increase at frame ${s.frame}`);
    }
  }
}

/** Repairs a camera trajectory purely mathematically without altering scene physics. */
export function repairCameraTrajectory(
  input: readonly CameraMathSample[] | CameraTrajectory,
  options: CameraRepairOptions = {},
): CameraRepairReport {
  const trajectory = Array.isArray(input) ? undefined : (input as CameraTrajectory);
  const rawSamples = Array.isArray(input) ? input : trajectory!.samples;
  validateTrajectory(rawSamples);
  const declaredCuts = [...(options.constraints?.declaredCuts ?? trajectory?.declaredCuts ?? [])].sort((a, b) => a - b);
  const constraints: CameraRepairConstraints = { ...options.constraints, declaredCuts };
  const maxDegPerSec = options.maxDegPerSec ?? 10;
  const maxAccel = options.maxAccel ?? 0.05;
  const gapFrames = options.clusterGapFrames ?? 1;
  const pinEndpoints = options.pinEndpoints ?? constraints.pinEndpoints ?? true;

  const violationsBefore = detectCameraViolations(rawSamples, constraints, { ...options, maxDegPerSec, maxAccel });
  const clustersBefore = clusterTemporalViolations(violationsBefore, gapFrames);
  const metricsBefore = computeCameraTrajectoryMetrics(
    rawSamples,
    rawSamples,
    violationsBefore,
    clustersBefore,
    declaredCuts,
  );

  const cutSet = new Set(declaredCuts);
  const globalPinned = new Set(constraints.pinnedFrames ?? []);
  const segments: Array<{ start: number; end: number }> = [];
  let segStart = 0;
  for (let i = 1; i < rawSamples.length; i++) {
    if (cutSet.has(rawSamples[i]!.frame)) {
      segments.push({ start: segStart, end: i - 1 });
      segStart = i;
    }
  }
  segments.push({ start: segStart, end: rawSamples.length - 1 });

  const repairedSamples: CameraMathSample[] = [];
  const pinnedOut: number[] = [];
  let totalIters = 0;
  let allConverged = true;

  for (const seg of segments) {
    const slice = rawSamples.slice(seg.start, seg.end + 1);
    const localPinned = new Set<number>(pinEndpoints ? [0, slice.length - 1] : []);
    const frameToLocal = new Map<number, number>();
    slice.forEach((s, idx) => {
      frameToLocal.set(s.frame, idx);
      if (globalPinned.has(s.frame)) localPinned.add(idx);
    });
    for (const idx of [...localPinned].sort((a, b) => a - b)) pinnedOut.push(slice[idx]!.frame);
    const violatingIndices = new Set<number>();
    const staticStallRanges: Array<[number, number]> = [];
    for (const c of clustersBefore) {
      if (c.startFrame < slice[0]!.frame || c.endFrame > slice.at(-1)!.frame) continue;
      for (const f of c.frames) {
        const li = frameToLocal.get(f);
        if (li !== undefined) violatingIndices.add(li);
      }
      if (c.kind === 'static_stall') {
        const sIdx = frameToLocal.get(c.startFrame);
        const eIdx = frameToLocal.get(c.endFrame);
        if (sIdx !== undefined && eIdx !== undefined && eIdx - sIdx >= 2) staticStallRanges.push([sIdx, eIdx]);
      }
    }
    const solved = solveSegmentTrajectory(slice, localPinned, constraints, {
      maxDegPerSec,
      maxAccel,
      maxSpeed: options.maxSpeed,
      maxIterations: options.maxIterations ?? 40,
      dykstraIterations: options.dykstraIterations ?? 32,
      aspect: constraints.aspect ?? 16 / 9,
      defaultFovDeg: constraints.defaultFovDeg ?? 45,
      violatingIndices,
      staticStallRanges,
    });
    totalIters = Math.max(totalIters, solved.iterations);
    if (!solved.converged) allConverged = false;
    repairedSamples.push(...solved.samples);
  }

  const violationsAfter = detectCameraViolations(repairedSamples, constraints, { ...options, maxDegPerSec, maxAccel });
  const clustersAfter = clusterTemporalViolations(violationsAfter, gapFrames);
  const metricsAfter = computeCameraTrajectoryMetrics(
    repairedSamples,
    rawSamples,
    violationsAfter,
    clustersAfter,
    declaredCuts,
  );

  return {
    schema_version: CameraRepairSchemaVersion,
    repaired: metricsAfter.maxDisplacementFromInput > 1e-6 || violationsBefore.length > violationsAfter.length,
    converged: allConverged,
    iterations: totalIters,
    pinnedFrames: [...new Set(pinnedOut)].sort((a, b) => a - b),
    clustersBefore,
    clustersAfter,
    violationsBefore,
    violationsAfter,
    metricsBefore,
    metricsAfter,
    trajectory: {
      samples: repairedSamples,
      ...(declaredCuts.length > 0 ? { declaredCuts } : {}),
      ...(trajectory?.mode ? { mode: trajectory.mode } : {}),
    },
  };
}
