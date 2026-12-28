/**
 * Pure 3D vector, AABB, occlusion plane, and camera frustum projection helpers
 * shared by camera-repair-solver.ts and camera-repair-metrics.ts.
 * Clean-room MIT inspiration: nurikw3/kinoform — no upstream source copied.
 */
import type { CameraVec3 } from './camera-math-probe';

export type Vec3 = CameraVec3;
export type MutableVec3 = [number, number, number];

/** Linear half-space constraint: feasible iff dot(normal, x) >= offset. */
export interface HalfSpace3D {
  normal: Vec3;
  offset: number;
  source: string;
}

export interface CameraSubjectConstraint {
  id: string;
  center: Vec3;
  centers?: Readonly<Record<number, Vec3>>;
  radius?: number;
  startFrame?: number;
  endFrame?: number;
  marginNdc?: number;
}

export interface CameraObstacleConstraint {
  id: string;
  min: Vec3;
  max: Vec3;
  clearance?: number;
}

export interface CameraRepairConstraints {
  subjects?: readonly CameraSubjectConstraint[];
  obstacles?: readonly CameraObstacleConstraint[];
  bounds?: { min: Vec3; max: Vec3 };
  floorY?: number;
  floorClearance?: number;
  aspect?: number;
  defaultFovDeg?: number;
  pinnedFrames?: readonly number[];
  pinEndpoints?: boolean;
  declaredCuts?: readonly number[];
}

export interface SubjectProjection {
  forward: number;
  ndcX: number;
  ndcY: number;
  angularPadX: number;
  angularPadY: number;
  offscreen: boolean;
  requiredPullback: number;
}

export const EPS = 1e-8;
export const WORLD_UP: Vec3 = [0, 1, 0];
export const FALLBACK_UP: Vec3 = [0, 0, 1];

export const add3 = (a: Vec3, b: Vec3): MutableVec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub3 = (a: Vec3, b: Vec3): MutableVec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale3 = (a: Vec3, s: number): MutableVec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot3 = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross3 = (a: Vec3, b: Vec3): MutableVec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const len3 = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const dist3 = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const clone3 = (a: Vec3): MutableVec3 => [a[0], a[1], a[2]];

export function norm3(a: Vec3, fallback: Vec3 = [0, 0, -1]): MutableVec3 {
  const l = len3(a);
  return l <= EPS ? clone3(fallback) : [a[0] / l, a[1] / l, a[2] / l];
}

export function angleDeg3(a: Vec3, b: Vec3): number {
  const denom = len3(a) * len3(b);
  if (denom <= EPS) return 0;
  return (Math.acos(Math.max(-1, Math.min(1, dot3(a, b) / denom))) * 180) / Math.PI;
}

export const subjectCenterAt = (subject: CameraSubjectConstraint, frame: number): Vec3 =>
  subject.centers && Object.hasOwn(subject.centers, frame) ? subject.centers[frame]! : subject.center;

export const subjectActiveAt = (subject: CameraSubjectConstraint, frame: number): boolean =>
  (subject.startFrame === undefined || frame >= subject.startFrame) &&
  (subject.endFrame === undefined || frame <= subject.endFrame);

export const pointInsideAabb = (p: Vec3, min: Vec3, max: Vec3, clearance = 0): boolean =>
  p[0] > min[0] - clearance &&
  p[0] < max[0] + clearance &&
  p[1] > min[1] - clearance &&
  p[1] < max[1] + clearance &&
  p[2] > min[2] - clearance &&
  p[2] < max[2] + clearance;

/** Slab test for segment [a, b] intersecting AABB [min, max]. */
export function segmentIntersectsAabb(a: Vec3, b: Vec3, min: Vec3, max: Vec3): boolean {
  let tMin = 0;
  let tMax = 1;
  for (let axis = 0; axis < 3; axis++) {
    const dir = b[axis]! - a[axis]!;
    if (Math.abs(dir) <= EPS) {
      if (a[axis]! < min[axis]! || a[axis]! > max[axis]!) return false;
      continue;
    }
    let t1 = (min[axis]! - a[axis]!) / dir;
    let t2 = (max[axis]! - a[axis]!) / dir;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return false;
  }
  return tMax >= 0 && tMin <= 1;
}

/** Minimum-displacement exit half-space pushing point p out of an AABB with clearance. */
export function closestExitHalfSpaceFromAabb(p: Vec3, min: Vec3, max: Vec3, clr: number, source: string): HalfSpace3D {
  const faces: Array<{ dist: number; normal: Vec3; offset: number }> = [
    { dist: Math.abs(p[0] - (min[0] - clr)), normal: [-1, 0, 0], offset: -(min[0] - clr) },
    { dist: Math.abs(max[0] + clr - p[0]), normal: [1, 0, 0], offset: max[0] + clr },
    { dist: Math.abs(p[1] - (min[1] - clr)), normal: [0, -1, 0], offset: -(min[1] - clr) },
    { dist: Math.abs(max[1] + clr - p[1]), normal: [0, 1, 0], offset: max[1] + clr },
    { dist: Math.abs(p[2] - (min[2] - clr)), normal: [0, 0, -1], offset: -(min[2] - clr) },
    { dist: Math.abs(max[2] + clr - p[2]), normal: [0, 0, 1], offset: max[2] + clr },
  ];
  faces.sort((a, b) => a.dist - b.dist);
  return { normal: faces[0]!.normal, offset: faces[0]!.offset, source };
}

/** Builds a lateral/upward clearance half-space clearing the line-of-sight past an occluder box. */
export function buildOcclusionHalfSpace(pos: Vec3, target: Vec3, obs: CameraObstacleConstraint): HalfSpace3D {
  const clr = obs.clearance ?? 0.2;
  const center: Vec3 = [(obs.min[0] + obs.max[0]) / 2, (obs.min[1] + obs.max[1]) / 2, (obs.min[2] + obs.max[2]) / 2];
  const half: Vec3 = [
    (obs.max[0] - obs.min[0]) / 2 + clr,
    (obs.max[1] - obs.min[1]) / 2 + clr,
    (obs.max[2] - obs.min[2]) / 2 + clr,
  ];
  const view = norm3(sub3(target, pos));
  const right = norm3(cross3(view, Math.abs(dot3(view, WORLD_UP)) > 0.95 ? FALLBACK_UP : WORLD_UP), [1, 0, 0]);
  const up = norm3(cross3(right, view), WORLD_UP);
  let best: HalfSpace3D | null = null;
  let bestShift = Infinity;
  for (const n of [up, right, scale3(right, -1)] as Vec3[]) {
    const ext = Math.abs(n[0]) * half[0] + Math.abs(n[1]) * half[1] + Math.abs(n[2]) * half[2];
    const offset = dot3(n, center) + ext;
    const shift = offset - dot3(n, pos);
    if (shift < bestShift) {
      bestShift = shift;
      best = { normal: n, offset, source: `occluded:${obs.id}` };
    }
  }
  return best!;
}

/** Projects a bounding sphere into normalized device coordinates relative to camera pose. */
export function projectSubjectInCamera(
  pos: Vec3,
  target: Vec3,
  fovDeg: number,
  aspect: number,
  subjectCenter: Vec3,
  radius = 0,
  marginNdc = 0.08,
): SubjectProjection {
  const fwd = norm3(sub3(target, pos));
  const right = norm3(cross3(fwd, Math.abs(dot3(fwd, WORLD_UP)) > 0.95 ? FALLBACK_UP : WORLD_UP), [1, 0, 0]);
  const up = norm3(cross3(right, fwd), WORLD_UP);
  const rel = sub3(subjectCenter, pos);
  const forward = dot3(rel, fwd);
  const tanY = Math.tan(((Math.max(1, Math.min(179, fovDeg)) * Math.PI) / 180) * 0.5);
  const tanX = tanY * Math.max(0.1, aspect);
  if (forward <= EPS) {
    return {
      forward,
      ndcX: 0,
      ndcY: 0,
      angularPadX: 1,
      angularPadY: 1,
      offscreen: true,
      requiredPullback: Math.max(1, -forward + radius / Math.max(0.1, tanY) + 1),
    };
  }
  const rx = dot3(rel, right);
  const ry = dot3(rel, up);
  const ndcX = rx / (forward * tanX);
  const ndcY = ry / (forward * tanY);
  const angularPadX = radius / (forward * tanX);
  const angularPadY = radius / (forward * tanY);
  const lim = Math.max(0.1, 1 - marginNdc);
  const offscreen = Math.abs(ndcX) + angularPadX > lim || Math.abs(ndcY) + angularPadY > lim;
  const reqX = (Math.abs(rx) + radius) / (lim * tanX);
  const reqY = (Math.abs(ry) + radius) / (lim * tanY);
  return {
    forward,
    ndcX,
    ndcY,
    angularPadX,
    angularPadY,
    offscreen,
    requiredPullback: offscreen ? Math.max(0, Math.max(reqX, reqY) - forward) : 0,
  };
}
