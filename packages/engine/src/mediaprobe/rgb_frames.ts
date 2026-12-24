import fs from 'node:fs';
import path from 'node:path';
import { commandError, firstLine, run, runStream } from './run';
import type { Toolchain } from './toolchain';

export interface RgbFrame {
  frame: number;
  width: number;
  height: number;
  rgb: Uint8Array;
}

/** Run FFmpeg through the resolved OnSet toolchain, never through a shell. */
export function runFFmpeg(t: Toolchain, args: string[]): void {
  const ran = run(t.ffmpegPath(), ['-v', 'error', '-nostdin', '-y', ...args], t.env);
  if (ran.error) throw new Error(`FFmpeg 处理失败（${firstLine(commandError(ran))}）`);
}

/** Stream a downscaled RGB24 decode without retaining the whole video in memory. */
export async function decodeRgbFrames(
  t: Toolchain,
  video: string,
  width: number,
  height: number,
  onFrame: (frame: RgbFrame) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1)
    throw new Error('RGB 解码尺寸必须是正整数');
  const frameBytes = width * height * 3;
  let pending: Buffer = Buffer.alloc(0);
  let index = 0;
  let callbackError: { error: unknown } | undefined;
  const result = await runStream(
    t.ffmpegPath(),
    [
      '-v',
      'error',
      '-nostdin',
      '-i',
      video,
      '-map',
      '0:v:0',
      '-vf',
      `scale=${width}:${height}:flags=area`,
      '-fps_mode',
      'passthrough',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      '-',
    ],
    t.env,
    {
      signal,
      onStdout: (chunk) => {
        if (callbackError) return;
        try {
          pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
          while (pending.length >= frameBytes) {
            const rgb = pending.subarray(0, frameBytes);
            onFrame({ frame: index++, width, height, rgb });
            pending = pending.subarray(frameBytes);
          }
        } catch (error) {
          callbackError = { error };
        }
      },
    },
  );
  signal?.throwIfAborted();
  if (callbackError) {
    const error = callbackError.error;
    throw new Error(`视频帧分析失败：${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (result.error) throw new Error(`视频帧解码失败：${video}（${firstLine(result.stderrTail || result.error)}）`);
  if (pending.length !== 0) throw new Error(`视频帧解码不完整：尾部 ${pending.length} 字节`);
  if (index === 0) throw new Error(`视频没有可解码的帧：${video}`);
}

// Keep the select expression and the whole Windows command line comfortably bounded.
const MaxExactFramesPerBatch = 256;

/** Exact zero-based extraction into fresh per-batch subdirectories, in sorted input order. */
export async function extractExactPngs(
  t: Toolchain,
  video: string,
  frames: readonly number[],
  workDir: string,
  width: number,
  signal?: AbortSignal,
): Promise<string[]> {
  const unique = [...new Set(frames)].sort((a, b) => a - b);
  if (unique.length === 0) throw new Error('至少需要一个抽帧帧号');
  if (unique.some((frame) => !Number.isSafeInteger(frame) || frame < 0)) throw new Error('抽帧帧号必须是非负安全整数');
  if (!Number.isSafeInteger(width) || width < 1) throw new Error('抽帧宽度必须是正整数');
  signal?.throwIfAborted();
  fs.mkdirSync(workDir, { recursive: true });
  const files: string[] = [];
  for (let offset = 0; offset < unique.length; offset += MaxExactFramesPerBatch) {
    signal?.throwIfAborted();
    const batch = unique.slice(offset, offset + MaxExactFramesPerBatch);
    const outputDir = fs.mkdtempSync(path.join(workDir, '.extract-'));
    const expression = batch.map((n) => `eq(n\\,${n})`).join('+');
    const ran = await t.runAsync(
      t.ffmpegPath(),
      [
        '-v',
        'error',
        '-nostdin',
        '-y',
        '-i',
        video,
        '-map',
        '0:v:0',
        '-vf',
        `select=${expression},scale=${width}:-2:flags=lanczos`,
        '-fps_mode',
        'vfr',
        '-frames:v',
        String(batch.length),
        '-pix_fmt',
        'rgb24',
        '-f',
        'image2',
        '-c:v',
        'png',
        path.join(outputDir, 'frame-%06d.png'),
      ],
      { signal, captureStderr: true },
    );
    signal?.throwIfAborted();
    if (ran.error) throw new Error(`精确抽帧失败（${firstLine(commandError(ran))}）`);
    files.push(
      ...batch.map((frame, index) => {
        const file = path.join(outputDir, `frame-${String(index + 1).padStart(6, '0')}.png`);
        if (!fs.existsSync(file) || fs.statSync(file).size === 0) throw new Error(`精确抽帧缺少第 ${frame} 帧`);
        return file;
      }),
    );
  }
  return files;
}
