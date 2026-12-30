/**
 * 合成后轻量级 ASR 专有名词抽查与单块重合成定位器：
 * 对照发音词典或指定专有名词表检查 ASR/对齐产物，标出疑似误读的
 * chunk_index、sentence_index 与时间戳，并给出单块重合成建议。
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadEvidence } from '../align';
import { goPathError, goRound } from '../gofmt';
import { readCues } from '../srt';
import type { PronunciationDictionary, PronunciationRule } from './pronunciation';

export interface VerifyChunkInput {
  chunk_index: number; // 1-based
  displayText: string;
  spokenText?: string;
  startSeconds: number;
  endSeconds: number;
}

export interface VerifyAsrItem {
  text: string;
  start: number;
  end: number;
}

export interface VerifyAlignIrregular {
  label: string;
  script?: string;
  heard?: string;
  line?: number;
  col?: number;
  start_ms: number;
  end_ms: number;
}

export interface PronunciationFlag {
  term: string;
  expected_spoken: string;
  chunk_index: number;
  sentence_index: number;
  start_seconds: number;
  end_seconds: number;
  reason: 'alignment_irregular' | 'term_missing_or_mismatched';
  observed_asr: string;
  suggestion: string;
}

export interface PronunciationVerifyReport {
  schema_version: 1;
  ok: boolean;
  checked_terms: string[];
  checked_occurrences: number;
  matched_occurrences: number;
  flagged_count: number;
  flagged_chunks: number[];
  flags: PronunciationFlag[];
}

export interface VerifyPronunciationOptions {
  chunks: readonly VerifyChunkInput[];
  asrItems?: readonly VerifyAsrItem[];
  alignIrregular?: readonly VerifyAlignIrregular[];
  dictionary?: PronunciationDictionary | null;
  terms?: readonly string[];
  windowPaddingSeconds?: number;
}

export interface LoadedAsrEvidence {
  items: VerifyAsrItem[];
  irregular: VerifyAlignIrregular[];
  source: string;
}

const roundMs = (value: number) => goRound(value * 1000) / 1000;
const compactNorm = (text: string): string => text.replace(/[\p{P}\p{Z}\s]+/gu, '').toLowerCase();

function splitSentences(text: string): string[] {
  const parts = text
    .split(/(?<=[。！？!?；;])\s*|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : text.trim() ? [text.trim()] : [];
}

/** 读取 ASR/对齐证据：支持规范 JSON、FunASR JSON、align-report.json 与 SRT。 */
export function loadAsrEvidence(file: string): LoadedAsrEvidence {
  if (path.extname(file).toLowerCase() === '.srt') {
    const cues = readCues(file);
    return {
      items: cues.map((c) => ({ text: c.text, start: c.start_seconds, end: c.end_seconds })),
      irregular: [],
      source: file,
    };
  }

  let body: string;
  try {
    body = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`无法读取 ASR/对齐证据：${goPathError('open', file, err)}`, { cause: err });
  }
  const parsed: unknown = JSON.parse(body);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.irregular)) {
      return {
        items: [],
        irregular: obj.irregular as VerifyAlignIrregular[],
        source: file,
      };
    }
  }
  const items = loadEvidence(file);
  return {
    items: items.map((item) => ({ text: item.text, start: item.start, end: item.end })),
    irregular: [],
    source: file,
  };
}

/** 解析 *.tts/report.json 的 segments 为带 1-based 编号的校验分块列表。 */
export function loadSynthesisReportChunks(reportFile: string): VerifyChunkInput[] {
  let body: string;
  try {
    body = fs.readFileSync(reportFile, 'utf8');
  } catch (err) {
    throw new Error(`无法读取配音报告：${goPathError('open', reportFile, err)}`, { cause: err });
  }
  const parsed = JSON.parse(body) as { segments?: unknown };
  if (!Array.isArray(parsed.segments) || parsed.segments.length === 0) {
    throw new Error(`配音报告不包含有效 segments：${reportFile}`);
  }
  return parsed.segments.map((raw, idx) => {
    const seg = raw as Record<string, unknown>;
    const displayText = typeof seg.text === 'string' ? seg.text : '';
    const spokenText = typeof seg.spoken_text === 'string' ? seg.spoken_text : undefined;
    const startSeconds = typeof seg.start_seconds === 'number' ? seg.start_seconds : 0;
    const duration = typeof seg.duration_seconds === 'number' ? seg.duration_seconds : 0;
    return {
      chunk_index: idx + 1,
      displayText,
      ...(spokenText ? { spokenText } : {}),
      startSeconds: roundMs(startSeconds),
      endSeconds: roundMs(startSeconds + Math.max(0, duration)),
    };
  });
}

function isAsciiAlnum(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isAsciiWordChar(ch: string | undefined): boolean {
  return isAsciiAlnum(ch) || ch === '_';
}

function containsTerm(text: string, term: string, caseSensitive: boolean, wordBoundary: boolean): boolean {
  if (!term) return false;
  const hay = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? term : term.toLowerCase();
  let from = 0;
  while (from <= hay.length - needle.length) {
    const idx = hay.indexOf(needle, from);
    if (idx < 0) return false;
    if (wordBoundary) {
      const prev = idx > 0 ? hay[idx - 1] : undefined;
      const next = idx + needle.length < hay.length ? hay[idx + needle.length] : undefined;
      if (isAsciiWordChar(prev) || isAsciiWordChar(next)) {
        from = idx + 1;
        continue;
      }
    }
    return true;
  }
  return false;
}

function buildWatchList(opts: VerifyPronunciationOptions): PronunciationRule[] {
  const seen = new Set<string>();
  const out: PronunciationRule[] = [];
  const push = (rule: PronunciationRule) => {
    const key = `${rule.display.toLowerCase()}\0${rule.spoken.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(rule);
  };
  for (const entry of opts.dictionary?.entries ?? []) {
    if (entry.display.trim()) push(entry);
  }
  for (const term of opts.terms ?? []) {
    const clean = term.trim();
    if (clean) push({ display: clean, spoken: clean });
  }
  if (out.length === 0) {
    const autoPattern = /\b[A-Za-z][A-Za-z0-9.+-]*\d[A-Za-z0-9.+-]*\b|\b[A-Z]{2,}[A-Za-z0-9]*\b/g;
    for (const chunk of opts.chunks) {
      for (const match of chunk.displayText.matchAll(autoPattern)) {
        push({ display: match[0], spoken: match[0] });
      }
    }
  }
  return out;
}

/** 抽查配音分块中的专有名词发音准确性，返回带块号/句号/时间戳的诊断报告。 */
export function verifyPronunciation(opts: VerifyPronunciationOptions): PronunciationVerifyReport {
  const pad = Math.max(0, opts.windowPaddingSeconds ?? 0.25);
  const watchList = buildWatchList(opts);
  const asrItems = opts.asrItems ?? [];
  const irregulars = opts.alignIrregular ?? [];

  let checkedOccurrences = 0;
  let matchedOccurrences = 0;
  const flags: PronunciationFlag[] = [];
  let globalSentence = 0;

  for (const chunk of opts.chunks) {
    const sentences = splitSentences(chunk.displayText);
    const windowStart = Math.max(0, chunk.startSeconds - pad);
    const windowEnd = chunk.endSeconds + pad;
    const chunkAsr = asrItems.filter((item) => item.end >= windowStart && item.start <= windowEnd);
    const chunkAsrNorm = compactNorm(chunkAsr.map((item) => item.text).join(''));
    const chunkAsrText = chunkAsr
      .map((item) => item.text)
      .join(' ')
      .trim()
      .slice(0, 120);

    const chunkIrregular = irregulars.filter((irr) => {
      if (irr.label !== 'replacement' && irr.label !== 'source-omission') return false;
      const startSec = irr.start_ms / 1000;
      const endSec = irr.end_ms / 1000;
      return endSec >= windowStart && startSec <= windowEnd;
    });

    sentences.forEach((sentence) => {
      globalSentence++;
      for (const rule of watchList) {
        const chars = [...rule.display];
        const defaultBoundary = isAsciiAlnum(chars[0]) && isAsciiAlnum(chars.at(-1));
        const wordBoundary = rule.word_boundary ?? defaultBoundary;
        if (!containsTerm(sentence, rule.display, rule.case_sensitive === true, wordBoundary)) continue;

        checkedOccurrences++;
        const displayNorm = compactNorm(rule.display);
        const spokenNorm = compactNorm(rule.spoken);

        const hitIrregular = chunkIrregular.find((irr) => {
          const scriptNorm = compactNorm(irr.script ?? '');
          if (!scriptNorm) return false;
          return (
            displayNorm.includes(scriptNorm) ||
            scriptNorm.includes(displayNorm) ||
            (spokenNorm !== '' && (spokenNorm.includes(scriptNorm) || scriptNorm.includes(spokenNorm)))
          );
        });

        if (hitIrregular) {
          const observed = hitIrregular.heard?.trim() || '（漏读/缺失）';
          flags.push({
            term: rule.display,
            expected_spoken: rule.spoken,
            chunk_index: chunk.chunk_index,
            sentence_index: globalSentence,
            start_seconds: roundMs(hitIrregular.start_ms / 1000),
            end_seconds: roundMs(hitIrregular.end_ms / 1000),
            reason: 'alignment_irregular',
            observed_asr: observed,
            suggestion: `建议复听第 ${chunk.chunk_index} 块（${roundMs(hitIrregular.start_ms / 1000)}s），确认后可用 --re-synth-chunk ${chunk.chunk_index} 单独重合成`,
          });
          continue;
        }

        if (asrItems.length > 0) {
          const matchedSpoken = spokenNorm !== '' && chunkAsrNorm.includes(spokenNorm);
          const matchedDisplay = displayNorm !== '' && chunkAsrNorm.includes(displayNorm);
          if (!matchedSpoken && !matchedDisplay) {
            flags.push({
              term: rule.display,
              expected_spoken: rule.spoken,
              chunk_index: chunk.chunk_index,
              sentence_index: globalSentence,
              start_seconds: roundMs(chunk.startSeconds),
              end_seconds: roundMs(chunk.endSeconds),
              reason: 'term_missing_or_mismatched',
              observed_asr: chunkAsrText || '（该时间窗无 ASR 输出）',
              suggestion: `疑似误读或未识别「${rule.display}」，可调整 pronunciation.json 后用 --re-synth-chunk ${chunk.chunk_index} 单独重合成`,
            });
            continue;
          }
        }
        matchedOccurrences++;
      }
    });
  }

  const flaggedChunks = [...new Set(flags.map((f) => f.chunk_index))].sort((a, b) => a - b);
  return {
    schema_version: 1,
    ok: flags.length === 0,
    checked_terms: watchList.map((r) => r.display),
    checked_occurrences: checkedOccurrences,
    matched_occurrences: matchedOccurrences,
    flagged_count: flags.length,
    flagged_chunks: flaggedChunks,
    flags,
  };
}
