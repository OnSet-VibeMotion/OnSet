/**
 * Deterministic cross-cut person identity.
 * Continuity is appearance cosine, scale ratio, and pelvis-trajectory agreement.
 * Inspired by LuuHung247/clip2rig (Apache-2.0). No upstream source was copied.
 */
import {
  type Clip2RigInput,
  type ClipTrack,
  type ClipVec2,
  DefaultContinuityThreshold,
  type ReconciledClip,
  type ReconciledPerson,
} from './types';

export interface ContinuityDescriptor {
  appearance: number[];
  scale: number;
  pelvis: ClipVec2[];
}

export interface ReconcileOptions {
  threshold?: number;
}

export function continuityDescriptor(track: Pick<ClipTrack, 'appearance' | 'scale' | 'pelvis'>): ContinuityDescriptor {
  return {
    appearance: [...track.appearance],
    scale: track.scale,
    pelvis: track.pelvis.map((point) => [point[0], point[1]]),
  };
}

function appearanceScore(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let index = 0; index < a.length; index++) {
    dot += a[index]! * b[index]!;
    na += a[index]! * a[index]!;
    nb += b[index]! * b[index]!;
  }
  if (na === 0 || nb === 0) return 0;
  const cosine = Math.max(-1, Math.min(1, dot / Math.sqrt(na * nb)));
  return (cosine + 1) / 2;
}

function pelvisScore(a: ClipVec2[], b: ClipVec2[], diagonal: number): number {
  if (a.length === 0 || b.length === 0) return 0;
  const end = a[a.length - 1]!;
  const start = b[0]!;
  const distance = Math.hypot(end[0] - start[0], end[1] - start[1]) / diagonal;
  let score = Math.exp(-distance / 0.08);
  if (a.length >= 2 && b.length >= 2) {
    const prev = a[a.length - 2]!;
    const next = b[1]!;
    const va: ClipVec2 = [end[0] - prev[0], end[1] - prev[1]];
    const vb: ClipVec2 = [next[0] - start[0], next[1] - start[1]];
    const mag = Math.hypot(va[0], va[1]) * Math.hypot(vb[0], vb[1]);
    if (mag > 1e-6) {
      const cosine = Math.max(-1, Math.min(1, (va[0] * vb[0] + va[1] * vb[1]) / mag));
      score = 0.7 * score + 0.3 * ((cosine + 1) / 2);
    }
  }
  return score;
}

/** Weighted continuity in [0, 1]. A broken pelvis trajectory cannot pass the default threshold. */
export function continuityScore(
  a: ContinuityDescriptor,
  b: ContinuityDescriptor,
  image: { width: number; height: number },
): number {
  const diagonal = Math.hypot(image.width, image.height) || 1;
  const appearance = appearanceScore(a.appearance, b.appearance);
  const scale = Math.exp(-Math.abs(Math.log(a.scale / b.scale)));
  const pelvis = pelvisScore(a.pelvis, b.pelvis, diagonal);
  const score = 0.5 * appearance + 0.2 * scale + 0.3 * pelvis;
  return pelvis < 0.15 ? Math.min(score, 0.49) : score;
}

function personId(index: number): string {
  return `person-${String(index).padStart(2, '0')}`;
}

function byLocalId(a: ClipTrack, b: ClipTrack): number {
  return a.localId < b.localId ? -1 : a.localId > b.localId ? 1 : 0;
}

/**
 * Assign stable person ids across shot cuts.
 * The first shot numbers tracks by localId. Later shots greedily keep an id when continuity
 * meets the threshold. Ties break by previous id, then localId, so the result does not depend on input order.
 */
export function reconcilePersonIds(input: Clip2RigInput, options: ReconcileOptions = {}): ReconciledClip {
  const threshold = options.threshold ?? DefaultContinuityThreshold;
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1)
    throw new Error('continuity threshold 必须在 0..1');
  let next = 1;
  let previous: Array<{ id: string; descriptor: ContinuityDescriptor }> = [];
  const shots: ReconciledClip['shots'] = [];
  const assignments: ReconciledClip['assignments'] = [];
  for (const shot of input.shots) {
    const tracks = [...shot.tracks].sort(byLocalId);
    const described = tracks.map((track) => ({ track, descriptor: continuityDescriptor(track) }));
    const pairs: Array<{ score: number; prev: number; nextIndex: number }> = [];
    for (let prev = 0; prev < previous.length; prev++) {
      for (let nextIndex = 0; nextIndex < described.length; nextIndex++) {
        pairs.push({
          score: continuityScore(previous[prev]!.descriptor, described[nextIndex]!.descriptor, input.image),
          prev,
          nextIndex,
        });
      }
    }
    pairs.sort((a, b) => {
      const delta = b.score - a.score;
      if (Math.abs(delta) > 1e-12) return delta;
      const id = previous[a.prev]!.id < previous[b.prev]!.id ? -1 : previous[a.prev]!.id > previous[b.prev]!.id ? 1 : 0;
      if (id !== 0) return id;
      const localA = described[a.nextIndex]!.track.localId;
      const localB = described[b.nextIndex]!.track.localId;
      return localA < localB ? -1 : localA > localB ? 1 : 0;
    });
    const usedPrev = new Set<number>();
    const usedNext = new Set<number>();
    const matched = new Map<number, { id: string; score: number }>();
    for (const pair of pairs) {
      if (pair.score < threshold) break;
      if (usedPrev.has(pair.prev) || usedNext.has(pair.nextIndex)) continue;
      usedPrev.add(pair.prev);
      usedNext.add(pair.nextIndex);
      matched.set(pair.nextIndex, { id: previous[pair.prev]!.id, score: pair.score });
    }
    const people: ReconciledPerson[] = [];
    const carried: Array<{ id: string; descriptor: ContinuityDescriptor }> = [];
    for (let index = 0; index < described.length; index++) {
      const item = described[index]!;
      const hit = matched.get(index);
      const id = hit?.id ?? personId(next++);
      people.push({
        id,
        localId: item.track.localId,
        appearance: item.descriptor.appearance,
        scale: item.descriptor.scale,
        pelvis: item.descriptor.pelvis,
        frames: item.track.frames,
      });
      carried.push({ id, descriptor: item.descriptor });
      assignments.push({ shotId: shot.id, localId: item.track.localId, personId: id, score: hit ? hit.score : null });
    }
    previous = carried;
    shots.push({ id: shot.id, camera: shot.camera, people });
  }
  return { image: input.image, shots, assignments };
}
