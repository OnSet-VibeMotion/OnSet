import type { CloneShot, MimicMode } from './clone_types';
import { floor6 } from './cuts';
import type { SrtTimeline } from './srt_anchor';
import type { MimicShot, StyleDNA } from './types';

export interface TimedShot {
  startSec: number;
  endSec: number;
  durationSec: number;
  source: MimicShot;
  narrationText?: string;
  srtCueRange?: [number, number];
  anchorType: CloneShot['anchorType'];
}

function scriptLines(script: string): string[] {
  return script
    .split(/\r?\n/)
    .map((line) => line.replace(/[\t\n\f\r ]+/g, ' ').trim())
    .filter(Boolean);
}

function lineFor(lines: string[], index: number, count: number): string | undefined {
  if (lines.length === 0) return undefined;
  const from = Math.floor((index * lines.length) / count);
  const to = Math.floor(((index + 1) * lines.length) / count);
  return lines.slice(from, to).join(' ') || undefined;
}

function nearestAnchor(anchors: number[], target: number, from: number, to: number): number {
  let selected = from;
  for (let index = from; index <= to; index++) {
    if (Math.abs(anchors[index]! - target) < Math.abs(anchors[selected]! - target)) selected = index;
  }
  return selected;
}

function narrationFor(cues: SrtTimeline['cues'], startSec: number, endSec: number): string {
  return cues
    .map((cue) => {
      if (startSec <= cue.startSec && endSec >= cue.endSec) return cue.text;
      return cue.words
        .filter((word) => word.startSec < endSec && word.endSec > startSec)
        .map((word) => word.text)
        .join(' ');
    })
    .filter(Boolean)
    .join(' ');
}

function srtShots(dna: StyleDNA, timeline: SrtTimeline): TimedShot[] {
  const reference = dna.shots;
  const count = Math.max(1, Math.min(reference.length, timeline.anchors.length - 1));
  const indices = [0];
  for (let shot = 1; shot < count; shot++) {
    const sourceBoundary = Math.min(reference.length - 1, Math.round((shot * reference.length) / count) - 1);
    const ratio = reference[sourceBoundary]!.endSec / dna.source.durationSec;
    const target = ratio * timeline.durationSec;
    const previous = indices.at(-1)!;
    const latest = timeline.anchors.length - 1 - (count - shot);
    const selected = nearestAnchor(timeline.anchors, target, previous + 1, Math.max(previous + 1, latest));
    indices.push(selected);
  }
  indices.push(timeline.anchors.length - 1);
  return Array.from({ length: count }, (_, index) => {
    const startSec = timeline.anchors[indices[index]!]!;
    const endSec = timeline.anchors[indices[index + 1]!]!;
    const overlapping = timeline.cues.filter((cue) => cue.startSec < endSec && cue.endSec > startSec);
    const cues = overlapping.length > 0 ? overlapping : [timeline.cues[Math.min(index, timeline.cues.length - 1)]!];
    const sourceIndex = Math.min(reference.length - 1, Math.floor((index * reference.length) / count));
    return {
      startSec,
      endSec,
      durationSec: floor6(endSec - startSec),
      source: reference[sourceIndex]!,
      narrationText:
        overlapping.length > 0 ? narrationFor(overlapping, startSec, endSec) : cues.map((cue) => cue.text).join(' '),
      srtCueRange: [cues[0]!.index, cues.at(-1)!.index] as [number, number],
      anchorType: 'srt_cue' as const,
    };
  });
}

export function timeShots(dna: StyleDNA, mode: MimicMode, script: string, srt: SrtTimeline | undefined): TimedShot[] {
  if (mode === 'remix' && srt) return srtShots(dna, srt);
  const lines = scriptLines(script);
  return dna.shots.map((shot) => ({
    startSec: shot.startSec,
    endSec: shot.endSec,
    durationSec: shot.durationSec,
    source: shot,
    narrationText: lineFor(lines, shot.index, dna.shots.length),
    anchorType: 'frame',
  }));
}
