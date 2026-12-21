//! common: shared math constants and 2D rotation helper (MIT, adapted from gokayfem/shader-skills).

/// Mathematical constant pi.
const float PI = 3.14159265359;

/// Full circle constant 2*pi.
const float TAU = 6.28318530718;

/// 2D rotation matrix for angle a in radians.
/// @use rotating UVs, domain rotations, fBm octave decorrelation
mat2 rot2D(float a) {
  float s = sin(a);
  float c = cos(a);
  return mat2(c, -s, s, c);
}

/// Exact piecewise linear-RGB to sRGB transfer curve.
/// @use post-processing color output, palette matching, gamma-correct shading
vec3 linearToSRGB(vec3 c) {
  vec3 clamped = max(c, vec3(0.0));
  vec3 low = clamped * 12.92;
  vec3 high = 1.055 * pow(clamped, vec3(1.0 / 2.4)) - 0.055;
  return mix(low, high, step(vec3(0.0031308), clamped));
}

/// Narkowicz ACES filmic tone-mapping curve mapping HDR linear RGB into [0, 1].
/// @use HDR post-processing, bloom highlight compression, cinematic tone mapping
vec3 acesFilm(vec3 x) {
  vec3 c = max(x, vec3(0.0));
  return clamp((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14), 0.0, 1.0);
}
