/**
 * Clean-room physical/parametric and chiptune synthesis inspired by m4bwav/sfxwright and
 * selimagirel/OpenSFX (MIT License, https://github.com/m4bwav/sfxwright and
 * https://github.com/selimagirel/OpenSFX). No upstream source was copied.
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import { renderPhysicalVoice } from './physical-voices';

export const PhysicalSfxSampleRate = 48_000;
export const PhysicalSfxBitDepth = 16;
export const PhysicalSfxPresets = [
  'explosion',
  'flame',
  'ocean-wave',
  'glass-shatter',
  'sword-whoosh',
  'robot-chime',
  'chip-jump',
  'chip-coin',
  'chip-hit',
  'chip-powerup',
] as const;
export type PhysicalSfxPreset = (typeof PhysicalSfxPresets)[number];

export interface PhysicalSynthOptions {
  durationSec?: number;
  seed?: number;
  loop?: boolean;
  waveHeight?: number;
  windSpeed?: number;
  bladeThickness?: number;
}

export type PhysicalSynthParams = Required<PhysicalSynthOptions>;

export interface PhysicalSynthResult {
  preset: PhysicalSfxPreset;
  seed: number;
  params: PhysicalSynthParams;
  sampleRate: number;
  bitDepth: 16;
  channels: 1;
  durationSec: number;
  wav: Buffer;
  sha256: string;
}

export interface SfxProvenance {
  generator: 'onset-physical-synth';
  preset: PhysicalSfxPreset;
  seed: number;
  params: PhysicalSynthParams;
  license: 'MIT';
  sha256: string;
}

/** Mulberry32 seeded PRNG, returning deterministic values in [0, 1). */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function listPhysicalSfxPresets(): readonly PhysicalSfxPreset[] {
  return PhysicalSfxPresets;
}

function finiteInRange(value: number, name: string, min: number, max: number, exclusiveMin = false): void {
  if (!Number.isFinite(value) || (exclusiveMin ? value <= min : value < min) || value > max) {
    throw new Error(`${name} must be in ${exclusiveMin ? '(' : '['}${min}, ${max}]`);
  }
}

/** Cross-blend the tail into the head, then land both PCM endpoints exactly on zero. */
export function blendLoopSeam(samples: Float64Array, sampleRate = PhysicalSfxSampleRate, loop = true): void {
  const n = samples.length;
  if (n === 0) return;
  const fade = Math.max(1, Math.min(Math.round(sampleRate * (loop ? 0.012 : 0.006)), Math.floor(n / 4)));
  if (loop) {
    for (let i = 0; i < fade; i++) {
      const t = i / fade;
      const blended = samples[n - fade + i]! * (1 - t) + samples[i]! * t;
      samples[i] = blended * Math.sin((Math.PI * t) / 2);
    }
  }
  for (let i = 0; i < fade; i++) {
    const t = i / fade;
    const gain = Math.sin((Math.PI * t) / 2);
    samples[n - 1 - i] *= gain;
    if (!loop) samples[i] *= gain;
  }
  samples[0] = 0;
  samples[n - 1] = 0;
}

function removeDc(samples: Float64Array): void {
  let sum = 0;
  for (const sample of samples) sum += sample;
  const mean = samples.length ? sum / samples.length : 0;
  for (let i = 0; i < samples.length; i++) samples[i] -= mean;
}

function normalize(samples: Float64Array, peakDb = -1): void {
  let peak = 0;
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  if (peak === 0) throw new Error('Synthesis produced silence');
  const scale = 10 ** (peakDb / 20) / peak;
  for (let i = 0; i < samples.length; i++) samples[i] *= scale;
}

/** Encode mono normalized floats as a canonical 48kHz RIFF PCM16 WAV. */
export function encodePhysicalWav(samples: Float64Array, sampleRate = PhysicalSfxSampleRate): Buffer {
  const wav = Buffer.alloc(44 + samples.length * 2);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + samples.length * 2, 4);
  wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i]!));
    wav.writeInt16LE(Math.round(sample < 0 ? sample * 32768 : sample * 32767), 44 + i * 2);
  }
  return wav;
}

/** Synthesize one deterministic mono 48kHz/16-bit PCM effect without network or external assets. */
export function synthesizePhysicalSfx(
  preset: PhysicalSfxPreset,
  options: PhysicalSynthOptions = {},
): PhysicalSynthResult {
  if (!PhysicalSfxPresets.includes(preset)) throw new Error(`Unsupported SFX preset: ${preset}`);
  const params: PhysicalSynthParams = {
    durationSec: options.durationSec ?? 1.5,
    seed: options.seed ?? 1,
    loop: options.loop ?? false,
    waveHeight: options.waveHeight ?? 2,
    windSpeed: options.windSpeed ?? 8,
    bladeThickness: options.bladeThickness ?? 0.04,
  };
  finiteInRange(params.durationSec, 'durationSec', 0.02, 30, true);
  finiteInRange(params.waveHeight, 'waveHeight', 0, 20);
  finiteInRange(params.windSpeed, 'windSpeed', 0, 60);
  finiteInRange(params.bladeThickness, 'bladeThickness', 0, 0.5, true);
  if (!Number.isInteger(params.seed)) throw new Error('seed must be an integer');
  params.seed = params.seed >>> 0;
  const frames = Math.max(2, Math.round(params.durationSec * PhysicalSfxSampleRate));
  const samples = renderPhysicalVoice(preset, frames, PhysicalSfxSampleRate, mulberry32(params.seed), params);
  removeDc(samples);
  blendLoopSeam(samples, PhysicalSfxSampleRate, params.loop);
  normalize(samples);
  const wav = encodePhysicalWav(samples);
  return {
    preset,
    seed: params.seed >>> 0,
    params,
    sampleRate: PhysicalSfxSampleRate,
    bitDepth: PhysicalSfxBitDepth,
    channels: 1,
    durationSec: frames / PhysicalSfxSampleRate,
    wav,
    sha256: crypto.createHash('sha256').update(wav).digest('hex'),
  };
}

export function buildSfxProvenance(result: PhysicalSynthResult): SfxProvenance {
  return {
    generator: 'onset-physical-synth',
    preset: result.preset,
    seed: result.seed,
    params: result.params,
    license: 'MIT',
    sha256: result.sha256,
  };
}

export function sfxProvenancePath(wavPath: string): string {
  return /\.wav$/i.test(wavPath)
    ? wavPath.replace(/\.wav$/i, '.sfx-provenance.json')
    : `${wavPath}.sfx-provenance.json`;
}

/** Write <name>.sfx-provenance.json next to the WAV and return its path. */
export function writeSfxProvenance(wavPath: string, result: PhysicalSynthResult): string {
  const sidecar = path.resolve(wavPath);
  const provenancePath = sfxProvenancePath(sidecar);
  atomicWrite(provenancePath, `${marshalIndent(buildSfxProvenance(result))}\n`);
  return provenancePath;
}
