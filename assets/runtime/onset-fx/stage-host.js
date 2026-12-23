/**
 * onset-fx/stage-host.js — 通用离线 Three.js 确定性 HyperFrames 宿主（纯 ESM）。
 *
 * - 强制 preserveDrawingBuffer: true 与 2D 画布 willReadFrequently: true，杜绝无头黑帧与硬件差异；
 * - 自动读取 window.ONSET_SCENE 适配 16:9 / 9:16 / 3:4 / 1:1 画幅，竖屏自动微调焦距与构图中心避让字幕；
 * - 自动注册 window.__onsetQA = () => ({ camera, heroes }) 供 W1-A 视锥探针消费；
 * - 原生接好 window.__hf.buildReady 与 hf-seek，支持任意乱序帧精确求值；
 * - renderHook 可在 seek 的实际渲染路径接管自定义后处理。
 */
import * as THREE from 'three';
import { createStageBudgetGuard } from './budget-guard.js';
import { createPostPipeline } from './post.js';
import { createProceduralTextureCache } from './texture-cache.js';

function patch2DWillReadFrequently() {
  const patch = (proto) => {
    if (!proto || proto.__onsetFxPatched) return;
    const orig = proto.getContext;
    proto.getContext = function (type, opts) {
      return type === '2d'
        ? orig.call(this, type, { willReadFrequently: true, ...(opts || {}) })
        : orig.call(this, type, opts);
    };
    proto.__onsetFxPatched = true;
  };
  if (typeof HTMLCanvasElement !== 'undefined') patch(HTMLCanvasElement.prototype);
  if (typeof OffscreenCanvas !== 'undefined') patch(OffscreenCanvas.prototype);
}

/** 读取当前画幅、帧率、时长与安全区信息，兼容横屏 16:9 / 竖屏 9:16 / 3:4。 */
export function resolveSceneFrame(opts = {}) {
  const sc = typeof window !== 'undefined' ? window.ONSET_SCENE : null;
  const root = typeof document !== 'undefined' ? document.querySelector('[data-composition-id]') : null;
  const width = Math.max(
    1,
    Math.round(
      Number(opts.width) ||
        Number(sc?.width_px) ||
        Number(sc?.canvas?.width_px) ||
        Number(root?.dataset?.width) ||
        (typeof window !== 'undefined' && Number(window.innerWidth)) ||
        1920,
    ),
  );
  const height = Math.max(
    1,
    Math.round(
      Number(opts.height) ||
        Number(sc?.height_px) ||
        Number(sc?.canvas?.height_px) ||
        Number(root?.dataset?.height) ||
        (typeof window !== 'undefined' && Number(window.innerHeight)) ||
        1080,
    ),
  );
  const fps = Math.max(1, Math.round(Number(opts.fps) || Number(sc?.fps) || Number(sc?.canvas?.fps) || 30));
  const duration = Math.max(
    0.1,
    Number(opts.duration) || Number(sc?.duration_seconds) || Number(root?.dataset?.duration) || 4,
  );
  const aspect = width / height;
  const portrait = aspect < 0.95;
  return { width, height, fps, duration, aspect, portrait, safeArea: sc?.safe_area || null };
}

/**
 * 创建确定性离线 Three.js 舞台宿主。
 */
export function createStageHost({
  canvas = null,
  width = 0,
  height = 0,
  fps = 0,
  duration = 0,
  background = '#121828',
  cameraType = 'perspective',
  fov = 34,
  orthoSize = 7.5,
  near = 0.1,
  far = 200,
  cameraPosition = [10, 8, 12],
  cameraTarget = [0, 1.5, 0],
  antialias = true,
  shadows = true,
  post = null,
  renderHook = null,
  budgetGuard = null,
  textureCache = true,
  registerQA = true,
} = {}) {
  patch2DWillReadFrequently();
  const frame = resolveSceneFrame({ width, height, fps, duration });
  const cv = canvas || document.getElementById('c') || Object.assign(document.createElement('canvas'), { id: 'c' });
  if (!cv.parentNode && document.body) document.body.prepend(cv);

  const renderer = new THREE.WebGLRenderer({
    canvas: cv,
    antialias,
    preserveDrawingBuffer: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(1);
  renderer.setSize(frame.width, frame.height, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = Boolean(shadows);
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  if (background !== null && background !== undefined) {
    scene.background = new THREE.Color(background);
  }

  let camera;
  const portraitZoom = frame.portrait ? Math.min(1.42, 1.0 / Math.max(0.56, frame.aspect)) : 1.0;
  if (cameraType === 'orthographic') {
    // 竖屏下按宽高比放大纵向半视锥，确保水平半宽至少保持为 orthoSize，避免等距台基左右出画。
    const halfH = frame.portrait ? Math.max(orthoSize, orthoSize / Math.max(0.45, frame.aspect)) : orthoSize;
    const halfW = halfH * frame.aspect;
    camera = new THREE.OrthographicCamera(-halfW, halfW, halfH, -halfH, near, far);
  } else {
    const adaptedFov = frame.portrait ? Math.min(54, fov * Math.pow(portraitZoom, 0.42)) : fov;
    camera = new THREE.PerspectiveCamera(adaptedFov, frame.aspect, near, far);
  }

  const target = new THREE.Vector3(cameraTarget[0], cameraTarget[1], cameraTarget[2]);
  if (frame.portrait) {
    // 竖屏轻微下移观察目标，使主体偏上避开底部字幕安全区。
    target.y -= 0.45;
  }
  camera.position.set(cameraPosition[0], cameraPosition[1], cameraPosition[2]);
  camera.lookAt(target);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);

  const postConfig =
    post === null || post === undefined
      ? null
      : typeof post === 'string'
        ? { preset: post, antialias }
        : { antialias, ...post };
  const pipeline = postConfig ? createPostPipeline(renderer, scene, camera, postConfig) : null;
  const ownsTextureCache =
    textureCache !== false && textureCache !== null && typeof textureCache?.getOrCreate !== 'function';
  const activeTextureCache =
    textureCache === false || textureCache === null
      ? null
      : ownsTextureCache
        ? createProceduralTextureCache(textureCache === true ? {} : textureCache)
        : textureCache;
  const activeBudgetGuard =
    budgetGuard === false || budgetGuard === null || budgetGuard === undefined
      ? null
      : typeof budgetGuard?.audit === 'function'
        ? budgetGuard
        : createStageBudgetGuard(budgetGuard === true ? {} : budgetGuard);
  const seekHooks = [];
  const heroes = [];

  const registerHero = (id, object) => {
    const heroId = String(id || `hero-${heroes.length + 1}`);
    const idx = heroes.findIndex((h) => h.id === heroId);
    if (idx >= 0) heroes[idx] = { id: heroId, object };
    else heroes.push({ id: heroId, object });
    return object;
  };

  const setHeroes = (list) => {
    heroes.length = 0;
    for (const item of list || []) {
      if (item && item.object) registerHero(item.id, item.object);
    }
  };

  let currentTime = 0;
  let activeDirector = null;

  const collectTelemetry = () => ({
    lineOfSight:
      activeDirector && typeof activeDirector.getLineOfSightTelemetry === 'function'
        ? activeDirector.getLineOfSightTelemetry()
        : null,
    budget: activeBudgetGuard ? activeBudgetGuard.getSummary() : null,
    textureCache: activeTextureCache ? activeTextureCache.getStats() : null,
  });

  if (registerQA && typeof window !== 'undefined') {
    window.__onsetQA = () => ({
      camera,
      heroes: heroes.map((h) => ({ id: h.id, object: h.object })),
      telemetry: collectTelemetry(),
    });
    window.__onsetStageTelemetry = collectTelemetry;
  }

  const attachDirector = (director) => {
    if (!director || typeof director.seek !== 'function') {
      throw new Error('stageHost.attachDirector: director must expose seek(seconds)');
    }
    activeDirector = director;
    return director;
  };

  const renderFrame = (timeSeconds = currentTime) => {
    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    if (typeof renderHook === 'function') {
      renderHook({ scene, camera, renderer, post: pipeline, frame, time: timeSeconds });
    } else if (pipeline) {
      pipeline.render(timeSeconds);
    } else {
      renderer.render(scene, camera);
    }
    if (!pipeline || typeof renderHook === 'function') {
      const gl = renderer.getContext();
      if (gl && typeof gl.flush === 'function') gl.flush();
    }
  };

  const seek = (seconds = 0) => {
    currentTime = Math.max(0, Number(seconds) || 0);
    const frameIndex = Math.round(currentTime * frame.fps);
    const ctx = {
      scene,
      camera,
      target,
      renderer,
      post: pipeline,
      frame,
      time: currentTime,
      frameIndex,
      director: activeDirector,
    };
    for (const fn of seekHooks) fn(currentTime, frameIndex, ctx);
    if (activeDirector) activeDirector.seek(currentTime);
    if (activeBudgetGuard) {
      activeBudgetGuard.measureFrame(() => renderFrame(currentTime), scene, {
        frame: frameIndex,
        time: currentTime,
        renderer,
      });
    } else {
      renderFrame(currentTime);
    }
    return currentTime;
  };

  const auditBudget = (opts = {}) => {
    const guard = activeBudgetGuard || createStageBudgetGuard(opts);
    return guard.audit(scene, {
      frame: Math.round(currentTime * frame.fps),
      time: currentTime,
      renderer,
      ...opts,
    });
  };

  const dispose = () => {
    if (ownsTextureCache && activeTextureCache) activeTextureCache.dispose();
    if (pipeline) pipeline.dispose();
    renderer.dispose();
  };

  return {
    THREE,
    canvas: cv,
    renderer,
    scene,
    camera,
    target,
    post: pipeline,
    frame,
    heroes,
    textureCache: activeTextureCache,
    budgetGuard: activeBudgetGuard,
    registerHero,
    setHeroes,
    attachDirector,
    auditBudget,
    getTelemetry: collectTelemetry,
    get director() {
      return activeDirector;
    },
    onSeek: (fn) => {
      if (typeof fn === 'function') seekHooks.push(fn);
    },
    seek,
    render: renderFrame,
    get time() {
      return currentTime;
    },
    dispose,
  };
}

/**
 * 标准 HyperFrames 接入入口：自动登记 window.__hf.buildReady、预渲染第 0 帧并监听 hf-seek。
 */
export function playStage(factory, options = {}) {
  const key = options.key || 'onsetFxStage';
  const hf = (window.__hf = window.__hf || {});
  hf.buildReady = hf.buildReady || {};
  let stage = null;

  const ready = (hf.buildReady[key] = (async () => {
    if (document.fonts && document.fonts.size) await document.fonts.ready;
    stage = typeof factory === 'function' ? await factory() : factory;
    if (!stage || typeof stage.seek !== 'function') {
      throw new Error('playStage 工厂必须返回 createStageHost() 创建的舞台对象');
    }
    stage.seek(0);
    window.__onsetStageHost = {
      seek: (sec) => stage.seek(sec),
      frame: stage.frame,
      ready: true,
    };
    return stage;
  })());

  window.addEventListener('hf-seek', (e) => {
    const time = Number(e?.detail?.time) || 0;
    const done = ready.then(() => stage.seek(time));
    if (typeof e?.detail?.waitUntil === 'function') e.detail.waitUntil(done);
  });

  return { ready };
}
