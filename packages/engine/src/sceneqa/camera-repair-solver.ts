/**
 * Iterative Dykstra half-space projection and C1 velocity / second-order curvature
 * smoothing solver for zero-AI camera trajectory auto-repair.
 * Clean-room MIT inspiration: nurikw3/kinoform — no upstream source copied.
 */
import type { CameraMathSample } from './camera-math-probe';
import {
  add3,
  angleDeg3,
  buildOcclusionHalfSpace,
  type CameraObstacleConstraint,
  type CameraRepairConstraints,
  type CameraSubjectConstraint,
  clone3,
  closestExitHalfSpaceFromAabb,
  cross3,
  dist3,
  dot3,
  EPS,
  FALLBACK_UP,
  type HalfSpace3D,
  len3,
  type MutableVec3,
  norm3,
  pointInsideAabb,
  projectSubjectInCamera,
  scale3,
  segmentIntersectsAabb,
  sub3,
  subjectActiveAt,
  subjectCenterAt,
  type Vec3,
  WORLD_UP,
} from './camera-repair-geometry';

export type { CameraObstacleConstraint, CameraRepairConstraints, CameraSubjectConstraint, HalfSpace3D, Vec3 };

export interface DykstraProjectionResult {
  point: MutableVec3;
  iterations: number;
  converged: boolean;
  maxResidual: number;
}

export interface SolveSegmentOptions {
  maxDegPerSec: number;
  maxAccel: number;
  maxSpeed?: number;
  maxIterations: number;
  dykstraIterations: number;
  aspect: number;
  defaultFovDeg: number;
  violatingIndices: ReadonlySet<number>;
  staticStallRanges: ReadonlyArray<readonly [number, number]>;
}

/** Iterative Dykstra projection onto the intersection of linear half-spaces dot(n, x) >= offset. */
export function projectDykstraHalfSpaces(
  point: Vec3,
  halfSpaces: readonly HalfSpace3D[],
  maxIterations = 32,
  tolerance = 1e-6,
): DykstraProjectionResult {
  const x = clone3(point);
  const planes = halfSpaces
    .map((h) => {
      const l = len3(h.normal);
      return l <= EPS ? null : { n: [h.normal[0] / l, h.normal[1] / l, h.normal[2] / l] as Vec3, b: h.offset / l };
    })
    .filter((h): h is { n: Vec3; b: number } => h !== null);
  if (planes.length === 0) return { point: x, iterations: 0, converged: true, maxResidual: 0 };

  const inc: MutableVec3[] = planes.map(() => [0, 0, 0]);
  let iterations = 0;
  let maxResidual = Infinity;
  let converged = false;
  for (let iter = 1; iter <= maxIterations; iter++) {
    iterations = iter;
    let maxDelta = 0;
    for (let k = 0; k < planes.length; k++) {
      const { n, b } = planes[k]!;
      const p = inc[k]!;
      const y: MutableVec3 = [x[0] + p[0], x[1] + p[1], x[2] + p[2]];
      const viol = n[0] * y[0] + n[1] * y[1] + n[2] * y[2] - b;
      const shift = viol < 0 ? -viol : 0;
      const nx = y[0] + shift * n[0];
      const ny = y[1] + shift * n[1];
      const nz = y[2] + shift * n[2];
      maxDelta = Math.max(maxDelta, Math.hypot(nx - x[0], ny - x[1], nz - x[2]));
      p[0] = y[0] - nx;
      p[1] = y[1] - ny;
      p[2] = y[2] - nz;
      x[0] = nx;
      x[1] = ny;
      x[2] = nz;
    }
    maxResidual = planes.reduce((m, { n, b }) => Math.max(m, b - dot3(n, x)), 0);
    if (maxDelta <= tolerance && maxResidual <= tolerance) {
      converged = true;
      break;
    }
  }
  return { point: x, iterations, converged, maxResidual };
}

/** Collects active geometric & visibility half-space constraints for a camera sample. */
export function buildFrameHalfSpaces(
  pos: Vec3,
  target: Vec3,
  fovDeg: number,
  frame: number,
  constraints: CameraRepairConstraints,
  aspect: number,
): HalfSpace3D[] {
  const planes: HalfSpace3D[] = [];
  if (constraints.bounds) {
    const { min, max } = constraints.bounds;
    planes.push(
      { normal: [1, 0, 0], offset: min[0], source: 'bounds:minX' },
      { normal: [-1, 0, 0], offset: -max[0], source: 'bounds:maxX' },
      { normal: [0, 1, 0], offset: min[1], source: 'bounds:minY' },
      { normal: [0, -1, 0], offset: -max[1], source: 'bounds:maxY' },
      { normal: [0, 0, 1], offset: min[2], source: 'bounds:minZ' },
      { normal: [0, 0, -1], offset: -max[2], source: 'bounds:maxZ' },
    );
  }
  if (constraints.floorY !== undefined) {
    planes.push({
      normal: [0, 1, 0],
      offset: constraints.floorY + (constraints.floorClearance ?? 0.15),
      source: 'floor',
    });
  }
  for (const obs of constraints.obstacles ?? []) {
    const clr = obs.clearance ?? 0.2;
    if (pointInsideAabb(pos, obs.min, obs.max, clr)) {
      planes.push(closestExitHalfSpaceFromAabb(pos, obs.min, obs.max, clr, `penetration:${obs.id}`));
    }
  }
  for (const subj of constraints.subjects ?? []) {
    if (!subjectActiveAt(subj, frame)) continue;
    const center = subjectCenterAt(subj, frame);
    for (const obs of constraints.obstacles ?? []) {
      const clr = obs.clearance ?? 0.2;
      if (!pointInsideAabb(pos, obs.min, obs.max, clr) && segmentIntersectsAabb(pos, center, obs.min, obs.max)) {
        planes.push(buildOcclusionHalfSpace(pos, center, obs));
      }
    }
    const proj = projectSubjectInCamera(pos, target, fovDeg, aspect, center, subj.radius ?? 0, subj.marginNdc ?? 0.08);
    if (proj.offscreen && proj.requiredPullback > 0) {
      const back = norm3(sub3(pos, center));
      planes.push({ normal: back, offset: dot3(back, pos) + proj.requiredPullback, source: `offscreen:${subj.id}` });
    }
  }
  return planes;
}

function clampDirectionStep(prevDir: Vec3, currDir: Vec3, maxAngleDeg: number): MutableVec3 {
  const ang = angleDeg3(prevDir, currDir);
  if (ang <= maxAngleDeg || ang <= EPS) return norm3(currDir);
  const t = maxAngleDeg / ang;
  const p = norm3(prevDir);
  const blended = add3(scale3(p, 1 - t), scale3(norm3(currDir), t));
  return len3(blended) > EPS ? norm3(blended) : norm3(cross3(p, Math.abs(p[1]) < 0.9 ? WORLD_UP : FALLBACK_UP));
}

function seedStaticStalls(
  pos: MutableVec3[],
  tgt: MutableVec3[],
  times: readonly number[],
  pinned: ReadonlySet<number>,
  ranges: ReadonlyArray<readonly [number, number]>,
  maxAccel: number,
): void {
  for (const [sIdx, eIdx] of ranges) {
    const span = Math.max(1, eIdx - sIdx);
    const chord = dist3(pos[sIdx]!, pos[eIdx]!);
    const look = norm3(sub3(tgt[sIdx]!, pos[sIdx]!));
    const side = norm3(cross3(look, Math.abs(look[1]) < 0.9 ? WORLD_UP : FALLBACK_UP), [1, 0, 0]);
    const dur = Math.max(1e-3, times[eIdx]! - times[sIdx]!);
    const amp = Math.min(0.08, Math.max(0.015, maxAccel * dur * dur * 0.08));
    for (let i = sIdx + 1; i < eIdx; i++) {
      if (pinned.has(i)) continue;
      const u = (i - sIdx) / span;
      pos[i] =
        chord > 1e-4
          ? add3(scale3(pos[sIdx]!, 1 - u), scale3(pos[eIdx]!, u))
          : add3(pos[sIdx]!, scale3(side, Math.sin(Math.PI * u) * amp));
    }
  }
}

/** Alternating Dykstra projection, C1 velocity + curvature smoothing, and kinematic clamping. */
export function solveSegmentTrajectory(
  samples: readonly CameraMathSample[],
  pinnedIndices: ReadonlySet<number>,
  constraints: CameraRepairConstraints,
  opts: SolveSegmentOptions,
): { samples: CameraMathSample[]; iterations: number; converged: boolean } {
  const n = samples.length;
  const pos = samples.map((s) => clone3(s.position));
  const tgt = samples.map((s) => clone3(s.target));
  const origPos = pos.map(clone3);
  const origTgt = tgt.map(clone3);
  if (n <= 1) {
    return {
      samples: samples.map((s, i) => ({ ...s, position: origPos[i]!, target: origTgt[i]! })),
      iterations: 0,
      converged: true,
    };
  }
  const fovs = samples.map((s) => s.fov ?? opts.defaultFovDeg);
  const times = samples.map((s) => s.timeSec);
  const frames = samples.map((s) => s.frame);
  const projectAt = (i: number, p: MutableVec3, t: Vec3) =>
    projectDykstraHalfSpaces(
      p,
      buildFrameHalfSpaces(p, t, fovs[i]!, frames[i]!, constraints, opts.aspect),
      opts.dykstraIterations,
    );

  seedStaticStalls(pos, tgt, times, pinnedIndices, opts.staticStallRanges, opts.maxAccel);

  let iterations = 0;
  let converged = false;
  for (let iter = 1; iter <= opts.maxIterations; iter++) {
    iterations = iter;
    let maxMove = 0;
    let allOk = true;
    for (let i = 0; i < n; i++) {
      if (pinnedIndices.has(i)) continue;
      const prevT = clone3(tgt[i]!);
      const off = (constraints.subjects ?? [])
        .filter((s) => subjectActiveAt(s, frames[i]!))
        .map((s) => subjectCenterAt(s, frames[i]!))
        .filter((c) => projectSubjectInCamera(pos[i]!, tgt[i]!, fovs[i]!, opts.aspect, c, 0, 0.08).offscreen);
      if (off.length > 0) {
        const avg: MutableVec3 = [0, 0, 0];
        for (const c of off) {
          avg[0] += c[0] / off.length;
          avg[1] += c[1] / off.length;
          avg[2] += c[2] / off.length;
        }
        tgt[i] = add3(scale3(tgt[i]!, 0.65), scale3(avg, 0.35));
      }
      const proj = projectAt(i, pos[i]!, tgt[i]!);
      if (!proj.converged) allOk = false;
      maxMove = Math.max(maxMove, dist3(pos[i]!, proj.point), dist3(prevT, tgt[i]!));
      pos[i] = proj.point;
    }
    const nextPos = pos.map(clone3);
    const nextTgt = tgt.map(clone3);
    for (let i = 1; i < n - 1; i++) {
      if (pinnedIndices.has(i)) continue;
      const dtP = Math.max(1e-6, times[i]! - times[i - 1]!);
      const dtN = Math.max(1e-6, times[i + 1]! - times[i]!);
      const w = dtP / (dtP + dtN);
      let sPos = add3(scale3(pos[i - 1]!, 1 - w), scale3(pos[i + 1]!, w));
      let sTgt = add3(scale3(tgt[i - 1]!, 1 - w), scale3(tgt[i + 1]!, w));
      if (i >= 2 && i <= n - 3) {
        const bPos = scale3(sub3(scale3(add3(pos[i - 1]!, pos[i + 1]!), 4), add3(pos[i - 2]!, pos[i + 2]!)), 1 / 6);
        const bTgt = scale3(sub3(scale3(add3(tgt[i - 1]!, tgt[i + 1]!), 4), add3(tgt[i - 2]!, tgt[i + 2]!)), 1 / 6);
        sPos = add3(scale3(sPos, 0.72), scale3(bPos, 0.28));
        sTgt = add3(scale3(sTgt, 0.72), scale3(bTgt, 0.28));
      }
      const alpha = opts.violatingIndices.has(i) ? 0.85 : 0.55;
      nextPos[i] = projectAt(i, add3(scale3(pos[i]!, 1 - alpha), scale3(sPos, alpha)), nextTgt[i]!).point;
      nextTgt[i] = add3(scale3(tgt[i]!, 1 - alpha), scale3(sTgt, alpha));
      maxMove = Math.max(maxMove, dist3(pos[i]!, nextPos[i]!), dist3(tgt[i]!, nextTgt[i]!));
    }
    for (let i = 0; i < n; i++) {
      if (!pinnedIndices.has(i)) {
        pos[i] = nextPos[i]!;
        tgt[i] = nextTgt[i]!;
      }
    }
    for (let i = 1; i < n; i++) {
      if (pinnedIndices.has(i)) continue;
      const dt = Math.max(1e-6, times[i]! - times[i - 1]!);
      if (opts.maxSpeed && opts.maxSpeed > 0 && dist3(pos[i]!, pos[i - 1]!) > opts.maxSpeed * dt) {
        pos[i] = add3(pos[i - 1]!, scale3(norm3(sub3(pos[i]!, pos[i - 1]!)), opts.maxSpeed * dt));
      }
      if (i < n - 1 && opts.maxAccel > 0) {
        const dtN = Math.max(1e-6, times[i + 1]! - times[i]!);
        const dv = sub3(scale3(sub3(pos[i + 1]!, pos[i]!), 1 / dtN), scale3(sub3(pos[i]!, pos[i - 1]!), 1 / dt));
        const accel = len3(dv) / (0.5 * (dt + dtN));
        if (accel > opts.maxAccel) {
          const w = dt / (dt + dtN);
          const ratio = Math.min(0.95, 1 - opts.maxAccel / accel);
          const mid = add3(scale3(pos[i - 1]!, 1 - w), scale3(pos[i + 1]!, w));
          pos[i] = add3(scale3(pos[i]!, 1 - ratio), scale3(mid, ratio));
        }
      }
      const currLook = sub3(tgt[i]!, pos[i]!);
      const dir = clampDirectionStep(sub3(tgt[i - 1]!, pos[i - 1]!), currLook, opts.maxDegPerSec * dt);
      tgt[i] = add3(pos[i]!, scale3(dir, Math.max(0.1, len3(currLook))));
      pos[i] = projectAt(i, pos[i]!, tgt[i]!).point;
    }
    if (maxMove <= 1e-4 && allOk) {
      converged = true;
      break;
    }
  }
  return {
    samples: samples.map((s, i) => ({
      ...s,
      position: pinnedIndices.has(i) ? origPos[i]! : pos[i]!,
      target: pinnedIndices.has(i) ? origTgt[i]! : tgt[i]!,
    })),
    iterations,
    converged,
  };
}
