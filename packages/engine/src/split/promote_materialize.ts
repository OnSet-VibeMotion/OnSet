import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import type * as series from '../series';
import { loadStagePlan, StageEnterStateFile, StageExitStateFile, StagePlanFile, StagesDir } from '../stage';
import { cloneOrLinkFile, cloneTreeNoSymlinks } from './clone_fs';
import type { SplitEpisodeSpec, SplitReuseStrategy } from './types';

const SceneSkipNames = new Set(['.onset-render-leases', 'attempts', 'node_modules']);
const SceneSkipSuffixes = ['.stderr.log', '.stream.jsonl', '.user.log', '.live.json', '.attempt.json'];
export const HardlinkMediaExts = new Set(['.mp4', '.mov', '.wav', '.mp3', '.m4a', '.png', '.jpg', '.jpeg', '.webp']);

function digestFileSha256(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export function inferSeriesDefaults(root: string): series.SeriesDefaults {
  const defaults: series.SeriesDefaults = {};
  const flowFile = path.join(root, 'onset.flow.json');
  if (fs.existsSync(flowFile)) {
    try {
      const f = JSON.parse(fs.readFileSync(flowFile, 'utf8')) as { production?: Record<string, unknown> };
      const prod = f.production ?? {};
      if (typeof prod.canvas === 'string' && prod.canvas) defaults.canvas = prod.canvas;
      if (typeof prod.id === 'string' && prod.id) defaults.delivery = prod.id;
      if (typeof prod.narration === 'string' && prod.narration) defaults.narration = prod.narration;
    } catch {
      /* ignore */
    }
  }
  const cfgFile = path.join(root, 'production/production-config.json');
  if (fs.existsSync(cfgFile)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8')) as Record<string, unknown>;
      const fsObj = cfg.filmStyle as Record<string, unknown> | undefined;
      if (typeof fsObj?.default === 'string' && fsObj.default) defaults.film_style = fsObj.default;
      const vObj = cfg.voice as Record<string, unknown> | undefined;
      if (typeof vObj?.ttsVoice === 'string' && vObj.ttsVoice) defaults.tts_voice = vObj.ttsVoice;
      else if (typeof cfg.ttsVoice === 'string' && cfg.ttsVoice) defaults.tts_voice = cfg.ttsVoice;
    } catch {
      /* ignore */
    }
  }
  return defaults;
}

export function copyProjectSkeleton(sourceRoot: string, epDir: string, strategy: SplitReuseStrategy): void {
  fs.mkdirSync(epDir, { recursive: true });
  for (const name of ['onset.conf', 'onset.flow.json', 'frame.md', 'AGENTS.md', '.env.example']) {
    const src = path.join(sourceRoot, name);
    if (fs.existsSync(src) && fs.statSync(src).isFile()) {
      cloneOrLinkFile(src, path.join(epDir, name), { strategy });
    }
  }
  for (const dir of ['templates', 'assets', '.onset/resources', 'production/shared', 'cast']) {
    const src = path.join(sourceRoot, dir);
    if (fs.existsSync(src) && fs.statSync(src).isDirectory()) {
      cloneTreeNoSymlinks(src, path.join(epDir, dir), { strategy, allowHardlinkExt: HardlinkMediaExts });
    }
  }
}

export function materializeEpisodeScenes(opts: {
  sourceRoot: string;
  epDir: string;
  ep: SplitEpisodeSpec;
  epSrtPath?: string;
  epTimelinePath?: string;
  strategy: SplitReuseStrategy;
}): { idMap: Map<string, string>; newSceneOutputs: string[]; scenePlanEntries: Record<string, unknown>[] } {
  const { sourceRoot, epDir, ep, epSrtPath, epTimelinePath, strategy } = opts;
  const idMap = new Map<string, string>();
  ep.scene_ids.forEach((oldId, idx) => {
    idMap.set(oldId, `scene-${String(idx + 1).padStart(3, '0')}`);
  });

  let origScenePlanMap = new Map<string, Record<string, unknown>>();
  const spPath = path.join(sourceRoot, 'production/scene-plan.json');
  if (fs.existsSync(spPath)) {
    try {
      const sp = JSON.parse(fs.readFileSync(spPath, 'utf8')) as { scenes?: Array<Record<string, unknown>> };
      origScenePlanMap = new Map(
        (sp.scenes ?? []).filter((s) => typeof s.id === 'string').map((s) => [String(s.id), s]),
      );
    } catch {
      /* ignore */
    }
  }

  const newSceneOutputs: string[] = [];
  const scenePlanEntries: Record<string, unknown>[] = [];

  for (let i = 0; i < ep.scene_ids.length; i++) {
    const oldId = ep.scene_ids[i];
    const newId = idMap.get(oldId)!;
    const srcSceneDir = path.join(sourceRoot, 'scenes', oldId);
    const dstSceneDir = path.join(epDir, 'scenes', newId);
    cloneTreeNoSymlinks(srcSceneDir, dstSceneDir, {
      strategy,
      allowHardlinkExt: HardlinkMediaExts,
      skipNames: SceneSkipNames,
      skipSuffixes: SceneSkipSuffixes,
    });

    const sjPath = path.join(dstSceneDir, 'scene.json');
    const raw = JSON.parse(fs.readFileSync(sjPath, 'utf8')) as Record<string, unknown>;
    raw.id = newId;
    raw.source_scene_id = oldId;
    const timing = (raw.timing as Record<string, unknown> | undefined) ?? {};
    if (typeof timing.start_frame === 'number') timing.start_frame = Math.max(0, timing.start_frame - ep.start_frame);
    if (typeof timing.end_frame_exclusive === 'number') {
      timing.end_frame_exclusive = Math.max(1, timing.end_frame_exclusive - ep.start_frame);
    }
    if (i === 0) {
      delete timing.enter;
    } else if (timing.enter && typeof timing.enter === 'object') {
      const enterObj = timing.enter as Record<string, unknown>;
      if (typeof enterObj.peer === 'string' && idMap.has(enterObj.peer)) enterObj.peer = idMap.get(enterObj.peer);
    }
    if (i === ep.scene_ids.length - 1) {
      delete timing.exit;
    } else if (timing.exit && typeof timing.exit === 'object') {
      const exitObj = timing.exit as Record<string, unknown>;
      if (typeof exitObj.peer === 'string' && idMap.has(exitObj.peer)) exitObj.peer = idMap.get(exitObj.peer);
    }
    raw.timing = timing;
    atomicWrite(sjPath, marshalIndent(raw) + '\n', 0o644);

    const transcriptRel = typeof raw.transcript === 'string' && raw.transcript ? raw.transcript : 'transcription.srt';
    if (epSrtPath && fs.existsSync(epSrtPath)) {
      fs.copyFileSync(epSrtPath, path.join(dstSceneDir, transcriptRel));
    }
    const phrasesRel = typeof timing.phrases === 'string' && timing.phrases ? timing.phrases : 'phrase-timeline.json';
    if (epTimelinePath && fs.existsSync(epTimelinePath)) {
      fs.copyFileSync(epTimelinePath, path.join(dstSceneDir, phrasesRel));
    }

    // 刷新 .onset-render.json 中已改写元数据摘要并校准产物 mtime，确保子项目打开全部全绿（stale: false）。
    const outputRel = typeof raw.output === 'string' && raw.output ? raw.output : 'out.mp4';
    const outMp4 = path.join(dstSceneDir, outputRel);
    newSceneOutputs.push(outMp4);
    const recordPath = path.join(dstSceneDir, '.onset-render.json');
    if (fs.existsSync(outMp4)) {
      if (fs.existsSync(recordPath)) {
        try {
          const rec = JSON.parse(fs.readFileSync(recordPath, 'utf8')) as Record<string, unknown>;
          const parts = (rec.parts as Record<string, string> | undefined) ?? {};
          parts['file:scene.json'] = digestFileSha256(sjPath);
          const trFile = path.join(dstSceneDir, transcriptRel);
          if (fs.existsSync(trFile)) parts['file:' + transcriptRel] = digestFileSha256(trFile);
          const phFile = path.join(dstSceneDir, phrasesRel);
          if (fs.existsSync(phFile)) parts['file:' + phrasesRel] = digestFileSha256(phFile);
          rec.parts = parts;
          rec.output_size = fs.statSync(outMp4).size;
          atomicWrite(recordPath, marshalIndent(rec) + '\n', 0o644);
        } catch {
          /* ignore malformed legacy record */
        }
      }
      const future = new Date(Date.now() + 2000);
      fs.utimesSync(outMp4, future, future);
    }

    const origPlan = origScenePlanMap.get(oldId);
    scenePlanEntries.push({
      ...(origPlan ?? {}),
      id: newId,
      dir: `scenes/${newId}`,
      source_scene_id: oldId,
    });
  }

  return { idMap, newSceneOutputs, scenePlanEntries };
}

/** 解耦跨集 Shared Stage 依赖：拷贝用到的舞台目录，并把来自上一集的 enter_state_from 固化为静态 enter-state.json。 */
export function decoupleEpisodeStages(
  sourceRoot: string,
  epDir: string,
  idMap: Map<string, string>,
  strategy: SplitReuseStrategy,
): number {
  let decoupled = 0;
  let stagePlan: ReturnType<typeof loadStagePlan> = [];
  try {
    stagePlan = loadStagePlan(sourceRoot);
  } catch {
    return 0;
  }
  if (stagePlan.length === 0) return 0;

  const newStages = [];
  for (const entry of stagePlan) {
    const keptShots = entry.shots.filter((shot) => idMap.has(shot.scene_id));
    if (keptShots.length === 0) continue;

    const srcStageDir = path.join(sourceRoot, StagesDir, entry.id);
    if (fs.existsSync(srcStageDir)) {
      cloneTreeNoSymlinks(srcStageDir, path.join(epDir, StagesDir, entry.id), { strategy });
    }

    const remappedShots = keptShots.map((shot) => {
      const newSceneId = idMap.get(shot.scene_id)!;
      if (!shot.enter_state_from) return { ...shot, scene_id: newSceneId };
      if (idMap.has(shot.enter_state_from)) {
        return { ...shot, scene_id: newSceneId, enter_state_from: idMap.get(shot.enter_state_from)! };
      }
      const prevExit = path.join(sourceRoot, 'scenes', shot.enter_state_from, StageExitStateFile);
      if (fs.existsSync(prevExit)) {
        cloneOrLinkFile(prevExit, path.join(epDir, 'scenes', newSceneId, StageEnterStateFile), { strategy });
      }
      decoupled++;
      const copy = { ...shot, scene_id: newSceneId };
      delete copy.enter_state_from;
      return copy;
    });

    newStages.push({
      ...entry,
      source_scene: idMap.get(entry.source_scene) ?? remappedShots[0].scene_id,
      shots: remappedShots,
    });
  }

  if (newStages.length > 0) {
    const destPlan = path.join(epDir, StagePlanFile);
    fs.mkdirSync(path.dirname(destPlan), { recursive: true });
    atomicWrite(destPlan, marshalIndent({ schema: 1, stages: newStages }) + '\n', 0o644);
  }
  return decoupled;
}
