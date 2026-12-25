/**
 * Original analytic thermal GLSL primitives for OnSet's offline WebGL2 runtime.
 * Mechanism study: MIT maxliebscher/FireyJS, copyright 2026 Max Liebscher and
 * FireyJS contributors. No upstream source or texture is copied; see notices.
 */

export const FIRE_VOLUME_VERT = /* glsl */ `
  varying vec3 vFireLocal;
  void main() {
    vFireLocal = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FIRE_FIELD_GLSL = /* glsl */ `
  float onsetThermalField(vec3 p) {
    float broad = sin(p.x * 2.7 + sin(p.z * 1.9)) * cos(p.y * 2.3 - p.z * 1.7);
    float folded = sin(dot(p, vec3(4.1, 3.3, 3.7)) + sin(p.y * 3.9 + p.x));
    float detail = cos(dot(p, vec3(8.3, 7.1, 6.7)) + broad * 1.8);
    return clamp(broad * 0.56 + folded * 0.31 + detail * 0.13, -1.0, 1.0);
  }
`;

export const FIRE_VOLUME_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uSeed;
  uniform float uIntensity;
  uniform float uKind;
  uniform vec2 uWind;
  uniform float uSteam;
  uniform vec3 uEdge;
  uniform vec3 uBody;
  uniform vec3 uCore;
  uniform vec3 uCameraLocal;
  uniform vec3 uRayDirectionLocal;
  uniform float uOrthographic;
  uniform highp sampler2D tSceneDepth;
  uniform float uHasSceneDepth;
  uniform vec2 uDepthResolution;
  uniform vec4 uViewport;
  uniform mat4 uProjectionInverse;
  uniform mat4 uCameraToLocal;
  varying vec3 vFireLocal;
  ${FIRE_FIELD_GLSL}

  vec2 onsetThermalBox(vec3 origin, vec3 ray) {
    vec3 inverseRay = 1.0 / (ray + vec3(0.000001));
    vec3 a = (vec3(-1.0) - origin) * inverseRay;
    vec3 b = (vec3(1.0) - origin) * inverseRay;
    vec3 lower = min(a, b);
    vec3 upper = max(a, b);
    return vec2(max(lower.x, max(lower.y, lower.z)), min(upper.x, min(upper.y, upper.z)));
  }

  vec2 onsetThermalDensity(vec3 p) {
    float y = clamp(p.y * 0.5 + 0.5, 0.0, 1.0);
    if (uKind > 1.5) {
      vec2 xz = p.xz - uWind * y * y;
      vec3 drift = vec3(xz.x * 2.1, p.y * 1.8 - uTime * 0.38, xz.y * 2.1);
      drift += vec3(uSeed * 0.017, uSeed * 0.011, uSeed * 0.023);
      float field = onsetThermalField(drift);
      float width = mix(0.1, 0.92, pow(y, 0.62));
      float radial = length(xz) + field * (0.025 + y * 0.1);
      float billow = 1.0 - smoothstep(width * 0.36, width, radial);
      float fade = uSteam > 0.5 ? 1.0 - smoothstep(0.38, 1.0, y) : 1.0 - smoothstep(0.7, 1.0, y);
      float density = billow * smoothstep(0.0, 0.025, y) * fade * clamp(0.72 + field * 0.3, 0.12, 1.0);
      return vec2(density, 0.2 + field * 0.12);
    }
    vec3 advected = vec3(p.x * 1.35, p.y * 1.1 - uTime * 1.75, p.z * 1.35);
    advected += vec3(uSeed * 0.017, uSeed * 0.011, uSeed * 0.023);
    float field = onsetThermalField(advected);
    vec2 lean = vec2(sin(y * 5.2 - uTime * 1.7 + uSeed), cos(y * 4.1 - uTime * 1.3));
    vec2 xz = p.xz + lean * y * y * 0.18;
    float width = uKind > 0.5 ? mix(0.18, 0.64, y) : mix(0.72, 0.06, pow(y, 0.75));
    float radial = length(xz) + field * (0.05 + y * 0.12);
    float body = 1.0 - smoothstep(width * 0.42, width, radial);
    float vertical = smoothstep(0.0, 0.06, y) * (1.0 - smoothstep(0.74, 1.0, y));
    float density = body * vertical * clamp(0.76 + field * 0.34, 0.08, 1.1);
    float core = exp(-radial * radial * 7.0) * (1.0 - smoothstep(0.55, 1.0, y));
    float shock = 0.0;
    if (uKind > 0.5) {
      shock = pow(0.5 + 0.5 * cos(y * 44.0), 10.0) * exp(-y * 3.8) * core;
      density += shock * 0.72;
    }
    float heat = clamp(density * (1.16 - y * 0.64) + core * 0.4 + shock, 0.0, 1.0);
    return vec2(density, heat);
  }

  void main() {
    bool orthographic = uOrthographic > 0.5;
    vec3 ray = orthographic ? normalize(uRayDirectionLocal) : normalize(vFireLocal - uCameraLocal);
    // Back-face fragments identify the exit point. Move one box diagonal upstream
    // to get a per-pixel parallel ray origin for an orthographic camera.
    vec3 origin = orthographic ? vFireLocal - ray * 4.0 : uCameraLocal;
    vec2 hit = onsetThermalBox(origin, ray);
    float nearT = max(0.0, hit.x);
    float farT = hit.y;
    if (uHasSceneDepth > 0.5) {
      vec2 depthUv = gl_FragCoord.xy / max(uDepthResolution, vec2(1.0));
      float depth = texture2D(tSceneDepth, clamp(depthUv, vec2(0.0), vec2(1.0))).x;
      vec2 viewportUv = (gl_FragCoord.xy - uViewport.xy) / max(uViewport.zw, vec2(1.0));
      vec4 viewPosition = uProjectionInverse * vec4(viewportUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
      vec3 sceneLocal = (uCameraToLocal * vec4(viewPosition.xyz / viewPosition.w, 1.0)).xyz;
      farT = min(farT, dot(sceneLocal - origin, ray));
    }
    if (farT <= nearT) discard;
    float stepLength = (farT - nearT) / 14.0;
    vec3 radiance = vec3(0.0);
    float transmission = 1.0;
    for (int i = 0; i < 14; i++) {
      float t = nearT + (float(i) + 0.5) * stepLength;
      vec2 sampleValue = onsetThermalDensity(origin + ray * t);
      float alpha = 1.0 - exp(-sampleValue.x * uIntensity * stepLength * 3.4);
      vec3 color = mix(uEdge, uBody, smoothstep(0.04, 0.58, sampleValue.y));
      if (uKind < 1.5) color = mix(color, uCore, pow(smoothstep(0.38, 1.0, sampleValue.y), 2.0));
      radiance += transmission * color * alpha * (1.0 + sampleValue.y * 0.8);
      transmission *= 1.0 - alpha;
      if (transmission < 0.02) break;
    }
    float alpha = 1.0 - transmission;
    if (alpha < 0.002) discard;
    gl_FragColor = vec4(radiance, alpha);
    #include <colorspace_fragment>
  }
`;

export const LAVA_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const LAVA_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uSeed;
  uniform float uIntensity;
  uniform vec3 uEdge;
  uniform vec3 uBody;
  uniform vec3 uCore;
  varying vec2 vUv;
  ${FIRE_FIELD_GLSL}

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    vec2 drift = vec2(sin(uTime * 0.17 + uSeed), cos(uTime * 0.13 + uSeed)) * 0.22;
    vec3 q = vec3((p + drift) * 1.9, uSeed * 0.037 - uTime * 0.08);
    float broad = onsetThermalField(q);
    float folded = onsetThermalField(q * 2.15 + vec3(broad * 0.7));
    float seam = 1.0 - smoothstep(0.025, 0.16, abs(broad * 0.72 + folded * 0.42));
    float hot = clamp(seam * (0.82 + folded * 0.35) * uIntensity, 0.0, 1.0);
    vec3 crust = vec3(0.012, 0.009, 0.014) + max(0.0, folded) * vec3(0.055, 0.035, 0.03);
    vec3 molten = mix(uEdge, uBody, smoothstep(0.12, 0.72, hot));
    molten = mix(molten, uCore, pow(smoothstep(0.62, 1.0, hot), 2.0));
    vec3 color = mix(crust, molten * (1.0 + hot * 1.8), hot);
    gl_FragColor = vec4(color, 1.0);
    #include <colorspace_fragment>
  }
`;

export const EMBER_VERT = /* glsl */ `
  attribute vec4 aEmber;
  uniform float uTime;
  uniform float uSeed;
  uniform float uHeight;
  uniform float uRadius;
  varying float vLife;
  varying float vHeat;
  void main() {
    float age = fract(aEmber.x + uTime * (0.12 + aEmber.w * 0.22) + uSeed * 0.001);
    float angle = aEmber.y * 6.2831853 + age * (2.0 + aEmber.w * 3.0);
    float radius = aEmber.z * uRadius * (0.35 + age * 0.9);
    vec3 transformed = vec3(cos(angle) * radius, age * uHeight, sin(angle) * radius);
    vec4 mvPosition = modelViewMatrix * vec4(transformed, 1.0);
    vLife = smoothstep(0.0, 0.12, age) * (1.0 - smoothstep(0.65, 1.0, age));
    vHeat = 1.0 - age;
    gl_PointSize = clamp((3.0 + aEmber.w * 5.0) * vLife * (18.0 / max(1.0, -mvPosition.z)), 1.0, 18.0);
    gl_Position = projectionMatrix * mvPosition;
  }
`;

export const EMBER_FRAG = /* glsl */ `
  uniform vec3 uBody;
  uniform vec3 uCore;
  uniform float uIntensity;
  varying float vLife;
  varying float vHeat;
  void main() {
    float radius = length(gl_PointCoord - 0.5);
    if (radius > 0.5) discard;
    float glow = 1.0 - smoothstep(0.04, 0.5, radius);
    vec3 color = mix(uBody, uCore, vHeat * vHeat);
    gl_FragColor = vec4(color * (1.0 + vHeat), glow * vLife * uIntensity);
    #include <colorspace_fragment>
  }
`;
