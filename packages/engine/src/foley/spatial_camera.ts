/**
 * Camera trajectory parsing, orthonormal listener-space math, pose interpolation,
 * and automatic hard-cut detection for 3D spatial audio.
 * Inspired by MIT sfxwright v0.36.1; no upstream code or assets are copied.
 */
import { formatFixed } from '../gofmt';

export const DefaultCutThresholdDeg = 35;
export const DefaultCutPositionThresholdM = 2.5;
export const DefaultCutCrossfadeMs = 12;

export type Vec3 = [number, number, number];

export interface CameraPoseInput {
  time_sec?: number;
  timeSec?: number;
  frame?: number;
  position?: Vec3;
  pos?: Vec3;
  forward?: Vec3;
  up?: Vec3;
  yaw_deg?: number;
  yawDeg?: number;
  pitch_deg?: number;
  pitchDeg?: number;
  roll_deg?: number;
  rollDeg?: number;
  cut?: boolean;
}

export interface NormalizedCameraPose {
  time_sec: number;
  position: Vec3;
  forward: Vec3;
  up: Vec3;
  right: Vec3;
  explicit_cut: boolean;
}

export type CameraTrajectoryInput =
  { fps?: number; frames?: CameraPoseInput[]; keyframes?: CameraPoseInput[] } | CameraPoseInput[];

export interface ListenerRelativeAngles {
  azimuth_rad: number;
  azimuth_deg: number;
  elevation_rad: number;
  elevation_deg: number;
  distance_m: number;
  local_right: number;
  local_up: number;
  local_forward: number;
}

export interface DetectedCameraCut {
  index: number;
  time_sec: number;
  angle_deg: number;
  position_delta_m: number;
  crossfade_ms: number;
}

export const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

function normalizeVec(v: Vec3, fallback: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!Number.isFinite(len) || len < 1e-12) return [...fallback];
  return [v[0] / len, v[1] / len, v[2] / len];
}

function assertVec3(v: unknown, label: string): Vec3 {
  if (!Array.isArray(v) || v.length !== 3 || v.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
    throw new Error(`${label} must be a 3-element finite number array`);
  }
  return [v[0]!, v[1]!, v[2]!];
}

function vectorAngleDeg(a: Vec3, b: Vec3): number {
  return (Math.acos(clamp(dot(a, b), -1, 1)) * 180) / Math.PI;
}

function orthonormalize(forwardRaw: Vec3, upRaw: Vec3): { forward: Vec3; up: Vec3; right: Vec3 } {
  const forward = normalizeVec(forwardRaw, [0, 0, -1]);
  let upHint = normalizeVec(upRaw, [0, 1, 0]);
  if (Math.abs(dot(forward, upHint)) > 0.999) upHint = Math.abs(forward[1]) < 0.9 ? [0, 1, 0] : [0, 0, 1];
  const right = normalizeVec(cross(forward, upHint), [1, 0, 0]);
  const up = normalizeVec(cross(right, forward), [0, 1, 0]);
  return { forward, up, right };
}

/** Parse a 3D emitter position from "x,y,z" or a 3-number tuple. */
export function parseSourcePosition(spec: string | Vec3): Vec3 {
  if (Array.isArray(spec)) return assertVec3(spec, 'source');
  const parts = spec.split(',').map((s) => s.trim());
  if (parts.length !== 3) throw new Error(`source must be "x,y,z", got "${spec}"`);
  const nums = parts.map((p) => Number(p));
  if (nums.some((n, i) => parts[i] === '' || !Number.isFinite(n))) {
    throw new Error(`source contains invalid number: "${spec}"`);
  }
  return [nums[0]!, nums[1]!, nums[2]!];
}

/** Construct an orthonormal right-handed Y-up listener pose (yaw 0 faces -Z, +90 faces +X). */
export function poseFromYawPitchRoll(
  position: Vec3,
  yawDeg: number,
  pitchDeg = 0,
  rollDeg = 0,
): Omit<NormalizedCameraPose, 'time_sec' | 'explicit_cut'> {
  const yaw = (yawDeg * Math.PI) / 180;
  const pitch = (pitchDeg * Math.PI) / 180;
  const roll = (rollDeg * Math.PI) / 180;
  const forward = normalizeVec(
    [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)],
    [0, 0, -1],
  );
  const worldUp: Vec3 = Math.abs(forward[1]) > 0.999 ? [0, 0, 1] : [0, 1, 0];
  const right0 = normalizeVec(cross(forward, worldUp), [1, 0, 0]);
  const up0 = normalizeVec(cross(right0, forward), [0, 1, 0]);
  const cosR = Math.cos(roll);
  const sinR = Math.sin(roll);
  const right = normalizeVec(
    [right0[0] * cosR + up0[0] * sinR, right0[1] * cosR + up0[1] * sinR, right0[2] * cosR + up0[2] * sinR],
    right0,
  );
  return { position: [...position], forward, up: normalizeVec(cross(right, forward), up0), right };
}

/** Normalize a camera trajectory JSON payload (array or { fps, frames | keyframes }). */
export function parseCameraTrajectory(raw: unknown, defaultFps = 30): { fps: number; poses: NormalizedCameraPose[] } {
  let fps = defaultFps;
  let items: unknown[];
  if (Array.isArray(raw)) {
    items = raw;
  } else if (raw && typeof raw === 'object') {
    const obj = raw as { fps?: unknown; frames?: unknown; keyframes?: unknown };
    if (obj.fps !== undefined) {
      if (typeof obj.fps !== 'number' || !Number.isFinite(obj.fps) || obj.fps <= 0) {
        throw new Error(`camera fps must be positive finite number, got ${String(obj.fps)}`);
      }
      fps = obj.fps;
    }
    const seq = Array.isArray(obj.frames) ? obj.frames : Array.isArray(obj.keyframes) ? obj.keyframes : null;
    if (!seq) throw new Error('camera trajectory object must contain a "frames" or "keyframes" array');
    items = seq;
  } else {
    throw new Error('camera trajectory must be an array or { fps, frames } object');
  }
  if (items.length === 0) throw new Error('camera trajectory must contain at least one pose');

  const indexed = items.map((entry, idx) => {
    if (!entry || typeof entry !== 'object') throw new Error(`camera pose #${idx} must be an object`);
    const p = entry as CameraPoseInput;
    const position = assertVec3(p.position ?? p.pos ?? [0, 0, 0], `camera[${idx}].position`);
    const timeSec =
      p.time_sec !== undefined
        ? p.time_sec
        : p.timeSec !== undefined
          ? p.timeSec
          : p.frame !== undefined
            ? p.frame / fps
            : idx / fps;
    if (typeof timeSec !== 'number' || !Number.isFinite(timeSec) || timeSec < 0) {
      throw new Error(`camera[${idx}].time_sec must be non-negative finite number, got ${String(timeSec)}`);
    }
    const basis = p.forward
      ? orthonormalize(
          assertVec3(p.forward, `camera[${idx}].forward`),
          p.up ? assertVec3(p.up, `camera[${idx}].up`) : [0, 1, 0],
        )
      : poseFromYawPitchRoll(
          position,
          p.yaw_deg ?? p.yawDeg ?? 0,
          p.pitch_deg ?? p.pitchDeg ?? 0,
          p.roll_deg ?? p.rollDeg ?? 0,
        );
    return { order: idx, pose: { time_sec: timeSec, position, ...basis, explicit_cut: Boolean(p.cut) } };
  });
  indexed.sort((a, b) => (a.pose.time_sec !== b.pose.time_sec ? a.pose.time_sec - b.pose.time_sec : a.order - b.order));
  return { fps, poses: indexed.map((i) => i.pose) };
}

/** Compute exact listener-space azimuth, elevation, and distance to a 3D emitter. */
export function computeListenerRelative(
  pose: Pick<NormalizedCameraPose, 'position' | 'forward' | 'up' | 'right'>,
  source: Vec3,
): ListenerRelativeAngles {
  const rel: Vec3 = [source[0] - pose.position[0], source[1] - pose.position[1], source[2] - pose.position[2]];
  const distance_m = Math.hypot(rel[0], rel[1], rel[2]);
  const local_right = dot(rel, pose.right);
  const local_up = dot(rel, pose.up);
  const local_forward = dot(rel, pose.forward);
  const azimuth_rad = distance_m < 1e-12 ? 0 : Math.atan2(local_right, local_forward);
  const elevation_rad = distance_m < 1e-12 ? 0 : Math.atan2(local_up, Math.hypot(local_right, local_forward));
  return {
    azimuth_rad,
    azimuth_deg: (azimuth_rad * 180) / Math.PI,
    elevation_rad,
    elevation_deg: (elevation_rad * 180) / Math.PI,
    distance_m,
    local_right,
    local_up,
    local_forward,
  };
}

/** Detect abrupt camera cuts exceeding angular or positional thresholds within adjacent frames. */
export function detectCameraCuts(
  poses: readonly NormalizedCameraPose[],
  opts: { fps?: number; cutThresholdDeg?: number; cutPositionThresholdM?: number; crossfadeMs?: number } = {},
): DetectedCameraCut[] {
  const fps = opts.fps ?? 30;
  const angleThresh = opts.cutThresholdDeg ?? DefaultCutThresholdDeg;
  const posThresh = opts.cutPositionThresholdM ?? DefaultCutPositionThresholdM;
  const crossfadeMs = opts.crossfadeMs ?? DefaultCutCrossfadeMs;
  const maxDt = Math.max(0.12, 2.0 / fps);
  const cuts: DetectedCameraCut[] = [];
  for (let i = 1; i < poses.length; i++) {
    const prev = poses[i - 1]!;
    const curr = poses[i]!;
    const dt = curr.time_sec - prev.time_sec;
    const angleDeg = Math.max(vectorAngleDeg(prev.forward, curr.forward), vectorAngleDeg(prev.up, curr.up));
    const posDelta = Math.hypot(
      curr.position[0] - prev.position[0],
      curr.position[1] - prev.position[1],
      curr.position[2] - prev.position[2],
    );
    if (curr.explicit_cut || (dt <= maxDt && (angleDeg >= angleThresh || posDelta >= posThresh))) {
      cuts.push({
        index: i,
        time_sec: curr.time_sec,
        angle_deg: Number(formatFixed(angleDeg, 3)),
        position_delta_m: Number(formatFixed(posDelta, 4)),
        crossfade_ms: crossfadeMs,
      });
    }
  }
  return cuts;
}

function slerpUnit(a: Vec3, b: Vec3, t: number): Vec3 {
  const d = clamp(dot(a, b), -1, 1);
  const lerp = (): Vec3 =>
    normalizeVec([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t], a);
  if (d > 0.9999) return lerp();
  const theta = Math.acos(d);
  const sinT = Math.sin(theta);
  if (Math.abs(sinT) < 1e-8) return lerp();
  const wa = Math.sin((1 - t) * theta) / sinT;
  const wb = Math.sin(t * theta) / sinT;
  return normalizeVec([a[0] * wa + b[0] * wb, a[1] * wa + b[1] * wb, a[2] * wa + b[2] * wb], a);
}

export function interpolatePose(a: NormalizedCameraPose, b: NormalizedCameraPose, t: number): NormalizedCameraPose {
  const mix = (x: number, y: number) => x + (y - x) * t;
  const position: Vec3 = [
    mix(a.position[0], b.position[0]),
    mix(a.position[1], b.position[1]),
    mix(a.position[2], b.position[2]),
  ];
  return {
    time_sec: mix(a.time_sec, b.time_sec),
    position,
    ...orthonormalize(slerpUnit(a.forward, b.forward, t), slerpUnit(a.up, b.up, t)),
    explicit_cut: false,
  };
}

export function sampleSegmentPose(seg: readonly NormalizedCameraPose[], timeSec: number): NormalizedCameraPose {
  if (seg.length === 1 || timeSec <= seg[0]!.time_sec) return seg[0]!;
  if (timeSec >= seg[seg.length - 1]!.time_sec) return seg[seg.length - 1]!;
  let [lo, hi] = [0, seg.length - 1];
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (seg[mid]!.time_sec <= timeSec) lo = mid;
    else hi = mid;
  }
  const span = seg[hi]!.time_sec - seg[lo]!.time_sec;
  return span <= 1e-9 ? seg[hi]! : interpolatePose(seg[lo]!, seg[hi]!, (timeSec - seg[lo]!.time_sec) / span);
}
