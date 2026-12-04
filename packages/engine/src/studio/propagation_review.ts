import fs from 'node:fs';
import path from 'node:path';
import { inputDigest } from '../audition';
import { envMap } from '../envutil';
import { newToolchain } from '../mediaprobe';
import { recallDigest } from '../memory';
import { verify as verifyResources } from '../renderassets';
import { HandoffLooseDifference } from '../review';
import * as scene from '../scene';
import { loadStageExitState, stageDir, stageExitStatePath, stageExportRel, stageTreeSha256 } from '../stage';
import { assertStoryboardGateUnlocked } from './progress_gates';
import { baselineIdentity, effectiveInputs, requireRecall, sourceScene } from './propagation';
import { installPropagation, propagationArtifactDigest, recoverPropagationInstall } from './propagation_install';
import { propagationContext } from './propagation_scan';
import {
  acquirePropagationLease,
  candidateDir,
  latestCandidate,
  listPropagations,
  loadPropagation,
  type PropagationBatch,
  type PropagationTarget,
  propagationRunning,
  savePropagation,
} from './propagation_store';
import { discoverFormalScenes } from './scenes';

export function interruptedInstalls(root: string) {
  return listPropagations(root).flatMap((batch) =>
    batch.targets.flatMap((row) => {
      return row.versions.flatMap((version) => {
        const work = candidateDir(root, batch, row, version);
        return fs.existsSync(path.join(work, 'install.json')) ? [{ batch, row, work, version }] : [];
      });
    }),
  );
}

function recoverTarget(root: string, row: PropagationTarget, work: string, committed = false): void {
  const target = sourceScene(root, row);
  const release = scene.acquireSceneLease(target.directory, target.id, true);
  try {
    recoverPropagationInstall(target, work, committed);
  } finally {
    release();
  }
}

export function recoverInterruptedInstalls(root: string): void {
  const release = acquirePropagationLease(root);
  try {
    for (const { batch, row, work, version } of interruptedInstalls(root)) {
      const previous = row.review_error;
      try {
        recoverTarget(
          root,
          row,
          work,
          version.decision?.kind === 'adopted' || (row.review === 'adopted' && version === latestCandidate(row)),
        );
        delete row.review_error;
      } catch (err) {
        row.review_error = (err as Error).message;
      }
      if (row.review_error !== previous) {
        try {
          savePropagation(root, batch);
        } catch {
          // 日志保留，后续请求可以再次尝试。一个无法写入的批次不阻断历史查询。
        }
      }
    }
  } finally {
    release();
  }
}

function requireStageContinuity(root: string, original: scene.Scene, candidate: scene.Scene): void {
  if (!original.stage) return;
  const stage = original.stage;
  const published = stageDir(root, stage.stage_id);
  if (
    stage.role === 'master' &&
    fs.existsSync(published) &&
    stageTreeSha256(published) !== stageTreeSha256(path.join(candidate.directory, stageExportRel(stage.stage_id)))
  ) {
    throw new Error('候选主镜头导出的舞台与已登记的共享舞台不一致');
  }
  const consumers = discoverFormalScenes(root).some(
    (summary) => scene.load(summary.directory).stage?.enter_state_from === original.id,
  );
  if (
    consumers &&
    loadStageExitState(stageExitStatePath(original.directory)).sha256 !==
      loadStageExitState(stageExitStatePath(candidate.directory)).sha256
  ) {
    throw new Error('候选改变了共享舞台的接续状态，已有下游镜头依赖原状态');
  }
}

function requireSharedComponents(root: string, original: scene.Scene, candidate: scene.Scene): void {
  for (const component of scene.sceneComponentPlan(original, root).exports) {
    const published = scene.componentDir(root, component.name);
    const next = path.join(candidate.directory, scene.ComponentExportDir, component.name);
    if (fs.existsSync(published) && (!fs.existsSync(next) || scene.digestTree(next) !== scene.digestTree(published))) {
      throw new Error(`候选改变了已登记的共享组件 ${component.name}`);
    }
  }
}

function requireHandoffs(root: string, original: scene.Scene, candidate: scene.Scene): void {
  const boundary = original.timing;
  if (!boundary?.enter?.peer && !boundary?.exit?.peer) return;
  const summaries = discoverFormalScenes(root);
  const tool = newToolchain(envMap());
  for (const [enter, handoff] of [
    [true, boundary.enter],
    [false, boundary.exit],
  ] as const) {
    if (!handoff?.peer) continue;
    const summary = summaries.find((s) => s.id === handoff.peer);
    if (!summary?.exists) continue;
    const peer = scene.load(summary.directory);
    const peerAt = enter ? peer.duration_seconds - 1 / scene.sceneCanvas(peer).fps : 0;
    const at = enter ? 0 : original.duration_seconds - 1 / boundary.fps;
    const distance = (s: scene.Scene) =>
      tool.frameDifferenceBetween(scene.outputPath(s), at, scene.outputPath(peer), peerAt);
    const next = distance(candidate);
    if (next >= HandoffLooseDifference && next > distance(original)) {
      throw new Error(`候选与 ${peer.id} 的约定交接变差，请保留原版或重新生成`);
    }
  }
}

function adopt(root: string, batch: PropagationBatch, row: PropagationTarget, signal?: AbortSignal): void {
  const version = latestCandidate(row);
  const target = sourceScene(root, row);
  const release = scene.acquireSceneLease(target.directory, target.id, true);
  try {
    const work = candidateDir(root, batch, row, version);
    recoverPropagationInstall(target, work);
    assertStoryboardGateUnlocked(root, false);
    const ctx = propagationContext(root, batch.lesson);
    if (ctx.digest !== batch.digest) throw new Error('经验规则已改变，请重新生成候选');
    const recall = requireRecall(ctx, target);
    if (recallDigest(recall) !== version.recall?.digest || baselineIdentity(target, ctx, recall) !== version.baseline) {
      throw new Error('原镜头、资源、设置或有效召回已经变化，请重新生成候选');
    }
    const actual = requireRecall(ctx, target, version.actual_model);
    if (recallDigest(actual) !== version.recall.digest) throw new Error('候选的实际模型已无法获得相同召回');
    const candidate = { ...scene.load(path.join(work, 'candidate')), productionSource: target.directory };
    const candidateRecord = scene.loadRecord(candidate);
    if (
      !candidateRecord ||
      candidateRecord.fingerprint !== version.fingerprint ||
      candidateRecord.output_sha256 !== version.output_sha256 ||
      version.input !== inputDigest(candidate) ||
      effectiveInputs(candidate, ctx, recall).fingerprint !== version.fingerprint ||
      propagationArtifactDigest(candidate, target) !== version.artifacts
    ) {
      throw new Error('候选的冻结输入、视频或渲染记录已经变化');
    }
    verifyResources(candidate.directory);
    scene.verifyOutput(candidate, envMap(), 0.15, true);
    requireStageContinuity(root, target, candidate);
    requireSharedComponents(root, target, candidate);
    requireHandoffs(root, target, candidate);
    signal?.throwIfAborted();
    installPropagation(
      target,
      candidate,
      work,
      () => {
        verifyResources(target.directory);
        const inputs = effectiveInputs(target, ctx, recall);
        if (inputs.fingerprint !== candidateRecord.fingerprint) throw new Error('正式镜头与候选使用的渲染输入不一致');
        return inputs;
      },
      () => {
        scene.verifyOutput(target, envMap(), 0.15, true);
        row.review = 'adopted';
        version.decision = { kind: 'adopted', at: new Date().toISOString() };
        try {
          savePropagation(root, batch);
        } catch (err) {
          row.review = 'pending';
          delete version.decision;
          throw err;
        }
      },
    );
  } finally {
    release();
  }
}

export function reviewPropagation(
  root: string,
  id: string,
  sceneIDs: string[],
  versions: string[],
  decision: 'adopt' | 'reject',
  signal?: AbortSignal,
): PropagationBatch {
  const release = acquirePropagationLease(root);
  try {
    return reviewBatch(root, id, sceneIDs, versions, decision, signal);
  } finally {
    release();
  }
}

function reviewBatch(
  root: string,
  id: string,
  sceneIDs: string[],
  versions: string[],
  decision: 'adopt' | 'reject',
  signal?: AbortSignal,
): PropagationBatch {
  const batch = loadPropagation(root, id);
  if (propagationRunning(batch)) throw new Error('请等推广渲染结束后再确认');
  const selected = new Map(sceneIDs.map((sceneID, i) => [sceneID, versions[i]]));
  const rows = batch.targets.filter((r) => selected.has(r.scene_id));
  if (
    !selected.size ||
    sceneIDs.length !== versions.length ||
    selected.size !== sceneIDs.length ||
    rows.length !== selected.size ||
    rows.some(
      (r) =>
        r.review !== 'pending' ||
        latestCandidate(r).status !== 'succeeded' ||
        String(latestCandidate(r).generation) !== selected.get(r.scene_id),
    )
  ) {
    throw new Error('所选候选版本已经变化或处理，请刷新后重新确认');
  }
  for (const row of rows) {
    signal?.throwIfAborted();
    delete row.review_error;
    try {
      if (decision === 'adopt') adopt(root, batch, row, signal);
      else {
        const version = latestCandidate(row);
        const work = candidateDir(root, batch, row, version);
        if (fs.existsSync(path.join(work, 'install.json'))) recoverTarget(root, row, work);
        row.review = 'rejected';
        version.decision = { kind: 'rejected', at: new Date().toISOString() };
        savePropagation(root, batch);
      }
    } catch (err) {
      if (decision === 'reject') {
        row.review = 'pending';
        delete latestCandidate(row).decision;
      }
      row.review_error = (err as Error).message;
      savePropagation(root, batch);
    }
  }
  return batch;
}
