import { BvhChannels, type MotionClip, type MotionPose, type Vec3 } from './types';

const channelSet = new Set<string>(BvhChannels);

function requireFinite(value: unknown, label: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${label} 必须是有限数字，收到 ${String(value)}`);
  }
}

/** Reject malformed hierarchies, ragged frames, NaN, Infinity, and unsafe numeric metadata. */
export function validateMotionClip(clip: MotionClip): void {
  if (!clip || clip.schema !== 1) throw new Error('动作 JSON 仅支持 schema: 1');
  requireFinite(clip.duration_sec, 'duration_sec');
  requireFinite(clip.fps, 'fps');
  requireFinite(clip.stride, 'stride');
  requireFinite(clip.cadence, 'cadence');
  requireFinite(clip.seed, 'seed');
  if (clip.duration_sec < 0 || clip.fps <= 0) throw new Error('duration_sec 不能为负且 fps 必须为正数');
  if (!Array.isArray(clip.bones) || clip.bones.length === 0) throw new Error('bones 不能为空');
  const names = new Set<string>();
  let channelsPerFrame = 0;
  for (const [index, bone] of clip.bones.entries()) {
    if (!bone.name || names.has(bone.name)) throw new Error(`骨骼名称缺失或重复：${bone.name}`);
    names.add(bone.name);
    if (bone.parent !== null && !clip.bones.some((candidate) => candidate.name === bone.parent)) {
      throw new Error(`骨骼 ${bone.name} 的父级不存在：${bone.parent}`);
    }
    if (!Array.isArray(bone.offset) || bone.offset.length !== 3)
      throw new Error(`bones[${index}].offset 必须是三维向量`);
    bone.offset.forEach((value, axis) => requireFinite(value, `bones[${index}].offset[${axis}]`));
    if (!Array.isArray(bone.channels) || bone.channels.length === 0) throw new Error(`骨骼 ${bone.name} 缺少 channels`);
    const unique = new Set<string>();
    for (const channel of bone.channels) {
      if (!channelSet.has(channel) || unique.has(channel))
        throw new Error(`骨骼 ${bone.name} 含无效或重复通道 ${channel}`);
      unique.add(channel);
    }
    channelsPerFrame += bone.channels.length;
  }
  if (!Array.isArray(clip.frames) || clip.frames.length === 0) throw new Error('frames 不能为空');
  let previousTime = -1;
  for (const [index, frame] of clip.frames.entries()) {
    requireFinite(frame.time_sec, `frames[${index}].time_sec`);
    if (frame.time_sec <= previousTime) throw new Error('frames.time_sec 必须严格递增');
    previousTime = frame.time_sec;
    if (!Array.isArray(frame.values) || frame.values.length !== channelsPerFrame) {
      throw new Error(`frames[${index}].values 长度应为 ${channelsPerFrame}`);
    }
    frame.values.forEach((value, channel) => requireFinite(value, `frames[${index}].values[${channel}]`));
  }
  for (const [index, gesture] of (clip.gestures ?? []).entries()) {
    requireFinite(gesture.atSec, `gestures[${index}].atSec`);
    requireFinite(gesture.durationSec, `gestures[${index}].durationSec`);
    requireFinite(gesture.weight, `gestures[${index}].weight`);
  }
}

/** Linear sampling at exact time t; values outside the clip clamp to its endpoint poses. */
export function sampleMotionClip(clip: MotionClip, timeSec: number): MotionPose {
  validateMotionClip(clip);
  requireFinite(timeSec, 'timeSec');
  const frames = clip.frames;
  const t = Math.max(0, Math.min(frames[frames.length - 1]!.time_sec, timeSec));
  let low = 0;
  let high = frames.length - 1;
  while (low + 1 < high) {
    const mid = (low + high) >>> 1;
    if (frames[mid]!.time_sec <= t) low = mid;
    else high = mid;
  }
  const a = frames[low]!;
  const b = frames[high]!;
  const alpha = high === low || b.time_sec === a.time_sec ? 0 : (t - a.time_sec) / (b.time_sec - a.time_sec);
  const values = a.values.map((value, index) => value + (b.values[index]! - value) * alpha);
  const rootPosition: Vec3 = [0, 0, 0];
  const boneRotations: Record<string, Vec3> = {};
  let cursor = 0;
  for (const bone of clip.bones) {
    const rotation: Vec3 = [0, 0, 0];
    for (const channel of bone.channels) {
      const value = values[cursor++]!;
      if (channel === 'Xposition') rootPosition[0] = value;
      else if (channel === 'Yposition') rootPosition[1] = value;
      else if (channel === 'Zposition') rootPosition[2] = value;
      else if (channel === 'Xrotation') rotation[0] = value;
      else if (channel === 'Yrotation') rotation[1] = value;
      else rotation[2] = value;
    }
    boneRotations[bone.name] = rotation;
  }
  return { timeSec: t, values, rootPosition, boneRotations };
}
