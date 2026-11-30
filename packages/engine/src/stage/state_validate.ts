/**
 * 共享舞台末帧状态快照（state-exit.json）的数据模型、无 NaN/越界校验、确定性 SHA-256 与磁盘读写。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { marshalIndent, sortedKeys } from '../gojson';

export const StageExitStateSchema = 1;
const maxCoordAbs = 1e6;

export interface StageCameraState {
  id?: string;
  position: [number, number, number];
  target: [number, number, number];
  up?: [number, number, number];
  quaternion?: [number, number, number, number];
  fov?: number;
  zoom?: number;
  roll?: number;
  near?: number;
  far?: number;
}

export interface StageActorState {
  id: string;
  position?: [number, number, number];
  rotation?: [number, number, number];
  quaternion?: [number, number, number, number];
  scale?: [number, number, number];
  matrix?: number[];
  visible?: boolean;
  custom?: Record<string, number | string | boolean>;
}

export interface StageLightingState {
  preset?: string;
  ambient_intensity?: number;
  key_intensity?: number;
  key_position?: [number, number, number];
  fill_intensity?: number;
  background?: string;
  exposure?: number;
  custom?: Record<string, number | string | boolean>;
}

export interface StageExitState {
  schema: 1;
  stage_id?: string;
  stage_sha256?: string;
  scene_id?: string;
  frame: number;
  at_seconds: number;
  camera: StageCameraState;
  actors: Record<string, StageActorState>;
  lighting: StageLightingState;
  sha256: string;
  extract_elapsed_ms: number;
}

export interface StageStateExpected {
  stageId?: string;
  sceneId?: string;
  stageSha256?: string;
}

function assertFiniteNum(val: unknown, label: string, min = -maxCoordAbs, max = maxCoordAbs): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new Error(`舞台状态 ${label} 含 NaN 或非有限数值`);
  }
  if (val < min || val > max) {
    throw new Error(`舞台状态 ${label} 越界（${val} 不在 [${min}, ${max}]）`);
  }
  return Object.is(val, -0) ? 0 : val;
}

function parseTuple3(val: unknown, label: string): [number, number, number] {
  if (!Array.isArray(val) || val.length !== 3) throw new Error(`舞台状态 ${label} 必须是长度为 3 的数组`);
  return [
    assertFiniteNum(val[0], `${label}[0]`),
    assertFiniteNum(val[1], `${label}[1]`),
    assertFiniteNum(val[2], `${label}[2]`),
  ];
}

function parseQuat4(val: unknown, label: string): [number, number, number, number] {
  if (!Array.isArray(val) || val.length !== 4) throw new Error(`舞台状态 ${label} 必须是长度为 4 的四元数`);
  const q: [number, number, number, number] = [
    assertFiniteNum(val[0], `${label}[0]`, -1.05, 1.05),
    assertFiniteNum(val[1], `${label}[1]`, -1.05, 1.05),
    assertFiniteNum(val[2], `${label}[2]`, -1.05, 1.05),
    assertFiniteNum(val[3], `${label}[3]`, -1.05, 1.05),
  ];
  const len = Math.hypot(q[0], q[1], q[2], q[3]);
  if (len < 0.9 || len > 1.1) throw new Error(`舞台状态 ${label} 不是有效的单位四元数（模长=${len.toFixed(4)}）`);
  return q;
}

function parsePrimitiveMap(val: unknown, label: string): Record<string, number | string | boolean> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) throw new Error(`舞台状态 ${label} 必须是键值对象`);
  const out: Record<string, number | string | boolean> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (typeof v === 'number') out[k] = assertFiniteNum(v, `${label}.${k}`);
    else if (typeof v === 'string' || typeof v === 'boolean') out[k] = v;
    else throw new Error(`舞台状态 ${label}.${k} 仅支持有限数字、字符串或布尔值`);
  }
  return sortedKeys(out);
}

function validateCameraState(raw: unknown): StageCameraState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('舞台状态缺少有效的 camera 对象');
  const o = raw as Record<string, unknown>;
  const cam: StageCameraState = {
    ...(typeof o.id === 'string' && o.id ? { id: o.id } : {}),
    position: parseTuple3(o.position, 'camera.position'),
    target: parseTuple3(o.target, 'camera.target'),
  };
  if (o.up !== undefined) cam.up = parseTuple3(o.up, 'camera.up');
  if (o.quaternion !== undefined) cam.quaternion = parseQuat4(o.quaternion, 'camera.quaternion');
  if (o.fov !== undefined) cam.fov = assertFiniteNum(o.fov, 'camera.fov', 1, 179);
  if (o.zoom !== undefined) cam.zoom = assertFiniteNum(o.zoom, 'camera.zoom', 1e-4, 1e4);
  if (o.roll !== undefined) cam.roll = assertFiniteNum(o.roll, 'camera.roll', -100, 100);
  if (o.near !== undefined) cam.near = assertFiniteNum(o.near, 'camera.near', 1e-6, maxCoordAbs);
  if (o.far !== undefined) cam.far = assertFiniteNum(o.far, 'camera.far', 1e-5, maxCoordAbs);
  return cam;
}

function validateActorsState(raw: unknown): Record<string, StageActorState> {
  if (!raw || typeof raw !== 'object') throw new Error('舞台状态缺少 actors 字段');
  const entries: Array<[string, Record<string, unknown>]> = Array.isArray(raw)
    ? raw.map((item, idx) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`actors[${idx}] 必须是对象`);
        const rec = item as Record<string, unknown>;
        const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `actor-${idx}`;
        return [id, rec];
      })
    : Object.entries(raw as Record<string, unknown>).map(([k, v]) => {
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`actors.${k} 必须是对象`);
        return [k, v as Record<string, unknown>];
      });
  const out: Record<string, StageActorState> = {};
  for (const [id, rec] of entries) {
    const actor: StageActorState = { id };
    if (rec.position !== undefined) actor.position = parseTuple3(rec.position, `actors.${id}.position`);
    if (rec.rotation !== undefined) actor.rotation = parseTuple3(rec.rotation, `actors.${id}.rotation`);
    if (rec.quaternion !== undefined) actor.quaternion = parseQuat4(rec.quaternion, `actors.${id}.quaternion`);
    if (rec.scale !== undefined) actor.scale = parseTuple3(rec.scale, `actors.${id}.scale`);
    if (rec.matrix !== undefined) {
      if (!Array.isArray(rec.matrix) || rec.matrix.length !== 16) {
        throw new Error(`舞台状态 actors.${id}.matrix 必须是长度 16 的矩阵数组`);
      }
      actor.matrix = rec.matrix.map((v, idx) => assertFiniteNum(v, `actors.${id}.matrix[${idx}]`));
    }
    if (rec.visible !== undefined) {
      if (typeof rec.visible !== 'boolean') throw new Error(`actors.${id}.visible 必须是布尔值`);
      actor.visible = rec.visible;
    }
    if (rec.custom !== undefined) actor.custom = parsePrimitiveMap(rec.custom, `actors.${id}.custom`);
    out[id] = actor;
  }
  return sortedKeys(out);
}

function validateLightingState(raw: unknown): StageLightingState {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('舞台状态 lighting 必须是对象');
  const o = raw as Record<string, unknown>;
  const out: StageLightingState = {};
  if (o.preset !== undefined) {
    if (typeof o.preset !== 'string') throw new Error('lighting.preset 必须是字符串');
    out.preset = o.preset;
  }
  if (o.background !== undefined) {
    if (typeof o.background !== 'string') throw new Error('lighting.background 必须是字符串');
    out.background = o.background;
  }
  if (o.ambient_intensity !== undefined)
    out.ambient_intensity = assertFiniteNum(o.ambient_intensity, 'lighting.ambient_intensity', 0, 100);
  if (o.key_intensity !== undefined)
    out.key_intensity = assertFiniteNum(o.key_intensity, 'lighting.key_intensity', 0, 100);
  if (o.key_position !== undefined) out.key_position = parseTuple3(o.key_position, 'lighting.key_position');
  if (o.fill_intensity !== undefined)
    out.fill_intensity = assertFiniteNum(o.fill_intensity, 'lighting.fill_intensity', 0, 100);
  if (o.exposure !== undefined) out.exposure = assertFiniteNum(o.exposure, 'lighting.exposure', 0, 100);
  if (o.custom !== undefined) out.custom = parsePrimitiveMap(o.custom, 'lighting.custom');
  return out;
}

/** 计算确定性状态载荷的 SHA-256（不含 extract_elapsed_ms 墙钟耗时）。 */
export function computeStageStateSha256(payload: Omit<StageExitState, 'sha256' | 'extract_elapsed_ms'>): string {
  return crypto.createHash('sha256').update(marshalIndent(payload)).digest('hex');
}

/** 校验原始浏览器导出的状态并补齐 schema、确定性 sha256 与提取耗时。 */
export function finalizeStageExitState(
  raw: unknown,
  meta: {
    frame: number;
    atSeconds: number;
    stageId?: string;
    stageSha256?: string;
    sceneId?: string;
    elapsedMs: number;
  },
): StageExitState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('window.__onsetStage.exportState() 必须返回有效状态对象');
  }
  const o = raw as Record<string, unknown>;
  const frame = Number.isInteger(meta.frame) && meta.frame >= 0 ? meta.frame : 0;
  const atSeconds = assertFiniteNum(meta.atSeconds, 'at_seconds', 0, 1e6);
  const stageSha =
    meta.stageSha256 ?? (typeof o.stage_sha256 === 'string' && o.stage_sha256 ? o.stage_sha256 : undefined);
  const base: Omit<StageExitState, 'sha256' | 'extract_elapsed_ms'> = {
    schema: StageExitStateSchema,
    ...(meta.stageId ? { stage_id: meta.stageId } : typeof o.stage_id === 'string' ? { stage_id: o.stage_id } : {}),
    ...(stageSha ? { stage_sha256: stageSha } : {}),
    ...(meta.sceneId ? { scene_id: meta.sceneId } : typeof o.scene_id === 'string' ? { scene_id: o.scene_id } : {}),
    frame,
    at_seconds: Number(atSeconds.toFixed(6)),
    camera: validateCameraState(o.camera),
    actors: validateActorsState(o.actors ?? {}),
    lighting: validateLightingState(o.lighting),
  };
  const sha256 = computeStageStateSha256(base);
  return { ...base, sha256, extract_elapsed_ms: Math.max(0, Math.round(meta.elapsedMs)) };
}

export function writeStageExitState(state: StageExitState, dest: string): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  atomicWrite(dest, marshalIndent(state) + '\n', 0o644);
}

/** 读取并校验已落盘的 state-exit.json（强制非空 SHA-256 与可选舞台/镜头/版本绑定核对）。 */
export function loadStageExitState(filePath: string, expected?: StageStateExpected): StageExitState {
  const info = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (!info || info.isSymbolicLink() || !info.isFile()) {
    throw new Error(`找不到合法的状态交接文件：${filePath}`);
  }
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
  if (raw?.schema !== StageExitStateSchema) throw new Error(`state-exit.json 的 schema 必须为 ${StageExitStateSchema}`);
  const frame = typeof raw.frame === 'number' && Number.isInteger(raw.frame) && raw.frame >= 0 ? raw.frame : -1;
  if (frame < 0) throw new Error('state-exit.json 的 frame 必须是非负整数');
  if (typeof raw.sha256 !== 'string' || raw.sha256.trim() === '') {
    throw new Error('state-exit.json 缺少有效的非空 sha256 校验和');
  }
  const atSeconds = assertFiniteNum(raw.at_seconds, 'at_seconds', 0, 1e6);
  const elapsedMs =
    typeof raw.extract_elapsed_ms === 'number' && Number.isFinite(raw.extract_elapsed_ms) ? raw.extract_elapsed_ms : 0;
  const validated = finalizeStageExitState(raw, {
    frame,
    atSeconds,
    stageId: typeof raw.stage_id === 'string' ? raw.stage_id : undefined,
    stageSha256: typeof raw.stage_sha256 === 'string' ? raw.stage_sha256 : undefined,
    sceneId: typeof raw.scene_id === 'string' ? raw.scene_id : undefined,
    elapsedMs,
  });
  if (raw.sha256 !== validated.sha256) {
    throw new Error(`state-exit.json 校验和不匹配（记录 ${raw.sha256}，实算 ${validated.sha256}）`);
  }
  if (expected?.stageId && validated.stage_id !== expected.stageId) {
    throw new Error(
      `state-exit.json 的 stage_id 不匹配（期望 ${expected.stageId}，实际 ${validated.stage_id ?? '空'}）`,
    );
  }
  if (expected?.sceneId && validated.scene_id !== expected.sceneId) {
    throw new Error(
      `state-exit.json 的 scene_id 不匹配（期望 ${expected.sceneId}，实际 ${validated.scene_id ?? '空'}）`,
    );
  }
  if (expected?.stageSha256 && validated.stage_sha256 !== expected.stageSha256) {
    throw new Error(
      `state-exit.json 绑定的舞台版本已过期（记录 ${validated.stage_sha256 ?? '无'}，当前舞台 ${expected.stageSha256}）：请重渲或重新抽取上游镜头状态`,
    );
  }
  return validated;
}
