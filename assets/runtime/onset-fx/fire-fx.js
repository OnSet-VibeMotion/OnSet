/**
 * Deterministic procedural fire, ember, rocket exhaust and lava primitives.
 * Clean-room mechanism study: MIT maxliebscher/FireyJS (2026), implemented
 * with original analytic GLSL and seeded geometry for OnSet offline rendering.
 */
import * as THREE from 'three';
import {
  EMBER_FRAG,
  EMBER_VERT,
  FIRE_VOLUME_FRAG,
  FIRE_VOLUME_VERT,
  LAVA_FRAG,
  LAVA_VERT,
} from './fire-shaders.js';
import { mulberry32 } from './vfx-shaders.js';

export const FIRE_FX_VARIANTS = Object.freeze(['fire', 'embers', 'exhaust', 'lava']);

const PALETTES = Object.freeze({
  fire: ['#a8230a', '#ff6b18', '#fff1b8'],
  embers: ['#7c1808', '#ff7b1c', '#fff3c4'],
  exhaust: ['#163d9f', '#71c7ff', '#fff3d4'],
  lava: ['#9f1607', '#ff5b0b', '#fff0a0'],
});

const finite = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

function vector3(value, fallback) {
  if (!Array.isArray(value) || value.length < 3) return [...fallback];
  return value.slice(0, 3).map((entry, index) => finite(entry, fallback[index]));
}

function thermalUniforms(variant, palette, intensity) {
  return {
    uTime: { value: 0 },
    uSeed: { value: 0 },
    uIntensity: { value: intensity },
    uKind: { value: variant === 'exhaust' ? 1 : 0 },
    uEdge: { value: new THREE.Color(palette[0]) },
    uBody: { value: new THREE.Color(palette[1] || palette[0]) },
    uCore: { value: new THREE.Color(palette[2] || '#fff3cf') },
    uCameraLocal: { value: new THREE.Vector3(0, 0, 4) },
  };
}

function buildVolume(variant, size, palette, intensity) {
  const geometry = new THREE.BoxGeometry(2, 2, 2);
  const material = new THREE.ShaderMaterial({
    uniforms: thermalUniforms(variant, palette, intensity),
    vertexShader: FIRE_VOLUME_VERT,
    fragmentShader: FIRE_VOLUME_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.BackSide,
    premultipliedAlpha: true,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = `onset_${variant}_volume`;
  mesh.position.y = size[1] * 0.5;
  mesh.scale.set(size[0] * 0.5, size[1] * 0.5, size[2] * 0.5);
  mesh.frustumCulled = false;
  const cameraWorld = new THREE.Vector3();
  mesh.onBeforeRender = (_renderer, _scene, camera) => {
    camera.getWorldPosition(cameraWorld);
    mesh.worldToLocal(cameraWorld);
    material.uniforms.uCameraLocal.value.copy(cameraWorld);
  };
  return { mesh, geometry, material };
}

function buildLava(size, palette, intensity) {
  const geometry = new THREE.PlaneGeometry(2, 2, 1, 1);
  const material = new THREE.ShaderMaterial({
    uniforms: thermalUniforms('lava', palette, intensity),
    vertexShader: LAVA_VERT,
    fragmentShader: LAVA_FRAG,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'onset_lava_surface';
  mesh.rotation.x = -Math.PI * 0.5;
  mesh.scale.set(size[0] * 0.5, size[2] * 0.5, 1);
  return { mesh, geometry, material };
}

function buildEmbers(count, size, palette, intensity, seed) {
  if (count <= 0) return null;
  const random = mulberry32(seed);
  const positions = new Float32Array(count * 3);
  const values = new Float32Array(count * 4);
  for (let i = 0; i < count * 4; i++) values[i] = random();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aEmber', new THREE.BufferAttribute(values, 4));
  const uniforms = thermalUniforms('embers', palette, intensity);
  uniforms.uHeight = { value: size[1] * 1.35 };
  uniforms.uRadius = { value: Math.max(size[0], size[2]) * 0.65 };
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: EMBER_VERT,
    fragmentShader: EMBER_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geometry, material);
  points.name = 'onset_thermal_embers';
  points.frustumCulled = false;
  return { points, geometry, material };
}

/** Create one closed-form f(timeSeconds, seed) thermal effect group. */
export function createFireFx(options = {}) {
  const variant = FIRE_FX_VARIANTS.includes(options.variant) ? options.variant : 'fire';
  const seed = Math.floor(finite(options.seed, 1337)) >>> 0;
  const intensity = clamp(finite(options.intensity, 1), 0, 4);
  const size = vector3(options.size, variant === 'exhaust' ? [1.4, 4.8, 1.4] : [2.2, 3.6, 2.2]).map(
    (value) => clamp(Math.abs(value), 0.05, 100),
  );
  const position = vector3(options.position, [0, 0, 0]);
  const palette = Array.isArray(options.palette) && options.palette.length >= 2 ? options.palette : PALETTES[variant];
  const defaultCount = variant === 'embers' ? 96 : variant === 'lava' ? 0 : variant === 'exhaust' ? 56 : 36;
  const emberCount = Math.round(clamp(finite(options.emberCount, defaultCount), 0, 256));
  const group = new THREE.Group();
  group.name = `onset_fire_fx_${variant}`;
  group.position.set(position[0], position[1], position[2]);
  group.scale.setScalar(clamp(finite(options.scale, 1), 0.001, 100));

  const main = variant === 'lava'
    ? buildLava(size, palette, intensity)
    : buildVolume(variant, size, palette, intensity * (variant === 'embers' ? 0.24 : 1));
  group.add(main.mesh);
  const embers = buildEmbers(emberCount, size, palette, intensity, seed);
  if (embers) group.add(embers.points);
  const materials = embers ? [main.material, embers.material] : [main.material];
  let timeSeconds = 0;

  const seek = (nextTime = 0) => {
    timeSeconds = Math.max(0, finite(nextTime, 0));
    for (const material of materials) {
      material.uniforms.uTime.value = timeSeconds;
      material.uniforms.uSeed.value = seed % 1009;
    }
    return getState();
  };
  const getState = () => ({ variant, seed, timeSeconds, intensity, emberCount });
  const reset = () => seek(0);
  const dispose = () => {
    main.geometry.dispose();
    main.material.dispose();
    if (embers) {
      embers.geometry.dispose();
      embers.material.dispose();
    }
  };

  seek(options.timeSeconds ?? 0);
  return {
    group,
    mesh: main.mesh,
    points: embers?.points || null,
    materials,
    seek,
    update: seek,
    reset,
    getState,
    dispose,
  };
}

/** Create a rocket-style thermal plume with a nozzle-fixed luminous core. */
export function createThermalPlume(options = {}) {
  return createFireFx({
    size: [1.4, 4.8, 1.4],
    palette: PALETTES.exhaust,
    ...options,
    variant: 'exhaust',
  });
}
