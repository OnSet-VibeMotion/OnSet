/**
 * Raw RGB24 frame-pipe encoder for deterministic scene rendering (e.g. linear-light motion blur).
 * Follows docs/dev/media-checks.md: all FFmpeg invocations live inside packages/engine/src/mediaprobe.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Toolchain } from './toolchain';

export const DefaultRawEncodeCRF = 18;
export const DefaultRawEncodePreset = 'medium';

export interface EncodeRawRgbMp4Options {
  dest: string;
  widthPx: number;
  heightPx: number;
  fps: number;
  totalFrames: number;
  crf?: number;
  preset?: string;
  signal?: AbortSignal;
  writeFrames: (writeRgb: (rgb: Uint8Array) => Promise<void>, signal: AbortSignal) => Promise<void>;
}

function uniqueTempMp4(dest: string, prefix: string): string {
  const dir = path.dirname(dest);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `.${prefix}-${process.pid}-${crypto.randomBytes(6).toString('hex')}.mp4`);
}

/**
 * Encode a stream of raw RGB24 buffers (`widthPx * heightPx * 3` bytes per frame)
 * into a silent H.264 `yuv420p` CFR MP4 and atomically move into `opts.dest`.
 */
export async function encodeRawRgbVideoFromPipe(t: Toolchain, opts: EncodeRawRgbMp4Options): Promise<void> {
  if (
    !Number.isSafeInteger(opts.widthPx) ||
    opts.widthPx < 2 ||
    !Number.isSafeInteger(opts.heightPx) ||
    opts.heightPx < 2
  ) {
    throw new Error(`无效的视频输出尺寸：${opts.widthPx}x${opts.heightPx}`);
  }
  if (!Number.isFinite(opts.fps) || opts.fps <= 0) {
    throw new Error(`无效的视频帧率：${opts.fps}`);
  }
  if (!Number.isSafeInteger(opts.totalFrames) || opts.totalFrames < 1) {
    throw new Error(`无效的总帧数：${opts.totalFrames}`);
  }

  const expectedFrameBytes = opts.widthPx * opts.heightPx * 3;
  const ffmpeg = t.ffmpegPath();
  const crf = opts.crf ?? DefaultRawEncodeCRF;
  const preset = opts.preset ?? DefaultRawEncodePreset;
  const tmp = uniqueTempMp4(opts.dest, 'rawrgb-enc');
  const args = [
    '-v',
    'error',
    '-nostdin',
    '-y',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-s',
    `${opts.widthPx}x${opts.heightPx}`,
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
    '-c:v',
    'libx264',
    '-preset',
    preset,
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
    const onParentAbort = () => encoderAbort.abort(opts.signal?.reason ?? new Error('视频编码已取消'));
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
        failPipe(new Error(`FFmpeg 编码提前退出：${msg}`));
        resolve({ code });
      });
    });
    stdin.once('error', (err) => failPipe(err));
    stdin.once('close', () => failPipe(new Error('FFmpeg 输入管道提前关闭')));

    const writeRgb = async (rgb: Uint8Array): Promise<void> => {
      opts.signal?.throwIfAborted();
      if (rgb.length !== expectedFrameBytes) {
        throw new Error(`RGB24 帧字节长度不匹配：期望 ${expectedFrameBytes}，实测 ${rgb.length}`);
      }
      if (pipeDone || stdin.destroyed || stdin.writableEnded) {
        throw pipeError ?? new Error('FFmpeg 输入管道已关闭');
      }
      // Copy frame bytes before queueing so callers can safely reuse their output buffer immediately.
      const chunk = Buffer.from(rgb);
      if (!stdin.write(chunk)) {
        await new Promise<void>((resolve, reject) => {
          if (pipeDone) {
            reject(pipeError ?? new Error('FFmpeg 输入管道已关闭'));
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
          reject(pipeError ?? encoderAbort.signal.reason ?? new Error('FFmpeg 编码提前退出'));
          return;
        }
        encoderAbort.signal.addEventListener(
          'abort',
          () => reject(pipeError ?? encoderAbort.signal.reason ?? new Error('FFmpeg 编码提前退出')),
          { once: true },
        );
      });
      const producerPromise = Promise.resolve().then(() => opts.writeFrames(writeRgb, encoderAbort.signal));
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
      throw new Error(`编码 RGB24 视频失败：${msg}`);
    }
    if (writeErr) throw writeErr;
    fs.renameSync(tmp, opts.dest);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
