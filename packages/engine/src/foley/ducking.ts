/**
 * 事件驱动精准侧链 BGM 闪避包络引擎（纯 Node 确定性 48kHz 立体声 DSP）。
 * 分类型参数、dB 域升余弦起音/释放、min(gain) 重叠合并与 1ms 零相位微平滑。
 * lookaheadMs 为洁净室新增，灵感来源 nocodehack/film-director（Apache-2.0）：
 * https://github.com/nocodehack/film-director — 未复制上游源码。
 */
import fs from 'node:fs';
import { formatFixed, goPathError, goRound } from '../gofmt';
import type { StereoBuffer } from './presets_ui';

export const DuckEventKinds = ['hit', 'vo', 'whoosh', 'riser'] as const;
export type DuckEventKind = (typeof DuckEventKinds)[number];

export interface DuckKindDefaults {
  readonly duckDb: number;
  readonly attackMs: number;
  readonly holdMs: number;
  readonly releaseMs: number;
}

export const DefaultDuckProfiles: Readonly<Record<DuckEventKind, DuckKindDefaults>> = {
  hit: { duckDb: -9, attackMs: 20, holdMs: 80, releaseMs: 240 },
  vo: { duckDb: -12, attackMs: 80, holdMs: 60, releaseMs: 400 },
  whoosh: { duckDb: -6, attackMs: 30, holdMs: 50, releaseMs: 260 },
  riser: { duckDb: -4, attackMs: 60, holdMs: 40, releaseMs: 320 },
};

export interface DuckEvent {
  tSec: number;
  durationSec: number;
  kind: DuckEventKind;
  duckDb?: number;
  attackMs?: number;
  holdMs?: number;
  releaseMs?: number;
}

export interface DuckEnvelopeOptions {
  /** 覆盖所有未显式指定 duckDb 的事件深度（dB，范围 -36..0）。 */
  defaultDuckDb?: number;
  attackMs?: number;
  holdMs?: number;
  releaseMs?: number;
  /** 是否在 tSec 之前提前一个 attackMs 开始压低，使瞬态冲击精确落在最低谷（默认 true）。 */
  lookahead?: boolean;
  /** 额外可配置的起音前起点（ms）；0 保持旧行为，150 表示最迟在 onset 前 150ms 开始衰减。 */
  lookaheadMs?: number;
  /** 消除重叠 min(gain) 交点斜率拐角的零相位微平滑窗宽（ms，默认 1.0，设 0 关闭）。 */
  smoothMs?: number;
}

export interface DuckApplyResult {
  bus: StereoBuffer;
  envelope: Float64Array;
  minGainDb: number;
  duckedFraction: number;
}

const DuckKindSet = new Set<string>(DuckEventKinds);
const AllowedDocKeys = new Set(['schema', 'defaults', 'events']);
const AllowedDefaultKeys = new Set([
  'duckDb',
  'duck_db',
  'attackMs',
  'attack_ms',
  'holdMs',
  'hold_ms',
  'releaseMs',
  'release_ms',
]);
const AllowedEventKeys = new Set([
  'tSec',
  't_sec',
  'durationSec',
  'duration_sec',
  'kind',
  'id',
  'note',
  ...AllowedDefaultKeys,
]);

export function isDuckEventKind(value: string): value is DuckEventKind {
  return DuckKindSet.has(value);
}

function readAliasedNumber(
  obj: Record<string, unknown>,
  camel: string,
  snake: string,
  label: string,
  min: number,
  max: number,
): number | undefined {
  const hasCamel = obj[camel] !== undefined;
  const hasSnake = obj[snake] !== undefined;
  if (hasCamel && hasSnake) throw new Error(`${label} 不能同时提供 ${camel} 与 ${snake}`);
  const raw = hasCamel ? obj[camel] : obj[snake];
  if (raw === undefined) return undefined;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < min || raw > max) {
    throw new Error(`${label}.${hasCamel ? camel : snake} 必须是 [${min}, ${max}] 范围内的有限数字`);
  }
  return raw;
}

function parseTimingFields(obj: Record<string, unknown>, label: string): Partial<DuckKindDefaults> {
  const duckDb = readAliasedNumber(obj, 'duckDb', 'duck_db', label, -36, 0);
  const attackMs = readAliasedNumber(obj, 'attackMs', 'attack_ms', label, 0, 2000);
  const holdMs = readAliasedNumber(obj, 'holdMs', 'hold_ms', label, 0, 5000);
  const releaseMs = readAliasedNumber(obj, 'releaseMs', 'release_ms', label, 0, 5000);
  return {
    ...(duckDb !== undefined ? { duckDb } : {}),
    ...(attackMs !== undefined ? { attackMs } : {}),
    ...(holdMs !== undefined ? { holdMs } : {}),
    ...(releaseMs !== undefined ? { releaseMs } : {}),
  };
}

function parseDefaultsObject(raw: unknown, label: string): Partial<DuckKindDefaults> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${label} 必须是 JSON 对象`);
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!AllowedDefaultKeys.has(key)) throw new Error(`${label} 包含未知字段：${key}`);
  }
  return parseTimingFields(obj, label);
}

function parseSingleEvent(raw: unknown, label: string, defaults?: Partial<DuckKindDefaults>): DuckEvent {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${label} 必须是 JSON 对象`);
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!AllowedEventKeys.has(key)) throw new Error(`${label} 包含未知字段：${key}`);
  }
  const tSec = readAliasedNumber(obj, 'tSec', 't_sec', label, 0, 86_400);
  if (tSec === undefined) throw new Error(`${label} 缺少必填时间字段 tSec`);
  const durationSec = readAliasedNumber(obj, 'durationSec', 'duration_sec', label, 0, 3600) ?? 0;
  const kindRaw = obj.kind;
  if (typeof kindRaw !== 'string' || !isDuckEventKind(kindRaw)) {
    throw new Error(`${label}.kind 无效：${String(kindRaw)}（可选：${DuckEventKinds.join(' / ')}）`);
  }
  return { tSec, durationSec, kind: kindRaw, ...defaults, ...parseTimingFields(obj, label) };
}

/** 严格解析闪避事件数组或 `{ schema?: 1, defaults?, events: [...] }` 文档。 */
export function parseDuckEvents(raw: unknown, label = 'duck-events'): DuckEvent[] {
  if (Array.isArray(raw)) {
    return raw.map((item, idx) => parseSingleEvent(item, `${label}[${idx}]`));
  }
  if (!raw || typeof raw !== 'object') throw new Error(`${label} 必须是事件数组或包含 events 字段的 JSON 对象`);
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!AllowedDocKeys.has(key)) throw new Error(`${label} 包含未知字段：${key}`);
  }
  if (obj.schema !== undefined && obj.schema !== 1) {
    throw new Error(`${label}.schema 仅支持 1，收到 ${String(obj.schema)}`);
  }
  if (!Array.isArray(obj.events)) throw new Error(`${label}.events 必须是数组`);
  const defaults = obj.defaults !== undefined ? parseDefaultsObject(obj.defaults, `${label}.defaults`) : undefined;
  return obj.events.map((item, idx) => parseSingleEvent(item, `${label}.events[${idx}]`, defaults));
}

/** 从磁盘读取并校验闪避事件 JSON 文件。 */
export function readDuckEventsFile(filePath: string): DuckEvent[] {
  let text: string;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new Error(`读取闪避事件文件失败：${goPathError('open', filePath, err)}`, { cause: err });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`${filePath} 不是合法 JSON：${(err as Error).message}`, { cause: err });
  }
  return parseDuckEvents(parsed, filePath);
}

function classifyPresetKind(preset: string): DuckEventKind | null {
  const p = preset.toLowerCase();
  if (p === 'tick' || p === 'ui-click' || p === 'data-blip' || p === 'typewriter') return null;
  if (p.includes('whoosh') || p.includes('swoosh') || p.startsWith('paper-fold') || p.startsWith('paper-unfold')) {
    return 'whoosh';
  }
  if (p.includes('riser') || p.includes('swell') || p.includes('flutter') || p.includes('rustle')) {
    return 'riser';
  }
  return 'hit';
}

function classifyCueFileKind(filePath: string): DuckEventKind {
  const name = filePath.toLowerCase();
  if (name.includes('whoosh') || name.includes('swoosh') || name.includes('sweep')) return 'whoosh';
  if (name.includes('riser') || name.includes('swell') || name.includes('build')) return 'riser';
  return 'hit';
}

/** 从 foley-report.json 的事件轨迹自动提取 BGM 闪避事件（跳过微弱点击类高频杂音）。 */
export function extractDuckEventsFromFoleyTraces(
  traces: readonly {
    preset: string;
    start_sample: number;
    duration_samples: number;
    status: string;
    gain_db?: number;
  }[],
  sampleRate: number,
  overrides: DuckEnvelopeOptions = {},
): DuckEvent[] {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) throw new Error('sampleRate 必须是有限正数');
  const out: DuckEvent[] = [];
  for (const tr of traces) {
    if (tr.status !== 'rendered' || tr.duration_samples <= 0) continue;
    if (tr.gain_db !== undefined && tr.gain_db <= -24) continue;
    const kind = classifyPresetKind(tr.preset);
    if (!kind) continue;
    out.push({
      tSec: Math.max(0, tr.start_sample / sampleRate),
      durationSec: Math.max(0.04, tr.duration_samples / sampleRate),
      kind,
      ...(overrides.defaultDuckDb !== undefined ? { duckDb: overrides.defaultDuckDb } : {}),
    });
  }
  return out;
}

/** 从 audio_mix 的非音床 SFX cue 自动提取 BGM 闪避事件。 */
export function extractDuckEventsFromMixCues(
  cues: readonly { kind: 'music' | 'sfx'; start: number; length: number; file?: string; isBed?: boolean }[],
  sampleRate: number,
  overrides: DuckEnvelopeOptions = {},
): DuckEvent[] {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) throw new Error('sampleRate 必须是有限正数');
  const out: DuckEvent[] = [];
  for (const cue of cues) {
    if (cue.kind !== 'sfx' || cue.isBed || cue.length <= 0) continue;
    const kind = classifyCueFileKind(cue.file ?? '');
    out.push({
      tSec: Math.max(0, cue.start / sampleRate),
      durationSec: Math.max(0.05, cue.length / sampleRate),
      kind,
      ...(overrides.defaultDuckDb !== undefined ? { duckDb: overrides.defaultDuckDb } : {}),
    });
  }
  return out;
}

/** O(N) 零相位对称滑动平均微平滑，仅用于圆滑重叠 min(gain) 交点拐角，保持 1.0 与恒定谷底精确不变。 */
function smoothEnvelopeZeroPhase(env: Float64Array, radius: number): void {
  const n = env.length;
  if (radius <= 0 || n < 3) return;
  const r = Math.min(radius, Math.floor((n - 1) / 2));
  const win = 2 * r + 1;
  const copy = new Float64Array(env);
  let sum = 0;
  for (let k = -r; k <= r; k++) {
    sum += copy[Math.max(0, Math.min(n - 1, k))]!;
  }
  env[0] = sum / win;
  for (let i = 1; i < n; i++) {
    const leaveIdx = Math.max(0, i - 1 - r);
    const enterIdx = Math.min(n - 1, i + r);
    sum += copy[enterIdx]! - copy[leaveIdx]!;
    env[i] = sum / win;
  }
}

/**
 * 为指定采样长度与事件列表生成确定性逐采样线性增益包络（数值严格位于 (0, 1]）。
 * 无事件时返回全 1.0 缓冲。
 */
export function buildDuckEnvelope(
  totalSamples: number,
  sampleRate: number,
  events: readonly DuckEvent[],
  options: DuckEnvelopeOptions = {},
): Float64Array {
  if (!Number.isSafeInteger(totalSamples) || totalSamples < 0) {
    throw new Error(`totalSamples 必须是非负安全整数，收到 ${String(totalSamples)}`);
  }
  if (!Number.isSafeInteger(sampleRate) || sampleRate < 8000) {
    throw new Error(`sampleRate 必须是 >= 8000 的安全整数，收到 ${String(sampleRate)}`);
  }
  if (
    options.defaultDuckDb !== undefined &&
    (!Number.isFinite(options.defaultDuckDb) || options.defaultDuckDb < -36 || options.defaultDuckDb > 0)
  ) {
    throw new Error(`defaultDuckDb 必须在 [-36, 0] 范围内，收到 ${String(options.defaultDuckDb)}`);
  }

  const lookaheadMs = options.lookaheadMs ?? 0;
  if (!Number.isFinite(lookaheadMs) || lookaheadMs < 0 || lookaheadMs > 5000) {
    throw new Error(`lookaheadMs 必须在 [0, 5000] 范围内，收到 ${String(lookaheadMs)}`);
  }
  const envDb = new Float64Array(totalSamples);
  const lookahead = options.lookahead ?? true;
  let activeEvents = 0;

  for (const ev of events) {
    const profile = DefaultDuckProfiles[ev.kind];
    if (!profile) throw new Error(`未知闪避事件类型：${String(ev.kind)}`);
    const duckDb = ev.duckDb ?? options.defaultDuckDb ?? profile.duckDb;
    if (duckDb >= 0) continue;
    const clampedDuckDb = Math.max(-36, Math.min(0, duckDb));
    const attackSec = Math.max(0, (ev.attackMs ?? options.attackMs ?? profile.attackMs) / 1000);
    const holdSec = Math.max(0, (ev.holdMs ?? options.holdMs ?? profile.holdMs) / 1000);
    const releaseSec = Math.max(0, (ev.releaseMs ?? options.releaseMs ?? profile.releaseMs) / 1000);

    const anticipationSec = Math.max(lookahead ? attackSec : 0, lookaheadMs / 1000);
    const anticipates = lookahead || lookaheadMs > 0;
    const t0 = Math.max(0, ev.tSec - anticipationSec);
    const t1 = anticipates ? Math.max(t0, ev.tSec) : t0 + attackSec;
    const t2 = Math.max(t1, ev.tSec + Math.max(0, ev.durationSec) + holdSec);
    const t3 = t2 + releaseSec;

    const s0 = Math.max(0, Math.min(totalSamples, Math.floor(t0 * sampleRate)));
    const s3 = Math.max(s0, Math.min(totalSamples, Math.ceil(t3 * sampleRate)));
    if (s3 <= s0) continue;
    activeEvents++;

    const atkSpan = Math.max(1e-9, t1 - t0);
    const relSpan = Math.max(1e-9, t3 - t2);

    for (let i = s0; i < s3; i++) {
      const t = i / sampleRate;
      let db = 0;
      if (t < t1 && t1 > t0) {
        const u = Math.max(0, Math.min(1, (t - t0) / atkSpan));
        db = clampedDuckDb * 0.5 * (1 - Math.cos(Math.PI * u));
      } else if (t <= t2) {
        db = clampedDuckDb;
      } else if (t < t3 && t3 > t2) {
        const u = Math.max(0, Math.min(1, (t - t2) / relSpan));
        db = clampedDuckDb * 0.5 * (1 + Math.cos(Math.PI * u));
      }
      if (db < envDb[i]!) envDb[i] = db;
    }
  }

  const envLinear = new Float64Array(totalSamples);
  if (activeEvents === 0) {
    envLinear.fill(1);
    return envLinear;
  }
  for (let i = 0; i < totalSamples; i++) {
    const db = envDb[i]!;
    envLinear[i] = db === 0 ? 1 : 10 ** (db / 20);
  }
  const smoothMs = options.smoothMs ?? 1.0;
  if (smoothMs > 0) {
    const radius = Math.max(1, goRound((smoothMs / 2000) * sampleRate));
    smoothEnvelopeZeroPhase(envLinear, radius);
  }
  return envLinear;
}

/** 原地将增益包络乘到立体声 BGM 缓冲上。 */
export function applyDuckEnvelopeInPlace(bus: StereoBuffer, envelope: Float64Array): void {
  const [left, right] = bus;
  if (left.length !== right.length) throw new Error('立体声总线左右声道采样长度必须一致');
  if (envelope.length !== left.length) {
    throw new Error(`闪避包络长度（${envelope.length}）与音频采样长度（${left.length}）不一致`);
  }
  for (let i = 0; i < left.length; i++) {
    const g = envelope[i]!;
    left[i] = left[i]! * g;
    right[i] = right[i]! * g;
  }
}

/** 纯函数生成包络并返回闪避后的立体声 BGM 新缓冲与统计信息。 */
export function applyDucking(
  bus: StereoBuffer,
  sampleRate: number,
  events: readonly DuckEvent[],
  options: DuckEnvelopeOptions = {},
): DuckApplyResult {
  const [srcL, srcR] = bus;
  if (srcL.length !== srcR.length) throw new Error('立体声总线左右声道采样长度必须一致');
  const len = srcL.length;
  const envelope = buildDuckEnvelope(len, sampleRate, events, options);
  const outL = new Float64Array(srcL);
  const outR = new Float64Array(srcR);
  const out: StereoBuffer = [outL, outR];
  applyDuckEnvelopeInPlace(out, envelope);

  let minGain = 1;
  let duckedCount = 0;
  for (let i = 0; i < len; i++) {
    const g = envelope[i]!;
    if (g < minGain) minGain = g;
    if (g < 0.995) duckedCount++;
  }
  const minGainDb = minGain >= 1 ? 0 : 20 * Math.log10(Math.max(1e-6, minGain));
  return {
    bus: out,
    envelope,
    minGainDb: Number(formatFixed(minGainDb, 2)),
    duckedFraction: len > 0 ? Number(formatFixed(duckedCount / len, 4)) : 0,
  };
}
