/**
 * production/stage-plan.json 的解析、DAG 环路检测、等待状态计算与共享资源挂载解析。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as filmstyle from '../filmstyle';
import { goQuote } from '../gofmt';
import { isValidSceneId, StagePlanFile, verifyStageId } from './contract';

export interface StageCameraTransitionPlan {
  from?: string;
  to?: string;
  duration_seconds?: number;
  ease?: string;
}

export interface StageActorOverridePlan {
  visible?: boolean;
  position?: [number, number, number];
  rotation?: [number, number, number];
  scale?: [number, number, number];
  pose?: string;
}

export interface StagePlanShot {
  scene_id: string;
  role: 'master' | 'shot';
  camera: string;
  camera_transition?: StageCameraTransitionPlan;
  enter_state_from?: string;
  actor_overrides?: Record<string, StageActorOverridePlan>;
}

export interface StagePlanEntry {
  id: string;
  source_scene: string;
  shared_runtimes?: filmstyle.SharedRuntimeRef[];
  shots: StagePlanShot[];
}

export interface StageWaitingStatus {
  scene_id: string;
  stage_id: string;
  source_scene: string;
  waiting_for_stage: boolean;
  waiting_for_state_from: string;
}

export interface StageSceneRef {
  stage_id: string;
  role: 'master' | 'shot';
  camera: string;
  enter_state_from: string;
}

function parseTransitionPlan(raw: unknown, label: string): StageCameraTransitionPlan | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${label} 必须是对象`);
  const o = raw as Record<string, unknown>;
  const out: StageCameraTransitionPlan = {};
  for (const key of ['from', 'to', 'ease'] as const) {
    if (o[key] === undefined) continue;
    if (typeof o[key] !== 'string') throw new Error(`${label}.${key} 必须是字符串`);
    out[key] = o[key];
  }
  if (o.duration_seconds !== undefined) {
    if (typeof o.duration_seconds !== 'number' || !Number.isFinite(o.duration_seconds) || o.duration_seconds < 0) {
      throw new Error(`${label}.duration_seconds 必须是非负有限数字`);
    }
    out.duration_seconds = o.duration_seconds;
  }
  return out;
}

function parseActorOverridesPlan(raw: unknown, label: string): Record<string, StageActorOverridePlan> | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${label} 必须是对象`);
  const out: Record<string, StageActorOverridePlan> = {};
  for (const [actorId, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!val || typeof val !== 'object' || Array.isArray(val)) throw new Error(`${label}.${actorId} 必须是对象`);
    const v = val as Record<string, unknown>;
    const item: StageActorOverridePlan = {};
    if (v.visible !== undefined) {
      if (typeof v.visible !== 'boolean') throw new Error(`${label}.${actorId}.visible 必须是布尔值`);
      item.visible = v.visible;
    }
    for (const k of ['position', 'rotation', 'scale'] as const) {
      if (v[k] !== undefined) {
        const arr = v[k];
        if (!Array.isArray(arr) || arr.length !== 3 || !arr.every((n) => typeof n === 'number' && Number.isFinite(n))) {
          throw new Error(`${label}.${actorId}.${k} 必须是含 3 个有限数字的数组`);
        }
        item[k] = [arr[0] as number, arr[1] as number, arr[2] as number];
      }
    }
    if (v.pose !== undefined) {
      if (typeof v.pose !== 'string') throw new Error(`${label}.${actorId}.pose 必须是字符串`);
      item.pose = v.pose;
    }
    out[actorId] = item;
  }
  return out;
}

/** 严格解析 stages 计划数组，并执行全局 DAG 拓扑与环路检测。 */
export function parseStagePlan(value: unknown, knownSceneIds?: ReadonlySet<string>): StagePlanEntry[] {
  if (!Array.isArray(value)) throw new Error('stages 必须是数组');
  const stageIds = new Set<string>();
  const sceneOwner = new Map<string, string>();
  const deps = new Map<string, Set<string>>();
  const plan: StagePlanEntry[] = [];

  const validScene = (id: unknown): id is string => isValidSceneId(id) && (!knownSceneIds || knownSceneIds.has(id));

  for (let i = 0; i < value.length; i++) {
    const row = value[i] as Record<string, unknown> | undefined;
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new Error(`stages[${i}] 必须是对象`);
    }
    if (typeof row.id !== 'string') throw new Error(`stages[${i}] 缺少字符串 id`);
    verifyStageId(row.id);
    if (stageIds.has(row.id)) throw new Error(`stages 中重复定义了舞台 ${row.id}`);
    stageIds.add(row.id);

    if (!validScene(row.source_scene)) {
      throw new Error(
        `舞台 ${row.id} 的 source_scene 无效或不在镜头清单中：${goQuote(String(row.source_scene ?? ''))}`,
      );
    }
    if (!Array.isArray(row.shots) || row.shots.length === 0) {
      throw new Error(`舞台 ${row.id} 的 shots 必须是非空数组`);
    }

    let sharedRuntimes: filmstyle.SharedRuntimeRef[] | undefined;
    if (row.shared_runtimes !== undefined) {
      if (!Array.isArray(row.shared_runtimes)) throw new Error(`舞台 ${row.id} 的 shared_runtimes 必须是数组`);
      sharedRuntimes = row.shared_runtimes.map((item, j) => {
        const normalized = filmstyle.normalizeSharedRuntimeRef(item);
        if (!normalized) throw new Error(`舞台 ${row.id} 的 shared_runtimes[${j}] 不合法`);
        return typeof item === 'string' ? normalized.id : { id: normalized.id, to: normalized.to };
      });
    }

    const stageSceneIds = new Set<string>();
    const shots: StagePlanShot[] = [];
    let hasMaster = false;

    for (let j = 0; j < row.shots.length; j++) {
      const s = row.shots[j] as Record<string, unknown> | undefined;
      if (!s || typeof s !== 'object' || Array.isArray(s)) {
        throw new Error(`舞台 ${row.id} 的 shots[${j}] 必须是对象`);
      }
      if (!validScene(s.scene_id)) {
        throw new Error(`舞台 ${row.id} 的 shots[${j}].scene_id 无效或不在镜头清单中`);
      }
      if (sceneOwner.has(s.scene_id)) {
        throw new Error(`镜头 ${s.scene_id} 在 stages 计划中重复出现`);
      }
      sceneOwner.set(s.scene_id, row.id);
      stageSceneIds.add(s.scene_id);

      const role = s.role;
      if (role !== 'master' && role !== 'shot') {
        throw new Error(`舞台 ${row.id} 的 shots[${j}].role 必须是 "master" 或 "shot"`);
      }
      if (role === 'master') {
        if (s.scene_id !== row.source_scene) {
          throw new Error(
            `舞台 ${row.id} 的 master 镜头 (${s.scene_id}) 必须与 source_scene (${row.source_scene}) 一致`,
          );
        }
        hasMaster = true;
      } else if (s.scene_id === row.source_scene) {
        throw new Error(`舞台 ${row.id} 的 source_scene (${row.source_scene}) 的 role 必须是 "master"`);
      }

      const camera = typeof s.camera === 'string' ? s.camera.trim() : '';
      if (!camera) throw new Error(`舞台 ${row.id} 的 shots[${j}] 缺少非空 camera`);

      let enterFrom: string | undefined;
      if (s.enter_state_from !== undefined && s.enter_state_from !== '') {
        if (!validScene(s.enter_state_from)) {
          throw new Error(
            `舞台 ${row.id} 的 shots[${j}].enter_state_from 无效：${goQuote(String(s.enter_state_from))}`,
          );
        }
        if (s.enter_state_from === s.scene_id) {
          throw new Error(`镜头 ${s.scene_id} 的 enter_state_from 不能引用自身`);
        }
        if (role === 'master') {
          throw new Error(`主舞台镜头 ${s.scene_id} 不得设置 enter_state_from`);
        }
        enterFrom = s.enter_state_from;
      }

      const cameraTransition = parseTransitionPlan(
        s.camera_transition,
        `舞台 ${row.id} 的 shots[${j}].camera_transition`,
      );
      const actorOverrides = parseActorOverridesPlan(
        s.actor_overrides,
        `舞台 ${row.id} 的 shots[${j}].actor_overrides`,
      );

      shots.push({
        scene_id: s.scene_id,
        role,
        camera,
        ...(cameraTransition ? { camera_transition: cameraTransition } : {}),
        ...(enterFrom ? { enter_state_from: enterFrom } : {}),
        ...(actorOverrides ? { actor_overrides: actorOverrides } : {}),
      });
    }

    if (!hasMaster) {
      throw new Error(`舞台 ${row.id} 的 shots 必须包含 source_scene (${row.source_scene}) 作为 master`);
    }

    // 校验 enter_state_from 必须属于同一舞台，并记录 DAG 依赖边。
    for (const shot of shots) {
      const req = deps.get(shot.scene_id) ?? new Set<string>();
      if (shot.role === 'shot') req.add(row.source_scene);
      if (shot.enter_state_from) {
        if (!stageSceneIds.has(shot.enter_state_from)) {
          throw new Error(
            `镜头 ${shot.scene_id} 的 enter_state_from (${shot.enter_state_from}) 必须属于同一舞台 ${row.id}`,
          );
        }
        req.add(shot.enter_state_from);
      }
      if (req.size > 0) deps.set(shot.scene_id, req);
    }

    plan.push({
      id: row.id,
      source_scene: row.source_scene,
      ...(sharedRuntimes ? { shared_runtimes: sharedRuntimes } : {}),
      shots,
    });
  }

  // DFS 检测 DAG 环路。
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const visit = (id: string) => {
    if (visiting.has(id)) {
      const chain = [...visiting, id].join(' → ');
      throw new Error(`共享舞台存在循环依赖：${chain}`);
    }
    if (visited.has(id)) return;
    visiting.add(id);
    for (const upstream of deps.get(id) ?? []) visit(upstream);
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of deps.keys()) visit(id);

  return plan;
}

/** 读取项目的 production/stage-plan.json（不存在时返回空数组）。 */
export function loadStagePlan(root: string): StagePlanEntry[] {
  if (!root) return [];
  const file = path.join(root, StagePlanFile);
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info) return [];
  if (!info.isFile() || info.isSymbolicLink() || fs.lstatSync(path.dirname(file)).isSymbolicLink()) {
    throw new Error(`${StagePlanFile} 必须是项目内的普通文件`);
  }
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (value?.schema !== 1) throw new Error(`${StagePlanFile} 的 schema 必须为 1`);
  return parseStagePlan(value.stages);
}

/** 按拓扑顺序返回单个舞台的全部镜头（主镜头在前，状态链上游在前）。 */
export function topologicalStageShots(entry: StagePlanEntry): StagePlanShot[] {
  const byId = new Map(entry.shots.map((s) => [s.scene_id, s]));
  const visited = new Set<string>();
  const ordered: StagePlanShot[] = [];
  const visit = (id: string) => {
    if (visited.has(id)) return;
    const shot = byId.get(id);
    if (!shot) return;
    if (shot.role === 'shot' && entry.source_scene !== id) visit(entry.source_scene);
    if (shot.enter_state_from) visit(shot.enter_state_from);
    visited.add(id);
    ordered.push(shot);
  };
  for (const shot of entry.shots) visit(shot.scene_id);
  return ordered;
}
