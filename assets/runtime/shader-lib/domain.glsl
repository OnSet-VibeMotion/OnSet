//! domain: domain warping and bounded spatial repetition (MIT, adapted from gokayfem/shader-skills).

/// Two-level 2D fBm domain warping returning warped scalar noise in [-1, 1].
/// @use painterly clouds, nebula swirls, liquid marble, atmospheric flow
float domainWarp2(vec2 p, float time, float strength) {
  vec2 q = vec2(
    fbm2(p + vec2(0.0, 0.0) + vec2(time * 0.12, -time * 0.08)),
    fbm2(p + vec2(5.2, 1.3) + vec2(-time * 0.1, time * 0.14))
  );
  vec2 r = vec2(
    fbm2(p + strength * q + vec2(1.7, 9.2) + vec2(time * 0.15, 0.0)),
    fbm2(p + strength * q + vec2(8.3, 2.8) + vec2(0.0, time * 0.12))
  );
  return fbm2(p + strength * r);
}

/// 3D fBm domain warping returning warped scalar density in [-1, 1].
/// @use volumetric smoke, aurora curtains, billowing fog
float domainWarp3(vec3 p, float time, float strength) {
  vec3 q = vec3(
    fbm3(p + vec3(0.0, time * 0.1, 0.0)),
    fbm3(p + vec3(5.2, 1.3, 3.7) - vec3(time * 0.08, 0.0, 0.0)),
    fbm3(p + vec3(2.8, 7.4, 1.9) + vec3(0.0, 0.0, time * 0.09))
  );
  return fbm3(p + strength * q);
}

/// Finite 3D spatial repetition along grid spacing s clamped to [-limit, limit].
/// @use colonnades, modular architecture, instanced SDF grids
vec3 opRepLim(vec3 p, float s, vec3 limit) {
  return p - s * clamp(floor(p / s + 0.5), -limit, limit);
}
