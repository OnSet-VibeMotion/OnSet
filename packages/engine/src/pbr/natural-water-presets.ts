/**
 * Deterministic offline water, sky, and waterline-cutaway presets.
 * Clean-room Apache-2.0 attribution: voyager-so/three-waterworks (no upstream source).
 * The numeric kernel matches assets/runtime/stage/water-surface.js.
 */
import { WATER_PRESETS } from './natural-water-catalog';

export const WATER_PRESET_IDS = ['tropical', 'atlantic', 'storm', 'sunset', 'lake'] as const;
export type WaterPresetId = (typeof WATER_PRESET_IDS)[number];
export const WATER_BODY_KINDS = ['ocean', 'coast', 'river', 'pool'] as const;
export type WaterBodyKind = (typeof WATER_BODY_KINDS)[number];
export const WATER_RUNTIME_MODULE = 'assets/runtime/stage/water-surface.js';

export interface WaterBodySpec {
  amplitude: number;
  wavelength: number;
  steepness: number;
  speed: number;
  angleDeg: number;
  foam: number;
}
export interface WaterSky {
  zenith: string;
  horizon: string;
  sun: string;
  elevationDeg: number;
  azimuthDeg: number;
  turbidity: number;
}
export interface WaterLighting {
  key: number;
  fill: number;
  ibl: number;
  ambient: string;
}
export interface WaterCutaway {
  waterlineSoftness: number;
  aboveRoughness: number;
  belowRoughness: number;
  meniscus: number;
  absorptionTint: string;
  depthFade: number;
}
export interface WaterPreset {
  id: WaterPresetId;
  seed: number;
  sky: WaterSky;
  lighting: WaterLighting;
  absorption: readonly [number, number, number];
  caustics: { scale: number; intensity: number; speed: number };
  godrays: { density: number; intensity: number };
  fresnelF0: number;
  underwaterFog: string;
  cutaway: WaterCutaway;
  bodies: Record<WaterBodyKind, WaterBodySpec>;
}
export interface WaveSample {
  height: number;
  normal: [number, number, number];
  foam: number;
  displacement: [number, number, number];
}
export interface UnderwaterSample {
  depth: number;
  transmittance: [number, number, number];
  causticIntensity: number;
  godrayIntensity: number;
  fogColor: string;
}
export interface WaterValidation {
  valid: boolean;
  errors: string[];
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const PRESETS = WATER_PRESETS;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}
export function getWaterPreset(id: WaterPresetId): WaterPreset {
  const found = PRESETS[id];
  if (!found) throw new Error(`未知水体预设：${id}。可选：${WATER_PRESET_IDS.join(', ')}`);
  return found;
}
export function listWaterPresets(): readonly WaterPreset[] {
  return WATER_PRESET_IDS.map((id) => PRESETS[id]);
}
function expandWaves(spec: WaterBodySpec): WaterBodySpec[] {
  return [
    spec,
    {
      amplitude: spec.amplitude * 0.46,
      wavelength: Math.max(0.25, spec.wavelength * 0.55),
      steepness: spec.steepness * 0.72,
      speed: spec.speed * 1.27,
      angleDeg: spec.angleDeg + 67,
      foam: spec.foam,
    },
  ];
}
export function sampleWaveDisplacement(
  id: WaterPresetId,
  bodyKind: WaterBodyKind,
  x: number,
  z: number,
  time: number,
): WaveSample {
  const spec = getWaterPreset(id).bodies[bodyKind];
  if (!spec) throw new Error(`未知水体：${bodyKind}。可选：${WATER_BODY_KINDS.join(', ')}`);
  let height = 0;
  let dx = 0;
  let dz = 0;
  for (const wave of expandWaves(spec)) {
    const rad = (wave.angleDeg * Math.PI) / 180;
    const dirX = Math.cos(rad);
    const dirZ = Math.sin(rad);
    const k = (Math.PI * 2) / wave.wavelength;
    const phase = k * (dirX * x + dirZ * z) - wave.speed * time;
    height += wave.amplitude * Math.sin(phase);
    const steep = wave.steepness * wave.amplitude * k;
    const c = Math.cos(phase);
    dx += dirX * steep * c;
    dz += dirZ * steep * c;
  }
  const len = Math.hypot(-dx, 1, -dz) || 1;
  const normal: [number, number, number] = [-dx / len, 1 / len, -dz / len];
  const foam = clamp01(spec.foam * 0.4 + (1 - normal[1]) * (1.5 + spec.foam * 4));
  return { height, normal, foam, displacement: [dx, height, dz] };
}
export function sampleUnderwater(id: WaterPresetId, depth: number, x = 0, z = 0, time = 0): UnderwaterSample {
  const preset = getWaterPreset(id);
  const d = Math.max(0, Number.isFinite(depth) ? depth : 0);
  const a = preset.absorption;
  const c = preset.caustics;
  const pattern =
    0.5 + 0.5 * Math.sin(c.scale * x + c.speed * time) * Math.sin(c.scale * z * 1.37 - c.speed * time * 0.8);
  return {
    depth: d,
    transmittance: [Math.exp(-a[0] * d), Math.exp(-a[1] * d), Math.exp(-a[2] * d)],
    causticIntensity: clamp01(pattern) * c.intensity * Math.exp(-d * 0.08),
    godrayIntensity: preset.godrays.intensity * Math.exp(-d * preset.godrays.density),
    fogColor: preset.underwaterFog,
  };
}
export function waterCutawayUniforms(id: WaterPresetId) {
  const item = getWaterPreset(id);
  return {
    preset: item.id,
    fresnelF0: item.fresnelF0,
    waterlineSoftness: item.cutaway.waterlineSoftness,
    aboveRoughness: item.cutaway.aboveRoughness,
    belowRoughness: item.cutaway.belowRoughness,
    meniscus: item.cutaway.meniscus,
    absorptionTint: item.cutaway.absorptionTint,
    depthFade: item.cutaway.depthFade,
    absorption: [...item.absorption] as [number, number, number],
    underwaterFog: item.underwaterFog,
  };
}
function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
function inRange(value: unknown, lo: number, hi: number): boolean {
  return finite(value) && value >= lo && value <= hi;
}
export function validateWaterPreset(raw: unknown): WaterValidation {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object') return { valid: false, errors: ['水体预设必须是对象'] };
  const item = raw as Record<string, any>;
  if (!(WATER_PRESET_IDS as readonly string[]).includes(item.id))
    errors.push(`id 必须是 ${WATER_PRESET_IDS.join(', ')}`);
  const sky = item.sky ?? {};
  for (const key of ['zenith', 'horizon', 'sun'])
    if (!HEX.test(String(sky[key] ?? ''))) errors.push(`sky.${key} 必须是 #rrggbb`);
  if (!inRange(sky.elevationDeg, -90, 90)) errors.push('sky.elevationDeg 必须在 -90..90');
  if (!finite(sky.azimuthDeg)) errors.push('sky.azimuthDeg 必须是有限数字');
  if (!finite(sky.turbidity) || sky.turbidity < 0) errors.push('sky.turbidity 必须是非负数');
  const lighting = item.lighting ?? {};
  for (const key of ['key', 'fill', 'ibl'])
    if (!finite(lighting[key]) || lighting[key] < 0) errors.push(`lighting.${key} 必须是非负数`);
  if (!HEX.test(String(lighting.ambient ?? ''))) errors.push('lighting.ambient 必须是 #rrggbb');
  if (
    !Array.isArray(item.absorption) ||
    item.absorption.length !== 3 ||
    item.absorption.some((v: unknown) => !finite(v) || v < 0)
  ) {
    errors.push('absorption 必须是 3 个非负数');
  }
  const caustics = item.caustics ?? {};
  if (!finite(caustics.scale) || caustics.scale <= 0) errors.push('caustics.scale 必须为正');
  if (!inRange(caustics.intensity, 0, 1)) errors.push('caustics.intensity 必须在 0..1');
  if (!finite(caustics.speed) || caustics.speed < 0) errors.push('caustics.speed 必须是非负数');
  const godrays = item.godrays ?? {};
  if (!finite(godrays.density) || godrays.density < 0) errors.push('godrays.density 必须是非负数');
  if (!finite(godrays.intensity) || godrays.intensity < 0) errors.push('godrays.intensity 必须是非负数');
  if (!inRange(item.fresnelF0, 0, 1)) errors.push('fresnelF0 必须在 0..1');
  if (!HEX.test(String(item.underwaterFog ?? ''))) errors.push('underwaterFog 必须是 #rrggbb');
  const cutaway = item.cutaway ?? {};
  if (!finite(cutaway.waterlineSoftness) || cutaway.waterlineSoftness <= 0)
    errors.push('cutaway.waterlineSoftness 必须为正');
  if (!inRange(cutaway.aboveRoughness, 0, 1) || !inRange(cutaway.belowRoughness, 0, 1))
    errors.push('cutaway 粗糙度必须在 0..1');
  if (!finite(cutaway.meniscus) || cutaway.meniscus < 0) errors.push('cutaway.meniscus 必须是非负数');
  if (!finite(cutaway.depthFade) || cutaway.depthFade <= 0) errors.push('cutaway.depthFade 必须为正');
  if (!HEX.test(String(cutaway.absorptionTint ?? ''))) errors.push('cutaway.absorptionTint 必须是 #rrggbb');
  for (const kind of WATER_BODY_KINDS) {
    const spec = item.bodies?.[kind];
    if (!spec) {
      errors.push(`缺少水体 ${kind}`);
      continue;
    }
    if (!finite(spec.amplitude) || spec.amplitude < 0) errors.push(`${kind}.amplitude 必须是非负数`);
    if (!finite(spec.wavelength) || spec.wavelength <= 0.05) errors.push(`${kind}.wavelength 必须大于 0.05`);
    if (!inRange(spec.steepness, 0, 1)) errors.push(`${kind}.steepness 必须在 0..1`);
    if (!finite(spec.speed) || spec.speed < 0) errors.push(`${kind}.speed 必须是非负数`);
    if (!finite(spec.angleDeg)) errors.push(`${kind}.angleDeg 必须是有限数字`);
    if (!inRange(spec.foam, 0, 1)) errors.push(`${kind}.foam 必须在 0..1`);
  }
  return { valid: errors.length === 0, errors };
}
export function validateWaterCatalog(): WaterValidation {
  const errors: string[] = [];
  for (const id of WATER_PRESET_IDS) {
    const result = validateWaterPreset(PRESETS[id]);
    for (const error of result.errors) errors.push(`${id}: ${error}`);
  }
  return { valid: errors.length === 0, errors };
}
