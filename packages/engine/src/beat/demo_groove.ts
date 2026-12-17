/**
 * 离线程序化无版权示范配乐生成器（Procedural Funk / Synth Demo Groove）。
 *
 * 100% 确定性种子合成（零 Math.random、零外网下载、零第三方版权音频），输出 48kHz 立体声 16-bit WAV：
 * - 清晰的三频段结构：低频底鼓/贝斯（<180Hz）、中频军鼓/和弦点奏（180–2000Hz）、高频踩镲/金属瞬态（>2000Hz）
 * - 完整乐句动态：Intro 起势 -> Drop 主律动 -> 短暂呼吸留白（Break）-> 尾段推高 + 防爆音淡入淡出
 * - 目标响度归一化至 -14 dBFS（安全峰值上限 -1 dBFS），可直接喂给 analyzeAudioCues 与 beat_import
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { goRound } from '../gofmt';
import { writeWAV } from '../mediaprobe';
import {
  addBassNote,
  addChordStab,
  addHiHat,
  addKick,
  addSnare,
  type DemoGrooveStyle,
  mulberry32,
} from './demo_groove_voices';

export type { DemoGrooveStyle };

export const DemoGrooveSampleRate = 48_000;
export const DemoGrooveChannels = 2;
export const DefaultDemoGrooveDurationSec = 12;
export const DefaultDemoGrooveBpm = 118;
export const TargetDemoGrooveRmsDbfs = -14;
export const MaxDemoGroovePeakLinear = 0.891; // ~ -1.0 dBFS

export interface DemoGrooveOptions {
  durationSec?: number;
  bpm?: number;
  style?: DemoGrooveStyle;
}

export interface DemoGroovePcm {
  samples: Float64Array;
  sampleRate: number;
  channels: number;
  frames: number;
  durationSec: number;
  bpm: number;
  style: DemoGrooveStyle;
  peakDbfs: number;
  rmsDbfs: number;
}

export interface DemoGrooveResult {
  path: string;
  durationSec: number;
  bpm: number;
  style: DemoGrooveStyle;
  sampleRate: number;
  channels: number;
  frames: number;
  peakDbfs: number;
  rmsDbfs: number;
  sha256: string;
}

function round2(v: number): number {
  return goRound(v * 100) / 100 + 0;
}

function round4(v: number): number {
  return goRound(v * 10_000) / 10_000 + 0;
}

function seedFromParams(style: DemoGrooveStyle, bpm: number, durationSec: number): number {
  let h = style === 'funk' ? 0x517cc1b7 : 0x9e3779b9;
  h = Math.imul(h ^ Math.round(bpm * 100), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ Math.round(durationSec * 100), 0xc2b2ae35) >>> 0;
  return h || 1;
}

/** 合成确定性 48kHz 立体声程序化示范曲 PCM（归一化至 -14 dBFS，安全防削波）。 */
export function synthesizeDemoGroovePcm(opts: DemoGrooveOptions = {}): DemoGroovePcm {
  const durationSec = opts.durationSec ?? DefaultDemoGrooveDurationSec;
  const bpm = opts.bpm ?? DefaultDemoGrooveBpm;
  const style: DemoGrooveStyle = opts.style ?? 'funk';

  if (!Number.isFinite(durationSec) || durationSec < 2 || durationSec > 60) {
    throw new Error(`示范配乐时长必须在 2..60 秒之间，收到 ${durationSec}`);
  }
  if (!Number.isFinite(bpm) || bpm < 60 || bpm > 200) {
    throw new Error(`示范配乐 BPM 必须在 60..200 之间，收到 ${bpm}`);
  }
  if (style !== 'funk' && style !== 'synth') {
    throw new Error(`不支持的示范配乐风格：${String(style)}（可选 funk | synth）`);
  }

  const sr = DemoGrooveSampleRate;
  const frames = Math.round(durationSec * sr);
  const buf = new Float64Array(frames * DemoGrooveChannels);
  const rng = mulberry32(seedFromParams(style, bpm, durationSec));

  const stepSec = 60 / bpm / 4;
  const totalSteps = Math.floor(durationSec / stepSec);

  const funkBass: Readonly<Record<number, number>> = {
    0: 82.41,
    3: 98.0,
    8: 82.41,
    10: 123.47,
    12: 110.0,
  };
  const synthBass: Readonly<Record<number, number>> = {
    0: 65.41,
    2: 130.81,
    4: 65.41,
    6: 130.81,
    8: 87.31,
    10: 174.61,
    12: 98.0,
    14: 196.0,
  };
  const funkChordA = [329.63, 392.0, 493.88, 659.25];
  const funkChordB = [293.66, 369.99, 440.0, 587.33];
  const synthChordA = [261.63, 329.63, 392.0, 523.25];
  const synthChordB = [220.0, 261.63, 329.63, 440.0];

  for (let step = 0; step < totalSteps; step++) {
    const t = step * stepSec;
    const progress = t / durationSec;
    const startFrame = Math.round(t * sr);
    const bar = Math.floor(step / 16);
    const s = step % 16;

    const isIntro = progress < 0.18;
    const isBreak = durationSec >= 5 && progress >= 0.68 && progress < 0.8;
    const isDrop = !isIntro && !isBreak;

    const kickHit =
      style === 'funk'
        ? isDrop
          ? s === 0 || s === 8 || s === 10
          : isIntro && (s === 0 || s === 8)
        : isDrop
          ? s === 0 || s === 4 || s === 8 || s === 12
          : isIntro && (s === 0 || s === 8);
    if (kickHit) {
      addKick(buf, startFrame, sr, isIntro ? 0.68 : s === 0 ? 1.0 : 0.88);
    }

    if (!isBreak) {
      if (s === 4 || s === 12) {
        addSnare(buf, startFrame, sr, isIntro ? 0.45 : 0.78, rng);
      } else if (isDrop && style === 'funk' && s === 15) {
        addSnare(buf, startFrame, sr, 0.32, rng);
      }
    } else if (s === 12) {
      addSnare(buf, startFrame, sr, 0.35, rng);
    }

    if (isBreak) {
      if (s % 4 === 2) addHiHat(buf, startFrame, sr, 0.56, false, s === 2 ? -0.3 : 0.3, rng);
    } else if (s % 2 === 0 || (isDrop && s === 15)) {
      const open = isDrop && (s === 6 || s === 14);
      const hatGain = s === 6 || s === 14 ? 0.72 : s % 4 === 2 ? 0.44 : 0.22;
      addHiHat(buf, startFrame, sr, hatGain, open, s % 4 === 2 ? 0.25 : -0.25, rng);
    }

    if (!isBreak) {
      const bassTable = style === 'funk' ? funkBass : synthBass;
      const bassFreq = bassTable[s];
      if (bassFreq !== undefined) {
        addBassNote(buf, startFrame, sr, bassFreq, stepSec * (style === 'funk' ? 1.7 : 1.5), isIntro ? 0.26 : 0.42);
      }
    }

    const chords =
      style === 'funk' ? (bar % 2 === 0 ? funkChordA : funkChordB) : bar % 2 === 0 ? synthChordA : synthChordB;
    if (isDrop && (style === 'funk' ? s === 2 || s === 10 : s === 0 || s === 8 || s === 12)) {
      addChordStab(buf, startFrame, sr, chords, stepSec * (style === 'funk' ? 1.8 : 3.2), 0.34, style);
    } else if (isBreak && s === 0) {
      addChordStab(buf, startFrame, sr, chords, stepSec * 4, 0.22, 'synth');
    }
  }

  const fadeInFrames = Math.min(frames, Math.round(0.005 * sr));
  const fadeOutFrames = Math.min(frames, Math.round(0.035 * sr));
  for (let f = 0; f < fadeInFrames; f++) {
    const g = f / Math.max(1, fadeInFrames);
    buf[f * 2] = buf[f * 2]! * g;
    buf[f * 2 + 1] = buf[f * 2 + 1]! * g;
  }
  for (let f = 0; f < fadeOutFrames; f++) {
    const frame = frames - 1 - f;
    const g = f / Math.max(1, fadeOutFrames);
    buf[frame * 2] = buf[frame * 2]! * g;
    buf[frame * 2 + 1] = buf[frame * 2 + 1]! * g;
  }

  let sum2 = 0;
  let peak = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i]!;
    sum2 += v * v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  const curRms = Math.sqrt(sum2 / Math.max(1, buf.length));
  const targetRms = 10 ** (TargetDemoGrooveRmsDbfs / 20);
  const desiredGain = curRms > 1e-6 ? targetRms / curRms : 1;
  const maxSafeGain = peak > 1e-6 ? MaxDemoGroovePeakLinear / peak : 1;
  const gain = Math.min(desiredGain, maxSafeGain);

  let finalSum2 = 0;
  let finalPeak = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i]! * gain;
    buf[i] = v;
    finalSum2 += v * v;
    const a = Math.abs(v);
    if (a > finalPeak) finalPeak = a;
  }
  const finalRms = Math.sqrt(finalSum2 / Math.max(1, buf.length));

  return {
    samples: buf,
    sampleRate: sr,
    channels: DemoGrooveChannels,
    frames,
    durationSec: round4(frames / sr),
    bpm,
    style,
    peakDbfs: finalPeak > 1e-6 ? round2(20 * Math.log10(finalPeak)) : -120,
    rmsDbfs: finalRms > 1e-6 ? round2(20 * Math.log10(finalRms)) : -120,
  };
}

/** 合成并原子写出 48kHz 立体声程序化示范曲 WAV。 */
export function generateDemoGroove(outPath: string, opts: DemoGrooveOptions = {}): DemoGrooveResult {
  if (!outPath || outPath.trim() === '') throw new Error('必须指定示范配乐 WAV 输出路径');
  const pcm = synthesizeDemoGroovePcm(opts);
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  writeWAV(outPath, pcm.samples, pcm.sampleRate, pcm.channels);
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(outPath)).digest('hex');
  return {
    path: outPath,
    durationSec: pcm.durationSec,
    bpm: pcm.bpm,
    style: pcm.style,
    sampleRate: pcm.sampleRate,
    channels: pcm.channels,
    frames: pcm.frames,
    peakDbfs: pcm.peakDbfs,
    rmsDbfs: pcm.rmsDbfs,
    sha256,
  };
}
