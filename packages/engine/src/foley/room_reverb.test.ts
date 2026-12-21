import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { BaseSfxSampleRate, measurePcm16Metrics } from '../baseassets/sfx';
import { rmsToDB } from '../mediaprobe';
import { renderFoleyBed } from './mixer';
import type { StereoBuffer } from './presets_ui';
import {
  applyRoomReverb,
  applyRoomReverbInPlace,
  extendSpansForRoom,
  getRoomPreset,
  isRoomPreset,
  RoomPresetIds,
  RoomPresets,
  roomTailSeconds,
} from './room_reverb';

const SR = BaseSfxSampleRate;

function windowRmsDb(bus: StereoBuffer, startSec: number, endSec: number, sr = SR): number {
  const s0 = Math.max(0, Math.floor(startSec * sr));
  const s1 = Math.min(bus[0].length, Math.floor(endSec * sr));
  let sumSq = 0;
  let count = 0;
  for (let i = s0; i < s1; i++) {
    const l = bus[0][i]!;
    const r = bus[1][i]!;
    sumSq += l * l + r * r;
    count += 2;
  }
  return count > 0 ? rmsToDB(Math.sqrt(sumSq / count)) : -120;
}

function makeImpulseBus(durationSec: number, impulseAtSec: number, amplitude = 0.8): StereoBuffer {
  const len = Math.round(durationSec * SR);
  const left = new Float64Array(len);
  const right = new Float64Array(len);
  const idx = Math.round(impulseAtSec * SR);
  // 2ms short transient burst so comb & ER networks receive broadband energy
  const burstLen = Math.round(0.002 * SR);
  for (let i = 0; i < burstLen && idx + i < len; i++) {
    const env = Math.sin((Math.PI * i) / burstLen);
    const val = amplitude * env * Math.sin(2 * Math.PI * 180 * (i / SR) + 0.5);
    left[idx + i] = val;
    right[idx + i] = val;
  }
  return [left, right];
}

describe('shared-room algorithmic reverb bus (Schroeder-Moorer)', () => {
  it('validates room presets and bypasses identically on dry', () => {
    expect(RoomPresetIds).toEqual(['dry', 'intimate', 'studio', 'hall']);
    for (const id of RoomPresetIds) {
      expect(isRoomPreset(id)).toBe(true);
      expect(getRoomPreset(id).id).toBe(id);
    }
    expect(isRoomPreset('cathedral')).toBe(false);
    expect(() => getRoomPreset('cathedral' as never)).toThrow(/不支持的空间混响预设/);
    expect(roomTailSeconds('dry')).toBe(0);
    expect(roomTailSeconds('studio')).toBeGreaterThan(0.5);

    const src = makeImpulseBus(2.0, 0.5);
    const dry = applyRoomReverb(src, { preset: 'dry', sampleRate: SR });
    expect(dry[0]).toEqual(src[0]);
    expect(dry[1]).toEqual(src[1]);

    const inPlace: StereoBuffer = [new Float64Array(src[0]), new Float64Array(src[1])];
    applyRoomReverbInPlace(inPlace, { preset: 'dry', sampleRate: SR });
    expect(inPlace[0]).toEqual(src[0]);
    expect(inPlace[1]).toEqual(src[1]);
  });

  it('produces deterministic, stereo-decorrelated, monotonically scaled reverb tails with zero DC drift', () => {
    const src = makeImpulseBus(2.5, 0.5);
    const run1 = applyRoomReverb(src, { preset: 'studio', sampleRate: SR, seed: 42 });
    const run2 = applyRoomReverb(src, { preset: 'studio', sampleRate: SR, seed: 42 });
    expect(run1[0]).toEqual(run2[0]);
    expect(run1[1]).toEqual(run2[1]);

    const dryTail = windowRmsDb(src, 0.65, 0.9);
    const intimate = applyRoomReverb(src, { preset: 'intimate', sampleRate: SR });
    const studio = applyRoomReverb(src, { preset: 'studio', sampleRate: SR });
    const hall = applyRoomReverb(src, { preset: 'hall', sampleRate: SR });

    const intimateTail = windowRmsDb(intimate, 0.65, 0.9);
    const studioTail = windowRmsDb(studio, 0.65, 0.9);
    const hallTail = windowRmsDb(hall, 0.65, 0.9);

    expect(dryTail).toBeLessThan(-90);
    expect(intimateTail).toBeGreaterThan(-65);
    expect(studioTail).toBeGreaterThan(intimateTail);
    expect(hallTail).toBeGreaterThan(studioTail);

    // Late tail decay check for hall vs intimate (t=1.2..1.6s, 0.7..1.1s after impulse)
    expect(windowRmsDb(hall, 1.2, 1.6)).toBeGreaterThan(windowRmsDb(intimate, 1.2, 1.6) + 8);

    // Stereo decorrelation: identical mono impulse must yield non-identical L/R tails
    let diffEnergy = 0;
    let totalEnergy = 0;
    const s0 = Math.round(0.55 * SR);
    const s1 = Math.round(1.0 * SR);
    for (let i = s0; i < s1; i++) {
      const l = studio[0][i]!;
      const r = studio[1][i]!;
      diffEnergy += (l - r) * (l - r);
      totalEnergy += l * l + r * r;
    }
    expect(totalEnergy).toBeGreaterThan(0);
    expect(diffEnergy / totalEnergy).toBeGreaterThan(0.1);

    // Stability, finiteness, and near-zero DC offset
    for (const preset of [intimate, studio, hall]) {
      for (const ch of preset) {
        let sum = 0;
        let peak = 0;
        for (let i = 0; i < ch.length; i++) {
          const v = ch[i]!;
          expect(Number.isFinite(v)).toBe(true);
          sum += v;
          if (Math.abs(v) > peak) peak = Math.abs(v);
        }
        expect(Math.abs(sum / ch.length)).toBeLessThan(1e-3);
        expect(peak).toBeLessThan(2.5);
      }
    }

    expect(RoomPresets.intimate.wet).toBe(0.12);
    expect(RoomPresets.studio.wet).toBe(0.18);
    expect(RoomPresets.hall.wet).toBe(0.26);
  });

  it('supports optional tailSeconds extension and span extension helpers', () => {
    const src = makeImpulseBus(0.5, 0.1);
    const extended = applyRoomReverb(src, { preset: 'studio', sampleRate: SR, tailSeconds: 0.5 });
    expect(extended[0].length).toBe(Math.round(1.0 * SR));
    expect(windowRmsDb(extended, 0.52, 0.75)).toBeGreaterThan(-75);

    const spans = extendSpansForRoom([[0, 1000]], 100_000, SR, 'studio');
    expect(spans[0]![1]).toBeGreaterThan(1000);
    expect(extendSpansForRoom([[0, 1000]], 100_000, SR, 'dry')).toEqual([[0, 1000]]);
  });

  it('integrates with renderFoleyBed cleanly without changing dry default output', () => {
    const baseOpts = {
      fps: 30,
      total_frames: 90,
      seed: 123,
      scenes: [
        {
          scene_id: 'scene-001',
          start_frame: 0,
          end_frame_exclusive: 90,
          events: [{ frame: 15, preset: 'impact' as const, gain_db: -3 }],
        },
      ],
    };
    const defaultRun = renderFoleyBed(baseOpts);
    const dryRun = renderFoleyBed({ ...baseOpts, room: 'dry' });
    const studioRun = renderFoleyBed({ ...baseOpts, room: 'studio' });

    expect(defaultRun.report.room_preset).toBeUndefined();
    expect(dryRun.report.room_preset).toBeUndefined();
    expect(crypto.createHash('sha256').update(defaultRun.foleyWav).digest('hex')).toBe(
      crypto.createHash('sha256').update(dryRun.foleyWav).digest('hex'),
    );

    expect(studioRun.report.room_preset).toBe('studio');
    expect(studioRun.report.foley_sha256).not.toBe(dryRun.report.foley_sha256);
    const metrics = measurePcm16Metrics(studioRun.foleyWav);
    expect(metrics.true_peak_dbtp).toBeLessThanOrEqual(-1.45);
    expect(metrics.dc_offset).toBeLessThanOrEqual(0.002);
  });
});
