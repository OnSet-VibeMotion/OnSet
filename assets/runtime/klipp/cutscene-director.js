/**
 * klipp/cutscene-director.js — OnSet 确定性 3D 多机位导演运行时（基于 MIT @pmndrs/klipp）。
 *
 * 特性：
 * - 声明式 VirtualCamera 编排：优先级仲裁、平滑切镜混合（Klipp CameraMixer）、
 *   FollowBody 阻尼跟随、HardLookAtAim 瞄准、GroupFraming 多目标自动取景、Confiner 边界约束；
 * - ClearShot 避障相机组：注册 3D 障碍物网格后，逐固定步长用 Three.js Raycaster 检测主视线遮挡，
 *   自动平滑切换至最高优先级的无遮挡虚拟相机；
 * - 严格 hf-seek 确定性不变量：固定步长（stepDt = 1 / simFps）从 t=0 步进求值，
 *   乱序 seek（如 [90, 0, 45, 90, 12, 45]）时自动重置干净 Klipp 实例并重放，
 *   保证 position / quaternion / fov 逐浮点位完全一致，零墙钟漂移。
 */
import * as THREE from 'three';
import {
  BlendCurves,
  CameraOffsetExtensionThree,
  ConfinerExtensionThree,
  FollowBodyThree,
  FollowZoomExtensionThree,
  GroupFramingExtensionThree,
  HardLockToTargetBodyThree,
  HardLookAtAimThree,
  KlippThree,
  OrbitFollowBodyThree,
  PanTiltAimThree,
  PositionComposerBodyThree,
  RotateWithFollowTargetAimThree,
  RotationComposerAimThree,
  SplineDollyBodyThree,
  TargetGroup,
  VirtualCameraThree,
  createSpline,
} from './klipp-three.module.js';

export * from './klipp-three.module.js';

const CLEARSHOT_STANDBY_PRIORITY = -1_000_000;
const _tmpDir = new THREE.Vector3();
const _tmpEye = new THREE.Vector3();
const _tmpTarget = new THREE.Vector3();
const _tmpForward = new THREE.Vector3();
const _tmpUp = new THREE.Vector3(0, 1, 0);
const _tmpMat = new THREE.Matrix4();
const _tmpQuat = new THREE.Quaternion();

function toVec3Array(v, fallback = [0, 0, 0]) {
  if (Array.isArray(v) && v.length >= 3) {
    return [Number(v[0]) || 0, Number(v[1]) || 0, Number(v[2]) || 0];
  }
  if (v && typeof v === 'object' && ('x' in v || 'y' in v || 'z' in v)) {
    return [Number(v.x) || 0, Number(v.y) || 0, Number(v.z) || 0];
  }
  return [...fallback];
}

function toThreeVec3(v, out = new THREE.Vector3()) {
  if (v && v.isVector3) return out.copy(v);
  const arr = toVec3Array(v);
  return out.set(arr[0], arr[1], arr[2]);
}

function resolveWorldPoint(target, offset, out) {
  if (typeof target === 'function') {
    const val = target();
    toThreeVec3(val, out);
  } else if (target && target.isObject3D) {
    target.updateMatrixWorld(true);
    target.getWorldPosition(out);
  } else {
    toThreeVec3(target, out);
  }
  if (offset) {
    const o = toVec3Array(offset);
    out.x += o[0];
    out.y += o[1];
    out.z += o[2];
  }
  return out;
}

function isObjectVisibleInHierarchy(obj) {
  let cur = obj;
  while (cur) {
    if (cur.visible === false) return false;
    cur = cur.parent;
  }
  return true;
}

function isDescendantOrSelf(obj, ancestor) {
  if (!ancestor || !ancestor.isObject3D) return false;
  let cur = obj;
  while (cur) {
    if (cur === ancestor) return true;
    cur = cur.parent;
  }
  return false;
}

function lookAtQuaternionArray(positionArr, targetArr, upArr = [0, 1, 0]) {
  _tmpEye.set(positionArr[0], positionArr[1], positionArr[2]);
  _tmpTarget.set(targetArr[0], targetArr[1], targetArr[2]);
  _tmpUp.set(upArr[0], upArr[1], upArr[2]).normalize();
  if (_tmpEye.distanceToSquared(_tmpTarget) < 1e-10) return [0, 0, 0, 1];
  _tmpMat.lookAt(_tmpEye, _tmpTarget, _tmpUp);
  _tmpQuat.setFromRotationMatrix(_tmpMat);
  return [_tmpQuat.x, _tmpQuat.y, _tmpQuat.z, _tmpQuat.w];
}

function buildBody(spec) {
  if (!spec) return null;
  if (typeof spec.update === 'function') return spec;
  const type = spec.type || 'follow';
  const target = spec.target;
  if (type === 'follow') {
    const opts = { ...spec };
    delete opts.type;
    delete opts.target;
    if (opts.offset) opts.offset = toThreeVec3(opts.offset);
    return new FollowBodyThree(target, opts);
  }
  if (type === 'hardLock') {
    const opts = { ...spec };
    delete opts.type;
    delete opts.target;
    return new HardLockToTargetBodyThree(target, opts);
  }
  if (type === 'orbitFollow') {
    const opts = { ...spec };
    delete opts.type;
    delete opts.target;
    return new OrbitFollowBodyThree(target, opts);
  }
  if (type === 'positionComposer') {
    const opts = { ...spec };
    delete opts.type;
    delete opts.target;
    return new PositionComposerBodyThree(target, opts);
  }
  if (type === 'splineDolly') {
    const curve = spec.spline || createSpline((spec.points || []).map((p) => toThreeVec3(p)), Boolean(spec.closed));
    const opts = { ...spec };
    delete opts.type;
    delete opts.spline;
    delete opts.points;
    delete opts.closed;
    return new SplineDollyBodyThree(curve, opts);
  }
  throw new Error(`CutsceneDirector: unsupported body type "${type}"`);
}

function buildAim(spec) {
  if (!spec) return null;
  if (typeof spec.update === 'function') return spec;
  const type = spec.type || 'hardLookAt';
  const target = spec.target;
  if (type === 'hardLookAt') {
    return new HardLookAtAimThree(target);
  }
  if (type === 'rotationComposer') {
    const opts = { ...spec };
    delete opts.type;
    delete opts.target;
    return new RotationComposerAimThree(target, opts);
  }
  if (type === 'panTilt') {
    const opts = { ...spec };
    delete opts.type;
    return new PanTiltAimThree(opts);
  }
  if (type === 'rotateWithFollowTarget') {
    const opts = { ...spec };
    delete opts.type;
    delete opts.target;
    return new RotateWithFollowTargetAimThree(target, opts);
  }
  throw new Error(`CutsceneDirector: unsupported aim type "${type}"`);
}

function buildConfinerBounds(cfg) {
  if (!cfg) return null;
  if (cfg.isBox3 || cfg.isSphere) return cfg;
  if (cfg.box) {
    if (cfg.box.isBox3) return cfg.box;
    return new THREE.Box3(toThreeVec3(cfg.box.min), toThreeVec3(cfg.box.max));
  }
  if (cfg.min && cfg.max) {
    return new THREE.Box3(toThreeVec3(cfg.min), toThreeVec3(cfg.max));
  }
  if (cfg.sphere) {
    if (cfg.sphere.isSphere) return cfg.sphere;
    return new THREE.Sphere(toThreeVec3(cfg.sphere.center), Number(cfg.sphere.radius) || 1);
  }
  if (cfg.center && cfg.radius != null) {
    return new THREE.Sphere(toThreeVec3(cfg.center), Number(cfg.radius) || 1);
  }
  return cfg;
}

function buildExtensions(spec) {
  const list = [];
  if (spec.groupFraming) {
    const gf = spec.groupFraming;
    const group =
      gf.group instanceof TargetGroup
        ? gf.group
        : new TargetGroup(
            (gf.members || []).map((m) => ({
              target: m.target,
              ...(m.weight != null ? { weight: m.weight } : {}),
              ...(m.radius != null ? { radius: m.radius } : {}),
              ...(m.size != null ? { size: toThreeVec3(m.size) } : {}),
            })),
            gf.positionMode,
          );
    const opts = { ...gf };
    delete opts.group;
    delete opts.members;
    delete opts.positionMode;
    list.push(new GroupFramingExtensionThree(group, opts));
  }
  if (spec.confiner) {
    const c = spec.confiner;
    const bounds = buildConfinerBounds(c.bounds ?? c);
    const opts = c.slowingDistance != null ? { slowingDistance: c.slowingDistance } : undefined;
    list.push(new ConfinerExtensionThree(bounds, opts));
  }
  if (spec.cameraOffset) {
    const off = spec.cameraOffset;
    list.push(new CameraOffsetExtensionThree(toThreeVec3(off.offset ?? off)));
  }
  if (spec.followZoom) {
    const fz = spec.followZoom;
    const opts = { ...fz };
    delete opts.target;
    list.push(new FollowZoomExtensionThree(fz.target, opts));
  }
  if (Array.isArray(spec.extensions)) {
    for (const ext of spec.extensions) list.push(ext);
  }
  return list;
}

function normalizeBlend(def) {
  if (!def) return { curve: BlendCurves.easeInOut, time: 0.6 };
  if (typeof def === 'string') {
    const curve = BlendCurves[def] || BlendCurves.easeInOut;
    return { curve, time: def === 'cut' ? 0 : 0.6 };
  }
  if (typeof def.damping === 'number') {
    return def.maxSpeed != null ? { damping: def.damping, maxSpeed: def.maxSpeed } : { damping: def.damping };
  }
  const rawCurve = def.curve ?? def.style ?? def.ease ?? 'easeInOut';
  const curve = typeof rawCurve === 'function' ? rawCurve : BlendCurves[rawCurve] || BlendCurves.easeInOut;
  const time = Number(def.time ?? def.duration ?? (rawCurve === 'cut' ? 0 : 0.6));
  return { curve, time: Number.isFinite(time) && time >= 0 ? time : 0.6 };
}

function normalizeCustomBlends(list) {
  if (!Array.isArray(list)) return [];
  return list.map((item) => ({
    ...(item.from != null ? { from: item.from } : {}),
    ...(item.to != null ? { to: item.to } : {}),
    blend: normalizeBlend(item.blend),
  }));
}

function buildVirtualCamera(spec, defaultUp) {
  const name = String(spec.id ?? spec.name ?? '');
  if (!name) throw new Error('CutsceneDirector: virtual camera requires id or name');
  const initialState = { ...(spec.initialState || {}) };
  if (spec.position && !initialState.position) initialState.position = toVec3Array(spec.position);
  if (spec.fov != null && initialState.fov == null) initialState.fov = Number(spec.fov);
  if (spec.near != null && initialState.near == null) initialState.near = Number(spec.near);
  if (spec.far != null && initialState.far == null) initialState.far = Number(spec.far);
  if (spec.zoom != null && initialState.zoom == null) initialState.zoom = Number(spec.zoom);
  if (spec.quaternion && !initialState.quaternion) initialState.quaternion = [...spec.quaternion];
  if (!initialState.quaternion && initialState.position && spec.target && !spec.aim) {
    const tPos = resolveWorldPoint(spec.target, spec.targetOffset, _tmpTarget);
    initialState.quaternion = lookAtQuaternionArray(
      initialState.position,
      [tPos.x, tPos.y, tPos.z],
      spec.up ? toVec3Array(spec.up) : defaultUp,
    );
  }

  const vcam = new VirtualCameraThree(name, {
    priority: spec.priority ?? 0,
    active: spec.active !== false,
    hints: spec.hints,
    initialState,
    standbyUpdate: spec.standbyUpdate ?? 'always',
  });

  if (spec.body) {
    vcam.body = buildBody(spec.body);
  }
  if (spec.aim) {
    vcam.aim = buildAim(spec.aim);
  } else if (spec.target && spec.target.isObject3D && spec.autoAim !== false) {
    vcam.aim = new HardLookAtAimThree(spec.target);
  }
  for (const ext of buildExtensions(spec)) {
    vcam.addExtension(ext);
  }
  return vcam;
}

function estimateInitialEyePosition(spec, out) {
  if (spec.position) return toThreeVec3(spec.position, out);
  if (spec.initialState?.position) return toThreeVec3(spec.initialState.position, out);
  if (spec.body && spec.body.target) {
    resolveWorldPoint(spec.body.target, null, out);
    if (spec.body.offset) {
      const o = toVec3Array(spec.body.offset);
      out.x += o[0];
      out.y += o[1];
      out.z += o[2];
    }
    return out;
  }
  return out.set(0, 0, 10);
}

/**
 * 射线遮挡检测：检查从 eyePos 到 targetPos 的视线是否被 obstacles 中任一可见网格阻挡。
 * 自动忽略属于 targetObj 自身（及其子节点）的碰撞，返回 { obstructed, blocker, hitDistance, totalDistance }。
 */
export function checkLineOfSight(eyePos, targetPos, obstacles, { targetObject = null, targetMargin = 0.15, raycaster = new THREE.Raycaster() } = {}) {
  const totalDistance = eyePos.distanceTo(targetPos);
  if (totalDistance <= 1e-4 || !obstacles || obstacles.length === 0) {
    return { obstructed: false, blocker: null, hitDistance: Infinity, totalDistance };
  }
  _tmpDir.subVectors(targetPos, eyePos).divideScalar(totalDistance);
  raycaster.set(eyePos, _tmpDir);
  raycaster.near = 0.01;
  raycaster.far = Math.max(0.01, totalDistance - Math.max(0, targetMargin));

  for (const obs of obstacles) {
    if (obs && obs.isObject3D) obs.updateMatrixWorld(true);
  }
  const hits = raycaster.intersectObjects(obstacles, true);
  for (const hit of hits) {
    if (!isObjectVisibleInHierarchy(hit.object)) continue;
    if (targetObject && isDescendantOrSelf(hit.object, targetObject)) continue;
    return {
      obstructed: true,
      blocker: hit.object.name || hit.object.uuid,
      hitDistance: hit.distance,
      totalDistance,
    };
  }
  return { obstructed: false, blocker: null, hitDistance: Infinity, totalDistance };
}

function snapshotCamera(camera) {
  return {
    position: [camera.position.x, camera.position.y, camera.position.z],
    quaternion: [camera.quaternion.x, camera.quaternion.y, camera.quaternion.z, camera.quaternion.w],
    fov: 'fov' in camera ? camera.fov : null,
    zoom: 'zoom' in camera ? camera.zoom : 1,
    near: camera.near,
    far: camera.far,
  };
}

function restoreCamera(camera, snap) {
  camera.position.set(snap.position[0], snap.position[1], snap.position[2]);
  camera.quaternion.set(snap.quaternion[0], snap.quaternion[1], snap.quaternion[2], snap.quaternion[3]);
  if ('fov' in camera && snap.fov !== null) camera.fov = snap.fov;
  if ('zoom' in camera && snap.zoom != null) camera.zoom = snap.zoom;
  camera.near = snap.near;
  camera.far = snap.far;
  if (typeof camera.updateProjectionMatrix === 'function') camera.updateProjectionMatrix();
  if (typeof camera.updateMatrixWorld === 'function') camera.updateMatrixWorld(true);
}

/**
 * 创建确定性 3D 多机位 Cutscene 导演（封装 @pmndrs/klipp + ClearShot + 固定步长 hf-seek 驱动）。
 */
export function createCutsceneDirector(options = {}) {
  const {
    camera,
    width = 1920,
    height = 1080,
    fps = 30,
    simFps = Math.max(60, Math.round(fps || 30)),
    defaultBlend = { style: 'easeInOut', duration: 0.6 },
    customBlends = [],
    up = [0, 1, 0],
    insets = null,
    cameras = [],
    clearShots = [],
    obstacles = [],
    cues = [],
    onStep = null,
  } = options;

  if (!camera) throw new Error('createCutsceneDirector: requires a Three.js camera');

  const safeFps = Math.max(1, Math.round(Number(fps) || 30));
  const safeSimFps = Math.max(safeFps, Math.round(Number(simFps) || 60));
  const stepDt = 1 / safeSimFps;
  const defaultUp = toVec3Array(up, [0, 1, 0]);
  const initialCameraSnap = snapshotCamera(camera);

  const blueprint = {
    cameras: [...cameras],
    clearShots: [...clearShots],
    cues: [...cues],
  };
  const obstacleList = [];
  const raycaster = new THREE.Raycaster();
  let klipp = null;
  let vcamMap = new Map();
  let clearShotRuntimes = [];
  let sortedCues = [];
  let nextCueIdx = 0;
  let currentStep = -1;
  let dirty = true;

  const registerObstacles = (list) => {
    for (const item of list || []) {
      if (item && item.isObject3D && !obstacleList.includes(item)) obstacleList.push(item);
    }
    dirty = true;
    return obstacleList.length;
  };
  const addObstacle = (obj) => registerObstacles([obj]);
  const removeObstacle = (obj) => {
    const idx = obstacleList.indexOf(obj);
    if (idx >= 0) {
      obstacleList.splice(idx, 1);
      dirty = true;
    }
  };
  const clearObstacles = () => {
    obstacleList.length = 0;
    dirty = true;
  };
  registerObstacles(obstacles);

  function applyCue(cue) {
    if (cue.camera) {
      const vc = vcamMap.get(cue.camera);
      if (vc) {
        if (cue.priority != null) vc.priority = Number(cue.priority);
        if (cue.active != null) vc.active = Boolean(cue.active);
      }
    }
    if (cue.clearShot) {
      const grp = clearShotRuntimes.find((g) => g.id === cue.clearShot);
      if (grp) {
        if (cue.priority != null) grp.priority = Number(cue.priority);
        if (cue.active != null) grp.active = Boolean(cue.active);
      }
    }
    if (typeof cue.apply === 'function') {
      cue.apply({ klipp, cameras: vcamMap, clearShots: clearShotRuntimes });
    }
  }

  function evaluateClearShots(stepIndex, isInitial) {
    for (const grp of clearShotRuntimes) {
      if (!grp.active) {
        for (const entry of grp.entries) entry.vcam.active = false;
        grp.winner = null;
        continue;
      }
      const targetPos = resolveWorldPoint(grp.target, grp.targetOffset, _tmpTarget);
      const targetObj = grp.target && grp.target.isObject3D ? grp.target : null;

      let bestClear = null;
      let bestFallback = null;
      const obstructedMap = {};
      const candidateReport = [];

      for (let i = 0; i < grp.entries.length; i++) {
        const entry = grp.entries[i];
        entry.vcam.active = true;
        if (isInitial) {
          estimateInitialEyePosition(entry.spec, _tmpEye);
        } else {
          const p = entry.vcam.state.position;
          _tmpEye.set(p[0], p[1], p[2]);
        }
        const los = checkLineOfSight(_tmpEye, targetPos, obstacleList, {
          targetObject: targetObj,
          targetMargin: grp.targetMargin,
          raycaster,
        });
        obstructedMap[entry.id] = los.obstructed;
        const info = {
          id: entry.id,
          priority: entry.priority,
          obstructed: los.obstructed,
          blocker: los.blocker,
          hitDistance: los.hitDistance,
        };
        candidateReport.push(info);
        if (!los.obstructed) {
          if (!bestClear || entry.priority > bestClear.priority) {
            bestClear = entry;
          }
        } else if (
          !bestFallback ||
          los.hitDistance > bestFallback.hitDistance ||
          (los.hitDistance === bestFallback.hitDistance && entry.priority > bestFallback.entry.priority)
        ) {
          bestFallback = { entry, hitDistance: los.hitDistance };
        }
      }

      const chosen = bestClear ?? bestFallback?.entry ?? grp.entries[0] ?? null;
      const holdSteps = Math.max(0, Math.round((grp.holdSeconds || 0) * safeSimFps));
      const canSwitch =
        !grp.winner ||
        grp.winner === chosen?.id ||
        obstructedMap[grp.winner] === true ||
        stepIndex - grp.lastSwitchStep >= holdSteps;

      if (chosen && canSwitch) {
        if (grp.winner !== chosen.id) {
          grp.winner = chosen.id;
          grp.lastSwitchStep = stepIndex;
        }
      }

      for (let i = 0; i < grp.entries.length; i++) {
        const entry = grp.entries[i];
        entry.vcam.priority = entry.id === grp.winner ? grp.priority : CLEARSHOT_STANDBY_PRIORITY - i;
      }
      grp.obstructed = obstructedMap;
      grp.candidates = candidateReport;
    }
  }

  function rebuildAndReset() {
    restoreCamera(camera, initialCameraSnap);
    klipp = new KlippThree(camera, {
      defaultBlend: normalizeBlend(defaultBlend),
      customBlends: normalizeCustomBlends(customBlends),
      up: defaultUp,
      ...(insets ? { insets } : {}),
    });
    klipp.setSize(width, height);
    vcamMap = new Map();
    clearShotRuntimes = [];

    for (const spec of blueprint.cameras) {
      const vcam = buildVirtualCamera(spec, defaultUp);
      klipp.add(vcam);
      vcamMap.set(vcam.name, vcam);
    }

    for (const grpSpec of blueprint.clearShots) {
      const id = String(grpSpec.id ?? grpSpec.name ?? `clearshot-${clearShotRuntimes.length + 1}`);
      const entries = [];
      for (const camSpec of grpSpec.cameras || []) {
        const merged = {
          ...camSpec,
          target: camSpec.target ?? grpSpec.target,
          targetOffset: camSpec.targetOffset ?? grpSpec.targetOffset,
          standbyUpdate: 'always',
          active: grpSpec.active !== false,
        };
        const vcam = buildVirtualCamera(merged, defaultUp);
        klipp.add(vcam);
        vcamMap.set(vcam.name, vcam);
        entries.push({
          id: vcam.name,
          priority: Number(camSpec.priority ?? 0),
          spec: merged,
          vcam,
        });
      }
      clearShotRuntimes.push({
        id,
        priority: Number(grpSpec.priority ?? 10),
        active: grpSpec.active !== false,
        target: grpSpec.target,
        targetOffset: grpSpec.targetOffset || null,
        targetMargin: grpSpec.targetMargin ?? 0.15,
        holdSeconds: grpSpec.holdSeconds ?? 0,
        entries,
        winner: null,
        lastSwitchStep: 0,
        obstructed: {},
        candidates: [],
      });
    }

    sortedCues = blueprint.cues
      .map((c, idx) => ({ ...c, _order: idx, at: Number(c.at ?? 0) }))
      .sort((a, b) => (a.at !== b.at ? a.at - b.at : a._order - b._order));
    nextCueIdx = 0;
    currentStep = -1;
    dirty = false;
  }

  function stepOnce(stepIndex) {
    const simTime = stepIndex * stepDt;
    if (typeof onStep === 'function') onStep(simTime, stepIndex, stepDt);
    while (nextCueIdx < sortedCues.length && sortedCues[nextCueIdx].at <= simTime + 1e-9) {
      applyCue(sortedCues[nextCueIdx++]);
    }
    evaluateClearShots(stepIndex, stepIndex === 0);
    klipp.update(stepIndex === 0 ? 0 : stepDt);
    if (typeof camera.updateProjectionMatrix === 'function') camera.updateProjectionMatrix();
    if (typeof camera.updateMatrixWorld === 'function') camera.updateMatrixWorld(true);
    currentStep = stepIndex;
  }

  function seek(seconds = 0) {
    const clamped = Math.max(0, Number(seconds) || 0);
    const targetStep = Math.round(clamped * safeSimFps);
    if (dirty || !klipp || targetStep < currentStep) {
      rebuildAndReset();
    }
    if (currentStep < 0) {
      stepOnce(0);
    }
    for (let s = currentStep + 1; s <= targetStep; s++) {
      stepOnce(s);
    }
    const clearShotsState = {};
    for (const grp of clearShotRuntimes) {
      clearShotsState[grp.id] = {
        winner: grp.winner,
        obstructed: { ...grp.obstructed },
        candidates: grp.candidates.map((c) => ({ ...c })),
      };
    }
    return {
      time: targetStep * stepDt,
      frame: Math.round(clamped * safeFps),
      step: targetStep,
      activeCamera: klipp.activeCameraName,
      liveCamera: klipp.liveCameraName,
      isBlending: klipp.isBlending,
      clearShots: clearShotsState,
      pose: getPose(),
    };
  }

  function getPose() {
    return {
      position: [camera.position.x, camera.position.y, camera.position.z],
      quaternion: [camera.quaternion.x, camera.quaternion.y, camera.quaternion.z, camera.quaternion.w],
      fov: 'fov' in camera ? camera.fov : 45,
      zoom: 'zoom' in camera ? camera.zoom : 1,
      near: camera.near,
      far: camera.far,
    };
  }

  function exportStageCameraState(distance = 10) {
    const pose = getPose();
    _tmpQuat.set(pose.quaternion[0], pose.quaternion[1], pose.quaternion[2], pose.quaternion[3]);
    _tmpForward.set(0, 0, -1).applyQuaternion(_tmpQuat).multiplyScalar(distance);
    return {
      id: klipp?.activeCameraName || 'default',
      position: pose.position,
      target: [
        pose.position[0] + _tmpForward.x,
        pose.position[1] + _tmpForward.y,
        pose.position[2] + _tmpForward.z,
      ],
      quaternion: pose.quaternion,
      fov: pose.fov,
      zoom: pose.zoom,
      near: pose.near,
      far: pose.far,
    };
  }

  return {
    seek,
    seekFrame: (frameIndex) => seek((Number(frameIndex) || 0) / safeFps),
    reset: () => {
      rebuildAndReset();
      stepOnce(0);
      return getPose();
    },
    addCamera: (spec) => {
      blueprint.cameras.push(spec);
      dirty = true;
    },
    addClearShotGroup: (spec) => {
      blueprint.clearShots.push(spec);
      dirty = true;
    },
    addCue: (cue) => {
      blueprint.cues.push(cue);
      dirty = true;
    },
    registerObstacles,
    addObstacle,
    removeObstacle,
    clearObstacles,
    getPose,
    exportStageCameraState,
    getActiveCameraName: () => klipp?.activeCameraName ?? null,
    getLiveCameraName: () => klipp?.liveCameraName ?? null,
    getClearShotState: (groupId) => {
      const grp = clearShotRuntimes.find((g) => g.id === groupId);
      if (!grp) return null;
      return {
        id: grp.id,
        winner: grp.winner,
        obstructed: { ...grp.obstructed },
        candidates: grp.candidates.map((c) => ({ ...c })),
      };
    },
    getKlipp: () => klipp,
    get fps() {
      return safeFps;
    },
    get simFps() {
      return safeSimFps;
    },
  };
}
