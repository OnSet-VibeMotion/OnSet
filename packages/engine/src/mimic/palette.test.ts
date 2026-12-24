import { describe, expect, it } from 'vitest';
import { analyzePcm } from './audio';
import { clusterPalette, contrastRatio, rgbOfHex, rgbToOklab } from './palette';
import { rgbFrame } from './testutil';

function channelDistance(a: string, b: string): number {
  const x = rgbOfHex(a);
  const y = rgbOfHex(b);
  return Math.max(...x.map((value, i) => Math.abs(value - y[i]!)));
}

describe('mimic deterministic OKLab palette', () => {
  it('recovers source colors, semantic tokens, contrast, and dark mood without randomness', () => {
    const frame = rgbFrame(['#101820', '#101820', '#e63946', '#457b9d']);
    const first = clusterPalette([frame]);
    const second = clusterPalette([frame]);
    expect(first).toEqual(second);
    expect(first.background).toBe('#101820');
    expect(first.mood).toBe('dark');
    expect(first.contrastRatio).toBeCloseTo(contrastRatio(first.background, first.ink), 5);
    for (const expected of ['#101820', '#e63946', '#457b9d']) {
      expect(Math.min(...first.swatches.map((s) => channelDistance(s.hex, expected)))).toBeLessThanOrEqual(2);
    }
    expect(first.swatches.reduce((sum, s) => sum + s.share, 0)).toBeCloseTo(1, 5);
    expect(first.swatches[0]!.oklab).toHaveLength(3);
    expect(rgbToOklab(rgbOfHex(first.background)).l).toBeLessThan(0.4);
  });

  it('has safe monochrome and empty-input fallbacks', () => {
    const mono = clusterPalette([rgbFrame(['#eeeeee'])]);
    expect(mono.swatches).toHaveLength(1);
    expect(mono.mood).toBe('light');
    expect(mono.contrastRatio).toBeGreaterThan(4.5);
    expect(mono.inkMuted).toMatch(/^#[0-9a-f]{6}$/);
    const empty = clusterPalette([]);
    expect(empty.background).toBe('#000000');
    expect(empty.mood).toBe('dark');
  });
});

describe('mimic audio energy fallback', () => {
  it('handles digital silence and deterministic transient hints', () => {
    const silent = analyzePcm(new Float32Array(8000), 8000, 1);
    expect(silent.energy.rmsDb).toBe(-120);
    expect(silent.energy.onsetRatePerSec).toBe(0);
    expect(silent.bpmHint).toBeUndefined();
    const pcm = new Float32Array(8000);
    for (let pulse = 0; pulse < 4; pulse++) {
      for (let i = 0; i < 200; i++) pcm[pulse * 2000 + i] = 0.8 * Math.sin(i * 0.1) * Math.exp(-i / 60);
    }
    const active = analyzePcm(pcm, 8000, 1);
    expect(active.energy.rmsDb).toBeGreaterThan(-120);
    expect(active.energy.dynamicRangeDb).toBeGreaterThan(0);
  });
});
