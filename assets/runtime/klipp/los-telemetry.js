/**
 * klipp/los-telemetry.js — 确定性视线避障（Line of Sight）运行时遥测记录器。
 *
 * 记录遮挡发生帧、触发策略（clearShot / deoccluder / decollider）、切镜前后清晰度评分、
 * 拉近位移与地形抬升量，供 sceneqa 审计与 Paper #2 实验复用；reset() 清零确保乱序 hf-seek 零漂移。
 */
import { KLIPP_VERSION } from './line-of-sight.js';

function round4(n) {
  return Number.isFinite(n) ? Math.round(n * 10_000) / 10_000 : 0;
}

export function createLineOfSightTelemetryTracker({ fps = 30, simFps = 60, enabled = true, occluderCount = 0 } = {}) {
  let seq = 0;
  let events = [];
  let latest = null;
  let evaluatedSteps = 0;
  let occludedSteps = 0;
  let clearShotSwitches = 0;
  let deoccludeActivations = 0;
  let decollideActivations = 0;
  let maxPullInDistance = 0;

  let prevClearShotWinners = new Map();
  let prevDeoccluderState = new Map();
  let prevDeoccluderQuality = new Map();
  let prevDecolliderState = new Map();
  let currentOccluderCount = occluderCount;

  function reset(nextOccluderCount = currentOccluderCount) {
    seq = 0;
    events = [];
    latest = null;
    evaluatedSteps = 0;
    occludedSteps = 0;
    clearShotSwitches = 0;
    deoccludeActivations = 0;
    decollideActivations = 0;
    maxPullInDistance = 0;
    prevClearShotWinners = new Map();
    prevDeoccluderState = new Map();
    prevDeoccluderQuality = new Map();
    prevDecolliderState = new Map();
    currentOccluderCount = nextOccluderCount;
  }

  function pushEvent(evt) {
    seq += 1;
    events.push({ seq, ...evt });
  }

  function recordStep({
    stepIndex,
    simTime,
    activeCamera,
    liveCamera,
    isBlending,
    clearShots = [],
    deoccluders = [],
    decolliders = [],
  }) {
    const frame = Math.round(simTime * fps);
    const time = round4(simTime);
    evaluatedSteps += 1;

    let stepHasOcclusion = false;
    const clearShotsSnap = {};
    const deoccludersSnap = {};
    const decollidersSnap = {};

    for (const grp of clearShots) {
      const candidates = grp.entries.map((e) => {
        const occluded = Boolean(e.evaluator?.state?.occluded || e.deoccluder?.state?.occluded);
        const offScreen = Boolean(e.evaluator?.state?.offScreen);
        const shotQuality = round4(e.vcam.state.shotQuality);
        return {
          id: e.id,
          priority: e.priority,
          occluded,
          offScreen,
          shotQuality,
          pullInDistance: round4(e.deoccluder?.state?.displacement ?? 0),
        };
      });
      const occludedCameras = candidates.filter((c) => c.occluded).map((c) => c.id);
      if (occludedCameras.length > 0) stepHasOcclusion = true;

      const winner = grp.winner;
      const prevWinner = prevClearShotWinners.get(grp.id) ?? null;
      const winnerInfo = candidates.find((c) => c.id === winner) ?? null;
      const primaryInfo = [...candidates].sort((a, b) => b.priority - a.priority)[0] ?? null;

      if (winner && prevWinner !== winner) {
        const prevInfo = prevWinner ? candidates.find((c) => c.id === prevWinner) : primaryInfo;
        const avoidedPrimary = Boolean(
          prevWinner === null && primaryInfo && primaryInfo.id !== winner && primaryInfo.occluded,
        );
        if (prevWinner !== null || avoidedPrimary) {
          clearShotSwitches += 1;
          pushEvent({
            frame,
            step: stepIndex,
            time,
            kind: 'clearshot_switch',
            strategy: 'clearShot',
            groupId: grp.id,
            fromCamera: prevWinner ?? primaryInfo?.id ?? null,
            toCamera: winner,
            qualityBefore: prevInfo ? prevInfo.shotQuality : null,
            qualityAfter: winnerInfo ? winnerInfo.shotQuality : null,
            pullInDistance: 0,
            occludedCameras,
            candidates,
          });
        }
        prevClearShotWinners.set(grp.id, winner);
      }

      clearShotsSnap[grp.id] = {
        winner,
        activeCamera: grp.group.children.activeCameraName,
        liveCamera: grp.group.children.liveCameraName,
        isBlending: grp.group.children.isBlending,
        occludedCameras,
        candidates,
      };
    }

    for (const entry of deoccluders) {
      const occluded = Boolean(entry.extension.state.occluded);
      const pullInDistance = round4(entry.extension.state.displacement);
      const distance = round4(entry.extension.state.distance);
      const shotQuality = round4(entry.vcam.state.shotQuality);
      if (occluded) stepHasOcclusion = true;
      if (pullInDistance > maxPullInDistance) maxPullInDistance = pullInDistance;

      const wasOccluded = prevDeoccluderState.get(entry.id) === true;
      const prevQuality = prevDeoccluderQuality.has(entry.id) ? prevDeoccluderQuality.get(entry.id) : null;
      if (occluded !== wasOccluded) {
        if (occluded) deoccludeActivations += 1;
        pushEvent({
          frame,
          step: stepIndex,
          time,
          kind: occluded ? 'deocclude_enter' : 'deocclude_exit',
          strategy: 'deoccluder',
          groupId: entry.groupId ?? null,
          fromCamera: entry.id,
          toCamera: entry.id,
          qualityBefore: prevQuality,
          qualityAfter: shotQuality,
          pullInDistance,
          occludedCameras: occluded ? [entry.id] : [],
        });
      }
      prevDeoccluderState.set(entry.id, occluded);
      prevDeoccluderQuality.set(entry.id, shotQuality);
      deoccludersSnap[entry.id] = { occluded, pullInDistance, distance, shotQuality };
    }

    for (const entry of decolliders) {
      const colliding = Boolean(entry.extension.state.colliding);
      const displacement = round4(entry.extension.state.displacement);
      const lift = round4(entry.extension.state.lift ?? 0);
      const active = colliding || lift > 1e-4;
      const wasActive = prevDecolliderState.get(entry.id) === true;
      if (active !== wasActive) {
        if (active) decollideActivations += 1;
        const q = round4(entry.vcam.state.shotQuality);
        pushEvent({
          frame,
          step: stepIndex,
          time,
          kind: active ? 'decollide_enter' : 'decollide_exit',
          strategy: 'decollider',
          groupId: entry.groupId ?? null,
          fromCamera: entry.id,
          toCamera: entry.id,
          qualityBefore: q,
          qualityAfter: q,
          pullInDistance: displacement,
          terrainLift: lift,
          occludedCameras: [],
        });
      }
      prevDecolliderState.set(entry.id, active);
      decollidersSnap[entry.id] = { colliding, displacement, lift };
    }

    if (stepHasOcclusion) occludedSteps += 1;
    latest = {
      frame,
      step: stepIndex,
      time,
      activeCamera,
      liveCamera,
      isBlending,
      clearShots: clearShotsSnap,
      deoccluders: deoccludersSnap,
      decolliders: decollidersSnap,
    };
  }

  function getTelemetry() {
    return {
      schema: 1,
      klippVersion: KLIPP_VERSION,
      fps,
      simFps,
      enabled,
      occluderCount: currentOccluderCount,
      summary: {
        totalEvents: events.length,
        clearShotSwitches,
        deoccludeActivations,
        decollideActivations,
        maxPullInDistance: round4(maxPullInDistance),
        occludedSteps,
        evaluatedSteps,
      },
      events: events.map((e) => ({
        ...e,
        occludedCameras: [...(e.occludedCameras || [])],
        ...(e.candidates ? { candidates: e.candidates.map((c) => ({ ...c })) } : {}),
      })),
      latest: latest ? JSON.parse(JSON.stringify(latest)) : null,
    };
  }

  return {
    reset,
    recordStep,
    getTelemetry,
    setOccluderCount: (n) => {
      currentOccluderCount = n;
    },
  };
}
