/**
 * 共享舞台的等待状态提示、舞台版本哈希解析与 renderassets 挂载解析（stage/、stage/enter-state.json、shared_runtimes）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { assetsBase } from '../assets';
import * as filmstyle from '../filmstyle';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import type * as renderassets from '../renderassets';
import {
  loadStageContract,
  StageContractFile,
  StageEnterStateFile,
  StageExitStateFile,
  StageMountDir,
  stageDir,
  stageExitStatePath,
  stageExportRel,
  stageTreeSha256,
} from './contract';
import { loadStagePlan, type StageSceneRef, type StageWaitingStatus } from './plan';
import { loadStageExitState, type StageExitState } from './state_validate';

/** 将确定性交接状态（剥离 extract_elapsed_ms 墙钟耗时）按 sha256 落入 .onset/stage-states/ 供只读挂载。 */
function materializeCanonicalEnterState(root: string, state: StageExitState): string {
  const dir = path.join(root, '.onset', 'stage-states');
  const file = path.join(dir, `${state.sha256}.json`);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(dir, { recursive: true });
    const { extract_elapsed_ms: _elapsed, ...deterministic } = state;
    atomicWrite(file, marshalIndent(deterministic) + '\n', 0o644);
  }
  return file;
}

/** 解析镜头当前绑定的舞台版本 SHA-256（已登记舞台优先，主镜头尚未登记时回退至 export/stage-<id>/）。 */
export function resolveSceneStageSha256(
  root: string,
  sceneDir: string,
  stageRef: Pick<StageSceneRef, 'stage_id' | 'role'> | null,
): string | undefined {
  if (!stageRef) return undefined;
  const promoted = root ? stageDir(root, stageRef.stage_id) : '';
  if (promoted && fs.existsSync(path.join(promoted, StageContractFile))) {
    return stageTreeSha256(promoted);
  }
  if (stageRef.role === 'master') {
    const exported = path.join(sceneDir, stageExportRel(stageRef.stage_id));
    if (fs.existsSync(path.join(exported, StageContractFile))) {
      return stageTreeSha256(exported);
    }
  }
  return undefined;
}

function isUpstreamStateCurrent(root: string, stageRef: StageSceneRef, currentStageSha?: string): boolean {
  if (!stageRef.enter_state_from) return true;
  const exitFile = stageExitStatePath(path.join(root, 'scenes', stageRef.enter_state_from));
  if (!fs.existsSync(exitFile)) return false;
  try {
    loadStageExitState(exitFile, {
      stageId: stageRef.stage_id,
      sceneId: stageRef.enter_state_from,
      ...(currentStageSha ? { stageSha256: currentStageSha } : {}),
    });
    return true;
  } catch {
    return false;
  }
}

/** 判断镜头是否因舞台尚未登记或上游末帧状态缺失/过期而需要进入 stage_waiting。 */
export function stageWaitingForScene(
  sceneId: string,
  stageRef: StageSceneRef | null,
  root: string,
): StageWaitingStatus | null {
  if (!stageRef || !root) return null;
  const plan = loadStagePlan(root);
  const entry = plan.find((e) => e.id === stageRef.stage_id);
  const sourceScene = entry?.source_scene ?? '';

  const promotedDir = stageDir(root, stageRef.stage_id);
  const promotedReady = fs.existsSync(path.join(promotedDir, StageContractFile));
  const waitingForStage = stageRef.role === 'shot' && !promotedReady;
  const currentStageSha = promotedReady ? stageTreeSha256(promotedDir) : undefined;
  const waitingForState = stageRef.enter_state_from !== '' && !isUpstreamStateCurrent(root, stageRef, currentStageSha);

  if (!waitingForStage && !waitingForState) return null;
  return {
    scene_id: sceneId,
    stage_id: stageRef.stage_id,
    source_scene: sourceScene,
    waiting_for_stage: waitingForStage,
    waiting_for_state_from: waitingForState ? stageRef.enter_state_from : '',
  };
}

/** 若镜头处于等待舞台登记或上游状态，返回人类可读提示；否则返回 null。 */
export function stageWaitingMessage(sceneId: string, stageRef: StageSceneRef | null, root: string): string | null {
  const wait = stageWaitingForScene(sceneId, stageRef, root);
  if (!wait) return null;
  if (wait.waiting_for_stage) {
    const src = wait.source_scene ? `，请先验收主镜头 ${wait.source_scene}` : '';
    return `共享舞台 ${wait.stage_id} 尚未登记${src}，再调用 stage_promote()。`;
  }
  return `上游镜头 ${wait.waiting_for_state_from} 尚未产出匹配当前舞台版本的 ${StageExitStateFile}，请先渲染该镜头或调用 stage_state_extract()。`;
}

/** 计算镜头需要通过 renderassets 挂载的舞台目录、上游 enter-state.json 与 shared_runtimes。 */
export function stageResourceMounts(
  root: string,
  stageRef: StageSceneRef | null,
  alreadyMountedRuntimeTargets: ReadonlySet<string>,
): renderassets.Mount[] {
  if (!stageRef || !root) return [];
  const mounts: renderassets.Mount[] = [];
  const runtimeRefs: filmstyle.SharedRuntimeRef[] = [];

  if (stageRef.role === 'shot') {
    const dir = stageDir(root, stageRef.stage_id);
    const contract = loadStageContract(dir, stageRef.stage_id);
    mounts.push({ from: dir, to: StageMountDir });
    if (stageRef.enter_state_from) {
      const upstream = stageExitStatePath(path.join(root, 'scenes', stageRef.enter_state_from));
      const state = loadStageExitState(upstream, {
        stageId: stageRef.stage_id,
        sceneId: stageRef.enter_state_from,
      });
      mounts.push({
        from: materializeCanonicalEnterState(root, state),
        to: `${StageMountDir}/${StageEnterStateFile}`,
      });
    }
    if (contract.shared_runtimes) runtimeRefs.push(...contract.shared_runtimes);
    if (contract.engine === 'threejs') runtimeRefs.push('klipp');
  }

  const planEntry = loadStagePlan(root).find((e) => e.id === stageRef.stage_id);
  if (planEntry?.shared_runtimes) runtimeRefs.push(...planEntry.shared_runtimes);
  if (runtimeRefs.some((r) => filmstyle.normalizeSharedRuntimeRef(r)?.id === 'three')) {
    runtimeRefs.push('klipp');
  }

  const seen = new Set(alreadyMountedRuntimeTargets);
  for (const ref of runtimeRefs) {
    const normalized = filmstyle.normalizeSharedRuntimeRef(ref);
    if (!normalized) continue;
    const key = `${normalized.id}=>${normalized.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const from = path.join(assetsBase(), 'assets', 'runtime', normalized.id);
    if (!fs.existsSync(from)) throw new Error(`共享舞台所需的离线运行时缺失：${normalized.id}（期望目录 ${from}）`);
    mounts.push({ from, to: normalized.to });
  }
  return mounts;
}
