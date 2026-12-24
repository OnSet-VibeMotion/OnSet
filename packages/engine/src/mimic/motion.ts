import { goRound } from '../gofmt';
import { directionOf, type FrameMetric } from './cuts';
import type { LayoutProfile, MotionLevel, MotionProfile, ShotMotion, TypographyProfile } from './types';

const round6 = (n: number) => goRound(n * 1e6) / 1e6 + 0;
const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);

export function motionLevel(energy: number): MotionLevel {
  if (energy < 0.004) return 'static';
  if (energy < 0.025) return 'gentle';
  if (energy < 0.09) return 'kinetic';
  return 'whip';
}

function easingFor(level: MotionLevel): string {
  if (level === 'whip') return 'cubic-bezier(0.7, 0, 0.84, 0)';
  if (level === 'kinetic') return 'cubic-bezier(0.16, 1, 0.3, 1)';
  return 'cubic-bezier(0.22, 1, 0.36, 1)';
}

export function summarizeShotMotion(
  metrics: readonly FrameMetric[],
  startFrame: number,
  endFrame: number,
  fps: number,
): ShotMotion {
  const frames = metrics.filter((m) => m.frame > startFrame && m.frame < endFrame);
  const energies = frames.map((m) => m.mad);
  const energy = average(energies);
  const level = motionLevel(energy);
  const peak =
    frames.length === 0 ? startFrame : frames.reduce((best, m) => (m.mad > best.mad ? m : best), frames[0]!).frame;
  const ceiling = energies.reduce((maximum, energy) => Math.max(maximum, energy), 0.008);
  const active = frames.filter((m) => m.mad >= ceiling * 0.35);
  const first = active[0]?.frame ?? startFrame;
  const last = active.at(-1)?.frame ?? startFrame;
  const driftX = average(frames.map((m) => m.driftX));
  const driftY = average(frames.map((m) => m.driftY));
  return {
    level,
    energy: round6(energy),
    entranceWindowSec: active.length === 0 ? 0 : round6(Math.max(0, first - startFrame) / fps),
    exitWindowSec: active.length === 0 ? 0 : round6(Math.max(0, endFrame - 1 - last) / fps),
    dominantDirection: directionOf(driftX, driftY),
    centerOfMassDrift: [round6(driftX), round6(driftY)],
    easing: easingFor(level),
    peakFrame: Math.max(startFrame, Math.min(endFrame - 1, peak)),
  };
}

export function summarizeMotion(shots: readonly ShotMotion[]): MotionProfile {
  const energy = average(shots.map((s) => s.energy));
  const x = average(shots.map((s) => s.centerOfMassDrift[0]));
  const y = average(shots.map((s) => s.centerOfMassDrift[1]));
  const level = motionLevel(energy);
  return {
    averageEnergy: round6(energy),
    dominantDirection: directionOf(x, y),
    recommendedEasing: easingFor(level),
    entranceWindowSec: round6(average(shots.map((s) => s.entranceWindowSec))),
    exitWindowSec: round6(average(shots.map((s) => s.exitWindowSec))),
  };
}

export function summarizeLayout(metrics: readonly FrameMetric[]): {
  layout: LayoutProfile;
  typography: TypographyProfile;
} {
  const bands: [number, number, number] = [0, 1, 2].map((band) =>
    round6(average(metrics.map((m) => m.bands[band]!))),
  ) as [number, number, number];
  const captionIndex = bands.indexOf(Math.max(...bands));
  const captionBandPresent = bands[captionIndex]! > 0.025 && bands[captionIndex]! > average(bands) * 1.15;
  const letterboxRatio = metrics.filter((m) => m.letterbox).length / Math.max(1, metrics.length);
  return {
    layout: {
      topInk: bands[0],
      centerInk: bands[1],
      bottomInk: bands[2],
      letterboxDetected: letterboxRatio >= 0.6,
      safeZone: { top: 0.08, right: 0.06, bottom: captionBandPresent && captionIndex === 2 ? 0.2 : 0.1, left: 0.06 },
    },
    typography: {
      captionBandPresent,
      captionBand: captionBandPresent ? (['top', 'center', 'bottom'] as const)[captionIndex]! : 'none',
      displayWeight: bands[1]! > 0.04 ? 'bold' : bands[1]! > 0.02 ? 'semibold' : 'regular',
      bodyLineHeight: 1.5,
    },
  };
}
