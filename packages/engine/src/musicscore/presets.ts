/**
 * 4 套开箱即用分镜配乐预设（@onset/engine/musicscore）：
 * - tech-launch：科技产品发布（克制脉冲 + 高潮爆发）
 * - doc-wonder：科普/纪录片（温暖电钢/Pad + 细腻织体）
 * - story-warm：讲故事/叙事抒情（舒缓和声进行 + 情绪递进）
 * - kinetic-beat：节奏卡点（紧凑欧几里得律动 + 强底鼓侧链）
 */
import type { RoomPresetId } from '../foley';
import { buildDocWonder, buildStoryWarm } from './presets_cinematic';
import { MusicScoreError, type ScorePresetId, ScorePresetIds, type ScoreSpec } from './types';

export interface ScorePresetMeta {
  readonly id: ScorePresetId;
  readonly label: string;
  readonly description: string;
  readonly defaultBpm: number;
  readonly defaultBars: number;
  readonly key: string;
  readonly room: RoomPresetId;
}

export interface ScorePresetOverrides {
  bars?: number;
  bpm?: number;
  seed?: number;
  room?: RoomPresetId;
}

const PresetSet = new Set<string>(ScorePresetIds);

export const ScorePresetCatalog: Readonly<Record<ScorePresetId, ScorePresetMeta>> = {
  'tech-launch': {
    id: 'tech-launch',
    label: '科技产品发布',
    description: '克制脉冲开场 → 呼吸蓄力 → 宽广合成器与高潮琶音爆发（124 BPM，Cm）',
    defaultBpm: 124,
    defaultBars: 8,
    key: 'Cm',
    room: 'studio',
  },
  'doc-wonder': {
    id: 'doc-wonder',
    label: '科普纪录探索',
    description: '温暖电钢与宽广铺底和弦、细腻拨弦织体与钟琴高光（96 BPM，D Major）',
    defaultBpm: 96,
    defaultBars: 8,
    key: 'D',
    room: 'hall',
  },
  'story-warm': {
    id: 'story-warm',
    label: '叙事抒情故事',
    description: '舒缓钢琴和声进行、情绪分层递进与温暖尾声（84 BPM，F Major）',
    defaultBpm: 84,
    defaultBars: 8,
    key: 'F',
    room: 'hall',
  },
  'kinetic-beat': {
    id: 'kinetic-beat',
    label: '紧凑节奏卡点',
    description: '高能欧几里得打击律动、强底鼓侧链抽吸贝斯与高潮切分（128 BPM，Gm）',
    defaultBpm: 128,
    defaultBars: 8,
    key: 'Gm',
    room: 'intimate',
  },
};

export function isScorePreset(value: string): value is ScorePresetId {
  return PresetSet.has(value);
}

function buildTechLaunch(bars: number, bpm: number, seed: number, room: RoomPresetId): ScoreSpec {
  const half = Math.max(1, Math.floor(bars * 0.5));
  const introRange = `0-${half}`;
  const dropRange = half < bars ? `${half}-${bars}` : `0-${bars}`;
  const duckMed = { depth_db: -6, attack_ms: 8, hold_ms: 20, release_ms: 140, source: 'kick' as const };
  const duckWide = { depth_db: -7, attack_ms: 8, hold_ms: 25, release_ms: 160, source: 'kick' as const };
  return {
    schema: 1,
    name: 'tech-launch',
    bpm,
    bars,
    time_signature: '4/4',
    seed,
    key: 'Cm',
    scale: 'minor',
    room,
    intensity_curve: [
      { bar: 0, value: 0.2 },
      { bar: bars * 0.35, value: 0.55 },
      { bar: bars * 0.48, value: 0.38 },
      { bar: bars * 0.52, value: 0.96 },
      { bar: bars * 0.88, value: 1.0 },
      { bar: bars, value: 0.62 },
    ],
    tracks: [
      {
        name: 'intro-pulse-kick',
        instrument: 'kick',
        pattern: 'bd ~ bd@0.75 ~',
        during: introRange,
        min_intensity: 0,
        gain: 0.82,
        lpf: 260,
      },
      { name: 'drop-kick', instrument: 'kick', pattern: 'bd*4', during: dropRange, min_intensity: 0, gain: 1.0 },
      {
        name: 'euclid-hats',
        instrument: 'hihat',
        pattern: 'hh(11,16)',
        min_intensity: 0.22,
        gain: 0.58,
        pan: 0.22,
        hpf: 3600,
      },
      {
        name: 'snare-clap',
        instrument: 'snare',
        pattern: '[~ sd] [~ cp]',
        during: dropRange,
        min_intensity: 0.45,
        gain: 0.85,
        room: 0.25,
      },
      {
        name: 'pulse-pluck',
        instrument: 'pluck',
        pattern: '<C4 Eb4 G4 Bb4>(5,8)',
        min_intensity: 0,
        gain: 0.72,
        pan: -0.25,
        lpf: 4800,
        room: 0.35,
      },
      {
        name: 'sub-anchor',
        instrument: 'sub',
        pattern: '<C2 Ab1 F1 G1>',
        min_intensity: 0.25,
        gain: 0.82,
        duck: duckMed,
      },
      {
        name: 'cinema-pad',
        instrument: 'pad',
        pattern: '<Cm7 Abmaj7 Fm7 G7>',
        min_intensity: 0.5,
        gain: 0.62,
        lpf: 2600,
        room: 0.55,
        duck: duckWide,
      },
      {
        name: 'climax-arp',
        instrument: 'arp',
        pattern: '<Cm9 Abmaj7 Fm9 G7sus4>',
        during: dropRange,
        min_intensity: 0.75,
        arpeggiate: 'updown',
        gain: 0.65,
        pan: 0.28,
        lpf: 5600,
        room: 0.42,
        duck: true,
      },
    ],
  };
}

function buildKineticBeat(bars: number, bpm: number, seed: number, room: RoomPresetId): ScoreSpec {
  const breakStart = Math.max(1, Math.floor(bars * 0.5));
  const breakEnd = Math.min(bars, breakStart + Math.max(1, Math.floor(bars * 0.125)));
  const grooveDuring = bars >= 4 && breakEnd < bars ? `0-${breakStart} ${breakEnd}-${bars}` : `0-${bars}`;
  const dropRange = breakEnd < bars ? `${breakEnd}-${bars}` : `0-${bars}`;
  const heavyDuck = { depth_db: -9, attack_ms: 6, hold_ms: 25, release_ms: 150, source: 'kick' as const };
  const medDuck = { depth_db: -7, attack_ms: 8, hold_ms: 20, release_ms: 140, source: 'kick' as const };
  const arpDuck = { depth_db: -8, attack_ms: 8, hold_ms: 20, release_ms: 140, source: 'kick' as const };
  return {
    schema: 1,
    name: 'kinetic-beat',
    bpm,
    bars,
    time_signature: '4/4',
    seed,
    key: 'Gm',
    scale: 'minor',
    room,
    intensity_curve: [
      { bar: 0, value: 0.6 },
      { bar: bars * 0.45, value: 0.72 },
      { bar: breakStart, value: 0.25 },
      { bar: breakEnd, value: 1.0 },
      { bar: bars, value: 1.0 },
    ],
    tracks: [
      { name: 'kinetic-kick', instrument: 'kick', pattern: 'bd*4', during: grooveDuring, min_intensity: 0, gain: 1.05 },
      {
        name: 'snare-clap',
        instrument: 'snare',
        pattern: '[~ sd] [~ [cp sd@0.7]]',
        during: grooveDuring,
        min_intensity: 0,
        gain: 0.9,
        room: 0.25,
      },
      { name: 'euclid-hats', instrument: 'hihat', pattern: 'hh(11,16)', min_intensity: 0.2, gain: 0.65, pan: 0.24 },
      {
        name: 'offbeat-open-hat',
        instrument: 'hihat',
        pattern: '[~ oh@0.65]*4',
        during: dropRange,
        min_intensity: 0.5,
        gain: 0.52,
        pan: -0.24,
      },
      {
        name: 'sidechain-bass',
        instrument: 'bass',
        pattern: '<G2 Eb2 C2 D2>(5,16)',
        during: grooveDuring,
        min_intensity: 0.25,
        gain: 0.92,
        lpf: 1200,
        duck: heavyDuck,
      },
      {
        name: 'euclid-pluck',
        instrument: 'pluck',
        pattern: '<Gm7 Ebmaj7 Cm7 D7>(5,16)',
        min_intensity: 0.5,
        gain: 0.68,
        pan: -0.22,
        lpf: 5000,
        room: 0.3,
        duck: medDuck,
      },
      {
        name: 'drop-arp',
        instrument: 'arp',
        pattern: '<Gm9 Ebmaj7 Cm9 D7>',
        during: dropRange,
        min_intensity: 0.75,
        arpeggiate: 'up',
        gain: 0.64,
        pan: 0.28,
        room: 0.36,
        duck: arpDuck,
      },
    ],
  };
}

/** 按预设名与可选覆盖参数生成完整确定性 ScoreSpec。 */
export function buildPresetScore(presetId: ScorePresetId, overrides: ScorePresetOverrides = {}): ScoreSpec {
  if (!isScorePreset(presetId)) {
    throw new MusicScoreError(`未知配乐预设 "${String(presetId)}"（可选：${ScorePresetIds.join(' / ')}）`, {
      path: 'preset',
      field: 'preset',
    });
  }
  const meta = ScorePresetCatalog[presetId];
  const bars = overrides.bars ?? meta.defaultBars;
  const bpm = overrides.bpm ?? meta.defaultBpm;
  const room = overrides.room ?? meta.room;
  if (!Number.isInteger(bars) || bars < 1 || bars > 256) {
    throw new MusicScoreError(`bars 必须是 1..256 的整数，收到 ${String(bars)}`, { path: 'bars', field: 'bars' });
  }
  if (!Number.isFinite(bpm) || bpm < 30 || bpm > 300) {
    throw new MusicScoreError(`bpm 必须是 30..300 的有限数字，收到 ${String(bpm)}`, { path: 'bpm', field: 'bpm' });
  }

  switch (presetId) {
    case 'tech-launch':
      return buildTechLaunch(bars, bpm, overrides.seed ?? 1101, room);
    case 'doc-wonder':
      return buildDocWonder(bars, bpm, overrides.seed ?? 2202, room);
    case 'story-warm':
      return buildStoryWarm(bars, bpm, overrides.seed ?? 3303, room);
    case 'kinetic-beat':
      return buildKineticBeat(bars, bpm, overrides.seed ?? 4404, room);
  }
}
