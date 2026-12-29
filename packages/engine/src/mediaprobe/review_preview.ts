/**
 * 轻量复查预览视频导出（默认 540p，可选 720p，H.264 / yuv420p / +faststart）。
 * 遵循 docs/dev/media-checks.md：所有 FFmpeg 调用集中在 mediaprobe 包内。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Toolchain } from './toolchain';

export const DefaultReviewPreviewHeight = 540;
export const AllowedReviewPreviewHeights = [540, 720] as const;
export type ReviewPreviewHeight = (typeof AllowedReviewPreviewHeights)[number];

export const DefaultReviewPreviewCRF = 28;
export const DefaultReviewPreviewPreset = 'veryfast';
export const DefaultReviewPreviewAudioBitrate = '96k';

export interface ReviewPreviewOptions {
  /** 输出文件路径；省略时写到源视频同目录的 <stem>-preview.mp4。 */
  outPath?: string;
  /** 目标分辨率档位：540（默认）或 720。 */
  height?: number;
  /** x264 CRF（默认 28，兼顾手机/远端秒开与可读性）。 */
  crf?: number;
  /** x264 preset（默认 veryfast）。 */
  preset?: string;
  /** 音轨码率（默认 96k；无音轨时自动 -an）。 */
  audioBitrate?: string;
  signal?: AbortSignal;
}

export interface ReviewPreviewResult {
  path: string;
  source_path: string;
  width_px: number;
  height_px: number;
  target_height: ReviewPreviewHeight;
  source_bytes: number;
  preview_bytes: number;
  compression_ratio: number;
  has_audio: boolean;
  codec: 'h264';
  pixel_format: 'yuv420p';
}

function roundEven(value: number): number {
  const rounded = Math.max(2, Math.round(value));
  return Math.max(2, rounded % 2 === 0 ? rounded : rounded - 1);
}

/** 校验预览分辨率档位（仅允许 540 或 720）。 */
export function validateReviewPreviewHeight(height?: number): ReviewPreviewHeight {
  const value = height === undefined || height === 0 ? DefaultReviewPreviewHeight : height;
  if (value === 540 || value === 720) return value;
  throw new Error(`--preview-height 仅支持 540 或 720，收到：${value}`);
}

/** 生成默认预览输出路径：<outDir 或源目录>/<stem>-preview.mp4。 */
export function defaultReviewPreviewPath(srcVideo: string, outDir?: string): string {
  const absSrc = path.resolve(srcVideo);
  const dir = outDir && outDir.trim() !== '' ? path.resolve(outDir) : path.dirname(absSrc);
  const ext = path.extname(absSrc);
  const stem = path.basename(absSrc, ext) || 'video';
  return path.join(dir, `${stem}-preview.mp4`);
}

/**
 * 计算等比、偶数且不放大的预览分辨率：
 * - 横屏/方屏（width >= height）：限制高 ≤ targetHeight（1920×1080 → 960×540 / 1280×720）；
 * - 竖屏（height > width）：限制宽 ≤ targetHeight（1080×1920 → 540×960 / 720×1280）。
 */
export function computeReviewPreviewDimensions(
  widthPx: number,
  heightPx: number,
  targetHeight: ReviewPreviewHeight,
): { widthPx: number; heightPx: number } {
  const safeW = Math.max(2, widthPx);
  const safeH = Math.max(2, heightPx);
  if (safeW >= safeH) {
    const outH = roundEven(Math.min(safeH, targetHeight));
    const outW = roundEven((safeW * outH) / safeH);
    return { widthPx: outW, heightPx: outH };
  }
  const outW = roundEven(Math.min(safeW, targetHeight));
  const outH = roundEven((safeH * outW) / safeW);
  return { widthPx: outW, heightPx: outH };
}

/** 构造轻量复查预览的 FFmpeg 参数（不含输入输出路径之外的全局选项）。 */
export function buildReviewPreviewArgs(opts: {
  srcVideo: string;
  widthPx: number;
  heightPx: number;
  hasAudio: boolean;
  crf?: number;
  preset?: string;
  audioBitrate?: string;
}): string[] {
  const crf = opts.crf ?? DefaultReviewPreviewCRF;
  const preset = opts.preset ?? DefaultReviewPreviewPreset;
  const audioBitrate = opts.audioBitrate ?? DefaultReviewPreviewAudioBitrate;
  const audioArgs = opts.hasAudio ? ['-c:a', 'aac', '-b:a', audioBitrate, '-ac', '2'] : ['-an'];
  return [
    '-i',
    opts.srcVideo,
    '-map',
    '0:v:0',
    ...(opts.hasAudio ? ['-map', '0:a:0'] : []),
    '-vf',
    `scale=${opts.widthPx}:${opts.heightPx}`,
    '-c:v',
    'libx264',
    '-preset',
    preset,
    '-crf',
    String(crf),
    '-pix_fmt',
    'yuv420p',
    ...audioArgs,
    '-movflags',
    '+faststart',
  ];
}

/** 将成品 MP4 转码为轻量 H.264 / yuv420p / +faststart 复查预览并原子落盘。 */
export async function exportReviewPreview(
  t: Toolchain,
  srcVideo: string,
  opts: ReviewPreviewOptions = {},
): Promise<ReviewPreviewResult> {
  const targetHeight = validateReviewPreviewHeight(opts.height);
  const absSrc = path.resolve(srcVideo);
  const dest =
    opts.outPath && opts.outPath.trim() !== '' ? path.resolve(opts.outPath) : defaultReviewPreviewPath(absSrc);
  if (dest === absSrc) {
    throw new Error(`预览输出路径不能覆盖源视频：${dest}`);
  }
  const media = t.probe(absSrc);
  if (!media.video) throw new Error(`导出复查预览失败：源视频没有视频流（${srcVideo}）`);

  const dims = computeReviewPreviewDimensions(media.video.width_px, media.video.height_px, targetHeight);
  const hasAudio = media.audio !== null;
  const args = buildReviewPreviewArgs({
    srcVideo: absSrc,
    widthPx: dims.widthPx,
    heightPx: dims.heightPx,
    hasAudio,
    crf: opts.crf,
    preset: opts.preset,
    audioBitrate: opts.audioBitrate,
  });
  await t.transcode(dest, args, opts.signal);

  const sourceBytes = fs.statSync(absSrc).size;
  const previewBytes = fs.statSync(dest).size;
  const ratio = sourceBytes > 0 ? Math.round((previewBytes / sourceBytes) * 1000) / 1000 : 0;
  return {
    path: dest,
    source_path: absSrc,
    width_px: dims.widthPx,
    height_px: dims.heightPx,
    target_height: targetHeight,
    source_bytes: sourceBytes,
    preview_bytes: previewBytes,
    compression_ratio: ratio,
    has_audio: hasAudio,
    codec: 'h264',
    pixel_format: 'yuv420p',
  };
}
