import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { envMap } from '../envutil';
import { atomicWrite } from '../fsutil';
import { goRound, goTrimSpace } from '../gofmt';
import { marshalIndent } from '../gojson';
import { mixProgram, newToolchain } from '../mediaprobe';
import { audioTargetsOf } from '../scene';
import * as series from '../series';
import { analyzeSplitCandidates } from './analyze';
import { sliceEpisodeAudioAndTiming } from './audio_slice';
import { cloneOrLinkFile, pathsOverlap, resolvePathWithExistingAncestors } from './clone_fs';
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

function preflightEpisodeTargets(
  sourceRoot: string,
  parentDir: string,
  namingPattern: string | undefined,
  plan: SplitPlan,
  overwrite: boolean,
): string[] {
  const seen = new Set<string>();
  const targets: string[] = [];
  for (const ep of plan.episodes) {
    const folderName = series.formatEpisodeName(namingPattern, ep.episode, ep.title);
    const epDir = path.join(parentDir, folderName);
    const resolved = resolvePathWithExistingAncestors(epDir);
    if (pathsOverlap(sourceRoot, resolved)) {
      throw new Error(`目标子项目目录不能与原项目重叠、位于其内或包含原项目：${epDir}`);
    }
    const key = resolved.toLowerCase();
    if (seen.has(key)) throw new Error(`分集目标目录名冲突：${epDir}`);
    seen.add(key);
    if (!overwrite && fs.existsSync(epDir) && fs.readdirSync(epDir).length > 0) {
      throw new Error(`目标子项目目录已存在且非空：${epDir}（确认覆盖请传 overwrite: true）`);
    }
    targets.push(epDir);
  }
  return targets;
}

/**
 * 形态 B · 一键升格为原生 Series 多集子项目（Promote to Series Episodes）：
 * - 先完成全部真实路径预检，绝不与原项目重叠，原长视频 100% 只读留档；
 * - 全部子项目先在同级暂存目录构建校验通过后再原子提交，失败/取消自动回滚并清理新建 Series。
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

  const existingSeries = opts.seriesId ? series.getSeries(seriesRoot, opts.seriesId) : null;
  const previewPattern = existingSeries?.naming_pattern ?? series.DefaultNamingPattern;
  // 在创建任何 Series 或写磁盘前完成全部真实路径非重叠与覆盖预检。
  const epDirs = preflightEpisodeTargets(root, parentDir, previewPattern, plan, opts.overwrite === true);

  let seriesCfg = existingSeries;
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
  const staleMap = new Map(analysis.scenes.map((s) => [s.id, s.stale]));
  const totalEps = plan.episodes.length;
  const workBase = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-split-promote-'));
  const stagedPairs: { epDir: string; stageDir: string; result: SplitPromoteEpisodeResult }[] = [];
  const committed: { epDir: string; backup?: string }[] = [];

  try {
    fs.mkdirSync(parentDir, { recursive: true });
    for (let i = 0; i < totalEps; i++) {
      opts.signal?.throwIfAborted();
      const ep = plan.episodes[i];
      const epDir = epDirs[i];
      const isFirst = i === 0;
      const isLast = i === totalEps - 1;
      const nextEp = !isLast ? { episode: plan.episodes[i + 1].episode, title: plan.episodes[i + 1].title } : undefined;
      opts.progress?.(`正在升格第 ${ep.episode}/${totalEps} 集子项目：${ep.title}`, (i + 0.1) / totalEps);

      const stageDir = `${epDir}.onset-stage-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
      stagedPairs.push({
        epDir,
        stageDir,
        result: undefined as unknown as SplitPromoteEpisodeResult,
      });

      copyProjectSkeleton(root, stageDir, strategy);
      const prodDir = path.join(stageDir, 'production');
      const audioDir = path.join(prodDir, 'audio');
      fs.mkdirSync(audioDir, { recursive: true });

      const baseFrames = ep.end_frame_exclusive - ep.start_frame;
      const closingHold = !isLast ? Math.max(0, goRound(plan.options.closing_hold_frames)) : 0;
      const outroFrames =
        !isLast && plan.options.outro_card?.enabled
          ? Math.max(1, goRound(plan.options.outro_card.duration_frames ?? 45))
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
        fs.copyFileSync(sliced.voiceSrt, path.join(stageDir, 'transcription.srt'));
        fs.copyFileSync(sliced.voiceSrt, path.join(stageDir, 'transcription-production.srt'));
      }

      const { idMap, newSceneOutputs, scenePlanEntries } = materializeEpisodeScenes({
        sourceRoot: root,
        epDir: stageDir,
        ep,
        epSrtPath: sliced.voiceSrt,
        epTimelinePath: path.join(prodDir, 'phrase-timeline.json'),
        staleBySceneId: staleMap,
        strategy,
      });
      const decoupledShots = decoupleEpisodeStages(root, stageDir, idMap, strategy);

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

      let finalVideoFinal: string | undefined;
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
        const stageFinalVideo = path.join(stageDir, 'final.mp4');
        if (sliced.voiceWav && plan.options.remix_audio) {
          const cues = resolveEpisodeMixCues(
            stageDir,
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
          cloneOrLinkFile(path.join(audioDir, 'candidate.mp4'), stageFinalVideo, { strategy, allowHardlink: true });
        } else if (sliced.voiceWav) {
          await toolchain.transcode(
            stageFinalVideo,
            [
              '-i',
              assembled.silentMaster,
              '-i',
              sliced.voiceWav,
              '-c:v',
              'copy',
              '-c:a',
              'aac',
              '-b:a',
              '192k',
              '-shortest',
              '-movflags',
              '+faststart',
            ],
            opts.signal,
          );
        } else {
          cloneOrLinkFile(assembled.silentMaster, stageFinalVideo, { strategy, allowHardlink: true });
        }
        finalVideoFinal = path.join(epDir, 'final.mp4');
      }

      stagedPairs[i].result = {
        episode: ep.episode,
        slug: ep.slug,
        title: ep.title,
        project_dir: epDir,
        scene_count: ep.scene_ids.length,
        frames: expectedTotalFrames,
        duration_seconds: goRound((expectedTotalFrames / analysis.fps) * 1000) / 1000,
        ...(finalVideoFinal ? { final_video: finalVideoFinal } : {}),
        decoupled_stage_shots: decoupledShots,
      };
      opts.progress?.(`已准备第 ${ep.episode}/${totalEps} 集：${ep.title}`, (i + 0.9) / totalEps);
    }

    // 全部暂存完成后原子替换目标目录并绑定专栏；任一环节失败时自动回滚所有旧目录并删除新建专栏。
    for (let i = 0; i < stagedPairs.length; i++) {
      const { epDir, stageDir, result } = stagedPairs[i];
      let backup: string | undefined;
      if (fs.existsSync(epDir)) {
        backup = `${epDir}.onset-old-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
        fs.renameSync(epDir, backup);
      }
      fs.renameSync(stageDir, epDir);
      committed.push({ epDir, backup });
      series.bindProject(seriesRoot, seriesCfg.id, epDir, { episode: result.episode, advanceEpisode: true });
    }
    for (const item of committed) {
      if (item.backup) fs.rmSync(item.backup, { recursive: true, force: true });
    }

    return {
      plan_id: plan.plan_id,
      series_id: seriesCfg.id,
      series_name: seriesCfg.name,
      series_created: seriesCreated,
      source_project_untouched: true,
      elapsed_ms: Date.now() - startedAt,
      episodes: stagedPairs.map((p) => p.result),
    };
  } catch (err) {
    for (const item of committed.reverse()) {
      fs.rmSync(item.epDir, { recursive: true, force: true });
      if (item.backup && fs.existsSync(item.backup)) fs.renameSync(item.backup, item.epDir);
    }
    if (seriesCreated) {
      try {
        series.deleteSeries(seriesRoot, seriesCfg.id);
      } catch {
        /* ignore cleanup failure */
      }
    }
    throw err;
  } finally {
    for (const pair of stagedPairs) fs.rmSync(pair.stageDir, { recursive: true, force: true });
    fs.rmSync(workBase, { recursive: true, force: true });
  }
}
