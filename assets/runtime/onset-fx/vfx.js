/**
 * onset-fx/vfx.js — 确定性 GPU 粒子 VFX 系统（纯 ESM，闭式 f(t) 求值，乱序 seek 零残留）。
 *
 * 支持 6 种内置预设：
 * - sparkles：星芒闪烁微光（InstancedMesh）
 * - sakura：飘落樱花瓣（InstancedMesh）
 * - speedlines：动漫速度线/流光条（InstancedMesh）
 * - data-cubes：悬浮数据方块（InstancedMesh）
 * - embers：上升暖色火星（Points）
 * - dust-motes：漂浮柔和尘埃光点（Points）
 */
import * as THREE from 'three';

export const VFX_PRESETS = ['sparkles', 'sakura', 'speedlines', 'data-cubes', 'embers', 'dust-motes'];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function wrap(value, min, max) {
  const span = max - min;
  if (span <= 0) return min;
  return ((((value - min) % span) + span) % span) + min;
}

function buildSakuraGeometry() {
  const shape = new THREE.Shape();
  shape.moveTo(0, -0.5);
  shape.bezierCurveTo(0.42, -0.25, 0.48, 0.25, 0.14, 0.5);
  shape.lineTo(0, 0.34);
  shape.lineTo(-0.14, 0.5);
  shape.bezierCurveTo(-0.48, 0.25, -0.42, -0.25, 0, -0.5);
  return new THREE.ShapeGeometry(shape, 5);
}

function buildSparkleGeometry() {
  const shape = new THREE.Shape();
  const rOut = 0.5;
  const rIn = 0.12;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const r = i % 2 === 0 ? rOut : rIn;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();
  return new THREE.ShapeGeometry(shape, 1);
}

const DEFAULT_PALETTES = {
  sparkles: ['#fff7cc', '#ffd166', '#93c5fd', '#ffffff'],
  sakura: ['#ffb3c6', '#ff8fab', '#ffe5ec', '#ffc2d1'],
  speedlines: ['#ffffff', '#93c5fd', '#fde68a'],
  'data-cubes': ['#2dd4bf', '#38bdf8', '#f59e0b', '#fb7185'],
  embers: ['#ff9f1c', '#ff5400', '#ffd166'],
  'dust-motes': ['#fef3c7', '#e0f2fe', '#ffffff'],
};

function createPointsEmitter(preset, { count, bounds, center, speed, size, colors, seed, opacity }) {
  const rand = mulberry32(seed);
  const items = new Array(count);
  const positions = new Float32Array(count * 3);
  const colArr = new Float32Array(count * 3);
  const sizes = new Float32Array(count);
  const palette = colors.map((c) => new THREE.Color(c));

  for (let i = 0; i < count; i++) {
    const c = palette[Math.floor(rand() * palette.length)];
    colArr[i * 3] = c.r;
    colArr[i * 3 + 1] = c.g;
    colArr[i * 3 + 2] = c.b;
    const s = size * (0.65 + rand() * 0.85);
    sizes[i] = s;
    items[i] = {
      x: (rand() - 0.5) * bounds[0],
      y: (rand() - 0.5) * bounds[1],
      z: (rand() - 0.5) * bounds[2],
      phase: rand() * Math.PI * 2,
      freq: 0.7 + rand() * 1.4,
      amp: 0.25 + rand() * 0.65,
      velY: (preset === 'embers' ? 1.4 : 0.28) * (0.65 + rand() * 0.85),
      baseSize: s,
    };
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
  geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uOpacity: { value: Number(opacity) },
    },
    vertexShader: /* glsl */ `
      attribute float aSize;
      varying vec3 vColor;
      void main() {
        vColor = color;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        float pSize = aSize * (280.0 / max(1.0, -mvPosition.z));
        gl_PointSize = clamp(pSize, 2.0, 26.0);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      varying vec3 vColor;
      void main() {
        vec2 uv = gl_PointCoord - 0.5;
        float d = length(uv);
        if (d > 0.5) discard;
        float alpha = (1.0 - smoothstep(0.08, 0.5, d)) * uOpacity;
        gl_FragColor = vec4(vColor, alpha);
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    vertexColors: true,
    blending: preset === 'embers' ? THREE.AdditiveBlending : THREE.NormalBlending,
  });

  const mesh = new THREE.Points(geometry, material);
  mesh.name = `vfx_${preset}`;
  mesh.frustumCulled = false;

  const update = (timeSeconds = 0) => {
    const t = Math.max(0, Number(timeSeconds) || 0) * speed;
    const halfY = bounds[1] * 0.5;
    const posAttr = geometry.getAttribute('position');
    const sizeAttr = geometry.getAttribute('aSize');

    for (let i = 0; i < count; i++) {
      const p = items[i];
      const y = wrap(p.y + t * p.velY, -halfY, halfY);
      const x = p.x + Math.sin(t * p.freq + p.phase) * p.amp;
      const z = p.z + Math.cos(t * p.freq * 0.83 + p.phase) * p.amp;
      posAttr.setXYZ(i, center[0] + x, center[1] + y, center[2] + z);
      const pulse = 0.72 + 0.28 * Math.sin(t * 2.4 * p.freq + p.phase);
      sizeAttr.setX(i, p.baseSize * pulse);
    }
    posAttr.needsUpdate = true;
    sizeAttr.needsUpdate = true;
  };

  update(0);
  return {
    mesh,
    preset,
    count,
    update,
    seek: update,
    reset: () => update(0),
    dispose: () => {
      geometry.dispose();
      material.dispose();
    },
  };
}

/**
 * 创建确定性粒子发射器：所有粒子位置与旋转均为时间 t 的纯闭式函数，乱序 seek 零漂移、零残留。
 */
export function createParticleEmitter({
  preset = 'sparkles',
  count = 48,
  bounds = [12, 8, 12],
  center = [0, 3, 0],
  speed = 1.0,
  size = 0.28,
  colors = null,
  seed = 42,
  opacity = 0.92,
} = {}) {
  const safePreset = VFX_PRESETS.includes(preset) ? preset : 'sparkles';
  const safeCount = Math.max(1, Math.round(count));
  const paletteHex = Array.isArray(colors) && colors.length > 0 ? colors : DEFAULT_PALETTES[safePreset];

  if (safePreset === 'embers' || safePreset === 'dust-motes') {
    return createPointsEmitter(safePreset, {
      count: safeCount,
      bounds,
      center,
      speed,
      size,
      colors: paletteHex,
      seed,
      opacity,
    });
  }

  let geometry;
  if (safePreset === 'sakura') geometry = buildSakuraGeometry();
  else if (safePreset === 'speedlines') geometry = new THREE.BoxGeometry(0.05, 0.05, 1.8);
  else if (safePreset === 'data-cubes') geometry = new THREE.BoxGeometry(1, 1, 1);
  else geometry = buildSparkleGeometry();

  const material = new THREE.MeshBasicMaterial({
    color: '#ffffff',
    side: THREE.DoubleSide,
    transparent: opacity < 1.0 || safePreset === 'speedlines' || safePreset === 'sparkles',
    opacity: Number(opacity),
    depthWrite: safePreset === 'data-cubes' || safePreset === 'sakura',
  });

  const mesh = new THREE.InstancedMesh(geometry, material, safeCount);
  mesh.name = `vfx_${safePreset}`;
  mesh.frustumCulled = false;

  const rand = mulberry32(seed);
  const palette = paletteHex.map((c) => new THREE.Color(c));
  const items = new Array(safeCount);
  for (let i = 0; i < safeCount; i++) {
    mesh.setColorAt(i, palette[Math.floor(rand() * palette.length)]);
    items[i] = {
      x: (rand() - 0.5) * bounds[0],
      y: (rand() - 0.5) * bounds[1],
      z: (rand() - 0.5) * bounds[2],
      phase: rand() * Math.PI * 2,
      freq: 0.75 + rand() * 1.35,
      spinX: (rand() - 0.5) * 3.0,
      spinY: (rand() - 0.5) * 3.2,
      spinZ: (rand() - 0.5) * 2.6,
      fall: 0.7 + rand() * 0.9,
      drift: 0.4 + rand() * 0.8,
      scale: size * (0.6 + rand() * 0.8),
    };
  }
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

  const dummy = new THREE.Object3D();

  const update = (timeSeconds = 0) => {
    const t = Math.max(0, Number(timeSeconds) || 0) * speed;
    const halfX = bounds[0] * 0.5;
    const halfY = bounds[1] * 0.5;
    const halfZ = bounds[2] * 0.5;

    for (let i = 0; i < safeCount; i++) {
      const p = items[i];
      if (safePreset === 'sakura') {
        const x = wrap(p.x + t * p.drift + Math.sin(t * p.freq + p.phase) * 0.6, -halfX, halfX);
        const y = wrap(p.y - t * p.fall, -halfY, halfY);
        const z = p.z + Math.cos(t * p.freq * 0.8 + p.phase) * 0.45;
        dummy.position.set(center[0] + x, center[1] + y, center[2] + z);
        dummy.rotation.set(p.phase + t * p.spinX, p.phase * 0.5 + t * p.spinY, t * p.spinZ);
        dummy.scale.setScalar(p.scale);
      } else if (safePreset === 'speedlines') {
        const z = wrap(p.z + t * (4.5 + p.fall * 3.2), -halfZ, halfZ);
        dummy.position.set(center[0] + p.x, center[1] + p.y, center[2] + z);
        dummy.rotation.set(0, 0, 0);
        const lenScale = 0.7 + 0.5 * Math.sin(t * 2.0 + p.phase);
        dummy.scale.set(p.scale, p.scale, p.scale * 2.2 * lenScale);
      } else if (safePreset === 'data-cubes') {
        const y = p.y + Math.sin(t * p.freq + p.phase) * 0.45;
        dummy.position.set(center[0] + p.x, center[1] + y, center[2] + p.z);
        dummy.rotation.set(t * p.spinX * 0.35 + p.phase, t * p.spinY * 0.45 + p.phase, 0);
        const pulse = 0.82 + 0.18 * Math.cos(t * p.freq * 1.5 + p.phase);
        dummy.scale.setScalar(p.scale * pulse);
      } else {
        // sparkles
        const y = p.y + Math.sin(t * p.freq + p.phase) * 0.35;
        const x = p.x + Math.cos(t * p.freq * 0.7 + p.phase) * 0.25;
        dummy.position.set(center[0] + x, center[1] + y, center[2] + p.z);
        dummy.rotation.set(0, t * p.spinY * 0.5 + p.phase, t * p.spinZ * 0.35);
        const twinkle = Math.max(0.08, 0.5 + 0.5 * Math.sin(t * (2.6 * p.freq) + p.phase));
        dummy.scale.setScalar(p.scale * twinkle);
      }
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  };

  update(0);
  return {
    mesh,
    preset: safePreset,
    count: safeCount,
    update,
    seek: update,
    reset: () => update(0),
    dispose: () => {
      mesh.dispose();
      geometry.dispose();
      material.dispose();
    },
  };
}
