/**
 * 长音频自动分段对齐规划与精确采样偏移合并。
 *
 * - 当音频超过阈值（默认 45s）且没有匹配的 TTS 段落报告时，按 PCM16 静音谷值切块（目标 22s，15–28s）。
 * - 逐块对齐后按 startSample / sampleRate 精确平移合并，边界去重并保证单调不重叠。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { goRound } from '../gofmt';
import { applyPronunciationToScript, type PronunciationRuleLike } from './pronunciation_script';
import { isCJK, tokenize } from './token';
import { type AudioChunkSlice, findQuietSplitPoints, parsePcm16Wav, type SilenceSplitOptions } from './wav_pcm';

export { applyPronunciationToScript, type PronunciationRuleLike };

export const DefaultChunkTriggerSeconds = 45;
export const DefaultChunkTargetSeconds = 22;
export const DefaultChunkMinSeconds = 15;
export const DefaultChunkMaxSeconds = 28;

export type ChunkMode = 'auto' | 'on' | 'off';

export interface PlannedAlignChunk {
  index: number;
  startSample: number;
  endSample: number;
  sampleRate: number;
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
  speechSeconds: number;
  splitSilenceMs: number;
  text: string;
}

export interface ChunkedAlignPlan {
  source: 'pcm-silence';
  sampleRate: number;
  totalSamples: number;
  durationSeconds: number;
  chunks: PlannedAlignChunk[];
}

export interface PlanSilenceChunksOptions extends SilenceSplitOptions {
  mode?: ChunkMode;
  triggerSeconds?: number;
  /** 非 PCM16 WAV 时用于解码到临时 16kHz PCM16 WAV 的回调（由上层 mediaprobe.Toolchain 提供）。 */
  decodeToWav?: (source: string, destWav: string) => Promise<void>;
}

export interface ChunkAlignItem {
  text: string;
  start: number;
  end: number;
}

export interface ChunkAlignInput {
  chunkIndex: number;
  startSample: number;
  endSample: number;
  sampleRate: number;
  items: readonly ChunkAlignItem[];
}

export interface MergedAlignItem {
  text: string;
  start: number;
  end: number;
}

export interface MergeChunkAlignResult {
  items: MergedAlignItem[];
  chunks: number;
  deduplicated: number;
  clamped: number;
}

const roundMs = (seconds: number): number => goRound(seconds * 1000) / 1000;
const roundMicro = (seconds: number): number => goRound(seconds * 1_000_000) / 1_000_000;
const BOUNDARY_DEDUP_WINDOW_SEC = 0.08;
const CLOSERS = '”’」』）)】》"\'';

/** 判断给定时长与模式是否触发自动分段对齐。 */
export function shouldAutoChunk(
  durationSeconds: number,
  mode: ChunkMode,
  targetSeconds = DefaultChunkTargetSeconds,
  triggerSeconds = DefaultChunkTriggerSeconds,
): boolean {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return false;
  if (mode === 'off') return false;
  if (mode === 'on') return durationSeconds > Math.max(5, Math.min(targetSeconds, DefaultChunkMinSeconds));
  return durationSeconds > triggerSeconds;
}

function segmentWeight(text: string): number {
  let weight = 0;
  for (const tok of tokenize(text)) {
    const first = tok.text.codePointAt(0);
    if (first !== undefined && isCJK(first)) weight += 1.0;
    else weight += Math.max(1.2, Math.min(4.0, tok.norm.length * 0.45));
  }
  const trimmed = text.trim();
  if (/[。！？!?；;][”’」』）)】》"']*$/u.test(trimmed)) weight += 1.2;
  else if (/[，、,：:][”’」』）)】》"']*$/u.test(trimmed)) weight += 0.5;
  return Math.max(0.5, weight);
}

function splitAtPunctuation(text: string, chars: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (!chars.includes(text[i])) continue;
    let end = i + 1;
    while (end < text.length && CLOSERS.includes(text[end])) end++;
    const seg = text.slice(start, end).trim();
    if (seg) out.push(seg);
    start = end;
    i = end - 1;
  }
  const tail = text.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

function splitTextSegments(scriptText: string): string[] {
  const rawParagraphs = scriptText
    .replaceAll('\r\n', '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const segs: string[] = [];
  for (const para of rawParagraphs) {
    for (const sentence of splitAtPunctuation(para, '。！？!?；;')) {
      if (tokenize(sentence).length > 25) {
        const clauses = splitAtPunctuation(sentence, '，、,：:');
        if (clauses.length > 1) {
          segs.push(...clauses);
          continue;
        }
      }
      segs.push(sentence);
    }
  }
  const nonEmpty = segs.filter((s) => tokenize(s).length > 0);
  return nonEmpty.length > 0 ? nonEmpty : rawParagraphs;
}

function mergeSlicesToCount(slices: readonly AudioChunkSlice[], maxCount: number): AudioChunkSlice[] {
  const out = slices.map((s) => ({ ...s }));
  while (out.length > maxCount && out.length > 1) {
    let mergeIdx = 0;
    let weakest = Infinity;
    for (let i = 0; i < out.length - 1; i++) {
      if (out[i].splitSilenceMs < weakest) {
        weakest = out[i].splitSilenceMs;
        mergeIdx = i;
      }
    }
    const left = out[mergeIdx];
    const right = out[mergeIdx + 1];
    out.splice(mergeIdx, 2, {
      index: mergeIdx,
      startSample: left.startSample,
      endSample: right.endSample,
      sampleRate: left.sampleRate,
      startSeconds: left.startSeconds,
      endSeconds: right.endSeconds,
      durationSeconds: roundMicro((right.endSample - left.startSample) / left.sampleRate),
      speechSeconds: roundMicro(left.speechSeconds + right.speechSeconds),
      splitSilenceMs: right.splitSilenceMs,
    });
  }
  return out.map((s, idx) => ({ ...s, index: idx }));
}

function splitSingleTokenBlock(text: string, count: number): string[] {
  const tokens = tokenize(text);
  if (tokens.length < count) return [text.trim()];
  const out: string[] = [];
  let cursor = 0;
  for (let i = 0; i < count; i++) {
    const remaining = count - i;
    const take =
      i === count - 1 ? tokens.length - cursor : Math.max(1, Math.round((tokens.length - cursor) / remaining));
    out.push(
      tokens
        .slice(cursor, cursor + take)
        .map((t) => t.text)
        .join(' '),
    );
    cursor += take;
  }
  return out;
}

/** 按累积有效发声时长占比，将终稿句子/从句无损分配给静音切分出的音频切片。 */
export function partitionTextForChunks(
  scriptText: string,
  slices: readonly AudioChunkSlice[],
): { slices: AudioChunkSlice[]; texts: string[] } {
  if (slices.length === 0) return { slices: [], texts: [] };
  let segs = splitTextSegments(scriptText);
  if (segs.length === 0) return { slices: [], texts: [] };
  if (segs.length === 1 && slices.length > 1) {
    const fallback = splitSingleTokenBlock(segs[0], slices.length);
    if (fallback.length === slices.length) segs = fallback;
  }
  const activeSlices =
    segs.length < slices.length ? mergeSlicesToCount(slices, segs.length) : slices.map((s) => ({ ...s }));
  const chunkCount = activeSlices.length;
  if (chunkCount === 1) return { slices: activeSlices, texts: [segs.join('\n')] };

  const totalSpeech = activeSlices.reduce((acc, s) => acc + s.speechSeconds, 0);
  const audioMass = (s: AudioChunkSlice) => (totalSpeech > 0.1 ? s.speechSeconds : s.durationSeconds);
  const totalAudioMass = Math.max(
    1e-6,
    activeSlices.reduce((acc, s) => acc + audioMass(s), 0),
  );

  const segWeights = segs.map(segmentWeight);
  const totalTextWeight = Math.max(
    1e-6,
    segWeights.reduce((a, b) => a + b, 0),
  );
  const cumText: number[] = [];
  let accW = 0;
  for (const w of segWeights) {
    accW += w;
    cumText.push(accW / totalTextWeight);
  }

  const texts: string[] = [];
  let segCursor = 0;
  let cumAudio = 0;
  for (let i = 0; i < chunkCount; i++) {
    cumAudio += audioMass(activeSlices[i]);
    if (i === chunkCount - 1) {
      texts.push(segs.slice(segCursor).join('\n'));
      break;
    }
    const targetFrac = cumAudio / totalAudioMass;
    const maxEnd = segs.length - (chunkCount - 1 - i);
    let bestEnd = segCursor + 1;
    let bestDiff = Infinity;
    for (let end = segCursor + 1; end <= maxEnd; end++) {
      const diff = Math.abs(cumText[end - 1] - targetFrac);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestEnd = end;
      }
    }
    texts.push(segs.slice(segCursor, bestEnd).join('\n'));
    segCursor = bestEnd;
  }
  return { slices: activeSlices, texts };
}

/** 扫描 WAV PCM 静音谷值并规划分段对齐计划；非 PCM WAV 时支持经 decodeToWav 回退解码。 */
export async function planSilenceChunks(
  audioPath: string,
  scriptText: string,
  opts: PlanSilenceChunksOptions = {},
): Promise<ChunkedAlignPlan | null> {
  const mode = opts.mode ?? 'auto';
  if (mode === 'off') return null;

  let tempDir = '';
  try {
    let wavBuf = fs.readFileSync(audioPath);
    let info = parsePcm16Wav(wavBuf);
    if (!info && opts.decodeToWav) {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-align-wav-'));
      const tempWav = path.join(tempDir, 'decoded-16k.wav');
      await opts.decodeToWav(audioPath, tempWav);
      wavBuf = fs.readFileSync(tempWav);
      info = parsePcm16Wav(wavBuf);
    }
    if (!info) return null;

    const targetSeconds = opts.targetSeconds ?? DefaultChunkTargetSeconds;
    const triggerSeconds = opts.triggerSeconds ?? DefaultChunkTriggerSeconds;
    const durationSeconds = roundMicro(info.totalSamples / info.sampleRate);
    if (!shouldAutoChunk(durationSeconds, mode, targetSeconds, triggerSeconds)) return null;

    const rawSlices = findQuietSplitPoints(wavBuf, info, {
      targetSeconds,
      minSeconds: opts.minSeconds,
      maxSeconds: opts.maxSeconds,
      silenceBelowPeakDb: opts.silenceBelowPeakDb,
      minSilenceMs: opts.minSilenceMs,
      frameMs: opts.frameMs,
    });
    if (rawSlices.length < 2) return null;

    const { slices, texts } = partitionTextForChunks(scriptText, rawSlices);
    if (slices.length < 2) return null;

    return {
      source: 'pcm-silence',
      sampleRate: info.sampleRate,
      totalSamples: info.totalSamples,
      durationSeconds,
      chunks: slices.map((slice, idx) => ({ ...slice, index: idx, text: texts[idx] })),
    };
  } finally {
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

function normSingleToken(text: string): string {
  const toks = tokenize(text);
  return toks.length > 0 ? toks.map((t) => t.norm).join('') : text.trim().toLowerCase();
}

/** 按精确采样偏移 startSample / sampleRate 合并分块对齐结果，做边界去重与单调钳制。 */
export function mergeChunkAlignments(chunks: readonly ChunkAlignInput[]): MergeChunkAlignResult {
  const ordered = [...chunks].sort((a, b) => a.chunkIndex - b.chunkIndex);
  const items: MergedAlignItem[] = [];
  let deduplicated = 0;
  let clamped = 0;

  for (const chunk of ordered) {
    const offsetSec = chunk.startSample / chunk.sampleRate;
    const chunkEndSec = chunk.endSample / chunk.sampleRate;
    let isFirstInChunk = true;

    for (const raw of chunk.items) {
      let start = roundMs(Math.max(0, offsetSec + raw.start));
      let end = roundMs(Math.min(Math.max(chunkEndSec + 0.05, start), Math.max(start, offsetSec + raw.end)));

      const prev = items.at(-1);
      if (isFirstInChunk && prev) {
        const norm = normSingleToken(raw.text);
        if (
          norm !== '' &&
          norm === normSingleToken(prev.text) &&
          start <= prev.end &&
          prev.end - start <= BOUNDARY_DEDUP_WINDOW_SEC
        ) {
          deduplicated++;
          isFirstInChunk = false;
          continue;
        }
      }
      isFirstInChunk = false;

      if (prev && start < prev.end) {
        start = prev.end;
        if (end <= start) end = roundMs(start + 0.001);
        clamped++;
      } else if (end < start) {
        end = start;
      }
      items.push({ text: raw.text, start, end });
    }
  }
  return { items, chunks: ordered.length, deduplicated, clamped };
}
