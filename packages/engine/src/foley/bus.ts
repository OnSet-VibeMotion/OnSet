/**
 * 拟音立体声总线混合与母带后处理：
 * - M/S 等功率声像叠加（跳过全零静音片段，不污染活跃区间）；
 * - 活跃采样区间合并与「局部淡变 × 全片淡变」加权去直流（严格保留事件外静音、区间首尾与全片首尾归零）；
 * - 软饱和总线保护、4× Sinc 真峰值限幅（≤ -1.5 dBTP）与 48kHz 16-bit PCM WAV 编码。
 */
import {
  encodeWavPcm16,
  estimateTruePeakLinear,
  measurePcm16Metrics,
  normalizeToTruePeakCeiling,
  type SfxAudioMetrics,
} from '../baseassets/sfx';
import { goRound } from '../gofmt';
import { renderAmbienceBed } from './ambience';
import type { StereoBuffer } from './presets_ui';
import type { SfxAmbienceConfig } from './schema';
import type { SfxTelemetryTrack } from './telemetry';

export type SampleSpan = [start: number, end: number];

/** 渲染并叠加一段氛围音床到目标立体声总线指定采样窗口。 */
export function addAmbienceWindow(
  bus: StereoBuffer,
  spans: SampleSpan[],
  cfg: SfxAmbienceConfig,
  start: number,
  length: number,
  sampleRate: number,
  seed: number,
  telemetry?: SfxTelemetryTrack,
  fps?: number,
): void {
  if (length <= 0) return;
  const amb = renderAmbienceBed({
    preset: cfg.preset,
    totalSamples: length,
    sampleRate,
    seed,
    gainDb: cfg.gain_db,
    fadeInSeconds: cfg.fade_in_s,
    fadeOutSeconds: cfg.fade_out_s,
    telemetry,
    fps,
  });
  let hasSignal = false;
  for (let i = 0; i < length; i++) {
    if (amb[0][i] !== 0 || amb[1][i] !== 0) {
      hasSignal = true;
      bus[0][start + i] += amb[0][i];
      bus[1][start + i] += amb[1][i];
    }
  }
  if (hasSignal) spans.push([start, start + length]);
}

function hannGain(index: number, length: number, fadeIn: number, fadeOut: number): number {
  if (length <= 1 || index <= 0 || index >= length - 1) return 0;
  let g = 1;
  if (index < fadeIn) g *= fadeIn <= 1 ? 0 : 0.5 * (1 - Math.cos((Math.PI * index) / (fadeIn - 1)));
  const fromEnd = length - 1 - index;
  if (fromEnd < fadeOut) g *= fadeOut <= 1 ? 0 : 0.5 * (1 - Math.cos((Math.PI * fromEnd) / (fadeOut - 1)));
  return g;
}

/** 合并重叠/相邻活跃区间，按「局部淡变 × 全片淡变」乘积窗加权去直流并施加淡变。 */
export function removeDcAndFadeActiveSpans(
  bus: StereoBuffer,
  spans: readonly SampleSpan[],
  sampleRate: number,
  globalFade: number,
): void {
  if (spans.length === 0) return;
  const totalLen = bus[0].length;
  const sorted = [...spans].sort((a, b) => a[0] - b[0]);
  const merged: SampleSpan[] = [sorted[0].slice() as SampleSpan];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    if (sorted[i][0] <= prev[1]) prev[1] = Math.max(prev[1], sorted[i][1]);
    else merged.push([sorted[i][0], sorted[i][1]]);
  }
  const localEdge = Math.max(2, goRound(sampleRate * 0.001));
  for (const [start, end] of merged) {
    const len = end - start;
    if (len <= 0) continue;
    const f = Math.min(localEdge, Math.floor(len / 2));
    const weights = new Float64Array(len);
    let wSum = 0;
    for (let k = 0; k < len; k++) {
      const w = hannGain(k, len, f, f) * hannGain(start + k, totalLen, globalFade, globalFade);
      weights[k] = w;
      wSum += w;
    }
    for (const ch of bus) {
      if (wSum <= 0) {
        ch.fill(0, start, end);
        continue;
      }
      let weightedSum = 0;
      for (let k = 0; k < len; k++) weightedSum += weights[k] * ch[start + k];
      const dc = weightedSum / wSum;
      for (let k = 0; k < len; k++) ch[start + k] = weights[k] * (ch[start + k] - dc);
    }
  }
}

/** 按 M/S 等功率声像将立体声片段叠加到目标总线指定采样偏移处，仅在存在非零贡献时返回活跃区间与事件自身峰值采样点。 */
export function mixIntoBus(
  bus: StereoBuffer,
  clip: StereoBuffer,
  startSample: number,
  gainLinear: number,
  pan: number,
  sampleRate: number,
): { written: number; activeSpan: SampleSpan | null; peakSample?: number } {
  const totalSamples = bus[0].length;
  if (startSample >= totalSamples || clip[0].length === 0) return { written: 0, activeSpan: null };
  const endSample = Math.min(totalSamples, startSample + clip[0].length);
  const count = endSample - startSample;
  if (count <= 0) return { written: 0, activeSpan: null };

  const clampedPan = Math.max(-1, Math.min(1, pan));
  const p = (clampedPan + 1) * 0.5;
  const gL = Math.cos(p * Math.PI * 0.5) * Math.SQRT2;
  const gR = Math.sin(p * Math.PI * 0.5) * Math.SQRT2;
  const width = 1 - Math.abs(clampedPan);
  const truncated = endSample === totalSamples && startSample + clip[0].length > totalSamples;
  const tailFade = truncated ? Math.min(count, Math.max(2, goRound(sampleRate * 0.004))) : 0;

  const [busL, busR] = bus;
  const [clipL, clipR] = clip;
  let hasSignal = false;
  let maxMag = 0;
  let peakSample: number | undefined;
  for (let i = 0; i < count; i++) {
    let fade = 1;
    if (tailFade > 0 && i >= count - tailFade) {
      fade = 0.5 * (1 - Math.cos((Math.PI * (count - 1 - i)) / Math.max(1, tailFade - 1)));
    }
    const mid = (clipL[i] + clipR[i]) * 0.5;
    const side = (clipL[i] - clipR[i]) * 0.5 * width;
    const g = gainLinear * fade;
    const addL = (mid * gL + side) * g;
    const addR = (mid * gR - side) * g;
    if (addL !== 0 || addR !== 0) {
      hasSignal = true;
      busL[startSample + i] += addL;
      busR[startSample + i] += addR;
      const mag = Math.max(Math.abs(addL), Math.abs(addR));
      if (mag > maxMag) {
        maxMag = mag;
        peakSample = startSample + i;
      }
    }
  }
  return { written: count, activeSpan: hasSignal ? [startSample, startSample + count] : null, peakSample };
}

/** 软饱和总线保护、活跃区间加权去直流与淡变、4× Sinc 真峰值限幅，编码为 48kHz 16-bit PCM WAV。 */
export function finalizeBusToWav(
  bus: StereoBuffer,
  spans: readonly SampleSpan[],
  sampleRate: number,
  ceilingDb: number,
  applySoftSaturation: boolean,
): { wav: Buffer; metrics: SfxAudioMetrics } {
  const n = bus[0].length;
  if (applySoftSaturation) {
    const drive = 0.85;
    const invDrive = 1 / drive;
    for (const ch of bus) {
      for (let i = 0; i < n; i++) ch[i] = Math.tanh(ch[i] * drive) * invDrive;
    }
  }
  const fadeSamples = Math.min(Math.floor(n / 2), Math.max(2, goRound(sampleRate * 0.005)));
  removeDcAndFadeActiveSpans(bus, spans, sampleRate, fadeSamples);

  const effectiveCeilingDb = ceilingDb - 0.02;
  if (estimateTruePeakLinear(bus) > 10 ** (effectiveCeilingDb / 20)) {
    normalizeToTruePeakCeiling(bus, effectiveCeilingDb);
  }
  const wav = encodeWavPcm16(bus, sampleRate);
  return { wav, metrics: measurePcm16Metrics(wav) };
}
