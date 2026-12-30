/**
 * Clean-room declarative Blender JSON op contract and strict validator.
 * Workflow inspired by sixtysevenlf/dsh-blender-plugin (BSD-3-Clause); no source copied.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { compareBytes } from '../gojson';
import { BlenderDenoisePresets, BlenderDevicePresets } from './device-presets';
import {
  type ArmatureBoneSpec,
  Axes,
  BindModes,
  type BlenderOp,
  type BlenderOpBatch,
  type BlenderOpDryRunPlan,
  type BlenderOpDryRunStep,
  BlenderOpFamilies,
  type BlenderOpFamily,
  BlenderOpSchemaVersion,
  BoolOps,
  InterpModes,
  KeyProps,
  LightTypes,
  MaxMeshSegments,
  MaxNameLength,
  MaxOpsPerBatch,
  MaxSafeCoord,
  MaxSafeDimension,
  MaxSubdivLevels,
  ModifierTypes,
  Primitives,
  RenderEngines,
} from './ops-types';
import { existingFile, safePath } from './paths';

export {
  type ArmatureBoneSpec,
  type BlenderOp,
  type BlenderOpBatch,
  type BlenderOpDryRunPlan,
  type BlenderOpDryRunStep,
  BlenderOpFamilies,
  type BlenderOpFamily,
  BlenderOpSchemaVersion,
  MaxMeshSegments,
  MaxNameLength,
  MaxOpsPerBatch,
  MaxSafeCoord,
  MaxSafeDimension,
  MaxSubdivLevels,
  type Rgb,
  type Rgba,
  type Vec3,
} from './ops-types';

const ForbiddenKeys = new Set(['code', 'python', 'script', 'eval', 'exec', 'driver', 'expression', 'bpy']);
const SafeNameRe = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,62}$/;

type Rec = Record<string, unknown>;
type Rule = (v: unknown, label: string) => unknown;
type Schema = Record<string, [Rule, true?]>;

function asObj(v: unknown, label: string): Rec {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${label} 必须是 JSON 对象`);
  return v as Rec;
}
function checkKeys(obj: Rec, allowed: readonly string[], label: string): void {
  const allow = new Set(allowed);
  for (const key of Object.keys(obj)) {
    if (ForbiddenKeys.has(key.toLowerCase())) throw new Error(`${label} 禁止注入原始代码字段：${key}`);
    if (!allow.has(key)) throw new Error(`${label} 包含未知字段：${key}`);
  }
}
const sName: Rule = (v, l) => {
  if (typeof v !== 'string') throw new Error(`${l} 必须是字符串`);
  const n = v.trim();
  if (!SafeNameRe.test(n) || n.includes('__') || n.includes('..') || n.length > MaxNameLength) {
    throw new Error(`${l} 名称非法（1..${MaxNameLength} 字符，禁用 __ 或 ..）：${v}`);
  }
  return n;
};
const fNum =
  (min: number, max: number, int = false): Rule =>
  (v, l) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
      throw new Error(`${l} 必须是 [${min}, ${max}] 内的有限数字`);
    }
    if (int && !Number.isInteger(v)) throw new Error(`${l} 必须是整数`);
    return v;
  };
const fBool: Rule = (v, l) => {
  if (typeof v !== 'boolean') throw new Error(`${l} 必须是布尔值`);
  return v;
};
const fEnum =
  <T extends string>(allowed: readonly T[]): Rule =>
  (v, l) => {
    if (typeof v !== 'string' || !allowed.includes(v as T)) throw new Error(`${l} 必须是 ${allowed.join(' | ')} 之一`);
    return v;
  };
const fVec =
  (len: number, min: number, max: number, int = false): Rule =>
  (v, l) => {
    if (!Array.isArray(v) || v.length !== len) throw new Error(`${l} 必须是长度为 ${len} 的数字数组`);
    const chk = fNum(min, max, int);
    return v.map((item, i) => chk(item, `${l}[${i}]`));
  };
const fPath =
  (exts: readonly string[]): Rule =>
  (v, l) => {
    if (typeof v !== 'string') throw new Error(`${l} 必须是字符串路径`);
    const cleaned = safePath(v, l);
    if (!exts.includes(path.extname(cleaned).toLowerCase())) throw new Error(`${l} 扩展名必须是 ${exts.join(' | ')}`);
    return cleaned;
  };
const fNames: Rule = (v, l) => {
  if (!Array.isArray(v)) throw new Error(`${l} 必须是字符串数组`);
  return v.map((item, i) => sName(item, `${l}[${i}]`));
};
const fBones: Rule = (v, l) => {
  if (!Array.isArray(v) || v.length < 1 || v.length > 128) throw new Error(`${l} 必须是 1..128 项数组`);
  const seen = new Set<string>();
  const bones = v.map((raw, i) => {
    const b = validateFields(raw, BoneSchema, `${l}[${i}]`) as unknown as ArmatureBoneSpec;
    if (seen.has(b.name)) throw new Error(`${l}[${i}].name 骨骼名重复：${b.name}`);
    seen.add(b.name);
    return b;
  });
  for (const bone of bones) {
    if (bone.parent && (!seen.has(bone.parent) || bone.parent === bone.name)) {
      throw new Error(`${l} 骨骼 parent 引用无效：${bone.name} -> ${bone.parent}`);
    }
  }
  return bones;
};

const coord3 = fVec(3, -MaxSafeCoord, MaxSafeCoord);
const rot3 = fVec(3, -3600, 3600);
const scale3 = fVec(3, 1e-4, MaxSafeDimension);
const rgba4 = fVec(4, 0, 1);
const BoneSchema: Schema = {
  name: [sName, true],
  head: [coord3, true],
  tail: [coord3, true],
  parent: [sName],
  connected: [fBool],
};
const OpSchemas: Record<BlenderOp['op'], Schema> = {
  'scene.reset': { clear_default: [fBool] },
  'scene.configure': {
    engine: [fEnum(RenderEngines)],
    resolution: [fVec(2, 16, 16384, true)],
    fps: [fNum(1, 240)],
    frame_start: [fNum(0, 100_000, true)],
    frame_end: [fNum(1, 100_000, true)],
    samples: [fNum(1, 4096, true)],
    transparent: [fBool],
    device: [fEnum(BlenderDevicePresets)],
    denoise: [fEnum(BlenderDenoisePresets)],
  },
  'mesh.primitive': {
    name: [sName, true],
    primitive: [fEnum(Primitives), true],
    size: [fNum(1e-4, MaxSafeDimension)],
    radius: [fNum(1e-4, MaxSafeDimension)],
    depth: [fNum(1e-4, MaxSafeDimension)],
    segments: [fNum(3, MaxMeshSegments, true)],
    rings: [fNum(3, MaxMeshSegments, true)],
    location: [coord3],
    rotation_deg: [rot3],
    scale: [scale3],
  },
  'mesh.shade': { target: [sName, true], smooth: [fBool, true] },
  'mesh.delete': { target: [sName, true] },
  'transform.set': { target: [sName, true], location: [coord3], rotation_deg: [rot3], scale: [scale3] },
  'transform.parent': { child: [sName, true], parent: [sName, true], keep_transform: [fBool] },
  'material.create_pbr': {
    name: [sName, true],
    base_color: [rgba4],
    metallic: [fNum(0, 1)],
    roughness: [fNum(0, 1)],
    ior: [fNum(1, 3)],
    emission_color: [rgba4],
    emission_strength: [fNum(0, 1000)],
  },
  'material.assign': { target: [sName, true], material: [sName, true], slot: [fNum(0, 64, true)] },
  'light.create': {
    name: [sName, true],
    light_type: [fEnum(LightTypes), true],
    energy: [fNum(0, 1e7)],
    color: [fVec(3, 0, 1)],
    size: [fNum(1e-4, MaxSafeDimension)],
    location: [coord3],
    rotation_deg: [rot3],
  },
  'camera.create': {
    name: [sName, true],
    lens_mm: [fNum(1, 2000)],
    sensor_width_mm: [fNum(1, 200)],
    clip_start: [fNum(1e-4, 1000)],
    clip_end: [fNum(1, 1e6)],
    location: [coord3],
    rotation_deg: [rot3],
    target_point: [coord3],
    set_active: [fBool],
  },
  'modifier.add': {
    target: [sName, true],
    name: [sName, true],
    modifier_type: [fEnum(ModifierTypes), true],
    width: [fNum(0, MaxSafeDimension)],
    segments: [fNum(1, 64, true)],
    levels: [fNum(0, MaxSubdivLevels, true)],
    render_levels: [fNum(0, MaxSubdivLevels, true)],
    thickness: [fNum(-100, 100)],
    count: [fNum(1, 256, true)],
    offset: [coord3],
    axis: [fEnum(Axes)],
    operation: [fEnum(BoolOps)],
    object: [sName],
    apply: [fBool],
  },
  'rig.create_armature': { name: [sName, true], bones: [fBones, true], location: [coord3] },
  'rig.bind_mesh': { mesh: [sName, true], armature: [sName, true], mode: [fEnum(BindModes)] },
  'animation.keyframe': {
    target: [sName, true],
    frame: [fNum(0, 100_000, true), true],
    property: [fEnum(KeyProps), true],
    value: [coord3, true],
    interpolation: [fEnum(InterpModes)],
  },
  'export.glb': { path: [fPath(['.glb', '.gltf']), true], objects: [fNames], apply_modifiers: [fBool] },
  'export.blend': { path: [fPath(['.blend']), true] },
};

function validateFields(raw: unknown, schema: Schema, label: string, extraKeys: readonly string[] = []): Rec {
  const obj = asObj(raw, label);
  checkKeys(obj, [...extraKeys, ...Object.keys(schema)], label);
  const out: Rec = {};
  for (const [key, [rule, required]] of Object.entries(schema)) {
    if (obj[key] === undefined) {
      if (required) throw new Error(`${label}.${key} 是必填字段`);
      continue;
    }
    out[key] = rule(obj[key], `${label}.${key}`);
  }
  return out;
}

function validateOp(raw: unknown, index: number): BlenderOp {
  const label = `ops[${index}]`;
  const o = asObj(raw, label);
  if (typeof o.op !== 'string' || !Object.hasOwn(OpSchemas, o.op)) {
    throw new Error(`${label}.op 不支持的操作：${String(o.op)}`);
  }
  const opName = o.op as BlenderOp['op'];
  const out: Rec = { op: opName, ...validateFields(o, OpSchemas[opName], label, ['op']) };
  if (
    opName === 'scene.configure' &&
    out.frame_start !== undefined &&
    out.frame_end !== undefined &&
    (out.frame_end as number) < (out.frame_start as number)
  ) {
    throw new Error(`${label}.frame_end 不能小于 frame_start`);
  }
  if (opName === 'transform.set' && !out.location && !out.rotation_deg && !out.scale) {
    throw new Error(`${label} 至少需要 location、rotation_deg 或 scale 之一`);
  }
  if (opName === 'transform.parent' && out.child === out.parent) throw new Error(`${label}.child 与 parent 不能相同`);
  if (
    opName === 'camera.create' &&
    out.clip_start !== undefined &&
    out.clip_end !== undefined &&
    (out.clip_end as number) <= (out.clip_start as number)
  ) {
    throw new Error(`${label}.clip_end 必须大于 clip_start`);
  }
  return out as unknown as BlenderOp;
}

export function opFamilyOf(op: BlenderOp | string): BlenderOpFamily {
  const name = typeof op === 'string' ? op : op.op;
  const family = name.split('.')[0] as BlenderOpFamily;
  if (!BlenderOpFamilies.includes(family)) throw new Error(`未知操作族：${name}`);
  return family;
}

export function validateOpBatch(raw: unknown): BlenderOpBatch {
  const obj = asObj(raw, 'ops 批处理');
  checkKeys(obj, ['version', 'name', 'ops'], 'ops 批处理');
  if (obj.version !== BlenderOpSchemaVersion) throw new Error(`ops 批处理 version 必须是 ${BlenderOpSchemaVersion}`);
  const name = obj.name === undefined ? undefined : (sName(obj.name, 'ops 批处理.name') as string);
  if (!Array.isArray(obj.ops) || obj.ops.length < 1 || obj.ops.length > MaxOpsPerBatch) {
    throw new Error(`ops 必须是 1..${MaxOpsPerBatch} 条操作数组`);
  }
  return { version: 1, ...(name ? { name } : {}), ops: obj.ops.map((item, i) => validateOp(item, i)) };
}

export function parseOpBatchFile(filePath: string): { batch: BlenderOpBatch; sha256: string } {
  const raw = fs.readFileSync(existingFile(filePath, 'ops', '.json'));
  return {
    batch: validateOpBatch(JSON.parse(raw.toString('utf8')) as unknown),
    sha256: crypto.createHash('sha256').update(raw).digest('hex'),
  };
}

export function buildDryRunPlan(batch: BlenderOpBatch): BlenderOpDryRunPlan {
  const validated = validateOpBatch(batch);
  const families = new Set<BlenderOpFamily>();
  const outputs: string[] = [];
  const steps: BlenderOpDryRunStep[] = validated.ops.map((op, index) => {
    const family = opFamilyOf(op);
    families.add(family);
    const target =
      'target' in op
        ? op.target
        : 'name' in op
          ? op.name
          : 'child' in op
            ? op.child
            : 'mesh' in op
              ? op.mesh
              : undefined;
    if (op.op === 'export.glb' || op.op === 'export.blend') outputs.push(op.path);
    return { index, op: op.op, family, ...(target ? { target } : {}) };
  });
  return {
    version: 1,
    valid: true,
    ...(validated.name ? { batch_name: validated.name } : {}),
    op_count: validated.ops.length,
    families: [...families].sort(compareBytes) as BlenderOpFamily[],
    steps,
    outputs,
  };
}
