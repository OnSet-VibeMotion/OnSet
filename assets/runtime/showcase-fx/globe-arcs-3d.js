/**
 * showcase-fx/globe-arcs-3d.js — Three.js Offline 3D Globe & Animated Flight Arcs.
 * Uses OnSet's single shared three.module.js. Procedural offline continents/graticule/atmosphere
 * with zero external texture downloads, great-circle Bezier flight arcs & pulsing city pins.
 */
import * as THREE from 'three';
import {
  clamp,
  createPRNG,
  easeInOutCubic,
  easeOutCubic,
  get2DContext,
  lerp,
  mountCanvas,
  normalizeTime,
  resolveSize,
} from './common.js';

const DEFAULT_ARCS = [
  { from: [31.23, 121.47], to: [37.77, -122.42], color: '#38bdf8', start: 0.15, duration: 1.6 },
  { from: [35.68, 139.69], to: [51.51, -0.13], color: '#a78bfa', start: 0.45, duration: 1.7 },
  { from: [1.35, 103.82], to: [-33.87, 151.21], color: '#34d399', start: 0.75, duration: 1.4 },
  { from: [40.71, -74.01], to: [48.86, 2.35], color: '#fbbf24', start: 1.0, duration: 1.45 },
  { from: [22.32, 114.17], to: [25.2, 55.27], color: '#fb7185', start: 1.25, duration: 1.5 },
];

// Stylized continental landmass blobs in [lonDeg, latDeg, rxDeg, ryDeg, tiltRad]
const CONTINENT_BLOBS = [
  [-102, 42, 28, 18, -0.2],
  [-88, 22, 14, 10, 0.3],
  [-60, -16, 15, 22, 0.25],
  [14, 50, 22, 12, -0.1],
  [22, 5, 19, 25, 0.08],
  [82, 46, 42, 20, -0.05],
  [106, 24, 20, 14, 0.2],
  [135, -24, 15, 11, -0.15],
  [139, 36, 5, 7, 0.5],
  [-42, 72, 14, 7, -0.1],
];

const ATMO_VERT = `
varying vec3 vNormal;
varying vec3 vViewPos;
void main() {
  vNormal = normalize(normalMatrix * normal);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vViewPos = -mv.xyz;
  gl_Position = projectionMatrix * mv;
}
`;

const ATMO_FRAG = `
precision highp float;
varying vec3 vNormal;
varying vec3 vViewPos;
uniform vec3 uColor;
uniform float uOpacity;
void main() {
  float ndotv = clamp(dot(normalize(vNormal), normalize(vViewPos)), 0.0, 1.0);
  float rim = pow(1.0 - ndotv, 2.8);
  gl_FragColor = vec4(uColor, rim * uOpacity);
}
`;

function latLonToVec3(T, latDeg, lonDeg, radius) {
  const phi = T.MathUtils.degToRad(90 - latDeg);
  const theta = T.MathUtils.degToRad(lonDeg + 180);
  return new T.Vector3(
    -radius * Math.sin(phi) * Math.cos(theta),
    radius * Math.cos(phi),
    radius * Math.sin(phi) * Math.sin(theta),
  );
}

function buildProceduralGlobeTexture(T, seed = 77) {
  const w = 1024;
  const h = 512;
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = get2DContext(cv);
  const rand = createPRNG(seed);

  const ocean = ctx.createLinearGradient(0, 0, 0, h);
  ocean.addColorStop(0, '#09192f');
  ocean.addColorStop(0.5, '#0b1526');
  ocean.addColorStop(1, '#081426');
  ctx.fillStyle = ocean;
  ctx.fillRect(0, 0, w, h);

  // Subtle lat/lon graticule lines
  ctx.strokeStyle = 'rgba(56,189,248,0.14)';
  ctx.lineWidth = 1;
  for (let lon = -180; lon <= 180; lon += 20) {
    const x = ((lon + 180) / 360) * w;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let lat = -75; lat <= 75; lat += 15) {
    const y = ((90 - lat) / 180) * h;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  // Stylized procedural continents with layered islands & coastline rim
  for (const [lon, lat, rx, ry, tilt] of CONTINENT_BLOBS) {
    const cx = ((lon + 180) / 360) * w;
    const cy = ((90 - lat) / 180) * h;
    const prx = (rx / 360) * w;
    const pry = (ry / 180) * h;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(tilt);
    ctx.fillStyle = '#172b47';
    ctx.strokeStyle = 'rgba(56,189,248,0.42)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(0, 0, prx, pry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Sub-lobes for organic coastline silhouette
    for (let j = 0; j < 7; j++) {
      const ang = (j / 7) * Math.PI * 2 + rand() * 0.6;
      const dist = 0.42 + rand() * 0.45;
      const sx = Math.cos(ang) * prx * dist;
      const sy = Math.sin(ang) * pry * dist;
      ctx.beginPath();
      ctx.ellipse(sx, sy, prx * (0.28 + rand() * 0.2), pry * (0.28 + rand() * 0.2), rand(), 0, Math.PI * 2);
      ctx.fill();
    }
    // Procedural city-light stipples on landmass
    for (let k = 0; k < 24; k++) {
      const a = rand() * Math.PI * 2;
      const d = Math.sqrt(rand()) * 0.82;
      const lx = Math.cos(a) * prx * d;
      const ly = Math.sin(a) * pry * d;
      ctx.fillStyle = rand() > 0.35 ? 'rgba(125,211,252,0.55)' : 'rgba(251,191,36,0.65)';
      ctx.beginPath();
      ctx.arc(lx, ly, 1.3 + rand() * 1.4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  const tex = new T.CanvasTexture(cv);
  tex.colorSpace = T.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createGlobeArcs3D(container, config = {}) {
  const T = config.THREE || THREE;
  let { width, height, fps } = resolveSize(container, config);
  const { canvas, owned } = mountCanvas(container, width, height, config.canvas || null);
  const rand = createPRNG(config.seed ?? 77);

  const renderer = new T.WebGLRenderer({
    canvas,
    antialias: true,
    preserveDrawingBuffer: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  renderer.outputColorSpace = T.SRGBColorSpace;

  const scene = new T.Scene();
  scene.background = new T.Color(config.background || '#050914');

  const portrait = height > width;
  const camera = new T.PerspectiveCamera(portrait ? 46 : 36, width / height, 0.1, 100);
  const camDist = config.cameraDistance ?? (portrait ? 5.6 : 4.2);
  camera.position.set(0, 0.85, camDist);
  camera.lookAt(0, 0, 0);

  scene.add(new T.AmbientLight('#8fb7e8', 0.9));
  const keyLight = new T.DirectionalLight('#f0f9ff', 1.45);
  keyLight.position.set(4.5, 3.2, 5.0);
  scene.add(keyLight);
  const rimLight = new T.DirectionalLight('#38bdf8', 0.85);
  rimLight.position.set(-4.0, -1.5, -3.0);
  scene.add(rimLight);

  // Deterministic starfield backdrop
  const starCount = config.starCount ?? 360;
  const starPositions = new Float32Array(starCount * 3);
  for (let i = 0; i < starCount; i++) {
    const r = 14 + rand() * 18;
    const th = rand() * Math.PI * 2;
    const ph = Math.acos(2 * rand() - 1);
    starPositions[i * 3] = r * Math.sin(ph) * Math.cos(th);
    starPositions[i * 3 + 1] = r * Math.cos(ph);
    starPositions[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
  }
  const starGeo = new T.BufferGeometry();
  starGeo.setAttribute('position', new T.BufferAttribute(starPositions, 3));
  const starMat = new T.PointsMaterial({ color: '#bae6fd', size: 0.09, transparent: true, opacity: 0.72 });
  scene.add(new T.Points(starGeo, starMat));

  const globeGroup = new T.Group();
  scene.add(globeGroup);

  const radius = config.radius ?? 1.35;
  const globeTex = buildProceduralGlobeTexture(T, config.seed ?? 77);
  const globeGeo = new T.SphereGeometry(radius, 64, 48);
  const globeMat = new T.MeshStandardMaterial({
    map: globeTex,
    roughness: 0.62,
    metalness: 0.18,
  });
  const globeMesh = new T.Mesh(globeGeo, globeMat);
  globeGroup.add(globeMesh);

  // Outer atmosphere Fresnel rim
  const atmoGeo = new T.SphereGeometry(radius * 1.075, 48, 36);
  const atmoMat = new T.ShaderMaterial({
    vertexShader: ATMO_VERT,
    fragmentShader: ATMO_FRAG,
    uniforms: {
      uColor: { value: new T.Color(config.atmosphereColor || '#38bdf8') },
      uOpacity: { value: config.atmosphereOpacity ?? 0.85 },
    },
    transparent: true,
    depthWrite: false,
    blending: T.AdditiveBlending,
  });
  globeGroup.add(new T.Mesh(atmoGeo, atmoMat));

  // Build flight arcs and pulsing city pins
  const arcsConfig = Array.isArray(config.arcs) && config.arcs.length > 0 ? config.arcs : DEFAULT_ARCS;
  const arcItems = [];
  const pinItems = [];
  const seenPins = new Set();
  const segments = 64;

  const addPin = (lat, lon, color, start) => {
    const key = `${lat.toFixed(1)},${lon.toFixed(1)}`;
    if (seenPins.has(key)) return;
    seenPins.add(key);
    const pos = latLonToVec3(T, lat, lon, radius * 1.008);
    const dotGeo = new T.SphereGeometry(0.026, 12, 12);
    const dotMat = new T.MeshBasicMaterial({ color });
    const dot = new T.Mesh(dotGeo, dotMat);
    dot.position.copy(pos);
    globeGroup.add(dot);

    const ringGeo = new T.RingGeometry(0.032, 0.052, 24);
    const ringMat = new T.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.85,
      side: T.DoubleSide,
      depthWrite: false,
    });
    const ring = new T.Mesh(ringGeo, ringMat);
    ring.position.copy(pos.clone().multiplyScalar(1.004));
    ring.lookAt(pos.clone().multiplyScalar(2));
    globeGroup.add(ring);
    pinItems.push({ ring, ringMat, start });
  };

  for (const arc of arcsConfig) {
    const p0 = latLonToVec3(T, arc.from[0], arc.from[1], radius * 1.006);
    const p2 = latLonToVec3(T, arc.to[0], arc.to[1], radius * 1.006);
    const chord = p0.distanceTo(p2);
    const mid = p0.clone().add(p2).multiplyScalar(0.5);
    const lift = radius + clamp(chord * 0.34, 0.25, 0.95);
    mid.normalize().multiplyScalar(lift);
    const curve = new T.QuadraticBezierCurve3(p0, mid, p2);
    const pts = curve.getPoints(segments);
    const lineGeo = new T.BufferGeometry().setFromPoints(pts);
    lineGeo.setDrawRange(0, 0);
    const color = arc.color || '#38bdf8';
    const lineMat = new T.LineBasicMaterial({ color, transparent: true, opacity: 0.92 });
    const line = new T.Line(lineGeo, lineMat);
    globeGroup.add(line);

    const headGeo = new T.SphereGeometry(0.034, 14, 14);
    const headMat = new T.MeshBasicMaterial({ color: '#ffffff' });
    const head = new T.Mesh(headGeo, headMat);
    head.visible = false;
    globeGroup.add(head);

    addPin(arc.from[0], arc.from[1], color, arc.start ?? 0);
    addPin(arc.to[0], arc.to[1], color, (arc.start ?? 0) + (arc.duration ?? 1.5) * 0.75);
    arcItems.push({
      curve,
      lineGeo,
      head,
      start: arc.start ?? 0,
      duration: Math.max(0.2, arc.duration ?? 1.5),
    });
  }

  function render(tInput) {
    const t = normalizeTime(tInput, fps);
    const spinSpeed = config.spinSpeed ?? 0.24;
    const baseYaw = config.startYaw ?? -1.95;
    globeGroup.rotation.y = baseYaw + t * spinSpeed;
    globeGroup.rotation.x = config.tiltX ?? 0.26;

    for (const item of arcItems) {
      const p = clamp((t - item.start) / item.duration, 0, 1);
      const ep = easeInOutCubic(p);
      const count = Math.round(ep * (segments + 1));
      item.lineGeo.setDrawRange(0, count);
      if (ep > 0.01 && ep < 0.995) {
        item.head.visible = true;
        item.head.position.copy(item.curve.getPoint(ep));
      } else {
        item.head.visible = false;
      }
    }

    for (const pin of pinItems) {
      const local = Math.max(0, t - pin.start);
      const pulse = (local * 1.15) % 1;
      const scale = lerp(0.85, 2.35, easeOutCubic(pulse));
      pin.ring.scale.set(scale, scale, 1);
      pin.ringMat.opacity = (1 - pulse) * 0.85;
    }

    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    renderer.render(scene, camera);
    const gl = renderer.getContext();
    if (gl && typeof gl.flush === 'function') gl.flush();
    return { time: t, rotationY: globeGroup.rotation.y, arcCount: arcItems.length };
  }

  function resize(w, h) {
    width = Math.max(64, Math.round(w));
    height = Math.max(64, Math.round(h));
    const isPort = height > width;
    camera.fov = isPort ? 46 : 36;
    camera.aspect = width / height;
    camera.position.z = config.cameraDistance ?? (isPort ? 5.6 : 4.2);
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
  }

  function dispose() {
    globeTex.dispose();
    globeGeo.dispose();
    globeMat.dispose();
    atmoGeo.dispose();
    atmoMat.dispose();
    starGeo.dispose();
    starMat.dispose();
    renderer.dispose();
    if (owned && canvas.parentNode) canvas.parentNode.removeChild(canvas);
  }

  return { canvas, scene, camera, renderer, globeGroup, render, resize, dispose };
}
