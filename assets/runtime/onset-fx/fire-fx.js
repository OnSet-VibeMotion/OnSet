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

export const FIRE_FX_VARIANTS = Object.freeze(['fire', 'embers', 'exhaust', 'lava', 'coal', 'oil', 'steam']);

const PALETTES = Object.freeze({
  fire: ['#a8230a', '#ff6b18', '#fff1b8'],
  embers: ['#7c1808', '#ff7b1c', '#fff3c4'],
  exhaust: ['#163d9f', '#71c7ff', '#fff3d4'],
  lava: ['#9f1607', '#ff5b0b', '#fff0a0'],
  coal: ['#171a1d', '#3c4247', '#3c4247'],
  oil: ['#202126', '#515159', '#515159'],
  steam: ['#827f78', '#c6c0b4', '#c6c0b4'],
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
    uKind: { value: ['coal', 'oil', 'steam'].includes(variant) ? 2 : variant === 'exhaust' ? 1 : 0 },
    uWind: { value: new THREE.Vector2(0.55, 0.08) },
    uSteam: { value: variant === 'steam' ? 1 : 0 },
    uEdge: { value: new THREE.Color(palette[0]) },
    uBody: { value: new THREE.Color(palette[1] || palette[0]) },
    uCore: { value: new THREE.Color(palette[2] || '#fff3cf') },
    uCameraLocal: { value: new THREE.Vector3(0, 0, 4) },
    uRayDirectionLocal: { value: new THREE.Vector3(0, 0, -1) },
    uOrthographic: { value: 0 },
    tSceneDepth: { value: null },
    uHasSceneDepth: { value: 0 },
    uDepthResolution: { value: new THREE.Vector2(1, 1) },
    uViewport: { value: new THREE.Vector4(0, 0, 1, 1) },
    uProjectionInverse: { value: new THREE.Matrix4() },
    uCameraToLocal: { value: new THREE.Matrix4() },
  };
}

function copySceneDepth(renderer, depthCopy, frame) {
  const target = renderer.getRenderTarget?.() || null;
  const gl = renderer.getContext?.();
  if (!gl || typeof gl.blitFramebuffer !== 'function') return null;
  renderer.getDrawingBufferSize?.(frame.size);
  const width = Math.max(1, Math.round(target?.width || frame.size.x || renderer.domElement?.width || 1));
  const height = Math.max(1, Math.round(target?.height || frame.size.y || renderer.domElement?.height || 1));
  const sourceType = target?.depthTexture?.type;
  if (sourceType !== undefined && depthCopy.depthTexture.type !== sourceType) {
    depthCopy.depthTexture.type = sourceType;
    depthCopy.dispose();
  }
  if (depthCopy.width !== width || depthCopy.height !== height) depthCopy.setSize(width, height);

  const previousFace = renderer.getActiveCubeFace?.() ?? 0;
  const previousMip = renderer.getActiveMipmapLevel?.() ?? 0;
  const previousScissorTest = renderer.getScissorTest();
  renderer.getViewport(frame.viewport);
  renderer.getCurrentViewport(frame.pixelViewport);
  renderer.getScissor(frame.scissor);
  const previousRead = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
  const sourceDraw = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
  try {
    renderer.setRenderTarget(depthCopy);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, sourceDraw);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    return { width, height };
  } finally {
    renderer.setRenderTarget(target, previousFace, previousMip);
    renderer.setViewport(frame.viewport);
    renderer.setScissor(frame.scissor);
    renderer.setScissorTest(previousScissorTest);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, previousRead);
  }
}

function buildVolume(variant, size, palette, intensity) {
  const geometry = new THREE.BoxGeometry(2, 2, 2);
  const material = new THREE.ShaderMaterial({
    uniforms: thermalUniforms(variant, palette, intensity),
    vertexShader: FIRE_VOLUME_VERT,
    fragmentShader: FIRE_VOLUME_FRAG,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: THREE.BackSide,
    premultipliedAlpha: true,
  });
  // Sampling the active depth attachment is a WebGL feedback loop, so copy the
  // completed opaque pass before disabling the back-face proxy's depth test.
  const depthTexture = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType);
  const depthCopy = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: true, depthTexture });
  depthCopy.texture.name = `Onset${variant}SceneDepth`;
  material.uniforms.tSceneDepth.value = depthTexture;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = `onset_${variant}_volume`;
  mesh.position.y = size[1] * 0.5;
  mesh.scale.set(size[0] * 0.5, size[1] * 0.5, size[2] * 0.5);
  mesh.frustumCulled = false;
  const cameraWorld = new THREE.Vector3();
  const rayDirection = new THREE.Vector3();
  const inverseWorld = new THREE.Matrix4();
  const frame = {
    size: new THREE.Vector2(1, 1),
    viewport: new THREE.Vector4(),
    pixelViewport: new THREE.Vector4(),
    scissor: new THREE.Vector4(),
  };
  mesh.onBeforeRender = (renderer, _scene, camera) => {
    camera.getWorldPosition(cameraWorld);
    camera.getWorldDirection(rayDirection);
    inverseWorld.copy(mesh.matrixWorld).invert();
    const uniforms = material.uniforms;
    uniforms.uCameraToLocal.value.multiplyMatrices(inverseWorld, camera.matrixWorld);
    uniforms.uProjectionInverse.value.copy(camera.projectionMatrixInverse);
    uniforms.uCameraLocal.value.copy(cameraWorld).applyMatrix4(inverseWorld);
    uniforms.uRayDirectionLocal.value.copy(rayDirection.transformDirection(inverseWorld));
    uniforms.uOrthographic.value = camera.isOrthographicCamera ? 1 : 0;
    const copied = copySceneDepth(renderer, depthCopy, frame);
    uniforms.uHasSceneDepth.value = copied ? 1 : 0;
    // Unsupported depth-copy hosts retain Three's conservative proxy depth test.
    material.depthTest = !copied;
    if (copied) {
      uniforms.uDepthResolution.value.set(copied.width, copied.height);
      uniforms.uViewport.value.copy(frame.pixelViewport);
    }
  };
  return { mesh, geometry, material, depthCopy };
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
  const isStack = ['coal', 'oil', 'steam'].includes(variant);
  const fallbackSize = variant === 'exhaust' ? [1.4, 4.8, 1.4] : isStack ? [7.5, 120, 6] : [2.2, 3.6, 2.2];
  const size = vector3(options.size, fallbackSize).map((value) => clamp(Math.abs(value), 0.05, 1000));
  const position = vector3(options.position, [0, 0, 0]);
  const palette = Array.isArray(options.palette) && options.palette.length >= 2 ? options.palette : PALETTES[variant];
  const defaultCount = variant === 'embers' ? 96 : variant === 'lava' || isStack ? 0 : variant === 'exhaust' ? 56 : 36;
  const emberCount = isStack ? 0 : Math.round(clamp(finite(options.emberCount, defaultCount), 0, 256));
  const group = new THREE.Group();
  group.name = `onset_fire_fx_${variant}`;
  group.position.set(position[0], position[1], position[2]);
  group.scale.setScalar(clamp(finite(options.scale, 1), 0.001, 100));

  const main = variant === 'lava'
    ? buildLava(size, palette, intensity)
    : buildVolume(variant, size, palette, intensity * (variant === 'embers' ? 0.24 : 1));
  group.add(main.mesh);
  if (isStack) {
    const wind = vector3(options.wind, [11, 0, 1]);
    main.material.uniforms.uWind.value.set(wind[0] * 0.035, wind[2] * 0.035);
  }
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
  const getState = () => ({
    variant,
    seed,
    timeSeconds,
    intensity: isStack ? main.material.uniforms.uIntensity.value : intensity,
    emberCount,
  });
  const reset = () => seek(0);
  const dispose = () => {
    main.geometry.dispose();
    main.material.dispose();
    main.depthCopy?.dispose();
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
