/**
 * Single-pass FFmpeg 16-bit RGB (`rgb48le`, never YUV) visual regression driver & same-image short-circuit.
 *
 * Inspired by NVIDIA NVlabs/nanolize (nanolize/product_visual.py & harness/common/ask.py), Apache-2.0.
 * Follows docs/dev/media-checks.md: all FFmpeg / ffprobe calls live in packages/engine/src/mediaprobe.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commandError, firstLine, run, runStream } from './run';
import type { Toolchain } from './toolchain';
import {
  type SameImageOptions,
  type SameImageResult,
  VisualDiffAccumulator,
  type VisualDiffOptions,
  type VisualDiffReport,
} from './visual_diff_core';

export * from './visual_diff_core';

const BlockedDemuxers = new Set(['hls', 'dash', 'concat', 'svg', 'tty', 'crypto', 'subfile', 'applehttp']);
const Rgb8Plain = new Set(['rgb24', 'bgr24', 'rgb0', 'bgr0', '0rgb', '0bgr', 'gbrp']);
const Rgb8Alpha = new Set(['rgba', 'bgra', 'argb', 'abgr', 'gbrap', 'pal8', 'ya8']);

interface ProbedStream {
  width: number;
  height: number;
  pixFmt: string;
  formatName: string;
}

function resolveSafeLocalFile(rawPath: string, label: string): string {
  if (!rawPath || rawPath.includes('\0')) throw new Error(`无效的${label}路径`);
  const resolved = path.resolve(rawPath);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch (err) {
    throw new Error(`无法读取${label}文件：${resolved}（${(err as Error).message}）`, { cause: err });
  }
  if (!stat.isFile()) throw new Error(`${label}路径不是常规文件：${resolved}`);
  return resolved;
}

function safeProbeVideo(t: Toolchain, filePath: string): ProbedStream {
  const ran = run(
    t.ffprobe,
    [
      '-v',
      'error',
      '-protocol_whitelist',
      'file',
      '-select_streams',
      'v:0',
      '-show_entries',
      'format=format_name:stream=width,height,pix_fmt',
      '-print_format',
      'json',
      filePath,
    ],
    t.env,
  );
  if (ran.error) throw new Error(`无法探测媒体文件 ${filePath}：${firstLine(commandError(ran))}`);
  const parsed = JSON.parse(ran.stdout.toString('utf8')) as {
    format?: { format_name?: string };
    streams?: Array<{ width?: number; height?: number; pix_fmt?: string }>;
  };
  const formatName = String(parsed.format?.format_name ?? '');
  for (const part of formatName.split(',')) {
    const trimmed = part.trim().toLowerCase();
    if (BlockedDemuxers.has(trimmed)) throw new Error(`拒绝高风险媒体容器格式 "${trimmed}"：${filePath}`);
  }
  const stream = parsed.streams?.[0];
  if (!stream || typeof stream.width !== 'number' || typeof stream.height !== 'number') {
    throw new Error(`文件不包含有效视频流：${filePath}`);
  }
  if (stream.width < 1 || stream.height < 1) throw new Error(`媒体尺寸无效：${filePath}`);
  return { width: stream.width, height: stream.height, pixFmt: String(stream.pix_fmt ?? ''), formatName };
}

/**
 * Lift an input stream to bit-exact 16-bit `rgb48le` without YUV crosstalk.
 * On FFmpeg 6.0, bare `-pix_fmt rgb48le` routes 8-bit RGB through swscale with ~1-level error;
 * explicit plane extraction + `val*257/256` LUT guarantees exact `v -> v * 257` mapping.
 */
function buildRgb48FilterChain(inputIndex: number, tag: string, pixFmt: string): string {
  const fmt = pixFmt.toLowerCase();
  const base = `[${inputIndex}:v:0]settb=1,setpts=N`;
  if (Rgb8Plain.has(fmt) || Rgb8Alpha.has(fmt)) {
    const prep = fmt === 'rgb24' || fmt === 'rgba' ? '' : 'format=rgb24,';
    return (
      `${base},${prep}extractplanes=r+g+b[${tag}r][${tag}g][${tag}b];` +
      `[${tag}g][${tag}b][${tag}r]mergeplanes=0x001020:yuv444p,setrange=tv,format=yuv444p16le,` +
      `lut=c0=val*257/256:c1=val*257/256:c2=val*257/256,mergeplanes=0x000102:gbrp16le,format=rgb48le[${tag}]`
    );
  }
  if (fmt === 'gray') {
    return (
      `${base},mergeplanes=0x000000:yuv444p,setrange=tv,format=yuv444p16le,` +
      `lut=c0=val*257/256:c1=val*257/256:c2=val*257/256,mergeplanes=0x000102:gbrp16le,format=rgb48le[${tag}]`
    );
  }
  if (fmt === 'gray16le' || fmt === 'gray16be') {
    return `${base},format=gray16le,mergeplanes=0x000000:gbrp16le,format=rgb48le[${tag}]`;
  }
  return `${base},format=rgb48le[${tag}]`;
}

function bufferToU16Le(buf: Buffer, sampleCount: number): Uint16Array {
  if (os.endianness() === 'LE' && buf.byteOffset % 2 === 0) {
    return new Uint16Array(buf.buffer, buf.byteOffset, sampleCount);
  }
  const out = new Uint16Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) out[i] = buf.readUInt16LE(i * 2);
  return out;
}

/** Single-pass FFmpeg 16-bit RGB (`rgb48le`) comparison of two local images or videos. */
export async function compareVisualDiff(
  t: Toolchain,
  referencePath: string,
  candidatePath: string,
  opts: VisualDiffOptions = {},
): Promise<VisualDiffReport> {
  const refPath = resolveSafeLocalFile(referencePath, '参考媒体');
  const candPath = resolveSafeLocalFile(candidatePath, '候选媒体');
  const refMeta = safeProbeVideo(t, refPath);
  const candMeta = safeProbeVideo(t, candPath);
  if (refMeta.width !== candMeta.width || refMeta.height !== candMeta.height) {
    throw new Error(
      `参考与候选分辨率不一致：${refMeta.width}x${refMeta.height} vs ${candMeta.width}x${candMeta.height}`,
    );
  }
  const { width, height } = refMeta;
  const sampleCount = width * height * 3;
  const halfBytes = sampleCount * 2;
  const pairBytes = halfBytes * 2;
  const acc = new VisualDiffAccumulator(width, height);
  const fc = [
    buildRgb48FilterChain(0, 'ref', refMeta.pixFmt),
    buildRgb48FilterChain(1, 'cand', candMeta.pixFmt),
    '[ref][cand]vstack=inputs=2:shortest=1',
  ].join(';');

  let pending: Buffer = Buffer.alloc(0);
  let callbackErr: unknown = null;
  const res = await runStream(
    t.ffmpegPath(),
    [
      '-v',
      'error',
      '-nostdin',
      '-noautorotate',
      '-protocol_whitelist',
      'file',
      '-i',
      refPath,
      '-noautorotate',
      '-protocol_whitelist',
      'file',
      '-i',
      candPath,
      '-filter_complex',
      fc,
      '-an',
      '-sn',
      '-dn',
      '-pix_fmt',
      'rgb48le',
      '-f',
      'rawvideo',
      '-',
    ],
    t.env,
    {
      signal: opts.signal,
      onStdout: (chunk) => {
        if (callbackErr) return;
        try {
          pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
          while (pending.length >= pairBytes) {
            const refBuf = pending.subarray(0, halfBytes);
            const candBuf = pending.subarray(halfBytes, pairBytes);
            acc.pushFrame(bufferToU16Le(refBuf, sampleCount), bufferToU16Le(candBuf, sampleCount));
            pending = pending.subarray(pairBytes);
          }
        } catch (err) {
          callbackErr = err;
        }
      },
    },
  );
  opts.signal?.throwIfAborted();
  if (callbackErr) throw callbackErr;
  if (res.error) throw new Error(`16-bit RGB 视觉比对失败：${firstLine(res.stderrTail || res.error)}`);
  if (pending.length !== 0) throw new Error(`16-bit RGB 解码流不完整：尾部 ${pending.length} 字节`);
  if (acc.rows.length === 0) throw new Error('未能解码出可比对的视频帧');
  return acc.finish(refPath, candPath, opts);
}

/** Same-image short-circuit check (`mean < 0.10 && peak <= 2` on 0..255 scale). Never throws on size mismatch. */
export async function isSameImage(
  t: Toolchain,
  pathA: string,
  pathB: string,
  opts: SameImageOptions = {},
): Promise<SameImageResult> {
  try {
    const report = await compareVisualDiff(t, pathA, pathB, {
      sameMean: opts.mean,
      samePeak: opts.peak,
      signal: opts.signal,
    });
    return {
      same: report.same_image,
      mean: report.summary.same_mean,
      peak: report.summary.same_peak,
      share_over_8: report.summary.share_over_8,
      width: report.width,
      height: report.height,
    };
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    return {
      same: false,
      mean: Number.POSITIVE_INFINITY,
      peak: 255,
      share_over_8: 1,
      width: 0,
      height: 0,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}
