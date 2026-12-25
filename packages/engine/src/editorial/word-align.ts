/**
 * Clean-room aligned-word parsing inspired by kiselas/every-frame-is-code
 * (MIT License, https://github.com/kiselas/every-frame-is-code). No upstream source was copied.
 */

export interface AlignedWord {
  text: string;
  startSec: number;
  endSec: number;
  beatIndex?: number;
}

type Rec = Record<string, unknown>;

function finite(value: unknown): number | undefined {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}

function wordTime(raw: Rec, names: readonly string[], msNames: readonly string[]): number | undefined {
  for (const name of names) {
    const value = finite(raw[name]);
    if (value !== undefined) return value;
  }
  for (const name of msNames) {
    const value = finite(raw[name]);
    if (value !== undefined) return value / 1000;
  }
  return undefined;
}

function normalizeWords(value: unknown): AlignedWord[] {
  const container = (value ?? {}) as Rec;
  const rows = Array.isArray(value) ? value : container.words;
  if (!Array.isArray(rows)) throw new Error('Aligned words JSON must be an array or an object with a words array');
  return rows.map((entry, index) => {
    const raw = (entry ?? {}) as Rec;
    const text = typeof raw.text === 'string' ? raw.text : typeof raw.word === 'string' ? raw.word : '';
    const startSec = wordTime(raw, ['startSec', 'start_sec', 'start'], ['startMs', 'start_ms']);
    const endSec = wordTime(raw, ['endSec', 'end_sec', 'end'], ['endMs', 'end_ms']);
    if (!text.trim() || startSec === undefined || endSec === undefined || startSec < 0 || endSec <= startSec) {
      throw new Error(`Aligned word ${index + 1} needs text and valid start/end timestamps`);
    }
    const beatIndex = finite(raw.beatIndex) ?? finite(raw.beat_index);
    return { text: text.trim(), startSec, endSec, ...(beatIndex !== undefined ? { beatIndex } : {}) };
  });
}

function srtSeconds(value: string): number {
  const match = value.trim().match(/^(\d+):(\d{2}):(\d{2})[,.](\d{1,3})$/);
  if (!match) throw new Error(`Invalid SRT timestamp: ${value}`);
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4].padEnd(3, '0')) / 1000;
}

function tokensForCue(text: string): string[] {
  const whitespace = text.trim().split(/\s+/).filter(Boolean);
  if (whitespace.length !== 1) return whitespace;
  // A single Latin word is one token; unspaced CJK cues are split into readable character beats.
  if (!/^[぀-ヿ㐀-鿿豈-﫿]+$/.test(whitespace[0]!)) return whitespace;
  return [...text.replace(/\s/g, '')];
}

/** SRT has cue-level timing only; distribute it deterministically over tokens by visible character weight. */
export function parseSrtWords(source: string): AlignedWord[] {
  const words: AlignedWord[] = [];
  const blocks = source.replace(/\r/g, '').trim().split(/\n\n+/);
  for (const block of blocks) {
    if (!block.trim()) continue;
    const lines = block.split('\n');
    const timingIndex = lines.findIndex((line) => line.includes('-->'));
    if (timingIndex < 0) throw new Error('Invalid SRT: missing cue timing line');
    const [from, to] = lines[timingIndex]!.split('-->').map((s) => s.trim().split(/\s/)[0]!);
    const start = srtSeconds(from!);
    const end = srtSeconds(to!);
    if (end <= start) throw new Error('Invalid SRT: cue end must follow its start');
    const tokens = tokensForCue(lines.slice(timingIndex + 1).join(' '));
    if (tokens.length === 0) continue;
    const weights = tokens.map((token) => Math.max(1, [...token].length));
    const total = weights.reduce((a, b) => a + b, 0);
    let cursor = start;
    for (let i = 0; i < tokens.length; i++) {
      const next = i === tokens.length - 1 ? end : cursor + ((end - start) * weights[i]!) / total;
      words.push({ text: tokens[i]!, startSec: cursor, endSec: next });
      cursor = next;
    }
  }
  return words;
}

/** Parse aligned word entries from a value, JSON text, or SRT text. */
export function parseAlignedWords(input: unknown): AlignedWord[] {
  if (typeof input !== 'string') return normalizeWords(input);
  const source = input.trim();
  if (!source) throw new Error('Aligned words input is empty');
  if (source.includes('-->') && !source.startsWith('[') && !source.startsWith('{')) return parseSrtWords(source);
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    return parseSrtWords(source);
  }
  return normalizeWords(value);
}
