/**
 * 纯 Node 16-bit PCM WAV 解析、RMS 静音谷值扫描与无损按采样切分工具。
 *
 * 用于长配音（>45s）在无外部依赖前提下按静音边界切分为 15–28s 短块，
 * 避免单次 FunASR 长音频对齐产生累积漂移与音节腰斩。
 */
import fs from 'node:fs';
import { atomicWrite } from '../fsutil';
import { goRound } from '../gofmt';

export interface Pcm16WavInfo {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  dataOffset: number;
  dataSize: number;
  totalSamples: number;
  blockAlign: number;
}

export interface AudioChunkSlice {
  index: number;
  startSample: number;
  endSample: number;
  sampleRate: number;
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
  speechSeconds: number;
  splitSilenceMs: number;
}

export interface SilenceSplitOptions {
  targetSeconds?: number;
  minSeconds?: number;
  maxSeconds?: number;
  silenceBelowPeakDb?: number;
  minSilenceMs?: number;
  frameMs?: number;
}

export interface RmsFramesResult {
  rmsDb: Float32Array;
  frameSamples: number;
  peakDb: number;
}

const MIN_QUIET_FLOOR_DB = -60;
const SILENCE_FLOOR_DB = -120;
const DEFAULT_TARGET_SECONDS = 22;
const DEFAULT_SILENCE_BELOW_PEAK_DB = 35;
const DEFAULT_MIN_SILENCE_MS = 80;
const DEFAULT_FRAME_MS = 10;

const roundMicro = (seconds: number): number => goRound(seconds * 1_000_000) / 1_000_000;
const roundTenth = (value: number): number => goRound(value * 10) / 10;

function parseLayout(
  totalSize: number,
  readAt: (offset: number, length: number) => Buffer | null,
): Pcm16WavInfo | null {
  if (totalSize < 44) return null;
  const header = readAt(0, 12);
  if (!header || header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WAVE') return null;

  let offset = 12;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= totalSize) {
    const chunkHead = readAt(offset, 8);
    if (!chunkHead) break;
    const id = chunkHead.toString('ascii', 0, 4);
    const size = chunkHead.readUInt32LE(4);
    const body = offset + 8;
    if (id === 'fmt ' && size >= 16 && body + 16 <= totalSize) {
      const fmt = readAt(body, 16);
      if (!fmt) break;
      audioFormat = fmt.readUInt16LE(0);
      channels = fmt.readUInt16LE(2);
      sampleRate = fmt.readUInt32LE(4);
      bitsPerSample = fmt.readUInt16LE(14);
    } else if (id === 'data') {
      dataOffset = body;
      dataSize = Math.min(size, Math.max(0, totalSize - body));
      if (audioFormat !== 0) break;
    }
    const next = body + size + (size & 1);
    if (next <= offset) break;
    offset = next;
  }

  if (
    audioFormat !== 1 ||
    bitsPerSample !== 16 ||
    channels < 1 ||
    sampleRate < 8000 ||
    dataOffset < 0 ||
    dataSize <= 0
  ) {
    return null;
  }
  const blockAlign = channels * 2;
  const totalSamples = Math.floor(dataSize / blockAlign);
  if (totalSamples <= 0) return null;
  return {
    sampleRate,
    channels,
    bitsPerSample,
    dataOffset,
    dataSize: totalSamples * blockAlign,
    totalSamples,
    blockAlign,
  };
}

/** 解析内存中的 RIFF/WAVE 16-bit PCM 布局；非 PCM16 或格式非法返回 null。 */
export function parsePcm16Wav(buf: Buffer): Pcm16WavInfo | null {
  return parseLayout(buf.length, (offset, length) =>
    offset + length <= buf.length ? buf.subarray(offset, offset + length) : null,
  );
}

/** 仅读取头部元数据检查文件是否为有效 16-bit PCM WAV；非 WAV 或不可读返回 null。 */
export function readPcm16WavHeader(file: string): Pcm16WavInfo | null {
  let fd = -1;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size < 44) return null;
    fd = fs.openSync(file, 'r');
    return parseLayout(stat.size, (offset, length) => {
      const target = Buffer.alloc(length);
      return fs.readSync(fd, target, 0, length, offset) === length ? target : null;
    });
  } catch {
    return null;
  } finally {
    if (fd >= 0) fs.closeSync(fd);
  }
}

/** 计算逐帧（默认 10ms）跨声道平均 RMS 电平（dBFS）。 */
export function computeRmsFrames(buf: Buffer, info: Pcm16WavInfo, frameMs = DEFAULT_FRAME_MS): RmsFramesResult {
  const frameSamples = Math.max(1, goRound((info.sampleRate * frameMs) / 1000));
  const frameCount = Math.ceil(info.totalSamples / frameSamples);
  const rmsDb = new Float32Array(frameCount);
  let peakDb = SILENCE_FLOOR_DB;
  for (let f = 0; f < frameCount; f++) {
    const start = f * frameSamples;
    const end = Math.min(info.totalSamples, start + frameSamples);
    const count = end - start;
    if (count <= 0) {
      rmsDb[f] = SILENCE_FLOOR_DB;
      continue;
    }
    let sumSq = 0;
    for (let s = start; s < end; s++) {
      const base = info.dataOffset + s * info.blockAlign;
      for (let ch = 0; ch < info.channels; ch++) {
        const v = buf.readInt16LE(base + ch * 2) / 32768;
        sumSq += v * v;
      }
    }
    const db = Math.max(SILENCE_FLOOR_DB, 20 * Math.log10(Math.max(Math.sqrt(sumSq / (count * info.channels)), 1e-6)));
    rmsDb[f] = db;
    if (db > peakDb) peakDb = db;
  }
  return { rmsDb, frameSamples, peakDb };
}

function countSpeechSeconds(
  rmsDb: Float32Array,
  frameSamples: number,
  sampleRate: number,
  startSample: number,
  endSample: number,
  thresholdDb: number,
): number {
  const fStart = Math.floor(startSample / frameSamples);
  const fEnd = Math.min(rmsDb.length, Math.ceil(endSample / frameSamples));
  let activeSamples = 0;
  for (let f = fStart; f < fEnd; f++) {
    if (rmsDb[f] <= thresholdDb) continue;
    const s0 = Math.max(startSample, f * frameSamples);
    const s1 = Math.min(endSample, (f + 1) * frameSamples);
    if (s1 > s0) activeSamples += s1 - s0;
  }
  return roundMicro(activeSamples / sampleRate);
}

interface QuietRun {
  startFrame: number;
  endFrame: number;
  lengthMs: number;
  meanDb: number;
}

function pickSplitSample(
  rmsDb: Float32Array,
  frameSamples: number,
  info: Pcm16WavInfo,
  winStartSample: number,
  winEndSample: number,
  targetSample: number,
  thresholdDb: number,
  minSilenceMs: number,
): { sample: number; silenceMs: number } {
  const fStart = Math.max(0, Math.floor(winStartSample / frameSamples));
  const fEnd = Math.min(rmsDb.length, Math.ceil(winEndSample / frameSamples));
  const frameDurationMs = (frameSamples * 1000) / info.sampleRate;
  const runs: QuietRun[] = [];
  let runStart = -1;
  let dbSum = 0;
  const flushRun = (end: number) => {
    const len = end - runStart;
    const lengthMs = len * frameDurationMs;
    if (lengthMs >= minSilenceMs) runs.push({ startFrame: runStart, endFrame: end, lengthMs, meanDb: dbSum / len });
    runStart = -1;
  };
  for (let f = fStart; f < fEnd; f++) {
    if (rmsDb[f] <= thresholdDb) {
      if (runStart < 0) {
        runStart = f;
        dbSum = 0;
      }
      dbSum += rmsDb[f];
    } else if (runStart >= 0) flushRun(f);
  }
  if (runStart >= 0) flushRun(fEnd);

  if (runs.length > 0) {
    const winSpan = Math.max(info.sampleRate, winEndSample - winStartSample);
    let bestRun = runs[0];
    let bestScore = -Infinity;
    for (const run of runs) {
      const midSample = ((run.startFrame + run.endFrame) / 2) * frameSamples;
      const distPenalty = Math.abs(midSample - targetSample) / winSpan;
      const silenceBonus = Math.min(run.lengthMs, 600) / 300;
      const depthBonus = Math.max(0, Math.min(30, thresholdDb - run.meanDb)) / 30;
      const score = silenceBonus + depthBonus * 0.5 - distPenalty * 1.2;
      if (score > bestScore) {
        bestScore = score;
        bestRun = run;
      }
    }
    const mid = (bestRun.startFrame + bestRun.endFrame) / 2;
    const margin = Math.max(1, Math.floor((bestRun.endFrame - bestRun.startFrame) * 0.25));
    const innerStart = Math.min(bestRun.endFrame - 1, bestRun.startFrame + margin);
    const innerEnd = Math.max(innerStart + 1, bestRun.endFrame - margin);
    let pickFrame = Math.floor(mid);
    let pickMetric = Infinity;
    for (let f = innerStart; f < innerEnd; f++) {
      const metric = rmsDb[f] + Math.abs(f + 0.5 - mid) * 0.05;
      if (metric < pickMetric) {
        pickMetric = metric;
        pickFrame = f;
      }
    }
    const rawSample = goRound((pickFrame + 0.5) * frameSamples);
    return {
      sample: Math.max(winStartSample, Math.min(winEndSample, rawSample)),
      silenceMs: roundTenth(bestRun.lengthMs),
    };
  }

  // 无足够长的静音谷值时，在搜索窗口内选 3 帧（约 30ms）平滑 RMS 最低点。
  let bestFrame = Math.min(rmsDb.length - 1, Math.max(0, Math.floor(targetSample / frameSamples)));
  let bestSmooth = Infinity;
  for (let f = fStart; f < fEnd; f++) {
    const smooth = (rmsDb[Math.max(fStart, f - 1)] + rmsDb[f] + rmsDb[Math.min(fEnd - 1, f + 1)]) / 3;
    if (smooth < bestSmooth) {
      bestSmooth = smooth;
      bestFrame = f;
    }
  }
  const rawSample = goRound((bestFrame + 0.5) * frameSamples);
  return { sample: Math.max(winStartSample, Math.min(winEndSample, rawSample)), silenceMs: 0 };
}

/** 在 15–28s（围绕 targetSeconds=22s）窗口内寻找静音切分点，返回连续无损采样切片列表。 */
export function findQuietSplitPoints(
  buf: Buffer,
  info: Pcm16WavInfo,
  opts: SilenceSplitOptions = {},
): AudioChunkSlice[] {
  const targetSeconds = opts.targetSeconds ?? DEFAULT_TARGET_SECONDS;
  const minSeconds = opts.minSeconds ?? Math.max(5, Math.min(15, goRound(targetSeconds * 0.68)));
  const maxSeconds = opts.maxSeconds ?? Math.max(targetSeconds + 4, goRound(targetSeconds * 1.27));
  const thresholdBelow = opts.silenceBelowPeakDb ?? DEFAULT_SILENCE_BELOW_PEAK_DB;
  const minSilenceMs = opts.minSilenceMs ?? DEFAULT_MIN_SILENCE_MS;
  const { rmsDb, frameSamples, peakDb } = computeRmsFrames(buf, info, opts.frameMs ?? DEFAULT_FRAME_MS);
  const thresholdDb = Math.max(MIN_QUIET_FLOOR_DB, peakDb - thresholdBelow);

  const minSamples = Math.max(1, goRound(minSeconds * info.sampleRate));
  const targetSamples = Math.max(minSamples, goRound(targetSeconds * info.sampleRate));
  const maxSamples = Math.max(targetSamples, goRound(maxSeconds * info.sampleRate));
  const tailGuard = Math.min(minSamples, goRound(3 * info.sampleRate));
  const slices: AudioChunkSlice[] = [];
  let cursor = 0;

  while (cursor < info.totalSamples) {
    const remaining = info.totalSamples - cursor;
    let endSample = info.totalSamples;
    let silenceMs = 0;
    if (remaining > maxSamples && remaining > minSamples + tailGuard) {
      const winStart = cursor + minSamples;
      const winEnd = Math.min(info.totalSamples - tailGuard, cursor + maxSamples);
      const target = Math.min(winEnd, Math.max(winStart, cursor + targetSamples));
      const picked = pickSplitSample(rmsDb, frameSamples, info, winStart, winEnd, target, thresholdDb, minSilenceMs);
      endSample = Math.max(cursor + 1, Math.min(info.totalSamples, picked.sample));
      silenceMs = picked.silenceMs;
    }
    slices.push({
      index: slices.length,
      startSample: cursor,
      endSample,
      sampleRate: info.sampleRate,
      startSeconds: roundMicro(cursor / info.sampleRate),
      endSeconds: roundMicro(endSample / info.sampleRate),
      durationSeconds: roundMicro((endSample - cursor) / info.sampleRate),
      speechSeconds: countSpeechSeconds(rmsDb, frameSamples, info.sampleRate, cursor, endSample, thresholdDb),
      splitSilenceMs: silenceMs,
    });
    cursor = endSample;
  }
  return slices;
}

/** 按采样范围 [startSample, endSample) 无损切出标准 44 字节头 16-bit PCM WAV Buffer。 */
export function slicePcm16Wav(buf: Buffer, info: Pcm16WavInfo, startSample: number, endSample: number): Buffer {
  const s0 = Math.max(0, Math.min(info.totalSamples, Math.trunc(startSample)));
  const s1 = Math.max(s0, Math.min(info.totalSamples, Math.trunc(endSample)));
  const byteStart = info.dataOffset + s0 * info.blockAlign;
  const byteLen = (s1 - s0) * info.blockAlign;
  const out = Buffer.allocUnsafe(44 + byteLen);
  out.write('RIFF', 0, 'ascii');
  out.writeUInt32LE(36 + byteLen, 4);
  out.write('WAVE', 8, 'ascii');
  out.write('fmt ', 12, 'ascii');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(info.channels, 22);
  out.writeUInt32LE(info.sampleRate, 24);
  out.writeUInt32LE(info.sampleRate * info.blockAlign, 28);
  out.writeUInt16LE(info.blockAlign, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'ascii');
  out.writeUInt32LE(byteLen, 40);
  if (byteLen > 0) buf.copy(out, 44, byteStart, byteStart + byteLen);
  return out;
}

/** 将采样切片原子写入目标 WAV 文件。 */
export function writePcm16WavSlice(
  buf: Buffer,
  info: Pcm16WavInfo,
  startSample: number,
  endSample: number,
  dest: string,
): void {
  atomicWrite(dest, slicePcm16Wav(buf, info, startSample, endSample), 0o644);
}
