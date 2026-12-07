/**
 * 离线拟音 EBU R128 响度验证（-14 LUFS）与可选自动增益归一化（保住 ≤ -1.5 dBTP 真峰值护栏）。
 *
 * 设计参考 MIT 协议的 `StarKnightt/golden-line` 音频交付响度门禁，
 * 底层 FFmpeg `ebur128=peak=true` 测量统一经 `@onset/engine/mediaprobe` 执行。
 */
import {
  encodeWavPcm16,
  estimateTruePeakLinear,
  measurePcm16Metrics,
  normalizeToTruePeakCeiling,
  type SfxAudioMetrics,
} from '../baseassets/sfx';
import { formatFixed, goRound } from '../gofmt';
import { type EbuR128Loudness, SilenceFloorDB } from '../mediaprobe';
import { removeDcAndFadeActiveSpans, type SampleSpan } from './bus';
import type { StereoBuffer } from './presets_ui';

export const DefaultFoleyTargetLUFS = -14;
export const DefaultFoleyLoudnessToleranceLU = 1.5;

export type FoleyLoudnessMeasurer = (wav: Buffer) => EbuR128Loudness;

export interface FoleyLoudnessEvaluation {
  integrated_lufs: number;
  lra_lu: number;
  ebu_true_peak_dbtp: number;
  target_lufs: number;
  loudness_passed: boolean;
  loudness_gain_applied_db?: number;
}

const round2 = (n: number): number => Number(formatFixed(n, 2));
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function evaluatePassed(
  measured: EbuR128Loudness,
  pcmMetrics: SfxAudioMetrics,
  targetLufs: number,
  toleranceLu: number,
  ceilingDb: number,
): boolean {
  if (!Number.isFinite(measured.integrated_lufs) || measured.integrated_lufs <= SilenceFloorDB + 1) {
    return false;
  }
  const lufsOk = Math.abs(measured.integrated_lufs - targetLufs) <= toleranceLu;
  const tpOk = measured.true_peak_dbtp <= ceilingDb + 0.01 && pcmMetrics.true_peak_dbtp <= ceilingDb + 0.01;
  return lufsOk && tpOk;
}

/** 对称软拐点峰值压缩（仅作用于高于 knee 的采样，奇函数严格保持零直流偏移）。 */
function applySoftPeakGuard(bus: StereoBuffer, ceilingLinear: number): void {
  const knee = ceilingLinear * 0.72;
  const headroom = Math.max(1e-6, ceilingLinear - knee);
  for (const ch of bus) {
    for (let i = 0; i < ch.length; i++) {
      const x = ch[i]!;
      const abs = Math.abs(x);
      if (abs > knee) {
        const excess = (abs - knee) / headroom;
        ch[i] = Math.sign(x) * (knee + headroom * Math.tanh(excess));
      }
    }
  }
}

function scaleAndGuardBus(
  bus: StereoBuffer,
  spans: readonly SampleSpan[],
  sampleRate: number,
  ceilingDb: number,
  gainDb: number,
): void {
  const linear = 10 ** (gainDb / 20);
  for (const ch of bus) {
    for (let i = 0; i < ch.length; i++) ch[i] = ch[i]! * linear;
  }
  const effectiveCeilingDb = ceilingDb - 0.02;
  const effectiveCeilingLinear = 10 ** (effectiveCeilingDb / 20);
  if (estimateTruePeakLinear(bus) > effectiveCeilingLinear) {
    applySoftPeakGuard(bus, effectiveCeilingLinear);
    const fadeSamples = Math.min(Math.floor(bus[0].length / 2), Math.max(2, goRound(sampleRate * 0.005)));
    removeDcAndFadeActiveSpans(bus, spans, sampleRate, fadeSamples);
    if (estimateTruePeakLinear(bus) > effectiveCeilingLinear) {
      normalizeToTruePeakCeiling(bus, effectiveCeilingDb);
    }
  }
}

/**
 * 测量离线拟音 WAV 的 EBU R128 积分响度与响度范围；开启 `normalize` 时执行确定性自动增益归一化，
 * 全程守住真峰值 `<= ceilingDb`（默认 -1.5 dBTP）与零直流偏移不变量。
 */
export function processFoleyLoudness(opts: {
  bus: StereoBuffer;
  spans: readonly SampleSpan[];
  sampleRate: number;
  ceilingDb: number;
  targetLufs: number;
  toleranceLu: number;
  normalize: boolean;
  measure: FoleyLoudnessMeasurer;
  initialWav: Buffer;
  initialMetrics: SfxAudioMetrics;
}): { wav: Buffer; metrics: SfxAudioMetrics; loudness: FoleyLoudnessEvaluation } {
  const { bus, spans, sampleRate, ceilingDb, targetLufs, toleranceLu, normalize, measure } = opts;
  let wav = opts.initialWav;
  let metrics = opts.initialMetrics;
  let measured = measure(wav);
  let totalGainDb = 0;

  if (normalize && measured.integrated_lufs > SilenceFloorDB + 1) {
    for (let pass = 0; pass < 3; pass++) {
      const tpExceeds = measured.true_peak_dbtp > ceilingDb;
      const lufsDiff = targetLufs - measured.integrated_lufs;
      if (!tpExceeds && Math.abs(lufsDiff) <= 0.25) break;

      const stepDb = tpExceeds ? Math.min(-0.05, ceilingDb - 0.06 - measured.true_peak_dbtp) : clamp(lufsDiff, -30, 30);
      if (Math.abs(stepDb) < 0.02) break;

      scaleAndGuardBus(bus, spans, sampleRate, ceilingDb, stepDb);
      totalGainDb += stepDb;
      wav = encodeWavPcm16(bus, sampleRate);
      metrics = measurePcm16Metrics(wav);
      measured = measure(wav);

      // 若已触达真峰值护栏且无法在不破峰的前提下继续推高响度，避免无效循环。
      if (!tpExceeds && lufsDiff > 0 && measured.true_peak_dbtp >= ceilingDb - 0.08 && pass >= 1) {
        break;
      }
    }
  }

  const passed = evaluatePassed(measured, metrics, targetLufs, toleranceLu, ceilingDb);
  return {
    wav,
    metrics,
    loudness: {
      integrated_lufs: round2(measured.integrated_lufs),
      lra_lu: round2(measured.lra_lu),
      ebu_true_peak_dbtp: round2(measured.true_peak_dbtp),
      target_lufs: round2(targetLufs),
      loudness_passed: passed,
      ...(normalize && Math.abs(totalGainDb) >= 0.01 ? { loudness_gain_applied_db: round2(totalGainDb) } : {}),
    },
  };
}
