/**
 * Bounded post-AAC true-peak measurement (unclipped float decode + 4x Kaiser-windowed sinc)
 * and audio-only (-c:v copy) attenuation auto-repair loop.
 * Inspired by NVIDIA NVlabs/nanolize, Apache-2.0.
 */
import fs from 'node:fs';
import path from 'node:path';
import { formatFixed } from '../gofmt';
import { SilenceFloorDB } from './loudness';
import { commandError } from './run';
import type { Toolchain } from './toolchain';

export const DefaultMasterPeakCeilingDbtp = -1.0;
export const MaxMasterPeakRepairAttempts = 2;
export const MaxMasterPeakAttenuationDb = 3.0;
export const MasterPeakMarginDb = 0.1;
export const DefaultRepairAudioBitrate = '384k';
const RepairSampleRate = 48_000;
const OversampleFactor = 4;
const SincHalfTaps = 12;
const KaiserBeta = 8.0;
const FullScaleThresh = 0.999;

export interface MasterPeakMeasurement {
  sample_peak_db: number;
  true_peak_dbtp: number;
  full_scale_samples: number;
  channels: number;
  frames: number;
}

export interface MasterPeakRepairAttempt {
  attempt: number;
  attenuation_db: number;
  before_dbtp: number;
  after_dbtp: number;
  accepted: boolean;
  reason: 'converged' | 'improved' | 'peak_rose' | 'no_improvement';
}

export type MasterPeakRepairStatus = 'within_ceiling' | 'repaired' | 'rejected_peak_rose' | 'budget_exhausted';

export interface RepairMasterTruePeakOptions {
  ceilingDbtp?: number;
  maxAttempts?: number;
  maxTotalAttenuationDb?: number;
  marginDb?: number;
  audioBitrate?: string;
  signal?: AbortSignal;
  measure?: (file: string, signal?: AbortSignal) => Promise<MasterPeakMeasurement>;
  reencode?: (source: string, dest: string, attenuationDb: number, signal?: AbortSignal) => Promise<void>;
}

export interface MasterPeakRepairResult {
  ok: boolean;
  repaired: boolean;
  kept_original: boolean;
  status: MasterPeakRepairStatus;
  ceiling_dbtp: number;
  initial_true_peak_dbtp: number;
  final_true_peak_dbtp: number;
  total_attenuation_db: number;
  attempts: MasterPeakRepairAttempt[];
}

function besselI0(x: number): number {
  const half = x * 0.5;
  let sum = 1;
  let term = 1;
  for (let k = 1; k <= 24; k++) {
    term *= (half / k) * (half / k);
    sum += term;
    if (term < 1e-12 * sum) break;
  }
  return sum;
}

const PhaseKernels: readonly Float64Array[] = (() => {
  const i0Beta = besselI0(KaiserBeta);
  const len = SincHalfTaps * 2 + 1;
  const kernels: Float64Array[] = [];
  for (let p = 1; p < OversampleFactor; p++) {
    const h = new Float64Array(len);
    let sum = 0;
    for (let i = 0; i < len; i++) {
      const k = i - SincHalfTaps;
      const t = k + p / OversampleFactor;
      const sinc = Math.abs(t) < 1e-12 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
      const ratio = t / (SincHalfTaps + 1);
      const arg = Math.max(0, 1 - ratio * ratio);
      const win = besselI0(KaiserBeta * Math.sqrt(arg)) / i0Beta;
      const tap = sinc * win;
      h[i] = tap;
      sum += tap;
    }
    for (let i = 0; i < len; i++) h[i] = h[i]! / sum;
    kernels.push(h);
  }
  return kernels;
})();

const linToDb = (v: number): number => (v <= 0 ? SilenceFloorDB : Math.max(SilenceFloorDB, 20 * Math.log10(v)));
const round2 = (v: number): number => Number(formatFixed(v, 2));

/** Measure unclipped sample peak and 4x Kaiser-windowed sinc true peak (dBTP) on float PCM. */
export function computeTruePeakFromFloatPcm(channels: readonly (Float32Array | Float64Array)[]): MasterPeakMeasurement {
  if (channels.length === 0 || channels[0]!.length === 0) throw new Error('浮点音频采样为空');
  const frames = channels[0]!.length;
  let samplePeak = 0;
  let truePeak = 0;
  let fullScale = 0;
  for (const ch of channels) {
    if (ch.length !== frames) throw new Error('各声道采样长度不一致');
    for (let i = 0; i < frames; i++) {
      const v = ch[i]!;
      if (!Number.isFinite(v)) throw new Error('检测到非有限音频采样（NaN/Inf）');
      const abs = Math.abs(v);
      if (abs > samplePeak) samplePeak = abs;
      if (abs >= FullScaleThresh) fullScale++;
    }
    for (let p = 0; p < PhaseKernels.length; p++) {
      const h = PhaseKernels[p]!;
      const len = h.length;
      for (let i = 0; i < frames + len - 1; i++) {
        let acc = 0;
        for (let j = 0; j < len; j++) {
          const idx = i - j;
          if (idx >= 0 && idx < frames) acc += ch[idx]! * h[j]!;
        }
        const abs = Math.abs(acc);
        if (abs > truePeak) truePeak = abs;
      }
    }
  }
  truePeak = Math.max(truePeak, samplePeak);
  return {
    sample_peak_db: round2(linToDb(samplePeak)),
    true_peak_dbtp: round2(linToDb(truePeak)),
    full_scale_samples: fullScale,
    channels: channels.length,
    frames,
  };
}

/** Float-decode stream 0:a:0 via FFmpeg (no 16-bit clipping) and measure true peak (dBTP). */
export async function measureMasterTruePeak(
  t: Toolchain,
  file: string,
  signal?: AbortSignal,
): Promise<MasterPeakMeasurement> {
  const ran = await t.runAsync(
    t.ffmpegPath(),
    [
      '-nostdin',
      '-v',
      'error',
      '-xerror',
      '-threads',
      '1',
      '-i',
      file,
      '-vn',
      '-map',
      '0:a:0',
      '-ac',
      '2',
      '-ar',
      String(RepairSampleRate),
      '-f',
      'f32le',
      'pipe:1',
    ],
    { signal, captureStdout: true, captureStderr: true },
  );
  if (ran.error) throw new Error(`浮点解码音频失败：${file}（${commandError(ran)}）`);
  const frames = Math.floor(ran.stdout.byteLength / 8);
  if (frames === 0) throw new Error(`音频流为空：${file}`);
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    left[i] = ran.stdout.readFloatLE(i * 8);
    right[i] = ran.stdout.readFloatLE(i * 8 + 4);
  }
  return computeTruePeakFromFloatPcm([left, right]);
}

/** Re-encode audio stream only with attenuation while copying the video stream packet-for-packet. */
export async function reencodeAudioAttenuated(
  t: Toolchain,
  source: string,
  dest: string,
  attenuationDb: number,
  bitrate = DefaultRepairAudioBitrate,
  signal?: AbortSignal,
): Promise<void> {
  if (!Number.isFinite(attenuationDb) || attenuationDb <= 0) {
    throw new Error(`衰减值必须是正数（dB），收到 ${attenuationDb}`);
  }
  await t.transcode(
    dest,
    [
      '-i',
      source,
      '-map',
      '0:v:0',
      '-map',
      '0:a:0',
      '-c:v',
      'copy',
      '-af',
      `volume=-${attenuationDb.toFixed(4)}dB`,
      '-c:a',
      'aac',
      '-b:a',
      bitrate,
      '-ar',
      String(RepairSampleRate),
      '-ac',
      '2',
      '-movflags',
      '+faststart',
    ],
    signal,
  );
}

/** Bounded post-AAC true-peak auto-repair (max 2 attempts, <= 3.0 dB total, rejects peak rises). */
export async function repairMasterTruePeak(
  t: Toolchain | null,
  file: string,
  options: RepairMasterTruePeakOptions = {},
): Promise<MasterPeakRepairResult> {
  const ceiling = options.ceilingDbtp ?? DefaultMasterPeakCeilingDbtp;
  const maxAttempts = options.maxAttempts ?? MaxMasterPeakRepairAttempts;
  const maxTotal = options.maxTotalAttenuationDb ?? MaxMasterPeakAttenuationDb;
  const margin = options.marginDb ?? MasterPeakMarginDb;
  const bitrate = options.audioBitrate ?? DefaultRepairAudioBitrate;
  if (!Number.isFinite(ceiling) || ceiling < -36 || ceiling > 0) throw new Error('ceiling_dbtp 必须在 [-36, 0] 之间');
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw new Error('maxAttempts 必须是正整数');
  if (!Number.isFinite(maxTotal) || maxTotal <= 0) throw new Error('maxTotalAttenuationDb 必须是正数');
  if (!Number.isFinite(margin) || margin < 0) throw new Error('marginDb 不能为负数');

  const measureFn =
    options.measure ??
    ((f, s) => {
      if (!t) throw new Error('缺少 Toolchain 或 measure 回调');
      return measureMasterTruePeak(t, f, s);
    });
  const reencodeFn =
    options.reencode ??
    ((src, dst, db, s) => {
      if (!t) throw new Error('缺少 Toolchain 或 reencode 回调');
      return reencodeAudioAttenuated(t, src, dst, db, bitrate, s);
    });

  const initial = await measureFn(file, options.signal);
  if (initial.true_peak_dbtp <= ceiling) {
    return {
      ok: true,
      repaired: false,
      kept_original: true,
      status: 'within_ceiling',
      ceiling_dbtp: ceiling,
      initial_true_peak_dbtp: initial.true_peak_dbtp,
      final_true_peak_dbtp: initial.true_peak_dbtp,
      total_attenuation_db: 0,
      attempts: [],
    };
  }

  const dir = path.dirname(path.resolve(file));
  const base = path.basename(file);
  const stamp = `${process.pid}-${Date.now()}`;
  const snapshot = path.join(dir, `.${base}.peak-orig-${stamp}.mp4`);
  const candidate = path.join(dir, `.${base}.peak-cand-${stamp}.mp4`);
  const attempts: MasterPeakRepairAttempt[] = [];
  let currentPeak = initial.true_peak_dbtp;
  let cumulative = 0;
  let repaired = false;
  let status: MasterPeakRepairStatus = 'budget_exhausted';

  fs.copyFileSync(file, snapshot);
  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      options.signal?.throwIfAborted();
      const step = currentPeak - ceiling + margin;
      const nextCumulative = Number(Math.min(maxTotal, cumulative + step).toFixed(4));
      if (nextCumulative - cumulative <= 1e-6) {
        status = 'budget_exhausted';
        break;
      }
      await reencodeFn(snapshot, candidate, nextCumulative, options.signal);
      const measured = await measureFn(candidate, options.signal);
      if (measured.true_peak_dbtp >= currentPeak) {
        fs.rmSync(candidate, { force: true });
        if (repaired) {
          // 后续尝试升峰时回滚到最初快照，保持“拒绝升峰并保留原文件”的契约。
          fs.copyFileSync(snapshot, file);
          repaired = false;
          currentPeak = initial.true_peak_dbtp;
          cumulative = 0;
        }
        attempts.push({
          attempt,
          attenuation_db: nextCumulative,
          before_dbtp: attempt === 1 ? initial.true_peak_dbtp : attempts[attempts.length - 1]!.after_dbtp,
          after_dbtp: measured.true_peak_dbtp,
          accepted: false,
          reason:
            measured.true_peak_dbtp >
            (attempt === 1 ? initial.true_peak_dbtp : attempts[attempts.length - 1]!.after_dbtp)
              ? 'peak_rose'
              : 'no_improvement',
        });
        status = 'rejected_peak_rose';
        break;
      }
      fs.renameSync(candidate, file);
      const converged = measured.true_peak_dbtp <= ceiling;
      attempts.push({
        attempt,
        attenuation_db: nextCumulative,
        before_dbtp: currentPeak,
        after_dbtp: measured.true_peak_dbtp,
        accepted: true,
        reason: converged ? 'converged' : 'improved',
      });
      currentPeak = measured.true_peak_dbtp;
      cumulative = nextCumulative;
      repaired = true;
      if (converged) {
        status = 'repaired';
        break;
      }
    }
  } finally {
    fs.rmSync(snapshot, { force: true });
    fs.rmSync(candidate, { force: true });
  }
  return {
    ok: currentPeak <= ceiling,
    repaired,
    kept_original: !repaired,
    status,
    ceiling_dbtp: ceiling,
    initial_true_peak_dbtp: initial.true_peak_dbtp,
    final_true_peak_dbtp: currentPeak,
    total_attenuation_db: cumulative,
    attempts,
  };
}
