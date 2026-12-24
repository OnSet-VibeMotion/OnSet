/** Pixel Worlds 的确定性剖面浮岛几何；洞穴是真正的几何开口，不是贴面色块。 */
import * as THREE from 'three';

const TAU = Math.PI * 2;
const ROCK_TOP = -1.6;
const ROCK_BOTTOM = -3.4;

/** 整数哈希（mulberry32 风格的纯函数 seed → 0..1），无全局状态。 */
export function hash01(seed) {
  let a = seed >>> 0;
  a = (a + 0x6d2b79f5) >>> 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** 在二维整数格上取确定性 0..1，用来摆放植被/岩石/装饰。 */
export function hash2(ix, iz, seed) {
  return hash01((ix * 73856093) ^ (iz * 19349663) ^ (seed * 83492791));
}

/**
 * 构建 4 面独立剖面洞穴的悬浮立方体。尺寸约定：宽 2S，自顶向下分层：
 * y = 0：草皮顶层；y = -0.4：土壤层；y = -1.6：岩石层；y = -H：基岩层。
 * caves[f] 描述 +X / +Z / -X / -Z 面的洞口；岩石由核心、墙段和洞底组成。
 */
export function buildCutawayCube({ size = 6, depth = 4.25, seed = 1, palette = {}, caves = [] } = {}) {
  const S = size / 2;
  const group = new THREE.Group();
  group.name = 'pixel-worlds-cutaway-cube';
  group.userData.caveOpenings = [];
  const P = {
    grass: palette.grass || '#7cbc64',
    grassDark: palette.grassDark || '#5f9a4f',
    soil: palette.soil || '#9a6b47',
    soilDark: palette.soilDark || '#7a5338',
    rock: palette.rock || '#6c617a',
    rockDark: palette.rockDark || '#524a60',
    bedrock: palette.bedrock || '#3a3350',
    crystal: palette.crystal || '#ffe07d',
  };
  const materials = (top, side) => {
    const topMat = new THREE.MeshBasicMaterial({ color: top });
    const sideMat = new THREE.MeshBasicMaterial({ color: side });
    return [sideMat, sideMat, topMat, sideMat, sideMat, sideMat];
  };
  const addBox = (w, h, d, x, y, z, mat, name) => {
    if (w <= 0 || h <= 0 || d <= 0) return null;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    mesh.position.set(x, y, z);
    mesh.name = name;
    group.add(mesh);
    return mesh;
  };
  const addFaceBox = (face, u, radial, y, w, h, d, mat, name) => {
    const angle = (face * Math.PI) / 2;
    const mesh = addBox(
      w,
      h,
      d,
      Math.cos(angle) * radial - Math.sin(angle) * u,
      y,
      Math.sin(angle) * radial + Math.cos(angle) * u,
      mat,
      name,
    );
    if (mesh) mesh.rotation.y = Math.PI / 2 - angle;
    return mesh;
  };

  const layers = [
    { top: 0, bottom: -0.4, mat: materials(P.grass, P.grassDark), name: 'grass' },
    { top: -0.4, bottom: ROCK_TOP, mat: materials(P.soil, P.soilDark), name: 'soil' },
    { top: ROCK_TOP, bottom: ROCK_BOTTOM, mat: materials(P.rock, P.rockDark), name: 'rock' },
    { top: ROCK_BOTTOM, bottom: -depth, mat: materials(P.bedrock, P.bedrock), name: 'bedrock' },
  ];
  for (const layer of layers) {
    if (layer.name === 'rock' && caves.length > 0) continue;
    addBox(size, layer.top - layer.bottom, size, 0, (layer.top + layer.bottom) / 2, 0, layer.mat, `pixel-worlds-${layer.name}`);
  }

  if (caves.length > 0) {
    const rockMat = materials(P.rock, P.rockDark);
    const rockH = ROCK_TOP - ROCK_BOTTOM;
    const rockY = (ROCK_TOP + ROCK_BOTTOM) / 2;
    const maxDepth = Math.min(S * 0.8, Math.max(0.1, ...caves.map((cave) => cave.d ?? 1.4)));
    const coreSize = size - maxDepth * 2;
    addBox(coreSize, rockH, coreSize, 0, rockY, 0, rockMat, 'pixel-worlds-rock-core');

    for (let f = 0; f < 4; f++) {
      const cave = caves.find((item) => (item.f | 0) === f);
      if (!cave) {
        addFaceBox(f, 0, S - maxDepth / 2, rockY, size, rockH, maxDepth, rockMat, 'pixel-worlds-rock-wall');
        continue;
      }
      const w = Math.min(size, cave.w ?? 1.6);
      const d = Math.min(maxDepth, cave.d ?? 1.4);
      const bottom = Math.max(ROCK_BOTTOM, cave.y ?? -3.3);
      const top = Math.min(ROCK_TOP, bottom + (cave.h ?? 1.4));
      const h = Math.max(0, top - bottom);
      const sideW = (size - w) / 2;
      for (const sign of [-1, 1]) {
        addFaceBox(f, sign * (w + sideW) / 2, S - maxDepth / 2, rockY, sideW, rockH, maxDepth, rockMat, 'pixel-worlds-rock-jamb');
      }
      addFaceBox(f, 0, S - maxDepth / 2, (ROCK_TOP + top) / 2, w, ROCK_TOP - top, maxDepth, rockMat, 'pixel-worlds-rock-lintel');
      addFaceBox(f, 0, S - maxDepth / 2, (ROCK_BOTTOM + bottom) / 2, w, bottom - ROCK_BOTTOM, maxDepth, rockMat, 'pixel-worlds-rock-sill');
      addFaceBox(f, 0, S - (maxDepth + d) / 2, bottom + h / 2, w, h, maxDepth - d, rockMat, 'pixel-worlds-rock-backing');

      // 暗色后墙位于凹腔底部；洞口到后墙之间没有任何实心岩石。
      const roomMat = new THREE.MeshBasicMaterial({ color: cave.c || '#2c2842' });
      const back = addFaceBox(f, 0, S - d + 0.025, bottom + h / 2, w, h, 0.05, roomMat, 'pixel-worlds-cave-back');
      if (back) back.userData.caveFace = f;
      group.userData.caveOpenings.push({ face: f, width: w, height: h, depth: d, bottom });

      const angle = (f * Math.PI) / 2;
      const nCrystals = cave.crystals ?? 3;
      for (let i = 0; i < nCrystals; i++) {
        const r = hash2(f * 17 + i, i * 31, seed);
        const r2 = hash2(f * 13 + i * 7, i * 19, seed + 1);
        const crystal = new THREE.Mesh(
          new THREE.OctahedronGeometry(0.12 + r * 0.06),
          new THREE.MeshBasicMaterial({ color: P.crystal }),
        );
        const u = (r - 0.5) * w * 0.6;
        const radial = S - d * 0.45 + (r2 - 0.5) * d * 0.2;
        crystal.position.set(
          Math.cos(angle) * radial - Math.sin(angle) * u,
          bottom + 0.3 + r2 * h * 0.4,
          Math.sin(angle) * radial + Math.cos(angle) * u,
        );
        crystal.name = 'pixel-worlds-cave-crystal';
        crystal.userData.caveFace = f;
        group.add(crystal);
      }
    }
  }

  // 底部碎片（浮岛下方漂着的岩石碎块），强化「悬浮」语义。
  for (let i = 0; i < 5; i++) {
    const r1 = hash2(i * 13, i * 7, seed + 11);
    const r2 = hash2(i * 7, i * 13, seed + 23);
    const r3 = hash2(i * 3, i * 5, seed + 37);
    const shard = new THREE.Mesh(
      new THREE.TetrahedronGeometry(0.18 + r1 * 0.18, 0),
      new THREE.MeshBasicMaterial({ color: r2 > 0.5 ? P.rockDark : P.rock }),
    );
    const a = (i / 5) * TAU + r1 * 0.6;
    const r = S * 0.55 + r2 * 0.4;
    shard.position.set(Math.cos(a) * r, -depth - 0.4 - r3 * 0.8, Math.sin(a) * r);
    shard.userData.driftSeed = i * 17 + seed;
    group.add(shard);
  }
  return group;
}
