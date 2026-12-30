/**
 * Multi-shot Blender assembly orchestrator reusing OnSet's concat, mediaprobe.mixProgram,
 * and brandbumper.stitchVideoWithBumpers primitives alongside ASS cinema subtitle burn-in.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type StitchBumpersResult, stitchVideoWithBumpers } from '../brandbumper';
import * as concat from '../concat';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import { mixProgram, newToolchain, videoFPS } from '../mediaprobe';
import {
  type AssembleBlenderOptions,
  type BlenderAssembleDryRunResult,
  type BlenderAssembleResult,
  planBlenderAssembly,
  publicPlan,
} from './multishot-plan';
import { escapeFfmpegAssPath, generateAssSubtitles, loadSubtitleCues } from './subtitles-ass';

export {
  type AssembleBlenderOptions,
  type AssembleManifest,
  type AssembleShotEntry,
  type BlenderAssembleDryRunResult,
  type BlenderAssemblePlan,
  type BlenderAssembleResult,
  type BurnSubtitlesArgs,
  planBlenderAssembly,
  resolveAssembleInputs,
} from './multishot-plan';

export async function assembleBlenderShots(
  opts: AssembleBlenderOptions,
): Promise<BlenderAssembleDryRunResult | BlenderAssembleResult> {
  const plan = planBlenderAssembly(opts);
  if (opts.dryRun) return { ok: true, dry_run: true, plan: publicPlan(plan) };

  const env = opts.env ?? {};
  const toolchain = opts.toolchain ?? newToolchain(env);
  const firstMedia = toolchain.probe(plan.shots[0]!.path);
  const width = plan.width ?? firstMedia.video?.width_px;
  const height = plan.height ?? firstMedia.video?.height_px;
  const fps = plan.fps ?? (firstMedia.video ? Math.round(videoFPS(firstMedia.video)) || 30 : 30);
  if (!width || !height) throw new Error(`无法从首个镜头探测画布尺寸：${plan.shots[0]!.path}`);

  const target: concat.Target = {
    widthPx: width,
    heightPx: height,
    fps,
    codec: concat.DefaultCodec,
    pixelFormat: concat.DefaultPixelFormat,
  };
  const concatPlan = concat.analyze(toolchain, plan.shots, target);
  if (concatPlan.blocking.length > 0) {
    throw new Error(`多镜头拼接前必须先修复以下问题：\n  - ${concatPlan.blocking.join('\n  - ')}`);
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-blender-assemble-'));
  try {
    const runner = opts.concatRunner ?? concat.newRunner(env, toolchain);
    const normalizeIds = new Set(concatPlan.normalize.map((item) => item.id));
    const orderedPaths: string[] = [];
    for (const shot of plan.shots) {
      if (normalizeIds.has(shot.id)) {
        const normPath = path.join(workDir, `norm-${orderedPaths.length}.mp4`);
        await runner.normalize(shot.path, normPath, target, opts.signal);
        orderedPaths.push(normPath);
      } else {
        orderedPaths.push(shot.path);
      }
    }
    const concatOut = path.join(workDir, 'silent-concat.mp4');
    await runner.concat(orderedPaths, concatOut, opts.signal);
    let currentVideo = concatOut;
    let hasAudio = false;
    let audioMix: Record<string, unknown> | undefined;

    if (plan.voice || plan.primary_music) {
      const mixDir = path.join(workDir, 'mix');
      fs.mkdirSync(mixDir, { recursive: true });
      const frames = toolchain.countFrames(currentVideo);
      const report = await (opts.mixProgramFn ?? mixProgram)(toolchain, {
        directory: mixDir,
        voice: plan.voice,
        primaryMusic: plan.primary_music,
        video: currentVideo,
        fps,
        frames,
        cues: plan._audioCues,
        signal: opts.signal,
      });
      if (!report.ok) throw new Error(`多镜头混音未通过：${report.problems.join('；')}`);
      currentVideo = path.join(mixDir, 'candidate.mp4');
      hasAudio = true;
      audioMix = report as unknown as Record<string, unknown>;
    }

    let assPath: string | undefined;
    let cueCount = 0;
    if (plan.subtitles && plan.ass_out) {
      const cues = loadSubtitleCues(plan.subtitles, { fps });
      const generated = generateAssSubtitles(cues, {
        width,
        height,
        safeArea: plan._safeArea,
        fontName: opts.fontName,
        fontSize: opts.fontSize,
        maxCharsPerLine: opts.maxCharsPerLine,
      });
      assPath = plan.ass_out;
      cueCount = generated.cueCount;
      atomicWrite(assPath, generated.ass);

      const burnedOut = path.join(workDir, 'subtitled.mp4');
      if (opts.burnSubtitlesFn) {
        await opts.burnSubtitlesFn({
          inputVideo: currentVideo,
          assPath,
          outputVideo: burnedOut,
          hasAudio,
          signal: opts.signal,
        });
      } else {
        await toolchain.transcode(
          burnedOut,
          [
            '-i',
            currentVideo,
            '-vf',
            `ass=${escapeFfmpegAssPath(assPath)}`,
            '-c:v',
            'libx264',
            '-preset',
            'medium',
            '-crf',
            '16',
            '-pix_fmt',
            'yuv420p',
            ...(hasAudio ? ['-c:a', 'copy'] : ['-an']),
            '-movflags',
            '+faststart',
          ],
          opts.signal,
        );
      }
      currentVideo = burnedOut;
    }

    let brandBumpers: StitchBumpersResult | undefined;
    fs.mkdirSync(path.dirname(plan.out), { recursive: true });
    if (plan.brand_intro || plan.brand_outro) {
      brandBumpers = await (opts.stitchBumpersFn ?? stitchVideoWithBumpers)({
        mainVideo: currentVideo,
        dest: plan.out,
        brandIntro: plan.brand_intro,
        brandOutro: plan.brand_outro,
        silentOutput: !hasAudio,
        env,
        toolchain,
        signal: opts.signal,
      });
    } else {
      const tmpOut = path.join(path.dirname(plan.out), `.tmp-${process.pid}-${Date.now()}.mp4`);
      fs.copyFileSync(currentVideo, tmpOut);
      fs.renameSync(tmpOut, plan.out);
    }

    const manifestPath = path.join(path.dirname(plan.out), 'assemble-manifest.json');
    const result: BlenderAssembleResult = {
      ok: true,
      dry_run: false,
      out: plan.out,
      manifest_path: manifestPath,
      ...(assPath ? { ass_path: assPath } : {}),
      stages: plan.stages,
      shot_count: plan.shots.length,
      cue_count: cueCount,
      width,
      height,
      fps,
      has_audio: hasAudio,
      normalized_shots: concatPlan.normalize.map((item) => item.id),
      ...(audioMix ? { audio_mix: audioMix } : {}),
      ...(brandBumpers ? { brand_bumpers: brandBumpers } : {}),
    };
    atomicWrite(manifestPath, `${marshalIndent({ schema_version: 1, kind: 'onset-blender-assemble', ...result })}\n`);
    return result;
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
