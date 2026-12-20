/**
 * 共享空间算法混响总线（@onset/engine/foley，纯 Node 确定性 48kHz 立体声 DSP）。
 *
 * 100% 原创实现经典 Schroeder-Moorer 算法混响拓扑（零外部依赖）：
 * - 立体声去相关早期反射多抽头网络（Early Reflections，6 抽头/声道 + 墙面吸收低通）；
 * - 4 路并联低通阻尼梳状滤波器（Moorer LBCF，互质延迟长度按 RT60 精确计算反馈系数）；
 * - 2 级串联 Schroeder 全通扩散器（All-Pass Diffusers，全频段幅频响应恒为 1）；
 * - 湿声支路单极去直流（DC Blocker）与立体声串扰注入，使全部拟音与实录音效自然融入同一物理空间，
 *   同时保持配音人声（voice.wav）完全干爽不被混响糊化。
 */
import { goRound } from '../gofmt';
import type { SampleSpan } from './bus';
import type { StereoBuffer } from './presets_ui';

export const RoomPresetIds = ['dry', 'intimate', 'studio', 'hall'] as const;
export type RoomPresetId = (typeof RoomPresetIds)[number];

export interface RoomPresetSpec {
  readonly id: RoomPresetId;
  readonly description: string;
  readonly rt60Sec: number;
  readonly wet: number;
  readonly preDelayMs: number;
  readonly damping: number;
  readonly roomScale: number;
  readonly erLevel: number;
  readonly lateLevel: number;
  readonly crossFeed: number;
}

export const RoomPresets: Readonly<Record<RoomPresetId, RoomPresetSpec>> = {
  dry: {
    id: 'dry',
    description: '旁通直出（0% 湿声，默认关闭）',
    rt60Sec: 0,
    wet: 0,
    preDelayMs: 0,
    damping: 0,
    roomScale: 1,
    erLevel: 0,
    lateLevel: 0,
    crossFeed: 0,
  },
  intimate: {
    id: 'intimate',
    description: '紧凑近场空间（RT60 0.35s，12% 湿声）',
    rt60Sec: 0.35,
    wet: 0.12,
    preDelayMs: 4,
    damping: 0.35,
    roomScale: 0.65,
    erLevel: 0.42,
    lateLevel: 0.85,
    crossFeed: 0.14,
  },
  studio: {
    id: 'studio',
    description: '干净录音室空间（RT60 0.65s，18% 湿声）',
    rt60Sec: 0.65,
    wet: 0.18,
    preDelayMs: 10,
    damping: 0.28,
    roomScale: 1.0,
    erLevel: 0.36,
    lateLevel: 0.9,
    crossFeed: 0.18,
  },
  hall: {
    id: 'hall',
    description: '电影预告片大厅（RT60 1.35s，26% 湿声）',
    rt60Sec: 1.35,
    wet: 0.26,
    preDelayMs: 18,
    damping: 0.22,
    roomScale: 1.35,
    erLevel: 0.3,
    lateLevel: 0.95,
    crossFeed: 0.24,
  },
};

export interface RoomReverbOptions {
  preset?: RoomPresetId;
  sampleRate?: number;
  seed?: number;
  wet?: number;
  rt60Sec?: number;
  damping?: number;
  preDelayMs?: number;
  /** 可选：返回新缓冲时在尾部追加的混响尾音时长（秒，仅 applyRoomReverb 生效）。 */
  tailSeconds?: number;
}

const DefaultSampleRate = 48_000;
const DefaultRoomSeed = 0x524f4f4d; // "ROOM"
const RoomPresetSet = new Set<string>(RoomPresetIds);

// 48kHz 基准互质延迟长度（左右声道错位去相关，抑制金属梳状共振）
const BaseCombLeft = [1427, 1601, 1789, 1993] as const;
const BaseCombRight = [1451, 1627, 1811, 2017] as const;
const BaseAllPassLeft = [241, 557] as const;
const BaseAllPassRight = [263, 577] as const;

// 早期反射抽头（ms 与带符号衰减权重，模拟真实四壁与天花板反射）
const EarlyTapsLeftMs = [4.3, 9.7, 15.1, 21.3, 27.9, 34.7] as const;
const EarlyTapsLeftGain = [0.52, -0.44, 0.37, -0.31, 0.25, -0.2] as const;
const EarlyTapsRightMs = [5.1, 10.9, 16.7, 22.9, 29.3, 36.1] as const;
const EarlyTapsRightGain = [-0.5, 0.43, -0.36, 0.3, -0.24, 0.19] as const;

export function isRoomPreset(value: string): value is RoomPresetId {
  return RoomPresetSet.has(value);
}

export function getRoomPreset(preset: RoomPresetId): RoomPresetSpec {
  const spec = RoomPresets[preset];
  if (!spec) throw new Error(`不支持的空间混响预设：${String(preset)}（可选：${RoomPresetIds.join(' / ')}）`);
  return spec;
}

/** 推荐为活跃拟音区间向后延伸的混响尾音窗口时长（秒）。 */
export function roomTailSeconds(preset: RoomPresetId = 'dry'): number {
  const spec = getRoomPreset(preset);
  if (spec.wet <= 0 || spec.rt60Sec <= 0) return 0;
  return Math.min(2.5, spec.rt60Sec * 1.6);
}

/** 为活跃采样区间扩展混响衰减尾部，确保总线去直流与淡变不会过早截断混响尾音。 */
export function extendSpansForRoom(
  spans: readonly SampleSpan[],
  totalSamples: number,
  sampleRate: number,
  preset?: RoomPresetId,
): SampleSpan[] {
  if (!preset || preset === 'dry' || spans.length === 0) return spans.map(([s, e]) => [s, e]);
  const extra = goRound(roomTailSeconds(preset) * sampleRate);
  if (extra <= 0) return spans.map(([s, e]) => [s, e]);
  return spans.map(([s, e]) => [s, Math.min(totalSamples, e + extra)]);
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface EarlyTapNetwork {
  buf: Float64Array;
  writeIdx: number;
  delays: Int32Array;
  gains: Float64Array;
  lpState: number;
}
interface DampedComb {
  buf: Float64Array;
  idx: number;
  feedback: number;
  damp: number;
  lpState: number;
}
interface AllPassDiffuser {
  buf: Float64Array;
  idx: number;
  gain: number;
}
interface ChannelTank {
  preDelay: { buf: Float64Array; idx: number };
  early: EarlyTapNetwork;
  combs: DampedComb[];
  allPasses: AllPassDiffuser[];
  dc: { prevX: number; prevY: number };
}

function makeEarlyNetwork(
  tapsMs: readonly number[],
  gains: readonly number[],
  roomScale: number,
  sampleRate: number,
  jitterFn: () => number,
): EarlyTapNetwork {
  const delays = new Int32Array(tapsMs.length);
  const normGains = new Float64Array(gains.length);
  let maxDelay = 1;
  let energy = 0;
  for (let i = 0; i < tapsMs.length; i++) {
    const jitterMs = (jitterFn() - 0.5) * 0.4;
    const ms = Math.max(0.5, tapsMs[i]! * roomScale + jitterMs);
    const d = Math.max(1, goRound((ms / 1000) * sampleRate));
    delays[i] = d;
    if (d > maxDelay) maxDelay = d;
    energy += gains[i]! * gains[i]!;
  }
  const invNorm = energy > 0 ? 1 / Math.sqrt(energy) : 1;
  for (let i = 0; i < gains.length; i++) normGains[i] = gains[i]! * invNorm;
  return {
    buf: new Float64Array(maxDelay + 1),
    writeIdx: 0,
    delays,
    gains: normGains,
    lpState: 0,
  };
}

function makeChannelTank(
  combBases: readonly number[],
  allPassBases: readonly number[],
  earlyMs: readonly number[],
  earlyGains: readonly number[],
  params: {
    sampleRate: number;
    rt60Sec: number;
    damping: number;
    preDelaySamples: number;
    roomScale: number;
    jitterFn: () => number;
  },
): ChannelTank {
  const rateScale = params.sampleRate / DefaultSampleRate;
  const damp = Math.min(0.95, Math.max(0, params.damping));
  const combs: DampedComb[] = combBases.map((base) => {
    const jitter = Math.round((params.jitterFn() - 0.5) * 6);
    const len = Math.max(16, goRound(base * rateScale * params.roomScale) + jitter);
    const feedback = Math.min(0.992, Math.max(0.05, 10 ** ((-3 * len) / (params.rt60Sec * params.sampleRate))));
    return { buf: new Float64Array(len), idx: 0, feedback, damp, lpState: 0 };
  });
  const allPasses: AllPassDiffuser[] = allPassBases.map((base) => ({
    buf: new Float64Array(Math.max(8, goRound(base * rateScale))),
    idx: 0,
    gain: 0.5,
  }));
  return {
    preDelay: { buf: new Float64Array(Math.max(1, params.preDelaySamples + 1)), idx: 0 },
    early: makeEarlyNetwork(earlyMs, earlyGains, params.roomScale, params.sampleRate, params.jitterFn),
    combs,
    allPasses,
    dc: { prevX: 0, prevY: 0 },
  };
}

function processEarly(er: EarlyTapNetwork, input: number): number {
  // 温和单极低通，模拟墙面与空气高频吸收
  er.lpState = input * 0.72 + er.lpState * 0.28;
  const len = er.buf.length;
  er.buf[er.writeIdx] = er.lpState;
  let sum = 0;
  for (let i = 0; i < er.delays.length; i++) {
    let readIdx = er.writeIdx - er.delays[i]!;
    if (readIdx < 0) readIdx += len;
    sum += er.buf[readIdx]! * er.gains[i]!;
  }
  er.writeIdx = er.writeIdx + 1 >= len ? 0 : er.writeIdx + 1;
  return sum;
}

function processTankSample(
  tank: ChannelTank,
  input: number,
  preDelaySamples: number,
  erLevel: number,
  lateLevel: number,
): number {
  let preOut = input;
  if (preDelaySamples > 0) {
    const pd = tank.preDelay;
    const readIdx = (pd.idx - preDelaySamples + pd.buf.length) % pd.buf.length;
    preOut = pd.buf[readIdx]!;
    pd.buf[pd.idx] = input;
    pd.idx = pd.idx + 1 >= pd.buf.length ? 0 : pd.idx + 1;
  }

  const erOut = processEarly(tank.early, preOut);
  const lateFeed = preOut + erOut * 0.25;

  let combSum = 0;
  for (let c = 0; c < tank.combs.length; c++) {
    const comb = tank.combs[c]!;
    const delayed = comb.buf[comb.idx]!;
    comb.lpState = delayed * (1 - comb.damp) + comb.lpState * comb.damp;
    comb.buf[comb.idx] = lateFeed + comb.lpState * comb.feedback;
    comb.idx = comb.idx + 1 >= comb.buf.length ? 0 : comb.idx + 1;
    combSum += delayed;
  }
  let diffused = combSum * 0.5;

  for (let a = 0; a < tank.allPasses.length; a++) {
    const ap = tank.allPasses[a]!;
    const delayed = ap.buf[ap.idx]!;
    const v = diffused + ap.gain * delayed;
    diffused = delayed - ap.gain * v;
    ap.buf[ap.idx] = v;
    ap.idx = ap.idx + 1 >= ap.buf.length ? 0 : ap.idx + 1;
  }

  const rawWet = erOut * erLevel + diffused * lateLevel;
  const dc = tank.dc;
  const cleanWet = rawWet - dc.prevX + 0.9992 * dc.prevY;
  dc.prevX = rawWet;
  dc.prevY = cleanWet;
  return cleanWet;
}

function expectRange(value: number, label: string, min: number, max: number): number {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${label} 必须在 [${min}, ${max}] 范围内，收到 ${String(value)}`);
  }
  return value;
}

function resolveOptions(options: RoomReverbOptions = {}) {
  const spec = getRoomPreset(options.preset ?? 'dry');
  const sampleRate = options.sampleRate ?? DefaultSampleRate;
  if (!Number.isSafeInteger(sampleRate) || sampleRate < 8000) {
    throw new Error(`sampleRate 必须是 >= 8000 的安全整数，收到 ${String(sampleRate)}`);
  }
  return {
    spec,
    sampleRate,
    wet: expectRange(options.wet ?? spec.wet, 'wet', 0, 1),
    rt60Sec: expectRange(options.rt60Sec ?? spec.rt60Sec, 'rt60Sec', 0, 6),
    damping: expectRange(options.damping ?? spec.damping, 'damping', 0, 0.95),
    preDelayMs: expectRange(options.preDelayMs ?? spec.preDelayMs, 'preDelayMs', 0, 80),
    seed: options.seed ?? DefaultRoomSeed,
  };
}

/**
 * 原地对立体声总线施加共享空间算法混响（dry 或 wet=0 时严格零改动旁通）。
 */
export function applyRoomReverbInPlace(bus: StereoBuffer, options: RoomReverbOptions = {}): void {
  const [left, right] = bus;
  if (left.length !== right.length) throw new Error('立体声总线左右声道采样长度必须一致');
  const len = left.length;
  if (len === 0) return;

  const { spec, sampleRate, wet, rt60Sec, damping, preDelayMs, seed } = resolveOptions(options);
  if (wet <= 0 || rt60Sec <= 0) return;

  const preDelaySamples = goRound((preDelayMs / 1000) * sampleRate);
  const prngL = createMulberry32(seed ^ 0x9e3779b9);
  const prngR = createMulberry32(seed ^ 0x85ebca6b);
  const tankL = makeChannelTank(BaseCombLeft, BaseAllPassLeft, EarlyTapsLeftMs, EarlyTapsLeftGain, {
    sampleRate,
    rt60Sec,
    damping,
    preDelaySamples,
    roomScale: spec.roomScale,
    jitterFn: prngL,
  });
  const tankR = makeChannelTank(BaseCombRight, BaseAllPassRight, EarlyTapsRightMs, EarlyTapsRightGain, {
    sampleRate,
    rt60Sec,
    damping,
    preDelaySamples,
    roomScale: spec.roomScale,
    jitterFn: prngR,
  });

  const dryGain = 1 - wet * 0.25;
  const cross = spec.crossFeed;
  const direct = 1 - cross;

  for (let i = 0; i < len; i++) {
    const xL = left[i]!;
    const xR = right[i]!;
    const feedL = xL * direct + xR * cross;
    const feedR = xR * direct + xL * cross;
    const wetL = processTankSample(tankL, feedL, preDelaySamples, spec.erLevel, spec.lateLevel);
    const wetR = processTankSample(tankR, feedR, preDelaySamples, spec.erLevel, spec.lateLevel);
    left[i] = xL * dryGain + wetL * wet;
    right[i] = xR * dryGain + wetR * wet;
  }
}

/**
 * 纯函数对立体声缓冲施加共享空间混响，返回新缓冲（可选按 tailSeconds 追加尾音长度）。
 */
export function applyRoomReverb(bus: StereoBuffer, options: RoomReverbOptions = {}): StereoBuffer {
  const [srcL, srcR] = bus;
  if (srcL.length !== srcR.length) throw new Error('立体声总线左右声道采样长度必须一致');
  const sampleRate = options.sampleRate ?? DefaultSampleRate;
  const tailSec = options.tailSeconds ?? 0;
  if (!Number.isFinite(tailSec) || tailSec < 0) throw new Error(`tailSeconds 必须是非负有限数字，收到 ${tailSec}`);
  const extraSamples = tailSec > 0 ? goRound(tailSec * sampleRate) : 0;
  const totalLen = srcL.length + extraSamples;
  const outL = new Float64Array(totalLen);
  const outR = new Float64Array(totalLen);
  outL.set(srcL, 0);
  outR.set(srcR, 0);
  const out: StereoBuffer = [outL, outR];
  applyRoomReverbInPlace(out, options);
  return out;
}
