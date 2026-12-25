/**
 * Clean-room zero-render support-foot slip probe inspired by nocodehack/film-director (Apache-2.0).
 * https://github.com/nocodehack/film-director — no upstream source code copied.
 */

export type FootVec3 = readonly [number, number, number];
export type FootSide = 'left' | 'right';

export interface FootSkateFrame {
  frame: number;
  timeSec?: number;
  left: FootVec3;
  right: FootVec3;
  yGround?: number;
  contactThreshold?: number;
}

export interface FootSkateTrajectory {
  frames: readonly FootSkateFrame[];
  yGround?: number;
  contactThreshold?: number;
}

export interface FootSkateOptions {
  yGround?: number;
  contactThreshold?: number;
  maxSlip?: number;
}

export interface FootSkateViolation {
  code: 'foot_skate' | 'nan_transform' | 'non_monotonic_time';
  frame: number;
  timeSec?: number;
  foot?: FootSide;
  slip?: number;
  threshold?: number;
  message: string;
}

export interface FootSkateReport {
  pass: boolean;
  maxSlip: number;
  slipFrameCount: number;
  summary: { frameCount: number; comparedFrameCount: number; yGround: number; contactThreshold: number };
  violations: FootSkateViolation[];
}

function finiteVector(value: FootVec3): boolean {
  return Array.isArray(value) && value.length === 3 && value.every((n) => Number.isFinite(n));
}

function validFrame(frame: FootSkateFrame, index: number, violations: FootSkateViolation[]): boolean {
  const id = Number.isFinite(frame?.frame) ? frame.frame : index;
  if (
    !Number.isSafeInteger(id) ||
    id < 0 ||
    !finiteVector(frame?.left) ||
    !finiteVector(frame?.right) ||
    (frame?.timeSec !== undefined && !Number.isFinite(frame.timeSec)) ||
    (frame?.yGround !== undefined && !Number.isFinite(frame.yGround)) ||
    (frame?.contactThreshold !== undefined && (!Number.isFinite(frame.contactThreshold) || frame.contactThreshold < 0))
  ) {
    violations.push({
      code: 'nan_transform',
      frame: id,
      message: 'Foot frame, positions, ground, and threshold must be finite',
    });
    return false;
  }
  return true;
}

/** Detect horizontal motion while the same support foot remains planted on consecutive frames. */
export function analyzeFootSkate(
  input: readonly FootSkateFrame[] | FootSkateTrajectory,
  options: FootSkateOptions = {},
): FootSkateReport {
  const trajectory = Array.isArray(input) ? undefined : (input as FootSkateTrajectory);
  const frames = Array.isArray(input) ? input : trajectory!.frames;
  if (!Array.isArray(frames)) throw new Error('Foot trajectory frames must be an array');
  const yGround = options.yGround ?? trajectory?.yGround ?? 0;
  const contactThreshold = options.contactThreshold ?? trajectory?.contactThreshold ?? 0.001;
  const maxSlip = options.maxSlip ?? 0.001;
  if (!Number.isFinite(yGround)) throw new Error('yGround must be finite');
  if (!Number.isFinite(contactThreshold) || contactThreshold < 0)
    throw new Error('contactThreshold must be finite and non-negative');
  if (!Number.isFinite(maxSlip) || maxSlip < 0) throw new Error('maxSlip must be finite and non-negative');
  const violations: FootSkateViolation[] = [];
  const valid = frames.map((frame, index) => validFrame(frame, index, violations));
  let observedMax = 0;
  let comparedFrameCount = 0;
  const slipFrames = new Set<number>();
  for (let i = 1; i < frames.length; i++) {
    const previous = frames[i - 1]!;
    const current = frames[i]!;
    if (!valid[i - 1] || !valid[i]) continue;
    if (previous.timeSec !== undefined && current.timeSec !== undefined && current.timeSec <= previous.timeSec) {
      violations.push({
        code: 'non_monotonic_time',
        frame: current.frame,
        timeSec: current.timeSec,
        message: 'Foot timeSec must strictly increase',
      });
      continue;
    }
    let compared = false;
    for (const foot of ['left', 'right'] as const) {
      const ground = current.yGround ?? yGround;
      const threshold = current.contactThreshold ?? contactThreshold;
      const previousGround = previous.yGround ?? ground;
      const previousThreshold = previous.contactThreshold ?? threshold;
      const planted =
        Math.abs(current[foot][1] - ground) <= threshold &&
        Math.abs(previous[foot][1] - previousGround) <= previousThreshold;
      if (!planted) continue;
      compared = true;
      const slip = Math.hypot(current[foot][0] - previous[foot][0], current[foot][2] - previous[foot][2]);
      observedMax = Math.max(observedMax, slip);
      if (slip > 0 && slip >= maxSlip) {
        slipFrames.add(current.frame);
        violations.push({
          code: 'foot_skate',
          frame: current.frame,
          timeSec: current.timeSec,
          foot,
          slip,
          threshold: maxSlip,
          message: `${foot} support foot slid ${slip.toFixed(9)} world units while planted`,
        });
      }
    }
    if (compared) comparedFrameCount++;
  }
  return {
    pass: violations.length === 0,
    maxSlip: observedMax,
    slipFrameCount: slipFrames.size,
    summary: { frameCount: frames.length, comparedFrameCount, yGround, contactThreshold },
    violations,
  };
}

export const footSkateProbe = analyzeFootSkate;
export const analyzeSupportFootSlip = analyzeFootSkate;
