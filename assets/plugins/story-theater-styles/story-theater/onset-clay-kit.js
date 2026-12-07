/**
 * onset-clay-kit.js — OnSet 粘土定格微缩剧场（clay-stopmotion-3d）离线运行库（纯 ESM）。
 *
 * 特性：
 * - 12fps 确定性定格时间量化（quantizeStopMotion：角色与手作道具按 12fps 步进，镜头平滑运镜）；
 * - 程序化指纹凹凸法线与高粗糙度软质粘土材质（零外部贴图、零 Math.random）；
 * - 低频有机顶点微扰（applyOrganicWobble）塑造捏塑手工质感；
 * - 圆润手作小人与微缩树屋/山丘/台灯三点暖光布景辅助。
 */
function createSeededRng(seed = 707) {
  let state = (Number(seed) >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2d(x, y, seed = 707) {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function clampByte(v) {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function createClayBumpTexture(THREE, rgba, width, height) {
  let tex;
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const cv = document.createElement('canvas');
    cv.width = width;
    cv.height = height;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    const img = ctx.createImageData(width, height);
    img.data.set(rgba);
    ctx.putImageData(img, 0, 0);
    tex = new THREE.CanvasTexture(cv);
  } else {
    tex = new THREE.DataTexture(rgba, width, height, THREE.RGBAFormat);
    tex.flipY = true;
  }
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  tex.needsUpdate = true;
  return tex;
}

export const DEFAULT_STOPMOTION_FPS = 12;
export const CLAY_ACTIONS = Object.freeze(['idle', 'walk', 'talk', 'bounce', 'wave', 'surprise', 'nod']);

/**
 * 确定性定格时间量化：将连续时间 t 离散化为 fps 步进时间（默认 12fps）。
 * 角色动作使用 snappedT 呈现手作定格感，相机仍使用原始连续 t 保持电影级顺滑推镜。
 */
export function quantizeStopMotion(t = 0, fps = DEFAULT_STOPMOTION_FPS, phase = 0) {
  const safeFps = Math.max(1, Number(fps) || DEFAULT_STOPMOTION_FPS);
  const shifted = Math.max(0, Number(t) || 0) + (Number(phase) || 0);
  const stepIndex = Math.floor(shifted * safeFps + 1e-9);
  const snappedT = stepIndex / safeFps;
  const frac = shifted * safeFps - stepIndex;
  return { snappedT, stepIndex, frac, fps: safeFps };
}

/** 确定性生成软质粘土指纹凹凸纹理（灰度 RGBA 64×64），用于 bumpMap。 */
export function generateClayBumpPixels(size = 64, seed = 707) {
  const buf = new Uint8Array(size * size * 4);
  const cx = size * 0.48;
  const cy = size * 0.52;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx * 0.85, dy * 1.15);
      // 柔和指纹弧纹 + 细颗粒揉捏质感
      const swirl = Math.sin(dist * 0.72 + Math.sin(x * 0.16) * 0.9) * 0.5 + 0.5;
      const grain = hash2d(x, y, seed);
      const val = clampByte(115 + swirl * 34 + (grain - 0.5) * 44);
      const idx = (y * size + x) * 4;
      buf[idx] = val;
      buf[idx + 1] = val;
      buf[idx + 2] = val;
      buf[idx + 3] = 255;
    }
  }
  return buf;
}

/**
 * 为 BufferGeometry 施加确定性低频有机微扰（模拟手工揉捏粘土的柔和凹凸）。
 * 相同顶点坐标获得相同偏移，保证封闭网格不裂边。
 */
export function applyOrganicWobble(geometry, { amplitude = 0.032, frequency = 3.2, seed = 707 } = {}) {
  const pos = geometry.getAttribute('position');
  if (!pos) return geometry;
  const s1 = (seed % 97) * 0.13 + 0.7;
  const s2 = (seed % 53) * 0.19 + 1.3;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const len = Math.hypot(x, y, z) || 1;
    const wave =
      Math.sin(x * frequency + s1) * Math.cos(y * frequency * 1.13 + s2) +
      0.5 * Math.sin(z * frequency * 1.37 - s1 * 1.4);
    const disp = 1 + (wave / 1.5) * amplitude;
    pos.setXYZ(i, (x / len) * len * disp, (y / len) * len * disp, (z / len) * len * disp);
  }
  pos.needsUpdate = true;
  geometry.computeVertexNormals();
  return geometry;
}

/** 创建离线软质粘土材质（高粗糙度 + 确定性指纹 bumpMap）。 */
export function createClayMaterial(THREE, { color = '#e69b78', roughness = 0.88, bumpScale = 0.022, seed = 707 } = {}) {
  const bumpPixels = generateClayBumpPixels(64, seed);
  const bumpMap = createClayBumpTexture(THREE, bumpPixels, 64, 64);

  return new THREE.MeshStandardMaterial({
    color,
    roughness,
    metalness: 0.02,
    bumpMap,
    bumpScale,
  });
}

/** 构建圆润手作粘土角色（胶囊躯干 + 捏塑圆头 + 纽扣眼 + 腮红 + 可动四肢）。 */
export function createClayCharacter(
  THREE,
  {
    name = 'clay-hero',
    seed = 301,
    skinColor = '#f4ccb0',
    coatColor = '#d96b52',
    pantsColor = '#4a607a',
    hairColor = '#4f362b',
    scarfColor = '#f2c14e',
    scale = 1,
  } = {},
) {
  const root = new THREE.Group();
  root.name = `clay-char-${name}`;
  root.scale.setScalar(scale);

  const skinMat = createClayMaterial(THREE, { color: skinColor, seed: seed + 1 });
  const coatMat = createClayMaterial(THREE, { color: coatColor, seed: seed + 2 });
  const pantsMat = createClayMaterial(THREE, { color: pantsColor, seed: seed + 3 });
  const hairMat = createClayMaterial(THREE, { color: hairColor, seed: seed + 4 });
  const scarfMat = createClayMaterial(THREE, { color: scarfColor, seed: seed + 5 });
  const eyeMat = new THREE.MeshStandardMaterial({ color: '#1c1917', roughness: 0.25, metalness: 0.05 });
  const cheekMat = createClayMaterial(THREE, { color: '#ef8f8b', roughness: 0.92, seed: seed + 6 });

  const bodyGroup = new THREE.Group();
  bodyGroup.position.set(0, 0.52, 0);
  root.add(bodyGroup);

  // 躯干（微胖圆润粘土外壳）
  const torsoGeo = applyOrganicWobble(new THREE.CapsuleGeometry(0.32, 0.36, 8, 16), { amplitude: 0.035, seed: seed + 11 });
  const torso = new THREE.Mesh(torsoGeo, coatMat);
  torso.position.set(0, 0.32, 0);
  torso.castShadow = true;
  torso.receiveShadow = true;
  bodyGroup.add(torso);

  // 手工围巾圈
  const scarfGeo = applyOrganicWobble(new THREE.TorusGeometry(0.28, 0.085, 10, 20), { amplitude: 0.04, seed: seed + 12 });
  const scarf = new THREE.Mesh(scarfGeo, scarfMat);
  scarf.position.set(0, 0.64, 0);
  scarf.rotation.x = Math.PI * 0.5;
  scarf.castShadow = true;
  bodyGroup.add(scarf);

  // 头部与纽扣眼、鼻头、腮红、头发帽
  const head = new THREE.Group();
  head.position.set(0, 0.72, 0);
  const headGeo = applyOrganicWobble(new THREE.SphereGeometry(0.36, 18, 14), { amplitude: 0.032, seed: seed + 13 });
  const headMesh = new THREE.Mesh(headGeo, skinMat);
  headMesh.position.set(0, 0.3, 0);
  headMesh.castShadow = true;
  headMesh.receiveShadow = true;
  head.add(headMesh);

  const hairGeo = applyOrganicWobble(new THREE.SphereGeometry(0.38, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.52), {
    amplitude: 0.045,
    seed: seed + 14,
  });
  const hairMesh = new THREE.Mesh(hairGeo, hairMat);
  hairMesh.position.set(0, 0.36, -0.04);
  hairMesh.rotation.x = -0.3;
  hairMesh.castShadow = true;
  head.add(hairMesh);

  for (const side of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.048, 10, 8), eyeMat);
    eye.position.set(side * 0.13, 0.32, 0.32);
    const cheek = new THREE.Mesh(new THREE.SphereGeometry(0.058, 10, 8), cheekMat);
    cheek.scale.set(1.2, 0.65, 0.5);
    cheek.position.set(side * 0.21, 0.23, 0.28);
    head.add(eye, cheek);
  }
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.042, 10, 8), skinMat);
  nose.position.set(0, 0.27, 0.36);
  head.add(nose);
  bodyGroup.add(head);

  // 圆钝双臂与双腿
  const makeLimb = (mat, radius, len, pos, offsetY, sOff) => {
    const pivot = new THREE.Group();
    pivot.position.set(pos[0], pos[1], pos[2]);
    const g = applyOrganicWobble(new THREE.CapsuleGeometry(radius, len, 6, 12), { amplitude: 0.04, seed: seed + sOff });
    const m = new THREE.Mesh(g, mat);
    m.position.set(0, offsetY, 0);
    m.castShadow = true;
    m.receiveShadow = true;
    pivot.add(m);
    bodyGroup.add(pivot);
    return pivot;
  };

  const leftArm = makeLimb(coatMat, 0.11, 0.3, [0.4, 0.56, 0], -0.18, 21);
  const rightArm = makeLimb(coatMat, 0.11, 0.3, [-0.4, 0.56, 0], -0.18, 22);
  const leftLeg = makeLimb(pantsMat, 0.12, 0.28, [0.15, 0.04, 0], -0.22, 23);
  const rightLeg = makeLimb(pantsMat, 0.12, 0.28, [-0.15, 0.04, 0], -0.22, 24);

  return {
    name,
    root,
    joints: { bodyGroup, torso, head, leftArm, rightArm, leftLeg, rightLeg },
  };
}

/**
 * 12fps 定格动作求值：在量化时间 snappedT 上确定性计算姿态并带轻微挤压拉伸（squash & stretch）。
 */
export function poseClayCharacter(character, action = 'idle', t = 0, { fps = DEFAULT_STOPMOTION_FPS, phase = 0 } = {}) {
  const q = quantizeStopMotion(t, fps, phase);
  const tau = q.snappedT;
  const { bodyGroup, head, leftArm, rightArm, leftLeg, rightLeg } = character.joints;

  bodyGroup.position.set(0, 0.52, 0);
  bodyGroup.rotation.set(0, 0, 0);
  bodyGroup.scale.set(1, 1, 1);
  head.rotation.set(0, 0, 0);
  leftArm.rotation.set(0, 0, 0.16);
  rightArm.rotation.set(0, 0, -0.16);
  leftLeg.rotation.set(0, 0, 0);
  rightLeg.rotation.set(0, 0, 0);

  if (action === 'walk') {
    const s = Math.sin(tau * 6.5);
    const bounce = Math.abs(Math.cos(tau * 6.5));
    bodyGroup.position.y = 0.52 + bounce * 0.09;
    bodyGroup.scale.set(1 - bounce * 0.04, 1 + bounce * 0.06, 1 - bounce * 0.04);
    leftLeg.rotation.x = s * 0.55;
    rightLeg.rotation.x = -s * 0.55;
    leftArm.rotation.x = -s * 0.5;
    rightArm.rotation.x = s * 0.5;
    head.rotation.z = s * 0.08;
  } else if (action === 'talk') {
    const b = Math.sin(tau * 6.0);
    const squash = Math.sin(tau * 12.0) * 0.03;
    bodyGroup.scale.set(1 - squash, 1 + squash, 1 - squash);
    head.rotation.x = 0.06 + Math.sin(tau * 5.0) * 0.12;
    head.rotation.y = Math.sin(tau * 2.5) * 0.18;
    rightArm.rotation.x = -0.8 - Math.abs(b) * 0.35;
    leftArm.rotation.x = -0.35 - Math.max(0, -b) * 0.25;
  } else if (action === 'bounce') {
    const p = Math.abs(Math.sin(tau * 5.2));
    bodyGroup.position.y = 0.52 + p * 0.28;
    const stretch = p > 0.25 ? 0.08 : -0.1;
    bodyGroup.scale.set(1 - stretch * 0.5, 1 + stretch, 1 - stretch * 0.5);
    leftArm.rotation.z = 0.35 + p * 0.65;
    rightArm.rotation.z = -0.35 - p * 0.65;
  } else if (action === 'wave') {
    rightArm.rotation.x = -2.35;
    rightArm.rotation.z = -0.35 + Math.sin(tau * 8.5) * 0.42;
    head.rotation.z = -0.14;
  } else if (action === 'surprise') {
    bodyGroup.position.y = 0.62;
    bodyGroup.scale.set(0.92, 1.12, 0.92);
    leftArm.rotation.x = -2.1;
    rightArm.rotation.x = -2.1;
    head.rotation.x = -0.18;
  } else if (action === 'nod') {
    head.rotation.x = 0.12 + Math.sin(tau * 6.0) * 0.24;
  } else {
    const breath = Math.sin(tau * 2.4);
    bodyGroup.scale.set(1 - breath * 0.02, 1 + breath * 0.025, 1 - breath * 0.02);
    head.rotation.y = Math.sin(tau * 1.4) * 0.12;
    leftArm.rotation.z = 0.18 + breath * 0.04;
    rightArm.rotation.z = -0.18 - breath * 0.04;
  }

  return q;
}

/** 搭建粘土微缩桌面舞台（暖色手工台灯三点布光 + 捏塑绿丘 + 小屋与云朵树）。 */
export function buildClayMiniatureStage(THREE, scene, { seed = 404 } = {}) {
  const rng = createSeededRng(seed);
  const stageGroup = new THREE.Group();
  stageGroup.name = 'clay-miniature-stage';

  // 暖色台灯三点布光（主暖灯 + 冷蓝柔补 + 琥珀轮廓背光）
  const keyLight = new THREE.DirectionalLight('#ffe4bc', 1.85);
  keyLight.position.set(7.5, 11, 8.5);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(1024, 1024);
  keyLight.shadow.camera.left = -10;
  keyLight.shadow.camera.right = 10;
  keyLight.shadow.camera.top = 10;
  keyLight.shadow.camera.bottom = -10;
  keyLight.shadow.bias = -0.001;

  const fillLight = new THREE.HemisphereLight('#ffd8b5', '#4b5563', 0.78);
  const rimLight = new THREE.PointLight('#ff9f43', 2.4, 24, 1.3);
  rimLight.position.set(-6, 5.5, -5.5);
  scene.add(keyLight, fillLight, rimLight);

  // 圆盘粘土山丘台基
  const hillGeo = applyOrganicWobble(new THREE.CylinderGeometry(5.6, 6.1, 1.1, 28, 3), {
    amplitude: 0.03,
    frequency: 1.6,
    seed: seed + 1,
  });
  const hill = new THREE.Mesh(hillGeo, createClayMaterial(THREE, { color: '#7ea866', seed: seed + 2 }));
  hill.position.set(0, -0.55, 0);
  hill.receiveShadow = true;
  stageGroup.add(hill);

  // 弯曲鹅卵石小路
  const stoneMat = createClayMaterial(THREE, { color: '#dfd3be', seed: seed + 3 });
  for (let i = 0; i < 6; i++) {
    const pGeo = applyOrganicWobble(new THREE.CylinderGeometry(0.42, 0.48, 0.12, 12), {
      amplitude: 0.06,
      seed: seed + 20 + i,
    });
    const pebble = new THREE.Mesh(pGeo, stoneMat);
    pebble.position.set(Math.sin(i * 0.7) * 0.55, 0.02, 0.6 + i * 0.8);
    pebble.receiveShadow = true;
    stageGroup.add(pebble);
  }

  // 微缩粘土圆顶小屋
  const house = new THREE.Group();
  house.position.set(-2.3, 0, -1.9);
  house.rotation.y = 0.35;
  const wallGeo = applyOrganicWobble(new THREE.BoxGeometry(2.3, 1.75, 2.0, 4, 4, 4), {
    amplitude: 0.032,
    seed: seed + 30,
  });
  const wall = new THREE.Mesh(wallGeo, createClayMaterial(THREE, { color: '#f3e5cf', seed: seed + 31 }));
  wall.position.set(0, 0.88, 0);
  wall.castShadow = true;
  wall.receiveShadow = true;
  const roofGeo = applyOrganicWobble(new THREE.ConeGeometry(1.95, 1.35, 6), { amplitude: 0.04, seed: seed + 32 });
  const roof = new THREE.Mesh(roofGeo, createClayMaterial(THREE, { color: '#c85a48', seed: seed + 33 }));
  roof.position.set(0, 2.32, 0);
  roof.rotation.y = Math.PI / 6;
  roof.castShadow = true;
  const win = new THREE.Mesh(
    new THREE.BoxGeometry(0.55, 0.55, 0.14),
    new THREE.MeshStandardMaterial({ color: '#ffe599', emissive: '#ffae33', emissiveIntensity: 1.15, roughness: 0.4 }),
  );
  win.position.set(0.55, 1.02, 1.0);
  const door = new THREE.Mesh(
    applyOrganicWobble(new THREE.BoxGeometry(0.56, 0.92, 0.14, 2, 3, 2), { amplitude: 0.03, seed: seed + 34 }),
    createClayMaterial(THREE, { color: '#7a4f34', seed: seed + 35 }),
  );
  door.position.set(-0.42, 0.46, 1.0);
  const chimney = new THREE.Mesh(
    applyOrganicWobble(new THREE.BoxGeometry(0.38, 0.85, 0.38, 2, 3, 2), { amplitude: 0.04, seed: seed + 36 }),
    createClayMaterial(THREE, { color: '#b45a46', seed: seed + 37 }),
  );
  chimney.position.set(0.68, 2.55, -0.35);
  chimney.castShadow = true;
  house.add(wall, roof, win, door, chimney);
  stageGroup.add(house);

  // 3 棵捏塑蓬松粘土树
  const treeSpots = [
    [2.7, 0, -1.8, 1.15, '#5b8a4d'],
    [3.6, 0, 0.4, 0.88, '#6fa05a'],
    [-3.7, 0, 1.1, 0.96, '#507d44'],
  ];
  const trunkMat = createClayMaterial(THREE, { color: '#7a5238', seed: seed + 40 });
  for (let i = 0; i < treeSpots.length; i++) {
    const [tx, ty, tz, s, col] = treeSpots[i];
    const tree = new THREE.Group();
    tree.position.set(tx, ty, tz);
    tree.scale.setScalar(s);
    const trunk = new THREE.Mesh(
      applyOrganicWobble(new THREE.CylinderGeometry(0.16, 0.24, 1.2, 10), { amplitude: 0.04, seed: seed + 50 + i }),
      trunkMat,
    );
    trunk.position.set(0, 0.6, 0);
    trunk.castShadow = true;
    const crownMat = createClayMaterial(THREE, { color: col, seed: seed + 60 + i });
    const c1 = new THREE.Mesh(
      applyOrganicWobble(new THREE.SphereGeometry(0.85, 14, 12), { amplitude: 0.06, seed: seed + 70 + i }),
      crownMat,
    );
    c1.position.set(0, 1.55, 0);
    c1.castShadow = true;
    const c2 = new THREE.Mesh(
      applyOrganicWobble(new THREE.SphereGeometry(0.56, 12, 10), { amplitude: 0.06, seed: seed + 80 + i }),
      crownMat,
    );
    c2.position.set(0.45 * (rng() > 0.5 ? 1 : -1), 1.32, 0.25);
    c2.castShadow = true;
    tree.add(trunk, c1, c2);
    stageGroup.add(tree);
  }

  scene.add(stageGroup);
  return { stageGroup, keyLight, fillLight, rimLight, house };
}
