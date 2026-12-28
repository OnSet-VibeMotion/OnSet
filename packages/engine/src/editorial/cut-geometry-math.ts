// Math, coordinate-axis, and frustum-projection helpers for cut-seam geometry preflight.
// Inspired by NVIDIA NVlabs/nanolize (Apache-2.0).

export type Vec3 = [number, number, number];
export type Box3 = [Vec3, Vec3];

export interface MustSeeProjection {
  frameShare: number;
  inside: number;
}

export type Rec = Record<string, unknown>;

export interface AxisDef {
  origin: Vec3;
  dir: Vec3 | null;
  of: string;
  size: number;
}

export interface ShotGeo {
  cam: Vec3;
  subject: Vec3;
  distance: number;
  forward: Vec3;
  right: Vec3;
  camUp: Vec3;
  worldUp: Vec3;
  tx: number;
  ty: number;
  width: number;
  fovDeg: number;
  sweepDeg: number;
}

const BoxEdges: readonly [number, number][] = [
  [0, 1],
  [1, 3],
  [3, 2],
  [2, 0],
  [4, 5],
  [5, 7],
  [7, 6],
  [6, 4],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
];

export const rec = (v: unknown): Rec => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
export const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v)
    ? v
    : typeof v === 'string' && v.trim() && Number.isFinite(Number(v))
      ? Number(v)
      : undefined;
export const txt = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
export const round = (v: number, digits = 3): number => Number(v.toFixed(digits));
export const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const len = (a: Vec3): number => Math.sqrt(dot(a, a));
export const unit = (a: Vec3): Vec3 | null => {
  const n = len(a);
  return n > 1e-12 ? [a[0] / n, a[1] / n, a[2] / n] : null;
};
export const angleDeg = (a: Vec3, b: Vec3): number | null => {
  const ua = unit(a);
  const ub = unit(b);
  return ua && ub ? (Math.acos(Math.max(-1, Math.min(1, dot(ua, ub)))) * 180) / Math.PI : null;
};

export function parseVec3(v: unknown): Vec3 | null {
  if (!Array.isArray(v) || v.length !== 3) return null;
  if (!v.every((x) => typeof x === 'number' && Number.isFinite(x))) return null;
  return [v[0], v[1], v[2]];
}

export function parseBox3(v: unknown): Box3 | null {
  let a: Vec3 | null = null;
  let b: Vec3 | null = null;
  if (Array.isArray(v) && v.length === 2) {
    a = parseVec3(v[0]);
    b = parseVec3(v[1]);
  } else {
    const obj = rec(v);
    a = parseVec3(obj.min);
    b = parseVec3(obj.max);
  }
  if (!a || !b) return null;
  return [
    [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])],
    [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])],
  ];
}

export function parseAspect(root: Rec, storyboard: Rec): number {
  for (const src of [root, storyboard]) {
    const direct = txt(src.aspectRatio) ?? txt(src.aspect_ratio) ?? txt(src.ratio);
    if (direct) {
      const m = /^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/.exec(direct);
      if (m && Number(m[2]) > 0) return Number(m[1]) / Number(m[2]);
    }
    const res = src.resolution;
    if (Array.isArray(res) && res.length === 2 && num(res[0]) && num(res[1]) && num(res[1])! > 0) {
      return num(res[0])! / num(res[1])!;
    }
    const c = rec(src.canvas);
    const w = num(c.width) ?? num(c.width_px) ?? num(c.widthPx) ?? num(src.width) ?? num(src.width_px);
    const h = num(c.height) ?? num(c.height_px) ?? num(c.heightPx) ?? num(src.height) ?? num(src.height_px);
    if (w && h && w > 0 && h > 0) return w / h;
  }
  return 16 / 9;
}

export function resolveWorldUp(
  rawShot: Rec,
  camObj: Rec,
  root: Rec,
  optAxis?: 'y' | 'z',
): { axis: 'y' | 'z'; vec: Vec3 } {
  if (optAxis) return { axis: optAxis, vec: optAxis === 'z' ? [0, 0, 1] : [0, 1, 0] };
  const declared = (txt(root.upAxis) ?? txt(root.coordinate_system) ?? '').toLowerCase();
  if (declared === 'z' || declared === 'z-up') return { axis: 'z', vec: [0, 0, 1] };
  if (declared === 'y' || declared === 'y-up') return { axis: 'y', vec: [0, 1, 0] };
  const up = parseVec3(camObj.up) ?? parseVec3(rawShot.up);
  if (up && Math.abs(up[2]) > Math.abs(up[1])) return { axis: 'z', vec: [0, 0, 1] };
  return { axis: 'y', vec: [0, 1, 0] };
}

export function projectBox(geo: ShotGeo, box: Box3): MustSeeProjection | null {
  const [lo, hi] = box;
  const corners: Vec3[] = [];
  for (const z of [lo[2], hi[2]]) {
    for (const y of [lo[1], hi[1]]) {
      for (const x of [lo[0], hi[0]]) corners.push([x, y, z]);
    }
  }
  const near = Math.max(1e-4, geo.distance * 1e-3);
  const toCam = (p: Vec3): Vec3 => {
    const d = sub(p, geo.cam);
    return [dot(d, geo.right), dot(d, geo.camUp), dot(d, geo.forward)];
  };
  const ndc = (pc: Vec3): [number, number] => [pc[0] / pc[2] / geo.tx, pc[1] / pc[2] / geo.ty];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let seen = false;
  for (const [i, j] of BoxEdges) {
    let a = toCam(corners[i]!);
    let b = toCam(corners[j]!);
    if (a[2] < near && b[2] < near) continue;
    if (a[2] < near || b[2] < near) {
      const t = (near - a[2]) / (b[2] - a[2]);
      const mid: Vec3 = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])];
      if (a[2] < near) a = mid;
      else b = mid;
    }
    for (const p of [ndc(a), ndc(b)]) {
      seen = true;
      minX = Math.min(minX, p[0]);
      maxX = Math.max(maxX, p[0]);
      minY = Math.min(minY, p[1]);
      maxY = Math.max(maxY, p[1]);
    }
  }
  if (!seen) return null;
  const inside =
    Math.max(0, Math.min(maxX, 1) - Math.max(minX, -1)) * Math.max(0, Math.min(maxY, 1) - Math.max(minY, -1));
  const full = Math.max((maxX - minX) * (maxY - minY), 1e-9);
  return { frameShare: round(clamp01(inside / 4), 4), inside: round(clamp01(inside / full), 3) };
}

export const horizVec = (v: Vec3, axis: 'y' | 'z'): Vec3 => (axis === 'z' ? [v[0], v[1], 0] : [v[0], 0, v[2]]);

export function parseExplicitAxis(raw: unknown, label = 'declared axis'): AxisDef | null {
  const obj = rec(raw);
  const origin = parseVec3(obj.origin);
  const dir = parseVec3(obj.dir ?? obj.direction);
  if (!origin || !dir) return null;
  return { origin, dir: unit(dir), of: txt(obj.of) ?? label, size: Infinity };
}

export function heroAxis(root: Rec, regions: Map<string, Box3>, axis: 'y' | 'z'): AxisDef | null {
  const heroId = txt(root.hero);
  if (!heroId) return null;
  for (const [id, box] of regions) {
    if (id.toLowerCase() !== heroId.toLowerCase()) continue;
    const dx = box[1][0] - box[0][0];
    const dh = axis === 'z' ? box[1][1] - box[0][1] : box[1][2] - box[0][2];
    const origin: Vec3 = [(box[0][0] + box[1][0]) / 2, (box[0][1] + box[1][1]) / 2, (box[0][2] + box[1][2]) / 2];
    const maxH = Math.max(dx, dh);
    const minH = Math.min(dx, dh);
    const dir: Vec3 | null =
      maxH >= 1.5 * Math.max(minH, 1e-9) ? (dx >= dh ? [1, 0, 0] : axis === 'z' ? [0, 1, 0] : [0, 0, 1]) : null;
    return { origin, dir, of: `hero ${id}`, size: maxH };
  }
  return null;
}

export function axisSide(cam: Vec3, origin: Vec3, dir: Vec3, worldUp: Vec3, axis: 'y' | 'z'): [number, number] {
  const v = horizVec(sub(cam, origin), axis);
  const d = horizVec(dir, axis);
  if (len(v) < 1e-9 || len(d) < 1e-9) return [0, 0];
  const s = dot(cross(d, v), worldUp);
  const rawAngle = angleDeg(v, d) ?? 0;
  return [s > 0 ? 1 : s < 0 ? -1 : 0, Math.min(rawAngle, 180 - rawAngle)];
}

export function collectRegions(root: Rec, storyboard: Rec): Map<string, Box3> {
  const out = new Map<string, Box3>();
  for (const list of [
    root.regions,
    root.actors,
    root.subjects,
    storyboard.regions,
    storyboard.actors,
    storyboard.subjects,
  ]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const obj = rec(item);
      const id = txt(obj.id);
      if (!id) continue;
      const box = parseBox3(obj.box ?? obj.bounds);
      if (box) {
        out.set(id, box);
        continue;
      }
      const pos = parseVec3(obj.position ?? obj.initial_position);
      if (pos) {
        const r = Math.max(0.01, num(obj.radius) ?? 0.05);
        out.set(id, [
          [pos[0] - r, pos[1] - r, pos[2] - r],
          [pos[0] + r, pos[1] + r, pos[2] + r],
        ]);
      }
    }
  }
  return out;
}

export function extractShotGeo(
  raw: Rec,
  aspect: number,
  sensorMm: number,
  root: Rec,
  optAxis?: 'y' | 'z',
): { geo: ShotGeo | null; upAxis: 'y' | 'z' } {
  const camObj = rec(raw.camera);
  const up = resolveWorldUp(raw, camObj, root, optAxis);
  const zone = parseBox3(raw.camera_zone ?? raw.cameraZone ?? camObj.zone);
  const cam = zone
    ? ([(zone[0][0] + zone[1][0]) / 2, (zone[0][1] + zone[1][1]) / 2, (zone[0][2] + zone[1][2]) / 2] as Vec3)
    : parseVec3(camObj.position ?? raw.cameraPosition ?? raw.camera_position ?? raw.position);
  const subject = parseVec3(raw.subject ?? camObj.target ?? raw.target);
  if (!cam || !subject) return { geo: null, upAxis: up.axis };
  const distance = len(sub(subject, cam));
  const forward = unit(sub(subject, cam));
  if (distance < 1e-9 || !forward) return { geo: null, upAxis: up.axis };
  const lensMm = num(raw.lens_mm ?? raw.lensMm ?? camObj.lens_mm ?? camObj.lensMm);
  const fovInput = num(raw.fov ?? raw.fovDeg ?? camObj.fov ?? camObj.fovDeg);
  let tx: number;
  let ty: number;
  let fovDeg: number;
  if (lensMm !== undefined && lensMm > 0) {
    tx = sensorMm / (2 * lensMm);
    ty = tx / aspect;
    fovDeg = (2 * Math.atan(ty) * 180) / Math.PI;
  } else if (fovInput !== undefined && fovInput > 0 && fovInput < 180) {
    ty = Math.tan((fovInput * Math.PI) / 360);
    tx = ty * aspect;
    fovDeg = fovInput;
  } else {
    return { geo: null, upAxis: up.axis };
  }
  const right = unit(cross(forward, up.vec)) ?? ([1, 0, 0] as Vec3);
  const camUp = unit(cross(right, forward)) ?? up.vec;
  const sweepDeg = zone ? (angleDeg(sub(zone[0], subject), sub(zone[1], subject)) ?? 0) : 0;
  return {
    upAxis: up.axis,
    geo: {
      cam,
      subject,
      distance,
      forward,
      right,
      camUp,
      worldUp: up.vec,
      tx,
      ty,
      width: 2 * distance * tx,
      fovDeg,
      sweepDeg,
    },
  };
}
