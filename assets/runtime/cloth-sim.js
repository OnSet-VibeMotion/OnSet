/**
 * Clean-room deterministic skinned cloth physics inspired by ig-shadow-walker/openClothSim (Apache-2.0).
 * https://github.com/ig-shadow-walker/openClothSim — no upstream code or assets copied.
 * Pure math and typed arrays only; Three.js geometries are supported through their public attributes.
 */

const EPSILON = 1e-12;
const vector = (value, fallback = [0, 0, 0]) => {
  const v = value ?? fallback;
  const out = Array.isArray(v) || ArrayBuffer.isView(v) ? [v[0], v[1], v[2]] : [v.x, v.y, v.z];
  if (out.some((n) => typeof n !== 'number' || !Number.isFinite(n))) throw new Error('Cloth vectors must be finite');
  return out;
};
const positive = (value, label) => {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${label} must be finite and positive`);
  return value;
};

/** Infer sorted pin anchors from dense bone weights or per-vertex influence objects. */
export function inferPinnedVerticesFromWeights(skinWeights, options = {}) {
  const config = Array.isArray(options) ? { anchorBones: options } : typeof options === 'number' ? { anchorBones: [options] } : options;
  const anchors = new Set(config.anchorBones ?? config.boneIndices ?? config.pinnedBones ?? [0]);
  const threshold = config.threshold ?? 0.75;
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) throw new Error('Pin threshold must be in [0, 1]');
  const source = skinWeights?.array ?? skinWeights;
  if (!source || typeof source.length !== 'number') throw new Error('skinWeights must be an array or BufferAttribute');
  const stride = config.stride ?? skinWeights?.itemSize ?? 4;
  if (!Number.isSafeInteger(stride) || stride < 1) throw new Error('Skin-weight stride must be a positive integer');
  const pinned = [];
  const dense = Array.isArray(source[0]) || ArrayBuffer.isView(source[0]);
  const count = dense ? source.length : Math.floor(source.length / stride);
  for (let vertex = 0; vertex < count; vertex++) {
    const influences = dense ? source[vertex] : null;
    let weight = 0;
    for (const bone of anchors) {
      if (dense && typeof influences[0] === 'object') {
        for (const influence of influences) {
          const index = influence.bone ?? influence.boneIndex ?? influence.index;
          if (index === bone) weight = Math.max(weight, influence.weight ?? 0);
        }
      } else {
        const raw = dense ? influences[bone] : source[vertex * stride + bone];
        if (Number.isFinite(raw)) weight = Math.max(weight, raw);
      }
    }
    if (weight >= threshold) pinned.push(vertex);
  }
  return pinned;
}

function gridData(options) {
  const columns = options.columns ?? options.cols ?? 12;
  const rows = options.rows ?? 12;
  if (!Number.isSafeInteger(columns) || columns < 1 || !Number.isSafeInteger(rows) || rows < 1) {
    throw new Error('Cloth columns and rows must be positive integers');
  }
  const width = positive(options.width ?? 1, 'Cloth width');
  const height = positive(options.height ?? 1, 'Cloth height');
  const origin = vector(options.origin);
  const shape = options.shape ?? 'rectangular';
  if (!['rectangular', 'cape', 'robe'].includes(shape)) throw new Error(`Unknown cloth shape ${shape}`);
  const positions = [];
  const indices = [];
  for (let row = 0; row <= rows; row++) {
    const v = row / rows;
    const taper = shape === 'robe' ? 0.7 + v * 0.55 : shape === 'cape' ? 0.8 + v * 0.2 : 1;
    for (let column = 0; column <= columns; column++) {
      const u = column / columns;
      positions.push(origin[0] + (u - 0.5) * width * taper, origin[1] - v * height, origin[2]);
    }
  }
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    const a = row * (columns + 1) + column; const b = a + 1; const c = a + columns + 1; const d = c + 1;
    indices.push(a, c, b, b, c, d);
  }
  return { positions, indices, columns, rows, generated: true };
}

function meshEdges(indices, vertexCount) {
  const edges = new Map();
  const add = (a, b) => {
    if (a === b || a < 0 || b < 0 || a >= vertexCount || b >= vertexCount) return;
    const low = Math.min(a, b); const high = Math.max(a, b); edges.set(`${low}:${high}`, [low, high]);
  };
  for (let i = 0; i + 2 < indices.length; i += 3) {
    add(indices[i], indices[i + 1]); add(indices[i + 1], indices[i + 2]); add(indices[i + 2], indices[i]);
  }
  return [...edges.values()];
}

function distanceConstraints(positions, edges) {
  return edges.map(([a, b]) => {
    const ai = a * 3; const bi = b * 3;
    const rest = Math.hypot(positions[ai] - positions[bi], positions[ai + 1] - positions[bi + 1], positions[ai + 2] - positions[bi + 2]);
    return { a, b, rest };
  });
}

function normalizeCollider(collider) {
  const type = collider.type ?? (collider.a || collider.start ? 'capsule' : 'sphere');
  const radius = positive(collider.radius, 'Collider radius');
  if (type === 'sphere') return { type, center: vector(collider.center), radius };
  if (type === 'capsule') {
    return { type, a: vector(collider.a ?? collider.start), b: vector(collider.b ?? collider.end), radius };
  }
  throw new Error(`Unsupported collider type ${type}`);
}

function projectSphere(position, index, collider) {
  const i = index * 3;
  let dx = position[i] - collider.center[0]; let dy = position[i + 1] - collider.center[1]; let dz = position[i + 2] - collider.center[2];
  let distance = Math.hypot(dx, dy, dz);
  if (distance >= collider.radius) return false;
  if (distance < EPSILON) { dx = 0; dy = 1; dz = 0; distance = 1; }
  const scale = (collider.radius + 1e-7) / distance;
  position[i] = collider.center[0] + dx * scale;
  position[i + 1] = collider.center[1] + dy * scale;
  position[i + 2] = collider.center[2] + dz * scale;
  return true;
}

function projectCapsule(position, index, collider) {
  const i = index * 3;
  const abx = collider.b[0] - collider.a[0]; const aby = collider.b[1] - collider.a[1]; const abz = collider.b[2] - collider.a[2];
  const lengthSq = abx * abx + aby * aby + abz * abz;
  const apx = position[i] - collider.a[0]; const apy = position[i + 1] - collider.a[1]; const apz = position[i + 2] - collider.a[2];
  const t = lengthSq < EPSILON ? 0 : Math.max(0, Math.min(1, (apx * abx + apy * aby + apz * abz) / lengthSq));
  return projectSphere(position, index, { center: [collider.a[0] + abx * t, collider.a[1] + aby * t, collider.a[2] + abz * t], radius: collider.radius });
}

/** Create a rectangular/cape/robe grid or a custom skinned mesh cloth simulation. */
export function createCloth(options = {}) {
  const grid = options.positions ? null : gridData(options);
  const flat = grid ? grid.positions : Array.from(options.positions).flatMap((v) => typeof v === 'number' ? [v] : vector(v));
  if (flat.length < 6 || flat.length % 3 !== 0 || flat.some((n) => !Number.isFinite(n))) throw new Error('Cloth positions must be finite xyz triples');
  const vertexCount = flat.length / 3;
  const positions = new Float64Array(flat); const previous = new Float64Array(flat); const initial = new Float64Array(flat);
  const indices = grid ? grid.indices : Array.from(options.indices ?? []);
  const explicitEdges = (options.constraints ?? []).map((c) => [c.a ?? c[0], c.b ?? c[1]]);
  const edges = explicitEdges.length ? explicitEdges : grid ? gridEdges(grid.columns, grid.rows) : meshEdges(indices, vertexCount);
  const constraints = distanceConstraints(positions, edges);
  let pins = options.pins ?? options.pinVertices;
  if (!pins && options.skinWeights) pins = inferPinnedVerticesFromWeights(options.skinWeights, options.pinOptions ?? {});
  if (!pins && grid?.generated) pins = Array.from({ length: grid.columns + 1 }, (_, i) => i);
  const anchors = new Map();
  for (const pin of pins ?? []) {
    const index = typeof pin === 'number' ? pin : pin.index;
    if (!Number.isSafeInteger(index) || index < 0 || index >= vertexCount) throw new Error(`Invalid pin vertex ${index}`);
    anchors.set(index, typeof pin === 'object' && pin.position ? vector(pin.position) : [positions[index * 3], positions[index * 3 + 1], positions[index * 3 + 2]]);
  }
  const gravity = vector(options.gravity, [0, -9.81, 0]); const wind = vector(options.wind);
  const damping = options.damping ?? 0.02; const stiffness = options.stiffness ?? 0.82;
  if (!Number.isFinite(damping) || !Number.isFinite(stiffness) || damping < 0 || damping >= 1 || stiffness <= 0 || stiffness > 1) {
    throw new Error('Damping must be [0,1), stiffness (0,1]');
  }
  const fixedDt = positive(options.fixedDeltaSec ?? options.fixedTimeStep ?? options.fixedDt ?? 1 / 120, 'Fixed timestep');
  const iterations = options.iterations ?? 5; const maxSubSteps = options.maxSubSteps ?? 1024;
  if (!Number.isSafeInteger(iterations) || iterations < 1 || !Number.isSafeInteger(maxSubSteps) || maxSubSteps < 1) {
    throw new Error('Cloth iterations and maxSubSteps must be positive integers');
  }
  let colliders = [...(options.colliders ?? []), ...(options.bodyColliders ?? []), ...(options.handColliders ?? [])].map(normalizeCollider);
  let accumulator = 0;
  const api = { positions, previousPositions: previous, pinnedVertices: [...anchors.keys()].sort((a, b) => a - b),
    constraints, indices, timeSec: 0, fixedDeltaSec: fixedDt };

  function enforcePins() {
    for (const [index, anchor] of anchors) for (let axis = 0; axis < 3; axis++) {
      positions[index * 3 + axis] = anchor[axis]; previous[index * 3 + axis] = anchor[axis];
    }
  }
  function collide() {
    let hit = false;
    for (let index = 0; index < vertexCount; index++) {
      if (anchors.has(index)) continue;
      for (const collider of colliders) {
        const projected = collider.type === 'sphere' ? projectSphere(positions, index, collider) : projectCapsule(positions, index, collider);
        if (projected) { for (let axis = 0; axis < 3; axis++) previous[index * 3 + axis] = positions[index * 3 + axis]; hit = true; }
      }
    }
    return hit;
  }
  function solve() {
    for (const c of constraints) {
      const ai = c.a * 3; const bi = c.b * 3; const wa = anchors.has(c.a) ? 0 : 1; const wb = anchors.has(c.b) ? 0 : 1;
      if (wa + wb === 0) continue;
      const dx = positions[bi] - positions[ai]; const dy = positions[bi + 1] - positions[ai + 1]; const dz = positions[bi + 2] - positions[ai + 2];
      const length = Math.hypot(dx, dy, dz); if (length < EPSILON) continue;
      const scale = stiffness * (length - c.rest) / length / (wa + wb);
      for (let axis = 0; axis < 3; axis++) {
        const delta = [dx, dy, dz][axis] * scale;
        positions[ai + axis] += delta * wa; positions[bi + axis] -= delta * wb;
      }
    }
  }
  function substep() {
    for (let index = 0; index < vertexCount; index++) {
      if (anchors.has(index)) continue;
      for (let axis = 0; axis < 3; axis++) {
        const i = index * 3 + axis; const current = positions[i];
        const acceleration = gravity[axis] + wind[axis];
        positions[i] = current + (current - previous[i]) * (1 - damping) + acceleration * fixedDt * fixedDt;
        previous[i] = current;
      }
    }
    enforcePins();
    for (let i = 0; i < iterations; i++) { solve(); collide(); enforcePins(); }
    collide(); api.timeSec += fixedDt;
  }
  api.step = (deltaSec) => {
    if (!Number.isFinite(deltaSec) || deltaSec < 0) throw new Error('deltaSec must be finite and non-negative');
    accumulator += deltaSec; let steps = 0;
    while (accumulator + EPSILON >= fixedDt) {
      if (steps >= maxSubSteps) throw new Error(`Cloth step exceeds maxSubSteps (${maxSubSteps})`);
      substep(); accumulator -= fixedDt; if (accumulator < 0 && accumulator > -EPSILON) accumulator = 0; steps++;
    }
    return positions;
  };
  api.reset = () => {
    positions.set(initial); previous.set(initial); accumulator = 0; api.timeSec = 0;
    collide(); previous.set(positions); enforcePins();
    return positions;
  };
  api.setColliders = (next) => { colliders = next.map(normalizeCollider); };
  api.setPinPosition = (index, value) => {
    if (!anchors.has(index)) throw new Error(`Vertex ${index} is not pinned`);
    const anchor = vector(value); anchors.set(index, anchor); enforcePins();
  };
  api.applyToGeometry = (geometry) => {
    const attribute = geometry?.attributes?.position;
    if (!attribute || attribute.count < vertexCount || typeof attribute.setXYZ !== 'function') throw new Error('Geometry needs a compatible position attribute');
    for (let i = 0; i < vertexCount; i++) attribute.setXYZ(i, positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
    attribute.needsUpdate = true; geometry.computeVertexNormals?.(); geometry.computeBoundingSphere?.();
  };
  api.getPositions = () => positions;
  api.reset();
  return api;
}

function gridEdges(columns, rows) {
  const edges = new Map(); const stride = columns + 1;
  const add = (a, b) => { const key = a < b ? `${a}:${b}` : `${b}:${a}`; edges.set(key, a < b ? [a, b] : [b, a]); };
  for (let row = 0; row <= rows; row++) for (let column = 0; column <= columns; column++) {
    const a = row * stride + column;
    if (column < columns) add(a, a + 1);
    if (row < rows) add(a, a + stride);
    if (column < columns && row < rows) { add(a, a + stride + 1); add(a + 1, a + stride); }
    if (column + 2 <= columns) add(a, a + 2);
    if (row + 2 <= rows) add(a, a + stride * 2);
  }
  return [...edges.values()];
}
