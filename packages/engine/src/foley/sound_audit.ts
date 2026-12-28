/**
 * Pure-Node WAV/mix determinism audit, exact stem-sum parity, audibility floor,
 * and sample sanity checks. DSP detectors live in sound_audit_dsp.ts.
 * Inspired by NVIDIA NVlabs/nanolize, Apache-2.0.
 */
import { formatFixed, goRound } from '../gofmt';
import { compareBytes } from '../gojson';
import {
  encodePcm16Int16Wav,
  loadWavBufferAndParse,
  type ParsedPcm16Wav,
  parsePcm16Wav,
  readPcm16Wav,
  sha256Hex,
  toMonoFloat64,
  toStereoFloat64,
} from './pcm_wav';
import {
  DefaultGrainSimilarityThreshold,
  detectAudioOnsetsEnergy,
  detectLoopRepetition,
  detectRepeatedGrains,
  type LoopRepetitionReport,
  type RepeatedGrainPair,
  type RepeatedGrainReport,
} from './sound_audit_dsp';

export {
  DefaultGrainSimilarityThreshold,
  detectAudioOnsetsEnergy,
  detectLoopRepetition,
  detectRepeatedGrains,
  encodePcm16Int16Wav,
  type LoopRepetitionReport,
  type ParsedPcm16Wav,
  parsePcm16Wav,
  type RepeatedGrainPair,
  type RepeatedGrainReport,
  readPcm16Wav,
};

export const DefaultSoundAuditSampleRate = 48_000;
export const DefaultAudibilityFloorDb = 30;
const SilenceFloorDb = -120;

export interface SampleSanityReport {
  ok: boolean;
  label: string;
  frames: number;
  channels: number;
  expected_frames?: number;
  sample_count_match: boolean;
  non_finite_count: number;
  overflow_count: number;
  full_scale_samples: number;
  clipping_runs: number;
  peak_abs: number;
  peak_db: number;
  rms_db: number;
}
export interface StemMixInput {
  name: string;
  wav: Buffer | string;
  gain?: number;
}
export interface TrackSumCheckResult {
  ok: boolean;
  checked: boolean;
  sample_rate: number;
  frames: number;
  differ_samples: number;
  overload_pairs: number;
  first_diff_sample: number | null;
  worst_step_diff: number;
  problems: string[];
}
export interface AudibilityEntry {
  name: string;
  gain: number;
  silent: boolean;
  loudest_second: number;
  stem_db: number;
  mix_db: number;
  under_mix_db: number;
  audible: boolean;
}
export interface DoubleRunDeterminismReport {
  ok: boolean;
  repeatable: boolean;
  files_run_1: Record<string, string>;
  files_run_2: Record<string, string>;
  differing_files: string[];
}
export interface SoundMixAuditOptions {
  mixWav: Buffer | string;
  stems?: readonly StemMixInput[];
  expectedFrames?: number;
  expectedSampleRate?: number;
  audibilityFloorDb?: number;
  grainThreshold?: number;
  periodS?: number;
}
export interface SoundMixAuditReport {
  ok: boolean;
  sample_rate: number;
  channels: number;
  frames: number;
  duration_s: number;
  mix_sha256: string;
  sanity: SampleSanityReport;
  sum_check?: TrackSumCheckResult;
  audibility: AudibilityEntry[];
  repeated_grains: RepeatedGrainReport;
  loop_check: LoopRepetitionReport | null;
  onsets_samples: number[];
  failures: string[];
  findings: string[];
}

const r2 = (v: number) => Number(formatFixed(v, 2));
const r3 = (v: number) => Number(formatFixed(v, 3));
const pDb = (p: number) => (p <= 1e-18 ? SilenceFloorDb : Math.max(SilenceFloorDb, 10 * Math.log10(p)));
const aDb = (a: number) => (a <= 1e-9 ? SilenceFloorDb : Math.max(SilenceFloorDb, 20 * Math.log10(a)));

export function assertFiniteNonClippingSamples(
  channels: readonly ArrayLike<number>[],
  options: { expectedFrames?: number; mode?: 'float' | 'int16'; label?: string } = {},
): SampleSanityReport {
  const mode = options.mode ?? 'float';
  const frames = channels[0]?.length ?? 0;
  const sampleCountMatch =
    channels.every((c) => c.length === frames) &&
    (options.expectedFrames === undefined || frames === options.expectedFrames);
  let nonFinite = 0;
  let overflow = 0;
  let fullScale = 0;
  let clipRuns = 0;
  let peakAbs = 0;
  let sumSq = 0;
  let count = 0;
  const thresh = mode === 'int16' ? 32735 : 0.999;
  for (const ch of channels) {
    let run = 0;
    for (let i = 0; i < ch.length; i++) {
      const v = ch[i]!;
      if (!Number.isFinite(v)) {
        nonFinite++;
        run = 0;
        continue;
      }
      const abs = Math.abs(v);
      const norm = mode === 'int16' ? abs / 32768 : abs;
      if (norm > peakAbs) peakAbs = norm;
      sumSq += norm * norm;
      count++;
      if (mode === 'int16' ? v < -32768 || v > 32767 : abs > 1.0) overflow++;
      if (abs >= thresh) {
        fullScale++;
        if (++run === 3) clipRuns++;
      } else run = 0;
    }
  }
  return {
    ok: sampleCountMatch && nonFinite === 0 && overflow === 0 && clipRuns === 0,
    label: options.label ?? 'audio',
    frames,
    channels: channels.length,
    ...(options.expectedFrames !== undefined ? { expected_frames: options.expectedFrames } : {}),
    sample_count_match: sampleCountMatch,
    non_finite_count: nonFinite,
    overflow_count: overflow,
    full_scale_samples: fullScale,
    clipping_runs: clipRuns,
    peak_abs: Number(peakAbs.toFixed(6)),
    peak_db: r2(aDb(peakAbs)),
    rms_db: r2(aDb(count > 0 ? Math.sqrt(sumSq / count) : 0)),
  };
}

export function verifyTrackSumEqualsMix(
  mixWav: Buffer | string,
  stems: readonly StemMixInput[],
  options: { expectedFrames?: number; sampleRate?: number } = {},
): TrackSumCheckResult {
  const mix = loadWavBufferAndParse(mixWav, 'mix').parsed;
  const problems: string[] = [];
  if (mix.channels !== 1 && mix.channels !== 2) {
    problems.push(`mix 声道数 ${mix.channels} 不受支持（仅支持 1 或 2 声道）`);
  }
  if (options.sampleRate !== undefined && mix.sample_rate !== options.sampleRate) {
    problems.push(`mix 采样率 ${mix.sample_rate} != ${options.sampleRate}`);
  }
  if (options.expectedFrames !== undefined && mix.frames !== options.expectedFrames) {
    problems.push(`mix 帧数 ${mix.frames} != ${options.expectedFrames}`);
  }
  const sumL = new Float64Array(mix.frames);
  const sumR = new Float64Array(mix.frames);
  for (const stem of stems) {
    const p = loadWavBufferAndParse(stem.wav, stem.name).parsed;
    if (p.sample_rate !== mix.sample_rate || p.frames !== mix.frames || (p.channels !== 1 && p.channels !== 2)) {
      problems.push(`分轨 ${stem.name} 格式或长度与 mix 不一致`);
      continue;
    }
    const g = stem.gain ?? 1;
    const cL = p.channel_data[0]!;
    const cR = p.channels === 2 ? p.channel_data[1]! : cL;
    for (let i = 0; i < mix.frames; i++) {
      sumL[i] = sumL[i]! + g * cL[i]!;
      sumR[i] = sumR[i]! + g * cR[i]!;
    }
  }
  if (problems.length > 0) {
    return {
      ok: false,
      checked: false,
      sample_rate: mix.sample_rate,
      frames: mix.frames,
      differ_samples: 0,
      overload_pairs: 0,
      first_diff_sample: null,
      worst_step_diff: 0,
      problems,
    };
  }
  const mL = mix.channel_data[0]!;
  const mR = mix.channels >= 2 ? mix.channel_data[1]! : mL;
  let differ = 0;
  let overload = 0;
  let worst = 0;
  let firstDiff: number | null = null;
  for (let i = 0; i < mix.frames; i++) {
    const wL = goRound(sumL[i]!);
    const wR = goRound(sumR[i]!);
    if (wL < -32768 || wL > 32767 || wR < -32768 || wR > 32767) overload++;
    const dL = Math.abs(wL - mL[i]!);
    const dR = Math.abs(wR - mR[i]!);
    if (dL > 0 || dR > 0) {
      differ += (dL > 0 ? 1 : 0) + (dR > 0 ? 1 : 0);
      if (firstDiff === null) firstDiff = i;
      worst = Math.max(worst, dL, dR);
    }
  }
  if (overload > 0) problems.push(`分轨求和超出 16-bit：${overload} 对采样`);
  if (differ > 0) problems.push(`分轨求和与 mix 不一致：${differ} 处（首处 #${firstDiff}，最大差 ${worst}）`);
  return {
    ok: differ === 0 && overload === 0,
    checked: true,
    sample_rate: mix.sample_rate,
    frames: mix.frames,
    differ_samples: differ,
    overload_pairs: overload,
    first_diff_sample: firstDiff,
    worst_step_diff: worst,
    problems,
  };
}

export async function verifyDoubleRunDeterminism(
  renderFn: (runIndex: 0 | 1) => Record<string, Buffer> | Promise<Record<string, Buffer>>,
): Promise<DoubleRunDeterminismReport> {
  const hash = (m: Record<string, Buffer>) =>
    Object.fromEntries(
      Object.keys(m)
        .sort(compareBytes)
        .map((k) => [k, sha256Hex(m[k]!)]),
    );
  const f1 = hash(await renderFn(0));
  const f2 = hash(await renderFn(1));
  const diff = [...new Set([...Object.keys(f1), ...Object.keys(f2)])].sort(compareBytes).filter((k) => f1[k] !== f2[k]);
  const ok = diff.length === 0 && Object.keys(f1).length > 0;
  return { ok, repeatable: ok, files_run_1: f1, files_run_2: f2, differing_files: diff };
}

function secondsPower(l: Float64Array, r: Float64Array, sr: number): number[] {
  const out: number[] = [];
  for (let s = 0; s < Math.ceil(l.length / sr); s++) {
    const a = s * sr;
    const b = Math.min(l.length, a + sr);
    let sum = 0;
    for (let i = a; i < b; i++) sum += l[i]! * l[i]! + r[i]! * r[i]!;
    out.push(sum / Math.max(1, b - a));
  }
  return out;
}

export function auditSoundMix(options: SoundMixAuditOptions): SoundMixAuditReport {
  const { parsed: mix, sha256 } = loadWavBufferAndParse(options.mixWav, 'mix');
  const floorDb = options.audibilityFloorDb ?? DefaultAudibilityFloorDb;
  const failures: string[] = [];
  const findings: string[] = [];
  if (options.expectedSampleRate !== undefined && mix.sample_rate !== options.expectedSampleRate) {
    failures.push(`mix 采样率 ${mix.sample_rate} != ${options.expectedSampleRate}`);
  }
  if (options.expectedFrames !== undefined && mix.frames !== options.expectedFrames) {
    failures.push(`mix 采样数 ${mix.frames} != ${options.expectedFrames}`);
  }
  const sanity = assertFiniteNonClippingSamples(mix.channel_data, {
    expectedFrames: options.expectedFrames,
    mode: 'int16',
    label: 'mix',
  });
  if (sanity.clipping_runs > 0) findings.push(`mix 存在 ${sanity.clipping_runs} 处连续满量程削波`);
  if (sanity.peak_db < -70) findings.push('mix 接近静音（峰值 < -70 dBFS）');
  const [mL, mR] = toStereoFloat64(mix);
  const mono = toMonoFloat64(mix);
  const mixSec = secondsPower(mL, mR, mix.sample_rate);
  const onsets = detectAudioOnsetsEnergy(mono, mix.sample_rate);
  const grains = detectRepeatedGrains(mono, mix.sample_rate, onsets, { threshold: options.grainThreshold });
  if (grains.flagged && grains.most_alike) {
    findings.push(`检测到 ${grains.pairs_alike} 对重复 grain（最高 ${grains.most_alike.similarity}）`);
  }
  const loop = detectLoopRepetition(mono, mix.sample_rate, { periodS: options.periodS });
  if (loop?.loop) findings.push(`mix 在 ${loop.lag_s}s 处存在周期循环（相似度 ${loop.alike}）`);
  const audibility: AudibilityEntry[] = [];
  let sumCheck: TrackSumCheckResult | undefined;
  if (options.stems?.length) {
    sumCheck = verifyTrackSumEqualsMix(options.mixWav, options.stems, {
      expectedFrames: options.expectedFrames,
      sampleRate: options.expectedSampleRate,
    });
    if (!sumCheck.ok) failures.push(...sumCheck.problems);
    for (const stem of options.stems) {
      const p = loadWavBufferAndParse(stem.wav, stem.name).parsed;
      const g = stem.gain ?? 1;
      const [sL, sR] = toStereoFloat64(p);
      for (let i = 0; i < sL.length; i++) {
        sL[i] = sL[i]! * g;
        sR[i] = sR[i]! * g;
      }
      const sec = secondsPower(sL, sR, p.sample_rate);
      let idx = 0;
      let maxP = 0;
      for (let i = 0; i < sec.length; i++) {
        if (sec[i]! > maxP) {
          maxP = sec[i]!;
          idx = i;
        }
      }
      const sDb = pDb(maxP / 2);
      const mDb = pDb((mixSec[idx] ?? 0) / 2);
      const under = mDb - sDb;
      const silent = maxP <= 1e-12;
      const audible = !silent && under <= floorDb;
      audibility.push({
        name: stem.name,
        gain: g,
        silent,
        loudest_second: idx,
        stem_db: r2(sDb),
        mix_db: r2(mDb),
        under_mix_db: r2(under),
        audible,
      });
      if (silent) findings.push(`分轨 ${stem.name} 为静音`);
      else if (!audible) findings.push(`分轨 ${stem.name} 可听度不足：低于 mix ${r2(under)} dB（阈值 ${floorDb} dB）`);
    }
  }
  return {
    ok: failures.length === 0 && sanity.ok,
    sample_rate: mix.sample_rate,
    channels: mix.channels,
    frames: mix.frames,
    duration_s: r3(mix.frames / mix.sample_rate),
    mix_sha256: sha256,
    sanity,
    ...(sumCheck ? { sum_check: sumCheck } : {}),
    audibility,
    repeated_grains: grains,
    loop_check: loop,
    onsets_samples: onsets,
    failures,
    findings,
  };
}
