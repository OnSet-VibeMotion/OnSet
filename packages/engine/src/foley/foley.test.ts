import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BaseSfxBitDepth, BaseSfxChannels, BaseSfxSampleRate, measurePcm16Metrics } from '../baseassets/sfx';
import { envMap } from '../envutil';
import { removeTree } from '../fsutil';
import { marshal } from '../gojson';
import { newToolchain, type Toolchain } from '../mediaprobe';
import {
  AmbiencePresetIds,
  createPrng,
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

function resolveMediaToolchain(): Toolchain | null {
  try {
    const tc = newToolchain(envMap());
    tc.ffmpegPath();
    return tc;
  } catch {
    return null;
  }
}

const mediaToolchain = resolveMediaToolchain();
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
          params: {
            volume: 1,
            frequency: 520,
            attack: 0.01,
            release: 0.18,
            shape: 'triangle',
            slide: 4,
            filter: 2400,
          },
        },
        { frame: 30, preset: 'zzfx', params: [1, 0.05, 440, 0.01, 0.05, 0.15, null, 1, 2] },
      ],
    });
    expect(doc.schema).toBe(1);
    expect(doc.events).toHaveLength(4);
    expect(doc.ambience?.preset).toBe('paper-breeze');
  });

  it('rejects malformed schema, unknown keys, missing/ambiguous timing, bad presets, and out-of-range array shape', () => {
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
      parseSfxEvents({ schema: 1, events: [{ frame: 0, preset: 'zzfx', params: [1, 0, 440, 0, 0, 0.1, 6] }] }),
    ).toThrow(/不能大于 5/);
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
    fs.writeFileSync(file, marshal({ schema: 1, events: [{ frame: 4, preset: 'paper-snap', gain_db: -3 }] }), 'utf8');
    const loaded = readSfxEventsFile(file);
    expect(loaded.events[0].preset).toBe('paper-snap');
  });
});

describe('synthesizers: PRNG, ZzFX, UI presets, papercraft presets, and ambience beds', () => {
  it('produces identical output sequences from separate createPrng instances with the same seed', () => {
    const a = createPrng(0x20261129);
    const b = createPrng(0x20261129);
    const seqA = Array.from({ length: 32 }, () => a());
    const seqB = Array.from({ length: 32 }, () => b());
    expect(seqA).toEqual(seqB);
    expect(new Set(seqA).size).toBeGreaterThan(20);
  });

  it('renders deterministic ZzFX with correct filter polarity, repeat-scoped pitch jump, and decaying delay at high volume', () => {
    const spec = {
      volume: 1,
      randomness: 0.1,
      frequency: 480,
      attack: 0.005,
      decay: 0.03,
      sustain: 0.05,
      release: 0.14,
      shape: 'saw' as const,
      slide: -6,
      pitch_jump: 180,
      pitch_jump_time: 0.04,
      bit_crush: 0.2,
      delay: 0.05,
      tremolo: 0.25,
      filter: 2600,
    };
    const a = synthesizeZzfx(spec, { seed: 1337 });
    const b = synthesizeZzfx(spec, { seed: 1337 });
    expect(a.length).toBeGreaterThan(2000);
    expect(Buffer.from(a.buffer).equals(Buffer.from(b.buffer))).toBe(true);
    expect(a[0]).toBe(0);
    expect(a[a.length - 1]).toBe(0);

    // 标准 ZzFX 数组滤波方向：+2400 高通（衰减 150Hz 基频）、-2400 低通（保留 150Hz 基频）、0 关闭
    const rms = (buf: Float64Array) => {
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      return Math.sqrt(sum / buf.length);
    };
    const arrHp = synthesizeZzfx([1, 0, 150, 0.005, 0.08, 0.02, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 2400], {
      seed: 1,
    });
    const arrLp = synthesizeZzfx([1, 0, 150, 0.005, 0.08, 0.02, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, -2400], {
      seed: 1,
    });
    const arrOff = synthesizeZzfx([1, 0, 150, 0.005, 0.08, 0.02, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0], {
      seed: 1,
    });
    expect(rms(arrHp)).toBeLessThan(rms(arrLp) * 0.35);
    expect(rms(arrLp)).toBeGreaterThan(rms(arrOff) * 0.7);

    // 具名对象滤波方向：+2400 低通、-2400 高通、0 关闭
    const objLp = synthesizeZzfx({ frequency: 150, randomness: 0, sustain: 0.08, release: 0.02, filter: 2400 });
    const objHp = synthesizeZzfx({ frequency: 150, randomness: 0, sustain: 0.08, release: 0.02, filter: -2400 });
    expect(rms(objHp)).toBeLessThan(rms(objLp) * 0.35);

    // repeat_time=0.2 与 pitch_jump_time=0.05：第二轮在 0.21s..0.24s 仍处于低频，直到 0.25s 之后才跳音
    const rep = synthesizeZzfx({
      frequency: 200,
      randomness: 0,
      attack: 0.001,
      sustain: 0.35,
      release: 0.01,
      repeat_time: 0.2,
      pitch_jump: 600,
      pitch_jump_time: 0.05,
    });
    const countZeroCrossings = (buf: Float64Array, startSec: number, endSec: number) => {
      const s = Math.floor(startSec * BaseSfxSampleRate);
      const e = Math.floor(endSec * BaseSfxSampleRate);
      let crossings = 0;
      for (let i = s + 1; i < e; i++) {
        if ((buf[i - 1] <= 0 && buf[i] > 0) || (buf[i - 1] >= 0 && buf[i] < 0)) crossings++;
      }
      return crossings;
    };
    const cycle2BeforeJump = countZeroCrossings(rep, 0.21, 0.24);
    const cycle2AfterJump = countZeroCrossings(rep, 0.26, 0.29);
    expect(cycle2AfterJump).toBeGreaterThan(cycle2BeforeJump * 2.5);

    // 高 volume=4 搭配 delay=0.02：干声结束后的回声必须严格衰减，不得反向放大
    const delayed = synthesizeZzfx({
      volume: 4,
      randomness: 0,
      frequency: 440,
      attack: 0.001,
      sustain: 0.015,
      release: 0.004,
      delay: 0.02,
    });
    // 干声在 ~0.02s 结束，检查 0.022..0.036s 对比 0.005..0.015s 的尾音幅值确实衰减
    const peakWindow = (buf: Float64Array, sSec: number, eSec: number) => {
      let peak = 0;
      const s = Math.floor(sSec * BaseSfxSampleRate);
      const e = Math.min(buf.length, Math.floor(eSec * BaseSfxSampleRate));
      for (let i = s; i < e; i++) peak = Math.max(peak, Math.abs(buf[i]));
      return peak;
    };
    const dryPeak = peakWindow(delayed, 0.002, 0.018);
    const echoPeak = peakWindow(delayed, 0.024, 0.038);
    expect(echoPeak).toBeGreaterThan(0.1);
    expect(echoPeak).toBeLessThan(dryPeak);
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
  const sampleMixOptions = {
    fps: 30,
    total_frames: 120,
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
            params: { volume: 1.1, frequency: 660, attack: 0.005, release: 0.2, shape: 'triangle' as const, slide: 3 },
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

  it('renders byte-identical WAV across runs with exact sample length, zero DC, zero boundary clicks, and true peak <= -1.5 dBTP', () => {
    const runA = renderFoleyBed(sampleMixOptions);
    const runB = renderFoleyBed(sampleMixOptions);

    expect(runA.report.foley_sha256).toBe(runB.report.foley_sha256);
    expect(runA.report.sha256).toBe(runA.report.foley_sha256);
    expect(runA.report.true_peak_dbtp).toBe(runA.report.foley_metrics.true_peak_dbtp);
    expect(runA.report.dc_offset).toBe(runA.report.foley_metrics.dc_offset);
    expect(runA.report.synth_elapsed_ms).toBeGreaterThanOrEqual(0);
    expect(sha256(runA.foleyWav)).toBe(runA.report.foley_sha256);
    expect(runA.foleyWav.equals(runB.foleyWav)).toBe(true);

    expect(runA.report.scenes.map((s) => s.scene_id)).toEqual(['scene-001', 'scene-002']);
    expect(runA.report.total_samples).toBe(192_000);
    expect(runA.foleyWav.length).toBe(44 + 192_000 * 4);

    const evSnap = runA.report.events.find((e) => e.id === 'snap')!;
    const evPop = runA.report.events.find((e) => e.id === 'pop')!;
    const evZzfx = runA.report.events.find((e) => e.id === 'custom-zzfx')!;
    expect(evSnap.global_frame).toBe(24);
    expect(evSnap.start_sample).toBe(24 * 1600);
    expect(evSnap.target_sample).toBe(24 * 1600);
    expect(evSnap.peak_sample).toBeGreaterThanOrEqual(evSnap.target_sample);
    expect(evSnap.peak_sample).toBeLessThan(evSnap.target_sample + evSnap.duration_samples);
    expect(evSnap.peak_offset_ms).toBeGreaterThanOrEqual(0);
    expect(evPop.global_frame).toBe(66);
    expect(evPop.start_sample).toBe(66 * 1600);
    expect(evPop.target_sample).toBe(66 * 1600);
    expect(evZzfx.local_frame).toBe(15);
    expect(evZzfx.global_frame).toBe(75);
    expect(evZzfx.start_sample).toBe(75 * 1600);
    expect(evZzfx.target_sample).toBe(75 * 1600);

    expect(runA.foleyWav.readInt16LE(44)).toBe(0);
    expect(runA.foleyWav.readInt16LE(46)).toBe(0);
    expect(runA.foleyWav.readInt16LE(runA.foleyWav.length - 4)).toBe(0);
    expect(runA.foleyWav.readInt16LE(runA.foleyWav.length - 2)).toBe(0);

    const m = measurePcm16Metrics(runA.foleyWav);
    expect(m.sample_rate).toBe(BaseSfxSampleRate);
    expect(m.channels).toBe(BaseSfxChannels);
    expect(m.bit_depth).toBe(BaseSfxBitDepth);
    expect(m.duration_seconds).toBe(4);
    expect(m.dc_offset).toBeLessThan(0.001);
    expect(m.true_peak_dbtp).toBeLessThanOrEqual(-1.5);
    expect(m.sample_peak_db).toBeLessThanOrEqual(-1.5);
  });

  it.skipIf(!mediaToolchain)('passes external ITU-R BS.1770 loudnorm true peak check via mediaprobe toolchain', () => {
    const run = renderFoleyBed(sampleMixOptions);
    const dir = makeTempDir();
    const wavPath = path.join(dir, 'foley-bed.wav');
    fs.writeFileSync(wavPath, run.foleyWav);
    const loud = mediaToolchain!.measureProgramLoudness(wavPath);
    expect(loud.true_peak_dbtp).toBeLessThanOrEqual(-1.0);
  });

  it('preserves exact zero silence before and after unipolar DC events (even with silent events) and keeps short faded clips DC-free', () => {
    // 组合场景：frame=0 有一条全零静音事件（volume: 0, duration_s: 2），frame=30 有短正半周方波
    const res = renderFoleyBed({
      fps: 30,
      total_frames: 60, // 2.0s = 96,000 samples
      scenes: [
        {
          scene_id: 's1',
          start_frame: 0,
          end_frame_exclusive: 60,
          events: [
            {
              id: 'silent-pad',
              frame: 0,
              preset: 'zzfx',
              duration_s: 2,
              params: { volume: 0, frequency: 220, randomness: 0 },
            },
            {
              id: 'unipolar-sq',
              frame: 30, // starts at 1.0s (sample 48,000)
              preset: 'zzfx',
              params: { frequency: 10, randomness: 0, shape: 'square', sustain: 0.04, release: 0.005 },
            },
          ],
        },
      ],
    });
    expect(res.report.foley_metrics.dc_offset).toBeLessThan(0.001);
    for (let sample = 0; sample < 47_990; sample += 500) {
      expect(res.foleyWav.readInt16LE(44 + sample * 4)).toBe(0);
      expect(res.foleyWav.readInt16LE(44 + sample * 4 + 2)).toBe(0);
    }
    for (let sample = 56_000; sample < 96_000; sample += 500) {
      expect(res.foleyWav.readInt16LE(44 + sample * 4)).toBe(0);
      expect(res.foleyWav.readInt16LE(44 + sample * 4 + 2)).toBe(0);
    }

    // 极短 10ms（480 采样）单极性事件叠加局部+全片淡变：加权去直流后最终 dc_offset 必须 < 0.001 且首尾归零
    const shortClip = renderFoleyBed({
      fps: 100,
      total_frames: 1,
      scenes: [
        {
          scene_id: 's-short',
          start_frame: 0,
          end_frame_exclusive: 1,
          events: [
            {
              frame: 0,
              preset: 'zzfx',
              params: { frequency: 10, randomness: 0, shape: 'square', attack: 0.005, release: 0.005 },
            },
          ],
        },
      ],
    });
    expect(shortClip.report.foley_metrics.dc_offset).toBeLessThan(0.001);
    expect(shortClip.foleyWav.readInt16LE(44)).toBe(0);
    expect(shortClip.foleyWav.readInt16LE(46)).toBe(0);
    expect(shortClip.foleyWav.readInt16LE(shortClip.foleyWav.length - 4)).toBe(0);
    expect(shortClip.foleyWav.readInt16LE(shortClip.foleyWav.length - 2)).toBe(0);
  });

  it('enforces scene half-open start boundaries while allowing valid tails to ring across cuts, and guards WAV max size', () => {
    // WAV 4GB 上限预检：必须立即拒绝而不分配巨型缓冲
    expect(() =>
      renderFoleyBed({
        fps: 30,
        total_frames: 671_089,
        scenes: [],
      }),
    ).toThrow(/WAV 上限/);

    // 镜头 A [0, 30)：frame=30 越界被跳过；frame=29 合法且 0.14s 尾音可自然跨入镜头 B
    const res = renderFoleyBed({
      fps: 30,
      total_frames: 60,
      scenes: [
        {
          scene_id: 'scene-a',
          start_frame: 0,
          end_frame_exclusive: 30,
          events: [
            { id: 'tail-ok', frame: 29, preset: 'ui-pop' },
            { id: 'spill-reject', frame: 30, preset: 'ui-click' },
          ],
        },
        { scene_id: 'scene-b', start_frame: 30, end_frame_exclusive: 60, events: [] },
      ],
    });
    const okEv = res.report.events.find((e) => e.id === 'tail-ok')!;
    const badEv = res.report.events.find((e) => e.id === 'spill-reject')!;
    expect(okEv.status).toBe('rendered');
    expect(okEv.duration_samples).toBeGreaterThan(1600); // 超过单帧 1600 采样，尾音自然跨过第 30 帧
    expect(badEv.status).toBe('out_of_range');
  });

  it('prevents clipping when many loud events stack on the exact same frame and supports constant-power pan', () => {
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

  it('reports per-event peak_sample and peak_offset_ms independently of louder overlapping events', () => {
    const quietLong = { id: 'ev-a', frame: 0, preset: 'chime' as const, duration_s: 1.0, gain_db: -18, seed: 11 };
    const loudMid = { id: 'ev-b', frame: 15, preset: 'impact' as const, duration_s: 0.4, gain_db: 3, seed: 22 };

    const solo = renderFoleyBed({
      fps: 30,
      total_frames: 45,
      scenes: [{ scene_id: 's1', start_frame: 0, end_frame_exclusive: 45, events: [quietLong] }],
    });
    const overlapped = renderFoleyBed({
      fps: 30,
      total_frames: 45,
      scenes: [{ scene_id: 's1', start_frame: 0, end_frame_exclusive: 45, events: [quietLong, loudMid] }],
    });

    const aSolo = solo.report.events.find((e) => e.id === 'ev-a')!;
    const aOver = overlapped.report.events.find((e) => e.id === 'ev-a')!;
    expect(aOver.peak_sample).toBe(aSolo.peak_sample);
    expect(aOver.peak_offset_ms).toBe(aSolo.peak_offset_ms);
    expect(aOver.peak_sample).toBeLessThan(15 * 1600);
  });
});
