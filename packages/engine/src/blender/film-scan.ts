import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { envMap } from '../envutil';
import { compareBytes } from '../gojson';
import { decodeRgbFrames } from '../mediaprobe/rgb_frames';
import { commandError, firstLine } from '../mediaprobe/run';
import { newToolchain, type Toolchain } from '../mediaprobe/toolchain';
import { FilmFlickerAccumulator, type FlickerAnalysis } from './film-scan-core';
import { absolutePath } from './paths';

export type { FlickerAnalysis, FlickerFrame } from './film-scan-core';
export { analyzeFlickerFrames, FilmFlickerAccumulator } from './film-scan-core';

export interface FilmScanOptions {
  env?: Record<string, string | undefined>;
  toolchain?: Toolchain;
  width?: number;
  height?: number;
  madMult?: number;
  lumaThreshold?: number;
  contactSheet?: string;
  signal?: AbortSignal;
  tempRoot?: string;
}

export interface FilmScanReport extends FlickerAnalysis {
  ok: true;
  input: string;
  input_kind: 'video' | 'png_sequence';
  width: number;
  height: number;
  frame_count: number;
  contact_sheet?: string;
}

export function pngDirectory(input: string): string[] | null {
  if (!fs.statSync(input).isDirectory()) return null;
  const files = fs
    .readdirSync(input)
    .filter((name) => name.toLowerCase().endsWith('.png'))
    .sort(compareBytes);
  if (files.length === 0) throw new Error('PNG 序列目录为空');
  return files;
}

function linkedSequence(files: string[], input: string, parent: string): string {
  const dir = path.join(parent, 'frames');
  fs.mkdirSync(dir);
  files.forEach((name, index) => {
    const source = fs.realpathSync(path.join(input, name));
    const target = path.join(dir, `${String(index + 1).padStart(6, '0')}.png`);
    try {
      fs.linkSync(source, target);
    } catch {
      fs.copyFileSync(source, target);
    }
  });
  return path.join(dir, '%06d.png');
}

function rejectSourceAlias(output: string, input: string, pngs: string[] | null): void {
  const sources = pngs ? pngs.map((name) => path.join(input, name)) : [input];
  const outputExists = fs.existsSync(output);
  const outputStat = outputExists ? fs.statSync(output) : null;
  const outputReal = outputExists ? fs.realpathSync(output) : null;
  for (const source of sources) {
    const sourceStat = outputStat ? fs.statSync(source) : null;
    const sameInode =
      outputStat &&
      sourceStat &&
      sourceStat.ino !== 0 &&
      outputStat.dev === sourceStat.dev &&
      outputStat.ino === sourceStat.ino;
    if (source === output || sameInode || (outputReal && fs.realpathSync(source) === outputReal))
      throw new Error(`contactSheet 不能覆盖输入源帧：${source}`);
  }
}

/** Decode through mediaprobe only. PNG inputs use deterministic temporary hard links (or copies). */
export async function scanFilmFlicker(inputPath: string, opts: FilmScanOptions = {}): Promise<FilmScanReport> {
  const input = absolutePath(inputPath, 'input');
  if (!fs.existsSync(input)) throw new Error(`input 不存在：${input}`);
  const width = opts.width ?? 160;
  const height = opts.height ?? 90;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1)
    throw new Error('扫描尺寸必须是正整数');
  const environment = opts.env
    ? Object.fromEntries(
        Object.entries(opts.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
      )
    : envMap();
  const toolchain = opts.toolchain ?? newToolchain(environment);
  const temporary = fs.mkdtempSync(path.join(opts.tempRoot ?? os.tmpdir(), 'onset-film-scan-'));
  try {
    const pngs = pngDirectory(input);
    let contactSheet: string | undefined;
    if (opts.contactSheet) {
      contactSheet = absolutePath(opts.contactSheet, 'contactSheet');
      if (path.extname(contactSheet).toLowerCase() !== '.png') throw new Error('contactSheet 必须是 .png');
      rejectSourceAlias(contactSheet, input, pngs);
      fs.mkdirSync(path.dirname(contactSheet), { recursive: true });
    }
    const source = pngs ? linkedSequence(pngs, input, temporary) : input;
    const accumulator = new FilmFlickerAccumulator(opts.madMult, opts.lumaThreshold);
    let count = 0;
    await decodeRgbFrames(
      toolchain,
      source,
      width,
      height,
      (frame) => {
        accumulator.push(frame);
        count++;
      },
      opts.signal,
    );
    const analysis = accumulator.finish();
    if (contactSheet) {
      const ran = await toolchain.runAsync(
        toolchain.ffmpegPath(),
        [
          '-v',
          'error',
          '-nostdin',
          '-y',
          ...(pngs ? ['-framerate', '30'] : []),
          '-i',
          source,
          '-vf',
          `scale=${width}:${height}:flags=area,tpad=stop_mode=clone:stop_duration=1,tile=4x4:padding=4:margin=4`,
          '-frames:v',
          '1',
          '-f',
          'image2',
          '-update',
          '1',
          '-c:v',
          'png',
          contactSheet,
        ],
        { signal: opts.signal, captureStderr: true },
      );
      opts.signal?.throwIfAborted();
      if (ran.error) throw new Error(`FFmpeg 处理失败（${firstLine(commandError(ran))}）`);
      if (!fs.existsSync(contactSheet) || fs.statSync(contactSheet).size === 0) throw new Error('联系表没有产出内容');
    }
    opts.signal?.throwIfAborted();
    return {
      ok: true,
      input,
      input_kind: pngs ? 'png_sequence' : 'video',
      width,
      height,
      frame_count: count,
      ...analysis,
      ...(contactSheet ? { contact_sheet: contactSheet } : {}),
    };
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
