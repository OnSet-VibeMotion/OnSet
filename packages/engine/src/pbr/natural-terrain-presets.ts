/**
 * Deterministic offline natural-ground presets.
 * Clean-room Apache-2.0 attribution: maxliebscher/GroundsJS (no upstream source).
 * The numeric kernel matches assets/runtime/stage/terrain-surface.js.
 */
export const TERRAIN_SURFACE_IDS = [
  'snow',
  'mud',
  'moss',
  'sand',
  'flagstone',
  'cracked_earth',
  'forest_leaves',
  'wet_asphalt',
] as const;
export type TerrainSurfaceId = (typeof TERRAIN_SURFACE_IDS)[number];
export type TerrainShape = 'soft' | 'bowl' | 'mound' | 'ripple' | 'plate' | 'crack' | 'litter' | 'aggregate';
export const TERRAIN_RUNTIME_MODULE = 'assets/runtime/stage/terrain-surface.js';
export const TERRAIN_MAX_DENT = 0.35;

export interface TerrainProfile {
  id: TerrainSurfaceId;
  seed: number;
  amplitude: number;
  frequency: number;
  octaves: number;
  shape: TerrainShape;
  cell: number;
  wetness: number;
  wetnessGain: number;
  wear: number;
  wearGain: number;
}

export interface TerrainSurfaceOptions {
  originX?: number;
  originZ?: number;
  size?: number;
  resolution?: number;
}

export interface TerrainStamp {
  kind: 'foot' | 'tire';
  x: number;
  z: number;
  yaw?: number;
  radius: number;
  depth: number;
  length?: number;
  width?: number;
}

export interface TerrainSample {
  height: number;
  normal: [number, number, number];
  wetness: number;
  wear: number;
}

export interface TerrainSurface {
  id: TerrainSurfaceId;
  resolution: number;
  originX: number;
  originZ: number;
  size: number;
  displacement: Float32Array;
  wearAdd: Float32Array;
  sampleHeight(x: number, z: number): number;
  sampleNormal(x: number, z: number): [number, number, number];
  sampleWetness(x: number, z: number): number;
  sampleWear(x: number, z: number): number;
  sample(x: number, z: number): TerrainSample;
  stamp(mark: TerrainStamp): void;
}

function profile(
  id: TerrainSurfaceId,
  seed: number,
  amplitude: number,
  frequency: number,
  octaves: number,
  shape: TerrainShape,
  cell: number,
  wetness: number,
  wetnessGain: number,
  wear: number,
  wearGain: number,
): TerrainProfile {
  return Object.freeze({ id, seed, amplitude, frequency, octaves, shape, cell, wetness, wetnessGain, wear, wearGain });
}

const PROFILES: Record<TerrainSurfaceId, TerrainProfile> = Object.freeze({
  snow: profile('snow', 11, 0.18, 0.07, 4, 'soft', 0, 0.08, 0.15, 0.04, 0.05),
  mud: profile('mud', 23, 0.22, 0.18, 3, 'bowl', 0, 0.72, 0.25, 0.35, 0.2),
  moss: profile('moss', 37, 0.12, 0.42, 4, 'mound', 0, 0.55, 0.2, 0.12, 0.08),
  sand: profile('sand', 41, 0.16, 0.11, 3, 'ripple', 0, 0.06, 0.1, 0.22, 0.18),
  flagstone: profile('flagstone', 53, 0.045, 0.2, 2, 'plate', 1.15, 0.14, 0.2, 0.48, 0.25),
  cracked_earth: profile('cracked_earth', 67, 0.06, 0.16, 2, 'crack', 1.4, 0.02, 0.05, 0.7, 0.2),
  forest_leaves: profile('forest_leaves', 79, 0.09, 0.85, 3, 'litter', 0.35, 0.28, 0.22, 0.4, 0.15),
  wet_asphalt: profile('wet_asphalt', 89, 0.012, 1.6, 2, 'aggregate', 0, 0.84, 0.12, 0.62, 0.2),
});

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}
function hash2(ix: number, iz: number, seed: number): number {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iz | 0, 668265263) ^ Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function valueNoise(x: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx);
  const sz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz, seed);
  const b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed);
  const d = hash2(ix + 1, iz + 1, seed);
  return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz;
}
function fbm(x: number, z: number, seed: number, octaves: number): number {
  let sum = 0;
  let amplitude = 0.5;
  let norm = 0;
  let frequency = 1;
  for (let octave = 0; octave < octaves; octave++) {
    sum += valueNoise(x * frequency, z * frequency, (seed + octave * 1013) | 0) * amplitude;
    norm += amplitude;
    amplitude *= 0.5;
    frequency *= 2;
  }
  return norm === 0 ? 0 : sum / norm;
}
function plateHeight(surface: TerrainProfile, x: number, z: number, centered: number): number {
  const cell = surface.cell > 0 ? surface.cell : 1;
  const cx = Math.floor(x / cell);
  const cz = Math.floor(z / cell);
  const fx = x / cell - cx;
  const fz = z / cell - cz;
  const edge = Math.min(fx, fz, 1 - fx, 1 - fz);
  const plate = (hash2(cx, cz, surface.seed) - 0.5) * 0.8;
  const grout = edge < 0.06 ? (0.06 - edge) / 0.06 : 0;
  let height = plate * (1 - grout) - grout * 0.9 + centered * 0.08;
  if (surface.shape === 'crack' && edge < 0.045 && hash2(cx + 19, cz - 7, surface.seed + 3) > 0.35) height -= 0.85;
  return height;
}
function shapeOffset(surface: TerrainProfile, x: number, z: number, n: number): number {
  const centered = n * 2 - 1;
  if (surface.shape === 'soft') return centered * 0.65 + Math.sin(x * 0.15) * Math.cos(z * 0.12) * 0.35;
  if (surface.shape === 'bowl') return centered * 0.4 - Math.max(0, 0.42 - n) * 1.4;
  if (surface.shape === 'mound') return Math.abs(centered) * 0.8 + (n - 0.35);
  if (surface.shape === 'ripple') return centered * 0.45 + Math.sin(x * 1.7 + n * 2) * Math.cos(z * 1.3) * 0.55;
  if (surface.shape === 'plate' || surface.shape === 'crack') return plateHeight(surface, x, z, centered);
  if (surface.shape === 'litter') {
    const cell = surface.cell > 0 ? surface.cell : 0.35;
    const leaf = hash2(Math.floor(x / cell), Math.floor(z / cell), surface.seed + 9);
    return centered * 0.5 + (leaf > 0.72 ? (leaf - 0.72) * 2.2 : 0);
  }
  return centered * 0.7 + (Math.abs(Math.sin(x * 3.1)) < 0.08 ? -0.35 : 0);
}
function proceduralHeight(surface: TerrainProfile, x: number, z: number): number {
  const n = fbm(x * surface.frequency, z * surface.frequency, surface.seed, surface.octaves);
  return surface.amplitude * shapeOffset(surface, x, z, n);
}
function sampleGrid(
  buffer: Float32Array,
  resolution: number,
  originX: number,
  originZ: number,
  size: number,
  x: number,
  z: number,
): number {
  const u = ((x - originX) / size) * (resolution - 1);
  const v = ((z - originZ) / size) * (resolution - 1);
  if (u < 0 || v < 0 || u > resolution - 1 || v > resolution - 1) return 0;
  const x0 = Math.floor(u);
  const z0 = Math.floor(v);
  const x1 = Math.min(x0 + 1, resolution - 1);
  const z1 = Math.min(z0 + 1, resolution - 1);
  const tx = u - x0;
  const tz = v - z0;
  const at = (ix: number, iz: number) => buffer[iz * resolution + ix]!;
  const a = at(x0, z0);
  const b = at(x1, z0);
  const c = at(x0, z1);
  const d = at(x1, z1);
  return a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz;
}
function smoothFalloff(dist: number, radius: number): number {
  if (!(radius > 0) || dist >= radius) return 0;
  const t = 1 - dist / radius;
  return t * t * (3 - 2 * t);
}
function distanceToSegment(px: number, pz: number, x: number, z: number, yaw: number, length: number): number {
  const half = length * 0.5;
  const hx = Math.cos(yaw) * half;
  const hz = Math.sin(yaw) * half;
  const ax = x - hx;
  const az = z - hz;
  const abx = hx * 2;
  const abz = hz * 2;
  const denom = abx * abx + abz * abz;
  const t = denom === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / denom));
  const dx = px - (ax + abx * t);
  const dz = pz - (az + abz * t);
  return Math.hypot(dx, dz);
}

/** Height, normal, wetness, wear, and the shared footprint / tire-rut buffers for one preset. */
export function createTerrainSurface(id: TerrainSurfaceId, options: TerrainSurfaceOptions = {}): TerrainSurface {
  const surface = PROFILES[id];
  if (!surface) throw new Error(`未知地面预设：${id}。可选：${TERRAIN_SURFACE_IDS.join(', ')}`);
  const size = options.size ?? 16;
  const resolution = options.resolution ?? 64;
  if (!(size > 0) || !Number.isFinite(size)) throw new Error('terrain size 必须是正数');
  if (!Number.isInteger(resolution) || resolution < 2 || resolution > 512)
    throw new Error('terrain resolution 必须是 2..512 的整数');
  const originX = options.originX ?? -size / 2;
  const originZ = options.originZ ?? -size / 2;
  const displacement = new Float32Array(resolution * resolution);
  const wearAdd = new Float32Array(resolution * resolution);
  const readDisp = (x: number, z: number) => sampleGrid(displacement, resolution, originX, originZ, size, x, z);
  const sampleHeight = (x: number, z: number) => proceduralHeight(surface, x, z) + readDisp(x, z);
  const sampleNormal = (x: number, z: number): [number, number, number] => {
    const e = 0.05;
    const nx = sampleHeight(x - e, z) - sampleHeight(x + e, z);
    const ny = e * 2;
    const nz = sampleHeight(x, z - e) - sampleHeight(x, z + e);
    const len = Math.hypot(nx, ny, nz) || 1;
    return [nx / len, ny / len, nz / len];
  };
  const sampleWetness = (x: number, z: number) => {
    const e = 0.25;
    const h = proceduralHeight(surface, x, z);
    const avg =
      (proceduralHeight(surface, x + e, z) +
        proceduralHeight(surface, x - e, z) +
        proceduralHeight(surface, x, z + e) +
        proceduralHeight(surface, x, z - e)) /
      4;
    const dent = -readDisp(x, z);
    return clamp01(
      surface.wetness +
        surface.wetnessGain * Math.max(0, avg - h) * 4 +
        dent * 0.8 -
        (1 - sampleNormal(x, z)[1]) * 0.25,
    );
  };
  const sampleWear = (x: number, z: number) => {
    const n = fbm(x * 0.31, z * 0.29, surface.seed + 99, 2);
    return clamp01(
      surface.wear + surface.wearGain * (n - 0.5) * 2 + sampleGrid(wearAdd, resolution, originX, originZ, size, x, z),
    );
  };
  return {
    id,
    resolution,
    originX,
    originZ,
    size,
    displacement,
    wearAdd,
    sampleHeight,
    sampleNormal,
    sampleWetness,
    sampleWear,
    sample(x, z) {
      return {
        height: sampleHeight(x, z),
        normal: sampleNormal(x, z),
        wetness: sampleWetness(x, z),
        wear: sampleWear(x, z),
      };
    },
    stamp(mark) {
      if (mark.kind !== 'foot' && mark.kind !== 'tire') throw new Error('stamp.kind 必须是 foot 或 tire');
      if (!(mark.radius > 0) || !(mark.depth > 0)) throw new Error('stamp.radius 与 stamp.depth 必须为正数');
      const yaw = mark.yaw ?? 0;
      const length = mark.length ?? mark.radius * 2;
      const width = mark.width ?? mark.radius;
      const reach = mark.kind === 'tire' ? Math.hypot(length * 0.5, width) : mark.radius;
      const x0 = Math.max(0, Math.floor(((mark.x - reach - originX) / size) * (resolution - 1)));
      const x1 = Math.min(resolution - 1, Math.ceil(((mark.x + reach - originX) / size) * (resolution - 1)));
      const z0 = Math.max(0, Math.floor(((mark.z - reach - originZ) / size) * (resolution - 1)));
      const z1 = Math.min(resolution - 1, Math.ceil(((mark.z + reach - originZ) / size) * (resolution - 1)));
      for (let iz = z0; iz <= z1; iz++) {
        for (let ix = x0; ix <= x1; ix++) {
          const wx = originX + (ix / (resolution - 1)) * size;
          const wz = originZ + (iz / (resolution - 1)) * size;
          const dist =
            mark.kind === 'tire'
              ? distanceToSegment(wx, wz, mark.x, mark.z, yaw, length)
              : Math.hypot(wx - mark.x, wz - mark.z);
          const weight = smoothFalloff(dist, mark.kind === 'tire' ? width : mark.radius);
          if (weight <= 0) continue;
          const index = iz * resolution + ix;
          displacement[index] = Math.max(-TERRAIN_MAX_DENT, displacement[index]! - mark.depth * weight);
          wearAdd[index] = Math.min(1, wearAdd[index]! + (mark.kind === 'tire' ? 0.45 : 0.15) * weight);
        }
      }
    },
  };
}

export function listTerrainProfiles(): readonly TerrainProfile[] {
  return TERRAIN_SURFACE_IDS.map((id) => PROFILES[id]);
}
