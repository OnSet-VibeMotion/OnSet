/**
 * Seeded 48kHz stereo 16-bit 7-stem psychoacoustic hit.
 * The vacuum stem is digital silence, and every other stem is hard-gated to 0 inside that window.
 * Inspired by MarcelinoBudiman/make-disney-animation (MIT). No upstream source was copied.
 */
import crypto from 'node:crypto';
import { encodePcm16Int16Wav } from '../pcm_wav';
import { createPrng, hashSeed } from '../zzfx';
import { anticipationCurve, vacuumHoldWindow } from './disney-curves';
import {
  clampUnit,
  DefaultPeakCeiling,
  PsychoBitDepth,
  PsychoChannels,
  PsychoSampleRate,
  type SevenStemName,
  SevenStemNames,
  TremorHzMax,
  TremorHzMin,
  VacuumHoldMaxSec,
  VacuumHoldMinSec,
} from './types';

export interface SevenStemTimeline {
  durationSec: number;
  anticipationSec: number;
  anticipationStartSec: number;
  vacuumStartSec: number;
  vacuumEndSec: number;
  holdSec: number;
  impactSec: number;
  tremorHz: number;
}

export interface SevenStemOptions {
  seed?: number;
  durationSec?: number;
  impactSec?: number;
  anticipationSec?: number;
  vacuumHoldSec?: number;
  tremorHz?: number;
  peakCeiling?: number;
}

export interface SevenStemResult {
  sampleRate: typeof PsychoSampleRate;
  bitDepth: typeof PsychoBitDepth;
  channels: typeof PsychoChannels;
  seed: number;
  timeline: SevenStemTimeline;
  vacuumSamples: { start: number; endExclusive: number };
  stems: Record<SevenStemName, Float64Array>;
  stemPeaks: Record<SevenStemName, number>;
  peakBefore: number;
  peakAfter: number;
  clipped: false;
  wav: Buffer;
  sha256: string;
}

const Gains: Record<SevenStemName, number> = {
  'sub-bass': 0.95,
  'anticipation-tremor': 0.45,
  vacuum: 0,
  'impact-crack': 1.25,
  'spring-tail': 0.62,
  whoosh: 0.5,
  'room-ambience': 0.32,
};

const Pans: Record<SevenStemName, [number, number]> = {
  'sub-bass': [0.7, 0.7],
  'anticipation-tremor': [0.55, 0.66],
  vacuum: [0, 0],
  'impact-crack': [0.82, 0.58],
  'spring-tail': [0.48, 0.78],
  whoosh: [0.74, 0.56],
  'room-ambience': [0.64, 0.64],
};

export function resolveSevenStemTimeline(options: SevenStemOptions = {}): SevenStemTimeline {
  const holdSec = clampUnit(options.vacuumHoldSec ?? 0.25, VacuumHoldMinSec, VacuumHoldMaxSec, 'vacuumHold');
  const anticipationRequest = options.anticipationSec ?? 0.4;
  if (!Number.isFinite(anticipationRequest) || anticipationRequest < 0 || anticipationRequest > 5) {
    throw new Error('anticipation 必须在 0..5 秒');
  }
  const impactSec = options.impactSec ?? anticipationRequest + holdSec;
  const window = vacuumHoldWindow(impactSec, holdSec);
  const anticipationStartSec = Math.max(0, window.startSec - anticipationRequest);
  const durationSec = options.durationSec ?? Math.max(1.6, window.endSec + 0.8);
  if (!Number.isFinite(durationSec) || durationSec <= window.endSec + 0.02 || durationSec > 30) {
    throw new Error('duration 必须大于 impact，且不超过 30 秒');
  }
  return {
    durationSec,
    anticipationSec: window.startSec - anticipationStartSec,
    anticipationStartSec,
    vacuumStartSec: window.startSec,
    vacuumEndSec: window.endSec,
    holdSec: window.holdSec,
    impactSec: window.endSec,
    tremorHz: clampUnit(options.tremorHz ?? 96, TremorHzMin, TremorHzMax, 'tremorHz'),
  };
}

function noiseBuffer(length: number, seed: number, stem: string): Float64Array {
  const rand = createPrng(hashSeed(`${seed >>> 0}:${stem}`) || 1);
  const out = new Float64Array(length);
  for (let index = 0; index < length; index++) out[index] = rand() * 2 - 1;
  return out;
}

function gate(buffer: Float64Array, start: number, end: number): void {
  const from = Math.max(0, start);
  const to = Math.min(buffer.length, end);
  for (let index = from; index < to; index++) buffer[index] = 0;
}

function renderStems(
  timeline: SevenStemTimeline,
  seed: number,
  length: number,
  rate: number,
): Record<SevenStemName, Float64Array> {
  const crackNoise = noiseBuffer(length, seed, 'impact-crack');
  const whooshNoise = noiseBuffer(length, seed, 'whoosh');
  const roomNoise = noiseBuffer(length, seed, 'room-ambience');
  const springHz = 880 + (createPrng(hashSeed(`${seed >>> 0}:spring`) || 1)() - 0.5) * 30;
  const stems = Object.fromEntries(SevenStemNames.map((name) => [name, new Float64Array(length)])) as Record<
    SevenStemName,
    Float64Array
  >;
  const vac0 = Math.round(timeline.vacuumStartSec * rate);
  const vac1 = Math.round(timeline.vacuumEndSec * rate);
  for (let index = 0; index < length; index++) {
    const t = index / rate;
    const dt = t - timeline.impactSec;
    if (t >= timeline.anticipationStartSec && t < timeline.vacuumStartSec && timeline.anticipationSec > 0) {
      const local = t - timeline.anticipationStartSec;
      stems['anticipation-tremor'][index] = anticipationCurve(local, timeline.anticipationSec, {
        crouch: 1,
        tremorHz: timeline.tremorHz,
        tremorAmount: 1,
      }).tremor;
    }
    if (dt >= 0) {
      stems['sub-bass'][index] = Math.sin(2 * Math.PI * 48 * dt) * Math.exp(-dt * 8);
      const crack = dt < 0.018 ? (1 - dt / 0.018) ** 2 : 0;
      stems['impact-crack'][index] = crackNoise[index]! * crack;
      const spring = Math.exp(-dt * 3.2);
      stems['spring-tail'][index] =
        (Math.sin(2 * Math.PI * springHz * dt) * 0.7 + Math.sin(2 * Math.PI * springHz * 1.5 * dt) * 0.3) * spring;
      if (dt >= 0.03)
        stems['room-ambience'][index] =
          roomNoise[index]! * Math.exp(-dt * 1.1) * (0.65 + 0.35 * Math.sin(2 * Math.PI * 3 * dt));
    }
    const pre = t >= timeline.anticipationStartSec && t < timeline.vacuumStartSec && timeline.anticipationSec > 0;
    const post = dt >= 0 && dt < 0.45;
    if (pre) {
      const u = (t - timeline.anticipationStartSec) / timeline.anticipationSec;
      stems.whoosh[index] = whooshNoise[index]! * Math.sin(u * Math.PI);
    } else if (post) {
      const u = dt / 0.45;
      stems.whoosh[index] = whooshNoise[index]! * Math.sin(u * Math.PI) * (1 - u);
    }
  }
  for (const name of SevenStemNames) gate(stems[name], vac0, vac1);
  return stems;
}

function peakOf(buffers: readonly Float64Array[]): number {
  let peak = 0;
  for (const buffer of buffers) {
    for (let index = 0; index < buffer.length; index++) peak = Math.max(peak, Math.abs(buffer[index]!));
  }
  return peak;
}

/** Synthesize the seven stems and a guarded stereo mix. Identical seeds produce identical WAV bytes. */
export function synthesizeSevenStemSfx(options: SevenStemOptions = {}): SevenStemResult {
  const seed = options.seed ?? 1;
  if (!Number.isFinite(seed)) throw new Error('seed 必须是有限数字');
  const ceiling = options.peakCeiling ?? DefaultPeakCeiling;
  if (!Number.isFinite(ceiling) || ceiling <= 0 || ceiling > 1) throw new Error('peak ceiling 必须在 (0, 1]');
  const timeline = resolveSevenStemTimeline(options);
  const length = Math.round(timeline.durationSec * PsychoSampleRate);
  const stems = renderStems(timeline, seed, length, PsychoSampleRate);
  const stemPeaks = Object.fromEntries(SevenStemNames.map((name) => [name, peakOf([stems[name]])])) as Record<
    SevenStemName,
    number
  >;
  const left = new Float64Array(length);
  const right = new Float64Array(length);
  for (const name of SevenStemNames) {
    const [gl, gr] = Pans[name];
    const gain = Gains[name];
    const buffer = stems[name];
    for (let index = 0; index < length; index++) {
      left[index] += buffer[index]! * gain * gl;
      right[index] += buffer[index]! * gain * gr;
    }
  }
  const peakBefore = peakOf([left, right]);
  const guard = peakBefore > ceiling ? ceiling / peakBefore : 1;
  for (let index = 0; index < length; index++) {
    left[index] *= guard;
    right[index] *= guard;
  }
  const peakAfter = peakOf([left, right]);
  const toInt = (buffer: Float64Array) => {
    const out = new Int16Array(buffer.length);
    for (let index = 0; index < buffer.length; index++)
      out[index] = Math.round(Math.max(-1, Math.min(1, buffer[index]!)) * 32767);
    return out;
  };
  const wav = encodePcm16Int16Wav([toInt(left), toInt(right)], PsychoSampleRate);
  return {
    sampleRate: PsychoSampleRate,
    bitDepth: PsychoBitDepth,
    channels: PsychoChannels,
    seed: seed >>> 0,
    timeline,
    vacuumSamples: {
      start: Math.round(timeline.vacuumStartSec * PsychoSampleRate),
      endExclusive: Math.round(timeline.vacuumEndSec * PsychoSampleRate),
    },
    stems,
    stemPeaks,
    peakBefore,
    peakAfter,
    clipped: false,
    wav,
    sha256: crypto.createHash('sha256').update(wav).digest('hex'),
  };
}
