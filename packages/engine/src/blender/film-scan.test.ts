import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { encodePngRgb } from '../mediaprobe/png_codec';
import { runFFmpeg } from '../mediaprobe/rgb_frames';
import { hasFfmpeg, toolchain } from '../mediaprobe/testutil';
import { analyzeFlickerFrames, scanFilmFlicker } from './film-scan';

const temps: string[] = [];
function temp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-flicker-test-'));
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function rgb(value: number): Uint8Array {
  return new Uint8Array(4 * 3).fill(value);
}
function frame(frame: number, value: number) {
  return { frame, width: 2, height: 2, rgb: rgb(value) };
}

describe('film flicker metrics', () => {
  it('uses RGB MAD median plus four and Rec.709 second derivative', () => {
    const result = analyzeFlickerFrames(
      [0, 0, 0, 200, 0, 0, 0].map((value, i) => frame(i, value)),
      4,
      12,
    );
    expect(result.median_mad).toBe(0);
    expect(result.threshold).toBe(4);
    expect(result.suspicious_frames).toEqual([2, 3, 4]);
    expect(result.frames[3]?.reasons).toContain('rgb_mad');
    expect(result.frames[3]?.reasons).toContain('luma_acceleration');
    expect(result.frames[0]?.mean_luma).toBe(0);
  });

  it('does not flag smooth deterministic changes', () => {
    const result = analyzeFlickerFrames([10, 11, 12, 13, 14, 15].map((value, i) => frame(i, value)));
    expect(result.suspicious_frames).toEqual([]);
  });

  it('rejects invalid thresholds and mismatched RGB buffers', () => {
    expect(() => analyzeFlickerFrames([], 0)).toThrow('madMult');
    expect(() => analyzeFlickerFrames([frame(0, 0), { ...frame(1, 0), rgb: new Uint8Array(3) }])).toThrow('一致');
  });
});

describe('real FFmpeg film scan', () => {
  it.skipIf(!hasFfmpeg)(
    'scans a PNG directory and writes a contact sheet without network access',
    async () => {
      const dir = temp();
      const frames = path.join(dir, 'png');
      fs.mkdirSync(frames);
      for (const [index, value] of [0, 0, 180, 0, 0].entries()) {
        const data = new Uint8Array(16 * 16 * 3).fill(value);
        fs.writeFileSync(
          path.join(frames, `${String(index).padStart(3, '0')}.png`),
          encodePngRgb({ width: 16, height: 16, rgb: data }),
        );
      }
      const out = path.join(dir, 'contact.png');
      const result = await scanFilmFlicker(frames, {
        toolchain: toolchain(),
        width: 16,
        height: 16,
        contactSheet: out,
        tempRoot: dir,
      });
      expect(result).toMatchObject({ ok: true, input_kind: 'png_sequence', frame_count: 5 });
      expect(result.suspicious_frames.length).toBeGreaterThan(0);
      expect(fs.statSync(out).size).toBeGreaterThan(100);
    },
    30_000,
  );

  it.skipIf(!hasFfmpeg)(
    'scans an encoded video',
    async () => {
      const dir = temp();
      const video = path.join(dir, 'fixture.mp4');
      runFFmpeg(toolchain(), ['-f', 'lavfi', '-i', 'color=c=black:s=32x32:r=5:d=1', '-pix_fmt', 'yuv420p', video]);
      const result = await scanFilmFlicker(video, { toolchain: toolchain(), width: 16, height: 16, tempRoot: dir });
      expect(result.frame_count).toBe(5);
      expect(result.input_kind).toBe('video');
    },
    30_000,
  );
});
