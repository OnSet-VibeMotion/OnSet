/**
 * Pure-TS changed-range planner and FFmpeg argument builders for incremental MP4 splicing.
 * Clean-room MIT inspiration: dogukanerguner/vithree — no upstream source copied.
 */
import { formatFixed } from '../gofmt';

/** Half-open frame interval [startFrame, endFrame). */
export interface SpliceFrameRange {
  startFrame: number;
  endFrame: number;
}

export interface SpliceSegment {
  index: number;
  source: 'base' | 'patch';
  startFrame: number;
  endFrame: number;
  frameCount: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  patchRangeIndex?: number;
}

export interface SplicePlan {
  totalFrames: number;
  fps: number;
  durationSec: number;
  changedFrameCount: number;
  reusedFrameCount: number;
  segments: SpliceSegment[];
  mergedRanges: SpliceFrameRange[];
}

export interface SpliceSegmentExecution {
  index: number;
  source: 'base' | 'patch';
  startFrame: number;
  endFrame: number;
  frameCount: number;
  strategy: 'stream_copy' | 'boundary_reencode';
}

/** Parses half-open range syntax "startFrame:endFrame" (e.g., "30:60"). */
export function parseFrameRange(raw: string): SpliceFrameRange {
  const trimmed = raw.trim();
  const match = /^(\d+):(\d+)$/.exec(trimmed);
  if (!match) throw new Error(`帧区间格式无效：${trimmed}（期望 startFrame:endFrame，例如 30:60）`);
  const startFrame = Number(match[1]);
  const endFrame = Number(match[2]);
  if (!Number.isSafeInteger(startFrame) || !Number.isSafeInteger(endFrame) || endFrame <= startFrame) {
    throw new Error(`帧区间无效：${trimmed}（须满足 0 <= startFrame < endFrame）`);
  }
  return { startFrame, endFrame };
}

/** Pure-TS changed-range planner emitting contiguous base/patch segments spanning [0, totalFrames). */
export function computeSpliceSegments(
  totalFrames: number,
  fps: number,
  changedRanges: readonly SpliceFrameRange[],
): SplicePlan {
  if (!Number.isSafeInteger(totalFrames) || totalFrames < 1) {
    throw new Error(`totalFrames 必须是正整数，收到 ${totalFrames}`);
  }
  if (!Number.isFinite(fps) || fps <= 0) {
    throw new Error(`fps 必须是正有限数字，收到 ${fps}`);
  }
  const sorted = changedRanges.map((r, i) => {
    if (
      !Number.isSafeInteger(r.startFrame) ||
      !Number.isSafeInteger(r.endFrame) ||
      r.startFrame < 0 ||
      r.endFrame <= r.startFrame ||
      r.endFrame > totalFrames
    ) {
      throw new Error(`changedRanges[${i}] 无效：[${r.startFrame}, ${r.endFrame}) 超出 [0, ${totalFrames})`);
    }
    return { startFrame: r.startFrame, endFrame: r.endFrame };
  });
  sorted.sort((a, b) => a.startFrame - b.startFrame || a.endFrame - b.endFrame);

  const mergedRanges: SpliceFrameRange[] = [];
  for (const r of sorted) {
    const prev = mergedRanges.at(-1);
    if (prev && r.startFrame <= prev.endFrame) prev.endFrame = Math.max(prev.endFrame, r.endFrame);
    else mergedRanges.push({ startFrame: r.startFrame, endFrame: r.endFrame });
  }

  const segments: SpliceSegment[] = [];
  const pushSeg = (source: 'base' | 'patch', startFrame: number, endFrame: number, patchRangeIndex?: number) => {
    const frameCount = endFrame - startFrame;
    segments.push({
      index: segments.length,
      source,
      startFrame,
      endFrame,
      frameCount,
      startSec: Number(formatFixed(startFrame / fps, 6)),
      endSec: Number(formatFixed(endFrame / fps, 6)),
      durationSec: Number(formatFixed(frameCount / fps, 6)),
      ...(patchRangeIndex !== undefined ? { patchRangeIndex } : {}),
    });
  };
  let cursor = 0;
  let changedFrameCount = 0;
  mergedRanges.forEach((r, idx) => {
    if (cursor < r.startFrame) pushSeg('base', cursor, r.startFrame);
    pushSeg('patch', r.startFrame, r.endFrame, idx);
    changedFrameCount += r.endFrame - r.startFrame;
    cursor = r.endFrame;
  });
  if (cursor < totalFrames) pushSeg('base', cursor, totalFrames);

  return {
    totalFrames,
    fps,
    durationSec: Number(formatFixed(totalFrames / fps, 6)),
    changedFrameCount,
    reusedFrameCount: totalFrames - changedFrameCount,
    segments,
    mergedRanges,
  };
}

/** Builds deterministic FFmpeg arguments to extract/conform one video-only segment. */
export function buildSegmentTrimArgs(opts: {
  sourcePath: string;
  destPath: string;
  sourceStartFrame: number;
  sourceEndFrame: number;
  frameCount: number;
  widthPx: number;
  heightPx: number;
  fps: number;
  pixelFormat: string;
  timescale: number;
  crf: number;
}): string[] {
  const fpsExpr = formatFixed(opts.fps, 6).replace(/\.?0+$/, '');
  const vf = [
    `trim=start_frame=${opts.sourceStartFrame}:end_frame=${opts.sourceEndFrame}`,
    'setpts=PTS-STARTPTS',
    `scale=${opts.widthPx}:${opts.heightPx}`,
    'setsar=1',
    `format=${opts.pixelFormat}`,
  ].join(',');
  return [
    '-v',
    'error',
    '-nostdin',
    '-y',
    '-i',
    opts.sourcePath,
    '-vf',
    vf,
    '-frames:v',
    String(opts.frameCount),
    '-r',
    fpsExpr,
    '-fps_mode',
    'cfr',
    '-video_track_timescale',
    String(opts.timescale),
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    String(opts.crf),
    '-bf',
    '0',
    '-pix_fmt',
    opts.pixelFormat,
    '-color_primaries',
    'bt709',
    '-color_trc',
    'bt709',
    '-colorspace',
    'bt709',
    '-an',
    '-movflags',
    '+faststart',
    opts.destPath,
  ];
}

/** Builds lossless concat-demuxer assembly args preserving base audio without -shortest or apad. */
export function buildConcatAssembleArgs(opts: {
  listPath: string;
  basePath: string;
  destPath: string;
  hasAudio: boolean;
}): string[] {
  const args = ['-v', 'error', '-nostdin', '-y', '-f', 'concat', '-safe', '0', '-i', opts.listPath];
  if (opts.hasAudio) {
    args.push('-i', opts.basePath, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'copy');
  } else {
    args.push('-map', '0:v:0', '-c:v', 'copy', '-an');
  }
  args.push('-movflags', '+faststart', opts.destPath);
  return args;
}
