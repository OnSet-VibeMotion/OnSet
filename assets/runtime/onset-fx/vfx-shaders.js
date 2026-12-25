/**
 * onset-fx/vfx-shaders.js — 3D 程序化特效原语的纯离线 GLSL 着色器片段组。
 *
 * 严格零重复拷贝 shader-lib 辅助函数（hash/noise/fbm/sRGB/tone-map），全部使用解析谐波与菲涅尔公式，
 * 经 Three.js `#include <colorspace_fragment>` 输出并保持 0 项 shader-ratchet 违规。
 */

export const ENERGY_RING_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const ENERGY_RING_FRAG = /* glsl */ `
  uniform vec3 uPrimary;
  uniform vec3 uSecondary;
  uniform vec3 uCore;
  uniform float uPhase;
  uniform float uIntensity;
  uniform float uSeed;
  varying vec2 vUv;
  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    float ang = atan(p.y, p.x);
    float wave = 0.5 + 0.5 * sin(ang * 6.0 - uPhase * 12.56637 + uSeed * 6.28318);
    float ringCenter = mix(0.32, 0.86, uPhase);
    float band = exp(-pow((r - ringCenter) * 11.0, 2.0));
    float inner = exp(-pow((r - ringCenter * 0.72) * 14.0, 2.0)) * 0.65;
    float env = smoothstep(0.0, 0.14, uPhase) * (1.0 - smoothstep(0.68, 1.0, uPhase));
    vec3 col = mix(uPrimary, uSecondary, wave) * (band + inner) + uCore * pow(band, 3.0) * 0.85;
    float alpha = clamp((band + inner) * env * uIntensity, 0.0, 1.0);
    gl_FragColor = vec4(col * uIntensity, alpha);
    #include <colorspace_fragment>
  }
`;

export const FROST_CRYSTAL_VERT = /* glsl */ `
  varying vec3 vNormalView;
  varying float vHeight;
  void main() {
    vHeight = clamp(position.y, 0.0, 1.0);
    vec4 mvPos = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
    vNormalView = normalize(normalMatrix * mat3(instanceMatrix) * normal);
    gl_Position = projectionMatrix * mvPos;
  }
`;

export const FROST_CRYSTAL_FRAG = /* glsl */ `
  uniform vec3 uIce;
  uniform vec3 uHighlight;
  uniform float uIntensity;
  varying vec3 vNormalView;
  varying float vHeight;
  void main() {
    float rim = pow(1.0 - clamp(abs(vNormalView.z), 0.0, 1.0), 2.2);
    vec3 col = mix(uIce, uHighlight, clamp(vHeight * 0.55 + rim * 0.65, 0.0, 1.0));
    gl_FragColor = vec4(col * uIntensity, 0.9);
    #include <colorspace_fragment>
  }
`;

export const SHOCKWAVE_GROUND_FRAG = /* glsl */ `
  uniform vec3 uColorA;
  uniform vec3 uColorB;
  uniform float uPhase;
  uniform float uIntensity;
  varying vec2 vUv;
  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    float front = mix(0.08, 0.94, uPhase);
    float trail = mix(0.02, 0.72, uPhase);
    float wave1 = exp(-pow((r - front) * 16.0, 2.0));
    float wave2 = exp(-pow((r - trail) * 10.0, 2.0)) * 0.52;
    float env = smoothstep(0.0, 0.08, uPhase) * (1.0 - smoothstep(0.55, 1.0, uPhase));
    vec3 col = mix(uColorB, uColorA, clamp(wave1, 0.0, 1.0)) * (wave1 + wave2);
    float alpha = clamp((wave1 + wave2) * env * uIntensity, 0.0, 1.0);
    gl_FragColor = vec4(col * uIntensity, alpha);
    #include <colorspace_fragment>
  }
`;

export const VOLUMETRIC_MIST_FRAG = /* glsl */ `
  uniform vec3 uColorLow;
  uniform vec3 uColorHigh;
  uniform float uPhase;
  uniform float uLayerSeed;
  uniform float uOpacity;
  varying vec2 vUv;
  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float radial = 1.0 - smoothstep(0.18, 0.96, length(p));
    float w1 = sin(p.x * 3.2 + uPhase * 6.2831853 + uLayerSeed) * cos(p.y * 2.6 - uPhase * 6.2831853);
    float w2 = sin((p.x + p.y) * 4.5 - uPhase * 6.2831853 + uLayerSeed * 1.7);
    float density = clamp(0.45 + 0.35 * w1 + 0.2 * w2, 0.0, 1.0) * radial;
    vec3 col = mix(uColorLow, uColorHigh, clamp(0.5 + 0.5 * w1, 0.0, 1.0));
    gl_FragColor = vec4(col, density * uOpacity);
    #include <colorspace_fragment>
  }
`;

export const VFX_PRIMITIVE_KINDS = Object.freeze([
  'energy-ring',
  'ember-spark',
  'frost-crystal',
  'shockwave-ground',
  'volumetric-mist',
]);

export const DEFAULT_VFX_PALETTES = Object.freeze({
  'energy-ring': ['#38bdf8', '#818cf8', '#f0f9ff'],
  'ember-spark': ['#ff5400', '#ff9f1c', '#ffe699'],
  'frost-crystal': ['#7dd3fc', '#bae6fd', '#f8fafc'],
  'shockwave-ground': ['#f59e0b', '#fb7185', '#fef3c7'],
  'volumetric-mist': ['#94a3b8', '#cbd5e1', '#e2e8f0'],
});

export const DEFAULT_VFX_DURATIONS = Object.freeze({
  'energy-ring': 2.2,
  'ember-spark': 2.4,
  'frost-crystal': 2.6,
  'shockwave-ground': 1.8,
  'volumetric-mist': 4.0,
});

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const clamp01 = (v) => (v <= 0 ? 0 : v >= 1 ? 1 : v);

export function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** 校验并标准化统一声明式 VfxPresetSpec 配置。 */
export function normalizeVfxSpec(raw = {}) {
  const kind = VFX_PRIMITIVE_KINDS.includes(raw.kind) ? raw.kind : 'energy-ring';
  const seed = Number.isFinite(Number(raw.seed)) ? Math.floor(Number(raw.seed)) >>> 0 : 1337;
  const palette =
    Array.isArray(raw.palette) && raw.palette.length >= 2
      ? raw.palette.slice(0, 4).map((c) => String(c))
      : [...DEFAULT_VFX_PALETTES[kind]];
  const intensity = Math.max(0, Math.min(3, Number.isFinite(Number(raw.intensity)) ? Number(raw.intensity) : 1.0));
  const rawDuration = Number(raw.duration);
  const duration = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : DEFAULT_VFX_DURATIONS[kind];
  const loop = raw.loop !== false;
  const rawScale = Number(raw.scale);
  const scale = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1.0;
  const position =
    Array.isArray(raw.position) && raw.position.length >= 3
      ? [Number(raw.position[0]) || 0, Number(raw.position[1]) || 0, Number(raw.position[2]) || 0]
      : [0, 0, 0];
  const count = Number.isFinite(Number(raw.count)) ? Math.max(4, Math.min(256, Math.round(Number(raw.count)))) : 0;
  const soundCue = typeof raw.soundCue === 'string' && raw.soundCue.trim() ? raw.soundCue.trim() : undefined;
  return { kind, seed, palette, intensity, duration, loop, scale, position, count, ...(soundCue ? { soundCue } : {}) };
}

export function normalizedPhase(timeSeconds, duration, loop) {
  const t = Math.max(0, Number(timeSeconds) || 0);
  return loop ? (t % duration) / duration : clamp01(t / duration);
}

export const FULL_FRAME_WHITE_FLASH_LIMIT = 0.98;

/** QA guard: reject only when MORE than 98% of visible pixels are near-white. */
export function guardFullFrameWhiteFlash(frame, { limit = FULL_FRAME_WHITE_FLASH_LIMIT, whiteLevel = 250 } = {}) {
  let coverage = 0;
  if (typeof frame === 'number') {
    coverage = clamp01(frame);
  } else if (frame && Number.isFinite(frame.length) && frame.length >= 4) {
    let white = 0;
    let visible = 0;
    const pixels = Math.floor(frame.length / 4);
    for (let i = 0; i < pixels; i++) {
      const at = i * 4;
      if (frame[at + 3] === 0) continue;
      visible++;
      if (frame[at] >= whiteLevel && frame[at + 1] >= whiteLevel && frame[at + 2] >= whiteLevel) white++;
    }
    coverage = visible ? white / visible : 0;
  }
  const blocked = coverage > limit;
  return { ok: !blocked, blocked, whiteCoverage: coverage, intensityScale: blocked ? 0 : 1 };
}
