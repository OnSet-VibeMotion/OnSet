/**
 * showcase-fx/common.js — Shared deterministic math, PRNG, layout, and Canvas2D helpers.
 * 100% offline, zero external dependencies, zero unseeded RNG, zero wall-clock APIs.
 */

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const invLerp = (a, b, v) => (b === a ? 0 : clamp((v - a) / (b - a), 0, 1));
export const smoothstep = (e0, e1, x) => {
  const t = invLerp(e0, e1, x);
  return t * t * (3 - 2 * t);
};
export const easeOutCubic = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
export const easeInOutCubic = (t) => {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
};
export const easeOutExpo = (t) => {
  const x = clamp(t, 0, 1);
  return x >= 1 ? 1 : 1 - Math.pow(2, -10 * x);
};
export const easeOutBack = (t, s = 1.4) => {
  const x = clamp(t, 0, 1) - 1;
  return 1 + (s + 1) * x * x * x + s * x * x;
};

/** Deterministic Mulberry32 PRNG seeded by integer or string. */
export function createPRNG(seed = 1337) {
  let state = 0;
  if (typeof seed === 'string') {
    state = 2166136261 >>> 0;
    for (let i = 0; i < seed.length; i++) {
      state ^= seed.charCodeAt(i);
      state = Math.imul(state, 16777619) >>> 0;
    }
  } else {
    state = (Number(seed) | 0) >>> 0;
  }
  if (state === 0) state = 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Hash two integers to deterministic float in [0, 1). */
export function hash2D(ix, iy, seed = 1) {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Resolve deterministic canvas dimensions supporting 16:9, 9:16, and custom sizes. */
export function resolveSize(container, config = {}) {
  const sc = typeof window !== 'undefined' ? window.ONSET_SCENE : null;
  const root =
    typeof document !== 'undefined' && document.querySelector ? document.querySelector('[data-composition-id]') : null;
  const width = Math.max(
    64,
    Math.round(
      Number(config.width) ||
        Number(container?.clientWidth) ||
        Number(sc?.width_px) ||
        Number(sc?.canvas?.width_px) ||
        Number(root?.dataset?.width) ||
        1920,
    ),
  );
  const height = Math.max(
    64,
    Math.round(
      Number(config.height) ||
        Number(container?.clientHeight) ||
        Number(sc?.height_px) ||
        Number(sc?.canvas?.height_px) ||
        Number(root?.dataset?.height) ||
        1080,
    ),
  );
  const fps = Math.max(1, Math.round(Number(config.fps) || Number(sc?.fps) || Number(sc?.canvas?.fps) || 30));
  return { width, height, fps, aspect: width / height, portrait: height > width };
}

/** Normalize render(t) argument: accepts number (seconds) or { time, frame, fps }. */
export function normalizeTime(input, fallbackFps = 30) {
  if (typeof input === 'number') return Number.isFinite(input) ? Math.max(0, input) : 0;
  if (input && typeof input === 'object') {
    if (typeof input.time === 'number' && Number.isFinite(input.time)) return Math.max(0, input.time);
    if (typeof input.frame === 'number' && Number.isFinite(input.frame)) {
      const fps = Number(input.fps) > 0 ? Number(input.fps) : fallbackFps;
      return Math.max(0, input.frame / fps);
    }
  }
  return 0;
}

/** Create or bind a Canvas element inside container with deterministic 1:1 pixel ratio. */
export function mountCanvas(container, width, height, existingCanvas = null) {
  const isCanvas = container && typeof container.getContext === 'function';
  const canvas = existingCanvas || (isCanvas ? container : document.createElement('canvas'));
  canvas.width = width;
  canvas.height = height;
  canvas.style.display = 'block';
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  let owned = false;
  if (!isCanvas && container && canvas.parentNode !== container) {
    container.appendChild(canvas);
    owned = true;
  }
  return { canvas, owned };
}

export function get2DContext(canvas) {
  return canvas.getContext('2d', { willReadFrequently: true });
}

export function drawRoundedRect(ctx, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

export const SYSTEM_SANS = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Inter", system-ui, sans-serif';
export const SYSTEM_MONO = '"JetBrains Mono", "SF Mono", "Menlo", "Consolas", monospace';

export const QUAD_VERT_SRC = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

/** Initialize a deterministic fullscreen-quad WebGL program with a single RGBA texture. */
export function createQuadProgram(canvas, fragSrc, uniformNames) {
  const gl =
    canvas.getContext('webgl2', { preserveDrawingBuffer: true, antialias: true }) ||
    canvas.getContext('webgl', { preserveDrawingBuffer: true, antialias: true });
  if (!gl) return null;
  const compile = (type, src) => {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  };
  const vs = compile(gl.VERTEX_SHADER, QUAD_VERT_SRC);
  const fs = compile(gl.FRAGMENT_SHADER, fragSrc);
  if (!vs || !fs) return null;
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  const u = {};
  for (const name of uniformNames) u[name] = gl.getUniformLocation(prog, name);
  return { gl, prog, buf, tex, aPos: gl.getAttribLocation(prog, 'aPos'), u };
}

