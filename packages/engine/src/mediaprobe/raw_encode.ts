/**
 * Raw RGB24 / RGBA frame-pipe encoders for deterministic scene rendering (motion blur & WebGL fast-capture).
 * Follows docs/dev/media-checks.md: all FFmpeg invocations live inside packages/engine/src/mediaprobe.
 * RGBA BT.709 vflip encoder inspired by NVIDIA NVlabs/nanolize (nano-code2video/skill/assets/capture.cjs), Apache-2.0.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Toolchain } from './toolchain';

export const DefaultRawEncodeCRF = 18;
export const DefaultRawEncodePreset = 'medium';
export const DefaultRawRgbaEncodeCRF = 15;
export const DefaultRawRgbaEncodePreset = 'fast';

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

export interface EncodeRawRgbaMp4Options {
  dest: string;
  widthPx: number;
  heightPx: number;
  fps: number;
  totalFrames: number;
  crf?: number;
  preset?: string;
  /** Flip vertically (`-vf vflip`) for WebGL bottom-up `gl.readPixels` streams (default true). */
  vflip?: boolean;
  signal?: AbortSignal;
  writeFrames: (writeRgba: (rgba: Uint8Array) => Promise<void>, signal: AbortSignal) => Promise<void>;
}

function uniqueTempMp4(dest: string, prefix: string): string {
  const dir = path.dirname(dest);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `.${prefix}-${process.pid}-${crypto.randomBytes(6).toString('hex')}.mp4`);
}

function validateRawDims(widthPx: number, heightPx: number, fps: number, totalFrames: number): void {
  if (!Number.isSafeInteger(widthPx) || widthPx < 2 || !Number.isSafeInteger(heightPx) || heightPx < 2) {
    throw new Error(`无效的视频输出尺寸：${widthPx}x${heightPx}`);
  }
  if (!Number.isFinite(fps) || fps <= 0) throw new Error(`无效的视频帧率：${fps}`);
  if (!Number.isSafeInteger(totalFrames) || totalFrames < 1) throw new Error(`无效的总帧数：${totalFrames}`);
}

interface RawPipeSpec {
  dest: string;
  prefix: string;
  label: string;
  expectedFrameBytes: number;
  totalFrames: number;
  args: string[];
  signal?: AbortSignal;
  writeFrames: (writeFrame: (buf: Uint8Array) => Promise<void>, signal: AbortSignal) => Promise<void>;
  requireExactFrameCount?: boolean;
}

async function runRawPipeEncoder(t: Toolchain, spec: RawPipeSpec): Promise<void> {
  const ffmpeg = t.ffmpegPath();
  const tmp = uniqueTempMp4(spec.dest, spec.prefix);
  const fullArgs = [...spec.args, tmp];

  try {
    const child = spawn(ffmpeg, fullArgs, {
      env: t.env,
      signal: spec.signal,
      killSignal: 'SIGKILL',
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    const stderrChunks: Buffer[] = [];
    child.stderr?.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
    const stdin = child.stdin!;
    const encoderAbort = new AbortController();
    const onParentAbort = () => encoderAbort.abort(spec.signal?.reason ?? new Error('视频编码已取消'));
    if (spec.signal) {
      if (spec.signal.aborted) onParentAbort();
      else spec.signal.addEventListener('abort', onParentAbort, { once: true });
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

    let writtenFrames = 0;
    const writeFrame = async (buf: Uint8Array): Promise<void> => {
      spec.signal?.throwIfAborted();
      if (buf.length !== spec.expectedFrameBytes) {
        throw new Error(`${spec.label} 帧字节长度不匹配：期望 ${spec.expectedFrameBytes}，实测 ${buf.length}`);
      }
      if (pipeDone || stdin.destroyed || stdin.writableEnded) {
        throw pipeError ?? new Error('FFmpeg 输入管道已关闭');
      }
      // Copy frame bytes before queueing so callers can safely reuse their output buffer immediately.
      const chunk = Buffer.from(buf);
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
      writtenFrames++;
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
      const producerPromise = Promise.resolve().then(() => spec.writeFrames(writeFrame, encoderAbort.signal));
      producerPromise.catch(() => {});
      await Promise.race([producerPromise, abortPromise]);
    } catch (e) {
      writeErr = e;
    } finally {
      spec.signal?.removeEventListener('abort', onParentAbort);
      if (!stdin.destroyed && !stdin.writableEnded) stdin.end();
    }

    const { code, err } = await exitPromise;
    if (err || code !== 0) {
      const msg = Buffer.concat(stderrChunks).toString('utf8').trim() || err?.message || `exit ${code}`;
      throw new Error(`编码 ${spec.label} 视频失败：${msg}`);
    }
    if (writeErr) throw writeErr;
    if (spec.requireExactFrameCount && writtenFrames !== spec.totalFrames) {
      throw new Error(`${spec.label} 帧数量不匹配：期望 ${spec.totalFrames}，实际写入 ${writtenFrames}`);
    }
    fs.renameSync(tmp, spec.dest);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * Encode a stream of raw RGB24 buffers (`widthPx * heightPx * 3` bytes per frame)
 * into a silent H.264 `yuv420p` CFR MP4 and atomically move into `opts.dest`.
 */
export async function encodeRawRgbVideoFromPipe(t: Toolchain, opts: EncodeRawRgbMp4Options): Promise<void> {
  validateRawDims(opts.widthPx, opts.heightPx, opts.fps, opts.totalFrames);
  const crf = opts.crf ?? DefaultRawEncodeCRF;
  const preset = opts.preset ?? DefaultRawEncodePreset;
  await runRawPipeEncoder(t, {
    dest: opts.dest,
    prefix: 'rawrgb-enc',
    label: 'RGB24',
    expectedFrameBytes: opts.widthPx * opts.heightPx * 3,
    totalFrames: opts.totalFrames,
    signal: opts.signal,
    writeFrames: opts.writeFrames,
    args: [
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
    ],
  });
}

/**
 * Encode a stream of raw RGBA buffers (`widthPx * heightPx * 4` bytes per frame)
 * with optional vertical flip and BT.709 `tv` range tags into a silent H.264 MP4.
 */
export async function encodeRawRgbaVideoFromPipe(t: Toolchain, opts: EncodeRawRgbaMp4Options): Promise<void> {
  validateRawDims(opts.widthPx, opts.heightPx, opts.fps, opts.totalFrames);
  const crf = opts.crf ?? DefaultRawRgbaEncodeCRF;
  const preset = opts.preset ?? DefaultRawRgbaEncodePreset;
  const vflip = opts.vflip !== false;
  const vf = `${vflip ? 'vflip,' : ''}scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv`;
  await runRawPipeEncoder(t, {
    dest: opts.dest,
    prefix: 'rawrgba-enc',
    label: 'RGBA',
    expectedFrameBytes: opts.widthPx * opts.heightPx * 4,
    totalFrames: opts.totalFrames,
    signal: opts.signal,
    writeFrames: opts.writeFrames,
    requireExactFrameCount: true,
    args: [
      '-v',
      'error',
      '-nostdin',
      '-y',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-s',
      `${opts.widthPx}x${opts.heightPx}`,
      '-framerate',
      String(opts.fps),
      '-i',
      'pipe:0',
      '-frames:v',
      String(opts.totalFrames),
      '-vf',
      vf,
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
      '-color_primaries',
      'bt709',
      '-colorspace',
      'bt709',
      '-color_trc',
      'bt709',
      '-color_range',
      'tv',
      '-x264-params',
      'colorprim=bt709:transfer=bt709:colormatrix=bt709:fullrange=off',
      '-an',
      '-movflags',
      '+faststart',
    ],
  });
}
