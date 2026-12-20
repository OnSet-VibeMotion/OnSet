/**
 * onset-fx/onetake-camera.js — Clean-room deterministic continuous one-take camera rig (pure ESM).
 *
 * Driven purely by timestamp `t` (seconds): zero unseeded RNG, zero wall-clock APIs,
 * zero rAF drift. Identical output for any out-of-order seek(t).
 *
 * Features:
 * - C1 smooth Hermite / Catmull-Rom pan, log-space zoom (wide overview to 10x+ crisp UI close-up), & rotation
 * - Analytical spring-damped settle with exact C1 continuity at hold boundaries
 * - Deterministic 1D gradient Perlin + harmonic handheld micro-drift that settles to 0 during hold windows
 * - Synchronized impact recoil impulses via impulse(tHit, strength, decay)
 * - focusRect(rect, padding) framing helper & morphAnchor(fromEl, toEl, progress) carry-anchor helper
 */

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth5 = (t) => {
  const x = clamp(t, 0, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
};

/** Deterministic integer hash -> gradient in [-1, 1]. */
function grad1(i, seed) {
  let h = Math.imul(i | 0, 374761393) ^ Math.imul(seed | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = (h ^ (h >>> 16)) >>> 0;
  return (h / 2147483647.5) - 1;
}

/** Deterministic 1D C2-smooth gradient Perlin noise in roughly [-1, 1]. */
export function perlin1D(x, seed = 1337) {
  const i0 = Math.floor(x);
  const f = x - i0;
  const u = f * f * f * (f * (f * 6 - 15) + 10);
  const n0 = grad1(i0, seed) * f;
  const n1 = grad1(i0 + 1, seed) * (f - 1);
  return lerp(n0, n1, u) * 2;
}

/** Normalize keyframe list sorted by timestamp `t`. */
function normalizeKeyframes(list) {
  if (!Array.isArray(list) || list.length === 0) {
    return [{ t: 0, x: 0, y: 0, zoom: 1, rotateDeg: 0, holdSec: 0, spring: 0 }];
  }
  return list
    .map((kf) => ({
      t: Math.max(0, Number(kf?.t) || 0),
      x: Number(kf?.x) || 0,
      y: Number(kf?.y) || 0,
      zoom: clamp(Number(kf?.zoom) > 0 ? Number(kf.zoom) : 1, 0.05, 64),
      rotateDeg: Number(kf?.rotateDeg) || 0,
      holdSec: Math.max(0, Number(kf?.holdSec ?? (kf?.holdMs ? Number(kf.holdMs) / 1000 : 0)) || 0),
      spring: clamp(Number(kf?.spring) || 0, 0, 0.5),
    }))
    .sort((a, b) => a.t - b.t);
}

/** Compute C1 finite-difference tangent at keyframe index `idx` (0 at hold boundaries). */
function keyframeTangent(kfs, idx, getter) {
  const cur = kfs[idx];
  if (kfs.length <= 1 || cur.holdSec > 0) return 0;
  if (idx === 0 || idx === kfs.length - 1) return 0;
  const prev = kfs[idx - 1];
  const next = kfs[idx + 1];
  const dtPrev = Math.max(1e-4, cur.t - (prev.t + prev.holdSec));
  const dtNext = Math.max(1e-4, next.t - cur.t);
  const sPrev = (getter(cur) - getter(prev)) / dtPrev;
  const sNext = (getter(next) - getter(cur)) / dtNext;
  // Monotone-guarded average prevents wild overshoot on sharp direction changes while keeping C1 slope.
  if (sPrev * sNext <= 0) return 0;
  return (2 * sPrev * sNext) / (sPrev + sNext);
}

function hermite(p0, p1, m0, m1, dt, u) {
  const u2 = u * u;
  const u3 = u2 * u;
  return (
    (2 * u3 - 3 * u2 + 1) * p0 +
    (u3 - 2 * u2 + u) * m0 * dt +
    (-2 * u3 + 3 * u2) * p1 +
    (u3 - u2) * m1 * dt
  );
}

/** Smooth [0, 1] envelope that equals exact 0 inside every keyframe hold window. */
function computeDriftActivity(t, kfs, settleSec) {
  if (kfs.length === 0) return 1;
  const ramp = Math.max(0.02, settleSec);
  let activity = 1;
  for (let i = 0; i < kfs.length; i++) {
    const kf = kfs[i];
    const start = kf.t;
    const end = i === kfs.length - 1 ? Infinity : kf.t + kf.holdSec;
    if (kf.holdSec <= 0 && i !== kfs.length - 1) continue;
    if (t >= start && t <= end) return 0;
    const dist = t < start ? start - t : t - end;
    if (dist < ramp) activity = Math.min(activity, smooth5(dist / ramp));
  }
  return activity;
}

/** Evaluate deterministic handheld micro-drift (Perlin + harmonic sinusoid). */
export function evaluateHandheldDrift(t, zoom = 1, opts = {}, activity = 1) {
  if (activity <= 0 || opts.enabled === false) {
    return { x: 0, y: 0, rotateDeg: 0 };
  }
  const ampPx = Number.isFinite(opts.amplitudePx) ? opts.amplitudePx : 5.5;
  const ampRot = Number.isFinite(opts.amplitudeDeg) ? opts.amplitudeDeg : 0.28;
  const freq = Number.isFinite(opts.frequency) ? opts.frequency : 0.65;
  const seed = Number.isFinite(opts.seed) ? opts.seed : 4099;
  const zoomAtten = 1 / Math.sqrt(Math.max(1, zoom));
  const scale = activity * zoomAtten;

  const nx = perlin1D(t * freq, seed) * 0.7 + Math.sin(t * freq * 2.13 + 0.7) * 0.3;
  const ny = perlin1D(t * freq * 0.91 + 17.3, seed + 101) * 0.7 + Math.cos(t * freq * 1.87 + 1.9) * 0.3;
  const nr = perlin1D(t * freq * 0.55 + 31.7, seed + 211) * 0.65 + Math.sin(t * freq * 1.29 + 0.3) * 0.35;

  return {
    x: nx * ampPx * scale,
    y: ny * ampPx * scale,
    rotateDeg: nr * ampRot * scale,
  };
}

/** Evaluate a single deterministic impact recoil impulse at timestamp `t`. */
export function evaluateImpulse(t, imp) {
  const dt = t - imp.t;
  if (dt <= 0) return { x: 0, y: 0, zoomMul: 1, rotateDeg: 0 };
  const decay = Math.max(0.5, Number(imp.decay) || 8);
  const x = dt * decay;
  if (x > 16) return { x: 0, y: 0, zoomMul: 1, rotateDeg: 0 };
  const strength = Number(imp.strength) || 0;
  // Critically damped punch: 0 at dt=0, peaks at 1.0 when dt = 1/decay, smooth decay.
  const punch = x * Math.exp(1 - x);
  const ring = Math.exp(-x) * Math.sin(x * 2.2);
  const yKick = Number.isFinite(imp.yKickPx) ? imp.yKickPx : 10;
  const xKick = Number.isFinite(imp.xKickPx) ? imp.xKickPx : 3;
  const zoomKick = Number.isFinite(imp.zoomKick) ? imp.zoomKick : 0.035;
  const rotKick = Number.isFinite(imp.rotKickDeg) ? imp.rotKickDeg : 0.45;
  return {
    x: xKick * strength * ring,
    y: yKick * strength * punch,
    zoomMul: Math.max(0.5, 1 + zoomKick * strength * punch),
    rotateDeg: rotKick * strength * ring,
  };
}

/** Compute framing pose `{ x, y, zoom, rotateDeg: 0 }` that fits `rect` inside `viewport` with `padding`. */
export function computeFocusRect(rect, viewport, padding = 48) {
  const vw = Math.max(1, Number(viewport?.width) || 1920);
  const vh = Math.max(1, Number(viewport?.height) || 1080);
  const rx = Number(rect?.x ?? rect?.left) || 0;
  const ry = Number(rect?.y ?? rect?.top) || 0;
  const rw = Math.max(1, Number(rect?.width) || 1);
  const rh = Math.max(1, Number(rect?.height) || 1);

  let padL = 48;
  let padR = 48;
  let padT = 48;
  let padB = 48;
  if (typeof padding === 'number' && Number.isFinite(padding)) {
    padL = padR = padT = padB = Math.max(0, padding);
  } else if (padding && typeof padding === 'object') {
    const px = Number(padding.x);
    const py = Number(padding.y);
    padL = Math.max(0, Number(padding.left ?? (Number.isFinite(px) ? px : 48)) || 0);
    padR = Math.max(0, Number(padding.right ?? (Number.isFinite(px) ? px : 48)) || 0);
    padT = Math.max(0, Number(padding.top ?? (Number.isFinite(py) ? py : 48)) || 0);
    padB = Math.max(0, Number(padding.bottom ?? (Number.isFinite(py) ? py : 48)) || 0);
  }

  const availW = Math.max(16, vw - padL - padR);
  const availH = Math.max(16, vh - padT - padB);
  const zoom = clamp(Math.min(availW / rw, availH / rh), 0.05, 32);
  const cx = rx + rw * 0.5 + (padR - padL) / (2 * zoom);
  const cy = ry + rh * 0.5 + (padB - padT) / (2 * zoom);
  return { x: cx, y: cy, zoom, rotateDeg: 0 };
}

/** Read element geometry in world coordinates (supports CSS layout offsets or explicit data-rect / mock). */
function readElementBox(el, worldEl) {
  if (!el) return { x: 0, y: 0, width: 100, height: 100 };
  if (el.dataset?.worldRect) {
    const parts = el.dataset.worldRect.split(',').map(Number);
    if (parts.length === 4 && parts.every(Number.isFinite)) {
      return { x: parts[0], y: parts[1], width: Math.max(1, parts[2]), height: Math.max(1, parts[3]) };
    }
  }
  if (typeof el.offsetWidth === 'number' && el.offsetWidth > 0 && typeof el.offsetHeight === 'number' && el.offsetHeight > 0) {
    let x = 0;
    let y = 0;
    let cur = el;
    let guard = 0;
    while (cur && cur !== worldEl && guard++ < 32) {
      x += Number(cur.offsetLeft) || 0;
      y += Number(cur.offsetTop) || 0;
      cur = cur.offsetParent;
    }
    return { x, y, width: el.offsetWidth, height: el.offsetHeight };
  }
  if (typeof el.getBoundingClientRect === 'function') {
    const r = el.getBoundingClientRect();
    const wr = worldEl && typeof worldEl.getBoundingClientRect === 'function' ? worldEl.getBoundingClientRect() : { left: 0, top: 0 };
    return {
      x: (Number(r.left) || 0) - (Number(wr.left) || 0),
      y: (Number(r.top) || 0) - (Number(wr.top) || 0),
      width: Math.max(1, Number(r.width) || 100),
      height: Math.max(1, Number(r.height) || 100),
    };
  }
  return {
    x: Number(el.x) || 0,
    y: Number(el.y) || 0,
    width: Math.max(1, Number(el.width) || 100),
    height: Math.max(1, Number(el.height) || 100),
  };
}

/**
 * Carry-anchor morph helper: visibly transforms `fromEl` into `toEl` across progress [0, 1].
 * Stateless & reversible: resets inline morph styles cleanly at progress <= 0 and >= 1.
 */
export function morphAnchor(fromEl, toEl, progress, opts = {}) {
  const rawP = clamp(Number(progress) || 0, 0, 1);
  const p = opts.ease === 'linear' ? rawP : smooth5(rawP);
  const worldEl = opts.worldEl || null;
  const fromBox = opts.fromRect || readElementBox(fromEl, worldEl);
  const toBox = opts.toRect || readElementBox(toEl, worldEl);

  const curX = lerp(fromBox.x, toBox.x, p);
  const curY = lerp(fromBox.y, toBox.y, p);
  const curW = lerp(fromBox.width, toBox.width, p);
  const curH = lerp(fromBox.height, toBox.height, p);

  const fromDx = curX - fromBox.x;
  const fromDy = curY - fromBox.y;
  const fromSx = curW / Math.max(1, fromBox.width);
  const fromSy = curH / Math.max(1, fromBox.height);

  const toDx = curX - toBox.x;
  const toDy = curY - toBox.y;
  const toSx = curW / Math.max(1, toBox.width);
  const toSy = curH / Math.max(1, toBox.height);

  // Overlapping crossfade so there is never an empty flash mid-morph.
  const fromOpacity = p <= 0 ? 1 : p >= 1 ? 0 : clamp(1 - smooth5((p - 0.15) / 0.7), 0, 1);
  const toOpacity = p <= 0 ? 0 : p >= 1 ? 1 : clamp(smooth5((p - 0.1) / 0.65), 0, 1);
  const maxBlur = Number.isFinite(opts.blurPx) ? clamp(opts.blurPx, 0, 12) : 2.5;
  const midBlur = Math.sin(Math.PI * p) * maxBlur;

  const fromTransform =
    rawP <= 0 ? '' : `translate(${fromDx.toFixed(3)}px, ${fromDy.toFixed(3)}px) scale(${fromSx.toFixed(5)}, ${fromSy.toFixed(5)})`;
  const toTransform =
    rawP >= 1 ? '' : `translate(${toDx.toFixed(3)}px, ${toDy.toFixed(3)}px) scale(${toSx.toFixed(5)}, ${toSy.toFixed(5)})`;

  if (fromEl?.style) {
    fromEl.style.transformOrigin = '0 0';
    fromEl.style.transform = fromTransform;
    fromEl.style.opacity = String(fromOpacity);
    fromEl.style.visibility = fromOpacity <= 0 ? 'hidden' : 'visible';
    fromEl.style.filter = midBlur > 0.05 && rawP > 0 && rawP < 1 ? `blur(${midBlur.toFixed(2)}px)` : '';
    fromEl.style.pointerEvents = rawP >= 0.5 ? 'none' : '';
  }
  if (toEl?.style) {
    toEl.style.transformOrigin = '0 0';
    toEl.style.transform = toTransform;
    toEl.style.opacity = String(toOpacity);
    toEl.style.visibility = toOpacity <= 0 ? 'hidden' : 'visible';
    toEl.style.filter = midBlur > 0.05 && rawP > 0 && rawP < 1 ? `blur(${midBlur.toFixed(2)}px)` : '';
    toEl.style.pointerEvents = rawP < 0.5 ? 'none' : '';
  }

  return {
    progress: p,
    x: curX,
    y: curY,
    width: curW,
    height: curH,
    fromOpacity,
    toOpacity,
    fromTransform,
    toTransform,
    blurPx: midBlur,
  };
}

/** Pure pose evaluation at timestamp `t` (seconds). */
export function evaluateOneTakePose(t, state) {
  const time = Math.max(0, Number(t) || 0);
  const kfs = state.keyframes;
  const vw = state.viewport.width;
  const vh = state.viewport.height;

  let baseX = kfs[0].x;
  let baseY = kfs[0].y;
  let baseZoom = kfs[0].zoom;
  let baseRot = kfs[0].rotateDeg;
  let inHold = time <= kfs[0].t + kfs[0].holdSec;

  if (kfs.length > 1) {
    const last = kfs[kfs.length - 1];
    if (time >= last.t) {
      baseX = last.x;
      baseY = last.y;
      baseZoom = last.zoom;
      baseRot = last.rotateDeg;
      inHold = true;
    } else if (time > kfs[0].t) {
      let seg = 0;
      for (let i = 0; i < kfs.length - 1; i++) {
        if (time >= kfs[i].t && time < kfs[i + 1].t) {
          seg = i;
          break;
        }
      }
      const a = kfs[seg];
      const b = kfs[seg + 1];
      const holdEnd = Math.min(b.t, a.t + a.holdSec);
      if (time <= holdEnd) {
        baseX = a.x;
        baseY = a.y;
        baseZoom = a.zoom;
        baseRot = a.rotateDeg;
        inHold = true;
      } else {
        inHold = false;
        const dt = Math.max(1e-5, b.t - holdEnd);
        const u = clamp((time - holdEnd) / dt, 0, 1);
        const m0x = keyframeTangent(kfs, seg, (k) => k.x);
        const m1x = keyframeTangent(kfs, seg + 1, (k) => k.x);
        const m0y = keyframeTangent(kfs, seg, (k) => k.y);
        const m1y = keyframeTangent(kfs, seg + 1, (k) => k.y);
        const m0z = keyframeTangent(kfs, seg, (k) => Math.log(k.zoom));
        const m1z = keyframeTangent(kfs, seg + 1, (k) => Math.log(k.zoom));
        const m0r = keyframeTangent(kfs, seg, (k) => k.rotateDeg);
        const m1r = keyframeTangent(kfs, seg + 1, (k) => k.rotateDeg);

        // Add subtle C1 spring settle overshoot when requested on a hold-bounded beat.
        const sp = b.spring || state.defaultSpring || 0;
        const springBias = sp > 0 && m0x === 0 && m1x === 0 ? sp * Math.exp(-5 * u) * Math.sin(Math.PI * 2 * u) * u * (1 - u) * 3.2 : 0;
        const s = u + springBias;

        baseX = hermite(a.x, b.x, m0x, m1x, dt, s);
        baseY = hermite(a.y, b.y, m0y, m1y, dt, s);
        baseZoom = Math.exp(hermite(Math.log(a.zoom), Math.log(b.zoom), m0z, m1z, dt, s));
        baseRot = hermite(a.rotateDeg, b.rotateDeg, m0r, m1r, dt, s);
      }
    }
  }

  const driftActivity = computeDriftActivity(time, kfs, state.driftSettleSec);
  const drift = evaluateHandheldDrift(time, baseZoom, state.drift, driftActivity);

  let rx = 0;
  let ry = 0;
  let rZoomMul = 1;
  let rRot = 0;
  for (const imp of state.impulses) {
    const r = evaluateImpulse(time, imp);
    rx += r.x;
    ry += r.y;
    rZoomMul *= r.zoomMul;
    rRot += r.rotateDeg;
  }

  const x = baseX + drift.x + rx / Math.max(0.25, baseZoom);
  const y = baseY + drift.y + ry / Math.max(0.25, baseZoom);
  const zoom = clamp(baseZoom * rZoomMul, 0.05, 64);
  const rotateDeg = baseRot + drift.rotateDeg + rRot;

  const transform =
    `translate(${(vw * 0.5).toFixed(3)}px, ${(vh * 0.5).toFixed(3)}px) ` +
    `scale(${zoom.toFixed(6)}) ` +
    `rotate(${rotateDeg.toFixed(4)}deg) ` +
    `translate(${(-x).toFixed(3)}px, ${(-y).toFixed(3)}px)`;

  return {
    t: time,
    x,
    y,
    zoom,
    rotateDeg,
    inHold,
    driftActivity,
    base: { x: baseX, y: baseY, zoom: baseZoom, rotateDeg: baseRot },
    drift,
    recoil: { x: rx, y: ry, zoomMul: rZoomMul, rotateDeg: rRot },
    transform,
  };
}

/**
 * Create a deterministic continuous one-take camera rig bound to `viewportEl` & `worldEl`.
 */
export function createOneTakeCamera(viewportEl, worldEl, opts = {}) {
  const resolveViewport = () => {
    const sc = typeof window !== 'undefined' ? window.ONSET_SCENE : null;
    const width = Math.max(
      1,
      Number(opts.viewportWidth) ||
        Number(viewportEl?.clientWidth) ||
        Number(sc?.width_px) ||
        Number(sc?.canvas?.width_px) ||
        1920,
    );
    const height = Math.max(
      1,
      Number(opts.viewportHeight) ||
        Number(viewportEl?.clientHeight) ||
        Number(sc?.height_px) ||
        Number(sc?.canvas?.height_px) ||
        1080,
    );
    return { width, height };
  };

  const state = {
    viewport: resolveViewport(),
    keyframes: normalizeKeyframes(opts.keyframes),
    impulses: [],
    drift: opts.drift || {},
    driftSettleSec: Number.isFinite(opts.driftSettleSec) ? Math.max(0.02, opts.driftSettleSec) : 0.18,
    defaultSpring: clamp(Number(opts.spring) || 0, 0, 0.5),
  };

  if (viewportEl?.style) {
    viewportEl.style.overflow = 'hidden';
    if (!viewportEl.style.position) viewportEl.style.position = 'relative';
  }
  if (worldEl?.style) {
    worldEl.style.transformOrigin = '0 0';
  }

  let currentTime = 0;

  const setKeyframes = (list) => {
    state.keyframes = normalizeKeyframes(list);
    return api;
  };

  const addKeyframe = (kf) => {
    state.keyframes = normalizeKeyframes([...state.keyframes, kf]);
    return api;
  };

  const impulse = (tHit, strength = 1, decay = 8, extra = {}) => {
    const entry =
      tHit && typeof tHit === 'object'
        ? { t: Math.max(0, Number(tHit.t) || 0), strength: Number(tHit.strength ?? 1), decay: Number(tHit.decay ?? 8), ...tHit }
        : { t: Math.max(0, Number(tHit) || 0), strength: Number(strength) || 0, decay: Number(decay) || 8, ...extra };
    state.impulses.push(entry);
    return api;
  };

  const clearImpulses = () => {
    state.impulses.length = 0;
    return api;
  };

  const focusRect = (rectOrEl, padding = 48) => {
    const vp = resolveViewport();
    state.viewport = vp;
    const isDomLike =
      rectOrEl &&
      typeof rectOrEl === 'object' &&
      (rectOrEl.nodeType === 1 || typeof rectOrEl.getBoundingClientRect === 'function' || rectOrEl.dataset);
    const box = isDomLike ? readElementBox(rectOrEl, worldEl) : rectOrEl;
    return computeFocusRect(box, vp, padding);
  };

  const evaluate = (t = 0) => {
    state.viewport = resolveViewport();
    return evaluateOneTakePose(t, state);
  };

  const seek = (t = 0) => {
    const pose = evaluate(t);
    currentTime = pose.t;
    if (worldEl?.style) {
      worldEl.style.transformOrigin = '0 0';
      worldEl.style.transform = pose.transform;
    }
    return pose;
  };

  const api = {
    setKeyframes,
    addKeyframe,
    impulse,
    clearImpulses,
    focusRect,
    morphAnchor: (fromEl, toEl, progress, morphOpts = {}) =>
      morphAnchor(fromEl, toEl, progress, { worldEl, ...morphOpts }),
    evaluate,
    seek,
    getViewport: () => ({ ...resolveViewport() }),
    get time() {
      return currentTime;
    },
    dispose: () => {
      state.impulses.length = 0;
    },
  };

  return api;
}
