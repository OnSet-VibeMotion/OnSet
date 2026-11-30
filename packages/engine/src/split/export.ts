import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { envMap } from '../envutil';
import { atomicWrite } from '../fsutil';
import { formatFixed, goRound, goTrimSpace } from '../gofmt';
import { marshalIndent } from '../gojson';
import { mixProgram, newToolchain } from '../mediaprobe';
import { rejectSymlinkPath } from '../project';
import { audioTargetsOf, contained } from '../scene';
import { analyzeSplitCandidates } from './analyze';
import { sliceEpisodeAudioAndTiming } from './audio_slice';
import { pathsOverlap, resolvePathWithExistingAncestors } from './clone_fs';
import { type RawCueSheet, remapCueSheetForEpisode, resolveEpisodeMixCues } from './cues_remap';
import {
  DefaultExportsSubdir,
  defaultSplitOptions,
  type SplitExportEpisodeResult,
  type SplitExportResult,
  type SplitPlan,
  validateSplitPlan,
} from './types';
import { assembleEpisodeVideo } from './video_assemble';

export interface ExportSplitOptions {
  plan?: SplitPlan;
  dest?: string;
  overwrite?: boolean;
  env?: Record<string, string>;
  signal?: AbortSignal;
  progress?: (message: string, ratio: number) => void;
}

function resolveExportDir(root: string, planId: string, explicitDest?: string): string {
  const cleanPlan = goTrimSpace(planId).replace(/[^a-zA-Z0-9_-]+/g, '-') || 'split-episodes';
  const rel = goTrimSpace(explicitDest ?? '') || path.posix.join(DefaultExportsSubdir, cleanPlan);
  const abs = path.isAbsolute(rel) ? path.resolve(rel) : contained(root, rel, '拆集导出目录');
  const realAbs = resolvePathWithExistingAncestors(abs);
  if (realAbs === root || pathsOverlap(root, realAbs)) {
    // 允许导出在项目内的 exports/ 子目录，但绝不允许与项目根相等或包含项目根。
    const relFromRoot = path.relative(root, realAbs);
    const strictlyInsideProject = relFromRoot !== '' && !relFromRoot.startsWith('..') && !path.isAbsolute(relFromRoot);
    if (!strictlyInsideProject) {
      throw new Error(`拆集导出目录不能与项目根目录相同或包含项目目录：${abs}`);
    }
    rejectSymlinkPath(root, abs);
  }
  return abs;
}

function formatClock(sec: number): string {
  const total = Math.max(0, goRound(sec));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function buildEpisodeSummaryMd(
  epTitle: string,
  epNum: number,
  totalEps: number,
  sceneIds: readonly string[],
  durationSec: number,
  lufs?: number,
  peak?: number,
): string {
  const lines = [
    `# EP${String(epNum).padStart(2, '0')} · ${epTitle}`,
    '',
    `- 集数：第 ${epNum} / ${totalEps} 集`,
    `- 时长：${formatClock(durationSec)}（${formatFixed(durationSec, 2)} 秒）`,
    `- 复用镜头：${sceneIds[0]} ~ ${sceneIds[sceneIds.length - 1]}（共 ${sceneIds.length} 镜，零重渲）`,
  ];
  if (lufs !== undefined && peak !== undefined) {
    lines.push(`- 混音验收：积分响度 ${formatFixed(lufs, 2)} LUFS，真峰 ${formatFixed(peak, 2)} dBTP`);
  }
  return lines.join('\n') + '\n';
}

function commitDirectoryAtomically(stagedDir: string, targetDir: string): void {
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });
  const existed = fs.existsSync(targetDir);
  const backup = `${targetDir}.onset-old-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  if (existed) fs.renameSync(targetDir, backup);
  try {
    fs.renameSync(stagedDir, targetDir);
  } catch (err) {
    if (existed && fs.existsSync(backup)) fs.renameSync(backup, targetDir);
    throw err;
  }
  if (existed) fs.rmSync(backup, { recursive: true, force: true });
}

/**
 * 形态 A · 极速无损多集导出（Fast Split Export）：
 * 全程在独立暂存目录生成整批产物与 manifest，全部通过后再原子替换目标目录（失败/取消自动回滚，零残留）；
 * 零 HyperFrames 重渲、零重配音、每集独立归零字幕与响度验收。
 */
export async function exportSplitEpisodes(
  projectRoot: string,
  opts: ExportSplitOptions = {},
): Promise<SplitExportResult> {
  const startedAt = Date.now();
  const root = fs.realpathSync(projectRoot);
  const env = opts.env ?? envMap();
  const analysis = analyzeSplitCandidates(root);
  const plan: SplitPlan = {
    ...(opts.plan ?? analysis.saved_plan ?? analysis.default_plan),
    options: defaultSplitOptions((opts.plan ?? analysis.saved_plan ?? analysis.default_plan).options),
  };
  validateSplitPlan(plan, analysis);

  for (const s of analysis.scenes) {
    if (!s.exists) throw new Error(`镜头 ${s.id} 尚未出片，形态 A 极速导出要求全部镜头已渲染完成`);
  }

  const outputDir = resolveExportDir(root, plan.plan_id, opts.dest);
  if (fs.existsSync(outputDir) && fs.readdirSync(outputDir).length > 0 && !opts.overwrite) {
    throw new Error(`导出目录已存在且非空：${outputDir}（确认覆盖请传 overwrite: true）`);
  }

  const toolchain = newToolchain(env);
  const cueSheetPath = path.join(root, 'production/audio/cue-sheet.json');
  const sourceSheet: RawCueSheet | null = fs.existsSync(cueSheetPath)
    ? (JSON.parse(fs.readFileSync(cueSheetPath, 'utf8')) as RawCueSheet)
    : null;
  const targets = audioTargetsOf(root, 'frame.md');
  const sceneMap = new Map(analysis.scenes.map((s) => [s.id, s]));

  fs.mkdirSync(path.dirname(outputDir), { recursive: true });
  const stagePublishDir = `${outputDir}.onset-stage-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-split-export-'));
  const results: SplitExportEpisodeResult[] = [];
  let totalReused = 0;

  try {
    fs.mkdirSync(stagePublishDir, { recursive: true });
    const totalEps = plan.episodes.length;

    for (let i = 0; i < totalEps; i++) {
      opts.signal?.throwIfAborted();
      const ep = plan.episodes[i];
      const isFirst = i === 0;
      const isLast = i === totalEps - 1;
      const nextEp = !isLast ? { episode: plan.episodes[i + 1].episode, title: plan.episodes[i + 1].title } : undefined;
      opts.progress?.(`正在导出第 ${ep.episode}/${totalEps} 集：${ep.title}`, (i + 0.1) / totalEps);

      const epStageDir = contained(stagePublishDir, ep.slug, '分集导出目录');
      const epFinalDir = path.join(outputDir, ep.slug);
      const epWorkDir = path.join(workDir, ep.slug);
      fs.mkdirSync(epStageDir, { recursive: true });
      fs.mkdirSync(epWorkDir, { recursive: true });

      const scenePaths = ep.scene_ids.map((sid) => {
        const sj = JSON.parse(fs.readFileSync(path.join(root, 'scenes', sid, 'scene.json'), 'utf8')) as {
          output?: string;
        };
        return path.join(root, 'scenes', sid, sj.output || 'out.mp4');
      });
      const firstLook = sceneMap.get(ep.scene_ids[0])?.look;

      const assembled = await assembleEpisodeVideo({
        sourceRoot: root,
        sceneOutputPaths: scenePaths,
        destSilentMaster: path.join(epWorkDir, 'silent-master.mp4'),
        workDir: path.join(epWorkDir, 'video'),
        episode: ep,
        isFirst,
        isLast,
        nextEpisode: nextEp,
        widthPx: analysis.width_px,
        heightPx: analysis.height_px,
        fps: analysis.fps,
        options: plan.options,
        look: firstLook,
        env,
        toolchain,
        signal: opts.signal,
      });

      const sliced = await sliceEpisodeAudioAndTiming({
        sourceRoot: root,
        outDir: path.join(epWorkDir, 'audio'),
        episode: ep,
        isFirst,
        isLast,
        fps: analysis.fps,
        totalEpisodeFrames: assembled.totalFrames,
        closingHoldFrames: assembled.closingHoldFrames,
        microFadeMs: plan.options.audio_micro_fade_ms,
        toolchain,
        signal: opts.signal,
      });

      const stageVideo = path.join(epStageDir, 'final.mp4');
      let machineQcFinal: string | undefined;
      let integratedLufs: number | undefined;
      let truePeakDbtp: number | undefined;

      if (sliced.voiceWav && plan.options.remix_audio) {
        const epSheet: RawCueSheet = sourceSheet
          ? remapCueSheetForEpisode({
              sourceRoot: root,
              sourceSheet,
              epStartFrame: ep.start_frame,
              epEndFrameExclusive: ep.end_frame_exclusive,
              targetFrames: assembled.totalFrames,
              fps: analysis.fps,
              episodePhraseIds: sliced.phraseIds,
            })
          : { schema: 1, cues: [] };
        const cues = resolveEpisodeMixCues(root, epSheet, analysis.fps, assembled.totalFrames, sliced.phraseTimeline);
        const mixDir = path.join(epWorkDir, 'mix');
        fs.mkdirSync(mixDir, { recursive: true });
        const qc = await mixProgram(toolchain, {
          directory: mixDir,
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
        fs.copyFileSync(path.join(mixDir, 'candidate.mp4'), stageVideo);
        atomicWrite(path.join(epStageDir, 'machine-qc.json'), marshalIndent(qc) + '\n', 0o644);
        machineQcFinal = path.join(epFinalDir, 'machine-qc.json');
        integratedLufs = qc.integrated_lufs;
        truePeakDbtp = qc.true_peak_dbtp;
      } else if (sliced.voiceWav) {
        await toolchain.transcode(
          stageVideo,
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
        fs.copyFileSync(assembled.silentMaster, stageVideo);
      }

      let destSrtFinal: string | undefined;
      if (sliced.voiceSrt && fs.existsSync(sliced.voiceSrt)) {
        fs.copyFileSync(sliced.voiceSrt, path.join(epStageDir, 'voice.srt'));
        destSrtFinal = path.join(epFinalDir, 'voice.srt');
      }
      const durationSec = goRound((assembled.totalFrames / analysis.fps) * 1000) / 1000;
      atomicWrite(
        path.join(epStageDir, 'summary.md'),
        buildEpisodeSummaryMd(ep.title, ep.episode, totalEps, ep.scene_ids, durationSec, integratedLufs, truePeakDbtp),
        0o644,
      );

      totalReused += ep.scene_ids.length;
      results.push({
        episode: ep.episode,
        slug: ep.slug,
        title: ep.title,
        dir: epFinalDir,
        video: path.join(epFinalDir, 'final.mp4'),
        ...(destSrtFinal ? { srt: destSrtFinal } : {}),
        summary: path.join(epFinalDir, 'summary.md'),
        ...(machineQcFinal ? { machine_qc: machineQcFinal } : {}),
        frames: assembled.totalFrames,
        duration_seconds: durationSec,
        ...(integratedLufs !== undefined ? { integrated_lufs: integratedLufs } : {}),
        ...(truePeakDbtp !== undefined ? { true_peak_dbtp: truePeakDbtp } : {}),
        reencoded_boundary_scenes: assembled.reencodedBoundaryScenes,
      });
      opts.progress?.(`已完成第 ${ep.episode}/${totalEps} 集：${ep.title}`, (i + 1) / totalEps);
    }

    const manifestFinal = path.join(outputDir, 'manifest.json');
    const outResult: SplitExportResult = {
      plan_id: plan.plan_id,
      output_dir: outputDir,
      manifest: manifestFinal,
      elapsed_ms: Date.now() - startedAt,
      reused_scenes: totalReused,
      episodes: results,
    };
    atomicWrite(
      path.join(stagePublishDir, 'manifest.json'),
      marshalIndent({ schema: 1, plan, result: outResult }) + '\n',
      0o644,
    );
    commitDirectoryAtomically(stagePublishDir, outputDir);
    return outResult;
  } finally {
    fs.rmSync(stagePublishDir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
