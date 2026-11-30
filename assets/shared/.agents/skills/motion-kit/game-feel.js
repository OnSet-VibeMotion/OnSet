// motion-kit / game-feel.js
// Deterministic 2D/3D motion-feel primitives for HyperFrames scenes:
// analytic springs, volume-preserving squash & stretch, hitstop time remap,
// trauma^2 micro-shake, fixed-step Verlet ropes, and secondary follow chains.
// Pure ESM, zero dependencies, bit-for-bit identical under arbitrary frame seeks.

const TWO_PI = Math.PI * 2;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function hashSeed(seed) {
  if (typeof seed === 'number' && Number.isFinite(seed)) return seed >>> 0;
  const s = String(seed ?? 'motion-kit');
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h >>> 0;
}

function smoothNoise1D(x, seed) {
  const hash = (n) => {
    let k = (Math.imul(n | 0, 374761393) + Math.imul(seed >>> 0, 668265263)) | 0;
    k = Math.imul(k ^ (k >>> 13), 1274126177);
    return (((k ^ (k >>> 16)) >>> 0) / 4294967296) * 2 - 1;
  };
  const i0 = Math.floor(x), f = x - i0, u = f * f * f * (f * (f * 6 - 15) + 10);
  const g0 = hash(i0);
  return g0 + (hash(i0 + 1) - g0) * u;
}

function defaultFps(optFps) {
  if (optFps != null) {
    if (!Number.isFinite(optFps) || optFps <= 0) throw new Error('MotionKit: fps must be positive');
    return optFps;
  }
  const g = typeof globalThis !== 'undefined' ? globalThis : null;
  const sf = g?.ONSET_SCENE && typeof g.ONSET_SCENE.fps === 'number' ? g.ONSET_SCENE.fps : 30;
  return sf > 0 ? sf : 30;
}

function readVec2(v, fb = [0, 0]) {
  if (Array.isArray(v)) return [Number(v[0] ?? fb[0]), Number(v[1] ?? fb[1])];
  if (v && typeof v === 'object') return [Number(v.x ?? v.vx ?? fb[0]), Number(v.y ?? v.vy ?? fb[1])];
  return [fb[0], fb[1]];
}

function springParams(opts, fps) {
  if (opts.stiffness != null) {
    const mass = opts.mass > 0 ? opts.mass : 1;
    const k = opts.stiffness > 0 ? opts.stiffness : 180;
    const c = opts.damping >= 0 ? opts.damping : 2 * Math.sqrt(k * mass) * 0.7;
    return { w0: Math.sqrt(k / mass), zeta: c / (2 * Math.sqrt(k * mass)) };
  }
  const duration = opts.durationFrames != null ? opts.durationFrames / fps : (opts.duration ?? 0.5);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('MotionKit: spring duration must be positive');
  const bounce = opts.bounce ?? 0.2;
  if (!Number.isFinite(bounce) || bounce <= -1 || bounce >= 1) throw new Error('MotionKit: bounce must lie in (-1, 1)');
  return { w0: TWO_PI / duration, zeta: bounce >= 0 ? 1 - bounce : 1 / (1 + bounce) };
}

/** Analytic closed-form 1D spring returning `{ value, velocity, settled }` (velocity in units/sec). */
export function springWithVelocity(frame, startFrame = 0, options = {}) {
  const from = options.from ?? 0, to = options.to ?? 1, elapsed = frame - startFrame;
  if (elapsed < 0) return { value: from, velocity: 0, settled: false };
  if (elapsed === 0) return { value: from, velocity: options.initialVelocity ?? 0, settled: false };
  const fps = defaultFps(options.fps);
  const { w0, zeta } = springParams(options, fps);
  const t = elapsed / fps, x0 = from - to, v0 = options.initialVelocity ?? 0;
  let dx = 0, vel = 0;

  if (Math.abs(zeta - 1) < 1e-6) {
    const decay = Math.exp(-w0 * t), b = v0 + w0 * x0;
    dx = decay * (x0 + b * t);
    vel = decay * (b - w0 * (x0 + b * t));
  } else if (zeta < 1) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta), env = Math.exp(-zeta * w0 * t);
    const b = (v0 + zeta * w0 * x0) / wd, c = Math.cos(wd * t), s = Math.sin(wd * t);
    dx = env * (x0 * c + b * s);
    vel = env * ((-zeta * w0 * x0 + wd * b) * c + (-zeta * w0 * b - wd * x0) * s);
  } else {
    const r = w0 * Math.sqrt(zeta * zeta - 1), r1 = -zeta * w0 + r, r2 = -zeta * w0 - r;
    const c1 = (v0 - r2 * x0) / (r1 - r2), c2 = (r1 * x0 - v0) / (r1 - r2);
    const e1 = Math.exp(r1 * t), e2 = Math.exp(r2 * t);
    dx = c1 * e1 + c2 * e2;
    vel = c1 * r1 * e1 + c2 * r2 * e2;
  }

  if (Math.abs(dx) < (options.restDisplacement ?? 1e-4) && Math.abs(vel) < (options.restVelocity ?? 1e-3)) {
    return { value: to, velocity: 0, settled: true };
  }
  return { value: to + dx, velocity: vel, settled: false };
}

/** Analytic closed-form 2D spring returning `{ x, y, vx, vy, speed, angle, settled }`. */
export function spring2D(frame, startFrame, from, to, options = {}) {
  const [fx, fy] = readVec2(from), [tx, ty] = readVec2(to), [ivx, ivy] = readVec2(options.initialVelocity);
  const sx = springWithVelocity(frame, startFrame, { ...options, ...options.xOptions, from: fx, to: tx, initialVelocity: ivx });
  const sy = springWithVelocity(frame, startFrame, { ...options, ...options.yOptions, from: fy, to: ty, initialVelocity: ivy });
  const speed = Math.hypot(sx.velocity, sy.velocity);
  return {
    x: sx.value, y: sy.value, vx: sx.velocity, vy: sy.velocity, speed,
    angle: speed > 1e-6 ? Math.atan2(sy.velocity, sx.velocity) : 0,
    settled: sx.settled && sy.settled,
  };
}

/** Volume-preserving squash & stretch (`sx * sy === 1`) from scalar speed, 2D velocity, or landing `impact`. */
export function squashStretch(velocity, options = {}) {
  const intensity = options.intensity ?? 0.00045;
  const maxStretch = Math.max(1, options.maxStretch ?? 1.35);
  const minSquash = clamp(options.minSquash ?? 1 / maxStretch, 0.2, 1);
  const impact = clamp(options.impact ?? 0, 0, 1);
  const axis = options.axis || 'velocity';
  let vx = 0, vy = 0, speed = 0;
  if (typeof velocity === 'number') { speed = Math.abs(velocity); vx = velocity; }
  else { [vx, vy] = readVec2(velocity); speed = Math.hypot(vx, vy); }
  const primary = impact > 0 ? clamp(1 - impact * (1 - minSquash), minSquash, 1) : clamp(1 + speed * intensity, minSquash, maxStretch);
  const secondary = 1 / primary;
  const sx = axis === 'y' ? secondary : primary, sy = axis === 'y' ? primary : secondary;
  return { sx, sy, scaleX: sx, scaleY: sy, angle: speed > 1e-6 ? Math.atan2(vy, vx) : 0, area: sx * sy };
}

/** Deterministic hitstop (freeze-frame) time remapper. Pure closed-form function of `frame`. */
export function hitstopTime(frame, hits = []) {
  const list = (Array.isArray(hits) ? hits : hits ? [hits] : [])
    .map((h, index) => ({ index, atFrame: Number(h.atFrame ?? h.at ?? 0), durationFrames: Math.max(0, Number(h.durationFrames ?? h.duration ?? 0)), end: -Infinity }))
    .filter((h) => h.durationFrames > 0)
    .sort((a, b) => a.atFrame - b.atFrame || a.index - b.index);

  let frozenSoFar = 0;
  for (let i = 0; i < list.length; i++) {
    const hit = list[i];
    const start = Math.max(hit.atFrame, i > 0 ? list[i - 1].end : -Infinity);
    hit.end = start + hit.durationFrames;
    if (frame < start) break;
    if (frame < hit.end) {
      const elapsed = frame - start;
      return { frame: start - frozenSoFar, frozen: true, hitIndex: hit.index, hitProgress: clamp(elapsed / hit.durationFrames, 0, 1), totalFrozenFrames: frozenSoFar + elapsed };
    }
    frozenSoFar += hit.durationFrames;
  }
  return { frame: frame - frozenSoFar, frozen: false, hitIndex: -1, hitProgress: 0, totalFrozenFrames: frozenSoFar };
}

/** Deterministic trauma^2 camera micro-shake driven purely by `frame` and trigger list. */
export function cameraShake(frame, triggers = [], options = {}) {
  const list = Array.isArray(triggers) ? triggers : triggers ? [triggers] : [];
  const maxX = options.maxX ?? 18, maxY = options.maxY ?? 14, maxRotDeg = options.maxRotDeg ?? 2.2;
  const frequency = options.frequency ?? 0.72, power = options.power ?? 2, defaultDecay = options.decay ?? 0.06;
  const seed = hashSeed(options.seed ?? 42);

  let trauma = 0;
  for (const tr of list) {
    const start = Number(tr.atFrame ?? tr.at ?? 0);
    if (frame < start) continue;
    const init = clamp(Number(tr.trauma ?? 0.6), 0, 1), decay = Number(tr.decay ?? defaultDecay), dt = frame - start;
    const rem = options.decayMode === 'exp' ? init * Math.exp(-decay * dt) : init - dt * decay;
    if (rem > 0) trauma += rem;
  }
  trauma = clamp(trauma, 0, 1);
  if (trauma <= 1e-6) return { x: 0, y: 0, rotDeg: 0, trauma: 0, shake: 0 };
  const shake = Math.pow(trauma, power), s = frame * frequency;
  return {
    x: smoothNoise1D(s, seed + 101) * maxX * shake,
    y: smoothNoise1D(s + 31.7, seed + 211) * maxY * shake,
    rotDeg: smoothNoise1D(s + 67.3, seed + 307) * maxRotDeg * shake,
    trauma,
    shake,
  };
}

/** Deterministic fixed-step (`dt = 1/60`) Verlet rope / soft-body ribbon with seek-back auto-reset. */
export function verletRope(options = {}) {
  const count = Math.max(2, Math.round(options.points ?? 12));
  const totalLength = options.length ?? 240, segLen = totalLength / (count - 1);
  const [gx, gy] = readVec2(options.gravity, [0, 980]);
  const damping = clamp(options.damping ?? 0.992, 0.5, 1);
  const iterations = Math.max(1, Math.round(options.iterations ?? 8));
  const fps = defaultFps(options.fps), dt = options.dt > 0 ? options.dt : 1 / 60;
  const anchorOpt = options.anchor ?? [0, 0], endAnchorOpt = options.endAnchor ?? null, windOpt = options.wind ?? null;
  const evalAnchor = (opt, t, step) => (typeof opt === 'function' ? readVec2(opt(t, step)) : readVec2(opt));
  const x = new Float64Array(count), y = new Float64Array(count), ox = new Float64Array(count), oy = new Float64Array(count);
  let lastStep = 0;

  function reset() {
    const [ax, ay] = evalAnchor(anchorOpt, 0, 0);
    const [bx, by] = endAnchorOpt !== null ? evalAnchor(endAnchorOpt, 0, 0) : [ax, ay + totalLength];
    for (let i = 0; i < count; i++) {
      const u = i / (count - 1);
      x[i] = ox[i] = ax + (bx - ax) * u;
      y[i] = oy[i] = ay + (by - ay) * u;
    }
    lastStep = 0;
  }

  function stepOnce(stepIdx) {
    const t = stepIdx * dt, dt2 = dt * dt;
    for (let i = 0; i < count; i++) {
      if (i === 0 || (endAnchorOpt !== null && i === count - 1)) continue;
      const [wx, wy] = typeof windOpt === 'function' ? readVec2(windOpt(t, i, x[i], y[i])) : windOpt ? readVec2(windOpt) : [0, 0];
      const vx = (x[i] - ox[i]) * damping, vy = (y[i] - oy[i]) * damping;
      ox[i] = x[i]; oy[i] = y[i];
      x[i] += vx + (gx + wx) * dt2; y[i] += vy + (gy + wy) * dt2;
    }
    const [ax, ay] = evalAnchor(anchorOpt, t, stepIdx);
    const endPos = endAnchorOpt !== null ? evalAnchor(endAnchorOpt, t, stepIdx) : null;
    for (let iter = 0; iter < iterations; iter++) {
      x[0] = ax; y[0] = ay;
      if (endPos) { x[count - 1] = endPos[0]; y[count - 1] = endPos[1]; }
      for (let i = 0; i < count - 1; i++) {
        const dx = x[i + 1] - x[i], dy = y[i + 1] - y[i], dist = Math.hypot(dx, dy) || 1e-9, diff = (dist - segLen) / dist;
        const pinA = i === 0, pinB = endPos !== null && i + 1 === count - 1;
        if (pinA && pinB) continue;
        if (pinA) { x[i + 1] -= dx * diff; y[i + 1] -= dy * diff; }
        else if (pinB) { x[i] += dx * diff; y[i] += dy * diff; }
        else { x[i] += dx * diff * 0.5; y[i] += dy * diff * 0.5; x[i + 1] -= dx * diff * 0.5; y[i + 1] -= dy * diff * 0.5; }
      }
    }
  }

  reset();
  return {
    reset,
    atFrame(frame) {
      const targetStep = Math.max(0, Math.round(frame / fps / dt));
      if (targetStep < lastStep) reset();
      while (lastStep < targetStep) stepOnce(++lastStep);
      return Array.from({ length: count }, (_, i) => ({ x: x[i], y: y[i] }));
    },
    toSVGPath(pts) {
      return pts?.length ? pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(' ') : '';
    },
  };
}

/** Deterministic fixed-step (`dt = 1/60`) secondary spring-follow chain with seek-back auto-reset. */
export function followChain(options = {}) {
  const count = Math.max(1, Math.round(options.count ?? 5));
  const stiffness = options.stiffness ?? 140, damping = options.damping ?? 16, mass = options.mass > 0 ? options.mass : 1;
  const spacing = Math.max(0, options.spacing ?? 0), [gx, gy] = readVec2(options.gravity);
  const fps = defaultFps(options.fps), dt = options.dt > 0 ? options.dt : 1 / 60;
  const targetFn = typeof options.target === 'function' ? options.target : () => readVec2(options.target);
  const x = new Float64Array(count), y = new Float64Array(count), vx = new Float64Array(count), vy = new Float64Array(count);
  let lastStep = 0;

  function reset() {
    const [ix, iy] = options.initial ? readVec2(options.initial) : readVec2(targetFn(0, 0));
    for (let i = 0; i < count; i++) { x[i] = ix; y[i] = iy + i * spacing; vx[i] = vy[i] = 0; }
    lastStep = 0;
  }

  function stepOnce(stepIdx) {
    const [tx0, ty0] = readVec2(targetFn(stepIdx * dt, stepIdx));
    for (let i = 0; i < count; i++) {
      let tx = i === 0 ? tx0 : x[i - 1], ty = i === 0 ? ty0 : y[i - 1];
      if (spacing > 0 && i > 0) {
        const dx = x[i] - tx, dy = y[i] - ty, d = Math.hypot(dx, dy) || 1e-9;
        tx += (dx / d) * spacing; ty += (dy / d) * spacing;
      }
      vx[i] += ((stiffness * (tx - x[i]) - damping * vx[i]) / mass + gx) * dt;
      vy[i] += ((stiffness * (ty - y[i]) - damping * vy[i]) / mass + gy) * dt;
      x[i] += vx[i] * dt; y[i] += vy[i] * dt;
    }
  }

  reset();
  return {
    reset,
    atFrame(frame) {
      const targetStep = Math.max(0, Math.round(frame / fps / dt));
      if (targetStep < lastStep) reset();
      while (lastStep < targetStep) stepOnce(++lastStep);
      return Array.from({ length: count }, (_, i) => ({ x: x[i], y: y[i], vx: vx[i], vy: vy[i] }));
    },
  };
}

const g = typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : null;
if (g) {
  g.MotionKit = Object.assign(g.MotionKit || {}, {
    springWithVelocity, spring2D, squashStretch, hitstopTime, cameraShake, verletRope, followChain,
  });
}
