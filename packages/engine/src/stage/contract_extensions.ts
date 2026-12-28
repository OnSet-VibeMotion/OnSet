// Optional StageContract spatial/temporal extensions (must_see, camera_zone, readings, compose).
// Inspired by NVIDIA NVlabs/nanolize (Apache-2.0).

type Vec3 = [number, number, number];

export type StageMustSeeMode = 'direct' | 'small' | 'reflection' | 'glass' | 'volume';

export type StageMustSeeItem =
  | string
  | {
      id: string;
      mode?: StageMustSeeMode;
      min_share?: number;
      box?: [Vec3, Vec3];
      frames?: [number, number];
    };

export type StageCameraZone = [Vec3, Vec3] | { min: Vec3; max: Vec3; tolerance_m?: number };

export type StageReadingOrder = 'up' | 'down' | 'any';

export interface StageReadingSpec {
  run: string;
  from: number;
  to?: number;
  order?: StageReadingOrder;
  unit?: string;
  slack?: number;
  shows?: string;
  reset?: boolean;
}

export type StageComposeKind = 'clear' | 'touch' | 'slide';

export interface StageComposeRelation {
  id: string;
  a: string;
  b: string;
  kind: StageComposeKind;
  gap_mm?: number;
  depth_mm?: number;
  slide_mm?: number;
  move_by?: string[] | [string[], string[]];
  window?: [number, number];
  source?: string;
}

export interface StageComposeSpec {
  relations: StageComposeRelation[];
  fatal?: string[];
}

const validMustSeeModes = new Set<string>(['direct', 'small', 'reflection', 'glass', 'volume']);
const validReadingOrders = new Set<string>(['up', 'down', 'any']);
const validComposeKinds = new Set<string>(['clear', 'touch', 'slide']);
const knownMustSeeKeys = new Set(['id', 'mode', 'min_share', 'box', 'frames']);
const knownCameraZoneKeys = new Set(['min', 'max', 'tolerance_m']);
const knownReadingKeys = new Set(['run', 'from', 'to', 'order', 'unit', 'slack', 'shows', 'reset']);
const knownComposeKeys = new Set(['relations', 'fatal']);
const knownRelationKeys = new Set([
  'id',
  'a',
  'b',
  'kind',
  'gap_mm',
  'depth_mm',
  'slide_mm',
  'move_by',
  'window',
  'source',
]);

function asObj(val: unknown, label: string): Record<string, unknown> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) throw new Error(`${label} 必须是 JSON 对象`);
  return val as Record<string, unknown>;
}

function assertKeys(obj: Record<string, unknown>, allowed: Set<string>, label: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw new Error(`${label} 含未知字段：${key}`);
  }
}

function asVec3(val: unknown, label: string): Vec3 {
  if (!Array.isArray(val) || val.length !== 3 || !val.every((v) => typeof v === 'number' && Number.isFinite(v))) {
    throw new Error(`${label} 必须是含 3 个有限数字的数组`);
  }
  return [val[0] as number, val[1] as number, val[2] as number];
}

function asNonNeg(val: unknown, label: string): number {
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
    throw new Error(`${label} 必须是非负有限数字`);
  }
  return val;
}

function asStringList(val: unknown, label: string): string[] {
  if (!Array.isArray(val) || !val.every((v) => typeof v === 'string' && v.trim().length > 0)) {
    throw new Error(`${label} 必须是非空字符串数组`);
  }
  return val.map((v) => (v as string).trim());
}

/** Parse optional `must_see` contract entries. */
export function parseMustSee(raw: unknown): StageMustSeeItem[] {
  if (!Array.isArray(raw)) throw new Error('stage.json 的 must_see 必须是数组');
  return raw.map((item, i) => {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (!trimmed) throw new Error(`must_see[${i}] 必须是非空字符串`);
      return trimmed;
    }
    const obj = asObj(item, `must_see[${i}]`);
    assertKeys(obj, knownMustSeeKeys, `must_see[${i}]`);
    const id = typeof obj.id === 'string' ? obj.id.trim() : '';
    if (!id) throw new Error(`must_see[${i}] 缺少非空 id`);
    const out: Exclude<StageMustSeeItem, string> = { id };
    if (obj.mode !== undefined) {
      if (typeof obj.mode !== 'string' || !validMustSeeModes.has(obj.mode)) {
        throw new Error(`must_see[${i}].mode 必须是 direct / small / reflection / glass / volume 之一`);
      }
      out.mode = obj.mode as StageMustSeeMode;
    }
    if (obj.min_share !== undefined) {
      const share = asNonNeg(obj.min_share, `must_see[${i}].min_share`);
      if (share > 1) throw new Error(`must_see[${i}].min_share 必须在 0..1 之间`);
      out.min_share = share;
    }
    if (obj.box !== undefined) {
      if (!Array.isArray(obj.box) || obj.box.length !== 2) {
        throw new Error(`must_see[${i}].box 必须是含两个 Vec3 的数组`);
      }
      out.box = [asVec3(obj.box[0], `must_see[${i}].box[0]`), asVec3(obj.box[1], `must_see[${i}].box[1]`)];
    }
    if (obj.frames !== undefined) {
      if (
        !Array.isArray(obj.frames) ||
        obj.frames.length !== 2 ||
        !obj.frames.every((n) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0) ||
        (obj.frames[1] as number) < (obj.frames[0] as number)
      ) {
        throw new Error(`must_see[${i}].frames 必须是合法的非负整数区间 [start, end]`);
      }
      out.frames = [obj.frames[0] as number, obj.frames[1] as number];
    }
    return out;
  });
}

/** Parse optional `camera_zone` bounding volume (`[min, max]` or `{ min, max, tolerance_m? }`). */
export function parseCameraZone(raw: unknown): StageCameraZone {
  if (Array.isArray(raw)) {
    if (raw.length !== 2) throw new Error('stage.json 的 camera_zone 数组必须包含 [min, max] 两个 Vec3');
    return [asVec3(raw[0], 'camera_zone[0]'), asVec3(raw[1], 'camera_zone[1]')];
  }
  const obj = asObj(raw, 'stage.json 的 camera_zone');
  assertKeys(obj, knownCameraZoneKeys, 'camera_zone');
  const out: { min: Vec3; max: Vec3; tolerance_m?: number } = {
    min: asVec3(obj.min, 'camera_zone.min'),
    max: asVec3(obj.max, 'camera_zone.max'),
  };
  if (obj.tolerance_m !== undefined) out.tolerance_m = asNonNeg(obj.tolerance_m, 'camera_zone.tolerance_m');
  return out;
}

/** Parse optional monotonic `readings` entries. */
export function parseReadings(raw: unknown): StageReadingSpec[] {
  if (!Array.isArray(raw)) throw new Error('stage.json 的 readings 必须是数组');
  const seen = new Set<string>();
  return raw.map((item, i) => {
    const obj = asObj(item, `readings[${i}]`);
    assertKeys(obj, knownReadingKeys, `readings[${i}]`);
    const run = typeof obj.run === 'string' ? obj.run.trim() : '';
    if (!run) throw new Error(`readings[${i}] 缺少非空 run`);
    const key = run.toLowerCase();
    if (seen.has(key)) throw new Error(`stage.json 的 readings 中 run 重复：${run}`);
    seen.add(key);
    if (typeof obj.from !== 'number' || !Number.isFinite(obj.from)) {
      throw new Error(`readings[${i}].from 必须是有限数字`);
    }
    const out: StageReadingSpec = { run, from: obj.from };
    if (obj.to !== undefined) {
      if (typeof obj.to !== 'number' || !Number.isFinite(obj.to)) throw new Error(`readings[${i}].to 必须是有限数字`);
      out.to = obj.to;
    }
    if (obj.order !== undefined) {
      if (typeof obj.order !== 'string' || !validReadingOrders.has(obj.order)) {
        throw new Error(`readings[${i}].order 必须是 up / down / any 之一`);
      }
      out.order = obj.order as StageReadingOrder;
    }
    if (obj.unit !== undefined) {
      if (typeof obj.unit !== 'string') throw new Error(`readings[${i}].unit 必须是字符串`);
      out.unit = obj.unit;
    }
    if (obj.slack !== undefined) out.slack = asNonNeg(obj.slack, `readings[${i}].slack`);
    if (obj.shows !== undefined) {
      if (typeof obj.shows !== 'string') throw new Error(`readings[${i}].shows 必须是字符串`);
      out.shows = obj.shows;
    }
    if (obj.reset !== undefined) {
      if (typeof obj.reset !== 'boolean') throw new Error(`readings[${i}].reset 必须是布尔值`);
      out.reset = obj.reset;
    }
    return out;
  });
}

function parseRelation(item: unknown, i: number, seen: Set<string>): StageComposeRelation {
  const obj = asObj(item, `compose.relations[${i}]`);
  assertKeys(obj, knownRelationKeys, `compose.relations[${i}]`);
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  const a = typeof obj.a === 'string' ? obj.a.trim() : '';
  const b = typeof obj.b === 'string' ? obj.b.trim() : '';
  if (!id || !a || !b) throw new Error(`compose.relations[${i}] 缺少非空 id / a / b`);
  if (a === b) throw new Error(`compose.relations[${i}] 的 a 与 b 不能相同：${a}`);
  if (seen.has(id)) throw new Error(`stage.json 的 compose.relations 中 id 重复：${id}`);
  seen.add(id);
  if (typeof obj.kind !== 'string' || !validComposeKinds.has(obj.kind)) {
    throw new Error(`compose.relations[${i}].kind 必须是 clear / touch / slide 之一`);
  }
  const rel: StageComposeRelation = { id, a, b, kind: obj.kind as StageComposeKind };
  if (obj.gap_mm !== undefined) rel.gap_mm = asNonNeg(obj.gap_mm, `compose.relations[${i}].gap_mm`);
  if (obj.depth_mm !== undefined) rel.depth_mm = asNonNeg(obj.depth_mm, `compose.relations[${i}].depth_mm`);
  if (obj.slide_mm !== undefined) rel.slide_mm = asNonNeg(obj.slide_mm, `compose.relations[${i}].slide_mm`);
  if (obj.move_by !== undefined) {
    if (!Array.isArray(obj.move_by)) throw new Error(`compose.relations[${i}].move_by 必须是数组`);
    if (obj.move_by.length === 2 && Array.isArray(obj.move_by[0]) && Array.isArray(obj.move_by[1])) {
      rel.move_by = [
        asStringList(obj.move_by[0], `compose.relations[${i}].move_by[0]`),
        asStringList(obj.move_by[1], `compose.relations[${i}].move_by[1]`),
      ];
    } else {
      rel.move_by = asStringList(obj.move_by, `compose.relations[${i}].move_by`);
    }
  }
  if (obj.window !== undefined) {
    if (
      !Array.isArray(obj.window) ||
      obj.window.length !== 2 ||
      !obj.window.every((n) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0) ||
      (obj.window[1] as number) < (obj.window[0] as number)
    ) {
      throw new Error(`compose.relations[${i}].window 必须是合法的非负整数区间 [start, end]`);
    }
    rel.window = [obj.window[0] as number, obj.window[1] as number];
  }
  if (obj.source !== undefined) {
    if (typeof obj.source !== 'string') throw new Error(`compose.relations[${i}].source 必须是字符串`);
    rel.source = obj.source;
  }
  return rel;
}

/** Parse optional `compose` geometric relations (`clear | touch | slide`). */
export function parseCompose(raw: unknown): StageComposeSpec {
  const seen = new Set<string>();
  if (Array.isArray(raw)) return { relations: raw.map((item, i) => parseRelation(item, i, seen)) };
  const obj = asObj(raw, 'stage.json 的 compose');
  assertKeys(obj, knownComposeKeys, 'compose');
  if (!Array.isArray(obj.relations)) throw new Error('compose.relations 必须是数组');
  const out: StageComposeSpec = { relations: obj.relations.map((item, i) => parseRelation(item, i, seen)) };
  if (obj.fatal !== undefined) out.fatal = asStringList(obj.fatal, 'compose.fatal');
  return out;
}
