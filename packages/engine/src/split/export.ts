import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { envMap } from '../envutil';
import { atomicWrite } from '../fsutil';
import { formatFixed, goTrimSpace } from '../gofmt';
import { marshalIndent } from '../gojson';
import { mixProgram, newToolchain } from '../mediaprobe';
import { rejectSymlinkPath } from '../project';
import { audioTargetsOf, contained } from '../scene';
import { analyzeSplitCandidates } from './analyze';
import { sliceEpisodeAudioAndTiming } from './audio_slice';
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
  if (abs === root) throw new Error('拆集导出目录不能直接覆盖项目根目录');
  if (abs.startsWith(root + path.sep)) rejectSymlinkPath(root, abs);
  return abs;
}

function formatClock(sec: number): string {
  const total = Math.max(0, Math.round(sec));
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

/**
 * 形态 A · 极速无损多集导出（Fast Split Export）：
 * 全程不改原项目任何制作产物，零重渲染 HyperFrames、零重配音，
 * 按 SplitPlan 拼装每集无声母版 + 裁剪微淡出音频 + 归零字幕短语 + 每集独立 audio_mix 响度验收。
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

  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-split-export-'));
  const results: SplitExportEpisodeResult[] = [];
  let totalReused = 0;

  try {
    fs.mkdirSync(outputDir, { recursive: true });
    const totalEps = plan.episodes.length;

    for (let i = 0; i < totalEps; i++) {
      opts.signal?.throwIfAborted();
      const ep = plan.episodes[i];
      const isFirst = i === 0;
      const isLast = i === totalEps - 1;
      const nextEp = !isLast ? { episode: plan.episodes[i + 1].episode, title: plan.episodes[i + 1].title } : undefined;
      opts.progress?.(`正在导出第 ${ep.episode}/${totalEps} 集：${ep.title}`, (i + 0.1) / totalEps);

      const epOutDir = path.join(outputDir, ep.slug);
      const epWorkDir = path.join(stagingDir, ep.slug);
      fs.mkdirSync(epOutDir, { recursive: true });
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

      const finalVideo = path.join(epOutDir, 'final.mp4');
      let machineQcPath: string | undefined;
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
        fs.copyFileSync(path.join(mixDir, 'candidate.mp4'), finalVideo);
        machineQcPath = path.join(epOutDir, 'machine-qc.json');
        atomicWrite(machineQcPath, marshalIndent(qc) + '\n', 0o644);
        integratedLufs = qc.integrated_lufs;
        truePeakDbtp = qc.true_peak_dbtp;
      } else if (sliced.voiceWav) {
        const res = await toolchain.runAsync(
          toolchain.ffmpegPath(),
          [
            '-v',
            'error',
            '-y',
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
            finalVideo,
          ],
          { signal: opts.signal },
        );
        if (res.error)
          throw new Error(`第 ${ep.episode} 集音画封装失败：${res.stderr.toString('utf8').trim() || res.error}`);
      } else {
        fs.copyFileSync(assembled.silentMaster, finalVideo);
      }

      let destSrt: string | undefined;
      if (sliced.voiceSrt && fs.existsSync(sliced.voiceSrt)) {
        destSrt = path.join(epOutDir, 'voice.srt');
        fs.copyFileSync(sliced.voiceSrt, destSrt);
      }
      const durationSec = Math.round((assembled.totalFrames / analysis.fps) * 1000) / 1000;
      const summaryPath = path.join(epOutDir, 'summary.md');
      atomicWrite(
        summaryPath,
        buildEpisodeSummaryMd(ep.title, ep.episode, totalEps, ep.scene_ids, durationSec, integratedLufs, truePeakDbtp),
        0o644,
      );

      totalReused += ep.scene_ids.length;
      results.push({
        episode: ep.episode,
        slug: ep.slug,
        title: ep.title,
        dir: epOutDir,
        video: finalVideo,
        ...(destSrt ? { srt: destSrt } : {}),
        summary: summaryPath,
        ...(machineQcPath ? { machine_qc: machineQcPath } : {}),
        frames: assembled.totalFrames,
        duration_seconds: durationSec,
        ...(integratedLufs !== undefined ? { integrated_lufs: integratedLufs } : {}),
        ...(truePeakDbtp !== undefined ? { true_peak_dbtp: truePeakDbtp } : {}),
        reencoded_boundary_scenes: assembled.reencodedBoundaryScenes,
      });
      opts.progress?.(`已完成第 ${ep.episode}/${totalEps} 集：${ep.title}`, (i + 1) / totalEps);
    }

    const manifestPath = path.join(outputDir, 'manifest.json');
    const outResult: SplitExportResult = {
      plan_id: plan.plan_id,
      output_dir: outputDir,
      manifest: manifestPath,
      elapsed_ms: Date.now() - startedAt,
      reused_scenes: totalReused,
      episodes: results,
    };
    atomicWrite(manifestPath, marshalIndent({ schema: 1, plan, result: outResult }) + '\n', 0o644);
    return outResult;
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}
