/**
 * Silent-motion to procedural foley. Integer frame/sample clocks (1600 samples/frame at
 * 48 kHz / 30 fps) were independently implemented after studying MIT-licensed
 * maxliebscher/FireyJS (Copyright 2026 Max Liebscher and FireyJS contributors).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { BaseSfxSampleRate, BaseSfxTargetTruePeakDB } from '../baseassets/sfx';
import { formatFixed } from '../gofmt';
import { marshalIndent } from '../gojson';
import { detectMotionPeaks, type MotionPeakAnalysis, measureEbur128WavBuffer, type Toolchain } from '../mediaprobe';
import { finalizeBusToWav, mixIntoBus, type SampleSpan } from './bus';
import { type AutoFoleyPaletteId, midiToHz, pentatonicMidiForIndex, synthesizePentatonicHit } from './pentatonic_synth';
import type { StereoBuffer } from './presets_ui';
import type { SfxEvent, SfxEventsDocument } from './schema';

export const AutoFoleySchemaVersion = 1;

/** Strictly schema-1 compatible; frame locks the event to frame * round(rate/fps). */
export interface AutoFoleyEvent extends SfxEvent {
  id: string;
  frame: number;
}
export interface AutoFoleyEventsDocument extends Omit<SfxEventsDocument, 'events'> {
  events: AutoFoleyEvent[];
}
export interface AutoFoleyInput {
  analysis: MotionPeakAnalysis;
  palette: AutoFoleyPaletteId;
}
export interface AutoFoleyRenderResult {
  wav: Buffer;
  sha256: string;
  events: AutoFoleyEventsDocument;
  event_json: string;
  integrated_lufs: number;
  lra_lu: number;
  true_peak_dbtp: number;
  ceiling_db: number;
  loudness_passed: boolean;
}
export interface RenderAutoFoleyOptions extends AutoFoleyInput {
  toolchain?: Toolchain;
  ceilingDb?: number;
}

export function draftAutoFoleyEvents(input: AutoFoleyInput): AutoFoleyEventsDocument {
  const { analysis, palette } = input;
  const peakEnergy = Math.max(1, ...analysis.motion_peaks.map((peak) => peak.energy));
  const events = analysis.motion_peaks.map((peak, index): AutoFoleyEvent => {
    const intensity = Math.max(0.25, Math.min(1, peak.energy / peakEnergy));
    const hz = midiToHz(pentatonicMidiForIndex(index));
    return {
      id: `motion-${String(peak.frame).padStart(6, '0')}`,
      frame: peak.frame,
      preset: peak.kind === 'scene_change' ? 'impact' : 'ui-pop',
      gain_db: Number(formatFixed(-15 + intensity * 5, 2)),
      pan: Number(formatFixed(((index % 5) - 2) * 0.08, 2)),
      seed: 2026 + index * 97,
      duration_s: palette === 'glass-bell' ? 0.85 : palette === 'soft-cinematic' ? 0.6 : 0.3,
      note: `${palette} / ${peak.kind} / pentatonic ${index} (${formatFixed(hz, 3)}Hz) / motion ${formatFixed(peak.energy, 3)}`,
    };
  });
  return { schema: 1, scene_id: 'auto-motion-foley', events };
}

export function serializeAutoFoleyEvents(events: AutoFoleyEventsDocument): string {
  return `${marshalIndent(events, '  ', false)}\n`;
}

export async function analyzeAndDraftAutoFoley(options: {
  toolchain: Toolchain;
  video: string;
  palette: AutoFoleyPaletteId;
  sampleRate?: number;
  signal?: AbortSignal;
}): Promise<{ analysis: MotionPeakAnalysis; events: AutoFoleyEventsDocument; source_sha256: string }> {
  const analysis = await detectMotionPeaks(options.toolchain, options.video, {
    sampleRate: options.sampleRate,
    signal: options.signal,
  });
  const sourceSha256 = crypto.createHash('sha256').update(fs.readFileSync(options.video)).digest('hex');
  return {
    analysis,
    events: draftAutoFoleyEvents({ analysis, palette: options.palette }),
    source_sha256: sourceSha256,
  };
}

/** Pure JS synthesis/mix/master; only EBU R128 measurement delegates to mediaprobe FFmpeg. */
export async function renderAutoFoley(options: RenderAutoFoleyOptions): Promise<AutoFoleyRenderResult> {
  const events = draftAutoFoleyEvents(options);
  const { analysis } = options;
  const sampleRate = analysis.sample_rate;
  if (sampleRate !== BaseSfxSampleRate) throw new Error('自动拟音仅输出 48000Hz 工作格式');
  const perFrame = analysis.samples_per_frame;
  const totalSamples = analysis.frame_count * perFrame;
  if (!Number.isSafeInteger(totalSamples) || totalSamples < 1 || totalSamples > 1_073_741_800) {
    throw new Error('自动拟音 WAV 采样长度无效或超出 RIFF 上限');
  }
  const bus: StereoBuffer = [new Float64Array(totalSamples), new Float64Array(totalSamples)];
  const spans: SampleSpan[] = [];
  const peakEnergy = Math.max(1, ...analysis.motion_peaks.map((peak) => peak.energy));
  for (const [index, event] of events.events.entries()) {
    const peak = analysis.motion_peaks[index]!;
    const startSample = peak.start_sample;
    const clip = synthesizePentatonicHit({
      palette: options.palette,
      noteIndex: index,
      sampleRate,
      seed: event.seed,
      intensity: Math.max(0.25, peak.energy / peakEnergy),
      pan: event.pan,
    });
    const mixed = mixIntoBus(bus, clip, startSample, 10 ** ((event.gain_db ?? -12) / 20), 0, sampleRate);
    if (mixed.activeSpan) spans.push(mixed.activeSpan);
  }
  const ceilingDb = options.ceilingDb ?? BaseSfxTargetTruePeakDB;
  const mastered = finalizeBusToWav(bus, spans, sampleRate, ceilingDb, true);
  let loudness = { integrated_lufs: -120, lra_lu: 0, true_peak_dbtp: mastered.metrics.true_peak_dbtp };
  if (options.toolchain && events.events.length > 0)
    loudness = await measureEbur128WavBuffer(options.toolchain, mastered.wav);
  const round2 = (value: number) => Number(formatFixed(value, 2));
  const integrated = round2(loudness.integrated_lufs);
  const truePeak = round2(Math.max(loudness.true_peak_dbtp, mastered.metrics.true_peak_dbtp));
  const passed = truePeak <= ceilingDb + 0.01 && (!options.toolchain || integrated > -100);
  if (!passed) throw new Error(`自动拟音母带未通过电平护栏：真峰 ${truePeak} dBTP / 响度 ${integrated} LUFS`);
  return {
    wav: mastered.wav,
    sha256: crypto.createHash('sha256').update(mastered.wav).digest('hex'),
    events,
    event_json: serializeAutoFoleyEvents(events),
    integrated_lufs: integrated,
    lra_lu: round2(loudness.lra_lu),
    true_peak_dbtp: truePeak,
    ceiling_db: ceilingDb,
    loudness_passed: passed,
  };
}
