/**
 * 全片多镜程序化离线拟音预混引擎。
 *
 * 将各镜 `sfx-events.json` 的局部帧/时间按 `scene.timing.start_frame` 精确换算到全片采样点
 * `goRound((globalFrame / fps) * 48000)`，应用等功率立体声声像（constant-power pan）累加到单条
 * 48kHz 16-bit 立体声总线，经软饱和 `tanh(x * 0.85) / 0.85`、活跃区间加权去直流、Hann 淡入淡出与
 * 4× 加窗 Sinc 真峰值限幅（≤ -1.5 dBTP），产出 `foley-bed.wav`（及可选独立 `ambience-bed.wav`）。
 */
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { BaseSfxSampleRate, BaseSfxTargetTruePeakDB, type SfxAudioMetrics } from '../baseassets/sfx';
import { frameOf } from '../frames';
import { formatFixed, goRound } from '../gofmt';
import { compareBytes } from '../gojson';
import type { Toolchain } from '../mediaprobe';
import { addAmbienceWindow, finalizeBusToWav, mixIntoBus, type SampleSpan } from './bus';
import type { ValidatedFoleyPack } from './foley_replace';
import {
  createEventSwapTracker,
  type FoleyPackSwapSummary,
  finalizeEventSwapSummary,
  mixEventWithOptionalSwap,
} from './foley_replace_dsp';
import {
  DefaultFoleyLoudnessToleranceLU,
  DefaultFoleyTargetLUFS,
  type FoleyLoudnessMeasurer,
  processFoleyLoudness,
} from './loudness';
import { renderPaperPreset } from './presets_paper';
import { renderUiPreset, type StereoBuffer } from './presets_ui';
import { applyRoomReverbInPlace, extendSpansForRoom, type RoomPresetId } from './room_reverb';
import {
  type FoleyPresetId,
  isPaperPreset,
  isUiPreset,
  type SfxAmbienceConfig,
  type SfxEvent,
  ZzfxPresetId,
} from './schema';
import { type SfxTelemetryTrack, stitchSceneTelemetry } from './telemetry';
import { hashSeed, synthesizeZzfx } from './zzfx';

export interface SceneFoleyInput {
  scene_id: string;
  start_frame: number;
  end_frame_exclusive: number;
  events: readonly SfxEvent[];
  ambience?: SfxAmbienceConfig;
  telemetry?: SfxTelemetryTrack;
}

export interface RenderFoleyBedOptions {
  fps: number;
  total_frames: number;
  scenes: readonly SceneFoleyInput[];
  ambience?: SfxAmbienceConfig;
  telemetry?: SfxTelemetryTrack;
  separate_ambience?: boolean;
  sample_rate?: number;
  true_peak_ceiling_db?: number;
  seed?: number;
  /** 可选：共享空间算法混响总线预设（dry / intimate / studio / hall，默认 dry 旁通）。 */
  room?: RoomPresetId;
  /** 可选：提供 mediaprobe Toolchain 以经 FFmpeg `ebur128` 实测响度。 */
  toolchain?: Toolchain;
  /** 可选：本地 CC0 拟音包，在事件层完成通道能量匹配替换（先于混响、氛围与真峰限幅）。 */
  foley_pack?: ValidatedFoleyPack;
  /** 可选：自定义 EBU R128 测量函数（测试或外部注入用，优先于 toolchain）。 */
  measure_loudness?: FoleyLoudnessMeasurer;
  /** 是否开启自动增益归一化至 target_lufs（默认 false，保住 ≤ -1.5 dBTP 真峰值护栏）。 */
  normalize_loudness?: boolean;
  /** 目标 EBU R128 积分响度（LUFS，默认 -14）。 */
  target_lufs?: number;
  /** 积分响度验收容差（LU，默认 1.5）。 */
  loudness_tolerance_lu?: number;
}

export interface FoleyEventTrace {
  scene_id: string;
  index: number;
  id?: string;
  foley_id?: string;
  preset: FoleyPresetId;
  local_frame: number;
  global_frame: number;
  start_sample: number;
  target_sample: number;
  duration_samples: number;
  peak_sample?: number;
  peak_offset_ms?: number;
  gain_db: number;
  pan: number;
  pitch: number;
  seed: number;
  status: 'rendered' | 'out_of_range';
}

export interface FoleySceneSummary {
  scene_id: string;
  start_frame: number;
  end_frame_exclusive: number;
  event_count: number;
  ambience?: SfxAmbienceConfig;
}

export interface FoleyRenderReport {
  schema: 1;
  fps: number;
  total_frames: number;
  sample_rate: number;
  total_samples: number;
  synth_elapsed_ms: number;
  sha256: string;
  true_peak_dbtp: number;
  dc_offset: number;
  foley_sha256: string;
  foley_bytes: number;
  foley_metrics: SfxAudioMetrics;
  /** EBU R128 积分响度（LUFS，经 FFmpeg ebur128 测量时写出）。 */
  integrated_lufs?: number;
  /** EBU R128 响度范围（LRA，LU，经 FFmpeg ebur128 测量时写出）。 */
  lra_lu?: number;
  /** 是否通过目标响度与真峰值（≤ -1.5 dBTP）门禁。 */
  loudness_passed?: boolean;
  target_lufs?: number;
  loudness_gain_applied_db?: number;
  ambience_sha256?: string;
  ambience_bytes?: number;
  ambience_metrics?: SfxAudioMetrics;
  ambience_scope?: 'project' | 'scene';
  /** 共享空间混响预设（仅非 dry 时写出）。 */
  room_preset?: RoomPresetId;
  /** 可选：本地 CC0 拟音包事件层替换摘要。 */
  foley_pack?: FoleyPackSwapSummary;
  event_count: number;
  rendered_event_count: number;
  skipped_event_count: number;
  scenes: FoleySceneSummary[];
  events: FoleyEventTrace[];
}

export interface RenderFoleyBedResult {
  foleyWav: Buffer;
  ambienceWav?: Buffer;
  report: FoleyRenderReport;
}

const MaxWavStereoSamples = Math.floor((0xffffffff - 36) / 4);
const sha256Hex = (buf: Uint8Array): string => crypto.createHash('sha256').update(buf).digest('hex');

/** 合成单条拟音事件的 48kHz 立体声原始片段。 */
export function synthesizeFoleyEvent(event: SfxEvent, sampleRate: number, seed: number): StereoBuffer {
  const opts = { sampleRate, seed, pitch: event.pitch ?? 1, durationSeconds: event.duration_s };
  if (event.preset === ZzfxPresetId) {
    if (!event.params) throw new Error('zzfx 事件缺少 params');
    const mono = synthesizeZzfx(event.params, opts);
    return [mono, new Float64Array(mono)];
  }
  if (isUiPreset(event.preset)) return renderUiPreset(event.preset, opts);
  if (isPaperPreset(event.preset)) return renderPaperPreset(event.preset, opts);
  throw new Error(`不支持的拟音预设：${String(event.preset)}`);
}

/** 将全片多镜 sfx-events 与可选氛围音床离线合成为确定性 48kHz 16-bit 立体声 WAV 与报告。 */
export function renderFoleyBed(opts: RenderFoleyBedOptions): RenderFoleyBedResult {
  const startedAt = performance.now();
  const { fps, total_frames: totalFrames } = opts;
  const sampleRate = opts.sample_rate ?? BaseSfxSampleRate;
  const ceilingDb = opts.true_peak_ceiling_db ?? BaseSfxTargetTruePeakDB;

  if (!Number.isFinite(fps) || fps <= 0) throw new Error('fps 必须是有限正数');
  if (!Number.isSafeInteger(totalFrames) || totalFrames < 1) throw new Error('total_frames 必须是正整数');
  if (!Number.isSafeInteger(sampleRate) || sampleRate < 8000) throw new Error('sample_rate 必须是有效采样率');

  const totalSamples = goRound((totalFrames / fps) * sampleRate);
  if (!Number.isSafeInteger(totalSamples) || totalSamples < 1 || totalSamples > MaxWavStereoSamples) {
    throw new Error(`总采样数超出 16-bit 立体声 WAV 上限（最大 ${MaxWavStereoSamples}，收到 ${totalSamples}）`);
  }

  const foleyBus: StereoBuffer = [new Float64Array(totalSamples), new Float64Array(totalSamples)];
  const foleySpans: SampleSpan[] = [];
  const ambienceBus: StereoBuffer | undefined = opts.separate_ambience
    ? [new Float64Array(totalSamples), new Float64Array(totalSamples)]
    : undefined;
  const ambienceSpans: SampleSpan[] = [];

  const sortedScenes = [...opts.scenes].sort((a, b) =>
    a.start_frame !== b.start_frame ? a.start_frame - b.start_frame : compareBytes(a.scene_id, b.scene_id),
  );

  const traces: FoleyEventTrace[] = [];
  const sceneSummaries: FoleySceneSummary[] = [];
  const swapTracker = createEventSwapTracker(opts.foley_pack);
  let renderedCount = 0;
  let skippedCount = 0;

  for (const scene of sortedScenes) {
    sceneSummaries.push({
      scene_id: scene.scene_id,
      start_frame: scene.start_frame,
      end_frame_exclusive: scene.end_frame_exclusive,
      event_count: scene.events.length,
      ...(scene.ambience ? { ambience: scene.ambience } : {}),
    });

    for (let idx = 0; idx < scene.events.length; idx++) {
      const ev = scene.events[idx];
      const localFrame = ev.frame !== undefined ? ev.frame : frameOf(ev.time_s ?? 0, fps);
      const globalFrame = scene.start_frame + localFrame;
      const startSample = goRound((globalFrame / fps) * sampleRate);
      const gainDb = ev.gain_db ?? 0;
      const pan = ev.pan ?? 0;
      const pitch = ev.pitch ?? 1;
      const seed =
        ev.seed ?? hashSeed(`${opts.seed ?? 0}:${scene.scene_id}:${idx}:${ev.preset}:${globalFrame}:${ev.id ?? ''}`);
      const inRange =
        globalFrame >= scene.start_frame &&
        globalFrame < scene.end_frame_exclusive &&
        globalFrame >= 0 &&
        globalFrame < totalFrames &&
        startSample < totalSamples;

      let written = 0;
      let peakSample: number | undefined;
      if (inRange) {
        const clip = synthesizeFoleyEvent(ev, sampleRate, seed);
        const mixed = mixEventWithOptionalSwap({
          tracker: swapTracker,
          bus: foleyBus,
          clip,
          startSample,
          totalSamples,
          gainLinear: 10 ** (gainDb / 20),
          pan,
          sampleRate,
          foleyId: ev.foley_id,
          eventId: ev.id,
          mixInto: mixIntoBus,
        });
        written = mixed.written;
        if (mixed.activeSpan) foleySpans.push(mixed.activeSpan);
        peakSample = mixed.peakSample;
        renderedCount++;
      } else {
        skippedCount++;
      }
      traces.push({
        scene_id: scene.scene_id,
        index: idx,
        ...(ev.id ? { id: ev.id } : {}),
        ...(ev.foley_id ? { foley_id: ev.foley_id } : {}),
        preset: ev.preset,
        local_frame: localFrame,
        global_frame: globalFrame,
        start_sample: startSample,
        target_sample: startSample,
        duration_samples: written,
        ...(peakSample !== undefined
          ? {
              peak_sample: peakSample,
              peak_offset_ms: Number(formatFixed(((peakSample - startSample) / sampleRate) * 1000, 3)),
            }
          : {}),
        gain_db: gainDb,
        pan,
        pitch,
        seed,
        status: inRange ? 'rendered' : 'out_of_range',
      });
    }
  }

  const roomPreset = opts.room && opts.room !== 'dry' ? opts.room : undefined;
  if (roomPreset && foleySpans.length > 0) {
    applyRoomReverbInPlace(foleyBus, { preset: roomPreset, sampleRate, seed: opts.seed });
    const extended = extendSpansForRoom(foleySpans, totalSamples, sampleRate, roomPreset);
    foleySpans.length = 0;
    foleySpans.push(...extended);
  }

  let hasAmbience = false;
  let ambienceScope: 'project' | 'scene' | undefined;
  const targetAmbienceBus = ambienceBus ?? foleyBus;
  const targetAmbienceSpans = ambienceBus ? ambienceSpans : foleySpans;

  if (opts.ambience) {
    hasAmbience = true;
    ambienceScope = 'project';
    const seed = opts.ambience.seed ?? hashSeed(`${opts.seed ?? 0}:project:${opts.ambience.preset}`);
    const projTelemetry = opts.telemetry ?? stitchSceneTelemetry(sortedScenes, totalFrames);
    addAmbienceWindow(
      targetAmbienceBus,
      targetAmbienceSpans,
      opts.ambience,
      0,
      totalSamples,
      sampleRate,
      seed,
      projTelemetry,
      fps,
    );
  } else {
    for (const scene of sortedScenes) {
      if (!scene.ambience) continue;
      const sStart = Math.max(0, goRound((scene.start_frame / fps) * sampleRate));
      const sEnd = Math.min(totalSamples, goRound((scene.end_frame_exclusive / fps) * sampleRate));
      if (sEnd <= sStart) continue;
      hasAmbience = true;
      ambienceScope = 'scene';
      const seed =
        scene.ambience.seed ?? hashSeed(`${opts.seed ?? 0}:scene:${scene.scene_id}:${scene.ambience.preset}`);
      addAmbienceWindow(
        targetAmbienceBus,
        targetAmbienceSpans,
        scene.ambience,
        sStart,
        sEnd - sStart,
        sampleRate,
        seed,
        scene.telemetry,
        fps,
      );
    }
  }

  let foleyOut = finalizeBusToWav(foleyBus, foleySpans, sampleRate, ceilingDb, true);
  const measurer: FoleyLoudnessMeasurer | undefined =
    opts.measure_loudness ?? (opts.toolchain ? (wav) => opts.toolchain!.measureEbur128WavBuffer(wav) : undefined);
  if (opts.normalize_loudness && !measurer) {
    throw new Error('开启 normalize_loudness 时必须提供 toolchain 或 measure_loudness');
  }
  const loudnessEval = measurer
    ? processFoleyLoudness({
        bus: foleyBus,
        spans: foleySpans,
        sampleRate,
        ceilingDb,
        targetLufs: opts.target_lufs ?? DefaultFoleyTargetLUFS,
        toleranceLu: opts.loudness_tolerance_lu ?? DefaultFoleyLoudnessToleranceLU,
        normalize: Boolean(opts.normalize_loudness),
        measure: measurer,
        initialWav: foleyOut.wav,
        initialMetrics: foleyOut.metrics,
      })
    : undefined;
  if (loudnessEval) {
    foleyOut = { wav: loudnessEval.wav, metrics: loudnessEval.metrics };
  }
  const ambienceOut =
    ambienceBus && hasAmbience ? finalizeBusToWav(ambienceBus, ambienceSpans, sampleRate, ceilingDb, false) : undefined;

  const foleySha = sha256Hex(foleyOut.wav);
  const elapsedMs = Number(formatFixed(Math.max(0, performance.now() - startedAt), 2));

  const report: FoleyRenderReport = {
    schema: 1,
    fps,
    total_frames: totalFrames,
    sample_rate: sampleRate,
    total_samples: totalSamples,
    synth_elapsed_ms: elapsedMs,
    sha256: foleySha,
    true_peak_dbtp: foleyOut.metrics.true_peak_dbtp,
    dc_offset: foleyOut.metrics.dc_offset,
    foley_sha256: foleySha,
    foley_bytes: foleyOut.wav.length,
    foley_metrics: foleyOut.metrics,
    ...(loudnessEval
      ? {
          integrated_lufs: loudnessEval.loudness.integrated_lufs,
          lra_lu: loudnessEval.loudness.lra_lu,
          loudness_passed: loudnessEval.loudness.loudness_passed,
          target_lufs: loudnessEval.loudness.target_lufs,
          ...(loudnessEval.loudness.loudness_gain_applied_db !== undefined
            ? { loudness_gain_applied_db: loudnessEval.loudness.loudness_gain_applied_db }
            : {}),
        }
      : {}),
    ...(ambienceOut
      ? {
          ambience_sha256: sha256Hex(ambienceOut.wav),
          ambience_bytes: ambienceOut.wav.length,
          ambience_metrics: ambienceOut.metrics,
        }
      : {}),
    ...(ambienceScope ? { ambience_scope: ambienceScope } : {}),
    ...(roomPreset ? { room_preset: roomPreset } : {}),
    ...(swapTracker ? { foley_pack: finalizeEventSwapSummary(swapTracker, sampleRate) } : {}),
    event_count: traces.length,
    rendered_event_count: renderedCount,
    skipped_event_count: skippedCount,
    scenes: sceneSummaries,
    events: traces,
  };

  return { foleyWav: foleyOut.wav, ...(ambienceOut ? { ambienceWav: ambienceOut.wav } : {}), report };
}
