import { goRound } from '../gofmt';
import type { RgbFrame } from '../mediaprobe/rgb_frames';
import type { FrameMetric } from './cuts';
import type { CutAlignment, MotionAdherence, SeamCleanliness } from './diff_types';
import { rgbOfHex, rgbToOklab } from './palette';
import type { Cadence, MimicTransition, MotionLevel, MotionProfile, StylePalette } from './types';

export const round6 = (value: number): number => goRound(value * 1e6) / 1e6 + 0;
export const score = (value: number): number => round6(Math.max(0, Math.min(100, value)));

export interface CutMatch {
  referenceIndex: number;
  candidateIndex: number;
  offsetMs: number;
}

export function alignCuts(
  reference: MimicTransition[],
  candidate: MimicTransition[],
): {
  alignment: CutAlignment;
  matches: CutMatch[];
} {
  const used = new Set<number>();
  const matches: CutMatch[] = [];
  const missingCuts: number[] = [];
  reference.forEach((cut, referenceIndex) => {
    let best = -1;
    let offset = Infinity;
    candidate.forEach((item, candidateIndex) => {
      const distance = Math.abs(item.atSec - cut.atSec) * 1000;
      if (!used.has(candidateIndex) && distance < offset) {
        best = candidateIndex;
        offset = distance;
      }
    });
    if (best < 0 || offset > 750) missingCuts.push(referenceIndex);
    else {
      used.add(best);
      matches.push({ referenceIndex, candidateIndex: best, offsetMs: round6(offset) });
    }
  });
  const extraCuts = candidate.map((_, index) => index).filter((index) => !used.has(index));
  const offsets = matches.map((match) => match.offsetMs).sort((a, b) => a - b);
  const middle = Math.floor(offsets.length / 2);
  const median =
    offsets.length === 0 ? 0 : offsets.length % 2 ? offsets[middle]! : (offsets[middle - 1]! + offsets[middle]!) / 2;
  const quality = matches.reduce((sum, match) => sum + Math.max(0, 1 - match.offsetMs / 250), 0);
  const denominator = reference.length + extraCuts.length;
  return {
    alignment: {
      medianOffsetMs: round6(median),
      maxOffsetMs: offsets.at(-1) ?? 0,
      matchedCuts: matches.length,
      missingCuts,
      extraCuts,
      cutScore: denominator === 0 ? 100 : score((quality / denominator) * 100),
    },
    matches,
  };
}

function labDistance(a: string, b: string): number {
  const left = rgbToOklab(rgbOfHex(a));
  const right = rgbToOklab(rgbOfHex(b));
  return Math.hypot(left.l - right.l, left.a - right.a, left.b - right.b);
}

export function paletteDistance(reference: string[], candidate: string[]): number {
  if (reference.length === 0 || candidate.length === 0) return 1;
  const nearest = (from: string[], to: string[]) =>
    from.reduce((sum, hex) => sum + Math.min(...to.map((other) => labDistance(hex, other))), 0) / from.length;
  return round6((nearest(reference, candidate) + nearest(candidate, reference)) / 2);
}

export function paletteScore(distance: number): number {
  return score(100 * (1 - distance / 0.35));
}

export function paletteColors(palette: StylePalette): string[] {
  const semantic = [palette.background, palette.primary, palette.secondary, palette.accent, palette.ink];
  return [...new Set([...semantic, ...palette.swatches.map((swatch) => swatch.hex)])];
}

export function ratioScore(actual: number, expected: number): number {
  if (actual === 0 && expected === 0) return 100;
  if (actual <= 0 || expected <= 0) return 0;
  return score(100 * (1 - Math.abs(Math.log(actual / expected)) / Math.log(2)));
}

export function cadenceScore(candidate: Cadence, reference: Cadence): number {
  const median = ratioScore(candidate.medianShotSec, reference.medianShotSec);
  const cuts = ratioScore(candidate.cutsPerMinute, reference.cutsPerMinute);
  return score(median * 0.45 + cuts * 0.4 + (candidate.pacing === reference.pacing ? 15 : 0));
}

export function nearestFrame(frames: RgbFrame[], frame: number): RgbFrame | undefined {
  let selected: RgbFrame | undefined;
  for (const item of frames) {
    if (!selected || Math.abs(item.frame - frame) < Math.abs(selected.frame - frame)) selected = item;
  }
  return selected;
}

/** Compare at normalized coordinates so aspect-ratio mismatches remain measurable, never crash indexing. */
export function rgbSimilarity(reference: RgbFrame, candidate: RgbFrame): number {
  const width = 32;
  const height = 32;
  let difference = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const rx = Math.min(reference.width - 1, Math.floor(((x + 0.5) * reference.width) / width));
      const ry = Math.min(reference.height - 1, Math.floor(((y + 0.5) * reference.height) / height));
      const cx = Math.min(candidate.width - 1, Math.floor(((x + 0.5) * candidate.width) / width));
      const cy = Math.min(candidate.height - 1, Math.floor(((y + 0.5) * candidate.height) / height));
      const a = (ry * reference.width + rx) * 3;
      const b = (cy * candidate.width + cx) * 3;
      for (let channel = 0; channel < 3; channel++)
        difference += Math.abs(reference.rgb[a + channel]! - candidate.rgb[b + channel]!) / 255;
    }
  }
  return round6(1 - difference / (width * height * 3));
}

function distribution(shots: Array<{ motionLevel: MotionLevel }>): Record<string, number> {
  const result: Record<string, number> = { static: 0, gentle: 0, kinetic: 0, whip: 0 };
  for (const shot of shots)
    result[shot.motionLevel] = round6(result[shot.motionLevel]! + 1 / Math.max(1, shots.length));
  return result;
}

export function motionAdherence(
  candidate: { motion: MotionProfile; shots: Array<{ motionLevel: MotionLevel }> },
  reference: { motion: MotionProfile; shots: Array<{ motionLevel: MotionLevel }> },
): MotionAdherence {
  const current = distribution(candidate.shots);
  const target = distribution(reference.shots);
  const levels = ['static', 'gentle', 'kinetic', 'whip'];
  const l1 = levels.reduce((sum, level) => sum + Math.abs(current[level]! - target[level]!), 0);
  return {
    score: score(
      ratioScore(candidate.motion.averageEnergy, reference.motion.averageEnergy) * 0.45 + 100 * (1 - l1 / 2) * 0.55,
    ),
    averageEnergy: candidate.motion.averageEnergy,
    referenceAverageEnergy: reference.motion.averageEnergy,
    distribution: current,
    referenceDistribution: target,
  };
}

export function seamCleanliness(metrics: FrameMetric[], fps: number): SeamCleanliness {
  const deadBlackFrames: number[] = [];
  let runs = 0;
  let index = 1;
  while (index < metrics.length - 1) {
    if (metrics[index]!.luma >= 0.015) {
      index++;
      continue;
    }
    const start = index;
    while (index < metrics.length - 1 && metrics[index]!.luma < 0.015) index++;
    const end = index;
    const bounded = metrics[start - 1]!.luma > 0.04 && metrics[end]!.luma > 0.04;
    if (bounded && end - start <= Math.max(1, Math.ceil(fps * 0.5))) {
      runs++;
      for (let frame = start; frame < end; frame++) deadBlackFrames.push(metrics[frame]!.frame);
    }
  }
  return { score: score(100 - runs * 25), deadBlackFrames, checkedFrames: metrics.length };
}
