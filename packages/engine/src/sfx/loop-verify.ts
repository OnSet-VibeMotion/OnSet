/**
 * Clean-room PCM/loop quality checks inspired by m4bwav/sfxwright and selimagirel/OpenSFX
 * (MIT License, https://github.com/m4bwav/sfxwright and https://github.com/selimagirel/OpenSFX).
 * No upstream source was copied and no external audio tool is required.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';

export interface DecodedPcm16Wav {
  sampleRate: number;
  channels: Float64Array[];
  channelCount: number;
  bitDepth: number;
  frames: number;
  declaredDataBytes: number;
  truncated: boolean;
}

export interface WavVerifyOptions {
  expectedDurationSec?: number;
  minDurationSec?: number;
  durationToleranceSec?: number;
  loop?: boolean;
  maxBoundaryJump?: number;
}

export interface WavViolation {
  code:
    | 'format'
    | 'truncated-data'
    | 'duration'
    | 'min-duration'
    | 'clipping'
    | 'silence'
    | 'loop-click'
    | 'loop-zero-crossing';
  message: string;
}

export interface WavVerifyResult {
  pass: boolean;
  durationSec: number;
  durationExact: boolean;
  sampleRate: number;
  channelCount: number;
  bitDepth: number;
  peakDbFs: number;
  rmsDbFs: number;
  sha256: string;
  loop?: { pass: boolean; boundaryJumpDelta: number; derivativeDelta: number; zeroCrossing: boolean };
  violations: WavViolation[];
}

export interface VariantComparison {
  a: number;
  b: number;
  correlation: number;
  identicalHash: boolean;
  repetitive: boolean;
}

export interface VariantVerifyResult {
  pass: boolean;
  variants: Array<{ index: number; sha256: string; envelopeHash: string }>;
  comparisons: VariantComparison[];
}

/** Parse RIFF chunks and decode interleaved signed PCM16 samples into normalized channels. */
export function decodePcm16Wav(wav: Buffer): DecodedPcm16Wav {
  if (wav.length < 12 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Invalid WAV: expected RIFF/WAVE header');
  }
  let format = 0;
  let channelCount = 0;
  let sampleRate = 0;
  let bitDepth = 0;
  let dataStart = -1;
  let dataBytes = 0;
  let declaredDataBytes = 0;
  let truncated = wav.readUInt32LE(4) + 8 > wav.length;
  for (let pos = 12; pos + 8 <= wav.length; ) {
    const id = wav.toString('ascii', pos, pos + 4);
    const size = wav.readUInt32LE(pos + 4);
    const start = pos + 8;
    const end = Math.min(wav.length, start + size);
    if (start + size > wav.length) truncated = true;
    if (id === 'fmt ' && end - start >= 16) {
      format = wav.readUInt16LE(start);
      channelCount = wav.readUInt16LE(start + 2);
      sampleRate = wav.readUInt32LE(start + 4);
      bitDepth = wav.readUInt16LE(start + 14);
    } else if (id === 'data') {
      dataStart = start;
      declaredDataBytes = size;
      dataBytes = end - start;
      break;
    }
    pos = start + size + (size & 1);
  }
  if (format !== 1 || bitDepth !== 16 || channelCount < 1 || channelCount > 32 || sampleRate < 1 || dataStart < 0) {
    throw new Error(
      `Unsupported WAV: need 16-bit linear PCM, got format=${format}, bits=${bitDepth}, channels=${channelCount}`,
    );
  }
  const blockAlign = channelCount * 2;
  if (dataBytes % blockAlign !== 0) truncated = true;
  const frames = Math.floor(dataBytes / blockAlign);
  const channels = Array.from({ length: channelCount }, () => new Float64Array(frames));
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < channelCount; channel++) {
      channels[channel]![frame] = wav.readInt16LE(dataStart + (frame * channelCount + channel) * 2) / 32768;
    }
  }
  return { sampleRate, channels, channelCount, bitDepth, frames, declaredDataBytes, truncated };
}

function dbfs(value: number): number {
  return value > 0 ? Math.max(-120, 20 * Math.log10(value)) : -120;
}

function boundaryMetrics(decoded: DecodedPcm16Wav): NonNullable<WavVerifyResult['loop']> {
  let boundaryJumpDelta = 0;
  let derivativeDelta = 0;
  let zeroCrossing = false;
  for (const channel of decoded.channels) {
    const n = channel.length;
    if (n === 0) continue;
    const first = channel[0]!;
    const last = channel[n - 1]!;
    boundaryJumpDelta = Math.max(boundaryJumpDelta, Math.abs(first - last));
    if (n > 1) derivativeDelta = Math.max(derivativeDelta, Math.abs(channel[1]! - first - (last - channel[n - 2]!)));
    const sequence = [...channel.slice(Math.max(0, n - 8)), ...channel.slice(0, Math.min(8, n))];
    for (let i = 1; i < sequence.length; i++) {
      const a = sequence[i - 1]!;
      const b = sequence[i]!;
      if (a === 0 || b === 0 || Math.sign(a) !== Math.sign(b)) zeroCrossing = true;
    }
  }
  return { pass: false, boundaryJumpDelta, derivativeDelta, zeroCrossing };
}

/** Verify exact/minimum duration, sample headroom, RMS floor, and optional wrap-around discontinuity. */
export function verifyWav(wav: Buffer, options: WavVerifyOptions = {}): WavVerifyResult {
  const decoded = decodePcm16Wav(wav);
  const durationSec = decoded.frames / decoded.sampleRate;
  const tolerance = options.durationToleranceSec ?? 0;
  const expected = options.expectedDurationSec;
  const durationExact = expected === undefined || Math.abs(durationSec - expected) <= tolerance;
  const minimum = options.minDurationSec;
  const durationAboveMinimum = minimum === undefined || durationSec + 1 / decoded.sampleRate >= minimum;
  let peak = 0;
  let sumSquares = 0;
  for (const channel of decoded.channels) {
    for (const sample of channel) {
      peak = Math.max(peak, Math.abs(sample));
      sumSquares += sample * sample;
    }
  }
  const count = decoded.frames * decoded.channelCount;
  const peakDbFs = dbfs(peak);
  const rmsDbFs = dbfs(count ? Math.sqrt(sumSquares / count) : 0);
  const violations: WavViolation[] = [];
  if (decoded.truncated)
    violations.push({
      code: 'truncated-data',
      message: 'WAV RIFF/data chunk is truncated or has a partial sample frame.',
    });
  if (decoded.sampleRate !== 48_000)
    violations.push({ code: 'format', message: `Expected 48kHz PCM, got ${decoded.sampleRate}Hz.` });
  if (!durationExact)
    violations.push({
      code: 'duration',
      message: `Duration ${durationSec}s does not exactly match expected ${expected}s (tolerance ${tolerance}s).`,
    });
  if (!durationAboveMinimum)
    violations.push({
      code: 'min-duration',
      message: `Duration ${durationSec}s is below required minimum ${minimum}s.`,
    });
  if (peakDbFs > -0.5)
    violations.push({ code: 'clipping', message: `Peak ${peakDbFs.toFixed(2)} dBFS exceeds -0.5 dBFS headroom.` });
  if (rmsDbFs < -60)
    violations.push({
      code: 'silence',
      message: `RMS ${rmsDbFs.toFixed(2)} dBFS is below the -60 dBFS silence floor.`,
    });
  let loop: WavVerifyResult['loop'];
  if (options.loop) {
    const metrics = boundaryMetrics(decoded);
    const maxJump = options.maxBoundaryJump ?? 0.02;
    loop = { ...metrics, pass: metrics.boundaryJumpDelta <= maxJump && metrics.zeroCrossing };
    if (metrics.boundaryJumpDelta > maxJump)
      violations.push({
        code: 'loop-click',
        message: `Loop boundary jumps by ${metrics.boundaryJumpDelta.toFixed(5)} (> ${maxJump}).`,
      });
    if (!metrics.zeroCrossing)
      violations.push({
        code: 'loop-zero-crossing',
        message: 'Loop boundary has no zero crossing in the wrap-around window.',
      });
  }
  return {
    pass: violations.length === 0,
    durationSec,
    durationExact,
    sampleRate: decoded.sampleRate,
    channelCount: decoded.channelCount,
    bitDepth: decoded.bitDepth,
    peakDbFs,
    rmsDbFs,
    sha256: crypto.createHash('sha256').update(wav).digest('hex'),
    ...(loop ? { loop } : {}),
    violations,
  };
}

export function verifyWavFile(file: string, options: WavVerifyOptions = {}): WavVerifyResult {
  return verifyWav(fs.readFileSync(file), options);
}

function energyEnvelope(decoded: DecodedPcm16Wav, buckets = 48): number[] {
  const envelope = Array.from({ length: buckets }, () => 0);
  const counts = Array.from({ length: buckets }, () => 0);
  for (let frame = 0; frame < decoded.frames; frame++) {
    const bucket = Math.min(buckets - 1, Math.floor((frame * buckets) / Math.max(1, decoded.frames)));
    let square = 0;
    for (const channel of decoded.channels) square += channel[frame]! ** 2;
    envelope[bucket] += square / decoded.channelCount;
    counts[bucket]++;
  }
  const rms = envelope.map((sum, i) => Math.sqrt(counts[i] ? sum / counts[i]! : 0));
  const peak = Math.max(...rms, 1e-12);
  return rms.map((value) => value / peak);
}

function correlation(a: readonly number[], b: readonly number[]): number {
  const meanA = a.reduce((sum, n) => sum + n, 0) / a.length;
  const meanB = b.reduce((sum, n) => sum + n, 0) / b.length;
  let numerator = 0;
  let energyA = 0;
  let energyB = 0;
  for (let i = 0; i < a.length; i++) {
    const da = a[i]! - meanA;
    const db = b[i]! - meanB;
    numerator += da * db;
    energyA += da * da;
    energyB += db * db;
  }
  if (energyA === 0 || energyB === 0) return a.every((n, i) => Math.abs(n - b[i]!) < 1e-9) ? 1 : 0;
  return numerator / Math.sqrt(energyA * energyB);
}

/** Compare normalized energy-envelope correlation and hashes across two or more variants. */
export function verifySfxVariants(inputs: readonly (Buffer | string)[], threshold = 0.995): VariantVerifyResult {
  if (!Number.isFinite(threshold) || threshold < -1 || threshold > 1)
    throw new Error('Repetition threshold must be in -1..1');
  const buffers = inputs.map((input) => (typeof input === 'string' ? fs.readFileSync(input) : input));
  const decoded = buffers.map(decodePcm16Wav);
  const envelopes = decoded.map((wav) => energyEnvelope(wav));
  const variants = buffers.map((wav, index) => {
    const envelope = envelopes[index]!;
    return {
      index,
      sha256: crypto.createHash('sha256').update(wav).digest('hex'),
      envelopeHash: crypto
        .createHash('sha256')
        .update(envelope.map((n) => n.toFixed(5)).join(','))
        .digest('hex'),
    };
  });
  const comparisons: VariantComparison[] = [];
  for (let a = 0; a < inputs.length; a++) {
    for (let b = a + 1; b < inputs.length; b++) {
      const corr = correlation(envelopes[a]!, envelopes[b]!);
      const identicalHash =
        variants[a]!.sha256 === variants[b]!.sha256 || variants[a]!.envelopeHash === variants[b]!.envelopeHash;
      comparisons.push({ a, b, correlation: corr, identicalHash, repetitive: identicalHash || corr >= threshold });
    }
  }
  return { pass: comparisons.every((comparison) => !comparison.repetitive), variants, comparisons };
}
