import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { RgbImage } from './png_codec';
import { newToolchain } from './toolchain';
import {
  analyzeXtSlitScanFrames,
  computeMonotoneSafeSwingGrid,
  renderXtSlitScanImage,
  runXtSlitScan,
} from './xt_slitscan';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const temps: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-xt-slitscan-'));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function solidFrame(w: number, h: number, r: number, g: number, b: number): RgbImage {
  const rgb = new Uint8Array(w * h * 3);
  for (let i = 0; i < rgb.length; i += 3) {
    rgb[i] = r;
    rgb[i + 1] = g;
    rgb[i + 2] = b;
  }
  return { width: w, height: h, rgb };
}

function edgeFrame(w: number, h: number, splitX: number): RgbImage {
  const rgb = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      const v = x < splitX ? 240 : 20;
      rgb[i] = v;
      rgb[i + 1] = v;
      rgb[i + 2] = v;
    }
  }
  return { width: w, height: h, rgb };
}

describe('xt_slitscan pure temporal analysis', () => {
  it('yields zero swing and zero pop false positives on a monotonically moving edge', () => {
    const f0 = edgeFrame(64, 32, 10);
    const f1 = edgeFrame(64, 32, 22);
    const f2 = edgeFrame(64, 32, 34);
    const swing = computeMonotoneSafeSwingGrid(f0.rgb, f1.rgb, f2.rgb, 64, 32, 4, 8);
    expect(swing.every((v) => v === 0)).toBe(true);

    const frames = Array.from({ length: 8 }, (_, i) => edgeFrame(64, 32, 6 + i * 6));
    const { report } = analyzeXtSlitScanFrames(frames);
    expect(report.pop_frames).toEqual([]);
    expect(report.flicker_frames).toEqual([]);
    expect(report.pump_frames).toEqual([]);
  });

  it('detects localized single-frame patch pops and resets cleanly across explicit cuts', () => {
    const patchPopFrames = Array.from({ length: 5 }, (_, idx) => {
      const f = solidFrame(64, 32, 40, 40, 40);
      if (idx === 2) {
        for (let y = 8; y < 24; y++) {
          for (let x = 8; x < 24; x++) {
            const i = (y * 64 + x) * 3;
            f.rgb[i] = 220;
            f.rgb[i + 1] = 220;
            f.rgb[i + 2] = 220;
          }
        }
      }
      return f;
    });
    const { report } = analyzeXtSlitScanFrames(patchPopFrames);
    expect(report.pop_frames).toContain(2);
    expect(report.flagged_frames).toContain(2);

    // Same jump across a declared cut at frame 3 (dark -> bright cut) must NOT report a pop/pump
    const cutFrames = [
      solidFrame(64, 32, 20, 20, 20),
      solidFrame(64, 32, 20, 20, 20),
      solidFrame(64, 32, 20, 20, 20),
      solidFrame(64, 32, 210, 210, 210), // cut starts at 3
      solidFrame(64, 32, 210, 210, 210),
      solidFrame(64, 32, 210, 210, 210),
    ];
    const cutReport = analyzeXtSlitScanFrames(cutFrames, { cuts: [3] }).report;
    expect(cutReport.flagged_frames).toEqual([]);
    expect(cutReport.cuts).toEqual([3]);
  });

  it('detects regional flicker and exposure pump reversals', () => {
    // Rapid regional oscillation in top-left quadrant
    const flickerFrames = Array.from({ length: 10 }, (_, i) => {
      const f = solidFrame(64, 32, 40, 40, 40);
      const val = i % 2 === 0 ? 40 : 120;
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 32; x++) {
          const idx = (y * 64 + x) * 3;
          f.rgb[idx] = val;
          f.rgb[idx + 1] = val;
          f.rgb[idx + 2] = val;
        }
      }
      return f;
    });
    const { report: fRep } = analyzeXtSlitScanFrames(flickerFrames);
    expect(fRep.flicker_frames.length).toBeGreaterThan(0);

    // Global exposure pump: dark -> bright -> dark
    const pumpFrames = [
      solidFrame(32, 24, 30, 30, 30),
      solidFrame(32, 24, 30, 30, 30),
      solidFrame(32, 24, 180, 180, 180),
      solidFrame(32, 24, 30, 30, 30),
      solidFrame(32, 24, 30, 30, 30),
    ];
    const { report: pRep } = analyzeXtSlitScanFrames(pumpFrames);
    expect(pRep.pump_frames.length).toBeGreaterThan(0);
  });

  it('renders 3-row slit-scan image with amber cut markers', () => {
    const f = solidFrame(40, 16, 80, 120, 200);
    const lines = [0, 1, 2, 3].map(() => new Uint8Array(40 * 3 * 3).fill(100));
    const img = renderXtSlitScanImage(lines, f.width, { cuts: [2], flaggedFrames: [1] });
    expect(img.width).toBeGreaterThanOrEqual(420);
    expect(img.height).toBeGreaterThan(32);
    // Check amber pixel at cut marker row (margin x=42..51, f=2)
    const scale = Math.max(1, Math.min(8, Math.floor(240 / 4)));
    const y = 32 + 2 * scale;
    const idx = (y * img.width + 44) * 3;
    expect([img.rgb[idx], img.rgb[idx + 1], img.rgb[idx + 2]]).toEqual([0xf5, 0x9e, 0x0b]);
  });
});

describe.skipIf(!hasFfmpeg)('runXtSlitScan (FFmpeg video & xt.jpg output)', () => {
  it('generates xt.jpg and flags a single-frame flash pop in a real MP4', async () => {
    const dir = tempDir();
    const mp4 = path.join(dir, 'flash.mp4');
    const xtJpg = path.join(dir, 'xt.jpg');
    const r = spawnSync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      "color=c=#202020:s=160x90:r=24:d=0.4,geq=lum='if(eq(N,4),235,36)':cb=128:cr=128",
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      mp4,
    ]);
    expect(r.status).toBe(0);
    const t = newToolchain(process.env as Record<string, string>);
    const report = await runXtSlitScan(t, mp4, { scanWidth: 80, cuts: [2], xtPath: xtJpg });
    expect(report.frame_count).toBeGreaterThanOrEqual(8);
    expect(report.flagged_frames).toContain(4);
    expect(fs.existsSync(xtJpg)).toBe(true);
    expect(fs.statSync(xtJpg).size).toBeGreaterThan(100);
  });
});
