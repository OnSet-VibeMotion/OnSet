import { motionPreset } from './presets';
import { type HumanoidBoneName, HumanoidBoneNames } from './skeleton';
import type { GestureOverlay, ProceduralPose } from './types';

const Tau = Math.PI * 2;
const boneIndex = new Map<string, number>(HumanoidBoneNames.map((name, index) => [name, index]));

function emptyPose(): ProceduralPose {
  const rotations = HumanoidBoneNames.map(() => [0, 0, 0]);
  rotations[boneIndex.get('LeftUpperArm')!]![0] = -1.1;
  rotations[boneIndex.get('RightUpperArm')!]![0] = 1.1;
  return { root: [0, 0.98, 0], rotations };
}

function set(pose: ProceduralPose, bone: HumanoidBoneName, z: number, x: number, y: number): void {
  pose.rotations[boneIndex.get(bone)!] = [z, x, y];
}

function add(pose: ProceduralPose, other: ProceduralPose, weight: number): void {
  for (let i = 0; i < pose.rotations.length; i++) {
    for (let c = 0; c < 3; c++) pose.rotations[i]![c] = pose.rotations[i]![c]! + other.rotations[i]![c]! * weight;
  }
}

function phaseSeed(seed: number, preset: string): number {
  let hash = (seed | 0) ^ 0x9e3779b9;
  for (let i = 0; i < preset.length; i++) hash = Math.imul(hash ^ preset.charCodeAt(i), 0x85ebca6b);
  hash ^= hash >>> 16;
  return (hash >>> 0) / 0x100000000;
}

function smooth01(value: number): number {
  const u = Math.max(0, Math.min(1, value));
  return u * u * (3 - 2 * u);
}

function gait(pose: ProceduralPose, preset: string, t: number, stride: number, cadence: number, seed: number): void {
  const phase = phaseSeed(seed, preset);
  const angle = Tau * (t * cadence + phase);
  const wave = Math.sin(angle);
  const jog = preset === 'jog';
  const brisk = preset === 'brisk-walk';
  const amount = jog ? 0.78 : brisk ? 0.6 : 0.44;
  const speedScale = 0.97 + phase * 0.06;
  pose.root = [
    Math.sin(angle) * 0.025 * stride,
    0.98 + Math.abs(Math.sin(angle)) * (jog ? 0.075 : 0.025),
    stride * cadence * t,
  ];
  set(pose, 'LeftUpperLeg', 0, wave * amount * speedScale, 0);
  set(pose, 'RightUpperLeg', 0, -wave * amount * speedScale, 0);
  set(pose, 'LeftLowerLeg', 0, Math.max(0, -wave) * (jog ? 1.15 : 0.65), 0);
  set(pose, 'RightLowerLeg', 0, Math.max(0, wave) * (jog ? 1.15 : 0.65), 0);
  set(pose, 'LeftFoot', 0, -wave * 0.16, 0);
  set(pose, 'RightFoot', 0, wave * 0.16, 0);
  set(pose, 'LeftUpperArm', -1.1, -wave * amount * 0.72, 0);
  set(pose, 'RightUpperArm', 1.1, wave * amount * 0.72, 0);
  set(pose, 'LeftLowerArm', 0, jog ? -0.85 : -0.12, 0);
  set(pose, 'RightLowerArm', 0, jog ? -0.85 : -0.12, 0);
  set(pose, 'Chest', 0, jog ? 0.12 : 0.025, wave * 0.035);
}

/** Evaluate one preset continuously, without consulting clocks or ambient random state. */
export function evaluateMotionPreset(
  presetName: string,
  timeSec: number,
  durationSec: number,
  stride: number,
  cadence: number,
  seed: number,
): ProceduralPose {
  const info = motionPreset(presetName);
  const preset = info.name;
  const pose = emptyPose();
  const t = Math.max(0, timeSec);
  const u = durationSec > 0 ? Math.min(1, t / durationSec) : 0;
  const angle = Tau * (t * cadence + phaseSeed(seed, preset));
  if (info.locomotion) {
    gait(pose, preset, t, stride, cadence, seed);
    return pose;
  }
  switch (preset) {
    case 'idle-breathing':
      set(pose, 'Chest', 0, Math.sin(angle) * 0.025, 0);
      set(pose, 'Head', 0, Math.sin(angle * 0.5) * 0.012, 0);
      break;
    case 'wave-hello':
      set(pose, 'RightUpperArm', 2.65, -0.2, 0);
      set(pose, 'RightLowerArm', 0.15 + Math.sin(angle) * 0.42, -0.35, 0);
      set(pose, 'Head', 0, 0, -0.08);
      break;
    case 'point-forward':
      set(pose, 'RightUpperArm', 0.1, 0, -Math.PI / 2);
      set(pose, 'RightLowerArm', 0, 0, -0.12);
      set(pose, 'Head', 0, 0, -0.08);
      break;
    case 'present-left':
      set(pose, 'LeftUpperArm', -0.2, 0.1, Math.PI / 2);
      set(pose, 'LeftLowerArm', 0, -0.2, 0.15);
      set(pose, 'Chest', 0, 0, 0.12);
      break;
    case 'present-right':
      set(pose, 'RightUpperArm', 0.2, 0.1, -Math.PI / 2);
      set(pose, 'RightLowerArm', 0, -0.2, -0.15);
      set(pose, 'Chest', 0, 0, -0.12);
      break;
    case 'nod-agree':
      set(pose, 'Neck', 0, Math.sin(angle) * 0.18 + 0.08, 0);
      set(pose, 'Head', 0, Math.sin(angle) * 0.22, 0);
      break;
    case 'shake-head':
      set(pose, 'Neck', 0, 0, Math.sin(angle) * 0.22);
      set(pose, 'Head', 0, 0, Math.sin(angle) * 0.34);
      break;
    case 'clap': {
      const open = 0.12 + Math.abs(Math.sin(angle)) * 0.32;
      set(pose, 'LeftUpperArm', -0.75, -0.3, 1.15 - open);
      set(pose, 'RightUpperArm', 0.75, -0.3, -1.15 + open);
      set(pose, 'LeftLowerArm', 0, -1.1, 0.4);
      set(pose, 'RightLowerArm', 0, -1.1, -0.4);
      break;
    }
    case 'think-chin':
      set(pose, 'Head', 0.08, 0.18, -0.12);
      set(pose, 'RightUpperArm', 0.55, -0.35, -0.75);
      set(pose, 'RightLowerArm', 0, -1.75, -0.35);
      break;
    case 'sit-idle':
      pose.root[1] = 0.48 + Math.sin(angle) * 0.006;
      set(pose, 'LeftUpperLeg', 0, -Math.PI / 2, 0);
      set(pose, 'RightUpperLeg', 0, -Math.PI / 2, 0);
      set(pose, 'LeftLowerLeg', 0, Math.PI / 2, 0);
      set(pose, 'RightLowerLeg', 0, Math.PI / 2, 0);
      break;
    case 'turn-left':
    case 'turn-right':
      set(pose, 'Hips', 0, 0, (preset === 'turn-left' ? 1 : -1) * smooth01(u) * Math.PI * 0.5);
      set(pose, 'Head', 0, 0, (preset === 'turn-left' ? 1 : -1) * Math.sin(Math.PI * u) * 0.18);
      break;
    case 'jump': {
      const flight = Math.max(0, Math.min(1, (u - 0.15) / 0.7));
      pose.root[1] = 0.98 + Math.sin(Math.PI * flight) * 0.65 - Math.sin(Math.PI * u) ** 8 * 0.12;
      set(pose, 'LeftUpperLeg', 0, -Math.sin(Math.PI * flight) * 0.65, 0);
      set(pose, 'RightUpperLeg', 0, -Math.sin(Math.PI * flight) * 0.65, 0);
      set(pose, 'LeftLowerLeg', 0, Math.sin(Math.PI * flight) * 1.1, 0);
      set(pose, 'RightLowerLeg', 0, Math.sin(Math.PI * flight) * 1.1, 0);
      break;
    }
    case 'bow':
      set(pose, 'Spine', 0, Math.sin(Math.PI * u) * 0.35, 0);
      set(pose, 'Chest', 0, Math.sin(Math.PI * u) * 0.55, 0);
      set(pose, 'Head', 0, Math.sin(Math.PI * u) * 0.18, 0);
      break;
    case 'triumph':
      pose.root[1] = 0.98 + Math.abs(Math.sin(angle)) * 0.025;
      set(pose, 'LeftUpperArm', -2.65, -0.15, 0.2);
      set(pose, 'RightUpperArm', 2.65, -0.15, -0.2);
      set(pose, 'LeftLowerArm', -0.2, -0.25, 0);
      set(pose, 'RightLowerArm', 0.2, -0.25, 0);
      break;
  }
  return pose;
}

/** Add timed gesture recipes with zero-valued edges, making overlays safe over locomotion. */
export function applyGestureOverlays(
  base: ProceduralPose,
  timeSec: number,
  stride: number,
  seed: number,
  gestures: readonly GestureOverlay[],
): ProceduralPose {
  for (const gesture of gestures) {
    const local = timeSec - gesture.atSec;
    if (local <= 0 || local >= gesture.durationSec) continue;
    const envelope = Math.sin(Math.PI * (local / gesture.durationSec)) ** 2 * gesture.weight;
    const info = motionPreset(gesture.preset);
    const cadence = info.defaultCadence;
    const overlay = evaluateMotionPreset(info.name, local, gesture.durationSec, stride, cadence, seed);
    add(base, overlay, envelope);
  }
  return base;
}
