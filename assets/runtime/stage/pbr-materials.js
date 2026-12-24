/**
 * Deterministic, offline PBR surfaces for OnSet's shared Three.js runtime.
 * All maps are typed-array DataTextures: no DOM canvas, network, clock, or random source.
 */
import * as THREE from 'three';
import { createProceduralTextureCache } from '../onset-fx/texture-cache.js';

const VERSION = 'onset-pbr-1';
const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const preset = (value) => Object.freeze(value);

export const PBR_MATERIAL_PRESETS = Object.freeze({
  'brushed-metal': preset({ color: '#aeb6bd', metalness: 1, roughness: 0.34, anisotropy: 0.72, pattern: 'brushed', seed: 101, normalStrength: 0.7, roughnessVariance: 0.13, repeat: [2, 5] }),
  'anodized-aluminum': preset({ color: '#7c8794', metalness: 0.85, roughness: 0.42, clearcoat: 0.28, clearcoatRoughness: 0.36, pattern: 'brushed', seed: 202, normalStrength: 0.45, roughnessVariance: 0.1, repeat: [2, 3] }),
  'matte-ceramic': preset({ color: '#d8d0c2', metalness: 0, roughness: 0.82, clearcoat: 0.08, clearcoatRoughness: 0.7, pattern: 'grain', seed: 303, normalStrength: 0.55, roughnessVariance: 0.12, proceduralAlbedo: true }),
  'frosted-glass': preset({ color: '#d7e3e5', metalness: 0, roughness: 0.28, transmission: 0.88, thickness: 0.32, ior: 1.46, pattern: 'frost', seed: 404, normalStrength: 0.35, roughnessVariance: 0.14 }),
  'warm-wood': preset({ color: '#8a5a36', metalness: 0, roughness: 0.56, clearcoat: 0.18, clearcoatRoughness: 0.48, pattern: 'wood', seed: 505, normalStrength: 0.75, roughnessVariance: 0.2, proceduralAlbedo: true, repeat: [2, 2] }),
  concrete: preset({ color: '#8b8983', metalness: 0, roughness: 0.91, pattern: 'stone', seed: 606, normalStrength: 1.1, roughnessVariance: 0.15, proceduralAlbedo: true, repeat: [3, 3] }),
  'paper-grain': preset({ color: '#d8d2c4', metalness: 0, roughness: 0.88, sheen: 0.12, sheenRoughness: 0.9, pattern: 'paper', seed: 707, normalStrength: 0.6, roughnessVariance: 0.1, proceduralAlbedo: true }),
  fabric: preset({ color: '#6f7885', metalness: 0, roughness: 0.93, sheen: 0.65, sheenRoughness: 0.78, sheenColor: '#b8c0ca', pattern: 'fabric', seed: 808, normalStrength: 0.9, roughnessVariance: 0.08, proceduralAlbedo: true, repeat: [4, 4] }),
  'emissive-accent': preset({ color: '#26343b', metalness: 0.25, roughness: 0.42, emissive: '#35c8d6', emissiveIntensity: 2.4, pattern: 'grain', seed: 909, normalStrength: 0.35, roughnessVariance: 0.08 }),
});

export function createSeededRandom(seed = 1) {
  let a = typeof seed === 'string' ? seedString(seed) : Number(seed) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seedString(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  return hash >>> 0;
}

function lattice(x, y, period, seed) {
  const px = ((x % period) + period) % period;
  const py = ((y % period) + period) % period;
  let h = Math.imul(px, 374761393) ^ Math.imul(py, 668265263) ^ Math.imul(seed >>> 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/** Tileable value noise in normalized UV space; period must be a positive integer. */
export function valueNoise2D(u, v, period = 4, seed = 1) {
  const x = u * period;
  const y = v * period;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = lattice(ix, iy, period, seed);
  const b = lattice(ix + 1, iy, period, seed);
  const c = lattice(ix, iy + 1, period, seed);
  const d = lattice(ix + 1, iy + 1, period, seed);
  return (a + (b - a) * sx) + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sy;
}

export function fbm2D(u, v, seed = 1, octaves = 4) {
  let sum = 0;
  let weight = 0;
  for (let octave = 0; octave < octaves; octave++) {
    const amplitude = 0.5 ** octave;
    sum += valueNoise2D(u, v, 4 * 2 ** octave, (seed + Math.imul(octave + 1, 0x9e3779b1)) >>> 0) * amplitude;
    weight += amplitude;
  }
  return sum / weight;
}

function surfaceHeight(pattern, u, v, noise) {
  const tau = Math.PI * 2;
  if (pattern === 'brushed') return clamp(noise * 0.42 + 0.29 + Math.sin(tau * v * 48 + noise * 2) * 0.16);
  if (pattern === 'fabric') return clamp(noise * 0.32 + 0.34 + (Math.sin(tau * u * 16) + Math.sin(tau * v * 16)) * 0.12);
  if (pattern === 'wood') return clamp(0.5 + Math.sin(tau * (u * 7 + noise * 1.4)) * 0.27 + (noise - 0.5) * 0.24);
  if (pattern === 'stone') return clamp(noise * 0.76 + fbm2D(u, v, 1717, 2) * 0.24);
  if (pattern === 'paper') return clamp(noise * 0.65 + Math.sin(tau * (u + v) * 24) * 0.055 + 0.17);
  if (pattern === 'frost') return clamp(0.25 + noise * 0.5);
  return noise;
}

function dataTexture(data, size, colorSpace = THREE.NoColorSpace) {
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.colorSpace = colorSpace;
  texture.userData.onsetPBRTexture = true;
  texture.needsUpdate = true;
  return texture;
}

/** Build matched tangent-normal, roughness and optional albedo/AO maps from one seamless heightfield. */
export function generateSurfaceTextures(options = {}) {
  const size = Math.round(clamp(Number(options.size) || 128, 8, 512));
  const seed = typeof options.seed === 'string' ? seedString(options.seed) : Number(options.seed ?? 1) >>> 0;
  const random = createSeededRandom(seed);
  const noiseSeed = Math.floor(random() * 4294967296) >>> 0;
  const pattern = options.pattern || 'grain';
  const heightfield = new Float32Array(size * size);
  const normal = new Uint8Array(size * size * 4);
  const roughness = new Uint8Array(size * size * 4);
  const albedo = options.albedo ? new Uint8Array(size * size * 4) : null;
  const ao = options.ao ? new Uint8Array(size * size * 4) : null;
  const baseRoughness = clamp(Number(options.roughness ?? 0.6), 0.04, 1);
  const variance = clamp(Number(options.roughnessVariance ?? 0.14), 0, 0.5);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const index = y * size + x;
      const noise = fbm2D(x / size, y / size, noiseSeed, 4);
      heightfield[index] = surfaceHeight(pattern, x / size, y / size, noise);
    }
  }
  const at = (x, y) => heightfield[((y + size) % size) * size + ((x + size) % size)];
  const strength = clamp(Number(options.normalStrength ?? 1), 0, 4) * size * 0.08;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const p = i * 4;
      const dx = (at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1)) / 8;
      const dy = (at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1)) / 8;
      const inv = 1 / Math.hypot(dx * strength, dy * strength, 1);
      normal[p] = Math.round((-dx * strength * inv * 0.5 + 0.5) * 255);
      normal[p + 1] = Math.round((-dy * strength * inv * 0.5 + 0.5) * 255);
      normal[p + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      normal[p + 3] = 255;
      const r = Math.round(clamp(baseRoughness + (heightfield[i] - 0.5) * variance, 0.04, 1) * 255);
      roughness[p] = roughness[p + 1] = roughness[p + 2] = r;
      roughness[p + 3] = 255;
      if (albedo) {
        // Neutral detail preserves the preset color as the single base-color multiplier.
        const value = Math.round(clamp(0.94 + heightfield[i] * 0.06) * 255);
        albedo[p] = albedo[p + 1] = albedo[p + 2] = value;
        albedo[p + 3] = 255;
      }
      if (ao) {
        const value = Math.round(clamp(0.82 + heightfield[i] * 0.18) * 255);
        ao[p] = ao[p + 1] = ao[p + 2] = value;
        ao[p + 3] = 255;
      }
    }
  }
  return {
    normalMap: dataTexture(normal, size),
    roughnessMap: dataTexture(roughness, size),
    map: albedo ? dataTexture(albedo, size, THREE.SRGBColorSpace) : null,
    aoMap: ao ? dataTexture(ao, size) : null,
    heightfield,
    size,
  };
}

const sharedCache = createProceduralTextureCache({ maxEntries: 128 });

function cachedSurface(options, cache) {
  if (!cache) return generateSurfaceTextures(options);
  const recipe = { ...options };
  delete recipe.color;
  let generated = null;
  const make = () => generated || (generated = generateSurfaceTextures(options));
  const get = (channel, key, enabled = true) => enabled
    ? cache.getOrCreate({ ...recipe, channel }, VERSION, () => make()[key])
    : null;
  return {
    normalMap: get('normal', 'normalMap'),
    roughnessMap: get('roughness', 'roughnessMap'),
    map: get('albedo', 'map', Boolean(options.albedo)),
    aoMap: get('ao', 'aoMap', Boolean(options.ao)),
  };
}

function surfaceRoughness(material) {
  const stored = Number(material.userData?.onsetPBR?.baseRoughness);
  const value = Number.isFinite(stored) ? stored : Number(material.roughness);
  return clamp(Number.isFinite(value) ? value : 0.6, 0.04, 1);
}

function clampPhysical(material) {
  const roughness = Number(material.roughness);
  const metalness = Number(material.metalness);
  const environment = Number(material.envMapIntensity);
  material.roughness = clamp(Number.isFinite(roughness) ? roughness : 0.6, 0.04, 1);
  material.metalness = clamp(Number.isFinite(metalness) ? metalness : 0);
  material.envMapIntensity = clamp(Number.isFinite(environment) ? environment : 1, 0, 4);
  if (material.color) {
    material.color.r = clamp(material.color.r, 0, 0.92);
    material.color.g = clamp(material.color.g, 0, 0.92);
    material.color.b = clamp(material.color.b, 0, 0.92);
  }
}

export function createPBRMaterial(name, overrides = {}) {
  const recipe = PBR_MATERIAL_PRESETS[name];
  if (!recipe) throw new Error(`未知 PBR 材质预设：${name}`);
  const {
    seed = recipe.seed, textureSize = 128, cache = sharedCache, textures = true,
    repeat = recipe.repeat || [1, 1], normalStrength = recipe.normalStrength,
    roughnessVariance = recipe.roughnessVariance, proceduralAlbedo = Boolean(recipe.proceduralAlbedo),
    microAO = false, normalScale = 0.22, ...physical
  } = overrides;
  const physicalDefaults = { ...recipe };
  for (const key of ['pattern', 'seed', 'normalStrength', 'roughnessVariance', 'proceduralAlbedo', 'repeat']) {
    delete physicalDefaults[key];
  }
  const material = new THREE.MeshPhysicalMaterial({ ...physicalDefaults, ...physical });
  clampPhysical(material);
  const baseRoughness = material.roughness;
  if (textures) {
    const uv = Array.isArray(repeat) ? repeat : [1, 1];
    const maps = cachedSurface({
      seed, size: textureSize, pattern: recipe.pattern,
      roughness: material.roughness, roughnessVariance, normalStrength, repeat: uv,
      albedo: proceduralAlbedo && !material.map, ao: microAO && !material.aoMap,
    }, cache);
    if (!material.normalMap && !material.bumpMap) material.normalMap = maps.normalMap;
    if (!material.roughnessMap) {
      material.roughnessMap = maps.roughnessMap;
      material.roughness = 1;
    }
    if (maps.map && !material.map) material.map = maps.map;
    if (maps.aoMap && !material.aoMap) material.aoMap = maps.aoMap;
    for (const texture of [material.normalMap, material.roughnessMap, material.map, material.aoMap]) {
      if (texture?.userData?.onsetPBRTexture) texture.repeat.set(uv[0], uv[1]);
    }
    if (material.normalMap) {
      material.normalScale = Array.isArray(normalScale)
        ? new THREE.Vector2(normalScale[0], normalScale[1])
        : new THREE.Vector2(normalScale, normalScale);
    }
  }
  material.name = name;
  material.userData.onsetPBR = { preset: name, seed, procedural: true, baseRoughness };
  material.needsUpdate = true;
  return material;
}

function bandFor(material) {
  if (material.metalness > 0.55) return 'brushed';
  if (surfaceRoughness(material) > 0.78) return 'stone';
  return 'grain';
}

/** Upgrade only eligible standard/physical materials; coverage excludes intentional skips. */
export function enforceScenePBR(scene, options = {}) {
  let inspectedMeshes = 0;
  let upgradedMeshes = 0;
  let skippedCustomShaders = 0;
  let skippedBasicMaterials = 0;
  let skippedExplicitly = 0;
  let eligibleMeshes = 0;
  let coveredMeshes = 0;
  const cache = options.cache === undefined ? sharedCache : options.cache;
  scene.traverse((mesh) => {
    if (!mesh.isMesh) return;
    inspectedMeshes++;
    if (mesh.userData?.onsetSkipPBR === true) {
      skippedExplicitly++;
      return;
    }
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    let eligible = 0;
    let covered = 0;
    let upgraded = false;
    for (const material of materials) {
      if (material?.isShaderMaterial || material?.isRawShaderMaterial) skippedCustomShaders++;
      if (material?.isMeshBasicMaterial) skippedBasicMaterials++;
      if (material?.userData?.onsetSkipPBR === true) skippedExplicitly++;
      if (!material?.isMeshStandardMaterial && !material?.isMeshPhysicalMaterial) continue;
      if (material.userData?.onsetSkipPBR === true) continue;
      eligible++;
      const needsNormal = !material.normalMap && !material.bumpMap;
      const needsRoughness = !material.roughnessMap;
      if (needsNormal || needsRoughness) {
        const roughness = surfaceRoughness(material);
        const metalness = Number(material.metalness ?? 0);
        const maps = cachedSurface({
          seed: `${mesh.name}|${material.name}|${bandFor(material)}|${roughness.toFixed(3)}|${metalness.toFixed(3)}`,
          size: options.textureSize || 64, pattern: bandFor(material),
          roughness, roughnessVariance: 0.1, normalStrength: 0.45,
        }, cache);
        if (needsNormal) material.normalMap = maps.normalMap;
        if (needsRoughness) {
          material.roughnessMap = maps.roughnessMap;
          material.roughness = 1;
          material.userData.onsetPBR = { ...material.userData.onsetPBR, baseRoughness: roughness };
        }
        if (needsNormal) material.normalScale = new THREE.Vector2(0.16, 0.16);
        material.needsUpdate = true;
        upgraded = true;
      }
      material.envMapIntensity = clamp(Number(options.envMapIntensity ?? material.envMapIntensity ?? 1), 0, 4);
      clampPhysical(material);
      if ((material.normalMap || material.bumpMap) && material.roughnessMap) covered++;
    }
    if (eligible > 0) {
      eligibleMeshes++;
      if (covered === eligible) coveredMeshes++;
      if (options.shadows !== false) mesh.castShadow = mesh.receiveShadow = true;
    }
    if (upgraded) upgradedMeshes++;
  });
  return {
    inspectedMeshes, upgradedMeshes, skippedCustomShaders, skippedBasicMaterials,
    skippedExplicitly, eligibleMeshes, coveredMeshes,
    pbrCoverageRatio: eligibleMeshes ? coveredMeshes / eligibleMeshes : 1,
  };
}

export function getPBRTextureCacheStats() {
  return sharedCache.getStats();
}

export function disposePBRTextureCache() {
  sharedCache.dispose();
}
