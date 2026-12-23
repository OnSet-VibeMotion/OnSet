/**
 * diorama-kit.js — Pixel Worlds 离线确定性浮岛立方体辅助运行时。
 *
 * 基于 aimrdy/pixel-worlds（MIT）浮岛概念清洁室重写：
 *   - buildCutawayCube：四面独立剖面洞穴 + 顶部动画场景（grass/soil/rock/bedrock 分层）。
 *   - createPixelartPass：低分辨率 Bayer 4×4 有序抖动 + Oklab 色板量化。
 *   - createWaterPlane / createFoliage / createSparkEmitter：闭式 f(t) 确定性程序化模块。
 *
 * 严禁：Math.random()、Date.now()、performance.now()、requestAnimationFrame、CDN。
 */
import * as THREE from 'three';
import { createOutlineMesh } from 'onset-fx/materials.js';
import { hash01, hash2 } from './diorama-cave.js';

export { buildCutawayCube, hash2 } from './diorama-cave.js';
export { createPixelartPass } from './pixelart-pass.js';

const TAU = Math.PI * 2;

/** 顶部水面（闭式 f(t) 涟漪 + 颜色脉动）。所有时间源严格由外部传入 t。 */
export function createWaterPlane({ size = 4, color = '#4aa3df', ripple = 0.06, period = 2.4 } = {}) {
  const geo = new THREE.PlaneGeometry(size, size, 24, 24);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85 });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'pixel-worlds-water';
  const base = geo.attributes.position.array.slice();
  const baseColor = new THREE.Color(color);

  function update(t) {
    const phase = (((t % period) + period) % period) / period;
    const arr = geo.attributes.position.array;
    for (let i = 0; i < arr.length; i += 3) {
      const x = base[i];
      const z = base[i + 2];
      arr[i + 1] = Math.sin(x * 1.6 + phase * TAU) * Math.cos(z * 1.4 + phase * TAU) * ripple;
    }
    geo.attributes.position.needsUpdate = true;
    const k = 0.9 + 0.1 * Math.sin(phase * TAU);
    mat.color.setRGB(baseColor.r * k, baseColor.g * k, baseColor.b * k);
  }
  return { mesh, update };
}

/** 顶部植被：闭式摆动的小树苗 / 灌木。positionSeed 决定位置，sway(t) 驱动形变。 */
export function createFoliage({ ground = 0, size = 4, count = 18, seed = 1, palette = {} } = {}) {
  const group = new THREE.Group();
  group.name = 'pixel-worlds-foliage';
  const leaf = palette.leaf || '#5f9a4f';
  const leafDark = palette.leafDark || '#3f7032';
  const trunk = palette.trunk || '#6b4a2c';
  const items = [];
  const half = size / 2 - 0.4;

  for (let i = 0; i < count; i++) {
    const r1 = hash2(i, i * 3, seed);
    const r2 = hash2(i * 7, i * 11, seed + 1);
    const r3 = hash2(i * 13, i * 5, seed + 2);
    if (r3 < 0.18) continue;
    const scale = 0.32 + r3 * 0.26;
    const tree = new THREE.Group();
    const trunkMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.06 * scale, 0.07 * scale, 0.42 * scale, 5),
      new THREE.MeshBasicMaterial({ color: trunk }),
    );
    trunkMesh.position.y = 0.21 * scale;
    tree.add(trunkMesh);
    const canopyMesh = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.42 * scale, 0),
      new THREE.MeshBasicMaterial({ color: r1 > 0.55 ? leaf : leafDark }),
    );
    canopyMesh.position.y = 0.62 * scale;
    tree.add(canopyMesh);
    tree.position.set((r1 - 0.5) * 2 * half, ground, (r2 - 0.5) * 2 * half);
    group.add(tree);
    items.push({ tree, phase: r1 * TAU, amp: 0.08 + r2 * 0.08 });
  }

  function update(t) {
    for (const item of items) {
      item.tree.rotation.z = Math.sin(t * 1.6 + item.phase) * item.amp;
      item.tree.rotation.x = Math.cos(t * 1.2 + item.phase) * item.amp * 0.6;
    }
  }
  return { group, update };
}

/** 确定性火花/星尘粒子：InstancedMesh 在闭式 f(t) 上重放，不依赖 Math.random。 */
export function createSparkEmitter({ count = 32, bounds = 4, color = '#ffe07d', seed = 1, speed = 0.4, lift = 0.6 } = {}) {
  const mesh = new THREE.InstancedMesh(
    new THREE.TetrahedronGeometry(0.05),
    new THREE.MeshBasicMaterial({ color }),
    count,
  );
  mesh.name = 'pixel-worlds-sparks';
  const seeds = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    seeds[i * 3] = hash01(seed + i * 11);
    seeds[i * 3 + 1] = hash01(seed + i * 13 + 5);
    seeds[i * 3 + 2] = hash01(seed + i * 17 + 9);
  }
  const tmp = new THREE.Object3D();

  function update(t) {
    const half = bounds / 2;
    for (let i = 0; i < count; i++) {
      const r1 = seeds[i * 3];
      const r2 = seeds[i * 3 + 1];
      const r3 = seeds[i * 3 + 2];
      const phase = (t * speed + r1) % 1;
      tmp.position.set((r1 - 0.5) * 2 * half, -0.4 + phase * lift * bounds, (r3 - 0.5) * 2 * half);
      tmp.rotation.set(phase * TAU * 2, r2 * TAU, phase * TAU);
      tmp.scale.setScalar(0.6 + 0.4 * Math.sin((phase + r2) * TAU));
      tmp.updateMatrix();
      mesh.setMatrixAt(i, tmp.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }
  return { mesh, update };
}

/** 两阶段添加赛璐璐墨线：先收集原始 Mesh，再统一挂壳，避免遍历中递归。 */
export function addCelOutlines(target, { color = '#1b1730', thickness = 0.04 } = {}) {
  const meshes = [];
  target.traverse((obj) => {
    if (obj.isMesh) meshes.push(obj);
  });
  for (const mesh of meshes) {
    const shell = createOutlineMesh(mesh, { color, thickness });
    if (shell) mesh.add(shell);
  }
}

/** 悬浮呼吸：整组位置按正弦上下浮动 + 微自转。闭式 f(t)，乱序 seek 安全。 */
export function applyFloatingBreath(group, { amplitude = 0.32, period = 4, spin = 0.08 } = {}) {
  const baseY = group.position.y;
  const baseRot = group.rotation.y;
  return function update(t) {
    const phase = (t / period) % 1;
    group.position.y = baseY + Math.sin(phase * TAU) * amplitude;
    group.rotation.y = baseRot + Math.sin(phase * TAU * 0.5) * spin;
  };
}

/** 用包围球、实际 FOV 与宽高比求能容纳整个浮岛的透视相机距离。 */
export function fitPerspectiveDistance(bounds, target, { fov, aspect, padding = 1.1, margin = 0.5 } = {}) {
  const sphere = bounds.getBoundingSphere(new THREE.Sphere());
  const halfY = THREE.MathUtils.degToRad(fov * 0.5);
  const halfX = Math.atan(Math.tan(halfY) * Math.max(0.01, aspect));
  const limitingHalfFov = Math.max(0.01, Math.min(halfX, halfY));
  const offset = sphere.center.distanceTo(target);
  return offset + (sphere.radius * padding + margin) / Math.sin(limitingHalfFov);
}

/** 把网格统一改成自发光 BasicMaterial，保留透明度与轮廓壳。 */
export function flattenToPixelMaterials(root) {
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    const src = obj.material;
    if (Array.isArray(src)) {
      obj.material = src.map((mat) => {
        const color = mat.color ? mat.color.clone() : new THREE.Color('#ffffff');
        return new THREE.MeshBasicMaterial({ color, transparent: mat.transparent, opacity: mat.opacity });
      });
    } else if (src?.color) {
      obj.material = new THREE.MeshBasicMaterial({
        color: src.color.clone(),
        transparent: src.transparent,
        opacity: src.opacity,
      });
    }
  });
}
