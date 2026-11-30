/**
 * onset-fx/materials.js — 确定性 3D 程序化着色器与材质预设（纯 ESM，零外部时钟/随机）。
 *
 * 提供：
 * - createCelMaterial：3 阶赛璐璐色带着色 + 菲涅尔边缘光 + 可选阴影半调网点
 * - createOutlineMesh：反转法线描边壳（零额外 render pass）
 * - createLowPolyFacetMaterial：平直多边形面法线 + 顶点 AO + 边缘高光
 * - createDissolveMaterial：确定性 3D 噪声溶解着色器
 * - applyVertexAO：为几何体写入确定性顶点环境光遮蔽属性（aAo）
 */
import * as THREE from 'three';

function toColor(value, fallback) {
  return value instanceof THREE.Color ? value.clone() : new THREE.Color(value ?? fallback);
}

function toVec3(value, fallback) {
  if (value instanceof THREE.Vector3) return value.clone();
  if (Array.isArray(value) && value.length >= 3) return new THREE.Vector3(value[0], value[1], value[2]);
  return new THREE.Vector3(fallback[0], fallback[1], fallback[2]);
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 3 阶赛璐璐动漫着色材质：支持明/中/暗三阶色带、菲涅尔逆光边缘、镜面高光点与阴影区半调网点。
 */
export function createCelMaterial({
  color = '#ff7a90',
  midColor = null,
  shadowColor = null,
  rimColor = '#fff4d6',
  rimPower = 2.6,
  rimIntensity = 0.72,
  specularColor = '#ffffff',
  specularSize = 0.94,
  specularIntensity = 0.25,
  emissive = '#000000',
  emissiveIntensity = 0.0,
  lightDir = [0.62, 0.85, 0.45],
  bands = 3,
  halftone = false,
  halftoneScale = 6.5,
  halftoneOpacity = 0.22,
  halftoneColor = '#1c1830',
  opacity = 1.0,
  doubleSide = false,
} = {}) {
  const base = toColor(color, '#ff7a90');
  const mid = midColor
    ? toColor(midColor, '#d45a73')
    : base.clone().lerp(new THREE.Color('#3a2c54'), 0.26);
  const shadow = shadowColor
    ? toColor(shadowColor, '#5a3d6e')
    : base.clone().lerp(new THREE.Color('#221a3b'), 0.56);
  const dir = toVec3(lightDir, [0.62, 0.85, 0.45]).normalize();

  const uniforms = {
    uColor: { value: base },
    uMidColor: { value: mid },
    uShadowColor: { value: shadow },
    uRimColor: { value: toColor(rimColor, '#fff4d6') },
    uRimPower: { value: Number(rimPower) },
    uRimIntensity: { value: Number(rimIntensity) },
    uSpecColor: { value: toColor(specularColor, '#ffffff') },
    uSpecThreshold: { value: Number(specularSize) },
    uSpecIntensity: { value: Number(specularIntensity) },
    uEmissive: { value: toColor(emissive, '#000000') },
    uEmissiveIntensity: { value: Number(emissiveIntensity) },
    uLightDir: { value: dir },
    uBands: { value: Math.max(2, Math.min(4, Math.round(bands))) },
    uHalftone: { value: halftone ? 1.0 : 0.0 },
    uHalftoneScale: { value: Number(halftoneScale) },
    uHalftoneOpacity: { value: Number(halftoneOpacity) },
    uHalftoneColor: { value: toColor(halftoneColor, '#1c1830') },
    uOpacity: { value: Number(opacity) },
    uTime: { value: 0.0 },
  };

  const vertexShader = /* glsl */ `
    varying vec3 vViewNormal;
    varying vec3 vViewPos;
    void main() {
      vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
      vViewPos = mvPos.xyz;
      vViewNormal = normalize(normalMatrix * normal);
      gl_Position = projectionMatrix * mvPos;
    }
  `;

  const fragmentShader = /* glsl */ `
    uniform vec3 uColor;
    uniform vec3 uMidColor;
    uniform vec3 uShadowColor;
    uniform vec3 uRimColor;
    uniform float uRimPower;
    uniform float uRimIntensity;
    uniform vec3 uSpecColor;
    uniform float uSpecThreshold;
    uniform float uSpecIntensity;
    uniform vec3 uEmissive;
    uniform float uEmissiveIntensity;
    uniform vec3 uLightDir;
    uniform float uBands;
    uniform float uHalftone;
    uniform float uHalftoneScale;
    uniform float uHalftoneOpacity;
    uniform vec3 uHalftoneColor;
    uniform float uOpacity;
    varying vec3 vViewNormal;
    varying vec3 vViewPos;

    void main() {
      vec3 N = normalize(vViewNormal);
      vec3 L = normalize(mat3(viewMatrix) * uLightDir);
      vec3 V = normalize(-vViewPos);
      float ndl = dot(N, L) * 0.5 + 0.5;

      vec3 col;
      if (uBands <= 2.5) {
        float t = smoothstep(0.46, 0.50, ndl);
        col = mix(uShadowColor, uColor, t);
      } else {
        float t1 = smoothstep(0.35, 0.39, ndl);
        float t2 = smoothstep(0.65, 0.69, ndl);
        col = mix(uShadowColor, uMidColor, t1);
        col = mix(col, uColor, t2);
      }

      if (uHalftone > 0.5 && ndl < 0.54) {
        vec2 cell = fract(gl_FragCoord.xy / max(2.0, uHalftoneScale)) - 0.5;
        float dist = length(cell);
        float radius = clamp((0.54 - ndl) * 0.85, 0.0, 0.42);
        float dotMask = 1.0 - smoothstep(radius - 0.05, radius + 0.05, dist);
        col = mix(col, uHalftoneColor, dotMask * uHalftoneOpacity);
      }

      vec3 H = normalize(L + V);
      float spec = smoothstep(uSpecThreshold - 0.015, uSpecThreshold + 0.015, max(dot(N, H), 0.0));
      col += uSpecColor * spec * uSpecIntensity;

      float fresnel = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), uRimPower);
      float rimGate = smoothstep(0.28, 0.65, ndl);
      float rimBand = smoothstep(0.36, 0.54, fresnel) * rimGate;
      col += uRimColor * rimBand * uRimIntensity;

      col += uEmissive * uEmissiveIntensity;
      gl_FragColor = vec4(col, uOpacity);
      #include <colorspace_fragment>
    }
  `;

  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
    transparent: opacity < 1.0,
    side: doubleSide ? THREE.DoubleSide : THREE.FrontSide,
  });
  mat.setLightDirection = (v) => {
    uniforms.uLightDir.value.copy(toVec3(v, [0.62, 0.85, 0.45])).normalize();
  };
  mat.setTime = (t) => {
    uniforms.uTime.value = Number(t) || 0;
  };
  return mat;
}

/**
 * 反转法线描边壳（Inverted-Hull Outline）：零额外 render pass，支持 Mesh 或 Group。
 */
export function createOutlineMesh(
  source,
  { color = '#1b182e', thickness = 0.04, opacity = 1.0, distanceScale = 0.0 } = {},
) {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: toColor(color, '#1b182e') },
      uThickness: { value: Number(thickness) },
      uOpacity: { value: Number(opacity) },
      uDistanceScale: { value: Number(distanceScale) },
    },
    vertexShader: /* glsl */ `
      uniform float uThickness;
      uniform float uDistanceScale;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        float dist = length(cameraPosition - worldPos.xyz);
        float ext = uThickness * (1.0 + dist * uDistanceScale);
        vec3 displaced = position + normalize(normal) * ext;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      void main() {
        gl_FragColor = vec4(uColor, uOpacity);
        #include <colorspace_fragment>
      }
    `,
    side: THREE.BackSide,
    transparent: opacity < 1.0,
    depthWrite: true,
  });

  if (source && source.isMesh) {
    const outline = new THREE.Mesh(source.geometry, mat);
    outline.name = `${source.name || 'mesh'}_outline`;
    outline.renderOrder = -1;
    return outline;
  }

  const group = new THREE.Group();
  group.name = `${(source && source.name) || 'group'}_outline`;
  if (source && typeof source.traverse === 'function') {
    if (typeof source.updateMatrixWorld === 'function') source.updateMatrixWorld(true);
    const invRoot = new THREE.Matrix4().copy(source.matrixWorld).invert();
    const relMatrix = new THREE.Matrix4();
    source.traverse((child) => {
      if (!child.isMesh || !child.geometry) return;
      const shell = new THREE.Mesh(child.geometry, mat);
      relMatrix.multiplyMatrices(invRoot, child.matrixWorld);
      relMatrix.decompose(shell.position, shell.quaternion, shell.scale);
      shell.renderOrder = -1;
      group.add(shell);
    });
  }
  return group;
}

/**
 * 为 BufferGeometry 写入确定性顶点 AO 属性（aAo），基于高度梯度、法线朝向与固定种子微起伏。
 */
export function applyVertexAO(
  geometry,
  { minAO = 0.48, maxAO = 1.0, heightWeight = 0.55, upWeight = 0.35, jitter = 0.06, seed = 17 } = {},
) {
  const pos = geometry.getAttribute('position');
  if (!pos) return geometry;
  if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
  const norm = geometry.getAttribute('normal');
  geometry.computeBoundingBox();
  const bb = geometry.boundingBox;
  const minY = bb ? bb.min.y : 0;
  const spanY = bb ? Math.max(1e-5, bb.max.y - bb.min.y) : 1;
  const rand = mulberry32(seed);
  const ao = new Float32Array(pos.count);

  for (let i = 0; i < pos.count; i++) {
    const h = THREE.MathUtils.clamp((pos.getY(i) - minY) / spanY, 0, 1);
    const up = norm ? THREE.MathUtils.clamp(norm.getY(i) * 0.5 + 0.5, 0, 1) : 0.7;
    const raw = heightWeight * h + upWeight * up + (1 - heightWeight - upWeight) * 0.8 + (rand() - 0.5) * jitter;
    ao[i] = THREE.MathUtils.lerp(minAO, maxAO, THREE.MathUtils.clamp(raw, 0, 1));
  }
  geometry.setAttribute('aAo', new THREE.BufferAttribute(ao, 1));
  return geometry;
}

/**
 * 等距低多边形平直着色材质：利用屏幕偏导求锐利面法线 + 顶点 AO + 三点灯光 + 棱边微高光。
 */
export function createLowPolyFacetMaterial({
  color = '#2dd4bf',
  aoColor = '#0c1626',
  aoStrength = 0.55,
  edgeColor = '#e2f8ff',
  edgeIntensity = 0.28,
  keyLightDir = [0.65, 0.88, 0.45],
  keyColor = '#fff3de',
  fillColor = '#5b86c5',
  skyColor = '#93c5fd',
  emissive = '#000000',
  emissiveIntensity = 0.0,
  opacity = 1.0,
} = {}) {
  const uniforms = {
    uColor: { value: toColor(color, '#2dd4bf') },
    uAoColor: { value: toColor(aoColor, '#0c1626') },
    uAoStrength: { value: Number(aoStrength) },
    uEdgeColor: { value: toColor(edgeColor, '#e2f8ff') },
    uEdgeIntensity: { value: Number(edgeIntensity) },
    uKeyDir: { value: toVec3(keyLightDir, [0.65, 0.88, 0.45]).normalize() },
    uKeyColor: { value: toColor(keyColor, '#fff3de') },
    uFillColor: { value: toColor(fillColor, '#5b86c5') },
    uSkyColor: { value: toColor(skyColor, '#93c5fd') },
    uEmissive: { value: toColor(emissive, '#000000') },
    uEmissiveIntensity: { value: Number(emissiveIntensity) },
    uOpacity: { value: Number(opacity) },
  };

  return new THREE.ShaderMaterial({
    uniforms,
    defaultAttributeValues: { aAo: [1] },
    vertexShader: /* glsl */ `
      attribute float aAo;
      varying vec3 vWorldPos;
      varying float vAo;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vAo = aAo;
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform vec3 uAoColor;
      uniform float uAoStrength;
      uniform vec3 uEdgeColor;
      uniform float uEdgeIntensity;
      uniform vec3 uKeyDir;
      uniform vec3 uKeyColor;
      uniform vec3 uFillColor;
      uniform vec3 uSkyColor;
      uniform vec3 uEmissive;
      uniform float uEmissiveIntensity;
      uniform float uOpacity;
      varying vec3 vWorldPos;
      varying float vAo;

      void main() {
        vec3 dx = dFdx(vWorldPos);
        vec3 dy = dFdy(vWorldPos);
        vec3 N = normalize(cross(dx, dy));
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uKeyDir);
        vec3 L2 = normalize(vec3(-uKeyDir.x, 0.35, -uKeyDir.z));

        float key = max(dot(N, L), 0.0);
        float fill = max(dot(N, L2), 0.0) * 0.42;
        float hemi = clamp(N.y * 0.5 + 0.5, 0.0, 1.0) * 0.34;
        vec3 light = uKeyColor * (0.34 + key * 0.86) + uFillColor * fill + uSkyColor * hemi;

        vec3 lit = uColor * light;
        float aoMask = clamp(1.0 - vAo, 0.0, 1.0) * uAoStrength;
        lit = mix(lit, uAoColor, aoMask);

        float edge = pow(1.0 - clamp(abs(dot(N, V)), 0.0, 1.0), 2.4);
        lit += uEdgeColor * edge * uEdgeIntensity;
        lit += uEmissive * uEmissiveIntensity;

        gl_FragColor = vec4(lit, uOpacity);
        #include <colorspace_fragment>
      }
    `,
    transparent: opacity < 1.0,
  });
}

/**
 * 确定性 3D 噪声溶解材质：外部传 progress（0..1）即可控制网格从无到有/消散及发光灼烧边缘。
 */
export function createDissolveMaterial({
  color = '#38bdf8',
  edgeColor = '#fbbf24',
  progress = 0.0,
  edgeWidth = 0.08,
  noiseScale = 2.6,
  seed = 1.0,
  lightDir = [0.6, 0.85, 0.45],
} = {}) {
  const uniforms = {
    uColor: { value: toColor(color, '#38bdf8') },
    uEdgeColor: { value: toColor(edgeColor, '#fbbf24') },
    uProgress: { value: Number(progress) },
    uEdgeWidth: { value: Number(edgeWidth) },
    uNoiseScale: { value: Number(noiseScale) },
    uSeed: { value: Number(seed) },
    uLightDir: { value: toVec3(lightDir, [0.6, 0.85, 0.45]).normalize() },
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      varying vec3 vLocalPos;
      varying vec3 vViewNormal;
      void main() {
        vLocalPos = position;
        vViewNormal = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform vec3 uEdgeColor;
      uniform float uProgress;
      uniform float uEdgeWidth;
      uniform float uNoiseScale;
      uniform float uSeed;
      uniform vec3 uLightDir;
      varying vec3 vLocalPos;
      varying vec3 vViewNormal;

      float hash3(vec3 p) {
        p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
        p *= 17.0;
        return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
      }

      float noise3(vec3 x) {
        vec3 i = floor(x);
        vec3 f = fract(x);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(mix(hash3(i + vec3(0,0,0)), hash3(i + vec3(1,0,0)), f.x),
              mix(hash3(i + vec3(0,1,0)), hash3(i + vec3(1,1,0)), f.x), f.y),
          mix(mix(hash3(i + vec3(0,0,1)), hash3(i + vec3(1,0,1)), f.x),
              mix(hash3(i + vec3(0,1,1)), hash3(i + vec3(1,1,1)), f.x), f.y), f.z
        );
      }

      void main() {
        vec3 p = vLocalPos * uNoiseScale + vec3(uSeed * 3.17, uSeed * 1.93, uSeed * 2.41);
        float n = noise3(p) * 0.65 + noise3(p * 2.13) * 0.35;
        if (n < uProgress) discard;
        float edge = 1.0 - smoothstep(uProgress, uProgress + uEdgeWidth, n);
        vec3 L = normalize(mat3(viewMatrix) * uLightDir);
        float ndl = max(dot(normalize(vViewNormal), L), 0.0);
        vec3 lit = uColor * (0.42 + ndl * 0.72);
        vec3 col = mix(lit, uEdgeColor * 1.35, edge);
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }
    `,
    side: THREE.DoubleSide,
  });

  mat.setProgress = (p) => {
    uniforms.uProgress.value = THREE.MathUtils.clamp(Number(p) || 0, 0, 1);
  };
  return mat;
}
