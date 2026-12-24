/** Unified deterministic HDR cinema stage: procedural IBL, PBR, MSAA, optics and restrained bloom. */
import * as THREE from 'three';
import { createCinematicDoF } from '../onset-fx/cinematic-dof.js';
import { applyIBLStudio, IBL_PRESETS } from './ibl-studio.js';
import { createPBRMaterial, enforceScenePBR } from './pbr-materials.js';
import { createContactShadow } from './contact-shadow.js';
import {
  CINEMA_COMPOSITE_FRAGMENT,
  CINEMA_FULLSCREEN_VERTEX,
  CINEMA_GAUSSIAN_FRAGMENT,
  CINEMA_HDR_EXTRACT_FRAGMENT,
} from './cinema-shaders.js';

export const CINEMA_BLOOM_LIMITS = Object.freeze({ minThreshold: 1, maxStrength: 0.35, maxSamples: 8 });
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const finite = (value, fallback) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const dimension = (value, fallback) => Math.max(1, Math.round(finite(value, fallback)));

function resolveToneMapping(value) {
  if (typeof value === 'number') return value;
  if (value === 'ACESFilmic' || value === 'aces') return THREE.ACESFilmicToneMapping;
  if (value === 'AgX' || value === 'agx') return THREE.AgXToneMapping ?? THREE.ACESFilmicToneMapping;
  return THREE.AgXToneMapping ?? THREE.ACESFilmicToneMapping;
}

function halfTarget(width, height) {
  const target = new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
    stencilBuffer: false,
    samples: 0,
  });
  target.texture.name = 'Onset selective bloom';
  return target;
}

function shaderMaterial(fragmentShader, uniforms, toneMapped = false) {
  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader: CINEMA_FULLSCREEN_VERTEX,
    fragmentShader,
    depthTest: false,
    depthWrite: false,
    toneMapped,
  });
}

function defineTelemetry(target, key, getter) {
  if (!target) return null;
  const previous = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, enumerable: true, get: getter });
  return () => {
    if (Object.getOwnPropertyDescriptor(target, key)?.get !== getter) return;
    if (previous) Object.defineProperty(target, key, previous);
    else delete target[key];
  };
}

/** Create a complete offline stage. The renderer, scene and camera remain caller-owned. */
export function createCinemaStage(options = {}) {
  const cleanup = [];
  const renderer = options.renderer;
  const camera = options.camera;
  const initial = renderer ? {
    toneMapping: renderer.toneMapping,
    exposure: renderer.toneMappingExposure,
    outputColorSpace: renderer.outputColorSpace,
    shadowEnabled: renderer.shadowMap?.enabled,
    shadowType: renderer.shadowMap?.type,
    pixelRatio: renderer.getPixelRatio?.(),
    size: renderer.getSize
      ? renderer.getSize(new THREE.Vector2())
      : renderer.getDrawingBufferSize?.(new THREE.Vector2()),
    aspect: camera?.aspect,
  } : null;
  try {
    return buildCinemaStage(options, cleanup);
  } catch (error) {
    for (const release of [...cleanup].reverse()) {
      try { release(); } catch { /* Best-effort rollback must preserve the original error. */ }
    }
    try {
      if (initial) {
        renderer.toneMapping = initial.toneMapping;
        renderer.toneMappingExposure = initial.exposure;
        renderer.outputColorSpace = initial.outputColorSpace;
        if (renderer.shadowMap) {
          renderer.shadowMap.enabled = initial.shadowEnabled;
          renderer.shadowMap.type = initial.shadowType;
        }
        if (initial.pixelRatio !== undefined) renderer.setPixelRatio?.(initial.pixelRatio);
        if (initial.size) renderer.setSize?.(initial.size.x, initial.size.y, false);
        if (camera && initial.aspect !== undefined) {
          camera.aspect = initial.aspect;
          camera.updateProjectionMatrix?.();
        }
      }
    } catch { /* Keep the original initialization error. */ }
    throw error;
  }
}

function buildCinemaStage(options, cleanup) {
  const track = (resource) => {
    cleanup.push(() => resource.dispose());
    return resource;
  };
  const { renderer, scene, camera } = options;
  if (!renderer || !scene || !camera) throw new Error('createCinemaStage 需要 renderer、scene 与 camera');
  const presetName = options.preset || 'studio-softbox';
  const preset = IBL_PRESETS[presetName];
  if (!preset) throw new Error(`未知 Cinema 灯光预设：${presetName}`);
  const wantsDoF = Boolean(options.dof) && (typeof options.dof !== 'object' || options.dof.enabled !== false);
  if (wantsDoF && !camera.isPerspectiveCamera) throw new Error('createCinematicDoF requires a PerspectiveCamera');
  if (wantsDoF && (renderer.reversedDepthBuffer || renderer.capabilities?.reversedDepthBuffer)) {
    throw new Error('createCinematicDoF does not support reversed depth buffers');
  }
  const toneMapping = resolveToneMapping(options.toneMapping);
  renderer.toneMapping = toneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.setPixelRatio?.(1);
  const currentSize = renderer.getDrawingBufferSize
    ? renderer.getDrawingBufferSize(new THREE.Vector2())
    : renderer.getSize(new THREE.Vector2());
  let width = dimension(options.width, currentSize.x || 1920);
  let height = dimension(options.height, currentSize.y || 1080);
  renderer.setSize?.(width, height, false);
  if (camera.isPerspectiveCamera) {
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }

  const ibl = track(applyIBLStudio(renderer, scene, {
    ...(options.ibl || {}),
    preset: presetName,
    exposure: options.exposure ?? options.ibl?.exposure ?? preset.exposure,
    fog: options.fog ?? options.ibl?.fog ?? true,
    pmremFactory: options.pmremFactory ?? options.ibl?.pmremFactory,
  }));
  const samples = Math.round(clamp(finite(options.msaaSamples, 4), 0, CINEMA_BLOOM_LIMITS.maxSamples));
  const depthTexture = track(new THREE.DepthTexture(width, height, THREE.UnsignedIntType));
  const renderTarget = track(new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    stencilBuffer: false,
    depthTexture,
    samples,
  }));
  renderTarget.texture.name = 'Onset Cinema HDR MSAA';
  const bloomOptions = typeof options.bloom === 'object' ? options.bloom : {};
  const bloom = {
    enabled: options.bloom !== false && bloomOptions.enabled !== false,
    threshold: clamp(finite(bloomOptions.threshold, preset.bloomThreshold), CINEMA_BLOOM_LIMITS.minThreshold, 16),
    strength: clamp(finite(bloomOptions.strength, preset.bloomStrength), 0, CINEMA_BLOOM_LIMITS.maxStrength),
    radius: clamp(finite(bloomOptions.radius, 1), 0.25, 4),
  };
  const vignette = clamp(finite(options.vignette, 0.16), 0, 0.5);
  const grain = clamp(finite(options.grain, 0.012), 0, 0.05);
  const bloomA = bloom.enabled ? track(halfTarget(Math.max(1, Math.floor(width / 2)), Math.max(1, Math.floor(height / 2)))) : null;
  const bloomB = bloom.enabled ? track(halfTarget(bloomA.width, bloomA.height)) : null;
  const extractMaterial = track(shaderMaterial(CINEMA_HDR_EXTRACT_FRAGMENT, {
    tScene: { value: renderTarget.texture },
    uThreshold: { value: bloom.threshold },
  }));
  const blurMaterial = track(shaderMaterial(CINEMA_GAUSSIAN_FRAGMENT, {
    tInput: { value: null },
    uDirection: { value: new THREE.Vector2() },
  }));
  const compositeMaterial = track(shaderMaterial(CINEMA_COMPOSITE_FRAGMENT, {
    tScene: { value: renderTarget.texture },
    tBloom: { value: bloomA?.texture || renderTarget.texture },
    uBloomStrength: { value: bloom.enabled ? bloom.strength : 0 },
    uVignette: { value: vignette },
    uGrain: { value: grain },
    uFrame: { value: 0 },
    uSdrOutput: { value: 1 },
    uResolution: { value: new THREE.Vector2(width, height) },
  }, true));
  const postGeometry = track(new THREE.PlaneGeometry(2, 2));
  const postQuad = new THREE.Mesh(postGeometry, compositeMaterial);
  postQuad.frustumCulled = false;
  const postScene = new THREE.Scene();
  postScene.add(postQuad);
  const postCamera = new THREE.Camera();

  const dofOptions = typeof options.dof === 'object' ? options.dof : {};
  const dof = options.dof && dofOptions.enabled !== false
    ? track(createCinematicDoF(renderer, scene, camera, dofOptions))
    : null;
  const contactOptions = typeof options.contactShadow === 'object' ? options.contactShadow : {};
  const contactShadow = options.contactShadow
    ? track(createContactShadow(THREE, renderer, scene, camera, {
      width: Math.max(1, Math.floor(width / 2)), height: Math.max(1, Math.floor(height / 2)), ...contactOptions,
    }))
    : null;
  let ground = null;
  if (options.groundReflector) {
    const groundOptions = typeof options.groundReflector === 'object' ? options.groundReflector : {};
    const material = track(createPBRMaterial('matte-ceramic', {
      color: groundOptions.color ?? '#a8a39a', roughness: 0.34, metalness: 0.12,
      clearcoat: 0.42, clearcoatRoughness: 0.28, envMapIntensity: 0.85,
    }));
    ground = new THREE.Mesh(track(new THREE.PlaneGeometry(groundOptions.size || 40, groundOptions.size || 40)), material);
    ground.name = 'Onset rough reflective cyclorama';
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = finite(groundOptions.y, -0.015);
    ground.receiveShadow = true;
    ground.userData.onsetSkipPBR = true;
    scene.add(ground);
    cleanup.push(() => scene.remove(ground));
  }

  let disposed = false;
  let lastFrame = null;
  let pbrStats = { pbrCoverageRatio: 1 };
  const getTelemetry = () => Object.freeze({
    preset: presetName,
    hasIBL: scene.environment === ibl.envMap,
    toneMapping,
    toneMappingName: toneMapping === THREE.AgXToneMapping ? 'AgX' : 'ACESFilmic',
    exposure: renderer.toneMappingExposure,
    msaaSamples: samples,
    bloom: Object.freeze({ ...bloom }),
    dof: Object.freeze(dof ? { enabled: true, ...dof.getState() } : { enabled: false }),
    contactShadow: Boolean(contactShadow),
    groundReflector: Boolean(ground),
    fog: Boolean(scene.fog),
    pbrCoverage: pbrStats.pbrCoverageRatio,
    lastFrame,
    disposed,
  });
  const restoreSceneTelemetry = defineTelemetry(scene.userData, 'onsetCinemaStage', getTelemetry);
  cleanup.push(() => restoreSceneTelemetry?.());
  const restoreGlobalTelemetry = defineTelemetry(typeof window !== 'undefined' ? globalThis : null, '__ONSET_CINEMA_STAGE__', getTelemetry);
  cleanup.push(() => restoreGlobalTelemetry?.());

  const prepareScene = () => {
    if (disposed) throw new Error('Cinema stage 已释放');
    pbrStats = options.enforcePBR === false
      ? { inspectedMeshes: 0, upgradedMeshes: 0, skippedCustomShaders: 0, pbrCoverageRatio: 1 }
      : enforceScenePBR(scene, { cache: options.pbrCache, textureSize: options.pbrTextureSize });
    return pbrStats;
  };
  const draw = (target, material, clear = true) => {
    postQuad.material = material;
    renderer.setRenderTarget(target);
    if (clear) renderer.clear?.(true, true, false);
    renderer.render(postScene, postCamera);
  };
  const render = (frameIndex = 0, outputTarget = null) => {
    if (disposed) throw new Error('Cinema stage 已释放');
    const frame = Math.max(0, Math.round(finite(frameIndex, 0)));
    const previousTarget = renderer.getRenderTarget?.() || null;
    const previousFace = renderer.getActiveCubeFace?.() ?? 0;
    const previousMip = renderer.getActiveMipmapLevel?.() ?? 0;
    const previousAutoClear = renderer.autoClear;
    const previousViewport = previousTarget === null ? null : renderer.getCurrentViewport(new THREE.Vector4());
    const gl = previousTarget === null ? null : renderer.getContext?.();
    const previousScissor = gl ? new THREE.Vector4(...gl.getParameter(gl.SCISSOR_BOX)) : null;
    const previousScissorTest = gl ? gl.isEnabled(gl.SCISSOR_TEST) : null;
    try {
      renderer.autoClear = true;
      if (dof) {
        dof.render(renderTarget);
        if (contactShadow) {
          renderer.setRenderTarget(renderTarget);
          contactShadow.render();
        }
      } else {
        renderer.setRenderTarget(renderTarget);
        renderer.clear?.(true, true, false);
        renderer.render(scene, camera);
        contactShadow?.render();
      }
      if (bloom.enabled) {
        draw(bloomA, extractMaterial);
        blurMaterial.uniforms.tInput.value = bloomA.texture;
        blurMaterial.uniforms.uDirection.value.set(bloom.radius / bloomA.width, 0);
        draw(bloomB, blurMaterial);
        blurMaterial.uniforms.tInput.value = bloomB.texture;
        blurMaterial.uniforms.uDirection.value.set(0, bloom.radius / bloomA.height);
        draw(bloomA, blurMaterial);
      }
      compositeMaterial.uniforms.uFrame.value = frame;
      compositeMaterial.uniforms.uSdrOutput.value = outputTarget === null ? 1 : 0;
      draw(outputTarget, compositeMaterial);
      renderer.getContext?.().flush?.();
      lastFrame = frame;
      return getTelemetry();
    } finally {
      renderer.autoClear = previousAutoClear;
      renderer.setRenderTarget(previousTarget, previousFace, previousMip);
      if (previousTarget !== null) {
        renderer.setViewport(previousViewport);
        if (previousScissor) renderer.setScissor(previousScissor);
        if (previousScissorTest !== null) renderer.setScissorTest(previousScissorTest);
      }
    }
  };
  const resize = (nextWidth, nextHeight) => {
    if (disposed) throw new Error('Cinema stage 已释放');
    width = dimension(nextWidth, width);
    height = dimension(nextHeight, height);
    renderer.setSize?.(width, height, false);
    if (camera.isPerspectiveCamera) {
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    }
    renderTarget.setSize(width, height);
    if (bloomA) {
      const w = Math.max(1, Math.floor(width / 2));
      const h = Math.max(1, Math.floor(height / 2));
      bloomA.setSize(w, h);
      bloomB.setSize(w, h);
    }
    compositeMaterial.uniforms.uResolution.value.set(width, height);
    dof?.setSize(width, height);
    if (contactShadow) {
      const w = Math.max(1, Math.floor(width / 2));
      const h = Math.max(1, Math.floor(height / 2));
      contactShadow.depthTarget.setSize(w, h);
      contactShadow.material.uniforms.uTexel.value.set(1 / w, 1 / h);
    }
    return getTelemetry();
  };
  const setFocus = (params = {}) => {
    if (dof) return dof.update(params);
    if (params.focusDistance !== undefined) camera.focus = Math.max(0.01, finite(params.focusDistance, camera.focus || 6));
    return { enabled: false, focusDistance: camera.focus, ...params };
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const release of [...cleanup].reverse()) release();
  };
  prepareScene();
  return {
    renderer, scene, camera, ibl, envMap: ibl.envMap, lights: ibl.lights, renderTarget,
    bloomTargets: bloomA ? [bloomA, bloomB] : [], dof, contactShadow, ground,
    prepareScene, render, renderAt: render, resize, setFocus, updateDoF: setFocus, getTelemetry, dispose,
  };
}
