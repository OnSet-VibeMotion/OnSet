import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { envMap } from '../envutil';
import { decodeRgbFrames, runFFmpeg } from '../mediaprobe/rgb_frames';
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

function pngDirectory(input: string): string[] | null {
  if (!fs.statSync(input).isDirectory()) return null;
  const files = fs
    .readdirSync(input)
    .filter((name) => name.toLowerCase().endsWith('.png'))
    .sort((a, b) => a.localeCompare(b));
  if (files.length === 0) throw new Error('PNG 序列目录为空');
  return files;
}

function linkedSequence(files: string[], input: string, parent: string): string {
  const dir = path.join(parent, 'frames');
  fs.mkdirSync(dir);
  files.forEach((name, index) => {
    const target = path.join(dir, `${String(index + 1).padStart(6, '0')}.png`);
    try {
      fs.linkSync(path.join(input, name), target);
    } catch {
      fs.copyFileSync(path.join(input, name), target);
    }
  });
  return path.join(dir, '%06d.png');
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
    let contactSheet: string | undefined;
    if (opts.contactSheet) {
      contactSheet = absolutePath(opts.contactSheet, 'contactSheet');
      if (path.extname(contactSheet).toLowerCase() !== '.png') throw new Error('contactSheet 必须是 .png');
      fs.mkdirSync(path.dirname(contactSheet), { recursive: true });
      runFFmpeg(toolchain, [
        ...(pngs ? ['-framerate', '30'] : []),
        '-i',
        source,
        '-vf',
        `scale=${width}:${height}:flags=area,tpad=stop_mode=clone:stop_duration=1,tile=4x4:padding=4:margin=4`,
        '-frames:v',
        '1',
        '-f',
        'image2',
        '-c:v',
        'png',
        contactSheet,
      ]);
      if (!fs.existsSync(contactSheet) || fs.statSync(contactSheet).size === 0) throw new Error('联系表没有产出内容');
    }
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
