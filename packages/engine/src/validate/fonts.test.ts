import { describe, expect, it } from 'vitest';
import {
  autoEmbeddedFonts,
  canonicalFontAliases,
  canonicalFonts,
  genericFontFamilies,
  isAutoEmbeddedFont,
  normalizeFontFamily,
  resolveCanonicalFont,
} from './fonts';

describe('HyperFrames 0.10.71 canonical fonts & aliases', () => {
  it('contains all 21 CANONICAL_FONTS including Simplified/Traditional Chinese and Korean', () => {
    expect(Object.keys(canonicalFonts)).toHaveLength(21);
    expect(autoEmbeddedFonts.size).toBe(21);
    for (const family of [
      'inter',
      'noto sans jp',
      'noto sans sc',
      'noto sans tc',
      'noto sans kr',
      'jetbrains mono',
      'eb garamond',
      'poppins',
    ]) {
      expect(autoEmbeddedFonts.has(family), family).toBe(true);
      expect(isAutoEmbeddedFont(family), family).toBe(true);
    }
  });

  it('every alias resolves to a valid canonical font and never shadows a CSS generic family', () => {
    for (const [alias, slug] of Object.entries(canonicalFontAliases)) {
      expect(canonicalFonts[slug], `alias ${alias} -> ${slug}`).toBeDefined();
      expect(genericFontFamilies.has(alias), `alias ${alias} collides with CSS generic family`).toBe(false);
    }
  });

  it.each([
    ['Noto Sans SC', 'noto-sans-sc', 'Noto Sans SC'],
    ['"PingFang SC"', 'noto-sans-sc', 'Noto Sans SC'],
    ['苹方-简', 'noto-sans-sc', 'Noto Sans SC'],
    ['Microsoft YaHei', 'noto-sans-sc', 'Noto Sans SC'],
    ['微软雅黑', 'noto-sans-sc', 'Noto Sans SC'],
    ['思源黑体', 'noto-sans-sc', 'Noto Sans SC'],
    ['宋体', 'noto-sans-sc', 'Noto Sans SC'],
    ['Noto Sans TC', 'noto-sans-tc', 'Noto Sans TC'],
    ['PingFang TC', 'noto-sans-tc', 'Noto Sans TC'],
    ['微軟正黑體', 'noto-sans-tc', 'Noto Sans TC'],
    ['標楷體', 'noto-sans-tc', 'Noto Sans TC'],
    ['Noto Sans KR', 'noto-sans-kr', 'Noto Sans KR'],
    ['Apple SD Gothic Neo', 'noto-sans-kr', 'Noto Sans KR'],
    ['Malgun Gothic', 'noto-sans-kr', 'Noto Sans KR'],
    ['맑은 고딕', 'noto-sans-kr', 'Noto Sans KR'],
    ['나눔고딕', 'noto-sans-kr', 'Noto Sans KR'],
    ['Hiragino Sans', 'noto-sans-jp', 'Noto Sans JP'],
    ['Meiryo UI', 'noto-sans-jp', 'Noto Sans JP'],
    ['Helvetica Neue', 'inter', 'Inter'],
    ['Menlo', 'jetbrains-mono', 'JetBrains Mono'],
    ['Times New Roman', 'eb-garamond', 'EB Garamond'],
  ])('resolves %s to %s (%s)', (input, wantSlug, wantDisplay) => {
    const info = resolveCanonicalFont(input);
    expect(info?.slug).toBe(wantSlug);
    expect(info?.displayName).toBe(wantDisplay);
    expect(isAutoEmbeddedFont(input, true)).toBe(true);
  });

  it('distinguishes canonical names from aliases and ignores generic or unknown families', () => {
    expect(normalizeFontFamily('  "Noto Sans SC"  ')).toBe('noto sans sc');
    expect(isAutoEmbeddedFont('PingFang SC')).toBe(false);
    expect(isAutoEmbeddedFont('PingFang SC', true)).toBe(true);
    expect(resolveCanonicalFont('sans-serif')).toBeUndefined();
    expect(resolveCanonicalFont('fangsong')).toBeUndefined();
    expect(resolveCanonicalFont('NonExistent Custom Display')).toBeUndefined();
    expect(isAutoEmbeddedFont('NonExistent Custom Display', true)).toBe(false);
    // 原型链属性不能被误判为已登记别名。
    for (const protoKey of ['constructor', '__proto__', 'toString']) {
      expect(resolveCanonicalFont(protoKey), protoKey).toBeUndefined();
      expect(isAutoEmbeddedFont(protoKey, true), protoKey).toBe(false);
    }
  });
});
