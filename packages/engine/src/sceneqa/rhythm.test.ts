import { describe, expect, it } from 'vitest';
import type { ElementMotionTrack } from './continuity';
import { analyzeRhythm, evaluateCadence, evaluateMotionSnap, evaluateRest } from './rhythm';

function synthCurveTrack(
  id: string,
  durationSec: number,
  distancePx: number,
  ease: (u: number) => number,
  hz = 30,
): ElementMotionTrack {
  const steps = Math.round(durationSec * hz);
  const samples = [];
  // 前后各加 0.2s 停顿以模拟真实镜头起止落点
  for (let i = 0; i < 4; i++) {
    samples.push({ t: Number((i / hz).toFixed(4)), x: 100, y: 540, width: 200, height: 100, opacity: 1 });
  }
  const t0 = 4 / hz;
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const p = ease(u);
    samples.push({
      t: Number((t0 + u * durationSec).toFixed(4)),
      x: Number((100 + distancePx * p).toFixed(2)),
      y: 540,
      width: 200,
      height: 100,
      opacity: 1,
    });
  }
  for (let i = 1; i <= 4; i++) {
    samples.push({
      t: Number((t0 + durationSec + i / hz).toFixed(4)),
      x: 100 + distancePx,
      y: 540,
      width: 200,
      height: 100,
      opacity: 1,
    });
  }
  return { id, kind: 'box', samples };
}

describe('rhythm analyzer', () => {
  it('flags uniform slideshow shot cadence (CV < 0.25) and passes varied cadence', () => {
    const uniform = evaluateCadence([2.0, 2.1, 1.9, 2.0, 2.05]);
    expect(uniform.evaluated).toBe(true);
    expect(uniform.uniform_slideshow).toBe(true);
    expect(uniform.cv).toBeLessThan(0.25);
    expect(uniform.ok).toBe(false);

    const dynamic = evaluateCadence([0.8, 2.6, 1.1, 3.4, 0.9, 2.2]);
    expect(dynamic.evaluated).toBe(true);
    expect(dynamic.uniform_slideshow).toBe(false);
    expect(dynamic.cv).toBeGreaterThan(0.4);
    expect(dynamic.ok).toBe(true);

    const shortFilm = evaluateCadence([2.0, 2.0]);
    expect(shortFilm.evaluated).toBe(false);
    expect(shortFilm.ok).toBe(true);
  });

  it('classifies balanced rest, breathless motion, and frozen slideshows from frame MAD', () => {
    // 90 frames @ 30fps (3s): 20 moving frames, 25 quiet frames (~0.83s), 20 moving, 25 quiet
    const balancedSeries = [
      0,
      ...Array(20).fill(6.0),
      ...Array(25).fill(0.1),
      ...Array(20).fill(5.5),
      ...Array(24).fill(0.05),
    ];
    const balanced = evaluateRest({ frameMotionMad: balancedSeries, fps: 30 });
    expect(balanced.status).toBe('balanced');
    expect(balanced.ok).toBe(true);
    expect(balanced.longest_quiet_stretch_seconds).toBeCloseTo(25 / 30, 2);
    expect(balanced.dead_still_ratio).toBeGreaterThan(0.4);

    // 90 frames nonstop frantic movement (0 dead-still frames)
    const breathless = evaluateRest({ frameMotionMad: [0, ...Array(89).fill(8.5)], fps: 30 });
    expect(breathless.status).toBe('breathless');
    expect(breathless.ok).toBe(false);
    expect(breathless.dead_still_frames).toBe(0);

    // 90 frames frozen slide (95% dead-still)
    const frozen = evaluateRest({ frameMotionMad: [0, 12, 12, ...Array(87).fill(0.02)], fps: 30 });
    expect(frozen.status).toBe('frozen');
    expect(frozen.ok).toBe(false);
  });

  it('distinguishes snappy expo/spring motion curves from mushy linear/symmetric curves via t80', () => {
    const expoOut = synthCurveTrack('#expo', 0.6, 800, (u) => (u >= 1 ? 1 : 1 - 2 ** (-10 * u)));
    const spring = synthCurveTrack('#spring', 0.6, 800, (u) => 1 - Math.exp(-7 * u) * Math.cos(6 * u));
    const snappy = evaluateMotionSnap([expoOut, spring]);
    expect(snappy.evaluated).toBe(true);
    expect(snappy.moves_analyzed).toBe(2);
    expect(snappy.median_t80).toBeLessThan(0.35);
    expect(snappy.snappy_count).toBe(2);
    expect(snappy.ok).toBe(true);

    const linear = synthCurveTrack('#linear', 0.6, 800, (u) => u);
    const smoothstep = synthCurveTrack('#smooth', 0.6, 800, (u) => 3 * u * u - 2 * u * u * u);
    const mushy = evaluateMotionSnap([linear, smoothstep]);
    expect(mushy.evaluated).toBe(true);
    expect(mushy.moves_analyzed).toBe(2);
    expect(mushy.median_t80).toBeGreaterThan(0.7);
    expect(mushy.mushy_count).toBe(2);
    expect(mushy.ok).toBe(false);
  });

  it('combines cadence, rest, and motion snap in analyzeRhythm', () => {
    const goodTrack = synthCurveTrack('#hero', 0.5, 600, (u) => 1 - (1 - u) ** 4);
    const report = analyzeRhythm({
      shotDurationsSeconds: [0.9, 2.5, 1.2, 3.1],
      frameMotionMad: [0, ...Array(30).fill(5.0), ...Array(20).fill(0.1), ...Array(30).fill(4.0)],
      fps: 30,
      elementTracks: [goodTrack],
    });
    expect(report.ok).toBe(true);
    expect(report.issues).toEqual([]);
    expect(report.summary).toContain('PASS');

    const badReport = analyzeRhythm({
      shotDurationsSeconds: [2.0, 2.0, 2.0, 2.0],
      frameMotionMad: [0, ...Array(89).fill(9.0)],
      fps: 30,
      elementTracks: [synthCurveTrack('#lin', 0.6, 600, (u) => u)],
    });
    expect(badReport.ok).toBe(false);
    expect(badReport.issues).toHaveLength(3);
  });
});
