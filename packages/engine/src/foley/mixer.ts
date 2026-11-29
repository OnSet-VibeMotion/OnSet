/**
 * 全片多镜程序化离线拟音预混引擎。
 *
 * 将各镜 `sfx-events.json` 的局部帧/时间按 `scene.timing.start_frame` 精确换算到全片采样点
 * `goRound((globalFrame / fps) * 48000)`，应用等功率立体声声像（constant-power pan）累加到单条
 * 48kHz 16-bit 立体声总线，经软饱和 `tanh(x * 0.85) / 0.85` 防叠加削波、保留静音区间的去直流、
 * Hann 淡入淡出与 4× 加窗 Sinc 真峰值限幅（≤ -1.5 dBTP），产出 `foley-bed.wav`（及可选独立 `ambience-bed.wav`）。
 */
import crypto from 'node:crypto';
import {
  applyFadeEnvelope,
  BaseSfxSampleRate,
  BaseSfxTargetTruePeakDB,
  encodeWavPcm16,
  estimateTruePeakLinear,
  measurePcm16Metrics,
  normalizeToTruePeakCeiling,
  removeDcOffset,
  type SfxAudioMetrics,
} from '../baseassets/sfx';
import { frameOf } from '../frames';
import { goRound } from '../gofmt';
import { compareBytes } from '../gojson';
import { renderAmbienceBed } from './ambience';
import { renderPaperPreset } from './presets_paper';
import { renderUiPreset, type StereoBuffer } from './presets_ui';
import {
  type FoleyPresetId,
  isPaperPreset,
  isUiPreset,
  type SfxAmbienceConfig,
  type SfxEvent,
  ZzfxPresetId,
} from './schema';
import { hashSeed, synthesizeZzfx } from './zzfx';

export interface SceneFoleyInput {
  scene_id: string;
  start_frame: number;
  end_frame_exclusive: number;
  events: readonly SfxEvent[];
  ambience?: SfxAmbienceConfig;
}

export interface RenderFoleyBedOptions {
  fps: number;
  total_frames: number;
  scenes: readonly SceneFoleyInput[];
  ambience?: SfxAmbienceConfig;
  separate_ambience?: boolean;
  sample_rate?: number;
  true_peak_ceiling_db?: number;
  seed?: number;
}

export interface FoleyEventTrace {
  scene_id: string;
  index: number;
  id?: string;
  preset: FoleyPresetId;
  local_frame: number;
  global_frame: number;
  start_sample: number;
  duration_samples: number;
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
  foley_sha256: string;
  foley_bytes: number;
  foley_metrics: SfxAudioMetrics;
  ambience_sha256?: string;
  ambience_bytes?: number;
  ambience_metrics?: SfxAudioMetrics;
  ambience_scope?: 'project' | 'scene';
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

type SampleSpan = [start: number, end: number];

const MaxWavStereoSamples = Math.floor((0xffffffff - 36) / 4);
const sha256Hex = (buf: Uint8Array): string => crypto.createHash('sha256').update(buf).digest('hex');

/** 合并重叠/相邻的活跃采样区间，仅对有声音的区间去直流，严格保留事件之外的零静音样本。 */
function removeDcOnActiveSpans(bus: StereoBuffer, spans: readonly SampleSpan[], sampleRate: number): void {
  if (spans.length === 0) return;
  const sorted = [...spans].sort((a, b) => a[0] - b[0]);
  const merged: SampleSpan[] = [sorted[0].slice() as SampleSpan];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    if (sorted[i][0] <= prev[1]) prev[1] = Math.max(prev[1], sorted[i][1]);
    else merged.push([sorted[i][0], sorted[i][1]]);
  }
  const edge = Math.max(2, goRound(sampleRate * 0.001));
  for (const [start, end] of merged) {
    if (end <= start) continue;
    const sub: StereoBuffer = [bus[0].subarray(start, end), bus[1].subarray(start, end)];
    removeDcOffset(sub);
    const f = Math.min(edge, Math.floor((end - start) / 2));
    if (f >= 2) applyFadeEnvelope(sub, f, f);
  }
}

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

/** 按 M/S 等功率声像将立体声片段叠加到目标总线指定采样偏移处。 */
function mixIntoBus(
  bus: StereoBuffer,
  clip: StereoBuffer,
  startSample: number,
  gainLinear: number,
  pan: number,
  sampleRate: number,
): number {
  const totalSamples = bus[0].length;
  if (startSample >= totalSamples || clip[0].length === 0) return 0;
  const endSample = Math.min(totalSamples, startSample + clip[0].length);
  const count = endSample - startSample;
  if (count <= 0) return 0;

  const clampedPan = Math.max(-1, Math.min(1, pan));
  const p = (clampedPan + 1) * 0.5;
  const gL = Math.cos(p * Math.PI * 0.5) * Math.SQRT2;
  const gR = Math.sin(p * Math.PI * 0.5) * Math.SQRT2;
  const width = 1 - Math.abs(clampedPan);
  const truncated = endSample === totalSamples && startSample + clip[0].length > totalSamples;
  const tailFade = truncated ? Math.min(count, Math.max(2, goRound(sampleRate * 0.004))) : 0;

  const [busL, busR] = bus;
  const [clipL, clipR] = clip;
  for (let i = 0; i < count; i++) {
    let fade = 1;
    if (tailFade > 0 && i >= count - tailFade) {
      fade = 0.5 * (1 - Math.cos((Math.PI * (count - 1 - i)) / Math.max(1, tailFade - 1)));
    }
    const mid = (clipL[i] + clipR[i]) * 0.5;
    const side = (clipL[i] - clipR[i]) * 0.5 * width;
    const g = gainLinear * fade;
    busL[startSample + i] += (mid * gL + side) * g;
    busR[startSample + i] += (mid * gR - side) * g;
  }
  return count;
}

function addAmbienceWindow(
  bus: StereoBuffer,
  spans: SampleSpan[],
  cfg: SfxAmbienceConfig,
  start: number,
  length: number,
  sampleRate: number,
  seed: number,
): void {
  if (length <= 0) return;
  const amb = renderAmbienceBed({
    preset: cfg.preset,
    totalSamples: length,
    sampleRate,
    seed,
    gainDb: cfg.gain_db,
    fadeInSeconds: cfg.fade_in_s,
    fadeOutSeconds: cfg.fade_out_s,
  });
  for (let i = 0; i < length; i++) {
    bus[0][start + i] += amb[0][i];
    bus[1][start + i] += amb[1][i];
  }
  spans.push([start, start + length]);
}

/** 软饱和总线保护、活跃区间去直流、Hann 首尾淡变与 4× Sinc 真峰值限幅，编码为 48kHz 16-bit PCM WAV。 */
function finalizeBusToWav(
  bus: StereoBuffer,
  spans: readonly SampleSpan[],
  sampleRate: number,
  ceilingDb: number,
  applySoftSaturation: boolean,
): { wav: Buffer; metrics: SfxAudioMetrics } {
  const n = bus[0].length;
  if (applySoftSaturation) {
    const drive = 0.85;
    const invDrive = 1 / drive;
    for (const ch of bus) {
      for (let i = 0; i < n; i++) ch[i] = Math.tanh(ch[i] * drive) * invDrive;
    }
  }
  removeDcOnActiveSpans(bus, spans, sampleRate);
  const fadeSamples = Math.min(Math.floor(n / 2), Math.max(2, goRound(sampleRate * 0.005)));
  applyFadeEnvelope(bus, fadeSamples, fadeSamples);

  const effectiveCeilingDb = ceilingDb - 0.02;
  if (estimateTruePeakLinear(bus) > 10 ** (effectiveCeilingDb / 20)) {
    normalizeToTruePeakCeiling(bus, effectiveCeilingDb);
  }
  const wav = encodeWavPcm16(bus, sampleRate);
  return { wav, metrics: measurePcm16Metrics(wav) };
}

/** 将全片多镜 sfx-events 与可选氛围音床离线合成为确定性 48kHz 16-bit 立体声 WAV 与报告。 */
export function renderFoleyBed(opts: RenderFoleyBedOptions): RenderFoleyBedResult {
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
  const separateAmbience = Boolean(opts.separate_ambience);
  const ambienceBus: StereoBuffer | undefined = separateAmbience
    ? [new Float64Array(totalSamples), new Float64Array(totalSamples)]
    : undefined;
  const ambienceSpans: SampleSpan[] = [];

  const sortedScenes = [...opts.scenes].sort((a, b) =>
    a.start_frame !== b.start_frame ? a.start_frame - b.start_frame : compareBytes(a.scene_id, b.scene_id),
  );

  const traces: FoleyEventTrace[] = [];
  const sceneSummaries: FoleySceneSummary[] = [];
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
      if (inRange) {
        const clip = synthesizeFoleyEvent(ev, sampleRate, seed);
        written = mixIntoBus(foleyBus, clip, startSample, 10 ** (gainDb / 20), pan, sampleRate);
        if (written > 0) foleySpans.push([startSample, startSample + written]);
        renderedCount++;
      } else {
        skippedCount++;
      }
      traces.push({
        scene_id: scene.scene_id,
        index: idx,
        ...(ev.id ? { id: ev.id } : {}),
        preset: ev.preset,
        local_frame: localFrame,
        global_frame: globalFrame,
        start_sample: startSample,
        duration_samples: written,
        gain_db: gainDb,
        pan,
        pitch,
        seed,
        status: inRange ? 'rendered' : 'out_of_range',
      });
    }
  }

  let hasAmbience = false;
  let ambienceScope: 'project' | 'scene' | undefined;
  const targetAmbienceBus = ambienceBus ?? foleyBus;
  const targetAmbienceSpans = ambienceBus ? ambienceSpans : foleySpans;

  if (opts.ambience) {
    hasAmbience = true;
    ambienceScope = 'project';
    const seed = opts.ambience.seed ?? hashSeed(`${opts.seed ?? 0}:project:${opts.ambience.preset}`);
    addAmbienceWindow(targetAmbienceBus, targetAmbienceSpans, opts.ambience, 0, totalSamples, sampleRate, seed);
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
      );
    }
  }

  const foleyOut = finalizeBusToWav(foleyBus, foleySpans, sampleRate, ceilingDb, true);
  const ambienceOut =
    ambienceBus && hasAmbience ? finalizeBusToWav(ambienceBus, ambienceSpans, sampleRate, ceilingDb, false) : undefined;

  const report: FoleyRenderReport = {
    schema: 1,
    fps,
    total_frames: totalFrames,
    sample_rate: sampleRate,
    total_samples: totalSamples,
    foley_sha256: sha256Hex(foleyOut.wav),
    foley_bytes: foleyOut.wav.length,
    foley_metrics: foleyOut.metrics,
    ...(ambienceOut
      ? {
          ambience_sha256: sha256Hex(ambienceOut.wav),
          ambience_bytes: ambienceOut.wav.length,
          ambience_metrics: ambienceOut.metrics,
        }
      : {}),
    ...(ambienceScope ? { ambience_scope: ambienceScope } : {}),
    event_count: traces.length,
    rendered_event_count: renderedCount,
    skipped_event_count: skippedCount,
    scenes: sceneSummaries,
    events: traces,
  };

  return { foleyWav: foleyOut.wav, ...(ambienceOut ? { ambienceWav: ambienceOut.wav } : {}), report };
}
