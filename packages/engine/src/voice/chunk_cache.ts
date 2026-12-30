/**
 * 长文稿句/段切分、内容寻址逐块 WAV 缓存（SHA-256 + 原子写）与按块续传/重合成索引解析。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import { type AppliedPronunciation, applyPronunciation, type PronunciationDictionary } from './pronunciation';
import type { TailInspection } from './tail';

export const DefaultBreezeMaxChunkChars = 180;
export const DefaultChunkCacheRelDir = '.onset/cache/voice-chunks';

export interface SynthesisChunk {
  /** 1-based 分块编号，供断点续传报告与 --re-synth-chunk 精确定位。 */
  index: number;
  displayText: string;
  spokenText: string;
  pauseAfterMs: number;
  kind?: 'paragraph' | 'chapter';
  applied: AppliedPronunciation[];
}

export interface PlanChunksOptions {
  paragraphPauseMs: number;
  chapterPauseMs: number;
  ssml: boolean;
  /** 0 表示关闭段内按句切分；Breeze 默认 DefaultBreezeMaxChunkChars。 */
  maxChunkChars?: number;
  dict?: PronunciationDictionary | null;
}

export interface ChunkCacheKeyInput {
  provider: string;
  model: string;
  voice: string;
  refAudioSha256?: string;
  refText?: string;
  spokenText: string;
  speed?: number;
  instruction?: string;
  pronunciation?: string[];
  ssml?: boolean;
  targetSampleRate?: number;
  targetChannels?: number;
  fadeMs?: number;
}

export interface CachedChunkMeta {
  schema: 1;
  key: string;
  wav_sha256: string;
  duration_seconds: number;
  tail?: TailInspection;
  alignment?: { text: string; start: number; end: number }[];
  created_at: string;
}

export interface CachedChunkHit {
  wavPath: string;
  meta: CachedChunkMeta;
}

const CLOSERS = '”’」』）)】》"\'';

/** 腾讯上限按字符保守处理，优先在标点后切，绝不删掉或重复任何字符。 */
export function tencentParts(text: string): string[] {
  const chars = [...text];
  const parts: string[] = [];
  for (let at = 0; at < chars.length; ) {
    let end = Math.min(at + 150, chars.length);
    if (end < chars.length) {
      for (let i = end - 1; i > at; i--) {
        if (/[。！？!?；;，,\n]/u.test(chars[i])) {
          end = i + 1;
          break;
        }
      }
    }
    parts.push(chars.slice(at, end).join(''));
    at = end;
  }
  return parts;
}

function splitBySeparators(text: string, chars: string, keepClosing: boolean): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (!chars.includes(text[i])) continue;
    let end = i + 1;
    if (keepClosing) {
      while (end < text.length && CLOSERS.includes(text[end])) end++;
    }
    out.push(text.slice(start, end));
    start = end;
    i = end - 1;
  }
  if (start < text.length) out.push(text.slice(start));
  return out.length > 0 ? out : [text];
}

function splitAtomToMax(atom: string, maxChars: number): string[] {
  if ([...atom].length <= maxChars) return [atom];
  const clauses = splitBySeparators(atom, '，、,：:', true);
  const parts: string[] = [];
  let current = '';
  const pushHard = (chunk: string) => {
    const chars = [...chunk];
    for (let i = 0; i < chars.length; i += maxChars) {
      parts.push(chars.slice(i, i + maxChars).join(''));
    }
  };
  for (const clause of clauses) {
    if ([...clause].length > maxChars) {
      if (current) {
        parts.push(current);
        current = '';
      }
      const ws = splitBySeparators(clause, ' \t', false);
      let wsBuf = '';
      for (const piece of ws) {
        if ([...piece].length > maxChars) {
          if (wsBuf) {
            parts.push(wsBuf);
            wsBuf = '';
          }
          pushHard(piece);
        } else if ([...wsBuf].length + [...piece].length > maxChars && wsBuf) {
          parts.push(wsBuf);
          wsBuf = piece;
        } else {
          wsBuf += piece;
        }
      }
      if (wsBuf) current = wsBuf;
      continue;
    }
    if ([...current].length + [...clause].length > maxChars && current) {
      parts.push(current);
      current = clause;
    } else {
      current += clause;
    }
  }
  if (current) parts.push(current);
  return parts;
}

/** 按句末标点、逗号/冒号、空白、硬字符上限无损切分超长段落（拼接严格等于原文）。 */
export function splitLongSentenceParts(text: string, maxChars: number): string[] {
  if (maxChars <= 0 || [...text].length <= maxChars) return [text];
  const sentences = splitBySeparators(text, '。！？!?；;', true);
  const out: string[] = [];
  let current = '';
  for (const sentence of sentences) {
    if ([...sentence].length > maxChars) {
      if (current) {
        out.push(current);
        current = '';
      }
      out.push(...splitAtomToMax(sentence, maxChars));
      continue;
    }
    if ([...current].length + [...sentence].length > maxChars && current) {
      out.push(current);
      current = sentence;
    } else {
      current += sentence;
    }
  }
  if (current) out.push(current);
  return out;
}

function splitParagraphSubParts(providerId: string, text: string, maxChunkChars: number): string[] {
  if (providerId === 'tencent') {
    const capped = maxChunkChars > 0 ? Math.min(150, maxChunkChars) : 150;
    return capped === 150 ? tencentParts(text) : splitLongSentenceParts(text, capped);
  }
  if (maxChunkChars > 0) return splitLongSentenceParts(text, maxChunkChars);
  return [text];
}

/** 规划合成切片并注入发音词典（仅改 spokenText，displayText 保持原文）。 */
export function planSynthesisChunks(providerId: string, text: string, opts: PlanChunksOptions): SynthesisChunk[] {
  const effectiveMaxChars =
    opts.maxChunkChars !== undefined ? opts.maxChunkChars : providerId === 'breeze' ? DefaultBreezeMaxChunkChars : 0;

  const rawChunks: { text: string; pauseAfterMs: number; kind?: 'paragraph' | 'chapter' }[] = [];
  const shouldSplitParagraphs =
    !opts.ssml &&
    (opts.paragraphPauseMs > 0 ||
      opts.chapterPauseMs > 0 ||
      (effectiveMaxChars > 0 && [...text].length > effectiveMaxChars && text.includes('\n')));

  if (shouldSplitParagraphs) {
    const lines = text.replaceAll('\r\n', '\n').split('\n');
    const paragraphs: { text: string; afterBlank: boolean }[] = [];
    let sawBlank = false;
    for (const raw of lines) {
      const trimmed = raw.trim();
      if (trimmed === '') {
        if (paragraphs.length > 0) sawBlank = true;
        continue;
      }
      paragraphs.push({ text: trimmed, afterBlank: paragraphs.length > 0 && sawBlank });
      sawBlank = false;
    }
    if (paragraphs.length > 1) {
      paragraphs.forEach((para, idx) => {
        const next = paragraphs[idx + 1];
        const boundaryKind = next ? (next.afterBlank ? 'chapter' : 'paragraph') : undefined;
        const boundaryPause =
          boundaryKind === 'chapter' ? opts.chapterPauseMs : boundaryKind === 'paragraph' ? opts.paragraphPauseMs : 0;
        const sub = splitParagraphSubParts(providerId, para.text, opts.ssml ? 0 : effectiveMaxChars);
        sub.forEach((part, subIdx) => {
          const isLastSub = subIdx === sub.length - 1;
          rawChunks.push({
            text: part,
            pauseAfterMs: isLastSub ? boundaryPause : 0,
            ...(isLastSub && boundaryPause > 0 && boundaryKind ? { kind: boundaryKind } : {}),
          });
        });
      });
    }
  }

  if (rawChunks.length === 0) {
    const parts = opts.ssml
      ? [text]
      : providerId === 'tencent'
        ? tencentParts(text)
        : effectiveMaxChars > 0
          ? splitLongSentenceParts(text, effectiveMaxChars)
          : [text];
    for (const part of parts) rawChunks.push({ text: part, pauseAfterMs: 0 });
  }

  return rawChunks.map((chunk, idx) => {
    const mapped = applyPronunciation(chunk.text, opts.dict);
    return {
      index: idx + 1,
      displayText: mapped.displayText,
      spokenText: mapped.spokenText,
      pauseAfterMs: chunk.pauseAfterMs,
      ...(chunk.kind ? { kind: chunk.kind } : {}),
      applied: mapped.applied,
    };
  });
}

export function sha256File(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** 计算内容寻址分块缓存键（SHA-256 over 规范 JSON）。 */
export function computeChunkCacheKey(input: ChunkCacheKeyInput): string {
  const payload = {
    schema: 1,
    provider: input.provider,
    model: input.model,
    voice: input.voice,
    ref_audio_sha256: input.refAudioSha256 ?? '',
    ref_text: input.refText ?? '',
    spoken_text: input.spokenText,
    speed: input.speed ?? null,
    instruction: input.instruction ?? '',
    pronunciation: input.pronunciation ?? [],
    ssml: input.ssml === true,
    target_sample_rate: input.targetSampleRate ?? 48000,
    target_channels: input.targetChannels ?? 2,
    fade_ms: input.fadeMs ?? 18,
  };
  return crypto.createHash('sha256').update(marshalIndent(payload)).digest('hex');
}

/** 校验并读取缓存分块；元数据或 WAV SHA-256 不一致则返回 null（自动触发重合成）。 */
export function readCachedChunk(cacheDir: string, key: string): CachedChunkHit | null {
  const wavPath = path.join(cacheDir, `${key}.wav`);
  const metaPath = path.join(cacheDir, `${key}.json`);
  try {
    if (!fs.statSync(wavPath).isFile() || !fs.statSync(metaPath).isFile()) return null;
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as CachedChunkMeta;
    if (
      meta.schema !== 1 ||
      meta.key !== key ||
      typeof meta.wav_sha256 !== 'string' ||
      typeof meta.duration_seconds !== 'number' ||
      !Number.isFinite(meta.duration_seconds) ||
      meta.duration_seconds <= 0
    ) {
      return null;
    }
    if (sha256File(wavPath) !== meta.wav_sha256) return null;
    return { wavPath, meta };
  } catch {
    return null;
  }
}

/** 原子写入分块缓存：先原子落盘 WAV，再原子落盘 JSON 元数据，防止中断产生半成品。 */
export function writeCachedChunk(
  cacheDir: string,
  key: string,
  wavFile: string,
  meta: {
    duration_seconds: number;
    tail?: TailInspection;
    alignment?: { text: string; start: number; end: number }[];
  },
): CachedChunkMeta {
  const wavBytes = fs.readFileSync(wavFile);
  const wavSha = crypto.createHash('sha256').update(wavBytes).digest('hex');
  const fullMeta: CachedChunkMeta = {
    schema: 1,
    key,
    wav_sha256: wavSha,
    duration_seconds: meta.duration_seconds,
    ...(meta.tail ? { tail: meta.tail } : {}),
    ...(meta.alignment ? { alignment: meta.alignment } : {}),
    created_at: new Date().toISOString(),
  };
  atomicWrite(path.join(cacheDir, `${key}.wav`), wavBytes, 0o644);
  atomicWrite(path.join(cacheDir, `${key}.json`), marshalIndent(fullMeta) + '\n', 0o644);
  return fullMeta;
}

/** 解析 1-based 分块编号选择（支持 "3"、"3,5" 或 ["2", "4"]）。 */
export function parseChunkIndexSelection(raw: readonly (string | number)[] | undefined): Set<number> {
  const selected = new Set<number>();
  if (!raw || raw.length === 0) return selected;
  for (const item of raw) {
    const parts = typeof item === 'number' ? [String(item)] : item.split(/[,\s]+/).filter(Boolean);
    for (const part of parts) {
      if (!/^\d+$/.test(part)) throw new Error(`无效的分块编号「${part}」：必须是正整数（从 1 开始）`);
      const value = Number(part);
      if (!Number.isSafeInteger(value) || value < 1) {
        throw new Error(`无效的分块编号「${part}」：必须是 >= 1 的整数`);
      }
      selected.add(value);
    }
  }
  return selected;
}
