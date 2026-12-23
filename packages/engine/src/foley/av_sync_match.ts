import { formatFixed } from '../gofmt';
import type { MotionPeakAnalysis } from '../mediaprobe';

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

const round3 = (n: number) => Number(formatFixed(n, 3));
type Score = { count: number; inTol: number; cost: number };
type Chain = { mi: number; ai: number; score: Score; parent: Chain | null };

function preferScore(candidate: Score, current: Score): boolean {
  if (candidate.count !== current.count) return candidate.count > current.count;
  if (candidate.inTol !== current.inTol) return candidate.inTol > current.inTol;
  return candidate.cost < current.cost - 1e-9 || Math.abs(candidate.cost - current.cost) <= 1e-9;
}

function lowerBound(values: readonly number[], target: number, equalGoesRight = false): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (values[middle]! < target || (equalGoesRight && values[middle] === target)) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Ordered one-to-one alignment; consensus prevents coherent delays from cross-assigning hits. */
export function matchMotionTransients(
  motion: MotionPeakAnalysis,
  transients: readonly AudioTransient[],
  toleranceMs = 50,
): { matches: AVSyncMatch[]; summary: AVSyncSummary } {
  if (!Number.isFinite(toleranceMs) || toleranceMs <= 0) throw new Error('同步容差必须是有限正数');
  const beforeMs = Math.max(DefaultAVSyncSearchBeforeMs, toleranceMs);
  const afterMs = Math.max(DefaultAVSyncSearchAfterMs, toleranceMs);
  const offsetAt = (mi: number, ai: number) => transients[ai]!.time_ms - motion.motion_peaks[mi]!.time_ms;
  const eligible = (offset: number) => offset >= -beforeMs && offset <= afterMs;
  const audioTimes = transients.map((transient) => transient.time_ms);
  const candidateAudio: number[][] = [];
  const votes = new Map<number, { count: number; keys: Set<string> }>();
  for (let mi = 0; mi < motion.motion_peaks.length; mi++) {
    const peak = motion.motion_peaks[mi]!;
    const start = lowerBound(audioTimes, peak.time_ms - beforeMs);
    const end = lowerBound(audioTimes, peak.time_ms + afterMs, true);
    const candidates: number[] = [];
    for (let ai = start; ai < end; ai++) {
      const offset = offsetAt(mi, ai);
      if (!eligible(offset)) continue;
      candidates.push(ai);
      const bin = Math.round(offset);
      const key = `${mi}:${bin}`;
      const vote = votes.get(bin) ?? { count: 0, keys: new Set<string>() };
      if (!vote.keys.has(key)) {
        vote.keys.add(key);
        vote.count++;
        votes.set(bin, vote);
      }
    }
    candidateAudio.push(candidates);
  }
  let consensus = 0;
  let bestVotes = 0;
  for (const [bin, vote] of votes) {
    if (vote.count > bestVotes || (vote.count === bestVotes && Math.abs(bin) < Math.abs(consensus))) {
      consensus = bin;
      bestVotes = vote.count;
    }
  }

  // A majority delayed beyond tolerance is a coherent lag, not incidental in-tolerance cross-assignments.
  const delayedConsensus =
    bestVotes > 1 && bestVotes * 2 >= motion.motion_peaks.length && Math.abs(consensus) > toleranceMs;

  // Each sparse state is one legal pair. Fenwick prefix bests skip all out-of-window pairs and free skips.
  const audioCount = transients.length;
  const prefixBest: (Chain | null)[] = Array.from({ length: audioCount + 1 }, () => null);
  let best: Chain | null = null;
  for (let mi = 0; mi < candidateAudio.length; mi++) {
    const row: Chain[] = [];
    for (const ai of candidateAudio[mi]!) {
      const offset = offsetAt(mi, ai);
      if (delayedConsensus && Math.abs(offset - consensus) > toleranceMs) continue;
      let parent: Chain | null = null;
      for (let index = ai; index > 0; index -= index & -index) {
        const candidate = prefixBest[index]!;
        if (candidate && (!parent || preferScore(candidate.score, parent.score))) parent = candidate;
      }
      const before = parent?.score ?? { count: 0, inTol: 0, cost: 0 };
      const state: Chain = {
        mi,
        ai,
        parent,
        score: {
          count: before.count + 1,
          inTol: before.inTol + (Math.abs(offset) <= toleranceMs ? 1 : 0),
          cost: before.cost + Math.abs(offset - consensus) + Math.abs(offset) * 1e-6,
        },
      };
      row.push(state);
      if (!best || preferScore(state.score, best.score)) best = state;
    }
    // Do not expose states from this visual event to other pairs in the same row.
    for (const state of row) {
      for (let index = state.ai + 1; index <= audioCount; index += index & -index) {
        const current = prefixBest[index];
        if (!current || preferScore(state.score, current.score)) prefixBest[index] = state;
      }
    }
  }

  const selected = new Map<number, { ai: number; offset: number }>();
  for (let state = best; state; state = state.parent) {
    selected.set(state.mi, { ai: state.ai, offset: offsetAt(state.mi, state.ai) });
  }
  const matches = motion.motion_peaks.map((peak, index): AVSyncMatch => {
    const match = selected.get(index);
    if (!match) {
      return {
        motion_frame: peak.frame,
        motion_time_ms: peak.time_ms,
        motion_energy: peak.energy,
        audio_time_ms: null,
        offset_ms: null,
        confidence: 0,
        status: 'unmatched',
      };
    }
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
