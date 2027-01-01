import { describe, expect, it } from 'vitest';
import { parsePcm16Wav } from '../pcm_wav';
import {
  anticipationCurve,
  impactFlash,
  impactRecoil,
  vacuumHoldWindow,
  volumePreservingScales,
} from './disney-curves';
import { synthesizeSevenStemSfx } from './seven-stem-synth';
import { DefaultPeakCeiling, TremorHzMax, TremorHzMin, VacuumHoldMaxSec, VacuumHoldMinSec } from './types';

function estimateHz(samples: Float64Array, rate: number, start: number, end: number): number {
  let crossings = 0;
  let previous = samples[start] ?? 0;
  for (let index = start + 1; index < end; index++) {
    const sample = samples[index] ?? 0;
    if ((previous <= 0 && sample > 0) || (previous >= 0 && sample < 0)) crossings += 1;
    previous = sample;
  }
  return crossings / 2 / ((end - start) / rate);
}

describe('disney motion curves', () => {
  it('preserves volume, clamps the vacuum, and holds the impact to two frames', () => {
    const scales = volumePreservingScales(0.64, 'y');
    expect(scales.y).toBeCloseTo(0.64, 8);
    expect(scales.x * scales.y * scales.z).toBeCloseTo(1, 8);
    expect(volumePreservingScales(1)).toEqual({ x: 1, y: 1, z: 1, volume: 1 });
    const vacuum = vacuumHoldWindow(1, 0.05);
    expect(vacuum.holdSec).toBe(VacuumHoldMinSec);
    expect(vacuumHoldWindow(1, 2).holdSec).toBe(VacuumHoldMaxSec);
    expect(vacuumHoldWindow(1, 0.25).endSec - vacuumHoldWindow(1, 0.25).startSec).toBeCloseTo(0.25, 8);
    const fps = 24;
    expect(impactFlash(1, 1, fps)).toBe(1);
    expect(impactFlash(1 + 1 / fps, 1, fps)).toBe(1);
    expect(impactFlash(1 + 2 / fps, 1, fps)).toBe(0);
    expect(impactFlash(1 - 0.001, 1, fps)).toBe(0);
    expect(impactRecoil(1 + 1 / fps, 1, fps)).toBeCloseTo(1, 8);
    expect(impactRecoil(1 + 2 / fps, 1, fps)).toBe(0);
    const tremor = anticipationCurve(0.2, 0.4, { tremorHz: 20, tremorAmount: 0.05 });
    expect(tremor.tremorHz).toBe(TremorHzMin);
    expect(anticipationCurve(0.2, 0.4, { tremorHz: 400 }).tremorHz).toBe(TremorHzMax);
    expect(tremor.crouch).toBeGreaterThan(0);
    expect(anticipationCurve(-1, 0.4).offset).toBe(0);
  });
});

describe('seven-stem psychoacoustic synth', () => {
  it('is deterministic, silent through the vacuum, and guarded against clipping', () => {
    const first = synthesizeSevenStemSfx({ seed: 7, tremorHz: 96, vacuumHoldSec: 0.25 });
    const second = synthesizeSevenStemSfx({ seed: 7, tremorHz: 96, vacuumHoldSec: 0.25 });
    const other = synthesizeSevenStemSfx({ seed: 8, tremorHz: 96, vacuumHoldSec: 0.25 });
    expect(first.sha256).toBe(second.sha256);
    expect(other.sha256).not.toBe(first.sha256);
    expect(first.sampleRate).toBe(48_000);
    expect(first.channels).toBe(2);
    expect(first.bitDepth).toBe(16);
    expect(first.clipped).toBe(false);
    expect(first.peakBefore).toBeGreaterThan(DefaultPeakCeiling);
    expect(first.peakAfter).toBeLessThanOrEqual(DefaultPeakCeiling + 1e-9);
    expect(first.timeline.holdSec).toBeCloseTo(0.25, 8);
    expect(first.timeline.tremorHz).toBe(96);
    expect(first.stemPeaks.vacuum).toBe(0);
    expect(first.stemPeaks['anticipation-tremor']).toBeGreaterThan(0.05);
    expect(first.stemPeaks['impact-crack']).toBeGreaterThan(0.05);
    expect(first.stemPeaks['sub-bass']).toBeGreaterThan(0);
    expect(first.stemPeaks['spring-tail']).toBeGreaterThan(0);
    expect(first.stemPeaks.whoosh).toBeGreaterThan(0);
    expect(first.stemPeaks['room-ambience']).toBeGreaterThan(0);
    const { start, endExclusive } = first.vacuumSamples;
    for (const name of Object.keys(first.stems) as Array<keyof typeof first.stems>) {
      for (let index = start; index < endExclusive; index++) expect(first.stems[name][index]).toBe(0);
    }
    const parsed = parsePcm16Wav(first.wav);
    expect(parsed.sample_rate).toBe(48_000);
    expect(parsed.channels).toBe(2);
    for (let index = start; index < endExclusive; index++) {
      expect(parsed.channel_data[0]![index]).toBe(0);
      expect(parsed.channel_data[1]![index]).toBe(0);
    }
    let peak = 0;
    for (const channel of parsed.channel_data) {
      for (const sample of channel) peak = Math.max(peak, Math.abs(sample));
    }
    expect(peak / 32767).toBeLessThanOrEqual(DefaultPeakCeiling + 1e-4);
    const hz = estimateHz(first.stems['anticipation-tremor'], first.sampleRate, 0, start);
    expect(hz).toBeGreaterThan(80);
    expect(hz).toBeLessThan(112);
    expect(synthesizeSevenStemSfx({ vacuumHoldSec: 0.05 }).timeline.holdSec).toBe(VacuumHoldMinSec);
    expect(synthesizeSevenStemSfx({ tremorHz: 20 }).timeline.tremorHz).toBe(TremorHzMin);
  });
});
