/**
 * 乐理基础、和弦/音名解析、欧几里得节奏（Bjorklund）与小节区间门控（during）解析器。
 */
import { type BarRange, MusicScoreError } from './types';

const NoteBaseSemitone: Readonly<Record<string, number>> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

export const ScaleIntervals: Readonly<Record<string, readonly number[]>> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  harmonic_minor: [0, 2, 3, 5, 7, 8, 11],
  pentatonic_major: [0, 2, 4, 7, 9],
  pentatonic_minor: [0, 3, 5, 7, 10],
};

const ChordQualities: Readonly<Record<string, readonly number[]>> = {
  '': [0, 4, 7],
  maj: [0, 4, 7],
  M: [0, 4, 7],
  m: [0, 3, 7],
  min: [0, 3, 7],
  dim: [0, 3, 6],
  aug: [0, 4, 8],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  pow: [0, 7],
  '7': [0, 4, 7, 10],
  dom7: [0, 4, 7, 10],
  maj7: [0, 4, 7, 11],
  M7: [0, 4, 7, 11],
  m7: [0, 3, 7, 10],
  min7: [0, 3, 7, 10],
  m7b5: [0, 3, 6, 10],
  dim7: [0, 3, 6, 9],
  mMaj7: [0, 3, 7, 11],
  maj6: [0, 4, 7, 9],
  m6: [0, 3, 7, 9],
  '9': [0, 4, 7, 10, 14],
  maj9: [0, 4, 7, 11, 14],
  M9: [0, 4, 7, 11, 14],
  m9: [0, 3, 7, 10, 14],
  min9: [0, 3, 7, 10, 14],
  add9: [0, 4, 7, 14],
  madd9: [0, 3, 7, 14],
  '11': [0, 4, 7, 10, 14, 17],
  m11: [0, 3, 7, 10, 14, 17],
  '13': [0, 4, 7, 10, 14, 21],
  '7sus4': [0, 5, 7, 10],
};

/** 确定性 Bjorklund 欧几里得节奏展开：将 pulses 个击打尽可能均匀分配到 steps 个步长中，支持可选旋转。 */
export function bjorklund(pulses: number, steps: number, rotation = 0): boolean[] {
  if (!Number.isInteger(steps) || steps < 1 || steps > 64) {
    throw new RangeError(`欧几里得步数 steps 必须是 1..64 的整数，收到 ${String(steps)}`);
  }
  if (!Number.isInteger(pulses) || pulses < 0 || pulses > steps) {
    throw new RangeError(`欧几里得脉冲数 pulses 必须是 0..${steps} 的整数，收到 ${String(pulses)}`);
  }
  if (!Number.isInteger(rotation)) {
    throw new RangeError(`欧几里得旋转偏移必须是整数，收到 ${String(rotation)}`);
  }
  if (pulses === 0) return Array.from({ length: steps }, () => false);
  if (pulses === steps) return Array.from({ length: steps }, () => true);

  let groups: number[][] = [];
  for (let i = 0; i < pulses; i++) groups.push([1]);
  let remainders: number[][] = [];
  for (let i = 0; i < steps - pulses; i++) remainders.push([0]);

  while (remainders.length > 1) {
    const count = Math.min(groups.length, remainders.length);
    const nextGroups: number[][] = [];
    for (let i = 0; i < count; i++) {
      nextGroups.push([...groups[i]!, ...remainders[i]!]);
    }
    const leftover = groups.length > count ? groups.slice(count) : remainders.slice(count);
    groups = nextGroups;
    remainders = leftover;
  }

  const flat: boolean[] = [];
  for (const g of groups) for (const v of g) flat.push(v === 1);
  for (const r of remainders) for (const v of r) flat.push(v === 1);

  const shift = ((rotation % steps) + steps) % steps;
  if (shift === 0) return flat;
  return [...flat.slice(steps - shift), ...flat.slice(0, steps - shift)];
}

/** 将 MIDI 编号转换为 12 平均律频率（A4 = 69 = 440Hz）。 */
export function midiToFreq(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

/** 解析单个音名（如 C4、F#3、Bb2、G5），返回 MIDI 编号；不匹配时返回 null。 */
export function parseNoteName(token: string): number | null {
  const m = /^([A-Ga-g])([#b]?)([0-6])$/.exec(token);
  if (!m) return null;
  const base = NoteBaseSemitone[m[1]!.toUpperCase()];
  if (base === undefined) return null;
  const accidental = m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0;
  const octave = Number(m[3]);
  const midi = (octave + 1) * 12 + base + accidental;
  return midi >= 0 && midi <= 127 ? midi : null;
}

/** 解析音高类（如 C、F#、Bb），返回 0..11 半音值。 */
export function parsePitchClass(token: string): number | null {
  const m = /^([A-G])([#b]?)$/.exec(token);
  if (!m) return null;
  const base = NoteBaseSemitone[m[1]!];
  if (base === undefined) return null;
  const accidental = m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0;
  return (base + accidental + 12) % 12;
}

/**
 * 解析和弦记号（如 Cm7、Abmaj7、Fm7、G7、Dmaj9、A/C#、Bbmaj7），返回按低到高排列的 MIDI 音符数组。
 * 不匹配合法和弦时返回 null。
 */
export function parseChord(token: string, defaultOctave = 3): number[] | null {
  const slashIdx = token.indexOf('/');
  const mainPart = slashIdx >= 0 ? token.slice(0, slashIdx) : token;
  const bassPart = slashIdx >= 0 ? token.slice(slashIdx + 1) : '';
  if (slashIdx >= 0 && bassPart === '') return null;

  const m = /^([A-G])([#b]?)(.*)$/.exec(mainPart);
  if (!m) return null;
  const rootPc = parsePitchClass(`${m[1]}${m[2]}`);
  if (rootPc === null) return null;
  const quality = m[3]!;
  const intervals = ChordQualities[quality];
  if (!intervals) return null;

  const rootMidi = (defaultOctave + 1) * 12 + rootPc;
  const notes = intervals.map((iv) => rootMidi + iv).filter((n) => n >= 0 && n <= 127);

  if (bassPart !== '') {
    const bassPc = parsePitchClass(bassPart);
    if (bassPc === null) return null;
    let bassMidi = defaultOctave * 12 + bassPc;
    while (bassMidi >= rootMidi) bassMidi -= 12;
    while (bassMidi < rootMidi - 12) bassMidi += 12;
    if (bassMidi >= 0 && bassMidi <= 127) {
      notes.unshift(bassMidi);
    }
  }
  return notes;
}

/** 解析调性与音阶（支持 key="Cm" 自动推导 minor，或 key="D" + scale="lydian"）。 */
export function resolveKeyScale(
  rawKey?: string,
  rawScale?: string,
): { key: string; scale: string; rootPc: number; intervals: readonly number[] } {
  const keyText = (rawKey ?? 'C').trim();
  const m = /^([A-G])([#b]?)(m|min|maj)?$/.exec(keyText);
  if (!m) {
    throw new MusicScoreError(`非法调性 key："${keyText}"（示例：C、Am、F#、Bb、Cm）`, {
      path: 'key',
      field: 'key',
    });
  }
  const rootPc = parsePitchClass(`${m[1]}${m[2]}`)!;
  const inferredScale = m[3] === 'm' || m[3] === 'min' ? 'minor' : 'major';
  const scaleName = (rawScale ?? inferredScale).trim().toLowerCase();
  const intervals = ScaleIntervals[scaleName];
  if (!intervals) {
    throw new MusicScoreError(
      `不支持的音阶 scale："${scaleName}"（可选：${Object.keys(ScaleIntervals).join(' / ')}）`,
      {
        path: 'scale',
        field: 'scale',
      },
    );
  }
  return { key: `${m[1]}${m[2]}`, scale: scaleName, rootPc, intervals };
}

/** 解析音阶度数记号（d0..d14 或 d-1 等，按调性映射为 MIDI 音符）。 */
export function parseScaleDegree(
  token: string,
  rootPc: number,
  intervals: readonly number[],
  defaultOctave = 4,
): number | null {
  const m = /^d(-?\d+)$/.exec(token);
  if (!m) return null;
  const deg = Number(m[1]);
  const n = intervals.length;
  const octaveShift = Math.floor(deg / n);
  const idx = ((deg % n) + n) % n;
  const midi = (defaultOctave + 1 + octaveShift) * 12 + rootPc + intervals[idx]!;
  return midi >= 0 && midi <= 127 ? midi : null;
}

/** 解析拍号（如 "4/4"、"3/4"、"6/8" 或 [4, 4]）。 */
export function parseTimeSignature(raw: unknown): [number, number] {
  if (raw === undefined) return [4, 4];
  let num: number;
  let den: number;
  if (typeof raw === 'string') {
    const m = /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(raw);
    if (!m) {
      throw new MusicScoreError(`非法拍号 time_signature："${raw}"（格式应为 "4/4" 或 "3/4"）`, {
        path: 'time_signature',
        field: 'time_signature',
      });
    }
    num = Number(m[1]);
    den = Number(m[2]);
  } else if (Array.isArray(raw) && raw.length === 2 && typeof raw[0] === 'number' && typeof raw[1] === 'number') {
    num = raw[0];
    den = raw[1];
  } else {
    throw new MusicScoreError('time_signature 必须是 "4/4" 字符串或 [numerator, denominator] 二元数组', {
      path: 'time_signature',
      field: 'time_signature',
    });
  }
  if (!Number.isInteger(num) || num < 1 || num > 16) {
    throw new MusicScoreError(`拍号分子必须在 1..16 的整数范围内，收到 ${String(num)}`, {
      path: 'time_signature',
      field: 'time_signature',
    });
  }
  if (!Number.isInteger(den) || ![1, 2, 4, 8, 16].includes(den)) {
    throw new MusicScoreError(`拍号分母必须是 1/2/4/8/16，收到 ${String(den)}`, {
      path: 'time_signature',
      field: 'time_signature',
    });
  }
  return [num, den];
}

/**
 * 解析小节区间门控字符串（如 "0-4 6-8"、"0-4, 6-8"、"2"），0-indexed 左闭右开 [start, end)。
 * 越界、反向或非法语法直接抛出带精确轨道路径的 MusicScoreError。
 */
export function parseDuringRanges(
  during: string,
  totalBars: number,
  pathPrefix: string,
  trackName?: string,
): BarRange[] {
  const trimmed = during.trim();
  if (trimmed === '') {
    throw new MusicScoreError('during 不能为空字符串（省略该字段即表示全曲启用）', {
      path: `${pathPrefix}.during`,
      track: trackName,
      field: 'during',
    });
  }
  const parts = trimmed.split(/[\s,]+/).filter(Boolean);
  const rawRanges: BarRange[] = [];
  for (const part of parts) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) {
      throw new MusicScoreError(`非法小节区间语法 "${part}"（应为 "start-end" 或单小节整数，如 "0-4 6-8"）`, {
        path: `${pathPrefix}.during`,
        track: trackName,
        field: 'during',
      });
    }
    const start = Number(m[1]);
    const end = m[2] !== undefined ? Number(m[2]) : start + 1;
    if (start < 0 || end <= start || end > totalBars) {
      throw new MusicScoreError(`小节区间 "${part}" 越界或无效（需满足 0 <= start < end <= ${totalBars}，左闭右开）`, {
        path: `${pathPrefix}.during`,
        track: trackName,
        field: 'during',
      });
    }
    rawRanges.push({ start_bar: start, end_bar: end });
  }
  rawRanges.sort((a, b) => a.start_bar - b.start_bar || a.end_bar - b.end_bar);
  const merged: BarRange[] = [rawRanges[0]!];
  for (let i = 1; i < rawRanges.length; i++) {
    const prev = merged[merged.length - 1]!;
    const cur = rawRanges[i]!;
    if (cur.start_bar <= prev.end_bar) {
      prev.end_bar = Math.max(prev.end_bar, cur.end_bar);
    } else {
      merged.push(cur);
    }
  }
  return merged;
}

/** 判断指定 0-indexed 小节是否落在门控活跃区间内。 */
export function isBarInRanges(bar: number, ranges: readonly BarRange[]): boolean {
  for (const r of ranges) {
    if (bar >= r.start_bar && bar < r.end_bar) return true;
  }
  return false;
}
