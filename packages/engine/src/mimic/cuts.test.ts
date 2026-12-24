import { describe, expect, it } from 'vitest';
import { detectCuts, directionOf, type FrameMetric, type VideoScan } from './cuts';

function metric(frame: number, mad: number, luma: number): FrameMetric {
  return {
    frame,
    mad,
    histogram: mad > 0 ? 0.8 : 0,
    tile: mad > 0 ? 0.8 : 0,
    luma,
    driftX: 0,
    driftY: 0,
    bands: [0, 0, 0],
    letterbox: false,
  };
}

function scan(metrics: FrameMetric[]): VideoScan {
  return { width: 96, height: 54, metrics, paletteFrames: [] };
}

describe('mimic seam classification', () => {
  it('does not call a persistent bright destination a flash', () => {
    const result = detectCuts(scan([metric(0, 0, 0.1), metric(1, 1, 0.98), metric(2, 0, 0.98)]), 1, 0.45, 0);
    expect(result.map((cut) => cut.type)).toEqual(['hard_cut']);
  });

  it('requires a transient bright frame for a flash cut', () => {
    const result = detectCuts(
      scan([metric(0, 0, 0.1), metric(1, 1, 0.98), metric(2, 1, 0.1), metric(3, 0, 0.1)]),
      1,
      0.45,
      0,
    );
    expect(result.map((cut) => cut.atFrame)).toEqual([1, 2]);
    expect(result.map((cut) => cut.type)).toEqual(['flash_cut', 'flash_cut']);
  });
});

describe('mimic motion direction', () => {
  it('uses signed horizontal and vertical displacement with a static dead zone', () => {
    expect(directionOf(0.01, -0.01)).toBe('static');
    expect(directionOf(0.2, 0.01)).toBe('right');
    expect(directionOf(-0.2, 0.01)).toBe('left');
    expect(directionOf(0.01, 0.2)).toBe('down');
    expect(directionOf(0.01, -0.2)).toBe('up');
    expect(directionOf(0.2, 0.2)).toBe('mixed');
  });
});
