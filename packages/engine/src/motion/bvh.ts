import { formatFixed } from '../gofmt';
import { type BvhChannel, BvhChannels, type MotionBone, type MotionClip, type Vec3 } from './types';
import { validateMotionClip } from './validate';

const Degrees = 180 / Math.PI;
const Radians = Math.PI / 180;
const channelSet = new Set<string>(BvhChannels);

class Tokens {
  cursor = 0;
  constructor(readonly values: string[]) {}
  take(label: string): string {
    const value = this.values[this.cursor++];
    if (value === undefined) throw new Error(`BVH 意外结束：缺少 ${label}`);
    return value;
  }
  expect(expected: string): void {
    const actual = this.take(expected);
    if (actual !== expected) throw new Error(`BVH 第 ${this.cursor} 个标记应为 ${expected}，收到 ${actual}`);
  }
  number(label: string): number {
    const token = this.take(label);
    const value = Number(token);
    if (token.trim() === '' || !Number.isFinite(value)) throw new Error(`BVH ${label} 不是有限数字：${token}`);
    return value;
  }
}

function readChannels(tokens: Tokens, isRoot: boolean): BvhChannel[] {
  const count = tokens.number('通道数量');
  if (!Number.isSafeInteger(count) || count < 3 || count > 6) throw new Error('BVH 每根骨骼需要 3..6 个通道');
  const channels: BvhChannel[] = [];
  for (let i = 0; i < count; i++) {
    const channel = tokens.take('通道名称');
    if (!channelSet.has(channel)) throw new Error(`BVH 不支持的通道：${channel}`);
    if (!isRoot && channel.endsWith('position')) throw new Error('BVH 只有 ROOT 可以包含位置通道');
    channels.push(channel as BvhChannel);
  }
  if (new Set(channels).size !== channels.length) throw new Error('BVH 骨骼通道不能重复');
  return channels;
}

function readOffset(tokens: Tokens): Vec3 {
  tokens.expect('OFFSET');
  return [tokens.number('OFFSET X'), tokens.number('OFFSET Y'), tokens.number('OFFSET Z')];
}

function readBone(tokens: Tokens, parent: string | null, bones: MotionBone[]): void {
  const name = tokens.take('骨骼名称');
  if (bones.some((bone) => bone.name === name)) throw new Error(`BVH 骨骼名称重复：${name}`);
  tokens.expect('{');
  const offset = readOffset(tokens);
  tokens.expect('CHANNELS');
  const bone: MotionBone = { name, parent, offset, channels: readChannels(tokens, parent === null) };
  bones.push(bone);
  while (tokens.values[tokens.cursor] === 'JOINT') {
    tokens.expect('JOINT');
    readBone(tokens, name, bones);
  }
  if (tokens.values[tokens.cursor] === 'End') {
    tokens.expect('End');
    tokens.expect('Site');
    tokens.expect('{');
    readOffset(tokens);
    tokens.expect('}');
  }
  tokens.expect('}');
}

/** Parse standard HIERARCHY + MOTION BVH into the same radian-based clip model as JSON. */
export function parseBVH(text: string): MotionClip {
  const tokens = new Tokens(
    text
      .trim()
      .split(/[\t\n\f\r ]+/)
      .filter(Boolean),
  );
  tokens.expect('HIERARCHY');
  tokens.expect('ROOT');
  const bones: MotionBone[] = [];
  readBone(tokens, null, bones);
  tokens.expect('MOTION');
  tokens.expect('Frames:');
  const frameCount = tokens.number('帧数');
  if (!Number.isSafeInteger(frameCount) || frameCount < 1) throw new Error('BVH 帧数必须是正整数');
  tokens.expect('Frame');
  tokens.expect('Time:');
  const frameTime = tokens.number('Frame Time');
  if (frameTime <= 0) throw new Error('BVH Frame Time 必须为正数');
  const channelsPerFrame = bones.reduce((sum, bone) => sum + bone.channels.length, 0);
  const frames = Array.from({ length: frameCount }, (_, frameIndex) => {
    const values = Array.from({ length: channelsPerFrame }, () => tokens.number(`第 ${frameIndex + 1} 帧通道值`));
    let cursor = 0;
    for (const bone of bones) {
      for (const channel of bone.channels) {
        if (channel.endsWith('rotation')) values[cursor] = values[cursor]! * Radians;
        cursor++;
      }
    }
    return { time_sec: frameIndex * frameTime, values };
  });
  if (tokens.cursor !== tokens.values.length) throw new Error('BVH MOTION 数据后存在多余标记');
  const clip: MotionClip = {
    schema: 1,
    preset: 'bvh',
    duration_sec: (frameCount - 1) * frameTime,
    fps: 1 / frameTime,
    stride: 0,
    cadence: 0,
    seed: 0,
    gestures: [],
    bones,
    frames,
  };
  validateMotionClip(clip);
  return clip;
}

function numberText(value: number): string {
  return formatFixed(Math.abs(value) < 0.0000005 ? 0 : value, 6);
}

function writeBone(lines: string[], clip: MotionClip, bone: MotionBone, depth: number, root: boolean): void {
  const pad = '  '.repeat(depth);
  lines.push(`${pad}${root ? 'ROOT' : 'JOINT'} ${bone.name}`, `${pad}{`);
  lines.push(`${pad}  OFFSET ${bone.offset.map(numberText).join(' ')}`);
  lines.push(`${pad}  CHANNELS ${bone.channels.length} ${bone.channels.join(' ')}`);
  const children = clip.bones.filter((candidate) => candidate.parent === bone.name);
  for (const child of children) writeBone(lines, clip, child, depth + 1, false);
  if (children.length === 0) {
    lines.push(`${pad}  End Site`, `${pad}  {`, `${pad}    OFFSET 0.000000 0.030000 0.000000`, `${pad}  }`);
  }
  lines.push(`${pad}}`);
}

/** Serialize a clip as standards-compliant BVH; rotation values are converted to degrees. */
export function serializeBVH(clip: MotionClip): string {
  validateMotionClip(clip);
  const roots = clip.bones.filter((bone) => bone.parent === null);
  if (roots.length !== 1) throw new Error('BVH 需要且只能有一个 ROOT 骨骼');
  const lines = ['HIERARCHY'];
  writeBone(lines, clip, roots[0]!, 0, true);
  lines.push('MOTION', `Frames: ${clip.frames.length}`);
  const frameTime = clip.frames.length > 1 ? clip.frames[1]!.time_sec - clip.frames[0]!.time_sec : 1 / clip.fps;
  if (!Number.isFinite(frameTime) || frameTime <= 0) throw new Error('无法从动作帧推导 BVH Frame Time');
  for (let i = 1; i < clip.frames.length; i++) {
    const interval = clip.frames[i]!.time_sec - clip.frames[i - 1]!.time_sec;
    if (Math.abs(interval - frameTime) > 1e-8) throw new Error('BVH 要求帧间隔完全一致');
  }
  lines.push(`Frame Time: ${formatFixed(frameTime, 12)}`);
  const rotationChannels: boolean[] = [];
  for (const bone of clip.bones)
    for (const channel of bone.channels) rotationChannels.push(channel.endsWith('rotation'));
  for (const frame of clip.frames) {
    lines.push(
      frame.values.map((value, index) => numberText(rotationChannels[index] ? value * Degrees : value)).join(' '),
    );
  }
  return `${lines.join('\n')}\n`;
}
