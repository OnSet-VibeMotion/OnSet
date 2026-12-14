/**
 * 单图语义分层与 2.5D 视差（layered25d）使用的 FFmpeg / ffprobe 静态图与视频管道操作。
 * 遵循 CONVENTIONS.md：全部 ffmpeg / ffprobe 调用集中在 mediaprobe 包内。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CropRect } from './image';
import { encodePngRgb, type RgbImage } from './png_codec';
import type { Toolchain } from './toolchain';

function tempSibling(dest: string, ext: string): string {
  const dir = path.dirname(dest);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `.onset-layer-${process.pid}-${crypto.randomBytes(6).toString('hex')}${ext}`);
}

/** 使用 ffprobe 读取静态图片（PNG / JPEG / WebP 等）的像素宽高。 */
export function probeImageDimensions(t: Toolchain, file: string): { width: number; height: number } {
  const media = t.probe(file);
  if (!media.video || media.video.width_px <= 0 || media.video.height_px <= 0) {
    throw new Error(`无法读取图片尺寸：${file}`);
  }
  return { width: media.video.width_px, height: media.video.height_px };
}

/** 将源图按精确像素矩形中心裁切并保存为 PNG（原子落盘）。 */
export async function cropImageToPng(
  t: Toolchain,
  source: string,
  rect: CropRect,
  destPng: string,
  signal?: AbortSignal,
): Promise<void> {
  for (const v of [rect.x, rect.y, rect.w, rect.h]) {
    if (!Number.isSafeInteger(v) || v < 0) {
      throw new Error(`cropImageToPng: 裁切矩形必须为非负整数：${JSON.stringify(rect)}`);
    }
  }
  if (rect.w <= 0 || rect.h <= 0) {
    throw new Error(`cropImageToPng: 裁切宽高必须大于 0：${JSON.stringify(rect)}`);
  }
  const tmp = tempSibling(destPng, '.png');
  try {
    const ran = await t.runAsync(
      t.ffmpegPath(),
      [
        '-v',
        'error',
        '-nostdin',
        '-y',
        '-i',
        source,
        '-vf',
        `crop=${rect.w}:${rect.h}:${rect.x}:${rect.y}`,
        '-frames:v',
        '1',
        '-pix_fmt',
        'rgba',
        '-c:v',
        'png',
        tmp,
      ],
      { signal, captureStderr: true },
    );
    if (ran.error) {
      throw new Error(`裁切图片 ${source} 失败：${ran.error}：${ran.stderr.toString('utf8').trim()}`);
    }
    fs.renameSync(tmp, destPng);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** 将任意格式静态图归一化为 8-bit 非交错 RGBA PNG（可选指定目标宽高），原子落盘。 */
export async function convertImageToPngRgba(
  t: Toolchain,
  source: string,
  destPng: string,
  opts: { width?: number; height?: number; signal?: AbortSignal } = {},
): Promise<void> {
  const args = ['-v', 'error', '-nostdin', '-y', '-i', source];
  if (opts.width && opts.height) {
    args.push('-vf', `scale=${Math.round(opts.width)}:${Math.round(opts.height)}:flags=lanczos`);
  }
  const tmp = tempSibling(destPng, '.png');
  args.push('-frames:v', '1', '-pix_fmt', 'rgba', '-c:v', 'png', tmp);
  try {
    const ran = await t.runAsync(t.ffmpegPath(), args, { signal: opts.signal, captureStderr: true });
    if (ran.error) {
      throw new Error(`转换 RGBA PNG 失败（${source}）：${ran.error}：${ran.stderr.toString('utf8').trim()}`);
    }
    fs.renameSync(tmp, destPng);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** 将纯 Node RGB 图像编码为高质量 JPEG（原子落盘，用于 QA 对比图与联系表）。 */
export async function encodeRgbImageToJpeg(
  t: Toolchain,
  img: RgbImage,
  destJpg: string,
  quality = 3,
  signal?: AbortSignal,
): Promise<void> {
  const tmpPng = tempSibling(destJpg, '.png');
  const tmpJpg = tempSibling(destJpg, '.jpg');
  try {
    fs.writeFileSync(tmpPng, encodePngRgb(img));
    const ran = await t.runAsync(
      t.ffmpegPath(),
      ['-v', 'error', '-nostdin', '-y', '-i', tmpPng, '-frames:v', '1', '-q:v', String(quality), tmpJpg],
      { signal, captureStderr: true },
    );
    if (ran.error) {
      throw new Error(`编码 JPEG 失败（${destJpg}）：${ran.error}：${ran.stderr.toString('utf8').trim()}`);
    }
    fs.renameSync(tmpJpg, destJpg);
  } finally {
    fs.rmSync(tmpPng, { force: true });
    fs.rmSync(tmpJpg, { force: true });
  }
}
