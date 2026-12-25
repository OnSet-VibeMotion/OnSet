/** Three-Live PR #478: calibrated daylight materials; opaque metals skip glass-only attenuation. */

const number = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clamp01 = (value) => Math.max(0, Math.min(1, value));

export function glassEnvAttenuation(material = {}) {
  const metalness = clamp01(number(material.metalness ?? material.metallic, 0));
  const roughness = clamp01(number(material.roughness, 1));
  const transparent = material.transparent === true || number(material.opacity, 1) < 1 || number(material.transmission, 0) > 0;
  if (!transparent && metalness > 0.1) {
    return { skipped: true, reason: 'opaque-metallic', multiplier: 1, envMapIntensity: number(material.envMapIntensity, 1) };
  }
  const clearcoat = clamp01(number(material.clearcoat, 0));
  const isGlass = transparent && (clearcoat >= 0.5 || number(material.transmission, 0) > 0) && roughness <= 0.15;
  if (!isGlass) {
    return { skipped: true, reason: 'not-smooth-glass', multiplier: 1, envMapIntensity: number(material.envMapIntensity, 1) };
  }
  const multiplier = clamp01(0.35 + roughness * 2.4) * (1 - metalness * 0.5);
  return { skipped: false, reason: null, multiplier, envMapIntensity: number(material.envMapIntensity, 1) * multiplier };
}

/** Mutates only eligible smooth glass. Opaque metallic input is returned untouched, including its env intensity. */
export function applyGlassEnvAttenuation(material, options = {}) {
  const result = glassEnvAttenuation(material);
  if (!result.skipped && material) {
    const original = number(material.envMapIntensity, 1);
    material.envMapIntensity = original * clamp01(number(options.scale, 1)) * result.multiplier;
    result.envMapIntensity = material.envMapIntensity;
  }
  return result;
}

/** Preserve calibrated outdoor reflections on opaque metals (metalness > 0.1). */
export function daylightMetalEnvironmentIntensity(original, metalness, dielectricEnvironment = 0.45, daylight = 1) {
  const base = number(original, 1);
  const metal = clamp01(number(metalness, 0));
  if (metal <= 0.1) return base * number(dielectricEnvironment, 0.45) * number(daylight, 1);
  const dielectric = clamp01(number(dielectricEnvironment, 0.45));
  const mix = dielectric + (1 - dielectric) * Math.pow(metal, 0.65);
  return base * mix * number(daylight, 1);
}
