import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { decodePngRgb } from './png_codec';
import { buildSeamSheet } from './seam_sheet';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const temps: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-seam-sheet-test-'));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** 用 FFmpeg 合成 3 段不同纯色拼接的 90 帧 30fps 测试 MP4（切点位于第 30 帧与第 60 帧）。 */
function makeTwoCutMp4(outFile: string): void {
  const r = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=#cc2222:s=320x240:r=30:d=1',
      '-f',
      'lavfi',
      '-i',
      'color=c=#22cc44:s=320x240:r=30:d=1',
      '-f',
      'lavfi',
      '-i',
      'color=c=#2244cc:s=320x240:r=30:d=1',
      '-filter_complex',
      '[0:v][1:v][2:v]concat=n=3:v=1:a=0',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      outFile,
    ],
    { encoding: 'utf8' },
  );
  if (r.status !== 0) throw new Error(`合成测试视频失败：${r.stderr}`);
}

describe.skipIf(!hasFfmpeg)('buildSeamSheet (needs ffmpeg)', () => {
  it('renders a 3-column [k-1 | 50% overlay | k] seam sheet PNG with accurate difference stats', () => {
    const dir = tempDir();
    const mp4 = path.join(dir, 'two-cuts.mp4');
    const outPng = path.join(dir, 'seams.png');
    makeTwoCutMp4(mp4);

    const report = buildSeamSheet(mp4, {
      frames: [30, 60],
      outPath: outPng,
      allowedRoot: dir,
      tileWidth: 240,
    });

    expect(report.mode).toBe('seam');
    expect(report.totalFrames).toBe(90);
    expect(report.columns).toBe(3);
    expect(report.rows).toBe(2);
    expect(report.frames).toEqual([30, 60]);
    expect(report.seams).toHaveLength(2);
    expect(report.seams[0]!.cutFrame).toBe(30);
    expect(report.seams[0]!.prevFrame).toBe(29);
    expect(report.seams[0]!.nextFrame).toBe(30);
    expect(report.seams[0]!.meanAbsDiff).toBeGreaterThan(60);
    expect(report.seams[0]!.changedPixelRatio).toBeGreaterThan(0.9);

    expect(fs.existsSync(outPng)).toBe(true);
    const decoded = decodePngRgb(fs.readFileSync(outPng));
    expect(decoded.width).toBe(report.width);
    expect(decoded.height).toBe(report.height);
    expect(decoded.width).toBeGreaterThan(240 * 3);
    expect(decoded.height).toBeGreaterThan(180 * 2);

    // 验证第 1 行中间列（50% 幽灵叠影）中心像素是红 (#cc2222) 与绿 (#22cc44) 的 50% 混合（R≈G≈120）
    const midX = Math.floor(decoded.width / 2);
    const midY = Math.floor(decoded.height / 4);
    const idx = (midY * decoded.width + midX) * 3;
    const r = decoded.rgb[idx]!;
    const g = decoded.rgb[idx + 1]!;
    const b = decoded.rgb[idx + 2]!;
    expect(Math.abs(r - g)).toBeLessThan(25);
    expect(r).toBeGreaterThan(80);
    expect(g).toBeGreaterThan(80);
    expect(b).toBeLessThan(70);
  });

  it('renders chronological overview board PNG (<= 4 columns) for explicit and auto-sampled frames', () => {
    const dir = tempDir();
    const mp4 = path.join(dir, 'two-cuts.mp4');
    makeTwoCutMp4(mp4);

    const explicitPng = path.join(dir, 'board-explicit.png');
    const explicit = buildSeamSheet(mp4, {
      frames: [0, 15, 30, 45, 60, 75],
      board: true,
      outPath: explicitPng,
      tileWidth: 200,
    });
    expect(explicit.mode).toBe('board');
    expect(explicit.columns).toBe(4);
    expect(explicit.rows).toBe(2);
    expect(explicit.seams).toEqual([]);
    expect(decodePngRgb(fs.readFileSync(explicitPng)).width).toBe(explicit.width);

    const autoPng = path.join(dir, 'board-auto.png');
    const auto = buildSeamSheet(mp4, {
      board: true,
      sampleCount: 8,
      outPath: autoPng,
      tileWidth: 200,
    });
    expect(auto.frames).toHaveLength(8);
    expect(auto.frames[0]).toBe(0);
    expect(auto.frames[auto.frames.length - 1]).toBe(89);
    expect(auto.columns).toBe(4);
    expect(auto.rows).toBe(2);
  });

  it('rejects out-of-range frames and output path escaping allowedRoot', () => {
    const dir = tempDir();
    const mp4 = path.join(dir, 'two-cuts.mp4');
    makeTwoCutMp4(mp4);

    expect(() => buildSeamSheet(mp4, { frames: [0], outPath: path.join(dir, 'bad0.png') })).toThrow(/越界/);
    expect(() => buildSeamSheet(mp4, { frames: [90], outPath: path.join(dir, 'bad90.png') })).toThrow(/越界/);
    expect(() => buildSeamSheet(mp4, { frames: [90], board: true, outPath: path.join(dir, 'bad-board.png') })).toThrow(
      /越界/,
    );
    expect(() =>
      buildSeamSheet(mp4, {
        frames: [30],
        outPath: path.join(dir, '..', 'escape.png'),
        allowedRoot: dir,
      }),
    ).toThrow(/边界/);
  });
});
