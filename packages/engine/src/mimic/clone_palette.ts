import { goRound } from '../gofmt';
import type { ClonePlan, MimicBrandKit, MimicMode } from './clone_types';
import { contrastRatio, hexOf, relativeLuminance, rgbOfHex, rgbToOklab } from './palette';
import type { PaletteSwatch, StylePalette } from './types';

function color(value: string | undefined, fallback: string, name: string): string {
  if (value === undefined) return fallback;
  if (!/^#[0-9a-fA-F]{6}$/.test(value)) throw new Error(`${name} 必须是 #rrggbb 颜色`);
  return value.toLowerCase();
}

function label(value: string | undefined, name: string): string | undefined {
  if (value === undefined) return undefined;
  const clean = value.trim();
  if (!clean || [...clean].length > 80 || /[\x00-\x1f\x7f]/.test(clean))
    throw new Error(`${name} 必须是 1..80 字符的单行文本`);
  return clean;
}

export function normalizeBrandKit(kit: MimicBrandKit | undefined): MimicBrandKit | undefined {
  if (!kit) return undefined;
  return {
    primary: kit.primary === undefined ? undefined : color(kit.primary, '', 'brandKit.primary'),
    accent: kit.accent === undefined ? undefined : color(kit.accent, '', 'brandKit.accent'),
    background: kit.background === undefined ? undefined : color(kit.background, '', 'brandKit.background'),
    ink: kit.ink === undefined ? undefined : color(kit.ink, '', 'brandKit.ink'),
    brandName: label(kit.brandName, 'brandKit.brandName'),
    font: label(kit.font, 'brandKit.font'),
  };
}

function mix(a: string, b: string, amount: number): string {
  const left = rgbOfHex(a);
  const right = rgbOfHex(b);
  return hexOf(left.map((value, index) => value * (1 - amount) + right[index]! * amount) as [number, number, number]);
}

function paletteSwatches(colors: string[]): PaletteSwatch[] {
  const unique = [...new Set(colors)];
  const shares = [0.4, 0.18, 0.16, 0.1, 0.1, 0.06];
  return unique.map((hex, index) => {
    const lab = rgbToOklab(rgbOfHex(hex));
    return {
      hex,
      share: goRound((shares[index] ?? 0.04) * 1e6) / 1e6,
      oklab: [lab.l, lab.a, lab.b].map((value) => goRound(value * 1e6) / 1e6 + 0) as [number, number, number],
    };
  });
}

export function effectivePalette(
  reference: StylePalette,
  kit: MimicBrandKit | undefined,
  mode: MimicMode,
): { palette: StylePalette; wcagContrast: ClonePlan['wcagContrast'] } {
  if (mode === 'clone' || !kit) {
    const ratio = contrastRatio(reference.background, reference.ink);
    return {
      palette: reference,
      wcagContrast: { ratio: goRound(ratio * 1e6) / 1e6, minimum: 4.5, passed: ratio >= 4.5, adjusted: false },
    };
  }
  const background = color(kit.background, reference.background, 'brandKit.background');
  const primary = color(kit.primary, reference.primary, 'brandKit.primary');
  const accent = color(kit.accent, reference.accent, 'brandKit.accent');
  const requestedInk = color(kit.ink, reference.ink, 'brandKit.ink');
  const black = contrastRatio(background, '#000000');
  const white = contrastRatio(background, '#ffffff');
  const safeInk = black >= white ? '#000000' : '#ffffff';
  const adjusted = contrastRatio(background, requestedInk) < 4.5;
  const ink = adjusted ? safeInk : requestedInk;
  const surface = mix(background, ink, 0.07);
  const secondary = mix(primary, background, 0.35);
  const ratio = contrastRatio(background, ink);
  const palette: StylePalette = {
    background,
    surface,
    primary,
    secondary,
    accent,
    ink,
    inkMuted: mix(ink, background, 0.38),
    mood: relativeLuminance(background) < 0.38 ? 'dark' : 'light',
    contrastRatio: goRound(ratio * 1e6) / 1e6 + 0,
    swatches: paletteSwatches([background, surface, primary, secondary, accent, ink]),
  };
  return {
    palette,
    wcagContrast: { ratio: palette.contrastRatio, minimum: 4.5, passed: ratio >= 4.5, adjusted },
  };
}
