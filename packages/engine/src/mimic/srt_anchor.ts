import fs from 'node:fs';
import path from 'node:path';
import { floor6 } from './cuts';

export interface SrtWord {
  text: string;
  startSec: number;
  endSec: number;
}

export interface SrtCue {
  index: number;
  startSec: number;
  endSec: number;
  text: string;
  words: SrtWord[];
}

export interface SrtTimeline {
  cues: SrtCue[];
  anchors: number[];
  durationSec: number;
}

function seconds(timestamp: string): number {
  const match = /^(\d{2}):(\d{2}):(\d{2}),(\d{3})$/.exec(timestamp.trim());
  if (!match) throw new Error(`无效 SRT 时间戳：${timestamp}`);
  const [hours, minutes, secs, millis] = match.slice(1).map(Number) as [number, number, number, number];
  if (minutes > 59 || secs > 59) throw new Error(`无效 SRT 时间戳：${timestamp}`);
  return floor6(hours * 3600 + minutes * 60 + secs + millis / 1000);
}

function cjk(code: number): boolean {
  return (
    (code >= 0x3400 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0xac00 && code <= 0xd7af)
  );
}

function words(text: string): string[] {
  const result: string[] = [];
  for (const block of text.split(/[\t\n\f\r ]+/).filter(Boolean)) {
    const chars = [...block];
    if (chars.length > 1 && chars.every((char) => cjk(char.codePointAt(0)!))) result.push(...chars);
    else result.push(block);
  }
  return result.length > 0 ? result : ['…'];
}

function wordIntervals(startSec: number, endSec: number, text: string): SrtWord[] {
  const tokens = words(text);
  const weights = tokens.map((token) => Math.max(1, [...token].length));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let elapsed = 0;
  return tokens.map((token, index) => {
    const wordStart = index === 0 ? startSec : floor6(startSec + ((endSec - startSec) * elapsed) / total);
    elapsed += weights[index]!;
    const wordEnd = index === tokens.length - 1 ? endSec : floor6(startSec + ((endSec - startSec) * elapsed) / total);
    return { text: token, startSec: wordStart, endSec: wordEnd };
  });
}

/** Strip closed tags in one pass; an unmatched '<' remains ordinary subtitle text. */
function stripTags(value: string): string {
  let result = '';
  let cursor = 0;
  while (cursor < value.length) {
    const open = value.indexOf('<', cursor);
    if (open < 0) return result + value.slice(cursor);
    result += value.slice(cursor, open);
    const close = value.indexOf('>', open + 1);
    if (close < 0) return result + value.slice(open);
    cursor = close + 1;
  }
  return result;
}

export function parseSrt(text: string): SrtTimeline {
  if (Buffer.byteLength(text) > 1024 * 1024 || text.includes('\0'))
    throw new Error('SRT 必须为 ≤1 MiB 且无 NUL 的文本');
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const cues: SrtCue[] = [];
  let cursor = 0;
  while (cursor < lines.length) {
    while (lines[cursor]?.trim() === '') cursor++;
    if (cursor >= lines.length) break;
    if (!/^\d+$/.test(lines[cursor]!.trim())) throw new Error(`SRT 第 ${cursor + 1} 行需要数字 cue 序号`);
    cursor++;
    const timing = lines[cursor]?.trim() ?? '';
    const parts = timing.split(/[\t\n\f\r ]+-->[\t\n\f\r ]+/);
    if (parts.length !== 2) throw new Error(`SRT 第 ${cursor + 1} 行需要开始 --> 结束时间`);
    const startSec = seconds(parts[0]!);
    const endSec = seconds(parts[1]!);
    if (!(endSec > startSec)) throw new Error(`SRT cue ${cues.length + 1} 的结束时间必须晚于开始时间`);
    if (cues.length > 0 && startSec < cues.at(-1)!.startSec) throw new Error('SRT cue 必须按开始时间排序');
    cursor++;
    const body: string[] = [];
    while (cursor < lines.length && lines[cursor]!.trim() !== '') {
      body.push(lines[cursor]!.trim());
      cursor++;
    }
    const value = stripTags(body.join(' '))
      .replace(/[\t\n\f\r ]+/g, ' ')
      .trim();
    if (!value) throw new Error(`SRT cue ${cues.length + 1} 缺少字幕文本`);
    cues.push({ index: cues.length + 1, startSec, endSec, text: value, words: wordIntervals(startSec, endSec, value) });
    cursor++;
    if (cues.length > 10000) throw new Error('SRT 最多允许 10000 个 cue');
  }
  if (cues.length === 0) throw new Error('SRT 没有可用 cue');
  const anchors = new Set<number>([0]);
  for (const cue of cues) {
    anchors.add(cue.startSec);
    for (const word of cue.words.slice(1)) anchors.add(word.startSec);
  }
  const durationSec = cues.reduce((latest, cue) => Math.max(latest, cue.endSec), 0);
  anchors.add(durationSec);
  return { cues, anchors: [...anchors].sort((a, b) => a - b), durationSec };
}

export function readSrt(file: string): SrtTimeline {
  const resolved = fs.realpathSync(path.resolve(file));
  if (!fs.statSync(resolved).isFile()) throw new Error(`--srt 必须是文件：${file}`);
  return parseSrt(fs.readFileSync(resolved, 'utf8'));
}
