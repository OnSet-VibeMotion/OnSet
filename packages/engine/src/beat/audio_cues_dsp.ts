/**
 * 纯 TypeScript 三频段音频瞬态（Onset）与能量包络 DSP 引擎。
 *
 * 零 Python、零 PyTorch、零外部原生依赖：
 * - 基-2 Cooley-Tukey FFT（N=1024，Hann 窗，hop=120 @ 24kHz => 5ms 时间分辨率）
 * - 三频段 Parseval 平衡正谱通量：low (<180Hz 底鼓/贝斯)、mid (180–2000Hz 军鼓/合成器/主旋律)、high (>2000Hz 踩镲/高频瞬态)
 * - 自适应局部基线峰值拾取 + 最小间隔去重
 * - 0.5 秒 RMS dBFS 能量包络（用于识别段落起伏、Drop 与呼吸间隙）
 */
import { frameOf } from '../frames';
import { goRound } from '../gofmt';
import { DefaultMinRegularityForBpm, deriveGridFromAudioCues, estimateTempoFromFlux } from './audio_cues_tempo';

export { DefaultMinRegularityForBpm, deriveGridFromAudioCues };

export const AudioCuesSchemaVersion = 1;
export const AudioCuesSampleRate = 24_000;
export const AudioCuesFftSize = 1024;
export const AudioCuesHopSize = 120;
export const AudioCuesLowMaxHz = 180;
export const AudioCuesMidMaxHz = 2000;
export const AudioCuesEnvelopeBinSec = 0.5;

export type CueBand = 'low' | 'mid' | 'high';

export interface BandWeights {
  low: number;
  mid: number;
  high: number;
}

export interface AudioCueEvent {
  timeSec: number;
  frame: number;
  strength: number;
  band: CueBand;
  bandWeights: BandWeights;
}

export interface EnergyEnvelopeBin {
  timeSec: number;
  rmsDbfs: number;
}

export interface AudioCuesReport {
  schemaVersion: number;
  durationSec: number;
  startSec: number;
  fps: number;
  sampleRate: number;
  estimatedBpm: number | null;
  gridRegularity: number;
  phaseSec: number | null;
  events: AudioCueEvent[];
  energyEnvelope: EnergyEnvelopeBin[];
}

export interface AnalyzePcmAudioCuesOptions {
  sampleRate?: number;
  fps?: number;
  startSec?: number;
  sensitivity?: number;
  minGapSec?: number;
}

function round2(v: number): number {
  return goRound(v * 100) / 100 + 0;
}

function round4(v: number): number {
  return goRound(v * 10_000) / 10_000 + 0;
}

/** 原地基-2 Cooley-Tukey 正向 FFT（长度必须为 2 的幂）。 */
export function fftInPlace(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]!;
      re[i] = re[j]!;
      re[j] = tr;
      const ti = im[i]!;
      im[i] = im[j]!;
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (-2 * Math.PI) / len;
    const wLenRe = Math.cos(angle);
    const wLenIm = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j]!;
        const uIm = im[i + j]!;
        const vRe = re[i + j + half]! * wRe - im[i + j + half]! * wIm;
        const vIm = re[i + j + half]! * wIm + im[i + j + half]! * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextRe = wRe * wLenRe - wIm * wLenIm;
        wIm = wRe * wLenIm + wIm * wLenRe;
        wRe = nextRe;
      }
    }
  }
}

function buildHannWindow(size: number): Float64Array {
  const w = new Float64Array(size);
  const denom = Math.max(1, size - 1);
  for (let i = 0; i < size; i++) {
    w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / denom));
  }
  return w;
}

function computeEnergyEnvelope(samples: Float32Array, sampleRate: number): EnergyEnvelopeBin[] {
  if (samples.length === 0) return [];
  const binSamples = Math.max(1, Math.round(AudioCuesEnvelopeBinSec * sampleRate));
  const bins: EnergyEnvelopeBin[] = [];
  for (let start = 0; start < samples.length; start += binSamples) {
    const end = Math.min(samples.length, start + binSamples);
    let sum2 = 0;
    for (let i = start; i < end; i++) {
      const s = samples[i]!;
      sum2 += s * s;
    }
    const rms = Math.sqrt(sum2 / Math.max(1, end - start));
    const rmsDbfs = rms > 1e-6 ? round2(20 * Math.log10(rms)) : -120;
    bins.push({ timeSec: round4(start / sampleRate), rmsDbfs });
  }
  return bins;
}

/** 对单声道 float32 PCM 执行纯 TypeScript 三频段瞬态分析与能量包络计算。 */
export function analyzePcmAudioCues(samples: Float32Array, opts: AnalyzePcmAudioCuesOptions = {}): AudioCuesReport {
  const sampleRate = opts.sampleRate ?? AudioCuesSampleRate;
  const fps = opts.fps ?? 30;
  const startSec = opts.startSec ?? 0;
  const sensitivity = opts.sensitivity ?? 1.35;
  const minGapSec = opts.minGapSec ?? 0.07;

  if (!Number.isFinite(sampleRate) || sampleRate <= 0) throw new Error(`无效采样率：${sampleRate}`);
  if (!Number.isFinite(fps) || fps <= 0) throw new Error(`无效帧率：${fps}`);
  if (!Number.isFinite(startSec) || startSec < 0) throw new Error(`无效起始秒数：${startSec}`);

  const durationSec = round4(samples.length / sampleRate);
  const energyEnvelope = computeEnergyEnvelope(samples, sampleRate);
  if (samples.length === 0) {
    return {
      schemaVersion: AudioCuesSchemaVersion,
      durationSec: 0,
      startSec: round4(startSec),
      fps,
      sampleRate,
      estimatedBpm: null,
      gridRegularity: 0,
      phaseSec: null,
      events: [],
      energyEnvelope,
    };
  }

  const N = AudioCuesFftSize;
  const hop = AudioCuesHopSize;
  const hopSec = hop / sampleRate;
  const halfBins = N >> 1;
  const binHz = sampleRate / N;
  const lowEndBin = Math.min(halfBins, Math.floor((AudioCuesLowMaxHz - 1e-6) / binHz));
  const midEndBin = Math.min(halfBins, Math.floor(AudioCuesMidMaxHz / binHz));

  const numFrames = samples.length >= N ? Math.floor((samples.length - N) / hop) + 1 : 1;
  const hann = buildHannWindow(N);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const prevMag = new Float64Array(halfBins + 1);
  const lowFlux = new Float64Array(numFrames);
  const midFlux = new Float64Array(numFrames);
  const highFlux = new Float64Array(numFrames);
  const totalFlux = new Float64Array(numFrames);

  let maxFlux = 0;
  for (let f = 0; f < numFrames; f++) {
    const offset = f * hop;
    for (let i = 0; i < N; i++) {
      const idx = offset + i;
      re[i] = idx < samples.length ? samples[idx]! * hann[i]! : 0;
      im[i] = 0;
    }
    fftInPlace(re, im);

    let lowSum2 = 0;
    let midSum2 = 0;
    let highSum2 = 0;
    for (let k = 1; k <= halfBins; k++) {
      const mag = Math.hypot(re[k]!, im[k]!);
      const diff = mag - prevMag[k]!;
      prevMag[k] = mag;
      if (diff <= 0) continue;
      const d2 = diff * diff;
      if (k <= lowEndBin) lowSum2 += d2;
      else if (k <= midEndBin) midSum2 += d2;
      else highSum2 += d2;
    }
    const lf = Math.sqrt(lowSum2);
    const mf = Math.sqrt(midSum2);
    const hf = Math.sqrt(highSum2);
    const tf = lf + mf + hf;
    lowFlux[f] = lf;
    midFlux[f] = mf;
    highFlux[f] = hf;
    totalFlux[f] = tf;
    if (tf > maxFlux) maxFlux = tf;
  }

  const halfWin = Math.max(4, Math.round(0.25 / hopSec));
  const prefix1 = new Float64Array(numFrames + 1);
  const prefix2 = new Float64Array(numFrames + 1);
  for (let i = 0; i < numFrames; i++) {
    const v = totalFlux[i]!;
    prefix1[i + 1] = prefix1[i]! + v;
    prefix2[i + 1] = prefix2[i]! + v * v;
  }

  const rectified = new Float64Array(numFrames);
  const globalFloor = Math.max(maxFlux * 0.08, 0.02);
  const minGapFrames = Math.max(1, Math.round(minGapSec / hopSec));
  const rawPeaks: number[] = [];

  for (let f = 0; f < numFrames; f++) {
    const lo = Math.max(0, f - halfWin);
    const hi = Math.min(numFrames, f + halfWin + 1);
    const count = hi - lo;
    const mean = (prefix1[hi]! - prefix1[lo]!) / count;
    const mean2 = (prefix2[hi]! - prefix2[lo]!) / count;
    const std = Math.sqrt(Math.max(0, mean2 - mean * mean));
    const cur = totalFlux[f]!;
    rectified[f] = Math.max(0, cur - mean);

    const threshold = Math.max(mean + sensitivity * std, globalFloor);
    if (cur < threshold) continue;
    const left = f > 0 ? totalFlux[f - 1]! : -1;
    const right = f + 1 < numFrames ? totalFlux[f + 1]! : -1;
    if (cur < left || cur < right) continue;
    if (cur === left && f > 0) continue;

    if (rawPeaks.length > 0 && f - rawPeaks[rawPeaks.length - 1]! < minGapFrames) {
      if (cur > totalFlux[rawPeaks[rawPeaks.length - 1]!]!) {
        rawPeaks[rawPeaks.length - 1] = f;
      }
    } else {
      rawPeaks.push(f);
    }
  }

  const peakFluxes = rawPeaks.map((f) => totalFlux[f]!).sort((a, b) => a - b);
  const normRef =
    peakFluxes.length > 0
      ? Math.max(1e-6, peakFluxes[Math.min(peakFluxes.length - 1, Math.floor(peakFluxes.length * 0.95))]!)
      : 1;

  const events: AudioCueEvent[] = rawPeaks.map((f) => {
    let l = 0;
    let m = 0;
    let h = 0;
    const aLo = Math.max(0, f - 2);
    const aHi = Math.min(numFrames - 1, f + 2);
    for (let j = aLo; j <= aHi; j++) {
      if (lowFlux[j]! > l) l = lowFlux[j]!;
      if (midFlux[j]! > m) m = midFlux[j]!;
      if (highFlux[j]! > h) h = highFlux[j]!;
    }
    const sum = l + m + h || 1;
    const lowW = round4(l / sum);
    const midW = round4(m / sum);
    const highW = round4(Math.max(0, 1 - lowW - midW));
    const band: CueBand = l >= m && l >= h ? 'low' : m >= h ? 'mid' : 'high';
    const rawTime = Math.max(0, Math.min(durationSec, (f * hop + N / 2) / sampleRate));
    const timeSec = round4(rawTime);
    const strength = round4(Math.min(1, totalFlux[f]! / normRef));
    return {
      timeSec,
      frame: frameOf(timeSec, fps),
      strength,
      band,
      bandWeights: { low: lowW, mid: midW, high: highW },
    };
  });

  const tempo = estimateTempoFromFlux(rectified, hopSec, N, hop, durationSec, events.length);

  return {
    schemaVersion: AudioCuesSchemaVersion,
    durationSec,
    startSec: round4(startSec),
    fps,
    sampleRate,
    estimatedBpm: tempo.estimatedBpm,
    gridRegularity: tempo.gridRegularity,
    phaseSec: tempo.phaseSec,
    events,
    energyEnvelope,
  };
}
