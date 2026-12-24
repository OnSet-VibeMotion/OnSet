import { describe, expect, it } from 'vitest';
import type { FrameMetric } from './cuts';
import { summarizeShotMotion } from './motion';

describe('mimic long-shot motion', () => {
  it('uses zero entrance and exit windows when no frame is active', () => {
    const metrics: FrameMetric[] = Array.from({ length: 31 }, (_, frame) => ({
      frame,
      mad: 0,
      histogram: 0,
      tile: 0,
      luma: 0,
      driftX: 0,
      driftY: 0,
      bands: [0, 0, 0],
      letterbox: false,
    }));
    const result = summarizeShotMotion(metrics, 0, 31, 30);
    expect(result.level).toBe('static');
    expect(result.entranceWindowSec).toBe(0);
    expect(result.exitWindowSec).toBe(0);
  });

  it('finds the maximum without spreading 180000 frames into function arguments', () => {
    const metrics: FrameMetric[] = Array.from({ length: 180001 }, (_, frame) => ({
      frame,
      mad: frame === 180000 ? 0.02 : 0,
      histogram: 0,
      tile: 0,
      luma: 0,
      driftX: 0,
      driftY: 0,
      bands: [0, 0, 0],
      letterbox: false,
    }));

    const result = summarizeShotMotion(metrics, 0, 180001, 30);
    expect(result.peakFrame).toBe(180000);
    expect(result.energy).toBe(0);
    expect(result.exitWindowSec).toBe(0);
    expect(summarizeShotMotion(metrics.slice(0, 2), 0, 2, 30).peakFrame).toBe(1);
  });
});
