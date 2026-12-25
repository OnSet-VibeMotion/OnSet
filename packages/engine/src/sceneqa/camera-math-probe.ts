/**
 * Clean-room zero-render camera math probe inspired by nocodehack/film-director (Apache-2.0).
 * https://github.com/nocodehack/film-director — no upstream source code copied.
 */

export type CameraVec3 = readonly [number, number, number];
export type CameraProbeMode = 'pan' | 'orbit' | 'dolly' | 'auto';

export interface CameraMathSample {
  frame: number;
  timeSec: number;
  position: CameraVec3;
  target: CameraVec3;
  fov?: number;
}

export interface CameraTrajectory {
  samples: readonly CameraMathSample[];
  declaredCuts?: readonly number[];
  mode?: CameraProbeMode;
}

export interface CameraMathOptions {
  declaredCuts?: readonly number[];
  mode?: CameraProbeMode;
  maxPanDegPerSec?: number;
  maxOrbitDegPerSec?: number;
  maxAngularJerkDegPerSec?: number;
  maxDollyVelocityJump?: number;
}

export interface CameraMathViolation {
  code: string;
  frame: number;
  timeSec?: number;
  message: string;
  measured?: number;
  limit?: number;
}

export interface CameraMathReport {
  pass: boolean;
  summary: {
    sampleCount: number;
    transitionCount: number;
    mode: CameraProbeMode;
    maxPanDegPerSec: number;
    maxOrbitDegPerSec: number;
    maxAngularJerkDegPerSec: number;
    maxDollyVelocityJump: number;
    declaredCuts: number[];
  };
  violations: CameraMathViolation[];
}

interface Transition {
  from: CameraMathSample;
  to: CameraMathSample;
  angleDegPerSec: number;
  speed: number;
  cut: boolean;
  mode: CameraProbeMode;
}

function finiteVector(value: CameraVec3): boolean {
  return Array.isArray(value) && value.length === 3 && value.every((n) => Number.isFinite(n));
}

function distance(a: CameraVec3, b: CameraVec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function lookAngleDeg(a: CameraMathSample, b: CameraMathSample): number {
  const av = [a.target[0] - a.position[0], a.target[1] - a.position[1], a.target[2] - a.position[2]];
  const bv = [b.target[0] - b.position[0], b.target[1] - b.position[1], b.target[2] - b.position[2]];
  const al = Math.hypot(...av);
  const bl = Math.hypot(...bv);
  if (al <= 1e-12 || bl <= 1e-12) return 0;
  const dot = av[0]! * bv[0]! + av[1]! * bv[1]! + av[2]! * bv[2]!;
  return (Math.acos(Math.max(-1, Math.min(1, dot / (al * bl)))) * 180) / Math.PI;
}

function validSample(sample: CameraMathSample, index: number, violations: CameraMathViolation[]): boolean {
  const frame = Number.isFinite(sample?.frame) ? sample.frame : index;
  if (
    !Number.isSafeInteger(frame) ||
    frame < 0 ||
    !Number.isFinite(sample?.timeSec) ||
    !finiteVector(sample?.position) ||
    !finiteVector(sample?.target)
  ) {
    violations.push({
      code: 'nan_transform',
      frame,
      message: 'Camera frame, time, position, and target must be finite',
    });
    return false;
  }
  if (sample.fov !== undefined && (!Number.isFinite(sample.fov) || sample.fov <= 0 || sample.fov >= 180)) {
    violations.push({
      code: 'invalid_fov',
      frame,
      timeSec: sample.timeSec,
      message: 'Camera fov must be finite and in (0, 180)',
    });
    return false;
  }
  if (distance(sample.position, sample.target) <= 1e-12) {
    violations.push({
      code: 'zero_look_vector',
      frame,
      timeSec: sample.timeSec,
      message: 'Camera position and target must differ',
    });
    return false;
  }
  return true;
}

function threshold(value: number | undefined, fallback: number, label: string): number {
  const result = value ?? fallback;
  if (!Number.isFinite(result) || result < 0) throw new Error(`${label} must be finite and non-negative`);
  return result;
}

/** Analyze per-frame transforms using only trajectory math; no browser or renderer is required. */
export function analyzeCameraMath(
  input: readonly CameraMathSample[] | CameraTrajectory,
  options: CameraMathOptions = {},
): CameraMathReport {
  const trajectory = Array.isArray(input) ? undefined : (input as CameraTrajectory);
  const samples = Array.isArray(input) ? input : trajectory!.samples;
  const mode = options.mode ?? trajectory?.mode ?? 'auto';
  if (!['pan', 'orbit', 'dolly', 'auto'].includes(mode)) throw new Error(`Unknown camera probe mode ${mode}`);
  if (!Array.isArray(samples)) throw new Error('Camera trajectory samples must be an array');
  const declaredCuts = [...(options.declaredCuts ?? trajectory?.declaredCuts ?? [])];
  if (declaredCuts.some((frame) => !Number.isSafeInteger(frame) || frame < 0))
    throw new Error('declaredCuts must contain non-negative integers');
  const cuts = new Set(declaredCuts);
  const maxPan = threshold(options.maxPanDegPerSec, 10, 'maxPanDegPerSec');
  const maxOrbit = threshold(options.maxOrbitDegPerSec, 30, 'maxOrbitDegPerSec');
  const maxJerk = threshold(options.maxAngularJerkDegPerSec, 2, 'maxAngularJerkDegPerSec');
  const maxDollyJump = threshold(options.maxDollyVelocityJump, 0.05, 'maxDollyVelocityJump');
  const violations: CameraMathViolation[] = [];
  const valid = samples.map((sample, index) => validSample(sample, index, violations));
  const transitions: Array<Transition | null> = [];
  for (let i = 1; i < samples.length; i++) {
    const from = samples[i - 1]!;
    const to = samples[i]!;
    if (!valid[i - 1] || !valid[i]) {
      transitions.push(null);
      continue;
    }
    const dt = to.timeSec - from.timeSec;
    const cut = cuts.has(to.frame);
    if (dt <= 0) {
      violations.push({
        code: 'non_monotonic_time',
        frame: to.frame,
        timeSec: to.timeSec,
        message: 'Camera timeSec must strictly increase',
      });
      transitions.push(null);
      continue;
    }
    const moved = distance(from.position, to.position) > 1e-12;
    const effectiveMode = mode === 'auto' ? (moved ? 'orbit' : 'pan') : mode;
    const angleDegPerSec = lookAngleDeg(from, to) / dt;
    const speed = distance(from.position, to.position) / dt;
    transitions.push({ from, to, angleDegPerSec, speed, cut, mode: effectiveMode });
    if (cut) continue;
    const limit = effectiveMode === 'pan' ? maxPan : maxOrbit;
    if (effectiveMode !== 'dolly' && angleDegPerSec > limit) {
      violations.push({
        code: effectiveMode === 'pan' ? 'pan_angular_velocity' : 'orbit_angular_velocity',
        frame: to.frame,
        timeSec: to.timeSec,
        measured: angleDegPerSec,
        limit,
        message: `${effectiveMode} angular velocity ${angleDegPerSec.toFixed(6)} exceeds ${limit} deg/s`,
      });
    }
  }
  let previous: Transition | null = null;
  const angularJerks: number[] = [];
  const dollyVelocityJumps: number[] = [];
  for (const current of transitions) {
    if (!current || current.cut || previous?.cut) {
      previous = current;
      continue;
    }
    if (previous && previous.to.frame === current.from.frame) {
      const jerk = Math.abs(current.angleDegPerSec - previous.angleDegPerSec);
      angularJerks.push(jerk);
      if (jerk > 0 && jerk >= maxJerk)
        violations.push({
          code: 'angular_jerk',
          frame: current.to.frame,
          timeSec: current.to.timeSec,
          measured: jerk,
          limit: maxJerk,
          message: `Single-frame angular jerk ${jerk.toFixed(6)} must be below ${maxJerk} deg/s`,
        });
      if (mode === 'dolly' || mode === 'auto') {
        const jump = Math.abs(current.speed - previous.speed);
        dollyVelocityJumps.push(jump);
        if (jump > 0 && jump >= maxDollyJump)
          violations.push({
            code: 'dolly_velocity_jump',
            frame: current.to.frame,
            timeSec: current.to.timeSec,
            measured: jump,
            limit: maxDollyJump,
            message: `Dolly velocity jump ${jump.toFixed(6)} must be below ${maxDollyJump} dist/s`,
          });
      }
    }
    previous = current;
  }
  const complete = transitions.filter((item): item is Transition => item !== null && !item.cut);
  const panSpeeds = complete.filter((t) => t.mode === 'pan').map((t) => t.angleDegPerSec);
  const orbitSpeeds = complete.filter((t) => t.mode === 'orbit').map((t) => t.angleDegPerSec);

  return {
    pass: violations.length === 0,
    summary: {
      sampleCount: samples.length,
      transitionCount: complete.length,
      mode,
      maxPanDegPerSec: Math.max(0, ...panSpeeds),
      maxOrbitDegPerSec: Math.max(0, ...orbitSpeeds),
      maxAngularJerkDegPerSec: Math.max(0, ...angularJerks),
      maxDollyVelocityJump: Math.max(0, ...dollyVelocityJumps),
      declaredCuts,
    },
    violations,
  };
}

export const cameraMathProbe = analyzeCameraMath;
export const analyzeCameraTrajectory = analyzeCameraMath;
