/**
 * 多轨乐谱确定性编译器（ScoreSpec / JSON -> CompiledScore）。
 */
import { type DuckEvent, isRoomPreset, type RoomPresetId, RoomPresetIds } from '../foley';
import { formatFixed } from '../gofmt';
import { compareBytes } from '../gojson';
import { collectPatternAtoms, expandPatternCycle, parsePattern } from './pattern';
import {
  isBarInRanges,
  parseChord,
  parseNoteName,
  parseScaleDegree,
  parseTimeSignature,
  resolveKeyScale,
} from './theory';
import {
  type ArpMode,
  type CompiledEvent,
  type CompiledScore,
  type CompiledTrack,
  DefaultScoreSeed,
  DrumInstruments,
  type InstrumentId,
  MusicScoreError,
  MusicScoreSchemaVersion,
  type ScoreSpec,
} from './types';
import {
  evaluateIntensity,
  evaluateLayerGain,
  expectNumber,
  parseIntensityCurve,
  parseJsonWithLocation,
  readAliased,
} from './validate';
import { parseCompiledTrack } from './validate_track';

const AllowedScoreKeys = new Set([
  'schema',
  'name',
  'bpm',
  'bars',
  'time_signature',
  'timeSignature',
  'seed',
  'key',
  'scale',
  'room',
  'intensity_curve',
  'intensityCurve',
  'tracks',
]);

const DrumAliasMap: Readonly<Record<string, { instrument: InstrumentId; openHat?: boolean }>> = {
  bd: { instrument: 'kick' },
  kick: { instrument: 'kick' },
  k: { instrument: 'kick' },
  sd: { instrument: 'snare' },
  snare: { instrument: 'snare' },
  s: { instrument: 'snare' },
  hh: { instrument: 'hihat' },
  ch: { instrument: 'hihat' },
  hihat: { instrument: 'hihat' },
  oh: { instrument: 'hihat', openHat: true },
  cp: { instrument: 'clap' },
  clap: { instrument: 'clap' },
};

const round4 = (v: number): number => Number(formatFixed(v, 4));

function resolveEventToken(
  token: string,
  pos: number,
  track: CompiledTrack,
  pathPrefix: string,
  keyScale: { rootPc: number; intervals: readonly number[] },
): { instrument: InstrumentId; midi: number[]; openHat?: boolean } {
  const lower = token.toLowerCase();
  if (DrumInstruments.has(track.instrument)) {
    if (lower === 'x') return { instrument: track.instrument, midi: [] };
    const alias = DrumAliasMap[lower];
    if (alias) return { instrument: alias.instrument, midi: [], ...(alias.openHat ? { openHat: true } : {}) };
    throw new MusicScoreError(
      `打击乐轨道不识别记号 "${token}"（可用 x / bd / sd / hh / oh / cp / kick / snare / hihat / clap）`,
      { path: `${pathPrefix}.pattern`, track: track.name, field: 'pattern', line: 1, column: pos + 1 },
    );
  }

  const defaultOctave = track.instrument === 'bass' || track.instrument === 'sub' ? 2 : 3;
  const shift = track.octave * 12;

  if (lower === 'x') {
    const tonic = Math.max(12, Math.min(120, (defaultOctave + 1) * 12 + keyScale.rootPc + shift));
    return { instrument: track.instrument, midi: [tonic] };
  }
  const singleNote = parseNoteName(token);
  if (singleNote !== null) {
    return { instrument: track.instrument, midi: [Math.max(12, Math.min(120, singleNote + shift))] };
  }
  const degree = parseScaleDegree(token, keyScale.rootPc, keyScale.intervals, defaultOctave + 1);
  if (degree !== null) {
    return { instrument: track.instrument, midi: [Math.max(12, Math.min(120, degree + shift))] };
  }
  const chord = parseChord(token, defaultOctave);
  if (chord !== null) {
    return { instrument: track.instrument, midi: chord.map((n) => Math.max(12, Math.min(120, n + shift))) };
  }
  throw new MusicScoreError(`非法音符或和弦记号 "${token}"（示例：C4、F#3、Cm7、Abmaj7、G7、d0）`, {
    path: `${pathPrefix}.pattern`,
    track: track.name,
    field: 'pattern',
    line: 1,
    column: pos + 1,
  });
}

function arpeggiateNotes(notes: readonly number[], mode: ArpMode): number[] {
  if (mode === 'chord' || notes.length <= 1) return [...notes];
  if (mode === 'up') return [...notes];
  if (mode === 'down') return [...notes].reverse();
  if (notes.length === 2) return [notes[0]!, notes[1]!];
  return [...notes, ...notes.slice(1, -1).reverse()];
}

/** 校验并编译乐谱（接受 JSON 字符串或对象）为确定性 CompiledScore。 */
export function compileScore(input: string | ScoreSpec | Record<string, unknown>): CompiledScore {
  const raw = typeof input === 'string' ? parseJsonWithLocation(input) : input;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new MusicScoreError('乐谱顶层必须是 JSON 对象', { path: 'score' });
  }
  const obj = raw as Record<string, unknown>;
  for (const k of Object.keys(obj)) {
    if (!AllowedScoreKeys.has(k)) {
      throw new MusicScoreError(`顶层包含未知字段 "${k}"`, { path: k, field: k });
    }
  }
  if (obj.schema !== undefined && obj.schema !== MusicScoreSchemaVersion) {
    throw new MusicScoreError(`仅支持 schema=${MusicScoreSchemaVersion}，收到 ${String(obj.schema)}`, {
      path: 'schema',
      field: 'schema',
    });
  }
  const name = typeof obj.name === 'string' && obj.name.trim() !== '' ? obj.name.trim() : 'untitled-score';
  const bpm = expectNumber(obj.bpm, 'bpm', 30, 300, { field: 'bpm' });
  const bars = expectNumber(obj.bars, 'bars', 1, 256, { field: 'bars', integer: true });
  const timeSignature = parseTimeSignature(readAliased(obj, 'time_signature', 'timeSignature', ''));
  const seed =
    obj.seed !== undefined
      ? expectNumber(obj.seed, 'seed', -2_147_483_648, 2_147_483_647, { field: 'seed', integer: true })
      : DefaultScoreSeed;

  if (obj.key !== undefined && typeof obj.key !== 'string') {
    throw new MusicScoreError('key 必须是字符串', { path: 'key', field: 'key' });
  }
  if (obj.scale !== undefined && typeof obj.scale !== 'string') {
    throw new MusicScoreError('scale 必须是字符串', { path: 'scale', field: 'scale' });
  }
  const keyScale = resolveKeyScale(obj.key, obj.scale);

  let scoreRoom: RoomPresetId = 'dry';
  if (obj.room !== undefined) {
    if (typeof obj.room !== 'string' || !isRoomPreset(obj.room)) {
      throw new MusicScoreError(`不支持的空间混响预设 "${String(obj.room)}"（可选：${RoomPresetIds.join(' / ')}）`, {
        path: 'room',
        field: 'room',
      });
    }
    scoreRoom = obj.room;
  }

  const secondsPerBeat = 60 / bpm;
  const beatsPerBar = timeSignature[0] * (4 / timeSignature[1]);
  const secondsPerBar = secondsPerBeat * beatsPerBar;
  const durationSec = round4(bars * secondsPerBar);
  const intensityCurve = parseIntensityCurve(
    readAliased(obj, 'intensity_curve', 'intensityCurve', ''),
    bars,
    secondsPerBar,
  );

  if (!Array.isArray(obj.tracks) || obj.tracks.length === 0) {
    throw new MusicScoreError('tracks 必须是非空数组', { path: 'tracks', field: 'tracks' });
  }

  const seenTrackNames = new Set<string>();
  const compiledTracks: CompiledTrack[] = [];
  const allEvents: CompiledEvent[] = [];
  const duckEvents: DuckEvent[] = [];
  let anyTrackWantsRoom = false;
  let inferredTrackRoom: RoomPresetId | null = null;

  for (let tIdx = 0; tIdx < obj.tracks.length; tIdx++) {
    const { track: compiledTrack, pathPrefix } = parseCompiledTrack(obj.tracks[tIdx], tIdx, bars, seenTrackNames);
    if (compiledTrack.room_send > 0) anyTrackWantsRoom = true;
    if (inferredTrackRoom === null && compiledTrack.room_preset && compiledTrack.room_preset !== 'dry') {
      inferredTrackRoom = compiledTrack.room_preset;
    }

    const ast = parsePattern(compiledTrack.pattern, pathPrefix, compiledTrack.name);
    for (const atom of collectPatternAtoms(ast)) {
      resolveEventToken(atom.text, atom.pos, compiledTrack, pathPrefix, keyScale);
    }

    const totalCycles = Math.ceil(bars / compiledTrack.cycle_bars);
    let trackEventCount = 0;

    for (let c = 0; c < totalCycles; c++) {
      const cycleStartBar = c * compiledTrack.cycle_bars;
      const hits = expandPatternCycle(ast, c);
      for (let hIdx = 0; hIdx < hits.length; hIdx++) {
        const hit = hits[hIdx]!;
        let barPos = cycleStartBar + hit.offset * compiledTrack.cycle_bars;
        if (compiledTrack.swing > 0 && hIdx % 2 === 1) {
          barPos += hit.span * compiledTrack.cycle_bars * compiledTrack.swing * 0.5;
        }
        if (barPos >= bars - 1e-6) continue;
        const barIndex = Math.floor(barPos + 1e-9);
        if (!isBarInRanges(barIndex, compiledTrack.during_ranges)) continue;

        const durBars = Math.min(hit.span * compiledTrack.cycle_bars, bars - barPos);
        if (durBars <= 1e-6) continue;

        const resolved = resolveEventToken(hit.token, hit.pos, compiledTrack, pathPrefix, keyScale);
        const emitSingle = (subBarPos: number, subDurBars: number, midi: number[]) => {
          const bIdx = Math.floor(subBarPos + 1e-9);
          if (!isBarInRanges(bIdx, compiledTrack.during_ranges)) return;
          const startSec = subBarPos * secondsPerBar;
          const durSec = subDurBars * secondsPerBar;
          const beat = (subBarPos - bIdx) * beatsPerBar;
          const intensity = evaluateIntensity(intensityCurve, subBarPos);
          const layerGain = evaluateLayerGain(intensity, compiledTrack.min_intensity);
          const vel = Math.max(0.02, Math.min(1, compiledTrack.velocity * hit.velocityScale));

          allEvents.push({
            track: compiledTrack.name,
            instrument: resolved.instrument,
            bar: bIdx,
            beat: round4(beat),
            start_sec: round4(startSec),
            duration_sec: round4(durSec),
            midi,
            velocity: round4(vel),
            intensity: round4(intensity),
            layer_gain: round4(layerGain),
            token: hit.token,
            ...(resolved.openHat ? { open_hat: true } : {}),
          });
          trackEventCount++;

          if (resolved.instrument === 'kick' && layerGain > 0.05) {
            duckEvents.push({
              tSec: round4(startSec),
              durationSec: 0.06,
              kind: 'hit',
              duckDb: -6,
              attackMs: 8,
              holdMs: 25,
              releaseMs: 140,
            });
          }
        };

        if (compiledTrack.arpeggiate && compiledTrack.arpeggiate !== 'chord' && resolved.midi.length > 1) {
          const arpSeq = arpeggiateNotes(resolved.midi, compiledTrack.arpeggiate);
          const subDur = durBars / arpSeq.length;
          for (let a = 0; a < arpSeq.length; a++) {
            emitSingle(barPos + a * subDur, subDur, [arpSeq[a]!]);
          }
        } else {
          emitSingle(barPos, durBars, resolved.midi);
        }
      }
    }

    compiledTrack.event_count = trackEventCount;
    compiledTracks.push(compiledTrack);
  }

  if (scoreRoom === 'dry' && anyTrackWantsRoom) scoreRoom = inferredTrackRoom ?? 'studio';

  allEvents.sort(
    (a, b) => a.start_sec - b.start_sec || compareBytes(a.track, b.track) || compareBytes(a.token, b.token),
  );
  duckEvents.sort((a, b) => a.tSec - b.tSec);

  return {
    schema: MusicScoreSchemaVersion,
    name,
    bpm,
    bars,
    time_signature: timeSignature,
    seconds_per_beat: round4(secondsPerBeat),
    seconds_per_bar: round4(secondsPerBar),
    duration_sec: durationSec,
    seed,
    key: keyScale.key,
    scale: keyScale.scale,
    room: scoreRoom,
    intensity_curve: intensityCurve,
    tracks: compiledTracks,
    events: allEvents,
    duck_events: duckEvents,
  };
}
