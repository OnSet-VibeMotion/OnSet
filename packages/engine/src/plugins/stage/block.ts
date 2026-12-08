// 共享舞台镜头扩展块：scene.json 的 stage 字段，由内置 stage 插件登记（index.ts）。
import fs from 'node:fs';
import path from 'node:path';
import { formatFixed, goQuote } from '../../gofmt';
import type { SceneBlock } from '../../scene/block';
import { mapOf, ptrTo, type StructType, sliceOf } from '../../scene/jsondecode';
import { digestTree } from '../../scene/record';
import { digestFile } from '../../scene/record_digest';
import { findProjectRoot, type Scene } from '../../scene/scene';
import { VerificationError } from '../../scene/verification';
import {
  isValidSceneId,
  loadStageContract,
  loadStageExitState,
  StageContractFile,
  StageEnterStateFile,
  StageExitStateFile,
  StageMountDir,
  StageReadmeFile,
  stageDir,
  stageExitStatePath,
  stageExportRel,
  stageTreeSha256,
  verifyStageId,
} from '../../stage';

declare module '../../scene/scene' {
  interface Scene {
    /** 可选的共享舞台与多机位配置。非舞台老镜头为 null，提示词与指纹逐字节不变。 */
    stage: StageSceneConfig | null;
  }
}

export interface StageCameraTransition {
  from: string;
  to: string;
  duration_seconds: number;
  ease: string;
}

export interface StageActorOverride {
  visible: boolean | null;
  position: number[] | null;
  rotation: number[] | null;
  scale: number[] | null;
  pose: string;
}

export interface StageSceneConfig {
  stage_id: string;
  role: 'master' | 'shot';
  camera: string;
  camera_transition: StageCameraTransition | null;
  enter_state_from: string;
  actor_overrides: Record<string, StageActorOverride> | null;
}

const cameraTransitionType: StructType = {
  kind: 'struct',
  goName: 'scene.StageCameraTransition',
  name: 'StageCameraTransition',
  fields: [
    ['from', 'string'],
    ['to', 'string'],
    ['duration_seconds', 'float'],
    ['ease', 'string'],
  ],
};

const actorOverrideType: StructType = {
  kind: 'struct',
  goName: 'scene.StageActorOverride',
  name: 'StageActorOverride',
  fields: [
    ['visible', ptrTo('bool')],
    ['position', sliceOf('float')],
    ['rotation', sliceOf('float')],
    ['scale', sliceOf('float')],
    ['pose', 'string'],
  ],
};

export const stageType: StructType = {
  kind: 'struct',
  goName: 'scene.Stage',
  name: 'Stage',
  fields: [
    ['stage_id', 'string'],
    ['role', 'string'],
    ['camera', 'string'],
    ['camera_transition', ptrTo(cameraTransitionType)],
    ['enter_state_from', 'string'],
    ['actor_overrides', mapOf(actorOverrideType)],
  ],
};

export function stageToJSON(v: StageSceneConfig): unknown {
  const overrides =
    v.actor_overrides && Object.keys(v.actor_overrides).length > 0
      ? Object.fromEntries(
          Object.keys(v.actor_overrides)
            .sort()
            .map((k) => {
              const o = v.actor_overrides![k]!;
              return [
                k,
                {
                  visible: o.visible !== null ? o.visible : undefined,
                  position: o.position ?? undefined,
                  rotation: o.rotation ?? undefined,
                  scale: o.scale ?? undefined,
                  pose: o.pose || undefined,
                },
              ];
            }),
        )
      : undefined;
  return {
    stage_id: v.stage_id,
    role: v.role,
    camera: v.camera,
    camera_transition: v.camera_transition
      ? {
          from: v.camera_transition.from || undefined,
          to: v.camera_transition.to || undefined,
          duration_seconds: v.camera_transition.duration_seconds,
          ease: v.camera_transition.ease || undefined,
        }
      : undefined,
    enter_state_from: v.enter_state_from || undefined,
    actor_overrides: overrides,
  };
}

export function validateStageBlock(s: Scene, cfg: StageSceneConfig): void {
  verifyStageId(cfg.stage_id);
  if (cfg.role !== 'master' && cfg.role !== 'shot') {
    throw new Error(`stage.role 必须是 "master" 或 "shot"，收到 ${goQuote(String(cfg.role))}`);
  }
  if (cfg.camera.trim() === '') throw new Error('stage.camera 不能为空');
  if (cfg.enter_state_from !== '') {
    if (!isValidSceneId(cfg.enter_state_from)) {
      throw new Error(`stage.enter_state_from 不是合法的镜头 ID：${goQuote(cfg.enter_state_from)}`);
    }
    if (cfg.enter_state_from === s.id) throw new Error(`stage.enter_state_from 不能引用镜头自身 (${s.id})`);
    if (cfg.role === 'master') throw new Error('主舞台镜头 (role="master") 不得设置 stage.enter_state_from');
  }
  if (cfg.camera_transition !== null) {
    const d = cfg.camera_transition.duration_seconds;
    if (!Number.isFinite(d) || d < 0) throw new Error(`stage.camera_transition.duration_seconds 必须是非负有限数字`);
  }
  if (cfg.actor_overrides !== null) {
    for (const [actorId, ov] of Object.entries(cfg.actor_overrides)) {
      if (!actorId.trim()) throw new Error('stage.actor_overrides 含空角色键名');
      for (const field of ['position', 'rotation', 'scale'] as const) {
        const arr = ov[field];
        if (arr !== null && (arr.length !== 3 || !arr.every(Number.isFinite))) {
          throw new Error(`stage.actor_overrides.${actorId}.${field} 必须是长度为 3 的有限数字数组`);
        }
      }
    }
  }
}

export function verifyStageInputs(s: Scene): void {
  const cfg = s.stage;
  if (cfg === null) return;
  const root = findProjectRoot(s.directory);
  if (cfg.role === 'master') return;
  if (!root) {
    throw new VerificationError(s.output, ['共享舞台机位镜头必须位于包含 onset.conf 的项目目录内'], ['stage.project']);
  }
  const dir = stageDir(root, cfg.stage_id);
  let contract: ReturnType<typeof loadStageContract>;
  try {
    contract = loadStageContract(dir, cfg.stage_id);
  } catch (err) {
    throw new VerificationError(
      s.output,
      [`共享舞台 ${cfg.stage_id} 尚未登记或契约无效：${(err as Error).message}。请先渲染主镜头并调用 stage_promote()`],
      ['stage.contract'],
    );
  }
  const cameraIds = new Set(contract.cameras.map((c) => c.id));
  if (!cameraIds.has(cfg.camera)) {
    throw new VerificationError(
      s.output,
      [`stage.camera (${cfg.camera}) 不在舞台 ${cfg.stage_id} 已声明的机位列表中（${[...cameraIds].join('、')}）`],
      ['stage.camera'],
    );
  }
  if (cfg.camera_transition) {
    for (const key of ['from', 'to'] as const) {
      const ref = cfg.camera_transition[key];
      if (ref && ref !== 'enter_state' && !cameraIds.has(ref)) {
        throw new VerificationError(
          s.output,
          [`stage.camera_transition.${key} (${ref}) 不在舞台 ${cfg.stage_id} 已声明的机位列表中`],
          ['stage.camera'],
        );
      }
    }
  }
  if (cfg.enter_state_from) {
    const exitFile = stageExitStatePath(path.join(root, 'scenes', cfg.enter_state_from));
    const currentStageSha = stageTreeSha256(dir);
    try {
      loadStageExitState(exitFile, {
        stageId: cfg.stage_id,
        sceneId: cfg.enter_state_from,
        stageSha256: currentStageSha,
      });
    } catch (err) {
      throw new VerificationError(
        s.output,
        [`上游镜头 ${cfg.enter_state_from} 的交接状态无效或已过期：${(err as Error).message}`],
        ['stage.enter_state'],
      );
    }
  }
}

export function stagePromptSection(s: Scene): string {
  const cfg = s.stage;
  if (cfg === null) return '';
  const overrideLines =
    cfg.actor_overrides && Object.keys(cfg.actor_overrides).length > 0
      ? `- 演员覆盖（actor_overrides）：${JSON.stringify(cfg.actor_overrides)}\n`
      : '';

  if (cfg.role === 'master') {
    const exportDir = stageExportRel(cfg.stage_id);
    return (
      `\n共享舞台（主镜头 · 强制）：本镜头负责构建并导出共享舞台 \`${cfg.stage_id}\`。\n` +
      `- 在 \`${exportDir}/\` 目录内交付：\`${StageContractFile}\`（schema: 1，声明 id/engine/entry/world_seed/actors/cameras/lighting/shared_runtimes）、\`${StageReadmeFile}\` 与纯 ESM 舞台入口（例如 \`stage.mjs\`）。\n` +
      `- 舞台入口必须导出 \`createStage({ canvas, sceneData, enterState })\`，返回 \`{ world, cameras, applyState(state), setCamera(spec, t), renderFrame(frame), exportState(frame) }\`，并将 \`exportState\` 挂到 \`window.__onsetStage\`、将 \`{ camera, heroes }\` 挂到 \`window.__onsetQA\`。\n` +
      `- 本镜头使用机位 \`${cfg.camera}\`，并直接从 \`./${exportDir}/\` 导入舞台入口渲染，不要复制两份舞台代码。\n` +
      overrideLines
    );
  }

  const root = findProjectRoot(s.directory);
  let entryHint = `${StageMountDir}/stage.mjs`;
  if (root) {
    try {
      const c = loadStageContract(stageDir(root, cfg.stage_id), cfg.stage_id);
      entryHint = `${StageMountDir}/${c.entry}`;
    } catch {
      // 尚未登记时使用占位提示。
    }
  }
  const transLine = cfg.camera_transition
    ? `- 机位切换（camera_transition）：从 \`${cfg.camera_transition.from || (cfg.enter_state_from ? 'enter_state' : cfg.camera)}\` 过渡至 \`${cfg.camera_transition.to || cfg.camera}\`（时长 ${formatFixed(cfg.camera_transition.duration_seconds, 3)}s${cfg.camera_transition.ease ? `，缓动 ${cfg.camera_transition.ease}` : ''}），2D/轻量场景用 \`motion-kit/camera-rig.js\` 的 \`VirtualCamera\` + \`blendCameras\` 四元数 slerp 平滑切镜；Three.js 3D 多机位/避障场景用 \`vendor/klipp/cutscene-director.js\` 的 \`createCutsceneDirector\`（支持优先级混合、FollowBody、GroupFraming、Confiner 与 ClearShot 避障）。\n`
    : '';
  const enterLine = cfg.enter_state_from
    ? `- 末帧状态承接（强制）：上游镜头 \`${cfg.enter_state_from}\` 的确定性末帧状态已挂载在 \`${StageMountDir}/${StageEnterStateFile}\`，第 0 帧前必须加载并传给 \`createStage({ enterState })\` / \`stage.applyState(enterState)\` 锁定所有道具、灯光与起始相机位姿。\n`
    : '';

  return (
    `\n共享舞台（多机位分镜 · 强制）：本镜头复用已登记的共享舞台 \`${cfg.stage_id}\`。\n` +
    `- 舞台资产已只读挂载在 \`${StageMountDir}/\`（先读 \`${StageMountDir}/${StageReadmeFile}\`），必须直接 import \`./${entryHint}\` 并调用 \`createStage()\`，严禁重建几何、材质或灯光，也严禁改动挂载文件。\n` +
    `- 目标机位：\`${cfg.camera}\`。\n` +
    transLine +
    enterLine +
    overrideLines +
    `- 必须保持 \`window.__onsetStage = { exportState }\` 与 \`window.__onsetQA\` 有效，以便引擎验收后自动抽取本镜 \`${StageExitStateFile}\` 供下游机位承接。\n`
  );
}

export function stageFingerprintParts(s: Scene, cfg: StageSceneConfig): Record<string, string> {
  if (cfg.role !== 'shot') return {};
  const root = findProjectRoot(s.directory);
  if (!root) return {};
  const parts: Record<string, string> = {};
  const dir = stageDir(root, cfg.stage_id);
  if (fs.existsSync(dir)) {
    parts[`stage:${cfg.stage_id}`] = digestTree(dir);
  }
  if (cfg.enter_state_from) {
    const upstream = stageExitStatePath(path.join(root, 'scenes', cfg.enter_state_from));
    if (fs.existsSync(upstream)) {
      try {
        // 使用状态载荷确定性 sha256（不含 extract_elapsed_ms 墙钟耗时），避免重抽同状态触发无意义 Stale。
        parts.stage_enter_state = loadStageExitState(upstream).sha256;
      } catch {
        parts.stage_enter_state = digestFile(upstream);
      }
    }
  }
  return parts;
}

export const stageBlock: SceneBlock<StageSceneConfig> = {
  key: 'stage',
  order: 5,
  type: stageType,
  toJSON: stageToJSON,
  validate: (s, v) => validateStageBlock(s, v),
  verifyInputs: (s) => verifyStageInputs(s),
  promptSection: (s) => stagePromptSection(s),
  fingerprintParts: (s, v) => stageFingerprintParts(s, v),
  feature: { name: 'stage', description: '共享舞台多机位（stage 块）' },
};
