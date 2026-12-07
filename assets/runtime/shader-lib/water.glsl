//! water: multi-directional wave ripples and exact dielectric Fresnel (MIT, adapted from gokayfem/shader-skills).

/// Multi-directional animated water surface height combining swell waves and rotated fBm micro-ripples.
/// @use ocean surfaces, ponds, stylized water planes, caustics displacement
float waterRippleHeight(vec2 xz, float time, float scale, float amplitude) {
  vec2 p = xz * scale;
  float w1 = sin(dot(p, vec2(1.0, 0.4)) * 2.1 - time * 1.8) * 0.45;
  float w2 = sin(dot(p, vec2(-0.6, 0.9)) * 3.3 - time * 2.4 + 1.3) * 0.30;
  float detail = fbm2(p * 1.4 + vec2(time * 0.35, -time * 0.28)) * 0.25;
  return (w1 + w2 + detail) * amplitude;
}

/// Exact unpolarized dielectric Fresnel reflectance in [0, 1] (air-water: etaIncident=1.0, etaTransmitted=1.333).
/// @use water reflections, glass, refractive transitions
float fresnelDielectric(float cosIncident, float etaIncident, float etaTransmitted) {
  float ci = clamp(abs(cosIncident), 0.0, 1.0);
  float ei = max(etaIncident, 1e-6);
  float et = max(etaTransmitted, 1e-6);
  if (abs(ei - et) < 1e-6) return 0.0;
  float sinT2 = (ei * ei) / (et * et) * max(0.0, 1.0 - ci * ci);
  if (sinT2 >= 1.0) return 1.0;
  float ct = sqrt(max(0.0, 1.0 - sinT2));
  float rs = (ei * ci - et * ct) / max(ei * ci + et * ct, 1e-6);
  float rp = (et * ci - ei * ct) / max(et * ci + ei * ct, 1e-6);
  return clamp(0.5 * (rs * rs + rp * rp), 0.0, 1.0);
}
