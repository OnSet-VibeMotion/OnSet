import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { verifySfxVariants, verifyWav } from './loop-verify';
import {
  encodePhysicalWav,
  listPhysicalSfxPresets,
  mulberry32,
  PhysicalSfxPresets,
  sfxProvenancePath,
  synthesizePhysicalSfx,
  writeSfxProvenance,
} from './physical-synth';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-physical-sfx-'));
  dirs.push(dir);
  return dir;
}

describe('physical parametric and chiptune synthesizer', () => {
  it('ships all physical and retro presets with deterministic 48kHz PCM16 output', () => {
    expect(listPhysicalSfxPresets()).toEqual(PhysicalSfxPresets);
    expect(PhysicalSfxPresets).toHaveLength(10);
    for (const preset of PhysicalSfxPresets) {
      const first = synthesizePhysicalSfx(preset, { durationSec: 0.12, seed: 42, loop: true });
      const second = synthesizePhysicalSfx(preset, { durationSec: 0.12, seed: 42, loop: true });
      expect(first.wav.equals(second.wav), preset).toBe(true);
      expect(first.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(first.wav.toString('ascii', 0, 4)).toBe('RIFF');
      expect(first.wav.readUInt32LE(24)).toBe(48_000);
      expect(first.wav.readUInt16LE(34)).toBe(16);
      expect(first.wav.length).toBe(44 + Math.round(0.12 * 48_000) * 2);
      const checked = verifyWav(first.wav, { expectedDurationSec: 0.12, loop: true });
      expect(checked.violations, `${preset}: ${JSON.stringify(checked)}`).toEqual([]);
      expect(checked.pass).toBe(true);
      expect(checked.loop?.boundaryJumpDelta).toBeLessThanOrEqual(1 / 32768);
    }
  });

  it('supports physical parameters and seed variation without changing determinism', () => {
    const calm = synthesizePhysicalSfx('ocean-wave', { seed: 7, waveHeight: 0.5, windSpeed: 2 });
    const storm = synthesizePhysicalSfx('ocean-wave', { seed: 7, waveHeight: 8, windSpeed: 35 });
    const thin = synthesizePhysicalSfx('sword-whoosh', { seed: 7, bladeThickness: 0.01 });
    const thick = synthesizePhysicalSfx('sword-whoosh', { seed: 7, bladeThickness: 0.15 });
    expect(calm.sha256).not.toBe(storm.sha256);
    expect(thin.sha256).not.toBe(thick.sha256);
    const a = mulberry32(123);
    const b = mulberry32(123);
    expect(Array.from({ length: 20 }, a)).toEqual(Array.from({ length: 20 }, b));
    const negativeSeed = synthesizePhysicalSfx('chip-hit', { seed: -1 });
    expect(negativeSeed.seed).toBe(0xffffffff);
    expect(negativeSeed.params.seed).toBe(negativeSeed.seed);
  });

  it('writes an MIT provenance sidecar containing parameters and WAV SHA-256', () => {
    const dir = tempDir();
    const wavPath = path.join(dir, 'wave.wav');
    const result = synthesizePhysicalSfx('ocean-wave', { durationSec: 0.2, seed: 99, waveHeight: 4, windSpeed: 12 });
    fs.writeFileSync(wavPath, result.wav);
    const sidecar = writeSfxProvenance(wavPath, result);
    expect(sidecar).toBe(sfxProvenancePath(wavPath));
    expect(JSON.parse(fs.readFileSync(sidecar, 'utf8'))).toEqual({
      generator: 'onset-physical-synth',
      preset: 'ocean-wave',
      seed: 99,
      params: { durationSec: 0.2, seed: 99, loop: false, waveHeight: 4, windSpeed: 12, bladeThickness: 0.04 },
      license: 'MIT',
      sha256: result.sha256,
    });
  });
});

describe('PCM duration, headroom, loop, and anti-repetition verifier', () => {
  it('rejects truncation and too-short output', () => {
    const result = synthesizePhysicalSfx('chip-coin', { durationSec: 0.2, seed: 3 });
    const truncated = result.wav.subarray(0, result.wav.length - 2);
    const checked = verifyWav(truncated, { expectedDurationSec: 0.2, minDurationSec: 0.19 });
    expect(checked.pass).toBe(false);
    expect(checked.violations.map((v) => v.code)).toEqual(expect.arrayContaining(['truncated-data', 'duration']));
    expect(verifyWav(result.wav, { minDurationSec: 0.3 }).violations.map((v) => v.code)).toContain('min-duration');
  });

  it('rejects clipping and dead silence', () => {
    const loud = verifyWav(encodePhysicalWav(Float64Array.from({ length: 4800 }, () => 1)));
    expect(loud.peakDbFs).toBeGreaterThan(-0.5);
    expect(loud.violations.map((v) => v.code)).toContain('clipping');
    const silent = verifyWav(encodePhysicalWav(new Float64Array(4800)));
    expect(silent.rmsDbFs).toBe(-120);
    expect(silent.violations.map((v) => v.code)).toContain('silence');
  });

  it('detects a loop boundary click and requires a zero crossing', () => {
    const samples = new Float64Array(4800);
    for (let i = 0; i < samples.length; i++) samples[i] = 0.5 * Math.sin((2 * Math.PI * 137 * i) / 48_000);
    samples[0] = -0.5;
    samples[samples.length - 1] = 0.5;
    const checked = verifyWav(encodePhysicalWav(samples), { loop: true });
    expect(checked.pass).toBe(false);
    expect(checked.loop?.boundaryJumpDelta).toBeGreaterThan(0.9);
    expect(checked.violations.map((v) => v.code)).toContain('loop-click');
    const noCrossing = verifyWav(encodePhysicalWav(Float64Array.from({ length: 4800 }, () => 0.5)), { loop: true });
    expect(noCrossing.loop?.boundaryJumpDelta).toBe(0);
    expect(noCrossing.violations.map((v) => v.code)).toContain('loop-zero-crossing');
  });

  it('flags duplicate normalized energy envelopes across variants', () => {
    const a = synthesizePhysicalSfx('explosion', { durationSec: 0.16, seed: 1 });
    const b = synthesizePhysicalSfx('explosion', { durationSec: 0.16, seed: 2 });
    const duplicates = verifySfxVariants([a.wav, a.wav]);
    expect(duplicates.pass).toBe(false);
    expect(duplicates.comparisons[0]).toMatchObject({ identicalHash: true, repetitive: true, correlation: 1 });
    const distinct = verifySfxVariants([a.wav, b.wav]);
    expect(distinct.comparisons).toHaveLength(1);
    expect(distinct.variants[0]?.sha256).not.toBe(distinct.variants[1]?.sha256);
  });
});
