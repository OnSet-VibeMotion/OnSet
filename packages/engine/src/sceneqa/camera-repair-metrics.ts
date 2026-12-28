/**
 * Camera violation detection, temporal clustering, and trajectory curvature metrics.
 * Clean-room MIT inspiration: nurikw3/kinoform — no upstream source copied.
 */
import { goRound } from '../gofmt';
import type { CameraMathSample, CameraTrajectory } from './camera-math-probe';
import {
  angleDeg3,
  type CameraRepairConstraints,
  dist3,
  len3,
  pointInsideAabb,
  projectSubjectInCamera,
  scale3,
  segmentIntersectsAabb,
  sub3,
  subjectActiveAt,
  subjectCenterAt,
} from './camera-repair-geometry';

export type CameraViolationKind = 'offscreen' | 'occluded' | 'penetration' | 'jump_cut' | 'static_stall';

export interface CameraRepairViolation {
  kind: CameraViolationKind;
  frame: number;
  timeSec: number;
  severity: number;
  objectId?: string;
  message: string;
  measured?: number;
  limit?: number;
}

export interface TemporalViolationCluster {
  id: string;
  kind: CameraViolationKind;
  startFrame: number;
  endFrame: number;
  frameCount: number;
  peakSeverity: number;
  objectId?: string;
  frames: number[];
  message: string;
}

export interface CameraTrajectoryMetrics {
  sampleCount: number;
  violationCount: number;
  clusterCount: number;
  maxAngularSpeedDegPerSec: number;
  maxLinearSpeed: number;
  maxLinearAccel: number;
  meanCurvature: number;
  maxCurvature: number;
  meanDisplacementFromInput: number;
  maxDisplacementFromInput: number;
}

export interface CameraRepairOptions {
  constraints?: CameraRepairConstraints;
  maxDegPerSec?: number;
  maxAccel?: number;
  maxSpeed?: number;
  maxIterations?: number;
  dykstraIterations?: number;
  minStaticFrames?: number;
  minStaticDurationSec?: number;
  staticPosEps?: number;
  staticAngleEpsDeg?: number;
  clusterGapFrames?: number;
  pinEndpoints?: boolean;
}

export interface CameraRepairReport {
  schema_version: number;
  repaired: boolean;
  converged: boolean;
  iterations: number;
  pinnedFrames: number[];
  clustersBefore: TemporalViolationCluster[];
  clustersAfter: TemporalViolationCluster[];
  violationsBefore: CameraRepairViolation[];
  violationsAfter: CameraRepairViolation[];
  metricsBefore: CameraTrajectoryMetrics;
  metricsAfter: CameraTrajectoryMetrics;
  trajectory: CameraTrajectory;
}

const r6 = (v: number): number => goRound(v * 1e6) / 1e6;

function accelBetween(prev: CameraMathSample, curr: CameraMathSample, next: CameraMathSample): number {
  const dt = curr.timeSec - prev.timeSec;
  const dtN = next.timeSec - curr.timeSec;
  const dv = sub3(
    scale3(sub3(next.position, curr.position), 1 / dtN),
    scale3(sub3(curr.position, prev.position), 1 / dt),
  );
  return len3(dv) / (0.5 * (dt + dtN));
}

function detectSpatialViolations(
  s: CameraMathSample,
  constraints: CameraRepairConstraints,
  aspect: number,
  defaultFov: number,
  out: CameraRepairViolation[],
): void {
  const push = (
    kind: CameraViolationKind,
    severity: number,
    message: string,
    extra: Partial<CameraRepairViolation> = {},
  ) => out.push({ kind, frame: s.frame, timeSec: s.timeSec, severity, message, ...extra });
  if (constraints.floorY !== undefined) {
    const minY = constraints.floorY + (constraints.floorClearance ?? 0.15);
    if (s.position[1] < minY - 1e-4)
      push('penetration', r6(minY - s.position[1]), `Camera penetrates floor clearance at frame ${s.frame}`, {
        objectId: 'floor',
        measured: r6(s.position[1]),
        limit: r6(minY),
      });
  }
  if (constraints.bounds) {
    const { min, max } = constraints.bounds;
    const d = Math.max(...[0, 1, 2].flatMap((a) => [min[a]! - s.position[a]!, s.position[a]! - max[a]!]));
    if (d > 1e-4)
      push('penetration', r6(d), `Camera exits allowed bounds at frame ${s.frame}`, {
        objectId: 'bounds',
        measured: r6(d),
        limit: 0,
      });
  }
  for (const obs of constraints.obstacles ?? []) {
    if (pointInsideAabb(s.position, obs.min, obs.max, (obs.clearance ?? 0.2) - 1e-4))
      push('penetration', 1, `Camera penetrates obstacle "${obs.id}" at frame ${s.frame}`, { objectId: obs.id });
  }
  for (const subj of constraints.subjects ?? []) {
    if (!subjectActiveAt(subj, s.frame)) continue;
    const center = subjectCenterAt(subj, s.frame);
    for (const obs of constraints.obstacles ?? []) {
      const clear = !pointInsideAabb(s.position, obs.min, obs.max, obs.clearance ?? 0.2);
      if (clear && segmentIntersectsAabb(s.position, center, obs.min, obs.max))
        push('occluded', 1, `Subject "${subj.id}" occluded by "${obs.id}" at frame ${s.frame}`, {
          objectId: `${subj.id}:${obs.id}`,
        });
    }
    const margin = subj.marginNdc ?? 0.08;
    const proj = projectSubjectInCamera(
      s.position,
      s.target,
      s.fov ?? defaultFov,
      aspect,
      center,
      subj.radius ?? 0,
      margin,
    );
    if (proj.offscreen) {
      const over = Math.max(Math.abs(proj.ndcX) + proj.angularPadX, Math.abs(proj.ndcY) + proj.angularPadY);
      push(
        'offscreen',
        r6(Math.max(0.1, over - (1 - margin))),
        `Subject "${subj.id}" falls outside frustum at frame ${s.frame}`,
        {
          objectId: subj.id,
          measured: r6(over),
          limit: r6(1 - margin),
        },
      );
    }
  }
}

/** Detects offscreen, occluded, penetration, jump_cut, and static_stall violations per frame. */
export function detectCameraViolations(
  samples: readonly CameraMathSample[],
  constraints: CameraRepairConstraints = {},
  opts: CameraRepairOptions = {},
): CameraRepairViolation[] {
  const aspect = constraints.aspect ?? 16 / 9;
  const defaultFov = constraints.defaultFovDeg ?? 45;
  const maxDeg = opts.maxDegPerSec ?? 10;
  const maxAccel = opts.maxAccel ?? 0.05;
  const minStaticFrames = opts.minStaticFrames ?? 6;
  const minStaticDur = opts.minStaticDurationSec ?? 0.25;
  const cuts = new Set(constraints.declaredCuts ?? []);
  const out: CameraRepairViolation[] = [];

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]!;
    detectSpatialViolations(s, constraints, aspect, defaultFov, out);
    if (i === 0 || cuts.has(s.frame)) continue;
    const prev = samples[i - 1]!;
    const ang = angleDeg3(sub3(prev.target, prev.position), sub3(s.target, s.position)) / (s.timeSec - prev.timeSec);
    if (ang > maxDeg + 1e-3) {
      out.push({
        kind: 'jump_cut',
        frame: s.frame,
        timeSec: s.timeSec,
        severity: r6(ang / Math.max(1e-6, maxDeg)),
        measured: r6(ang),
        limit: maxDeg,
        message: `Angular speed ${r6(ang)} deg/s exceeds ${maxDeg} deg/s at frame ${s.frame}`,
      });
    }
    if (i < samples.length - 1 && !cuts.has(samples[i + 1]!.frame)) {
      const accel = accelBetween(prev, s, samples[i + 1]!);
      if (accel > maxAccel + 1e-4) {
        out.push({
          kind: 'jump_cut',
          frame: s.frame,
          timeSec: s.timeSec,
          severity: r6(accel / Math.max(1e-6, maxAccel)),
          measured: r6(accel),
          limit: maxAccel,
          message: `Linear acceleration ${r6(accel)} exceeds ${maxAccel} at frame ${s.frame}`,
        });
      }
    }
  }
  let runStart = 0;
  for (let i = 1; i <= samples.length; i++) {
    if (i < samples.length && !cuts.has(samples[i]!.frame)) {
      const a = samples[i - 1]!,
        b = samples[i]!;
      if (
        dist3(a.position, b.position) <= (opts.staticPosEps ?? 1e-3) &&
        angleDeg3(sub3(a.target, a.position), sub3(b.target, b.position)) <= (opts.staticAngleEpsDeg ?? 0.05)
      )
        continue;
    }
    const end = i - 1,
      count = end - runStart + 1,
      dur = samples[end]!.timeSec - samples[runStart]!.timeSec;
    if (count >= minStaticFrames && dur >= minStaticDur) {
      for (let k = runStart; k <= end; k++) {
        out.push({
          kind: 'static_stall',
          frame: samples[k]!.frame,
          timeSec: samples[k]!.timeSec,
          severity: r6(dur),
          measured: r6(dur),
          limit: minStaticDur,
          message: `Camera stalled for ${count} frames (${r6(dur)}s)`,
        });
      }
    }
    runStart = i;
  }
  return out;
}

/** Clusters frame violations into contiguous temporal root-cause intervals sorted deterministically. */
export function clusterTemporalViolations(
  violations: readonly CameraRepairViolation[],
  maxGapFrames = 1,
): TemporalViolationCluster[] {
  const sorted = [...violations].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
    const oa = a.objectId ?? '';
    const ob = b.objectId ?? '';
    return oa !== ob ? (oa < ob ? -1 : 1) : a.frame - b.frame;
  });
  const clusters: TemporalViolationCluster[] = [];
  for (const v of sorted) {
    const prev = clusters.at(-1);
    if (
      prev &&
      prev.kind === v.kind &&
      (prev.objectId ?? '') === (v.objectId ?? '') &&
      v.frame - prev.endFrame <= maxGapFrames
    ) {
      if (v.frame !== prev.endFrame) {
        prev.frames.push(v.frame);
        prev.endFrame = v.frame;
        prev.frameCount = prev.frames.length;
      }
      prev.peakSeverity = Math.max(prev.peakSeverity, v.severity);
      continue;
    }
    clusters.push({
      id: '',
      kind: v.kind,
      startFrame: v.frame,
      endFrame: v.frame,
      frameCount: 1,
      peakSeverity: v.severity,
      ...(v.objectId ? { objectId: v.objectId } : {}),
      frames: [v.frame],
      message: '',
    });
  }
  for (const c of clusters) {
    const tag = c.objectId ? `:${c.objectId}` : '';
    c.id = `${c.kind}${tag}:${c.startFrame}-${c.endFrame}`;
    c.message = `${c.kind}${c.objectId ? ` (${c.objectId})` : ''} frames ${c.startFrame}-${c.endFrame} (${c.frameCount}f)`;
  }
  return clusters.sort((a, b) => a.startFrame - b.startFrame || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Computes angular speed, linear speed, acceleration, discrete curvature, and displacement metrics. */
export function computeCameraTrajectoryMetrics(
  samples: readonly CameraMathSample[],
  reference: readonly CameraMathSample[],
  violations: readonly CameraRepairViolation[],
  clusters: readonly TemporalViolationCluster[],
  declaredCuts: readonly number[] = [],
): CameraTrajectoryMetrics {
  const cuts = new Set(declaredCuts);
  let maxAngular = 0;
  let maxSpeed = 0;
  let maxAccel = 0;
  const curvatures: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    if (cuts.has(samples[i]!.frame)) continue;
    const prev = samples[i - 1]!;
    const curr = samples[i]!;
    const dt = curr.timeSec - prev.timeSec;
    maxAngular = Math.max(
      maxAngular,
      angleDeg3(sub3(prev.target, prev.position), sub3(curr.target, curr.position)) / dt,
    );
    maxSpeed = Math.max(maxSpeed, dist3(prev.position, curr.position) / dt);
    if (i < samples.length - 1 && !cuts.has(samples[i + 1]!.frame)) {
      const accel = accelBetween(prev, curr, samples[i + 1]!);
      maxAccel = Math.max(maxAccel, accel);
      curvatures.push(accel);
    }
  }
  let dispSum = 0;
  let maxDisp = 0;
  for (let i = 0; i < samples.length; i++) {
    const d = dist3(samples[i]!.position, reference[i]!.position);
    dispSum += d;
    if (d > maxDisp) maxDisp = d;
  }
  const meanCurv = curvatures.length > 0 ? curvatures.reduce((a, b) => a + b, 0) / curvatures.length : 0;
  return {
    sampleCount: samples.length,
    violationCount: violations.length,
    clusterCount: clusters.length,
    maxAngularSpeedDegPerSec: r6(maxAngular),
    maxLinearSpeed: r6(maxSpeed),
    maxLinearAccel: r6(maxAccel),
    meanCurvature: r6(meanCurv),
    maxCurvature: r6(Math.max(0, ...curvatures)),
    meanDisplacementFromInput: r6(dispSum / samples.length),
    maxDisplacementFromInput: r6(maxDisp),
  };
}
