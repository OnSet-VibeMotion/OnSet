//! hash: portable GPU-consistent sin-free float hashes (MIT, Dave Hoskins / gokayfem/shader-skills).

/// Deterministic 2D -> 1D hash in [0, 1) without sin() GPU divergence.
/// @use procedural grain, cell seeds, value noise
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

/// Deterministic 2D -> 2D hash in [0, 1)^2 without sin() GPU divergence.
/// @use Voronoi cell offsets, jittered sampling, stochastic dithering
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

/// Deterministic 3D -> 3D hash in [0, 1)^3 without sin() GPU divergence.
/// @use 3D cell scatter, volumetric noise, procedural surface variation
vec3 hash33(vec3 p3) {
  p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yxx) * p3.zyx);
}
