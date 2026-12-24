// Browser/Node shared distribution of the deterministic stage auto-frame solver.
// Keep byte-for-byte in sync with packages/engine/src/stage/auto-frame.ts after stripping
// its TypeScript type declarations. The Vitest parity suite enforces behavior on the same
// three.module.js used by scenes. See that file for the Apache-2.0 design attribution.
export const FocalLengthPresets = Object.freeze({
  'wide-24mm': 24,
  'classic-35mm': 35,
  'standard-50mm': 50,
  'portrait-85mm': 85,
  'tele-135mm': 135,
});
export const AspectRatios = Object.freeze({ '16:9': 16 / 9, '3:4': 3 / 4, '9:16': 9 / 16 });

function finitePoint(value, label) {
  if (value.length !== 3 || !value.every(Number.isFinite)) throw new Error(`${label} 必须是三个有限数值`);
  return [value[0], value[1], value[2]];
}
export function normalizeFrameBounds(bounds) {
  const tuple = (value, label) => {
    if (Array.isArray(value)) return finitePoint(value, label);
    if (value && typeof value === 'object') return finitePoint([value.x, value.y, value.z], label);
    throw new Error(`${label} 必须是三维坐标`);
  };
  const min = tuple(bounds?.min, 'bounds.min');
  const max = tuple(bounds?.max, 'bounds.max');
  for (let i = 0; i < 3; i++) if (min[i] > max[i]) throw new Error('bounds.min 不能大于 bounds.max');
  return { min, max };
}
function unitDirection(value) {
  const v = finitePoint(value ?? [0.55, 0.35, 1], 'direction');
  const len = Math.hypot(...v);
  if (len < 1e-12) throw new Error('direction 不能是零向量');
  return [v[0] / len, v[1] / len, v[2] / len];
}
function aspectValue(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  const key = typeof value === 'string' ? value : '16:9';
  if (!Object.hasOwn(AspectRatios, key)) throw new Error(`不支持的取景画幅：${key}`);
  return AspectRatios[key];
}

export function computeAutoFrame(bounds, opts = {}) {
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
  const worldUp = [0, 1, 0];
  let right = [
    worldUp[1] * direction[2] - worldUp[2] * direction[1],
    worldUp[2] * direction[0] - worldUp[0] * direction[2],
    worldUp[0] * direction[1] - worldUp[1] * direction[0],
  ];
  if (right[0] ** 2 + right[1] ** 2 + right[2] ** 2 === 0) {
    direction[2] += 1e-4;
    const length = Math.hypot(...direction);
    for (let i = 0; i < 3; i++) direction[i] /= length;
    right = [
      worldUp[1] * direction[2] - worldUp[2] * direction[1],
      worldUp[2] * direction[0] - worldUp[0] * direction[2],
      worldUp[0] * direction[1] - worldUp[1] * direction[0],
    ];
  }
  const rightLen = Math.hypot(...right);
  right = right.map((v) => v / rightLen);
  const up = [
    direction[1] * right[2] - direction[2] * right[1],
    direction[2] * right[0] - direction[0] * right[2],
    direction[0] * right[1] - direction[1] * right[0],
  ];
  const target = box.min.map((v, i) => (v + box.max[i]) / 2);
  const tan = Math.tan((fov * Math.PI) / 360);
  const visible = 1 - padding;
  let distance = 0;
  let nearest = Infinity;
  let farthest = 0;
  for (const x of [box.min[0], box.max[0]]) {
    for (const y of [box.min[1], box.max[1]]) {
      for (const z of [box.min[2], box.max[2]]) {
        const delta = [x - target[0], y - target[1], z - target[2]];
        const cx = delta[0] * right[0] + delta[1] * right[1] + delta[2] * right[2];
        const cy = delta[0] * up[0] + delta[1] * up[1] + delta[2] * up[2];
        const back = delta[0] * direction[0] + delta[1] * direction[1] + delta[2] * direction[2];
        if (visible <= 2 * Math.abs(shift)) throw new Error('padding 与 tiltShiftY 使垂直视锥不可用');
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
  // Keep a floating-point-safe margin for translated degenerate bounds.
  distance = Math.max(distance, farthest + Math.max(1e-4, Math.hypot(...box.max.map((v, i) => v - box.min[i])) * 1e-5));
  const near = Math.max(1e-6, (distance - farthest) / 2);
  const far = Math.max(near * 2, distance - nearest + Math.max(1e-4, near));
  const position = target.map((v, i) => v + direction[i] * distance);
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
