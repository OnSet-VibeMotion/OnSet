import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { measurePcm16Metrics } from '../baseassets/sfx';
import { envMap } from '../envutil';
import { decodeMonoFloat32PCM, type MotionPeakAnalysis, newToolchain } from '../mediaprobe';
import { ffmpeg, hasFfmpeg } from '../mediaprobe/testutil';
import {
  AutoFoleyPaletteIds,
  analyzeAndDraftAutoFoley,
  detectAudioTransients,
  draftAutoFoleyEvents,
  matchMotionTransients,
  midiToHz,
  parseSfxEvents,
  pentatonicMidiForIndex,
  pentatonicNoteForIndex,
  renderAutoFoley,
  rmsEnvelope,
  summarizeSpectralBalance,
  synthesizePentatonicHit,
  verifyMotionAudioSync,
} from './index';

const Frames = [12, 18, 26, 30, 37, 43, 48, 52, 56];
const Energies = [8, 6, 10, 5, 7, 4, 9, 6, 8];
const analysis: MotionPeakAnalysis = {
  schema: 1,
  video: 'synthetic.mp4',
  fps: 30,
  sample_rate: 48_000,
  samples_per_frame: 1600,
  frame_count: 60,
  duration_seconds: 2,
  analysis_width: 160,
  analysis_height: 90,
  frames: [],
  motion_peaks: Frames.map((frame, index) => ({
    frame,
    time_s: Number((frame / 30).toFixed(3)),
    time_ms: Number(((frame / 30) * 1000).toFixed(3)),
    start_sample: frame * 1600,
    energy: Energies[index]!,
    prominence: Energies[index]!,
    kind: 'motion',
  })),
  scene_changes: [],
};

function makeMotionClip(dir: string): string {
  const changes: Array<[number, number, number]> = [
    [12, 17, 220],
    [18, 25, 60],
    [26, 29, 200],
    [30, 36, 60],
    [37, 42, 210],
    [43, 47, 90],
    [48, 51, 190],
    [52, 55, 120],
    [56, 59, 240],
  ];
  const frames: Buffer[] = [];
  for (let frame = 0; frame < 60; frame++) {
    const gray = changes.find(([start, end]) => frame >= start && frame <= end)?.[2] ?? 12;
    frames.push(Buffer.alloc(160 * 90, gray));
  }
  const raw = path.join(dir, 'frames.gray');
  const video = path.join(dir, 'motion.mp4');
  fs.writeFileSync(raw, Buffer.concat(frames));
  ffmpeg(
    '-v',
    'error',
    '-y',
    '-f',
    'rawvideo',
    '-pixel_format',
    'gray',
    '-video_size',
    '160x90',
    '-framerate',
    '30',
    '-i',
    raw,
    '-an',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-crf',
    '12',
    '-pix_fmt',
    'yuv420p',
    video,
  );
  return video;
}

describe('automatic harmonic foley and sync DSP', () => {
  it('maps successive hits only to D-major pentatonic pitches and renders five distinct stereo voices', () => {
    expect(AutoFoleyPaletteIds).toEqual(['clean-ui', 'warm-wood', 'glass-bell', 'tactile-mech', 'soft-cinematic']);
    expect(pentatonicNoteForIndex(0)).toBe('D5');
    expect(pentatonicNoteForIndex(5)).toBe('D6');
    expect(pentatonicMidiForIndex(6)).toBe(86);
    const expectedMidi = [74, 76, 78, 81, 83, 86];
    const fingerprints = new Set<string>();
    for (const palette of AutoFoleyPaletteIds) {
      const first = synthesizePentatonicHit({ palette, noteIndex: 2, seed: 7 });
      const again = synthesizePentatonicHit({ palette, noteIndex: 2, seed: 7 });
      expect(Buffer.from(first[0].buffer).equals(Buffer.from(again[0].buffer))).toBe(true);
      expect(first[0].length).toBe(first[1].length);
      expect(first[0].some((value) => Math.abs(value) > 0.01)).toBe(true);
      fingerprints.add(crypto.createHash('sha256').update(Buffer.from(first[0].buffer)).digest('hex'));
    }
    expect(fingerprints.size).toBe(5);
    expect(pentatonicMidiForIndex(2)).toBe(expectedMidi[2]);
    expect(midiToHz(81)).toBeCloseTo(880);
  });

  it('drafts valid schema-1 events at exactly 1600 samples/frame with deterministic WAV SHA-256 and true-peak guard', async () => {
    const events = draftAutoFoleyEvents({ analysis, palette: 'clean-ui' });
    expect(() => parseSfxEvents(events)).not.toThrow();
    expect(events.events.map((event) => event.frame)).toEqual(Frames);
    expect(events.events.every((event) => (event.frame! * 1600) % 1600 === 0)).toBe(true);
    for (const palette of AutoFoleyPaletteIds) {
      const first = await renderAutoFoley({ analysis, palette });
      const second = await renderAutoFoley({ analysis, palette });
      expect(first.wav.equals(second.wav), palette).toBe(true);
      expect(first.sha256).toBe(crypto.createHash('sha256').update(first.wav).digest('hex'));
      expect(first.events.events.length).toBe(9);
      const metrics = measurePcm16Metrics(first.wav);
      expect(metrics.sample_rate).toBe(48_000);
      expect(metrics.channels).toBe(2);
      expect(metrics.duration_seconds).toBe(2);
      expect(metrics.true_peak_dbtp, palette).toBeLessThanOrEqual(-1.5);
      expect(first.loudness_passed).toBe(true);
    }
  });

  it('detects an exact three-frame delay from decoded PCM and reports one-to-one matches', () => {
    const samples = new Float32Array(96_000);
    for (const frame of Frames) {
      const start = (frame + 3) * 1600;
      for (let i = 0; i < 1200; i++)
        samples[start + i] = 0.4 * Math.sin((2 * Math.PI * 600 * i) / 48_000) * Math.exp(-i / 220);
    }
    const transients = detectAudioTransients(samples, 48_000);
    const matched = matchMotionTransients(analysis, transients, 50);
    expect(matched.summary.matched_events).toBe(9);
    expect(matched.summary.unmatched_events).toBe(0);
    expect(matched.summary.mean_offset_ms).toBeCloseTo(100, 0);
    expect(matched.summary.max_abs_offset_ms).toBeLessThanOrEqual(101);
    expect(matched.summary.passed).toBe(false);
    expect(matched.matches[0]!.offset_ms).toBeCloseTo(100, 0);
    expect(matchMotionTransients(analysis, [], 50).summary.matched_events).toBe(0);
  });

  it('computes RMS envelope and finite normalized spectral balance', () => {
    const samples = new Float32Array(8192);
    for (let i = 0; i < samples.length; i++) samples[i] = 0.3 * Math.sin((2 * Math.PI * 500 * i) / 48_000);
    expect(rmsEnvelope(samples, 48_000).values.length).toBe(171);
    const spectrum = summarizeSpectralBalance(samples, 48_000);
    expect(spectrum.map((band) => band.band)).toEqual([
      '0-80',
      '80-300',
      '300-1000',
      '1000-4000',
      '4000-12000',
      '12000-24000',
    ]);
    expect(spectrum.reduce((sum, band) => sum + band.energy_ratio, 0)).toBeCloseTo(1, 5);
    expect(spectrum[2]!.relative_db).toBeGreaterThan(spectrum[4]!.relative_db);
  });
});

describe('real FFmpeg auto foley / AV sync integration', () => {
  it.skipIf(!hasFfmpeg)(
    'renders, measures, muxes and detects aligned and +100ms audio objectively',
    async () => {
      const toolchain = newToolchain(envMap());
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-auto-foley-'));
      const video = makeMotionClip(dir);
      const analyzed = await analyzeAndDraftAutoFoley({ toolchain, video, palette: 'glass-bell' });
      const rendered = await renderAutoFoley({ analysis: analyzed.analysis, palette: 'glass-bell', toolchain });
      expect(rendered.true_peak_dbtp).toBeLessThanOrEqual(-1.5);
      expect(rendered.integrated_lufs).toBeGreaterThan(-100);
      const wav = path.join(dir, 'auto.wav');
      fs.writeFileSync(wav, rendered.wav);

      const aligned = await verifyMotionAudioSync(toolchain, video, { audio: wav, toleranceMs: 5 });
      expect(aligned.sync.matched_events).toBe(9);
      expect(aligned.sync.mean_offset_ms).not.toBeNull();
      expect(Math.abs(aligned.sync.mean_offset_ms!)).toBeLessThanOrEqual(1);
      expect(aligned.sync.p95_abs_offset_ms).toBeLessThanOrEqual(1);
      expect(aligned.sync.passed).toBe(true);
      expect(aligned.spectral_balance.length).toBe(6);

      const shifted = path.join(dir, 'shifted.wav');
      ffmpeg('-v', 'error', '-y', '-i', wav, '-af', 'adelay=100|100', '-c:a', 'pcm_s16le', shifted);
      const late = await verifyMotionAudioSync(toolchain, video, { audio: shifted, toleranceMs: 50 });
      expect(late.sync.matched_events).toBe(9);
      expect(late.sync.mean_offset_ms).toBeCloseTo(100, 0);
      expect(late.sync.max_abs_offset_ms).toBeLessThanOrEqual(101);
      expect(late.sync.passed).toBe(false);
      const pcm = await decodeMonoFloat32PCM(toolchain, shifted, 48_000);
      expect(pcm.length).toBeGreaterThan(96_000);

      const muxed = path.join(dir, 'muxed.mp4');
      ffmpeg('-v', 'error', '-y', '-i', video, '-i', wav, '-c:v', 'copy', '-c:a', 'aac', '-shortest', muxed);
      const internal = await verifyMotionAudioSync(toolchain, muxed, { toleranceMs: 5 });
      expect(internal.audio_source).toBe('muxed');
      expect(internal.sync.matched_events).toBe(9);
      expect(Math.abs(internal.sync.mean_offset_ms!)).toBeLessThanOrEqual(1);
    },
    60_000,
  );
});
