/**
 * 纯 TypeScript 确定性 ZzFX 参数化离线合成引擎（48kHz Float64）。
 *
 * 借鉴 ZzFX（MIT）经典 20 参数微合成范式并补全固定种子 Mulberry32 PRNG 与可选共振滤波器：
 * - 支持正弦 / 三角 / 锯齿 / 软饱和方波(tan) / 噪声 / 标准方波；
 * - 支持频率滑音与加速度、音高跳变、周期重复、相位调制、噪声调制、位深压缩、延迟回声、颤音与低/高通滤波；
 * - 零 Math.random()、零外部依赖，相同参数与种子在同一运行环境中产出逐比特一致的浮点波形。
 */
import { BaseSfxSampleRate } from '../baseassets/sfx';
import { goRound } from '../gofmt';
import type { ZzfxParamsInput, ZzfxParamsObject, ZzfxShapeName, ZzfxWaveShape } from './schema';

export interface NormalizedZzfxParams {
  volume: number;
  randomness: number;
  frequency: number;
  attack: number;
  sustain: number;
  release: number;
  shape: ZzfxWaveShape;
  shape_curve: number;
  slide: number;
  delta_slide: number;
  pitch_jump: number;
  pitch_jump_time: number;
  repeat_time: number;
  noise: number;
  modulation: number;
  bit_crush: number;
  delay: number;
  sustain_volume: number;
  decay: number;
  tremolo: number;
  filter: number;
}

export interface ZzfxSynthesizeOptions {
  sampleRate?: number;
  seed?: number;
  pitch?: number;
  durationSeconds?: number;
}

const MaxZzfxDurationSeconds = 15;
const TwoPi = Math.PI * 2;

const ShapeNameToCode: Record<ZzfxShapeName, ZzfxWaveShape> = {
  sine: 0,
  triangle: 1,
  saw: 2,
  tan: 3,
  noise: 4,
  square: 5,
};

/** 固定种子的 Mulberry32 确定性 PRNG，输出 [0, 1)。 */
export function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 稳定 32 位 FNV-1a 哈希，用于从场景 ID / 事件索引 / 预设名派生确定性种子。 */
export function hashSeed(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const numOr = (v: number | null | undefined, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

/** 将 ZzFX 数组或具名对象归一化为完整参数结构体并施加安全边界。 */
export function normalizeZzfxParams(input: ZzfxParamsInput): NormalizedZzfxParams {
  let obj: ZzfxParamsObject;
  if (Array.isArray(input)) {
    obj = {
      volume: input[0] ?? undefined,
      randomness: input[1] ?? undefined,
      frequency: input[2] ?? undefined,
      attack: input[3] ?? undefined,
      sustain: input[4] ?? undefined,
      release: input[5] ?? undefined,
      shape:
        input[6] !== undefined && input[6] !== null ? (clamp(Math.trunc(input[6]), 0, 5) as ZzfxWaveShape) : undefined,
      shape_curve: input[7] ?? undefined,
      slide: input[8] ?? undefined,
      delta_slide: input[9] ?? undefined,
      pitch_jump: input[10] ?? undefined,
      pitch_jump_time: input[11] ?? undefined,
      repeat_time: input[12] ?? undefined,
      noise: input[13] ?? undefined,
      modulation: input[14] ?? undefined,
      bit_crush: input[15] ?? undefined,
      delay: input[16] ?? undefined,
      sustain_volume: input[17] ?? undefined,
      decay: input[18] ?? undefined,
      tremolo: input[19] ?? undefined,
      // 标准 ZzFX v1.4.0 数组末项 filter > 0 表示高通、< 0 表示低通；具名对象相反（> 0 低通、< 0 高通），这里转换符号以保持标准数组兼容。
      filter: input[20] !== undefined && input[20] !== null ? -input[20] : undefined,
    };
  } else {
    obj = input as ZzfxParamsObject;
  }

  let shape: ZzfxWaveShape = 0;
  if (typeof obj.shape === 'string') {
    shape = ShapeNameToCode[obj.shape] ?? 0;
  } else if (typeof obj.shape === 'number') {
    shape = clamp(Math.trunc(obj.shape), 0, 5) as ZzfxWaveShape;
  }

  return {
    volume: clamp(numOr(obj.volume, 1), 0, 4),
    randomness: clamp(numOr(obj.randomness, 0.05), 0, 1),
    frequency: clamp(numOr(obj.frequency, 220), 10, 20_000),
    attack: clamp(numOr(obj.attack, 0), 0, 5),
    sustain: clamp(numOr(obj.sustain, 0), 0, 10),
    release: clamp(numOr(obj.release, 0.1), 0, 10),
    shape,
    shape_curve: clamp(numOr(obj.shape_curve, 1), 0.1, 10),
    slide: clamp(numOr(obj.slide, 0), -100, 100),
    delta_slide: clamp(numOr(obj.delta_slide, 0), -100, 100),
    pitch_jump: clamp(numOr(obj.pitch_jump, 0), -10_000, 10_000),
    pitch_jump_time: clamp(numOr(obj.pitch_jump_time, 0), 0, 10),
    repeat_time: clamp(numOr(obj.repeat_time, 0), 0, 5),
    noise: clamp(numOr(obj.noise, 0), 0, 5),
    modulation: clamp(numOr(obj.modulation, 0), -1000, 1000),
    bit_crush: clamp(numOr(obj.bit_crush, 0), 0, 5),
    delay: clamp(numOr(obj.delay, 0), 0, 2),
    sustain_volume: clamp(numOr(obj.sustain_volume, 1), 0, 2),
    decay: clamp(numOr(obj.decay, 0), 0, 5),
    tremolo: clamp(numOr(obj.tremolo, 0), 0, 1),
    filter: clamp(numOr(obj.filter, 0), -20_000, 20_000),
  };
}

function sampleWave(shape: ZzfxWaveShape, phase: number, noiseVal: number): number {
  const frac = (((phase / TwoPi) % 1) + 1) % 1;
  switch (shape) {
    case 0:
      return Math.sin(phase);
    case 1:
      return 1 - 4 * Math.abs(frac - 0.5);
    case 2:
      return 1 - 2 * frac;
    case 3:
      return Math.tanh(Math.sin(phase) * 3.2);
    case 4:
      return noiseVal;
    case 5:
      return frac < 0.5 ? 1 : -1;
  }
}

/** 合成确定性单声道 Float64 波形。 */
export function synthesizeZzfx(input: ZzfxParamsInput, opts: ZzfxSynthesizeOptions = {}): Float64Array {
  const sr = opts.sampleRate ?? BaseSfxSampleRate;
  const p = normalizeZzfxParams(input);
  const rand = createPrng(opts.seed ?? 0x5a5a4658);
  const pitch = clamp(opts.pitch ?? 1, 0.25, 4);

  const randOffset = (rand() * 2 - 1) * p.randomness;
  const baseFreq = clamp(p.frequency * pitch * (1 + randOffset), 10, sr * 0.45);

  const attackS = Math.max(0.0005, p.attack);
  const decayS = p.decay;
  const sustainS = p.sustain;
  const releaseS = Math.max(0.005, p.release);
  const naturalDuration = attackS + decayS + sustainS + releaseS + p.delay;
  const duration = clamp(opts.durationSeconds ?? naturalDuration, 0.01, MaxZzfxDurationSeconds);

  // 若调用方显式覆写了 durationSeconds，按比例缩放各包络段以保持轮廓一致。
  const envScale = opts.durationSeconds !== undefined && naturalDuration > 0 ? duration / naturalDuration : 1;
  const attack = Math.max(1, goRound(attackS * envScale * sr));
  const decay = goRound(decayS * envScale * sr);
  const sustain = goRound(sustainS * envScale * sr);
  const release = Math.max(1, goRound(releaseS * envScale * sr));
  const delaySamples = goRound(p.delay * envScale * sr);
  const totalSamples = Math.max(
    Math.min(goRound(duration * sr), goRound(MaxZzfxDurationSeconds * sr)),
    Math.min(attack + decay + sustain + release + delaySamples, goRound(MaxZzfxDurationSeconds * sr)),
  );

  const out = new Float64Array(totalSamples);
  // 保存施加 volume 之前的延迟反馈缓冲，避免高 volume 在反馈环内被反复放大。
  const dryBuf = delaySamples > 0 ? new Float64Array(totalSamples) : null;
  const slideStart = (p.slide * 500 * TwoPi) / (sr * sr);
  const deltaSlide = (p.delta_slide * 500 * TwoPi) / (sr * sr * sr);
  const startFreqRad = (baseFreq * TwoPi) / sr;
  const pitchJumpRad = (p.pitch_jump * pitch * TwoPi) / sr;
  const pitchJumpAt = goRound(p.pitch_jump_time * sr);
  const repeatAt = goRound(p.repeat_time * sr);
  const modRad = (p.modulation * TwoPi) / sr;
  const bitCrushStep = p.bit_crush > 0 ? Math.max(1, goRound((p.bit_crush * sr) / 200)) : 0;

  // 可选一阶共振双二阶滤波器（filter > 0 低通，filter < 0 高通）
  let useFilter = false;
  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a1 = 0;
  let a2 = 0;
  if (Math.abs(p.filter) >= 20) {
    useFilter = true;
    const cutoff = clamp(Math.abs(p.filter), 20, sr * 0.45);
    const w0 = (TwoPi * cutoff) / sr;
    const cosW = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * 0.85);
    const invA0 = 1 / (1 + alpha);
    if (p.filter > 0) {
      b0 = ((1 - cosW) / 2) * invA0;
      b1 = (1 - cosW) * invA0;
      b2 = ((1 - cosW) / 2) * invA0;
    } else {
      b0 = ((1 + cosW) / 2) * invA0;
      b1 = -(1 + cosW) * invA0;
      b2 = ((1 + cosW) / 2) * invA0;
    }
    a1 = -2 * cosW * invA0;
    a2 = (1 - alpha) * invA0;
  }

  let freq = startFreqRad;
  let slide = slideStart;
  let phase = 0;
  let jumpApplied = false;
  let repeatCounter = 0;
  let cycleStart = 0;
  let heldSample = 0;
  let fx1 = 0;
  let fx2 = 0;
  let fy1 = 0;
  let fy2 = 0;
  const activeLength = attack + decay + sustain + release;

  for (let i = 0; i < totalSamples; i++) {
    if (repeatAt > 0 && ++repeatCounter >= repeatAt) {
      repeatCounter = 0;
      cycleStart = i;
      freq = startFreqRad;
      slide = slideStart;
      jumpApplied = false;
    }
    if (!jumpApplied && pitchJumpAt > 0 && i - cycleStart >= pitchJumpAt) {
      freq += pitchJumpRad;
      jumpApplied = true;
    }

    let env = 0;
    if (i < attack) {
      env = i / attack;
    } else if (i < attack + decay) {
      const k = (i - attack) / Math.max(1, decay);
      env = 1 - k * (1 - p.sustain_volume);
    } else if (i < attack + decay + sustain) {
      env = p.sustain_volume;
    } else if (i < activeLength) {
      const k = (i - attack - decay - sustain) / release;
      env = p.sustain_volume * (1 - k);
    }

    let sample = 0;
    if (i < activeLength) {
      const white = rand() * 2 - 1;
      const noiseMod = p.noise > 0 ? p.noise * white * 0.25 : 0;
      const phaseMod = modRad !== 0 ? Math.sin(i * modRad) * 1.5 : 0;
      if (bitCrushStep === 0 || i % bitCrushStep === 0) {
        let raw = sampleWave(p.shape, phase + phaseMod, white);
        if (p.shape !== 4 && p.shape_curve !== 1) {
          raw = Math.sign(raw) * Math.abs(raw) ** p.shape_curve;
        }
        heldSample = raw;
      }
      sample = heldSample * env;
      if (p.tremolo > 0) {
        sample *= 1 - p.tremolo * 0.5 * (1 - Math.sin((i / sr) * TwoPi * 12));
      }
      freq = Math.max(0.0005, freq + slide + noiseMod * 0.02);
      slide += deltaSlide;
      phase += freq;
    }

    if (dryBuf && i >= delaySamples) {
      sample += dryBuf[i - delaySamples] * 0.45;
    }

    if (useFilter) {
      const filtered = b0 * sample + b1 * fx1 + b2 * fx2 - a1 * fy1 - a2 * fy2;
      fx2 = fx1;
      fx1 = sample;
      fy2 = fy1;
      fy1 = filtered;
      sample = filtered;
    }

    if (dryBuf) dryBuf[i] = sample;
    out[i] = Math.tanh(sample * p.volume * 0.85);
  }

  // 短首尾保护淡变（0.5ms），避免 attack=0 或截断时出现直流台阶。
  const edge = Math.min(Math.max(2, goRound(sr * 0.0005)), Math.floor(totalSamples / 2));
  for (let i = 0; i < edge; i++) {
    const g = i / edge;
    out[i] *= g;
    out[totalSamples - 1 - i] *= g;
  }
  if (totalSamples > 0) {
    out[0] = 0;
    out[totalSamples - 1] = 0;
  }
  return out;
}
