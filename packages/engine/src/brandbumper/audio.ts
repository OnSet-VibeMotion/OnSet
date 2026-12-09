/**
 * 方案 C（「焦点取景 · Director's Cut」）离线确定性电影音效合成器。
 *
 * 严格零外部依赖、零网络请求、零 Math.random()（固定种子 Mulberry32 PRNG）：
 * - 片头 Intro（~1.65s）：0.14s 对焦微响 → 0.42s 深木质打板撞击 + 电影低音五度和弦 [130.81, 196, 293.66, 392 Hz]；
 * - 片尾 Outro（~2.45s）：0.20s 温暖解决和弦 [196, 293.66, 392 Hz] → 0.85s 对焦轻响 + 影院落版和弦 [130.81, 196, 261.63, 329.63 Hz]。
 *
 * 响度控制：去除直流偏移、首尾防爆音微淡入淡出（首末采样精确归零）、温和电影标识响度（约 -18 LUFS / -19 dBFS RMS，
 * 绝不盖过正片人声）与 4× 加窗 Sinc 真峰值限幅（≤ -2.0 dBTP），重复生成 SHA-256 逐字节一致。
 */
import {
  applyFadeEnvelope,
  encodeWavPcm16,
  estimateTruePeakLinear,
  measurePcm16Metrics,
  normalizeToTruePeakCeiling,
  removeDcOffset,
  type SfxAudioMetrics,
} from '../baseassets/sfx';
import { goRound } from '../gofmt';
import { BumperChannels, type BumperKind, BumperSampleRate, bumperFrameCount } from './types';

/** 目标真峰值上限（dBTP），留足 1 dB 余量避免 AAC 编码产生取样间削波。 */
export const BumperTruePeakCeilingDB = -2.0;

/** 目标温和 RMS 响度（dBFS，对应约 -18 LUFS 电影标识响度，不压过 -14 LUFS 正片口播）。 */
const BumperTargetRmsDB = -19.5;

/** 固定种子的 Mulberry32 确定性 PRNG，输出 [0, 1)。 */
function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 规范三角波：输入相位 [0, 1) 返回 [-1, 1]。 */
function triangleWave(phase: number): number {
  const p = phase - Math.floor(phase);
  return p < 0.25 ? p * 4 : p < 0.75 ? 2 - p * 4 : p * 4 - 4;
}

/** 等功率立体声声像（pan ∈ [-1, 1]）。 */
function panGains(pan: number): [number, number] {
  const clamped = Math.max(-1, Math.min(1, pan));
  const angle = (clamped + 1) * 0.5 * (Math.PI * 0.5);
  return [Math.cos(angle), Math.sin(angle)];
}

/** 对焦机械微响（1400 Hz → 520 Hz 指数扫频正弦，0.03s 衰减）。 */
function mixFocusClick(left: Float64Array, right: Float64Array, startSample: number, sr: number): void {
  const len = Math.max(1, goRound(sr * 0.035));
  const end = Math.min(left.length, startSample + len);
  let phase = 0;
  const [gL, gR] = panGains(-0.06);
  for (let i = startSample; i < end; i++) {
    const t = (i - startSample) / sr;
    const freq = t < 0.025 ? 1400 * (520 / 1400) ** (t / 0.025) : 520;
    phase += (2 * Math.PI * freq) / sr;
    const env = t < 0.03 ? 0.14 * (0.001 / 0.14) ** (t / 0.03) : 0.001 * Math.exp(-(t - 0.03) / 0.002);
    const s = Math.sin(phase) * env;
    left[i] += s * gL;
    right[i] += s * gR;
  }
}

/** 方案 C 深沉木质打板撞击：1250 Hz Q=2.6 带通木击瞬态噪声 + 390 Hz→163.8 Hz 共振木腔三角波。 */
function mixWoodClapC(left: Float64Array, right: Float64Array, startSample: number, sr: number): void {
  const noiseLen = Math.max(1, goRound(sr * 0.065));
  const noiseEnd = Math.min(left.length, startSample + noiseLen);
  const randL = createPrng(0x4f4e5343); // "ONSC"
  const randR = createPrng(0x434c4150); // "CLAP"

  // 2 阶固定带通 biquad（f0 = 1250 Hz, Q = 2.6）
  const w0 = (2 * Math.PI * 1250) / sr;
  const alpha = Math.sin(w0) / (2 * 2.6);
  const invA0 = 1 / (1 + alpha);
  const b0 = alpha * invA0;
  const b2 = -alpha * invA0;
  const a1 = -2 * Math.cos(w0) * invA0;
  const a2 = (1 - alpha) * invA0;
  let lx1 = 0,
    lx2 = 0,
    ly1 = 0,
    ly2 = 0;
  let rx1 = 0,
    rx2 = 0,
    ry1 = 0,
    ry2 = 0;

  for (let i = startSample; i < noiseEnd; i++) {
    const k = i - startSample;
    const t = k / sr;
    const burstEnv = Math.exp(-k / (sr * 0.008));
    const nL = (randL() * 2 - 1) * burstEnv;
    const nR = (randR() * 2 - 1) * burstEnv;
    const yL = b0 * nL + b2 * lx2 - a1 * ly1 - a2 * ly2;
    lx2 = lx1;
    lx1 = nL;
    ly2 = ly1;
    ly1 = yL;
    const yR = b0 * nR + b2 * rx2 - a1 * ry1 - a2 * ry2;
    rx2 = rx1;
    rx1 = nR;
    ry2 = ry1;
    ry1 = yR;
    const gain = 0.72 * (0.001 / 0.72) ** (t / 0.065);
    // 略微混合左右声道保持中心聚焦与影院空间感
    left[i] += (yL * 0.85 + yR * 0.15) * gain;
    right[i] += (yR * 0.85 + yL * 0.15) * gain;
  }

  // 共振木腔主体敲击（390 Hz → 163.8 Hz，0.055s）
  const bodyLen = Math.max(1, goRound(sr * 0.055));
  const bodyEnd = Math.min(left.length, startSample + bodyLen);
  let phase = 0;
  for (let i = startSample; i < bodyEnd; i++) {
    const t = (i - startSample) / sr;
    const freq = t < 0.045 ? 390 * 0.42 ** (t / 0.045) : 390 * 0.42;
    phase += freq / sr;
    const gain = t < 0.05 ? 0.35 * (0.001 / 0.35) ** (t / 0.05) : 0.001 * Math.exp(-(t - 0.05) / 0.002);
    const s = triangleWave(phase) * gain * Math.SQRT1_2;
    left[i] += s;
    right[i] += s;
  }
}

/** 方案 C 影院温暖和弦：错峰三角波 + 2200 Hz → 650 Hz 指数低通滤波 + 平滑包络 + 细腻立体声展开。 */
function mixWarmChord(
  left: Float64Array,
  right: Float64Array,
  startSeconds: number,
  sr: number,
  notes: readonly number[],
  duration: number,
  gainPeak: number,
  stagger: number,
): void {
  const perNotePeak = gainPeak / Math.sqrt(notes.length);
  const attack = 0.035;
  const tailPad = 0.04;
  for (let idx = 0; idx < notes.length; idx++) {
    const freq = notes[idx]!;
    const noteStart = goRound((startSeconds + idx * stagger) * sr);
    const noteLen = Math.max(1, goRound((duration + tailPad) * sr));
    const end = Math.min(left.length, noteStart + noteLen);
    if (noteStart >= left.length) continue;

    const pan = notes.length > 1 ? ((idx / (notes.length - 1)) * 2 - 1) * 0.24 : 0;
    const [gL, gR] = panGains(pan);

    let phase = (idx * 0.13) % 1;
    let x1 = 0,
      x2 = 0,
      y1 = 0,
      y2 = 0;
    for (let i = Math.max(0, noteStart); i < end; i++) {
      const t = (i - noteStart) / sr;
      phase += freq / sr;
      const raw = triangleWave(phase);

      // 2 阶低通 biquad（2200 Hz → 650 Hz，Q = 0.7071）
      const fc = 2200 * (650 / 2200) ** Math.min(1, t / duration);
      const w0 = (2 * Math.PI * fc) / sr;
      const cosW0 = Math.cos(w0);
      const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
      const invA0 = 1 / (1 + alpha);
      const b0 = (1 - cosW0) * 0.5 * invA0;
      const b1 = (1 - cosW0) * invA0;
      const b2 = b0;
      const a1 = -2 * cosW0 * invA0;
      const a2 = (1 - alpha) * invA0;

      const filtered = b0 * raw + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = raw;
      y2 = y1;
      y1 = filtered;

      let env: number;
      if (t <= attack) {
        env = 0.0001 + (perNotePeak - 0.0001) * (t / attack);
      } else if (t <= duration) {
        env = perNotePeak * (0.0001 / perNotePeak) ** ((t - attack) / Math.max(0.001, duration - attack));
      } else {
        env = 0.0001 * Math.max(0, 1 - (t - duration) / tailPad);
      }
      const sample = filtered * env;
      left[i] += sample * gL;
      right[i] += sample * gR;
    }
  }
}

export interface SynthesizeBumperAudioResult {
  wav: Buffer;
  sampleRate: number;
  channels: number;
  totalSamples: number;
  metrics: SfxAudioMetrics;
}

/**
 * 合成方案 C 片头或片尾的确定性 48kHz 双声道 16-bit PCM WAV 音频，
 * 总采样数严格对齐 `goRound((frames / fps) * 48000)`。
 */
export function synthesizeBumperAudio(
  kind: BumperKind,
  fps: number,
  sampleRate = BumperSampleRate,
): SynthesizeBumperAudioResult {
  const frames = bumperFrameCount(kind, fps);
  const totalSamples = goRound((frames / fps) * sampleRate);
  const left = new Float64Array(totalSamples);
  const right = new Float64Array(totalSamples);

  if (kind === 'intro') {
    mixFocusClick(left, right, goRound(0.14 * sampleRate), sampleRate);
    mixWoodClapC(left, right, goRound(0.42 * sampleRate), sampleRate);
    mixWarmChord(left, right, 0.42, sampleRate, [130.81, 196.0, 293.66, 392.0], 1.25, 0.22, 0.02);
  } else {
    mixWarmChord(left, right, 0.2, sampleRate, [196.0, 293.66, 392.0], 1.2, 0.16, 0.04);
    mixFocusClick(left, right, goRound(0.85 * sampleRate), sampleRate);
    mixWarmChord(left, right, 0.85, sampleRate, [130.81, 196.0, 261.63, 329.63], 1.55, 0.19, 0.035);
  }

  const channels = [left, right];
  removeDcOffset(channels);

  // 尾部与视觉淡出同步收尾，并施加防爆音微淡入淡出（首末采样精确归零）
  const tailFadeSec = kind === 'intro' ? 0.18 : 0.3;
  applyFadeEnvelope(channels, goRound(sampleRate * 0.005), goRound(sampleRate * tailFadeSec));

  // 柔和响度校准：按有声段（全片 RMS）对齐温和影院标识电平，绝不盖过正片人声，再套用真峰值安全护栏
  let sumSq = 0;
  for (let i = 0; i < totalSamples; i++) sumSq += left[i]! * left[i]! + right[i]! * right[i]!;
  const rms = Math.sqrt(sumSq / Math.max(1, totalSamples * BumperChannels));
  if (rms > 1e-6) {
    const targetRms = 10 ** (BumperTargetRmsDB / 20);
    const gain = Math.min(4, targetRms / rms);
    for (const ch of channels) {
      for (let i = 0; i < ch.length; i++) ch[i]! *= gain;
    }
  }
  const peakLinear = estimateTruePeakLinear(channels);
  if (peakLinear > 10 ** (BumperTruePeakCeilingDB / 20)) {
    normalizeToTruePeakCeiling(channels, BumperTruePeakCeilingDB);
  }
  // 确保归一化后首末采样依旧精确为 0
  left[0] = 0;
  right[0] = 0;
  left[totalSamples - 1] = 0;
  right[totalSamples - 1] = 0;

  const wav = encodeWavPcm16(channels, sampleRate);
  return {
    wav,
    sampleRate,
    channels: BumperChannels,
    totalSamples,
    metrics: measurePcm16Metrics(wav),
  };
}
