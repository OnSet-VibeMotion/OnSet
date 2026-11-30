import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { envMap } from '../envutil';
import { atomicWrite } from '../fsutil';
import { goTrimSpace } from '../gofmt';
import { marshalIndent } from '../gojson';
import { mixProgram, newToolchain } from '../mediaprobe';
import { audioTargetsOf } from '../scene';
import * as series from '../series';
import { analyzeSplitCandidates } from './analyze';
import { sliceEpisodeAudioAndTiming } from './audio_slice';
import { cloneOrLinkFile } from './clone_fs';
import { type RawCueSheet, remapCueSheetForEpisode, resolveEpisodeMixCues } from './cues_remap';
import {
  copyProjectSkeleton,
  decoupleEpisodeStages,
  inferSeriesDefaults,
  materializeEpisodeScenes,
} from './promote_materialize';
import {
  defaultSplitOptions,
  type SplitAnalysis,
  type SplitPlan,
  type SplitPromoteEpisodeResult,
  type SplitPromoteResult,
  type SplitReuseStrategy,
  validateSplitPlan,
} from './types';
import { assembleEpisodeVideo } from './video_assemble';

export interface PromoteSplitOptions {
  plan?: SplitPlan;
  seriesId?: string;
  seriesName?: string;
  parentDir?: string;
  seriesRoot?: string;
  overwrite?: boolean;
  buildFinal?: boolean;
  env?: Record<string, string>;
  signal?: AbortSignal;
  progress?: (message: string, ratio: number) => void;
}

/**
 * 形态 B · 一键升格为原生 Series 多集子项目（Promote to Series Episodes）：
 * - 原长视频项目 100% 保持原样只读留档（作「完整合订本」），绝不修改或绑入专栏期号；
 * - 新建或复用专栏，派生 EP01..EP0N 独立 OnSet 子项目（APFS clone/硬链零重渲、0 symlink、全绿 stale:false、自动解耦 Shared Stage）。
 */
export async function promoteSplitToSeries(
  projectRoot: string,
  opts: PromoteSplitOptions = {},
): Promise<SplitPromoteResult> {
  const startedAt = Date.now();
  const root = fs.realpathSync(projectRoot);
  const env = opts.env ?? envMap();
  const analysis: SplitAnalysis = analyzeSplitCandidates(root);
  const plan: SplitPlan = {
    ...(opts.plan ?? analysis.saved_plan ?? analysis.default_plan),
    options: defaultSplitOptions((opts.plan ?? analysis.saved_plan ?? analysis.default_plan).options),
  };
  validateSplitPlan(plan, analysis);

  const seriesRoot = opts.seriesRoot || series.defaultDir(env);
  const parentDir = path.resolve(opts.parentDir || path.dirname(root));
  const seriesName = goTrimSpace(opts.seriesName ?? '') || analysis.project_title;
  const strategy: SplitReuseStrategy = plan.options.reuse_strategy ?? 'clone_or_hardlink';

  let seriesCfg = opts.seriesId ? series.getSeries(seriesRoot, opts.seriesId) : null;
  let seriesCreated = false;
  if (!seriesCfg) {
    seriesCfg = series.createSeries(seriesRoot, {
      id: opts.seriesId || undefined,
      name: seriesName,
      description: `由长视频「${analysis.project_title}」无损拆分升格的 ${plan.episodes.length} 集专栏`,
      parent_dir: parentDir,
      defaults: inferSeriesDefaults(root),
    });
    seriesCreated = true;
  }

  const toolchain = newToolchain(env);
  const cueSheetPath = path.join(root, 'production/audio/cue-sheet.json');
  const sourceSheet: RawCueSheet | null = fs.existsSync(cueSheetPath)
    ? (JSON.parse(fs.readFileSync(cueSheetPath, 'utf8')) as RawCueSheet)
    : null;
  const targets = audioTargetsOf(root, 'frame.md');
  const sceneMap = new Map(analysis.scenes.map((s) => [s.id, s]));
  const totalEps = plan.episodes.length;
  const results: SplitPromoteEpisodeResult[] = [];
  const workBase = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-split-promote-'));

  try {
    for (let i = 0; i < totalEps; i++) {
      opts.signal?.throwIfAborted();
      const ep = plan.episodes[i];
      const isFirst = i === 0;
      const isLast = i === totalEps - 1;
      const nextEp = !isLast ? { episode: plan.episodes[i + 1].episode, title: plan.episodes[i + 1].title } : undefined;
      opts.progress?.(`正在升格第 ${ep.episode}/${totalEps} 集子项目：${ep.title}`, (i + 0.1) / totalEps);

      const folderName = series.formatEpisodeName(seriesCfg.naming_pattern, ep.episode, ep.title);
      const epDir = path.join(parentDir, folderName);
      if (path.resolve(epDir) === root) throw new Error(`子项目目录不能与原项目相同：${epDir}`);
      if (fs.existsSync(epDir) && fs.readdirSync(epDir).length > 0) {
        if (!opts.overwrite) throw new Error(`目标子项目目录已存在且非空：${epDir}（确认覆盖请传 overwrite: true）`);
        fs.rmSync(epDir, { recursive: true, force: true });
      }

      copyProjectSkeleton(root, epDir, strategy);
      const prodDir = path.join(epDir, 'production');
      const audioDir = path.join(prodDir, 'audio');
      fs.mkdirSync(audioDir, { recursive: true });

      const baseFrames = ep.end_frame_exclusive - ep.start_frame;
      const closingHold = !isLast ? Math.max(0, Math.round(plan.options.closing_hold_frames)) : 0;
      const outroFrames =
        !isLast && plan.options.outro_card?.enabled
          ? Math.max(1, Math.round(plan.options.outro_card.duration_frames ?? 45))
          : 0;
      const expectedTotalFrames = baseFrames + closingHold + outroFrames;

      const sliced = await sliceEpisodeAudioAndTiming({
        sourceRoot: root,
        outDir: audioDir,
        episode: ep,
        isFirst,
        isLast,
        fps: analysis.fps,
        totalEpisodeFrames: expectedTotalFrames,
        closingHoldFrames: closingHold,
        microFadeMs: plan.options.audio_micro_fade_ms,
        toolchain,
        signal: opts.signal,
      });

      if (sliced.scriptFinal) fs.renameSync(sliced.scriptFinal, path.join(prodDir, 'script-final.md'));
      if (sliced.phraseTimeline) fs.renameSync(sliced.phraseTimeline, path.join(prodDir, 'phrase-timeline.json'));
      if (sliced.timingReport) fs.renameSync(sliced.timingReport, path.join(prodDir, 'timing-report.json'));
      if (sliced.voiceSrt && fs.existsSync(sliced.voiceSrt)) {
        fs.copyFileSync(sliced.voiceSrt, path.join(epDir, 'transcription.srt'));
        fs.copyFileSync(sliced.voiceSrt, path.join(epDir, 'transcription-production.srt'));
      }

      const { idMap, newSceneOutputs, scenePlanEntries } = materializeEpisodeScenes({
        sourceRoot: root,
        epDir,
        ep,
        epSrtPath: sliced.voiceSrt,
        epTimelinePath: path.join(prodDir, 'phrase-timeline.json'),
        strategy,
      });

      const decoupledShots = decoupleEpisodeStages(root, epDir, idMap, strategy);

      atomicWrite(
        path.join(prodDir, 'scene-plan.json'),
        marshalIndent({ schema: 1, scenes: scenePlanEntries }) + '\n',
        0o644,
      );
      const srcProdCfg = path.join(root, 'production/production-config.json');
      const prodCfg: Record<string, unknown> = fs.existsSync(srcProdCfg)
        ? (JSON.parse(fs.readFileSync(srcProdCfg, 'utf8')) as Record<string, unknown>)
        : {};
      prodCfg.title = ep.title;
      prodCfg.derivedFrom = {
        source_project: path.basename(root),
        plan_id: plan.plan_id,
        episode: ep.episode,
        total_episodes: totalEps,
      };
      atomicWrite(path.join(prodDir, 'production-config.json'), marshalIndent(prodCfg) + '\n', 0o644);

      const epSheet: RawCueSheet = sourceSheet
        ? remapCueSheetForEpisode({
            sourceRoot: root,
            sourceSheet,
            epStartFrame: ep.start_frame,
            epEndFrameExclusive: ep.end_frame_exclusive,
            targetFrames: expectedTotalFrames,
            fps: analysis.fps,
            episodePhraseIds: sliced.phraseIds,
          })
        : { schema: 1, cues: [] };
      atomicWrite(path.join(audioDir, 'cue-sheet.json'), marshalIndent(epSheet) + '\n', 0o644);

      let finalVideo: string | undefined;
      const allRendered = newSceneOutputs.every((p) => fs.existsSync(p));
      if (opts.buildFinal !== false && allRendered) {
        const epWork = path.join(workBase, ep.slug);
        const assembled = await assembleEpisodeVideo({
          sourceRoot: root,
          sceneOutputPaths: newSceneOutputs,
          destSilentMaster: path.join(prodDir, 'silent-master.mp4'),
          workDir: epWork,
          episode: ep,
          isFirst,
          isLast,
          nextEpisode: nextEp,
          widthPx: analysis.width_px,
          heightPx: analysis.height_px,
          fps: analysis.fps,
          options: plan.options,
          look: sceneMap.get(ep.scene_ids[0])?.look,
          env,
          toolchain,
          signal: opts.signal,
        });
        if (sliced.voiceWav && plan.options.remix_audio) {
          const cues = resolveEpisodeMixCues(
            epDir,
            epSheet,
            analysis.fps,
            assembled.totalFrames,
            path.join(prodDir, 'phrase-timeline.json'),
          );
          const qc = await mixProgram(toolchain, {
            directory: audioDir,
            voice: sliced.voiceWav,
            video: assembled.silentMaster,
            fps: analysis.fps,
            frames: assembled.totalFrames,
            cues,
            integratedLUFS: targets.integratedLUFS,
            truePeakMax: targets.truePeakMax,
            loudnessTolerance: targets.tolerance,
            signal: opts.signal,
          });
          atomicWrite(path.join(audioDir, 'machine-qc.json'), marshalIndent(qc) + '\n', 0o644);
          finalVideo = path.join(epDir, 'final.mp4');
          cloneOrLinkFile(path.join(audioDir, 'candidate.mp4'), finalVideo, { strategy, allowHardlink: true });
        }
      }

      series.bindProject(seriesRoot, seriesCfg.id, epDir, { episode: ep.episode, advanceEpisode: true });
      results.push({
        episode: ep.episode,
        slug: ep.slug,
        title: ep.title,
        project_dir: epDir,
        scene_count: ep.scene_ids.length,
        frames: expectedTotalFrames,
        duration_seconds: Math.round((expectedTotalFrames / analysis.fps) * 1000) / 1000,
        ...(finalVideo ? { final_video: finalVideo } : {}),
        decoupled_stage_shots: decoupledShots,
      });
      opts.progress?.(`已升格第 ${ep.episode}/${totalEps} 集：${ep.title}`, (i + 1) / totalEps);
    }

    return {
      plan_id: plan.plan_id,
      series_id: seriesCfg.id,
      series_name: seriesCfg.name,
      series_created: seriesCreated,
      source_project_untouched: true,
      elapsed_ms: Date.now() - startedAt,
      episodes: results,
    };
  } finally {
    fs.rmSync(workBase, { recursive: true, force: true });
  }
}
