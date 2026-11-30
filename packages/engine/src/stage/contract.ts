/**
 * 持久化共享舞台（Shared Stage）契约解析与目录校验。
 *
 * 每个已登记舞台位于 `production/stages/<id>/`，包含：
 * - `stage.json`（schema: 1，声明 engine/entry/world_seed/actors/cameras/lighting/shared_runtimes）
 * - `entry` 指定的纯 ESM 入口文件（导出 `createStage({ canvas, sceneData, enterState })`）
 * - `README.md`（写清舞台接口、可用机位与可覆盖角色属性）
 */
import fs from 'node:fs';
import path from 'node:path';
import * as filmstyle from '../filmstyle';
import { goQuote } from '../gofmt';

export const StageContractSchema = 1;
export const StagesDir = 'production/stages';
export const StagePlanFile = 'production/stage-plan.json';
export const StageMountDir = 'stage';
export const StageExportPrefix = 'export/stage-';
export const StageContractFile = 'stage.json';
export const StageReadmeFile = 'README.md';
export const StageEnterStateFile = 'enter-state.json';
export const StageExitStateFile = 'state-exit.json';
export const MaxStageBytes = 10 * 1024 * 1024;

export type StageEngine = 'threejs' | 'webgl2' | 'canvas2d' | 'dom';

const validEngines = new Set<string>(['threejs', 'webgl2', 'canvas2d', 'dom']);
const stageIdPattern = /^[a-z][a-z0-9-]{0,39}$/;
const sceneIdPattern = /^[a-z0-9][a-z0-9_-]{0,99}$/i;
const knownContractKeys = new Set([
  'schema',
  'id',
  'engine',
  'entry',
  'world_seed',
  'actors',
  'cameras',
  'lighting',
  'shared_runtimes',
]);

export type Vec3 = [number, number, number];

export interface StageActorSpec {
  id: string;
  kind?: string;
  initial_position?: Vec3;
  initial_rotation?: Vec3;
  initial_scale?: Vec3;
  visible?: boolean;
  meta?: Record<string, unknown>;
}

export interface StageCameraSpec {
  id: string;
  position: Vec3;
  target: Vec3;
  up?: Vec3;
  fov?: number;
  zoom?: number;
  roll?: number;
  near?: number;
  far?: number;
}

export interface StageLightPoint {
  color?: string;
  intensity?: number;
  position?: Vec3;
}

export interface StageLightingSpec {
  preset?: string;
  background?: string;
  ambient?: { color?: string; intensity?: number };
  key?: StageLightPoint;
  fill?: StageLightPoint;
  fog?: { color?: string; near?: number; far?: number };
}

export interface StageContract {
  schema: 1;
  id: string;
  engine: StageEngine;
  entry: string;
  world_seed: number;
  actors: StageActorSpec[];
  cameras: StageCameraSpec[];
  lighting: StageLightingSpec;
  shared_runtimes?: filmstyle.SharedRuntimeRef[];
}

export function verifyStageId(id: string): void {
  if (typeof id !== 'string' || !stageIdPattern.test(id)) {
    throw new Error(`stage id 必须以小写字母开头，只含小写字母、数字与 -（最长 40 字符）：${goQuote(String(id))}`);
  }
}

export function isValidSceneId(id: unknown): id is string {
  return typeof id === 'string' && sceneIdPattern.test(id);
}

export function stageDir(root: string, id: string): string {
  verifyStageId(id);
  return path.join(root, StagesDir, id);
}

export function stageExportRel(id: string): string {
  verifyStageId(id);
  return `${StageExportPrefix}${id}`;
}

export function stageExitStatePath(sceneDir: string): string {
  return path.join(sceneDir, StageExitStateFile);
}

function asRecord(val: unknown, label: string): Record<string, unknown> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) {
    throw new Error(`${label} 必须是 JSON 对象`);
  }
  return val as Record<string, unknown>;
}

function parseVec3(val: unknown, label: string): Vec3 {
  if (!Array.isArray(val) || val.length !== 3 || !val.every((v) => typeof v === 'number' && Number.isFinite(v))) {
    throw new Error(`${label} 必须是含 3 个有限数字的数组`);
  }
  return [val[0] as number, val[1] as number, val[2] as number];
}

function parseOptionalFinite(val: unknown, label: string, positive = false): number | undefined {
  if (val === undefined) return undefined;
  if (typeof val !== 'number' || !Number.isFinite(val) || (positive && val <= 0)) {
    throw new Error(`${label} 必须是${positive ? '正' : ''}有限数字`);
  }
  return val;
}

function parseActors(raw: unknown): StageActorSpec[] {
  if (!Array.isArray(raw)) throw new Error('stage.json 的 actors 必须是数组');
  const seen = new Set<string>();
  const out: StageActorSpec[] = [];
  for (let i = 0; i < raw.length; i++) {
    const obj = asRecord(raw[i], `actors[${i}]`);
    const id = typeof obj.id === 'string' ? obj.id.trim() : '';
    if (!id) throw new Error(`actors[${i}] 缺少非空 id`);
    if (seen.has(id)) throw new Error(`stage.json 的 actors 中 id 重复：${id}`);
    seen.add(id);
    const spec: StageActorSpec = { id };
    if (obj.kind !== undefined) {
      if (typeof obj.kind !== 'string' || !obj.kind.trim()) throw new Error(`actors[${i}].kind 必须是非空字符串`);
      spec.kind = obj.kind.trim();
    }
    if (obj.initial_position !== undefined)
      spec.initial_position = parseVec3(obj.initial_position, `actors[${i}].initial_position`);
    if (obj.initial_rotation !== undefined)
      spec.initial_rotation = parseVec3(obj.initial_rotation, `actors[${i}].initial_rotation`);
    if (obj.initial_scale !== undefined)
      spec.initial_scale = parseVec3(obj.initial_scale, `actors[${i}].initial_scale`);
    if (obj.visible !== undefined) {
      if (typeof obj.visible !== 'boolean') throw new Error(`actors[${i}].visible 必须是布尔值`);
      spec.visible = obj.visible;
    }
    if (obj.meta !== undefined) spec.meta = asRecord(obj.meta, `actors[${i}].meta`);
    out.push(spec);
  }
  return out;
}

function parseCameras(raw: unknown): StageCameraSpec[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('stage.json 的 cameras 必须是非空数组');
  const seen = new Set<string>();
  const out: StageCameraSpec[] = [];
  for (let i = 0; i < raw.length; i++) {
    const obj = asRecord(raw[i], `cameras[${i}]`);
    const id = typeof obj.id === 'string' ? obj.id.trim() : '';
    if (!id) throw new Error(`cameras[${i}] 缺少非空 id`);
    if (seen.has(id)) throw new Error(`stage.json 的 cameras 中 id 重复：${id}`);
    seen.add(id);
    const cam: StageCameraSpec = {
      id,
      position: parseVec3(obj.position, `cameras[${i}].position`),
      target: parseVec3(obj.target, `cameras[${i}].target`),
    };
    if (obj.up !== undefined) cam.up = parseVec3(obj.up, `cameras[${i}].up`);
    const fov = parseOptionalFinite(obj.fov, `cameras[${i}].fov`, true);
    if (fov !== undefined) {
      if (fov >= 180) throw new Error(`cameras[${i}].fov 必须小于 180`);
      cam.fov = fov;
    }
    const zoom = parseOptionalFinite(obj.zoom, `cameras[${i}].zoom`, true);
    if (zoom !== undefined) cam.zoom = zoom;
    const roll = parseOptionalFinite(obj.roll, `cameras[${i}].roll`);
    if (roll !== undefined) cam.roll = roll;
    const near = parseOptionalFinite(obj.near, `cameras[${i}].near`, true);
    if (near !== undefined) cam.near = near;
    const far = parseOptionalFinite(obj.far, `cameras[${i}].far`, true);
    if (far !== undefined) cam.far = far;
    if (near !== undefined && far !== undefined && near >= far) {
      throw new Error(`cameras[${i}].near 必须小于 far`);
    }
    out.push(cam);
  }
  return out;
}

function parseLighting(raw: unknown): StageLightingSpec {
  const obj = asRecord(raw, 'stage.json 的 lighting');
  const out: StageLightingSpec = {};
  if (obj.preset !== undefined) {
    if (typeof obj.preset !== 'string') throw new Error('lighting.preset 必须是字符串');
    out.preset = obj.preset;
  }
  if (obj.background !== undefined) {
    if (typeof obj.background !== 'string') throw new Error('lighting.background 必须是字符串');
    out.background = obj.background;
  }
  if (obj.ambient !== undefined) {
    const a = asRecord(obj.ambient, 'lighting.ambient');
    out.ambient = {
      ...(typeof a.color === 'string' ? { color: a.color } : {}),
      ...(a.intensity !== undefined
        ? { intensity: parseOptionalFinite(a.intensity, 'lighting.ambient.intensity') }
        : {}),
    };
  }
  for (const key of ['key', 'fill'] as const) {
    if (obj[key] !== undefined) {
      const lp = asRecord(obj[key], `lighting.${key}`);
      out[key] = {
        ...(typeof lp.color === 'string' ? { color: lp.color } : {}),
        ...(lp.intensity !== undefined
          ? { intensity: parseOptionalFinite(lp.intensity, `lighting.${key}.intensity`) }
          : {}),
        ...(lp.position !== undefined ? { position: parseVec3(lp.position, `lighting.${key}.position`) } : {}),
      };
    }
  }
  if (obj.fog !== undefined) {
    const fog = asRecord(obj.fog, 'lighting.fog');
    out.fog = {
      ...(typeof fog.color === 'string' ? { color: fog.color } : {}),
      ...(fog.near !== undefined ? { near: parseOptionalFinite(fog.near, 'lighting.fog.near') } : {}),
      ...(fog.far !== undefined ? { far: parseOptionalFinite(fog.far, 'lighting.fog.far') } : {}),
    };
  }
  return out;
}

/** 严格解析并校验 stage.json 契约内容。 */
export function parseStageContract(raw: unknown, expectedId?: string): StageContract {
  const obj = asRecord(raw, StageContractFile);
  for (const key of Object.keys(obj)) {
    if (!knownContractKeys.has(key)) throw new Error(`${StageContractFile} 含未知字段：${goQuote(key)}`);
  }
  if (obj.schema !== StageContractSchema) {
    throw new Error(`${StageContractFile} 的 schema 必须为 ${StageContractSchema}`);
  }
  if (typeof obj.id !== 'string') throw new Error(`${StageContractFile} 缺少字符串 id`);
  verifyStageId(obj.id);
  if (expectedId !== undefined && obj.id !== expectedId) {
    throw new Error(`${StageContractFile} 的 id (${obj.id}) 与目标舞台名 (${expectedId}) 不一致`);
  }
  if (typeof obj.engine !== 'string' || !validEngines.has(obj.engine)) {
    throw new Error(`${StageContractFile} 的 engine 必须是 threejs / webgl2 / canvas2d / dom 之一`);
  }
  const entry = typeof obj.entry === 'string' ? obj.entry.trim() : '';
  if (
    !entry ||
    entry.startsWith('/') ||
    entry.includes('\\') ||
    entry.split('/').some((seg) => seg === '' || seg === '.' || seg === '..' || seg.startsWith('.')) ||
    !/\.m?js$/i.test(entry)
  ) {
    throw new Error(`${StageContractFile} 的 entry 必须是舞台目录内合法的 .js / .mjs 相对路径：${goQuote(entry)}`);
  }
  if (typeof obj.world_seed !== 'number' || !Number.isFinite(obj.world_seed)) {
    throw new Error(`${StageContractFile} 的 world_seed 必须是有限数字`);
  }
  const actors = parseActors(obj.actors);
  const cameras = parseCameras(obj.cameras);
  const lighting = parseLighting(obj.lighting);
  let sharedRuntimes: filmstyle.SharedRuntimeRef[] | undefined;
  if (obj.shared_runtimes !== undefined) {
    if (!Array.isArray(obj.shared_runtimes)) throw new Error(`${StageContractFile} 的 shared_runtimes 必须是数组`);
    sharedRuntimes = obj.shared_runtimes.map((item, idx) => {
      const normalized = filmstyle.normalizeSharedRuntimeRef(item);
      if (!normalized) throw new Error(`${StageContractFile} 的 shared_runtimes[${idx}] 不合法`);
      return typeof item === 'string' ? normalized.id : { id: normalized.id, to: normalized.to };
    });
  }
  return {
    schema: StageContractSchema,
    id: obj.id,
    engine: obj.engine as StageEngine,
    entry,
    world_seed: obj.world_seed,
    actors,
    cameras,
    lighting,
    ...(sharedRuntimes ? { shared_runtimes: sharedRuntimes } : {}),
  };
}

/** 递归列出舞台目录内的普通文件（跳过点开头，拒收符号链接与其他特殊文件）。 */
export function listStageFiles(dir: string, prefix = ''): string[] {
  const out: string[] = [];
  for (const name of fs.readdirSync(path.join(dir, prefix)).sort()) {
    if (name.startsWith('.')) continue;
    const rel = prefix ? `${prefix}/${name}` : name;
    const info = fs.lstatSync(path.join(dir, rel));
    if (info.isSymbolicLink()) throw new Error(`共享舞台里不能包含符号链接：${rel}`);
    if (info.isDirectory()) out.push(...listStageFiles(dir, rel));
    else if (info.isFile()) out.push(rel);
    else throw new Error(`共享舞台里只能包含普通文件：${rel}`);
  }
  return out;
}

/** 读取并校验舞台目录的 stage.json 与入口文件存在性。 */
export function loadStageContract(stageDirectory: string, expectedId?: string): StageContract {
  const contractFile = path.join(stageDirectory, StageContractFile);
  const info = fs.lstatSync(contractFile, { throwIfNoEntry: false });
  if (!info) throw new Error(`找不到共享舞台契约：${contractFile}`);
  if (info.isSymbolicLink() || !info.isFile()) throw new Error(`${StageContractFile} 必须是普通文件：${contractFile}`);
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(contractFile, 'utf8'));
  } catch (err) {
    throw new Error(`解析 ${StageContractFile} 失败：${(err as Error).message}`, { cause: err });
  }
  const contract = parseStageContract(raw, expectedId);
  const entryPath = path.join(stageDirectory, contract.entry);
  const entryInfo = fs.lstatSync(entryPath, { throwIfNoEntry: false });
  if (!entryInfo || entryInfo.isSymbolicLink() || !entryInfo.isFile()) {
    throw new Error(`共享舞台缺少入口文件 ${contract.entry}：${stageDirectory}`);
  }
  return contract;
}

/** 完整校验舞台目录（普通文件、无符号链接、stage.json、README.md、入口 JS 与 10MB 上限）。 */
export function validateStageDirectory(
  stageDirectory: string,
  expectedId?: string,
): { contract: StageContract; files: string[]; bytes: number } {
  const stat = fs.lstatSync(stageDirectory, { throwIfNoEntry: false });
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`共享舞台必须是一个普通目录：${stageDirectory}`);
  }
  const files = listStageFiles(stageDirectory);
  if (!files.includes(StageContractFile)) {
    throw new Error(`共享舞台目录缺少 ${StageContractFile}：${stageDirectory}`);
  }
  if (!files.includes(StageReadmeFile)) {
    throw new Error(`共享舞台目录缺少 ${StageReadmeFile}：${stageDirectory}`);
  }
  const contract = loadStageContract(stageDirectory, expectedId);
  if (!files.includes(contract.entry)) {
    throw new Error(`共享舞台入口 ${contract.entry} 不在目录普通文件清单中：${stageDirectory}`);
  }
  let bytes = 0;
  for (const rel of files) bytes += fs.statSync(path.join(stageDirectory, rel)).size;
  if (bytes > MaxStageBytes) {
    throw new Error(`共享舞台体积超限（${bytes} 字节，上限 ${MaxStageBytes} 字节）：请将大模型或贴图精简后再登记`);
  }
  return { contract, files, bytes };
}
