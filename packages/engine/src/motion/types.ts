/**
 * Clean-room deterministic humanoid motion inspired by Ajian-Motion/ajian-motion (MIT).
 * Upstream: https://github.com/Ajian-Motion/ajian-motion
 * No upstream source code or motion assets are copied into this module.
 */

export type Vec3 = [number, number, number];

export const BvhChannels = ['Xposition', 'Yposition', 'Zposition', 'Xrotation', 'Yrotation', 'Zrotation'] as const;
export type BvhChannel = (typeof BvhChannels)[number];

export interface MotionBone {
  name: string;
  parent: string | null;
  offset: Vec3;
  channels: BvhChannel[];
}

export interface MotionFrame {
  /** Seconds from the clip start. Frames are evenly spaced at the clip fps. */
  time_sec: number;
  /** Positions are world units; rotations are radians, ordered by each bone's channels. */
  values: number[];
}

export interface GestureOverlay {
  atSec: number;
  durationSec: number;
  preset: string;
  weight: number;
}

export interface MotionClip {
  schema: 1;
  preset: string;
  duration_sec: number;
  fps: number;
  stride: number;
  cadence: number;
  seed: number;
  gestures: GestureOverlay[];
  bones: MotionBone[];
  frames: MotionFrame[];
}

export interface GenerateMotionOptions {
  preset: string;
  durationSec: number;
  fps?: number;
  stride?: number;
  /** Locomotion cycles per second. Zero selects the preset's default. */
  cadence?: number;
  seed?: number;
  gestures?: readonly GestureOverlay[];
}

export interface MotionPresetInfo {
  name: string;
  summary: string;
  defaultCadence: number;
  locomotion: boolean;
}

export interface ProceduralPose {
  root: Vec3;
  /** Radians in canonical Z-X-Y BVH channel order for every standard bone. */
  rotations: number[][];
}

export interface MotionPose {
  timeSec: number;
  values: number[];
  rootPosition: Vec3;
  boneRotations: Record<string, Vec3>;
}
