/**
 * voxel-world.js — 声明式体素场景拼装器、邻接面剔除（Face Culling）、角落顶点体素 AO 与 4 套剧场时段光影。
 *
 * 面剔除与角落顶点环境光遮蔽算法参考 MIT 开源项目 bridge-mind/voxelcraft（见 THIRD_PARTY_NOTICES.md）；
 * 全部几何构筑、天空、云朵、星光、火把闪烁与雨丝粒子均按确定性时间参数 t 闭式求值，支持任意帧乱序 seek。
 */
import { BLOCK_DEFS, createSeededRng, hash2d } from './voxel-textures.js';

export const THEATER_ATMOSPHERES = Object.freeze(['day', 'sunset', 'night', 'rain']);
export const STAGE_PRESETS = Object.freeze([
  'village_cottage',
  'forest_clearing',
  'cozy_study',
  'stone_tavern',
  'torch_cave',
  'rainy_street',
  'snow_camp',
]);

const AO_CURVE = [0.42, 0.65, 0.84, 1.0];

const FACES = [
  {
    face: 'top',
    normal: [0, 1, 0],
    shade: 1.0,
    uAxis: [1, 0, 0],
    vAxis: [0, 0, 1],
    corners: [
      [0, 1, 1, 0, 0],
      [1, 1, 1, 1, 0],
      [1, 1, 0, 1, 1],
      [0, 1, 0, 0, 1],
    ],
  },
  {
    face: 'bottom',
    normal: [0, -1, 0],
    shade: 0.6,
    uAxis: [1, 0, 0],
    vAxis: [0, 0, 1],
    corners: [
      [0, 0, 0, 0, 0],
      [1, 0, 0, 1, 0],
      [1, 0, 1, 1, 1],
      [0, 0, 1, 0, 1],
    ],
  },
  {
    face: 'side',
    normal: [0, 0, 1],
    shade: 0.9,
    uAxis: [1, 0, 0],
    vAxis: [0, 1, 0],
    corners: [
      [0, 0, 1, 0, 0],
      [1, 0, 1, 1, 0],
      [1, 1, 1, 1, 1],
      [0, 1, 1, 0, 1],
    ],
  },
  {
    face: 'side',
    normal: [0, 0, -1],
    shade: 0.86,
    uAxis: [1, 0, 0],
    vAxis: [0, 1, 0],
    corners: [
      [1, 0, 0, 0, 0],
      [0, 0, 0, 1, 0],
      [0, 1, 0, 1, 1],
      [1, 1, 0, 0, 1],
    ],
  },
  {
    face: 'side',
    normal: [1, 0, 0],
    shade: 0.82,
    uAxis: [0, 0, 1],
    vAxis: [0, 1, 0],
    corners: [
      [1, 0, 1, 0, 0],
      [1, 0, 0, 1, 0],
      [1, 1, 0, 1, 1],
      [1, 1, 1, 0, 1],
    ],
  },
  {
    face: 'side',
    normal: [-1, 0, 0],
    shade: 0.78,
    uAxis: [0, 0, 1],
    vAxis: [0, 1, 0],
    corners: [
      [0, 0, 0, 0, 0],
      [0, 0, 1, 1, 0],
      [0, 1, 1, 1, 1],
      [0, 1, 0, 0, 1],
    ],
  },
];

function coordKey(x, y, z) {
  return `${Math.round(x)},${Math.round(y)},${Math.round(z)}`;
}

/** 创建声明式体素世界构建器。 */
export function createVoxelWorld({ seed = 42 } = {}) {
  const blocks = new Map();

  const set = (x, y, z, blockId) => {
    const ix = Math.round(x);
    const iy = Math.round(y);
    const iz = Math.round(z);
    if (!blockId || !BLOCK_DEFS[blockId]) {
      blocks.delete(coordKey(ix, iy, iz));
      return world;
    }
    blocks.set(coordKey(ix, iy, iz), blockId);
    return world;
  };

  /** 从当前最终方块表确定性导出全部发光点位（自动排除已被覆盖或删除的旧方块）。 */
  const getLightPoints = () => {
    const pts = [];
    const entries = [...blocks.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    for (const [key, blockId] of entries) {
      const def = BLOCK_DEFS[blockId];
      if (!def || !def.emissive || blockId === 'star_sky') continue;
      const [ix, iy, iz] = key.split(',').map(Number);
      pts.push({ x: ix + 0.5, y: iy + 0.7, z: iz + 0.5, kind: blockId });
    }
    return pts;
  };

  const get = (x, y, z) => blocks.get(coordKey(x, y, z)) || null;
  const remove = (x, y, z) => {
    blocks.delete(coordKey(x, y, z));
    return world;
  };
  const hasOpaque = (x, y, z) => {
    const id = get(x, y, z);
    return Boolean(id && BLOCK_DEFS[id] && BLOCK_DEFS[id].opaque);
  };

  const fillBox = (x0, y0, z0, x1, y1, z1, blockId) => {
    const minX = Math.min(Math.round(x0), Math.round(x1));
    const maxX = Math.max(Math.round(x0), Math.round(x1));
    const minY = Math.min(Math.round(y0), Math.round(y1));
    const maxY = Math.max(Math.round(y0), Math.round(y1));
    const minZ = Math.min(Math.round(z0), Math.round(z1));
    const maxZ = Math.max(Math.round(z0), Math.round(z1));
    for (let y = minY; y <= maxY; y++) {
      for (let z = minZ; z <= maxZ; z++) {
        for (let x = minX; x <= maxX; x++) set(x, y, z, blockId);
      }
    }
    return world;
  };

  const clearBox = (x0, y0, z0, x1, y1, z1) => {
    const minX = Math.min(Math.round(x0), Math.round(x1));
    const maxX = Math.max(Math.round(x0), Math.round(x1));
    const minY = Math.min(Math.round(y0), Math.round(y1));
    const maxY = Math.max(Math.round(y0), Math.round(y1));
    const minZ = Math.min(Math.round(z0), Math.round(z1));
    const maxZ = Math.max(Math.round(z0), Math.round(z1));
    for (let y = minY; y <= maxY; y++) {
      for (let z = minZ; z <= maxZ; z++) {
        for (let x = minX; x <= maxX; x++) remove(x, y, z);
      }
    }
    return world;
  };

  const addTree = (x, y, z, { height = 4, snowCap = false } = {}) => {
    for (let dy = 0; dy < height; dy++) set(x, y + dy, z, 'oak_log');
    const topY = y + height - 1;
    for (let dy = -1; dy <= 2; dy++) {
      const r = dy === 2 ? 1 : dy === -1 ? 2 : 2;
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) === r && Math.abs(dz) === r && (dy >= 1 || hash2d(x + dx, z + dz, seed + dy) > 0.45)) {
            continue;
          }
          if (dx === 0 && dz === 0 && dy < 1) continue;
          set(x + dx, topY + dy, z + dz, 'leaves');
          if (snowCap && dy === 2) set(x + dx, topY + dy + 1, z + dz, 'snow');
        }
      }
    }
    return world;
  };

  const addLanternPost = (x, y, z, { height = 3 } = {}) => {
    set(x, y, z, 'cobblestone');
    for (let dy = 1; dy < height; dy++) set(x, y + dy, z, 'dark_plank');
    set(x, y + height, z, 'torch_glow');
    return world;
  };

  const addCampfire = (x, y, z) => {
    set(x, y, z, 'campfire');
    set(x - 1, y, z, 'cobblestone');
    set(x + 1, y, z, 'cobblestone');
    set(x, y, z - 1, 'cobblestone');
    set(x, y, z + 1, 'cobblestone');
    return world;
  };

  const addCottage = (x, y, z, { width = 7, depth = 6, height = 4, wall = 'oak_plank', roof = 'roof_slate' } = {}) => {
    const x1 = x + width - 1;
    const z1 = z + depth - 1;
    // 石质地基与木地板
    fillBox(x, y, z, x1, y, z1, 'cobblestone');
    fillBox(x + 1, y, z + 1, x1 - 1, y, z1 - 1, 'dark_plank');
    // 四壁与原木角柱
    for (let dy = 1; dy <= height; dy++) {
      fillBox(x, y + dy, z, x1, y + dy, z, wall);
      fillBox(x, y + dy, z1, x1, y + dy, z1, wall);
      fillBox(x, y + dy, z, x, y + dy, z1, wall);
      fillBox(x1, y + dy, z, x1, y + dy, z1, wall);
      set(x, y + dy, z, 'oak_log');
      set(x1, y + dy, z, 'oak_log');
      set(x, y + dy, z1, 'oak_log');
      set(x1, y + dy, z1, 'oak_log');
    }
    // 门洞与窗户（朝 +Z 面向镜头）
    const midX = x + Math.floor(width / 2);
    clearBox(midX, y + 1, z1, midX, y + 2, z1);
    set(midX - 2, y + 2, z1, 'glass');
    set(midX + 2, y + 2, z1, 'glass');
    set(x, y + 2, z + Math.floor(depth / 2), 'glass');
    set(x1, y + 2, z + Math.floor(depth / 2), 'glass');
    // 室内暖灯与书架
    set(midX, y + height - 1, z + Math.floor(depth / 2), 'torch_glow');
    fillBox(x + 1, y + 1, z + 1, x + 2, y + 2, z + 1, 'bookshelf');
    // 人字坡屋顶 + 红砖烟囱
    const layers = Math.ceil(depth / 2) + 1;
    for (let step = 0; step < layers; step++) {
      const rz0 = z - 1 + step;
      const rz1 = z1 + 1 - step;
      if (rz0 > rz1) break;
      fillBox(x - 1, y + height + 1 + step, rz0, x1 + 1, y + height + 1 + step, rz0, roof);
      fillBox(x - 1, y + height + 1 + step, rz1, x1 + 1, y + height + 1 + step, rz1, roof);
      if (step > 0 && rz0 + 1 <= rz1 - 1) {
        fillBox(x, y + height + step, rz0 + 1, x, y + height + step, rz1 - 1, wall);
        fillBox(x1, y + height + step, rz0 + 1, x1, y + height + step, rz1 - 1, wall);
      }
    }
    fillBox(x1 - 1, y + height + 1, z + 1, x1 - 1, y + height + layers + 1, z + 1, 'brick');
    return world;
  };

  const world = {
    seed,
    blocks,
    get lightPoints() {
      return getLightPoints();
    },
    getLightPoints,
    set,
    get,
    remove,
    hasOpaque,
    fillBox,
    clearBox,
    addTree,
    addLanternPost,
    addCampfire,
    addCottage,
    size: () => blocks.size,
  };
  return world;
}

function emptyBucket() {
  return { positions: [], normals: [], uvs: [], colors: [], indices: [], faceCount: 0 };
}

/**
 * 纯函数构建体素网格缓冲数据（含邻接面剔除与 4 级角落顶点 AO + 对角翻转防插值伪影）。
 * 不依赖 WebGL 上下文，可在 Node 单元测试与浏览器中同时执行并逐位校验。
 */
export function buildVoxelGeometryData(world, atlas) {
  const opaque = emptyBucket();
  const emissive = emptyBucket();
  const water = emptyBucket();
  const glass = emptyBucket();
  let culledFaces = 0;
  let aoDarkenedVertices = 0;

  const entries = [...world.blocks.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  for (const [key, blockId] of entries) {
    const [x, y, z] = key.split(',').map(Number);
    const def = BLOCK_DEFS[blockId] || BLOCK_DEFS.stone;
    const isWater = blockId === 'water';
    const isGlass = blockId === 'glass';
    const isEmissive = Boolean(def.emissive);
    const bucket = isWater ? water : isGlass ? glass : isEmissive ? emissive : opaque;

    for (const faceDef of FACES) {
      const [nx, ny, nz] = faceDef.normal;
      const neighborId = world.get(x + nx, y + ny, z + nz);
      const neighborDef = neighborId ? BLOCK_DEFS[neighborId] : null;
      let waterStepStrip = false;

      // 邻接面剔除（Face Culling）
      if (def.opaque) {
        if (neighborDef && neighborDef.opaque) {
          culledFaces += 1;
          continue;
        }
      } else if (neighborDef && neighborDef.opaque) {
        culledFaces += 1;
        continue;
      } else if (neighborId === blockId) {
        // 高低水柱相邻时：若当前水格上方仍有水（满高 1.0）而相邻水格上方无水（水面下沉至 0.86），
        // 仅保留 0.86..1.0 露出的水平窄面，避免缺口同时继续剔除等高水格间的内部面。
        if (isWater && ny === 0) {
          const curHasWaterAbove = world.get(x, y + 1, z) === 'water';
          const nbrHasWaterAbove = world.get(x + nx, y + 1, z + nz) === 'water';
          if (curHasWaterAbove && !nbrHasWaterAbove) {
            waterStepStrip = true;
          } else {
            culledFaces += 1;
            continue;
          }
        } else {
          culledFaces += 1;
          continue;
        }
      }

      const uvRect = isWater
        ? { u0: 0, v0: 0, u1: 1, v1: 1 }
        : atlas.getBlockFaceUV(blockId, faceDef.face);

      const baseVert = bucket.positions.length / 3;
      const aoVals = [];
      const [ux, uy, uz] = faceDef.uAxis;
      const [vx, vy, vz] = faceDef.vAxis;

      for (const [cx, cy, cz, lu, lv] of faceDef.corners) {
        // 水面顶面微微下沉 0.14 格；高低水柱露出的侧面仅绘制 y=0.86..1.0 区间避免内部重绘
        const yOff = waterStepStrip
          ? cy === 0
            ? 0.86
            : 1.0
          : isWater && cy === 1 && world.get(x, y + 1, z) !== 'water'
            ? 0.86
            : cy;
        const vCoord = waterStepStrip && lv === 0 ? uvRect.v0 + (uvRect.v1 - uvRect.v0) * 0.86 : lv === 0 ? uvRect.v0 : uvRect.v1;
        bucket.positions.push(x + cx, y + yOff, z + cz);
        bucket.normals.push(nx, ny, nz);
        bucket.uvs.push(lu === 0 ? uvRect.u0 : uvRect.u1, vCoord);

        let ao = 1.0;
        if (def.opaque && !isEmissive) {
          const su = (cx * ux + cy * uy + cz * uz) > 0 ? 1 : -1;
          const sv = (cx * vx + cy * vy + cz * vz) > 0 ? 1 : -1;
          const s1 = world.hasOpaque(x + nx + su * ux, y + ny + su * uy, z + nz + su * uz) ? 1 : 0;
          const s2 = world.hasOpaque(x + nx + sv * vx, y + ny + sv * vy, z + nz + sv * vz) ? 1 : 0;
          const cr = world.hasOpaque(
            x + nx + su * ux + sv * vx,
            y + ny + su * uy + sv * vy,
            z + nz + su * uz + sv * vz,
          )
            ? 1
            : 0;
          const aoLevel = s1 && s2 ? 0 : 3 - (s1 + s2 + cr);
          if (aoLevel < 3) aoDarkenedVertices += 1;
          ao = AO_CURVE[aoLevel];
        }
        aoVals.push(ao);
        const lum = isEmissive ? 1.0 : ao * faceDef.shade;
        bucket.colors.push(lum, isEmissive ? 0.96 : lum, isEmissive ? 0.88 : lum);
      }

      // 经典体素 AO 对角线翻转，消除暗角三角形插值斜纹
      if (aoVals[0] + aoVals[2] > aoVals[1] + aoVals[3]) {
        bucket.indices.push(baseVert, baseVert + 1, baseVert + 2, baseVert, baseVert + 2, baseVert + 3);
      } else {
        bucket.indices.push(baseVert + 1, baseVert + 2, baseVert + 3, baseVert + 1, baseVert + 3, baseVert);
      }
      bucket.faceCount += 1;
    }
  }

  return {
    opaque,
    emissive,
    water,
    glass,
    stats: {
      totalBlocks: world.blocks.size,
      opaqueFaces: opaque.faceCount + emissive.faceCount,
      translucentFaces: water.faceCount + glass.faceCount,
      culledFaces,
      aoDarkenedVertices,
    },
  };
}

function toBufferGeometry(THREE, bucket) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(bucket.positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(bucket.normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(bucket.uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(bucket.colors, 3));
  geo.setIndex(bucket.indices);
  geo.computeBoundingSphere();
  return geo;
}

/** 将体素世界编译为 Three.js 场景组（合并后的实心、自发光、水面与玻璃网格）。 */
export function buildVoxelMesh(THREE, world, atlas) {
  const data = buildVoxelGeometryData(world, atlas);
  const group = new THREE.Group();
  group.name = 'voxel-world';

  let opaqueMesh = null;
  if (data.opaque.faceCount > 0) {
    opaqueMesh = new THREE.Mesh(
      toBufferGeometry(THREE, data.opaque),
      new THREE.MeshLambertMaterial({ map: atlas.texture, vertexColors: true }),
    );
    opaqueMesh.castShadow = true;
    opaqueMesh.receiveShadow = true;
    opaqueMesh.name = 'voxel-opaque';
    group.add(opaqueMesh);
  }

  let emissiveMesh = null;
  if (data.emissive.faceCount > 0) {
    emissiveMesh = new THREE.Mesh(
      toBufferGeometry(THREE, data.emissive),
      new THREE.MeshBasicMaterial({ map: atlas.texture, vertexColors: true }),
    );
    emissiveMesh.name = 'voxel-emissive';
    group.add(emissiveMesh);
  }

  let waterMesh = null;
  if (data.water.faceCount > 0) {
    waterMesh = new THREE.Mesh(
      toBufferGeometry(THREE, data.water),
      new THREE.MeshLambertMaterial({
        map: atlas.waterTexture,
        vertexColors: true,
        transparent: true,
        opacity: 0.82,
      }),
    );
    waterMesh.receiveShadow = true;
    waterMesh.name = 'voxel-water';
    group.add(waterMesh);
  }

  let glassMesh = null;
  if (data.glass.faceCount > 0) {
    glassMesh = new THREE.Mesh(
      toBufferGeometry(THREE, data.glass),
      new THREE.MeshLambertMaterial({
        map: atlas.texture,
        vertexColors: true,
        transparent: true,
        opacity: 0.72,
      }),
    );
    glassMesh.name = 'voxel-glass';
    group.add(glassMesh);
  }

  return { group, opaqueMesh, emissiveMesh, waterMesh, glassMesh, stats: data.stats, lightPoints: world.lightPoints };
}

/** 快速生成 7 种故事高频体素舞台预设（村庄木屋、森林营地、室内书房、石砖酒馆、洞穴火把、雨夜街道、雪地营地）。 */
export function buildStagePreset(presetName = 'village_cottage', { seed = 42 } = {}) {
  const w = createVoxelWorld({ seed });

  if (presetName === 'forest_clearing') {
    w.fillBox(-8, -2, -8, 8, -1, 8, 'dirt');
    w.fillBox(-8, 0, -8, 8, 0, 8, 'grass');
    w.fillBox(-2, 0, 4, 8, 0, 6, 'water');
    w.addCampfire(0, 1, 0);
    w.set(-2, 1, 1, 'oak_log').set(-2, 1, 2, 'oak_log');
    w.set(2, 1, -1, 'crate');
    w.addTree(-6, 1, -5, { height: 4 }).addTree(5, 1, -6, { height: 5 }).addTree(-6, 1, 4, { height: 4 });
    w.addLanternPost(3, 1, 2, { height: 3 });
    return w;
  }

  if (presetName === 'cozy_study') {
    w.fillBox(-5, 0, -5, 5, 0, 5, 'dark_plank');
    w.fillBox(-2, 0, -1, 2, 0, 2, 'wool_red');
    w.fillBox(-5, 1, -5, 5, 5, -5, 'oak_plank');
    w.fillBox(-5, 1, -5, -5, 5, 5, 'oak_plank');
    w.fillBox(-4, 1, -4, 3, 4, -4, 'bookshelf');
    w.set(0, 3, -5, 'glass').set(1, 3, -5, 'glass');
    w.fillBox(-1, 1, -2, 1, 1, -2, 'dark_plank');
    w.set(2, 2, -2, 'torch_glow').set(-4, 1, 2, 'crate');
    return w;
  }

  if (presetName === 'stone_tavern') {
    w.fillBox(-6, 0, -5, 6, 0, 5, 'stone_brick');
    w.fillBox(-3, 0, 0, 3, 0, 3, 'wool_red');
    w.fillBox(-6, 1, -5, 6, 5, -5, 'stone_brick');
    w.fillBox(-6, 1, -5, -6, 5, 5, 'cobblestone');
    w.fillBox(-4, 1, -3, 2, 1, -3, 'dark_plank');
    w.set(4, 1, -4, 'crate').set(4, 2, -4, 'crate').set(5, 1, -4, 'crate');
    w.set(-3, 3, -4, 'torch_glow').set(3, 3, -4, 'torch_glow');
    return w;
  }

  if (presetName === 'torch_cave') {
    w.fillBox(-7, 0, -7, 7, 0, 7, 'stone');
    w.fillBox(-3, 0, 2, 4, 0, 5, 'water');
    w.fillBox(-7, 1, -7, 7, 6, -6, 'cobblestone');
    w.fillBox(-7, 1, -7, -6, 6, 6, 'stone');
    w.fillBox(6, 1, -7, 7, 5, 4, 'stone');
    w.fillBox(-6, 6, -6, 6, 6, -3, 'cobblestone');
    w.addLanternPost(-3, 1, -3, { height: 3 }).addLanternPost(3, 1, -2, { height: 3 });
    w.addCampfire(0, 1, -1);
    return w;
  }

  if (presetName === 'rainy_street') {
    w.fillBox(-8, 0, -6, 8, 0, 6, 'cobblestone');
    w.fillBox(-8, 0, -1, 8, 0, 1, 'path_gravel');
    w.fillBox(-7, 1, -6, -1, 5, -4, 'brick');
    w.fillBox(1, 1, -6, 7, 6, -4, 'stone_brick');
    w.set(-5, 3, -4, 'glass').set(-3, 3, -4, 'glass').set(3, 3, -4, 'glass').set(5, 3, -4, 'glass');
    w.set(-5, 3, -5, 'torch_glow').set(3, 3, -5, 'torch_glow');
    w.addLanternPost(-2, 1, 2, { height: 3 }).addLanternPost(4, 1, 2, { height: 3 });
    return w;
  }

  if (presetName === 'snow_camp') {
    w.fillBox(-8, -1, -8, 8, -1, 8, 'dirt');
    w.fillBox(-8, 0, -8, 8, 0, 8, 'snow_grass');
    w.fillBox(-2, 0, -2, 2, 0, 2, 'snow');
    w.addCampfire(0, 1, 0);
    w.set(-2, 1, -2, 'crate').set(2, 1, -2, 'oak_log').set(3, 1, -2, 'oak_log');
    w.addTree(-6, 1, -4, { height: 5, snowCap: true }).addTree(5, 1, -5, { height: 4, snowCap: true });
    w.addLanternPost(-3, 1, 2, { height: 3 });
    return w;
  }

  // 默认 village_cottage：村庄木屋 + 碎石小径 + 溪流 + 橡树 + 暖光灯柱
  w.fillBox(-9, -2, -9, 9, -1, 9, 'dirt');
  w.fillBox(-9, 0, -9, 9, 0, 9, 'grass');
  // 蜿蜒村路与小溪
  w.fillBox(-1, 0, 1, 1, 0, 8, 'path_gravel');
  w.fillBox(-8, 0, 2, 8, 0, 3, 'path_gravel');
  w.fillBox(-9, 0, 5, -4, 0, 8, 'water');
  w.fillBox(-4, 0, 6, -3, 0, 8, 'sand');
  // 主体村庄木屋
  w.addCottage(-4, 0, -7, { width: 7, depth: 6, height: 4, wall: 'oak_plank', roof: 'roof_slate' });
  // 庭院配景：橡树、篝火、灯柱与木箱
  w.addTree(6, 1, -5, { height: 4 });
  w.addTree(-7, 1, -3, { height: 4 });
  w.addLanternPost(3, 1, 1, { height: 3 });
  w.addLanternPost(-4, 1, 1, { height: 3 });
  w.addCampfire(5, 1, 5);
  w.set(4, 1, -1, 'crate').set(5, 1, -1, 'crate').set(4, 2, -1, 'crate');
  return w;
}

/** 4 套剧场时段光影参数（纯数据配置，便于测试与自定义微调）。 */
export const ATMOSPHERE_CONFIGS = Object.freeze({
  day: {
    skyTop: '#2f7be5',
    skyMid: '#7cbbf7',
    skyHorizon: '#e9f4ff',
    fogColor: '#cfe8ff',
    fogNear: 28,
    fogFar: 95,
    sunColor: '#fff7e0',
    sunIntensity: 1.65,
    sunPosition: [18, 28, 16],
    hemiSky: '#b7dcff',
    hemiGround: '#596b45',
    hemiIntensity: 0.9,
    torchIntensity: 1.1,
    clouds: true,
    stars: false,
    rain: false,
  },
  sunset: {
    skyTop: '#24224f',
    skyMid: '#b95164',
    skyHorizon: '#ffad5c',
    fogColor: '#e88b5a',
    fogNear: 24,
    fogFar: 82,
    sunColor: '#ff9d47',
    sunIntensity: 1.85,
    sunPosition: [-24, 11, 14],
    hemiSky: '#ffbe8a',
    hemiGround: '#3d3048',
    hemiIntensity: 0.72,
    torchIntensity: 2.35,
    clouds: true,
    stars: false,
    rain: false,
  },
  night: {
    skyTop: '#070b1e',
    skyMid: '#131d42',
    skyHorizon: '#23325e',
    fogColor: '#141d3b',
    fogNear: 20,
    fogFar: 74,
    sunColor: '#90b4ff',
    sunIntensity: 0.62,
    sunPosition: [-16, 24, -18],
    hemiSky: '#3b528c',
    hemiGround: '#1a1f30',
    hemiIntensity: 0.42,
    torchIntensity: 3.4,
    clouds: false,
    stars: true,
    rain: false,
  },
  rain: {
    skyTop: '#253142',
    skyMid: '#4b5b70',
    skyHorizon: '#7c8b9c',
    fogColor: '#5d6c7e',
    fogNear: 15,
    fogFar: 58,
    sunColor: '#b7c7db',
    sunIntensity: 0.88,
    sunPosition: [12, 24, 10],
    hemiSky: '#8ea1b5',
    hemiGround: '#35404a',
    hemiIntensity: 0.78,
    torchIntensity: 2.7,
    clouds: true,
    stars: false,
    rain: true,
  },
});

/**
 * 为体素舞台应用 4 套剧场时段光影之一（day / sunset / night / rain），
 * 返回确定性 update(t) 句柄驱动漂浮像素云、闪烁星点、火把点光微闪与雨丝下落。
 */
export function applyAtmosphere(THREE, scene, preset = 'sunset', { lightPoints = [], seed = 909 } = {}) {
  const key = ATMOSPHERE_CONFIGS[preset] ? preset : 'sunset';
  const cfg = ATMOSPHERE_CONFIGS[key];
  const group = new THREE.Group();
  group.name = `voxel-atmosphere-${key}`;

  scene.background = new THREE.Color(cfg.skyMid);
  scene.fog = new THREE.Fog(cfg.fogColor, cfg.fogNear, cfg.fogFar);

  // 渐变天空穹顶
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uTop: { value: new THREE.Color(cfg.skyTop) },
      uMid: { value: new THREE.Color(cfg.skyMid) },
      uHorizon: { value: new THREE.Color(cfg.skyHorizon) },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uTop;
      uniform vec3 uMid;
      uniform vec3 uHorizon;
      varying vec3 vDir;
      void main() {
        float h = clamp(vDir.y * 0.5 + 0.5, 0.0, 1.0);
        vec3 col = mix(uHorizon, uMid, smoothstep(0.42, 0.62, h));
        col = mix(col, uTop, smoothstep(0.62, 0.90, h));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  group.add(new THREE.Mesh(new THREE.SphereGeometry(85, 24, 16), skyMat));

  // 主方向光 + 半球补光
  const sun = new THREE.DirectionalLight(cfg.sunColor, cfg.sunIntensity);
  sun.position.set(cfg.sunPosition[0], cfg.sunPosition[1], cfg.sunPosition[2]);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 85;
  sun.shadow.camera.left = -22;
  sun.shadow.camera.right = 22;
  sun.shadow.camera.top = 22;
  sun.shadow.camera.bottom = -22;
  sun.shadow.bias = -0.0012;
  group.add(sun);

  const hemi = new THREE.HemisphereLight(cfg.hemiSky, cfg.hemiGround, cfg.hemiIntensity);
  group.add(hemi);

  // 像素漂浮云（day / sunset / rain）
  const rng = createSeededRng(seed);
  const clouds = [];
  if (cfg.clouds) {
    const cloudMat = new THREE.MeshLambertMaterial({
      color: key === 'sunset' ? '#ffd3ad' : key === 'rain' ? '#6a788a' : '#f7fbff',
      transparent: true,
      opacity: key === 'rain' ? 0.88 : 0.92,
    });
    for (let i = 0; i < 8; i++) {
      const cw = 4 + Math.floor(rng() * 5);
      const cd = 2 + Math.floor(rng() * 3);
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(cw, 0.9, cd), cloudMat);
      const baseX = (rng() - 0.5) * 46;
      const baseY = 14 + rng() * 5;
      const baseZ = -26 + rng() * 36;
      mesh.position.set(baseX, baseY, baseZ);
      group.add(mesh);
      clouds.push({ mesh, baseX, baseY, baseZ, speed: 0.55 + rng() * 0.45 });
    }
  }

  // 像素星星与月亮（night）
  const stars = [];
  if (cfg.stars) {
    const moon = new THREE.Mesh(
      new THREE.BoxGeometry(4.2, 4.2, 0.6),
      new THREE.MeshBasicMaterial({ color: '#fff5cc' }),
    );
    moon.position.set(-22, 26, -38);
    moon.lookAt(0, 0, 0);
    group.add(moon);

    const starGeo = new THREE.BoxGeometry(0.32, 0.32, 0.32);
    for (let i = 0; i < 56; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: i % 3 === 0 ? '#dbeafe' : '#fef3c7' });
      const mesh = new THREE.Mesh(starGeo, mat);
      const theta = rng() * Math.PI * 2;
      const phi = 0.22 + rng() * 0.95;
      const r = 64;
      mesh.position.set(Math.cos(theta) * Math.cos(phi) * r, Math.sin(phi) * r, Math.sin(theta) * Math.cos(phi) * r);
      group.add(mesh);
      stars.push({ mesh, phase: rng() * Math.PI * 2, freq: 1.8 + rng() * 2.5 });
    }
  }

  // 确定性雨丝粒子（rain）
  let rainData = null;
  if (cfg.rain) {
    const dropCount = 180;
    const dropGeo = new THREE.BoxGeometry(0.035, 0.72, 0.035);
    const dropMat = new THREE.MeshBasicMaterial({ color: '#c4d9f2', transparent: true, opacity: 0.62 });
    const inst = new THREE.InstancedMesh(dropGeo, dropMat, dropCount);
    const drops = [];
    for (let i = 0; i < dropCount; i++) {
      drops.push({
        x: (rng() - 0.5) * 24,
        y0: rng() * 18,
        z: (rng() - 0.5) * 24,
        speed: 13 + rng() * 5,
      });
    }
    group.add(inst);
    rainData = { mesh: inst, drops, dummy: new THREE.Object3D() };
  }

  // 自动在火把/灯笼/篝火处挂暖橙点光源（最多 6 盏保性能）
  const torches = [];
  for (let i = 0; i < Math.min(6, lightPoints.length); i++) {
    const pt = lightPoints[i];
    const light = new THREE.PointLight('#ff9d3b', cfg.torchIntensity, 12, 1.45);
    light.position.set(pt.x, pt.y + 0.25, pt.z);
    group.add(light);
    torches.push({ light, baseIntensity: cfg.torchIntensity, phase: i * 1.7 + 0.4 });
  }

  scene.add(group);

  const update = (t = 0) => {
    for (const c of clouds) {
      const wrapped = ((((c.baseX + t * c.speed + 28) % 56) + 56) % 56) - 28;
      c.mesh.position.set(wrapped, c.baseY, c.baseZ);
    }
    for (const s of stars) {
      const pulse = 0.72 + 0.38 * Math.sin(t * s.freq + s.phase);
      s.mesh.scale.setScalar(pulse);
    }
    for (const tr of torches) {
      const flicker = 1 + Math.sin(t * 9.5 + tr.phase) * 0.08 + Math.sin(t * 17.3 + tr.phase * 2) * 0.05;
      tr.light.intensity = tr.baseIntensity * flicker;
    }
    if (rainData) {
      const { mesh, drops, dummy } = rainData;
      for (let i = 0; i < drops.length; i++) {
        const d = drops[i];
        const y = 18 - ((((d.y0 + t * d.speed) % 18) + 18) % 18);
        dummy.position.set(d.x + Math.sin(t * 0.5) * 0.15, y, d.z);
        dummy.rotation.set(0, 0, -0.09);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
    }
  };

  update(0);
  return { preset: key, config: cfg, group, sun, hemi, torches, clouds, stars, rain: rainData, update };
}
