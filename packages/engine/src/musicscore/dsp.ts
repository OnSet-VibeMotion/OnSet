/**
 * 纯 TypeScript 确定性离线音频 DSP 基础模块（@onset/engine/musicscore）：
 * - PolyBLEP 抗混叠基础振荡器（saw / square / triangle / sine）
 * - RBJ 双二阶滤波器（低通 / 高通 / 带通，支持立体声轨道原地滤波）
 * - ADSR 包络、等功率声像叠加与软拐点峰值保护
 * - 纯 TS ITU-R BS.1770-4 K-加权积分响度（LUFS）测量器（48kHz 精确系数）
 */
import { estimateTruePeakLinear, normalizeToTruePeakCeiling } from '../baseassets/sfx';
import type { StereoBuffer } from '../foley';
import { formatFixed, goRound } from '../gofmt';
import { SilenceFloorDB } from '../mediaprobe';

/** PolyBLEP 抗混叠步进修正项（用于 saw 与 pulse/square 波形消除高频折返失真）。 */
export function polyBlep(t: number, dt: number): number {
  if (t < dt) {
    const x = t / dt;
    return x + x - x * x - 1;
  }
  if (t > 1 - dt) {
    const x = (t - 1) / dt;
    return x * x + x + x + 1;
  }
  return 0;
}

export function blepSaw(phase: number, dt: number): number {
  return 2 * phase - 1 - polyBlep(phase, dt);
}

export function blepPulse(phase: number, dt: number, duty = 0.5): number {
  const raw = phase < duty ? 1 : -1;
  const shifted = (phase + 1 - duty) % 1;
  // 扣除矩形波占空比固有直流分量 (2*duty - 1)，保持严格零均值
  return raw - (2 * duty - 1) + polyBlep(phase, dt) - polyBlep(shifted, dt);
}

/** 单极去直流滤波器（保留前面静音段严格归零，避免全局减均值污染静音区间）。 */
export function applyDcBlockerStereoInPlace(bus: StereoBuffer): void {
  const r = 0.9992;
  for (const ch of bus) {
    let prevX = 0;
    let prevY = 0;
    for (let i = 0; i < ch.length; i++) {
      const x = ch[i]!;
      const y = x - prevX + r * prevY;
      prevX = x;
      prevY = y;
      ch[i] = y;
    }
  }
}

export interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

export function designBiquad(
  type: 'lowpass' | 'highpass' | 'bandpass',
  freqHz: number,
  q: number,
  sampleRate: number,
): BiquadCoeffs {
  const fc = Math.max(15, Math.min(sampleRate * 0.46, freqHz));
  const w0 = (2 * Math.PI * fc) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * Math.max(0.15, q));
  const invA0 = 1 / (1 + alpha);

  if (type === 'lowpass') {
    const b1 = (1 - cosW0) * invA0;
    const b0 = b1 * 0.5;
    return { b0, b1, b2: b0, a1: -2 * cosW0 * invA0, a2: (1 - alpha) * invA0 };
  }
  if (type === 'highpass') {
    const b0 = (1 + cosW0) * 0.5 * invA0;
    const b1 = -(1 + cosW0) * invA0;
    return { b0, b1, b2: b0, a1: -2 * cosW0 * invA0, a2: (1 - alpha) * invA0 };
  }
  // bandpass (constant 0 dB peak gain)
  return { b0: alpha * invA0, b1: 0, b2: -alpha * invA0, a1: -2 * cosW0 * invA0, a2: (1 - alpha) * invA0 };
}

/** 原地对立体声缓冲施加双二阶滤波（Direct Form II Transposed，数值稳定）。 */
export function applyBiquadStereoInPlace(
  bus: StereoBuffer,
  type: 'lowpass' | 'highpass' | 'bandpass',
  freqHz: number,
  q: number,
  sampleRate: number,
): void {
  const c = designBiquad(type, freqHz, q, sampleRate);
  for (const ch of bus) {
    let z1 = 0;
    let z2 = 0;
    for (let i = 0; i < ch.length; i++) {
      const x = ch[i]!;
      const y = c.b0 * x + z1;
      z1 = c.b1 * x - c.a1 * y + z2;
      z2 = c.b2 * x - c.a2 * y;
      ch[i] = y;
    }
  }
}

/** 单声道无爆音 ADSR 包络（gateDurSec 为按键持续时长，总渲染时长为 gateDurSec + releaseSec）。 */
export function adsrEnvelope(
  t: number,
  gateDurSec: number,
  attackSec: number,
  decaySec: number,
  sustain: number,
  releaseSec: number,
): number {
  if (t < 0) return 0;
  const atk = Math.max(0.0005, attackSec);
  const dec = Math.max(0.001, decaySec);
  const rel = Math.max(0.003, releaseSec);

  let level: number;
  if (t < atk) {
    level = t / atk;
  } else if (t < atk + dec) {
    const u = (t - atk) / dec;
    level = 1 - (1 - sustain) * (1 - Math.exp(-3.5 * u));
  } else {
    level = sustain;
  }

  if (t > gateDurSec) {
    const relT = t - gateDurSec;
    if (relT >= rel) return 0;
    // 在门控结束瞬间的实时电平上平滑衰减，避免短音符在 attack/decay 途中跳变爆音
    let gateLevel: number;
    if (gateDurSec < atk) {
      gateLevel = gateDurSec / atk;
    } else if (gateDurSec < atk + dec) {
      const u = (gateDurSec - atk) / dec;
      gateLevel = 1 - (1 - sustain) * (1 - Math.exp(-3.5 * u));
    } else {
      gateLevel = sustain;
    }
    const uRel = relT / rel;
    level = gateLevel * 0.5 * (1 + Math.cos(Math.PI * uRel));
  }
  return level;
}

/** 向立体声缓冲叠加带等功率声像的单一样本。 */
export function addPannedSample(bus: StereoBuffer, index: number, mono: number, pan: number): void {
  const [l, r] = bus;
  if (index < 0 || index >= l.length) return;
  const p = (Math.max(-1, Math.min(1, pan)) + 1) * 0.5;
  l[index] = l[index]! + mono * Math.cos(p * Math.PI * 0.5);
  r[index] = r[index]! + mono * Math.sin(p * Math.PI * 0.5);
}

/** 对称奇函数软拐点峰值保护（仅压缩高于 knee 的瞬态，零直流偏移）。 */
export function applySoftPeakLimiter(bus: StereoBuffer, ceilingLinear: number): void {
  const knee = ceilingLinear * 0.72;
  const headroom = Math.max(1e-6, ceilingLinear - knee);
  for (const ch of bus) {
    for (let i = 0; i < ch.length; i++) {
      const x = ch[i]!;
      const abs = Math.abs(x);
      if (abs > knee) {
        ch[i] = Math.sign(x) * (knee + headroom * Math.tanh((abs - knee) / headroom));
      }
    }
  }
}

// ITU-R BS.1770-4 48kHz 精确 K-加权双级滤波器系数（Pre-filter 高频搁架 + RLB 高通）
const KStage1: BiquadCoeffs = {
  b0: 1.53512485958697,
  b1: -2.69169618940638,
  b2: 1.19839281085285,
  a1: -1.69065929318241,
  a2: 0.73248077421585,
};
const KStage2: BiquadCoeffs = {
  b0: 1.0,
  b1: -2.0,
  b2: 1.0,
  a1: -1.99004745483398,
  a2: 0.99007225036621,
};

function kWeightChannel(src: Float64Array): Float64Array {
  const out = new Float64Array(src.length);
  let s1z1 = 0;
  let s1z2 = 0;
  let s2z1 = 0;
  let s2z2 = 0;
  for (let i = 0; i < src.length; i++) {
    const x = src[i]!;
    const y1 = KStage1.b0 * x + s1z1;
    s1z1 = KStage1.b1 * x - KStage1.a1 * y1 + s1z2;
    s1z2 = KStage1.b2 * x - KStage1.a2 * y1;

    const y2 = KStage2.b0 * y1 + s2z1;
    s2z1 = KStage2.b1 * y1 - KStage2.a1 * y2 + s2z2;
    s2z2 = KStage2.b2 * y1 - KStage2.a2 * y2;
    out[i] = y2;
  }
  return out;
}

/**
 * 纯 TypeScript ITU-R BS.1770-4 / EBU R128 积分响度估算（48kHz 立体声，400ms 窗 / 75% 重叠 / -70 与 -10 LU 双重门控）。
 */
export function measureIntegratedLufs(bus: StereoBuffer, sampleRate = 48_000): number {
  const n = bus[0].length;
  if (n === 0) return SilenceFloorDB;
  const kL = kWeightChannel(bus[0]);
  const kR = kWeightChannel(bus[1]);

  const blockLen = Math.max(1, goRound(0.4 * sampleRate));
  const hopLen = Math.max(1, goRound(0.1 * sampleRate));

  if (n < blockLen) {
    let energy = 0;
    for (let i = 0; i < n; i++) energy += kL[i]! * kL[i]! + kR[i]! * kR[i]!;
    const meanSq = energy / n;
    return meanSq > 1e-12 ? -0.691 + 10 * Math.log10(meanSq) : SilenceFloorDB;
  }

  // 前缀和实现 O(N) 400ms 块能量计算
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    prefix[i + 1] = prefix[i]! + kL[i]! * kL[i]! + kR[i]! * kR[i]!;
  }

  const blockMeanSq: number[] = [];
  for (let start = 0; start + blockLen <= n; start += hopLen) {
    const z = (prefix[start + blockLen]! - prefix[start]!) / blockLen;
    if (z > 0) {
      const l = -0.691 + 10 * Math.log10(z);
      if (l > -70) blockMeanSq.push(z);
    }
  }
  if (blockMeanSq.length === 0) return SilenceFloorDB;

  let absSum = 0;
  for (const z of blockMeanSq) absSum += z;
  const absMean = absSum / blockMeanSq.length;
  const relThreshold = -0.691 + 10 * Math.log10(absMean) - 10;

  let relSum = 0;
  let relCount = 0;
  for (const z of blockMeanSq) {
    const l = -0.691 + 10 * Math.log10(z);
    if (l > relThreshold) {
      relSum += z;
      relCount++;
    }
  }
  if (relCount === 0) return SilenceFloorDB;
  return -0.691 + 10 * Math.log10(relSum / relCount);
}

/** 迭代式 BS.1770-4 自动响度归一化与 4× Sinc 真峰值砖墙限幅。 */
export function normalizeAndLimitMaster(
  bus: StereoBuffer,
  sampleRate: number,
  normalize: boolean,
  targetLufs: number,
  ceilingDb: number,
): { integratedLufs: number; appliedGainDb: number } {
  const effectiveCeilingDb = ceilingDb - 0.04;
  const effectiveCeilingLinear = 10 ** (effectiveCeilingDb / 20);
  let appliedGainDb = 0;

  if (normalize) {
    for (let pass = 0; pass < 3; pass++) {
      const currentLufs = measureIntegratedLufs(bus, sampleRate);
      if (currentLufs <= SilenceFloorDB + 1) break;
      const diffDb = targetLufs - currentLufs;
      if (Math.abs(diffDb) <= 0.15) break;
      const clampedStep = Math.max(-36, Math.min(36, diffDb));
      const linear = 10 ** (clampedStep / 20);
      for (const ch of bus) {
        for (let i = 0; i < ch.length; i++) ch[i] = ch[i]! * linear;
      }
      appliedGainDb += clampedStep;
      if (estimateTruePeakLinear(bus) > effectiveCeilingLinear) {
        applySoftPeakLimiter(bus, effectiveCeilingLinear);
        if (estimateTruePeakLinear(bus) > effectiveCeilingLinear) {
          normalizeToTruePeakCeiling(bus, effectiveCeilingDb);
        }
      }
    }
  }

  if (estimateTruePeakLinear(bus) > effectiveCeilingLinear) {
    applySoftPeakLimiter(bus, effectiveCeilingLinear);
    if (estimateTruePeakLinear(bus) > effectiveCeilingLinear) {
      normalizeToTruePeakCeiling(bus, effectiveCeilingDb);
    }
  }

  return {
    integratedLufs: Number(formatFixed(measureIntegratedLufs(bus, sampleRate), 2)),
    appliedGainDb: Number(formatFixed(appliedGainDb, 2)),
  };
}
