import fs from 'node:fs';
import path from 'node:path';
import * as beat from '../beat';
import { goRound } from '../gofmt';
import { type MixCue, MixSampleRate } from '../mediaprobe';
import { loadInventory } from '../reads';
import { contained, parsePhraseTimeline } from '../scene';

export interface RawCueSheet {
  schema: 1;
  anchors?: string;
  cues: Array<Record<string, unknown>>;
}

export interface RemapCueSheetOptions {
  sourceRoot: string;
  sourceSheet: RawCueSheet;
  epStartFrame: number;
  epEndFrameExclusive: number;
  targetFrames: number;
  fps: number;
  episodePhraseIds: ReadonlySet<string>;
}

const MinCutFadeInFrames = 24;
const MinCutFadeOutFrames = 45;

function loadEventStartMap(sourceRoot: string, fps: number): Map<string, number> {
  const file = path.join(sourceRoot, 'production/visible-event-inventory.json');
  if (!fs.existsSync(file)) return new Map();
  try {
    const inv = loadInventory(file);
    if (inv.fps !== fps) return new Map();
    return new Map(inv.events.map((e) => [e.event_id, e.enter_frame]));
  } catch {
    return new Map();
  }
}

/** 将整片 cue-sheet.json 无损重映射到某一集（区间裁剪 BGM 并平滑淡入淡出，SFX 自动按 phrase_id / 帧偏移重绑定）。 */
export function remapCueSheetForEpisode(opts: RemapCueSheetOptions): RawCueSheet {
  const { sourceRoot, sourceSheet, epStartFrame, epEndFrameExclusive, targetFrames, fps, episodePhraseIds } = opts;
  const epContentFrames = Math.max(1, epEndFrameExclusive - epStartFrame);
  let eventMap: Map<string, number> | undefined;
  const outCues: Array<Record<string, unknown>> = [];

  for (const raw of sourceSheet.cues ?? []) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const kind = raw.kind;
    if (kind === 'music') {
      const start = typeof raw.start_frame === 'number' ? raw.start_frame : 0;
      const dur = typeof raw.duration_frames === 'number' ? raw.duration_frames : 0;
      const end = start + dur;
      const interStart = Math.max(start, epStartFrame);
      const interEnd = Math.min(end, epEndFrameExclusive);
      if (interEnd <= interStart) continue;
      const newStart = interStart - epStartFrame;
      const newDur = Math.min(interEnd - interStart, targetFrames - newStart);
      if (newDur < 1) continue;
      const clippedHead = interStart > start;
      const clippedTail = interEnd < end;
      const origSourceStart = typeof raw.source_start_frame === 'number' ? raw.source_start_frame : 0;
      const newSourceStart = origSourceStart + (interStart - start);
      const origFadeIn = typeof raw.fade_in_frames === 'number' ? raw.fade_in_frames : 0;
      const origFadeOut = typeof raw.fade_out_frames === 'number' ? raw.fade_out_frames : 0;
      const halfDur = Math.max(1, Math.floor(newDur / 2));
      const newFadeIn = clippedHead
        ? Math.min(halfDur, Math.max(origFadeIn, MinCutFadeInFrames))
        : Math.min(halfDur, origFadeIn);
      const newFadeOut = clippedTail
        ? Math.min(halfDur, Math.max(origFadeOut, MinCutFadeOutFrames))
        : Math.min(halfDur, origFadeOut);

      const copy: Record<string, unknown> = {
        ...raw,
        start_frame: newStart,
        duration_frames: newDur,
        source_start_frame: newSourceStart,
        fade_in_frames: newFadeIn,
        fade_out_frames: newFadeOut,
      };
      delete copy.trim_start_seconds;
      outCues.push(copy);
      continue;
    }

    if (kind !== 'sfx') continue;

    if (raw.bed === true) {
      const start = typeof raw.start_frame === 'number' ? raw.start_frame : 0;
      const rawDur = typeof raw.duration_frames === 'number' ? raw.duration_frames : epEndFrameExclusive - start;
      const end = start + rawDur;
      const interStart = Math.max(start, epStartFrame);
      const interEnd = Math.min(end, epEndFrameExclusive);
      if (interEnd <= interStart) continue;
      const newStart = interStart - epStartFrame;
      const newDur = Math.min(interEnd - interStart, targetFrames - newStart);
      const origSourceStart = typeof raw.source_start_frame === 'number' ? raw.source_start_frame : 0;
      const copy: Record<string, unknown> = {
        ...raw,
        start_frame: newStart,
        duration_frames: newDur,
        source_start_frame: origSourceStart + (interStart - start),
      };
      delete copy.trim_start_seconds;
      outCues.push(copy);
      continue;
    }

    if (typeof raw.phrase_id === 'string' && raw.phrase_id !== '') {
      if (!episodePhraseIds.has(raw.phrase_id)) continue;
      const copy: Record<string, unknown> = { ...raw };
      delete copy.start_frame;
      outCues.push(copy);
      continue;
    }

    if (typeof raw.anchor_frame === 'number') {
      const shifted = raw.anchor_frame - epStartFrame;
      if (shifted < 0 || shifted >= epContentFrames) continue;
      const dur = typeof raw.duration_frames === 'number' ? raw.duration_frames : 1;
      const copy: Record<string, unknown> = {
        ...raw,
        anchor_frame: shifted,
        duration_frames: Math.min(dur, Math.max(1, targetFrames - shifted)),
      };
      delete copy.start_frame;
      outCues.push(copy);
      continue;
    }

    if (typeof raw.event_id === 'string' && raw.event_id !== '') {
      eventMap ??= loadEventStartMap(sourceRoot, fps);
      const enterFrame = eventMap.get(raw.event_id);
      if (enterFrame === undefined) continue;
      const shifted = enterFrame - epStartFrame;
      if (shifted < 0 || shifted >= epContentFrames) continue;
      const dur = typeof raw.duration_frames === 'number' ? raw.duration_frames : 1;
      const copy: Record<string, unknown> = {
        ...raw,
        anchor_frame: shifted,
        duration_frames: Math.min(dur, Math.max(1, targetFrames - shifted)),
      };
      delete copy.event_id;
      delete copy.start_frame;
      outCues.push(copy);
    }
  }

  return {
    schema: 1,
    ...(sourceSheet.anchors ? { anchors: sourceSheet.anchors } : {}),
    cues: outCues,
  };
}

/** 将子集的 RawCueSheet 解析为可直接喂给 mediaprobe.mixProgram() 的 MixCue[]。 */
export function resolveEpisodeMixCues(
  assetRoot: string,
  sheet: RawCueSheet,
  fps: number,
  frames: number,
  phraseTimelinePath?: string,
): MixCue[] {
  let phrases: Map<string, number> | undefined;
  const samples = (f: number) => goRound((f / fps) * MixSampleRate);
  const out: MixCue[] = [];

  for (const cue of sheet.cues) {
    if (cue.kind !== 'music' && cue.kind !== 'sfx') continue;
    if (typeof cue.asset !== 'string' || !cue.asset) continue;
    const file = contained(assetRoot, cue.asset, '混音素材');
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) continue;

    const baseSourceStart = typeof cue.source_start_frame === 'number' ? cue.source_start_frame : 0;
    const isBed = cue.bed === true;
    let start = 0;
    let sourceStartFrame = baseSourceStart;
    let trimmedFrames = 0;

    if (cue.kind === 'music' || isBed) {
      start = typeof cue.start_frame === 'number' ? cue.start_frame : 0;
    } else if (
      typeof cue.phrase_id === 'string' &&
      cue.phrase_id &&
      phraseTimelinePath &&
      fs.existsSync(phraseTimelinePath)
    ) {
      phrases ??= new Map(
        (parsePhraseTimeline(fs.readFileSync(phraseTimelinePath), fps).phrases ?? []).map((p) => [
          p.phrase_id,
          p.start_frame,
        ]),
      );
      const anchor = phrases.get(cue.phrase_id);
      if (anchor === undefined) continue;
      const peak = typeof cue.peak_seconds === 'number' ? cue.peak_seconds : 0;
      const timing = beat.resolveSfxPeakTiming(anchor, peak, fps, baseSourceStart);
      start = timing.start_frame;
      sourceStartFrame = timing.source_start_frame;
      trimmedFrames = timing.trimmed_frames;
    } else if (typeof cue.anchor_frame === 'number') {
      const peak = typeof cue.peak_seconds === 'number' ? cue.peak_seconds : 0;
      const timing = beat.resolveSfxPeakTiming(cue.anchor_frame, peak, fps, baseSourceStart);
      start = timing.start_frame;
      sourceStartFrame = timing.source_start_frame;
      trimmedFrames = timing.trimmed_frames;
    } else {
      continue;
    }

    const rawLength =
      isBed && cue.duration_frames === undefined
        ? Math.max(1, frames - start)
        : typeof cue.duration_frames === 'number'
          ? cue.duration_frames
          : 0;
    const length = Math.min(rawLength - trimmedFrames, frames - start);
    if (start < 0 || length < 1 || start >= frames) continue;

    const defaultGain = cue.kind === 'music' ? -18 : isBed ? 0 : -12;
    const gainDB = typeof cue.gain_db === 'number' ? cue.gain_db : defaultGain;
    const fadeInFrames = typeof cue.fade_in_frames === 'number' ? Math.min(cue.fade_in_frames, length) : 0;
    const fadeOutFrames = typeof cue.fade_out_frames === 'number' ? Math.min(cue.fade_out_frames, length) : 0;

    out.push({
      kind: cue.kind,
      file,
      start: samples(start),
      length: samples(length),
      sourceStart: samples(sourceStartFrame),
      gainDB,
      fadeIn: samples(fadeInFrames),
      fadeOut: samples(fadeOutFrames),
      ...(cue.allow_clip === true ? { allowClip: true } : {}),
    });
  }
  return out;
}
