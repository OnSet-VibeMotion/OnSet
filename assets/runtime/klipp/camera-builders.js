/**
 * klipp/camera-builders.js — 声明式 VirtualCamera、Body、Aim、Extension 与 Noise 构建器（纯 ESM）。
 */
import * as THREE from 'three';
import {
  BasicMultiChannelPerlinNoiseThree,
  BlendCurves,
  CameraOffsetExtensionThree,
  ConfinerExtensionThree,
  FollowBodyThree,
  FollowZoomExtensionThree,
  GroupFramingExtensionThree,
  HardLockToTargetBodyThree,
  HardLookAtAimThree,
  ImpulseListenerNoise,
  ImpulseShapes,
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
import {
  buildDecolliderExtension,
  buildDeoccluderExtension,
  buildShotQualityExtension,
} from './line-of-sight.js';

const _tmpEye = new THREE.Vector3();
const _tmpTarget = new THREE.Vector3();
const _tmpUp = new THREE.Vector3(0, 1, 0);
const _tmpMat = new THREE.Matrix4();
const _tmpQuat = new THREE.Quaternion();

export function toVec3Array(v, fallback = [0, 0, 0]) {
  if (Array.isArray(v) && v.length >= 3) return [Number(v[0]) || 0, Number(v[1]) || 0, Number(v[2]) || 0];
  if (v && typeof v === 'object' && ('x' in v || 'y' in v || 'z' in v)) {
    return [Number(v.x) || 0, Number(v.y) || 0, Number(v.z) || 0];
  }
  return [...fallback];
}

export function toThreeVec3(v, out = new THREE.Vector3()) {
  if (v && v.isVector3) return out.copy(v);
  const arr = toVec3Array(v);
  return out.set(arr[0], arr[1], arr[2]);
}

function resolveWorldPoint(target, offset, out) {
  if (typeof target === 'function') toThreeVec3(target(), out);
  else if (target && target.isObject3D) {
    target.updateMatrixWorld(true);
    target.getWorldPosition(out);
  } else toThreeVec3(target, out);
  if (offset) {
    const o = toVec3Array(offset);
    out.x += o[0];
    out.y += o[1];
    out.z += o[2];
  }
  return out;
}

function resolveAimTarget(target, offset, dynamicTargetUpdaters) {
  if (typeof target === 'function' || offset) {
    const proxy = new THREE.Vector3();
    const sync = () => resolveWorldPoint(target, offset, proxy);
    sync();
    dynamicTargetUpdaters.push(sync);
    return proxy;
  }
  return target;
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
  const { type = 'follow', target, ...opts } = spec;
  if (type === 'follow') {
    if (opts.offset) opts.offset = toThreeVec3(opts.offset);
    return new FollowBodyThree(target, opts);
  }
  if (type === 'hardLock') return new HardLockToTargetBodyThree(target, opts);
  if (type === 'orbitFollow') return new OrbitFollowBodyThree(target, opts);
  if (type === 'positionComposer') return new PositionComposerBodyThree(target, opts);
  if (type === 'splineDolly') {
    const curve =
      opts.spline ||
      createSpline(
        (opts.points || []).map((p) => toThreeVec3(p)),
        Boolean(opts.closed),
      );
    delete opts.spline;
    delete opts.points;
    delete opts.closed;
    return new SplineDollyBodyThree(curve, opts);
  }
  throw new Error(`CutsceneDirector: unsupported body type "${type}"`);
}

function buildAim(spec, dynamicTargetUpdaters) {
  if (!spec) return null;
  if (typeof spec.update === 'function') return spec;
  const { type = 'hardLookAt', target: rawTarget, targetOffset, ...opts } = spec;
  if (type === 'rotationComposer') {
    const target =
      typeof rawTarget === 'function' ? resolveAimTarget(rawTarget, null, dynamicTargetUpdaters) : rawTarget;
    const composerOpts = targetOffset !== undefined ? { ...opts, targetOffset } : opts;
    return new RotationComposerAimThree(target, composerOpts);
  }
  const target =
    targetOffset || typeof rawTarget === 'function'
      ? resolveAimTarget(rawTarget, targetOffset, dynamicTargetUpdaters)
      : rawTarget;
  if (type === 'hardLookAt') return new HardLookAtAimThree(target);
  if (type === 'panTilt') return new PanTiltAimThree(opts);
  if (type === 'rotateWithFollowTarget') return new RotateWithFollowTargetAimThree(target, opts);
  throw new Error(`CutsceneDirector: unsupported aim type "${type}"`);
}

function buildConfinerBounds(cfg) {
  if (!cfg || cfg.isBox3 || cfg.isSphere) return cfg || null;
  if (cfg.box) return cfg.box.isBox3 ? cfg.box : new THREE.Box3(toThreeVec3(cfg.box.min), toThreeVec3(cfg.box.max));
  if (cfg.min && cfg.max) return new THREE.Box3(toThreeVec3(cfg.min), toThreeVec3(cfg.max));
  if (cfg.sphere) {
    return cfg.sphere.isSphere
      ? cfg.sphere
      : new THREE.Sphere(toThreeVec3(cfg.sphere.center), Number(cfg.sphere.radius) || 1);
  }
  if (cfg.center && cfg.radius != null) return new THREE.Sphere(toThreeVec3(cfg.center), Number(cfg.radius) || 1);
  return cfg;
}

function buildExtensions(spec, losContext) {
  const list = [];
  const meta = { deoccluder: null, decollider: null, evaluator: null };

  if (spec.groupFraming) {
    const { group: rawGroup, members, positionMode, ...opts } = spec.groupFraming;
    const group =
      rawGroup instanceof TargetGroup
        ? rawGroup
        : new TargetGroup(
            (members || []).map((m) => ({
              target: m.target,
              ...(m.weight != null ? { weight: m.weight } : {}),
              ...(m.radius != null ? { radius: m.radius } : {}),
              ...(m.size != null ? { size: toThreeVec3(m.size) } : {}),
            })),
            positionMode,
          );
    list.push(new GroupFramingExtensionThree(group, opts));
  }
  if (spec.confiner) {
    const c = spec.confiner;
    const bounds = buildConfinerBounds(c.bounds ?? c);
    list.push(
      new ConfinerExtensionThree(bounds, c.slowingDistance != null ? { slowingDistance: c.slowingDistance } : undefined),
    );
  }
  if (spec.cameraOffset) list.push(new CameraOffsetExtensionThree(toThreeVec3(spec.cameraOffset.offset ?? spec.cameraOffset)));
  if (spec.followZoom) {
    const { target, ...opts } = spec.followZoom;
    list.push(new FollowZoomExtensionThree(target, opts));
  }

  if (losContext.enabled) {
    const scopedObstacles = losContext.obstacles ?? null;
    const deoccSpec = spec.deoccluder ?? spec.deocclude ?? (losContext.applyDefaultDeocclude ? losContext.deocclude : null);
    if (deoccSpec && deoccSpec !== false) {
      const ext = buildDeoccluderExtension(deoccSpec, losContext.deocclude, scopedObstacles);
      if (ext) {
        meta.deoccluder = ext;
        list.push(ext);
      }
    }
    const decolSpec = spec.decollider ?? spec.decollide ?? (losContext.applyDefaultDecollide ? losContext.decollide : null);
    if (decolSpec && decolSpec !== false) {
      const ext = buildDecolliderExtension(decolSpec, losContext.decollide, losContext.terrainObstacles, scopedObstacles);
      if (ext) {
        meta.decollider = ext;
        list.push(ext);
      }
    }
    if (losContext.forceShotQuality || (spec.shotQuality && spec.shotQuality !== false)) {
      const ext = buildShotQualityExtension(spec.shotQuality, losContext.shotQuality, scopedObstacles);
      if (ext) {
        meta.evaluator = ext;
        list.push(ext);
      }
    }
  }
  if (Array.isArray(spec.extensions)) list.push(...spec.extensions);
  return { list, meta };
}

function buildNoise(spec, impulseField) {
  const list = [];
  if (spec.impulseListener) {
    const cfg = spec.impulseListener === true ? {} : { ...spec.impulseListener };
    const shake =
      cfg.shake && typeof cfg.shake === 'object' && typeof cfg.shake.update !== 'function'
        ? new BasicMultiChannelPerlinNoiseThree({ seed: 0, ...cfg.shake })
        : cfg.shake;
    list.push(new ImpulseListenerNoise({ ...cfg, ...(shake ? { shake } : {}), field: cfg.field || impulseField }));
  }
  if (Array.isArray(spec.noises)) list.push(...spec.noises);
  return list;
}

export function normalizeBlend(def) {
  if (!def) return { curve: BlendCurves.easeInOut, time: 0.6 };
  if (typeof def === 'string') return { curve: BlendCurves[def] || BlendCurves.easeInOut, time: def === 'cut' ? 0 : 0.6 };
  if (typeof def.damping === 'number') {
    return def.maxSpeed != null ? { damping: def.damping, maxSpeed: def.maxSpeed } : { damping: def.damping };
  }
  const rawCurve = def.curve ?? def.style ?? def.ease ?? 'easeInOut';
  const curve = typeof rawCurve === 'function' ? rawCurve : BlendCurves[rawCurve] || BlendCurves.easeInOut;
  const time = Number(def.time ?? def.duration ?? (rawCurve === 'cut' ? 0 : 0.6));
  return { curve, time: Number.isFinite(time) && time >= 0 ? time : 0.6 };
}

export function normalizeCustomBlends(list) {
  if (!Array.isArray(list)) return [];
  return list.map((item) => ({
    ...(item.from != null ? { from: item.from } : {}),
    ...(item.to != null ? { to: item.to } : {}),
    blend: normalizeBlend(item.blend),
  }));
}

export function resolveImpulseOptions(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const shape = typeof raw.shape === 'string' ? ImpulseShapes[raw.shape] || ImpulseShapes.bump : raw.shape;
  return {
    position: toVec3Array(raw.position, [0, 0, 0]),
    ...(raw.direction ? { direction: toVec3Array(raw.direction, [0, 0, 0]) } : {}),
    ...(shape ? { shape } : {}),
    ...(raw.duration != null ? { duration: Number(raw.duration) } : {}),
    ...(raw.radius != null ? { radius: Number(raw.radius) } : {}),
    ...(raw.dissipationDistance != null ? { dissipationDistance: Number(raw.dissipationDistance) } : {}),
    ...(raw.propagationSpeed != null ? { propagationSpeed: Number(raw.propagationSpeed) } : {}),
    ...(raw.channel != null ? { channel: Number(raw.channel) } : {}),
  };
}

export function collectTargetObjects(spec, outSet) {
  if (!spec || typeof spec !== 'object') return;
  const check = (t) => {
    if (t && t.isObject3D) outSet.add(t);
  };
  check(spec.target);
  check(spec.body?.target);
  check(spec.aim?.target);
  check(spec.followZoom?.target);
  for (const m of spec.groupFraming?.members || []) check(m?.target);
}

export function buildVirtualCamera(spec, defaultUp, losContext, impulseField, dynamicTargetUpdaters) {
  const name = String(spec.id ?? spec.name ?? '');
  if (!name) throw new Error('CutsceneDirector: virtual camera requires id or name');
  const initialState = { ...(spec.initialState || {}) };
  if (spec.position && !initialState.position) initialState.position = toVec3Array(spec.position);
  if (spec.fov != null && initialState.fov == null) initialState.fov = Number(spec.fov);
  if (spec.near != null && initialState.near == null) initialState.near = Number(spec.near);
  if (spec.far != null && initialState.far == null) initialState.far = Number(spec.far);
  if (spec.zoom != null && initialState.zoom == null) initialState.zoom = Number(spec.zoom);
  if (spec.quaternion && !initialState.quaternion) initialState.quaternion = [...spec.quaternion];
  if (!initialState.quaternion && initialState.position && spec.target != null && !spec.aim) {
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

  if (spec.body) vcam.body = buildBody(spec.body);
  if (spec.aim) vcam.aim = buildAim(spec.aim, dynamicTargetUpdaters);
  else if (spec.target != null && spec.autoAim !== false) {
    vcam.aim = new HardLookAtAimThree(resolveAimTarget(spec.target, spec.targetOffset, dynamicTargetUpdaters));
  }

  const { list: exts, meta } = buildExtensions(spec, losContext);
  for (const ext of exts) vcam.addExtension(ext);
  for (const noise of buildNoise(spec, impulseField)) vcam.addNoise(noise);
  return { vcam, meta };
}

export function snapshotCamera(camera) {
  return {
    position: [camera.position.x, camera.position.y, camera.position.z],
    quaternion: [camera.quaternion.x, camera.quaternion.y, camera.quaternion.z, camera.quaternion.w],
    fov: 'fov' in camera ? camera.fov : null,
    zoom: 'zoom' in camera ? camera.zoom : 1,
    near: camera.near,
    far: camera.far,
  };
}

export function restoreCamera(camera, snap) {
  camera.position.set(snap.position[0], snap.position[1], snap.position[2]);
  camera.quaternion.set(snap.quaternion[0], snap.quaternion[1], snap.quaternion[2], snap.quaternion[3]);
  if ('fov' in camera && snap.fov !== null) camera.fov = snap.fov;
  if ('zoom' in camera && snap.zoom != null) camera.zoom = snap.zoom;
  camera.near = snap.near;
  camera.far = snap.far;
  if (typeof camera.updateProjectionMatrix === 'function') camera.updateProjectionMatrix();
  if (typeof camera.updateMatrixWorld === 'function') camera.updateMatrixWorld(true);
}
