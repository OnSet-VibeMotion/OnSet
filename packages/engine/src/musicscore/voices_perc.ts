/**
 * 离线打击乐合成音色库（@onset/engine/musicscore）：kick / snare / hihat / clap。
 * 100% 确定性纯 TypeScript（使用外部传入的确定性 PRNG，零 Math.random）。
 */
import type { StereoBuffer } from '../foley';
import { goRound } from '../gofmt';
import { designBiquad } from './dsp';

export interface PercVoiceParams {
  startSample: number;
  velocity: number;
  sampleRate: number;
  rng: () => number;
  attack?: number | null;
  release?: number | null;
  openHat?: boolean;
}

/** 紧实 808/模拟底鼓：158Hz→44Hz 指数音高下潜 + 柔和二次谐波 + 短瞬态击皮 + 软饱和。 */
export function renderKick(bus: StereoBuffer, p: PercVoiceParams): void {
  const sr = p.sampleRate;
  const durSec = Math.max(0.14, Math.min(0.65, p.release ?? 0.28));
  const len = goRound(durSec * sr);
  const atkSec = Math.max(0.0005, Math.min(0.02, p.attack ?? 0.0018));
  const decayRate = 4.2 / durSec;
  const [l, r] = bus;
  let phase = 0;

  for (let i = 0; i < len; i++) {
    const idx = p.startSample + i;
    if (idx < 0 || idx >= l.length) continue;
    const t = i / sr;
    const freq = 44 + 114 * Math.exp(-t * 38);
    phase += (2 * Math.PI * freq) / sr;
    const attack = t < atkSec ? t / atkSec : 1;
    const bodyEnv = Math.exp(-t * decayRate);
    const click = Math.sin(2 * Math.PI * 1950 * t) * Math.exp(-t * 280) * 0.24;
    const body = Math.sin(phase) + 0.18 * Math.sin(phase * 2) * Math.exp(-t * 26);
    const raw = (body * bodyEnv + click) * attack;
    const val = Math.tanh(raw * 1.25) * 0.92 * p.velocity;
    l[idx] = l[idx]! + val;
    r[idx] = r[idx]! + val;
  }
}

/** 清脆军鼓：188Hz→122Hz 腔体共鸣 + 立体声去相关带通响弦噪声。 */
export function renderSnare(bus: StereoBuffer, p: PercVoiceParams): void {
  const sr = p.sampleRate;
  const durSec = Math.max(0.12, Math.min(0.45, p.release ?? 0.2));
  const len = goRound(durSec * sr);
  const atkSec = Math.max(0.0005, Math.min(0.015, p.attack ?? 0.001));
  const bp = designBiquad('bandpass', 2400, 0.9, sr);
  const [l, r] = bus;
  let phase = 0;
  let lz1 = 0;
  let lz2 = 0;
  let rz1 = 0;
  let rz2 = 0;

  for (let i = 0; i < len; i++) {
    const idx = p.startSample + i;
    if (idx < 0 || idx >= l.length) continue;
    const t = i / sr;
    const freq = 122 + 68 * Math.exp(-t * 36);
    phase += (2 * Math.PI * freq) / sr;
    const attack = t < atkSec ? t / atkSec : 1;
    const body = Math.sin(phase) * Math.exp(-t * 24) * 0.62;

    const nL = p.rng() * 2 - 1;
    const nR = p.rng() * 2 - 1;
    const yL = bp.b0 * nL + lz1;
    lz1 = bp.b1 * nL - bp.a1 * yL + lz2;
    lz2 = bp.b2 * nL - bp.a2 * yL;
    const yR = bp.b0 * nR + rz1;
    rz1 = bp.b1 * nR - bp.a1 * yR + rz2;
    rz2 = bp.b2 * nR - bp.a2 * yR;

    const snapEnv = Math.exp(-t * (3.6 / durSec));
    const gain = attack * p.velocity * 0.78;
    l[idx] = l[idx]! + gain * (body + yL * snapEnv * 1.45);
    r[idx] = r[idx]! + gain * (body + yR * snapEnv * 1.45);
  }
}

// 经典 808 金属非谐波 6 振荡器频点（拉高至高频带使 48kHz 踩镲清脆通透）
const HatMetallicFreqs = [3120, 4190, 5210, 6480, 7840, 9320] as const;

/** 金属感踩镲（闭镲 tight / 开镲 shimmer）：6 振荡器非谐波簇 + 高通滤波白噪声。 */
export function renderHiHat(bus: StereoBuffer, p: PercVoiceParams): void {
  const sr = p.sampleRate;
  const open = Boolean(p.openHat);
  const durSec = Math.max(0.03, Math.min(0.6, p.release ?? (open ? 0.24 : 0.065)));
  const len = goRound(durSec * sr);
  const decay = open ? 11.5 : 48;
  const hp = designBiquad('highpass', 6200, 0.75, sr);
  const [l, r] = bus;
  let lz1 = 0;
  let lz2 = 0;
  let rz1 = 0;
  let rz2 = 0;

  for (let i = 0; i < len; i++) {
    const idx = p.startSample + i;
    if (idx < 0 || idx >= l.length) continue;
    const t = i / sr;
    const env = Math.min(1, t / 0.0008) * Math.exp(-t * decay);

    let metal = 0;
    for (let k = 0; k < HatMetallicFreqs.length; k++) {
      const f = HatMetallicFreqs[k]!;
      // 方波软限幅产生丰富的奇次金属泛音
      metal += Math.tanh(Math.sin(2 * Math.PI * f * t) * 2.2);
    }
    metal *= 1 / HatMetallicFreqs.length;

    const nL = p.rng() * 2 - 1;
    const nR = p.rng() * 2 - 1;
    const yL = hp.b0 * nL + lz1;
    lz1 = hp.b1 * nL - hp.a1 * yL + lz2;
    lz2 = hp.b2 * nL - hp.a2 * yL;
    const yR = hp.b0 * nR + rz1;
    rz1 = hp.b1 * nR - hp.a1 * yR + rz2;
    rz2 = hp.b2 * nR - hp.a2 * yR;

    const g = env * p.velocity * (open ? 0.34 : 0.38);
    l[idx] = l[idx]! + g * (0.48 * metal + 0.85 * yL);
    r[idx] = r[idx]! + g * (0.48 * metal + 0.85 * yR);
  }
}

/** 紧凑立体声拍手（多脉冲错峰起音 + 带通立体声噪声尾音）。 */
export function renderClap(bus: StereoBuffer, p: PercVoiceParams): void {
  const sr = p.sampleRate;
  const durSec = Math.max(0.12, Math.min(0.4, p.release ?? 0.22));
  const len = goRound(durSec * sr);
  const bp = designBiquad('bandpass', 1450, 1.15, sr);
  const [l, r] = bus;
  const bursts = [0, 0.011, 0.022, 0.032];
  let lz1 = 0;
  let lz2 = 0;
  let rz1 = 0;
  let rz2 = 0;

  for (let i = 0; i < len; i++) {
    const idx = p.startSample + i;
    if (idx < 0 || idx >= l.length) continue;
    const t = i / sr;

    let env = 0;
    for (let b = 0; b < bursts.length; b++) {
      const dt = t - bursts[b]!;
      if (dt >= 0) {
        const isLast = b === bursts.length - 1;
        env += isLast ? Math.exp(-dt * (4.2 / durSec)) : Math.exp(-dt * 145) * 0.72;
      }
    }
    env = Math.min(1.4, env);

    const nL = p.rng() * 2 - 1;
    const nR = p.rng() * 2 - 1;
    const yL = bp.b0 * nL + lz1;
    lz1 = bp.b1 * nL - bp.a1 * yL + lz2;
    lz2 = bp.b2 * nL - bp.a2 * yL;
    const yR = bp.b0 * nR + rz1;
    rz1 = bp.b1 * nR - bp.a1 * yR + rz2;
    rz2 = bp.b2 * nR - bp.a2 * yR;

    const g = env * p.velocity * 0.68;
    l[idx] = l[idx]! + yL * g;
    r[idx] = r[idx]! + yR * g;
  }
}
