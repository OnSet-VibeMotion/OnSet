import { goRound } from '../gofmt';
import type { Toolchain } from '../mediaprobe/toolchain';
import type { AudioEnergyProfile } from './types';

export interface AudioAnalysis {
  energy: AudioEnergyProfile;
  bpmHint?: number;
}

const round6 = (n: number) => goRound(n * 1e6) / 1e6 + 0;
const db = (rms: number) => Math.max(-120, 20 * Math.log10(Math.max(1e-6, rms)));

/** Pure PCM energy/onset analysis; no Python, model download, or optional beat environment. */
export function analyzePcm(pcm: Float32Array, sampleRate: number, durationSec: number): AudioAnalysis {
  const blockSize = 1024;
  const energies: number[] = [];
  let square = 0;
  for (let start = 0; start < pcm.length; start += blockSize) {
    let block = 0;
    const end = Math.min(pcm.length, start + blockSize);
    for (let i = start; i < end; i++) {
      const value = pcm[i]!;
      block += value * value;
      square += value * value;
    }
    energies.push(Math.sqrt(block / Math.max(1, end - start)));
  }
  const levels = energies.map(db).sort((a, b) => a - b);
  const percentile = (p: number) =>
    levels.length === 0 ? -120 : levels[Math.min(levels.length - 1, Math.floor((levels.length - 1) * p))]!;
  const onsets: number[] = [];
  const minimum = Math.max(0.015, Math.sqrt(square / Math.max(1, pcm.length)) * 1.8);
  let previous = energies[0] ?? 0;
  for (let i = 1; i < energies.length; i++) {
    const current = energies[i]!;
    const at = (i * blockSize) / sampleRate;
    const last = onsets.at(-1) ?? -1;
    if (current >= minimum && current > previous * 1.65 && at - last >= 0.12) onsets.push(at);
    previous = previous * 0.65 + current * 0.35;
  }
  const intervals = onsets
    .slice(1)
    .map((at, i) => at - onsets[i]!)
    .filter((n) => n >= 0.25 && n <= 2);
  let bpmHint: number | undefined;
  if (intervals.length >= 2) {
    intervals.sort((a, b) => a - b);
    let bpm = 60 / intervals[Math.floor(intervals.length / 2)]!;
    while (bpm < 60) bpm *= 2;
    while (bpm > 180) bpm /= 2;
    bpmHint = goRound(bpm);
  }
  return {
    energy: {
      rmsDb: round6(db(Math.sqrt(square / Math.max(1, pcm.length)))),
      dynamicRangeDb: round6(Math.max(0, percentile(0.95) - percentile(0.1))),
      onsetRatePerSec: round6(onsets.length / Math.max(0.001, durationSec)),
    },
    ...(bpmHint !== undefined ? { bpmHint } : {}),
  };
}

export async function analyzeAudio(
  t: Toolchain,
  video: string,
  durationSec: number,
  signal?: AbortSignal,
): Promise<AudioAnalysis> {
  const sampleRate = 8000;
  const pcm = await t.decodeMonoFloat32PCM(video, sampleRate, { signal });
  return analyzePcm(pcm, sampleRate, durationSec);
}
