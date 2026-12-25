/**
 * klipp/line-of-sight.js — 基于 @pmndrs/klipp@0.20.1 的视线避障（Line of Sight）
 * 扩展工厂与可见网格障碍物封装（纯 ESM，严格确定性）。
 */
import * as THREE from 'three';
import {
  blend,
  BlendCurves,
  clearShot,
  ClearShot as KlippClearShot,
  DecolliderExtension,
  DeoccluderExtension,
  MeshObstaclesThree,
  MixingCamera as KlippMixingCamera,
  sequencer,
  SequencerCamera as KlippSequencerCamera,
  ShotQualityEvaluatorExtension,
} from './klipp-three.module.js';

export const KLIPP_VERSION = '0.20.1';

const _tmpDir = new THREE.Vector3();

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

/**
 * 扩展 @pmndrs/klipp@0.20.1 的 MeshObstaclesThree：
 * - 在每帧读取前显式刷新 updateWorldMatrix(true, true)，确保离线 hf-seek / onStep 变换即时生效；
 * - 默认自动跳过 visible === false 的隐藏子树（除非显式设置 includeHidden: true）；
 * - 完整保留 BVH 三角树求交、InstancedMesh 与 ignore 列表能力。
 */
export class VisibleMeshObstaclesThree extends MeshObstaclesThree {
  constructor(objects = [], options = {}) {
    const { includeHidden = false, ...rest } = options;
    super(objects, rest);
    this.includeHidden = Boolean(includeHidden);
  }

  readScene(table) {
    for (let i = 0; i < this.objects.length; i++) {
      const obj = this.objects[i];
      if (!obj) continue;
      if (!this.includeHidden && !isObjectVisibleInHierarchy(obj)) continue;
      if (typeof obj.updateWorldMatrix === 'function') obj.updateWorldMatrix(true, true);
      else if (typeof obj.updateMatrixWorld === 'function') obj.updateMatrixWorld(true);
      this.readObject(table, obj);
    }
  }

  readObject(table, object) {
    if (!object) return;
    if (!this.includeHidden && object.visible === false) return;
    super.readObject(table, object);
  }
}

/**
 * 向后兼容的即时射线遮挡检测工具函数：
 * 检查从 eyePos 到 targetPos 的视线是否被 obstacles 中任一可见网格阻挡。
 */
export function checkLineOfSight(
  eyePos,
  targetPos,
  obstacles,
  { targetObject = null, targetMargin = 0.15, raycaster = new THREE.Raycaster() } = {},
) {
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

/** 归一化导演级 lineOfSight 配置（兼容传统 obstacles + clearShots 写法）。 */
export function normalizeLineOfSightConfig(options = {}) {
  const raw = options.lineOfSight;
  if (raw === false) {
    return {
      enabled: false,
      occluders: [],
      ignore: [],
      terrain: [],
      includeHidden: false,
      deocclude: null,
      decollide: null,
      clearShot: null,
      shotQuality: null,
    };
  }
  const cfg = raw && typeof raw === 'object' ? raw : {};
  const enabled = cfg.enabled !== false;
  const occluders = [];
  const pushUnique = (dest, list) => {
    for (const item of list || []) {
      if (item && item.isObject3D && !dest.includes(item)) dest.push(item);
    }
  };
  pushUnique(occluders, options.obstacles);
  pushUnique(occluders, cfg.occluders);
  pushUnique(occluders, cfg.obstacles);

  const ignore = [];
  pushUnique(ignore, cfg.ignore);

  const terrain = [];
  pushUnique(terrain, cfg.terrain);

  const normalizeFlagObj = (val, defaults) => {
    if (!val) return null;
    if (val === true) return { ...defaults };
    if (typeof val === 'object') return { ...defaults, ...val };
    return null;
  };

  return {
    enabled,
    occluders,
    ignore,
    terrain,
    includeHidden: Boolean(cfg.includeHidden),
    deocclude: normalizeFlagObj(cfg.deocclude ?? cfg.deoccluder, {
      cameraRadius: 0.3,
      minimumDistanceFromTarget: 0.3,
      distanceLimit: 0,
      minimumOcclusionTime: 0,
      smoothingTime: 0,
      dampingWhenOccluded: 0.12,
      damping: 0.3,
    }),
    decollide: normalizeFlagObj(cfg.decollide ?? cfg.decollider, {
      cameraRadius: 0.35,
    }),
    clearShot: normalizeFlagObj(cfg.clearShot, {
      activateAfter: 0,
      minDuration: 0,
    }),
    shotQuality: normalizeFlagObj(cfg.shotQuality, {
      minimumDistanceFromTarget: 0.2,
      cameraRadius: 0,
      optimalDistance: 0,
      nearLimit: 5,
      farLimit: 30,
      maxQualityBoost: 0.2,
    }),
  };
}

// PR #235/#236/#237 compatibility: recover internal lifecycle keys from the pinned bundle's real prototypes.
const replay = Symbol('replay');
const sampleGroup = new KlippClearShot('__onset_internal_symbols');
function internalSymbol(object, description) {
  for (let proto = object; proto; proto = Object.getPrototypeOf(proto)) {
    const found = Object.getOwnPropertySymbols(proto).find((key) => key.description === description);
    if (found) return found;
  }
  throw new Error(`Klipp internal symbol unavailable: ${description}`);
}
const parent = internalSymbol(KlippClearShot.prototype, 'parent');
const owner = internalSymbol(sampleGroup.children, 'owner');
const members = internalSymbol(sampleGroup.children, 'members');
const started = internalSymbol(KlippClearShot.prototype, 'started');
const cutIn = Object.freeze({ curve: BlendCurves.cut, time: 0 });

function isCut(definition) {
  return definition?.damping === undefined && !(definition?.time > 0);
}

function isMidBlend(mixer) {
  const { activeName, customBlendFromName, blend: state } = mixer.state;
  if (activeName === null || activeName === blend.targetName(state)) return state.transition.active;
  if (!state.hasEverActivated) return false;
  const next = blend.resolveDefinition(mixer.customBlends, customBlendFromName, activeName, mixer.defaultBlend);
  return !isCut(next);
}

function groupIsBlending(group) {
  for (let mixer = group[parent]; mixer; mixer = mixer[owner]?.()?.[parent] ?? null) {
    if (isMidBlend(mixer)) return true;
  }
  return false;
}

function watchActivation(group) {
  group.addEventListener('activated', () => group[replay]());
}

function replayActiveChildren(group) {
  for (const camera of group.children[members]) {
    const active = group instanceof KlippMixingCamera ? group.contributes(camera) : group.children.isActive(camera.name);
    if (active) camera[replay]?.();
  }
}

function chooseShot(state, params, current, best, dt, waits) {
  state.activeTime += dt;
  if (best === null || best === current) {
    state.pending = null;
    return current ?? best;
  }
  if (current !== null) {
    if (state.pending === best) state.pendingTime += dt;
    else {
      state.pending = best;
      state.pendingTime = 0;
    }
    if (waits || state.pendingTime < params.activateAfter || state.activeTime < params.minDuration) return current;
  }
  state.activeTime = 0;
  state.pending = null;
  return best;
}

/** ClearShot with ancestor-blend cut locking and recursive nested-group replay. */
export class ClearShot extends KlippClearShot {
  constructor(name, options) {
    super(name, options);
    watchActivation(this);
  }

  [replay]() {
    this.restarted = true;
    replayActiveChildren(this);
  }

  isGroupBlending() { return groupIsBlending(this); }

  cutsMidBlend(from, to) {
    if (from === null || to === null || from === to) return false;
    const definition = blend.resolveDefinition(this.customBlends, from, to, this.defaultBlend);
    return isCut(definition) && this.isGroupBlending() && !this._occlusionRecovery;
  }

  chooseCamera(dt) {
    const restarted = this.restarted;
    this.restarted = false;
    this.children.defaultBlend = restarted ? cutIn : this.defaultBlend;
    this.children.customBlends = restarted ? [] : this.customBlends;
    if (restarted) clearShot.reset(this.choice);
    const current = this.children.activeCameraName;
    const best = clearShot.best(this.children[members], current, (camera) => camera.active && camera[started]);
    const from = restarted ? null : current;
    return chooseShot(this.choice, this, from, best, dt, this.cutsMidBlend(from, best));
  }
}

/** Sequencer with deterministic first-shot holds and recursive restart propagation. */
export class SequencerCamera extends KlippSequencerCamera {
  constructor(name, options) {
    super(name, options);
    watchActivation(this);
  }

  [replay]() {
    sequencer.restart(this.sequence);
    this.restarted = true;
    replayActiveChildren(this);
  }

  startOver() {
    this[replay]();
  }

  restart() {
    if (this.sequence.index >= 0) this[replay]();
    this.klipp?.requestFrame();
  }

  isGroupBlending() { return groupIsBlending(this); }

  chooseCamera(dt) {
    const shownFor = this.restarted ? 0 : dt;
    const blending = this.children.isBlending || this.isGroupBlending();
    const instruction = sequencer.update(this.sequence, this, shownFor, blending);
    if (!instruction) return null;
    this.children.defaultBlend = this.restarted ? cutIn : sequencer.blendInto(this, instruction);
    this.restarted = false;
    return instruction.camera;
  }
}

export class MixingCamera extends KlippMixingCamera {
  constructor(name, options) {
    super(name, options);
    watchActivation(this);
  }

  [replay]() {
    replayActiveChildren(this);
  }

  isGroupBlending() { return groupIsBlending(this); }
}

/**
 * 支持传统 holdSeconds 语义的 ClearShot 子类：
 * 在当前赢家清晰时保持 holdSeconds 防抖，一旦当前赢家被遮挡则绕过驻留时间立即切至清晰机位；
 * 显式设置 minDuration 时沿用原生 ClearShot 最短驻留语义。
 */
export class HoldAwareClearShot extends ClearShot {
  constructor(name, options = {}) {
    const { holdSeconds = 0, isOccluded = null, ...rest } = options;
    super(name, rest);
    this.holdSeconds = Math.max(0, Number(holdSeconds) || 0);
    this._isOccluded = typeof isOccluded === 'function' ? isOccluded : null;
  }

  chooseCamera(dt) {
    const current = this.children.activeCameraName;
    const prevMin = this.minDuration;
    if (this.holdSeconds > 0 && current && this._isOccluded?.(current)) {
      this.minDuration = 0;
      this._occlusionRecovery = true;
    }
    try {
      return super.chooseCamera(dt);
    } finally {
      this.minDuration = prevMin;
      this._occlusionRecovery = false;
    }
  }
}

/** 根据配置构建 DeoccluderExtension。 */
export function buildDeoccluderExtension(spec, fallbackOptions = null, defaultObstacles = null) {
  const cfg = spec === true ? { ...(fallbackOptions || {}) } : spec && typeof spec === 'object' ? spec : null;
  if (!cfg) return null;
  const opts = { ...cfg };
  delete opts.enabled;
  if (opts.obstacles === undefined && defaultObstacles) opts.obstacles = defaultObstacles;
  const ext = new DeoccluderExtension(opts);
  if (cfg.enabled === false) ext.enabled = false;
  return ext;
}

/** 根据配置构建 DecolliderExtension。 */
export function buildDecolliderExtension(spec, fallbackOptions = null, defaultTerrain = null, defaultObstacles = null) {
  const cfg = spec === true ? { ...(fallbackOptions || {}) } : spec && typeof spec === 'object' ? spec : null;
  if (!cfg) return null;
  const opts = { ...cfg };
  delete opts.enabled;
  if (opts.obstacles === undefined && defaultObstacles) opts.obstacles = defaultObstacles;
  if (!opts.terrain && defaultTerrain) opts.terrain = defaultTerrain;
  const ext = new DecolliderExtension(opts);
  if (cfg.enabled === false) ext.enabled = false;
  return ext;
}

/** 根据配置构建 ShotQualityEvaluatorExtension。 */
export function buildShotQualityExtension(spec, fallbackOptions = null, defaultObstacles = null) {
  const cfg =
    spec === true
      ? { ...(fallbackOptions || {}) }
      : spec && typeof spec === 'object'
        ? { ...(fallbackOptions || {}), ...spec }
        : fallbackOptions
          ? { ...fallbackOptions }
          : {};
  const opts = { ...cfg };
  delete opts.enabled;
  if (opts.obstacles === undefined && defaultObstacles) opts.obstacles = defaultObstacles;
  const ext = new ShotQualityEvaluatorExtension(opts);
  if (cfg.enabled === false) ext.enabled = false;
  return ext;
}
