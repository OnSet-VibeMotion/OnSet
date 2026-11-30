import fs from 'node:fs';
import path from 'node:path';
import * as align from '../align';
import { totalFrames } from '../frames';
import { atomicWrite } from '../fsutil';
import { goRound, goTrimSpace } from '../gofmt';
import { marshalIndent } from '../gojson';
import { MixSampleRate, type Toolchain } from '../mediaprobe';
import * as srt from '../srt';
import type { SplitEpisodeSpec } from './types';

export interface SliceAudioAndTimingOptions {
  sourceRoot: string;
  outDir: string;
  episode: SplitEpisodeSpec;
  isFirst: boolean;
  isLast: boolean;
  fps: number;
  totalEpisodeFrames: number;
  closingHoldFrames: number;
  microFadeMs: number;
  toolchain: Toolchain;
  signal?: AbortSignal;
}

export interface SliceAudioAndTimingResult {
  voiceWav?: string;
  scriptFinal?: string;
  alignJson?: string;
  voiceSrt?: string;
  phraseTimeline?: string;
  timingReport?: string;
  phraseIds: Set<string>;
}

const round3 = (n: number) => goRound(n * 1000) / 1000;

/** 按段落序号闭区间 [pStart, pEnd] 截取 script-final.md，保留所属章节标题、读法与 @{id} 标记。 */
export function sliceScriptMarkdown(markdown: string, range: [number, number]): string {
  const [pStart, pEnd] = range;
  const lines = markdown.replaceAll('\r\n', '\n').split('\n');
  const out: string[] = [];
  let paraIdx = 0;
  let lastHeading = '';
  let emittedHeading = false;
  let inRange = false;

  for (const raw of lines) {
    const trimmed = goTrimSpace(raw);
    if (!trimmed) {
      if (inRange && out.length > 0 && out[out.length - 1] !== '') out.push('');
      continue;
    }
    if (trimmed.startsWith('#')) {
      lastHeading = trimmed;
      if (inRange && paraIdx < pEnd) {
        if (out.length > 0 && out[out.length - 1] !== '') out.push('');
        out.push(trimmed);
        out.push('');
      }
      continue;
    }
    paraIdx++;
    if (paraIdx >= pStart && paraIdx <= pEnd) {
      if (!emittedHeading && lastHeading) {
        out.push(lastHeading);
        out.push('');
      }
      emittedHeading = true;
      inRange = true;
      out.push(raw);
    } else if (paraIdx > pEnd) {
      break;
    }
  }
  while (out.length > 0 && out[out.length - 1] === '') out.pop();
  return out.length > 0 ? out.join('\n') + '\n' : '';
}

/** 裁剪并归零 align.json 词元数组。 */
export function sliceAlignItems(items: readonly align.Item[], startSec: number, endSec: number): align.Item[] {
  const maxDur = Math.max(0.01, endSec - startSec);
  const out: align.Item[] = [];
  for (const item of items) {
    const mid = (item.start + item.end) / 2;
    if (mid < startSec - 0.005 || mid > endSec + 0.005) continue;
    const s = round3(Math.max(0, Math.min(maxDur, item.start - startSec)));
    const e = round3(Math.max(s, Math.min(maxDur, item.end - startSec)));
    out.push({ text: item.text, start: s, end: e, segment: item.segment ?? 0 });
  }
  return out;
}

function buildFallbackSrtCues(sourceRoot: string, startSec: number, endSec: number, maxDur: number): srt.Cue[] {
  const srtFile = path.join(sourceRoot, 'production/audio/voice.srt');
  if (!fs.existsSync(srtFile)) return [];
  const cues = srt.readCues(srtFile);
  const shifted: srt.Cue[] = [];
  for (const cue of cues) {
    const mid = (cue.start_seconds + cue.end_seconds) / 2;
    if (mid < startSec - 0.01 || mid > endSec + 0.01) continue;
    const s = round3(Math.max(0, Math.min(maxDur, cue.start_seconds - startSec)));
    const e = round3(Math.min(maxDur, Math.max(s + 0.05, cue.end_seconds - startSec)));
    if (e <= s) continue;
    shifted.push({ index: shifted.length + 1, start_seconds: s, end_seconds: e, text: cue.text });
  }
  return shifted;
}

function formatFallbackSrt(cues: readonly srt.Cue[]): string {
  const fmt = (sec: number) => {
    const ms = Math.max(0, goRound(sec * 1000));
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    const r = ms % 1000;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(r).padStart(3, '0')}`;
  };
  return (
    cues.map((c) => `${c.index}\n${fmt(c.start_seconds)} --> ${fmt(c.end_seconds)}\n${c.text}`).join('\n\n') +
    (cues.length ? '\n' : '')
  );
}

function buildTimingReportObj(
  subtitles: readonly srt.Cue[],
  fps: number,
  totalEpFrames: number,
  closingHoldFrames: number,
): Record<string, unknown> {
  const duration = totalEpFrames / fps;
  const voiceEnd = subtitles.reduce((m, c) => Math.max(m, c.end_seconds), 0);
  const voiceEndFrame = Math.min(
    totalEpFrames,
    voiceEnd > 0 ? totalFrames(voiceEnd, fps) : Math.max(0, totalEpFrames - closingHoldFrames),
  );
  const gaps: Array<{ start_seconds: number; end_seconds: number }> = [];
  let cursor = 0;
  for (const cue of [...subtitles].sort((a, b) => a.start_seconds - b.start_seconds)) {
    if (cue.start_seconds > cursor) gaps.push({ start_seconds: cursor, end_seconds: cue.start_seconds });
    cursor = Math.max(cursor, cue.end_seconds);
  }
  if (cursor < duration) gaps.push({ start_seconds: cursor, end_seconds: duration });
  return {
    schema: 1,
    fps,
    total_frames: totalEpFrames,
    duration_seconds: duration,
    voice_end_seconds: round3(voiceEnd > 0 ? voiceEnd : duration),
    voice_end_frame_exclusive: voiceEndFrame,
    closing_hold_frames: Math.max(0, totalEpFrames - voiceEndFrame),
    max_closing_hold_frames: Math.max(30, totalEpFrames - voiceEndFrame),
    sample_rate: MixSampleRate,
    target_samples_per_channel: goRound(duration * MixSampleRate),
    subtitles,
    gaps,
  };
}

/**
 * 裁剪单集 voice.wav（样本级精确裁剪 + 首尾微淡出 + 精确补齐目标采样数），
 * 并确定性重建归零后的 script-final.md、align.json、voice.srt、phrase-timeline.json 与 timing-report.json。
 */
export async function sliceEpisodeAudioAndTiming(opts: SliceAudioAndTimingOptions): Promise<SliceAudioAndTimingResult> {
  const {
    sourceRoot,
    outDir,
    episode,
    isFirst,
    isLast,
    fps,
    totalEpisodeFrames,
    closingHoldFrames,
    microFadeMs,
    toolchain,
    signal,
  } = opts;
  fs.mkdirSync(outDir, { recursive: true });

  const result: SliceAudioAndTimingResult = { phraseIds: new Set<string>() };
  const targetSamples = goRound((totalEpisodeFrames / fps) * MixSampleRate);
  const srcVoice = path.join(sourceRoot, 'production/audio/voice.wav');
  // 校验采样预算：若关闭尾垫/引导卡导致吸附后的源区间超出了本集视频总采样数，则回退到精确帧边界，避免末尾 atrim 截断吸附保留的旁白。
  const frameStartSec = episode.start_frame / fps;
  const frameEndSec = episode.end_frame_exclusive / fps;
  const requestedSamples = goRound((episode.audio_end_seconds - episode.audio_start_seconds) * MixSampleRate);
  const effectiveAudioStart = requestedSamples > targetSamples ? frameStartSec : episode.audio_start_seconds;
  const effectiveAudioEnd = requestedSamples > targetSamples ? frameEndSec : episode.audio_end_seconds;

  if (fs.existsSync(srcVoice)) {
    const startSample = Math.max(0, goRound(effectiveAudioStart * MixSampleRate));
    const endSample = Math.min(
      startSample + targetSamples,
      Math.max(startSample + 1, goRound(effectiveAudioEnd * MixSampleRate)),
    );
    const sliceDur = (endSample - startSample) / MixSampleRate;
    const filters: string[] = [
      `aformat=sample_fmts=fltp:sample_rates=${MixSampleRate}:channel_layouts=stereo`,
      `atrim=start_sample=${startSample}:end_sample=${endSample}`,
      'asetpts=PTS-STARTPTS',
    ];
    const fadeInSec = !isFirst ? Math.min(0.005, sliceDur / 4) : 0;
    const fadeOutSec = !isLast && microFadeMs > 0 ? Math.min(microFadeMs / 1000, sliceDur / 4) : 0;
    if (fadeInSec > 0) filters.push(`afade=t=in:st=0:d=${fadeInSec.toFixed(6)}:curve=qsin`);
    if (fadeOutSec > 0) {
      const st = Math.max(0, sliceDur - fadeOutSec);
      filters.push(`afade=t=out:st=${st.toFixed(6)}:d=${fadeOutSec.toFixed(6)}:curve=qsin`);
    }
    filters.push(`apad=whole_len=${targetSamples}`, `atrim=end_sample=${targetSamples}`);

    const destVoice = path.join(outDir, 'voice.wav');
    await toolchain.transcode(
      destVoice,
      ['-i', srcVoice, '-af', filters.join(','), '-vn', '-ar', String(MixSampleRate), '-ac', '2', '-c:a', 'pcm_s16le'],
      signal,
    );
    result.voiceWav = destVoice;
  }

  const srcScript = path.join(sourceRoot, 'production/script-final.md');
  const srcAlign = path.join(sourceRoot, 'production/audio/align.json');
  let subScriptText = '';
  if (fs.existsSync(srcScript) && episode.paragraph_range) {
    subScriptText = sliceScriptMarkdown(fs.readFileSync(srcScript, 'utf8'), episode.paragraph_range);
    if (subScriptText) {
      const destScript = path.join(outDir, 'script-final.md');
      atomicWrite(destScript, subScriptText, 0o644);
      result.scriptFinal = destScript;
    }
  }

  let shiftedAlign: align.Item[] = [];
  if (fs.existsSync(srcAlign)) {
    try {
      const rawAlign = align.loadEvidence(srcAlign);
      shiftedAlign = sliceAlignItems(rawAlign, effectiveAudioStart, effectiveAudioEnd);
      const destAlign = path.join(outDir, 'align.json');
      atomicWrite(destAlign, marshalIndent(shiftedAlign) + '\n', 0o644);
      result.alignJson = destAlign;
    } catch {
      shiftedAlign = [];
    }
  }

  let cuesForTiming: srt.Cue[] = [];
  let builtWithAlign = false;
  if (subScriptText && shiftedAlign.length > 0) {
    try {
      const parsed = align.parseScript(subScriptText);
      const built = align.build(parsed, shiftedAlign, { fps });
      if (built.report.ok) {
        const destSrt = path.join(outDir, 'voice.srt');
        align.writeSRT(destSrt, built.cues);
        result.voiceSrt = destSrt;
        const destTimeline = path.join(outDir, 'phrase-timeline.json');
        align.writeJSON(destTimeline, align.timelineToJSON(built.timeline));
        result.phraseTimeline = destTimeline;
        for (const p of built.timeline.phrases ?? []) result.phraseIds.add(p.phrase_id);
        cuesForTiming = built.cues.map((c) => ({
          index: c.index,
          start_seconds: round3(c.startMs / 1000),
          end_seconds: round3(c.endMs / 1000),
          text: c.text,
        }));
        builtWithAlign = true;
      }
    } catch {
      builtWithAlign = false;
    }
  }

  if (!builtWithAlign) {
    const maxDur = totalEpisodeFrames / fps;
    cuesForTiming = buildFallbackSrtCues(sourceRoot, effectiveAudioStart, effectiveAudioEnd, maxDur);
    if (cuesForTiming.length > 0) {
      const destSrt = path.join(outDir, 'voice.srt');
      atomicWrite(destSrt, formatFallbackSrt(cuesForTiming), 0o644);
      result.voiceSrt = destSrt;
    }
    const srcTimeline = path.join(sourceRoot, 'production/phrase-timeline.json');
    if (fs.existsSync(srcTimeline)) {
      const raw = JSON.parse(fs.readFileSync(srcTimeline, 'utf8')) as { phrases?: Array<Record<string, unknown>> };
      const localIds = new Set<string>();
      const shiftedPhrases = (raw.phrases ?? [])
        .filter((p) => {
          const sf = typeof p.start_frame === 'number' ? p.start_frame : -1;
          return sf >= episode.start_frame && sf < episode.end_frame_exclusive;
        })
        .map((p) => {
          const id = String(p.phrase_id ?? '');
          if (id) localIds.add(id);
          const sf = (p.start_frame as number) - episode.start_frame;
          const ef = Math.max(
            sf + 1,
            Math.min(totalEpisodeFrames, ((p.end_frame_exclusive as number) ?? sf + 1) - episode.start_frame),
          );
          return {
            ...p,
            start_frame: sf,
            end_frame_exclusive: ef,
            start_ms: goRound((sf / fps) * 1000),
            end_ms: goRound((ef / fps) * 1000),
          };
        });
      const destTimeline = path.join(outDir, 'phrase-timeline.json');
      atomicWrite(destTimeline, marshalIndent({ schema: 1, fps, phrases: shiftedPhrases }) + '\n', 0o644);
      result.phraseTimeline = destTimeline;
      for (const id of localIds) result.phraseIds.add(id);
    }
  }

  const report = buildTimingReportObj(cuesForTiming, fps, totalEpisodeFrames, closingHoldFrames);
  const destReport = path.join(outDir, 'timing-report.json');
  atomicWrite(destReport, marshalIndent(report) + '\n', 0o644);
  result.timingReport = destReport;
  return result;
}
