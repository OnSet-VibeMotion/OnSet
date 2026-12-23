/**
 * Silent-motion to procedural foley. Integer frame/sample clocks (1600 samples/frame at
 * 48 kHz / 30 fps) were independently implemented after studying MIT-licensed
 * maxliebscher/FireyJS (Copyright 2026 Max Liebscher and FireyJS contributors).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { BaseSfxSampleRate, BaseSfxTargetTruePeakDB } from '../baseassets/sfx';
import { formatFixed } from '../gofmt';
import { marshalIndent } from '../gojson';
import {
  detectMotionPeaks,
  type EbuR128Loudness,
  type MotionPeakAnalysis,
  parseEbur128Summary,
  sampleAtFrame,
  type Toolchain,
} from '../mediaprobe';
import { commandError } from '../mediaprobe/run';
import { finalizeBusToWav, mixIntoBus, type SampleSpan } from './bus';
import { type AutoFoleyPaletteId, midiToHz, pentatonicMidiForIndex, synthesizePentatonicHit } from './pentatonic_synth';
import type { StereoBuffer } from './presets_ui';
import type { SfxEvent, SfxEventsDocument } from './schema';

export const AutoFoleySchemaVersion = 1;

/** Cancellable EBU R128 measurement shared by rendering and sync verification. */
export async function measureEbur128LoudnessAsync(
  toolchain: Toolchain,
  file: string,
  signal?: AbortSignal,
  firstAudioOnly = false,
): Promise<EbuR128Loudness> {
  signal?.throwIfAborted();
  const args = ['-hide_banner', '-nostats', '-nostdin', '-i', file];
  if (firstAudioOnly) args.push('-map', '0:a:0');
  args.push('-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-');
  const ran = await toolchain.runAsync(toolchain.ffmpegPath(), args, { signal, captureStderr: true });
  signal?.throwIfAborted();
  if (ran.error) throw new Error(`无法用 ebur128 测量响度：${file}（${commandError(ran)}）`);
  return parseEbur128Summary(ran.stderr.toString('utf8'));
}

async function measureWavBuffer(toolchain: Toolchain, wav: Buffer, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-ebur128-'));
  const file = path.join(dir, 'probe.wav');
  try {
    fs.writeFileSync(file, wav);
    return await measureEbur128LoudnessAsync(toolchain, file, signal);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Strictly schema-1 compatible; frame locks the event to its cumulative frame/sample clock. */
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
  integrated_lufs: number | null;
  lra_lu: number | null;
  true_peak_dbtp: number;
  ceiling_db: number;
  loudness_measured: boolean;
  loudness_passed: boolean | null;
}
export interface RenderAutoFoleyOptions extends AutoFoleyInput {
  toolchain?: Toolchain;
  ceilingDb?: number;
  signal?: AbortSignal;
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
  options.signal?.throwIfAborted();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-auto-foley-'));
  try {
    // Analyze and hash the same immutable snapshot even if an upstream renderer replaces the source path.
    const snapshot = path.join(dir, `source${path.extname(options.video)}`);
    const hash = crypto.createHash('sha256');
    const input = fs.createReadStream(options.video);
    input.on('data', (chunk: string | Buffer) => {
      hash.update(chunk);
    });
    await pipeline(input, fs.createWriteStream(snapshot), options.signal ? { signal: options.signal } : {});
    const analysis = await detectMotionPeaks(options.toolchain, snapshot, {
      sampleRate: options.sampleRate,
      signal: options.signal,
    });
    analysis.video = options.video;
    return {
      analysis,
      events: draftAutoFoleyEvents({ analysis, palette: options.palette }),
      source_sha256: hash.digest('hex'),
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Pure JS synthesis/mix/master; only EBU R128 measurement delegates to mediaprobe FFmpeg. */
export async function renderAutoFoley(options: RenderAutoFoleyOptions): Promise<AutoFoleyRenderResult> {
  options.signal?.throwIfAborted();
  const events = draftAutoFoleyEvents(options);
  const { analysis } = options;
  const sampleRate = analysis.sample_rate;
  if (sampleRate !== BaseSfxSampleRate) throw new Error('自动拟音仅输出 48000Hz 工作格式');
  const totalSamples = sampleAtFrame(analysis.frame_count, sampleRate, analysis.fps);
  if (!Number.isSafeInteger(totalSamples) || totalSamples < 1 || totalSamples > 1_073_741_800) {
    throw new Error('自动拟音 WAV 采样长度无效或超出 RIFF 上限');
  }
  const bus: StereoBuffer = [new Float64Array(totalSamples), new Float64Array(totalSamples)];
  const spans: SampleSpan[] = [];
  for (const [index, event] of events.events.entries()) {
    const peak = analysis.motion_peaks[index]!;
    const clip = synthesizePentatonicHit({
      palette: options.palette,
      noteIndex: index,
      sampleRate,
      seed: event.seed,
      // Motion dynamics belong to schema-compatible gain_db, not a second synth gain stage.
      pan: event.pan,
    });
    const mixed = mixIntoBus(bus, clip, peak.start_sample, 10 ** ((event.gain_db ?? -12) / 20), 0, sampleRate);
    if (mixed.activeSpan) spans.push(mixed.activeSpan);
  }
  const ceilingDb = options.ceilingDb ?? BaseSfxTargetTruePeakDB;
  const mastered = finalizeBusToWav(bus, spans, sampleRate, ceilingDb, true);
  const loudness =
    options.toolchain && events.events.length > 0
      ? await measureWavBuffer(options.toolchain, mastered.wav, options.signal)
      : null;
  options.signal?.throwIfAborted();
  const round2 = (value: number) => Number(formatFixed(value, 2));
  const rawTruePeak = Math.max(loudness?.true_peak_dbtp ?? -120, mastered.metrics.true_peak_dbtp);
  const loudnessPassed = loudness ? loudness.integrated_lufs > -100 : null;
  const passed = rawTruePeak <= ceilingDb && loudnessPassed !== false;
  if (!passed) {
    const integrated = loudness ? round2(loudness.integrated_lufs) : null;
    throw new Error(
      `自动拟音母带未通过电平护栏：真峰 ${round2(rawTruePeak)} dBTP / 响度 ${integrated ?? '未测量'} LUFS`,
    );
  }
  return {
    wav: mastered.wav,
    sha256: crypto.createHash('sha256').update(mastered.wav).digest('hex'),
    events,
    event_json: serializeAutoFoleyEvents(events),
    integrated_lufs: loudness ? round2(loudness.integrated_lufs) : null,
    lra_lu: loudness ? round2(loudness.lra_lu) : null,
    true_peak_dbtp: round2(rawTruePeak),
    ceiling_db: ceilingDb,
    loudness_measured: loudness !== null,
    loudness_passed: loudness ? passed : null,
  };
}
