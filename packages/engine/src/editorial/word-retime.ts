/**
 * Clean-room word/phrase/beat retiming inspired by kiselas/every-frame-is-code
 * (MIT License, https://github.com/kiselas/every-frame-is-code).
 * No upstream source was copied; matching and monotonic validation are implemented independently.
 */
import { type AlignedWord, parseAlignedWords } from './word-align';

export interface CueAnchor {
  id: string;
  anchorText?: string;
  occurrence?: number;
  beatIndex?: number;
  offsetSec?: number;
  fallbackSec: number;
  endAnchorText?: string;
  endOccurrence?: number;
  endOffsetSec?: number;
}

export interface RetimeAnchor extends CueAnchor {
  startSec: number;
  endSec: number;
  matched: boolean;
  source: 'text' | 'beat' | 'fallback';
}

export interface RetimeIssue {
  id: string;
  code: 'invalid-anchor' | 'non-monotonic' | 'invalid-duration' | 'overlap';
  message: string;
}

export interface WordRetimeResult {
  valid: boolean;
  monotonic: boolean;
  anchors: RetimeAnchor[];
  cues: Array<{ id: string; startSec: number; endSec: number }>;
  matchedCount: number;
  fallbackCount: number;
  issues: RetimeIssue[];
}

export interface WordRetimeOptions {
  /** Optional beat times in seconds; beatIndex is zero-based into this list. */
  beats?: readonly number[];
  /** Used only for the final cue when no aligned word or explicit end anchor is available. */
  defaultTailSec?: number;
}

export interface WordRetimeInput {
  anchors: readonly CueAnchor[];
  beats?: readonly number[];
}

type TextMatch = { startSec: number; endSec: number; text: string };

function normalized(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e，。！？；：、“”‘’（）《》…—·]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findPhrase(words: readonly AlignedWord[], phrase: string, occurrence = 1): TextMatch | undefined {
  const needle = normalized(phrase);
  if (!needle) return undefined;
  const wanted = occurrence <= 0 ? 1 : Math.floor(occurrence);
  let seen = 0;
  for (let start = 0; start < words.length; start++) {
    for (let end = start; end < words.length; end++) {
      const slice = words.slice(start, end + 1);
      const joined = slice
        .map((w) => normalized(w.text))
        .filter(Boolean)
        .join(' ');
      const compact = joined.replace(/\s/g, '');
      if (joined === needle || compact === needle.replace(/\s/g, '')) {
        seen++;
        if (seen === wanted) return { startSec: slice[0]!.startSec, endSec: slice.at(-1)!.endSec, text: phrase };
      }
      if (joined.length > needle.length + 8 && compact.length > needle.replace(/\s/g, '').length) break;
    }
  }
  return undefined;
}

function cleanTime(value: number): number {
  return Number.isFinite(value) ? Number(value.toFixed(9)) : value;
}

function beatTime(anchor: CueAnchor, words: readonly AlignedWord[], beats: readonly number[]): number | undefined {
  const index = anchor.beatIndex;
  if (index === undefined || !Number.isInteger(index) || index < 0) return undefined;
  const tagged = words.find((word) => word.beatIndex === index);
  if (tagged) return tagged.startSec;
  if (beats.length > 0) return beats[index];
  return words[index]?.startSec;
}

/** Resolve each anchor to a cue interval; unmatched anchors use fallbackSec and remain visible in the report. */
export function retimeWordAnchors(
  input: WordRetimeInput | readonly CueAnchor[],
  alignedInput: unknown,
  options: WordRetimeOptions = {},
): WordRetimeResult {
  const anchors = Array.isArray(input) ? input : (input as WordRetimeInput).anchors;
  if (!Array.isArray(anchors)) throw new Error('Retime input must be an anchor array or an object with anchors');
  const words = parseAlignedWords(alignedInput);
  const beats = (options.beats ?? (!Array.isArray(input) ? (input as WordRetimeInput).beats : undefined) ?? []).map(
    Number,
  );
  if (beats.some((beat) => !Number.isFinite(beat) || beat < 0))
    throw new Error('Beat times must be non-negative numbers');
  const defaultTailSec = options.defaultTailSec ?? 1;
  if (!Number.isFinite(defaultTailSec) || defaultTailSec <= 0) throw new Error('defaultTailSec must be positive');
  const issues: RetimeIssue[] = [];
  const resolved = anchors.map((anchor, index): RetimeAnchor => {
    const offset = anchor.offsetSec ?? 0;
    const phrase = anchor.anchorText ? findPhrase(words, anchor.anchorText, anchor.occurrence) : undefined;
    const beat = phrase ? undefined : beatTime(anchor, words, beats);
    const matchedTime = phrase?.startSec ?? beat;
    const source: RetimeAnchor['source'] = phrase ? 'text' : beat !== undefined ? 'beat' : 'fallback';
    const fallback = anchor.fallbackSec + offset;
    const startSec = cleanTime(matchedTime !== undefined ? matchedTime + offset : fallback);
    if (!anchor.id || !Number.isFinite(offset) || !Number.isFinite(startSec) || startSec < 0) {
      issues.push({
        id: anchor.id || `anchor-${index + 1}`,
        code: 'invalid-anchor',
        message: 'Anchor needs an id, finite offset, and non-negative matched/fallback time.',
      });
    }
    return { ...anchor, startSec, endSec: Number.NaN, matched: source !== 'fallback', source };
  });

  for (let i = 0; i < resolved.length; i++) {
    const anchor = resolved[i]!;
    let end: number | undefined;
    if (anchor.endAnchorText) {
      const match = findPhrase(words, anchor.endAnchorText, anchor.endOccurrence);
      if (match) end = match.endSec + (anchor.endOffsetSec ?? 0);
    }
    if (end === undefined && i + 1 < resolved.length) end = resolved[i + 1]!.startSec;
    if (end === undefined) {
      const ownMatch = anchor.anchorText ? findPhrase(words, anchor.anchorText, anchor.occurrence) : undefined;
      end =
        ownMatch?.endSec !== undefined
          ? ownMatch.endSec + (anchor.offsetSec ?? 0)
          : (words.at(-1)?.endSec ?? anchor.startSec + defaultTailSec);
    }
    anchor.endSec = cleanTime(end);
    if (!Number.isFinite(anchor.endSec) || anchor.endSec <= anchor.startSec) {
      issues.push({ id: anchor.id, code: 'invalid-duration', message: `Cue ${anchor.id} must end after it starts.` });
    }
  }

  let monotonic = true;
  for (let i = 1; i < resolved.length; i++) {
    const previous = resolved[i - 1]!;
    const current = resolved[i]!;
    if (current.startSec <= previous.startSec) {
      monotonic = false;
      issues.push({
        id: current.id,
        code: 'non-monotonic',
        message: `Anchor ${current.id} does not follow ${previous.id} in strict time order.`,
      });
    }
    if (previous.endSec > current.startSec) {
      issues.push({ id: current.id, code: 'overlap', message: `Cue ${previous.id} overlaps ${current.id}.` });
    }
  }
  return {
    valid: issues.length === 0,
    monotonic,
    anchors: resolved,
    cues: resolved.map(({ id, startSec, endSec }) => ({ id, startSec, endSec })),
    matchedCount: resolved.filter((anchor) => anchor.matched).length,
    fallbackCount: resolved.filter((anchor) => !anchor.matched).length,
    issues,
  };
}
