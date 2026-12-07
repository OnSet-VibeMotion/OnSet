//! atmosphere: exponential fog, volumetric height fog, and analytic sky gradient (MIT, gokayfem/shader-skills).

/// Exponential Beer-Lambert distance fog blending col toward fogColor.
/// @use aerial perspective, atmospheric depth, moody horizons
vec3 expFog(vec3 col, vec3 fogColor, float dist, float density) {
  float factor = 1.0 - exp(-max(dist, 0.0) * max(density, 0.0));
  return mix(col, fogColor, clamp(factor, 0.0, 1.0));
}

/// Analytic exponential height-fog integral along a ray from ro in direction rd for distance dist.
/// @use valley mist, volumetric ground haze, floating-island atmosphere
vec3 heightFog(vec3 col, vec3 fogColor, vec3 ro, vec3 rd, float dist, float density, float falloff) {
  float b = max(falloff, 1e-4);
  float rayY = abs(rd.y) < 1e-4 ? (rd.y >= 0.0 ? 1e-4 : -1e-4) : rd.y;
  float opticalDepth = (density / b) * exp(-ro.y * b) * (1.0 - exp(-max(dist, 0.0) * rayY * b)) / rayY;
  float fogAmount = 1.0 - exp(-max(opticalDepth, 0.0));
  return mix(col, fogColor, clamp(fogAmount, 0.0, 1.0));
}

/// Analytic horizon-to-zenith sky gradient with multi-lobe sun glow.
/// @use backdrops, sky domes, reflection environments, fog color
vec3 simpleSky(vec3 rd, vec3 sunDir) {
  float y = max(rd.y, 0.0);
  vec3 zenith = vec3(0.12, 0.28, 0.62);
  vec3 horizon = vec3(0.62, 0.74, 0.88);
  vec3 col = mix(horizon, zenith, pow(y, 0.5));
  col = mix(col, vec3(0.28, 0.26, 0.24), 1.0 - smoothstep(-0.08, 0.0, rd.y));
  float mu = max(dot(rd, normalize(sunDir)), 0.0);
  col += vec3(1.0, 0.75, 0.45) * (0.25 * pow(mu, 8.0) + 0.6 * pow(mu, 64.0) + 2.0 * pow(mu, 512.0));
  return col;
}
