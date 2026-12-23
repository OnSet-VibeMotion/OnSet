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
type Score = { count: number; cost: number };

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

  const votes = new Map<number, { count: number; keys: Set<string> }>();
  for (let mi = 0; mi < motion.motion_peaks.length; mi++) {
    for (let ai = 0; ai < transients.length; ai++) {
      const offset = offsetAt(mi, ai);
      if (!eligible(offset)) continue;
      const bin = Math.round(offset);
      const key = `${mi}:${bin}`;
      const vote = votes.get(bin) ?? { count: 0, keys: new Set<string>() };
      if (!vote.keys.has(key)) {
        vote.keys.add(key);
        vote.count++;
        votes.set(bin, vote);
      }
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

  // Dynamic programming maximizes matches, then minimizes distance to consensus without crossing pairs.
  const audioCount = transients.length;
  const decisions = Array.from({ length: motion.motion_peaks.length + 1 }, () => new Uint8Array(audioCount + 1));
  let previous: Score[] = Array.from({ length: audioCount + 1 }, () => ({ count: 0, cost: 0 }));
  for (let mi = 1; mi <= motion.motion_peaks.length; mi++) {
    const current: Score[] = [{ count: 0, cost: 0 }];
    for (let ai = 1; ai <= audioCount; ai++) {
      let best = previous[ai]!;
      let decision = 1; // Skip this visual event.
      const skipAudio = current[ai - 1]!;
      if (skipAudio.count > best.count || (skipAudio.count === best.count && skipAudio.cost < best.cost - 1e-9)) {
        best = skipAudio;
        decision = 2;
      }
      const offset = offsetAt(mi - 1, ai - 1);
      if (eligible(offset)) {
        const before = previous[ai - 1]!;
        const matched = {
          count: before.count + 1,
          cost: before.cost + Math.abs(offset - consensus) + Math.abs(offset) * 1e-6,
        };
        if (
          matched.count > best.count ||
          (matched.count === best.count &&
            (matched.cost < best.cost - 1e-9 || Math.abs(matched.cost - best.cost) <= 1e-9))
        ) {
          best = matched;
          decision = 3;
        }
      }
      current.push(best);
      decisions[mi]![ai] = decision;
    }
    previous = current;
  }

  const selected = new Map<number, { ai: number; offset: number }>();
  let mi = motion.motion_peaks.length;
  let ai = audioCount;
  while (mi > 0 && ai > 0) {
    const decision = decisions[mi]![ai];
    if (decision === 3) {
      selected.set(mi - 1, { ai: ai - 1, offset: offsetAt(mi - 1, ai - 1) });
      mi--;
      ai--;
    } else if (decision === 2) {
      ai--;
    } else {
      mi--;
    }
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
