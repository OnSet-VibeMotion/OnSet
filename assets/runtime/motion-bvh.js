/**
 * Clean-room offline humanoid motion/BVH runtime inspired by Ajian-Motion/ajian-motion (MIT).
 * https://github.com/Ajian-Motion/ajian-motion — no upstream code or assets copied.
 * Accepts Three.js-compatible skeleton objects but deliberately imports no rendering library.
 */

export const StandardBoneNames = Object.freeze([
  'Hips', 'Spine', 'Chest', 'Neck', 'Head',
  'LeftShoulder', 'LeftUpperArm', 'LeftLowerArm', 'LeftHand',
  'RightShoulder', 'RightUpperArm', 'RightLowerArm', 'RightHand',
  'LeftUpperLeg', 'LeftLowerLeg', 'LeftFoot', 'LeftToe',
  'RightUpperLeg', 'RightLowerLeg', 'RightFoot', 'RightToe',
]);

const rigify = {
  pelvis: 'Hips', spine: 'Spine', 'spine.003': 'Chest', neck: 'Neck', head: 'Head',
  'shoulder.L': 'LeftShoulder', 'upper_arm.L': 'LeftUpperArm', 'forearm.L': 'LeftLowerArm', 'hand.L': 'LeftHand',
  'shoulder.R': 'RightShoulder', 'upper_arm.R': 'RightUpperArm', 'forearm.R': 'RightLowerArm', 'hand.R': 'RightHand',
  'thigh.L': 'LeftUpperLeg', 'shin.L': 'LeftLowerLeg', 'foot.L': 'LeftFoot', 'toe.L': 'LeftToe',
  'thigh.R': 'RightUpperLeg', 'shin.R': 'RightLowerLeg', 'foot.R': 'RightFoot', 'toe.R': 'RightToe',
};
const alias = new Map();
const normalizeName = (name) => String(name).toLowerCase().replace(/[\s:_-]/g, '');
for (const name of StandardBoneNames) {
  for (const key of [name, `mixamorig:${name}`, `mixamorig${name}`]) alias.set(normalizeName(key), name);
  const vrm = name === 'LeftToe' ? 'leftToes' : name === 'RightToe' ? 'rightToes' : name[0].toLowerCase() + name.slice(1);
  alias.set(normalizeName(vrm), name);
}
for (const [key, value] of Object.entries(rigify)) alias.set(normalizeName(key), value);
export const canonicalBoneName = (name) => alias.get(normalizeName(name)) ?? null;

function finite(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label} must be finite`);
  return value;
}

class Reader {
  constructor(text) { this.tokens = text.trim().split(/[\t\n\f\r ]+/).filter(Boolean); this.cursor = 0; }
  take(label) {
    const value = this.tokens[this.cursor++];
    if (value === undefined) throw new Error(`BVH ended before ${label}`);
    return value;
  }
  expect(value) { if (this.take(value) !== value) throw new Error(`Invalid BVH token; expected ${value}`); }
  number(label) {
    const token = this.take(label);
    if (token.trim() === '') throw new Error(`Invalid BVH ${label}`);
    return finite(Number(token), `BVH ${label}`);
  }
}

function readOffset(reader) {
  reader.expect('OFFSET');
  return [reader.number('offset'), reader.number('offset'), reader.number('offset')];
}

function readBone(reader, parent, bones) {
  const name = reader.take('bone name');
  reader.expect('{');
  const offset = readOffset(reader);
  reader.expect('CHANNELS');
  const count = reader.number('channel count');
  if (!Number.isSafeInteger(count) || count < 3 || count > 6) throw new Error('BVH channels must be 3..6');
  const allowed = new Set(['Xposition', 'Yposition', 'Zposition', 'Xrotation', 'Yrotation', 'Zrotation']);
  const channels = [];
  for (let i = 0; i < count; i++) {
    const channel = reader.take('channel');
    if (!allowed.has(channel) || channels.includes(channel)) throw new Error(`Invalid BVH channel ${channel}`);
    if (parent !== null && channel.endsWith('position')) throw new Error('Only ROOT may translate');
    channels.push(channel);
  }
  bones.push({ name, parent, offset, channels });
  while (reader.tokens[reader.cursor] === 'JOINT') { reader.expect('JOINT'); readBone(reader, name, bones); }
  if (reader.tokens[reader.cursor] === 'End') {
    reader.expect('End'); reader.expect('Site'); reader.expect('{'); readOffset(reader); reader.expect('}');
  }
  reader.expect('}');
}

/** Parse HIERARCHY + MOTION into frame data whose angular channels are radians. */
export function parseBVH(text) {
  const reader = new Reader(text);
  reader.expect('HIERARCHY'); reader.expect('ROOT');
  const bones = [];
  readBone(reader, null, bones);
  reader.expect('MOTION'); reader.expect('Frames:');
  const frameCount = reader.number('frame count');
  if (!Number.isSafeInteger(frameCount) || frameCount < 1) throw new Error('Invalid BVH frame count');
  reader.expect('Frame'); reader.expect('Time:');
  const frameTime = reader.number('frame time');
  if (frameTime <= 0) throw new Error('BVH frame time must be positive');
  const width = bones.reduce((sum, bone) => sum + bone.channels.length, 0);
  const frames = [];
  for (let f = 0; f < frameCount; f++) {
    const values = [];
    for (let i = 0; i < width; i++) values.push(reader.number('motion value'));
    let cursor = 0;
    for (const bone of bones) for (const channel of bone.channels) {
      if (channel.endsWith('rotation')) values[cursor] *= Math.PI / 180;
      cursor++;
    }
    frames.push({ time_sec: f * frameTime, values });
  }
  if (reader.cursor !== reader.tokens.length) throw new Error('Unexpected data after BVH MOTION');
  return { schema: 1, preset: 'bvh', duration_sec: (frameCount - 1) * frameTime, fps: 1 / frameTime,
    stride: 0, cadence: 0, seed: 0, gestures: [], bones, frames };
}

/** Evaluate a generated JSON clip (object or JSON text) or parsed BVH at exact time t. */
export function evaluateMotionClip(source, timeSec) {
  const clip = typeof source === 'string' ? JSON.parse(source) : source;
  finite(timeSec, 'timeSec');
  if (!clip || !Array.isArray(clip.bones) || !Array.isArray(clip.frames) || clip.frames.length === 0) {
    throw new Error('Motion clip requires bones and frames');
  }
  const frames = clip.frames;
  const last = frames[frames.length - 1].time_sec;
  const t = Math.max(0, Math.min(last, timeSec));
  let low = 0; let high = frames.length - 1;
  while (low + 1 < high) {
    const mid = (low + high) >>> 1;
    if (frames[mid].time_sec <= t) low = mid; else high = mid;
  }
  const a = frames[low]; const b = frames[high];
  const alpha = low === high ? 0 : (t - a.time_sec) / (b.time_sec - a.time_sec);
  const values = a.values.map((value, i) => finite(value + (b.values[i] - value) * alpha, 'motion value'));
  const rootPosition = [0, 0, 0];
  const boneRotations = {};
  const boneChannels = {};
  let cursor = 0;
  for (const bone of clip.bones) {
    const rotation = [0, 0, 0];
    const channelValues = [];
    for (const channel of bone.channels) {
      const value = values[cursor++]; channelValues.push(value);
      if (channel === 'Xposition') rootPosition[0] = value;
      else if (channel === 'Yposition') rootPosition[1] = value;
      else if (channel === 'Zposition') rootPosition[2] = value;
      else if (channel === 'Xrotation') rotation[0] = value;
      else if (channel === 'Yrotation') rotation[1] = value;
      else rotation[2] = value;
    }
    boneRotations[bone.name] = rotation;
    boneChannels[bone.name] = { channels: bone.channels, values: channelValues };
  }
  return { timeSec: t, values, rootPosition, boneRotations, boneChannels };
}

function multiplyQuaternion(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

function channelQuaternion(channels, values) {
  let q = [0, 0, 0, 1];
  for (let i = 0; i < channels.length; i++) {
    const half = values[i] * 0.5; const s = Math.sin(half); const c = Math.cos(half);
    const axis = channels[i] === 'Xrotation' ? [s, 0, 0, c] : channels[i] === 'Yrotation' ? [0, s, 0, c] :
      channels[i] === 'Zrotation' ? [0, 0, s, c] : [0, 0, 0, 1];
    q = multiplyQuaternion(q, axis);
  }
  return q;
}

/** Apply a pose to a Three.js Skeleton, bone array, or compatible test double. */
export function applyPoseToSkeleton(skeleton, pose) {
  const bones = Array.isArray(skeleton) ? skeleton : skeleton?.bones;
  if (!Array.isArray(bones)) throw new Error('Skeleton requires a bones array');
  let applied = 0;
  for (const bone of bones) {
    const name = pose.boneChannels[bone.name] ? bone.name : canonicalBoneName(bone.name);
    const channels = name ? pose.boneChannels[name] : null;
    if (!channels) continue;
    const q = channelQuaternion(channels.channels, channels.values);
    if (bone.quaternion?.set) bone.quaternion.set(q[0], q[1], q[2], q[3]);
    if (name === 'Hips' && bone.position?.set) bone.position.set(...pose.rootPosition);
    applied++;
  }
  return applied;
}

export function createMotionPlayer(source) {
  const clip = typeof source === 'string' && source.trimStart().startsWith('HIERARCHY') ? parseBVH(source) : source;
  return {
    clip: typeof clip === 'string' ? JSON.parse(clip) : clip,
    evaluate: (timeSec) => evaluateMotionClip(clip, timeSec),
    apply: (skeleton, timeSec) => applyPoseToSkeleton(skeleton, evaluateMotionClip(clip, timeSec)),
  };
}

export const createMotionRuntime = createMotionPlayer;
