/**
 * Clean-room handheld/phone realism filtergraphs inspired by garycaogan/gary-hometown-3d (MIT).
 * MIT attribution: Copyright (c) 2026 Gary (曹淦); https://github.com/garycaogan/gary-hometown-3d.
 * Independently implemented using documented FFmpeg filters; no upstream source code was copied.
 */
import fs from 'node:fs';
import path from 'node:path';
import { envMap } from '../../envutil';
import { newToolchain } from '../../mediaprobe';
import { commandError, firstLine } from '../../mediaprobe/run';

export const PhonePostPresets = ['handheld-natural', 'phone-night', 'cinema-35mm', 'clean-neutral'] as const;
export type PhonePostPreset = (typeof PhonePostPresets)[number];

export interface PhonePostOptions {
  preset?: PhonePostPreset;
  grain?: number;
  vignette?: boolean;
  crf?: number;
  bitrate?: string;
  env?: Record<string, string>;
  signal?: AbortSignal;
}

export interface PhonePostResult {
  outputVideo: string;
  preset: PhonePostPreset;
  filter: string;
}

interface Look {
  contrast: number;
  brightness: number;
  saturation: number;
  gamma: number;
  grain: number;
  vignette: boolean;
  crf: number;
}

const Looks: Record<PhonePostPreset, Look> = {
  'handheld-natural': {
    contrast: 1.025,
    brightness: -0.004,
    saturation: 0.97,
    gamma: 1.01,
    grain: 2,
    vignette: true,
    crf: 18,
  },
  'phone-night': {
    contrast: 1.015,
    brightness: 0.008,
    saturation: 0.88,
    gamma: 1.07,
    grain: 4,
    vignette: true,
    crf: 20,
  },
  'cinema-35mm': {
    contrast: 1.06,
    brightness: -0.008,
    saturation: 0.9,
    gamma: 0.98,
    grain: 3,
    vignette: true,
    crf: 18,
  },
  'clean-neutral': { contrast: 1, brightness: 0, saturation: 1, gamma: 1, grain: 0, vignette: false, crf: 17 },
};

function lookOf(opts: PhonePostOptions): { preset: PhonePostPreset; look: Look } {
  const preset = opts.preset ?? 'handheld-natural';
  if (!PhonePostPresets.includes(preset)) throw new Error(`未知 phone-post 预设：${preset}`);
  if (opts.grain !== undefined && (!Number.isFinite(opts.grain) || opts.grain < 0 || opts.grain > 20)) {
    throw new Error('grain 必须是 0..20 的有限数字');
  }
  if (opts.crf !== undefined && (!Number.isInteger(opts.crf) || opts.crf < 0 || opts.crf > 51)) {
    throw new Error('crf 必须是 0..51 的整数');
  }
  if (opts.bitrate !== undefined && !/^[1-9][0-9]*(?:\.[0-9]+)?[kKmM]?$/.test(opts.bitrate)) {
    throw new Error('bitrate 必须是正数码率，例如 2500k 或 6M');
  }
  if (opts.bitrate !== undefined && opts.crf !== undefined) throw new Error('bitrate 与 crf 不能同时指定');
  return {
    preset,
    look: {
      ...Looks[preset],
      grain: opts.grain ?? Looks[preset].grain,
      vignette: opts.vignette ?? Looks[preset].vignette,
    },
  };
}

/** A fixed noise seed and numeric formatting make the returned graph byte-for-byte deterministic. */
export function buildPhonePostFilter(opts: PhonePostOptions = {}): string {
  const { look } = lookOf(opts);
  const filters = [
    `eq=contrast=${look.contrast}:brightness=${look.brightness}:saturation=${look.saturation}:gamma=${look.gamma}`,
  ];
  if (look.grain > 0) filters.push(`noise=alls=${look.grain}:allf=t+u:all_seed=4173`);
  if (look.vignette) filters.push('vignette=angle=PI/12');
  filters.push('format=yuv420p');
  return filters.join(',');
}

/** Preserve every source audio stream by stream-copying it while only the first video stream is graded. */
export async function applyPhonePost(
  inputVideo: string,
  outputVideo: string,
  opts: PhonePostOptions = {},
): Promise<PhonePostResult> {
  const { preset, look } = lookOf(opts);
  const input = path.resolve(inputVideo);
  const output = path.resolve(outputVideo);
  if (!fs.statSync(input).isFile()) throw new Error('phone-post 输入必须是视频文件');
  if (input === output) throw new Error('phone-post 输出不能覆盖输入视频');
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const filter = buildPhonePostFilter(opts);
  const args = [
    '-v',
    'error',
    '-nostdin',
    '-y',
    '-i',
    input,
    '-map',
    '0:v:0',
    '-map',
    '0:a?',
    '-map_metadata',
    '0',
    '-vf',
    filter,
    '-c:v',
    'libx264',
    '-preset',
    'medium',
  ];
  if (opts.bitrate) args.push('-b:v', opts.bitrate);
  else args.push('-crf', String(opts.crf ?? look.crf));
  args.push('-c:a', 'copy', '-movflags', '+faststart', output);
  const toolchain = newToolchain(opts.env ?? envMap());
  opts.signal?.throwIfAborted();
  const ran = await toolchain.runAsync(toolchain.ffmpegPath(), args, { signal: opts.signal, captureStderr: true });
  opts.signal?.throwIfAborted();
  if (ran.error) throw new Error(`phone-post FFmpeg 处理失败（${firstLine(commandError(ran))}）`);
  if (!fs.statSync(output).isFile() || fs.statSync(output).size === 0) throw new Error('phone-post 未生成有效输出视频');
  return { outputVideo: output, preset, filter };
}
