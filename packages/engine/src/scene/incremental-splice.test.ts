import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { envMap } from '../envutil';
import { newToolchain, type Toolchain } from '../mediaprobe';
import {
  buildConcatAssembleArgs,
  buildSegmentTrimArgs,
  computeSpliceSegments,
  parseFrameRange,
  spliceMp4Range,
} from './incremental-splice';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const temps: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-splice-'));
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeVideo(filePath: string, color: string, frames: number, fps: number, withAudio: boolean): void {
  const dur = (frames / fps).toFixed(6);
  const args = [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `color=c=${color}:s=64x64:r=${fps}:d=${dur}`,
    ...(withAudio ? ['-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${dur}`] : []),
    '-frames:v',
    String(frames),
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-bf',
    '0',
    '-pix_fmt',
    'yuv420p',
    ...(withAudio ? ['-c:a', 'aac', '-ar', '48000', '-ac', '2'] : ['-an']),
    filePath,
  ];
  const res = spawnSync('ffmpeg', args, { encoding: 'utf8' });
  if (res.status !== 0) throw new Error(res.stderr || 'ffmpeg failed');
}

function samplePixelRgb(filePath: string, frameIndex: number): [number, number, number] {
  const res = spawnSync('ffmpeg', [
    '-v',
    'error',
    '-i',
    filePath,
    '-vf',
    `select=eq(n\\,${frameIndex})`,
    '-frames:v',
    '1',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    'pipe:1',
  ]);
  if (res.status !== 0) throw new Error(res.stderr.toString());
  const buf = res.stdout;
  const center = (32 * 64 + 32) * 3;
  return [buf[center]!, buf[center + 1]!, buf[center + 2]!];
}

describe('incremental-splice planner and args', () => {
  it('plans contiguous base/patch segments for middle, head, tail, full, merged, and empty ranges', () => {
    const mid = computeSpliceSegments(30, 30, [{ startFrame: 10, endFrame: 20 }]);
    expect(mid.segments.map((s) => [s.source, s.startFrame, s.endFrame])).toEqual([
      ['base', 0, 10],
      ['patch', 10, 20],
      ['base', 20, 30],
    ]);
    expect(mid.changedFrameCount).toBe(10);
    expect(mid.reusedFrameCount).toBe(20);

    const head = computeSpliceSegments(20, 25, [{ startFrame: 0, endFrame: 5 }]);
    expect(head.segments.map((s) => s.source)).toEqual(['patch', 'base']);

    const tail = computeSpliceSegments(20, 25, [{ startFrame: 15, endFrame: 20 }]);
    expect(tail.segments.map((s) => s.source)).toEqual(['base', 'patch']);

    const full = computeSpliceSegments(20, 25, [{ startFrame: 0, endFrame: 20 }]);
    expect(full.segments.map((s) => s.source)).toEqual(['patch']);

    const merged = computeSpliceSegments(40, 30, [
      { startFrame: 10, endFrame: 18 },
      { startFrame: 5, endFrame: 12 },
      { startFrame: 18, endFrame: 22 },
      { startFrame: 30, endFrame: 35 },
    ]);
    expect(merged.mergedRanges).toEqual([
      { startFrame: 5, endFrame: 22 },
      { startFrame: 30, endFrame: 35 },
    ]);
    expect(merged.segments.reduce((acc, s) => acc + s.frameCount, 0)).toBe(40);

    const empty = computeSpliceSegments(12, 30, []);
    expect(empty.segments).toHaveLength(1);
    expect(empty.segments[0]?.source).toBe('base');
    expect(empty.reusedFrameCount).toBe(12);
  });

  it('validates parseFrameRange and rejects invalid ranges', () => {
    expect(parseFrameRange('10:20')).toEqual({ startFrame: 10, endFrame: 20 });
    for (const bad of ['20:20', '30:20', '-1:5', 'abc', '1:2:3']) {
      expect(() => parseFrameRange(bad)).toThrow();
    }
    expect(() => computeSpliceSegments(10, 30, [{ startFrame: 5, endFrame: 11 }])).toThrow();
    expect(() => computeSpliceSegments(0, 30, [])).toThrow();
    expect(() => computeSpliceSegments(10, 0, [])).toThrow();
  });

  it('never emits -shortest or apad in generated FFmpeg arguments', () => {
    const trimArgs = buildSegmentTrimArgs({
      sourcePath: 'a.mp4',
      destPath: 'b.mp4',
      sourceStartFrame: 10,
      sourceEndFrame: 20,
      frameCount: 10,
      widthPx: 64,
      heightPx: 64,
      fps: 30,
      pixelFormat: 'yuv420p',
      timescale: 15360,
      crf: 17,
    });
    const concatWithAudio = buildConcatAssembleArgs({
      listPath: 'list.txt',
      basePath: 'base.mp4',
      destPath: 'out.mp4',
      hasAudio: true,
    });
    const concatSilent = buildConcatAssembleArgs({
      listPath: 'list.txt',
      basePath: 'base.mp4',
      destPath: 'out.mp4',
      hasAudio: false,
    });
    for (const args of [trimArgs, concatWithAudio, concatSilent]) {
      expect(args).not.toContain('-shortest');
      expect(args.join(' ')).not.toContain('apad');
    }
    expect(concatWithAudio).toContain('-c:a');
    expect(concatWithAudio).toContain('copy');
    expect(concatSilent).toContain('-an');
  });

  it('rejects dimension mismatch and patch frame count mismatch before running ffmpeg', async () => {
    const dir = tempDir();
    const outPath = path.join(dir, 'out.mp4');
    const mockTc = (patchW: number, patchFrames: number) =>
      ({
        ffprobe: '/fake/ffprobe',
        ffmpegPath: () => '/fake/ffmpeg',
        probe: (file: string) => ({
          path: file,
          duration_seconds: 1,
          video: {
            codec: 'h264',
            width_px: file.includes('patch') ? patchW : 64,
            height_px: 64,
            pixel_format: 'yuv420p',
            fps_num: 30,
            fps_den: 1,
            nb_frames: file.includes('patch') ? patchFrames : 30,
            color_space: '',
            color_primaries: '',
            color_transfer: '',
            duration_seconds: 1,
          },
          audio: null,
        }),
        countFramesAsync: async (file: string) => (file.includes('patch') ? patchFrames : 30),
        runAsync: async () => ({
          stdout: Buffer.from('{"streams":[{"codec_type":"video","has_b_frames":0,"time_base":"1/15360"}]}'),
          stderr: Buffer.alloc(0),
          error: null,
          exited: false,
        }),
      }) as unknown as Toolchain;

    await expect(
      spliceMp4Range({
        basePath: path.join(dir, 'base.mp4'),
        patchPath: path.join(dir, 'patch.mp4'),
        range: { startFrame: 10, endFrame: 20 },
        outPath,
        toolchain: mockTc(128, 10),
      }),
    ).rejects.toThrow(/分辨率不匹配/);

    await expect(
      spliceMp4Range({
        basePath: path.join(dir, 'base.mp4'),
        patchPath: path.join(dir, 'patch.mp4'),
        range: { startFrame: 10, endFrame: 20 },
        outPath,
        toolchain: mockTc(64, 8),
      }),
    ).rejects.toThrow(/patch 帧数不匹配/);
  });

  it.skipIf(!hasFfmpeg)(
    'splices a 10-frame patch into a 30-frame MP4 preserving exact frames and A/V parity',
    async () => {
      const dir = tempDir();
      const base = path.join(dir, 'base.mp4');
      const patch = path.join(dir, 'patch.mp4');
      const out = path.join(dir, 'out.mp4');
      makeVideo(base, '#ff0000', 30, 30, true);
      makeVideo(patch, '#00ff00', 10, 30, false);

      const res = await spliceMp4Range({
        basePath: base,
        patchPath: patch,
        range: { startFrame: 10, endFrame: 20 },
        outPath: out,
        toolchain: newToolchain(envMap()),
      });
      expect(res.totalFrames).toBe(30);
      expect(res.fps).toBeCloseTo(30, 1);
      expect(res.hasAudio).toBe(true);
      expect(res.avDeltaSec).toBeLessThan(0.05);

      const p5 = samplePixelRgb(out, 5);
      const p15 = samplePixelRgb(out, 15);
      const p25 = samplePixelRgb(out, 25);
      expect(p5[0]).toBeGreaterThan(p5[1] + 100);
      expect(p15[1]).toBeGreaterThan(p15[0] + 100);
      expect(p25[0]).toBeGreaterThan(p25[1] + 100);
    },
  );
});
