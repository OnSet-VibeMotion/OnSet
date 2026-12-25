/** Standard 21-bone humanoid, with Three.js, Mixamo, Rigify, and VRM-compatible names. */
import type { BvhChannel, MotionBone, Vec3 } from './types';

export const HumanoidBoneNames = [
  'Hips',
  'Spine',
  'Chest',
  'Neck',
  'Head',
  'LeftShoulder',
  'LeftUpperArm',
  'LeftLowerArm',
  'LeftHand',
  'RightShoulder',
  'RightUpperArm',
  'RightLowerArm',
  'RightHand',
  'LeftUpperLeg',
  'LeftLowerLeg',
  'LeftFoot',
  'LeftToe',
  'RightUpperLeg',
  'RightLowerLeg',
  'RightFoot',
  'RightToe',
] as const;

export type HumanoidBoneName = (typeof HumanoidBoneNames)[number];
export const HumanoidChannels: BvhChannel[] = ['Zrotation', 'Xrotation', 'Yrotation'];
export const HipsChannels: BvhChannel[] = ['Xposition', 'Yposition', 'Zposition', ...HumanoidChannels];

const definitions: Record<HumanoidBoneName, { parent: string | null; offset: Vec3 }> = {
  Hips: { parent: null, offset: [0, 0, 0] },
  Spine: { parent: 'Hips', offset: [0, 0.12, 0] },
  Chest: { parent: 'Spine', offset: [0, 0.18, 0] },
  Neck: { parent: 'Chest', offset: [0, 0.18, 0] },
  Head: { parent: 'Neck', offset: [0, 0.1, 0] },
  LeftShoulder: { parent: 'Chest', offset: [0.06, 0.14, 0] },
  LeftUpperArm: { parent: 'LeftShoulder', offset: [0.16, 0, 0] },
  LeftLowerArm: { parent: 'LeftUpperArm', offset: [0.26, 0, 0] },
  LeftHand: { parent: 'LeftLowerArm', offset: [0.22, 0, 0] },
  RightShoulder: { parent: 'Chest', offset: [-0.06, 0.14, 0] },
  RightUpperArm: { parent: 'RightShoulder', offset: [-0.16, 0, 0] },
  RightLowerArm: { parent: 'RightUpperArm', offset: [-0.26, 0, 0] },
  RightHand: { parent: 'RightLowerArm', offset: [-0.22, 0, 0] },
  LeftUpperLeg: { parent: 'Hips', offset: [0.1, -0.08, 0] },
  LeftLowerLeg: { parent: 'LeftUpperLeg', offset: [0, -0.42, 0] },
  LeftFoot: { parent: 'LeftLowerLeg', offset: [0, -0.4, 0] },
  LeftToe: { parent: 'LeftFoot', offset: [0, -0.08, 0.14] },
  RightUpperLeg: { parent: 'Hips', offset: [-0.1, -0.08, 0] },
  RightLowerLeg: { parent: 'RightUpperLeg', offset: [0, -0.42, 0] },
  RightFoot: { parent: 'RightLowerLeg', offset: [0, -0.4, 0] },
  RightToe: { parent: 'RightFoot', offset: [0, -0.08, 0.14] },
};

export function createHumanoidBones(): MotionBone[] {
  return HumanoidBoneNames.map((name) => ({
    name,
    parent: definitions[name].parent,
    offset: [...definitions[name].offset],
    channels: [...(name === 'Hips' ? HipsChannels : HumanoidChannels)],
  }));
}

const vrmNames: Partial<Record<HumanoidBoneName, string>> = {
  Hips: 'hips',
  Spine: 'spine',
  Chest: 'chest',
  Neck: 'neck',
  Head: 'head',
  LeftShoulder: 'leftShoulder',
  LeftUpperArm: 'leftUpperArm',
  LeftLowerArm: 'leftLowerArm',
  LeftHand: 'leftHand',
  RightShoulder: 'rightShoulder',
  RightUpperArm: 'rightUpperArm',
  RightLowerArm: 'rightLowerArm',
  RightHand: 'rightHand',
  LeftUpperLeg: 'leftUpperLeg',
  LeftLowerLeg: 'leftLowerLeg',
  LeftFoot: 'leftFoot',
  LeftToe: 'leftToes',
  RightUpperLeg: 'rightUpperLeg',
  RightLowerLeg: 'rightLowerLeg',
  RightFoot: 'rightFoot',
  RightToe: 'rightToes',
};

const rigifyNames: Partial<Record<HumanoidBoneName, string>> = {
  Hips: 'pelvis',
  Spine: 'spine',
  Chest: 'spine.003',
  Neck: 'neck',
  Head: 'head',
  LeftShoulder: 'shoulder.L',
  LeftUpperArm: 'upper_arm.L',
  LeftLowerArm: 'forearm.L',
  LeftHand: 'hand.L',
  RightShoulder: 'shoulder.R',
  RightUpperArm: 'upper_arm.R',
  RightLowerArm: 'forearm.R',
  RightHand: 'hand.R',
  LeftUpperLeg: 'thigh.L',
  LeftLowerLeg: 'shin.L',
  LeftFoot: 'foot.L',
  LeftToe: 'toe.L',
  RightUpperLeg: 'thigh.R',
  RightLowerLeg: 'shin.R',
  RightFoot: 'foot.R',
  RightToe: 'toe.R',
};

const aliases = new Map<string, HumanoidBoneName>();
function addAlias(alias: string, canonical: HumanoidBoneName): void {
  aliases.set(alias.toLowerCase().replace(/[\s:_-]/g, ''), canonical);
}
for (const name of HumanoidBoneNames) {
  addAlias(name, name);
  addAlias(`mixamorig:${name}`, name);
  addAlias(`mixamorig${name}`, name);
  const vrm = vrmNames[name];
  const rigify = rigifyNames[name];
  if (vrm) addAlias(vrm, name);
  if (rigify) addAlias(rigify, name);
}

/** Resolve a common skeleton bone name to its canonical humanoid name. */
export function canonicalHumanoidBoneName(name: string): HumanoidBoneName | null {
  return aliases.get(name.toLowerCase().replace(/[\s:_-]/g, '')) ?? null;
}

export function humanoidBoneAliases(name: HumanoidBoneName): string[] {
  return [name, `mixamorig:${name}`, vrmNames[name]!, rigifyNames[name]!];
}
