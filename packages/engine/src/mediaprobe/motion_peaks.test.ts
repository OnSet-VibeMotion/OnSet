import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectMotionPeaks, pickMotionPeaks, sampleAtFrame, samplesPerFrame } from './motion_peaks';
import { ffmpeg, hasFfmpeg, tempDir, toolchain } from './testutil';

function writeRawMotionClip(frameRate = '30'): string {
  const width = 160;
  const height = 90;
  const changes: Array<[number, number, number]> = [
    [12, 17, 220],
    [18, 25, 60],
    [26, 29, 200],
    [30, 36, 60],
    [37, 42, 210],
    [43, 47, 90],
    [48, 51, 190],
    [52, 55, 120],
    [56, 59, 240],
  ];
  const frames: Buffer[] = [];
  for (let frame = 0; frame < 60; frame++) {
    const gray = changes.find(([start, end]) => frame >= start && frame <= end)?.[2] ?? 12;
    frames.push(Buffer.alloc(width * height, gray));
  }
  const dir = tempDir();
  const raw = path.join(dir, 'frames.gray');
  const file = path.join(dir, 'motion.mp4');
  fs.writeFileSync(raw, Buffer.concat(frames));
  ffmpeg(
    '-v',
    'error',
    '-y',
    '-f',
    'rawvideo',
    '-pixel_format',
    'gray',
    '-video_size',
    `${width}x${height}`,
    '-framerate',
    frameRate,
    '-i',
    raw,
    '-an',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-crf',
    '12',
    '-pix_fmt',
    'yuv420p',
    file,
  );
  return file;
}

describe('motion peak analysis', () => {
  it('uses an integer frame clock and stable prominence/distance filtering', () => {
    expect(samplesPerFrame(48_000, 30)).toBe(1600);
    expect(samplesPerFrame(48_000, 25)).toBe(1920);
    expect(samplesPerFrame(44_100, 29.97)).toBe(1471);
    const peaks = pickMotionPeaks([0, 0, 2, 4, 1, 0.5, 30, 0, 0], 30, 48_000, { minDistanceFrames: 3 });
    expect(peaks.map((peak) => peak.frame)).toEqual([3, 6]);
    expect(peaks[0]).toMatchObject({ start_sample: 4800, time_ms: 100, kind: 'motion' });
    expect(peaks[1]).toMatchObject({ start_sample: 9600, time_ms: 200, kind: 'scene_change' });
    expect(pickMotionPeaks([0, 0, 0], 30)).toEqual([]);
  });

  it('keeps final-frame cuts and avoids cumulative NTSC sample-clock drift', () => {
    expect(pickMotionPeaks([0, 30], 30).map((peak) => peak.frame)).toEqual([1]);
    const fps = 30000 / 1001;
    const energies = Array.from({ length: 10_001 }, () => 0);
    energies[10_000] = 30;
    const peaks = pickMotionPeaks(energies, fps);
    expect(peaks).toHaveLength(1);
    expect(peaks[0]).toMatchObject({ frame: 10_000, start_sample: sampleAtFrame(10_000, 48_000, fps) });
    expect(peaks[0]!.start_sample).not.toBe(10_000 * samplesPerFrame(48_000, fps));
  });

  it.skipIf(!hasFfmpeg)('extracts exact scene-change timestamps from a real silent MP4', async () => {
    const file = writeRawMotionClip();
    const first = await detectMotionPeaks(toolchain(), file);
    const second = await detectMotionPeaks(toolchain(), file);
    expect(first).toEqual(second);
    expect(first.fps).toBe(30);
    expect(first.samples_per_frame).toBe(1600);
    expect(first.frame_count).toBe(60);
    expect(first.frames).toHaveLength(60);
    expect(first.motion_peaks.map((peak) => peak.frame)).toEqual([12, 18, 26, 30, 37, 43, 48, 52, 56]);
    expect(first.scene_changes).toHaveLength(9);
    for (const peak of first.motion_peaks) expect(peak.start_sample).toBe(peak.frame * 1600);
  });

  it.skipIf(!hasFfmpeg)('preserves the exact NTSC rational through probing and sample clocks', async () => {
    const analyzed = await detectMotionPeaks(toolchain(), writeRawMotionClip('30000/1001'));
    expect(analyzed.fps).toBe(30000 / 1001);
    expect(analyzed.motion_peaks.length).toBeGreaterThan(0);
    for (const peak of analyzed.motion_peaks) {
      expect(peak.start_sample).toBe(sampleAtFrame(peak.frame, 48_000, 30000 / 1001));
    }
  });

  it.skipIf(!hasFfmpeg)('decodes the same first video stream selected by probing', async () => {
    const first = writeRawMotionClip();
    const file = path.join(path.dirname(first), 'multi-video.mp4');
    ffmpeg(
      '-v',
      'error',
      '-y',
      '-i',
      first,
      '-f',
      'lavfi',
      '-i',
      'color=c=red:s=320x180:r=15:d=2',
      '-map',
      '0:v:0',
      '-map',
      '1:v:0',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '18',
      '-pix_fmt',
      'yuv420p',
      file,
    );
    const analyzed = await detectMotionPeaks(toolchain(), file);
    expect(analyzed.fps).toBe(30);
    expect(analyzed.motion_peaks.map((peak) => peak.frame)).toEqual([12, 18, 26, 30, 37, 43, 48, 52, 56]);
  });
});
