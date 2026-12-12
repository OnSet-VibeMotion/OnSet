/**
 * 纯函数音效 PCM 声学分析：首尾静音窗口（10ms）、尾音衰减曲线与真峰值安全增益计算。
 */
import { rmsToDB, SilenceFloorDB } from './loudness';
import { DefaultMixIntegratedLUFS, DefaultMixTruePeakMax } from './mix';

export const DefaultSfxSilenceThresholdDB = -45;
export const DefaultSfxTargetLUFS = DefaultMixIntegratedLUFS;
export const DefaultSfxTruePeakMaxDB = DefaultMixTruePeakMax;

const MaxSfxAutoBoostDB = 18;
const WindowSeconds = 0.01;
const MinTrimLeadRecommendSeconds = 0.05;
const MinTrimTrailRecommendSeconds = 0.15;

export type SfxTailCharacter = 'silent' | 'abrupt' | 'clean-decay' | 'long-reverb' | 'sustained';

export interface SfxTailSegment {
  start_seconds: number;
  end_seconds: number;
  rms_db: number;
}

export interface SfxTailEnergyProfile {
  window_seconds: number;
  tail_rms_db: number;
  tail_peak_db: number;
  decay_db_per_second: number;
  character: SfxTailCharacter;
  segments: SfxTailSegment[];
}

export interface SfxSilenceRecommendation {
  threshold_db: number;
  leading_silence_seconds: number;
  trailing_silence_seconds: number;
  active_start_seconds: number;
  active_end_seconds: number;
  active_duration_seconds: number;
  trim_recommended: boolean;
}

export interface PcmAcousticSummary {
  duration_seconds: number;
  rms_db: number;
  sample_peak_db: number;
  silence: SfxSilenceRecommendation;
  tail: SfxTailEnergyProfile;
}

export const round2 = (v: number): number => Math.round(v * 100) / 100;
export const round3 = (v: number): number => Math.round(v * 1000) / 1000;
const floor2 = (v: number): number => Math.floor(v * 100 + 1e-9) / 100;

/**
 * 纯函数分析交错 Int16 PCM：
 * 计算整段 RMS、样本峰值、10ms 窗口首尾静音建议与尾音能量衰减曲线。
 */
export function analyzeInterleavedPcm16(
  pcm: Buffer,
  sampleRate: number,
  channels: number,
  silenceThresholdDb = DefaultSfxSilenceThresholdDB,
): PcmAcousticSummary {
  const bytesPerFrame = channels * 2;
  const totalFrames = Math.floor(pcm.length / bytesPerFrame);
  if (totalFrames <= 0) throw new Error('音频里没有可解码的采样');

  const durationSeconds = totalFrames / sampleRate;
  const winFrames = Math.max(1, Math.round(sampleRate * WindowSeconds));
  const winCount = Math.ceil(totalFrames / winFrames);
  const winRmsDb = new Array<number>(winCount);
  const winPeakDb = new Array<number>(winCount);

  let totalSumSq = 0;
  let globalPeak = 0;

  for (let w = 0; w < winCount; w++) {
    const startFrame = w * winFrames;
    const endFrame = Math.min(totalFrames, startFrame + winFrames);
    let winSumSq = 0;
    let winPeak = 0;
    let count = 0;
    for (let f = startFrame; f < endFrame; f++) {
      const base = f * bytesPerFrame;
      for (let c = 0; c < channels; c++) {
        const s = pcm.readInt16LE(base + c * 2) / 32768;
        const abs = Math.abs(s);
        if (abs > winPeak) winPeak = abs;
        winSumSq += s * s;
        count++;
      }
    }
    if (winPeak > globalPeak) globalPeak = winPeak;
    totalSumSq += winSumSq;
    winRmsDb[w] = count > 0 ? rmsToDB(Math.sqrt(winSumSq / count)) : SilenceFloorDB;
    winPeakDb[w] = rmsToDB(winPeak);
  }

  const rmsDb = rmsToDB(Math.sqrt(totalSumSq / (totalFrames * channels)));
  const samplePeakDb = rmsToDB(globalPeak);

  let firstActive = -1;
  let lastActive = -1;
  for (let w = 0; w < winCount; w++) {
    if (winRmsDb[w] >= silenceThresholdDb || winPeakDb[w] >= silenceThresholdDb + 6) {
      if (firstActive < 0) firstActive = w;
      lastActive = w;
    }
  }

  if (firstActive < 0) {
    return {
      duration_seconds: round3(durationSeconds),
      rms_db: round2(rmsDb),
      sample_peak_db: round2(samplePeakDb),
      silence: {
        threshold_db: round2(silenceThresholdDb),
        leading_silence_seconds: round3(durationSeconds),
        trailing_silence_seconds: round3(durationSeconds),
        active_start_seconds: 0,
        active_end_seconds: 0,
        active_duration_seconds: 0,
        trim_recommended: false,
      },
      tail: {
        window_seconds: 0,
        tail_rms_db: SilenceFloorDB,
        tail_peak_db: SilenceFloorDB,
        decay_db_per_second: 0,
        character: 'silent',
        segments: [],
      },
    };
  }

  const activeStart = Math.min(durationSeconds, (firstActive * winFrames) / sampleRate);
  const activeEnd = Math.min(durationSeconds, ((lastActive + 1) * winFrames) / sampleRate);
  const leadingSilence = activeStart;
  const trailingSilence = Math.max(0, durationSeconds - activeEnd);
  const activeDuration = Math.max(0, activeEnd - activeStart);
  const trimRecommended =
    leadingSilence >= MinTrimLeadRecommendSeconds || trailingSilence >= MinTrimTrailRecommendSeconds;

  const tail = computeTailProfile(pcm, sampleRate, channels, totalFrames, activeStart, activeEnd, samplePeakDb);

  return {
    duration_seconds: round3(durationSeconds),
    rms_db: round2(rmsDb),
    sample_peak_db: round2(samplePeakDb),
    silence: {
      threshold_db: round2(silenceThresholdDb),
      leading_silence_seconds: round3(leadingSilence),
      trailing_silence_seconds: round3(trailingSilence),
      active_start_seconds: round3(activeStart),
      active_end_seconds: round3(activeEnd),
      active_duration_seconds: round3(activeDuration),
      trim_recommended: trimRecommended,
    },
    tail,
  };
}

function computeTailProfile(
  pcm: Buffer,
  sampleRate: number,
  channels: number,
  totalFrames: number,
  activeStart: number,
  activeEnd: number,
  globalPeakDb: number,
): SfxTailEnergyProfile {
  const activeDuration = Math.max(0, activeEnd - activeStart);
  const tailWindow = Math.min(1.0, Math.max(Math.min(0.15, activeDuration), activeDuration * 0.4));
  const tailStart = Math.max(activeStart, activeEnd - tailWindow);
  const segCount = activeDuration >= 0.08 ? 4 : 1;
  const bytesPerFrame = channels * 2;
  const segments: SfxTailSegment[] = [];

  let tailSumSq = 0;
  let tailSamples = 0;
  let tailPeak = 0;

  for (let i = 0; i < segCount; i++) {
    const segStart = tailStart + (tailWindow * i) / segCount;
    const segEnd = tailStart + (tailWindow * (i + 1)) / segCount;
    const f0 = Math.max(0, Math.min(totalFrames, Math.floor(segStart * sampleRate)));
    const f1 = Math.max(f0, Math.min(totalFrames, Math.ceil(segEnd * sampleRate)));
    let segSumSq = 0;
    let segCountSamples = 0;
    for (let f = f0; f < f1; f++) {
      const base = f * bytesPerFrame;
      for (let c = 0; c < channels; c++) {
        const s = pcm.readInt16LE(base + c * 2) / 32768;
        const abs = Math.abs(s);
        if (abs > tailPeak) tailPeak = abs;
        segSumSq += s * s;
        segCountSamples++;
      }
    }
    tailSumSq += segSumSq;
    tailSamples += segCountSamples;
    const segRms = segCountSamples > 0 ? rmsToDB(Math.sqrt(segSumSq / segCountSamples)) : SilenceFloorDB;
    segments.push({
      start_seconds: round3(segStart),
      end_seconds: round3(segEnd),
      rms_db: round2(segRms),
    });
  }

  const tailRmsDb = tailSamples > 0 ? rmsToDB(Math.sqrt(tailSumSq / tailSamples)) : SilenceFloorDB;
  const tailPeakDb = rmsToDB(tailPeak);
  const firstRms = segments[0]?.rms_db ?? SilenceFloorDB;
  const lastRms = segments[segments.length - 1]?.rms_db ?? SilenceFloorDB;
  const spanSeconds = Math.max(0.01, tailWindow * ((segCount - 1) / Math.max(1, segCount)));
  const decayDbPerSec = segCount > 1 ? Math.max(0, (firstRms - lastRms) / spanSeconds) : 0;

  let character: SfxTailCharacter = 'sustained';
  if (tailRmsDb <= SilenceFloorDB + 1) {
    character = 'silent';
  } else if (tailWindow >= 0.55 && decayDbPerSec >= 3 && decayDbPerSec <= 24 && lastRms > -60) {
    character = 'long-reverb';
  } else if (firstRms - lastRms >= 6 && decayDbPerSec >= 6) {
    character = 'clean-decay';
  } else if (activeDuration <= 0.35 && globalPeakDb - lastRms <= 14) {
    character = 'abrupt';
  }

  return {
    window_seconds: round3(tailWindow),
    tail_rms_db: round2(tailRmsDb),
    tail_peak_db: round2(tailPeakDb),
    decay_db_per_second: round2(decayDbPerSec),
    character,
    segments,
  };
}

/** 计算面向目标响度（默认 -14 LUFS）且严格遵守真峰值上限的安全建议增益。 */
export function computeRecommendedSfxGain(
  rmsDb: number,
  integratedLufs: number | null,
  governingPeakDb: number,
  targetLufs = DefaultSfxTargetLUFS,
  ceilingDb = DefaultSfxTruePeakMaxDB,
): number {
  if (rmsDb <= SilenceFloorDB + 1 || governingPeakDb <= SilenceFloorDB + 1) return 0;
  const referenceLevel =
    integratedLufs !== null && Number.isFinite(integratedLufs) && integratedLufs > SilenceFloorDB + 1
      ? integratedLufs
      : rmsDb;
  const desired = Math.min(MaxSfxAutoBoostDB, targetLufs - referenceLevel);
  const maxSafe = floor2(ceilingDb - governingPeakDb);
  return round2(Math.min(desired, maxSafe));
}
