/**
 * onset-fx/vfx-primitives.js — 声明式确定性 3D 程序化特效原语库（纯离线 Three.js ESM）。
 *
 * 设计参考：受 Apache-2.0 许可项目 SunneV/Eteru-ThreeJS-VFX v2026.12.24 的声明式 VFX 原语架构启发，
 * 专为片场 3D 场景与讲故事/科普赛道干净自研；所有几何、粒子与着色器状态均为 (t, seed) 闭式函数，
 * 乱序 seek 逐浮点位一致，零 Math.random()、零墙上时钟、零重复 shader-lib 拷贝。
 *
 * 支持 5 类纯 Three.js 离线原语（统一 VfxPresetSpec schema）：
 * - energy-ring / ember-spark / frost-crystal / shockwave-ground / volumetric-mist
 */
import * as THREE from 'three';
import {
  clamp01,
  DEFAULT_VFX_PALETTES,
  ENERGY_RING_FRAG,
  ENERGY_RING_VERT,
  FROST_CRYSTAL_FRAG,
  FROST_CRYSTAL_VERT,
  mulberry32,
  normalizedPhase,
  normalizeVfxSpec,
  FULL_FRAME_WHITE_FLASH_LIMIT,
  guardFullFrameWhiteFlash,
  SHOCKWAVE_GROUND_FRAG,
  smoothstep,
  VFX_PRIMITIVE_KINDS,
  VOLUMETRIC_MIST_FRAG,
} from './vfx-shaders.js';

export { DEFAULT_VFX_PALETTES, FULL_FRAME_WHITE_FLASH_LIMIT, guardFullFrameWhiteFlash, normalizeVfxSpec, VFX_PRIMITIVE_KINDS };

function buildEnergyRing(spec) {
  const group = new THREE.Group();
  group.name = 'vfx_energy_ring';
  const c0 = new THREE.Color(spec.palette[0]);
  const c1 = new THREE.Color(spec.palette[1] || spec.palette[0]);
  const c2 = new THREE.Color(spec.palette[2] || '#ffffff');
  const rand = mulberry32(spec.seed);

  const ringGeo = new THREE.RingGeometry(0.45, 1.55, 64, 1);
  const ringMat = new THREE.ShaderMaterial({
    uniforms: {
      uPrimary: { value: c0 },
      uSecondary: { value: c1 },
      uCore: { value: c2 },
      uPhase: { value: 0.0 },
      uIntensity: { value: spec.intensity },
      uSeed: { value: (spec.seed % 997) * 0.01 },
    },
    vertexShader: ENERGY_RING_VERT,
    fragmentShader: ENERGY_RING_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });
  const ringMesh = new THREE.Mesh(ringGeo, ringMat);
  ringMesh.rotation.x = -Math.PI * 0.5;
  group.add(ringMesh);

  const arcCount = spec.count || 18;
  const arcGeo = new THREE.BoxGeometry(0.18, 0.04, 0.04);
  const arcMat = new THREE.MeshBasicMaterial({
    color: '#ffffff',
    transparent: true,
    opacity: Math.min(1, 0.85 * spec.intensity),
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const arcs = new THREE.InstancedMesh(arcGeo, arcMat, arcCount);
  arcs.frustumCulled = false;
  const items = Array.from({ length: arcCount }, (_, i) => {
    arcs.setColorAt(i, i % 2 === 0 ? c0 : c1);
    return {
      angle: (i / arcCount) * Math.PI * 2 + rand() * 0.25,
      speed: (rand() > 0.5 ? 1 : -1) * (1.4 + rand() * 1.8),
      lift: (rand() - 0.5) * 0.45,
      radiusMul: 0.78 + rand() * 0.44,
      scale: 0.65 + rand() * 0.75,
    };
  });
  if (arcs.instanceColor) arcs.instanceColor.needsUpdate = true;
  group.add(arcs);

  const dummy = new THREE.Object3D();
  const seek = (timeSeconds = 0) => {
    const phase = normalizedPhase(timeSeconds, spec.duration, spec.loop);
    ringMat.uniforms.uPhase.value = phase;
    const env = smoothstep(0, 0.14, phase) * (1 - smoothstep(0.72, 1, phase));
    ringMesh.scale.setScalar(0.65 + phase * 1.15);
    for (let i = 0; i < arcCount; i++) {
      const it = items[i];
      const a = it.angle + phase * Math.PI * 2 * it.speed;
      const rad = (0.55 + phase * 1.05) * it.radiusMul;
      dummy.position.set(Math.cos(a) * rad, it.lift * (0.4 + phase * 0.8), Math.sin(a) * rad);
      dummy.rotation.set(0, -a, 0);
      dummy.scale.setScalar(Math.max(0.001, it.scale * env));
      dummy.updateMatrix();
      arcs.setMatrixAt(i, dummy.matrix);
    }
    arcs.instanceMatrix.needsUpdate = true;
  };
  return {
    group,
    seek,
    dispose: () => {
      ringGeo.dispose(); ringMat.dispose(); arcGeo.dispose(); arcMat.dispose(); arcs.dispose();
    },
  };
}

function buildEmberSpark(spec) {
  const group = new THREE.Group();
  group.name = 'vfx_ember_spark';
  const count = spec.count || 42;
  const rand = mulberry32(spec.seed);
  const colors = spec.palette.map((c) => new THREE.Color(c));

  const geo = new THREE.OctahedronGeometry(0.085, 0);
  const mat = new THREE.MeshBasicMaterial({
    color: '#ffffff',
    transparent: true,
    opacity: Math.min(1, 0.92 * spec.intensity),
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.frustumCulled = false;
  const items = Array.from({ length: count }, (_, i) => {
    const theta = rand() * Math.PI * 2;
    const radialSpeed = 0.45 + rand() * 1.45;
    mesh.setColorAt(i, colors[Math.floor(rand() * colors.length)]);
    return {
      vx: Math.cos(theta) * radialSpeed,
      vz: Math.sin(theta) * radialSpeed,
      vy: 1.15 + rand() * 1.85,
      swirl: (rand() - 0.5) * 3.8,
      delay: rand() * 0.35,
      baseScale: 0.45 + rand() * 0.95,
      spin: 2.0 + rand() * 4.5,
    };
  });
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  group.add(mesh);

  const dummy = new THREE.Object3D();
  const seek = (timeSeconds = 0) => {
    const phase = normalizedPhase(timeSeconds, spec.duration, spec.loop);
    for (let i = 0; i < count; i++) {
      const p = items[i];
      const local = spec.loop ? (phase + p.delay) % 1 : clamp01((phase - p.delay) / Math.max(0.1, 1 - p.delay));
      const ang = p.swirl * local;
      const cA = Math.cos(ang);
      const sA = Math.sin(ang);
      const bx = p.vx * local;
      const bz = p.vz * local;
      const life = smoothstep(0, 0.12, local) * (1 - smoothstep(0.65, 1, local));
      const flk = 0.78 + 0.22 * Math.sin(local * 18 + i);
      dummy.position.set(bx * cA - bz * sA, Math.max(0, p.vy * local - 0.55 * local * local), bx * sA + bz * cA);
      dummy.rotation.set(local * p.spin, local * p.spin * 0.7, 0);
      dummy.scale.set(
        Math.max(0.001, p.baseScale * life * flk),
        Math.max(0.001, p.baseScale * life * (1.2 + local * 0.5)),
        Math.max(0.001, p.baseScale * life * flk),
      );
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  };
  return { group, seek, dispose: () => { geo.dispose(); mat.dispose(); mesh.dispose(); } };
}

function buildFrostCrystal(spec) {
  const group = new THREE.Group();
  group.name = 'vfx_frost_crystal';
  const count = spec.count || 24;
  const rand = mulberry32(spec.seed);
  const c0 = new THREE.Color(spec.palette[0]);
  const c1 = new THREE.Color(spec.palette[1] || spec.palette[0]);
  const c2 = new THREE.Color(spec.palette[2] || '#ffffff');

  const spireGeo = new THREE.CylinderGeometry(0.02, 0.14, 1.0, 6, 1);
  spireGeo.translate(0, 0.5, 0);
  const spireMat = new THREE.ShaderMaterial({
    uniforms: { uIce: { value: c0 }, uHighlight: { value: c2 }, uIntensity: { value: spec.intensity } },
    vertexShader: FROST_CRYSTAL_VERT,
    fragmentShader: FROST_CRYSTAL_FRAG,
    transparent: true,
    depthWrite: true,
  });
  const mesh = new THREE.InstancedMesh(spireGeo, spireMat, count);
  mesh.frustumCulled = false;
  const items = Array.from({ length: count }, (_, i) => {
    const ring = i < 6 ? 0.32 : 0.72 + rand() * 0.95;
    const angle = (i / Math.max(6, count)) * Math.PI * 2 + (rand() - 0.5) * 0.35;
    return {
      x: Math.cos(angle) * ring,
      z: Math.sin(angle) * ring,
      tiltX: (rand() - 0.5) * 0.45 + Math.sin(angle) * 0.22,
      tiltZ: (rand() - 0.5) * 0.45 - Math.cos(angle) * 0.22,
      yaw: rand() * Math.PI * 2,
      height: i < 6 ? 1.15 : 0.45 + rand() * 0.85,
      width: 0.6 + rand() * 0.7,
      delay: clamp01((ring - 0.25) * 0.32),
    };
  });
  group.add(mesh);

  const frostDiscGeo = new THREE.CircleGeometry(1.75, 48);
  const frostDiscMat = new THREE.MeshBasicMaterial({
    color: c1, transparent: true, opacity: 0.38, depthWrite: false, side: THREE.DoubleSide,
  });
  const frostDisc = new THREE.Mesh(frostDiscGeo, frostDiscMat);
  frostDisc.rotation.x = -Math.PI * 0.5;
  frostDisc.position.y = 0.01;
  group.add(frostDisc);

  const dummy = new THREE.Object3D();
  const seek = (timeSeconds = 0) => {
    const phase = normalizedPhase(timeSeconds, spec.duration, spec.loop);
    const fadeOut = spec.loop ? 1 - smoothstep(0.84, 1.0, phase) : 1;
    frostDisc.scale.setScalar(Math.max(0.01, smoothstep(0, 0.55, phase) * fadeOut));
    frostDiscMat.opacity = 0.38 * fadeOut * Math.min(1.4, spec.intensity);
    for (let i = 0; i < count; i++) {
      const it = items[i];
      const grow = smoothstep(it.delay, Math.min(0.82, it.delay + 0.34), phase) * fadeOut;
      dummy.position.set(it.x, 0, it.z);
      dummy.rotation.set(it.tiltX, it.yaw, it.tiltZ);
      dummy.scale.set(Math.max(0.001, it.width * grow), Math.max(0.001, it.height * grow), Math.max(0.001, it.width * grow));
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  };
  return {
    group,
    seek,
    dispose: () => {
      spireGeo.dispose(); spireMat.dispose(); mesh.dispose(); frostDiscGeo.dispose(); frostDiscMat.dispose();
    },
  };
}

function buildShockwaveGround(spec) {
  const group = new THREE.Group();
  group.name = 'vfx_shockwave_ground';
  const c0 = new THREE.Color(spec.palette[0]);
  const c1 = new THREE.Color(spec.palette[1] || spec.palette[0]);
  const rand = mulberry32(spec.seed);

  const planeGeo = new THREE.PlaneGeometry(4.4, 4.4, 1, 1);
  const planeMat = new THREE.ShaderMaterial({
    uniforms: { uColorA: { value: c0 }, uColorB: { value: c1 }, uPhase: { value: 0.0 }, uIntensity: { value: spec.intensity } },
    vertexShader: ENERGY_RING_VERT,
    fragmentShader: SHOCKWAVE_GROUND_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });
  const disc = new THREE.Mesh(planeGeo, planeMat);
  disc.rotation.x = -Math.PI * 0.5;
  disc.position.y = 0.02;
  group.add(disc);

  const count = spec.count || 20;
  const shardGeo = new THREE.DodecahedronGeometry(0.09, 0);
  const shardMat = new THREE.MeshBasicMaterial({ color: c0, transparent: true, opacity: 0.9 });
  const shards = new THREE.InstancedMesh(shardGeo, shardMat, count);
  shards.frustumCulled = false;
  const items = Array.from({ length: count }, (_, i) => ({
    ang: (i / count) * Math.PI * 2 + (rand() - 0.5) * 0.25,
    speed: 1.0 + rand() * 1.15,
    jump: 0.55 + rand() * 0.85,
    spin: 2.5 + rand() * 4.0,
    scale: 0.55 + rand() * 0.75,
  }));
  group.add(shards);

  const dummy = new THREE.Object3D();
  const seek = (timeSeconds = 0) => {
    const phase = normalizedPhase(timeSeconds, spec.duration, spec.loop);
    planeMat.uniforms.uPhase.value = phase;
    const env = 1 - smoothstep(0.65, 1.0, phase);
    for (let i = 0; i < count; i++) {
      const it = items[i];
      const rad = 0.25 + phase * it.speed * 1.65;
      dummy.position.set(Math.cos(it.ang) * rad, Math.max(0, Math.sin(phase * Math.PI) * it.jump), Math.sin(it.ang) * rad);
      dummy.rotation.set(phase * it.spin, it.ang, phase * it.spin * 0.6);
      dummy.scale.setScalar(Math.max(0.001, it.scale * env));
      dummy.updateMatrix();
      shards.setMatrixAt(i, dummy.matrix);
    }
    shards.instanceMatrix.needsUpdate = true;
  };
  return {
    group,
    seek,
    dispose: () => {
      planeGeo.dispose(); planeMat.dispose(); shardGeo.dispose(); shardMat.dispose(); shards.dispose();
    },
  };
}

function buildVolumetricMist(spec) {
  const group = new THREE.Group();
  group.name = 'vfx_volumetric_mist';
  const layers = Math.max(4, Math.min(12, spec.count || 6));
  const c0 = new THREE.Color(spec.palette[0]);
  const c1 = new THREE.Color(spec.palette[1] || spec.palette[0]);
  const rand = mulberry32(spec.seed);

  const planeGeo = new THREE.PlaneGeometry(5.2, 5.2, 1, 1);
  const mats = [];
  const meshes = [];
  for (let i = 0; i < layers; i++) {
    const frac = i / Math.max(1, layers - 1);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uColorLow: { value: c0 },
        uColorHigh: { value: c1 },
        uPhase: { value: 0.0 },
        uLayerSeed: { value: rand() * 6.28318 },
        uOpacity: { value: (0.28 - frac * 0.14) * Math.min(1.6, spec.intensity) },
      },
      vertexShader: ENERGY_RING_VERT,
      fragmentShader: VOLUMETRIC_MIST_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const m = new THREE.Mesh(planeGeo, mat);
    m.rotation.x = -Math.PI * 0.5;
    m.position.y = 0.08 + frac * 1.35;
    m.userData = { baseY: m.position.y, driftX: (rand() - 0.5) * 0.5, driftZ: (rand() - 0.5) * 0.5 };
    group.add(m);
    mats.push(mat);
    meshes.push(m);
  }

  const seek = (timeSeconds = 0) => {
    const phase = normalizedPhase(timeSeconds, spec.duration, spec.loop);
    const wave = Math.sin(phase * Math.PI * 2);
    for (let i = 0; i < meshes.length; i++) {
      mats[i].uniforms.uPhase.value = phase;
      const m = meshes[i];
      m.position.x = m.userData.driftX * wave;
      m.position.z = m.userData.driftZ * Math.cos(phase * Math.PI * 2);
      m.position.y = m.userData.baseY + Math.sin(phase * Math.PI * 2 + i * 0.9) * 0.06;
    }
  };
  return { group, seek, dispose: () => { planeGeo.dispose(); for (const m of mats) m.dispose(); } };
}

/** 按统一声明式 VfxPresetSpec 创建确定性 3D 特效原语。 */
export function createVfxPrimitive(rawSpec = {}) {
  const spec = normalizeVfxSpec(rawSpec);
  const built =
    spec.kind === 'ember-spark'
      ? buildEmberSpark(spec)
      : spec.kind === 'frost-crystal'
        ? buildFrostCrystal(spec)
        : spec.kind === 'shockwave-ground'
          ? buildShockwaveGround(spec)
          : spec.kind === 'volumetric-mist'
            ? buildVolumetricMist(spec)
            : buildEnergyRing(spec);
  built.group.userData.soundCue = spec.soundCue;
  built.group.position.set(spec.position[0], spec.position[1], spec.position[2]);
  built.group.scale.setScalar(spec.scale);
  built.seek(0);
  return { group: built.group, kind: spec.kind, spec, soundCue: spec.soundCue, seek: built.seek, update: built.seek, reset: () => built.seek(0), dispose: built.dispose };
}

/** 将多条声明式 VfxPresetSpec 组合为统一确定性 3D 特效组。 */
export function createVfxRig(specs = []) {
  const group = new THREE.Group();
  group.name = 'vfx_rig';
  const children = (Array.isArray(specs) ? specs : []).map((s) => {
    const item = createVfxPrimitive(s);
    group.add(item.group);
    return item;
  });
  const seek = (timeSeconds = 0) => {
    for (const child of children) child.seek(timeSeconds);
  };
  return { group, items: children, seek, update: seek, reset: () => seek(0), dispose: () => { for (const child of children) child.dispose(); } };
}
