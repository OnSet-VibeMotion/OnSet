/**
 * 镜头级 `sfx-events.json`（schema: 1）数据契约与严格解析校验。
 *
 * 镜头渲染产物严守 `AudioAbsent`（无音轨），只输出纯静态 `sfx-events.json`；
 * 混音前由离线引擎按各镜 `scene.timing.start_frame` 统一预混为单条 48kHz 立体声 WAV。
 */
import fs from 'node:fs';
import { goPathError } from '../gofmt';
import { parseTelemetryTrack, type SfxTelemetryTrack } from './telemetry';

export const SfxEventsSchemaVersion = 1;
export const SfxEventsFile = 'sfx-events.json';
export const DefaultFoleyBedRelPath = 'production/audio/foley-bed.wav';
export const DefaultAmbienceBedRelPath = 'production/audio/ambience-bed.wav';
export const DefaultFoleyReportRelPath = 'production/audio/foley-report.json';

export const UiPresetIds = [
  'whoosh',
  'impact',
  'ui-click',
  'ui-pop',
  'tick',
  'chime',
  'swoosh-soft',
  'data-blip',
  'spring-boing',
  'typewriter',
] as const;

export const PaperPresetIds = [
  'paper-fold',
  'paper-unfold',
  'paper-snap',
  'paper-flutter',
  'paper-rustle',
  'paper-tap',
] as const;

export const ZzfxPresetId = 'zzfx' as const;

export const FoleyPresetIds = [...UiPresetIds, ...PaperPresetIds, ZzfxPresetId] as const;

export const AmbiencePresetIds = [
  'room-tone-warm',
  'paper-breeze',
  'soft-rain',
  'studio-hum',
  'night-crickets',
] as const;

export type UiPresetId = (typeof UiPresetIds)[number];
export type PaperPresetId = (typeof PaperPresetIds)[number];
export type FoleyPresetId = (typeof FoleyPresetIds)[number];
export type AmbiencePresetId = (typeof AmbiencePresetIds)[number];

/** ZzFX 波形形状编号：0=正弦、1=三角、2=锯齿、3=软饱和方波(tan)、4=噪声、5=标准方波。 */
export type ZzfxWaveShape = 0 | 1 | 2 | 3 | 4 | 5;
export type ZzfxShapeName = 'sine' | 'triangle' | 'saw' | 'tan' | 'noise' | 'square';

/** ZzFX 具名参数对象（也兼容标准 ZzFX 20/21 元素数值数组）。 */
export interface ZzfxParamsObject {
  volume?: number;
  randomness?: number;
  frequency?: number;
  attack?: number;
  sustain?: number;
  release?: number;
  shape?: ZzfxWaveShape | ZzfxShapeName;
  shape_curve?: number;
  slide?: number;
  delta_slide?: number;
  pitch_jump?: number;
  pitch_jump_time?: number;
  repeat_time?: number;
  noise?: number;
  modulation?: number;
  bit_crush?: number;
  delay?: number;
  sustain_volume?: number;
  decay?: number;
  tremolo?: number;
  filter?: number;
}

export type ZzfxParamsInput = ZzfxParamsObject | readonly (number | null | undefined)[];

export interface SfxAmbienceConfig {
  preset: AmbiencePresetId;
  gain_db?: number;
  seed?: number;
  fade_in_s?: number;
  fade_out_s?: number;
}

export interface SfxEvent {
  id?: string;
  foley_id?: string;
  frame?: number;
  time_s?: number;
  preset: FoleyPresetId;
  gain_db?: number;
  pan?: number;
  pitch?: number;
  seed?: number;
  duration_s?: number;
  params?: ZzfxParamsInput;
  note?: string;
}

export interface SfxEventsDocument {
  schema: 1;
  scene_id?: string;
  ambience?: SfxAmbienceConfig;
  telemetry?: SfxTelemetryTrack;
  events: SfxEvent[];
}

const UiPresetSet = new Set<string>(UiPresetIds);
const PaperPresetSet = new Set<string>(PaperPresetIds);
const FoleyPresetSet = new Set<string>(FoleyPresetIds);
const AmbiencePresetSet = new Set<string>(AmbiencePresetIds);

const AllowedDocKeys = new Set(['schema', 'scene_id', 'ambience', 'telemetry', 'events']);
const AllowedEventKeys = new Set([
  'id',
  'foley_id',
  'frame',
  'time_s',
  'preset',
  'gain_db',
  'pan',
  'pitch',
  'seed',
  'duration_s',
  'params',
  'note',
]);
const AllowedAmbienceKeys = new Set(['preset', 'gain_db', 'seed', 'fade_in_s', 'fade_out_s']);
const AllowedZzfxKeys = new Set([
  'volume',
  'randomness',
  'frequency',
  'attack',
  'sustain',
  'release',
  'shape',
  'shape_curve',
  'slide',
  'delta_slide',
  'pitch_jump',
  'pitch_jump_time',
  'repeat_time',
  'noise',
  'modulation',
  'bit_crush',
  'delay',
  'sustain_volume',
  'decay',
  'tremolo',
  'filter',
]);
const ValidShapeNames = new Set<string>(['sine', 'triangle', 'saw', 'tan', 'noise', 'square']);

export function isUiPreset(id: string): id is UiPresetId {
  return UiPresetSet.has(id);
}

export function isPaperPreset(id: string): id is PaperPresetId {
  return PaperPresetSet.has(id);
}

export function isFoleyPreset(id: string): id is FoleyPresetId {
  return FoleyPresetSet.has(id);
}

export function isAmbiencePreset(id: string): id is AmbiencePresetId {
  return AmbiencePresetSet.has(id);
}

function expectObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} 必须是 JSON 对象`);
  }
  return value as Record<string, unknown>;
}

function rejectUnknownKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>, label: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new Error(`${label} 包含未知字段：${key}`);
    }
  }
}

function expectFiniteRange(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${label} 必须是 [${min}, ${max}] 范围内的有限数字`);
  }
  return value;
}

function expectSafeInt(value: unknown, label: string, min?: number, max?: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new Error(`${label} 必须是安全整数`);
  }
  if (min !== undefined && value < min) throw new Error(`${label} 不能小于 ${min}`);
  if (max !== undefined && value > max) throw new Error(`${label} 不能大于 ${max}`);
  return value;
}

function parseZzfxParams(raw: unknown, label: string): ZzfxParamsInput {
  if (Array.isArray(raw)) {
    if (raw.length === 0 || raw.length > 21) {
      throw new Error(`${label} 数组长度必须在 1 到 21 之间`);
    }
    const out: (number | null | undefined)[] = [];
    for (let i = 0; i < raw.length; i++) {
      const item = raw[i];
      if (item === null || item === undefined) {
        out.push(undefined);
      } else if (i === 6) {
        out.push(expectSafeInt(item, `${label}[6]`, 0, 5));
      } else if (typeof item === 'number' && Number.isFinite(item)) {
        out.push(item);
      } else {
        throw new Error(`${label}[${i}] 必须是有限数字或 null`);
      }
    }
    return out;
  }
  const obj = expectObject(raw, label);
  rejectUnknownKeys(obj, AllowedZzfxKeys, label);
  const out: ZzfxParamsObject = {};
  for (const [key, val] of Object.entries(obj)) {
    if (val === undefined) continue;
    if (key === 'shape') {
      if (typeof val === 'string') {
        if (!ValidShapeNames.has(val)) {
          throw new Error(`${label}.shape 无效：${val}（可选：${[...ValidShapeNames].join('、')} 或 0..5）`);
        }
        out.shape = val as ZzfxShapeName;
      } else {
        out.shape = expectSafeInt(val, `${label}.shape`, 0, 5) as ZzfxWaveShape;
      }
      continue;
    }
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new Error(`${label}.${key} 必须是有限数字`);
    }
    (out as Record<string, number>)[key] = val;
  }
  return out;
}

/** 严格解析并校验氛围配置对象。 */
export function parseAmbienceConfig(raw: unknown, label = 'ambience'): SfxAmbienceConfig {
  const obj = expectObject(raw, label);
  rejectUnknownKeys(obj, AllowedAmbienceKeys, label);
  if (typeof obj.preset !== 'string' || !isAmbiencePreset(obj.preset)) {
    throw new Error(`${label}.preset 无效（可选：${AmbiencePresetIds.join('、')}）`);
  }
  const out: SfxAmbienceConfig = { preset: obj.preset };
  if (obj.gain_db !== undefined) out.gain_db = expectFiniteRange(obj.gain_db, `${label}.gain_db`, -60, 0);
  if (obj.seed !== undefined) out.seed = expectSafeInt(obj.seed, `${label}.seed`);
  if (obj.fade_in_s !== undefined) out.fade_in_s = expectFiniteRange(obj.fade_in_s, `${label}.fade_in_s`, 0, 10);
  if (obj.fade_out_s !== undefined) out.fade_out_s = expectFiniteRange(obj.fade_out_s, `${label}.fade_out_s`, 0, 10);
  return out;
}

function parseEvent(raw: unknown, label: string): SfxEvent {
  const obj = expectObject(raw, label);
  rejectUnknownKeys(obj, AllowedEventKeys, label);

  const hasFrame = obj.frame !== undefined;
  const hasTime = obj.time_s !== undefined;
  if (hasFrame === hasTime) {
    throw new Error(`${label} 必须且只能提供 frame 或 time_s 之一`);
  }

  if (typeof obj.preset !== 'string' || !isFoleyPreset(obj.preset)) {
    throw new Error(`${label}.preset 无效：${String(obj.preset)}（可选：${FoleyPresetIds.join('、')}）`);
  }

  const out: SfxEvent = { preset: obj.preset };
  if (obj.id !== undefined) {
    if (typeof obj.id !== 'string' || obj.id.trim() === '') {
      throw new Error(`${label}.id 必须是非空字符串`);
    }
    out.id = obj.id;
  }
  if (obj.foley_id !== undefined) {
    if (typeof obj.foley_id !== 'string' || obj.foley_id.trim() === '') {
      throw new Error(`${label}.foley_id 必须是非空字符串`);
    }
    out.foley_id = obj.foley_id.trim();
  }
  if (hasFrame) out.frame = expectSafeInt(obj.frame, `${label}.frame`, 0);
  if (hasTime) out.time_s = expectFiniteRange(obj.time_s, `${label}.time_s`, 0, 86_400);
  if (obj.gain_db !== undefined) out.gain_db = expectFiniteRange(obj.gain_db, `${label}.gain_db`, -60, 12);
  if (obj.pan !== undefined) out.pan = expectFiniteRange(obj.pan, `${label}.pan`, -1, 1);
  if (obj.pitch !== undefined) out.pitch = expectFiniteRange(obj.pitch, `${label}.pitch`, 0.25, 4);
  if (obj.seed !== undefined) out.seed = expectSafeInt(obj.seed, `${label}.seed`);
  if (obj.duration_s !== undefined) out.duration_s = expectFiniteRange(obj.duration_s, `${label}.duration_s`, 0.01, 15);
  if (obj.note !== undefined) {
    if (typeof obj.note !== 'string') throw new Error(`${label}.note 必须是字符串`);
    out.note = obj.note;
  }

  if (obj.preset === ZzfxPresetId) {
    if (obj.params === undefined) {
      throw new Error(`${label} 使用 zzfx 预设时必须提供 params`);
    }
    out.params = parseZzfxParams(obj.params, `${label}.params`);
  } else if (obj.params !== undefined) {
    throw new Error(`${label} 仅 preset="zzfx" 允许提供 params`);
  }
  return out;
}

/** 严格解析并校验 sfx-events.json 文档（schema: 1）。 */
export function parseSfxEvents(raw: unknown, label = SfxEventsFile): SfxEventsDocument {
  const obj = expectObject(raw, label);
  rejectUnknownKeys(obj, AllowedDocKeys, label);
  if (obj.schema !== SfxEventsSchemaVersion) {
    throw new Error(`${label} 需要 schema: ${SfxEventsSchemaVersion}`);
  }
  if (!Array.isArray(obj.events)) {
    throw new Error(`${label}.events 必须是数组`);
  }
  const out: SfxEventsDocument = {
    schema: 1,
    events: obj.events.map((item, idx) => parseEvent(item, `${label}.events[${idx}]`)),
  };
  if (obj.scene_id !== undefined) {
    if (typeof obj.scene_id !== 'string' || obj.scene_id.trim() === '') {
      throw new Error(`${label}.scene_id 必须是非空字符串`);
    }
    out.scene_id = obj.scene_id;
  }
  if (obj.ambience !== undefined) {
    out.ambience = parseAmbienceConfig(obj.ambience, `${label}.ambience`);
  }
  if (obj.telemetry !== undefined) {
    out.telemetry = parseTelemetryTrack(obj.telemetry, `${label}.telemetry`);
  }
  return out;
}

/** 从磁盘读取并严格校验 sfx-events.json。 */
export function readSfxEventsFile(filePath: string): SfxEventsDocument {
  let text: string;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new Error(`读取拟音事件失败：${goPathError('open', filePath, err)}`, { cause: err });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`${filePath} 不是合法 JSON：${(err as Error).message}`, { cause: err });
  }
  return parseSfxEvents(parsed, filePath);
}
