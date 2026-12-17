/**
 * 三频段音频瞬态分析的自相关节拍估计与纯 Node 回退网格派生。
 */
import { goRound } from '../gofmt';
import { type Grid, normalizeGrid } from './grid';

export const DefaultMinRegularityForBpm = 0.25;

export interface TempoEstimate {
  estimatedBpm: number | null;
  gridRegularity: number;
  phaseSec: number | null;
}

export interface TempoEventRef {
  timeSec: number;
  strength: number;
  bandWeights: { low: number; mid: number; high: number };
}

function round2(v: number): number {
  return goRound(v * 100) / 100 + 0;
}

function round4(v: number): number {
  return goRound(v * 10_000) / 10_000 + 0;
}

/**
 * 基于去基线正谱通量包络的归一化自相关 BPM 与相位估计。
 * 节拍模糊或脉冲不足时诚实返回 estimatedBpm=null、phaseSec=null。
 */
export function estimateTempoFromFlux(
  rectifiedFlux: Float64Array,
  hopSec: number,
  fftSize: number,
  hopSize: number,
  durationSec: number,
  eventCount: number,
): TempoEstimate {
  const n = rectifiedFlux.length;
  const minLag = Math.max(1, Math.round(60 / 190 / hopSec));
  const maxLag = Math.min(Math.floor(n / 2) - 1, Math.round(60 / 60 / hopSec));
  if (eventCount < 4 || durationSec < 1.5 || maxLag <= minLag + 2) {
    return { estimatedBpm: null, gridRegularity: 0, phaseSec: null };
  }

  const corr = new Float64Array(maxLag + 1);
  for (let lag = minLag; lag <= maxLag; lag++) {
    const len = n - lag;
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < len; i++) {
      const a = rectifiedFlux[i]!;
      const b = rectifiedFlux[i + lag]!;
      dot += a * b;
      normA += a * a;
      normB += b * b;
    }
    const denom = Math.sqrt(normA * normB);
    corr[lag] = denom > 1e-12 ? dot / denom : 0;
  }

  let bestLag = minLag;
  let bestScore = -1;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = 60 / (lag * hopSec);
    // 温和的 log-tempo 先验，减少 60/120 或 90/180 倍频混淆，不压制真实速度
    const logRatio = Math.log2(bpm / 120);
    const prior = Math.exp(-0.5 * (logRatio / 0.95) * (logRatio / 0.95));
    const harmonic = lag * 2 <= maxLag ? corr[lag * 2]! : corr[lag]!;
    const score = (0.82 * corr[lag]! + 0.18 * harmonic) * prior;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  const rawRegularity = Math.max(0, Math.min(1, corr[bestLag]!));
  const regularity = round4(rawRegularity);
  if (rawRegularity < DefaultMinRegularityForBpm) {
    return { estimatedBpm: null, gridRegularity: regularity, phaseSec: null };
  }

  let refinedLag = bestLag;
  if (bestLag > minLag && bestLag < maxLag) {
    const y0 = corr[bestLag - 1]!;
    const y1 = corr[bestLag]!;
    const y2 = corr[bestLag + 1]!;
    const denom = y0 - 2 * y1 + y2;
    if (Math.abs(denom) > 1e-12) {
      const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / denom));
      refinedLag = bestLag + delta;
    }
  }

  const periodSec = refinedLag * hopSec;
  const estimatedBpm = round2(60 / periodSec);

  const phaseBins = Math.max(1, Math.round(refinedLag));
  let bestPhi = 0;
  let bestPhiEnergy = -1;
  for (let phi = 0; phi < phaseBins; phi++) {
    let energy = 0;
    for (let pos = phi; pos < n; pos += refinedLag) {
      const idx = Math.round(pos);
      if (idx < n) {
        energy += rectifiedFlux[idx]!;
        if (idx > 0) energy += 0.5 * rectifiedFlux[idx - 1]!;
        if (idx + 1 < n) energy += 0.5 * rectifiedFlux[idx + 1]!;
      }
    }
    if (energy > bestPhiEnergy) {
      bestPhiEnergy = energy;
      bestPhi = phi;
    }
  }
  const halfWindowSec = fftSize / 2 / (hopSize / hopSec);
  const rawPhase = (bestPhi * hopSec + halfWindowSec) % periodSec;
  const phaseSec = round4(rawPhase < 0 ? rawPhase + periodSec : rawPhase);

  return { estimatedBpm, gridRegularity: regularity, phaseSec };
}

/**
 * 纯 Node 回退路径：未安装可选 beat-this Python 环境时，从三频段 cues 派生可试听、可重排的草稿节拍网格。
 */
export function deriveGridFromAudioCues(
  report: {
    estimatedBpm: number | null;
    phaseSec: number | null;
    events: readonly TempoEventRef[];
  },
  trackMeta: { audio_sha256: string; duration_seconds: number },
): Grid {
  const duration = trackMeta.duration_seconds;
  const beats: number[] = [];

  if (report.estimatedBpm !== null && report.phaseSec !== null && report.estimatedBpm > 0) {
    const period = 60 / report.estimatedBpm;
    const snapWindow = Math.min(0.025, period * 0.12);
    for (let t = report.phaseSec; t < duration - 1e-4; t += period) {
      let best = t;
      let bestStrength = 0;
      for (const ev of report.events) {
        if (Math.abs(ev.timeSec - t) <= snapWindow && ev.strength > bestStrength) {
          bestStrength = ev.strength;
          best = ev.timeSec;
        }
      }
      const rounded = round4(Math.max(0, Math.min(duration - 1e-4, best)));
      if (beats.length === 0 || rounded > beats[beats.length - 1]! + 0.05) {
        beats.push(rounded);
      }
    }
  } else {
    const sortedByTime = [...report.events].sort((a, b) => a.timeSec - b.timeSec);
    for (const ev of sortedByTime) {
      if (ev.timeSec >= duration - 1e-4) continue;
      if (beats.length === 0 || ev.timeSec - beats[beats.length - 1]! >= 0.35) {
        beats.push(round4(ev.timeSec));
      } else if (ev.strength > 0.7 && ev.timeSec > beats[beats.length - 1]! + 0.25) {
        beats.push(round4(ev.timeSec));
      }
    }
  }

  if (beats.length < 5 && duration >= 1) {
    beats.length = 0;
    const step = Math.min(0.5, duration / 8);
    for (let t = 0; t < duration - 1e-4; t += step) beats.push(round4(t));
  }

  const meter = 4;
  let bestAnchor = 0;
  let bestLowScore = -1;
  for (let anchor = 0; anchor < Math.min(meter, beats.length); anchor++) {
    let score = 0;
    for (let i = anchor; i < beats.length; i += meter) {
      const bt = beats[i]!;
      for (const ev of report.events) {
        if (Math.abs(ev.timeSec - bt) <= 0.04) {
          score += ev.strength * (ev.bandWeights.low + 0.25);
        }
      }
    }
    if (score > bestLowScore) {
      bestLowScore = score;
      bestAnchor = anchor;
    }
  }
  const downbeats: number[] = [];
  for (let i = bestAnchor; i < beats.length; i += meter) downbeats.push(beats[i]!);
  if (downbeats.length < 2 && beats.length >= 2) {
    downbeats.length = 0;
    downbeats.push(beats[0]!, beats[Math.floor(beats.length / 2)]!);
  }

  return normalizeGrid({
    schema: 1,
    audio_sha256: trackMeta.audio_sha256,
    duration_seconds: duration,
    source: 'onset-audio-cues/v1',
    reviewed: false,
    beats,
    downbeats,
  });
}
