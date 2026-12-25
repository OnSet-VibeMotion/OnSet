/** Pure <stem>.studio.json helpers from Three-Live PR #475; no network or filesystem access. */

export const STUDIO_SIDECAR_MAX_BYTES = 64 * 1024;
const CAMERA_KEYS = ['orbit', 'target', 'fieldOfView', 'minOrbit', 'maxOrbit'];
const VIEWER_KEYS = [
  'renderer', 'autoplay', 'exposure', 'toneMapping', 'bloom', 'mood',
  'shadowIntensity', 'shadowMaps', 'ambientOcclusion', 'shadowMapSize',
  'daylightLamps', 'timeOfDay', 'sunAzimuth', 'solar', 'sky', 'skyClouds',
  'iblNeutrality', 'environment', 'environmentIntensity', 'autoRotate',
  'autoRotateSpeed', 'cameraControls', 'interactionPrompt', 'ar', 'arModes',
  'loading', 'reveal', 'poster',
];
const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const record = (value) => value && typeof value === 'object' && !Array.isArray(value);

/** Replace only a final model/script extension; never probe a directory-level studio.json. */
export function deriveSidecarUrl(modelUrl) {
  if (typeof modelUrl !== 'string' || !modelUrl.trim()) return null;
  const value = modelUrl.trim();
  if (/^(?:blob|data):/i.test(value)) return null;
  const clean = value.split('#')[0].split('?')[0];
  const authority = clean.match(/^(?:[a-z][a-z\d+.-]*:)?\/\/[^/]*/i)?.[0] || '';
  const match = clean.slice(authority.length).match(/\.(?:glb|gltf|js|mjs)$/i);
  if (!match) return null;
  const stem = clean.slice(0, -match[0].length);
  if (!stem || /(?:^|\/)$/.test(stem) || /(?:^|\/)\.?$/i.test(stem)) return null;
  const scheme = stem.match(/^([a-z][a-z\d+.-]*):/i)?.[1]?.toLowerCase();
  if (scheme && scheme !== 'http' && scheme !== 'https') return null;
  return `${stem}.studio.json`;
}

function safeValue(value, depth = 0) {
  if (value == null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') return value.slice(0, 512);
  if (depth >= 3) return undefined;
  if (Array.isArray(value)) {
    const result = value.slice(0, 32).map((item) => safeValue(item, depth + 1)).filter((item) => item !== undefined);
    return result;
  }
  if (!record(value)) return undefined;
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (BLOCKED_KEYS.has(key)) continue;
    const safe = safeValue(item, depth + 1);
    if (safe !== undefined) Object.defineProperty(result, key, { value: safe, enumerable: true, configurable: true, writable: true });
  }
  return result;
}

function copyAllowed(target, source, keys) {
  for (const key of keys) {
    if (!own(source, key) || BLOCKED_KEYS.has(key)) continue;
    const value = safeValue(source[key]);
    if (value !== undefined) target[key] = value;
  }
}

/** Keep display-safe state only. Bridge commands, credentials, entry points and watch settings are dropped. */
export function sanitizeSidecarConfig(raw) {
  if (!record(raw)) return {};
  const result = {};
  if (typeof raw.title === 'string') result.title = raw.title.slice(0, 120);
  if (typeof raw.subtitle === 'string') result.subtitle = raw.subtitle.slice(0, 200);
  if (record(raw.camera)) {
    const camera = {};
    copyAllowed(camera, raw.camera, CAMERA_KEYS);
    if (Object.keys(camera).length) result.camera = camera;
  }
  if (record(raw.viewer)) {
    const viewer = {};
    copyAllowed(viewer, raw.viewer, VIEWER_KEYS);
    if (viewer.renderer !== undefined && !['webgl2', 'webgpu', 'auto'].includes(viewer.renderer)) delete viewer.renderer;
    if (record(viewer.solar)) {
      const solar = {};
      for (const key of ['latitude', 'longitude', 'northYawDeg']) {
        if (Number.isFinite(Number(viewer.solar[key]))) solar[key] = Number(viewer.solar[key]);
      }
      if (Object.keys(solar).length) viewer.solar = solar;
      else delete viewer.solar;
    }
    if (Object.keys(viewer).length) result.viewer = viewer;
  }
  return result;
}

export function parseStudioSidecar(text) {
  if (typeof text !== 'string') throw new TypeError('Studio sidecar must be JSON text');
  if (new TextEncoder().encode(text).byteLength > STUDIO_SIDECAR_MAX_BYTES) {
    throw new Error('Studio sidecar exceeds the 64 KB limit');
  }
  return sanitizeSidecarConfig(JSON.parse(text));
}
