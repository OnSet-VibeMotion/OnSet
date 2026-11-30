// motion-kit / camera-rig.js
// Deterministic 2D/3D virtual camera rig for HyperFrames scenes:
// VirtualCamera, arc-length catmullRomSpline, glideSchedule + checkContinuity + dollyTrack,
// shortest-path quaternion slerp blendCameras, safe-area composerFrame, and DOM/Canvas2D/Three adapters.
// Pure ESM, zero dependencies, bit-for-bit identical under arbitrary frame seeks.

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;
const v3Sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const v3Add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const v3Scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const v3Dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const v3Cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const v3Len = (a) => Math.hypot(a[0], a[1], a[2]);
const v3Norm = (a, fb = [0, 0, -1]) => { const l = v3Len(a); return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [...fb]; };

function readVec3(v, fb = [0, 0, 0]) {
  if (Array.isArray(v)) return [Number(v[0] ?? fb[0]), Number(v[1] ?? fb[1]), Number(v[2] ?? fb[2])];
  if (v && typeof v === 'object') return [Number(v.x ?? fb[0]), Number(v.y ?? fb[1]), Number(v.z ?? fb[2])];
  return [...fb];
}

/** Normalize quaternion `[x, y, z, w]` to unit length. */
export function quatNormalize(q) {
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return l > 1e-12 ? [q[0] / l, q[1] / l, q[2] / l, q[3] / l] : [0, 0, 0, 1];
}

function quatMultiply([ax, ay, az, aw], [bx, by, bz, bw]) {
  return [
    aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz,
  ];
}

function quatRotateVec3([qx, qy, qz, qw], [vx, vy, vz]) {
  const ix = qw * vx + qy * vz - qz * vy, iy = qw * vy + qz * vx - qx * vz;
  const iz = qw * vz + qx * vy - qy * vx, iw = -qx * vx - qy * vy - qz * vz;
  return [ix * qw - iw * qx - iy * qz + iz * qy, iy * qw - iw * qy - iz * qx + ix * qz, iz * qw - iw * qz - ix * qy + iy * qx];
}

/** Right-handed look-at unit quaternion `[x, y, z, w]` (local `-Z` forward, gimbal-lock free at zenith/nadir). */
export function quatFromLookAt(position, target, up = [0, 1, 0], roll = 0) {
  const zAxis = v3Norm(v3Sub(position, target), [0, 0, 1]);
  let upVec = v3Norm(up, [0, 1, 0]);
  if (Math.abs(v3Dot(zAxis, upVec)) > 0.9999) upVec = Math.abs(zAxis[1]) > 0.9 ? [0, 0, zAxis[1] > 0 ? 1 : -1] : [0, 1, 0];
  const xAxis = v3Norm(v3Cross(upVec, zAxis), [1, 0, 0]), yAxis = v3Cross(zAxis, xAxis);
  const [m00, m10, m20] = xAxis, [m01, m11, m21] = yAxis, [m02, m12, m22] = zAxis, tr = m00 + m11 + m22;
  let q;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s]; }
  else if (m00 > m11 && m00 > m22) { const s = Math.sqrt(1 + m00 - m11 - m22) * 2; q = [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]; }
  else if (m11 > m22) { const s = Math.sqrt(1 + m11 - m00 - m22) * 2; q = [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s]; }
  else { const s = Math.sqrt(1 + m22 - m00 - m11) * 2; q = [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s]; }
  q = quatNormalize(q);
  return roll ? quatNormalize(quatMultiply(q, [0, 0, Math.sin(roll * 0.5), Math.cos(roll * 0.5)])) : q;
}

/** Shortest-path spherical linear interpolation between two unit quaternions `[x, y, z, w]`. */
export function quatSlerp(q0, q1, t) {
  const a = quatNormalize(q0);
  let b = quatNormalize(q1), dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const u = clamp(t, 0, 1);
  if (dot < 0) { dot = -dot; b = [-b[0], -b[1], -b[2], -b[3]]; }
  if (dot > 0.9995) return quatNormalize([lerp(a[0], b[0], u), lerp(a[1], b[1], u), lerp(a[2], b[2], u), lerp(a[3], b[3], u)]);
  const th = Math.acos(clamp(dot, -1, 1)), s = Math.sin(th), s0 = Math.sin((1 - u) * th) / s, s1 = Math.sin(u * th) / s;
  return quatNormalize([a[0] * s0 + b[0] * s1, a[1] * s0 + b[1] * s1, a[2] * s0 + b[2] * s1, a[3] * s0 + b[3] * s1]);
}

/** Deterministic virtual camera state usable across DOM, Canvas2D, and Three.js. */
export class VirtualCamera {
  constructor(opts = {}) {
    this.position = readVec3(opts.position, [0, 0, 10]);
    this.target = readVec3(opts.target, [0, 0, 0]);
    this.up = readVec3(opts.up, [0, 1, 0]);
    this.fov = Number(opts.fov ?? 45);
    this.zoom = Number(opts.zoom ?? 1);
    this.roll = Number(opts.roll ?? 0);
    this.near = Number(opts.near ?? 0.1);
    this.far = Number(opts.far ?? 1000);
    this.quaternion = Array.isArray(opts.quaternion) ? quatNormalize(opts.quaternion) : null;
  }
  getQuaternion() { return this.quaternion ? [...this.quaternion] : quatFromLookAt(this.position, this.target, this.up, this.roll); }
  clone() { return new VirtualCamera(this.toState()); }
  toState() {
    return { position: [...this.position], target: [...this.target], up: [...this.up], quaternion: this.getQuaternion(), fov: this.fov, zoom: this.zoom, roll: this.roll, near: this.near, far: this.far };
  }
}

function catmullRomEval(p0, p1, p2, p3, u, alpha) {
  const dist = (a, b) => Math.max(1e-6, Math.pow(v3Len(v3Sub(b, a)), alpha));
  const t1 = dist(p0, p1), t2 = t1 + dist(p1, p2), t3 = t2 + dist(p2, p3), t = lerp(t1, t2, clamp(u, 0, 1));
  const mix = (a, b, ta, tb) => { const k = (t - ta) / (tb - ta); return [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)]; };
  const a1 = mix(p0, p1, 0, t1), a2 = mix(p1, p2, t1, t2), a3 = mix(p2, p3, t2, t3);
  return mix(mix(a1, a2, 0, t2), mix(a2, a3, t1, t3), t1, t2);
}

/** Arc-length reparameterized centripetal Catmull-Rom spline for constant-speed 2D/3D rails. */
export function catmullRomSpline(rawPoints, options = {}) {
  const pts = (rawPoints || []).map((p) => readVec3(p));
  if (pts.length < 2) throw new Error('MotionKit.catmullRomSpline: need at least 2 control points');
  const closed = Boolean(options.closed), alpha = clamp(options.alpha ?? 0.5, 0, 1);
  const samplesPerSeg = Math.max(8, Math.round(options.samplesPerSegment || 24));
  const n = pts.length, segCount = closed ? n : n - 1, totalSamples = segCount * samplesPerSeg;

  function sampleRaw(s) {
    const scaled = clamp(s, 0, 1) * segCount, seg = Math.min(segCount - 1, Math.floor(scaled));
    const atPt = (i) => (closed ? pts[((i % n) + n) % n] : i < 0 ? v3Sub(v3Scale(pts[0], 2), pts[1]) : i >= n ? v3Sub(v3Scale(pts[n - 1], 2), pts[n - 2]) : pts[i]);
    return catmullRomEval(atPt(seg - 1), atPt(seg), atPt(seg + 1), atPt(seg + 2), scaled - seg, alpha);
  }

  const lut = new Float64Array(totalSamples + 1);
  let prev = sampleRaw(0);
  for (let i = 1; i <= totalSamples; i++) { const cur = sampleRaw(i / totalSamples); lut[i] = lut[i - 1] + v3Len(v3Sub(cur, prev)); prev = cur; }
  const totalLength = lut[totalSamples];

  function at(u) {
    const cu = clamp(u, 0, 1);
    if (totalLength <= 1e-12) return sampleRaw(cu);
    const target = cu * totalLength;
    let lo = 0, hi = totalSamples;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (lut[mid] < target) lo = mid + 1; else hi = mid; }
    const i1 = Math.max(1, lo), i0 = i1 - 1, span = lut[i1] - lut[i0];
    return sampleRaw((i0 + (span > 1e-12 ? (target - lut[i0]) / span : 0)) / totalSamples);
  }
  const tangent = (u) => v3Norm(v3Sub(at(clamp(u + 1e-4, 0, 1)), at(clamp(u - 1e-4, 0, 1))), [1, 0, 0]);
  return { at, tangent, length: totalLength, points: pts.map((p) => [...p]), closed };
}

function smootherstep(e0, e1, x) {
  const span = e1 - e0;
  if (Math.abs(span) < 1e-9) return x >= e1 ? 1 : 0;
  const t = clamp((x - e0) / span, 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** C2 quintic velocity-integrated `[0..1]` glide schedule with holds and scenic dips. */
export function glideSchedule({ duration = 6, fps = 30, holdStart = 0.4, easeIn = 0.8, easeOut = 0.8, holdEnd = 0.4, dips = [] } = {}) {
  const nTotal = Math.max(2, Math.round(duration * fps));
  const nOpen = Math.min(nTotal, Math.max(0, Math.round(holdStart * fps)));
  const nEnd = Math.min(nTotal - nOpen, Math.max(0, Math.round(holdEnd * fps)));
  const nGlide = Math.max(0, nTotal - nOpen - nEnd), out = new Float64Array(nTotal);
  if (nGlide === 0) out.fill(1, nOpen);
  else {
    const glideDur = nGlide / fps, inU = Math.min(0.45, Math.max(0, easeIn) / Math.max(1e-6, glideDur)), outU = Math.min(0.45, Math.max(0, easeOut) / Math.max(1e-6, glideDur));
    const w = new Float64Array(nGlide);
    let sum = 0, acc = 0;
    for (let i = 0; i < nGlide; i++) {
      const u = (i + 0.5) / nGlide, sIn = inU > 0 ? smootherstep(0, inU, u) : 1;
      let dip = 1;
      for (const d of dips) {
        const amt = clamp(d.amount ?? (d.factor != null ? 1 - d.factor : 0.15), 0, 0.85);
        dip *= 1 - amt * Math.exp(-(((u - (d.at ?? d.u ?? 0.5)) / Math.max(1e-3, d.width ?? 0.05)) ** 2));
      }
      sum += w[i] = Math.max(1e-6, (u < inU ? sIn * sIn : 1) * (outU > 0 ? smootherstep(0, outU, 1 - u) : 1) * dip);
    }
    for (let i = 0; i < nGlide; i++) out[nOpen + i] = (acc += w[i]) / sum;
    out.fill(1, nOpen + nGlide);
  }
  const fn = (t) => {
    if (t <= 0) return out[0];
    if (t >= duration) return out[nTotal - 1];
    const f = clamp(t * fps, 0, nTotal - 1), i0 = Math.floor(f);
    return lerp(out[i0], out[Math.min(nTotal - 1, i0 + 1)], f - i0);
  };
  fn.samples = out; fn.duration = duration; fn.fps = fps;
  return fn;
}

/** Verify camera path continuity (position jumps, rotation snaps, FOV jumps, NaN) before render. */
export function checkContinuity(evalFn, { duration = 6, fps = 30, maxPosStep = 1.5, maxAngleStep = 0.45, maxFovStep = 8, cuts = [], loop = false } = {}) {
  const n = Math.max(2, Math.round(duration * fps)), cutList = Array.isArray(cuts) ? cuts : cuts == null ? [] : [cuts], issues = [];
  const toState = (v) => (v instanceof VirtualCamera ? v.toState() : v);
  const checkFinite = (st, t) => {
    const pos = st?.position || st?.pos;
    if (Array.isArray(pos) && pos.some((x) => !Number.isFinite(x))) issues.push({ t, kind: 'nan', field: 'position', delta: NaN });
    if (st?.fov != null && !Number.isFinite(st.fov)) issues.push({ t, kind: 'nan', field: 'fov', delta: NaN });
  };
  const compare = (a, b, t, extra) => {
    const pa = a?.position || a?.pos, pb = b?.position || b?.pos;
    if (Array.isArray(pa) && Array.isArray(pb)) {
      const dp = Math.hypot((pb[0] ?? 0) - (pa[0] ?? 0), (pb[1] ?? 0) - (pa[1] ?? 0), (pb[2] ?? 0) - (pa[2] ?? 0));
      if (dp > maxPosStep) issues.push({ t: +t.toFixed(3), kind: 'pos', field: 'position', delta: +dp.toFixed(3), ...extra });
    }
    if (Array.isArray(a?.quaternion) && Array.isArray(b?.quaternion)) {
      const dot = Math.abs(a.quaternion[0] * b.quaternion[0] + a.quaternion[1] * b.quaternion[1] + a.quaternion[2] * b.quaternion[2] + a.quaternion[3] * b.quaternion[3]);
      const ang = 2 * Math.acos(clamp(dot, 0, 1));
      if (ang > maxAngleStep) issues.push({ t: +t.toFixed(3), kind: 'angle', field: 'quaternion', delta: +ang.toFixed(3), ...extra });
    }
    if (a?.fov != null && b?.fov != null && Math.abs(b.fov - a.fov) > maxFovStep) {
      issues.push({ t: +t.toFixed(3), kind: 'fov', field: 'fov', delta: +Math.abs(b.fov - a.fov).toFixed(3), ...extra });
    }
  };
  const first = toState(evalFn(0));
  checkFinite(first, 0);
  let prev = first, prevT = 0;
  for (let i = 1; i <= n; i++) {
    const t = (i / n) * duration, cur = toState(evalFn(t));
    checkFinite(cur, +t.toFixed(3));
    if (!cutList.some((c) => c > prevT && c <= t)) compare(prev, cur, t);
    prev = cur; prevT = t;
  }
  if (loop) compare(prev, first, duration, { seam: true });
  return { ok: issues.length === 0, issues };
}

/** Combine arc-length spline rail, glide schedule, and continuity check into a virtual dolly track. */
export function dollyTrack(options = {}) {
  const spline = Array.isArray(options.points) ? catmullRomSpline(options.points, options) : options.spline;
  if (!spline) throw new Error('MotionKit.dollyTrack: requires points[] or spline');
  const fps = options.fps > 0 ? options.fps : 30, duration = options.duration > 0 ? options.duration : 6;
  const schedule = options.schedule || glideSchedule({ ...options, duration, fps });
  const lookSpline = Array.isArray(options.lookAt) && Array.isArray(options.lookAt[0]) ? catmullRomSpline(options.lookAt, options) : null;

  function atTime(t) {
    const u = schedule(t), pos = spline.at(u);
    const target = options.lookAt === 'tangent' ? v3Add(pos, spline.tangent(u)) : typeof options.lookAt === 'function' ? readVec3(options.lookAt(u, t)) : lookSpline ? lookSpline.at(u) : options.lookAt ? readVec3(options.lookAt) : [0, 0, 0];
    return new VirtualCamera({
      position: pos, target, up: options.up || [0, 1, 0],
      fov: typeof options.fov === 'function' ? options.fov(u, t) : (options.fov ?? 45),
      zoom: typeof options.zoom === 'function' ? options.zoom(u, t) : (options.zoom ?? 1),
      roll: typeof options.roll === 'function' ? options.roll(u, t) : (options.roll ?? 0),
      near: options.near ?? 0.1, far: options.far ?? 1000,
    });
  }
  return { atTime, atFrame: (f) => atTime(f / fps), schedule, spline, checkContinuity: (opts = {}) => checkContinuity(atTime, { duration, fps, ...opts }) };
}

/** Blend two VirtualCameras with shortest-path quaternion slerp, position, FOV, and zoom interpolation. */
export function blendCameras(camA, camB, t, options = {}) {
  const a = camA instanceof VirtualCamera ? camA : new VirtualCamera(camA);
  const b = camB instanceof VirtualCamera ? camB : new VirtualCamera(camB);
  const u = typeof options.ease === 'function' ? clamp(options.ease(clamp(t, 0, 1)), 0, 1) : clamp(t, 0, 1);
  const pos = [lerp(a.position[0], b.position[0], u), lerp(a.position[1], b.position[1], u), lerp(a.position[2], b.position[2], u)];
  const quat = quatSlerp(a.getQuaternion(), b.getQuaternion(), u);
  const dist = lerp(Math.max(1e-3, v3Len(v3Sub(a.target, a.position))), Math.max(1e-3, v3Len(v3Sub(b.target, b.position))), u);
  return new VirtualCamera({
    position: pos, target: v3Add(pos, v3Scale(quatRotateVec3(quat, [0, 0, -1]), dist)), up: quatRotateVec3(quat, [0, 1, 0]),
    quaternion: quat, fov: lerp(a.fov, b.fov, u), zoom: lerp(a.zoom, b.zoom, u), roll: lerp(a.roll, b.roll, u), near: lerp(a.near, b.near, u), far: lerp(a.far, b.far, u),
  });
}

function resolveCanvasAndSafeRect(opts = {}) {
  const g = typeof globalThis !== 'undefined' ? globalThis : null, sc = g?.ONSET_SCENE || null;
  const canvasW = opts.canvasWidth || sc?.width_px || sc?.canvas?.width_px || 1920;
  const canvasH = opts.canvasHeight || sc?.height_px || sc?.canvas?.height_px || 1080;
  if (opts.safeRect) return { canvasW, canvasH, rect: opts.safeRect };
  const area = opts.safeArea || 'main_content';
  if (g?.SceneKit?.safeRect && sc?.safe_area?.[area]) return { canvasW, canvasH, rect: g.SceneKit.safeRect(area) };
  const ins = sc?.safe_area?.[area];
  if (ins) {
    const left = ins.left_px ?? ins.left ?? 0, top = ins.top_px ?? ins.top ?? 0;
    const right = canvasW - (ins.right_px ?? ins.right ?? 0), bottom = canvasH - (ins.bottom_px ?? ins.bottom ?? 0);
    return { canvasW, canvasH, rect: { left, top, right, bottom, width: right - left, height: bottom - top } };
  }
  return { canvasW, canvasH, rect: { left: 0, top: 0, right: canvasW, bottom: canvasH, width: canvasW, height: canvasH } };
}

/** Cinemachine-style Framing Transposer aligned to `ONSET_SCENE.safe_area.main_content` (avoids subtitles). */
export function composerFrame(subjectBox, options = {}) {
  const { canvasW, canvasH, rect } = resolveCanvasAndSafeRect(options);
  const pad = options.padding ?? 24, availW = Math.max(1, rect.width - pad * 2), availH = Math.max(1, rect.height - pad * 2);
  const bw = Math.max(1, Number(subjectBox.width || 1)), bh = Math.max(1, Number(subjectBox.height || 1));
  const cx = subjectBox.cx ?? (subjectBox.x || 0) + bw * 0.5, cy = subjectBox.cy ?? (subjectBox.y || 0) + bh * 0.5;
  const bx = clamp(options.biasX ?? 0.5, 0, 1), by = clamp(options.biasY ?? 0.5, 0, 1);
  const spanX = bx > 0 && bx < 1 ? availW * 2 * Math.min(bx, 1 - bx) : availW;
  const spanY = by > 0 && by < 1 ? availH * 2 * Math.min(by, 1 - by) : availH;
  const zoom = clamp(Math.min(spanX / bw, spanY / bh), options.minZoom ?? 0.25, options.maxZoom ?? 4);
  const halfW = bw * zoom * 0.5, halfH = bh * zoom * 0.5;
  const minSX = rect.left + pad + halfW, maxSX = rect.right - pad - halfW;
  const minSY = rect.top + pad + halfH, maxSY = rect.bottom - pad - halfH;
  const screenX = minSX <= maxSX ? clamp(rect.left + pad + availW * bx, minSX, maxSX) : rect.left + rect.width * 0.5;
  const screenY = minSY <= maxSY ? clamp(rect.top + pad + availH * by, minSY, maxSY) : rect.top + rect.height * 0.5;
  const camX = cx - (screenX - canvasW * 0.5) / zoom, camY = cy - (screenY - canvasH * 0.5) / zoom;
  return { x: camX, y: camY, zoom, targetRect: rect, viewport: { width: canvasW, height: canvasH }, camera: new VirtualCamera({ position: [camX, camY, 1], target: [camX, camY, 0], zoom }) };
}

/** Deterministically apply a VirtualCamera (+ optional shake) to a 2D DOM stage container. */
export function applyToDOM(element, cam, options = {}) {
  if (!element?.style) return '';
  const { canvasW, canvasH } = resolveCanvasAndSafeRect(options);
  const c = cam instanceof VirtualCamera ? cam : new VirtualCamera(cam), sh = options.shake || { x: 0, y: 0, rotDeg: 0 };
  const cx = canvasW * 0.5 + (sh.x || 0), cy = canvasH * 0.5 + (sh.y || 0);
  const rotDeg = (c.roll * 180) / Math.PI + (sh.rotDeg || 0);
  const transform = `translate3d(${cx.toFixed(3)}px, ${cy.toFixed(3)}px, 0) rotate(${rotDeg.toFixed(4)}deg) scale(${c.zoom.toFixed(5)}) translate3d(${(-c.position[0]).toFixed(3)}px, ${(-c.position[1]).toFixed(3)}px, 0)`;
  element.style.transformOrigin = '0 0';
  element.style.transform = transform;
  return transform;
}

/** Deterministically reset and apply a VirtualCamera (+ optional shake) to a Canvas2D context. */
export function applyToCanvas2D(ctx, cam, options = {}) {
  if (!ctx) return;
  const { canvasW, canvasH } = resolveCanvasAndSafeRect(options), dpr = options.dpr > 0 ? options.dpr : 1;
  const c = cam instanceof VirtualCamera ? cam : new VirtualCamera(cam), sh = options.shake || { x: 0, y: 0, rotDeg: 0 };
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.translate(canvasW * 0.5 + (sh.x || 0), canvasH * 0.5 + (sh.y || 0));
  const rotRad = c.roll + ((sh.rotDeg || 0) * Math.PI) / 180;
  if (rotRad) ctx.rotate(rotRad);
  ctx.scale(c.zoom, c.zoom);
  ctx.translate(-c.position[0], -c.position[1]);
}

/** Apply a VirtualCamera to a Three.js camera directly via quaternion (zero gimbal lock). */
export function applyToThree(threeCamera, cam, options = {}) {
  if (!threeCamera) return;
  const c = cam instanceof VirtualCamera ? cam : new VirtualCamera(cam), sh = options.shake || null;
  let q = c.getQuaternion(), [px, py, pz] = c.position;
  if (sh) {
    const sc = options.shakeScale ?? 0.01;
    px += (sh.x || 0) * sc; py += (sh.y || 0) * sc;
    if (sh.rotDeg) { const hr = (sh.rotDeg * Math.PI) / 360; q = quatNormalize(quatMultiply(q, [0, 0, Math.sin(hr), Math.cos(hr)])); }
  }
  threeCamera.position.set(px, py, pz);
  threeCamera.quaternion.set(q[0], q[1], q[2], q[3]);
  if ('fov' in threeCamera && Number.isFinite(c.fov)) threeCamera.fov = c.fov;
  if ('zoom' in threeCamera && Number.isFinite(c.zoom)) threeCamera.zoom = c.zoom;
  if ('near' in threeCamera && Number.isFinite(c.near)) threeCamera.near = c.near;
  if ('far' in threeCamera && Number.isFinite(c.far)) threeCamera.far = c.far;
  if (typeof threeCamera.updateProjectionMatrix === 'function') threeCamera.updateProjectionMatrix();
  if (typeof threeCamera.updateMatrixWorld === 'function') threeCamera.updateMatrixWorld(true);
}

const g = typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : null;
if (g) {
  g.MotionKit = Object.assign(g.MotionKit || {}, {
    VirtualCamera, quatNormalize, quatFromLookAt, quatSlerp, catmullRomSpline,
    glideSchedule, checkContinuity, dollyTrack, blendCameras, composerFrame,
    applyToDOM, applyToCanvas2D, applyToThree,
  });
}
