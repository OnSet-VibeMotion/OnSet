/**
 * diorama-kit.js — Pixel Worlds 离线确定性浮岛立方体辅助运行时。
 *
 * 基于 aimrdy/pixel-worlds（MIT）浮岛概念清洁室重写：
 *   - buildCutawayCube：四面独立剖面洞穴 + 顶部动画场景（grass/soil/rock/bedrock 分层）。
 *   - createDioramaStage：复用公共 onset-fx 的 createStageHost，自动接 hf-seek。
 *   - createPixelartPass：Bayer 4×4 有序抖动 + 色板量化的离线 3D 像素后处理。
 *   - createWaterPlane / createFoliage / createSparkEmitter：闭式 f(t) 确定性程序化模块。
 *
 * 严禁：Math.random()、Date.now()、performance.now()、requestAnimationFrame、CDN。
 */
import * as THREE from 'three';
import { createOutlineMesh } from 'onset-fx/materials.js';

const TAU = Math.PI * 2;

/** 整数哈希（mulberry32 风格的纯函数 seed → 0..1），无全局状态。 */
function hash01(seed) {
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

function smoothstep(edge0, edge1, x) {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * 构建 4 面独立剖面洞穴的悬浮立方体。尺寸约定：宽 2S，自顶向下分层：
 *   y = 0：草皮顶层；y = -0.4：土壤层；y = -1.6：岩石层；y = -H：基岩层。
 * 每面 caves[f] 描述该面（f=0/1/2/3 → +X / +Z / -X / -Z）的剖面空洞。
 */
export function buildCutawayCube({
  size = 6.0,
  depth = 4.25,
  seed = 1,
  palette = {},
  caves = [],
} = {}) {
  const S = size / 2;
  const group = new THREE.Group();
  group.name = 'pixel-worlds-cutaway-cube';
  const P = {
    grass: palette.grass || '#7cbc64',
    grassDark: palette.grassDark || '#5f9a4f',
    soil: palette.soil || '#9a6b47',
    soilDark: palette.soilDark || '#7a5338',
    rock: palette.rock || '#6c617a',
    rockDark: palette.rockDark || '#524a60',
    bedrock: palette.bedrock || '#3a3350',
    crystal: palette.crystal || '#ffe07d',
    water: palette.water || '#4aa3df',
  };

  // 四个分层环带 — 用 BoxGeometry 实现，每层之间用色阶分明区分。
  const layers = [
    { yTop: 0.0, yBot: -0.4, c: P.grass, cSide: P.grassDark },
    { yTop: -0.4, yBot: -1.6, c: P.soil, cSide: P.soilDark },
    { yTop: -1.6, yBot: -3.4, c: P.rock, cSide: P.rockDark },
    { yTop: -3.4, yBot: -depth, c: P.bedrock, cSide: P.bedrock },
  ];

  for (const layer of layers) {
    const h = layer.yTop - layer.yBot;
    const yMid = (layer.yTop + layer.yBot) / 2;
    // 顶面用浅色，四周用深色，营造清晰色带。
    const topMat = new THREE.MeshBasicMaterial({ color: layer.c });
    const sideMat = new THREE.MeshBasicMaterial({ color: layer.cSide });
    const geo = new THREE.BoxGeometry(size, h, size);
    const mats = [sideMat, sideMat, topMat, sideMat, sideMat, sideMat];
    const mesh = new THREE.Mesh(geo, mats);
    mesh.position.y = yMid;
    group.add(mesh);
  }

  // 四面剖面洞穴：在每面底部放暗色 + 发光晶体的「房间」，利用 BoxGeometry 挖出凹陷。
  for (const cave of caves) {
    const f = cave.f | 0;
    const w = cave.w ?? 1.6;
    const h = cave.h ?? 1.4;
    const d = cave.d ?? 1.4;
    const yFloor = cave.y ?? -3.3;
    const c = cave.c || '#2c2842';
    // 洞口位置（外侧贴面），通过在外侧加色块模拟凹陷。
    const roomGeo = new THREE.BoxGeometry(w, h, d);
    const roomMat = new THREE.MeshBasicMaterial({ color: c });
    const room = new THREE.Mesh(roomGeo, roomMat);
    const angle = (f * Math.PI) / 2;
    const outward = S - d / 2 + 0.005;
    room.position.set(
      Math.cos(angle) * outward,
      yFloor + h / 2,
      Math.sin(angle) * outward,
    );
    room.rotation.y = angle;
    group.add(room);

    // 洞内发光晶体（确定性 seed 摆放）
    const nCry = cave.crystals ?? 3;
    for (let i = 0; i < nCry; i++) {
      const r = hash2(f * 17 + i, i * 31, seed);
      const r2 = hash2(f * 13 + i * 7, i * 19, seed + 1);
      const crGeo = new THREE.OctahedronGeometry(0.12 + r * 0.06);
      const crMat = new THREE.MeshBasicMaterial({ color: P.crystal });
      const cr = new THREE.Mesh(crGeo, crMat);
      const localX = (r - 0.5) * w * 0.6;
      const localY = yFloor + 0.3 + r2 * (h * 0.4);
      const localZ = (r2 - 0.5) * d * 0.5;
      const wx = Math.cos(angle) * (outward - 0.1) + localX * Math.sin(angle);
      const wz = Math.sin(angle) * (outward - 0.1) - localX * Math.cos(angle);
      cr.position.set(wx + Math.cos(angle) * localZ * 0.1, localY, wz + Math.sin(angle) * localZ * 0.1);
      group.add(cr);
    }
  }

  // 底部碎片（浮岛下方漂着的岩石碎块），强化「悬浮」语义。
  const shardCount = 5;
  for (let i = 0; i < shardCount; i++) {
    const r1 = hash2(i * 13, i * 7, seed + 11);
    const r2 = hash2(i * 7, i * 13, seed + 23);
    const r3 = hash2(i * 3, i * 5, seed + 37);
    const shardGeo = new THREE.TetrahedronGeometry(0.18 + r1 * 0.18, 0);
    const shardMat = new THREE.MeshBasicMaterial({ color: r2 > 0.5 ? P.rockDark : P.rock });
    const shard = new THREE.Mesh(shardGeo, shardMat);
    const a = (i / shardCount) * TAU + r1 * 0.6;
    const r = S * 0.55 + r2 * 0.4;
    shard.position.set(
      Math.cos(a) * r,
      -depth - 0.4 - r3 * 0.8,
      Math.sin(a) * r,
    );
    shard.userData.driftSeed = i * 17 + seed;
    group.add(shard);
  }

  return group;
}

/**
 * 顶部水面（闭式 f(t) 涟漪 + 颜色脉动）。所有时间源严格由外部传入 t。
 */
export function createWaterPlane({
  size = 4.0,
  color = '#4aa3df',
  ripple = 0.06,
  period = 2.4,
} = {}) {
  const geo = new THREE.PlaneGeometry(size, size, 24, 24);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85 });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'pixel-worlds-water';
  const base = geo.attributes.position.array.slice();
  const baseColor = new THREE.Color(color);

  function update(t) {
    const phase = ((t % period) + period) % period / period;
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

/**
 * 顶部植被：闭式摆动的小树苗 / 灌木。positionSeed 决定位置（确定性），sway(t) 驱动形变。
 */
export function createFoliage({
  ground = 0.0,
  size = 4.0,
  count = 18,
  seed = 1,
  palette = {},
} = {}) {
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
    if (r3 < 0.18) continue; // 留出空地
    const x = (r1 - 0.5) * 2 * half;
    const z = (r2 - 0.5) * 2 * half;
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

    tree.position.set(x, ground, z);
    group.add(tree);
    items.push({ tree, phase: r1 * TAU, amp: 0.08 + r2 * 0.08 });
  }

  function update(t) {
    for (const it of items) {
      const a = Math.sin(t * 1.6 + it.phase) * it.amp;
      it.tree.rotation.z = a;
      it.tree.rotation.x = Math.cos(t * 1.2 + it.phase) * it.amp * 0.6;
    }
  }

  return { group, update };
}

/**
 * 确定性火花/星尘粒子：使用 InstancedMesh 在闭式 f(t) 上重放，不依赖 Math.random。
 */
export function createSparkEmitter({
  count = 32,
  bounds = 4.0,
  color = '#ffe07d',
  seed = 1,
  speed = 0.4,
  lift = 0.6,
} = {}) {
  const geo = new THREE.TetrahedronGeometry(0.05, 0);
  const mat = new THREE.MeshBasicMaterial({ color });
  const mesh = new THREE.InstancedMesh(geo, mat, count);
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
      const x = (r1 - 0.5) * 2 * half;
      const z = (r3 - 0.5) * 2 * half;
      const y = -0.4 + phase * lift * bounds;
      const s = 0.6 + 0.4 * Math.sin((phase + r2) * TAU);
      tmp.position.set(x, y, z);
      tmp.rotation.set(phase * TAU * 2, r2 * TAU, phase * TAU);
      tmp.scale.setScalar(s);
      tmp.updateMatrix();
      mesh.setMatrixAt(i, tmp.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  return { mesh, update };
}

/**
 * 在 3D 浮岛外加一层赛璐璐墨线描边。若 child 是 Group，会递归包裹每个 Mesh。
 */
export function addCelOutlines(target, { color = '#1b1730', thickness = 0.04 } = {}) {
  const meshes = [];
  target.traverse((obj) => {
    if (obj.isMesh) meshes.push(obj);
  });
  for (const m of meshes) {
    const shell = createOutlineMesh(m, { color, thickness });
    if (shell) m.add(shell);
  }
}

/**
 * 悬浮呼吸：整组位置按正弦上下浮动 + 微自转。闭式 f(t)，乱序 seek 安全。
 */
export function applyFloatingBreath(group, { amplitude = 0.32, period = 4.0, spin = 0.08 } = {}) {
  const baseY = group.position.y;
  const baseRot = group.rotation.y;
  return function update(t) {
    const phase = (t / period) % 1;
    group.position.y = baseY + Math.sin(phase * TAU) * amplitude;
    group.rotation.y = baseRot + Math.sin(phase * TAU * 0.5) * spin;
  };
}

/**
 * 3D 像素艺术后处理：Bayer 4×4 有序抖动 + 色板量化。
 * 直接消费 WebGLRenderer 渲染目标，输出像素感极强的高对比像素画。
 */
export function createPixelartPass(renderer, { pixelScale = 3, palette = [], ditherStrength = 0.5 } = {}) {
  const target = new THREE.WebGLRenderTarget(1, 1, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    format: THREE.RGBAFormat,
    colorSpace: THREE.SRGBColorSpace,
  });

  const paletteFlat = new Float32Array(16 * 3);
  const fallback = ['#0d1b2a', '#1b263b', '#415a77', '#778da9', '#e0e1dd', '#f25f76', '#ffe07d', '#74c67a'];
  const src = palette.length > 0 ? palette : fallback;
  for (let i = 0; i < 16; i++) {
    const c = new THREE.Color(src[i % src.length]);
    paletteFlat[i * 3] = c.r;
    paletteFlat[i * 3 + 1] = c.g;
    paletteFlat[i * 3 + 2] = c.b;
  }

  const material = new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: target.texture },
      uPalette: { value: paletteFlat },
      uPaletteSize: { value: Math.min(16, src.length) },
      uDitherStrength: { value: ditherStrength },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec2 vUv;
      uniform sampler2D tDiffuse;
      uniform vec3 uPalette[16];
      uniform int uPaletteSize;
      uniform float uDitherStrength;

      float bayer4(vec2 p) {
        int x = int(mod(p.x, 4.0));
        int y = int(mod(p.y, 4.0));
        int i = y * 4 + x;
        float m[16];
        m[0]=0.0;   m[1]=8.0;   m[2]=2.0;   m[3]=10.0;
        m[4]=12.0;  m[5]=4.0;   m[6]=14.0;  m[7]=6.0;
        m[8]=3.0;   m[9]=11.0;  m[10]=1.0;  m[11]=9.0;
        m[12]=15.0; m[13]=7.0;  m[14]=13.0; m[15]=5.0;
        for (int k = 0; k < 16; k++) {
          if (k == i) return m[k] / 16.0 - 0.5;
        }
        return 0.0;
      }

      void main() {
        vec3 col = texture2D(tDiffuse, vUv).rgb;
        float d = bayer4(gl_FragCoord.xy) * uDitherStrength * 0.06;
        col = clamp(col + d, 0.0, 1.0);
        float best = 1e9;
        vec3 snap = col;
        for (int i = 0; i < 16; i++) {
          if (i >= uPaletteSize) break;
          vec3 p = uPalette[i];
          vec3 d3 = col - p;
          float dist = dot(d3, d3);
          if (dist < best) {
            best = dist;
            snap = p;
          }
        }
        gl_FragColor = vec4(snap, 1.0);
      }
    `,
  });

  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  const quadScene = new THREE.Scene();
  quadScene.add(quad);
  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  return {
    target,
    setSize(width, height) {
      const w = Math.max(1, Math.floor(width / pixelScale));
      const h = Math.max(1, Math.floor(height / pixelScale));
      target.setSize(w, h);
    },
    render(scene, camera) {
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      renderer.render(quadScene, quadCam);
    },
  };
}

/**
 * 把所有网格统一改成自发光 BasicMaterial + 给定色阶（pixelart 管线追求平涂色块）。
 * 不参与光照，保留轮廓壳。
 */
export function flattenToPixelMaterials(root) {
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    const src = obj.material;
    if (Array.isArray(src)) {
      obj.material = src.map((m) => {
        const c = m.color ? m.color.clone() : new THREE.Color('#ffffff');
        return new THREE.MeshBasicMaterial({ color: c, transparent: m.transparent, opacity: m.opacity });
      });
    } else if (src && src.color) {
      obj.material = new THREE.MeshBasicMaterial({
        color: src.color.clone(),
        transparent: src.transparent,
        opacity: src.opacity,
      });
    }
  });
}
