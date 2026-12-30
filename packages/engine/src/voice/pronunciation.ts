/**
 * 发音词典：严格分离「显示字幕文本（display）」与「送入 TTS 的朗读文本（spoken）」。
 *
 * 支持三种 JSON 形态：
 * 1. 键值表：{ "Code2Video": "code to video", "光栅化": "光山化" }
 * 2. 规则数组：[{ "display": "Code2Video", "spoken": "code to video", "case_sensitive": false, "word_boundary": true }]
 * 3. 包装对象：{ "normalize_mixed_pauses": true, "entries": [...], "rules": [...], "dictionary": {...} }
 */
import fs from 'node:fs';
import path from 'node:path';
import { goPathError } from '../gofmt';

export const DefaultPronunciationFile = 'pronunciation.json';

export interface PronunciationRule {
  display: string;
  spoken: string;
  case_sensitive?: boolean;
  word_boundary?: boolean;
  normalize_pause?: boolean;
}

export interface PronunciationDictionary {
  entries: PronunciationRule[];
  normalize_mixed_pauses?: boolean;
  source?: string;
}

export interface AppliedPronunciation {
  display: string;
  spoken: string;
  count: number;
}

export interface PronunciationApplyResult {
  displayText: string;
  spokenText: string;
  applied: AppliedPronunciation[];
}

const WRAPPER_PAIRS: ReadonlyArray<[string, string]> = [
  ['「', '」'],
  ['『', '』'],
  ['“', '”'],
  ['"', '"'],
  ['‘', '’'],
  ["'", "'"],
  ['《', '》'],
  ['【', '】'],
];

function isAsciiAlnum(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isAsciiWordChar(ch: string | undefined): boolean {
  return isAsciiAlnum(ch) || ch === '_';
}

function isHanChar(ch: string | undefined): boolean {
  if (!ch) return false;
  const cp = ch.codePointAt(0);
  return (
    cp !== undefined &&
    ((cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0xf900 && cp <= 0xfaff))
  );
}

function isPureCjkOrSpace(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  for (const ch of trimmed) {
    if (!isHanChar(ch) && ch !== ' ') return false;
  }
  return true;
}

function parseEntryObject(item: unknown, index: number): PronunciationRule {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error(`发音词典第 ${index + 1} 条必须是对象`);
  }
  const obj = item as Record<string, unknown>;
  const display = typeof obj.display === 'string' ? obj.display : typeof obj.term === 'string' ? obj.term : '';
  if (!display.trim()) throw new Error(`发音词典第 ${index + 1} 条缺少非空 display 字段`);
  if (typeof obj.spoken !== 'string') throw new Error(`发音词典第 ${index + 1} 条（${display}）缺少 spoken 字符串`);
  if (obj.case_sensitive !== undefined && typeof obj.case_sensitive !== 'boolean') {
    throw new Error(`发音词典条目 ${display} 的 case_sensitive 必须是布尔值`);
  }
  if (obj.word_boundary !== undefined && typeof obj.word_boundary !== 'boolean') {
    throw new Error(`发音词典条目 ${display} 的 word_boundary 必须是布尔值`);
  }
  if (obj.normalize_pause !== undefined && typeof obj.normalize_pause !== 'boolean') {
    throw new Error(`发音词典条目 ${display} 的 normalize_pause 必须是布尔值`);
  }
  return {
    display,
    spoken: obj.spoken,
    ...(obj.case_sensitive !== undefined ? { case_sensitive: obj.case_sensitive } : {}),
    ...(obj.word_boundary !== undefined ? { word_boundary: obj.word_boundary } : {}),
    ...(obj.normalize_pause !== undefined ? { normalize_pause: obj.normalize_pause } : {}),
  };
}

function parseMapEntries(mapObj: Record<string, unknown>): PronunciationRule[] {
  const entries: PronunciationRule[] = [];
  for (const [key, value] of Object.entries(mapObj)) {
    if (key === 'schema' || key === 'normalize_mixed_pauses') continue;
    if (!key.trim()) throw new Error('发音词典存在空的显示词键');
    if (typeof value !== 'string') {
      throw new Error(`发音词典条目「${key}」的读法必须是字符串`);
    }
    entries.push({ display: key, spoken: value });
  }
  return entries;
}

/** 解析已反序列化的发音词典 JSON（支持键值表、规则数组、包装对象）。 */
export function parsePronunciationDictionary(raw: unknown, source?: string): PronunciationDictionary {
  let normalizeMixedPauses = false;
  let entries: PronunciationRule[] = [];

  if (Array.isArray(raw)) {
    entries = raw.map((item, idx) => parseEntryObject(item, idx));
  } else if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (obj.normalize_mixed_pauses !== undefined) {
      if (typeof obj.normalize_mixed_pauses !== 'boolean') {
        throw new Error('发音词典 normalize_mixed_pauses 必须是布尔值');
      }
      normalizeMixedPauses = obj.normalize_mixed_pauses;
    }
    const isWrapper = Object.hasOwn(obj, 'entries') || Object.hasOwn(obj, 'rules') || Object.hasOwn(obj, 'dictionary');
    if (isWrapper) {
      if (obj.entries !== undefined) {
        if (!Array.isArray(obj.entries)) throw new Error('发音词典 entries 必须是数组');
        entries.push(...obj.entries.map((item, idx) => parseEntryObject(item, idx)));
      }
      if (obj.rules !== undefined) {
        if (!Array.isArray(obj.rules)) throw new Error('发音词典 rules 必须是数组');
        entries.push(...obj.rules.map((item, idx) => parseEntryObject(item, idx)));
      }
      if (obj.dictionary !== undefined) {
        if (!obj.dictionary || typeof obj.dictionary !== 'object' || Array.isArray(obj.dictionary)) {
          throw new Error('发音词典 dictionary 必须是键值对象');
        }
        entries.push(...parseMapEntries(obj.dictionary as Record<string, unknown>));
      }
    } else {
      entries = parseMapEntries(obj);
    }
  } else {
    throw new Error('发音词典必须是 JSON 对象或规则数组');
  }

  return {
    entries,
    ...(normalizeMixedPauses ? { normalize_mixed_pauses: true } : {}),
    ...(source ? { source } : {}),
  };
}

/** 读取并解析指定的 pronunciation.json 文件。 */
export function loadPronunciationFile(file: string): PronunciationDictionary {
  let body: string;
  try {
    body = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`无法读取发音词典：${goPathError('open', file, err)}`, { cause: err });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (err) {
    throw new Error(`发音词典 ${file} 不是合法 JSON：${err instanceof Error ? err.message : String(err)}`, {
      cause: err,
    });
  }
  return parsePronunciationDictionary(parsed, file);
}

/** 发现项目发音词典：优先显式路径，缺省自动检查项目根目录 pronunciation.json。 */
export function discoverPronunciationDictionary(
  projectRoot: string,
  explicitPath?: string,
): PronunciationDictionary | null {
  if (explicitPath && explicitPath.trim() !== '') {
    const resolved = path.isAbsolute(explicitPath) ? explicitPath : path.resolve(projectRoot, explicitPath);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(resolved);
    } catch (err) {
      throw new Error(`无法读取发音词典：${goPathError('open', resolved, err)}`, { cause: err });
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`发音词典必须是普通文件（不能是符号链接或目录）：${resolved}`);
    }
    return loadPronunciationFile(resolved);
  }

  const candidate = path.join(projectRoot, DefaultPronunciationFile);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(candidate);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`无法检查默认发音词典：${goPathError('stat', candidate, err)}`, { cause: err });
  }
  if (stat.isSymbolicLink() || !stat.isFile()) return null;
  return loadPronunciationFile(candidate);
}

function isPausePunct(ch: string | undefined): boolean {
  return ch === '、' || ch === '·' || ch === '•';
}

function isHorizontalSpace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t';
}

/** 最长匹配优先、单遍无重叠替换，仅作用于送入 TTS 的 spokenText。 */
export function applyPronunciation(
  text: string,
  dict: PronunciationDictionary | null | undefined,
): PronunciationApplyResult {
  if (!dict || dict.entries.length === 0 || !text) {
    return { displayText: text, spokenText: text, applied: [] };
  }

  const compiled = dict.entries
    .filter((entry) => entry.display.length > 0)
    .map((entry) => {
      const chars = [...entry.display];
      const defaultBoundary = isAsciiAlnum(chars[0]) && isAsciiAlnum(chars.at(-1));
      return {
        display: entry.display,
        displayLower: entry.display.toLowerCase(),
        spoken: entry.spoken,
        len: chars.length,
        caseSensitive: entry.case_sensitive === true,
        wordBoundary: entry.word_boundary ?? defaultBoundary,
        normalizePause: entry.normalize_pause ?? dict.normalize_mixed_pauses === true,
      };
    })
    .sort((a, b) => b.len - a.len);

  const chars = [...text];
  const counts = new Map<string, AppliedPronunciation>();
  let out = '';
  let i = 0;

  while (i < chars.length) {
    let matchedRule: (typeof compiled)[number] | null = null;
    for (const rule of compiled) {
      if (i + rule.len > chars.length) continue;
      const slice = chars.slice(i, i + rule.len).join('');
      const eq = rule.caseSensitive ? slice === rule.display : slice.toLowerCase() === rule.displayLower;
      if (!eq) continue;
      if (rule.wordBoundary) {
        const prev = i > 0 ? chars[i - 1] : undefined;
        const next = i + rule.len < chars.length ? chars[i + rule.len] : undefined;
        if (isAsciiWordChar(prev) || isAsciiWordChar(next)) continue;
      }
      matchedRule = rule;
      break;
    }

    if (!matchedRule) {
      out += chars[i];
      i++;
      continue;
    }

    let nextIdx = i + matchedRule.len;
    let spoken = matchedRule.spoken;

    if (matchedRule.normalizePause) {
      // 剥离紧贴专有名词的装饰性引号/书名号，避免 TTS 停顿断裂。
      const lastOut = out.length > 0 ? [...out].at(-1) : undefined;
      const nextCh = nextIdx < chars.length ? chars[nextIdx] : undefined;
      if (WRAPPER_PAIRS.some(([open, close]) => lastOut === open && nextCh === close)) {
        out = [...out].slice(0, -1).join('');
        nextIdx++;
      }
      // 折叠紧邻混排词前后的重复空格或多余顿号。
      while (out.length > 0) {
        const prevChars = [...out];
        const prev1 = prevChars.at(-1);
        const prev2 = prevChars.at(-2);
        if (isHorizontalSpace(prev1) && (isHorizontalSpace(prev2) || isPausePunct(prev2))) {
          out = prevChars.slice(0, -1).join('');
          continue;
        }
        if (isHorizontalSpace(prev1) && isPureCjkOrSpace(spoken) && isHanChar(prev2)) {
          out = prevChars.slice(0, -1).join('');
          continue;
        }
        break;
      }
      spoken = spoken.replace(/[ \t]{2,}/g, ' ').trim();
      const spokenTail = [...spoken].at(-1);
      while (nextIdx < chars.length) {
        const cur = chars[nextIdx];
        const after = nextIdx + 1 < chars.length ? chars[nextIdx + 1] : undefined;
        if (isHorizontalSpace(cur) && (isHorizontalSpace(after) || isPausePunct(after))) {
          nextIdx++;
          continue;
        }
        if (isHorizontalSpace(cur) && isPureCjkOrSpace(spoken) && isHanChar(after) && isHanChar(spokenTail)) {
          nextIdx++;
          continue;
        }
        break;
      }
      if (isPausePunct(chars[nextIdx])) {
        spoken += chars[nextIdx];
        nextIdx++;
        while (nextIdx < chars.length && isHorizontalSpace(chars[nextIdx])) nextIdx++;
      }
    }

    out += spoken;
    const key = `${matchedRule.display}\0${matchedRule.spoken}`;
    const existing = counts.get(key);
    if (existing) existing.count++;
    else counts.set(key, { display: matchedRule.display, spoken: matchedRule.spoken, count: 1 });
    i = nextIdx;
  }

  return {
    displayText: text,
    spokenText: out,
    applied: [...counts.values()],
  };
}
