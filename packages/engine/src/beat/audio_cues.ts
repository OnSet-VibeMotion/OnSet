/**
 * 纯 Node + FFmpeg 三频段音频瞬态与能量包络分析入口（analyzeAudioCues）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { envMap } from '../envutil';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import { newToolchain, type Toolchain } from '../mediaprobe';
import { type AudioCuesReport, AudioCuesSampleRate, analyzePcmAudioCues } from './audio_cues_dsp';

export {
  type AnalyzePcmAudioCuesOptions,
  type AudioCueEvent,
  AudioCuesEnvelopeBinSec,
  AudioCuesFftSize,
  AudioCuesHopSize,
  AudioCuesLowMaxHz,
  AudioCuesMidMaxHz,
  type AudioCuesReport,
  AudioCuesSampleRate,
  AudioCuesSchemaVersion,
  analyzePcmAudioCues,
  type BandWeights,
  type CueBand,
  DefaultMinRegularityForBpm,
  deriveGridFromAudioCues,
  type EnergyEnvelopeBin,
  fftInPlace,
} from './audio_cues_dsp';

export interface AnalyzeAudioCuesOptions {
  startSec?: number;
  durationSec?: number;
  fps?: number;
  sampleRate?: number;
  sensitivity?: number;
  minGapSec?: number;
  outPath?: string;
  toolchain?: Toolchain;
  env?: Record<string, string>;
  signal?: AbortSignal;
}

/** 原子写出 cues.json。 */
export function writeAudioCuesJSON(dest: string, report: AudioCuesReport): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  atomicWrite(dest, marshalIndent(report) + '\n', 0o644);
}

/**
 * 使用 FFmpeg 解码单声道 24kHz float32 PCM 并执行纯 Node 三频段瞬态与 RMS 包络分析。
 * 零 Python / 零 PyTorch 依赖，macOS / Windows / Linux 全平台开箱即用。
 */
export async function analyzeAudioCues(
  audioPath: string,
  opts: AnalyzeAudioCuesOptions = {},
): Promise<AudioCuesReport> {
  if (!audioPath || !fs.existsSync(audioPath)) {
    throw new Error(`找不到音频文件：${audioPath || '（空路径）'}`);
  }
  const stat = fs.statSync(audioPath);
  if (stat.isDirectory()) {
    throw new Error(`需要音频文件而非目录：${audioPath}`);
  }
  const sampleRate = opts.sampleRate ?? AudioCuesSampleRate;
  const startSec = opts.startSec ?? 0;
  const toolchain = opts.toolchain ?? newToolchain(opts.env ?? envMap());
  const samples = await toolchain.decodeMonoFloat32PCM(audioPath, sampleRate, {
    startSec,
    durationSec: opts.durationSec,
    signal: opts.signal,
  });
  const report = analyzePcmAudioCues(samples, {
    sampleRate,
    fps: opts.fps ?? 30,
    startSec,
    sensitivity: opts.sensitivity,
    minGapSec: opts.minGapSec,
  });
  if (opts.outPath) {
    writeAudioCuesJSON(opts.outPath, report);
  }
  return report;
}
