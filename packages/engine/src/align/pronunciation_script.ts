/**
 * 将发音词典仅注入 Script 的 spoken 侧，保持 pieces.length、display 原文与受保护短语索引不变。
 */
import { retokenizeScript, Script } from './script';

export interface PronunciationRuleLike {
  display: string;
  spoken: string;
  case_sensitive?: boolean;
  word_boundary?: boolean;
}

function isAsciiAlnum(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isAsciiWordChar(ch: string | undefined): boolean {
  return isAsciiAlnum(ch) || ch === '_';
}

function crossesPhraseBoundary(script: Script, start: number, end: number): boolean {
  for (const p of script.phrases) {
    if ((p.startPiece > start && p.startPiece < end) || (p.endPiece > start && p.endPiece < end)) return true;
  }
  return false;
}

/** 克隆 Script 并按最长匹配优先替换 spoken 侧，字幕与短语时间轴仍保留 display 原文。 */
export function applyPronunciationToScript(script: Script, rules: readonly PronunciationRuleLike[]): Script {
  const cloned = new Script();
  cloned.pieces = script.pieces.map((p) => ({ ...p }));
  cloned.phrases = script.phrases.map((p) => ({ ...p }));
  cloned.headings = script.headings.map((h) => ({ ...h }));
  cloned.speakers = new Map(script.speakers);

  const sorted = rules
    .filter((r) => r.display.length > 0)
    .map((r) => {
      const chars = [...r.display];
      const defaultBoundary = isAsciiAlnum(chars[0]) && isAsciiAlnum(chars.at(-1));
      return {
        display: r.display,
        displayLower: r.display.toLowerCase(),
        spoken: r.spoken,
        len: chars.length,
        caseSensitive: r.case_sensitive === true,
        wordBoundary: r.word_boundary ?? defaultBoundary,
      };
    })
    .sort((a, b) => b.len - a.len);

  if (sorted.length === 0) {
    retokenizeScript(cloned);
    return cloned;
  }

  const pieces = cloned.pieces;
  let i = 0;
  while (i < pieces.length) {
    const p = pieces[i];
    if (!p.plain || p.event || p.softBreak) {
      i++;
      continue;
    }
    const para = p.para;
    let runEnd = i;
    while (
      runEnd < pieces.length &&
      pieces[runEnd].para === para &&
      pieces[runEnd].plain &&
      !pieces[runEnd].event &&
      !pieces[runEnd].softBreak
    ) {
      runEnd++;
    }
    const runChars = pieces.slice(i, runEnd).map((item) => item.display);
    let offset = 0;
    while (offset < runChars.length) {
      let matched = false;
      for (const rule of sorted) {
        if (offset + rule.len > runChars.length) continue;
        const slice = runChars.slice(offset, offset + rule.len).join('');
        const eq = rule.caseSensitive ? slice === rule.display : slice.toLowerCase() === rule.displayLower;
        if (!eq) continue;
        if (rule.wordBoundary) {
          const prevChar =
            offset > 0
              ? runChars[offset - 1]
              : i > 0 && pieces[i - 1].para === para
                ? pieces[i - 1].display
                : undefined;
          const nextIdx = offset + rule.len;
          const nextChar =
            nextIdx < runChars.length
              ? runChars[nextIdx]
              : runEnd < pieces.length && pieces[runEnd].para === para
                ? pieces[runEnd].display
                : undefined;
          if (isAsciiWordChar(prevChar) || isAsciiWordChar(nextChar)) continue;
        }
        const pieceStart = i + offset;
        const pieceEnd = pieceStart + rule.len;
        if (crossesPhraseBoundary(cloned, pieceStart, pieceEnd)) continue;

        pieces[pieceStart].spoken = rule.spoken;
        pieces[pieceStart].plain = false;
        for (let j = pieceStart + 1; j < pieceEnd; j++) {
          pieces[j].spoken = '';
          pieces[j].plain = false;
        }
        offset += rule.len;
        matched = true;
        break;
      }
      if (!matched) offset++;
    }
    i = runEnd;
  }

  retokenizeScript(cloned);
  return cloned;
}
