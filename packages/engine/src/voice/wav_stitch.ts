/**
 * 纯 Node 16-bit PCM WAV 防咔哒拼接器：
 * 在分块边界施加 15–20ms 余弦淡入/淡出（默认 18ms），可选零静音段间交叉淡化，
 * 精确插入段间/章间静音并原子输出目标采样率/声道 WAV（默认 48kHz 双声道）。
 */
import fs from 'node:fs';
import { atomicWrite } from '../fsutil';
import { goRound } from '../gofmt';

export const DefaultStitchFadeMs = 18;

export interface StitchWavLayout {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  totalSamples: number;
  samples: Int16Array; // interleaved int16
}

export interface StitchSegmentInput {
  wavPath: string;
  pauseAfterMs?: number;
}

export interface StitchOptions {
  /** 段边界防爆音余弦淡入/淡出时长（毫秒，默认 18ms）。 */
  fadeMs?: number;
  /** 相邻零停顿分段之间的交叉淡化重叠时长（毫秒，默认 0 关闭）。 */
  crossfadeMs?: number;
}

export interface StitchResult {
  sampleRate: number;
  channels: number;
  totalSamples: number;
  durationSeconds: number;
  segmentStartsSeconds: number[];
  segmentDurationsSeconds: number[];
}

const roundMicro = (value: number) => goRound(value * 1_000_000) / 1_000_000;

/** 解析 16-bit PCM WAV 为交错 Int16Array；非 PCM16 或格式非法返回 null。 */
export function parseStitchWav(buf: Buffer): StitchWavLayout | null {
  if (buf.length < 44) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let offset = 12;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ' && size >= 16 && body + 16 <= buf.length) {
      audioFormat = buf.readUInt16LE(body);
      channels = buf.readUInt16LE(body + 2);
      sampleRate = buf.readUInt32LE(body + 4);
      bitsPerSample = buf.readUInt16LE(body + 14);
    } else if (id === 'data') {
      dataOffset = body;
      dataSize = Math.min(size, Math.max(0, buf.length - body));
      if (audioFormat !== 0) break;
    }
    const next = body + size + (size & 1);
    if (next <= offset) break;
    offset = next;
  }
  if (audioFormat !== 1 || bitsPerSample !== 16 || channels < 1 || sampleRate < 1 || dataOffset < 0 || dataSize <= 0) {
    return null;
  }
  const blockAlign = channels * 2;
  const totalSamples = Math.floor(dataSize / blockAlign);
  if (totalSamples <= 0) return null;
  const samples = new Int16Array(totalSamples * channels);
  for (let i = 0; i < samples.length; i++) {
    samples[i] = buf.readInt16LE(dataOffset + i * 2);
  }
  return { sampleRate, channels, bitsPerSample, totalSamples, samples };
}

/** 编码标准 44 字节头 16-bit PCM WAV Buffer。 */
export function encodePcm16Wav(sampleRate: number, channels: number, samples: Int16Array): Buffer {
  const byteLen = samples.length * 2;
  const blockAlign = channels * 2;
  const out = Buffer.allocUnsafe(44 + byteLen);
  out.write('RIFF', 0, 'ascii');
  out.writeUInt32LE(36 + byteLen, 4);
  out.write('WAVE', 8, 'ascii');
  out.write('fmt ', 12, 'ascii');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(channels, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * blockAlign, 28);
  out.writeUInt16LE(blockAlign, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'ascii');
  out.writeUInt32LE(byteLen, 40);
  for (let i = 0; i < samples.length; i++) {
    out.writeInt16LE(samples[i], 44 + i * 2);
  }
  return out;
}

/** 生成指定采样帧数的零静音交错 Int16Array。 */
export function makeSilencePcm16Buffer(frames: number, channels: number): Int16Array {
  return new Int16Array(Math.max(0, frames) * channels);
}

/** 判断全部输入文件是否均为同采样率、同声道数的有效 PCM16 WAV。 */
export function canStitchAsPcm16(files: readonly string[]): boolean {
  if (files.length === 0) return false;
  let refRate = 0;
  let refChannels = 0;
  for (const file of files) {
    try {
      const parsed = parseStitchWav(fs.readFileSync(file));
      if (!parsed) return false;
      if (refRate === 0) {
        refRate = parsed.sampleRate;
        refChannels = parsed.channels;
      } else if (parsed.sampleRate !== refRate || parsed.channels !== refChannels) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

function clampInt16(value: number): number {
  const rounded = goRound(value);
  return Math.max(-32768, Math.min(32767, rounded));
}

function applyFadeEdge(
  samples: Int16Array,
  totalSamples: number,
  channels: number,
  fadeInFrames: number,
  fadeOutFrames: number,
): void {
  const maxEdge = Math.floor(totalSamples * 0.25);
  const inLen = Math.min(fadeInFrames, maxEdge);
  const outLen = Math.min(fadeOutFrames, maxEdge);
  for (let i = 0; i < inLen; i++) {
    const t = inLen <= 1 ? 1 : i / (inLen - 1);
    const gain = 0.5 * (1 - Math.cos(Math.PI * t));
    const base = i * channels;
    for (let ch = 0; ch < channels; ch++) samples[base + ch] = clampInt16(samples[base + ch] * gain);
  }
  for (let i = 0; i < outLen; i++) {
    const t = outLen <= 1 ? 1 : i / (outLen - 1);
    const gain = 0.5 * (1 + Math.cos(Math.PI * t));
    const frame = totalSamples - outLen + i;
    const base = frame * channels;
    for (let ch = 0; ch < channels; ch++) samples[base + ch] = clampInt16(samples[base + ch] * gain);
  }
}

/** 拼接多段 PCM16 WAV，施加余弦防咔哒淡入/淡出或重叠交叉淡化，并原子写出最终 WAV。 */
export function stitchPcm16Wavs(
  segments: readonly StitchSegmentInput[],
  outputFile: string,
  opts: StitchOptions = {},
): StitchResult {
  if (segments.length === 0) throw new Error('拼接分段列表不能为空');
  const loaded = segments.map((seg) => {
    const parsed = parseStitchWav(fs.readFileSync(seg.wavPath));
    if (!parsed) throw new Error(`分段音频不是有效的 16-bit PCM WAV：${seg.wavPath}`);
    return { ...parsed, pauseAfterMs: Math.max(0, goRound(seg.pauseAfterMs ?? 0)) };
  });

  const { sampleRate, channels } = loaded[0];
  for (const item of loaded) {
    if (item.sampleRate !== sampleRate || item.channels !== channels) {
      throw new Error('分段音频的采样率或声道数不一致，无法直接无损拼接');
    }
  }

  const fadeMs = Math.max(0, opts.fadeMs ?? DefaultStitchFadeMs);
  const crossfadeMs = Math.max(0, opts.crossfadeMs ?? 0);
  const fadeFrames = goRound((fadeMs / 1000) * sampleRate);
  const crossfadeFrames = goRound((crossfadeMs / 1000) * sampleRate);

  // 先规划每段精确起始帧与总帧数。
  const starts: number[] = [];
  const overlaps: number[] = [];
  let cursor = 0;
  for (let i = 0; i < loaded.length; i++) {
    let overlap = 0;
    if (i > 0 && crossfadeFrames > 0 && loaded[i - 1].pauseAfterMs === 0) {
      overlap = Math.min(
        crossfadeFrames,
        Math.floor(loaded[i - 1].totalSamples * 0.25),
        Math.floor(loaded[i].totalSamples * 0.25),
      );
      cursor -= overlap;
    }
    overlaps.push(overlap);
    starts.push(cursor);
    cursor += loaded[i].totalSamples;
    if (i < loaded.length - 1 && loaded[i].pauseAfterMs > 0) {
      cursor += Math.max(1, goRound((loaded[i].pauseAfterMs / 1000) * sampleRate));
    }
  }

  const totalSamples = cursor;
  const out = new Int16Array(totalSamples * channels);

  for (let i = 0; i < loaded.length; i++) {
    const seg = loaded[i];
    const work = new Int16Array(seg.samples);
    const overlapIn = overlaps[i];
    const overlapOut = i + 1 < loaded.length ? overlaps[i + 1] : 0;
    const prevPaused = i > 0 && loaded[i - 1].pauseAfterMs > 0;
    const doFadeIn = overlapIn === 0 && (i > 0 || prevPaused);
    const doFadeOut = overlapOut === 0;
    applyFadeEdge(work, seg.totalSamples, channels, doFadeIn ? fadeFrames : 0, doFadeOut ? fadeFrames : 0);

    const startFrame = starts[i];
    for (let f = 0; f < seg.totalSamples; f++) {
      const dstBase = (startFrame + f) * channels;
      const srcBase = f * channels;
      if (f < overlapIn) {
        const t = overlapIn <= 1 ? 1 : f / (overlapIn - 1);
        const gainIn = 0.5 * (1 - Math.cos(Math.PI * t));
        const gainOut = 0.5 * (1 + Math.cos(Math.PI * t));
        for (let ch = 0; ch < channels; ch++) {
          out[dstBase + ch] = clampInt16(out[dstBase + ch] * gainOut + work[srcBase + ch] * gainIn);
        }
      } else {
        for (let ch = 0; ch < channels; ch++) {
          out[dstBase + ch] = work[srcBase + ch];
        }
      }
    }
  }

  atomicWrite(outputFile, encodePcm16Wav(sampleRate, channels, out), 0o644);
  return {
    sampleRate,
    channels,
    totalSamples,
    durationSeconds: roundMicro(totalSamples / sampleRate),
    segmentStartsSeconds: starts.map((s) => roundMicro(s / sampleRate)),
    segmentDurationsSeconds: loaded.map((s) => roundMicro(s.totalSamples / sampleRate)),
  };
}
