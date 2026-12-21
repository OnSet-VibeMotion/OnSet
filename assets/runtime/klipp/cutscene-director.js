/**
 * klipp/cutscene-director.js — OnSet 确定性 3D 多机位导演运行时（基于 MIT @pmndrs/klipp@0.20.1）。
 *
 * - 声明式 VirtualCamera 编排与 v0.20.1 速度连续移动机位混合（CameraMixer）；
 * - 原生 Line of Sight 网格视线避障（MeshObstaclesThree + Deoccluder + Decollider + ClearShot + ShotQualityEvaluator）；
 * - 显式确定性时钟 ImpulseField 与结构化避障遥测（供 sceneqa 审计与 Paper #2 复用）；
 * - 严格固定步长 hf-seek 确定性：乱序 seek 自动重置重放，零墙钟漂移。
 */
import * as THREE from 'three';
import {
  buildVirtualCamera,
  collectTargetObjects,
  normalizeBlend,
  normalizeCustomBlends,
  resolveImpulseOptions,
  restoreCamera,
  snapshotCamera,
  toVec3Array,
} from './camera-builders.js';
import { ImpulseField, KlippThree } from './klipp-three.module.js';
import {
  HoldAwareClearShot,
  KLIPP_VERSION,
  VisibleMeshObstaclesThree,
  normalizeLineOfSightConfig,
} from './line-of-sight.js';
import { createLineOfSightTelemetryTracker } from './los-telemetry.js';

export * from './klipp-three.module.js';
export { KLIPP_VERSION, VisibleMeshObstaclesThree, checkLineOfSight } from './line-of-sight.js';

const _tmpForward = new THREE.Vector3();
const _tmpQuat = new THREE.Quaternion();

/** 创建确定性 3D 多机位 Cutscene 导演（封装 @pmndrs/klipp@0.20.1 + 原生 Line of Sight）。 */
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
    cues = [],
    onStep = null,
  } = options;

  if (!camera) throw new Error('createCutsceneDirector: requires a Three.js camera');

  const safeFps = Math.max(1, Math.round(Number(fps) || 30));
  const safeSimFps = Math.max(safeFps, Math.round(Number(simFps) || 60));
  const stepDt = 1 / safeSimFps;
  const defaultUp = toVec3Array(up, [0, 1, 0]);
  const initialCameraSnap = snapshotCamera(camera);
  const losConfig = normalizeLineOfSightConfig(options);

  const blueprint = { cameras: [...cameras], clearShots: [...clearShots], cues: [...cues] };
  const obstacleList = [...losConfig.occluders];
  const explicitIgnoreList = [...losConfig.ignore];
  const terrainList = [...losConfig.terrain];

  const telemetry = createLineOfSightTelemetryTracker({
    fps: safeFps,
    simFps: safeSimFps,
    enabled: losConfig.enabled,
    occluderCount: obstacleList.length,
  });

  let klipp = null;
  let impulseField = null;
  let vcamMap = new Map();
  let clearShotRuntimes = [];
  let clearShotById = new Map();
  let deoccluderEntries = [];
  let decolliderEntries = [];
  let dynamicTargetUpdaters = [];
  let sortedCues = [];
  let nextCueIdx = 0;
  let currentStep = -1;
  let currentSimTime = 0;
  let dirty = true;

  const pushUniqueObjects = (dest, list) => {
    for (const item of list || []) {
      if (item && item.isObject3D && !dest.includes(item)) dest.push(item);
    }
    telemetry.setOccluderCount(obstacleList.length);
    dirty = true;
    return dest.length;
  };
  const registerObstacles = (list) => pushUniqueObjects(obstacleList, list);
  const addObstacle = (obj) => registerObstacles([obj]);
  const removeObstacle = (obj) => {
    const idx = obstacleList.indexOf(obj);
    if (idx >= 0) {
      obstacleList.splice(idx, 1);
      telemetry.setOccluderCount(obstacleList.length);
      dirty = true;
    }
  };
  const clearObstacles = () => {
    obstacleList.length = 0;
    telemetry.setOccluderCount(0);
    dirty = true;
  };
  const registerTerrain = (list) => pushUniqueObjects(terrainList, list);
  const addIgnore = (obj) => pushUniqueObjects(explicitIgnoreList, [obj]);

  function applyCue(cue) {
    if (cue.camera) {
      const vc = vcamMap.get(cue.camera);
      if (vc) {
        if (cue.priority != null) vc.priority = Number(cue.priority);
        if (cue.active != null) vc.active = Boolean(cue.active);
      }
    }
    if (cue.clearShot) {
      const grp = clearShotById.get(cue.clearShot);
      if (grp) {
        if (cue.priority != null) grp.group.priority = Number(cue.priority);
        if (cue.active != null) grp.group.active = Boolean(cue.active);
      }
    }
    if (cue.impulse && impulseField) {
      const opts = resolveImpulseOptions(cue.impulse);
      if (opts) impulseField.generate(opts);
    }
    if (typeof cue.apply === 'function') {
      cue.apply({ klipp, cameras: vcamMap, clearShots: clearShotRuntimes, impulseField });
    }
  }

  function resolveLeafCamera(topName, mode) {
    if (!topName) return null;
    const grp = clearShotById.get(topName);
    if (!grp) return topName;
    const childName = mode === 'live' ? grp.group.children.liveCameraName : grp.group.children.activeCameraName;
    return childName ?? topName;
  }

  function isAnyBlending() {
    if (!klipp) return false;
    if (klipp.isBlending) return true;
    const grp = klipp.activeCameraName ? clearShotById.get(klipp.activeCameraName) : null;
    return Boolean(grp && grp.group.children.isBlending);
  }

  function rebuildAndReset() {
    restoreCamera(camera, initialCameraSnap);
    currentSimTime = 0;

    impulseField = new ImpulseField();
    impulseField.clock = () => currentSimTime;

    const globalIgnore = [...explicitIgnoreList];
    const obstaclesWorld =
      losConfig.enabled && obstacleList.length > 0
        ? new VisibleMeshObstaclesThree(obstacleList, {
            ignore: globalIgnore,
            includeHidden: losConfig.includeHidden,
          })
        : null;
    const terrainObstacles =
      losConfig.enabled && terrainList.length > 0
        ? new VisibleMeshObstaclesThree(terrainList, {
            ignore: globalIgnore,
            includeHidden: losConfig.includeHidden,
          })
        : null;

    klipp = new KlippThree(camera, {
      defaultBlend: normalizeBlend(defaultBlend),
      customBlends: normalizeCustomBlends(customBlends),
      up: defaultUp,
      ...(insets ? { insets } : {}),
      ...(obstaclesWorld ? { obstacles: obstaclesWorld } : {}),
    });
    klipp.setSize(width, height);
    if (terrainObstacles) klipp.registerUpdate(() => terrainObstacles.update());

    // 为具有自身观察目标的机位/分组创建独立 ignore 视图，防止 A 组目标 B 被 B 组配置误加进全局忽略集
    const scopedObstacleFor = (ownTargetSet) => {
      if (!obstaclesWorld || ownTargetSet.size === 0) return obstaclesWorld;
      const scoped = new VisibleMeshObstaclesThree(obstacleList, {
        ignore: [...new Set([...globalIgnore, ...ownTargetSet])],
        includeHidden: losConfig.includeHidden,
      });
      klipp.registerUpdate(() => scoped.update());
      return scoped;
    };

    vcamMap = new Map();
    clearShotRuntimes = [];
    clearShotById = new Map();
    deoccluderEntries = [];
    decolliderEntries = [];
    dynamicTargetUpdaters = [];

    for (const spec of blueprint.cameras) {
      const ownTargets = new Set();
      collectTargetObjects(spec, ownTargets);
      const { vcam, meta } = buildVirtualCamera(
        spec,
        defaultUp,
        {
          enabled: losConfig.enabled,
          deocclude: losConfig.deocclude,
          decollide: losConfig.decollide,
          shotQuality: losConfig.shotQuality,
          obstacles: scopedObstacleFor(ownTargets),
          terrainObstacles,
          applyDefaultDeocclude: Boolean(losConfig.deocclude),
          applyDefaultDecollide: Boolean(losConfig.decollide),
          forceShotQuality: false,
        },
        impulseField,
        dynamicTargetUpdaters,
      );
      klipp.add(vcam);
      vcamMap.set(vcam.name, vcam);
      if (meta.deoccluder) deoccluderEntries.push({ id: vcam.name, groupId: null, vcam, extension: meta.deoccluder });
      if (meta.decollider) decolliderEntries.push({ id: vcam.name, groupId: null, vcam, extension: meta.decollider });
    }

    const baseCs = losConfig.clearShot || {};
    for (const grpSpec of blueprint.clearShots) {
      const id = String(grpSpec.id ?? grpSpec.name ?? `clearshot-${clearShotRuntimes.length + 1}`);
      const hasExplicitMinDuration = grpSpec.minDuration != null || baseCs.minDuration != null;
      const legacyHoldSeconds = !hasExplicitMinDuration && grpSpec.holdSeconds != null ? Number(grpSpec.holdSeconds) : 0;
      const effectiveMinDuration = hasExplicitMinDuration
        ? Number(grpSpec.minDuration ?? baseCs.minDuration ?? 0)
        : legacyHoldSeconds;
      const entries = [];
      const group = new HoldAwareClearShot(id, {
        priority: Number(grpSpec.priority ?? 10),
        active: grpSpec.active !== false,
        activateAfter: Number(grpSpec.activateAfter ?? baseCs.activateAfter ?? 0),
        minDuration: effectiveMinDuration,
        holdSeconds: legacyHoldSeconds,
        isOccluded: (camName) => {
          const entry = entries.find((e) => e.id === camName);
          return Boolean(entry && (entry.evaluator?.state?.occluded || entry.deoccluder?.state?.occluded));
        },
        defaultBlend: normalizeBlend(grpSpec.defaultBlend ?? baseCs.defaultBlend ?? defaultBlend),
        customBlends: normalizeCustomBlends(grpSpec.customBlends ?? baseCs.customBlends ?? customBlends),
        standbyUpdate: grpSpec.standbyUpdate ?? 'always',
      });

      const grpShotQuality = {
        ...(losConfig.shotQuality || {}),
        ...(grpSpec.targetMargin != null ? { minimumDistanceFromTarget: Number(grpSpec.targetMargin) } : {}),
        ...(grpSpec.shotQuality && typeof grpSpec.shotQuality === 'object' ? grpSpec.shotQuality : {}),
      };
      const grpTargetSet = new Set();
      if (grpSpec.target && grpSpec.target.isObject3D) grpTargetSet.add(grpSpec.target);
      const grpScopedObstacles = scopedObstacleFor(grpTargetSet);

      for (const camSpec of grpSpec.cameras || []) {
        const merged = {
          ...camSpec,
          target: camSpec.target ?? grpSpec.target,
          targetOffset: camSpec.targetOffset ?? grpSpec.targetOffset,
          standbyUpdate: 'always',
          active: camSpec.active !== false,
          ...(camSpec.deoccluder === undefined && grpSpec.deoccluder !== undefined
            ? { deoccluder: grpSpec.deoccluder }
            : {}),
          ...(camSpec.decollider === undefined && grpSpec.decollider !== undefined
            ? { decollider: grpSpec.decollider }
            : {}),
        };
        const camTargets = new Set();
        collectTargetObjects(merged, camTargets);
        const sameAsGrp =
          camTargets.size === grpTargetSet.size && [...camTargets].every((t) => grpTargetSet.has(t));
        const { vcam, meta } = buildVirtualCamera(
          merged,
          defaultUp,
          {
            enabled: losConfig.enabled,
            deocclude: losConfig.deocclude,
            decollide: losConfig.decollide,
            shotQuality: grpShotQuality,
            obstacles: sameAsGrp ? grpScopedObstacles : scopedObstacleFor(camTargets),
            terrainObstacles,
            applyDefaultDeocclude: false,
            applyDefaultDecollide: Boolean(losConfig.decollide),
            forceShotQuality: losConfig.enabled,
          },
          impulseField,
          dynamicTargetUpdaters,
        );
        group.children.add(vcam);
        vcamMap.set(vcam.name, vcam);
        entries.push({
          id: vcam.name,
          priority: Number(camSpec.priority ?? 0),
          vcam,
          evaluator: meta.evaluator,
          deoccluder: meta.deoccluder,
          decollider: meta.decollider,
        });
        if (meta.deoccluder) deoccluderEntries.push({ id: vcam.name, groupId: id, vcam, extension: meta.deoccluder });
        if (meta.decollider) decolliderEntries.push({ id: vcam.name, groupId: id, vcam, extension: meta.decollider });
      }

      klipp.add(group);
      const runtime = { id, group, entries, winner: null, obstructed: {}, qualities: {}, candidates: [] };
      clearShotRuntimes.push(runtime);
      clearShotById.set(id, runtime);
    }

    sortedCues = blueprint.cues
      .map((c, idx) => ({ ...c, _order: idx, at: Number(c.at ?? 0) }))
      .sort((a, b) => (a.at !== b.at ? a.at - b.at : a._order - b._order));
    nextCueIdx = 0;
    currentStep = -1;
    telemetry.reset(obstacleList.length);
    dirty = false;
  }

  function syncClearShotSnapshots() {
    for (const grp of clearShotRuntimes) {
      grp.winner = grp.group.active ? grp.group.children.activeCameraName : null;
      const obstructedMap = {};
      const qualitiesMap = {};
      const candidateReport = [];
      for (const entry of grp.entries) {
        const occluded = Boolean(entry.evaluator?.state?.occluded || entry.deoccluder?.state?.occluded);
        const offScreen = Boolean(entry.evaluator?.state?.offScreen);
        const shotQuality = Math.round(entry.vcam.state.shotQuality * 10_000) / 10_000;
        obstructedMap[entry.id] = occluded;
        qualitiesMap[entry.id] = shotQuality;
        candidateReport.push({
          id: entry.id,
          priority: entry.priority,
          obstructed: occluded,
          occluded,
          offScreen,
          shotQuality,
          pullInDistance: Math.round((entry.deoccluder?.state?.displacement ?? 0) * 10_000) / 10_000,
        });
      }
      grp.obstructed = obstructedMap;
      grp.qualities = qualitiesMap;
      grp.candidates = candidateReport;
    }
  }

  function stepOnce(stepIndex) {
    currentSimTime = stepIndex * stepDt;
    if (typeof onStep === 'function') onStep(currentSimTime, stepIndex, stepDt);
    for (const syncTarget of dynamicTargetUpdaters) syncTarget();
    while (nextCueIdx < sortedCues.length && sortedCues[nextCueIdx].at <= currentSimTime + 1e-9) {
      applyCue(sortedCues[nextCueIdx++]);
    }
    klipp.update(stepIndex === 0 ? 0 : stepDt);
    syncClearShotSnapshots();
    if (typeof camera.updateProjectionMatrix === 'function') camera.updateProjectionMatrix();
    if (typeof camera.updateMatrixWorld === 'function') camera.updateMatrixWorld(true);
    telemetry.recordStep({
      stepIndex,
      simTime: currentSimTime,
      activeCamera: resolveLeafCamera(klipp.activeCameraName, 'active'),
      liveCamera: resolveLeafCamera(klipp.liveCameraName, 'live'),
      isBlending: isAnyBlending(),
      clearShots: clearShotRuntimes,
      deoccluders: deoccluderEntries,
      decolliders: decolliderEntries,
    });
    currentStep = stepIndex;
  }

  function seek(seconds = 0) {
    const clamped = Math.max(0, Number(seconds) || 0);
    const targetStep = Math.round(clamped * safeSimFps);
    if (dirty || !klipp || targetStep < currentStep) rebuildAndReset();
    if (currentStep < 0) stepOnce(0);
    for (let s = currentStep + 1; s <= targetStep; s++) stepOnce(s);

    const clearShotsState = {};
    for (const grp of clearShotRuntimes) {
      clearShotsState[grp.id] = {
        winner: grp.winner,
        obstructed: { ...grp.obstructed },
        qualities: { ...grp.qualities },
        candidates: grp.candidates.map((c) => ({ ...c })),
      };
    }
    return {
      time: targetStep * stepDt,
      frame: Math.round(clamped * safeFps),
      step: targetStep,
      activeCamera: resolveLeafCamera(klipp.activeCameraName, 'active'),
      liveCamera: resolveLeafCamera(klipp.liveCameraName, 'live'),
      activeGroup: clearShotById.has(klipp.activeCameraName) ? klipp.activeCameraName : null,
      isBlending: isAnyBlending(),
      clearShots: clearShotsState,
      lineOfSight: telemetry.getTelemetry().latest,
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
      id: resolveLeafCamera(klipp?.activeCameraName, 'active') || 'default',
      position: pose.position,
      target: [pose.position[0] + _tmpForward.x, pose.position[1] + _tmpForward.y, pose.position[2] + _tmpForward.z],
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
    registerTerrain,
    addIgnore,
    triggerImpulse: (opts) => {
      if (!impulseField) rebuildAndReset();
      const resolved = resolveImpulseOptions(opts);
      if (resolved) impulseField.generate(resolved);
    },
    getImpulseField: () => impulseField,
    getPose,
    exportStageCameraState,
    getActiveCameraName: () => resolveLeafCamera(klipp?.activeCameraName ?? null, 'active'),
    getLiveCameraName: () => resolveLeafCamera(klipp?.liveCameraName ?? null, 'live'),
    getClearShotState: (groupId) => {
      const grp = clearShotById.get(groupId);
      if (!grp) return null;
      return {
        id: grp.id,
        winner: grp.winner,
        obstructed: { ...grp.obstructed },
        qualities: { ...grp.qualities },
        candidates: grp.candidates.map((c) => ({ ...c })),
      };
    },
    getLineOfSightTelemetry: () => telemetry.getTelemetry(),
    getTelemetry: () => telemetry.getTelemetry(),
    getKlipp: () => klipp,
    get klippVersion() {
      return KLIPP_VERSION;
    },
    get fps() {
      return safeFps;
    },
    get simFps() {
      return safeSimFps;
    },
  };
}
