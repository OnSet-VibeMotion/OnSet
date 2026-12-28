/**
 * sfx_render_events 的项目路径校验、分镜时序读取与 cue-sheet.json 写入辅助。
 */
import fs from 'node:fs';
import path from 'node:path';
import { BaseSfxTargetTruePeakDB, measurePcm16Metrics } from '@onset/engine/baseassets';
import {
  DefaultFoleyLoudnessToleranceLU,
  DefaultFoleyTargetLUFS,
  type FoleyLoudnessMeasurer,
  type FoleyRenderReport,
  loadFoleyPack,
  parsePcm16Wav,
  type RenderFoleyBedResult,
  replaceFoleyEventsEnergyMatched,
} from '@onset/engine/foley';
import { atomicWrite } from '@onset/engine/fsutil';
import { formatFixed } from '@onset/engine/gofmt';
import { marshalIndent } from '@onset/engine/gojson';
import type { LaunchCuesSummary } from '@onset/engine/launch';
import { MixOutputs, SilenceFloorDB } from '@onset/engine/mediaprobe';
import { rejectSymlinkPath } from '@onset/engine/project';
import { contained } from '@onset/engine/scene';
import { asObject, expectFrame } from './audio_mix_cues';
import { ParamError } from './ops/op';

export interface SceneTimingInfo {
  id: string;
  startFrame: number;
  endFrameExclusive: number;
}

export const ReservedMixOutputs = new Set<string>(
  [...MixOutputs, 'machine-qc.json'].map((name) => `production/audio/${name}`),
);

function projectRelPath(root: string, target: string): string {
  return path.relative(root, target).split(path.sep).join('/');
}

export function resolveProjectFile(root: string, rel: string, label: string): { abs: string; rel: string } {
  const abs = contained(root, rel, label);
  const normalizedRel = projectRelPath(root, abs);
  if (normalizedRel.split('/').some((seg) => seg.startsWith('.'))) {
    throw new ParamError(`${label} 不能包含隐藏路径段：${rel}`);
  }
  rejectSymlinkPath(root, abs);
  return { abs, rel: normalizedRel };
}

export function readSceneTimingInfo(
  root: string,
  sceneDir: string,
  fallbackId: string,
  projectFps: number,
  launchCues: LaunchCuesSummary | null,
): SceneTimingInfo {
  const sceneJsonPath = path.join(sceneDir, 'scene.json');
  if (!fs.existsSync(sceneJsonPath)) throw new Error(`镜头目录缺少 scene.json：${sceneDir}`);
  rejectSymlinkPath(root, sceneJsonPath);
  const raw = asObject(JSON.parse(fs.readFileSync(sceneJsonPath, 'utf8')), `${fallbackId}/scene.json`);
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : fallbackId;
  if (!raw.timing || typeof raw.timing !== 'object' || Array.isArray(raw.timing)) {
    const launchHit = launchCues?.scenes.find((s) => s.id === id);
    if (launchCues && launchHit) {
      if (launchCues.fps !== projectFps) {
        throw new Error(`production/launch/cues.json 的 fps（${launchCues.fps}）与项目画幅（${projectFps}）不一致`);
      }
      return { id, startFrame: launchHit.start_frame, endFrameExclusive: launchHit.end_frame_exclusive };
    }
    throw new Error(`镜头 ${id} 的 scene.json 缺少 timing 块（请先运行 scene_cues 或 launch_cues）`);
  }
  const timing = raw.timing as Record<string, unknown>;
  if (typeof timing.fps !== 'number' || timing.fps !== projectFps) {
    throw new Error(`镜头 ${id} 的 timing.fps（${String(timing.fps)}）与项目画幅（${projectFps}）不一致`);
  }
  const startFrame = expectFrame(timing.start_frame, `${id}.timing.start_frame`);
  const endFrameExclusive = expectFrame(timing.end_frame_exclusive, `${id}.timing.end_frame_exclusive`, startFrame + 1);
  return { id, startFrame, endFrameExclusive };
}

export function resolveTotalFrames(
  root: string,
  fps: number,
  explicitFrames: number | undefined,
  maxSceneEnd: number,
  launchCues: LaunchCuesSummary | null,
): number {
  if (explicitFrames !== undefined) return expectFrame(explicitFrames, 'total_frames', 1);
  const reportPath = path.join(root, 'production/timing-report.json');
  if (fs.existsSync(reportPath)) {
    rejectSymlinkPath(root, reportPath);
    const report = asObject(JSON.parse(fs.readFileSync(reportPath, 'utf8')), 'production/timing-report.json');
    if (report.fps !== fps) {
      throw new Error(`production/timing-report.json 的 fps（${String(report.fps)}）与项目画幅（${fps}）不一致`);
    }
    return expectFrame(report.total_frames, 'timing-report.total_frames', 1);
  }
  if (launchCues && launchCues.fps === fps) return expectFrame(launchCues.total_frames, 'launch-cues.total_frames', 1);
  if (maxSceneEnd > 0) return maxSceneEnd;
  throw new ParamError('无法确定节目总帧数：请先生成 production/timing-report.json 或显式传入 total_frames');
}

export function upsertBedCue(
  sheetPath: string,
  entries: readonly { id: string; asset: string; durationFrames: number; gainDb: number }[],
  removeIds: readonly string[] = [],
): void {
  let sheet: Record<string, unknown> = { schema: 1, cues: [] };
  if (fs.existsSync(sheetPath)) {
    if (!fs.statSync(sheetPath).isFile()) throw new Error(`cue sheet 目标必须是普通文件：${sheetPath}`);
    const loaded = asObject(JSON.parse(fs.readFileSync(sheetPath, 'utf8')), 'cue-sheet.json');
    if (loaded.schema !== 1 || !Array.isArray(loaded.cues)) {
      throw new Error('现有 cue-sheet.json 需要 schema: 1 和 cues 数组');
    }
    sheet = { ...loaded, cues: [...loaded.cues] };
  }
  const removeSet = new Set(removeIds);
  const cues = (sheet.cues as Record<string, unknown>[]).filter(
    (item) => !(item && typeof item === 'object' && typeof item.id === 'string' && removeSet.has(item.id)),
  );
  for (const entry of entries) {
    const nextCue: Record<string, unknown> = {
      id: entry.id,
      kind: 'sfx',
      asset: entry.asset,
      bed: true,
      start_frame: 0,
      duration_frames: entry.durationFrames,
      gain_db: entry.gainDb,
    };
    const idx = cues.findIndex(
      (item) => item && typeof item === 'object' && (item.asset === entry.asset || item.id === entry.id),
    );
    if (idx >= 0) cues[idx] = nextCue;
    else cues.push(nextCue);
  }
  sheet.cues = cues;
  fs.mkdirSync(path.dirname(sheetPath), { recursive: true });
  atomicWrite(sheetPath, `${marshalIndent(sheet, '  ', false)}\n`, 0o644);
}

/** 可选加载本地 CC0 foley pack，按各事件区间声道能量等比替换为真实干声，重建事件轨迹、校验真峰并刷新或移除旧响度。 */
export function applyFoleyPackSwap(
  packPath: string,
  rendered: RenderFoleyBedResult,
  options: {
    ceilingDb?: number;
    measureLoudness?: FoleyLoudnessMeasurer;
    targetLufs?: number;
    toleranceLu?: number;
  } = {},
): {
  wav: Buffer;
  report: FoleyRenderReport;
  summary: Record<string, unknown>;
} {
  const ceilingDb = options.ceilingDb ?? BaseSfxTargetTruePeakDB;
  const pack = loadFoleyPack(packPath);
  const active = rendered.report.events
    .filter((ev) => ev.status === 'rendered')
    .sort((a, b) => a.start_sample - b.start_sample);
  const swapEvents = active.map((ev) => {
    const chosen = ev.foley_id ?? (ev.id && pack.items.has(ev.id) ? ev.id : null);
    return { start_sample: ev.start_sample, foley_id: chosen, event_id: ev.id };
  });
  const replaced = replaceFoleyEventsEnergyMatched(rendered.foleyWav, swapEvents, pack);
  const metrics = measurePcm16Metrics(replaced.wav);
  if (metrics.true_peak_dbtp > ceilingDb + 0.01) {
    throw new Error(
      `foley pack 替换后真峰超标：${formatFixed(metrics.true_peak_dbtp, 2)} dBTP > ${formatFixed(ceilingDb, 2)} dBTP`,
    );
  }
  const parsed = parsePcm16Wav(replaced.wav, 'foley-swapped');
  const chL = parsed.channel_data[0]!;
  const chR = parsed.channels >= 2 ? parsed.channel_data[1]! : chL;
  const editByKey = new Map<string, (typeof replaced.edits)[number]>();
  for (const edit of replaced.edits) {
    editByKey.set(`${edit.start_sample}:${edit.event_id ?? ''}:${edit.id}`, edit);
  }
  const updatedEvents = rendered.report.events.map((ev) => {
    const chosen = ev.foley_id ?? (ev.id && pack.items.has(ev.id) ? ev.id : null);
    const edit = chosen ? editByKey.get(`${ev.start_sample}:${ev.id ?? ''}:${chosen}`) : undefined;
    if (!edit || ev.status !== 'rendered') return ev;
    const stop = Math.min(parsed.frames, edit.start_sample + edit.clip_samples);
    let maxMag = 0;
    let peakSample: number | undefined;
    for (let i = edit.start_sample; i < stop; i++) {
      const mag = Math.max(Math.abs(chL[i]!), Math.abs(chR[i]!));
      if (mag > maxMag) {
        maxMag = mag;
        peakSample = i;
      }
    }
    const next = { ...ev, duration_samples: edit.clip_samples };
    if (peakSample !== undefined) {
      next.peak_sample = peakSample;
      next.peak_offset_ms = Number(formatFixed(((peakSample - ev.start_sample) / parsed.sample_rate) * 1000, 3));
    } else {
      delete next.peak_sample;
      delete next.peak_offset_ms;
    }
    return next;
  });
  const packMeta = {
    manifest_path: pack.manifest_path,
    manifest_sha256: pack.manifest_sha256,
    replaced_count: replaced.replaced_count,
    control_sha256: replaced.control_sha256,
    output_sha256: replaced.sha256,
    edits: replaced.edits,
    comparison: replaced.comparison,
  };
  const {
    integrated_lufs: _oldI,
    lra_lu: _oldLra,
    loudness_passed: _oldPassed,
    target_lufs: _oldTarget,
    loudness_gain_applied_db: _oldGain,
    ...baseReport
  } = rendered.report;
  const loudnessFields: Partial<FoleyRenderReport> = {};
  if (options.measureLoudness) {
    const measured = options.measureLoudness(replaced.wav);
    const targetLufs = options.targetLufs ?? rendered.report.target_lufs ?? DefaultFoleyTargetLUFS;
    const toleranceLu = options.toleranceLu ?? DefaultFoleyLoudnessToleranceLU;
    const lufsOk =
      Number.isFinite(measured.integrated_lufs) &&
      measured.integrated_lufs > SilenceFloorDB + 1 &&
      Math.abs(measured.integrated_lufs - targetLufs) <= toleranceLu;
    const tpOk = measured.true_peak_dbtp <= ceilingDb + 0.01 && metrics.true_peak_dbtp <= ceilingDb + 0.01;
    loudnessFields.integrated_lufs = Number(formatFixed(measured.integrated_lufs, 2));
    loudnessFields.lra_lu = Number(formatFixed(measured.lra_lu, 2));
    loudnessFields.target_lufs = Number(formatFixed(targetLufs, 2));
    loudnessFields.loudness_passed = lufsOk && tpOk;
  }
  return {
    wav: replaced.wav,
    report: {
      ...baseReport,
      ...loudnessFields,
      sha256: replaced.sha256,
      foley_sha256: replaced.sha256,
      foley_bytes: replaced.wav.length,
      foley_metrics: metrics,
      true_peak_dbtp: metrics.true_peak_dbtp,
      dc_offset: metrics.dc_offset,
      events: updatedEvents,
      foley_pack: packMeta,
    },
    summary: packMeta,
  };
}
