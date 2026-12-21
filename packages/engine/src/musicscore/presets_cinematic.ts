/**
 * 叙事与纪录片分镜配乐预设（doc-wonder / story-warm）。
 */
import type { RoomPresetId } from '../foley';
import type { ScoreSpec } from './types';

function barSpan(startFrac: number, endFrac: number, bars: number): string {
  const s = Math.max(0, Math.min(bars - 1, Math.floor(startFrac * bars)));
  const e = Math.max(s + 1, Math.min(bars, Math.round(endFrac * bars)));
  return `${s}-${e}`;
}

export function buildDocWonder(bars: number, bpm: number, seed: number, room: RoomPresetId): ScoreSpec {
  const peakRange = barSpan(0.375, 0.875, bars);
  return {
    schema: 1,
    name: 'doc-wonder',
    bpm,
    bars,
    time_signature: '4/4',
    seed,
    key: 'D',
    scale: 'major',
    room,
    intensity_curve: [
      { bar: 0, value: 0.2 },
      { bar: bars * 0.35, value: 0.58 },
      { bar: bars * 0.72, value: 0.92 },
      { bar: bars, value: 0.38 },
    ],
    tracks: [
      {
        name: 'warm-epiano',
        instrument: 'epiano',
        pattern: '<Dmaj9 A/C# Bm7 Gmaj7>',
        min_intensity: 0,
        gain: 0.88,
        lpf: 4200,
        room: 0.55,
      },
      {
        name: 'horizon-pad',
        instrument: 'pad',
        pattern: '<Dmaj7 A Bm7 Gmaj7>',
        min_intensity: 0.25,
        gain: 0.55,
        lpf: 2100,
        room: 0.72,
      },
      {
        name: 'gentle-sub',
        instrument: 'sub',
        pattern: '<D2 A1 B1 G1>',
        min_intensity: 0.3,
        gain: 0.68,
      },
      {
        name: 'curious-pluck',
        instrument: 'pluck',
        pattern: '<D4 E4 F#4 A4>(5,8)',
        min_intensity: 0.4,
        gain: 0.66,
        pan: -0.3,
        lpf: 4400,
        room: 0.45,
      },
      {
        name: 'soft-heartbeat',
        instrument: 'kick',
        pattern: 'bd ~ [~ bd@0.55] ~',
        during: peakRange,
        min_intensity: 0.52,
        gain: 0.65,
        lpf: 220,
      },
      {
        name: 'starlight-bell',
        instrument: 'bell',
        pattern: '<A5 ~ F#5 E5>',
        during: peakRange,
        min_intensity: 0.7,
        gain: 0.42,
        pan: 0.34,
        room: 0.78,
      },
    ],
  };
}

export function buildStoryWarm(bars: number, bpm: number, seed: number, room: RoomPresetId): ScoreSpec {
  const swellRange = barSpan(0.25, 0.875, bars);
  const climaxRange = barSpan(0.5, 0.875, bars);
  return {
    schema: 1,
    name: 'story-warm',
    bpm,
    bars,
    time_signature: '4/4',
    seed,
    key: 'F',
    scale: 'major',
    room,
    intensity_curve: [
      { bar: 0, value: 0.16 },
      { bar: bars * 0.38, value: 0.52 },
      { bar: bars * 0.76, value: 0.94 },
      { bar: bars, value: 0.32 },
    ],
    tracks: [
      {
        name: 'intimate-keys',
        instrument: 'keys',
        pattern: '<Fmaj7 Dm7 Bbmaj7 C9>',
        min_intensity: 0,
        gain: 0.86,
        lpf: 3600,
        room: 0.5,
      },
      {
        name: 'warm-bass',
        instrument: 'bass',
        pattern: '<F2 D2 Bb1 C2>',
        min_intensity: 0.25,
        gain: 0.68,
        lpf: 820,
      },
      {
        name: 'string-pad',
        instrument: 'pad',
        pattern: '<Fmaj7 Dm9 Bbmaj7 C7sus4>',
        during: swellRange,
        min_intensity: 0.45,
        gain: 0.58,
        lpf: 1950,
        room: 0.75,
      },
      {
        name: 'counter-pluck',
        instrument: 'pluck',
        pattern: '<[C4 A4] [F4 A4] [D4 F4] [E4 G4]>',
        during: swellRange,
        min_intensity: 0.58,
        gain: 0.62,
        pan: -0.24,
        room: 0.5,
      },
      {
        name: 'soft-pulse',
        instrument: 'kick',
        pattern: 'bd@0.75 ~ [~ hh@0.4] ~',
        during: climaxRange,
        min_intensity: 0.6,
        gain: 0.6,
        lpf: 3200,
      },
      {
        name: 'sparkle-bell',
        instrument: 'bell',
        pattern: '<C5 ~ A4 G4>',
        during: climaxRange,
        min_intensity: 0.76,
        gain: 0.42,
        pan: 0.3,
        room: 0.8,
      },
    ],
  };
}
