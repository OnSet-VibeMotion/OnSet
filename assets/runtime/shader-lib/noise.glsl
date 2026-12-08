//! noise: 2D/3D simplex noise and rotated multi-octave fBm (MIT, Ashima / gokayfem/shader-skills).

/// 2D Simplex gradient noise returning approximately [-1, 1].
/// @use smooth organic textures, clouds, ripples, displacement
float simplexNoise2(vec2 v) {
  const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
  vec2 i = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod(i, 289.0);
  vec3 p = mod(((mod(((i.y + vec3(0.0, i1.y, 1.0)) * 34.0 + 1.0) * (i.y + vec3(0.0, i1.y, 1.0)), 289.0) + i.x + vec3(0.0, i1.x, 1.0)) * 34.0 + 1.0) * (mod(((i.y + vec3(0.0, i1.y, 1.0)) * 34.0 + 1.0) * (i.y + vec3(0.0, i1.y, 1.0)), 289.0) + i.x + vec3(0.0, i1.x, 1.0)), 289.0);
  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
  m = m * m;
  m = m * m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
  vec3 g;
  g.x = a0.x * x0.x + h.x * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}

/// 3D Simplex gradient noise returning approximately [-1, 1].
/// @use volumetric clouds, 3D dissolve, procedural rock, fluid turbulence
float simplexNoise3(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod(i, 289.0);
  vec4 p0 = mod((i.z + vec4(0.0, i1.z, i2.z, 1.0)) * 34.0 + 1.0, 289.0);
  p0 = mod(p0 * (i.z + vec4(0.0, i1.z, i2.z, 1.0)), 289.0);
  vec4 p1 = mod(((p0 + i.y + vec4(0.0, i1.y, i2.y, 1.0)) * 34.0 + 1.0) * (p0 + i.y + vec4(0.0, i1.y, i2.y, 1.0)), 289.0);
  vec4 p = mod(((p1 + i.x + vec4(0.0, i1.x, i2.x, 1.0)) * 34.0 + 1.0) * (p1 + i.x + vec4(0.0, i1.x, i2.x, 1.0)), 289.0);
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0g = vec3(a0.xy, h.x);
  vec3 p1g = vec3(a0.zw, h.y);
  vec3 p2g = vec3(a1.xy, h.z);
  vec3 p3g = vec3(a1.zw, h.w);
  vec4 norm = 1.79284291400159 - 0.85373472095314 * vec4(dot(p0g, p0g), dot(p1g, p1g), dot(p2g, p2g), dot(p3g, p3g));
  p0g *= norm.x;
  p1g *= norm.y;
  p2g *= norm.z;
  p3g *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(dot(p0g, x0), dot(p1g, x1), dot(p2g, x2), dot(p3g, x3)));
}

/// 5-octave 2D fractal Brownian motion using rotated simplex octaves in [-1, 1].
/// @use terrain heightfields, clouds, painterly backdrops, water detail
float fbm2(vec2 p) {
  float value = 0.0;
  float amp = 0.5;
  mat2 r = rot2D(0.6435);
  for (int i = 0; i < 5; i++) {
    value += amp * simplexNoise2(p);
    p = r * p * 2.02 + vec2(17.3, 9.2);
    amp *= 0.5;
  }
  return value;
}

/// 4-octave 3D fractal Brownian motion using simplexNoise3 in [-1, 1].
/// @use volumetric fog density, 3D marble, clouds, procedural rock
float fbm3(vec3 p) {
  float value = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 4; i++) {
    value += amp * simplexNoise3(p);
    p = p * 2.03 + vec3(13.7, 7.1, 21.4);
    amp *= 0.5;
  }
  return value;
}
