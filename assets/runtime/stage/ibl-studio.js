/** Procedural HDR look-development environments, baked locally through PMREMGenerator. */
import * as THREE from 'three';
import { resolveWebShadowDefaults } from './studio-config.js';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const look = (value) => Object.freeze(value);
const sceneRigs = new WeakMap();
const rendererRigs = new WeakMap();

function registerState(registry, key, state, previous) {
  const stack = registry.get(key) || [];
  const record = { state, previous };
  stack.push(record);
  registry.set(key, stack);
  return record;
}

function releaseState(registry, key, record) {
  const stack = registry.get(key) || [];
  const index = stack.indexOf(record);
  if (index < 0) return null;
  const wasCurrent = index === stack.length - 1;
  const previous = index > 0 ? stack[index - 1].state : record.previous;
  // Bypass a removed rig so later disposals never restore its disposed PMREM or fog.
  if (index + 1 < stack.length) stack[index + 1].previous = previous;
  stack.splice(index, 1);
  if (stack.length === 0) registry.delete(key);
  return { wasCurrent, next: stack.length ? stack[stack.length - 1].state : previous };
}

/** All colors are sRGB inputs; PMREM and MeshBasicMaterial preserve HDR panel radiance. */
export const IBL_PRESETS = Object.freeze({
  'studio-softbox': look({ sunElevationDeg: 58, keyAzimuthDeg: 38, keyColor: '#fff1dd', keyIntensity: 3.2, fillColor: '#c9d9ec', fillIntensity: 0.75, rimColor: '#e6efff', rimIntensity: 2.1, fogColor: '#d5d9dd', fogDensity: 0.003, exposure: 1.05, bloomThreshold: 1.4, bloomStrength: 0.16, environmentIntensity: 1, skyTopColor: '#aebdca', skyHorizonColor: '#e5e1d9', skyBottomColor: '#6f7478', keySize: [6, 5] }),
  'golden-hour': look({ sunElevationDeg: 16, keyAzimuthDeg: 132, keyColor: '#ffd09a', keyIntensity: 4.2, fillColor: '#91b7d8', fillIntensity: 0.55, rimColor: '#ffbe78', rimIntensity: 1.5, fogColor: '#d7ac83', fogDensity: 0.009, exposure: 0.96, bloomThreshold: 1.25, bloomStrength: 0.22, environmentIntensity: 0.9, skyTopColor: '#6087b0', skyHorizonColor: '#f2b27c', skyBottomColor: '#66534b', keySize: [2.2, 2.2] }),
  'blue-hour': look({ sunElevationDeg: 4, keyAzimuthDeg: 218, keyColor: '#91a8ff', keyIntensity: 0.65, fillColor: '#7388b7', fillIntensity: 0.5, rimColor: '#ffae63', rimIntensity: 3, fogColor: '#26334f', fogDensity: 0.012, exposure: 0.9, bloomThreshold: 1.15, bloomStrength: 0.24, environmentIntensity: 0.72, skyTopColor: '#101b3d', skyHorizonColor: '#495579', skyBottomColor: '#151b2a', keySize: [5, 3] }),
  'overcast-diffused': look({ sunElevationDeg: 72, keyAzimuthDeg: 20, keyColor: '#e8edf0', keyIntensity: 1.25, fillColor: '#c4d0d6', fillIntensity: 0.95, rimColor: '#e1e6e8', rimIntensity: 0.35, fogColor: '#b8c2c7', fogDensity: 0.006, exposure: 1, bloomThreshold: 1.6, bloomStrength: 0.1, environmentIntensity: 1.1, skyTopColor: '#c6d0d5', skyHorizonColor: '#d9ddde', skyBottomColor: '#7f888b', keySize: [12, 12] }),
  'dramatic-rim': look({ sunElevationDeg: 42, keyAzimuthDeg: 304, keyColor: '#ffe2bc', keyIntensity: 4.5, fillColor: '#52677f', fillIntensity: 0.18, rimColor: '#b9d9ff', rimIntensity: 4, fogColor: '#141a22', fogDensity: 0.011, exposure: 0.9, bloomThreshold: 1.3, bloomStrength: 0.22, environmentIntensity: 0.62, skyTopColor: '#101722', skyHorizonColor: '#28303a', skyBottomColor: '#080b10', keySize: [3.5, 5] }),
  'museum-gallery': look({ sunElevationDeg: 78, keyAzimuthDeg: 175, keyColor: '#f4f1e8', keyIntensity: 2.2, fillColor: '#d8c5a6', fillIntensity: 0.6, rimColor: '#e8d6b8', rimIntensity: 0.8, fogColor: '#c9c4b9', fogDensity: 0.004, exposure: 1.02, bloomThreshold: 1.5, bloomStrength: 0.12, environmentIntensity: 0.92, skyTopColor: '#e2e5e4', skyHorizonColor: '#c9c5bb', skyBottomColor: '#827566', keySize: [7, 9] }),
  'neon-noir': look({ sunElevationDeg: 24, keyAzimuthDeg: 256, keyColor: '#68d9e8', keyIntensity: 1.2, fillColor: '#52627e', fillIntensity: 0.25, rimColor: '#f0a45c', rimIntensity: 2.2, fogColor: '#080d16', fogDensity: 0.018, exposure: 0.82, bloomThreshold: 1.2, bloomStrength: 0.25, environmentIntensity: 0.48, skyTopColor: '#070c16', skyHorizonColor: '#111c28', skyBottomColor: '#05070c', keySize: [1.4, 7] }),
});

function presetFor(value) {
  const name = value || 'studio-softbox';
  const preset = IBL_PRESETS[name];
  if (!preset) throw new Error(`未知 IBL 灯光预设：${name}`);
  return preset;
}

function lightPosition(elevationDeg, azimuthDeg, radius = 12) {
  const elevation = elevationDeg * Math.PI / 180;
  const azimuth = azimuthDeg * Math.PI / 180;
  return new THREE.Vector3(
    Math.cos(elevation) * Math.cos(azimuth) * radius,
    Math.sin(elevation) * radius,
    Math.cos(elevation) * Math.sin(azimuth) * radius,
  );
}

/** Build a small emissive studio/sky scene; no image assets or network requests are involved. */
export function createStudioEnvironmentScene(presetName = 'studio-softbox') {
  const preset = presetFor(presetName);
  const scene = new THREE.Scene();
  const domeGeometry = new THREE.SphereGeometry(40, 32, 16);
  const domeMaterial = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    toneMapped: false,
    uniforms: {
      uTop: { value: new THREE.Color(preset.skyTopColor) },
      uHorizon: { value: new THREE.Color(preset.skyHorizonColor) },
      uBottom: { value: new THREE.Color(preset.skyBottomColor) },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDirection;
      void main() {
        vDirection = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uTop;
      uniform vec3 uHorizon;
      uniform vec3 uBottom;
      varying vec3 vDirection;
      void main() {
        float y = normalize(vDirection).y;
        vec3 upper = mix(uHorizon, uTop, smoothstep(0.0, 0.85, y));
        vec3 lower = mix(uHorizon, uBottom, smoothstep(0.0, 0.7, -y));
        gl_FragColor = vec4(y >= 0.0 ? upper : lower, 1.0);
      }
    `,
  });
  const dome = new THREE.Mesh(domeGeometry, domeMaterial);
  dome.name = `IBL ${presetName} sky`;
  scene.add(dome);
  const cardGeometry = new THREE.PlaneGeometry(1, 1);
  const addCard = (name, color, intensity, position, size) => {
    const material = new THREE.MeshBasicMaterial({
      color: new THREE.Color(color).multiplyScalar(intensity),
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    const card = new THREE.Mesh(cardGeometry, material);
    card.name = `IBL ${name}`;
    card.position.copy(position);
    card.scale.set(size[0], size[1], 1);
    card.lookAt(0, 0, 0);
    scene.add(card);
  };
  addCard('key', preset.keyColor, Math.max(1, preset.keyIntensity * 1.8), lightPosition(preset.sunElevationDeg, preset.keyAzimuthDeg), preset.keySize);
  addCard('fill', preset.fillColor, Math.max(0.25, preset.fillIntensity * 1.4), lightPosition(38, preset.keyAzimuthDeg + 128), [7, 7]);
  addCard('rim', preset.rimColor, Math.max(0.5, preset.rimIntensity * 2), lightPosition(30, preset.keyAzimuthDeg + 205), [2.2, 6]);
  const dispose = () => {
    const geometries = new Set();
    const materials = new Set();
    scene.traverse((object) => {
      if (object.geometry) geometries.add(object.geometry);
      if (object.material) materials.add(object.material);
    });
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
  };
  return { scene, preset, dispose };
}

function directional(color, intensity, position, name) {
  const light = new THREE.DirectionalLight(color, intensity);
  light.name = `Onset IBL ${name}`;
  light.position.copy(position);
  light.target.position.set(0, 0, 0);
  return light;
}

/**
 * Bake a true HDR PMREM environment and install a matched key/fill/rim rig.
 * opts.pmremFactory is a deterministic test/host injection point; production uses THREE.PMREMGenerator.
 */
export function applyIBLStudio(renderer, scene, options = {}) {
  const opts = typeof options === 'string' ? { preset: options } : options;
  if (!renderer || !scene) throw new Error('applyIBLStudio 需要 renderer 与 scene');
  const preset = presetFor(opts.preset);
  const environment = createStudioEnvironmentScene(opts.preset);
  let pmrem;
  let target;
  try {
    pmrem = opts.pmremFactory ? opts.pmremFactory(renderer) : new THREE.PMREMGenerator(renderer);
    target = pmrem.fromScene(environment.scene, clamp(Number(opts.sigma ?? 0.035), 0, 0.2), 0.1, 100);
    if (!target?.texture) throw new Error('PMREMGenerator 未返回 HDR 环境纹理');
  } catch (error) {
    pmrem?.dispose();
    throw error;
  } finally {
    environment.dispose();
  }
  const envMap = target.texture;
  envMap.name = `Onset ${opts.preset || 'studio-softbox'} PMREM`;
  const shadowSettings = resolveWebShadowDefaults(opts);
  const shadowEnabled = shadowSettings.shadowMaps !== 'off' && (shadowSettings.shadowIntensity ?? 0) > 0;
  const previousShadowEnabled = renderer.shadowMap?.enabled;
  if (renderer.shadowMap) {
    renderer.shadowMap.enabled = shadowEnabled;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  }
  const previousScene = {
    environment: scene.environment,
    environmentIntensity: scene.environmentIntensity,
    fog: scene.fog,
  };
  const environmentIntensity = clamp(Number(opts.environmentIntensity ?? preset.environmentIntensity), 0, 4);
  const exposure = clamp(Number(opts.exposure ?? preset.exposure), 0.05, 4);

  const key = directional(preset.keyColor, opts.keyIntensity ?? preset.keyIntensity, lightPosition(preset.sunElevationDeg, preset.keyAzimuthDeg), 'key');
  key.castShadow = shadowEnabled;
  key.shadow.intensity = shadowSettings.shadowIntensity ?? 0;
  const shadowSize = Math.round(clamp(Number(opts.shadowMapSize ?? 2048), 256, 4096));
  key.shadow.mapSize.set(shadowSize, shadowSize);
  key.shadow.bias = Number(opts.shadowBias ?? -0.00015);
  key.shadow.normalBias = Number(opts.normalBias ?? 0.025);
  const extent = clamp(Number(opts.shadowExtent ?? 8), 1, 50);
  Object.assign(key.shadow.camera, { left: -extent, right: extent, top: extent, bottom: -extent, near: 0.5, far: 40 });
  key.shadow.camera.updateProjectionMatrix();
  const fill = directional(preset.fillColor, opts.fillIntensity ?? preset.fillIntensity, lightPosition(38, preset.keyAzimuthDeg + 128), 'fill');
  const rim = directional(preset.rimColor, opts.rimIntensity ?? preset.rimIntensity, lightPosition(30, preset.keyAzimuthDeg + 205), 'rim');
  const hemisphere = new THREE.HemisphereLight(preset.fillColor, preset.skyBottomColor, Math.max(0.05, preset.fillIntensity * 0.32));
  hemisphere.name = 'Onset IBL hemisphere';
  const lights = { key, fill, rim, hemisphere };
  scene.add(key, key.target, fill, fill.target, rim, rim.target, hemisphere);
  const fog = opts.fog === false || preset.fogDensity <= 0
    ? null
    : new THREE.FogExp2(opts.fogColor ?? preset.fogColor, clamp(Number(opts.fogDensity ?? preset.fogDensity), 0, 0.2));
  const sceneRecord = registerState(sceneRigs, scene, { environment: envMap, environmentIntensity, fog }, previousScene);
  const rendererRecord = registerState(
    rendererRigs, renderer, { exposure, shadowEnabled },
    { exposure: renderer.toneMappingExposure, shadowEnabled: previousShadowEnabled },
  );
  scene.environment = envMap;
  scene.environmentIntensity = environmentIntensity;
  scene.fog = fog;
  renderer.toneMappingExposure = exposure;
  let disposed = false;
  return {
    preset, envMap, lights, fog, target,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const light of [key, fill, rim, hemisphere]) {
        scene.remove(light);
        light.dispose?.();
      }
      for (const light of [key, fill, rim]) scene.remove(light.target);
      const sceneRelease = releaseState(sceneRigs, scene, sceneRecord);
      if (sceneRelease?.wasCurrent) {
        if (scene.environment === envMap) scene.environment = sceneRelease.next.environment;
        if (scene.environmentIntensity === environmentIntensity) {
          scene.environmentIntensity = sceneRelease.next.environmentIntensity;
        }
        if (scene.fog === fog) scene.fog = sceneRelease.next.fog;
      }
      const rendererRelease = releaseState(rendererRigs, renderer, rendererRecord);
      if (rendererRelease?.wasCurrent && renderer.toneMappingExposure === exposure) {
        renderer.toneMappingExposure = rendererRelease.next.exposure;
      }
      if (rendererRelease?.wasCurrent && renderer.shadowMap && renderer.shadowMap.enabled === shadowEnabled) {
        renderer.shadowMap.enabled = rendererRelease.next.shadowEnabled;
      }
      target.dispose();
      pmrem.dispose();
    },
  };
}
