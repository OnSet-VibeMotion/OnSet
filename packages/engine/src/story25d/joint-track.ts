/**
 * Deterministic 2.5D joint sampling: posture, gesture, and gaze on a precomputed track.
 * Inspired by Clara-Vale-Studio/2.5d-story-animation (Apache-2.0). No upstream source was copied.
 */
import type {
  StoryCameraKey,
  StoryCharacter,
  StoryGaze,
  StoryGesture,
  StoryJoint,
  StoryJointKeyframe,
  StoryPosture,
  StoryPostureName,
} from './types';

export const StoryBonePairs = [
  ['pelvis', 'spine'],
  ['spine', 'head'],
  ['head', 'eyeL'],
  ['head', 'eyeR'],
  ['spine', 'shoulderL'],
  ['spine', 'shoulderR'],
  ['shoulderL', 'wristL'],
  ['shoulderR', 'wristR'],
  ['pelvis', 'kneeL'],
  ['pelvis', 'kneeR'],
  ['kneeL', 'ankleL'],
  ['kneeR', 'ankleR'],
] as const;

const DefaultRelative: Record<string, StoryJoint> = {
  pelvis: { x: 0, y: 0, z: 0.6 },
  spine: { x: 0, y: -54, z: 0.6 },
  head: { x: 0, y: -96, z: 0.62 },
  eyeL: { x: -7, y: -102, z: 0.66 },
  eyeR: { x: 7, y: -102, z: 0.66 },
  shoulderL: { x: -32, y: -62, z: 0.58 },
  shoulderR: { x: 32, y: -62, z: 0.58 },
  wristL: { x: -44, y: -18, z: 0.57 },
  wristR: { x: 44, y: -18, z: 0.57 },
  kneeL: { x: -14, y: 52, z: 0.55 },
  kneeR: { x: 14, y: 52, z: 0.55 },
  ankleL: { x: -14, y: 104, z: 0.5 },
  ankleR: { x: 14, y: 104, z: 0.5 },
};

const PostureOffsets: Record<StoryPostureName, Record<string, { x: number; y: number }>> = {
  stand: {},
  crouch: { pelvis: { x: 0, y: 36 }, spine: { x: 0, y: 16 }, kneeL: { x: 0, y: 18 }, kneeR: { x: 0, y: 18 } },
  lean: { spine: { x: 18, y: 0 }, head: { x: 28, y: 0 } },
};

export function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

function lerp(a: number, b: number, u: number): number {
  return a + (b - a) * u;
}

function cloneJoint(joint: StoryJoint): StoryJoint {
  return { x: joint.x, y: joint.y, z: joint.z };
}

export function interpolateJoints(keys: readonly StoryJointKeyframe[], t: number): Record<string, StoryJoint> {
  if (keys.length === 0) return {};
  if (t <= keys[0]!.t) return mapJoints(keys[0]!.joints);
  const last = keys[keys.length - 1]!;
  if (t >= last.t) return mapJoints(last.joints);
  let index = 0;
  while (index + 1 < keys.length && keys[index + 1]!.t < t) index += 1;
  const a = keys[index]!;
  const b = keys[index + 1]!;
  const span = b.t - a.t;
  const u = span <= 0 ? 0 : (t - a.t) / span;
  const names = [...new Set([...Object.keys(a.joints), ...Object.keys(b.joints)])].sort();
  const out: Record<string, StoryJoint> = {};
  for (const name of names) {
    const left = a.joints[name];
    const right = b.joints[name];
    if (left && right)
      out[name] = { x: lerp(left.x, right.x, u), y: lerp(left.y, right.y, u), z: lerp(left.z, right.z, u) };
    else if (left) out[name] = cloneJoint(left);
    else if (right) out[name] = cloneJoint(right);
  }
  return out;
}

function mapJoints(joints: Record<string, StoryJoint>): Record<string, StoryJoint> {
  const out: Record<string, StoryJoint> = {};
  for (const name of Object.keys(joints).sort()) out[name] = cloneJoint(joints[name]!);
  return out;
}

function blendOffsets(
  a: Record<string, { x: number; y: number }>,
  b: Record<string, { x: number; y: number }>,
  u: number,
): Record<string, { x: number; y: number }> {
  const names = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  const out: Record<string, { x: number; y: number }> = {};
  for (const name of names) {
    const left = a[name] ?? { x: 0, y: 0 };
    const right = b[name] ?? { x: 0, y: 0 };
    out[name] = { x: lerp(left.x, right.x, u), y: lerp(left.y, right.y, u) };
  }
  return out;
}

function postureOffset(keys: readonly StoryPosture[], t: number): Record<string, { x: number; y: number }> {
  if (keys.length === 0 || t < keys[0]!.t) return {};
  let prev = keys[0]!;
  let next: StoryPosture | undefined;
  for (const key of keys) {
    if (key.t <= t) prev = key;
    else {
      next = key;
      break;
    }
  }
  const start = PostureOffsets[prev.name];
  if (!next) return start;
  const span = next.t - prev.t;
  const u = span <= 0 ? 1 : (t - prev.t) / span;
  return blendOffsets(start, PostureOffsets[next.name], u);
}

function gestureEnvelope(gesture: StoryGesture, t: number): number {
  const u = (t - gesture.t) / gesture.duration;
  if (u < 0 || u > 1) return 0;
  return Math.sin(Math.PI * u);
}

function applyGesture(pose: Record<string, StoryJoint>, gesture: StoryGesture, t: number): void {
  const env = gestureEnvelope(gesture, t);
  if (env === 0) return;
  const u = (t - gesture.t) / gesture.duration;
  if (gesture.name === 'wave' && pose.wristR) {
    pose.wristR.x += Math.sin(u * Math.PI * 4) * 24 * env;
    pose.wristR.y += -16 * env;
  } else if (gesture.name === 'nod' && pose.head) {
    pose.head.y += Math.sin(u * Math.PI * 2) * 14 * env;
  } else if (gesture.name === 'point' && pose.wristR) {
    pose.wristR.x += 36 * env;
    pose.wristR.y += -28 * env;
  }
}

function gazeTarget(gaze: StoryGaze, pose: Record<string, StoryJoint>): { x: number; y: number } | null {
  if ('joint' in gaze.target) {
    const joint = pose[gaze.target.joint];
    return joint ? { x: joint.x, y: joint.y } : null;
  }
  return gaze.target;
}

function applyGaze(pose: Record<string, StoryJoint>, keys: readonly StoryGaze[], t: number): void {
  let active: StoryGaze | undefined;
  for (const gaze of keys) {
    if (t >= gaze.t && t < gaze.t + gaze.duration) active = gaze;
  }
  if (!active) return;
  const target = gazeTarget(active, pose);
  if (!target) return;
  for (const name of ['eyeL', 'eyeR'] as const) {
    const eye = pose[name];
    if (!eye) continue;
    const dx = target.x - eye.x;
    const dy = target.y - eye.y;
    const mag = Math.hypot(dx, dy) || 1;
    const step = Math.min(10, mag * 0.35);
    eye.x += (dx / mag) * step;
    eye.y += (dy / mag) * step;
  }
}

/** Sample one character. Keyframes are absolute pixels; the default skeleton fills anything they omit. */
export function sampleCharacterPose(
  character: StoryCharacter,
  t: number,
  canvas: { width: number; height: number },
): Record<string, StoryJoint> {
  const origin = character.origin ?? [canvas.width / 2, canvas.height * 0.72];
  const pose: Record<string, StoryJoint> = {};
  for (const [name, joint] of Object.entries(DefaultRelative)) {
    pose[name] = { x: origin[0] + joint.x, y: origin[1] + joint.y, z: joint.z };
  }
  for (const [name, joint] of Object.entries(interpolateJoints(character.joints, t))) pose[name] = cloneJoint(joint);
  const posture = postureOffset(character.posture, t);
  for (const [name, offset] of Object.entries(posture)) {
    const joint = pose[name];
    if (!joint) continue;
    joint.x += offset.x;
    joint.y += offset.y;
  }
  for (const gesture of character.gestures) applyGesture(pose, gesture, t);
  applyGaze(pose, character.gaze, t);
  const sorted: Record<string, StoryJoint> = {};
  for (const name of Object.keys(pose).sort()) {
    const joint = pose[name]!;
    sorted[name] = { x: round6(joint.x), y: round6(joint.y), z: round6(joint.z) };
  }
  return sorted;
}

export function sampleCamera(keys: readonly StoryCameraKey[], t: number): { x: number; y: number } {
  if (keys.length === 0) return { x: 0, y: 0 };
  if (t <= keys[0]!.t) return { x: keys[0]!.x, y: keys[0]!.y };
  const last = keys[keys.length - 1]!;
  if (t >= last.t) return { x: last.x, y: last.y };
  let index = 0;
  while (index + 1 < keys.length && keys[index + 1]!.t < t) index += 1;
  const a = keys[index]!;
  const b = keys[index + 1]!;
  const span = b.t - a.t;
  const u = span <= 0 ? 0 : (t - a.t) / span;
  return { x: lerp(a.x, b.x, u), y: lerp(a.y, b.y, u) };
}

export function layerShift(
  depth: number,
  parallax: number,
  camera: { x: number; y: number },
): { x: number; y: number } {
  return { x: round6(-camera.x * parallax * depth), y: round6(-camera.y * parallax * depth) };
}
