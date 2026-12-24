// Clean-room WebGL2 directional contact-shadow helper for OnSet's three.module.js runtime.
// Design informed by Apache-2.0 google/three-live PR #454 (Copyright 2026 Google LLC;
// https://github.com/google/three-live/blob/main/LICENSE). No upstream source is bundled.

const vertexShader = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

/** Depth-only, short-range light-direction march; returns a multiplicative shade. */
export const contactShadowFragmentShader = /* glsl */ `
uniform sampler2D tDepth;
uniform mat4 uProjection;
uniform mat4 uInverseProjection;
uniform vec3 uLightDirection;
uniform vec2 uTexel;
uniform float uDistance;
uniform float uIntensity;
uniform float uThickness;
uniform float uSteps;
varying vec2 vUv;
vec3 viewPosition(vec2 uv, float depth) {
  vec4 p = uInverseProjection * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  return p.xyz / p.w;
}
void main() {
  float depth = texture2D(tDepth, vUv).x;
  if (depth >= 0.99999 || uIntensity <= 0.0) {
    gl_FragColor = vec4(1.0);
    return;
  }
  vec3 origin = viewPosition(vUv, depth);
  float distanceFade = 1.0 - smoothstep(25.0, 45.0, -origin.z);
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float bias = max(0.003, -origin.z * 0.0015);
  float occlusion = 0.0;
  for (int i = 0; i < 12; i++) {
    if (float(i) >= uSteps) break;
    float fraction = (float(i) + 0.25 + jitter * 0.75) / uSteps;
    vec3 samplePosition = origin + uLightDirection * (fraction * uDistance);
    vec4 projected = uProjection * vec4(samplePosition, 1.0);
    vec2 sampleUv = projected.xy / projected.w * 0.5 + 0.5;
    if (sampleUv.x < 0.0 || sampleUv.x > 1.0 || sampleUv.y < 0.0 || sampleUv.y > 1.0) break;
    float sampleDepth = texture2D(tDepth, sampleUv).x;
    float sampleZ = viewPosition(sampleUv, sampleDepth).z;
    float difference = sampleZ - samplePosition.z;
    if (difference > bias && difference < uThickness) {
      float falloff = (1.0 - fraction) * (1.0 - smoothstep(uThickness * 0.5, uThickness, difference));
      occlusion = max(occlusion, falloff);
    }
  }
  float shade = 1.0 - occlusion * uIntensity * distanceFade;
  gl_FragColor = vec4(vec3(max(0.0, shade)), 1.0);
}`;

/** Find the strongest visible shadow-casting directional light, in view space. */
export function primaryDirectionalLightViewDirection(THREE, scene, camera, out = new THREE.Vector3()) {
  scene.updateMatrixWorld?.(true);
  camera.updateMatrixWorld?.(true);
  let selected = null;
  scene.traverseVisible?.((object) => {
    if (!object.isDirectionalLight || !object.castShadow || !object.layers.test(camera.layers)) return;
    if (!selected || object.intensity > selected.intensity) selected = object;
  });
  if (!selected || !(selected.intensity > 0)) return null;
  const position = new THREE.Vector3().setFromMatrixPosition(selected.matrixWorld);
  const target = selected.target;
  target?.updateMatrixWorld?.(true);
  const towardLight = position.sub(target ? new THREE.Vector3().setFromMatrixPosition(target.matrixWorld) : new THREE.Vector3());
  if (towardLight.lengthSq() < 1e-12) return null;
  towardLight.normalize().transformDirection(camera.matrixWorldInverse);
  return out.copy(towardLight);
}

function clampNumber(value, fallback, min, max) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

/**
 * Create one inexpensive depth + fullscreen multiply pass. Call render() immediately after
 * the regular scene render. The renderer's target, effective offscreen region and autoClear are restored.
 * Options: distance [0.01,2], intensity [0,1], thickness [0.005,0.5], steps [1,12],
 * width/height (defaults to half drawing-buffer resolution, at most 1024px wide).
 */
export function createContactShadow(THREE, renderer, scene, camera, options = {}) {
  if (!THREE?.WebGLRenderTarget || !renderer?.render || !scene || !camera) {
    throw new Error('createContactShadow 需要 THREE、WebGLRenderer、scene 与 camera');
  }
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  const scale = clampNumber(options.resolutionScale, 0.5, 0.1, 1);
  const width = Math.max(1, Math.floor(options.width ?? Math.min(1024, size.x * scale)));
  const height = Math.max(1, Math.floor(options.height ?? size.y * (width / size.x)));
  const depthTexture = new THREE.DepthTexture(width, height, THREE.UnsignedIntType);
  depthTexture.minFilter = THREE.NearestFilter;
  depthTexture.magFilter = THREE.NearestFilter;
  const depthTarget = new THREE.WebGLRenderTarget(width, height, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthTexture,
    depthBuffer: true,
    stencilBuffer: false,
  });
  const uniforms = {
    tDepth: { value: depthTexture },
    uProjection: { value: new THREE.Matrix4() },
    uInverseProjection: { value: new THREE.Matrix4() },
    uLightDirection: { value: new THREE.Vector3(0, 1, 0) },
    uTexel: { value: new THREE.Vector2(1 / width, 1 / height) },
    uDistance: { value: clampNumber(options.distance, 0.3, 0.01, 2) },
    uIntensity: { value: clampNumber(options.intensity, 0.55, 0, 1) },
    uThickness: { value: clampNumber(options.thickness, 0.075, 0.005, 0.5) },
    uSteps: { value: Math.round(clampNumber(options.steps, 8, 1, 12)) },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader: contactShadowFragmentShader,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    blending: THREE.CustomBlending,
    blendSrc: THREE.DstColorFactor,
    blendDst: THREE.ZeroFactor,
    blendEquation: THREE.AddEquation,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
    blendEquationAlpha: THREE.AddEquation,
  });
  const quadScene = new THREE.Scene();
  const quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  quadScene.add(quad);
  let disposed = false;

  return {
    depthTarget,
    material,
    setIntensity(value) {
      uniforms.uIntensity.value = clampNumber(value, 0.55, 0, 1);
    },
    setDistance(value) {
      uniforms.uDistance.value = clampNumber(value, 0.3, 0.01, 2);
    },
    render() {
      if (disposed) throw new Error('contact shadow 已释放');
      const lightDirection = primaryDirectionalLightViewDirection(THREE, scene, camera, uniforms.uLightDirection.value);
      if (!lightDirection || uniforms.uIntensity.value === 0) return false;
      camera.updateProjectionMatrix?.();
      uniforms.uProjection.value.copy(camera.projectionMatrix);
      uniforms.uInverseProjection.value.copy(camera.projectionMatrixInverse);
      const oldTarget = renderer.getRenderTarget();
      const oldCubeFace = renderer.getActiveCubeFace?.() ?? 0;
      const oldMipLevel = renderer.getActiveMipmapLevel?.() ?? 0;
      const oldAutoClear = renderer.autoClear;
      // A target rebind restores target-owned regions, losing renderer-level overrides.
      // Null targets already reapply logical regions with DPR scaling in setRenderTarget().
      const oldViewport = oldTarget === null ? null : renderer.getCurrentViewport(new THREE.Vector4());
      const gl = oldTarget === null ? null : renderer.getContext();
      const oldScissor = gl === null ? null : new THREE.Vector4(...gl.getParameter(gl.SCISSOR_BOX));
      const oldScissorTest = gl === null ? null : gl.isEnabled(gl.SCISSOR_TEST);
      const restoreTarget = () => {
        renderer.setRenderTarget(oldTarget, oldCubeFace, oldMipLevel);
        if (oldTarget !== null) {
          renderer.setViewport(oldViewport);
          renderer.setScissor(oldScissor);
          renderer.setScissorTest(oldScissorTest);
        }
      };
      try {
        renderer.setRenderTarget(depthTarget);
        renderer.autoClear = true;
        if (renderer.autoClearDepth === false) renderer.clearDepth();
        renderer.render(scene, camera);
        restoreTarget();
        renderer.autoClear = false;
        renderer.render(quadScene, quadCamera);
      } finally {
        renderer.autoClear = oldAutoClear;
        restoreTarget();
      }
      return true;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      quad.geometry.dispose();
      material.dispose();
      depthTarget.dispose();
      depthTexture.dispose();
    },
  };
}
