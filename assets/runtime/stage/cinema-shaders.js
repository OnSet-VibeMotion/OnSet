/** Fixed-cost HDR post shaders. The only varying input is the explicitly supplied frame index. */
export const CINEMA_FULLSCREEN_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

export const CINEMA_HDR_EXTRACT_FRAGMENT = /* glsl */ `
  uniform sampler2D tScene;
  uniform float uThreshold;
  varying vec2 vUv;
  void main() {
    vec3 color = max(texture2D(tScene, vUv).rgb, vec3(0.0));
    float peak = max(color.r, max(color.g, color.b));
    float contribution = max(peak - uThreshold, 0.0) / max(peak, 0.00001);
    gl_FragColor = vec4(color * contribution, 1.0);
  }
`;

export const CINEMA_GAUSSIAN_FRAGMENT = /* glsl */ `
  uniform sampler2D tInput;
  uniform vec2 uDirection;
  varying vec2 vUv;
  void main() {
    vec3 color = texture2D(tInput, vUv).rgb * 0.227027;
    color += texture2D(tInput, vUv + uDirection * 1.384615).rgb * 0.316216;
    color += texture2D(tInput, vUv - uDirection * 1.384615).rgb * 0.316216;
    color += texture2D(tInput, vUv + uDirection * 3.230769).rgb * 0.070270;
    color += texture2D(tInput, vUv - uDirection * 3.230769).rgb * 0.070270;
    gl_FragColor = vec4(color, 1.0);
  }
`;

export const CINEMA_COMPOSITE_FRAGMENT = /* glsl */ `
  uniform sampler2D tScene;
  uniform sampler2D tBloom;
  uniform float uBloomStrength;
  uniform float uVignette;
  uniform float uGrain;
  uniform float uFrame;
  uniform float uSdrOutput;
  uniform vec2 uResolution;
  varying vec2 vUv;

  float frameHash(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }

  void main() {
    vec4 source = texture2D(tScene, vUv);
    vec3 bloom = texture2D(tBloom, vUv).rgb;
    vec3 color = max(source.rgb + bloom * uBloomStrength, vec3(0.0));
    vec2 centered = (vUv - 0.5) * vec2(uResolution.x / max(uResolution.y, 1.0), 1.0);
    float vignette = smoothstep(0.32, 0.92, length(centered));
    color *= 1.0 - vignette * uVignette;
    gl_FragColor = vec4(color, source.a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    float grain = (frameHash(vec3(gl_FragCoord.xy, uFrame)) - 0.5) * uGrain;
    if (uSdrOutput > 0.5) {
      gl_FragColor.rgb = clamp(gl_FragColor.rgb + grain, 0.0, 1.0);
    } else {
      // Ordinary render targets stay linear HDR: tone mapping is skipped by Three.js.
      gl_FragColor.rgb = max(gl_FragColor.rgb + grain, vec3(0.0));
    }
  }
`;
