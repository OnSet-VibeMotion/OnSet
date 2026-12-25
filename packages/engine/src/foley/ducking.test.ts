import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BaseSfxSampleRate } from '../baseassets/sfx';
import { marshal } from '../gojson';
import { rmsToDB } from '../mediaprobe';
import {
  applyDucking,
  buildDuckEnvelope,
  DefaultDuckProfiles,
  type DuckEvent,
  extractDuckEventsFromFoleyTraces,
  extractDuckEventsFromMixCues,
  parseDuckEvents,
  readDuckEventsFile,
} from './ducking';
import type { StereoBuffer } from './presets_ui';

const SR = BaseSfxSampleRate;

function makeToneBus(durationSec: number, freqHz = 220, amp = 0.5): StereoBuffer {
  const n = Math.round(durationSec * SR);
  const left = new Float64Array(n);
  const right = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    left[i] = amp * Math.sin(2 * Math.PI * freqHz * t);
    right[i] = amp * Math.sin(2 * Math.PI * (freqHz * 1.25) * t);
  }
  return [left, right];
}

function windowRmsDb(bus: StereoBuffer, startSec: number, endSec: number): number {
  const s0 = Math.max(0, Math.floor(startSec * SR));
  const s1 = Math.min(bus[0].length, Math.floor(endSec * SR));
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

describe('event-driven sidechain BGM ducking', () => {
  it('leaves BGM untouched when events are empty', () => {
    const bgm = makeToneBus(2.0);
    const res = applyDucking(bgm, SR, []);
    expect(res.minGainDb).toBe(0);
    expect(res.duckedFraction).toBe(0);
    expect(res.bus[0]).toEqual(bgm[0]);
    expect(res.bus[1]).toEqual(bgm[1]);
  });

  it('ducks BGM smoothly during hit windows by configured depth and recovers cleanly', () => {
    const bgm = makeToneBus(4.0);
    const events: DuckEvent[] = [
      { tSec: 1.0, durationSec: 0.15, kind: 'hit', duckDb: -10 },
      { tSec: 2.5, durationSec: 0.15, kind: 'hit', duckDb: -10 },
    ];
    const res = applyDucking(bgm, SR, events);

    const undisturbedDb = windowRmsDb(res.bus, 0.3, 0.7);
    const hit1Db = windowRmsDb(res.bus, 1.0, 1.2);
    const betweenDb = windowRmsDb(res.bus, 1.7, 2.1);
    const hit2Db = windowRmsDb(res.bus, 2.5, 2.7);
    const origDb = windowRmsDb(bgm, 0.3, 0.7);

    expect(Math.abs(undisturbedDb - origDb)).toBeLessThan(0.05);
    expect(Math.abs(betweenDb - origDb)).toBeLessThan(0.1);
    expect(undisturbedDb - hit1Db).toBeGreaterThan(8.5);
    expect(undisturbedDb - hit1Db).toBeLessThan(10.5);
    expect(undisturbedDb - hit2Db).toBeGreaterThan(8.5);
    expect(undisturbedDb - hit2Db).toBeLessThan(10.5);
    expect(res.minGainDb).toBeCloseTo(-10, 1);
  });

  it('merges overlapping duck windows with min(gain) and zero zipper noise or clicks', () => {
    const events: DuckEvent[] = [
      { tSec: 0.5, durationSec: 0.4, kind: 'hit', duckDb: -9 },
      { tSec: 0.7, durationSec: 0.6, kind: 'vo', duckDb: -12 },
      { tSec: 1.1, durationSec: 0.2, kind: 'whoosh', duckDb: -6 },
    ];
    const env = buildDuckEnvelope(Math.round(3.0 * SR), SR, events);
    let maxStep = 0;
    let minVal = 1;
    let maxVal = 0;
    for (let i = 0; i < env.length; i++) {
      const g = env[i]!;
      expect(Number.isFinite(g)).toBe(true);
      if (g < minVal) minVal = g;
      if (g > maxVal) maxVal = g;
      if (i > 0) {
        const step = Math.abs(g - env[i - 1]!);
        if (step > maxStep) maxStep = step;
      }
    }
    expect(maxVal).toBeLessThanOrEqual(1.0 + 1e-9);
    expect(20 * Math.log10(minVal)).toBeCloseTo(-12, 1);
    // Tiny per-sample slew rate proves zero zipper noise / zero clicks
    expect(maxStep).toBeLessThan(0.002);

    // Verify per-kind defaults are distinct and sensible
    expect(DefaultDuckProfiles.hit.attackMs).toBeLessThan(DefaultDuckProfiles.vo.attackMs);
    expect(DefaultDuckProfiles.vo.duckDb).toBeLessThan(DefaultDuckProfiles.hit.duckDb);
  });

  it('strictly parses array and wrapped event JSON files with camelCase/snake_case support', () => {
    const parsedArr = parseDuckEvents([
      { tSec: 1.0, durationSec: 0.15, kind: 'hit', duckDb: -10 },
      { t_sec: 2.0, duration_sec: 0.5, kind: 'vo', duck_db: -12, attack_ms: 80, release_ms: 350 },
    ]);
    expect(parsedArr).toHaveLength(2);
    expect(parsedArr[1]).toMatchObject({ tSec: 2.0, durationSec: 0.5, kind: 'vo', duckDb: -12, attackMs: 80 });

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-duck-'));
    try {
      const file = path.join(dir, 'duck.json');
      fs.writeFileSync(
        file,
        marshal({
          schema: 1,
          defaults: { duckDb: -10, holdMs: 90 },
          events: [{ tSec: 1.0, durationSec: 0.1, kind: 'hit' }],
        }),
      );
      const fromFile = readDuckEventsFile(file);
      expect(fromFile).toEqual([{ tSec: 1.0, durationSec: 0.1, kind: 'hit', duckDb: -10, holdMs: 90 }]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }

    expect(() => parseDuckEvents([{ tSec: -1, durationSec: 0.1, kind: 'hit' }])).toThrow(/tSec/);
    expect(() => parseDuckEvents([{ tSec: 1, durationSec: 0.1, kind: 'boom' }])).toThrow(/kind/);
    expect(() => parseDuckEvents([{ tSec: 1, durationSec: 0.1, kind: 'hit', duckDb: 3 }])).toThrow(/duckDb/);
    expect(() => parseDuckEvents([{ tSec: 1, t_sec: 1, durationSec: 0.1, kind: 'hit' }])).toThrow(/不能同时提供/);
    expect(() => parseDuckEvents([{ tSec: 1, durationSec: 0.1, kind: 'hit', bogus: 1 }])).toThrow(/未知字段/);
  });

  it('auto-extracts duck events from foley traces and non-bed SFX mix cues', () => {
    const fromFoley = extractDuckEventsFromFoleyTraces(
      [
        { preset: 'impact', start_sample: SR, duration_samples: Math.round(0.2 * SR), status: 'rendered', gain_db: -3 },
        {
          preset: 'whoosh',
          start_sample: 2 * SR,
          duration_samples: Math.round(0.3 * SR),
          status: 'rendered',
          gain_db: -6,
        },
        { preset: 'ui-click', start_sample: 3 * SR, duration_samples: 1000, status: 'rendered', gain_db: -3 },
        { preset: 'impact', start_sample: 4 * SR, duration_samples: 0, status: 'out_of_range' },
      ],
      SR,
    );
    expect(fromFoley).toHaveLength(2);
    expect(fromFoley[0]).toMatchObject({ tSec: 1, kind: 'hit' });
    expect(fromFoley[1]).toMatchObject({ tSec: 2, kind: 'whoosh' });

    const fromCues = extractDuckEventsFromMixCues(
      [
        { kind: 'music', start: 0, length: 4 * SR, file: 'bgm.wav' },
        { kind: 'sfx', start: 0, length: 4 * SR, file: 'foley-bed.wav', isBed: true },
        { kind: 'sfx', start: SR, length: Math.round(0.2 * SR), file: 'assets/sfx/impact-hit.wav' },
        { kind: 'sfx', start: 2 * SR, length: Math.round(0.4 * SR), file: 'assets/sfx/whoosh-fast.wav' },
      ],
      SR,
      { defaultDuckDb: -10 },
    );
    expect(fromCues).toHaveLength(2);
    expect(fromCues[0]).toMatchObject({ tSec: 1, kind: 'hit', duckDb: -10 });
    expect(fromCues[1]).toMatchObject({ tSec: 2, kind: 'whoosh', duckDb: -10 });
  });

  it('preserves full duration for long auto-extracted risers/SFX beyond 2 seconds', () => {
    const longFoley = extractDuckEventsFromFoleyTraces(
      [{ preset: 'riser', start_sample: SR, duration_samples: 5 * SR, status: 'rendered', gain_db: -3 }],
      SR,
    );
    expect(longFoley).toHaveLength(1);
    expect(longFoley[0]).toMatchObject({ tSec: 1, durationSec: 5, kind: 'riser' });

    const longCues = extractDuckEventsFromMixCues(
      [{ kind: 'sfx', start: SR, length: 5 * SR, file: 'assets/sfx/riser.wav' }],
      SR,
      { defaultDuckDb: -10 },
    );
    expect(longCues).toHaveLength(1);
    expect(longCues[0]).toMatchObject({ tSec: 1, durationSec: 5, kind: 'riser', duckDb: -10 });

    const bgm = makeToneBus(8.0);
    const res = applyDucking(bgm, SR, longCues);
    const undisturbedDb = windowRmsDb(res.bus, 0.2, 0.6);
    const lateRiserDb = windowRmsDb(res.bus, 4.5, 5.5);
    const recoveredDb = windowRmsDb(res.bus, 7.0, 7.6);
    expect(undisturbedDb - lateRiserDb).toBeGreaterThan(8.5);
    expect(Math.abs(recoveredDb - undisturbedDb)).toBeLessThan(0.1);
  });

  it('adds opt-in 150ms voice look-ahead while preserving the legacy default sample-for-sample', () => {
    const events: DuckEvent[] = [{ tSec: 1, durationSec: 0.2, kind: 'vo', duckDb: -12 }];
    const legacy = buildDuckEnvelope(2 * SR, SR, events, { smoothMs: 0 });
    const explicitZero = buildDuckEnvelope(2 * SR, SR, events, { smoothMs: 0, lookaheadMs: 0 });
    expect(explicitZero).toEqual(legacy);

    const ahead = buildDuckEnvelope(2 * SR, SR, events, { smoothMs: 0, lookaheadMs: 150 });
    const at = (env: Float64Array, sec: number) => env[Math.round(sec * SR)]!;
    expect(at(legacy, 0.9)).toBe(1); // Legacy 80ms VO attack has not started yet.
    expect(at(ahead, 0.84)).toBe(1);
    expect(at(ahead, 0.9)).toBeLessThan(1);
    expect(at(ahead, 0.9)).toBeGreaterThan(10 ** (-12 / 20));
    expect(at(ahead, 1)).toBeCloseTo(10 ** (-12 / 20), 12);

    const withoutLegacyLookahead = buildDuckEnvelope(2 * SR, SR, events, {
      smoothMs: 0,
      lookahead: false,
      lookaheadMs: 150,
    });
    expect(at(withoutLegacyLookahead, 0.9)).toBeLessThan(1);
    expect(() => buildDuckEnvelope(SR, SR, events, { lookaheadMs: -1 })).toThrow(/lookaheadMs/);
    expect(() => buildDuckEnvelope(SR, SR, events, { lookaheadMs: Number.NaN })).toThrow(/lookaheadMs/);
  });
});
