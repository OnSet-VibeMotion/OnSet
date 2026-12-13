/**
 * showcase-fx/layered-25d.js — 100% Offline Deterministic 2.5D Layered Parallax & Depth Renderer.
 * WebGL2 primary renderer (depth-scaled parallax, depth-map micro-displacement with edge clamping,
 * DoF rack-focus) with Canvas2D automatic fallback, seamless `loop` & narrative `oneshot` modes.
 */
import {
  clamp,
  createPRNG,
  createQuadProgram,
  easeInOutCubic,
  get2DContext,
  lerp,
  mountCanvas,
  normalizeTime,
  resolveSize,
  smoothstep,
} from './common.js';

const FRAG_SRC = `
precision highp float;
varying vec2 vUv;
uniform sampler2D uLayerTex;
uniform sampler2D uDepthTex;
uniform float uHasDepth;
uniform vec2 uOffset;
uniform vec2 uScale;
uniform float uSway;
uniform vec2 uCamShift;
uniform float uDepthDisplace;
uniform float uLayerDepth;
uniform float uBlurRadius;
uniform vec2 uTexelSize;

vec2 computeLayerUv(vec2 uv) {
  vec2 p = vec2(uv.x, 1.0 - uv.y) - 0.5;
  p.x += (0.5 - (1.0 - uv.y)) * uSway;
  vec2 tr = (p - uOffset) / max(uScale, vec2(0.01)) + 0.5;
  if (uHasDepth > 0.5 && abs(uDepthDisplace) > 0.0001) {
    vec2 edge = smoothstep(vec2(0.0), vec2(0.06), tr) * smoothstep(vec2(0.0), vec2(0.06), vec2(1.0) - tr);
    float d = texture2D(uDepthTex, clamp(tr, vec2(0.004), vec2(0.996))).r - uLayerDepth;
    tr -= uCamShift * d * uDepthDisplace * (edge.x * edge.y);
  }
  return tr;
}

vec4 sampleClamped(vec2 uv) {
  return (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) ? vec4(0.0) : texture2D(uLayerTex, uv);
}

void main() {
  vec2 b = computeLayerUv(vUv);
  if (uBlurRadius <= 0.15) { gl_FragColor = sampleClamped(b); return; }
  vec2 s = uTexelSize * uBlurRadius;
  vec4 acc = sampleClamped(b) * 0.24;
  acc += (sampleClamped(b + vec2(s.x, 0.0)) + sampleClamped(b - vec2(s.x, 0.0)) +
          sampleClamped(b + vec2(0.0, s.y)) + sampleClamped(b - vec2(0.0, s.y))) * 0.11;
  acc += (sampleClamped(b + s * 0.72) + sampleClamped(b + vec2(-s.x, s.y) * 0.72) +
          sampleClamped(b + vec2(s.x, -s.y) * 0.72) + sampleClamped(b - s * 0.72)) * 0.08;
  gl_FragColor = acc;
}
`;

const UNIFORMS = [
  'uLayerTex', 'uDepthTex', 'uHasDepth', 'uOffset', 'uScale',
  'uSway', 'uCamShift', 'uDepthDisplace', 'uLayerDepth', 'uBlurRadius', 'uTexelSize',
];

/** Pure deterministic 2.5D camera, per-layer parallax, and atmospheric mote state evaluator. */
export function evaluateLayeredState(tInput, config = {}) {
  const fps = Math.max(1, Math.round(Number(config.fps) || 30));
  const t = normalizeTime(tInput, fps);
  const duration = Math.max(0.1, Number(config.duration ?? config.durationSec) || 2.5);
  const mode = config.mode === 'loop' ? 'loop' : 'oneshot';
  const cam = config.camera || {};

  const focusStart = clamp(Number(cam.focusDepth ?? cam.focus_depth ?? 0.72), 0, 1);
  const focusEnd = clamp(Number(cam.focusDepthEnd ?? cam.focus_depth_end ?? Math.min(0.95, focusStart + 0.08)), 0, 1);
  const pushScale = Number(cam.pushScale ?? cam.push_scale ?? 0.045);
  const panX = Number(cam.panX ?? cam.pan_x ?? 0.028);
  const panY = Number(cam.panY ?? cam.pan_y ?? 0.015);
  const orbitX = Number(cam.orbitX ?? cam.orbit_x ?? 0.03);
  const orbitY = Number(cam.orbitY ?? cam.orbit_y ?? 0.016);
  const depthDisplace = Number(cam.depthDisplace ?? cam.depth_displace ?? 0.014);
  const dofStrength = clamp(Number(cam.dofStrength ?? cam.dof_strength ?? 0.32), 0, 2);
  const vignette = clamp(Number(cam.vignette ?? 0.24), 0, 1);
  const moteCount = Math.max(0, Math.min(80, Math.round(Number(cam.motes ?? 24))));
  const seed = Number(cam.seed ?? 1337);

  let progress = 0;
  let phase = 0;
  let camX = 0;
  let camY = 0;
  let zoom = 1;
  let focusDepth = focusStart;

  if (mode === 'loop') {
    const rawMod = ((t % duration) + duration) % duration;
    const norm = Math.abs(rawMod) < 1e-9 || Math.abs(rawMod - duration) < 1e-9 ? 0 : rawMod / duration;
    progress = norm;
    phase = norm * Math.PI * 2;
    camX = Math.sin(phase) * orbitX;
    camY = Math.sin(phase * 2) * 0.5 * orbitY;
    const breath = 0.5 - 0.5 * Math.cos(phase);
    zoom = 1 + breath * pushScale * 0.45;
    focusDepth = lerp(focusStart, focusEnd, breath * 0.5);
  } else {
    progress = clamp(t / duration, 0, 1);
    phase = progress * Math.PI * 2;
    const eased = easeInOutCubic(progress);
    camX = lerp(-panX, panX, eased);
    camY = lerp(-panY * 0.6, panY * 0.8, eased);
    zoom = 1 + pushScale * eased;
    focusDepth = lerp(focusStart, focusEnd, smoothstep(0.12, 0.88, progress));
  }

  const rawLayers = Array.isArray(config.layers) ? config.layers : [];
  const layerStates = rawLayers.map((layer, index) => {
    const depth = clamp(Number(layer.depth ?? 0.5), 0, 1);
    const parallax = Number(layer.parallax ?? (layer.kind === 'extend' ? 0.65 : layer.kind === 'cutout' ? 1.25 : 1.0));
    const swayAmp = Number(layer.sway ?? (layer.kind === 'cutout' ? 0.004 : 0));
    const driftAmp = Number(layer.drift ?? (layer.kind === 'extend' ? 0.008 : 0));
    const depthRel = depth - 0.38;
    const driftX = mode === 'loop' ? Math.sin(phase) * driftAmp : lerp(-driftAmp, driftAmp, easeInOutCubic(progress));
    const overscan = 1 + Math.abs(depthRel) * 0.065 + Math.abs(driftAmp) * 1.4;
    return {
      name: layer.name || `layer-${index}`,
      kind: layer.kind || 'plate',
      depth,
      offsetX: -camX * depthRel * parallax + driftX,
      offsetY: -camY * depthRel * parallax,
      scale: overscan + (zoom - 1) * (0.55 + depth * 0.9),
      sway: swayAmp !== 0 ? Math.sin(phase + index * 1.15) * swayAmp : 0,
      blur: clamp(Math.abs(depth - focusDepth) * dofStrength * 4.5, 0, 4.5),
    };
  });

  const rng = createPRNG(seed);
  const motes = [];
  for (let i = 0; i < moteCount; i++) {
    const baseX = rng();
    const baseY = rng();
    const radius = 0.0018 + rng() * 0.0042;
    const speedX = (rng() - 0.5) * 0.08;
    const speedY = -(0.04 + rng() * 0.09);
    const tp = rng() * Math.PI * 2;
    const depth = 0.3 + rng() * 0.65;
    const x =
      mode === 'loop'
        ? (((baseX + Math.sin(phase + tp) * 0.025 - camX * (depth - 0.35)) % 1) + 1) % 1
        : (((baseX + speedX * progress - camX * (depth - 0.35)) % 1) + 1) % 1;
    const y =
      mode === 'loop'
        ? (((baseY + Math.cos(phase + tp) * 0.02 - camY * (depth - 0.35)) % 1) + 1) % 1
        : (((baseY + speedY * progress - camY * (depth - 0.35)) % 1) + 1) % 1;
    const alpha =
      mode === 'loop'
        ? 0.2 + 0.45 * (0.5 + 0.5 * Math.sin(phase + tp))
        : 0.18 + 0.5 * (0.5 + 0.5 * Math.sin(phase * 1.5 + tp));
    motes.push({ x, y, radius, alpha, depth });
  }

  return { time: t, mode, progress, camera: { camX, camY, zoom, focusDepth, depthDisplace, vignette }, layers: layerStates, motes };
}

function buildProceduralLayers(width, height) {
  const mk = () => {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    return c;
  };
  const bg = mk();
  const bCtx = get2DContext(bg);
  const sky = bCtx.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, '#0b1224');
  sky.addColorStop(0.6, '#2b2452');
  sky.addColorStop(1, '#f4b56a');
  bCtx.fillStyle = sky;
  bCtx.fillRect(0, 0, width, height);
  bCtx.fillStyle = 'rgba(255,240,200,0.85)';
  bCtx.beginPath();
  bCtx.arc(width * 0.68, height * 0.34, Math.min(width, height) * 0.08, 0, Math.PI * 2);
  bCtx.fill();

  const mid = mk();
  const mCtx = get2DContext(mid);
  mCtx.fillStyle = '#1e2742';
  mCtx.beginPath();
  mCtx.moveTo(0, height);
  for (let x = 0; x <= width; x += Math.max(8, Math.round(width / 48))) {
    const nx = x / width;
    mCtx.lineTo(x, height * (0.62 - Math.sin(nx * Math.PI * 2.4 + 0.5) * 0.11));
  }
  mCtx.lineTo(width, height);
  mCtx.fill();

  const fg = mk();
  const fCtx = get2DContext(fg);
  fCtx.fillStyle = '#0d1322';
  const cx = width * 0.32;
  const w = Math.min(width, height) * 0.14;
  fCtx.beginPath();
  fCtx.moveTo(cx, height * 0.5);
  fCtx.lineTo(cx + w, height * 0.96);
  fCtx.lineTo(cx - w, height * 0.96);
  fCtx.fill();

  return [
    { name: 'sky_extend', kind: 'extend', depth: 0.1, parallax: 0.65, sway: 0, drift: 0.01, image: bg },
    { name: 'ridge_plate', kind: 'plate', depth: 0.48, parallax: 1.0, sway: 0, drift: 0, image: mid },
    { name: 'hero_cutout', kind: 'cutout', depth: 0.86, parallax: 1.35, sway: 0.005, drift: 0, image: fg },
  ];
}

function initWebGL(canvas) {
  const base = createQuadProgram(canvas, FRAG_SRC, UNIFORMS);
  if (!base) return null;
  const { gl } = base;
  const createTex = () => {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return t;
  };
  return { ...base, createTex, layerTextures: new Map(), depthTex: null };
}

function sourceDim(img, fallbackW, fallbackH) {
  return {
    w: Number(img?.naturalWidth || img?.width || fallbackW) || fallbackW,
    h: Number(img?.naturalHeight || img?.height || fallbackH) || fallbackH,
  };
}

export function createLayered25D(container, config = {}) {
  let { width, height, fps } = resolveSize(container, config);
  const { canvas, owned } = mountCanvas(container, width, height, config.canvas || null);
  const ctx = get2DContext(canvas);
  const glCanvas = document.createElement('canvas');
  glCanvas.width = width;
  glCanvas.height = height;
  const glState = config.renderer === '2d' ? null : initWebGL(glCanvas);
  let layers = Array.isArray(config.layers) && config.layers.length > 0 ? config.layers : buildProceduralLayers(width, height);
  const depthMap = config.depthMap || null;

  const uploadTex = (tex, img, unit) => {
    glState.gl.activeTexture(unit);
    glState.gl.bindTexture(glState.gl.TEXTURE_2D, tex);
    glState.gl.texImage2D(glState.gl.TEXTURE_2D, 0, glState.gl.RGBA, glState.gl.RGBA, glState.gl.UNSIGNED_BYTE, img);
  };

  function getLayerTex(key, img) {
    if (!glState || !img) return null;
    let tex = glState.layerTextures.get(key);
    if (!tex) { glState.gl.activeTexture(glState.gl.TEXTURE0); tex = glState.createTex(); uploadTex(tex, img, glState.gl.TEXTURE0); glState.layerTextures.set(key, tex); }
    return tex;
  }

  function getDepthTex() {
    if (!glState || !depthMap) return null;
    if (!glState.depthTex) { glState.gl.activeTexture(glState.gl.TEXTURE1); glState.depthTex = glState.createTex(); uploadTex(glState.depthTex, depthMap, glState.gl.TEXTURE1); }
    return glState.depthTex;
  }

  function drawAtmosphere(state) {
    const { motes, camera } = state;
    if (motes.length > 0) {
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const minDim = Math.min(width, height);
      for (const m of motes) {
        const px = m.x * width;
        const py = m.y * height;
        const r = Math.max(1.2, m.radius * minDim);
        const g = ctx.createRadialGradient(px, py, 0, px, py, r * 2.6);
        g.addColorStop(0, `rgba(255,240,195,${(m.alpha * 0.85).toFixed(3)})`);
        g.addColorStop(0.45, `rgba(255,210,125,${(m.alpha * 0.35).toFixed(3)})`);
        g.addColorStop(1, 'rgba(255,210,125,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(px, py, r * 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    if (camera.vignette > 0.001) {
      const vig = ctx.createRadialGradient(
        width * 0.5, height * 0.5, Math.min(width, height) * 0.32,
        width * 0.5, height * 0.5, Math.hypot(width, height) * 0.55,
      );
      vig.addColorStop(0, 'rgba(0,0,0,0)');
      vig.addColorStop(1, `rgba(4,6,12,${(camera.vignette * 0.85).toFixed(3)})`);
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, width, height);
    }
  }

  function render(tInput) {
    const state = evaluateLayeredState(tInput, { ...config, fps, layers });
    const { camera } = state;
    if (glState) {
      const { gl, prog, buf, aPos, u } = glState;
      gl.viewport(0, 0, width, height);
      gl.clearColor(0.05, 0.06, 0.09, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
      const dTex = getDepthTex();
      if (dTex) { gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, dTex); gl.uniform1i(u.uDepthTex, 1); }

      for (let i = 0; i < layers.length; i++) {
        const layer = layers[i];
        const ls = state.layers[i];
        const img = layer.image || layer.source;
        const tex = getLayerTex(layer.name || String(i), img);
        if (!tex) continue;
        const dim = sourceDim(img, width, height);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.uniform1i(u.uLayerTex, 0);
        gl.uniform1f(u.uHasDepth, dTex && layer.kind !== 'extend' ? 1.0 : 0.0);
        gl.uniform2f(u.uOffset, ls.offsetX, ls.offsetY);
        gl.uniform2f(u.uScale, ls.scale * Math.max(1, dim.w / width), ls.scale * Math.max(1, dim.h / height));
        gl.uniform1f(u.uSway, ls.sway);
        gl.uniform2f(u.uCamShift, camera.camX, camera.camY);
        gl.uniform1f(u.uDepthDisplace, camera.depthDisplace);
        gl.uniform1f(u.uLayerDepth, ls.depth);
        gl.uniform1f(u.uBlurRadius, ls.blur);
        gl.uniform2f(u.uTexelSize, 1 / Math.max(1, dim.w), 1 / Math.max(1, dim.h));
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      gl.flush();
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(glCanvas, 0, 0, width, height);
    } else {
      ctx.fillStyle = '#0d1017';
      ctx.fillRect(0, 0, width, height);
      for (let i = 0; i < layers.length; i++) {
        const layer = layers[i];
        const ls = state.layers[i];
        const img = layer.image || layer.source;
        if (!img) continue;
        const dim = sourceDim(img, width, height);
        const drawW = Math.max(width, (dim.w / Math.max(1, dim.h)) * height) * ls.scale;
        const drawH = (drawW / Math.max(1, dim.w)) * dim.h;
        ctx.save();
        ctx.translate(width * 0.5 + ls.offsetX * width, height * 0.5 + ls.offsetY * height);
        if (Math.abs(ls.sway) > 1e-5) ctx.rotate(ls.sway);
        if (ls.blur > 0.25) ctx.filter = `blur(${ls.blur.toFixed(2)}px)`;
        ctx.drawImage(img, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
        ctx.restore();
      }
    }
    drawAtmosphere(state);
    return state;
  }

  function resize(w, h) {
    width = Math.max(64, Math.round(w));
    height = Math.max(64, Math.round(h));
    canvas.width = width;
    canvas.height = height;
    glCanvas.width = width;
    glCanvas.height = height;
    if (!Array.isArray(config.layers) || config.layers.length === 0) {
      layers = buildProceduralLayers(width, height);
      if (glState) {
        for (const tex of glState.layerTextures.values()) glState.gl.deleteTexture(tex);
        glState.layerTextures.clear();
      }
    }
  }

  function dispose() {
    if (glState) {
      for (const tex of glState.layerTextures.values()) glState.gl.deleteTexture(tex);
      glState.layerTextures.clear();
      if (glState.depthTex) glState.gl.deleteTexture(glState.depthTex);
      if (glState.tex) glState.gl.deleteTexture(glState.tex);
      glState.gl.deleteBuffer(glState.buf);
      glState.gl.deleteProgram(glState.prog);
    }
    if (owned && canvas.parentNode) canvas.parentNode.removeChild(canvas);
  }

  return { canvas, render, resize, dispose };
}
