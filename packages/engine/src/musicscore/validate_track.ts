/**
 * 单条轨道定义与侧链参数严格校验器（@onset/engine/musicscore）。
 */
import { isRoomPreset, type RoomPresetId, RoomPresetIds } from '../foley';
import { formatFixed } from '../gofmt';
import { parseDuringRanges } from './theory';
import {
  type ArpMode,
  ArpModes,
  type CompiledTrack,
  type InstrumentId,
  InstrumentIds,
  MusicScoreError,
  type TrackDuckConfig,
} from './types';
import { expectNumber, optNum, readAliased } from './validate';

const InstrumentSet = new Set<string>(InstrumentIds);
const ArpModeSet = new Set<string>(ArpModes);
const AllowedTrackKeys = new Set([
  'name',
  'instrument',
  'pattern',
  'during',
  'min_intensity',
  'minIntensity',
  'cycle_bars',
  'cycleBars',
  'gain',
  'gain_db',
  'gainDb',
  'pan',
  'lpf',
  'hpf',
  'attack',
  'release',
  'room',
  'duck',
  'octave',
  'velocity',
  'swing',
  'arpeggiate',
]);
const AllowedDuckKeys = new Set([
  'depth_db',
  'depthDb',
  'attack_ms',
  'attackMs',
  'hold_ms',
  'holdMs',
  'release_ms',
  'releaseMs',
  'source',
]);
const round4 = (v: number): number => Number(formatFixed(v, 4));

function parseTrackDuck(raw: unknown, pathPrefix: string, track: string): TrackDuckConfig | null {
  if (raw === undefined || raw === false) return null;
  if (raw === true) return { depth_db: -6, attack_ms: 8, hold_ms: 25, release_ms: 140, source: 'kick' };
  const duckPath = `${pathPrefix}.duck`;
  if (typeof raw === 'number') {
    const amt = expectNumber(raw, duckPath, 0, 1, { track, field: 'duck' });
    return amt <= 0
      ? null
      : { depth_db: round4(-12 * amt), attack_ms: 8, hold_ms: 25, release_ms: 140, source: 'kick' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new MusicScoreError('duck 必须是布尔值、0..1 强度或配置对象', { path: duckPath, track, field: 'duck' });
  }
  const obj = raw as Record<string, unknown>;
  for (const k of Object.keys(obj)) {
    if (!AllowedDuckKeys.has(k)) {
      throw new MusicScoreError(`duck 包含未知字段 "${k}"`, { path: `${duckPath}.${k}`, track, field: 'duck' });
    }
  }
  const sourceRaw = obj.source ?? 'kick';
  if (sourceRaw !== 'kick' && sourceRaw !== 'drums') {
    throw new MusicScoreError(`duck.source 仅支持 "kick" 或 "drums"，收到 "${String(sourceRaw)}"`, {
      path: `${duckPath}.source`,
      track,
      field: 'duck',
    });
  }
  return {
    depth_db: optNum(
      readAliased(obj, 'depth_db', 'depthDb', duckPath, track),
      -6,
      `${duckPath}.depth_db`,
      -24,
      0,
      track,
      'duck',
    ),
    attack_ms: optNum(
      readAliased(obj, 'attack_ms', 'attackMs', duckPath, track),
      8,
      `${duckPath}.attack_ms`,
      1,
      200,
      track,
      'duck',
    ),
    hold_ms: optNum(
      readAliased(obj, 'hold_ms', 'holdMs', duckPath, track),
      25,
      `${duckPath}.hold_ms`,
      0,
      500,
      track,
      'duck',
    ),
    release_ms: optNum(
      readAliased(obj, 'release_ms', 'releaseMs', duckPath, track),
      140,
      `${duckPath}.release_ms`,
      10,
      1000,
      track,
      'duck',
    ),
    source: sourceRaw,
  };
}

/** 校验并归一化单条轨道定义。 */
export function parseCompiledTrack(
  rawTrack: unknown,
  tIdx: number,
  bars: number,
  seenNames: Set<string>,
): { track: CompiledTrack; pathPrefix: string } {
  const basePath = `tracks[${tIdx}]`;
  if (!rawTrack || typeof rawTrack !== 'object' || Array.isArray(rawTrack)) {
    throw new MusicScoreError('轨道定义必须是 JSON 对象', { path: basePath, field: 'tracks' });
  }
  const tr = rawTrack as Record<string, unknown>;
  const trackName = typeof tr.name === 'string' ? tr.name.trim() : '';
  if (trackName === '') {
    throw new MusicScoreError('轨道缺少非空字符串字段 name', { path: `${basePath}.name`, field: 'name' });
  }
  const pathPrefix = `${basePath} ("${trackName}")`;
  if (seenNames.has(trackName)) {
    throw new MusicScoreError(`存在重复的轨道名 "${trackName}"`, {
      path: `${pathPrefix}.name`,
      track: trackName,
      field: 'name',
    });
  }
  seenNames.add(trackName);

  for (const k of Object.keys(tr)) {
    if (!AllowedTrackKeys.has(k)) {
      throw new MusicScoreError(`轨道包含未知字段 "${k}"`, { path: `${pathPrefix}.${k}`, track: trackName, field: k });
    }
  }
  if (typeof tr.instrument !== 'string' || !InstrumentSet.has(tr.instrument)) {
    throw new MusicScoreError(`未知乐器 "${String(tr.instrument)}"（可选：${InstrumentIds.join(' / ')}）`, {
      path: `${pathPrefix}.instrument`,
      track: trackName,
      field: 'instrument',
    });
  }
  const instrument = tr.instrument as InstrumentId;
  if (typeof tr.pattern !== 'string' || tr.pattern.trim() === '') {
    throw new MusicScoreError('轨道缺少非空字符串字段 pattern', {
      path: `${pathPrefix}.pattern`,
      track: trackName,
      field: 'pattern',
    });
  }

  let duringStr: string | null = null;
  if (tr.during !== undefined) {
    if (typeof tr.during !== 'string') {
      throw new MusicScoreError('during 必须是字符串（如 "0-4 6-8"）', {
        path: `${pathPrefix}.during`,
        track: trackName,
        field: 'during',
      });
    }
    duringStr = tr.during.trim();
  }
  const duringRanges =
    duringStr !== null ? parseDuringRanges(duringStr, bars, pathPrefix, trackName) : [{ start_bar: 0, end_bar: bars }];

  const minIntensity = optNum(
    readAliased(tr, 'min_intensity', 'minIntensity', pathPrefix, trackName),
    0,
    `${pathPrefix}.min_intensity`,
    0,
    1,
    trackName,
    'min_intensity',
  );
  const cycleBars = optNum(
    readAliased(tr, 'cycle_bars', 'cycleBars', pathPrefix, trackName),
    1,
    `${pathPrefix}.cycle_bars`,
    0.25,
    32,
    trackName,
    'cycle_bars',
  );

  const gainDbRaw = readAliased(tr, 'gain_db', 'gainDb', pathPrefix, trackName);
  if (tr.gain !== undefined && gainDbRaw !== undefined) {
    throw new MusicScoreError('不能同时提供 gain 与 gain_db', {
      path: `${pathPrefix}.gain`,
      track: trackName,
      field: 'gain',
    });
  }
  const gain =
    gainDbRaw !== undefined
      ? 10 ** (expectNumber(gainDbRaw, `${pathPrefix}.gain_db`, -60, 12, { track: trackName, field: 'gain_db' }) / 20)
      : optNum(tr.gain, 1, `${pathPrefix}.gain`, 0, 2, trackName, 'gain');

  const pan = optNum(tr.pan, 0, `${pathPrefix}.pan`, -1, 1, trackName, 'pan');
  const lpf =
    tr.lpf !== undefined
      ? expectNumber(tr.lpf, `${pathPrefix}.lpf`, 40, 20_000, { track: trackName, field: 'lpf' })
      : null;
  const hpf =
    tr.hpf !== undefined
      ? expectNumber(tr.hpf, `${pathPrefix}.hpf`, 20, 16_000, { track: trackName, field: 'hpf' })
      : null;
  if (lpf !== null && hpf !== null && hpf >= lpf) {
    throw new MusicScoreError(`高通频率 hpf (${hpf}Hz) 必须小于低通频率 lpf (${lpf}Hz)`, {
      path: `${pathPrefix}.hpf`,
      track: trackName,
      field: 'hpf',
    });
  }

  const attack =
    tr.attack !== undefined
      ? expectNumber(tr.attack, `${pathPrefix}.attack`, 0.0005, 5, { track: trackName, field: 'attack' })
      : null;
  const release =
    tr.release !== undefined
      ? expectNumber(tr.release, `${pathPrefix}.release`, 0.005, 10, { track: trackName, field: 'release' })
      : null;

  let roomSend = 0;
  let roomPreset: RoomPresetId | null = null;
  if (tr.room !== undefined) {
    if (typeof tr.room === 'number') {
      roomSend = expectNumber(tr.room, `${pathPrefix}.room`, 0, 1, { track: trackName, field: 'room' });
    } else if (typeof tr.room === 'string' && isRoomPreset(tr.room)) {
      roomPreset = tr.room;
      roomSend = tr.room === 'dry' ? 0 : 1;
    } else {
      throw new MusicScoreError(`track.room 必须是 0..1 发送比例或混响预设（${RoomPresetIds.join(' / ')}）`, {
        path: `${pathPrefix}.room`,
        track: trackName,
        field: 'room',
      });
    }
  }

  const duck = parseTrackDuck(tr.duck, pathPrefix, trackName);
  const octave = optNum(tr.octave, 0, `${pathPrefix}.octave`, -3, 3, trackName, 'octave', true);
  const velocity = optNum(tr.velocity, 0.85, `${pathPrefix}.velocity`, 0.05, 1, trackName, 'velocity');
  const swing = optNum(tr.swing, 0, `${pathPrefix}.swing`, 0, 0.45, trackName, 'swing');

  let arpeggiate: ArpMode | null = instrument === 'arp' ? 'up' : null;
  if (tr.arpeggiate !== undefined) {
    if (typeof tr.arpeggiate !== 'string' || !ArpModeSet.has(tr.arpeggiate)) {
      throw new MusicScoreError(`arpeggiate 仅支持 ${ArpModes.join(' / ')}，收到 "${String(tr.arpeggiate)}"`, {
        path: `${pathPrefix}.arpeggiate`,
        track: trackName,
        field: 'arpeggiate',
      });
    }
    arpeggiate = tr.arpeggiate as ArpMode;
  }

  return {
    pathPrefix,
    track: {
      name: trackName,
      instrument,
      pattern: tr.pattern.trim(),
      during: duringStr,
      during_ranges: duringRanges,
      min_intensity: round4(minIntensity),
      cycle_bars: round4(cycleBars),
      gain: round4(gain),
      pan: round4(pan),
      lpf,
      hpf,
      attack,
      release,
      room_send: round4(roomSend),
      room_preset: roomPreset,
      duck,
      octave,
      velocity: round4(velocity),
      swing: round4(swing),
      arpeggiate,
      event_count: 0,
    },
  };
}
