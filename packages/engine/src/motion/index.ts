// Package motion：确定性程序人形动作、标准 BVH 与兼容骨骼映射。
// Clean-room inspiration: Ajian-Motion/ajian-motion (MIT), https://github.com/Ajian-Motion/ajian-motion.
// No upstream source code or motion assets are copied.
export { parseBVH, serializeBVH } from './bvh';
export { applyGestureOverlays, evaluateMotionPreset } from './evaluate';
export { generateMotionClip } from './generate';
export { parseMotionClip, serializeMotionClip } from './json';
export { listMotionPresets, MotionPresetNames, MotionPresets, motionPreset } from './presets';
export {
  canonicalHumanoidBoneName,
  createHumanoidBones,
  HipsChannels,
  type HumanoidBoneName,
  HumanoidBoneNames,
  HumanoidChannels,
  humanoidBoneAliases,
} from './skeleton';
export type {
  BvhChannel,
  GenerateMotionOptions,
  GestureOverlay,
  MotionBone,
  MotionClip,
  MotionFrame,
  MotionPose,
  MotionPresetInfo,
  ProceduralPose,
  Vec3,
} from './types';
export { sampleMotionClip, validateMotionClip } from './validate';
