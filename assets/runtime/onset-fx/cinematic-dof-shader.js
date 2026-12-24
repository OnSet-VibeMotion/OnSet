/**
 * Original WebGL2 optical bokeh shader for OnSet's shared Three.js runtime.
 * Mechanism study: MIT kajukabla/three-cinematic-dof, copyright 2026 kajukabla.
 * No upstream source is copied; see THIRD_PARTY_NOTICES.md.
 */
import * as THREE from 'three';

export const CINEMATIC_DOF_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

export const CINEMATIC_DOF_FRAG = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform highp sampler2D tDepth;
  uniform vec2 uResolution;
  uniform float uCameraNear;
  uniform float uCameraFar;
  uniform float uFocusDistance;
  uniform float uFStop;
  uniform float uMaxBlur;
  uniform float uPixelRatio;
  uniform int uBlades;
  uniform float uBladeRotation;
  uniform float uAnamorphicSqueeze;
  uniform float uFocalLength;
  uniform float uSensorWidth;
  uniform float uWorldScale;
  varying vec2 vUv;

  float onsetDofViewDistance(float depth) {
    float viewZ = (uCameraNear * uCameraFar) /
      ((uCameraFar - uCameraNear) * depth - uCameraFar);
    return max(uCameraNear, -viewZ);
  }

  float onsetDofSignedCoc(float distance) {
    float focal = max(0.001, uFocalLength * 0.001);
    float focus = max(focal * 1.01, uFocusDistance * uWorldScale);
    float subject = max(uCameraNear * uWorldScale, distance * uWorldScale);
    float diameter = focal / max(0.05, uFStop);
    float sensorCoc = diameter * focal * (subject - focus) /
      max(0.000001, subject * (focus - focal));
    float pixels = sensorCoc / max(0.001, uSensorWidth * 0.001) * uResolution.x;
    float maxBlur = uMaxBlur * max(0.01, uPixelRatio);
    return clamp(pixels, -maxBlur, maxBlur);
  }

  float onsetDofApertureRadius(vec2 direction) {
    if (uBlades < 3) return 1.0;
    float blades = float(uBlades);
    float sector = 6.28318530718 / blades;
    float angle = atan(direction.y, direction.x) + uBladeRotation;
    float folded = mod(angle, sector) - sector * 0.5;
    return cos(3.14159265359 / blades) / max(0.05, cos(folded));
  }

  vec4 onsetDofGather(vec4 center, float centerDistance, float centerCoc) {
    vec3 sum = center.rgb;
    float weightSum = 1.0;
    float centerAbs = abs(centerCoc);
    float maxBlur = uMaxBlur * max(0.01, uPixelRatio);
    for (int i = 0; i < 48; i++) {
      float sampleIndex = float(i) + 0.5;
      float radius = sqrt(sampleIndex / 48.0);
      float angle = sampleIndex * 2.39996322973;
      vec2 direction = vec2(cos(angle), sin(angle));
      vec2 disk = direction * radius * onsetDofApertureRadius(direction);
      disk.x /= max(1.0, uAnamorphicSqueeze);
      vec2 offset = disk * maxBlur / max(uResolution, vec2(1.0));
      vec2 sampleUv = clamp(vUv + offset, vec2(0.0001), vec2(0.9999));
      vec4 sampleColor = texture2D(tDiffuse, sampleUv);
      float sampleDistance = onsetDofViewDistance(texture2D(tDepth, sampleUv).x);
      float sampleCoc = onsetDofSignedCoc(sampleDistance);
      float tapDistance = length(disk * maxBlur);
      float reach = max(centerAbs, abs(sampleCoc));
      float weight = smoothstep(max(0.0, tapDistance - 1.0), tapDistance + 1.0, reach);
      if (centerCoc < 0.0 && sampleDistance > centerDistance + 0.05) weight *= 0.12;
      sum += sampleColor.rgb * weight;
      weightSum += weight;
    }
    return vec4(sum / max(1.0, weightSum), center.a);
  }

  void main() {
    vec4 center = texture2D(tDiffuse, vUv);
    vec4 resolved = center;
    if (uMaxBlur >= 0.01) {
      float centerDistance = onsetDofViewDistance(texture2D(tDepth, vUv).x);
      float centerCoc = onsetDofSignedCoc(centerDistance);
      resolved = onsetDofGather(center, centerDistance, centerCoc);
    }
    gl_FragColor = resolved;
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export const CINEMATIC_DOF_SHADER = Object.freeze({
  uniforms: {
    tDiffuse: { value: null },
    tDepth: { value: null },
    uResolution: { value: new THREE.Vector2(1920, 1080) },
    uCameraNear: { value: 0.1 },
    uCameraFar: { value: 1000 },
    uFocusDistance: { value: 6 },
    uFStop: { value: 2.8 },
    uMaxBlur: { value: 24 },
    uPixelRatio: { value: 1 },
    uBlades: { value: 6 },
    uBladeRotation: { value: 0 },
    uAnamorphicSqueeze: { value: 1 },
    uFocalLength: { value: 50 },
    uSensorWidth: { value: 36 },
    uWorldScale: { value: 1 },
  },
  vertexShader: CINEMATIC_DOF_VERT,
  fragmentShader: CINEMATIC_DOF_FRAG,
});
