/** Shared metric and camera types for the clean-room Stage3D reconstruction pipeline. */
export type Vec2 = [number, number];
export type Vec3 = [number, number, number];
export type Vec4 = [number, number, number, number];
export type Matrix3 = [Vec3, Vec3, Vec3];
export type ProjectionMatrix = [Vec4, Vec4, Vec4];

export interface ImageSize {
  width: number;
  height: number;
}

export function finiteTuple<T extends number[]>(value: readonly number[], length: number, label: string): T {
  if (!Array.isArray(value) || value.length !== length || value.some((item) => !Number.isFinite(item))) {
    throw new Error(`${label} 必须是 ${length} 个有限数字`);
  }
  return [...value] as T;
}

export function positiveDimension(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${label} 必须是大于零的有限数字`);
  return value;
}
