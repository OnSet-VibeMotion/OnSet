/**
 * 半分辨率 ultrafast 预览视频编码（供 scene --preview 快速预览模式使用）。
 * 遵循 docs/dev/media-checks.md：所有 FFmpeg 调用集中在 mediaprobe 包内。
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Toolchain } from './toolchain';

export const DefaultPreviewCRF = 28;
export const PreviewX264Preset = 'ultrafast';

/** 计算半分辨率且宽高均为 ≥2 偶数的预览尺寸（如 1920×1080 -> 960×540，1080×1920 -> 540×960）。 */
export function computePreviewDimensions(widthPx: number, heightPx: number): { widthPx: number; heightPx: number } {
  const evenHalf = (v: number): number => {
    const half = Math.max(2, Math.round(Math.max(2, v) / 2));
    return Math.max(2, Math.floor(half / 2) * 2);
  };
  return { widthPx: evenHalf(widthPx), heightPx: evenHalf(heightPx) };
}

function uniqueTempMp4(dest: string, prefix: string): string {
  const dir = path.dirname(dest);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `.${prefix}-${process.pid}-${crypto.randomBytes(6).toString('hex')}.mp4`);
}

export interface EncodePreviewMp4Options {
  dest: string;
  widthPx: number;
  heightPx: number;
  fps: number;
  totalFrames: number;
  crf?: number;
  signal?: AbortSignal;
  writeFrames: (writePng: (png: Buffer) => Promise<void>, signal: AbortSignal) => Promise<void>;
}

/** 将 PNG 帧流以 ultrafast x264 编码为半分辨率静音预览 MP4 并原子落盘。 */
export async function encodePreviewVideoFromPngPipe(t: Toolchain, opts: EncodePreviewMp4Options): Promise<void> {
  const ffmpeg = t.ffmpegPath();
  const crf = opts.crf ?? DefaultPreviewCRF;
  const tmp = uniqueTempMp4(opts.dest, 'preview-enc');
  const args = [
    '-v',
    'error',
    '-nostdin',
    '-y',
    '-f',
    'image2pipe',
    '-vcodec',
    'png',
    '-framerate',
    String(opts.fps),
    '-i',
    'pipe:0',
    '-frames:v',
    String(opts.totalFrames),
    '-r',
    String(opts.fps),
    '-fps_mode',
    'cfr',
    '-vf',
    `scale=${opts.widthPx}:${opts.heightPx}:flags=fast_bilinear`,
    '-c:v',
    'libx264',
    '-preset',
    PreviewX264Preset,
    '-crf',
    String(crf),
    '-pix_fmt',
    'yuv420p',
    '-an',
    '-movflags',
    '+faststart',
    tmp,
  ];

  try {
    const child = spawn(ffmpeg, args, {
      env: t.env,
      signal: opts.signal,
      killSignal: 'SIGKILL',
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    const stderrChunks: Buffer[] = [];
    child.stderr?.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
    const stdin = child.stdin!;
    const encoderAbort = new AbortController();
    const onParentAbort = () => encoderAbort.abort(opts.signal?.reason ?? new Error('预览编码已取消'));
    if (opts.signal) {
      if (opts.signal.aborted) onParentAbort();
      else opts.signal.addEventListener('abort', onParentAbort, { once: true });
    }
    let pipeDone = false;
    let pipeError: Error | null = null;
    const pipeWaiters = new Set<(err: Error) => void>();
    const failPipe = (err: Error) => {
      if (pipeDone) return;
      pipeDone = true;
      pipeError = err;
      if (!encoderAbort.signal.aborted) encoderAbort.abort(err);
      for (const wake of pipeWaiters) wake(err);
      pipeWaiters.clear();
    };
    const exitPromise = new Promise<{ code: number | null; err?: Error }>((resolve) => {
      child.once('error', (err) => {
        failPipe(err);
        resolve({ code: null, err });
      });
      child.once('close', (code) => {
        const msg = Buffer.concat(stderrChunks).toString('utf8').trim() || `exit ${code}`;
        failPipe(new Error(`FFmpeg 预览编码提前退出：${msg}`));
        resolve({ code });
      });
    });
    stdin.once('error', (err) => failPipe(err));
    stdin.once('close', () => failPipe(new Error('FFmpeg 预览输入管道提前关闭')));

    const writePng = async (png: Buffer): Promise<void> => {
      opts.signal?.throwIfAborted();
      if (pipeDone || stdin.destroyed || stdin.writableEnded) {
        throw pipeError ?? new Error('FFmpeg 预览输入管道已关闭');
      }
      if (!stdin.write(png)) {
        await new Promise<void>((resolve, reject) => {
          if (pipeDone) {
            reject(pipeError ?? new Error('FFmpeg 预览输入管道已关闭'));
            return;
          }
          const onDrain = () => {
            cleanup();
            resolve();
          };
          const onFail = (err: Error) => {
            cleanup();
            reject(err);
          };
          const cleanup = () => {
            stdin.off('drain', onDrain);
            pipeWaiters.delete(onFail);
          };
          stdin.once('drain', onDrain);
          pipeWaiters.add(onFail);
        });
      }
    };

    let writeErr: unknown = null;
    try {
      const abortPromise = new Promise<never>((_, reject) => {
        if (encoderAbort.signal.aborted) {
          reject(pipeError ?? encoderAbort.signal.reason ?? new Error('FFmpeg 预览编码提前退出'));
          return;
        }
        encoderAbort.signal.addEventListener(
          'abort',
          () => reject(pipeError ?? encoderAbort.signal.reason ?? new Error('FFmpeg 预览编码提前退出')),
          { once: true },
        );
      });
      const producerPromise = Promise.resolve().then(() => opts.writeFrames(writePng, encoderAbort.signal));
      producerPromise.catch(() => {});
      await Promise.race([producerPromise, abortPromise]);
    } catch (e) {
      writeErr = e;
    } finally {
      opts.signal?.removeEventListener('abort', onParentAbort);
      if (!stdin.destroyed && !stdin.writableEnded) stdin.end();
    }
    const { code, err } = await exitPromise;
    if (err || code !== 0) {
      const msg = Buffer.concat(stderrChunks).toString('utf8').trim() || err?.message || `exit ${code}`;
      throw new Error(`编码半分辨率预览视频失败：${msg}`);
    }
    if (writeErr) throw writeErr;
    fs.renameSync(tmp, opts.dest);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** 将源视频快速转码为半分辨率 ultrafast 预览 MP4 并原子落盘。 */
export async function transcodeHalfResPreview(
  t: Toolchain,
  srcVideo: string,
  dest: string,
  opts: { widthPx: number; heightPx: number; fps?: number; crf?: number; signal?: AbortSignal },
): Promise<void> {
  const crf = opts.crf ?? DefaultPreviewCRF;
  const fpsArgs = opts.fps && opts.fps > 0 ? ['-r', String(opts.fps), '-fps_mode', 'cfr'] : [];
  await t.transcode(
    dest,
    [
      '-i',
      srcVideo,
      '-vf',
      `scale=${opts.widthPx}:${opts.heightPx}:flags=fast_bilinear`,
      ...fpsArgs,
      '-c:v',
      'libx264',
      '-preset',
      PreviewX264Preset,
      '-crf',
      String(crf),
      '-pix_fmt',
      'yuv420p',
      '-an',
      '-movflags',
      '+faststart',
    ],
    opts.signal,
  );
}
