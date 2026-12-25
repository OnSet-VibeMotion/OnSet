import fs from 'node:fs';
import path from 'node:path';
import { type BlenderEnv, defaultExecFile, type ExecFileFn, resultCode, resultError } from './exec';

export interface RenderedFrame {
  frame: number;
  path: string;
  sec_per_image?: number;
}

export interface EncodeFramesOptions {
  frames: RenderedFrame[];
  output: string;
  fps: number;
  transparent: boolean;
  alphaFormat?: 'webm' | 'png';
  ffmpegPath?: string;
  env?: BlenderEnv;
  signal?: AbortSignal;
  timeoutMs?: number;
  execFileFn?: ExecFileFn;
}

function checkedFrames(frames: RenderedFrame[]): RenderedFrame[] {
  if (frames.length === 0) throw new Error('Blender 没有返回可编码的帧');
  const sorted = [...frames].sort((a, b) => a.frame - b.frame);
  for (let i = 0; i < sorted.length; i++) {
    const item = sorted[i]!;
    if (!Number.isInteger(item.frame) || item.frame < 1) throw new Error(`非法 Blender 帧号：${item.frame}`);
    if (i > 0 && item.frame !== sorted[i - 1]!.frame + 1) {
      throw new Error('MP4/WebM 编码要求连续帧；请使用 1-N 帧范围或保留 PNG 序列');
    }
    if (path.basename(item.path) !== `frame-${String(item.frame).padStart(6, '0')}.png`) {
      throw new Error(`Blender 输出帧命名不符合 frame-%06d.png：${item.path}`);
    }
    if (!fs.existsSync(item.path) || fs.statSync(item.path).size === 0)
      throw new Error(`Blender 输出帧不存在或为空：${item.path}`);
  }
  return sorted;
}

/** Encode exactly the frames Blender reported; FFmpeg receives no shell-interpolated input. */
export async function encodeBlenderFrames(opts: EncodeFramesOptions): Promise<string> {
  const frames = checkedFrames(opts.frames);
  if (!Number.isInteger(opts.fps) || opts.fps < 1 || opts.fps > 240) throw new Error('fps 必须是 1..240 的整数');
  if (opts.transparent && opts.alphaFormat === 'png') return path.dirname(frames[0]!.path);
  fs.mkdirSync(path.dirname(opts.output), { recursive: true });
  const input = path.join(path.dirname(frames[0]!.path), 'frame-%06d.png');
  const args = [
    '-v',
    'error',
    '-nostdin',
    '-y',
    '-framerate',
    String(opts.fps),
    '-start_number',
    String(frames[0]!.frame),
    '-i',
    input,
    '-frames:v',
    String(frames.length),
    '-an',
  ];
  if (opts.transparent) {
    args.push('-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-crf', '18', '-b:v', '0', '-row-mt', '1');
  } else {
    args.push('-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-pix_fmt', 'yuv420p', '-movflags', '+faststart');
  }
  args.push(opts.output);
  const exec = opts.execFileFn ?? defaultExecFile;
  const result = await exec(opts.ffmpegPath || opts.env?.FFMPEG || 'ffmpeg', args, {
    env: opts.env,
    timeoutMs: opts.timeoutMs ?? 3_600_000,
    signal: opts.signal,
  });
  if (resultCode(result) !== 0) throw new Error(resultError(result, 'FFmpeg 编码 Blender 帧序列失败'));
  if (!fs.existsSync(opts.output) || fs.statSync(opts.output).size === 0) {
    throw new Error(`FFmpeg 未生成有效视频：${opts.output}`);
  }
  return opts.output;
}
