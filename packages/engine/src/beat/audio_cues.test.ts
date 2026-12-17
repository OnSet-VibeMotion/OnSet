import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { envMap } from '../envutil';
import { newToolchain } from '../mediaprobe';
import { analyze } from './analyze';
import { AudioCuesSampleRate, analyzeAudioCues, analyzePcmAudioCues } from './audio_cues';
import { generateDemoGroove } from './demo_groove';
import { EnvDirEnv } from './env';
import { readDraft } from './grid';
import { ClickFile, ConfigFile, CuesFile, DefaultConfig, DraftFile } from './store';
import { importTrack } from './track';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const temps: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-beat-cues-'));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** 构造单声道合成脉冲 PCM：在指定时刻添加带包络的特定频率正弦突发。 */
function synthesizeImpulsePcm(
  durationSec: number,
  sampleRate: number,
  hits: ReadonlyArray<{ timeSec: number; freqHz: number; amp?: number; durSec?: number }>,
): Float32Array {
  const samples = new Float32Array(Math.round(durationSec * sampleRate));
  for (const hit of hits) {
    const start = Math.round(hit.timeSec * sampleRate);
    const dur = hit.durSec ?? 0.08;
    const len = Math.round(dur * sampleRate);
    const amp = hit.amp ?? 0.85;
    for (let i = 0; i < len; i++) {
      const idx = start + i;
      if (idx < 0 || idx >= samples.length) continue;
      const t = i / sampleRate;
      const env = Math.min(1, t / 0.002) * Math.exp(-t / (dur * 0.35));
      samples[idx] = samples[idx]! + amp * env * Math.sin(2 * Math.PI * hit.freqHz * t);
    }
  }
  return samples;
}

describe('pure-Node 3-band audio cues DSP', () => {
  it('classifies synthetic low/mid/high impulses at exact 60fps frames and computes 0.5s RMS envelope', () => {
    const sr = AudioCuesSampleRate;
    const hits = [
      { timeSec: 0.5, freqHz: 80 }, // low (< 180Hz) -> frame 30
      { timeSec: 1.0, freqHz: 800 }, // mid (180..2000Hz) -> frame 60
      { timeSec: 1.5, freqHz: 5200 }, // high (> 2000Hz) -> frame 90
      { timeSec: 2.0, freqHz: 95 }, // low -> frame 120
      { timeSec: 2.5, freqHz: 1100 }, // mid -> frame 150
      { timeSec: 3.0, freqHz: 6400 }, // high -> frame 180
    ];
    const pcm = synthesizeImpulsePcm(4.0, sr, hits);
    const report = analyzePcmAudioCues(pcm, { sampleRate: sr, fps: 60 });

    expect(report.fps).toBe(60);
    expect(report.sampleRate).toBe(sr);
    expect(report.durationSec).toBeCloseTo(4.0, 2);
    expect(report.events.length).toBe(hits.length);

    const expectedBands = ['low', 'mid', 'high', 'low', 'mid', 'high'] as const;
    for (let i = 0; i < hits.length; i++) {
      const ev = report.events[i]!;
      const expectedFrame = Math.round(hits[i]!.timeSec * 60);
      expect(Math.abs(ev.frame - expectedFrame), `hit #${i} frame`).toBeLessThanOrEqual(1);
      expect(ev.band, `hit #${i} band`).toBe(expectedBands[i]);
      expect(ev.strength).toBeGreaterThan(0.5);
      expect(ev.strength).toBeLessThanOrEqual(1);
      expect(ev.bandWeights.low + ev.bandWeights.mid + ev.bandWeights.high).toBeCloseTo(1, 2);
      expect(ev.bandWeights[expectedBands[i]!]).toBeGreaterThan(0.75);
    }

    // 4.0s / 0.5s = 8 bins; bin 0 (0..0.5s) and bin 7 (3.5..4.0s) are silent while hit bins are loud
    expect(report.energyEnvelope.length).toBe(8);
    expect(report.energyEnvelope[0]!.rmsDbfs).toBeLessThan(-60);
    expect(report.energyEnvelope[1]!.rmsDbfs).toBeGreaterThan(-30);
    expect(report.energyEnvelope[7]!.rmsDbfs).toBeLessThan(-60);
  });

  it('estimates steady 120 BPM with high regularity and returns null BPM on ambiguous/irregular or silent audio', () => {
    const sr = AudioCuesSampleRate;
    const steadyHits = Array.from({ length: 12 }, (_, i) => ({
      timeSec: 0.25 + i * 0.5, // exact 120 BPM
      freqHz: i % 2 === 0 ? 85 : 900,
    }));
    const steadyReport = analyzePcmAudioCues(synthesizeImpulsePcm(7.0, sr, steadyHits), { sampleRate: sr, fps: 60 });
    expect(steadyReport.estimatedBpm).not.toBeNull();
    expect(Math.abs(steadyReport.estimatedBpm! - 120)).toBeLessThanOrEqual(2.5);
    expect(steadyReport.gridRegularity).toBeGreaterThanOrEqual(0.4);
    expect(steadyReport.phaseSec).not.toBeNull();

    // Irregular / non-periodic hits -> estimatedBpm must be null
    const irregularHits = [
      { timeSec: 0.3, freqHz: 100 },
      { timeSec: 1.07, freqHz: 900 },
      { timeSec: 2.61, freqHz: 4500 },
      { timeSec: 3.14, freqHz: 110 },
      { timeSec: 5.42, freqHz: 800 },
    ];
    const irregularReport = analyzePcmAudioCues(synthesizeImpulsePcm(6.0, sr, irregularHits), {
      sampleRate: sr,
      fps: 30,
    });
    expect(irregularReport.estimatedBpm).toBeNull();
    expect(irregularReport.phaseSec).toBeNull();

    // Pure silence -> 0 events, null BPM
    const silent = analyzePcmAudioCues(new Float32Array(sr * 2), { sampleRate: sr, fps: 30 });
    expect(silent.events).toEqual([]);
    expect(silent.estimatedBpm).toBeNull();
  });
});

describe.skipIf(!hasFfmpeg)('analyzeAudioCues + beat.analyze pure-Node fallback (needs ffmpeg)', () => {
  it('analyzes generated demo groove WAV end-to-end and detects all 3 frequency bands + dynamic envelope', async () => {
    const dir = tempDir();
    const wav = path.join(dir, 'groove.wav');
    const outJson = path.join(dir, 'cues.json');
    generateDemoGroove(wav, { durationSec: 8, bpm: 120, style: 'funk' });

    const report = await analyzeAudioCues(wav, { fps: 60, outPath: outJson });
    expect(fs.existsSync(outJson)).toBe(true);
    expect(report.fps).toBe(60);
    expect(report.events.length).toBeGreaterThanOrEqual(12);
    expect(report.events.some((e) => e.band === 'low')).toBe(true);
    expect(report.events.some((e) => e.band === 'mid')).toBe(true);
    expect(report.events.some((e) => e.band === 'high')).toBe(true);
    expect(report.estimatedBpm).not.toBeNull();
    expect(Math.abs(report.estimatedBpm! - 120)).toBeLessThanOrEqual(4);

    // Energy envelope should reflect intro/drop/break contrast
    const rmsVals = report.energyEnvelope.map((b) => b.rmsDbfs);
    expect(Math.max(...rmsVals) - Math.min(...rmsVals)).toBeGreaterThan(2.5);
  });

  it('falls back cleanly in beat.analyze when optional beat-this Python venv is not installed', async () => {
    const root = tempDir();
    const fakeHome = tempDir();
    fs.writeFileSync(path.join(root, ConfigFile), DefaultConfig);
    fs.writeFileSync(
      path.join(root, 'frame.md'),
      '---\ncanvas:\n  width_px: 1080\n  height_px: 1440\n  fps: 60\n---\n',
    );
    const wav = path.join(tempDir(), 'demo.wav');
    generateDemoGroove(wav, { durationSec: 6, bpm: 120, style: 'synth' });

    const env = {
      ...envMap(),
      HOME: fakeHome,
      XDG_DATA_HOME: path.join(fakeHome, '.local', 'share'),
      [EnvDirEnv]: path.join(fakeHome, 'missing-beat-env'),
    };
    const media = newToolchain(env);
    importTrack(root, wav, media, false);

    let log = '';
    const grid = await analyze(root, env, media, {
      write: (chunk) => {
        log += chunk;
      },
    });
    expect(log).toContain('纯 Node 三频段瞬态分析');
    expect(grid.source).toBe('onset-audio-cues/v1');
    expect(grid.reviewed).toBe(false);
    expect((grid.beats ?? []).length).toBeGreaterThanOrEqual(8);
    expect((grid.downbeats ?? []).length).toBeGreaterThanOrEqual(2);
    expect(fs.existsSync(path.join(root, DraftFile))).toBe(true);
    expect(fs.existsSync(path.join(root, ClickFile))).toBe(true);
    expect(fs.existsSync(path.join(root, CuesFile))).toBe(true);
    const savedCues = JSON.parse(fs.readFileSync(path.join(root, CuesFile), 'utf8')) as { fps: number };
    expect(savedCues.fps).toBe(60);
    readDraft(path.join(root, DraftFile));
  });
});
