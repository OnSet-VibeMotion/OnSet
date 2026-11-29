import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BaseSfxBitDepth, BaseSfxChannels, BaseSfxSampleRate, measurePcm16Metrics } from '../baseassets/sfx';
import { removeTree } from '../fsutil';
import { newToolchain } from '../mediaprobe';
import {
  AmbiencePresetIds,
  PaperPresetIds,
  parseSfxEvents,
  readSfxEventsFile,
  renderAmbienceBed,
  renderFoleyBed,
  renderPaperPreset,
  renderUiPreset,
  synthesizeZzfx,
  UiPresetIds,
} from './index';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-foley-'));
  tempDirs.push(dir);
  return dir;
}

const sha256 = (buf: Uint8Array): string => crypto.createHash('sha256').update(buf).digest('hex');

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    if (fs.existsSync(dir)) removeTree(dir);
  }
});

describe('sfx-events.json schema validation', () => {
  it('accepts valid schema: 1 documents with frame, time_s, presets, zzfx, and ambience', () => {
    const doc = parseSfxEvents({
      schema: 1,
      scene_id: 'scene-001',
      ambience: { preset: 'paper-breeze', gain_db: -26, fade_in_s: 0.3, fade_out_s: 0.4 },
      events: [
        { id: 'fold-1', frame: 6, preset: 'paper-fold', gain_db: -2, pan: -0.3, pitch: 1.05, seed: 42 },
        { time_s: 0.5, preset: 'ui-pop', duration_s: 0.16, pan: 0.4 },
        {
          frame: 24,
          preset: 'zzfx',
          params: { volume: 1, frequency: 520, attack: 0.01, release: 0.18, shape: 'triangle', slide: 4, filter: 2400 },
        },
        { frame: 30, preset: 'zzfx', params: [1, 0.05, 440, 0.01, 0.05, 0.15, 0, 1, 2] },
      ],
    });
    expect(doc.schema).toBe(1);
    expect(doc.events).toHaveLength(4);
    expect(doc.ambience?.preset).toBe('paper-breeze');
  });

  it('rejects malformed schema, unknown keys, missing/ambiguous timing, and bad presets', () => {
    expect(() => parseSfxEvents({ schema: 2, events: [] })).toThrow(/schema: 1/);
    expect(() => parseSfxEvents({ schema: 1, events: [], bogus: true })).toThrow(/未知字段/);
    expect(() => parseSfxEvents({ schema: 1, events: [{ preset: 'ui-pop' }] })).toThrow(/frame 或 time_s/);
    expect(() => parseSfxEvents({ schema: 1, events: [{ frame: 0, time_s: 0, preset: 'ui-pop' }] })).toThrow(
      /frame 或 time_s/,
    );
    expect(() => parseSfxEvents({ schema: 1, events: [{ frame: -1, preset: 'ui-pop' }] })).toThrow(/不能小于 0/);
    expect(() => parseSfxEvents({ schema: 1, events: [{ frame: 0, preset: 'laser-beam' }] })).toThrow(/preset 无效/);
    expect(() => parseSfxEvents({ schema: 1, events: [{ frame: 0, preset: 'zzfx' }] })).toThrow(/必须提供 params/);
    expect(() =>
      parseSfxEvents({ schema: 1, events: [{ frame: 0, preset: 'ui-click', params: { frequency: 400 } }] }),
    ).toThrow(/仅 preset="zzfx"/);
    expect(() => parseSfxEvents({ schema: 1, events: [{ frame: 0, preset: 'ui-pop', pan: 1.5 }] })).toThrow(
      /\[-1, 1\]/,
    );
    expect(() => parseSfxEvents({ schema: 1, ambience: { preset: 'ocean' }, events: [] })).toThrow(/ambience\.preset/);
  });

  it('reads and validates sfx-events.json from disk', () => {
    const dir = makeTempDir();
    const file = path.join(dir, 'sfx-events.json');
    fs.writeFileSync(
      file,
      JSON.stringify({ schema: 1, events: [{ frame: 4, preset: 'paper-snap', gain_db: -3 }] }),
      'utf8',
    );
    const loaded = readSfxEventsFile(file);
    expect(loaded.events[0].preset).toBe('paper-snap');
  });
});

describe('synthesizers: ZzFX, UI presets, papercraft presets, and ambience beds', () => {
  it('renders deterministic finite ZzFX audio across object and array forms', () => {
    const a = synthesizeZzfx(
      {
        volume: 1,
        randomness: 0.1,
        frequency: 480,
        attack: 0.005,
        decay: 0.03,
        sustain: 0.05,
        release: 0.14,
        shape: 'saw',
        slide: -6,
        pitch_jump: 180,
        pitch_jump_time: 0.04,
        bit_crush: 0.2,
        delay: 0.05,
        tremolo: 0.25,
        filter: 2600,
      },
      { seed: 1337 },
    );
    const b = synthesizeZzfx(
      {
        volume: 1,
        randomness: 0.1,
        frequency: 480,
        attack: 0.005,
        decay: 0.03,
        sustain: 0.05,
        release: 0.14,
        shape: 'saw',
        slide: -6,
        pitch_jump: 180,
        pitch_jump_time: 0.04,
        bit_crush: 0.2,
        delay: 0.05,
        tremolo: 0.25,
        filter: 2600,
      },
      { seed: 1337 },
    );
    expect(a.length).toBeGreaterThan(2000);
    expect(Buffer.from(a.buffer).equals(Buffer.from(b.buffer))).toBe(true);
    expect(a[0]).toBe(0);
    expect(a[a.length - 1]).toBe(0);

    const arr = synthesizeZzfx(
      [1, 0.05, 620, 0.01, 0.04, 0.12, 1, 1.2, 3, 0, 0, 0, 0, 0.1, 0, 0, 0, 0.7, 0.02, 0, -300],
      {
        seed: 99,
      },
    );
    let maxAbs = 0;
    for (let i = 0; i < arr.length; i++) {
      expect(Number.isFinite(arr[i])).toBe(true);
      const abs = Math.abs(arr[i]);
      if (abs > maxAbs) maxAbs = abs;
    }
    expect(maxAbs).toBeGreaterThan(0.05);
  });

  it('synthesizes all 10 UI presets, 6 papercraft presets, and 5 ambience presets cleanly', () => {
    for (const id of UiPresetIds) {
      const [l, r] = renderUiPreset(id, { seed: 2026 });
      expect(l.length, id).toBeGreaterThan(100);
      expect(r.length, id).toBe(l.length);
      expect(l[0], id).toBe(0);
      expect(l[l.length - 1], id).toBe(0);
      let peak = 0;
      for (let i = 0; i < l.length; i++) peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
      expect(peak, `${id} should be audible`).toBeGreaterThan(0.02);
    }

    for (const id of PaperPresetIds) {
      const [l, r] = renderPaperPreset(id, { seed: 2026 });
      expect(l.length, id).toBeGreaterThan(100);
      expect(r.length, id).toBe(l.length);
      expect(l[0], id).toBe(0);
      expect(l[l.length - 1], id).toBe(0);
      let peak = 0;
      for (let i = 0; i < l.length; i++) peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
      expect(peak, `${id} should be audible`).toBeGreaterThan(0.02);
    }

    for (const id of AmbiencePresetIds) {
      const [l, r] = renderAmbienceBed({ preset: id, totalSamples: 24_000, gainDb: -24, seed: 777 });
      expect(l.length, id).toBe(24_000);
      expect(l[0], id).toBe(0);
      expect(l[l.length - 1], id).toBe(0);
      let energy = 0;
      for (let i = 0; i < l.length; i++) energy += l[i] * l[i] + r[i] * r[i];
      expect(energy, `${id} ambience should have non-zero energy`).toBeGreaterThan(0);
    }
  });
});

describe('multi-scene foley mixer', () => {
  it('renders byte-identical WAV across runs with exact sample length, zero DC, zero boundary clicks, and true peak <= -1.5 dBTP', () => {
    const options = {
      fps: 30,
      total_frames: 120, // 4.0s -> 192,000 samples
      ambience: { preset: 'paper-breeze' as const, gain_db: -26, fade_in_s: 0.25, fade_out_s: 0.35 },
      scenes: [
        {
          scene_id: 'scene-002',
          start_frame: 60,
          end_frame_exclusive: 120,
          events: [
            { id: 'pop', frame: 6, preset: 'ui-pop' as const, gain_db: -2, pan: 0.6 },
            {
              id: 'custom-zzfx',
              time_s: 0.5,
              preset: 'zzfx' as const,
              pan: -0.4,
              params: {
                volume: 1.1,
                frequency: 660,
                attack: 0.005,
                release: 0.2,
                shape: 'triangle' as const,
                slide: 3,
              },
            },
          ],
        },
        {
          scene_id: 'scene-001',
          start_frame: 0,
          end_frame_exclusive: 60,
          events: [
            { id: 'fold', frame: 3, preset: 'paper-fold' as const, gain_db: 0, pan: -0.25 },
            { id: 'snap', frame: 24, preset: 'paper-snap' as const, gain_db: 1, pan: 0.2 },
          ],
        },
      ],
    };

    const runA = renderFoleyBed(options);
    const runB = renderFoleyBed(options);

    expect(runA.report.foley_sha256).toBe(runB.report.foley_sha256);
    expect(sha256(runA.foleyWav)).toBe(runA.report.foley_sha256);
    expect(runA.foleyWav.equals(runB.foleyWav)).toBe(true);

    // 场景自动按 start_frame 排序：scene-001 (0..60) 在前，scene-002 (60..120) 在后
    expect(runA.report.scenes.map((s) => s.scene_id)).toEqual(['scene-001', 'scene-002']);
    expect(runA.report.total_samples).toBe(192_000);
    expect(runA.foleyWav.length).toBe(44 + 192_000 * 4);

    // 精确校验全局帧换算（30fps 下每帧 1600 采样点）
    const evSnap = runA.report.events.find((e) => e.id === 'snap')!;
    const evPop = runA.report.events.find((e) => e.id === 'pop')!;
    const evZzfx = runA.report.events.find((e) => e.id === 'custom-zzfx')!;
    expect(evSnap.global_frame).toBe(24);
    expect(evSnap.start_sample).toBe(24 * 1600);
    expect(evPop.global_frame).toBe(66);
    expect(evPop.start_sample).toBe(66 * 1600);
    expect(evZzfx.local_frame).toBe(15); // frameOf(0.5, 30) = 15
    expect(evZzfx.global_frame).toBe(75);
    expect(evZzfx.start_sample).toBe(75 * 1600);

    // 首末样本归零
    expect(runA.foleyWav.readInt16LE(44)).toBe(0);
    expect(runA.foleyWav.readInt16LE(46)).toBe(0);
    expect(runA.foleyWav.readInt16LE(runA.foleyWav.length - 4)).toBe(0);
    expect(runA.foleyWav.readInt16LE(runA.foleyWav.length - 2)).toBe(0);

    // 音频规格、去直流与真峰值门禁
    const m = measurePcm16Metrics(runA.foleyWav);
    expect(m.sample_rate).toBe(BaseSfxSampleRate);
    expect(m.channels).toBe(BaseSfxChannels);
    expect(m.bit_depth).toBe(BaseSfxBitDepth);
    expect(m.duration_seconds).toBe(4);
    expect(m.dc_offset).toBeLessThan(0.001);
    expect(m.true_peak_dbtp).toBeLessThanOrEqual(-1.5);
    expect(m.sample_peak_db).toBeLessThanOrEqual(-1.5);

    if (hasFfmpeg) {
      const dir = makeTempDir();
      const wavPath = path.join(dir, 'foley-bed.wav');
      fs.writeFileSync(wavPath, runA.foleyWav);
      const tc = newToolchain(process.env as Record<string, string>);
      const loud = tc.measureProgramLoudness(wavPath);
      expect(loud.true_peak_dbtp).toBeLessThanOrEqual(-1.0);
    }
  });

  it('prevents clipping when many loud events stack on the exact same frame and supports constant-power pan', () => {
    // 10 条 +6dB impact 叠在同一帧：必须经软饱和与真峰值限幅压回 ≤ -1.5 dBTP
    const stackedEvents = Array.from({ length: 10 }, (_, idx) => ({
      id: `hit-${idx}`,
      frame: 10,
      preset: 'impact' as const,
      gain_db: 6,
      seed: 100 + idx,
    }));
    const stacked = renderFoleyBed({
      fps: 30,
      total_frames: 45,
      scenes: [{ scene_id: 's1', start_frame: 0, end_frame_exclusive: 45, events: stackedEvents }],
    });
    expect(stacked.report.foley_metrics.true_peak_dbtp).toBeLessThanOrEqual(-1.5);
    expect(stacked.report.foley_metrics.dc_offset).toBeLessThan(0.001);

    // 硬左声像 pan=-1：右声道能量应接近 0
    const panned = renderFoleyBed({
      fps: 30,
      total_frames: 30,
      scenes: [
        {
          scene_id: 's1',
          start_frame: 0,
          end_frame_exclusive: 30,
          events: [{ frame: 5, preset: 'tick', pan: -1, gain_db: -3 }],
        },
      ],
    });
    let energyL = 0;
    let energyR = 0;
    for (let off = 44; off + 3 < panned.foleyWav.length; off += 4) {
      const l = panned.foleyWav.readInt16LE(off) / 32768;
      const r = panned.foleyWav.readInt16LE(off + 2) / 32768;
      energyL += l * l;
      energyR += r * r;
    }
    expect(energyL).toBeGreaterThan(0.01);
    expect(energyR).toBeLessThan(1e-6);
  });

  it('supports separate ambience bed output and skips out-of-range events cleanly', () => {
    const res = renderFoleyBed({
      fps: 30,
      total_frames: 60,
      separate_ambience: true,
      scenes: [
        {
          scene_id: 'scene-001',
          start_frame: 0,
          end_frame_exclusive: 60,
          ambience: { preset: 'room-tone-warm', gain_db: -24 },
          events: [
            { frame: 10, preset: 'paper-tap' },
            { frame: 999, preset: 'ui-click' },
          ],
        },
      ],
    });
    expect(res.ambienceWav).toBeDefined();
    expect(res.report.ambience_scope).toBe('scene');
    expect(res.report.ambience_metrics?.true_peak_dbtp).toBeLessThanOrEqual(-1.5);
    expect(res.report.rendered_event_count).toBe(1);
    expect(res.report.skipped_event_count).toBe(1);
    expect(res.report.events[1].status).toBe('out_of_range');
  });
});
