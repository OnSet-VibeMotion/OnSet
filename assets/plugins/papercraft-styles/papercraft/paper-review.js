// papercraft / paper-review.js
// Opt-in film review helpers. Three.js objects are handled structurally so the 2D runtime stays dependency-free.

const finite = (value) => Number.isFinite(value);

function rootOf(object) {
  let root = object;
  while (root?.parent) root = root.parent;
  return root;
}

function isVisible(object, camera) {
  for (let node = object; node; node = node.parent) {
    if (node.visible === false) return false;
    if (node.layers && camera.layers && !node.layers.test(camera.layers)) return false;
  }
  const materials = Array.isArray(object?.material) ? object.material : [object?.material];
  return materials.every((material) => !material || material.visible !== false);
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

function blockerBetween(mesh, start, end) {
  if (!mesh?.isMesh || !mesh.geometry) return false;
  const geometry = mesh.geometry;
  if (!geometry.boundingBox && geometry.computeBoundingBox) geometry.computeBoundingBox();
  if (!geometry.boundingBox) return false;
  const inverse = mesh.matrixWorld.clone().invert();
  return segmentHitsBox(start.clone().applyMatrix4(inverse), end.clone().applyMatrix4(inverse), geometry.boundingBox);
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
      if (!isVisible(root, camera)) continue;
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
  const first = evalFn(0) || {};
  const last = evalFn(duration) || {};
  const issues = [];
  const position = (state) => state.pos || (state.x != null ? state : null);
  const a = position(first);
  const b = position(last);
  if (a && b) {
    const av = Array.isArray(a) ? a : [a.x || 0, a.y || 0, a.z || 0];
    const bv = Array.isArray(b) ? b : [b.x || 0, b.y || 0, b.z || 0];
    const delta = Math.hypot(...av.map((value, index) => bv[index] - value));
    if (delta > positionTolerance) issues.push({ kind: 'pos', delta, seam: true });
  }
  for (const field of ['yaw', 'azim', 'pitchDeg', 'dist']) {
    if (first[field] == null || last[field] == null) continue;
    const raw = Math.abs(last[field] - first[field]);
    const delta = field === 'yaw' || field === 'azim' ? Math.abs(Math.atan2(Math.sin(raw), Math.cos(raw))) : raw;
    if (delta > angleTolerance) issues.push({ kind: field, delta, seam: true });
  }
  return { ok: issues.length === 0, issues, seam: true };
}
