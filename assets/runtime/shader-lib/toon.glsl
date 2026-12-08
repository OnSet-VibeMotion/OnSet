//! toon: cel-shaded ramp quantization, Fresnel rim light, and combined cel shader (MIT, OnSet / shader-skills).

/// Quantized smooth cel-shading step ramp mapping ndl in [0, 1] into discrete lighting bands.
/// @use anime shading, quantized shadows, stylized illustrations
float toonRamp(float ndl, float bands, float softness) {
  float b = max(floor(bands), 2.0);
  float s = clamp(softness, 0.002, 0.25);
  float scaled = clamp(ndl, 0.0, 1.0) * (b - 1.0);
  float idx = floor(scaled);
  float frac = smoothstep(0.5 - s, 0.5 + s, fract(scaled));
  return (idx + frac) / (b - 1.0);
}

/// View-dependent Fresnel rim highlight masked by lighting direction.
/// @use character rim light, silhouette separation, glowing edges
float fresnelRim(vec3 N, vec3 V, float power, float threshold) {
  float f = pow(1.0 - clamp(dot(normalize(N), normalize(V)), 0.0, 1.0), max(power, 0.1));
  return smoothstep(threshold - 0.08, threshold + 0.08, f);
}

/// Complete 3-band stylized cel shading with Fresnel rim highlight.
/// @use cel-diorama-3d materials, anime props, stylized characters
vec3 celShade(vec3 N, vec3 L, vec3 V, vec3 baseColor, vec3 shadowColor, vec3 rimColor, float bands) {
  float ndl = dot(normalize(N), normalize(L)) * 0.5 + 0.5;
  float ramp = toonRamp(ndl, bands, 0.06);
  vec3 col = mix(shadowColor, baseColor, ramp);
  float rim = fresnelRim(N, V, 2.6, 0.45) * smoothstep(0.28, 0.65, ndl);
  return col + rimColor * rim * 0.65;
}
