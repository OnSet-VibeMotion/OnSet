import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { newToolchain } from './toolchain';
import {
  compareVisualDiff,
  DefaultVisualDiffBounds,
  isSameImage,
  isSameImageMetrics,
  VisualDiffAccumulator,
  VisualDiffLevel16,
} from './visual_diff';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const temps: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-visual-diff-'));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function fillRgb16(w: number, h: number, r: number, g: number, b: number): Uint16Array {
  const buf = new Uint16Array(w * h * 3);
  for (let i = 0; i < buf.length; i += 3) {
    buf[i] = r * VisualDiffLevel16;
    buf[i + 1] = g * VisualDiffLevel16;
    buf[i + 2] = b * VisualDiffLevel16;
  }
  return buf;
}

function writeSolidPng(filePath: string, w: number, h: number, r: number, g: number, b: number): void {
  const raw = Buffer.alloc(w * h * 3);
  for (let i = 0; i < raw.length; i += 3) {
    raw[i] = r;
    raw[i + 1] = g;
    raw[i + 2] = b;
  }
  const res = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-s',
      `${w}x${h}`,
      '-i',
      'pipe:0',
      '-c:v',
      'png',
      filePath,
    ],
    { input: raw },
  );
  if (res.status !== 0) throw new Error(`ffmpeg failed: ${res.stderr.toString()}`);
}

describe('VisualDiffAccumulator (16-bit RGB 5 metrics)', () => {
  it('returns exact zeros for identical frames and detects per-pixel far_pixels without channel double-counting', () => {
    const acc = new VisualDiffAccumulator(32, 32); // 2x2 blocks of 16x16
    const base = fillRgb16(32, 32, 100, 120, 140);
    const sameRow = acc.pushFrame(base, base);
    expect(sameRow.largest_block).toBe(0);
    expect(sameRow.mean_block).toBe(0);
    expect(sameRow.mean_pixel).toBe(0);
    expect(sameRow.far_pixels).toBe(0);
    expect(sameRow.flicker).toBe(0);

    // Shift pixel (0,0) in ALL 3 channels by +10 levels -> must still count as EXACTLY 1 far pixel (1/1024 = 0.0977%)
    const cand = new Uint16Array(base);
    cand[0] = 110 * VisualDiffLevel16;
    cand[1] = 130 * VisualDiffLevel16;
    cand[2] = 150 * VisualDiffLevel16;
    const acc2 = new VisualDiffAccumulator(32, 32);
    const row = acc2.pushFrame(base, cand);
    expect(row.far_pixels).toBeCloseTo((1 / 1024) * 100, 3);
    expect(row.largest_block).toBeCloseTo(10 / 256, 3);
    expect(row.flicker).toBe(0);
  });

  it('gives zero flicker for stationary bias and positive flicker when delta oscillates', () => {
    const acc = new VisualDiffAccumulator(16, 16);
    const ref = fillRgb16(16, 16, 50, 50, 50);
    const shifted = fillRgb16(16, 16, 55, 50, 50);
    const r0 = acc.pushFrame(ref, shifted);
    const r1 = acc.pushFrame(ref, shifted);
    const r2 = acc.pushFrame(ref, shifted);
    expect(r0.flicker).toBe(0);
    expect(r1.flicker).toBe(0);
    expect(r2.flicker).toBe(0);
    expect(r1.largest_block).toBeCloseTo(5, 3);

    // Now reverse sign back to ref -> flicker jumps by 5 levels
    const r3 = acc.pushFrame(ref, ref);
    expect(r3.flicker).toBeCloseTo(5, 3);
    const report = acc.finish('ref', 'cand');
    expect(report.bounds).toEqual(DefaultVisualDiffBounds);
    expect(report.passed).toBe(false);
    expect(report.figures.flicker.passed).toBe(false);
  });

  it('checks same-image predicate boundaries', () => {
    expect(isSameImageMetrics(0.05, 1)).toBe(true);
    expect(isSameImageMetrics(0.09, 2)).toBe(true);
    expect(isSameImageMetrics(0.1, 1)).toBe(false);
    expect(isSameImageMetrics(0.05, 3)).toBe(false);
  });
});

describe.skipIf(!hasFfmpeg)('compareVisualDiff & isSameImage (FFmpeg 16-bit rgb48le)', () => {
  it('measures bit-exact 8-bit PNG differences via rgb48le without YUV drift', async () => {
    const dir = tempDir();
    const ref = path.join(dir, 'ref.png');
    const identical = path.join(dir, 'identical.png');
    const diff1 = path.join(dir, 'diff1.png');
    const diff9 = path.join(dir, 'diff9.png');
    writeSolidPng(ref, 32, 32, 1, 128, 255);
    writeSolidPng(identical, 32, 32, 1, 128, 255);
    writeSolidPng(diff1, 32, 32, 2, 128, 255);
    writeSolidPng(diff9, 32, 32, 10, 128, 255);

    const t = newToolchain(process.env as Record<string, string>);
    const same = await isSameImage(t, ref, identical);
    expect(same.same).toBe(true);
    expect(same.mean).toBe(0);
    expect(same.peak).toBe(0);

    const rep1 = await compareVisualDiff(t, ref, diff1);
    expect(rep1.summary.largest_block).toBeCloseTo(1, 3);
    expect(rep1.summary.mean_pixel).toBeCloseTo(1, 3);
    expect(rep1.summary.far_pixels).toBe(0);
    expect(rep1.passed).toBe(false); // mean_block 1 > 0.5, mean_pixel 1 <= 1.0
    expect(rep1.figures.largest_block.passed).toBe(true);
    expect(rep1.figures.mean_block.passed).toBe(false);

    const rep9 = await compareVisualDiff(t, ref, diff9);
    expect(rep9.summary.largest_block).toBeCloseTo(9, 3);
    expect(rep9.summary.far_pixels).toBe(100);
    expect(rep9.same_image).toBe(false);
  });

  it('handles non-multiple-of-16 dimensions and mismatched sizes gracefully', async () => {
    const dir = tempDir();
    const a = path.join(dir, 'a.png');
    const b = path.join(dir, 'b.png');
    const small = path.join(dir, 'small.png');
    writeSolidPng(a, 50, 34, 40, 80, 120);
    writeSolidPng(b, 50, 34, 40, 80, 120);
    writeSolidPng(small, 32, 32, 40, 80, 120);

    const t = newToolchain(process.env as Record<string, string>);
    const rep = await compareVisualDiff(t, a, b);
    expect(rep.blocks_x).toBe(3);
    expect(rep.blocks_y).toBe(2);
    expect(rep.passed).toBe(true);

    const mismatch = await isSameImage(t, a, small);
    expect(mismatch.same).toBe(false);
    expect(mismatch.reason).toContain('分辨率不一致');
  });

  it('rejects hostile HLS playlist inputs via protocol_whitelist', async () => {
    const dir = tempDir();
    const playlist = path.join(dir, 'evil.m3u8');
    const ref = path.join(dir, 'ref.png');
    writeSolidPng(ref, 16, 16, 10, 10, 10);
    fs.writeFileSync(playlist, '#EXTM3U\n#EXTINF:1,\nhttp://127.0.0.1:1/secret.ts\n#EXT-X-ENDLIST\n');
    const t = newToolchain(process.env as Record<string, string>);
    await expect(compareVisualDiff(t, ref, playlist)).rejects.toThrow(/容器格式|无法探测|不包含有效视频流/);
  });
});
