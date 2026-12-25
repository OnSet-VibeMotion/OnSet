import { describe, expect, it } from 'vitest';
import { parseBVH, serializeBVH } from './bvh';
import { generateMotionClip } from './generate';
import { parseMotionClip, serializeMotionClip } from './json';
import { listMotionPresets, MotionPresetNames } from './presets';
import { canonicalHumanoidBoneName, HumanoidBoneNames } from './skeleton';
import type { MotionClip } from './types';
import { sampleMotionClip } from './validate';

function expectFiniteClip(clip: MotionClip): void {
  expect(clip.frames.length).toBeGreaterThan(1);
  for (const frame of clip.frames) {
    expect(Number.isFinite(frame.time_sec)).toBe(true);
    expect(frame.values.every(Number.isFinite)).toBe(true);
  }
}

describe('deterministic procedural humanoid motion', () => {
  it('provides exactly 18 presets and a standard 21-bone hierarchy with common aliases', () => {
    const presets = listMotionPresets();
    expect(presets).toHaveLength(18);
    expect(new Set(MotionPresetNames).size).toBe(18);
    expect(MotionPresetNames).toEqual(
      expect.arrayContaining([
        'walk',
        'brisk-walk',
        'jog',
        'idle-breathing',
        'wave-hello',
        'point-forward',
        'present-left',
        'present-right',
        'nod-agree',
        'shake-head',
        'clap',
        'think-chin',
        'sit-idle',
        'turn-left',
        'turn-right',
        'jump',
        'bow',
        'triumph',
      ]),
    );
    expect(HumanoidBoneNames).toHaveLength(21);
    expect(canonicalHumanoidBoneName('mixamorig:LeftUpperArm')).toBe('LeftUpperArm');
    expect(canonicalHumanoidBoneName('forearm.L')).toBe('LeftLowerArm');
    expect(canonicalHumanoidBoneName('rightToes')).toBe('RightToe');
    expect(canonicalHumanoidBoneName('hips')).toBe('Hips');
  });

  it.each(MotionPresetNames)('generates finite deterministic frames for %s', (preset) => {
    const options = { preset, durationSec: 0.5, fps: 12, stride: 1.2, seed: 42 } as const;
    const a = generateMotionClip(options);
    const b = generateMotionClip(options);
    expectFiniteClip(a);
    expect(a.bones.map((bone) => bone.name)).toEqual(HumanoidBoneNames);
    expect(a.frames).toHaveLength(7);
    expect(serializeMotionClip(a)).toBe(serializeMotionClip(b));
  });

  it('applies timed weighted gestures and seed variation reproducibly', () => {
    const base = generateMotionClip({ preset: 'walk', durationSec: 2, fps: 10, seed: 3 });
    const waved = generateMotionClip({
      preset: 'walk',
      durationSec: 2,
      fps: 10,
      seed: 3,
      gestures: [{ atSec: 0.5, durationSec: 1, preset: 'wave-hello', weight: 0.8 }],
    });
    expect(waved.frames[10]!.values).not.toEqual(base.frames[10]!.values);
    expect(waved.frames[0]!.values).toEqual(base.frames[0]!.values);
    expect(waved.gestures[0]).toMatchObject({ preset: 'wave-hello', weight: 0.8 });
    const otherSeed = generateMotionClip({ preset: 'walk', durationSec: 2, fps: 10, seed: 4 });
    expect(otherSeed.frames[4]!.values).not.toEqual(base.frames[4]!.values);
    const moved = generateMotionClip({ preset: 'walk', durationSec: 2, fps: 10, stride: 2, cadence: 2 });
    expect(moved.frames.at(-1)!.values[2]).toBeCloseTo(8, 10);
  });

  it('round-trips deterministic JSON and rejects every non-finite numeric value', () => {
    const clip = generateMotionClip({ preset: 'clap', durationSec: 1, fps: 30 });
    const text = serializeMotionClip(clip);
    expect(parseMotionClip(text)).toEqual(clip);
    expect(serializeMotionClip(parseMotionClip(text))).toBe(text);
    const broken = structuredClone(clip);
    broken.frames[2]!.values[4] = Number.NaN;
    expect(() => serializeMotionClip(broken)).toThrow(/有限数字/);
    broken.frames[2]!.values[4] = Number.POSITIVE_INFINITY;
    expect(() => serializeMotionClip(broken)).toThrow(/有限数字/);
    const overflow = text.replace(/"time_sec": 0/, '"time_sec": 1e400');
    expect(() => parseMotionClip(overflow)).toThrow(/有限数字/);
    expect(() => parseMotionClip('{not json')).toThrow(/无法解析/);
  });

  it('round-trips standard BVH with hierarchy, channels, positions, and radian rotations', () => {
    const clip = generateMotionClip({ preset: 'walk', durationSec: 1, fps: 30, stride: 1.5 });
    const bvh = serializeBVH(clip);
    expect(bvh).toContain('HIERARCHY\nROOT Hips');
    expect(bvh).toContain('CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation');
    expect(bvh).toContain('MOTION\nFrames: 31\nFrame Time: 0.033333333333');
    const parsed = parseBVH(bvh);
    expect(parsed.bones).toEqual(clip.bones);
    expect(parsed.frames).toHaveLength(clip.frames.length);
    for (let i = 0; i < clip.frames.length; i++) {
      expect(parsed.frames[i]!.time_sec).toBeCloseTo(clip.frames[i]!.time_sec, 8);
      for (let c = 0; c < clip.frames[i]!.values.length; c++) {
        expect(parsed.frames[i]!.values[c]).toBeCloseTo(clip.frames[i]!.values[c]!, 5);
      }
    }
    expect(() => parseBVH(bvh.replace(/Frame Time: [^\n]+/, 'Frame Time: NaN'))).toThrow(/有限数字/);
    expect(() => parseBVH(bvh.replace(/ (\d+\.\d+)\n/, ' Infinity\n'))).toThrow(/有限数字/);
  });

  it('samples exact intermediate times and clamps beyond endpoints', () => {
    const clip = generateMotionClip({ preset: 'nod-agree', durationSec: 1, fps: 10 });
    const pose = sampleMotionClip(clip, 0.55);
    expect(pose.timeSec).toBeCloseTo(0.55, 12);
    expect(pose.values[0]).toBeCloseTo((clip.frames[5]!.values[0]! + clip.frames[6]!.values[0]!) / 2, 12);
    expect(Object.keys(pose.boneRotations)).toHaveLength(21);
    expect(sampleMotionClip(clip, -1).values).toEqual(clip.frames[0]!.values);
    expect(sampleMotionClip(clip, 99).values).toEqual(clip.frames.at(-1)!.values);
    expect(() => sampleMotionClip(clip, Number.NaN)).toThrow(/有限数字/);
  });
});
