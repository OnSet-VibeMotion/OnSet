/**
 * FFmpeg frame-accurate lossless MP4 splice assembler preserving exact total
 * frame count, FPS, and A/V parity (zero -shortest / apad drift).
 * Clean-room MIT inspiration: dogukanerguner/vithree — no upstream source copied.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { envMap } from '../envutil';
import { atomicWrite } from '../fsutil';
import { formatFixed } from '../gofmt';
import { newToolchain, probeBumperStreamLayout, type Toolchain, videoFPS } from '../mediaprobe';
import {
  buildConcatAssembleArgs,
  buildSegmentTrimArgs,
  computeSpliceSegments,
  parseFrameRange,
  type SpliceFrameRange,
  type SplicePlan,
  type SpliceSegment,
  type SpliceSegmentExecution,
} from './incremental-splice-plan';

export type { SpliceFrameRange, SplicePlan, SpliceSegment, SpliceSegmentExecution };
export { buildConcatAssembleArgs, buildSegmentTrimArgs, computeSpliceSegments, parseFrameRange };

export interface SpliceMp4Options {
  basePath: string;
  patchPath: string;
  range: SpliceFrameRange;
  outPath: string;
  toolchain?: Toolchain;
  env?: Record<string, string>;
  crf?: number;
  signal?: AbortSignal;
}

export interface SpliceMp4Result {
  outPath: string;
  totalFrames: number;
  fps: number;
  widthPx: number;
  heightPx: number;
  hasAudio: boolean;
  audioDurationSec: number;
  videoDurationSec: number;
  avDeltaSec: number;
  plan: SplicePlan;
  segmentExecutions: SpliceSegmentExecution[];
}

const FPS_TOLERANCE = 0.02;

/** Replaces a single half-open frame range inside basePath with patchPath and verifies output stream parity. */
export async function spliceMp4Range(opts: SpliceMp4Options): Promise<SpliceMp4Result> {
  const toolchain = opts.toolchain ?? newToolchain(opts.env ?? envMap());
  const crf = opts.crf ?? 17;
  const basePath = path.resolve(opts.basePath);
  const patchPath = path.resolve(opts.patchPath);
  const outPath = path.resolve(opts.outPath);

  const [baseMedia, patchMedia, baseLayout, patchLayout, baseFrames, patchFrames] = await Promise.all([
    Promise.resolve(toolchain.probe(basePath)),
    Promise.resolve(toolchain.probe(patchPath)),
    probeBumperStreamLayout(toolchain, basePath, opts.signal),
    probeBumperStreamLayout(toolchain, patchPath, opts.signal),
    toolchain.countFramesAsync(basePath, opts.signal),
    toolchain.countFramesAsync(patchPath, opts.signal),
  ]);
  if (!baseMedia.video) throw new Error(`base 视频缺少视频流：${basePath}`);
  if (!patchMedia.video) throw new Error(`patch 视频缺少视频流：${patchPath}`);

  const baseFps = videoFPS(baseMedia.video);
  const patchFps = videoFPS(patchMedia.video);
  if (
    baseMedia.video.width_px !== patchMedia.video.width_px ||
    baseMedia.video.height_px !== patchMedia.video.height_px
  ) {
    throw new Error(
      `分辨率不匹配：base=${baseMedia.video.width_px}x${baseMedia.video.height_px}, patch=${patchMedia.video.width_px}x${patchMedia.video.height_px}`,
    );
  }
  if (Math.abs(baseFps - patchFps) > FPS_TOLERANCE) {
    throw new Error(`帧率不匹配：base=${formatFixed(baseFps, 3)}, patch=${formatFixed(patchFps, 3)}`);
  }
  const plan = computeSpliceSegments(baseFrames, baseFps, [opts.range]);
  const expectedPatchFrames = opts.range.endFrame - opts.range.startFrame;
  if (patchFrames !== expectedPatchFrames) {
    throw new Error(
      `patch 帧数不匹配：range [${opts.range.startFrame}, ${opts.range.endFrame}) 需要 ${expectedPatchFrames} 帧，实测 ${patchFrames} 帧`,
    );
  }

  const outDir = path.dirname(outPath);
  fs.mkdirSync(outDir, { recursive: true });
  const tmpDir = path.join(outDir, `.onset-splice-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  const ffmpeg = toolchain.ffmpegPath();
  const baseAvDelta = baseLayout.hasAudio
    ? Math.abs(baseLayout.videoDurationSeconds - baseLayout.audioDurationSeconds)
    : 0;
  const segmentExecutions: SpliceSegmentExecution[] = [];

  try {
    const partPaths: string[] = [];
    const patchMatchesBase =
      patchLayout.codec === 'h264' &&
      patchLayout.pixelFormat === baseLayout.pixelFormat &&
      patchLayout.timescale === baseLayout.timescale &&
      patchLayout.bFrames === 0 &&
      !patchLayout.hasAudio;

    for (const seg of plan.segments) {
      opts.signal?.throwIfAborted();
      if (seg.source === 'patch' && patchMatchesBase) {
        partPaths.push(patchPath);
        segmentExecutions.push({
          index: seg.index,
          source: seg.source,
          startFrame: seg.startFrame,
          endFrame: seg.endFrame,
          frameCount: seg.frameCount,
          strategy: 'stream_copy',
        });
        continue;
      }
      const segFile = path.join(tmpDir, `seg-${String(seg.index).padStart(3, '0')}.mp4`);
      const args = buildSegmentTrimArgs({
        sourcePath: seg.source === 'patch' ? patchPath : basePath,
        destPath: segFile,
        sourceStartFrame: seg.source === 'patch' ? 0 : seg.startFrame,
        sourceEndFrame: seg.source === 'patch' ? seg.frameCount : seg.endFrame,
        frameCount: seg.frameCount,
        widthPx: baseLayout.widthPx,
        heightPx: baseLayout.heightPx,
        fps: baseFps,
        pixelFormat: baseLayout.pixelFormat || 'yuv420p',
        timescale: baseLayout.timescale,
        crf,
      });
      const ran = await toolchain.runAsync(ffmpeg, args, { signal: opts.signal, captureStderr: true });
      if (ran.error) {
        throw new Error(
          `提取片段 ${seg.index}（${seg.source}）失败：${ran.stderr.toString('utf8').trim() || ran.error}`,
        );
      }
      partPaths.push(segFile);
      segmentExecutions.push({
        index: seg.index,
        source: seg.source,
        startFrame: seg.startFrame,
        endFrame: seg.endFrame,
        frameCount: seg.frameCount,
        strategy: 'boundary_reencode',
      });
    }

    const listPath = path.join(tmpDir, 'concat.txt');
    const lines = partPaths.map((p) => `file '${path.resolve(p).split(path.sep).join('/').replaceAll("'", "'\\''")}'`);
    atomicWrite(listPath, Buffer.from(lines.join('\n') + '\n', 'utf8'), 0o644);
    const tmpOut = path.join(tmpDir, 'spliced.mp4');
    const concatRan = await toolchain.runAsync(
      ffmpeg,
      buildConcatAssembleArgs({ listPath, basePath, destPath: tmpOut, hasAudio: baseLayout.hasAudio }),
      { signal: opts.signal, captureStderr: true },
    );
    if (concatRan.error)
      throw new Error(`无损拼接失败：${concatRan.stderr.toString('utf8').trim() || concatRan.error}`);

    const outFrames = await toolchain.countFramesAsync(tmpOut, opts.signal);
    if (outFrames !== baseFrames) throw new Error(`拼接输出帧数漂移：期望 ${baseFrames}，实测 ${outFrames}`);
    const outMedia = toolchain.probe(tmpOut);
    if (!outMedia.video) throw new Error('拼接输出缺少视频流');
    const outFps = videoFPS(outMedia.video);
    if (Math.abs(outFps - baseFps) > FPS_TOLERANCE) {
      throw new Error(`拼接输出帧率漂移：期望 ${formatFixed(baseFps, 3)}，实测 ${formatFixed(outFps, 3)}`);
    }
    if ((outMedia.audio !== null) !== baseLayout.hasAudio) {
      throw new Error(`拼接输出音轨状态不一致：期望 hasAudio=${baseLayout.hasAudio}，实测 ${outMedia.audio !== null}`);
    }
    const videoDurationSec =
      outMedia.video.duration_seconds > 0 ? outMedia.video.duration_seconds : outMedia.duration_seconds;
    const audioDurationSec = outMedia.audio
      ? outMedia.audio.duration_seconds > 0
        ? outMedia.audio.duration_seconds
        : outMedia.duration_seconds
      : 0;
    const avDeltaSec = baseLayout.hasAudio ? Math.abs(videoDurationSec - audioDurationSec) : 0;
    if (baseLayout.hasAudio) {
      const audioDrift = Math.abs(audioDurationSec - baseLayout.audioDurationSeconds);
      if (audioDrift > 0.05) throw new Error(`拼接输出音频时长漂移 ${formatFixed(audioDrift, 4)}s (> 0.05s)`);
      const maxAvDelta = Math.max(0.06, 1.5 / baseFps, baseAvDelta + 0.05);
      if (avDeltaSec > maxAvDelta) {
        throw new Error(`拼接输出音画偏差过大：${formatFixed(avDeltaSec, 4)}s (> ${formatFixed(maxAvDelta, 4)}s)`);
      }
    }
    toolchain.decode(tmpOut);
    fs.renameSync(tmpOut, outPath);

    return {
      outPath,
      totalFrames: outFrames,
      fps: outFps,
      widthPx: outMedia.video.width_px,
      heightPx: outMedia.video.height_px,
      hasAudio: outMedia.audio !== null,
      audioDurationSec,
      videoDurationSec,
      avDeltaSec,
      plan,
      segmentExecutions,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
