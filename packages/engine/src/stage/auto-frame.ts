// Package stage：确定性 AI 辅助取景的纯数学核心（同一实现可在 Node 与 three.module.js 浏览器运行时执行）。
// Clean-room implementation; design informed by Apache-2.0 google/three-live PRs #456–#458
// (Copyright 2026 Google LLC; https://github.com/google/three-live/blob/main/LICENSE).
// The full-frame lens convention and vertical lens-shift semantics are attributed to those PRs.

export const FocalLengthPresets = Object.freeze({
  'wide-24mm': 24,
  'classic-35mm': 35,
  'standard-50mm': 50,
  'portrait-85mm': 85,
  'tele-135mm': 135,
});

export const AspectRatios = Object.freeze({ '16:9': 16 / 9, '3:4': 3 / 4, '9:16': 9 / 16 });

/** A finite closed world-space AABB. Arrays avoid a dependency on THREE in the solver. */
export interface FrameBounds {
  min: readonly [number, number, number];
  max: readonly [number, number, number];
}

export interface AutoFrameOptions {
  aspect?: keyof typeof AspectRatios | number;
  focal?: keyof typeof FocalLengthPresets;
  /** A custom 36×24 mm full-frame lens, in millimetres. */
  focalLengthMm?: number;
  /** Positive values raise the lens (move the subject down in frame). */
  tiltShiftY?: number;
  /** Fraction of the available frame left around the complete projected box. */
  padding?: number;
  /** Unit or non-unit vector pointing from the target towards the camera. */
  direction?: readonly [number, number, number];
}

export interface AutoFrame {
  position: [number, number, number];
  target: [number, number, number];
  fov: number;
  near: number;
  far: number;
  aspect: number;
  focal_length_mm: number;
  tilt_shift_y: number;
  distance: number;
  /** Symmetric full-frame dimensions for THREE.PerspectiveCamera.setViewOffset. */
  view_offset: { full_width: number; full_height: number; x: number; y: number };
}

function finitePoint(value: readonly number[], label: string): [number, number, number] {
  if (value.length !== 3 || !value.every(Number.isFinite)) throw new Error(`${label} 必须是三个有限数值`);
  return [value[0]!, value[1]!, value[2]!];
}

/** Normalizes a THREE.Box3-compatible object, {min,max}, or [min,max]. */
export function normalizeFrameBounds(
  bounds: FrameBounds | { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
): FrameBounds {
  const tuple = (value: unknown, label: string): [number, number, number] => {
    if (Array.isArray(value)) return finitePoint(value, label);
    if (value && typeof value === 'object') {
      const p = value as { x: number; y: number; z: number };
      return finitePoint([p.x, p.y, p.z], label);
    }
    throw new Error(`${label} 必须是三维坐标`);
  };
  const min = tuple(bounds?.min, 'bounds.min');
  const max = tuple(bounds?.max, 'bounds.max');
  for (let i = 0; i < 3; i++) if (min[i]! > max[i]!) throw new Error('bounds.min 不能大于 bounds.max');
  return { min, max };
}

function unitDirection(value: readonly [number, number, number] | undefined): [number, number, number] {
  const v = finitePoint(value ?? [0.55, 0.35, 1], 'direction');
  const len = Math.hypot(...v);
  if (len < 1e-12) throw new Error('direction 不能是零向量');
  return [v[0] / len, v[1] / len, v[2] / len];
}

function aspectValue(value: AutoFrameOptions['aspect']): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  const key = typeof value === 'string' ? value : '16:9';
  if (!Object.hasOwn(AspectRatios, key)) throw new Error(`不支持的取景画幅：${key}`);
  return AspectRatios[key as keyof typeof AspectRatios];
}

/**
 * Fits every AABB corner in a perspective frustum. The exact constraint is
 * depth >= lateral_extent / tan(fov/2) / (1-padding); no bounding-sphere
 * overestimate is used. Lens shift is an asymmetric frustum, not a camera tilt.
 */
export function computeAutoFrame(
  bounds: Parameters<typeof normalizeFrameBounds>[0],
  opts: AutoFrameOptions = {},
): AutoFrame {
  const box = normalizeFrameBounds(bounds);
  const aspect = aspectValue(opts.aspect);
  const focal = opts.focal ?? 'standard-50mm';
  if (!Object.hasOwn(FocalLengthPresets, focal)) throw new Error(`不支持的焦距预设：${focal}`);
  const mm = opts.focalLengthMm ?? FocalLengthPresets[focal];
  if (!Number.isFinite(mm) || mm <= 0) throw new Error('focalLengthMm 必须是正数');
  const fov = (2 * Math.atan(12 / mm) * 180) / Math.PI;
  const shift = opts.tiltShiftY ?? 0;
  if (!Number.isFinite(shift) || Math.abs(shift) >= 0.49) throw new Error('tiltShiftY 须在 (-0.49, 0.49) 内');
  const padding = opts.padding ?? 0.1;
  if (!Number.isFinite(padding) || padding < 0 || padding >= 1) throw new Error('padding 须在 [0, 1) 内');
  const direction = unitDirection(opts.direction);
  // Right-handed camera: right = up × backwards, up = backwards × right.
  const worldUp: [number, number, number] = [0, 1, 0];
  let right: [number, number, number] = [
    worldUp[1] * direction[2] - worldUp[2] * direction[1],
    worldUp[2] * direction[0] - worldUp[0] * direction[2],
    worldUp[0] * direction[1] - worldUp[1] * direction[0],
  ];
  // Mirror THREE.Matrix4.lookAt's parallel-up fallback exactly. Positioning along
  // the perturbed vector makes the subsequent camera.lookAt use this same basis.
  if (right[0] ** 2 + right[1] ** 2 + right[2] ** 2 === 0) {
    direction[2] += 1e-4;
    const length = Math.hypot(...direction);
    for (let i = 0; i < 3; i++) direction[i] = direction[i]! / length;
    right = [
      worldUp[1] * direction[2] - worldUp[2] * direction[1],
      worldUp[2] * direction[0] - worldUp[0] * direction[2],
      worldUp[0] * direction[1] - worldUp[1] * direction[0],
    ];
  }
  const rightLen = Math.hypot(...right);
  right = right.map((v) => v / rightLen) as [number, number, number];
  const up: [number, number, number] = [
    direction[1] * right[2] - direction[2] * right[1],
    direction[2] * right[0] - direction[0] * right[2],
    direction[0] * right[1] - direction[1] * right[0],
  ];
  const target = box.min.map((v, i) => (v + box.max[i]!) / 2) as [number, number, number];
  const tan = Math.tan((fov * Math.PI) / 360);
  const visible = 1 - padding;
  let distance = 0;
  let nearest = Infinity;
  let farthest = 0;
  for (const x of [box.min[0], box.max[0]]) {
    for (const y of [box.min[1], box.max[1]]) {
      for (const z of [box.min[2], box.max[2]]) {
        const delta: [number, number, number] = [x - target[0], y - target[1], z - target[2]];
        const cx = delta[0] * right[0] + delta[1] * right[1] + delta[2] * right[2];
        const cy = delta[0] * up[0] + delta[1] * up[1] + delta[2] * up[2];
        const back = delta[0] * direction[0] + delta[1] * direction[1] + delta[2] * direction[2];
        if (visible <= 2 * Math.abs(shift)) throw new Error('padding 与 tiltShiftY 使垂直视锥不可用');
        // THREE.setViewOffset(..., y=-shift*H) yields ndcY=cy/(tan*depth)+2*shift.
        // Keep both signed planes: an absolute value here fits the wrong side.
        distance = Math.max(
          distance,
          back + Math.abs(cx) / (tan * visible * aspect),
          back + cy / (tan * (visible + 2 * shift)),
          back - cy / (tan * (visible - 2 * shift)),
        );
        nearest = Math.min(nearest, back);
        farthest = Math.max(farthest, back);
      }
    }
  }
  // Keep a floating-point-safe margin even when a translated degenerate bound
  // loses precision while computing position - target.
  distance = Math.max(
    distance,
    farthest + Math.max(1e-4, Math.hypot(...box.max.map((v, i) => v - box.min[i]!)) * 1e-5),
  );
  const near = Math.max(1e-6, (distance - farthest) / 2);
  const far = Math.max(near * 2, distance - nearest + Math.max(1e-4, near));
  const position = target.map((v, i) => v + direction[i]! * distance) as [number, number, number];
  return {
    position,
    target,
    fov,
    near,
    far,
    aspect,
    focal_length_mm: mm,
    tilt_shift_y: shift,
    distance,
    view_offset: { full_width: 1024 * aspect, full_height: 1024, x: 0, y: -shift * 1024 },
  };
}
