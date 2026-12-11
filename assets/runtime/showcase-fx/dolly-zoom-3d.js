/**
 * showcase-fx/dolly-zoom-3d.js — 2D->3D Telephoto Dolly-Zoom Perspective Illusion.
 * Uses OnSet's single shared three.module.js. Maintains constant hero apparent size
 * (d * tan(fov / 2) = const) while stretching flat illustrated planes into deep 3D space.
 */
import * as THREE from 'three';
import {
  clamp,
  drawRoundedRect,
  easeInOutCubic,
  get2DContext,
  lerp,
  mountCanvas,
  normalizeTime,
  resolveSize,
  SYSTEM_MONO,
  SYSTEM_SANS,
} from './common.js';

const DEFAULT_LAYERS = [
  { z: -7.5, width: 11.5, height: 6.5, label: 'BACKGROUND HORIZON', sub: 'Z = -7.5', bg: '#0f172a', accent: '#6366f1' },
  { z: -3.8, width: 7.4, height: 4.3, label: 'MIDGROUND CONTEXT', sub: 'Z = -3.8', bg: '#132238', accent: '#38bdf8' },
  { z: 0.0, width: 4.2, height: 2.5, label: 'LOCKED HERO PLANE', sub: 'd × tan(fov/2) = const', bg: '#1e1b4b', accent: '#fbbf24', hero: true },
  { z: 2.2, width: 1.9, height: 1.15, x: -2.4, y: -1.1, label: 'FG CALLOUT', sub: 'Z = +2.2', bg: '#18262e', accent: '#34d399' },
  { z: 2.4, width: 1.9, height: 1.15, x: 2.4, y: 1.05, label: 'PARALLAX TAG', sub: 'Z = +2.4', bg: '#281829', accent: '#fb7185' },
];

function buildLayerTexture(T, layer) {
  const cv = document.createElement('canvas');
  cv.width = 768;
  cv.height = Math.round((768 * (layer.height || 3)) / Math.max(0.5, layer.width || 4));
  const ctx = get2DContext(cv);
  const w = cv.width;
  const h = cv.height;

  ctx.clearRect(0, 0, w, h);
  drawRoundedRect(ctx, 10, 10, w - 20, h - 20, 26);
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, layer.bg || '#141d31');
  g.addColorStop(1, '#090d16');
  ctx.fillStyle = g;
  ctx.fill();

  ctx.strokeStyle = layer.accent || '#38bdf8';
  ctx.lineWidth = layer.hero ? 7 : 4;
  ctx.stroke();

  // Subtle architectural grid lines inside card
  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  ctx.lineWidth = 1.5;
  for (let gx = 64; gx < w - 20; gx += 64) {
    ctx.beginPath();
    ctx.moveTo(gx, 14);
    ctx.lineTo(gx, h - 14);
    ctx.stroke();
  }

  ctx.fillStyle = '#f8fafc';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `800 ${Math.round(Math.min(w, h) * (layer.hero ? 0.145 : 0.125))}px ${SYSTEM_SANS}`;
  ctx.fillText(layer.label || 'LAYER', w * 0.5, h * 0.44);

  if (layer.sub) {
    ctx.fillStyle = layer.accent || '#38bdf8';
    ctx.font = `600 ${Math.round(Math.min(w, h) * 0.075)}px ${SYSTEM_MONO}`;
    ctx.fillText(layer.sub, w * 0.5, h * 0.68);
  }

  const tex = new T.CanvasTexture(cv);
  tex.colorSpace = T.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createDollyZoom3D(container, config = {}) {
  const T = config.THREE || THREE;
  let { width, height, fps } = resolveSize(container, config);
  const { canvas, owned } = mountCanvas(container, width, height, config.canvas || null);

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
  scene.background = new T.Color(config.background || '#060a14');
  scene.fog = new T.Fog(config.background || '#060a14', 10, 48);

  const portrait = height > width;
  const startFov = config.startFov ?? 14;
  const endFov = config.endFov ?? (portrait ? 74 : 66);
  const heroHalfHeight = config.heroHalfHeight ?? (portrait ? 3.8 : 2.35);

  const camera = new T.PerspectiveCamera(startFov, width / height, 0.1, 140);
  const grid = new T.GridHelper(32, 32, '#334155', '#1e293b');
  grid.position.y = -3.1;
  scene.add(grid);

  const layersConfig = Array.isArray(config.layers) && config.layers.length > 0 ? config.layers : DEFAULT_LAYERS;
  const textures = [];
  const geometries = [];
  const materials = [];
  const layerMeshes = [];

  for (const layer of layersConfig) {
    const tex = layer.source ? new T.CanvasTexture(layer.source) : buildLayerTexture(T, layer);
    tex.colorSpace = T.SRGBColorSpace;
    textures.push(tex);
    const geo = new T.PlaneGeometry(layer.width ?? 4, layer.height ?? 2.4);
    geometries.push(geo);
    const mat = new T.MeshBasicMaterial({ map: tex, transparent: true, side: T.DoubleSide });
    materials.push(mat);
    const mesh = new T.Mesh(geo, mat);
    mesh.position.set(layer.x ?? 0, layer.y ?? 0, layer.z ?? 0);
    scene.add(mesh);
    layerMeshes.push({ mesh, cfg: layer });
  }

  function render(tInput) {
    const t = normalizeTime(tInput, fps);
    const start = config.startTime ?? 0.15;
    const duration = Math.max(0.2, config.duration ?? 2.8);
    const p = easeInOutCubic(clamp((t - start) / duration, 0, 1));

    // Exact Hitchcock / Vertigo frustum invariant: d * tan(fov / 2) === heroHalfHeight
    const fov = lerp(startFov, endFov, p);
    const halfRad = T.MathUtils.degToRad(fov * 0.5);
    const distance = heroHalfHeight / Math.tan(halfRad);

    // Optional subtle orbit tilt once 3D space opens up
    const yaw = (config.revealYaw ?? 0.22) * p;
    const pitch = (config.revealPitch ?? 0.08) * p;
    camera.fov = fov;
    camera.position.set(Math.sin(yaw) * distance, Math.sin(pitch) * distance, Math.cos(yaw) * distance);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();

    // Gently float non-hero accent tags with deterministic phase
    for (let i = 0; i < layerMeshes.length; i++) {
      const { mesh, cfg } = layerMeshes[i];
      if (!cfg.hero && (cfg.z ?? 0) > 0) {
        mesh.position.y = (cfg.y ?? 0) + Math.sin(t * 2.1 + i * 1.4) * 0.08 * p;
      }
    }

    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    renderer.render(scene, camera);
    const gl = renderer.getContext();
    if (gl && typeof gl.flush === 'function') gl.flush();

    return {
      time: t,
      progress: p,
      fov,
      distance,
      frustumHalfHeight: distance * Math.tan(halfRad),
    };
  }

  function resize(w, h) {
    width = Math.max(64, Math.round(w));
    height = Math.max(64, Math.round(h));
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
  }

  function dispose() {
    for (const tex of textures) tex.dispose();
    for (const geo of geometries) geo.dispose();
    for (const mat of materials) mat.dispose();
    renderer.dispose();
    if (owned && canvas.parentNode) canvas.parentNode.removeChild(canvas);
  }

  return { canvas, scene, camera, renderer, render, resize, dispose };
}
