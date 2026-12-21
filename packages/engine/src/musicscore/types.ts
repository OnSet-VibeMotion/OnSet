/**
 * 离线多轨代码编曲引擎类型定义与校验错误（@onset/engine/musicscore）。
 *
 * 100% 洁净室自研 TypeScript，零外部网络请求、零大体积采样包、零 Math.random。
 */
import type { SfxAudioMetrics } from '../baseassets/sfx';
import type { DuckEvent, RoomPresetId } from '../foley';

export const MusicScoreSchemaVersion = 1;
export const MusicScoreSampleRate = 48_000;
export const MusicScoreChannels = 2;
export const DefaultScoreSeed = 1337;
export const DefaultBgmTargetLufs = -16;
export const DefaultStandaloneTargetLufs = -14;
export const DefaultScoreTruePeakCeilingDb = -1.5;

export const InstrumentIds = [
  'kick',
  'snare',
  'hihat',
  'clap',
  'bass',
  'sub',
  'keys',
  'epiano',
  'pad',
  'pluck',
  'arp',
  'bell',
] as const;
export type InstrumentId = (typeof InstrumentIds)[number];

export const DrumInstruments: ReadonlySet<InstrumentId> = new Set(['kick', 'snare', 'hihat', 'clap']);

export const ScorePresetIds = ['tech-launch', 'doc-wonder', 'story-warm', 'kinetic-beat'] as const;
export type ScorePresetId = (typeof ScorePresetIds)[number];

export const ArpModes = ['up', 'down', 'updown', 'chord'] as const;
export type ArpMode = (typeof ArpModes)[number];

export interface IntensityPointInput {
  bar?: number;
  time_sec?: number;
  timeSec?: number;
  value: number;
}

export interface NormalizedIntensityPoint {
  bar: number;
  time_sec: number;
  value: number;
}

export interface BarRange {
  start_bar: number;
  end_bar: number;
}

export interface TrackDuckConfig {
  depth_db: number;
  attack_ms: number;
  hold_ms: number;
  release_ms: number;
  source: 'kick' | 'drums';
}

export interface TrackDuckInput {
  depth_db?: number;
  depthDb?: number;
  attack_ms?: number;
  attackMs?: number;
  hold_ms?: number;
  holdMs?: number;
  release_ms?: number;
  releaseMs?: number;
  source?: 'kick' | 'drums';
}

export interface TrackSpec {
  name: string;
  instrument: InstrumentId;
  pattern: string;
  during?: string;
  min_intensity?: number;
  minIntensity?: number;
  cycle_bars?: number;
  cycleBars?: number;
  gain?: number;
  gain_db?: number;
  gainDb?: number;
  pan?: number;
  lpf?: number;
  hpf?: number;
  attack?: number;
  release?: number;
  room?: RoomPresetId | number;
  duck?: boolean | number | TrackDuckInput;
  octave?: number;
  velocity?: number;
  swing?: number;
  arpeggiate?: ArpMode;
}

export interface ScoreSpec {
  schema?: 1;
  name?: string;
  bpm: number;
  bars: number;
  time_signature?: string | [number, number];
  timeSignature?: string | [number, number];
  seed?: number;
  key?: string;
  scale?: string;
  room?: RoomPresetId;
  intensity_curve?: IntensityPointInput[];
  intensityCurve?: IntensityPointInput[];
  tracks: TrackSpec[];
}

export interface CompiledTrack {
  name: string;
  instrument: InstrumentId;
  pattern: string;
  during: string | null;
  during_ranges: BarRange[];
  min_intensity: number;
  cycle_bars: number;
  gain: number;
  pan: number;
  lpf: number | null;
  hpf: number | null;
  attack: number | null;
  release: number | null;
  room_send: number;
  room_preset: RoomPresetId | null;
  duck: TrackDuckConfig | null;
  octave: number;
  velocity: number;
  swing: number;
  arpeggiate: ArpMode | null;
  event_count: number;
}

export interface CompiledEvent {
  track: string;
  instrument: InstrumentId;
  bar: number;
  beat: number;
  start_sec: number;
  duration_sec: number;
  midi: number[];
  velocity: number;
  intensity: number;
  layer_gain: number;
  token: string;
  open_hat?: boolean;
}

export interface CompiledScore {
  schema: 1;
  name: string;
  bpm: number;
  bars: number;
  time_signature: [number, number];
  seconds_per_beat: number;
  seconds_per_bar: number;
  duration_sec: number;
  seed: number;
  key: string;
  scale: string;
  room: RoomPresetId;
  intensity_curve: NormalizedIntensityPoint[];
  tracks: CompiledTrack[];
  events: CompiledEvent[];
  duck_events: DuckEvent[];
}

export interface RenderScoreOptions {
  /** 是否自动归一化至 target_lufs（默认 true）。 */
  normalize?: boolean;
  /** 目标积分响度（LUFS，默认 -16 适配 BGM 底轨；独立成轨可设 -14）。 */
  target_lufs?: number;
  /** 真峰值天花板（dBTP，默认 -1.5，严格零削波）。 */
  true_peak_ceiling_db?: number;
  /** 可选覆盖乐谱的共享空间混响预设。 */
  room?: RoomPresetId;
  /** 可选外部事件驱动闪避列表（无缝对接 PR #63 ducking 引擎）。 */
  duck_events?: readonly DuckEvent[];
  /** 可选导出每个独立轨的分轨统计（调试/验证用）。 */
  collect_track_rms?: boolean;
}

export interface RenderScoreResult {
  wav: Buffer;
  compiled: CompiledScore;
  metrics: SfxAudioMetrics;
  integrated_lufs: number;
  target_lufs: number;
  normalized: boolean;
  loudness_gain_db: number;
  sha256: string;
  duration_sec: number;
  sample_rate: number;
  channels: number;
  frames: number;
  render_ms: number;
  room_preset: RoomPresetId;
  external_duck_count: number;
  track_rms_db?: Record<string, number>;
}

export interface MusicScoreErrorDetail {
  path: string;
  track?: string;
  field?: string;
  line?: number;
  column?: number;
}

/** 精确携带轨道名、字段路径与行列号的乐谱校验/编译错误，便于 Agent 一次定位修复。 */
export class MusicScoreError extends Error {
  readonly path: string;
  readonly track?: string;
  readonly field?: string;
  readonly line?: number;
  readonly column?: number;

  constructor(message: string, detail: MusicScoreErrorDetail) {
    const loc =
      detail.line !== undefined
        ? detail.column !== undefined
          ? ` (line ${detail.line}, col ${detail.column})`
          : ` (line ${detail.line})`
        : '';
    const prefix = detail.path ? `[${detail.path}${loc}] ` : loc ? `[score${loc}] ` : '';
    super(`${prefix}${message}`);
    this.name = 'MusicScoreError';
    this.path = detail.path;
    this.track = detail.track;
    this.field = detail.field;
    this.line = detail.line;
    this.column = detail.column;
  }
}
