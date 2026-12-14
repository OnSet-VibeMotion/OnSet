/**
 * showcase-fx/index.js — Clean barrel for OnSet's 10 Offline Deterministic Atomic Visual FX Components.
 *
 * Note: For 2D-only scenes without a `three` importmap, import individual modules directly
 * (e.g. `./vendor/showcase-fx/terminal-typer.js`). Barrel imports require an importmap mapping
 * `"three": "./vendor/three/three.module.js"`.
 */
export { createCandlestickChart } from './candlestick-chart.js';
export { createColorizeSwirl } from './colorize-swirl.js';
export { clamp, createPRNG, easeInOutCubic, easeOutBack, easeOutCubic, lerp, normalizeTime, resolveSize } from './common.js';
export { createDollyZoom3D } from './dolly-zoom-3d.js';
export { createFisheyeFocus } from './fisheye-focus.js';
export { createGlobeArcs3D } from './globe-arcs-3d.js';
export { createLayered25D, evaluateLayeredState } from './layered-25d.js';
export { createPhotoTicker3D } from './photo-ticker-3d.js';
export { createSpotlightReveal } from './spotlight-reveal.js';
export { createTerminalTyper } from './terminal-typer.js';
export { createVinylPlayer } from './vinyl-player.js';

export const SHOWCASE_FX_CATALOG = Object.freeze([
  { id: 'fisheye-focus', file: 'fisheye-focus.js', export: 'createFisheyeFocus', requiresThree: false },
  { id: 'terminal-typer', file: 'terminal-typer.js', export: 'createTerminalTyper', requiresThree: false },
  { id: 'candlestick-chart', file: 'candlestick-chart.js', export: 'createCandlestickChart', requiresThree: false },
  { id: 'globe-arcs-3d', file: 'globe-arcs-3d.js', export: 'createGlobeArcs3D', requiresThree: true },
  { id: 'vinyl-player', file: 'vinyl-player.js', export: 'createVinylPlayer', requiresThree: false },
  { id: 'spotlight-reveal', file: 'spotlight-reveal.js', export: 'createSpotlightReveal', requiresThree: false },
  { id: 'colorize-swirl', file: 'colorize-swirl.js', export: 'createColorizeSwirl', requiresThree: false },
  { id: 'dolly-zoom-3d', file: 'dolly-zoom-3d.js', export: 'createDollyZoom3D', requiresThree: true },
  { id: 'photo-ticker-3d', file: 'photo-ticker-3d.js', export: 'createPhotoTicker3D', requiresThree: false },
  { id: 'layered-25d', file: 'layered-25d.js', export: 'createLayered25D', requiresThree: false },
]);
