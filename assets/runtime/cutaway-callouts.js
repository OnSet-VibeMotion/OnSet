/**
 * Dependency-free scientific cutaway builders and world-space projected callouts.
 * Clean-room mechanism study: cyfcyfff/3d-cutaway-explainer (MIT),
 * Sandflow-ai/sand3d (Apache-2.0), and viettranx/3dviz-pro-max (MIT).
 * The host passes its existing THREE namespace; no Three.js code is bundled or imported.
 */

function vector(THREE, value, fallback = [0, 0, 0]) {
  const result = value?.isVector3 ? value.clone() : new THREE.Vector3(...(value ?? fallback));
  if (![result.x, result.y, result.z].every(Number.isFinite)) throw new Error('Cutaway vectors must be finite');
  return result;
}
function applyVector(target, value) {
  if (value !== undefined) {
    if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite)) throw new Error('Transform requires three finite numbers');
    target.fromArray(value);
  }
}

/** Build a named Mesh from a small declarative primitive spec. Dimensions are world units. */
export function createPrimitive(THREE, spec = {}) {
  if (!THREE?.Mesh || !THREE?.MeshStandardMaterial) throw new Error('createPrimitive requires the host THREE namespace');
  const kind = String(spec.geometryType ?? spec.type ?? 'box').toLowerCase();
  const size = typeof spec.size === 'number' ? [spec.size, spec.size, spec.size] : (spec.size ?? [1, 1, 1]);
  if (!Array.isArray(size) || size.length !== 3 || size.some((value) => !Number.isFinite(value) || value <= 0))
    throw new Error('Primitive size must contain three positive numbers');
  let geometry;
  if (kind === 'box') geometry = new THREE.BoxGeometry(...size);
  else if (kind === 'sphere') geometry = new THREE.SphereGeometry(spec.radius ?? size[0] / 2, spec.widthSegments ?? 32, spec.heightSegments ?? 16);
  else if (kind === 'cylinder') geometry = new THREE.CylinderGeometry(spec.radiusTop ?? spec.radius ?? size[0] / 2,
    spec.radiusBottom ?? spec.radius ?? size[0] / 2, spec.height ?? size[1], spec.radialSegments ?? 32);
  else if (kind === 'cone') geometry = new THREE.ConeGeometry(spec.radius ?? size[0] / 2, spec.height ?? size[1], spec.radialSegments ?? 32);
  else if (kind === 'torus') geometry = new THREE.TorusGeometry(spec.radius ?? size[0] / 2, spec.tube ?? 0.12,
    spec.radialSegments ?? 12, spec.tubularSegments ?? 48);
  else if (kind === 'plane') geometry = new THREE.PlaneGeometry(size[0], size[1], spec.widthSegments ?? 1, spec.heightSegments ?? 1);
  else throw new Error(`Unsupported cutaway primitive: ${kind}`);
  const material = spec.material ?? new THREE.MeshStandardMaterial({
    color: spec.color ?? '#b8c4ce', roughness: spec.roughness ?? 0.42, metalness: spec.metalness ?? 0.08,
    transparent: spec.transparent ?? false, opacity: spec.opacity ?? 1,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = String(spec.id ?? spec.label ?? kind);
  applyVector(mesh.position, spec.position ?? spec.anchorWorld);
  applyVector(mesh.rotation, spec.rotation);
  applyVector(mesh.scale, spec.scale);
  if (spec.quaternion !== undefined) {
    if (!Array.isArray(spec.quaternion) || spec.quaternion.length !== 4 || !spec.quaternion.every(Number.isFinite))
      throw new Error('Quaternion requires four finite numbers');
    mesh.quaternion.fromArray(spec.quaternion).normalize();
  }
  mesh.castShadow = spec.castShadow ?? true;
  mesh.receiveShadow = spec.receiveShadow ?? true;
  mesh.userData = { ...spec.userData, mechanismId: spec.id, role: spec.role };
  return mesh;
}

/** Apply one analytic clipping plane to a mesh or hierarchy; enable renderer.localClippingEnabled in the host. */
export function createCutawaySection(THREE, target, spec = {}) {
  if (!THREE?.Plane || !THREE?.Vector3) throw new Error('createCutawaySection requires the host THREE namespace');
  const planeSpec = spec.cutawayPlane ?? spec;
  const axis = planeSpec.axis ?? 'z';
  const axisNormal = axis === 'x' ? [1, 0, 0] : axis === 'y' ? [0, 1, 0] : [0, 0, 1];
  const normal = vector(THREE, planeSpec.normal ?? axisNormal).normalize();
  if (normal.lengthSq() < 1e-12) throw new Error('Cutaway normal must be non-zero');
  let constant = planeSpec.constant ?? -(planeSpec.offset ?? 0);
  if ((planeSpec.keep ?? 'negative') === 'negative') { normal.negate(); constant = -constant; }
  const clippingPlane = new THREE.Plane(normal, constant);
  const roots = Array.isArray(target) ? target : [target];
  const touched = new Set();
  const apply = (object) => {
    if (!object?.isMesh) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!material || touched.has(material)) continue;
      touched.add(material);
      material.clippingPlanes = [...(material.clippingPlanes ?? []), clippingPlane];
      material.clipShadows = true;
      material.needsUpdate = true;
    }
  };
  for (const root of roots) {
    if (!root) continue;
    if (root.traverse) root.traverse(apply); else apply(root);
  }
  if (spec.renderer) spec.renderer.localClippingEnabled = true;
  return { objects: roots, clippingPlane, normal: normal.toArray(), constant: constant, keep: planeSpec.keep ?? 'negative' };
}

function inside(object, root) {
  for (let cursor = object; cursor; cursor = cursor.parent) if (cursor === root) return true;
  return false;
}
function clippedHit(hit) {
  const materials = Array.isArray(hit.object?.material) ? hit.object.material : [hit.object?.material];
  const material = materials[hit.face?.materialIndex ?? hit.materialIndex ?? 0];
  const planes = material?.clippingPlanes ?? [];
  if (planes.length === 0) return false;
  const outside = (plane) => plane.distanceToPoint(hit.point) < 0;
  return material.clipIntersection ? planes.every(outside) : planes.some(outside);
}
function occludedByGeometry(context, opts) {
  if (!opts.occluders) return false;
  const THREE = opts.THREE;
  const raycaster = opts.raycaster ?? (THREE ? new THREE.Raycaster() : null);
  if (!raycaster) throw new Error('Occlusion tests require opts.THREE or opts.raycaster');
  const origin = context.world.clone();
  context.camera.getWorldPosition(origin);
  const direction = context.world.clone();
  let distance;
  if (context.camera.isOrthographicCamera) {
    context.camera.getWorldDirection(direction);
    distance = context.world.clone().sub(origin).dot(direction);
    origin.copy(context.world).addScaledVector(direction, -distance);
  } else {
    direction.sub(origin);
    distance = direction.length();
    if (distance >= 1e-9) direction.multiplyScalar(1 / distance);
  }
  if (distance < 1e-9) return false;
  raycaster.set(origin, direction);
  raycaster.near = 0;
  raycaster.far = distance;
  return raycaster.intersectObjects(opts.occluders, true).some((hit) =>
    hit.distance < distance - (opts.occlusionEpsilon ?? 0.002) && !inside(hit.object, context.object) && !clippedHit(hit));
}
function layoutColumn(items, minimum, maximum, step) {
  if (items.length === 0) return false;
  items.sort((a, b) => a.anchor.y - b.anchor.y || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  let cursor = minimum;
  for (const item of items) { item.labelY = Math.max(item.anchor.y, cursor); cursor = item.labelY + step; }
  if (items[items.length - 1].labelY > maximum) {
    cursor = maximum;
    for (let index = items.length - 1; index >= 0; index--) {
      const item = items[index];
      item.labelY = Math.min(item.labelY, cursor);
      cursor = item.labelY - step;
    }
  }
  return items[0].labelY < minimum - 1e-6;
}

/**
 * Project Object3D world anchors every frame. Returns labels and leader polylines, never cached 2D anchors.
 * objectsById values may be Object3D or {object,label,anchorWorld,side,occluded}. viewport={width,height,left?,top?}.
 * opts: {THREE,labels,sides,occluders,raycaster,isOccluded,margin,labelWidth,labelHeight,labelGap}.
 */
export function projectCallouts(objectsById, camera, viewport, opts = {}) {
  if (!camera || !viewport || !(viewport.width > 0) || !(viewport.height > 0)) throw new Error('A camera and positive viewport are required');
  camera.updateWorldMatrix?.(true, false);
  const left = viewport.left ?? 0;
  const top = viewport.top ?? 0;
  const callouts = Object.keys(objectsById).sort().map((id) => {
    const descriptor = objectsById[id];
    const object = descriptor?.isObject3D ? descriptor : descriptor?.object;
    if (!object?.getWorldPosition) throw new Error(`Callout ${id} requires an Object3D`);
    const world = opts.THREE ? new opts.THREE.Vector3() : object.position.clone();
    object.getWorldPosition(world);
    if (descriptor.anchorWorld ?? opts.anchors?.[id]) world.copy(vector(opts.THREE ?? { Vector3: world.constructor },
      descriptor.anchorWorld ?? opts.anchors[id]));
    const cameraSpace = world.clone().applyMatrix4(camera.matrixWorldInverse);
    const projected = world.clone().project(camera);
    const anchor = { x: left + (projected.x + 1) * viewport.width / 2,
      y: top + (1 - projected.y) * viewport.height / 2 };
    const context = { id, object, camera, world };
    const behindCamera = cameraSpace.z >= 0;
    const offscreen = projected.z < -1 || projected.z > 1 || Math.abs(projected.x) > 1 || Math.abs(projected.y) > 1;
    const occluded = descriptor.occluded === true || (opts.isOccluded?.(context) ?? false) || occludedByGeometry(context, opts);
    const visible = !behindCamera && !offscreen && !occluded;
    return { id, label: descriptor.label ?? opts.labels?.[id] ?? id, object, anchorWorld: world.toArray(),
      ndc: projected.toArray(), screen: anchor, anchor, behindCamera, offscreen, occluded, visible,
      status: behindCamera ? 'behind-camera' : occluded ? 'occluded' : offscreen ? 'offscreen' : 'visible',
      side: descriptor.side ?? opts.sides?.[id] ?? (projected.x < 0 ? 'left' : 'right'), labelY: anchor.y };
  });
  const margin = opts.margin ?? 32;
  const labelWidth = opts.labelWidth ?? 144;
  const labelHeight = opts.labelHeight ?? 24;
  const step = labelHeight + (opts.labelGap ?? 8);
  const minimum = top + (opts.topPadding ?? 16) + labelHeight / 2;
  const maximum = top + viewport.height - (opts.bottomPadding ?? 16) - labelHeight / 2;
  let overflow = false;
  for (const side of ['left', 'right']) {
    const items = callouts.filter((item) => item.visible && item.side === side);
    overflow = layoutColumn(items, minimum, maximum, step) || overflow;
    for (const item of items) {
      item.labelX = side === 'left' ? left + margin : left + viewport.width - margin;
      item.textAnchor = side === 'left' ? 'start' : 'end';
      item.labelBox = { x: side === 'left' ? item.labelX : item.labelX - labelWidth,
        y: item.labelY - labelHeight / 2, width: labelWidth, height: labelHeight };
      const endX = side === 'left' ? item.labelX + labelWidth : item.labelX - labelWidth;
      const elbowX = endX + (side === 'left' ? 12 : -12);
      item.leader = { from: { ...item.anchor }, elbow: { x: elbowX, y: item.anchor.y }, to: { x: endX, y: item.labelY },
        points: [{ ...item.anchor }, { x: elbowX, y: item.anchor.y }, { x: endX, y: item.labelY }] };
    }
  }
  for (const item of callouts) {
    if (item.visible) continue;
    item.labelX = null;
    item.labelY = null;
    item.labelBox = null;
    item.leader = null;
  }
  Object.defineProperty(callouts, 'overflow', { value: overflow, enumerable: false });
  return callouts;
}
