/**
 * 音效声学质检与 48kHz 立体声 WAV 响度规范化（所有 ffmpeg/ffprobe 调用均留在 mediaprobe 内）。
 *
 * - inspectSfxAudio：解码 48kHz 立体声 PCM + EBU R128 测量，输出完整声学剖面与首尾静音/尾音建议；
 * - normalizeSfxAudio：按可选静音裁剪 + -14 LUFS / -1.0 dBTP 真峰值安全上限转码为 48kHz 立体声 WAV。
 */
import { formatFixed } from './gofmt';
import { measureEbur128Loudness, measureProgramLoudness, SilenceFloorDB } from './loudness';
import { buildLimiterFilter, MixSampleRate } from './mix';
import { commandError, run } from './run';
import {
  analyzeInterleavedPcm16,
  computeRecommendedSfxGain,
  DefaultSfxSilenceThresholdDB,
  DefaultSfxTargetLUFS,
  DefaultSfxTruePeakMaxDB,
  type PcmAcousticSummary,
  round2,
  round3,
  type SfxSilenceRecommendation,
  type SfxTailCharacter,
  type SfxTailEnergyProfile,
  type SfxTailSegment,
} from './sfx_audio_pcm';
import type { Toolchain } from './toolchain';

export {
  analyzeInterleavedPcm16,
  computeRecommendedSfxGain,
  DefaultSfxSilenceThresholdDB,
  DefaultSfxTargetLUFS,
  DefaultSfxTruePeakMaxDB,
  type PcmAcousticSummary,
  type SfxSilenceRecommendation,
  type SfxTailCharacter,
  type SfxTailEnergyProfile,
  type SfxTailSegment,
};

const TrimPadLeadSeconds = 0.01;
const TrimPadTrailSeconds = 0.025;

export interface SfxAcousticProfile {
  file: string;
  duration_seconds: number;
  sample_rate: number;
  channels: number;
  codec: string;
  rms_db: number;
  sample_peak_db: number;
  true_peak_dbtp: number;
  true_peak_measured: boolean;
  integrated_lufs: number | null;
  lra_lu: number | null;
  recommended_gain_db: number;
  target_lufs: number;
  ceiling_db: number;
  silence: SfxSilenceRecommendation;
  tail: SfxTailEnergyProfile;
}

export interface InspectSfxAudioOptions {
  silenceThresholdDb?: number;
  targetLufs?: number;
  ceilingDb?: number;
}

export interface NormalizeSfxAudioOptions {
  normalize?: boolean;
  trimSilence?: boolean;
  silenceThresholdDb?: number;
  targetLufs?: number;
  ceilingDb?: number;
  signal?: AbortSignal;
}

export interface NormalizeSfxAudioResult {
  output_wav: string;
  normalized: boolean;
  trimmed: boolean;
  applied_gain_db: number;
  trim_start_seconds: number;
  trim_end_seconds: number;
  before: SfxAcousticProfile;
  after: SfxAcousticProfile;
}

/** 经 mediaprobe 全面分析本地音频的时长、响度、真峰值、首尾静音与尾音衰减特征。 */
export function inspectSfxAudio(t: Toolchain, file: string, opts: InspectSfxAudioOptions = {}): SfxAcousticProfile {
  const silenceThresholdDb = opts.silenceThresholdDb ?? DefaultSfxSilenceThresholdDB;
  const targetLufs = opts.targetLufs ?? DefaultSfxTargetLUFS;
  const ceilingDb = opts.ceilingDb ?? DefaultSfxTruePeakMaxDB;

  const probed = t.probe(file);
  if (!probed.audio) throw new Error(`文件不含音轨：${file}`);

  const ffmpeg = t.ffmpegPath();
  const ran = run(
    ffmpeg,
    [
      '-v',
      'error',
      '-i',
      file,
      '-vn',
      '-ac',
      '2',
      '-ar',
      String(MixSampleRate),
      '-f',
      's16le',
      '-acodec',
      'pcm_s16le',
      '-',
    ],
    t.env,
  );
  if (ran.error) throw new Error(`无法解码音频：${file}（${commandError(ran)}）`);

  const pcmSummary = analyzeInterleavedPcm16(ran.stdout, MixSampleRate, 2, silenceThresholdDb);

  let integratedLufs: number | null = null;
  let lraLu: number | null = null;
  let truePeakDb = pcmSummary.sample_peak_db;
  let truePeakMeasured = false;

  try {
    const ebu = measureEbur128Loudness(t, file);
    if (ebu.integrated_lufs > SilenceFloorDB + 1) integratedLufs = round2(ebu.integrated_lufs);
    lraLu = round2(ebu.lra_lu);
    if (ebu.true_peak_dbtp > SilenceFloorDB + 1) {
      truePeakDb = round2(Math.max(pcmSummary.sample_peak_db, ebu.true_peak_dbtp));
      truePeakMeasured = true;
    }
  } catch {
    try {
      const prog = measureProgramLoudness(t, file);
      if (prog.integrated_lufs > SilenceFloorDB + 1) integratedLufs = round2(prog.integrated_lufs);
      lraLu = round2(prog.range_lu);
      if (prog.true_peak_dbtp > SilenceFloorDB + 1) {
        truePeakDb = round2(Math.max(pcmSummary.sample_peak_db, prog.true_peak_dbtp));
        truePeakMeasured = true;
      }
    } catch {
      // 极短脉冲素材退回样本峰值，诚实标记 true_peak_measured=false。
    }
  }

  const governingPeak = Math.max(pcmSummary.sample_peak_db, truePeakDb);
  const recommendedGainDb = computeRecommendedSfxGain(
    pcmSummary.rms_db,
    integratedLufs,
    governingPeak,
    targetLufs,
    ceilingDb,
  );

  return {
    file,
    duration_seconds: pcmSummary.duration_seconds,
    sample_rate: probed.audio.sample_rate || MixSampleRate,
    channels: probed.audio.channels || 2,
    codec: probed.audio.codec || 'unknown',
    rms_db: pcmSummary.rms_db,
    sample_peak_db: pcmSummary.sample_peak_db,
    true_peak_dbtp: round2(truePeakDb),
    true_peak_measured: truePeakMeasured,
    integrated_lufs: integratedLufs,
    lra_lu: lraLu,
    recommended_gain_db: recommendedGainDb,
    target_lufs: round2(targetLufs),
    ceiling_db: round2(ceilingDb),
    silence: pcmSummary.silence,
    tail: pcmSummary.tail,
  };
}

/**
 * 将音效转码为 48kHz 16-bit 立体声 WAV，并可选执行首尾静音裁剪与 -14 LUFS 真峰值安全规范化。
 * 复用 Toolchain.transcode 原子写盘，保证可直接接入片场 audio_mix 混音管线。
 */
export async function normalizeSfxAudio(
  t: Toolchain,
  inputFile: string,
  outputWav: string,
  opts: NormalizeSfxAudioOptions = {},
): Promise<NormalizeSfxAudioResult> {
  const silenceThresholdDb = opts.silenceThresholdDb ?? DefaultSfxSilenceThresholdDB;
  const targetLufs = opts.targetLufs ?? DefaultSfxTargetLUFS;
  const ceilingDb = opts.ceilingDb ?? DefaultSfxTruePeakMaxDB;
  const shouldNormalize = opts.normalize ?? true;
  const shouldTrim = opts.trimSilence ?? false;

  const before = inspectSfxAudio(t, inputFile, { silenceThresholdDb, targetLufs, ceilingDb });
  const filters: string[] = ['aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo'];

  let trimmed = false;
  let trimStart = 0;
  let trimEnd = before.duration_seconds;

  if (shouldTrim && before.silence.active_duration_seconds > 0) {
    const start = Math.max(0, round3(before.silence.active_start_seconds - TrimPadLeadSeconds));
    const end = Math.min(before.duration_seconds, round3(before.silence.active_end_seconds + TrimPadTrailSeconds));
    if (end - start >= 0.02 && (start > 0.015 || before.duration_seconds - end > 0.02)) {
      trimStart = start;
      trimEnd = end;
      trimmed = true;
      filters.push(`atrim=start=${formatFixed(start, 4)}:end=${formatFixed(end, 4)}`, 'asetpts=PTS-STARTPTS');
      const trimmedLen = end - start;
      if (trimmedLen >= 0.04) {
        const fadeIn = Math.min(0.005, trimmedLen * 0.1);
        const fadeOut = Math.min(0.015, trimmedLen * 0.2);
        filters.push(
          `afade=t=in:st=0:d=${formatFixed(fadeIn, 4)}`,
          `afade=t=out:st=${formatFixed(Math.max(0, trimmedLen - fadeOut), 4)}:d=${formatFixed(fadeOut, 4)}`,
        );
      }
    }
  }

  let appliedGainDb = 0;
  if (shouldNormalize) {
    appliedGainDb = before.recommended_gain_db;
    if (Math.abs(appliedGainDb) >= 0.05) {
      filters.push(`volume=${formatFixed(appliedGainDb, 2)}dB`);
    }
    filters.push(buildLimiterFilter(ceilingDb));
  }

  await t.transcode(
    outputWav,
    ['-i', inputFile, '-vn', '-af', filters.join(','), '-ar', String(MixSampleRate), '-ac', '2', '-c:a', 'pcm_s16le'],
    opts.signal,
  );

  const after = inspectSfxAudio(t, outputWav, { silenceThresholdDb, targetLufs, ceilingDb });
  return {
    output_wav: outputWav,
    normalized: shouldNormalize,
    trimmed,
    applied_gain_db: round2(appliedGainDb),
    trim_start_seconds: round3(trimStart),
    trim_end_seconds: round3(trimEnd),
    before,
    after,
  };
}
