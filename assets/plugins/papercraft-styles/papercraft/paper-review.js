// papercraft / paper-review.js
// Opt-in film review helpers. Three.js objects are handled structurally so the 2D runtime stays dependency-free.

const finite = (value) => Number.isFinite(value);

function rootOf(object) {
  let root = object;
  while (root?.parent) root = root.parent;
  return root;
}

function visibleMaterialGroups(mesh) {
  if (!Array.isArray(mesh.material)) {
    return mesh.material && mesh.material.visible !== false
      ? [{ start: 0, count: Infinity, material: mesh.material }]
      : [];
  }
  return (mesh.geometry?.groups || []).flatMap((group) => {
    const material = mesh.material[group.materialIndex];
    return material && material.visible !== false ? [{ ...group, material }] : [];
  });
}

function isVisible(object, camera) {
  for (let node = object; node; node = node.parent) if (node.visible === false) return false;
  if (object?.layers && camera.layers && !object.layers.test(camera.layers)) return false;
  return !object?.material || visibleMaterialGroups(object).length > 0;
}

function named(object) {
  for (let node = object; node; node = node.parent) if (node.name) return node.name;
  return 'unnamed';
}

function segmentHitsBox(start, end, box) {
  let lo = 0;
  let hi = 1;
  for (const axis of ['x', 'y', 'z']) {
    const delta = end[axis] - start[axis];
    if (Math.abs(delta) < 1e-10) {
      if (start[axis] < box.min[axis] || start[axis] > box.max[axis]) return false;
      continue;
    }
    let a = (box.min[axis] - start[axis]) / delta;
    let b = (box.max[axis] - start[axis]) / delta;
    if (a > b) [a, b] = [b, a];
    lo = Math.max(lo, a);
    hi = Math.min(hi, b);
    if (lo > hi) return false;
  }
  return hi >= 0 && lo <= 1;
}

function segmentHitsTriangle(start, end, a, b, c, material) {
  const dx = end.x - start.x, dy = end.y - start.y, dz = end.z - start.z;
  const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
  const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
  const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  const side = material.side ?? 0;
  if (Math.abs(det) < 1e-10 || (side === 0 && det < 0) || (side === 1 && det > 0)) return false;
  const tx = start.x - a[0], ty = start.y - a[1], tz = start.z - a[2];
  const u = (tx * px + ty * py + tz * pz) / det;
  if (u < 0 || u > 1) return false;
  const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) / det;
  if (v < 0 || u + v > 1) return false;
  const distance = (e2x * qx + e2y * qy + e2z * qz) / det;
  return distance >= 0 && distance <= 1;
}

function segmentHitsGeometry(mesh, start, end) {
  const geometry = mesh.geometry;
  const position = geometry.attributes?.position;
  if (!position) return false;
  const index = geometry.index;
  const draw = geometry.drawRange || { start: 0, count: Infinity };
  const vertex = (offset) => {
    const at = index ? index.getX(offset) : offset;
    return [position.getX(at), position.getY(at), position.getZ(at)];
  };
  for (const group of visibleMaterialGroups(mesh)) {
    const from = Math.max(0, group.start, draw.start);
    const to = Math.min(index ? index.count : position.count, group.start + group.count, draw.start + draw.count);
    for (let offset = from; offset + 2 < to; offset += 3) {
      if (segmentHitsTriangle(start, end, vertex(offset), vertex(offset + 1), vertex(offset + 2), group.material)) {
        return true;
      }
    }
  }
  return false;
}

function blockerBetween(mesh, start, end) {
  if (!mesh?.isMesh || !mesh.geometry) return false;
  const geometry = mesh.geometry;
  if (!geometry.boundingBox && geometry.computeBoundingBox) geometry.computeBoundingBox();
  if (!geometry.boundingBox) return false;
  const inverse = mesh.matrixWorld.clone().invert();
  const localStart = start.clone().applyMatrix4(inverse);
  const localEnd = end.clone().applyMatrix4(inverse);
  return segmentHitsBox(localStart, localEnd, geometry.boundingBox) && segmentHitsGeometry(mesh, localStart, localEnd);
}

/**
 * Check named world points / Object3D eyes against the actual camera and selected foreground meshes.
 * Returns top-left screen coordinates and issues: hidden, offscreen, or blocked (with the blocker's name).
 * Parent matrices, material visibility, camera layers, near/far planes and orthographic ray origins are honored.
 */
export function checkSightlines(camera, targets = {}, occluders = []) {
  const roots = new Set([rootOf(camera)]);
  for (const target of Object.values(targets)) if (target?.isObject3D) roots.add(rootOf(target));
  for (const object of occluders) roots.add(rootOf(object));
  for (const root of roots) root?.updateWorldMatrix?.(true, true);
  camera.updateMatrixWorld?.(true);
  camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
  const Vector = camera.position.constructor;
  const cameraPos = camera.getWorldPosition(new Vector());
  const forward = camera.getWorldDirection(new Vector());
  const issues = [];
  const screen = {};

  for (const [name, target] of Object.entries(targets)) {
    const object = target?.isObject3D ? target : null;
    const point = object ? object.getWorldPosition(new Vector()) : target.clone();
    const projected = point.clone().project(camera);
    const uv = [(projected.x + 1) / 2, (1 - projected.y) / 2];
    screen[name] = uv;
    if (object && !isVisible(object, camera)) {
      issues.push({ name, kind: 'hidden' });
      continue;
    }
    if (![projected.x, projected.y, projected.z].every(finite)
      || Math.abs(projected.x) > 1 || Math.abs(projected.y) > 1 || projected.z < -1 || projected.z > 1) {
      issues.push({ name, kind: 'offscreen', screen: uv });
      continue;
    }

    let start;
    if (camera.isOrthographicCamera) {
      const viewPoint = point.clone().applyMatrix4(camera.matrixWorldInverse);
      start = point.clone().addScaledVector(forward, viewPoint.z + camera.near);
    } else {
      const direction = point.clone().sub(cameraPos).normalize();
      const denominator = Math.max(1e-8, direction.dot(forward));
      start = cameraPos.clone().addScaledVector(direction, camera.near / denominator);
    }
    let blockedBy = null;
    for (const root of occluders) {
      root.traverse((mesh) => {
        if (!blockedBy && mesh.isMesh && isVisible(mesh, camera) && blockerBetween(mesh, start, point)) blockedBy = mesh;
      });
      if (blockedBy) break;
    }
    if (blockedBy) issues.push({ name, kind: 'blocked', by: named(blockedBy) });
  }
  return { ok: issues.length === 0, issues, screen };
}

/** Compare the loop boundary without confusing an intentional in-shot cut with a bad seam. */
export function checkLoopSeam(evalFn, { duration = 10, positionTolerance = 0.02, angleTolerance = 0.02 } = {}) {
  const initial = evalFn(0) || {};
  const first = {
    ...initial,
    pos: Array.isArray(initial.pos) ? [...initial.pos] : initial.pos ? { ...initial.pos } : initial.pos,
  };
  const last = evalFn(duration) || {};
  const issues = [];
  const position = (state) => state.pos || (state.x != null || state.y != null || state.z != null ? state : null);
  const components = (value) => Array.isArray(value)
    ? [value[0] ?? 0, value[1] ?? 0, value[2] ?? 0]
    : [value.x ?? 0, value.y ?? 0, value.z ?? 0];
  const a = position(first);
  const b = position(last);
  if (a && b) {
    const av = components(a);
    const bv = components(b);
    if (![...av, ...bv].every(finite)) {
      issues.push({ kind: 'pos', delta: Infinity, seam: true });
    } else {
      const delta = Math.hypot(...av.map((value, index) => bv[index] - value));
      if (delta > positionTolerance) issues.push({ kind: 'pos', delta, seam: true });
    }
  }
  for (const field of ['yaw', 'azim', 'pitchDeg', 'dist']) {
    if (first[field] == null || last[field] == null) continue;
    if (!finite(first[field]) || !finite(last[field])) {
      issues.push({ kind: field, delta: Infinity, seam: true });
      continue;
    }
    const raw = Math.abs(last[field] - first[field]);
    const delta = field === 'yaw' || field === 'azim' ? Math.abs(Math.atan2(Math.sin(raw), Math.cos(raw))) : raw;
    if (delta > angleTolerance) issues.push({ kind: field, delta, seam: true });
  }
  return { ok: issues.length === 0, issues, seam: true };
}
