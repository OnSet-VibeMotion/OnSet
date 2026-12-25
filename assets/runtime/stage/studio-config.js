/** Three-Live PR #476 compatible solar moods and deferred Web shadow defaults. */

export const DEFAULT_SHADOW_INTENSITY = 0.82;

const preset = (id, label, hour, iblPreset) => Object.freeze({
  id,
  label,
  hour,
  mood: id,
  timeOfDay: id,
  timeOfDayExpr: id,
  iblPreset,
});

export const SOLAR_LIGHTING_PRESETS = Object.freeze([
  preset('dawn', 'Dawn', 5.5, 'golden-hour'),
  preset('sunrise', 'Sunrise', 6.5, 'golden-hour'),
  preset('noon', 'Noon', 12, 'studio-softbox'),
  preset('sunset', 'Sunset', 18.25, 'golden-hour'),
  preset('dusk', 'Dusk', 20.5, 'blue-hour'),
  preset('night', 'Night', 23, 'neon-noir'),
]);
export const DAYLIGHT_PRESETS = SOLAR_LIGHTING_PRESETS;

/** Named chips retain symbolic moods; numeric slider values deliberately clear the named lightmap mood. */
export function resolveSolarMood(value = 'noon') {
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)))) {
    const hour = Math.max(0, Math.min(24, Number(value)));
    const expression = String(hour);
    return { id: null, hour, mood: expression, timeOfDay: expression, timeOfDayExpr: expression, iblPreset: 'studio-softbox' };
  }
  const found = SOLAR_LIGHTING_PRESETS.find((item) => item.id === String(value).toLowerCase());
  if (!found) throw new Error(`Unknown solar lighting preset: ${value}`);
  return { ...found };
}

/** Heavy attributes are promoted after scene load; explicit 0 and shadowMaps:"off" are respected. */
export function resolveWebShadowDefaults(viewer = {}, { includeHeavy = true } = {}) {
  const result = {};
  if (viewer.shadowMaps !== undefined) result.shadowMaps = viewer.shadowMaps;
  if (viewer.shadowIntensity !== undefined) {
    const value = Number(viewer.shadowIntensity);
    result.shadowIntensity = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : DEFAULT_SHADOW_INTENSITY;
  } else if (includeHeavy && viewer.shadowMaps !== 'off') {
    result.shadowIntensity = DEFAULT_SHADOW_INTENSITY;
  }
  return result;
}

export function applyWebShadowDefaults(renderer, viewer = {}, options = {}, light = null) {
  const settings = resolveWebShadowDefaults(viewer, options);
  if (settings.shadowIntensity !== undefined) {
    if (renderer?.shadowMap) renderer.shadowMap.enabled = settings.shadowMaps !== 'off' && settings.shadowIntensity > 0;
    if (light?.shadow) light.shadow.intensity = settings.shadowIntensity;
  }
  if (settings.shadowMaps === 'off' && renderer?.shadowMap) renderer.shadowMap.enabled = false;
  return settings;
}
