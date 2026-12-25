// onset-pixelcore.js — Deterministic OnSet HyperFrames adapter for pixelcore-engine.js
// Drives WebGL2 deferred 2D lighting (with deterministic Canvas2D fallback when WebGL2 is unavailable)
// strictly from OnSet's hf-seek / window.ONSET_SCENE frame clock. Zero wall-clock, zero Math.random, zero audio.

import {
  STEP,
  createRenderer,
  getPalette,
  getPaletteLUT,
  hexToLinear,
  registerPalette,
  setFrame,
} from './pixelcore-engine.js';
import { createCanvas2DFallback as createFallback } from './canvas2d-fallback.js';
import { createCompatiblePixelcoreRenderer } from './pixelcore-compat.js';

function createCanvas2DFallback(canvas, options) {
  return createFallback(canvas, options, { getPalette, getPaletteLUT, hexToLinear });
}
export { createCanvas2DFallback };

export { STEP };

/**
 * Deep-merge LightEnv patches (nested plain objects merged, arrays/primitives replaced).
 * Compatible with keyLight(...) and layerStack(...).apply(env).
 */
export function mergeEnv(base, ...patches) {
  const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && !ArrayBuffer.isView(v);
  const clone = (v) => {
    if (Array.isArray(v)) return v.map(clone);
    if (isPlain(v)) {
      const out = {};
      for (const [k, val] of Object.entries(v)) out[k] = clone(val);
      return out;
    }
    return v;
  };
  let acc = isPlain(base) ? clone(base) : {};
  for (const patch of patches) {
    if (!isPlain(patch)) continue;
    const walk = (dst, src) => {
      for (const [k, val] of Object.entries(src)) {
        if (val === undefined) continue;
        if (isPlain(val) && isPlain(dst[k])) walk(dst[k], val);
        else dst[k] = clone(val);
      }
    };
    walk(acc, patch);
  }
  return acc;
}

/**
 * Compute an integer-scaled internal art-pixel resolution from an output frame size.
 * Guarantees whole-number upscale (one art pixel = scale x scale output pixels) and
 * adapts cleanly to 16:9, 9:16, 3:4, and 1:1 frames.
 */
export function computePixelResolution(outputW, outputH, opts = {}) {
  const ow = Math.max(64, Math.round(Number(outputW) || 1920));
  const oh = Math.max(64, Math.round(Number(outputH) || 1080));
  const targetShort = Math.max(120, Math.min(540, Math.round(Number(opts.targetShort) || 270)));

  if (Number.isInteger(opts.scale) && opts.scale >= 1) {
    const s = opts.scale;
    return { width: Math.max(32, Math.floor(ow / s)), height: Math.max(32, Math.floor(oh / s)), scale: s };
  }

  const shortSide = Math.min(ow, oh);
  const idealScale = Math.max(1, Math.round(shortSide / targetShort));
  let bestScale = idealScale;
  let bestErr = Infinity;
  for (let s = Math.max(1, idealScale - 2); s <= idealScale + 3; s++) {
    const iw = ow / s;
    const ih = oh / s;
    if (!Number.isInteger(iw) || !Number.isInteger(ih)) continue;
    const shortI = Math.min(iw, ih);
    if (shortI < 120 || shortI > 540) continue;
    const err = Math.abs(shortI - targetShort);
    if (err < bestErr) {
      bestErr = err;
      bestScale = s;
    }
  }
  return {
    width: Math.max(32, Math.floor(ow / bestScale)),
    height: Math.max(32, Math.floor(oh / bestScale)),
    scale: bestScale,
  };
}

/**
 * Create a deterministic OnSet pixelcore stage bound to a canvas and OnSet's frame clock.
 * Automatically picks crisp integer pixel scaling from window.ONSET_SCENE (16:9 / 9:16 / 3:4),
 * runs pixelcore's WebGL2 deferred 2D lighting pipeline (with Canvas2D fallback if unavailable),
 * and supports exact out-of-order seeking.
 */
export function createPixelStage(opts = {}) {
  const sceneMeta = typeof window !== 'undefined' && window.ONSET_SCENE ? window.ONSET_SCENE : {};
  const outputW = Math.round(Number(opts.outputWidth ?? sceneMeta.width ?? opts.canvas?.width ?? 1920));
  const outputH = Math.round(Number(opts.outputHeight ?? sceneMeta.height ?? opts.canvas?.height ?? 1080));
  const duration = Number(opts.duration ?? sceneMeta.duration ?? 6);
  const fps = Number(opts.fps ?? sceneMeta.fps ?? 30);

  const res =
    opts.width && opts.height
      ? {
          width: Math.round(opts.width),
          height: Math.round(opts.height),
          scale: Math.max(1, Math.round(Math.min(outputW / opts.width, outputH / opts.height))),
        }
      : computePixelResolution(outputW, outputH, { targetShort: opts.targetShort ?? 270, scale: opts.scale });

  const canvas = opts.canvas ?? null;
  if (canvas) {
    canvas.width = outputW;
    canvas.height = outputH;
    if (canvas.style) {
      canvas.style.imageRendering = 'pixelated';
    }
  }

  const S = setFrame(res.width, res.height);

  let renderer;
  let backend = 'webgl2';
  if (opts.forceFallback || !canvas) {
    renderer = createCanvas2DFallback(canvas, { width: res.width, height: res.height });
    backend = 'canvas2d-fallback';
  } else {
    try {
      renderer = createCompatiblePixelcoreRenderer(createRenderer, canvas, {
        width: res.width,
        height: res.height,
        depth: opts.depth,
        quality: opts.quality ?? 'high',
        scale: res.scale,
        profile: false,
        ...(opts.rendererOptions ?? {}),
      });
    } catch {
      renderer = createCanvas2DFallback(canvas, { width: res.width, height: res.height });
      backend = 'canvas2d-fallback';
    }
  }

  let currentTick = -1;
  let currentTime = 0;
  let hooks = null;
  let layerMeta = [];
  let activePaletteColors = null;

  const stage = {
    width: res.width,
    height: res.height,
    outputWidth: outputW,
    outputHeight: outputH,
    scale: res.scale,
    duration,
    fps,
    S,
    backend,
    renderer,

    setPalette(name, colors) {
      registerPalette(name, colors);
      activePaletteColors = [...colors];
      renderer.preloadPalette(name);
      return colors;
    },

    setEnvironment(env) {
      renderer.setEnvironment(env);
    },

    setLayers(baked) {
      const list = Array.isArray(baked) ? baked : Array.isArray(baked?.layers) ? baked.layers : [];
      layerMeta = list.map((l) => ({
        name: String(l.name ?? 'layer'),
        z: Number(l.z ?? 0.5),
        parallax: Array.isArray(l.parallax) ? Number(l.parallax[0]) : Number(l.parallax ?? 1),
      }));
      renderer.setLayers(list);
    },

    mount(sceneHooks) {
      hooks = sceneHooks || {};
      currentTick = -1;
      return stage;
    },

    seek(timeSec = 0) {
      const t = Math.max(0, Number.isFinite(Number(timeSec)) ? Number(timeSec) : 0);
      const targetTick = Math.max(0, Math.round(t / STEP));
      if (hooks) {
        if (typeof hooks.time === 'function') {
          hooks.time(t, stage);
          currentTick = targetTick;
        } else {
          if (currentTick < 0 || targetTick < currentTick) {
            if (typeof hooks.reset === 'function') hooks.reset(stage);
            currentTick = 0;
            if (typeof hooks.step === 'function') hooks.step(0, 0, stage);
          }
          while (currentTick < targetTick) {
            currentTick++;
            if (typeof hooks.step === 'function') hooks.step(STEP, currentTick, stage);
          }
        }
      }
      currentTime = t;
      const cam =
        typeof hooks?.camera === 'function'
          ? hooks.camera(t, stage)
          : hooks?.camera ?? { x: 0, y: 0 };
      renderer.begin(cam, t);
      if (typeof hooks?.render === 'function') hooks.render(renderer, t, stage);
      renderer.end();
      if (typeof renderer.settle === 'function') renderer.settle();
      if (renderer.gl && typeof renderer.gl.flush === 'function') renderer.gl.flush();
      return { time: currentTime, tick: currentTick, camera: { x: cam.x || 0, y: cam.y || 0 } };
    },

    capture(view = 'final') {
      return renderer.capture(view);
    },

    layers() {
      return layerMeta.map((l) => ({ ...l }));
    },

    palette() {
      return activePaletteColors ? [...activePaletteColors] : null;
    },

    info() {
      return {
        backend,
        width: res.width,
        height: res.height,
        outputWidth: outputW,
        outputHeight: outputH,
        scale: res.scale,
        duration,
        fps,
        time: currentTime,
        tick: currentTick,
        layers: layerMeta.map((l) => ({ ...l })),
      };
    },

    dispose() {
      if (typeof renderer.dispose === 'function') renderer.dispose();
    },
  };

  return stage;
}

/**
 * Wire a pixelcore stage into OnSet / HyperFrames deterministic seek lifecycle.
 * Renders frame t = 0 immediately, exposes window.__onsetPixelcore, listens for hf-seek,
 * and signals readiness on window.__hf.buildReady.pixelcore.
 */
export function playPixelScene(factory) {
  const stage = factory();
  if (!stage || typeof stage.seek !== 'function') {
    throw new Error('playPixelScene(factory) must return a stage created by createPixelStage()');
  }
  stage.seek(0);

  if (typeof window !== 'undefined') {
    window.__onsetPixelcore = stage;
    window.addEventListener('hf-seek', (ev) => {
      const t = ev && ev.detail && typeof ev.detail.time === 'number' ? ev.detail.time : 0;
      stage.seek(t);
    });
    window.__hf = window.__hf || {};
    window.__hf.buildReady = window.__hf.buildReady || {};
    window.__hf.buildReady.pixelcore = Promise.resolve(true);
  }
  return stage;
}
