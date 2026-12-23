/**
 * Deterministic cinematic depth of field and Push-Through + DoF Pull helpers.
 * Clean-room mechanism study: MIT kajukabla/three-cinematic-dof (2026).
 * Uses only OnSet's vendored Three.js and fixed-capacity WebGL2 shaders.
 */
import * as THREE from 'three';
import { CINEMATIC_DOF_SHADER } from './cinematic-dof-shader.js';

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const finite = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const smooth01 = (value) => {
  const t = clamp(value, 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
};

/**
 * Pure transition curve: sharp outside the edit window, maximum defocus at the
 * cut, then a clean return. The same progress always returns the same state.
 */
export function dofPullCurve(progress, options = {}) {
  const p = clamp(finite(progress, 0), 0, 1);
  const start = clamp(finite(options.start, 0.24), 0, 0.48);
  const end = clamp(finite(options.end, 0.76), 0.52, 1);
  const midpoint = clamp(finite(options.midpoint, 0.5), start + 0.01, end - 0.01);
  let amount = 0;
  if (p > start && p <= midpoint) amount = smooth01((p - start) / (midpoint - start));
  else if (p > midpoint && p < end) amount = 1 - smooth01((p - midpoint) / (end - midpoint));

  const focusDistance = Math.max(0.01, finite(options.focusDistance, 6));
  const cutFocusDistance = Math.max(0.01, finite(options.cutFocusDistance, 0.35));
  const fStop = Math.max(0.05, finite(options.fStop, 2.8));
  const cutFStop = Math.max(0.05, finite(options.cutFStop, 0.7));
  const maxBlur = Math.max(0, finite(options.maxBlur, 0));
  const cutMaxBlur = Math.max(0, finite(options.cutMaxBlur, 28));
  const nextFStop = fStop + (cutFStop - fStop) * amount;
  return {
    amount,
    focusDistance: focusDistance + (cutFocusDistance - focusDistance) * amount,
    fStop: nextFStop,
    aperture: 1 / nextFStop,
    maxBlur: maxBlur + (cutMaxBlur - maxBlur) * amount,
  };
}

function applyLensParams(uniforms, params) {
  if (params.focusDistance !== undefined) {
    uniforms.uFocusDistance.value = clamp(finite(params.focusDistance, 6), 0.01, 100000);
  }
  if (params.fStop !== undefined) {
    uniforms.uFStop.value = clamp(finite(params.fStop, 2.8), 0.05, 128);
  } else if (params.aperture !== undefined) {
    const aperture = clamp(finite(params.aperture, 1 / 2.8), 1 / 128, 20);
    uniforms.uFStop.value = 1 / aperture;
  }
  if (params.maxBlur !== undefined) uniforms.uMaxBlur.value = clamp(finite(params.maxBlur, 24), 0, 96);
  if (params.blades !== undefined) uniforms.uBlades.value = Math.round(clamp(finite(params.blades, 6), 0, 9));
  if (params.bladeRotation !== undefined) uniforms.uBladeRotation.value = finite(params.bladeRotation, 0);
  if (params.anamorphicSqueeze !== undefined) {
    uniforms.uAnamorphicSqueeze.value = clamp(finite(params.anamorphicSqueeze, 1), 1, 4);
  }
  if (params.sensorWidth !== undefined) uniforms.uSensorWidth.value = clamp(finite(params.sensorWidth, 36), 1, 100);
  if (params.worldScale !== undefined) uniforms.uWorldScale.value = clamp(finite(params.worldScale, 1), 0.0001, 10000);
}

/**
 * Render a scene into one color+depth target and resolve optical bokeh in a
 * fixed post pass. Lens changes only update uniforms; no pass is rebuilt.
 */
export function createCinematicDoF(renderer, scene, camera, options = {}) {
  if (!renderer || !scene || !camera) throw new Error('createCinematicDoF requires renderer, scene and camera');
  if (!camera.isPerspectiveCamera) throw new Error('createCinematicDoF requires a PerspectiveCamera');
  if (renderer.reversedDepthBuffer || renderer.capabilities?.reversedDepthBuffer) {
    throw new Error('createCinematicDoF does not support reversed depth buffers');
  }
  const size = new THREE.Vector2();
  if (renderer.getDrawingBufferSize) renderer.getDrawingBufferSize(size);
  else renderer.getSize(size);
  const width = Math.max(1, Math.round(size.x || renderer.domElement?.width || 1920));
  const height = Math.max(1, Math.round(size.y || renderer.domElement?.height || 1080));
  const depthTexture = new THREE.DepthTexture(width, height, THREE.UnsignedIntType);
  const target = new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType,
    depthBuffer: true,
    depthTexture,
    samples: 0,
  });
  target.texture.name = 'OnsetCinematicDofColor';

  const uniforms = THREE.UniformsUtils.clone(CINEMATIC_DOF_SHADER.uniforms);
  uniforms.tDiffuse.value = target.texture;
  uniforms.tDepth.value = depthTexture;
  uniforms.uResolution.value.set(width, height);
  uniforms.uPixelRatio.value = Math.max(0.01, finite(renderer.getPixelRatio?.(), 1));
  uniforms.uCameraNear.value = camera.near;
  uniforms.uCameraFar.value = camera.far;
  uniforms.uFocusDistance.value = Math.max(0.01, finite(options.focusDistance, camera.focus || 6));
  uniforms.uFocalLength.value = finite(options.focalLength, camera.getFocalLength());
  applyLensParams(uniforms, options);
  let focalLengthOverride = options.focalLength === undefined ? null : finite(options.focalLength, 50);
  const lensBase = {
    focusDistance: uniforms.uFocusDistance.value,
    fStop: uniforms.uFStop.value,
    maxBlur: uniforms.uMaxBlur.value,
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: CINEMATIC_DOF_SHADER.vertexShader,
    fragmentShader: CINEMATIC_DOF_SHADER.fragmentShader,
    depthTest: false,
    depthWrite: false,
    toneMapped: true,
  });
  const geometry = new THREE.PlaneGeometry(2, 2);
  const quad = new THREE.Mesh(geometry, material);
  quad.frustumCulled = false;
  const postScene = new THREE.Scene();
  postScene.add(quad);
  const postCamera = new THREE.Camera();

  const update = (params = {}) => {
    applyLensParams(uniforms, params);
    if (params.focusDistance !== undefined) lensBase.focusDistance = uniforms.uFocusDistance.value;
    if (params.fStop !== undefined || params.aperture !== undefined) lensBase.fStop = uniforms.uFStop.value;
    if (params.maxBlur !== undefined) lensBase.maxBlur = uniforms.uMaxBlur.value;
    if (params.focalLength !== undefined) {
      focalLengthOverride = clamp(finite(params.focalLength, 50), 1, 500);
      uniforms.uFocalLength.value = focalLengthOverride;
    }
    return getState();
  };
  const getState = () => ({
    focusDistance: uniforms.uFocusDistance.value,
    fStop: uniforms.uFStop.value,
    aperture: 1 / uniforms.uFStop.value,
    maxBlur: uniforms.uMaxBlur.value,
    blades: uniforms.uBlades.value,
    bladeRotation: uniforms.uBladeRotation.value,
    anamorphicSqueeze: uniforms.uAnamorphicSqueeze.value,
    focalLength: uniforms.uFocalLength.value,
  });
  const seek = (progress, pullOptions = {}) => {
    const params = dofPullCurve(progress, { ...lensBase, ...pullOptions });
    applyLensParams(uniforms, params);
    return getState();
  };
  const setSize = (nextWidth, nextHeight) => {
    const w = Math.max(1, Math.round(nextWidth));
    const h = Math.max(1, Math.round(nextHeight));
    target.setSize(w, h);
    uniforms.uResolution.value.set(w, h);
    uniforms.uPixelRatio.value = Math.max(0.01, finite(renderer.getPixelRatio?.(), 1));
  };
  const render = (outputTarget = null) => {
    const previousTarget = renderer.getRenderTarget?.() || null;
    const previousFace = renderer.getActiveCubeFace?.() ?? 0;
    const previousMip = renderer.getActiveMipmapLevel?.() ?? 0;
    uniforms.uCameraNear.value = camera.near;
    uniforms.uCameraFar.value = camera.far;
    if (focalLengthOverride === null) uniforms.uFocalLength.value = camera.getFocalLength();
    try {
      renderer.setRenderTarget(target);
      renderer.clear(true, true, false);
      renderer.render(scene, camera);
      renderer.setRenderTarget(outputTarget);
      renderer.render(postScene, postCamera);
      const gl = renderer.getContext?.();
      if (gl && typeof gl.flush === 'function') gl.flush();
    } finally {
      renderer.setRenderTarget(previousTarget, previousFace, previousMip);
    }
  };
  const dispose = () => {
    geometry.dispose();
    material.dispose();
    target.dispose();
  };

  update(options);
  return { target, material, uniforms, update, seek, getState, setSize, render, dispose };
}
