//! sdf: exact 3D SDF primitives and polynomial smooth boolean ops (MIT, adapted from gokayfem/shader-skills).

/// Exact signed distance to a sphere of radius r centered at origin.
/// @exact
/// @use orbs, planets, foliage clusters, metaballs
float sdSphere(vec3 p, float r) {
  return length(p) - r;
}

/// Exact signed distance to an axis-aligned box with half-extents b.
/// @exact
/// @use buildings, pedestals, architectural blocks, dioramas
float sdBox(vec3 p, vec3 b) {
  vec3 q = abs(p) - b;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0);
}

/// Exact signed distance to a rounded box with half-extents b and corner radius r.
/// @exact
/// @use beveled tiles, stylized furniture, UI cards in 3D
float sdRoundBox(vec3 p, vec3 b, float r) {
  vec3 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}

/// Exact signed distance to a capsule segment from a to b with radius r.
/// @exact
/// @use limbs, stems, cables, stylized struts
float sdCapsule(vec3 p, vec3 a, vec3 b, float r) {
  vec3 pa = p - a;
  vec3 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h) - r;
}

/// Exact signed distance to a torus in the XZ plane with radii t = vec2(major, minor).
/// @exact
/// @use orbital rings, halos, pipes, portals
float sdTorus(vec3 p, vec2 t) {
  vec2 q = vec2(length(p.xz) - t.x, p.y);
  return length(q) - t.y;
}

/// C1 polynomial smooth union blending where |a - b| < k.
/// @bound
/// @use organic joins, melting shapes, clouds, stylized terrains
float opSmoothUnion(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / max(k, 1e-5), 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

/// C1 polynomial smooth subtraction carving b out of a with fillet width k.
/// @bound
/// @use windows, recesses, arches, sculpted cavities
float opSmoothSubtraction(float a, float b, float k) {
  float h = clamp(0.5 - 0.5 * (a + b) / max(k, 1e-5), 0.0, 1.0);
  return mix(a, -b, h) + k * h * (1.0 - h);
}
