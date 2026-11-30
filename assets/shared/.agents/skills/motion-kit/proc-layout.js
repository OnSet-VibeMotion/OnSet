// motion-kit / proc-layout.js
// Deterministic procedural layout, flocking, L-system growth, and noise/curl fields for HyperFrames scenes:
// Bridson poissonDisc, fixed-iteration forceRelax, fixed-step createBoids/boidsAtFrame,
// growth-clipped lSystem, and noise2D / fbm2D / curlField.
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

/** Deterministic Mulberry32 PRNG returning `() => [0, 1)`. */
export function createRng(seed = 1) {
  let state = hashSeed(seed) || 0x6d2b79f5;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normalizeRect(r) {
  if (!r) return null;
  const left = r.left ?? r.x ?? 0, top = r.top ?? r.y ?? 0;
  const right = r.right ?? left + (r.width ?? 0), bottom = r.bottom ?? top + (r.height ?? 0);
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function resolveSafeArea(name = 'main_content') {
  const g = typeof globalThis !== 'undefined' ? globalThis : null, sc = g?.ONSET_SCENE;
  if (g?.SceneKit?.safeRect && sc?.safe_area?.[name]) return normalizeRect(g.SceneKit.safeRect(name));
  const w = sc?.width_px || sc?.canvas?.width_px || 1920, h = sc?.height_px || sc?.canvas?.height_px || 1080;
  if (sc?.safe_area?.[name]) {
    const ins = sc.safe_area[name];
    return normalizeRect({ left: ins.left_px ?? ins.left ?? 0, top: ins.top_px ?? ins.top ?? 0, right: w - (ins.right_px ?? ins.right ?? 0), bottom: h - (ins.bottom_px ?? ins.bottom ?? 0) });
  }
  return { left: 0, top: 0, right: w, bottom: h, width: w, height: h };
}

/** Deterministic Bridson Poisson-disc sampling inside a `safeRect` with optional exclusion boxes. */
export function poissonDisc(options = {}) {
  const base = normalizeRect(options.rect || options.safeRect) || resolveSafeArea(options.safeArea || 'main_content');
  const pad = Math.max(0, options.padding ?? 0), minDist = Math.max(1, options.minDist ?? 80);
  const maxPoints = Math.max(1, Math.round(options.maxPoints ?? 64)), k = Math.max(4, Math.round(options.k ?? 30));
  const rng = createRng(options.seed ?? 1);
  const left = base.left + pad, top = base.top + pad, right = base.right - pad, bottom = base.bottom - pad;
  const width = right - left, height = bottom - top;
  if (width <= 0 || height <= 0) return [];

  const excludes = (options.exclude || []).map(normalizeRect).filter(Boolean);
  if (options.avoidSubtitles && typeof globalThis !== 'undefined' && globalThis.ONSET_SCENE?.safe_area?.subtitles) {
    excludes.push(resolveSafeArea('subtitles'));
  }
  const exMargin = options.excludeMargin ?? minDist * 0.5, cellSize = minDist / Math.SQRT2;
  const cols = Math.max(1, Math.ceil(width / cellSize)), rows = Math.max(1, Math.ceil(height / cellSize));
  const grid = new Int32Array(cols * rows).fill(-1), samples = [], active = [], minDistSq = minDist * minDist;

  function fits(px, py) {
    if (px < left || px > right || py < top || py > bottom) return false;
    for (const b of excludes) {
      if (px >= b.left - exMargin && px <= b.right + exMargin && py >= b.top - exMargin && py <= b.bottom + exMargin) return false;
    }
    const gx = clamp(Math.floor((px - left) / cellSize), 0, cols - 1), gy = clamp(Math.floor((py - top) / cellSize), 0, rows - 1);
    for (let yy = Math.max(0, gy - 2); yy <= Math.min(rows - 1, gy + 2); yy++) {
      for (let xx = Math.max(0, gx - 2); xx <= Math.min(cols - 1, gx + 2); xx++) {
        const idx = grid[yy * cols + xx];
        if (idx === -1) continue;
        const dx = samples[idx].x - px, dy = samples[idx].y - py;
        if (dx * dx + dy * dy < minDistSq) return false;
      }
    }
    return true;
  }

  function addSample(px, py) {
    const idx = samples.length;
    samples.push({ x: px, y: py, r: minDist * 0.5 });
    active.push(idx);
    grid[clamp(Math.floor((py - top) / cellSize), 0, rows - 1) * cols + clamp(Math.floor((px - left) / cellSize), 0, cols - 1)] = idx;
  }

  for (let a = 0; a < 200 && samples.length === 0; a++) {
    const sx = left + rng() * width, sy = top + rng() * height;
    if (fits(sx, sy)) addSample(sx, sy);
  }
  while (active.length > 0 && samples.length < maxPoints) {
    const pick = Math.floor(rng() * active.length), origin = samples[active[pick]];
    let placed = false;
    for (let a = 0; a < k; a++) {
      const ang = rng() * TWO_PI, rad = minDist * (1 + rng());
      const cx = origin.x + Math.cos(ang) * rad, cy = origin.y + Math.sin(ang) * rad;
      if (fits(cx, cy)) { addSample(cx, cy); placed = true; break; }
    }
    if (!placed) active.splice(pick, 1);
  }
  return samples;
}

/** Fixed-iteration deterministic AABB / circle repulsion relaxation to prevent overlapping labels & cards. */
export function forceRelax(items = [], options = {}) {
  const gap = Math.max(0, options.gap ?? 8), iterations = Math.max(1, Math.round(options.iterations ?? 64));
  const stiffness = clamp(options.stiffness ?? 0.6, 0.05, 1), anchorPull = clamp(options.anchorPull ?? 0.02, 0, 0.5);
  const mode = options.mode || 'auto';
  const bounds = options.bounds ? normalizeRect(options.bounds) : options.safeArea ? resolveSafeArea(options.safeArea) : null;
  const excludes = (options.exclude || []).map(normalizeRect).filter(Boolean);

  const nodes = items.map((it, idx) => {
    const isCircle = mode === 'circle' || (mode === 'auto' && it.width === undefined && it.height === undefined);
    const r = isCircle ? Number(it.r ?? it.radius ?? 24) : 0, x = Number(it.x ?? 0), y = Number(it.y ?? 0);
    return { ...it, _idx: idx, _c: isCircle, _ax: x, _ay: y, x, y, width: isCircle ? r * 2 : Number(it.width ?? 100), height: isCircle ? r * 2 : Number(it.height ?? 40), r };
  });

  for (let iter = 0; iter < iterations; iter++) {
    const settlePhase = iter >= iterations * 0.8;
    const pull = settlePhase ? 0 : anchorPull * (1 - iter / (iterations * 0.8));
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      if (!a.pinned && pull > 0) { a.x += (a._ax - a.x) * pull; a.y += (a._ay - a.y) * pull; }
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j];
        if (a.pinned && b.pinned) continue;
        let dx = b.x - a.x, dy = b.y - a.y, pushX = 0, pushY = 0;
        if (a._c && b._c) {
          const minD = a.r + b.r + gap;
          let d = Math.hypot(dx, dy);
          if (d >= minD) continue;
          if (d < 1e-6) { const ang = ((i * 7 + j * 13) % 360) * (Math.PI / 180); dx = Math.cos(ang); dy = Math.sin(ang); d = 1; }
          const push = (minD - d) * stiffness;
          pushX = (dx / d) * push; pushY = (dy / d) * push;
        } else {
          const sumW = (a.width + b.width) * 0.5 + gap, sumH = (a.height + b.height) * 0.5 + gap;
          const ox = sumW - Math.abs(dx), oy = sumH - Math.abs(dy);
          if (ox <= 0 || oy <= 0) continue;
          const wallY = bounds && (a.y - a.height * 0.5 <= bounds.top + 1 || a.y + a.height * 0.5 >= bounds.bottom - 1 || b.y - b.height * 0.5 <= bounds.top + 1 || b.y + b.height * 0.5 >= bounds.bottom - 1);
          const wallX = bounds && (a.x - a.width * 0.5 <= bounds.left + 1 || a.x + a.width * 0.5 >= bounds.right - 1 || b.x - b.width * 0.5 <= bounds.left + 1 || b.x + b.width * 0.5 >= bounds.right - 1);
          const canSepX = !bounds || a.width + b.width + gap <= bounds.width + 1e-6;
          const canSepY = !bounds || a.height + b.height + gap <= bounds.height + 1e-6;
          let preferX = wallY && !wallX ? true : wallX && !wallY ? false : ox / sumW <= oy / sumH;
          if (preferX && !canSepX && canSepY) preferX = false;
          else if (!preferX && !canSepY && canSepX) preferX = true;
          if (preferX) pushX = (dx === 0 ? ((i + j) % 2 === 0 ? 1 : -1) : dx > 0 ? 1 : -1) * ox * stiffness;
          else pushY = (dy === 0 ? ((i + j) % 2 === 0 ? 1 : -1) : dy > 0 ? 1 : -1) * oy * stiffness;
        }
        if (a.pinned) { b.x += pushX; b.y += pushY; }
        else if (b.pinned) { a.x -= pushX; a.y -= pushY; }
        else { a.x -= pushX * 0.5; a.y -= pushY * 0.5; b.x += pushX * 0.5; b.y += pushY * 0.5; }
      }
      for (const box of excludes) {
        if (a.pinned) continue;
        const nHw = a._c ? a.r : a.width * 0.5, nHh = a._c ? a.r : a.height * 0.5;
        const hw = nHw + gap * 0.5, hh = nHh + gap * 0.5;
        const bcx = (box.left + box.right) * 0.5, bcy = (box.top + box.bottom) * 0.5;
        if (hw + box.width * 0.5 - Math.abs(a.x - bcx) <= 0 || hh + box.height * 0.5 - Math.abs(a.y - bcy) <= 0) continue;
        const cands = [
          [box.left - hw, a.y], [box.right + hw, a.y], [a.x, box.top - hh], [a.x, box.bottom + hh],
        ];
        const inBounds = (cx, cy) => !bounds || (cx >= bounds.left + nHw - 1e-6 && cx <= bounds.right - nHw + 1e-6 && cy >= bounds.top + nHh - 1e-6 && cy <= bounds.bottom - nHh + 1e-6);
        const valid = cands.filter(([cx, cy]) => inBounds(cx, cy));
        const pool = valid.length > 0 ? valid : cands;
        let best = pool[0], bestCost = Math.abs(best[0] - a.x) + Math.abs(best[1] - a.y);
        for (let ci = 1; ci < pool.length; ci++) {
          const cost = Math.abs(pool[ci][0] - a.x) + Math.abs(pool[ci][1] - a.y);
          if (cost < bestCost) { best = pool[ci]; bestCost = cost; }
        }
        a.x = best[0]; a.y = best[1];
      }
      if (bounds && !a.pinned) {
        const hw = a._c ? a.r : a.width * 0.5, hh = a._c ? a.r : a.height * 0.5;
        a.x = clamp(a.x, bounds.left + hw, Math.max(bounds.left + hw, bounds.right - hw));
        a.y = clamp(a.y, bounds.top + hh, Math.max(bounds.top + hh, bounds.bottom - hh));
      }
    }
  }
  return nodes.map(({ _idx, _c, _ax, _ay, ...rest }) => rest);
}

/** Deterministic fixed-step (`dt = 1/60`) 2D/3D Boids flocking simulation with seek-back auto-reset. */
export function createBoids(options = {}) {
  const count = Math.max(1, Math.round(options.count ?? 28));
  const is3D = Boolean(options.is3D || Array.isArray(options.bounds?.min));
  const minB = is3D ? options.bounds?.min || [-10, -6, -10] : [options.bounds?.left ?? 0, options.bounds?.top ?? 0, 0];
  const maxB = is3D
    ? options.bounds?.max || [10, 6, 10]
    : [options.bounds?.right ?? (options.bounds?.left ?? 0) + (options.bounds?.width ?? 1920), options.bounds?.bottom ?? (options.bounds?.top ?? 0) + (options.bounds?.height ?? 1080), 0];
  const fps = options.fps > 0 ? options.fps : 30, dt = options.dt > 0 ? options.dt : 1 / 60;
  const maxSpeed = options.maxSpeed ?? (is3D ? 4 : 220), maxForce = options.maxForce ?? maxSpeed * 1.4;
  const perception = options.perception ?? (is3D ? 3.5 : 120), sepDist = options.separationDist ?? perception * 0.42;
  const wSep = options.weights?.separation ?? 1.6, wAli = options.weights?.alignment ?? 1.0, wCoh = options.weights?.cohesion ?? 0.9, wBnd = options.weights?.bounds ?? 2.2;
  const margin = options.margin ?? (is3D ? 1.5 : 80), seed = options.seed ?? 1;
  const px = new Float64Array(count), py = new Float64Array(count), pz = new Float64Array(count);
  const vx = new Float64Array(count), vy = new Float64Array(count), vz = new Float64Array(count);
  const ax = new Float64Array(count), ay = new Float64Array(count), az = new Float64Array(count);
  let lastStep = 0;

  function reset() {
    const rng = createRng(seed);
    for (let i = 0; i < count; i++) {
      px[i] = minB[0] + (maxB[0] - minB[0]) * (0.15 + 0.7 * rng());
      py[i] = minB[1] + (maxB[1] - minB[1]) * (0.15 + 0.7 * rng());
      pz[i] = is3D ? minB[2] + (maxB[2] - minB[2]) * (0.15 + 0.7 * rng()) : 0;
      const a = rng() * TWO_PI, elev = is3D ? (rng() - 0.5) * 0.8 : 0, spd = maxSpeed * (0.5 + 0.4 * rng());
      vx[i] = Math.cos(a) * Math.cos(elev) * spd; vy[i] = Math.sin(a) * Math.cos(elev) * spd; vz[i] = is3D ? Math.sin(elev) * spd : 0;
    }
    lastStep = 0;
  }

  function stepOnce() {
    const pSq = perception * perception, sSq = sepDist * sepDist;
    for (let i = 0; i < count; i++) {
      let sx = 0, sy = 0, sz = 0, sc = 0, alx = 0, aly = 0, alz = 0, ac = 0, cx = 0, cy = 0, cz = 0;
      for (let j = 0; j < count; j++) {
        if (i === j) continue;
        const dx = px[j] - px[i], dy = py[j] - py[i], dz = pz[j] - pz[i], dSq = dx * dx + dy * dy + dz * dz;
        if (dSq > pSq || dSq < 1e-12) continue;
        alx += vx[j]; aly += vy[j]; alz += vz[j]; cx += px[j]; cy += py[j]; cz += pz[j]; ac++;
        if (dSq < sSq) { const inv = 1 / dSq; sx -= dx * inv; sy -= dy * inv; sz -= dz * inv; sc++; }
      }
      let fx = 0, fy = 0, fz = 0;
      if (sc > 0) { const l = Math.hypot(sx, sy, sz) || 1; fx += ((sx / l) * maxSpeed - vx[i]) * wSep; fy += ((sy / l) * maxSpeed - vy[i]) * wSep; fz += ((sz / l) * maxSpeed - vz[i]) * wSep; }
      if (ac > 0) {
        const al = Math.hypot(alx, aly, alz) || 1;
        fx += ((alx / al) * maxSpeed - vx[i]) * wAli; fy += ((aly / al) * maxSpeed - vy[i]) * wAli; fz += ((alz / al) * maxSpeed - vz[i]) * wAli;
        const tcx = cx / ac - px[i], tcy = cy / ac - py[i], tcz = cz / ac - pz[i], cl = Math.hypot(tcx, tcy, tcz) || 1;
        fx += ((tcx / cl) * maxSpeed - vx[i]) * wCoh; fy += ((tcy / cl) * maxSpeed - vy[i]) * wCoh; fz += ((tcz / cl) * maxSpeed - vz[i]) * wCoh;
      }
      if (px[i] < minB[0] + margin) fx += maxForce * wBnd; if (px[i] > maxB[0] - margin) fx -= maxForce * wBnd;
      if (py[i] < minB[1] + margin) fy += maxForce * wBnd; if (py[i] > maxB[1] - margin) fy -= maxForce * wBnd;
      if (is3D) { if (pz[i] < minB[2] + margin) fz += maxForce * wBnd; if (pz[i] > maxB[2] - margin) fz -= maxForce * wBnd; } else fz = 0;
      const fl = Math.hypot(fx, fy, fz);
      if (fl > maxForce) { const s = maxForce / fl; fx *= s; fy *= s; fz *= s; }
      ax[i] = fx; ay[i] = fy; az[i] = fz;
    }
    for (let i = 0; i < count; i++) {
      vx[i] += ax[i] * dt; vy[i] += ay[i] * dt; vz[i] = is3D ? vz[i] + az[i] * dt : 0;
      const sp = Math.hypot(vx[i], vy[i], vz[i]);
      if (sp > maxSpeed) { const s = maxSpeed / sp; vx[i] *= s; vy[i] *= s; vz[i] *= s; }
      px[i] = clamp(px[i] + vx[i] * dt, minB[0], maxB[0]);
      py[i] = clamp(py[i] + vy[i] * dt, minB[1], maxB[1]);
      pz[i] = is3D ? clamp(pz[i] + vz[i] * dt, minB[2], maxB[2]) : 0;
    }
  }

  reset();
  return {
    reset,
    atFrame(frame) {
      const targetStep = Math.max(0, Math.round(frame / fps / dt));
      if (targetStep < lastStep) reset();
      while (lastStep < targetStep) { lastStep++; stepOnce(); }
      return Array.from({ length: count }, (_, i) => ({
        x: px[i], y: py[i], z: pz[i], vx: vx[i], vy: vy[i], vz: vz[i],
        speed: Math.hypot(vx[i], vy[i], vz[i]), angle: Math.atan2(vy[i], vx[i]),
      }));
    },
  };
}

/** One-shot deterministic Boids evaluation at `frame`. */
export function boidsAtFrame(frame, options = {}) { return createBoids(options).atFrame(frame); }

/** Deterministic L-system generator with `0..1` progressive growth clipping. */
export function lSystem(options = {}) {
  const rules = options.rules || { F: 'F[+F]F[-F]F' }, iterations = clamp(Math.round(options.iterations ?? 3), 0, 8);
  const angleRad = ((options.angleDeg ?? 25) * Math.PI) / 180, lenDecay = options.lengthDecay ?? 0.72, wDecay = options.widthDecay ?? 0.72;
  const origin = Array.isArray(options.origin) ? options.origin : [0, 0], growth = clamp(options.growth ?? 1, 0, 1);
  const jitterRad = ((options.jitterDeg || 0) * Math.PI) / 180, maxSymbols = options.maxSymbols || 20000;
  const rng = createRng(options.seed ?? 1);

  let str = String(options.axiom || 'F').slice(0, maxSymbols);
  for (let i = 0; i < iterations; i++) {
    let next = '';
    for (let j = 0; j < str.length && next.length < maxSymbols; j++) {
      const rep = rules[str[j]] ?? str[j];
      const rem = maxSymbols - next.length;
      next += rep.length > rem ? rep.slice(0, rem) : rep;
    }
    str = next;
  }
  const full = [], stack = [];
  let x = origin[0], y = origin[1], ang = ((options.startAngleDeg ?? -90) * Math.PI) / 180, depth = 0, len = options.stepLength ?? 40, width = options.widthStart ?? 6;
  for (const ch of str) {
    if (ch === 'F' || ch === 'G') {
      const nx = x + Math.cos(ang) * len, ny = y + Math.sin(ang) * len;
      full.push({ x1: x, y1: y, x2: nx, y2: ny, depth, width, order: full.length });
      x = nx; y = ny;
    } else if (ch === '+') ang += angleRad + (jitterRad ? (rng() - 0.5) * 2 * jitterRad : 0);
    else if (ch === '-') ang -= angleRad + (jitterRad ? (rng() - 0.5) * 2 * jitterRad : 0);
    else if (ch === '[') { stack.push({ x, y, ang, depth, len, width }); depth++; len *= lenDecay; width *= wDecay; }
    else if (ch === ']' && stack.length > 0) ({ x, y, ang, depth, len, width } = stack.pop());
  }
  const exact = growth * full.length, segments = [];
  let minX = origin[0], maxX = origin[0], minY = origin[1], maxY = origin[1];
  for (let i = 0; i < full.length; i++) {
    const frac = clamp(exact - i, 0, 1);
    if (frac <= 0) break;
    const s = full[i], ex = s.x1 + (s.x2 - s.x1) * frac, ey = s.y1 + (s.y2 - s.y1) * frac;
    segments.push({ ...s, x2: ex, y2: ey, progress: frac });
    minX = Math.min(minX, s.x1, ex); maxX = Math.max(maxX, s.x1, ex); minY = Math.min(minY, s.y1, ey); maxY = Math.max(maxY, s.y1, ey);
  }
  const toSVGPath = () => segments.map((s) => `M ${s.x1.toFixed(2)} ${s.y1.toFixed(2)} L ${s.x2.toFixed(2)} ${s.y2.toFixed(2)}`).join(' ');
  return { segments, totalSegments: full.length, bounds: { left: minX, top: minY, right: maxX, bottom: maxY }, toSVGPath };
}

function grad2D(ix, iy, dx, dy, seed) {
  let h = (Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263) + Math.imul(seed >>> 0, 1442695041)) | 0;
  h = (Math.imul(h ^ (h >>> 13), 1274126177) ^ (h >>> 16)) & 7;
  const u = h < 4 ? dx : dy, v = h < 4 ? dy : dx;
  return ((h & 1) === 0 ? u : -u) + ((h & 2) === 0 ? v : -v);
}

/** Deterministic stateless 2D gradient noise in `[-1, 1]`. */
export function noise2D(x, y, seed = 0) {
  const s = hashSeed(seed), ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const nx0 = grad2D(ix, iy, fx, fy, s) + (grad2D(ix + 1, iy, fx - 1, fy, s) - grad2D(ix, iy, fx, fy, s)) * u;
  const nx1 = grad2D(ix, iy + 1, fx, fy - 1, s) + (grad2D(ix + 1, iy + 1, fx - 1, fy - 1, s) - grad2D(ix, iy + 1, fx, fy - 1, s)) * u;
  return clamp((nx0 + (nx1 - nx0) * v) * 0.7071067811865476, -1, 1);
}

/** Deterministic multi-octave fractional Brownian motion in `[-1, 1]`. */
export function fbm2D(x, y, options = {}) {
  const octaves = clamp(Math.round(options.octaves ?? 4), 1, 8);
  const lacunarity = options.lacunarity ?? 2, gain = options.gain ?? 0.5, seed = hashSeed(options.seed ?? 0);
  let amp = 1, freq = 1, sum = 0, norm = 0;
  for (let i = 0; i < octaves; i++) { sum += amp * noise2D(x * freq, y * freq, seed + i * 97); norm += amp; amp *= gain; freq *= lacunarity; }
  return norm > 0 ? sum / norm : 0;
}

/** Divergence-free 2D curl vector field `{ vx, vy }` derived from `fbm2D`. */
export function curlField(x, y, options = {}) {
  const eps = options.eps > 0 ? options.eps : 1e-3, scale = options.scale ?? 1, sx = x * scale, sy = y * scale;
  return {
    vx: (fbm2D(sx, sy + eps, options) - fbm2D(sx, sy - eps, options)) / (2 * eps),
    vy: -(fbm2D(sx + eps, sy, options) - fbm2D(sx - eps, sy, options)) / (2 * eps),
  };
}

const g = typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : null;
if (g) {
  g.MotionKit = Object.assign(g.MotionKit || {}, {
    createRng, poissonDisc, forceRelax, createBoids, boidsAtFrame, lSystem, noise2D, fbm2D, curlField,
  });
}
