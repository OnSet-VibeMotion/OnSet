import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { BaseSfxSampleRate } from '../baseassets/sfx';
import { envMap } from '../envutil';
import { newToolchain, parseEbur128Summary, SilenceFloorDB, type Toolchain } from '../mediaprobe';
import {
  computeTelemetryModulation,
  parseSfxEvents,
  parseTelemetryTrack,
  renderAmbienceBed,
  renderFoleyBed,
  stitchSceneTelemetry,
} from './index';

function resolveToolchain(): Toolchain | null {
  try {
    const tc = newToolchain(envMap());
    tc.ffmpegPath();
    return tc;
  } catch {
    return null;
  }
}

const mediaToolchain = resolveToolchain();
const sha256 = (buf: Uint8Array): string => crypto.createHash('sha256').update(buf).digest('hex');

function rmsOf(buf: Float64Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i]! * buf[i]!;
  return Math.sqrt(sum / Math.max(1, buf.length));
}

/** 估算一阶差分能量占比（高频亮度代理）。 */
function highFreqRatio(buf: Float64Array): number {
  let total = 0;
  let diff = 0;
  for (let i = 1; i < buf.length; i++) {
    total += buf[i]! * buf[i]!;
    const d = buf[i]! - buf[i - 1]!;
    diff += d * d;
  }
  return total > 1e-12 ? diff / total : 0;
}

describe('foley telemetry modulation track', () => {
  it('parses and validates telemetry tracks in sfx-events.json and rejects invalid inputs', () => {
    const doc = parseSfxEvents({
      schema: 1,
      scene_id: 's1',
      ambience: { preset: 'paper-breeze', gain_db: -24 },
      telemetry: {
        stride_frames: 2,
        cameraSpeed: [0, 0.5, 1],
        ambientOcclusion: [0.8, 0.3, 0],
        energy: [0.2, 0.6, 1],
        gain_depth_db: 8,
        cutoff_depth: 0.7,
      },
      events: [{ frame: 0, preset: 'ui-click' }],
    });
    expect(doc.telemetry?.cameraSpeed).toEqual([0, 0.5, 1]);
    expect(doc.telemetry?.ambientOcclusion).toEqual([0.8, 0.3, 0]);

    const snake = parseTelemetryTrack({ camera_speed: [0, 1], enclosure: [1, 0] });
    expect(snake.camera_speed).toEqual([0, 1]);
    expect(snake.enclosure).toEqual([1, 0]);

    expect(() => parseTelemetryTrack({})).toThrow(/至少需要提供/);
    expect(() => parseTelemetryTrack({ bogus: [0] })).toThrow(/未知字段/);
    expect(() => parseTelemetryTrack({ cameraSpeed: [0], camera_speed: [0] })).toThrow(/不能同时提供/);
    expect(() => parseTelemetryTrack({ ambientOcclusion: [0], enclosure: [0] })).toThrow(/不能同时提供/);
    expect(() => parseTelemetryTrack({ energy: [1.5] })).toThrow(/\[0, 1\]/);
    expect(() => parseTelemetryTrack({ energy: [] })).toThrow(/非空数字数组/);
    expect(() => parseTelemetryTrack({ energy: [0.5], stride_frames: 0 })).toThrow(/正整数/);
  });

  it('modulates ambience gain and filter brightness deterministically with bit-identical SHA-256', () => {
    const enclosed = computeTelemetryModulation({ enclosure: [1], cameraSpeed: [0], energy: [0.1] }, 0);
    const openFast = computeTelemetryModulation({ enclosure: [0], cameraSpeed: [1], energy: [1] }, 0);
    expect(openFast.gainMultiplier).toBeGreaterThan(enclosed.gainMultiplier);
    expect(openFast.cutoffMultiplier).toBeGreaterThan(enclosed.cutoffMultiplier);

    const lowBed = renderAmbienceBed({
      preset: 'paper-breeze',
      totalSamples: BaseSfxSampleRate,
      seed: 99,
      gainDb: -22,
      fps: 30,
      telemetry: { cameraSpeed: [0, 0], enclosure: [1, 1], energy: [0.1, 0.1] },
    });
    const highBed = renderAmbienceBed({
      preset: 'paper-breeze',
      totalSamples: BaseSfxSampleRate,
      seed: 99,
      gainDb: -22,
      fps: 30,
      telemetry: { cameraSpeed: [1, 1], enclosure: [0, 0], energy: [1, 1] },
    });
    expect(rmsOf(highBed[0])).toBeGreaterThan(rmsOf(lowBed[0]) * 1.5);
    expect(highFreqRatio(highBed[0])).toBeGreaterThan(highFreqRatio(lowBed[0]));

    // 重复渲染整条拟音+遥测氛围音床，SHA-256 逐字节一致
    const opts = {
      fps: 30,
      total_frames: 60,
      seed: 777,
      ambience: { preset: 'paper-breeze' as const, gain_db: -24 },
      scenes: [
        {
          scene_id: 's1',
          start_frame: 0,
          end_frame_exclusive: 30,
          events: [{ frame: 5, preset: 'paper-fold' as const }],
          telemetry: { cameraSpeed: [0, 0.5, 1], enclosure: [0.8, 0.4, 0.1], stride_frames: 15 },
        },
        {
          scene_id: 's2',
          start_frame: 30,
          end_frame_exclusive: 60,
          events: [{ frame: 10, preset: 'ui-pop' as const }],
          telemetry: { energy: [0.2, 0.9], stride_frames: 30 },
        },
      ],
    };
    const runA = renderFoleyBed(opts);
    const runB = renderFoleyBed(opts);
    expect(sha256(runA.foleyWav)).toBe(sha256(runB.foleyWav));
    expect(runA.report.sha256).toBe(runB.report.sha256);

    const stitched = stitchSceneTelemetry(opts.scenes, 60);
    expect(stitched?.cameraSpeed?.length).toBe(60);
    expect(stitched?.cameraSpeed?.[0]).toBe(0);
    expect(stitched?.cameraSpeed?.[15]).toBe(0.5);
  });
});

describe('foley EBU R128 loudness measurement & normalization', () => {
  it('parses FFmpeg ebur128=peak=true stderr summary including silence -inf', () => {
    const sampleStderr = `
  Summary:

    Integrated loudness:
      I:         -14.2 LUFS
      Threshold: -24.5 LUFS

    Loudness range:
      LRA:         3.4 LU
      Threshold: -34.2 LUFS
      LRA low:   -16.1 LUFS
      LRA high:  -12.7 LUFS

    True peak:
      Peak:       -1.8 dBFS
`;
    expect(parseEbur128Summary(sampleStderr)).toEqual({
      integrated_lufs: -14.2,
      lra_lu: 3.4,
      true_peak_dbtp: -1.8,
    });

    const silentStderr = `
  Summary:
    Integrated loudness:
      I:         -inf LUFS
    Loudness range:
      LRA:         0.0 LU
    True peak:
      Peak:       -inf dBFS
`;
    expect(parseEbur128Summary(silentStderr)).toEqual({
      integrated_lufs: SilenceFloorDB,
      lra_lu: 0,
      true_peak_dbtp: SilenceFloorDB,
    });
  });

  it('records integrated_lufs, lra_lu, loudness_passed via injected measurer and guards true peak', () => {
    let calls = 0;
    const res = renderFoleyBed({
      fps: 30,
      total_frames: 60,
      seed: 42,
      ambience: { preset: 'room-tone-warm', gain_db: -28 },
      scenes: [],
      normalize_loudness: false,
      measure_loudness: () => {
        calls++;
        return { integrated_lufs: -26.4, lra_lu: 1.2, true_peak_dbtp: -12.3 };
      },
    });
    expect(calls).toBe(1);
    expect(res.report.integrated_lufs).toBe(-26.4);
    expect(res.report.lra_lu).toBe(1.2);
    expect(res.report.loudness_passed).toBe(false);
    expect(res.report.target_lufs).toBe(-14);
  });

  it.skipIf(!mediaToolchain)(
    'measures and auto-normalizes foley ambience bed to -14 LUFS via real FFmpeg ebur128 while preserving <= -1.5 dBTP and determinism',
    () => {
      const tc = mediaToolchain!;
      const baseOpts = {
        fps: 30,
        total_frames: 90,
        seed: 2026,
        ambience: { preset: 'room-tone-warm' as const, gain_db: -34 },
        scenes: [
          {
            scene_id: 's1',
            start_frame: 0,
            end_frame_exclusive: 90,
            events: [
              { frame: 10, preset: 'whoosh' as const, gain_db: -12 },
              { frame: 45, preset: 'paper-fold' as const, gain_db: -10 },
            ],
            telemetry: { energy: [0.3, 0.7, 0.5], stride_frames: 30 },
          },
        ],
        toolchain: tc,
      };

      const unnormalized = renderFoleyBed({ ...baseOpts, normalize_loudness: false });
      expect(unnormalized.report.integrated_lufs).toBeDefined();
      expect(unnormalized.report.integrated_lufs!).toBeLessThan(-20);
      expect(unnormalized.report.loudness_passed).toBe(false);
      expect(unnormalized.report.true_peak_dbtp).toBeLessThanOrEqual(-1.5);

      const normA = renderFoleyBed({ ...baseOpts, normalize_loudness: true, target_lufs: -14 });
      const normB = renderFoleyBed({ ...baseOpts, normalize_loudness: true, target_lufs: -14 });

      // 归一化后达到 -14 LUFS ± 1.5 LU 且真峰严守 <= -1.5 dBTP、直流偏移接近 0、SHA-256 逐字节一致
      expect(normA.report.integrated_lufs).toBeDefined();
      expect(Math.abs(normA.report.integrated_lufs! - -14)).toBeLessThanOrEqual(1.5);
      expect(normA.report.lra_lu).toBeGreaterThanOrEqual(0);
      expect(normA.report.loudness_passed).toBe(true);
      expect(normA.report.true_peak_dbtp).toBeLessThanOrEqual(-1.5);
      expect(normA.report.dc_offset).toBeLessThanOrEqual(0.002);
      expect(normA.report.loudness_gain_applied_db).toBeGreaterThan(0);
      expect(sha256(normA.foleyWav)).toBe(sha256(normB.foleyWav));

      // 用真实 FFmpeg ebur128 二次核验最终 WAV 真峰同样 <= -1.5 dBTP
      const verifyEbu = tc.measureEbur128WavBuffer(normA.foleyWav);
      expect(verifyEbu.true_peak_dbtp).toBeLessThanOrEqual(-1.5);
      expect(Math.abs(verifyEbu.integrated_lufs - -14)).toBeLessThanOrEqual(1.5);
    },
  );
});
