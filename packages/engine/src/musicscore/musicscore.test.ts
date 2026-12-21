import { describe, expect, it } from 'vitest';
import { rmsToDB } from '../mediaprobe';
import {
  bjorklund,
  buildPresetScore,
  compileScore,
  DefaultBgmTargetLufs,
  DefaultStandaloneTargetLufs,
  InstrumentIds,
  MusicScoreError,
  MusicScoreSampleRate,
  parseChord,
  parseDuringRanges,
  parseNoteName,
  renderScore,
  ScorePresetIds,
  type ScoreSpec,
} from './index';

/** 从 48kHz 16-bit 立体声 WAV 缓冲读取指定时间窗的立体声 RMS dBFS 与峰值线性幅值。 */
function wavWindowStats(wav: Buffer, startSec: number, endSec: number): { rmsDb: number; maxAbs: number } {
  const sr = wav.readUInt32LE(24);
  const ch = wav.readUInt16LE(22);
  const dataOffset = 44;
  const totalFrames = Math.floor((wav.length - dataOffset) / (ch * 2));
  const f0 = Math.max(0, Math.min(totalFrames, Math.floor(startSec * sr)));
  const f1 = Math.max(f0, Math.min(totalFrames, Math.floor(endSec * sr)));
  let sumSq = 0;
  let maxAbs = 0;
  let count = 0;
  for (let f = f0; f < f1; f++) {
    for (let c = 0; c < ch; c++) {
      const sample = wav.readInt16LE(dataOffset + (f * ch + c) * 2) / 32768;
      sumSq += sample * sample;
      const a = Math.abs(sample);
      if (a > maxAbs) maxAbs = a;
      count++;
    }
  }
  return {
    rmsDb: count > 0 ? rmsToDB(Math.sqrt(sumSq / count)) : -120,
    maxAbs,
  };
}

describe('musicscore theory & pattern compiler', () => {
  it('expands Euclidean Bjorklund rhythms deterministically with optional rotation', () => {
    expect(bjorklund(3, 8)).toEqual([true, false, false, true, false, false, true, false]);
    expect(bjorklund(5, 8)).toEqual([true, false, true, true, false, true, true, false]);
    expect(bjorklund(5, 16).filter(Boolean).length).toBe(5);
    expect(bjorklund(3, 8, 1)).toEqual([false, true, false, false, true, false, false, true]);
    expect(bjorklund(0, 8)).toEqual(Array(8).fill(false));
    expect(bjorklund(4, 4)).toEqual(Array(4).fill(true));
  });

  it('parses note names, chords, slash voicings, mini-notation subdivisions, and Euclidean patterns', () => {
    expect(parseNoteName('C4')).toBe(60);
    expect(parseNoteName('A4')).toBe(69);
    expect(parseNoteName('F#3')).toBe(54);
    expect(parseNoteName('Bb2')).toBe(46);

    // G7 必须解析为属七和弦，不误判为第 7 八度单音
    expect(parseChord('G7', 3)).toEqual([55, 59, 62, 65]);
    expect(parseChord('Cm7', 3)).toEqual([48, 51, 55, 58]);
    expect(parseChord('Abmaj7', 3)).toEqual([56, 60, 63, 67]);
    expect(parseChord('Fm7', 3)).toEqual([53, 56, 60, 63]);
    expect(parseChord('A/C#', 3)).toEqual([49, 57, 61, 64]);

    const compiled = compileScore({
      bpm: 120,
      bars: 2,
      seed: 42,
      tracks: [
        { name: 'drums', instrument: 'kick', pattern: 'bd*2 [~ sd]' },
        { name: 'euclid', instrument: 'hihat', pattern: 'x(3,8)' },
        { name: 'chords', instrument: 'keys', pattern: 'Cm7 Abmaj7 Fm7 G7' },
      ],
    });

    const drumBar0 = compiled.events.filter((e) => e.track === 'drums' && e.bar === 0);
    expect(drumBar0.map((e) => [e.instrument, e.beat])).toEqual([
      ['kick', 0],
      ['kick', 1],
      ['snare', 3],
    ]);

    const euclidBar0 = compiled.events.filter((e) => e.track === 'euclid' && e.bar === 0);
    expect(euclidBar0.map((e) => e.beat)).toEqual([0, 1.5, 3]);

    const chordBar0 = compiled.events.filter((e) => e.track === 'chords' && e.bar === 0);
    expect(chordBar0.map((e) => e.token)).toEqual(['Cm7', 'Abmaj7', 'Fm7', 'G7']);
    expect(chordBar0[3]!.midi).toEqual([55, 59, 62, 65]);
  });

  it('enforces fail-fast errors with exact track name, field path, and line/column location', () => {
    // 1. 未知乐器
    try {
      compileScore({
        bpm: 120,
        bars: 4,
        tracks: [{ name: 'lead-synth', instrument: 'kazoo' as never, pattern: 'C4' }],
      });
      expect.unreachable('should fail on unknown instrument');
    } catch (err) {
      expect(err).toBeInstanceOf(MusicScoreError);
      const mse = err as MusicScoreError;
      expect(mse.track).toBe('lead-synth');
      expect(mse.field).toBe('instrument');
      expect(mse.path).toContain('tracks[0] ("lead-synth").instrument');
    }

    // 2. 非法和弦/音符记号
    try {
      compileScore({
        bpm: 120,
        bars: 4,
        tracks: [{ name: 'harmony', instrument: 'pad', pattern: 'Cm7 Qmaj99 Fm7 G7' }],
      });
      expect.unreachable('should fail on invalid chord');
    } catch (err) {
      expect(err).toBeInstanceOf(MusicScoreError);
      const mse = err as MusicScoreError;
      expect(mse.track).toBe('harmony');
      expect(mse.field).toBe('pattern');
      expect(mse.column).toBe(5);
      expect(mse.message).toContain('Qmaj99');
    }

    // 3. 越界 during 小节区间
    expect(() => parseDuringRanges('0-4 6-10', 8, 'tracks[0] ("bass")', 'bass')).toThrow(MusicScoreError);
    try {
      compileScore({
        bpm: 120,
        bars: 8,
        tracks: [{ name: 'bass', instrument: 'bass', pattern: 'C2', during: '0-4 7-9' }],
      });
      expect.unreachable('should fail on out-of-range during');
    } catch (err) {
      const mse = err as MusicScoreError;
      expect(mse.track).toBe('bass');
      expect(mse.field).toBe('during');
      expect(mse.path).toBe('tracks[0] ("bass").during');
    }

    // 4. 非法欧几里得参数 pulses > steps
    try {
      compileScore({
        bpm: 120,
        bars: 4,
        tracks: [{ name: 'hats', instrument: 'hihat', pattern: 'x(9,8)' }],
      });
      expect.unreachable('should fail on invalid euclid');
    } catch (err) {
      const mse = err as MusicScoreError;
      expect(mse.track).toBe('hats');
      expect(mse.field).toBe('pattern');
      expect(mse.line).toBe(1);
    }

    // 5. JSON 语法错误携带行列号
    try {
      compileScore('{\n  "bpm": 120,\n  "bars": }\n');
      expect.unreachable('should fail on invalid JSON');
    } catch (err) {
      expect(err).toBeInstanceOf(MusicScoreError);
      const mse = err as MusicScoreError;
      expect(mse.line).toBeDefined();
    }

    // 6. 未知字段与重名轨道
    expect(() =>
      compileScore({
        bpm: 120,
        bars: 4,
        tracks: [{ name: 'a', instrument: 'kick', pattern: 'bd', minIntensty: 0.5 } as never],
      }),
    ).toThrow(/minIntensty/);

    expect(() =>
      compileScore({
        bpm: 120,
        bars: 4,
        tracks: [
          { name: 'dup', instrument: 'kick', pattern: 'bd' },
          { name: 'dup', instrument: 'snare', pattern: 'sd' },
        ],
      }),
    ).toThrow(/重复的轨道名/);
  });
});

describe('musicscore deterministic offline renderer', () => {
  it('produces bit-identical SHA-256 WAV for identical score + seed, and changes with different seed', () => {
    const score = buildPresetScore('tech-launch', { bars: 4, seed: 2026 });
    const run1 = renderScore(score);
    const run2 = renderScore(score);
    expect(run1.sha256).toBe(run2.sha256);
    expect(run1.wav.equals(run2.wav)).toBe(true);
    expect(run1.sample_rate).toBe(MusicScoreSampleRate);
    expect(run1.channels).toBe(2);
    expect(run1.metrics.bit_depth).toBe(16);
    expect(run1.metrics.dc_offset).toBeLessThan(0.005);

    const diffSeed = renderScore(buildPresetScore('tech-launch', { bars: 4, seed: 9999 }));
    expect(diffSeed.sha256).not.toBe(run1.sha256);
  });

  it('enforces strict silence in gated-off during bars with click-free transitions', () => {
    // 120 BPM 4/4 => 每小节严格 2.0 秒；during="0-2 4-6" => 4.0s..8.0s（bars 2..4）必须严格静音
    const score: ScoreSpec = {
      bpm: 120,
      bars: 6,
      seed: 101,
      room: 'dry',
      tracks: [
        {
          name: 'gated-pad',
          instrument: 'pad',
          pattern: 'Cm7',
          during: '0-2 4-6',
          gain: 0.9,
          release: 1.5, // 长释放验证门控仍严格切断区间外尾音
        },
      ],
    };
    const res = renderScore(score, { normalize: false });
    const activeFirst = wavWindowStats(res.wav, 0.5, 3.5);
    const gatedOff = wavWindowStats(res.wav, 4.02, 7.98);
    const activeSecond = wavWindowStats(res.wav, 8.5, 11.5);

    expect(activeFirst.rmsDb).toBeGreaterThan(-30);
    expect(activeSecond.rmsDb).toBeGreaterThan(-30);
    expect(gatedOff.maxAbs).toBe(0);
    expect(gatedOff.rmsDb).toBe(-120);
  });

  it('applies intensityCurve layering gain differences across minIntensity thresholds', () => {
    // 120 BPM 4/4 => 每小节 2.0 秒；bars 0..2 intensity=0.2（低于 min_intensity=0.5），bars 2..4 intensity=0.9（高于阈值）
    const score: ScoreSpec = {
      bpm: 120,
      bars: 4,
      seed: 303,
      room: 'dry',
      intensity_curve: [
        { bar: 0, value: 0.2 },
        { bar: 1.95, value: 0.2 },
        { bar: 2.05, value: 0.9 },
        { bar: 4, value: 0.9 },
      ],
      tracks: [
        {
          name: 'upper-arp',
          instrument: 'arp',
          pattern: 'Cm7*2',
          min_intensity: 0.5,
          gain: 0.9,
        },
      ],
    };
    const res = renderScore(score, { normalize: false });
    const lowSection = wavWindowStats(res.wav, 0.2, 3.8);
    const highSection = wavWindowStats(res.wav, 4.2, 7.8);

    expect(lowSection.maxAbs).toBe(0);
    expect(highSection.rmsDb).toBeGreaterThan(-25);
    expect(highSection.rmsDb - lowSection.rmsDb).toBeGreaterThan(80);
  });

  it('synthesizes all 12 built-in instruments cleanly without clipping or DC offset', () => {
    for (const inst of InstrumentIds) {
      const pattern =
        inst === 'kick' || inst === 'snare' || inst === 'hihat' || inst === 'clap'
          ? 'x*4'
          : inst === 'bass' || inst === 'sub'
            ? 'C2 G1 A1 F1'
            : 'Cm7 Abmaj7';
      const res = renderScore(
        {
          bpm: 120,
          bars: 2,
          seed: 77,
          tracks: [{ name: `tr-${inst}`, instrument: inst, pattern }],
        },
        { target_lufs: DefaultBgmTargetLufs },
      );
      expect(res.metrics.rms_db, inst).toBeGreaterThan(-30);
      expect(res.metrics.true_peak_dbtp, inst).toBeLessThanOrEqual(-1.0);
      expect(res.metrics.dc_offset, inst).toBeLessThan(0.01);
    }
  });

  it('integrates kick self-sidechain ducking, PR #63 room reverb, and external duck_events', () => {
    const baseSpec: ScoreSpec = {
      bpm: 120,
      bars: 2,
      seed: 88,
      room: 'dry',
      tracks: [
        { name: 'kick', instrument: 'kick', pattern: 'bd ~ ~ ~', gain: 0.01 },
        { name: 'pad', instrument: 'pad', pattern: 'Cm7', gain: 0.85, attack: 0.01 },
      ],
    };
    const unducked = renderScore(baseSpec, { normalize: false });
    const duckedSpec: ScoreSpec = {
      ...baseSpec,
      tracks: [
        baseSpec.tracks[0]!,
        { ...baseSpec.tracks[1]!, duck: { depth_db: -12, attack_ms: 5, hold_ms: 80, release_ms: 120 } },
      ],
    };
    const ducked = renderScore(duckedSpec, { normalize: false });

    // bar 1 (t=2.0s) kick 落点处 2.00..2.08s 能量应明显低于未侧链版本
    const unduckedHit = wavWindowStats(unducked.wav, 2.0, 2.08);
    const duckedHit = wavWindowStats(ducked.wav, 2.0, 2.08);
    expect(unduckedHit.rmsDb - duckedHit.rmsDb).toBeGreaterThan(6.0);

    // 外部 PR #63 duck_events 在 t=1.0..1.4s 压低主母线
    const extDucked = renderScore(baseSpec, {
      normalize: false,
      duck_events: [{ tSec: 1.0, durationSec: 0.4, kind: 'vo', duckDb: -12 }],
    });
    expect(extDucked.external_duck_count).toBe(1);
    const beforeVo = wavWindowStats(extDucked.wav, 0.4, 0.8);
    const duringVo = wavWindowStats(extDucked.wav, 1.05, 1.35);
    expect(beforeVo.rmsDb - duringVo.rmsDb).toBeGreaterThan(8.0);

    // 共享空间混响（room: 'hall'）与 dry 相比产生可测声场差异
    const wet = renderScore(
      {
        ...baseSpec,
        room: 'hall',
        tracks: [{ ...baseSpec.tracks[1]!, room: 0.8 }],
      },
      { normalize: false },
    );
    expect(wet.room_preset).toBe('hall');
    expect(wet.sha256).not.toBe(unducked.sha256);
  });

  it('renders all 4 built-in presets cleanly at both -16 LUFS BGM and -14 LUFS standalone targets', () => {
    for (const presetId of ScorePresetIds) {
      const spec = buildPresetScore(presetId, { bars: 4 });
      const bgm = renderScore(spec, { target_lufs: DefaultBgmTargetLufs });
      expect(bgm.compiled.tracks.length, presetId).toBeGreaterThanOrEqual(6);
      expect(bgm.integrated_lufs, presetId).toBeGreaterThanOrEqual(-17.5);
      expect(bgm.integrated_lufs, presetId).toBeLessThanOrEqual(-14.5);
      expect(bgm.metrics.true_peak_dbtp, presetId).toBeLessThanOrEqual(-1.0);

      const standalone = renderScore(spec, { target_lufs: DefaultStandaloneTargetLufs });
      expect(standalone.integrated_lufs, presetId).toBeGreaterThanOrEqual(-15.5);
      expect(standalone.integrated_lufs, presetId).toBeLessThanOrEqual(-12.5);
      expect(standalone.metrics.true_peak_dbtp, presetId).toBeLessThanOrEqual(-1.0);
    }
  });
});
