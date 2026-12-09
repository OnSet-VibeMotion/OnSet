/**
 * 品牌片头/片尾无损拼接与字幕/章节时间轴偏移。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import type { MediaChapter } from './bumper';
import { formatFixed } from './gofmt';
import { commandError } from './run';
import type { Toolchain } from './toolchain';

function uniqueTempPath(dest: string, prefix: string, ext = path.extname(dest) || '.mp4'): string {
  const dir = path.dirname(dest);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `.${prefix}-${process.pid}-${crypto.randomBytes(6).toString('hex')}${ext}`);
}

function escapeFfMeta(text: string): string {
  return text.replace(/([=;#\\\n])/g, '\\$1');
}

function buildShiftedChaptersMetadata(chapters: readonly MediaChapter[], offsetSeconds: number): string {
  const lines = [';FFMETADATA1'];
  for (const ch of chapters) {
    const startMs = Math.max(0, Math.round((ch.startSeconds + offsetSeconds) * 1000));
    const endMs = Math.max(startMs, Math.round((ch.endSeconds + offsetSeconds) * 1000));
    lines.push('[CHAPTER]', 'TIMEBASE=1/1000', `START=${startMs}`, `END=${endMs}`);
    if (ch.title !== '') lines.push(`title=${escapeFfMeta(ch.title)}`);
  }
  return lines.join('\n') + '\n';
}

export interface ConcatBumperPartsOptions {
  parts: readonly string[];
  dest: string;
  withAudio: boolean;
  subtitleSource?: string;
  introOffsetSeconds?: number;
  chapters?: readonly MediaChapter[];
  signal?: AbortSignal;
}

/** 将主视频的音轨对齐到与视频流一致的时长（视频流 -c:v copy 零重编码），避免 concat demuxer 按偏长音轨偏移片尾时间戳。 */
export async function alignMainAudioToVideoDuration(
  t: Toolchain,
  srcVideo: string,
  dest: string,
  videoDurationSeconds: number,
  sampleRate: number,
  channels: number,
  signal?: AbortSignal,
): Promise<void> {
  const dur = formatFixed(Math.max(0.01, videoDurationSeconds), 6);
  await t.transcode(
    dest,
    [
      '-i',
      srcVideo,
      '-map',
      '0:v:0',
      '-map',
      '0:a:0',
      '-c:v',
      'copy',
      '-af',
      `apad,atrim=duration=${dur},asetpts=PTS-STARTPTS`,
      '-c:a',
      'aac',
      '-b:a',
      '384k',
      '-ar',
      String(sampleRate),
      '-ac',
      String(channels),
      '-t',
      dur,
      '-movflags',
      '+faststart',
    ],
    signal,
  );
}

/** 用 concat demuxer 无损拼接片段，并保持字幕轨与章节时间戳相对正片偏移精确对齐。 */
export async function concatBumperParts(t: Toolchain, opts: ConcatBumperPartsOptions): Promise<void> {
  if (opts.parts.length === 0) throw new Error('没有可拼接的片段');
  const listPath = uniqueTempPath(opts.dest, 'bumper-concat-list', '.txt');
  const metaPath =
    opts.chapters && opts.chapters.length > 0 ? uniqueTempPath(opts.dest, 'bumper-chapters', '.txt') : '';
  try {
    const lines = opts.parts.map((p) => {
      const normalized = path.resolve(p).split(path.sep).join('/').replaceAll("'", "'\\''");
      return `file '${normalized}'`;
    });
    atomicWrite(listPath, Buffer.from(lines.join('\n') + '\n', 'utf8'), 0o644);
    const args: string[] = ['-f', 'concat', '-safe', '0', '-i', listPath];
    let nextInputIdx = 1;
    let subInputIdx = -1;
    let metaInputIdx = -1;

    if (opts.subtitleSource) {
      const offset = opts.introOffsetSeconds ?? 0;
      if (offset > 0) args.push('-itsoffset', formatFixed(offset, 6));
      args.push('-i', opts.subtitleSource);
      subInputIdx = nextInputIdx++;
    }
    if (metaPath && opts.chapters && opts.chapters.length > 0) {
      const offset = opts.introOffsetSeconds ?? 0;
      atomicWrite(metaPath, Buffer.from(buildShiftedChaptersMetadata(opts.chapters, offset), 'utf8'), 0o644);
      args.push('-i', metaPath);
      metaInputIdx = nextInputIdx++;
    }

    args.push('-map', '0:v:0');
    if (opts.withAudio) args.push('-map', '0:a:0');
    if (subInputIdx >= 0) args.push('-map', `${subInputIdx}:s`);
    if (metaInputIdx >= 0) args.push('-map_metadata', String(metaInputIdx));
    args.push('-c', 'copy', '-movflags', '+faststart');

    const tmp = uniqueTempPath(opts.dest, 'bumper-out', path.extname(opts.dest) || '.mp4');
    try {
      const ran = await t.runAsync(t.ffmpegPath(), ['-v', 'error', '-nostdin', '-y', ...args, tmp], {
        signal: opts.signal,
        captureStderr: true,
      });
      if (ran.error) throw new Error(`品牌片头/片尾拼接失败：${commandError(ran, false)}`);
      fs.renameSync(tmp, opts.dest);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  } finally {
    fs.rmSync(listPath, { force: true });
    if (metaPath) fs.rmSync(metaPath, { force: true });
  }
}
