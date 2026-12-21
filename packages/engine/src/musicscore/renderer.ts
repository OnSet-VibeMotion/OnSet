/**
 * 多轨离线混音与 48kHz 16-bit 立体声 WAV 渲染器（@onset/engine/musicscore）。
 *
 * - 逐轨独立合成 → 可选每轨 HPF/LPF 滤波 → 采样级 during 小节门控包络（边界平滑防爆音，区间外绝对静音）
 *   → 情绪强度分层平滑淡入 → 可选底鼓/鼓组侧链闪避（复用 PR #63 ducking 引擎）→ 声像与增益汇总；
 * - 共享空间混响发送总线直连 PR #63 Schroeder-Moorer `applyRoomReverbInPlace`；
 * - 末端去直流、首尾防爆音淡变、纯 TS BS.1770-4 自动响度归一化（默认 -16 LUFS BGM 底轨，可选 -14 LUFS）
 *   与 4× Sinc 真峰值砖墙限幅（≤ -1.5 dBTP，严格零削波）。
 */
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { applyFadeEnvelope, encodeWavPcm16, measurePcm16Metrics } from '../baseassets/sfx';
import {
  applyDuckEnvelopeInPlace,
  applyRoomReverbInPlace,
  buildDuckEnvelope,
  createPrng,
  type DuckEvent,
  getRoomPreset,
  hashSeed,
  type RoomPresetId,
  type StereoBuffer,
} from '../foley';
import { formatFixed, goRound } from '../gofmt';
import { rmsToDB, SilenceFloorDB } from '../mediaprobe';
import { compileScore } from './compiler';
import { applyBiquadStereoInPlace, applyDcBlockerStereoInPlace, normalizeAndLimitMaster } from './dsp';
import {
  type BarRange,
  type CompiledEvent,
  type CompiledScore,
  type CompiledTrack,
  DefaultBgmTargetLufs,
  DefaultScoreTruePeakCeilingDb,
  DrumInstruments,
  MusicScoreChannels,
  MusicScoreSampleRate,
  type RenderScoreOptions,
  type RenderScoreResult,
  type ScoreSpec,
} from './types';
import { evaluateIntensity, evaluateLayerGain } from './validate';
import { renderMelodicEvent } from './voices_melodic';
import { renderClap, renderHiHat, renderKick, renderSnare } from './voices_perc';

const round2 = (v: number): number => Number(formatFixed(v, 2));
const round4 = (v: number): number => Number(formatFixed(v, 4));

/** 构建严格门控包络：活跃区间内边界施加短升余弦防爆音淡入淡出，门控外绝对为 0.0。 */
function applyDuringAndIntensityEnvelope(
  bus: StereoBuffer,
  ranges: readonly BarRange[],
  track: CompiledTrack,
  compiled: CompiledScore,
  sampleRate: number,
): void {
  const [left, right] = bus;
  const totalSamples = left.length;
  const secPerBar = compiled.seconds_per_bar;
  const fadeInSamples = Math.max(2, goRound(0.015 * sampleRate));
  const fadeOutSamples = Math.max(2, goRound(0.022 * sampleRate));

  // 先标记活跃区间内的门控增益（活跃区间外保持 0.0，确保门控静音严格成立）
  const gate = new Float64Array(totalSamples);
  for (const r of ranges) {
    const s0 = Math.max(0, Math.min(totalSamples, goRound(r.start_bar * secPerBar * sampleRate)));
    const s1 = Math.max(s0, Math.min(totalSamples, goRound(r.end_bar * secPerBar * sampleRate)));
    const span = s1 - s0;
    if (span <= 0) continue;
    const fIn = r.start_bar > 0 ? Math.min(fadeInSamples, Math.floor(span / 2)) : 0;
    const fOut = r.end_bar < compiled.bars ? Math.min(fadeOutSamples, Math.floor(span / 2)) : 0;
    for (let i = 0; i < span; i++) {
      let g = 1;
      if (fIn > 0 && i < fIn) {
        g *= 0.5 * (1 - Math.cos((Math.PI * i) / Math.max(1, fIn - 1)));
      }
      const fromEnd = span - 1 - i;
      if (fOut > 0 && fromEnd < fOut) {
        g *= 0.5 * (1 - Math.cos((Math.PI * fromEnd) / Math.max(1, fOut - 1)));
      }
      gate[s0 + i] = g;
    }
  }

  const needsIntensity = track.min_intensity > 0;
  const curve = compiled.intensity_curve;
  const invBarSamples = 1 / (secPerBar * sampleRate);

  for (let i = 0; i < totalSamples; i++) {
    let g = gate[i]!;
    if (g > 0 && needsIntensity) {
      const intensity = evaluateIntensity(curve, i * invBarSamples);
      g *= evaluateLayerGain(intensity, track.min_intensity);
    }
    left[i] = left[i]! * g;
    right[i] = right[i]! * g;
  }
}

function renderTrackEvents(
  track: CompiledTrack,
  events: readonly CompiledEvent[],
  totalSamples: number,
  sampleRate: number,
  seed: number,
): StereoBuffer {
  const bus: StereoBuffer = [new Float64Array(totalSamples), new Float64Array(totalSamples)];
  const rng = createPrng(hashSeed(`${seed}:track:${track.name}`));

  for (const ev of events) {
    const startSample = goRound(ev.start_sec * sampleRate);
    if (DrumInstruments.has(ev.instrument)) {
      const perc = {
        startSample,
        velocity: ev.velocity,
        sampleRate,
        rng,
        attack: track.attack,
        release: track.release,
        openHat: ev.open_hat,
      };
      if (ev.instrument === 'kick') renderKick(bus, perc);
      else if (ev.instrument === 'snare') renderSnare(bus, perc);
      else if (ev.instrument === 'hihat') renderHiHat(bus, perc);
      else if (ev.instrument === 'clap') renderClap(bus, perc);
    } else {
      renderMelodicEvent(bus, {
        instrument: ev.instrument,
        midiNotes: ev.midi,
        startSample,
        gateDurSec: ev.duration_sec,
        velocity: ev.velocity,
        sampleRate,
        rng,
        attack: track.attack,
        release: track.release,
      });
    }
  }
  return bus;
}

function measureBusRmsDb(bus: StereoBuffer): number {
  const [l, r] = bus;
  if (l.length === 0) return SilenceFloorDB;
  let sumSq = 0;
  for (let i = 0; i < l.length; i++) sumSq += l[i]! * l[i]! + r[i]! * r[i]!;
  return round2(rmsToDB(Math.sqrt(sumSq / (l.length * 2))));
}

function buildSidechainEvents(
  allEvents: readonly CompiledEvent[],
  source: 'kick' | 'drums',
  duck: NonNullable<CompiledTrack['duck']>,
): DuckEvent[] {
  const out: DuckEvent[] = [];
  for (const ev of allEvents) {
    if (ev.layer_gain <= 0.05) continue;
    const match = source === 'kick' ? ev.instrument === 'kick' : ev.instrument === 'kick' || ev.instrument === 'snare';
    if (!match) continue;
    out.push({
      tSec: ev.start_sec,
      durationSec: 0.05,
      kind: 'hit',
      duckDb: duck.depth_db,
      attackMs: duck.attack_ms,
      holdMs: duck.hold_ms,
      releaseMs: duck.release_ms,
    });
  }
  return out;
}

/** 并联发送模式复用 PR #63 Schroeder-Moorer 共享空间混响总线（仅叠加纯湿声尾音）。 */
function addSharedRoomWetBus(
  master: StereoBuffer,
  sendBus: StereoBuffer,
  roomPreset: RoomPresetId,
  sampleRate: number,
  seed: number,
): void {
  if (roomPreset === 'dry') return;
  const spec = getRoomPreset(roomPreset);
  if (spec.wet <= 0 || spec.rt60Sec <= 0) return;

  const [sendL, sendR] = sendBus;
  let hasSignal = false;
  for (let i = 0; i < sendL.length; i++) {
    if (sendL[i] !== 0 || sendR[i] !== 0) {
      hasSignal = true;
      break;
    }
  }
  if (!hasSignal) return;

  const wetCopy: StereoBuffer = [new Float64Array(sendL), new Float64Array(sendR)];
  // room_reverb.ts 中 wet=1 时输出为 0.75*dry + 1.0*wet，扣除干声项得到纯净湿声再按预设 wet 比例并回母线
  applyRoomReverbInPlace(wetCopy, {
    preset: roomPreset,
    sampleRate,
    seed: hashSeed(`${seed}:room:${roomPreset}`),
    wet: 1,
  });
  const [mL, mR] = master;
  const [wL, wR] = wetCopy;
  const wetGain = spec.wet;
  for (let i = 0; i < mL.length; i++) {
    mL[i] = mL[i]! + (wL[i]! - 0.75 * sendL[i]!) * wetGain;
    mR[i] = mR[i]! + (wR[i]! - 0.75 * sendR[i]!) * wetGain;
  }
}

function isCompiledScore(input: string | ScoreSpec | CompiledScore): input is CompiledScore {
  return typeof input === 'object' && input !== null && 'events' in input && Array.isArray(input.events);
}

/** 渲染多轨乐谱为确定性 48kHz 16-bit 立体声 WAV 缓冲与完整指标。 */
export function renderScore(
  input: string | ScoreSpec | CompiledScore,
  options: RenderScoreOptions = {},
): RenderScoreResult {
  const tStart = performance.now();
  const compiled = isCompiledScore(input) ? input : compileScore(input);
  const sampleRate = MusicScoreSampleRate;
  const totalSamples = Math.max(1, goRound(compiled.bars * compiled.seconds_per_bar * sampleRate));

  const master: StereoBuffer = [new Float64Array(totalSamples), new Float64Array(totalSamples)];
  const roomSendBus: StereoBuffer = [new Float64Array(totalSamples), new Float64Array(totalSamples)];
  const roomPreset: RoomPresetId = options.room ?? compiled.room;
  const trackRmsDb: Record<string, number> = {};

  // 按轨道分组事件，避免重复扫描
  const eventsByTrack = new Map<string, CompiledEvent[]>();
  for (const ev of compiled.events) {
    let list = eventsByTrack.get(ev.track);
    if (!list) {
      list = [];
      eventsByTrack.set(ev.track, list);
    }
    list.push(ev);
  }

  for (const track of compiled.tracks) {
    const trEvents = eventsByTrack.get(track.name) ?? [];
    const stem = renderTrackEvents(track, trEvents, totalSamples, sampleRate, compiled.seed);

    if (track.hpf !== null) applyBiquadStereoInPlace(stem, 'highpass', track.hpf, 0.707, sampleRate);
    if (track.lpf !== null) applyBiquadStereoInPlace(stem, 'lowpass', track.lpf, 0.75, sampleRate);
    applyDcBlockerStereoInPlace(stem);

    applyDuringAndIntensityEnvelope(stem, track.during_ranges, track, compiled, sampleRate);

    if (track.duck) {
      const scEvents = buildSidechainEvents(compiled.events, track.duck.source, track.duck);
      if (scEvents.length > 0) {
        const env = buildDuckEnvelope(totalSamples, sampleRate, scEvents, { lookahead: true, smoothMs: 1.0 });
        applyDuckEnvelopeInPlace(stem, env);
      }
    }

    // 独立轨道声像与增益并入母线（M/S 等功率声像）
    const p = (Math.max(-1, Math.min(1, track.pan)) + 1) * 0.5;
    const gL = Math.cos(p * Math.PI * 0.5) * Math.SQRT2 * track.gain;
    const gR = Math.sin(p * Math.PI * 0.5) * Math.SQRT2 * track.gain;
    const width = 1 - Math.abs(track.pan);
    const sendAmt = track.room_send;
    const [sL, sR] = stem;
    const [mL, mR] = master;
    const [rL, rR] = roomSendBus;

    for (let i = 0; i < totalSamples; i++) {
      const mid = (sL[i]! + sR[i]!) * 0.5;
      const side = (sL[i]! - sR[i]!) * 0.5 * width;
      const outL = mid * gL + side * track.gain;
      const outR = mid * gR - side * track.gain;
      sL[i] = outL;
      sR[i] = outR;
      mL[i] = mL[i]! + outL;
      mR[i] = mR[i]! + outR;
      if (sendAmt > 0) {
        rL[i] = rL[i]! + outL * sendAmt;
        rR[i] = rR[i]! + outR * sendAmt;
      }
    }

    if (options.collect_track_rms) {
      trackRmsDb[track.name] = measureBusRmsDb(stem);
    }
  }

  // 共享空间混响总线（PR #63）
  addSharedRoomWetBus(master, roomSendBus, roomPreset, sampleRate, compiled.seed);

  // 可选外部事件驱动侧链闪避（如旁白 VO / 拟音冲击，直接复用 PR #63 ducking 引擎）
  const extDuckEvents = options.duck_events ?? [];
  if (extDuckEvents.length > 0) {
    const extEnv = buildDuckEnvelope(totalSamples, sampleRate, extDuckEvents, { lookahead: true, smoothMs: 1.0 });
    applyDuckEnvelopeInPlace(master, extEnv);
  }

  const fadeIn = Math.min(Math.floor(totalSamples / 4), goRound(0.005 * sampleRate));
  const fadeOut = Math.min(Math.floor(totalSamples / 4), goRound(0.025 * sampleRate));
  applyFadeEnvelope(master, fadeIn, fadeOut);

  const normalize = options.normalize ?? true;
  const targetLufs = options.target_lufs ?? DefaultBgmTargetLufs;
  const ceilingDb = options.true_peak_ceiling_db ?? DefaultScoreTruePeakCeilingDb;
  const { integratedLufs, appliedGainDb } = normalizeAndLimitMaster(
    master,
    sampleRate,
    normalize,
    targetLufs,
    ceilingDb,
  );

  // 响度归一化后确保首末采样严格归零
  applyFadeEnvelope(
    master,
    Math.min(fadeIn, goRound(0.003 * sampleRate)),
    Math.min(fadeOut, goRound(0.015 * sampleRate)),
  );

  const wav = encodeWavPcm16(master, sampleRate);
  const metrics = measurePcm16Metrics(wav);
  const sha256 = crypto.createHash('sha256').update(wav).digest('hex');

  return {
    wav,
    compiled,
    metrics,
    integrated_lufs: integratedLufs,
    target_lufs: round2(targetLufs),
    normalized: normalize,
    loudness_gain_db: appliedGainDb,
    sha256,
    duration_sec: round4(totalSamples / sampleRate),
    sample_rate: sampleRate,
    channels: MusicScoreChannels,
    frames: totalSamples,
    render_ms: Math.max(1, goRound(performance.now() - tStart)),
    room_preset: roomPreset,
    external_duck_count: extDuckEvents.length,
    ...(options.collect_track_rms ? { track_rms_db: trackRmsDb } : {}),
  };
}
