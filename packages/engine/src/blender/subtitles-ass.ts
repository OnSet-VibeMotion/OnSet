/**
 * Clean-room ASS cinema subtitle generator from cues.json or SRT files.
 * Derives 16:9 / 9:16 / 3:4 safe-zone margins, CJK/Latin typography, outline/shadow
 * contrast, and balanced word-aware line wrapping.
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { readCues as readSrtCues } from '../srt';
import { existingFile, outputPath, type SafeArea } from './paths';

export interface CinemaSubtitleCue {
  index: number;
  start: number;
  end: number;
  text: string;
  speaker?: string;
}

export interface AssSubtitleLayout {
  width: number;
  height: number;
  aspect: 'landscape' | 'portrait' | 'square';
  fontName: string;
  fontSize: number;
  marginL: number;
  marginR: number;
  marginV: number;
  outline: number;
  shadow: number;
  maxWidthUnits: number;
  maxLines: number;
  alignment: number;
}

export interface AssSubtitleOptions {
  width: number;
  height: number;
  fontName?: string;
  fontSize?: number;
  maxCharsPerLine?: number;
  maxLines?: number;
  marginL?: number;
  marginR?: number;
  marginV?: number;
  safeArea?: SafeArea;
  alignment?: number;
  primaryColor?: string;
  outlineColor?: string;
  backColor?: string;
  outline?: number;
  shadow?: number;
  bold?: boolean;
  title?: string;
}

const ClosingPunct = new Set([...'，。！？、；：）》」』】〉〕”’.,!?;:)]}%']);
const BreakPunct = new Set([...'，。！？、；：,.;:!?—… ']);

function isWideCodePoint(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x20000 && code <= 0x3fffd)
  );
}

function charWidth(ch: string): number {
  const code = ch.codePointAt(0) ?? 0;
  return isWideCodePoint(code) ? 1.0 : 0.55;
}

function textWidth(text: string): number {
  let width = 0;
  for (const ch of text) width += charWidth(ch);
  return width;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readTiming(obj: Record<string, unknown>, keys: readonly string[], scale: number): number | null {
  for (const key of keys) {
    const val = finiteNumber(obj[key]);
    if (val !== null) return val * scale;
  }
  return null;
}

function firstString(obj: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    if (typeof obj[key] === 'string') return obj[key] as string;
  }
  return '';
}

function extractCueArray(raw: unknown): { items: unknown[]; fps?: number } {
  if (Array.isArray(raw)) return { items: raw };
  if (!raw || typeof raw !== 'object') throw new Error('字幕 JSON 必须是数组或包含 cues/phrases 的对象');
  const obj = raw as Record<string, unknown>;
  const fps = finiteNumber(obj.fps) ?? undefined;
  for (const key of ['cues', 'phrases', 'subtitles', 'captions', 'lines', 'segments']) {
    if (Array.isArray(obj[key])) return { items: obj[key] as unknown[], fps };
  }
  throw new Error('字幕 JSON 缺少 cues/phrases/subtitles/captions/lines/segments 数组');
}

export function parseSubtitleCues(raw: unknown, opts?: { fps?: number }): CinemaSubtitleCue[] {
  const { items, fps: embeddedFps } = extractCueArray(raw);
  const fps = opts?.fps ?? embeddedFps;
  const cues: CinemaSubtitleCue[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`第 ${i + 1} 条字幕必须是 JSON 对象`);
    }
    const obj = item as Record<string, unknown>;
    const text = firstString(obj, ['text', 'source_text', 'caption', 'line']).trim();
    if (!text) continue;

    let start = readTiming(obj, ['start', 'start_seconds', 'startSeconds'], 1);
    if (start === null) start = readTiming(obj, ['start_ms', 'startMs'], 0.001);
    if (start === null) {
      const startFrame = readTiming(obj, ['start_frame', 'startFrame'], 1);
      if (startFrame !== null) {
        if (!fps || !Number.isFinite(fps) || fps <= 0) {
          throw new Error(`第 ${i + 1} 条字幕使用帧号计时，但缺少有效的 fps`);
        }
        start = startFrame / fps;
      }
    }

    let end = readTiming(obj, ['end', 'end_seconds', 'endSeconds'], 1);
    if (end === null) end = readTiming(obj, ['end_ms', 'endMs'], 0.001);
    if (end === null) {
      const endFrame = readTiming(obj, ['end_frame_exclusive', 'end_frame', 'endFrame'], 1);
      if (endFrame !== null) {
        if (!fps || !Number.isFinite(fps) || fps <= 0) {
          throw new Error(`第 ${i + 1} 条字幕使用帧号计时，但缺少有效的 fps`);
        }
        end = endFrame / fps;
      }
    }
    if (end === null && start !== null) {
      const dur =
        readTiming(obj, ['duration', 'duration_seconds'], 1) ?? readTiming(obj, ['duration_ms', 'durationMs'], 0.001);
      if (dur !== null) end = start + dur;
    }

    if (start === null || end === null) {
      throw new Error(`第 ${i + 1} 条字幕缺少可解析的起止时间`);
    }
    if (start < 0) throw new Error(`第 ${i + 1} 条字幕的开始时间不能为负：${start}`);
    if (end < start) throw new Error(`第 ${i + 1} 条字幕的结束时间早于开始时间：${end} < ${start}`);
    if (end === start) continue;

    const speaker = typeof obj.speaker === 'string' && obj.speaker.trim() ? obj.speaker.trim() : undefined;
    cues.push({
      index: finiteNumber(obj.index) ?? i + 1,
      start,
      end,
      text,
      ...(speaker ? { speaker } : {}),
    });
  }
  if (cues.length === 0) throw new Error('字幕文件中没有有效的非空条目');
  return cues.sort((a, b) => a.start - b.start || a.end - b.end || a.index - b.index);
}

export function loadSubtitleCues(filePath: string, opts?: { fps?: number }): CinemaSubtitleCue[] {
  const resolved = existingFile(filePath, '--subtitles');
  const ext = path.extname(resolved).toLowerCase();
  if (ext === '.srt') {
    const raw = readSrtCues(resolved).map((cue) => ({
      index: cue.index,
      start_seconds: cue.start_seconds,
      end_seconds: cue.end_seconds,
      text: cue.text,
    }));
    return parseSubtitleCues(raw, opts);
  }
  if (ext === '.json') {
    const parsed = JSON.parse(fs.readFileSync(resolved, 'utf8')) as unknown;
    return parseSubtitleCues(parsed, opts);
  }
  throw new Error(`不支持的字幕文件格式（仅支持 .json 或 .srt）：${filePath}`);
}

export function computeSubtitleLayout(opts: AssSubtitleOptions): AssSubtitleLayout {
  const { width, height } = opts;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 16 || height < 16) {
    throw new Error(`字幕画布尺寸无效：${width}x${height}`);
  }
  const aspect: AssSubtitleLayout['aspect'] = width === height ? 'square' : width > height ? 'landscape' : 'portrait';
  const tallPortrait = height > width && height / width >= 1.5;

  let marginL = Math.round(width * 0.08);
  let marginR = Math.round(width * (tallPortrait ? 0.14 : aspect === 'portrait' ? 0.09 : 0.08));
  let marginV = Math.round(height * (tallPortrait ? 0.18 : aspect === 'portrait' ? 0.12 : 0.08));
  const defaultFontSize =
    aspect === 'landscape' ? Math.round(height * 0.048) : Math.round(width * (tallPortrait ? 0.052 : 0.05));
  const defaultMaxUnits = aspect === 'landscape' ? 22 : tallPortrait ? 14 : 15;

  if (opts.safeArea) {
    marginL = Math.max(24, Math.round(width * opts.safeArea.left));
    marginR = Math.max(24, Math.round(width * opts.safeArea.right));
    marginV = Math.max(24, Math.round(height * opts.safeArea.bottom));
  }

  const fontSize = opts.fontSize ?? Math.max(18, defaultFontSize);
  const outline = opts.outline ?? Math.max(2, Math.round(fontSize * 0.055 * 10) / 10);
  const shadow = opts.shadow ?? Math.max(1, Math.round(fontSize * 0.03 * 10) / 10);
  return {
    width,
    height,
    aspect,
    fontName: opts.fontName?.trim() || 'Noto Sans CJK SC',
    fontSize,
    marginL: opts.marginL ?? marginL,
    marginR: opts.marginR ?? marginR,
    marginV: opts.marginV ?? marginV,
    outline,
    shadow,
    maxWidthUnits: opts.maxCharsPerLine ?? defaultMaxUnits,
    maxLines: opts.maxLines ?? 2,
    alignment: opts.alignment ?? 2,
  };
}

function wrapParagraph(text: string, maxWidthUnits: number): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (textWidth(clean) <= maxWidthUnits) return [clean];

  const chars = [...clean];
  const lines: string[] = [];
  let start = 0;

  while (start < chars.length) {
    while (start < chars.length && chars[start] === ' ') start++;
    if (start >= chars.length) break;

    let width = 0;
    let end = start;
    let lastBreak = -1;
    while (end < chars.length) {
      const ch = chars[end]!;
      const nextWidth = width + charWidth(ch);
      if (nextWidth > maxWidthUnits && end > start) break;
      width = nextWidth;
      if (BreakPunct.has(ch)) lastBreak = end + 1;
      end++;
    }
    if (end >= chars.length) {
      lines.push(chars.slice(start).join('').trim());
      break;
    }

    let splitAt = end;
    if (lastBreak > start && lastBreak >= start + Math.floor((end - start) * 0.45)) {
      splitAt = lastBreak;
    } else if (!isWideCodePoint(chars[end]!.codePointAt(0) ?? 0) && chars[end] !== ' ') {
      let back = end;
      while (back > start && chars[back - 1] !== ' ' && !isWideCodePoint(chars[back - 1]!.codePointAt(0) ?? 0)) {
        back--;
      }
      if (back > start) splitAt = back;
    }

    while (splitAt < chars.length && ClosingPunct.has(chars[splitAt]!) && splitAt > start + 1) {
      splitAt++;
    }
    const piece = chars.slice(start, splitAt).join('').trim();
    if (piece) lines.push(piece);
    start = splitAt;
  }

  return lines;
}

export function wrapSubtitleText(text: string, maxWidthUnits: number, maxLines = 2): string[] {
  const limit = Math.max(4, maxWidthUnits);
  const rawLines = text.split(/\r?\n/);
  const wrapped = rawLines.flatMap((line) => wrapParagraph(line, limit));
  if (wrapped.length === 0) return [''];
  if (maxLines < 1 || wrapped.length <= maxLines) return wrapped;
  const kept = wrapped.slice(0, maxLines - 1);
  kept.push(
    wrapped
      .slice(maxLines - 1)
      .join(' ')
      .trim(),
  );
  return kept;
}

export function formatAssTime(seconds: number): string {
  const totalCs = Math.round(Math.max(0, seconds) * 100);
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const sec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const hours = Math.floor(totalMin / 60);
  return `${hours}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

export function escapeAssText(line: string): string {
  return line.replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}');
}

export function escapeFfmpegAssPath(filePath: string): string {
  return filePath
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

export function generateAssSubtitles(
  cues: readonly CinemaSubtitleCue[],
  opts: AssSubtitleOptions,
): { ass: string; layout: AssSubtitleLayout; cueCount: number } {
  const layout = computeSubtitleLayout(opts);
  const primary = opts.primaryColor ?? '&H00F8FAFC';
  const secondary = '&H000000FF';
  const outlineColor = opts.outlineColor ?? '&H00080C12';
  const backColor = opts.backColor ?? '&H80000000';
  const bold = opts.bold === false ? 0 : -1;
  const header = [
    '[Script Info]',
    `Title: ${opts.title ?? 'OnSet Cinema Subtitles'}`,
    'ScriptType: v4.00+',
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    `PlayResX: ${layout.width}`,
    `PlayResY: ${layout.height}`,
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${layout.fontName},${layout.fontSize},${primary},${secondary},${outlineColor},${backColor},${bold},0,0,0,100,100,0,0,1,${layout.outline},${layout.shadow},${layout.alignment},${layout.marginL},${layout.marginR},${layout.marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const events = cues.map((cue) => {
    const lines = wrapSubtitleText(cue.text, layout.maxWidthUnits, layout.maxLines).map(escapeAssText);
    const name = cue.speaker ? escapeAssText(cue.speaker).replace(/,/g, ' ') : '';
    return `Dialogue: 0,${formatAssTime(cue.start)},${formatAssTime(cue.end)},Default,${name},0,0,0,,${lines.join('\\N')}`;
  });
  return { ass: `${[...header, ...events].join('\n')}\n`, layout, cueCount: cues.length };
}

export function writeAssSubtitles(
  cuesPath: string,
  assOutPath: string,
  opts: AssSubtitleOptions & { fps?: number },
): { assPath: string; layout: AssSubtitleLayout; cueCount: number; ass: string } {
  const cues = loadSubtitleCues(cuesPath, { fps: opts.fps });
  const target = outputPath(assOutPath, '--ass-out', '.ass');
  const generated = generateAssSubtitles(cues, opts);
  atomicWrite(target, generated.ass);
  return { assPath: target, ...generated };
}
