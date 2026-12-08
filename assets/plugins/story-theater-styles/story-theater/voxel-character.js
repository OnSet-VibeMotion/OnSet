/**
 * voxel-character.js — Minecraft 风格 6 关节刚体角色生成器与确定性动作库（纯 ESM）。
 *
 * 骨骼比例、Classic(4px)/Slim(3px) 手臂规格与 64×64 像素皮肤 UV 布局参考 MIT 开源项目
 * bs-community/skinview3d（见 THIRD_PARTY_NOTICES.md）；所有角色皮肤 100% 由程序化
 * 像素算法按参数离线生成，不含任何官方版权纹理，且保证同一角色在任意镜头、集数中完全一致。
 */
import { clampByte, createPixelTexture, hash2d, hexToRgb, mixRgb, shadeRgb } from './voxel-textures.js';

export const SKIN_SIZE = 64;
export const VOXEL_PX = 1 / 16;

export const CHARACTER_ACTIONS = Object.freeze([
  'idle',
  'walk',
  'run',
  'talk',
  'wave',
  'nod',
  'shakeHead',
  'shock',
  'sit',
  'holdItem',
]);

export const HELD_ITEMS = Object.freeze(['none', 'torch', 'book', 'sword', 'lantern', 'letter', 'staff']);

const DEFAULT_SPEC = Object.freeze({
  name: 'hero',
  seed: 101,
  skinTone: '#f1c29b',
  hairColor: '#3b2820',
  hairStyle: 'short',
  eyeColor: '#2563eb',
  expression: 'neutral',
  shirtColor: '#2e6db4',
  shirtAccent: '#e8b954',
  pantsColor: '#374151',
  shoeColor: '#292524',
  hat: 'none',
  hatColor: '#9c2f34',
  glasses: false,
  glassesColor: '#1f2937',
  capeColor: null,
  slim: false,
  heldItem: 'none',
  scale: 1,
});

function setSkinPx(buf, x, y, rgb, alpha = 255) {
  if (x < 0 || x >= SKIN_SIZE || y < 0 || y >= SKIN_SIZE) return;
  const idx = (y * SKIN_SIZE + x) * 4;
  buf[idx] = clampByte(rgb[0]);
  buf[idx + 1] = clampByte(rgb[1]);
  buf[idx + 2] = clampByte(rgb[2]);
  buf[idx + 3] = clampByte(alpha);
}

function fillRect(buf, x0, y0, w, h, rgb, seed = 1, jitter = 0.06, alpha = 255) {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const n = hash2d(x, y, seed);
      const shaded = jitter > 0 ? shadeRgb(rgb, 1 + (n - 0.5) * 2 * jitter) : rgb;
      setSkinPx(buf, x, y, shaded, alpha);
    }
  }
}

/** 填充标准 64×64 皮肤中某个 3D 盒体（原点 u,v；宽 w、高 h、深 d）的 6 面展开区域。 */
function fillBoxNet(buf, u, v, w, h, d, rgb, seed, jitter = 0.06, alpha = 255) {
  fillRect(buf, u + d, v, w, d, shadeRgb(rgb, 1.05), seed + 1, jitter, alpha); // top
  fillRect(buf, u + d + w, v, w, d, shadeRgb(rgb, 0.82), seed + 2, jitter, alpha); // bottom
  fillRect(buf, u, v + d, d, h, shadeRgb(rgb, 0.94), seed + 3, jitter, alpha); // right
  fillRect(buf, u + d, v + d, w, h, rgb, seed + 4, jitter, alpha); // front
  fillRect(buf, u + d + w, v + d, d, h, shadeRgb(rgb, 0.94), seed + 5, jitter, alpha); // left
  fillRect(buf, u + d + w + d, v + d, w, h, shadeRgb(rgb, 0.88), seed + 6, jitter, alpha); // back
}

/**
 * 确定性生成 64×64 RGBA 角色皮肤像素缓冲（16,384 字节）。
 * 同一份角色参数无论在哪一镜、哪一集调用，产物逐字节一致。
 */
export function generateCharacterSkinPixels(rawSpec = {}) {
  const spec = { ...DEFAULT_SPEC, ...rawSpec };
  const seed = Number(spec.seed) || 101;
  const buf = new Uint8Array(SKIN_SIZE * SKIN_SIZE * 4);
  const skin = hexToRgb(spec.skinTone);
  const skinShade = shadeRgb(skin, 0.84);
  const hair = hexToRgb(spec.hairColor);
  const hairLight = shadeRgb(hair, 1.18);
  const eye = hexToRgb(spec.eyeColor);
  const shirt = hexToRgb(spec.shirtColor);
  const accent = hexToRgb(spec.shirtAccent);
  const pants = hexToRgb(spec.pantsColor);
  const shoe = hexToRgb(spec.shoeColor);
  const hatRgb = hexToRgb(spec.hatColor);
  const armW = spec.slim ? 3 : 4;

  // 1. 头部基础皮肤 (u=0, v=0, 8×8×8)
  fillBoxNet(buf, 0, 0, 8, 8, 8, skin, seed + 10, 0.05);

  // 头发覆盖顶面、背面、两侧与额前刘海
  fillRect(buf, 8, 0, 8, 8, hair, seed + 20, 0.08); // top
  fillRect(buf, 24, 8, 8, spec.hairStyle === 'long' ? 8 : 6, hair, seed + 21, 0.08); // back
  const sideHairH = spec.hairStyle === 'long' ? 7 : spec.hairStyle === 'bob' ? 5 : 3;
  fillRect(buf, 0, 8, 8, sideHairH, hair, seed + 22, 0.08); // right side
  fillRect(buf, 16, 8, 8, sideHairH, hair, seed + 23, 0.08); // left side
  fillRect(buf, 8, 8, 8, 2, hair, seed + 24, 0.08); // bangs
  setSkinPx(buf, 8, 10, hair);
  setSkinPx(buf, 15, 10, hair);
  setSkinPx(buf, 10, 9, hairLight);
  setSkinPx(buf, 13, 9, hairLight);

  // 五官（正面 x: 8..15, y: 8..15）
  const white = [248, 250, 252];
  const brow = shadeRgb(hair, 0.82);
  // 眉毛
  const leftBrowY = spec.expression === 'worried' ? 10 : 11;
  const rightBrowY = spec.expression === 'determined' ? 11 : leftBrowY;
  setSkinPx(buf, 9, leftBrowY, brow);
  setSkinPx(buf, 10, 11, brow);
  setSkinPx(buf, 13, 11, brow);
  setSkinPx(buf, 14, rightBrowY, brow);
  // 眼睛（2×1 清晰像素眼）
  setSkinPx(buf, 9, 12, white);
  setSkinPx(buf, 10, 12, eye);
  setSkinPx(buf, 13, 12, eye);
  setSkinPx(buf, 14, 12, white);
  // 腮红与鼻影
  const blush = mixRgb(skin, [235, 135, 135], 0.32);
  setSkinPx(buf, 8, 13, blush);
  setSkinPx(buf, 15, 13, blush);
  setSkinPx(buf, 11, 13, skinShade);
  // 表情嘴巴
  const mouth = mixRgb(skin, [110, 48, 44], 0.65);
  if (spec.expression === 'happy') {
    setSkinPx(buf, 10, 14, mouth);
    setSkinPx(buf, 11, 14, white);
    setSkinPx(buf, 12, 14, white);
    setSkinPx(buf, 13, 14, mouth);
  } else if (spec.expression === 'surprised') {
    setSkinPx(buf, 11, 14, [72, 34, 34]);
    setSkinPx(buf, 12, 14, [72, 34, 34]);
    setSkinPx(buf, 11, 15, [72, 34, 34]);
    setSkinPx(buf, 12, 15, [72, 34, 34]);
  } else if (spec.expression === 'determined') {
    fillRect(buf, 10, 14, 4, 1, mouth, seed, 0);
  } else {
    setSkinPx(buf, 11, 14, mouth);
    setSkinPx(buf, 12, 14, mouth);
  }

  // 眼镜与头饰外层 (u=32, v=0, 8×8×8)
  if (spec.hat !== 'none') {
    if (spec.hat === 'crown') {
      fillRect(buf, 40, 8, 8, 2, [245, 196, 56], seed + 30, 0.05);
      setSkinPx(buf, 40, 7, [255, 224, 102]);
      setSkinPx(buf, 43, 7, [255, 224, 102]);
      setSkinPx(buf, 44, 7, [255, 224, 102]);
      setSkinPx(buf, 47, 7, [255, 224, 102]);
      setSkinPx(buf, 43, 9, [220, 38, 38]);
    } else {
      fillRect(buf, 40, 0, 8, 8, hatRgb, seed + 31, 0.08);
      const brimH = spec.hat === 'hood' ? 6 : 3;
      fillRect(buf, 32, 8, 8, brimH, hatRgb, seed + 32, 0.08);
      fillRect(buf, 40, 8, 8, 2, hatRgb, seed + 33, 0.08);
      fillRect(buf, 48, 8, 8, brimH, hatRgb, seed + 34, 0.08);
      fillRect(buf, 56, 8, 8, brimH + 1, hatRgb, seed + 35, 0.08);
      fillRect(buf, 40, 10, 8, 1, accent, seed + 36, 0.04);
    }
  }
  if (spec.glasses) {
    const gc = hexToRgb(spec.glassesColor);
    for (const gx of [8, 9, 10, 11, 12, 13, 14, 15]) setSkinPx(buf, 32 + gx, 12, gc);
    setSkinPx(buf, 40, 11, gc);
    setSkinPx(buf, 43, 11, gc);
    setSkinPx(buf, 44, 11, gc);
    setSkinPx(buf, 47, 11, gc);
    setSkinPx(buf, 41, 12, [195, 232, 255], 150);
    setSkinPx(buf, 42, 12, [195, 232, 255], 150);
    setSkinPx(buf, 45, 12, [195, 232, 255], 150);
    setSkinPx(buf, 46, 12, [195, 232, 255], 150);
  }

  // 2. 躯干 (u=16, v=16, 8×12×4) + 夹克外层 (u=16, v=32)
  fillBoxNet(buf, 16, 16, 8, 12, 4, shirt, seed + 40, 0.07);
  // 领口与腰带
  fillRect(buf, 22, 20, 4, 2, accent, seed + 41, 0.04);
  fillRect(buf, 20, 29, 8, 2, shadeRgb(pants, 0.72), seed + 42, 0.04);
  fillRect(buf, 23, 29, 2, 2, accent, seed + 43, 0.03);
  // 外层翻领 / 背带装饰
  fillRect(buf, 20, 36, 2, 9, shadeRgb(shirt, 0.78), seed + 44, 0.05);
  fillRect(buf, 26, 36, 2, 9, shadeRgb(shirt, 0.78), seed + 45, 0.05);
  fillRect(buf, 22, 36, 4, 2, accent, seed + 46, 0.04);

  // 3. 左右臂（右臂 u=40,v=16；左臂 u=32,v=48；袖子 + 露手）
  const paintArm = (u, v, sOff) => {
    fillBoxNet(buf, u, v, armW, 12, 4, shirt, seed + sOff, 0.07);
    const sleeveH = 8;
    const cuffY = v + 4 + sleeveH - 1;
    fillRect(buf, u, cuffY, armW * 2 + 8, 1, accent, seed + sOff + 1, 0.04);
    fillRect(buf, u, v + 4 + sleeveH, armW * 2 + 8, 12 - sleeveH, skin, seed + sOff + 2, 0.05);
    fillRect(buf, u + 4 + armW, v, armW, 4, shadeRgb(skin, 0.88), seed + sOff + 3, 0.04);
  };
  paintArm(40, 16, 60);
  paintArm(32, 48, 70);

  // 4. 左右腿（右腿 u=0,v=16；左腿 u=16,v=48；裤腿 + 鞋子）
  const paintLeg = (u, v, sOff) => {
    fillBoxNet(buf, u, v, 4, 12, 4, pants, seed + sOff, 0.07);
    fillRect(buf, u, v + 4 + 9, 16, 3, shoe, seed + sOff + 1, 0.06);
    fillRect(buf, u + 8, v, 4, 4, shadeRgb(shoe, 0.75), seed + sOff + 2, 0.04);
  };
  paintLeg(0, 16, 80);
  paintLeg(16, 48, 90);

  return buf;
}

/**
 * 将标准 64×64 皮肤贴图的 6 面 UV 写入 Three.js BoxGeometry。
 * Three.js BoxGeometry 面顺序：+X(左)、-X(右)、+Y(顶)、-Y(底)、+Z(前)、-Z(后)。
 */
function applySkinBoxUVs(geometry, u, v, w, h, d, texW = SKIN_SIZE, texH = SKIN_SIZE) {
  const uv = geometry.getAttribute('uv');
  const setFace = (faceIndex, x0, y0, fw, fh) => {
    const eps = 0.08;
    const u0 = (x0 + eps) / texW;
    const u1 = (x0 + fw - eps) / texW;
    const vTop = 1 - (y0 + eps) / texH;
    const vBot = 1 - (y0 + fh - eps) / texH;
    const base = faceIndex * 4;
    uv.setXY(base + 0, u0, vTop);
    uv.setXY(base + 1, u1, vTop);
    uv.setXY(base + 2, u0, vBot);
    uv.setXY(base + 3, u1, vBot);
  };
  setFace(0, u + d + w, v + d, d, h); // +X
  setFace(1, u, v + d, d, h); // -X
  setFace(2, u + d, v, w, d); // +Y
  setFace(3, u + d + w, v, w, d); // -Y
  setFace(4, u + d, v + d, w, h); // +Z (front)
  setFace(5, u + d + w + d, v + d, w, h); // -Z (back)
  uv.needsUpdate = true;
}

function makeSkinBox(THREE, material, u, v, w, h, d, inflatePx = 0) {
  const geo = new THREE.BoxGeometry(
    (w + inflatePx * 2) * VOXEL_PX,
    (h + inflatePx * 2) * VOXEL_PX,
    (d + inflatePx * 2) * VOXEL_PX,
  );
  applySkinBoxUVs(geo, u, v, w, h, d);
  const mesh = new THREE.Mesh(geo, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function buildHeldItemMesh(THREE, itemKind, emitLight = false) {
  if (!itemKind || itemKind === 'none') return null;
  const g = new THREE.Group();
  g.name = `held-${itemKind}`;
  const flatMat = (color, emissive = null, emissiveIntensity = 0) =>
    new THREE.MeshLambertMaterial({
      color,
      ...(emissive ? { emissive, emissiveIntensity } : {}),
    });

  if (itemKind === 'torch') {
    const stick = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.56, 0.11), flatMat('#6e4826'));
    stick.position.set(0, 0.14, 0.14);
    stick.rotation.x = 0.45;
    const flame = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.16, 0.14), flatMat('#ffe07d', '#ff9922', 1.4));
    flame.position.set(0, 0.44, 0.28);
    g.add(stick, flame);
    if (emitLight) {
      const light = new THREE.PointLight('#ffaa44', 2.4, 9, 1.5);
      light.position.set(0, 0.5, 0.3);
      g.add(light);
      g.userData.itemLight = light;
    }
  } else if (itemKind === 'lantern') {
    const capTop = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.06, 0.24), flatMat('#2e3440'));
    capTop.position.set(0, -0.02, 0.2);
    const capBot = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.06, 0.24), flatMat('#2e3440'));
    capBot.position.set(0, -0.26, 0.2);
    const core = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), flatMat('#fff4b8', '#ffae33', 1.65));
    core.position.set(0, -0.14, 0.2);
    g.add(capTop, capBot, core);
    if (emitLight) {
      const light = new THREE.PointLight('#ffb74d', 2.6, 10, 1.5);
      light.position.set(0, -0.14, 0.2);
      g.add(light);
      g.userData.itemLight = light;
    }
  } else if (itemKind === 'book') {
    const cover = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.08, 0.36), flatMat('#8f2d32'));
    cover.position.set(0, 0.02, 0.2);
    const pages = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.06, 0.32), flatMat('#f5ecd7'));
    pages.position.set(0.01, 0.02, 0.2);
    g.add(cover, pages);
  } else if (itemKind === 'letter') {
    const paper = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.03, 0.2), flatMat('#f8f1dc'));
    paper.position.set(0, 0.03, 0.2);
    const seal = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.04, 0.06), flatMat('#c92a2a'));
    seal.position.set(0, 0.04, 0.2);
    g.add(paper, seal);
  } else if (itemKind === 'sword') {
    const hilt = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.22, 0.09), flatMat('#593b22'));
    hilt.position.set(0, 0.02, 0.12);
    hilt.rotation.x = 0.65;
    const guard = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.07, 0.09), flatMat('#d4a338'));
    guard.position.set(0, 0.14, 0.22);
    guard.rotation.x = 0.65;
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.72, 0.05), flatMat('#c7d6e6'));
    blade.position.set(0, 0.44, 0.44);
    blade.rotation.x = 0.65;
    g.add(hilt, guard, blade);
  } else if (itemKind === 'staff') {
    const pole = new THREE.Mesh(new THREE.BoxGeometry(0.09, 1.35, 0.09), flatMat('#5c3c24'));
    pole.position.set(0, 0.18, 0.16);
    pole.rotation.x = 0.25;
    const gem = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.18, 0.18), flatMat('#7dd3fc', '#38bdf8', 1.3));
    gem.position.set(0, 0.88, 0.34);
    g.add(pole, gem);
  }
  return g;
}

/**
 * 构建 6 关节可动画方块角色（含头饰/夹克外层、可选披风与手持道具槽）。
 * 角色脚底位于 root 局部坐标 y = 0，总身高 = 2.0 * scale。
 */
export function createVoxelCharacter(THREE, rawSpec = {}) {
  const spec = { ...DEFAULT_SPEC, ...rawSpec };
  const armW = spec.slim ? 3 : 4;
  const skinPixels = generateCharacterSkinPixels(spec);
  const skinTexture = createPixelTexture(THREE, skinPixels, SKIN_SIZE, SKIN_SIZE);
  const baseMat = new THREE.MeshLambertMaterial({ map: skinTexture });
  const outerMat = new THREE.MeshLambertMaterial({
    map: skinTexture,
    transparent: true,
    alphaTest: 0.2,
    side: THREE.DoubleSide,
  });

  const root = new THREE.Group();
  root.name = `voxel-char-${spec.name}`;
  root.scale.setScalar(spec.scale);

  const bodyGroup = new THREE.Group();
  bodyGroup.position.set(0, 12 * VOXEL_PX, 0);
  root.add(bodyGroup);

  // 躯干与夹克外层
  const torso = new THREE.Group();
  const torsoMesh = makeSkinBox(THREE, baseMat, 16, 16, 8, 12, 4, 0);
  torsoMesh.position.set(0, 6 * VOXEL_PX, 0);
  const jacketMesh = makeSkinBox(THREE, outerMat, 16, 32, 8, 12, 4, 0.32);
  jacketMesh.position.set(0, 6 * VOXEL_PX, 0);
  torso.add(torsoMesh, jacketMesh);
  bodyGroup.add(torso);

  // 头部与头饰外层（枢轴位于颈部 y = 12px）
  const head = new THREE.Group();
  head.position.set(0, 12 * VOXEL_PX, 0);
  const headMesh = makeSkinBox(THREE, baseMat, 0, 0, 8, 8, 8, 0);
  headMesh.position.set(0, 4 * VOXEL_PX, 0);
  const hatMesh = makeSkinBox(THREE, outerMat, 32, 0, 8, 8, 8, 0.46);
  hatMesh.position.set(0, 4 * VOXEL_PX, 0);
  head.add(headMesh, hatMesh);
  bodyGroup.add(head);

  // 右臂（x = -(4 + armW/2)px）与左臂（x = +(4 + armW/2)px），枢轴在肩关节
  const shoulderX = (4 + armW * 0.5) * VOXEL_PX;
  const rightArm = new THREE.Group();
  rightArm.position.set(-shoulderX, 10 * VOXEL_PX, 0);
  const rightArmMesh = makeSkinBox(THREE, baseMat, 40, 16, armW, 12, 4, 0);
  rightArmMesh.position.set(0, -4 * VOXEL_PX, 0);
  rightArm.add(rightArmMesh);

  const handSlot = new THREE.Group();
  handSlot.position.set(0, -10 * VOXEL_PX, 0.08);
  rightArm.add(handSlot);
  const itemMesh = buildHeldItemMesh(THREE, spec.heldItem, Boolean(spec.emitLight));
  if (itemMesh) handSlot.add(itemMesh);
  bodyGroup.add(rightArm);

  const leftArm = new THREE.Group();
  leftArm.position.set(shoulderX, 10 * VOXEL_PX, 0);
  const leftArmMesh = makeSkinBox(THREE, baseMat, 32, 48, armW, 12, 4, 0);
  leftArmMesh.position.set(0, -4 * VOXEL_PX, 0);
  leftArm.add(leftArmMesh);
  bodyGroup.add(leftArm);

  // 左右腿（枢轴在髋部 y = 0）
  const rightLeg = new THREE.Group();
  rightLeg.position.set(-2 * VOXEL_PX, 0, 0);
  const rightLegMesh = makeSkinBox(THREE, baseMat, 0, 16, 4, 12, 4, 0);
  rightLegMesh.position.set(0, -6 * VOXEL_PX, 0);
  rightLeg.add(rightLegMesh);
  bodyGroup.add(rightLeg);

  const leftLeg = new THREE.Group();
  leftLeg.position.set(2 * VOXEL_PX, 0, 0);
  const leftLegMesh = makeSkinBox(THREE, baseMat, 16, 48, 4, 12, 4, 0);
  leftLegMesh.position.set(0, -6 * VOXEL_PX, 0);
  leftLeg.add(leftLegMesh);
  bodyGroup.add(leftLeg);

  // 可选披风
  let cape = null;
  if (spec.capeColor) {
    cape = new THREE.Group();
    cape.position.set(0, 11.5 * VOXEL_PX, -2.2 * VOXEL_PX);
    const capeMesh = new THREE.Mesh(
      new THREE.BoxGeometry(10 * VOXEL_PX, 15 * VOXEL_PX, 0.9 * VOXEL_PX),
      new THREE.MeshLambertMaterial({ color: spec.capeColor }),
    );
    capeMesh.position.set(0, -7.5 * VOXEL_PX, -0.45 * VOXEL_PX);
    capeMesh.castShadow = true;
    cape.add(capeMesh);
    bodyGroup.add(cape);
  }

  return {
    name: spec.name,
    spec,
    skinPixels,
    skinTexture,
    root,
    joints: { bodyGroup, torso, head, leftArm, rightArm, leftLeg, rightLeg, cape, handSlot },
    heldItem: itemMesh,
  };
}

/**
 * 纯时间参数确定性姿态求值（无增量状态，支持任意乱序 seek）。
 * 支持：idle / walk / run / talk / wave / nod / shakeHead / shock / sit / holdItem。
 */
export function poseCharacter(character, action = 'idle', t = 0, phase = 0, opts = {}) {
  const { bodyGroup, torso, head, leftArm, rightArm, leftLeg, rightLeg, cape } = character.joints;
  const speed = Number(opts.speed) || 1;
  const intensity = Number(opts.intensity) || 1;
  const tau = t * speed + phase;

  // 每帧先归零全部关节，确保完全无残留状态
  bodyGroup.position.set(0, 12 * VOXEL_PX, 0);
  bodyGroup.rotation.set(0, 0, 0);
  torso.rotation.set(0, 0, 0);
  head.rotation.set(0, 0, 0);
  leftArm.rotation.set(0, 0, 0);
  rightArm.rotation.set(0, 0, 0);
  leftLeg.rotation.set(0, 0, 0);
  rightLeg.rotation.set(0, 0, 0);
  if (cape) cape.rotation.set(0.08, 0, 0);

  if (action === 'walk') {
    const s = Math.sin(tau * 6.0);
    const c = Math.abs(Math.cos(tau * 6.0));
    bodyGroup.position.y = 12 * VOXEL_PX + c * 0.055 * intensity;
    leftLeg.rotation.x = s * 0.65 * intensity;
    rightLeg.rotation.x = -s * 0.65 * intensity;
    leftArm.rotation.x = -s * 0.58 * intensity;
    rightArm.rotation.x = s * 0.58 * intensity;
    leftArm.rotation.z = 0.06;
    rightArm.rotation.z = -0.06;
    head.rotation.y = Math.sin(tau * 1.5) * 0.08;
    if (cape) cape.rotation.x = 0.24 + c * 0.14 * intensity;
    return character;
  }

  if (action === 'run') {
    const s = Math.sin(tau * 10.5);
    const c = Math.abs(Math.cos(tau * 10.5));
    bodyGroup.position.y = 12 * VOXEL_PX + c * 0.11 * intensity;
    bodyGroup.rotation.x = 0.18 * intensity;
    leftLeg.rotation.x = s * 1.02 * intensity;
    rightLeg.rotation.x = -s * 1.02 * intensity;
    leftArm.rotation.x = -s * 0.95 * intensity;
    rightArm.rotation.x = s * 0.95 * intensity;
    leftArm.rotation.z = 0.1;
    rightArm.rotation.z = -0.1;
    head.rotation.x = -0.12 * intensity;
    if (cape) cape.rotation.x = 0.58 + c * 0.22 * intensity;
    return character;
  }

  if (action === 'talk') {
    const beat = Math.sin(tau * 5.2);
    const sub = Math.sin(tau * 2.6 + 0.8);
    bodyGroup.position.y = 12 * VOXEL_PX + Math.sin(tau * 2.2) * 0.015;
    head.rotation.x = (0.04 + Math.sin(tau * 4.4) * 0.08) * intensity;
    head.rotation.y = sub * 0.16 * intensity;
    rightArm.rotation.x = (-0.62 - Math.abs(beat) * 0.34) * intensity;
    rightArm.rotation.z = (-0.18 - beat * 0.14) * intensity;
    leftArm.rotation.x = (-0.34 - Math.max(0, -beat) * 0.24) * intensity;
    leftArm.rotation.z = (0.14 + sub * 0.08) * intensity;
    if (cape) cape.rotation.x = 0.1 + Math.sin(tau * 2.2) * 0.03;
    return character;
  }

  if (action === 'wave') {
    const w = Math.sin(tau * 9.0);
    bodyGroup.position.y = 12 * VOXEL_PX + Math.sin(tau * 2.4) * 0.02;
    rightArm.rotation.x = -2.55 * intensity;
    rightArm.rotation.z = (-0.28 + w * 0.38) * intensity;
    leftArm.rotation.z = 0.1;
    head.rotation.z = -0.12 * intensity;
    head.rotation.y = Math.sin(tau * 2.0) * 0.1;
    if (cape) cape.rotation.x = 0.12 + Math.abs(w) * 0.04;
    return character;
  }

  if (action === 'nod') {
    const n = Math.sin(tau * 5.8);
    head.rotation.x = (0.12 + n * 0.24) * intensity;
    leftArm.rotation.z = 0.07;
    rightArm.rotation.z = -0.07;
    leftArm.rotation.x = Math.sin(tau * 2.0) * 0.04;
    rightArm.rotation.x = -Math.sin(tau * 2.0) * 0.04;
    return character;
  }

  if (action === 'shakeHead') {
    const sh = Math.sin(tau * 7.2);
    head.rotation.y = sh * 0.42 * intensity;
    head.rotation.z = -sh * 0.06 * intensity;
    leftArm.rotation.z = 0.14 * intensity;
    rightArm.rotation.z = -0.14 * intensity;
    return character;
  }

  if (action === 'shock') {
    const pulse = 0.5 + 0.5 * Math.sin(tau * 11.0);
    bodyGroup.position.y = 12 * VOXEL_PX + 0.07 * intensity;
    bodyGroup.rotation.x = -0.16 * intensity;
    head.rotation.x = -0.22 * intensity;
    leftArm.rotation.x = (-2.15 - pulse * 0.16) * intensity;
    rightArm.rotation.x = (-2.15 - pulse * 0.16) * intensity;
    leftArm.rotation.z = 0.34 * intensity;
    rightArm.rotation.z = -0.34 * intensity;
    if (cape) cape.rotation.x = 0.32 + pulse * 0.12;
    return character;
  }

  if (action === 'sit') {
    bodyGroup.position.y = 7.5 * VOXEL_PX;
    leftLeg.rotation.x = -1.42;
    rightLeg.rotation.x = -1.42;
    leftLeg.rotation.z = 0.08;
    rightLeg.rotation.z = -0.08;
    leftArm.rotation.x = -0.45 + Math.sin(tau * 1.8) * 0.04;
    rightArm.rotation.x = -0.45 - Math.sin(tau * 1.8) * 0.04;
    head.rotation.y = Math.sin(tau * 1.2) * 0.12;
    if (cape) cape.rotation.x = 0.36;
    return character;
  }

  if (action === 'holdItem') {
    const breath = Math.sin(tau * 2.2);
    bodyGroup.position.y = 12 * VOXEL_PX + breath * 0.015;
    rightArm.rotation.x = (-1.12 + breath * 0.05) * intensity;
    rightArm.rotation.z = -0.1;
    leftArm.rotation.x = 0.08 - breath * 0.04;
    leftArm.rotation.z = 0.08;
    head.rotation.y = Math.sin(tau * 1.3) * 0.1;
    head.rotation.x = -0.04;
    if (cape) cape.rotation.x = 0.12 + Math.abs(breath) * 0.04;
    return character;
  }

  // 默认 idle：温和呼吸与自然视线微移
  const breath = Math.sin(tau * 2.1);
  bodyGroup.position.y = 12 * VOXEL_PX + breath * 0.016 * intensity;
  leftArm.rotation.z = 0.07 + breath * 0.025 * intensity;
  rightArm.rotation.z = -0.07 - breath * 0.025 * intensity;
  leftArm.rotation.x = Math.sin(tau * 1.4) * 0.04 * intensity;
  rightArm.rotation.x = -Math.sin(tau * 1.4) * 0.04 * intensity;
  head.rotation.y = Math.sin(tau * 1.1) * 0.11 * intensity;
  head.rotation.x = Math.sin(tau * 1.7 + 0.5) * 0.03 * intensity;
  if (cape) cape.rotation.x = 0.09 + Math.sin(tau * 1.9) * 0.035;
  return character;
}
