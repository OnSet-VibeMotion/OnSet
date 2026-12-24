import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { envMap } from '../envutil';
import { newToolchain, type Toolchain } from '../mediaprobe';
import { type RgbFrame, runFFmpeg } from '../mediaprobe/rgb_frames';

export function toolchain(): Toolchain {
  return newToolchain(envMap());
}

export const hasFfmpeg = (() => {
  try {
    toolchain().ffmpegPath();
    return true;
  } catch {
    return false;
  }
})();

export function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'onset-mimic-test-'));
}

export function ffmpeg(args: string[]): void {
  runFFmpeg(toolchain(), args);
}

export function multiShotVideo(file: string, colors = ['#101820', '#e63946', '#f1faee'], fps = 10): void {
  const args: string[] = [];
  for (const color of colors)
    args.push('-f', 'lavfi', '-i', `color=c=${color.replace('#', '0x')}:s=160x90:r=${fps}:d=1`);
  const labels = colors.map((_, index) => `[${index}:v]`).join('');
  args.push(
    '-filter_complex',
    `${labels}concat=n=${colors.length}:v=1:a=0,format=yuv420p[v]`,
    '-map',
    '[v]',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-crf',
    '18',
    '-g',
    String(fps),
    '-keyint_min',
    String(fps),
    '-sc_threshold',
    '0',
    file,
  );
  ffmpeg(args);
}

export function movingVideo(file: string): void {
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'color=c=0x101820:s=160x90:r=10:d=1',
    '-f',
    'lavfi',
    '-i',
    'color=c=white:s=20x20:r=10:d=1',
    '-filter_complex',
    '[0:v][1:v]overlay=x=10+100*t:y=30:shortest=1,format=yuv420p[v]',
    '-map',
    '[v]',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-crf',
    '18',
    file,
  ]);
}

export function rgbFrame(colors: readonly string[]): RgbFrame {
  const rgb = new Uint8Array(colors.length * 3);
  colors.forEach((hex, index) => {
    for (let channel = 0; channel < 3; channel++)
      rgb[index * 3 + channel] = Number.parseInt(hex.slice(1 + channel * 2, 3 + channel * 2), 16);
  });
  return { frame: 0, width: colors.length, height: 1, rgb };
}
