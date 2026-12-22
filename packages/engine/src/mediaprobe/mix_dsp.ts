/**
 * 混音管线立体声 PCM 空间混响与事件驱动侧链闪避桥接（所有 ffmpeg 解码保留在 mediaprobe 内）。
 *
 * - applyRoomReverbToStem：将整条 sfx.wav 经单一共享 Schroeder-Moorer 空间混响总线处理，
 *   使程序化拟音与 CC0 实录音效自然处于同一物理空间，同时保持人声 voice.wav 100% 干爽；
 * - applyEventDuckingToStem：按结构化事件包络对 music.wav 施加零拉链噪声精准闪避，
 *   与后续两遍 -14 LUFS loudnorm + -1.0 dBTP 砖墙限幅无缝衔接。
 */
import path from 'node:path';
import {
  applySeamAudioBridgesToCues,
  type BridgableAudioCue,
  type SeamAudioBridgeMode,
  type SeamAudioBridgeRecord,
} from '../foley/audio_bridge';
import {
  applyDuckEnvelopeInPlace,
  buildDuckEnvelope,
  type DuckEnvelopeOptions,
  type DuckEvent,
} from '../foley/ducking';
import type { StereoBuffer } from '../foley/presets_ui';
import { applyRoomReverbInPlace, type RoomPresetId } from '../foley/room_reverb';
import { atomicWrite } from '../fsutil';
import { formatFixed, goRound } from './gofmt';
import { SilenceFloorDB } from './loudness';
import type { CueClampRecord, MixCue } from './mix';
import { commandError } from './run';
import type { Toolchain } from './toolchain';

const StemSampleRate = 48_000;
const cueGuardFormat = 'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo';
const reGuardEbuTruePeak = /True peak:[\t\n\f\r ]+Peak:[\t ]+([+-]?(?:\d+(?:\.\d+)?|\.\d+)|-inf)[\t ]+dBFS/i;

function parseGuardEbuTruePeak(stderr: string): number | null {
  const idx = stderr.lastIndexOf('Summary:');
  const tail = idx >= 0 ? stderr.slice(idx) : stderr;
  const match = reGuardEbuTruePeak.exec(tail);
  if (!match) return null;
  if (/^-inf$/i.test(match[1])) return SilenceFloorDB;
  const value = Number(match[1]);
  return Number.isFinite(value) ? Math.max(SilenceFloorDB, value) : null;
}

async function probeCueTruePeak(t: Toolchain, cue: MixCue, signal?: AbortSignal): Promise<number | null> {
  const trim = `atrim=start_sample=${cue.sourceStart}:end_sample=${cue.sourceStart + cue.length}`;
  const ran = await t.runAsync(
    t.ffmpegPath(),
    [
      '-hide_banner',
      '-nostats',
      '-nostdin',
      '-i',
      cue.file,
      '-vn',
      '-af',
      `${cueGuardFormat},${trim},asetpts=PTS-STARTPTS,ebur128=peak=true`,
      '-f',
      'null',
      '-',
    ],
    { signal, captureStderr: true },
  );
  if (ran.error) return null;
  return parseGuardEbuTruePeak(ran.stderr.toString('utf8'));
}

/** 入轨前真峰值防削波：检查各条 cue 的「源真峰值 + gain_db」是否超过安全上限并自动夹取。 */
export async function applyCuePeakGuard(
  t: Toolchain,
  cues: readonly MixCue[],
  ceilingDB: number,
  allowAllClip: boolean,
  signal?: AbortSignal,
): Promise<{ cues: MixCue[]; clamped: CueClampRecord[]; hints: string[] }> {
  const guarded: MixCue[] = [];
  const clamped: CueClampRecord[] = [];
  const hints: string[] = [];
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i]!;
    if (allowAllClip || cue.allowClip) {
      guarded.push(cue);
      continue;
    }
    const sourcePeak = await probeCueTruePeak(t, cue, signal);
    if (sourcePeak === null || sourcePeak <= SilenceFloorDB + 1) {
      guarded.push(cue);
      continue;
    }
    if (sourcePeak + cue.gainDB > ceilingDB) {
      const applied = Math.floor((ceilingDB - sourcePeak) * 100) / 100;
      const reason = `源真峰值 ${formatFixed(sourcePeak, 1)} dBFS + 目标增益 ${formatFixed(cue.gainDB, 2)} dB 超出 ${formatFixed(ceilingDB, 1)} dBFS 上限，已夹取至 ${formatFixed(applied, 2)} dB`;
      guarded.push({ ...cue, gainDB: applied });
      clamped.push({
        index: i,
        kind: cue.kind,
        file: cue.file,
        source_true_peak_dbtp: goRound(sourcePeak * 100) / 100,
        clamped_from_db: cue.gainDB,
        applied_gain_db: applied,
        ceiling_db: ceilingDB,
        reason,
      });
      hints.push(`入轨真峰值防削波：cue #${i + 1}（${path.basename(cue.file)}）${reason}`);
    } else {
      guarded.push(cue);
    }
  }
  return { cues: guarded, clamped, hints };
}

/** 经 FFmpeg 将音轨解码为精确长度的 48kHz 立体声 Float64 缓冲。 */
export async function decodeStereoFloat32PCM(
  t: Toolchain,
  file: string,
  expectedSamples: number,
  signal?: AbortSignal,
): Promise<StereoBuffer> {
  const ran = await t.runAsync(
    t.ffmpegPath(),
    ['-v', 'error', '-nostdin', '-i', file, '-vn', '-ac', '2', '-ar', String(StemSampleRate), '-f', 'f32le', 'pipe:1'],
    { signal, captureStdout: true, captureStderr: true },
  );
  if (ran.error) throw new Error(`无法解码立体声音轨：${file}（${commandError(ran)}）`);
  const raw = ran.stdout;
  const decodedFrames = Math.floor(raw.byteLength / 8);
  const count = Math.min(expectedSamples, decodedFrames);
  const left = new Float64Array(expectedSamples);
  const right = new Float64Array(expectedSamples);
  for (let i = 0; i < count; i++) {
    const off = i * 8;
    left[i] = raw.readFloatLE(off);
    right[i] = raw.readFloatLE(off + 4);
  }
  return [left, right];
}

/** 编码 RFC 兼容的 32-bit IEEE Float 立体声 WAV（含 18 字节 fmt 块与 fact 块），无损对接 FFmpeg pcm_f32le。 */
export function encodeStereoFloat32Wav(bus: StereoBuffer, sampleRate = StemSampleRate): Buffer {
  const [left, right] = bus;
  if (left.length !== right.length) throw new Error('立体声声道长度不一致');
  const numFrames = left.length;
  const numChannels = 2;
  const bitsPerSample = 32;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataBytes = numFrames * blockAlign;
  // RIFF(12) + fmt(8+18=26) + fact(8+4=12) + data(8+dataBytes)
  const headerBytes = 58;
  const buf = Buffer.alloc(headerBytes + dataBytes);

  buf.write('RIFF', 0, 4, 'ascii');
  buf.writeUInt32LE((headerBytes - 8 + dataBytes) >>> 0, 4);
  buf.write('WAVE', 8, 4, 'ascii');

  buf.write('fmt ', 12, 4, 'ascii');
  buf.writeUInt32LE(18, 16); // IEEE float fmt chunk size
  buf.writeUInt16LE(3, 20); // WAVE_FORMAT_IEEE_FLOAT
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate >>> 0, 24);
  buf.writeUInt32LE(byteRate >>> 0, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.writeUInt16LE(0, 36); // cbSize = 0

  buf.write('fact', 38, 4, 'ascii');
  buf.writeUInt32LE(4, 42);
  buf.writeUInt32LE(numFrames >>> 0, 46);

  buf.write('data', 50, 4, 'ascii');
  buf.writeUInt32LE(dataBytes >>> 0, 54);

  let off = headerBytes;
  for (let i = 0; i < numFrames; i++) {
    buf.writeFloatLE(left[i]!, off);
    buf.writeFloatLE(right[i]!, off + 4);
    off += 8;
  }
  return buf;
}

/** 对整条 SFX 干声总线施加共享空间算法混响，并在末端做 5ms 余弦淡出防截断咔哒声。 */
export async function applyRoomReverbToStem(
  t: Toolchain,
  sfxWavPath: string,
  samples: number,
  room: RoomPresetId,
  signal?: AbortSignal,
): Promise<void> {
  if (room === 'dry' || samples <= 0) return;
  const bus = await decodeStereoFloat32PCM(t, sfxWavPath, samples, signal);
  applyRoomReverbInPlace(bus, { preset: room, sampleRate: StemSampleRate });
  const tailFade = Math.min(samples, Math.max(2, goRound(StemSampleRate * 0.005)));
  const [left, right] = bus;
  for (let i = 0; i < tailFade; i++) {
    const idx = samples - 1 - i;
    const g = 0.5 * (1 - Math.cos((Math.PI * i) / Math.max(1, tailFade - 1)));
    left[idx] = left[idx]! * g;
    right[idx] = right[idx]! * g;
  }
  left[samples - 1] = 0;
  right[samples - 1] = 0;
  atomicWrite(sfxWavPath, encodeStereoFloat32Wav(bus, StemSampleRate), 0o644);
}

/** 对 BGM 音轨施加事件驱动精准侧链闪避包络，返回最低压低分贝与闪避时间占比。 */
export async function applyEventDuckingToStem(
  t: Toolchain,
  musicWavPath: string,
  samples: number,
  events: readonly DuckEvent[],
  options?: DuckEnvelopeOptions,
  signal?: AbortSignal,
): Promise<{ minGainDb: number; duckedFraction: number }> {
  if (events.length === 0 || samples <= 0) return { minGainDb: 0, duckedFraction: 0 };
  const bus = await decodeStereoFloat32PCM(t, musicWavPath, samples, signal);
  const envelope = buildDuckEnvelope(samples, StemSampleRate, events, options);
  applyDuckEnvelopeInPlace(bus, envelope);
  atomicWrite(musicWavPath, encodeStereoFloat32Wav(bus, StemSampleRate), 0o644);

  let minGain = 1;
  let ducked = 0;
  for (let i = 0; i < envelope.length; i++) {
    const g = envelope[i]!;
    if (g < minGain) minGain = g;
    if (g < 0.995) ducked++;
  }
  const minGainDb = minGain >= 1 ? 0 : 20 * Math.log10(Math.max(1e-6, minGain));
  return {
    minGainDb: Number(formatFixed(minGainDb, 2)),
    duckedFraction: Number(formatFixed(ducked / samples, 4)),
  };
}

export interface MixStemDspResult {
  room_preset?: RoomPresetId;
  duck_event_count?: number;
  duck_min_gain_db?: number;
}

/** 将已探测源时长的 MixCue 列表送入电影级 J-Cut / L-Cut 音床桥接，严格保持人声零重叠。 */
export function applySeamAudioBridgesForMix<T extends BridgableAudioCue>(
  cues: readonly T[],
  sourceDurations: ReadonlyMap<string, number>,
  opts: { totalSamples: number; fps: number; sampleRate: number; mode?: SeamAudioBridgeMode },
): { cues: T[]; bridges: SeamAudioBridgeRecord[] } {
  if (opts.mode === 'off') return { cues: [...cues], bridges: [] };
  const annotated = cues.map((cue) => ({ ...cue, sourceDurationSamples: sourceDurations.get(cue.file) }));
  const res = applySeamAudioBridgesToCues(annotated, {
    totalSamples: opts.totalSamples,
    fps: opts.fps,
    sampleRate: opts.sampleRate,
    mode: opts.mode ?? 'auto',
  });
  return { cues: res.cues as T[], bridges: res.bridges };
}

/** 混音主干后处理桥接：按需分别对 SFX 轨施加共享空间混响、对 BGM 轨施加事件驱动精准闪避。 */
export async function applyMixStemDsp(
  t: Toolchain,
  opts: {
    musicWav: string;
    sfxWav: string;
    hasMusic: boolean;
    hasSfx: boolean;
    samples: number;
    room?: RoomPresetId;
    duckEvents?: readonly DuckEvent[];
    duckOptions?: DuckEnvelopeOptions;
    signal?: AbortSignal;
  },
): Promise<MixStemDspResult> {
  const out: MixStemDspResult = {};
  if (opts.hasSfx && opts.room && opts.room !== 'dry') {
    await applyRoomReverbToStem(t, opts.sfxWav, opts.samples, opts.room, opts.signal);
    out.room_preset = opts.room;
  }
  if (opts.hasMusic && opts.duckEvents && opts.duckEvents.length > 0) {
    const stats = await applyEventDuckingToStem(
      t,
      opts.musicWav,
      opts.samples,
      opts.duckEvents,
      opts.duckOptions,
      opts.signal,
    );
    out.duck_event_count = opts.duckEvents.length;
    out.duck_min_gain_db = stats.minGainDb;
  }
  return out;
}
