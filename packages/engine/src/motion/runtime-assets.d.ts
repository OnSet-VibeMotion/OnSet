/** Type contracts for the standalone, dependency-free browser runtimes under assets/runtime. */
declare module '*assets/runtime/motion-bvh.js' {
  export interface RuntimeBone {
    name: string;
    parent: string | null;
    offset: number[];
    channels: string[];
  }
  export interface RuntimeClip {
    bones: RuntimeBone[];
    frames: Array<{ time_sec: number; values: number[] }>;
  }
  export interface RuntimePose {
    timeSec: number;
    values: number[];
    rootPosition: number[];
    boneRotations: Record<string, number[]>;
    boneChannels: Record<string, { channels: string[]; values: number[] }>;
  }
  export const StandardBoneNames: readonly string[];
  export function canonicalBoneName(name: string): string | null;
  export function parseBVH(text: string): RuntimeClip;
  export function evaluateMotionClip(source: unknown, timeSec: number): RuntimePose;
  export function applyPoseToSkeleton(skeleton: unknown, pose: RuntimePose): number;
  export function createMotionPlayer(source: unknown): {
    clip: RuntimeClip;
    evaluate(timeSec: number): RuntimePose;
    apply(skeleton: unknown, timeSec: number): number;
  };
  export const createMotionRuntime: typeof createMotionPlayer;
}

declare module '*assets/runtime/cloth-sim.js' {
  export interface ClothRuntime {
    positions: Float64Array;
    previousPositions: Float64Array;
    pinnedVertices: number[];
    constraints: Array<{ a: number; b: number; rest: number }>;
    indices: number[];
    timeSec: number;
    fixedDeltaSec: number;
    step(deltaSec: number): Float64Array;
    reset(): Float64Array;
    setColliders(colliders: unknown[]): void;
    setPinPosition(index: number, value: readonly number[]): void;
    applyToGeometry(geometry: unknown): void;
    getPositions(): Float64Array;
  }
  export function inferPinnedVerticesFromWeights(skinWeights: unknown, options?: unknown): number[];
  export function createCloth(options?: Record<string, unknown>): ClothRuntime;
}
