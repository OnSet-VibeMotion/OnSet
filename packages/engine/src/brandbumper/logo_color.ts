/**
 * 确定性品牌色彩解析与主强调色提取（零随机、纯 Node 实现）。
 *
 * 用于从 SVG / PNG 品牌 Logo 中确定性挑选高辨识度的强调色（过滤近黑、近白与低饱和灰），
 * 并检测 Logo 是否偏暗，以便在深色影院舞台上自动启用柔和亮底徽章保证对比度。
 */

/** 未提供强调色且 Logo 为纯黑白/单色时的兜底片场暖金强调色。 */
export const DefaultBrandAccent = '#e5a948';

export interface RgbSample {
  r: number;
  g: number;
  b: number;
  weight?: number;
}

export interface AccentAnalysis {
  /** 提取出的主强调色（小写 #rrggbb）；若全部为无彩色黑白灰则返回 null。 */
  accent: string | null;
  /** 加权平均亮度是否偏暗（< 0.34），用于在深色影院底上启用柔光徽章托底。 */
  isDark: boolean;
  /** 参与统计的有效样本数。 */
  sampleCount: number;
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

export function rgbToHex(r: number, g: number, b: number): string {
  const hex = (n: number) => clampByte(n).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

/** 解析 #RGB、#RRGGBB、rgb(r,g,b)、rgba(r,g,b,a)；不支持的写法返回 null。 */
export function parseCssColor(raw: string): [number, number, number] | null {
  const v = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(v)) {
    return [Number.parseInt(v[1]! + v[1]!, 16), Number.parseInt(v[2]! + v[2]!, 16), Number.parseInt(v[3]! + v[3]!, 16)];
  }
  if (/^#[0-9a-f]{6}$/.test(v)) {
    return [Number.parseInt(v.slice(1, 3), 16), Number.parseInt(v.slice(3, 5), 16), Number.parseInt(v.slice(5, 7), 16)];
  }
  const rgb = /^rgba?\(\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/.exec(v);
  if (rgb) {
    const alphaRaw = rgb[4];
    if (alphaRaw !== undefined) {
      const a = alphaRaw.endsWith('%') ? Number(alphaRaw.slice(0, -1)) / 100 : Number(alphaRaw);
      if (!Number.isFinite(a) || a < 0.08) return null;
    }
    const r = Number(rgb[1]);
    const g = Number(rgb[2]);
    const b = Number(rgb[3]);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [clampByte(r), clampByte(g), clampByte(b)];
    }
  }
  return null;
}

/** 将 sRGB [0..255] 转为 HSL [0..1, 0..1, 0..1]。 */
export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = clampByte(r) / 255;
  const gn = clampByte(g) / 255;
  const bn = clampByte(b) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h / 6, s, l];
}

/** 计算 sRGB 近似感知亮度 [0..1]。 */
export function perceivedLuminance(r: number, g: number, b: number): number {
  return (0.2126 * clampByte(r) + 0.7152 * clampByte(g) + 0.0722 * clampByte(b)) / 255;
}

/**
 * 从 RGB 样本集合中确定性提取主强调色与明暗倾向：
 * - 按 4-bit 量化桶聚合，消除轻微抗锯齿噪声；
 * - 过滤过暗、过亮与低饱和灰；
 * - 综合权重、饱和度与中等明度打分，同分按十六进制字典序稳定打破平局。
 */
export function selectDominantAccentColor(samples: readonly RgbSample[]): AccentAnalysis {
  if (samples.length === 0) return { accent: null, isDark: false, sampleCount: 0 };

  interface Bucket {
    sumR: number;
    sumG: number;
    sumB: number;
    weight: number;
  }
  const buckets = new Map<number, Bucket>();
  let totalWeight = 0;
  let lumSum = 0;

  for (const s of samples) {
    const w = s.weight ?? 1;
    if (!Number.isFinite(w) || w <= 0) continue;
    const r = clampByte(s.r);
    const g = clampByte(s.g);
    const b = clampByte(s.b);
    totalWeight += w;
    lumSum += perceivedLuminance(r, g, b) * w;

    const [, sat, lit] = rgbToHsl(r, g, b);
    if (sat < 0.18 || lit < 0.14 || lit > 0.9) continue;

    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const existing = buckets.get(key);
    if (existing) {
      existing.sumR += r * w;
      existing.sumG += g * w;
      existing.sumB += b * w;
      existing.weight += w;
    } else {
      buckets.set(key, { sumR: r * w, sumG: g * w, sumB: b * w, weight: w });
    }
  }

  const isDark = totalWeight > 0 ? lumSum / totalWeight < 0.34 : false;
  let bestHex: string | null = null;
  let bestScore = -1;

  for (const bucket of buckets.values()) {
    const r = bucket.sumR / bucket.weight;
    const g = bucket.sumG / bucket.weight;
    const b = bucket.sumB / bucket.weight;
    const [, sat, lit] = rgbToHsl(r, g, b);
    const hex = rgbToHex(r, g, b);
    // 偏好中等明度（~0.52）与较高饱和度，兼顾主面积权重。
    const lightnessFactor = Math.max(0.2, 1 - Math.abs(lit - 0.52) * 1.15);
    const score = bucket.weight * (0.35 + 0.65 * sat) * lightnessFactor;
    if (score > bestScore + 1e-9 || (Math.abs(score - bestScore) <= 1e-9 && bestHex !== null && hex < bestHex)) {
      bestScore = score;
      bestHex = hex;
    }
  }

  return { accent: bestHex, isDark, sampleCount: samples.length };
}
