/**
 * Breeze TTS 2 的中文朗读安全网：
 *
 * mlx-audio 的 Breeze TTS 2 将原始 Unicode 文本直接送入 T5Gemma2 编码器，没有内置中文文本规范化
 * （TN）。在官方采样参数（temperature=0.9, top_p=1.0, repetition_penalty=1.0）下，中文语境中的
 * 阿拉伯小数、百分数与千分位整数容易触发数字错读、幻觉增字与前词重复。
 *
 * 这里只转换中文语境下语义明确的数字表达（百分数、小数、千分位数字、乘号 `×`），并严格跳过
 * 英文模型/版本号（DeepSeek V4.1、GPT-5.6、Claude Opus 5.5、GLM-5.3、FP8、INT4）、多点版本号
 * （0.6.5）和纯英文文本，避免把 `V` 后数字改成中文而触发 `V → Y` 误读。
 */

const DIGITS = '零一二三四五六七八九';
const MULTIPLY_SIGN = String.fromCodePoint(0x00d7);

/** 英文词后紧跟数值时允许放行的多字中文计量单位（无歧义）。 */
const MULTI_CHAR_UNITS = [
  '百分比',
  '百分点',
  '人民币',
  '毫升',
  '毫秒',
  '分钟',
  '小时',
  '厘米',
  '毫米',
  '微米',
  '纳米',
  '公里',
  '千米',
  '千克',
  '公斤',
  '千瓦',
  '兆瓦',
  '赫兹',
  '美元',
  '欧元',
  '英镑',
  '日元',
  '港币',
  '港元',
  '万元',
  '亿元',
  '万人',
  '亿人',
  '万次',
  '亿次',
  '人次',
];

/** 英文词后紧跟数值时的单字计量单位（需后接非汉字或常见边界后缀，避免误伤 `Opus 5.5 分别` / `Llama 3.1 分支`）。 */
const SINGLE_CHAR_UNITS = new Set([
  '分',
  '倍',
  '元',
  '块',
  '万',
  '亿',
  '秒',
  '天',
  '日',
  '周',
  '月',
  '年',
  '岁',
  '米',
  '克',
  '斤',
  '吨',
  '升',
  '度',
  '瓦',
  '伏',
  '安',
  '位',
  '个',
  '名',
  '例',
  '项',
  '道',
  '条',
  '次',
  '层',
  '级',
  '折',
  '帧',
  '页',
  '字',
  '行',
  '组',
  '种',
  '款',
  '台',
  '家',
  '人',
  '篇',
  '份',
  '张',
  '段',
  '句',
  '步',
  '轮',
  '遍',
]);

const SINGLE_UNIT_FOLLOWERS = new Set(['以', '左', '右', '多', '余', '内', '外', '之', '的', '到', '至', '和', '与']);

function isHanCode(cp: number): boolean {
  return (
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x20000 && cp <= 0x2ebef)
  );
}

function isAsciiLetter(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isAsciiDigit(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return code >= 0x30 && code <= 0x39;
}

function isHorizontalSpace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t';
}

function isHanChar(ch: string | undefined): boolean {
  if (!ch) return false;
  const cp = ch.codePointAt(0);
  return cp !== undefined && isHanCode(cp);
}

function isRangeConnector(ch: string | undefined): boolean {
  if (!ch) return false;
  const cp = ch.codePointAt(0);
  return cp === 0x2013 || cp === 0x2014 || cp === 0x007e || cp === 0xff5e;
}

function hasHan(text: string): boolean {
  for (const ch of text) {
    if (isHanChar(ch)) return true;
  }
  return false;
}

function sectionToChinese(n: number, isLeading: boolean): string {
  if (n <= 0) return '';
  const thousands = Math.floor(n / 1000);
  const hundreds = Math.floor((n % 1000) / 100);
  const tens = Math.floor((n % 100) / 10);
  const ones = n % 10;
  let out = '';
  let zeroPending = false;
  if (thousands > 0) {
    out += DIGITS[thousands] + '千';
  }
  if (hundreds > 0) {
    out += DIGITS[hundreds] + '百';
  } else if (out !== '') {
    zeroPending = true;
  }
  if (tens > 0) {
    if (zeroPending) {
      out += '零';
      zeroPending = false;
    }
    if (tens === 1 && out === '' && isLeading) out += '十';
    else out += DIGITS[tens] + '十';
  } else if (out !== '') {
    zeroPending = true;
  }
  if (ones > 0) {
    if (zeroPending) out += '零';
    out += DIGITS[ones];
  }
  return out;
}

/** 将非负整数（0 .. 999,999,999,999）转成标准中文读法；超出范围返回 null。 */
export function intToChinese(n: number): string | null {
  if (!Number.isInteger(n) || n < 0 || n >= 1e12) return null;
  if (n === 0) return '零';
  const yi = Math.floor(n / 1e8);
  const wan = Math.floor((n % 1e8) / 1e4);
  const rest = n % 1e4;
  let out = '';
  if (yi > 0) out += sectionToChinese(yi, true) + '亿';
  if (wan > 0) {
    if (out !== '' && wan < 1000) out += '零';
    out += sectionToChinese(wan, out === '') + '万';
  }
  if (rest > 0) {
    if (out !== '' && (wan === 0 || rest < 1000)) out += '零';
    out += sectionToChinese(rest, out === '');
  }
  return out;
}

function numericToChinese(intPart: string, fracPart?: string): string | null {
  const cleanInt = intPart.replace(/,/g, '');
  if (cleanInt.length > 1 && cleanInt.startsWith('0')) return null;
  const intText = intToChinese(Number(cleanInt));
  if (intText === null) return null;
  if (!fracPart) return intText;
  let fracText = '';
  for (const ch of fracPart) {
    if (!isAsciiDigit(ch)) return null;
    fracText += DIGITS[ch.charCodeAt(0) - 0x30];
  }
  return `${intText}点${fracText}`;
}

function prevNonSpaceIndex(text: string, idx: number): number {
  let i = idx - 1;
  while (i >= 0 && isHorizontalSpace(text[i])) i--;
  return i;
}

function nextNonSpaceIndex(text: string, idx: number): number {
  let i = idx;
  while (i < text.length && isHorizontalSpace(text[i])) i++;
  return i;
}

function hasAnyChineseUnit(text: string, idx: number): boolean {
  for (const unit of MULTI_CHAR_UNITS) {
    if (text.startsWith(unit, idx)) return true;
  }
  const ch = text[idx];
  return Boolean(ch && SINGLE_CHAR_UNITS.has(ch));
}

function startsWithChineseUnit(text: string, idx: number): boolean {
  for (const unit of MULTI_CHAR_UNITS) {
    if (text.startsWith(unit, idx)) return true;
  }
  const ch = text[idx];
  if (!ch || !SINGLE_CHAR_UNITS.has(ch)) return false;
  const after = text[idx + 1];
  return !isHanChar(after) || SINGLE_UNIT_FOLLOWERS.has(after ?? '');
}

function isSignAllowedBefore(text: string, signIdx: number): boolean {
  if (signIdx <= 0) return true;
  const prev = text[signIdx - 1];
  return !isAsciiLetter(prev) && !isAsciiDigit(prev);
}

function isTokenBoundaryLeft(text: string, startIdx: number): boolean {
  if (startIdx <= 0) return true;
  const prev = text[startIdx - 1];
  return !isAsciiLetter(prev) && !isAsciiDigit(prev) && prev !== '.' && prev !== '_' && prev !== '-';
}

function isTokenBoundaryRight(text: string, endIdx: number): boolean {
  if (endIdx >= text.length) return true;
  const next = text[endIdx];
  return !isAsciiLetter(next) && !isAsciiDigit(next) && next !== '.' && next !== '_';
}

interface MatchReplacement {
  start: number;
  end: number;
  spoken: string;
}

function trimAdjacentCjkSpaces(text: string, start: number, end: number, spoken: string): MatchReplacement {
  let left = start;
  while (left > 0 && isHorizontalSpace(text[left - 1])) left--;
  const keepLeft = left < start && left > 0 && isHanChar(text[left - 1]) ? left : start;

  let right = end;
  while (right < text.length && isHorizontalSpace(text[right])) right++;
  const keepRight = right > end && right < text.length && isHanChar(text[right]) ? right : end;

  return { start: keepLeft, end: keepRight, spoken };
}

function normalizeMultiply(text: string): string {
  const pattern = new RegExp(`(\\d{1,4})[ \\t]*${MULTIPLY_SIGN}[ \\t]*(\\d{1,4})`, 'g');
  const edits: MatchReplacement[] = [];
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (!isTokenBoundaryLeft(text, start) || !isTokenBoundaryRight(text, end)) continue;
    const a = intToChinese(Number(match[1]));
    const b = intToChinese(Number(match[2]));
    if (!a || !b) continue;
    edits.push(trimAdjacentCjkSpaces(text, start, end, `${a}乘${b}`));
  }
  return applyEdits(text, edits);
}

function normalizeNumbers(text: string): string {
  // 匹配：可选正负号 + (千分位整数 或 普通整数) + 可选小数 + 可选百分号
  const pattern = /([+-]?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(%?)/g;
  const edits: MatchReplacement[] = [];
  for (const match of text.matchAll(pattern)) {
    const rawSign = match[1];
    const intPart = match[2];
    const fracPart = match[3];
    const percent = match[4];

    const hasComma = intPart.includes(',');
    const hasDecimal = fracPart !== undefined;
    const isPercent = percent === '%';
    if (!isPercent && !hasDecimal && !hasComma) continue;

    // 限制小数位在 1..4 位，避免误改 5 位论文号（如 arXiv 2611.21218）等编号。
    if (hasDecimal && (fracPart.length < 1 || fracPart.length > 4)) continue;

    const rawStart = match.index ?? 0;
    const signUsable = rawSign !== '' && isSignAllowedBefore(text, rawStart);
    const start = signUsable ? rawStart : rawStart + rawSign.length;
    const end = rawStart + match[0].length;

    if (!isTokenBoundaryLeft(text, start)) continue;
    if (isPercent) {
      if (end < text.length && (isAsciiLetter(text[end]) || isAsciiDigit(text[end]))) continue;
    } else if (!isTokenBoundaryRight(text, end)) {
      continue;
    }

    const prevIdx = prevNonSpaceIndex(text, start);
    const nextIdx = nextNonSpaceIndex(text, end);
    const prevChar = prevIdx >= 0 ? text[prevIdx] : undefined;
    const nextChar = nextIdx < text.length ? text[nextIdx] : undefined;

    if (!isPercent) {
      const precededByLatin = isAsciiLetter(prevChar);
      const followedByUnit = nextIdx < text.length && startsWithChineseUnit(text, nextIdx);
      // 跳过 `Claude Opus 5.5`、`Qwen 2.5`、`GPT 5.6 Luna` 这类紧跟英文词后的版本号，
      // 但放行 `GPT-6 Astra 45.1 分` 这类明确带中文计量单位的数值。
      if (precededByLatin && !followedByUnit) continue;

      // 纯千分位整数（无小数点与百分号）要求后接中文计量单位/量词，避免把 `取值分别为100,200,300。`
      // 这类逗号枚举误合并成单个大整数，同时放行 `现有1,034道任务`、`12,500 名患者` 等真实数量表达。
      if (hasComma && !hasDecimal && (nextIdx >= text.length || !hasAnyChineseUnit(text, nextIdx))) continue;

      const precededByHan = isHanChar(prevChar);
      const followedByHan = isHanChar(nextChar);
      const rangeBridge =
        isRangeConnector(prevChar) ||
        (isRangeConnector(nextChar) &&
          nextIdx + 1 < text.length &&
          isAsciiDigit(text[nextNonSpaceIndex(text, nextIdx + 1)]));
      if (!precededByHan && !followedByHan && !rangeBridge) continue;
    }

    const numText = numericToChinese(intPart, fracPart);
    if (!numText) continue;
    const signText = signUsable ? (rawSign === '-' ? '负' : '正') : '';
    const spoken = isPercent ? `${signText}百分之${numText}` : `${signText}${numText}`;
    edits.push(trimAdjacentCjkSpaces(text, start, end, spoken));
  }
  return applyEdits(text, edits);
}

function applyEdits(text: string, edits: MatchReplacement[]): string {
  if (edits.length === 0) return text;
  let out = '';
  let cursor = 0;
  for (const edit of edits) {
    if (edit.start < cursor) continue;
    out += text.slice(cursor, edit.start) + edit.spoken;
    cursor = edit.end;
  }
  return out + text.slice(cursor);
}

/** 将中文语境下 Breeze TTS 2 易误读的百分数、小数、千分位整数与乘号规范化为中文朗读写法。 */
export function normalizeBreezeText(text: string): string {
  if (!text || !hasHan(text)) return text;
  return normalizeNumbers(normalizeMultiply(text));
}
