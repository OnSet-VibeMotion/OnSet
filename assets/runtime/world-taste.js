/*
 * OnSet world-taste: 20 original clean-room world-lighting recipes.
 * Mechanism study: StarKnightt/world-taste (MIT, copyright Prasenjit Nayak).
 * No upstream source/assets, imports, network requests, or Three.js bundle are included.
 */

const freeze = (value) => Object.freeze(value);
const preset = (id, ibl, background, fog, key, fill, rim, exposure, camera) => freeze({
  id, ibl, background, fog: freeze(fog), key: freeze(key), fill: freeze(fill), rim: freeze(rim), exposure,
  camera: freeze({ position: freeze(camera.slice(0, 3)), target: freeze(camera.slice(3, 6)), fov: camera[6] }),
});

/** Colors are sRGB hex strings. Key/fill/rim are [color, intensity, azimuthDeg, elevationDeg]. */
export const WORLD_TASTE_PRESETS = freeze([
  preset('porcelain-morning', 'studio-softbox', '#e8edf0', ['#dce3e8', 0.004], ['#fff3df', 3.1, 38, 58], ['#bfd3e8', 0.7, 166, 38], ['#eef5ff', 1.7, 243, 30], 1.04, [7, 4, 9, 0, 1, 0, 38]),
  preset('amber-workshop', 'golden-hour', '#34281f', ['#6c4b32', 0.012], ['#ffd09a', 4.0, 132, 16], ['#87a9c5', 0.42, 260, 38], ['#ffb45d', 1.8, 337, 30], 0.94, [6, 3, 8, 0, 1, 0, 42]),
  preset('midnight-museum', 'museum-gallery', '#101821', ['#172230', 0.009], ['#f4eedc', 2.2, 175, 78], ['#7895aa', 0.28, 303, 38], ['#d9c7a2', 1.1, 20, 30], 0.9, [5, 3, 7, 0, 1.2, 0, 36]),
  preset('blue-hour-transit', 'blue-hour', '#111b31', ['#26334f', 0.014], ['#91a8ff', 0.8, 218, 4], ['#627ca9', 0.45, 346, 38], ['#ffae63', 2.8, 63, 30], 0.91, [9, 2.5, 6, 0, 1, 0, 45]),
  preset('neon-rain-alley', 'neon-noir', '#070c16', ['#101b2b', 0.02], ['#68d9e8', 1.4, 256, 24], ['#6a4e91', 0.32, 24, 38], ['#f0a45c', 2.4, 101, 30], 0.84, [4, 2, 8, 0, 1, 0, 50]),
  preset('overcast-atelier', 'overcast-diffused', '#c6d0d5', ['#c4ccd0', 0.006], ['#e8edf0', 1.3, 20, 72], ['#bdcbd3', 0.92, 148, 38], ['#e1e6e8', 0.4, 225, 30], 1.0, [7, 5, 7, 0, 0.8, 0, 35]),
  preset('dramatic-monolith', 'dramatic-rim', '#101722', ['#141a22', 0.011], ['#ffe2bc', 4.4, 304, 42], ['#52677f', 0.16, 72, 38], ['#b9d9ff', 4.2, 149, 30], 0.88, [8, 2, 5, 0, 1.8, 0, 40]),
  preset('solar-dunes', 'golden-hour', '#c68f5c', ['#d7ac83', 0.01], ['#ffd09a', 4.5, 110, 12], ['#91b7d8', 0.36, 238, 38], ['#ffbe78', 1.7, 315, 30], 0.98, [10, 5, 12, 0, 0, 0, 44]),
  preset('arctic-clinic', 'studio-softbox', '#dceaf0', ['#d5e3e9', 0.003], ['#eefaff', 2.8, 52, 62], ['#b7d7e7', 0.82, 180, 38], ['#d9f4ff', 1.5, 257, 30], 1.08, [6, 4, 6, 0, 1, 0, 34]),
  preset('botanical-conservatory', 'overcast-diffused', '#b9c9ba', ['#b8c2b7', 0.007], ['#eff2df', 1.6, 5, 68], ['#a8c4b2', 0.76, 133, 38], ['#f0dfbd', 0.7, 210, 30], 1.02, [7, 3, 8, 0, 1.4, 0, 40]),
  preset('copper-foundry', 'dramatic-rim', '#211610', ['#38251b', 0.014], ['#ffb06b', 3.9, 280, 35], ['#536c7b', 0.24, 48, 38], ['#ffd2a1', 3.5, 125, 30], 0.87, [6, 2, 7, 0, 1, 0, 46]),
  preset('lunar-observatory', 'blue-hour', '#080e20', ['#111b32', 0.008], ['#b7c7ff', 1.0, 235, 20], ['#64779e', 0.3, 3, 38], ['#e8efff', 2.4, 80, 30], 0.86, [8, 5, 8, 0, 1, 0, 37]),
  preset('candy-showroom', 'studio-softbox', '#f1dfe6', ['#eadbe2', 0.003], ['#fff0e8', 3.0, 25, 60], ['#d5c8f0', 0.72, 153, 38], ['#c7eff2', 1.6, 230, 30], 1.06, [5, 3, 8, 0, 1, 0, 40]),
  preset('forest-temple', 'golden-hour', '#263329', ['#435044', 0.013], ['#ffd09a', 3.4, 145, 24], ['#769b8c', 0.5, 273, 38], ['#e9bd7c', 1.4, 350, 30], 0.93, [9, 4, 10, 0, 1.5, 0, 43]),
  preset('paper-archive', 'museum-gallery', '#c9c4b9', ['#c9c4b9', 0.004], ['#f4f1e8', 2.0, 190, 75], ['#d8c5a6', 0.52, 318, 38], ['#e8d6b8', 0.7, 35, 30], 1.0, [5, 4, 5, 0, 1, 0, 32]),
  preset('cyber-rooftop', 'neon-noir', '#080d16', ['#0c1722', 0.017], ['#55dce8', 1.5, 240, 28], ['#6e598e', 0.38, 8, 38], ['#ff9e62', 2.5, 85, 30], 0.85, [10, 6, 10, 0, 1, 0, 48]),
  preset('glacial-cathedral', 'blue-hour', '#26334f', ['#34445e', 0.009], ['#a9bdff', 1.1, 205, 12], ['#8ca5bd', 0.55, 333, 38], ['#f3d6b4', 1.8, 50, 30], 0.95, [8, 6, 5, 0, 2, 0, 34]),
  preset('desert-planetarium', 'dramatic-rim', '#17151d', ['#29212a', 0.01], ['#ffd7aa', 3.7, 320, 38], ['#625778', 0.22, 88, 38], ['#c4d8ff', 3.6, 165, 30], 0.89, [7, 3, 9, 0, 1.3, 0, 46]),
  preset('soft-cell-animation', 'overcast-diffused', '#d9ddde', ['#d9ddde', 0.005], ['#fff4e4', 1.5, 45, 70], ['#c4d0d6', 0.9, 173, 38], ['#e1e6e8', 0.45, 250, 30], 1.05, [6, 3, 6, 0, 1, 0, 35]),
  preset('noir-product-stage', 'neon-noir', '#05070c', ['#080d16', 0.012], ['#d8f5f5', 1.8, 270, 32], ['#52627e', 0.18, 38, 38], ['#f0a45c', 3.0, 115, 30], 0.82, [5, 2, 7, 0, 1, 0, 38]),
]);

const byId = new Map(WORLD_TASTE_PRESETS.map((item) => [item.id, item]));
const sceneStates = new WeakMap();
const rendererStates = new WeakMap();
const cameraStates = new WeakMap();

function registerState(registry, key, state, previous) {
  const stack = registry.get(key) || [];
  const record = { state, previous };
  stack.push(record);
  registry.set(key, stack);
  return record;
}

function releaseState(registry, key, record) {
  const stack = registry.get(key) || [];
  const index = stack.indexOf(record);
  if (index < 0) return null;
  const wasCurrent = index === stack.length - 1;
  const previous = index > 0 ? stack[index - 1].state : record.previous;
  if (index + 1 < stack.length) stack[index + 1].previous = previous;
  stack.splice(index, 1);
  if (stack.length === 0) registry.delete(key);
  return { wasCurrent, next: stack.length ? stack[stack.length - 1].state : previous };
}

export function listWorldTastePresets() { return WORLD_TASTE_PRESETS.slice(); }
export function getWorldTastePreset(id) {
  const value = byId.get(id);
  if (!value) throw new Error(`未知 world-taste 预设：${id}`);
  return value;
}

/** Serializable camera/background reference for hosts that do not expose THREE. */
export function worldTasteReferenceFrame(id) {
  const value = getWorldTastePreset(id);
  return { preset: id, ibl: value.ibl, background: value.background, camera: { ...value.camera }, exposure: value.exposure };
}

function position(THREE, azimuth, elevation, radius = 12) {
  const a = azimuth * Math.PI / 180;
  const e = elevation * Math.PI / 180;
  return new THREE.Vector3(Math.cos(e) * Math.cos(a) * radius, Math.sin(e) * radius, Math.cos(e) * Math.sin(a) * radius);
}

function cameraSnapshot(camera) {
  if (!camera) return null;
  return {
    position: camera.position.toArray?.() ?? [camera.position.x, camera.position.y, camera.position.z],
    quaternion: camera.quaternion?.toArray?.() ?? null,
    fov: 'fov' in camera ? camera.fov : undefined,
  };
}

function restoreCamera(camera, previous) {
  if (!previous) return;
  camera.position.set(...previous.position);
  if (previous.quaternion) camera.quaternion?.set(...previous.quaternion);
  if (previous.fov !== undefined) {
    camera.fov = previous.fov;
    camera.updateProjectionMatrix?.();
  }
}

/**
 * Apply through opts.THREE or opts.hooks. hooks.applyIBL can install Wave 14 PMREM;
 * default lighting only constructs objects from the caller's existing THREE namespace.
 */
export function applyWorldTaste(options) {
  const { scene, camera, renderer } = options;
  const value = getWorldTastePreset(options.preset || options.id);
  if (!scene) throw new Error('applyWorldTaste 需要 scene');
  const THREE = options.THREE;
  const hooks = options.hooks || {};
  if (!THREE && !hooks.apply) throw new Error('请注入 opts.THREE 或 opts.hooks.apply');
  if (hooks.apply) return hooks.apply({ preset: value, scene, camera, renderer, reference: worldTasteReferenceFrame(value.id) });
  const previous = {
    background: scene.background,
    fog: scene.fog,
    exposure: renderer?.toneMappingExposure,
    camera: cameraSnapshot(camera),
  };
  const added = [];
  let ibl;
  let current;
  const restore = () => {
    for (const light of added) scene.remove(light);
    scene.background = previous.background;
    scene.fog = previous.fog;
    if (renderer) renderer.toneMappingExposure = previous.exposure;
    restoreCamera(camera, previous.camera);
  };
  try {
    scene.background = new THREE.Color(value.background);
    scene.fog = new THREE.FogExp2(value.fog[0], value.fog[1]);
    if (renderer) renderer.toneMappingExposure = value.exposure;
    for (const [name, config] of [['key', value.key], ['fill', value.fill], ['rim', value.rim]]) {
      const light = new THREE.DirectionalLight(config[0], config[1]);
      light.name = `world-taste ${name}`;
      light.position.copy(position(THREE, config[2], config[3]));
      scene.add(light);
      added.push(light);
    }
    if (camera) {
      camera.position.set(...value.camera.position);
      camera.lookAt(...value.camera.target);
      if ('fov' in camera) { camera.fov = value.camera.fov; camera.updateProjectionMatrix?.(); }
    }
    ibl = hooks.applyIBL?.(renderer, scene, { preset: value.ibl, exposure: value.exposure });
    current = {
      background: scene.background,
      fog: scene.fog,
      exposure: renderer?.toneMappingExposure,
      camera: cameraSnapshot(camera),
    };
  } catch (error) {
    try { restore(); } catch { /* Rollback must not replace the initialization error. */ }
    throw error;
  }
  const sceneRecord = registerState(sceneStates, scene, current, previous);
  const rendererRecord = renderer ? registerState(rendererStates, renderer, current, previous) : null;
  const cameraRecord = camera ? registerState(cameraStates, camera, current.camera, previous.camera) : null;
  const release = () => {
    for (const light of added) scene.remove(light);
    const sceneRelease = releaseState(sceneStates, scene, sceneRecord);
    if (sceneRelease?.wasCurrent) {
      scene.background = sceneRelease.next.background;
      scene.fog = sceneRelease.next.fog;
    }
    const rendererRelease = renderer ? releaseState(rendererStates, renderer, rendererRecord) : null;
    if (rendererRelease?.wasCurrent) renderer.toneMappingExposure = rendererRelease.next.exposure;
    const cameraRelease = camera ? releaseState(cameraStates, camera, cameraRecord) : null;
    if (cameraRelease?.wasCurrent) restoreCamera(camera, cameraRelease.next);
  };
  let disposed = false;
  return {
    preset: value,
    dispose() {
      if (disposed) return;
      disposed = true;
      try { ibl?.dispose?.(); } finally { release(); }
    },
  };
}
