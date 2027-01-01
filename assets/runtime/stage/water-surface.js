/**
 * Deterministic offline water presets for OnSet's single three.module.js cinema runtime.
 * Clean-room Apache-2.0 attribution: voyager-so/three-waterworks (no upstream source).
 * Keep the numeric kernel in sync with packages/engine/src/pbr/natural-water-presets.ts.
 */
export const WATER_PRESET_IDS = Object.freeze(['tropical', 'atlantic', 'storm', 'sunset', 'lake']);
export const WATER_BODY_KINDS = Object.freeze(['ocean', 'coast', 'river', 'pool']);

const HEX = /^#[0-9a-fA-F]{6}$/;

function body(amplitude, wavelength, steepness, speed, angleDeg, foam) {
  return Object.freeze({ amplitude, wavelength, steepness, speed, angleDeg, foam });
}
function preset(id, seed, sky, lighting, absorption, caustics, godrays, fresnelF0, underwaterFog, cutaway, bodies) {
  return Object.freeze({
    id,
    seed,
    sky: Object.freeze(sky),
    lighting: Object.freeze(lighting),
    absorption: Object.freeze(absorption),
    caustics: Object.freeze(caustics),
    godrays: Object.freeze(godrays),
    fresnelF0,
    underwaterFog,
    cutaway: Object.freeze(cutaway),
    bodies: Object.freeze(bodies),
  });
}

const PRESETS = Object.freeze({
  tropical: preset('tropical', 101, { zenith: '#1c6fe0', horizon: '#f4e3c2', sun: '#fff3cc', elevationDeg: 64, azimuthDeg: 150, turbidity: 2.2 }, { key: 1.2, fill: 0.3, ibl: 0.9, ambient: '#9ec4de' }, [0.16, 0.045, 0.03], { scale: 1.35, intensity: 0.7, speed: 0.32 }, { density: 0.18, intensity: 0.5 }, 0.02, '#1f8f8a', { waterlineSoftness: 0.045, aboveRoughness: 0.06, belowRoughness: 0.16, meniscus: 0.012, absorptionTint: '#1f8f8a', depthFade: 2.4 }, { ocean: body(0.52, 16, 0.34, 1.05, 28, 0.24), coast: body(0.4, 8.5, 0.58, 0.92, 12, 0.66), river: body(0.07, 4.2, 0.22, 1.35, 8, 0.08), pool: body(0.012, 1.5, 0.08, 0.22, 40, 0) }),
  atlantic: preset('atlantic', 211, { zenith: '#123a86', horizon: '#c5d4e4', sun: '#f2f6fb', elevationDeg: 48, azimuthDeg: 210, turbidity: 3.4 }, { key: 0.95, fill: 0.34, ibl: 0.72, ambient: '#8eacc8' }, [0.42, 0.07, 0.04], { scale: 1.1, intensity: 0.48, speed: 0.28 }, { density: 0.24, intensity: 0.34 }, 0.02, '#0e4f73', { waterlineSoftness: 0.05, aboveRoughness: 0.08, belowRoughness: 0.2, meniscus: 0.015, absorptionTint: '#0e4f73', depthFade: 1.6 }, { ocean: body(0.85, 22, 0.4, 1.15, 40, 0.38), coast: body(0.62, 11, 0.62, 0.98, 18, 0.72), river: body(0.09, 5, 0.24, 1.2, 6, 0.1), pool: body(0.015, 1.7, 0.1, 0.24, 30, 0.02) }),
  storm: preset('storm', 307, { zenith: '#1b2433', horizon: '#6d7886', sun: '#d9dee6', elevationDeg: 18, azimuthDeg: 300, turbidity: 8.5 }, { key: 0.42, fill: 0.16, ibl: 0.28, ambient: '#6a7582' }, [0.55, 0.12, 0.08], { scale: 0.8, intensity: 0.18, speed: 0.55 }, { density: 0.55, intensity: 0.16 }, 0.025, '#1a3344', { waterlineSoftness: 0.08, aboveRoughness: 0.16, belowRoughness: 0.34, meniscus: 0.02, absorptionTint: '#1a3344', depthFade: 0.9 }, { ocean: body(1.65, 28, 0.72, 1.45, 12, 0.82), coast: body(1.2, 13, 0.8, 1.2, 4, 0.9), river: body(0.22, 6, 0.4, 1.6, 10, 0.35), pool: body(0.04, 2.2, 0.2, 0.4, 22, 0.12) }),
  sunset: preset('sunset', 409, { zenith: '#3a2a66', horizon: '#f08a5d', sun: '#ffd2a6', elevationDeg: 8, azimuthDeg: 262, turbidity: 3.1 }, { key: 0.78, fill: 0.22, ibl: 0.55, ambient: '#e0a07a' }, [0.28, 0.09, 0.05], { scale: 1.2, intensity: 0.4, speed: 0.18 }, { density: 0.2, intensity: 0.72 }, 0.02, '#b85a48', { waterlineSoftness: 0.05, aboveRoughness: 0.07, belowRoughness: 0.18, meniscus: 0.014, absorptionTint: '#c45a42', depthFade: 1.8 }, { ocean: body(0.48, 18, 0.3, 0.85, 70, 0.3), coast: body(0.36, 9, 0.5, 0.75, 54, 0.58), river: body(0.05, 4, 0.16, 0.9, 16, 0.06), pool: body(0.01, 1.4, 0.06, 0.16, 48, 0) }),
  lake: preset('lake', 503, { zenith: '#4e88c8', horizon: '#d5e6f2', sun: '#fff8ee', elevationDeg: 52, azimuthDeg: 132, turbidity: 1.8 }, { key: 1.05, fill: 0.36, ibl: 0.8, ambient: '#b7d0e4' }, [0.2, 0.05, 0.035], { scale: 1.5, intensity: 0.55, speed: 0.2 }, { density: 0.12, intensity: 0.4 }, 0.02, '#2f7d78', { waterlineSoftness: 0.035, aboveRoughness: 0.05, belowRoughness: 0.14, meniscus: 0.01, absorptionTint: '#2f7d78', depthFade: 2.8 }, { ocean: body(0.06, 8, 0.12, 0.45, 24, 0.04), coast: body(0.05, 5, 0.18, 0.4, 14, 0.12), river: body(0.03, 3.2, 0.1, 0.7, 6, 0.03), pool: body(0.006, 1.2, 0.04, 0.12, 36, 0) }),
});

function clamp01(value) {
  return Math.min(1, Math.max(0, value));
}
export function getWaterPreset(id) {
  const found = PRESETS[id];
  if (!found) throw new Error(`未知水体预设：${id}。可选：${WATER_PRESET_IDS.join(', ')}`);
  return found;
}
export function listWaterPresets() {
  return WATER_PRESET_IDS.map((id) => PRESETS[id]);
}
function expandWaves(spec) {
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
export function sampleWaveDisplacement(id, bodyKind, x, z, time) {
  const preset = getWaterPreset(id);
  const spec = preset.bodies[bodyKind];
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
  const normal = [-dx / len, 1 / len, -dz / len];
  const foam = clamp01(spec.foam * 0.4 + (1 - normal[1]) * (1.5 + spec.foam * 4));
  return { height, normal, foam, displacement: [dx, height, dz] };
}
export function sampleUnderwater(id, depth, x = 0, z = 0, time = 0) {
  const preset = getWaterPreset(id);
  const d = Math.max(0, Number.isFinite(depth) ? depth : 0);
  const a = preset.absorption;
  const c = preset.caustics;
  const pattern = 0.5 + 0.5 * Math.sin(c.scale * x + c.speed * time) * Math.sin(c.scale * z * 1.37 - c.speed * time * 0.8);
  return {
    depth: d,
    transmittance: [Math.exp(-a[0] * d), Math.exp(-a[1] * d), Math.exp(-a[2] * d)],
    causticIntensity: clamp01(pattern) * c.intensity * Math.exp(-d * 0.08),
    godrayIntensity: preset.godrays.intensity * Math.exp(-d * preset.godrays.density),
    fogColor: preset.underwaterFog,
  };
}
export function waterCutawayUniforms(id) {
  const preset = getWaterPreset(id);
  return {
    preset: preset.id,
    fresnelF0: preset.fresnelF0,
    waterlineSoftness: preset.cutaway.waterlineSoftness,
    aboveRoughness: preset.cutaway.aboveRoughness,
    belowRoughness: preset.cutaway.belowRoughness,
    meniscus: preset.cutaway.meniscus,
    absorptionTint: preset.cutaway.absorptionTint,
    depthFade: preset.cutaway.depthFade,
    absorption: [...preset.absorption],
    underwaterFog: preset.underwaterFog,
  };
}
function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}
function inRange(value, lo, hi) {
  return finite(value) && value >= lo && value <= hi;
}
export function validateWaterPreset(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object') return { valid: false, errors: ['水体预设必须是对象'] };
  if (!WATER_PRESET_IDS.includes(raw.id)) errors.push(`id 必须是 ${WATER_PRESET_IDS.join(', ')}`);
  const sky = raw.sky ?? {};
  for (const key of ['zenith', 'horizon', 'sun']) if (!HEX.test(String(sky[key] ?? ''))) errors.push(`sky.${key} 必须是 #rrggbb`);
  if (!inRange(sky.elevationDeg, -90, 90)) errors.push('sky.elevationDeg 必须在 -90..90');
  if (!finite(sky.azimuthDeg)) errors.push('sky.azimuthDeg 必须是有限数字');
  if (!finite(sky.turbidity) || sky.turbidity < 0) errors.push('sky.turbidity 必须是非负数');
  const lighting = raw.lighting ?? {};
  for (const key of ['key', 'fill', 'ibl']) if (!finite(lighting[key]) || lighting[key] < 0) errors.push(`lighting.${key} 必须是非负数`);
  if (!HEX.test(String(lighting.ambient ?? ''))) errors.push('lighting.ambient 必须是 #rrggbb');
  if (!Array.isArray(raw.absorption) || raw.absorption.length !== 3 || raw.absorption.some((v) => !finite(v) || v < 0)) errors.push('absorption 必须是 3 个非负数');
  const caustics = raw.caustics ?? {};
  if (!finite(caustics.scale) || caustics.scale <= 0) errors.push('caustics.scale 必须为正');
  if (!inRange(caustics.intensity, 0, 1)) errors.push('caustics.intensity 必须在 0..1');
  if (!finite(caustics.speed) || caustics.speed < 0) errors.push('caustics.speed 必须是非负数');
  const godrays = raw.godrays ?? {};
  if (!finite(godrays.density) || godrays.density < 0) errors.push('godrays.density 必须是非负数');
  if (!finite(godrays.intensity) || godrays.intensity < 0) errors.push('godrays.intensity 必须是非负数');
  if (!inRange(raw.fresnelF0, 0, 1)) errors.push('fresnelF0 必须在 0..1');
  if (!HEX.test(String(raw.underwaterFog ?? ''))) errors.push('underwaterFog 必须是 #rrggbb');
  const cutaway = raw.cutaway ?? {};
  if (!finite(cutaway.waterlineSoftness) || cutaway.waterlineSoftness <= 0) errors.push('cutaway.waterlineSoftness 必须为正');
  if (!inRange(cutaway.aboveRoughness, 0, 1) || !inRange(cutaway.belowRoughness, 0, 1)) errors.push('cutaway 粗糙度必须在 0..1');
  if (!finite(cutaway.meniscus) || cutaway.meniscus < 0) errors.push('cutaway.meniscus 必须是非负数');
  if (!finite(cutaway.depthFade) || cutaway.depthFade <= 0) errors.push('cutaway.depthFade 必须为正');
  if (!HEX.test(String(cutaway.absorptionTint ?? ''))) errors.push('cutaway.absorptionTint 必须是 #rrggbb');
  for (const kind of WATER_BODY_KINDS) {
    const spec = raw.bodies?.[kind];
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
export function validateWaterCatalog() {
  const errors = [];
  for (const id of WATER_PRESET_IDS) {
    const result = validateWaterPreset(PRESETS[id]);
    for (const error of result.errors) errors.push(`${id}: ${error}`);
  }
  return { valid: errors.length === 0, errors };
}
