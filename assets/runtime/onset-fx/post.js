/**
 * onset-fx/post.js — 确定性电影后处理管线（纯 ESM，依赖离线 three/addons）。
 *
 * 封装 EffectComposer + RenderPass + 可选 UnrealBloomPass + 自定义 OnsetPostShader：
 * - Bayer 4x4 有序像素抖动与色阶/色板量化
 * - 电影暗角（vignette）、轻度 RGB 色散（chromatic aberration）
 * - 移轴微距景深（tilt-shift blur）、外部 uTime 驱动的确定性胶片颗粒
 * - 渲染收口强制调用 gl.flush() 防止无头 Chromium 截出黑帧
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

export const POST_PRESETS = {
  cel: {
    bloom: { enabled: true, strength: 0.34, radius: 0.45, threshold: 0.92 },
    ditherStrength: 0.0,
    ditherScale: 2.0,
    colorSteps: 0.0,
    vignetteStrength: 0.18,
    vignetteSoftness: 0.56,
    vignetteColor: '#1a1530',
    chromaticAberration: 0.0008,
    tiltShiftAmount: 0.14,
    tiltShiftFocus: 0.52,
    tiltShiftBand: 0.3,
    grainStrength: 0.016,
    exposure: 1.0,
    saturation: 1.06,
    contrast: 1.04,
  },
  'iso-dither': {
    bloom: { enabled: true, strength: 0.28, radius: 0.38, threshold: 0.92 },
    ditherStrength: 0.65,
    ditherScale: 2.0,
    colorSteps: 9.0,
    vignetteStrength: 0.24,
    vignetteSoftness: 0.54,
    vignetteColor: '#09111f',
    chromaticAberration: 0.0006,
    tiltShiftAmount: 0.0,
    tiltShiftFocus: 0.5,
    tiltShiftBand: 0.35,
    grainStrength: 0.012,
    exposure: 1.04,
    saturation: 1.05,
    contrast: 1.05,
  },
  clean: {
    bloom: { enabled: false, strength: 0.0, radius: 0.3, threshold: 0.85 },
    ditherStrength: 0.0,
    ditherScale: 2.0,
    colorSteps: 0.0,
    vignetteStrength: 0.1,
    vignetteSoftness: 0.6,
    vignetteColor: '#0b0e18',
    chromaticAberration: 0.0,
    tiltShiftAmount: 0.0,
    tiltShiftFocus: 0.5,
    tiltShiftBand: 0.35,
    grainStrength: 0.01,
    exposure: 1.0,
    saturation: 1.0,
    contrast: 1.0,
  },
};

const OnsetPostShader = {
  uniforms: {
    tDiffuse: { value: null },
    uResolution: { value: new THREE.Vector2(1920, 1080) },
    uTime: { value: 0.0 },
    uDitherStrength: { value: 0.0 },
    uDitherScale: { value: 2.0 },
    uColorSteps: { value: 0.0 },
    uPaletteCount: { value: 0 },
    uPalette: {
      value: [
        new THREE.Color('#0e1624'),
        new THREE.Color('#24344d'),
        new THREE.Color('#2dd4bf'),
        new THREE.Color('#f59e0b'),
        new THREE.Color('#fb7185'),
        new THREE.Color('#f8fafc'),
        new THREE.Color('#38bdf8'),
        new THREE.Color('#818cf8'),
      ],
    },
    uVignetteStrength: { value: 0.14 },
    uVignetteSoftness: { value: 0.55 },
    uVignetteColor: { value: new THREE.Color('#0c1020') },
    uChromatic: { value: 0.0 },
    uTiltShift: { value: 0.0 },
    uTiltFocus: { value: 0.5 },
    uTiltBand: { value: 0.3 },
    uGrainStrength: { value: 0.015 },
    uExposure: { value: 1.0 },
    uSaturation: { value: 1.0 },
    uContrast: { value: 1.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uResolution;
    uniform float uTime;
    uniform float uDitherStrength;
    uniform float uDitherScale;
    uniform float uColorSteps;
    uniform int uPaletteCount;
    uniform vec3 uPalette[8];
    uniform float uVignetteStrength;
    uniform float uVignetteSoftness;
    uniform vec3 uVignetteColor;
    uniform float uChromatic;
    uniform float uTiltShift;
    uniform float uTiltFocus;
    uniform float uTiltBand;
    uniform float uGrainStrength;
    uniform float uExposure;
    uniform float uSaturation;
    uniform float uContrast;
    varying vec2 vUv;

    float bayer4x4(vec2 p) {
      int x = int(mod(floor(p.x), 4.0));
      int y = int(mod(floor(p.y), 4.0));
      int idx = y * 4 + x;
      if (idx == 0) return 0.0 / 16.0;
      if (idx == 1) return 8.0 / 16.0;
      if (idx == 2) return 2.0 / 16.0;
      if (idx == 3) return 10.0 / 16.0;
      if (idx == 4) return 12.0 / 16.0;
      if (idx == 5) return 4.0 / 16.0;
      if (idx == 6) return 14.0 / 16.0;
      if (idx == 7) return 6.0 / 16.0;
      if (idx == 8) return 3.0 / 16.0;
      if (idx == 9) return 11.0 / 16.0;
      if (idx == 10) return 1.0 / 16.0;
      if (idx == 11) return 9.0 / 16.0;
      if (idx == 12) return 15.0 / 16.0;
      if (idx == 13) return 7.0 / 16.0;
      if (idx == 14) return 13.0 / 16.0;
      return 5.0 / 16.0;
    }

    float hash12(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    vec3 sampleScene(vec2 uv) {
      if (uChromatic > 0.00001) {
        vec2 offset = (uv - 0.5) * uChromatic * 2.0;
        float r = texture2D(tDiffuse, clamp(uv + offset, 0.001, 0.999)).r;
        float g = texture2D(tDiffuse, clamp(uv, 0.001, 0.999)).g;
        float b = texture2D(tDiffuse, clamp(uv - offset, 0.001, 0.999)).b;
        return vec3(r, g, b);
      }
      return texture2D(tDiffuse, clamp(uv, 0.001, 0.999)).rgb;
    }

    vec3 linearToSRGB(vec3 c) {
      vec3 clamped = max(c, vec3(0.0));
      vec3 low = clamped * 12.92;
      vec3 high = 1.055 * pow(clamped, vec3(1.0 / 2.4)) - 0.055;
      return mix(low, high, step(vec3(0.0031308), clamped));
    }

    vec3 softToneMap(vec3 c) {
      return (c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14);
    }

    vec3 nearestPalette(vec3 col) {
      vec3 best = linearToSRGB(uPalette[0]);
      float bestDist = 1e9;
      for (int i = 0; i < 8; i++) {
        if (i >= uPaletteCount) break;
        vec3 pal = linearToSRGB(uPalette[i]);
        vec3 d = col - pal;
        float dist = dot(d, d);
        if (dist < bestDist) {
          bestDist = dist;
          best = pal;
        }
      }
      return best;
    }

    void main() {
      vec3 col = sampleScene(vUv);

      if (uTiltShift > 0.001) {
        float blurAmt = smoothstep(uTiltBand, uTiltBand + 0.32, abs(vUv.y - uTiltFocus)) * uTiltShift;
        if (blurAmt > 0.001) {
          vec2 texel = (vec2(1.0) / max(uResolution, vec2(1.0))) * (blurAmt * 6.0);
          vec3 acc = col * 0.28;
          acc += sampleScene(vUv + vec2(texel.x, 0.0)) * 0.18;
          acc += sampleScene(vUv - vec2(texel.x, 0.0)) * 0.18;
          acc += sampleScene(vUv + vec2(0.0, texel.y)) * 0.18;
          acc += sampleScene(vUv - vec2(0.0, texel.y)) * 0.18;
          col = acc;
        }
      }

      // 线性 HDR 缓冲先做曝光与柔和色调映射，再转 sRGB 进行抖动/颗粒/暗角，防止过曝或暗部死黑。
      col = softToneMap(max(col, vec3(0.0)) * uExposure);
      col = linearToSRGB(clamp(col, 0.0, 1.0));

      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(luma), col, uSaturation);
      col = (col - 0.5) * uContrast + 0.5;
      col = clamp(col, 0.0, 1.0);

      if (uDitherStrength > 0.001) {
        vec2 px = floor(gl_FragCoord.xy / max(1.0, uDitherScale));
        float b = bayer4x4(px) - 0.5;
        vec3 dithered = col;
        if (uPaletteCount > 1) {
          dithered = nearestPalette(clamp(col + b * 0.16, 0.0, 1.0));
        } else {
          float steps = max(3.0, uColorSteps);
          dithered = floor(clamp(col + b / steps, 0.0, 1.0) * steps + 0.5) / steps;
        }
        col = mix(col, dithered, clamp(uDitherStrength, 0.0, 1.0));
      }

      if (uGrainStrength > 0.0005) {
        float frameBucket = floor(uTime * 30.0);
        float g = hash12(gl_FragCoord.xy + vec2(frameBucket * 19.31, frameBucket * 7.13)) - 0.5;
        col = clamp(col + g * uGrainStrength, 0.0, 1.0);
      }

      if (uVignetteStrength > 0.001) {
        vec2 d = (vUv - 0.5) * vec2(uResolution.x / max(1.0, uResolution.y), 1.0);
        float vig = smoothstep(uVignetteSoftness, uVignetteSoftness + 0.58, length(d));
        col = mix(col, linearToSRGB(uVignetteColor), vig * uVignetteStrength);
      }

      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

/**
 * 创建确定性后处理管线：支持预设名（'cel' | 'iso-dither' | 'clean'）或自定义参数对象。
 */
export function createPostPipeline(renderer, scene, camera, presetOrOptions = 'clean') {
  const base =
    typeof presetOrOptions === 'string'
      ? { ...(POST_PRESETS[presetOrOptions] || POST_PRESETS.clean) }
      : {
          ...(POST_PRESETS[presetOrOptions?.preset] || POST_PRESETS.clean),
          ...presetOrOptions,
          bloom: {
            ...(POST_PRESETS[presetOrOptions?.preset]?.bloom || POST_PRESETS.clean.bloom),
            ...(presetOrOptions?.bloom || {}),
          },
        };

  const size = new THREE.Vector2();
  renderer.getSize(size);
  const w = Math.max(1, Math.round(size.x || renderer.domElement.width || 1920));
  const h = Math.max(1, Math.round(size.y || renderer.domElement.height || 1080));

  const wantsAA = base.antialias !== false;
  const maxSamples = renderer.capabilities?.isWebGL2 ? Number(renderer.capabilities.maxSamples || 0) : 0;
  const samples = wantsAA ? Math.min(4, maxSamples) : 0;
  const target = new THREE.WebGLRenderTarget(w, h, {
    type: THREE.HalfFloatType,
    samples,
  });
  const composer = new EffectComposer(renderer, target);
  composer.setPixelRatio(1);
  composer.setSize(w, h);

  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);

  let bloomPass = null;
  if (base.bloom && base.bloom.enabled) {
    bloomPass = new UnrealBloomPass(
      new THREE.Vector2(w, h),
      Number(base.bloom.strength ?? 0.35),
      Number(base.bloom.radius ?? 0.4),
      Number(base.bloom.threshold ?? 0.78),
    );
    composer.addPass(bloomPass);
  }

  const gradePass = new ShaderPass(OnsetPostShader);
  composer.addPass(gradePass);

  const applyParams = (p) => {
    const u = gradePass.uniforms;
    if (p.ditherStrength !== undefined) u.uDitherStrength.value = Number(p.ditherStrength);
    if (p.ditherScale !== undefined) u.uDitherScale.value = Number(p.ditherScale);
    if (p.colorSteps !== undefined) u.uColorSteps.value = Number(p.colorSteps);
    if (Array.isArray(p.palette) && p.palette.length > 0) {
      const count = Math.min(8, p.palette.length);
      u.uPaletteCount.value = count;
      for (let i = 0; i < count; i++) {
        u.uPalette.value[i].set(p.palette[i]);
      }
    }
    if (p.vignetteStrength !== undefined) u.uVignetteStrength.value = Number(p.vignetteStrength);
    if (p.vignetteSoftness !== undefined) u.uVignetteSoftness.value = Number(p.vignetteSoftness);
    if (p.vignetteColor !== undefined) u.uVignetteColor.value.set(p.vignetteColor);
    if (p.chromaticAberration !== undefined) u.uChromatic.value = Number(p.chromaticAberration);
    if (p.tiltShiftAmount !== undefined) u.uTiltShift.value = Number(p.tiltShiftAmount);
    if (p.tiltShiftFocus !== undefined) u.uTiltFocus.value = Number(p.tiltShiftFocus);
    if (p.tiltShiftBand !== undefined) u.uTiltBand.value = Number(p.tiltShiftBand);
    if (p.grainStrength !== undefined) u.uGrainStrength.value = Number(p.grainStrength);
    if (p.exposure !== undefined) u.uExposure.value = Number(p.exposure);
    if (p.saturation !== undefined) u.uSaturation.value = Number(p.saturation);
    if (p.contrast !== undefined) u.uContrast.value = Number(p.contrast);
    if (bloomPass && p.bloom) {
      if (p.bloom.strength !== undefined) bloomPass.strength = Number(p.bloom.strength);
      if (p.bloom.radius !== undefined) bloomPass.radius = Number(p.bloom.radius);
      if (p.bloom.threshold !== undefined) bloomPass.threshold = Number(p.bloom.threshold);
    }
  };

  gradePass.uniforms.uResolution.value.set(w, h);
  applyParams(base);

  const setTime = (timeSeconds) => {
    gradePass.uniforms.uTime.value = Number(timeSeconds) || 0;
  };

  const setSize = (nextW, nextH) => {
    const rw = Math.max(1, Math.round(nextW));
    const rh = Math.max(1, Math.round(nextH));
    composer.setSize(rw, rh);
    gradePass.uniforms.uResolution.value.set(rw, rh);
    if (bloomPass) bloomPass.resolution.set(rw, rh);
  };

  const render = (timeSeconds = 0) => {
    setTime(timeSeconds);
    // 显式传 0 避免 EffectComposer 内部调用 Timer 读取真实时钟。
    composer.render(0);
    const gl = renderer.getContext();
    if (gl && typeof gl.flush === 'function') gl.flush();
  };

  const dispose = () => {
    if (bloomPass && typeof bloomPass.dispose === 'function') bloomPass.dispose();
    gradePass.dispose();
    composer.dispose();
    target.dispose();
  };

  return {
    composer,
    renderPass,
    bloomPass,
    gradePass,
    setSize,
    setTime,
    update: applyParams,
    render,
    dispose,
  };
}
