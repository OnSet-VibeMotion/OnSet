/**
 * 程序化示范配乐的合成器声部（底鼓、军鼓、踩镲、贝斯、和弦点奏）。
 * 全程确定性计算，零 Math.random。
 */

import { goRound } from '../gofmt';

export type DemoGrooveStyle = 'funk' | 'synth';

/** 确定性 mulberry32 伪随机数（完全不用 Math.random）。 */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function addStereo(buf: Float64Array, frame: number, left: number, right: number): void {
  const idx = frame * 2;
  if (idx < 0 || idx + 1 >= buf.length) return;
  buf[idx] = buf[idx]! + left;
  buf[idx + 1] = buf[idx + 1]! + right;
}

/** 紧实低频底鼓（< 150Hz 主能量，驱动 low 频段 cue）。 */
export function addKick(buf: Float64Array, startFrame: number, sr: number, gain: number): void {
  const len = goRound(0.24 * sr);
  let phase = 0;
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const freq = 46 + 104 * Math.exp(-t * 36);
    phase += (2 * Math.PI * freq) / sr;
    const env = Math.min(1, t / 0.0025) * Math.exp(-t * 14);
    const body = Math.sin(phase) + 0.22 * Math.sin(phase * 2) * Math.exp(-t * 28);
    const val = gain * env * body;
    addStereo(buf, startFrame + i, val, val);
  }
}

/** 清脆中频军鼓（200–1800Hz 腔体 + 带通噪声，驱动 mid 频段 cue）。 */
export function addSnare(buf: Float64Array, startFrame: number, sr: number, gain: number, rng: () => number): void {
  const len = goRound(0.18 * sr);
  let phase = 0;
  let lp = 0;
  let hpPrevIn = 0;
  let hpPrevOut = 0;
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const freq = 155 + 85 * Math.exp(-t * 32);
    phase += (2 * Math.PI * freq) / sr;
    const body = Math.sin(phase) * Math.exp(-t * 26);
    const white = rng() * 2 - 1;
    const hp = 0.94 * (hpPrevOut + white - hpPrevIn);
    hpPrevIn = white;
    hpPrevOut = hp;
    lp += 0.21 * (hp - lp);
    const snap = lp * Math.exp(-t * 20) * 1.9;
    const env = Math.min(1, t / 0.0015);
    const val = gain * env * (0.58 * body + 0.72 * snap);
    addStereo(buf, startFrame + i, val * 0.97, val * 1.03);
  }
}

/** 明亮高频踩镲/金属击点（3–9kHz 主能量，驱动 high 频段 cue，24kHz 降采样后依然饱满）。 */
export function addHiHat(
  buf: Float64Array,
  startFrame: number,
  sr: number,
  gain: number,
  open: boolean,
  pan: number,
  rng: () => number,
): void {
  const dur = open ? 0.14 : 0.055;
  const decay = open ? 18 : 56;
  const len = goRound(dur * sr);
  let prevIn = 0;
  let prevHp = 0;
  let lp = 0;
  const lGain = gain * (1 - Math.max(0, pan) * 0.35);
  const rGain = gain * (1 - Math.max(0, -pan) * 0.35);
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const w = rng() * 2 - 1;
    const hp = 0.62 * (prevHp + w - prevIn);
    prevIn = w;
    prevHp = hp;
    lp += 0.65 * (hp - lp);
    const metallic =
      0.38 * Math.sin(2 * Math.PI * 3420 * t) +
      0.34 * Math.sin(2 * Math.PI * 5180 * t) +
      0.28 * Math.sin(2 * Math.PI * 7360 * t);
    const env = Math.min(1, t / 0.0008) * Math.exp(-t * decay);
    const val = env * (0.65 * lp + 0.65 * metallic);
    addStereo(buf, startFrame + i, val * lGain, val * rGain);
  }
}

/** 弹性贝斯音符（偏低中频）。 */
export function addBassNote(
  buf: Float64Array,
  startFrame: number,
  sr: number,
  freq: number,
  durSec: number,
  gain: number,
): void {
  const len = goRound(durSec * sr);
  let phase = 0;
  const releaseLen = goRound(0.015 * sr);
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    phase += (2 * Math.PI * freq) / sr;
    const attack = Math.min(1, t / 0.006);
    const release = i > len - releaseLen ? Math.max(0, (len - i) / releaseLen) : 1;
    const decay = Math.exp(-t * 5.2);
    const tone =
      0.72 * Math.sin(phase) +
      0.24 * Math.sin(phase * 2) * Math.exp(-t * 9) +
      0.08 * Math.sin(phase * 3) * Math.exp(-t * 14);
    const val = gain * attack * release * decay * tone;
    addStereo(buf, startFrame + i, val, val);
  }
}

/** Funk / Synth 和弦点奏（中频主能量 + 立体声展开）。 */
export function addChordStab(
  buf: Float64Array,
  startFrame: number,
  sr: number,
  freqs: readonly number[],
  durSec: number,
  gain: number,
  style: DemoGrooveStyle,
): void {
  const len = goRound(durSec * sr);
  const decayRate = style === 'funk' ? 14 : 6.5;
  const invN = 1 / Math.max(1, freqs.length);
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const attack = Math.min(1, t / (style === 'funk' ? 0.004 : 0.014));
    const env = attack * Math.exp(-t * decayRate);
    let left = 0;
    let right = 0;
    for (let fIdx = 0; fIdx < freqs.length; fIdx++) {
      const f = freqs[fIdx]!;
      const detune = style === 'synth' ? 1 + (fIdx % 2 === 0 ? 0.003 : -0.003) : 1;
      const wL = Math.sin(2 * Math.PI * f * t) + 0.28 * Math.sin(2 * Math.PI * f * 2 * t) * Math.exp(-t * 10);
      const wR =
        Math.sin(2 * Math.PI * f * detune * t) + 0.28 * Math.sin(2 * Math.PI * f * 2 * detune * t) * Math.exp(-t * 10);
      left += wL * (fIdx % 2 === 0 ? 1.12 : 0.88);
      right += wR * (fIdx % 2 === 0 ? 0.88 : 1.12);
    }
    addStereo(buf, startFrame + i, gain * env * left * invN, gain * env * right * invN);
  }
}
