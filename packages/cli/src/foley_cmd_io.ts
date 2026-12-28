/**
 * sfx_render_events 的项目路径校验、分镜时序读取与 cue-sheet.json 写入辅助。
 */
import fs from 'node:fs';
import path from 'node:path';
import { measurePcm16Metrics } from '@onset/engine/baseassets';
import {
  type FoleyRenderReport,
  loadFoleyPack,
  type RenderFoleyBedResult,
  replaceFoleyEventsEnergyMatched,
} from '@onset/engine/foley';
import { atomicWrite } from '@onset/engine/fsutil';
import { marshalIndent } from '@onset/engine/gojson';
import type { LaunchCuesSummary } from '@onset/engine/launch';
import { MixOutputs } from '@onset/engine/mediaprobe';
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

/** 可选加载本地 CC0 foley pack，按各事件区间声道能量等比替换为真实干声并回写报告指标。 */
export function applyFoleyPackSwap(
  packPath: string,
  rendered: RenderFoleyBedResult,
): {
  wav: Buffer;
  report: FoleyRenderReport & { foley_pack?: Record<string, unknown> };
  summary: Record<string, unknown>;
} {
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
  const packMeta = {
    manifest_path: pack.manifest_path,
    manifest_sha256: pack.manifest_sha256,
    replaced_count: replaced.replaced_count,
    control_sha256: replaced.control_sha256,
    output_sha256: replaced.sha256,
    edits: replaced.edits,
    comparison: replaced.comparison,
  };
  return {
    wav: replaced.wav,
    report: {
      ...rendered.report,
      sha256: replaced.sha256,
      foley_sha256: replaced.sha256,
      foley_bytes: replaced.wav.length,
      foley_metrics: metrics,
      true_peak_dbtp: metrics.true_peak_dbtp,
      dc_offset: metrics.dc_offset,
      foley_pack: packMeta,
    },
    summary: packMeta,
  };
}
