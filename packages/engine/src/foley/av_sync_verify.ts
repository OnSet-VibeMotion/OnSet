/**
 * Objective audio-transient / visual-motion alignment and acoustic report.
 * Independent TypeScript DSP informed by MIT-licensed Aymendjmax/Resol-ui-motion-sound-skill
 * (Copyright 2026 Resolui contributors). No reference Python or synthesis code is copied.
 */
import { formatFixed } from '../gofmt';
import {
  decodeMonoFloat32PCM,
  detectMotionPeaks,
  type MotionPeakAnalysis,
  measureEbur128Loudness,
  type Toolchain,
} from '../mediaprobe';

export const DefaultAVSyncSearchBeforeMs = 100;
export const DefaultAVSyncSearchAfterMs = 140;

export interface AudioTransient {
  time_ms: number;
  rms_db: number;
  prominence_db: number;
}
export interface AVSyncMatch {
  motion_frame: number;
  motion_time_ms: number;
  motion_energy: number;
  audio_time_ms: number | null;
  offset_ms: number | null;
  confidence: number;
  status: 'matched' | 'unmatched';
}
export interface AVSyncSummary {
  matched_events: number;
  unmatched_events: number;
  mean_offset_ms: number | null;
  max_abs_offset_ms: number | null;
  p95_abs_offset_ms: number | null;
  tolerance_ms: number;
  passed: boolean;
}
export interface SpectralBalanceBand {
  band: string;
  low_hz: number;
  high_hz: number;
  relative_db: number;
  energy_ratio: number;
}
export interface MotionAudioSyncReport {
  schema: 1;
  video: string;
  audio: string;
  audio_source: 'external' | 'muxed';
  sample_rate: number;
  duration_seconds: number;
  integrated_lufs: number;
  true_peak_dbtp: number;
  lra_lu: number;
  spectral_balance: SpectralBalanceBand[];
  sync: AVSyncSummary;
  matches: AVSyncMatch[];
  audio_transients: AudioTransient[];
  motion: Pick<MotionPeakAnalysis, 'fps' | 'frame_count' | 'motion_peaks' | 'scene_changes'>;
}
export interface VerifyMotionAudioSyncOptions {
  audio?: string;
  toleranceMs?: number;
  sampleRate?: number;
  signal?: AbortSignal;
}

const round2 = (n: number) => Number(formatFixed(n, 2));
const round3 = (n: number) => Number(formatFixed(n, 3));

/** 1 ms RMS envelope: short enough for frame-clock QA, robust against periodic phase. */
export function rmsEnvelope(samples: Float32Array, sampleRate: number): { values: Float64Array; hopMs: number } {
  const hop = Math.max(1, Math.round(sampleRate / 1000));
  const count = Math.ceil(samples.length / hop);
  const values = new Float64Array(count);
  for (let block = 0; block < count; block++) {
    const start = block * hop;
    const end = Math.min(samples.length, start + hop);
    let sum = 0;
    for (let i = start; i < end; i++) sum += samples[i]! * samples[i]!;
    values[block] = Math.sqrt(sum / Math.max(1, end - start));
  }
  return { values, hopMs: (hop / sampleRate) * 1000 };
}

/**
 * Log-magnitude spectral flux rejects steady tones and harmonic beating. The centered
 * analysis window finds candidates; the independent 1 ms RMS envelope gates noise and
 * reports level. A one-hop correction compensates the measured flux/attack latency.
 */
export function detectAudioTransients(samples: Float32Array, sampleRate: number): AudioTransient[] {
  const { values, hopMs } = rmsEnvelope(samples, sampleRate);
  if (values.length < 3) return [];
  let peak = 0;
  for (const value of values) peak = Math.max(peak, value);
  if (peak < 1e-5) return [];
  const size = 512;
  const hop = Math.max(1, Math.round(sampleRate / 1000));
  const window = new Float64Array(size);
  for (let i = 0; i < size; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1));
  let previous = new Float64Array(size / 2 + 1);
  const flux = new Float64Array(values.length);
  let maxFlux = 0;
  for (let block = 0; block < values.length; block++) {
    const real = new Float64Array(size);
    const imag = new Float64Array(size);
    const start = block * hop - Math.floor(size / 2);
    for (let i = 0; i < size; i++) {
      const at = start + i;
      if (at >= 0 && at < samples.length) real[i] = samples[at]! * window[i]!;
    }
    fft(real, imag);
    const magnitude = new Float64Array(previous.length);
    let value = 0;
    for (let i = 0; i < magnitude.length; i++) {
      magnitude[i] = Math.log1p(100 * Math.sqrt(real[i]! ** 2 + imag[i]! ** 2));
      value += Math.max(0, magnitude[i]! - previous[i]!);
    }
    flux[block] = value;
    maxFlux = Math.max(maxFlux, value);
    previous = magnitude;
  }
  if (maxFlux <= 0) return [];
  const floor = Math.max(peak * 0.012, 1e-5);
  const found: AudioTransient[] = [];
  let lastFlux = 0;
  for (let i = 1; i < values.length - 1; i++) {
    if (flux[i]! < maxFlux * 0.02 || flux[i]! < flux[i - 1]! || flux[i]! < flux[i + 1]!) continue;
    let activity = 0;
    for (let j = i; j < Math.min(values.length, i + 5); j++) activity = Math.max(activity, values[j]!);
    if (activity < peak * 0.015) continue;
    let baseline = activity;
    for (let j = Math.max(0, i - 24); j < i; j++) baseline = Math.min(baseline, values[j]!);
    const prominence = activity / Math.max(floor, baseline);
    if (prominence < 1.8) continue;
    let timeMs = (i + 1) * hopMs;
    if (baseline <= floor) {
      const onsetThreshold = Math.max(1e-5, baseline + (activity - baseline) * 0.01);
      for (let j = Math.max(0, i - 1); j < Math.min(values.length, i + 5); j++) {
        if (values[j]! >= onsetThreshold) {
          timeMs = j * hopMs;
          break;
        }
      }
    }
    const transient = {
      time_ms: round3(timeMs),
      rms_db: round2(20 * Math.log10(activity)),
      prominence_db: round2(20 * Math.log10(prominence)),
    };
    const last = found[found.length - 1];
    if (last && transient.time_ms - last.time_ms < 50) {
      if (flux[i]! > lastFlux) {
        found[found.length - 1] = transient;
        lastFlux = flux[i]!;
      }
    } else {
      found.push(transient);
      lastFlux = flux[i]!;
    }
  }
  return found;
}

/** One-to-one minimum-absolute-offset matching, including explicit unmatched visual events. */
export function matchMotionTransients(
  motion: MotionPeakAnalysis,
  transients: readonly AudioTransient[],
  toleranceMs = 50,
): { matches: AVSyncMatch[]; summary: AVSyncSummary } {
  const candidates: Array<{ mi: number; ai: number; offset: number }> = [];
  for (const [mi, peak] of motion.motion_peaks.entries()) {
    for (const [ai, transient] of transients.entries()) {
      const offset = transient.time_ms - peak.time_ms;
      if (offset >= -DefaultAVSyncSearchBeforeMs && offset <= DefaultAVSyncSearchAfterMs) {
        candidates.push({ mi, ai, offset });
      }
    }
  }
  // A coherent delay must not cross-assign close events: a +100 ms hit can otherwise be
  // stolen by the next picture peak at -33 ms. Vote once per picture event and 1 ms bin,
  // then greedily match around the consensus while retaining each event's signed offset.
  const votes = new Map<number, { count: number; keys: Set<string> }>();
  for (const candidate of candidates) {
    const bin = Math.round(candidate.offset);
    const key = `${candidate.mi}:${bin}`;
    const vote = votes.get(bin) ?? { count: 0, keys: new Set<string>() };
    if (!vote.keys.has(key)) {
      vote.keys.add(key);
      vote.count++;
      votes.set(bin, vote);
    }
  }
  let consensus = 0;
  let bestVotes = 0;
  for (const [bin, vote] of votes) {
    if (vote.count > bestVotes || (vote.count === bestVotes && Math.abs(bin) < Math.abs(consensus))) {
      consensus = bin;
      bestVotes = vote.count;
    }
  }
  candidates.sort(
    (a, b) =>
      Math.abs(a.offset - consensus) - Math.abs(b.offset - consensus) ||
      Math.abs(a.offset) - Math.abs(b.offset) ||
      a.mi - b.mi ||
      a.ai - b.ai,
  );
  const usedMotion = new Set<number>();
  const usedAudio = new Set<number>();
  const selected = new Map<number, { ai: number; offset: number }>();
  for (const candidate of candidates) {
    if (usedMotion.has(candidate.mi) || usedAudio.has(candidate.ai)) continue;
    usedMotion.add(candidate.mi);
    usedAudio.add(candidate.ai);
    selected.set(candidate.mi, { ai: candidate.ai, offset: candidate.offset });
  }
  const matches = motion.motion_peaks.map((peak, mi): AVSyncMatch => {
    const match = selected.get(mi);
    if (!match)
      return {
        motion_frame: peak.frame,
        motion_time_ms: peak.time_ms,
        motion_energy: peak.energy,
        audio_time_ms: null,
        offset_ms: null,
        confidence: 0,
        status: 'unmatched',
      };
    const audio = transients[match.ai]!;
    return {
      motion_frame: peak.frame,
      motion_time_ms: peak.time_ms,
      motion_energy: peak.energy,
      audio_time_ms: audio.time_ms,
      offset_ms: round3(match.offset),
      confidence: round3(Math.min(1, audio.prominence_db / 12)),
      status: 'matched',
    };
  });
  const offsets = matches.flatMap((match) => (match.offset_ms === null ? [] : [match.offset_ms]));
  const absolute = offsets.map(Math.abs).sort((a, b) => a - b);
  const p95Index = Math.max(0, Math.ceil(absolute.length * 0.95) - 1);
  return {
    matches,
    summary: {
      matched_events: offsets.length,
      unmatched_events: matches.length - offsets.length,
      mean_offset_ms: offsets.length ? round3(offsets.reduce((a, b) => a + b, 0) / offsets.length) : null,
      max_abs_offset_ms: absolute.length ? round3(absolute[absolute.length - 1]!) : null,
      p95_abs_offset_ms: absolute.length ? round3(absolute[p95Index]!) : null,
      tolerance_ms: toleranceMs,
      passed:
        offsets.length > 0 && matches.length === offsets.length && absolute.every((offset) => offset <= toleranceMs),
    },
  };
}

function fft(real: Float64Array, imag: Float64Array): void {
  const n = real.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [real[i], real[j]] = [real[j]!, real[i]!];
      [imag[i], imag[j]] = [imag[j]!, imag[i]!];
    }
  }
  for (let length = 2; length <= n; length <<= 1) {
    const angle = (-2 * Math.PI) / length;
    for (let start = 0; start < n; start += length) {
      for (let j = 0; j < length / 2; j++) {
        const wr = Math.cos(angle * j);
        const wi = Math.sin(angle * j);
        const a = start + j;
        const b = a + length / 2;
        const br = real[b]! * wr - imag[b]! * wi;
        const bi = real[b]! * wi + imag[b]! * wr;
        real[b] = real[a]! - br;
        imag[b] = imag[a]! - bi;
        real[a] = real[a]! + br;
        imag[a] = imag[a]! + bi;
      }
    }
  }
}

/** Mean Hann-windowed power spectrum, summarized in six audibly useful bands. */
export function summarizeSpectralBalance(samples: Float32Array, sampleRate: number): SpectralBalanceBand[] {
  const bands = [
    [0, 80],
    [80, 300],
    [300, 1000],
    [1000, 4000],
    [4000, 12000],
    [12000, 24000],
  ] as const;
  const size = 2048;
  const hop = 2048;
  const power = new Float64Array(size / 2 + 1);
  let windows = 0;
  for (let start = 0; start + size <= samples.length; start += hop) {
    const real = new Float64Array(size);
    const imag = new Float64Array(size);
    for (let i = 0; i < size; i++)
      real[i] = samples[start + i]! * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1)));
    fft(real, imag);
    for (let i = 0; i < power.length; i++) power[i] += real[i]! ** 2 + imag[i]! ** 2;
    windows++;
  }
  if (windows === 0)
    return bands.map(([low, high]) => ({
      band: `${low}-${high}`,
      low_hz: low,
      high_hz: high,
      relative_db: -120,
      energy_ratio: 0,
    }));
  const energies = bands.map(([low, high]) => {
    let sum = 0;
    const lo = Math.floor((low * size) / sampleRate);
    const hi = Math.min(power.length - 1, Math.ceil((high * size) / sampleRate));
    for (let i = Math.max(0, lo); i <= hi; i++) sum += power[i]!;
    return sum / windows;
  });
  const total = Math.max(
    1e-30,
    energies.reduce((a, b) => a + b, 0),
  );
  return bands.map(([low, high], i) => ({
    band: `${low}-${high}`,
    low_hz: low,
    high_hz: high,
    relative_db: round2(10 * Math.log10(Math.max(1e-30, energies[i]!) / total)),
    energy_ratio: Number(formatFixed(energies[i]! / total, 6)),
  }));
}

export async function verifyMotionAudioSync(
  toolchain: Toolchain,
  video: string,
  options: VerifyMotionAudioSyncOptions = {},
): Promise<MotionAudioSyncReport> {
  const audio = options.audio ?? video;
  if (!options.audio && !toolchain.probe(video).audio) throw new Error(`成片不含音轨，请用 --audio 提供音轨：${video}`);
  const sampleRate = options.sampleRate ?? 48_000;
  const motion = await detectMotionPeaks(toolchain, video, { sampleRate, signal: options.signal });
  const pcm = await decodeMonoFloat32PCM(toolchain, audio, sampleRate, { signal: options.signal });
  const loudness = await measureEbur128Loudness(toolchain, audio);
  const transients = detectAudioTransients(pcm, sampleRate);
  const { matches, summary } = matchMotionTransients(motion, transients, options.toleranceMs ?? 50);
  return {
    schema: 1,
    video,
    audio,
    audio_source: options.audio ? 'external' : 'muxed',
    sample_rate: sampleRate,
    duration_seconds: round3(pcm.length / sampleRate),
    integrated_lufs: round2(loudness.integrated_lufs),
    true_peak_dbtp: round2(loudness.true_peak_dbtp),
    lra_lu: round2(loudness.lra_lu),
    spectral_balance: summarizeSpectralBalance(pcm, sampleRate),
    sync: summary,
    matches,
    audio_transients: transients,
    motion: {
      fps: motion.fps,
      frame_count: motion.frame_count,
      motion_peaks: motion.motion_peaks,
      scene_changes: motion.scene_changes,
    },
  };
}
