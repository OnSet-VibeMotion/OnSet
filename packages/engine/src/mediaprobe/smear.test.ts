import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { accumulateLinearRgb, shutterSampleTimes } from '../motionblur';
import {
  analyzeDirectionalSmear,
  analyzeSmearFrames,
  DefaultSmearBlurredThreshold,
  DefaultSmearStrobingThreshold,
  encodeRawRgbVideoFromPipe,
  newToolchain,
} from './index';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const temps: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-smear-'));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function renderRectRgb(width: number, height: number, cx: number, cy: number, boxW: number, boxH: number): Uint8Array {
  const rgb = new Uint8Array(width * height * 3);
  const x0 = cx - boxW / 2;
  const x1 = cx + boxW / 2;
  const y0 = cy - boxH / 2;
  const y1 = cy + boxH / 2;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      const inside = x >= x0 && x < x1 && y >= y0 && y < y1;
      const v = inside ? 242 : 18;
      rgb[idx] = v;
      rgb[idx + 1] = v;
      rgb[idx + 2] = v;
    }
  }
  return rgb;
}

function renderCircleRgb(width: number, height: number, cx: number, cy: number, radius: number): Uint8Array {
  const rgb = new Uint8Array(width * height * 3);
  const r2 = radius * radius;
  for (let y = 0; y < height; y++) {
    const dy = y - cy;
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const idx = (y * width + x) * 3;
      const v = dx * dx + dy * dy <= r2 ? 242 : 18;
      rgb[idx] = v;
      rgb[idx + 1] = v;
      rgb[idx + 2] = v;
    }
  }
  return rgb;
}

function synthesizeMovingCircleSequence(opts: {
  width: number;
  height: number;
  totalFrames: number;
  fps: number;
  startX: number;
  startY: number;
  vxPerFrame: number;
  vyPerFrame: number;
  radius: number;
  samples: number;
}): Uint8Array[] {
  const grayFrames: Uint8Array[] = [];
  for (let f = 0; f < opts.totalFrames; f++) {
    const times = shutterSampleTimes(f, opts.fps, opts.totalFrames, {
      shutterAngle: 180,
      samples: opts.samples,
      alignment: 'centered',
    });
    const subFrames = times.map((t) =>
      renderCircleRgb(
        opts.width,
        opts.height,
        opts.startX + t * opts.fps * opts.vxPerFrame,
        opts.startY + t * opts.fps * opts.vyPerFrame,
        opts.radius,
      ),
    );
    const finalRgb = opts.samples > 1 ? accumulateLinearRgb(subFrames) : subFrames[0]!;
    grayFrames.push(rgbToGray(finalRgb, opts.width, opts.height));
  }
  return grayFrames;
}

function rgbToGray(rgb: Uint8Array, width: number, height: number): Uint8Array {
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const p = i * 3;
    gray[i] = Math.round(0.2126 * rgb[p]! + 0.7152 * rgb[p + 1]! + 0.0722 * rgb[p + 2]!);
  }
  return gray;
}

function synthesizeMovingSequence(opts: {
  width: number;
  height: number;
  totalFrames: number;
  fps: number;
  startX: number;
  startY: number;
  vxPerFrame: number;
  vyPerFrame: number;
  boxW: number;
  boxH: number;
  samples: number;
}): { rgbFrames: Uint8Array[]; grayFrames: Uint8Array[] } {
  const rgbFrames: Uint8Array[] = [];
  const grayFrames: Uint8Array[] = [];
  for (let f = 0; f < opts.totalFrames; f++) {
    const times = shutterSampleTimes(f, opts.fps, opts.totalFrames, {
      shutterAngle: 180,
      samples: opts.samples,
      alignment: 'centered',
    });
    const subFrames = times.map((t) => {
      const framePos = t * opts.fps;
      return renderRectRgb(
        opts.width,
        opts.height,
        opts.startX + framePos * opts.vxPerFrame,
        opts.startY + framePos * opts.vyPerFrame,
        opts.boxW,
        opts.boxH,
      );
    });
    const finalRgb = opts.samples > 1 ? accumulateLinearRgb(subFrames) : subFrames[0]!;
    rgbFrames.push(finalRgb);
    grayFrames.push(rgbToGray(finalRgb, opts.width, opts.height));
  }
  return { rgbFrames, grayFrames };
}

describe('mediaprobe directional smear verification probe', () => {
  it('returns no_high_motion and passed=true for static frames', () => {
    const w = 160;
    const h = 96;
    const staticRgb = renderRectRgb(w, h, 80, 48, 40, 40);
    const staticGray = rgbToGray(staticRgb, w, h);
    const report = analyzeSmearFrames(
      Array.from({ length: 10 }, () => staticGray),
      w,
      h,
      { fps: 30 },
    );
    expect(report.passed).toBe(true);
    expect(report.summary.verdict).toBe('no_high_motion');
    expect(report.summary.high_motion_frames).toBe(0);
    expect(report.summary.median_smear_ratio).toBeNull();
  });

  it('flags sharp strobing horizontal motion (>= 0.85) and passes 180° 4x/8x linear-light blur (< 0.78)', () => {
    const common = {
      width: 320,
      height: 180,
      totalFrames: 14,
      fps: 30,
      startX: 50,
      startY: 90,
      vxPerFrame: 16,
      vyPerFrame: 0,
      boxW: 64,
      boxH: 64,
    };
    const sharp = analyzeSmearFrames(synthesizeMovingSequence({ ...common, samples: 1 }).grayFrames, 320, 180, {
      fps: 30,
    });
    const blur4x = analyzeSmearFrames(synthesizeMovingSequence({ ...common, samples: 4 }).grayFrames, 320, 180, {
      fps: 30,
    });
    const blur8x = analyzeSmearFrames(synthesizeMovingSequence({ ...common, samples: 8 }).grayFrames, 320, 180, {
      fps: 30,
    });

    expect(sharp.summary.high_motion_frames).toBeGreaterThanOrEqual(8);
    expect(sharp.summary.verdict).toBe('strobing');
    expect(sharp.passed).toBe(false);
    expect(sharp.summary.median_smear_ratio!).toBeGreaterThanOrEqual(DefaultSmearStrobingThreshold);

    expect(blur4x.summary.high_motion_frames).toBeGreaterThanOrEqual(8);
    expect(blur4x.summary.verdict).toBe('blurred');
    expect(blur4x.passed).toBe(true);
    expect(blur4x.summary.median_smear_ratio!).toBeLessThan(DefaultSmearBlurredThreshold);

    expect(blur8x.summary.verdict).toBe('blurred');
    expect(blur8x.passed).toBe(true);
    expect(blur8x.summary.median_smear_ratio!).toBeLessThan(blur4x.summary.median_smear_ratio!);
  });

  it('remains invariant to object aspect ratio (tall narrow bar vs wide horizontal pill)', () => {
    for (const [boxW, boxH] of [
      [30, 110],
      [110, 30],
    ] as const) {
      const base = {
        width: 320,
        height: 180,
        totalFrames: 12,
        fps: 30,
        startX: 70,
        startY: 90,
        vxPerFrame: 14,
        vyPerFrame: 0,
        boxW,
        boxH,
      };
      const sharp = analyzeSmearFrames(synthesizeMovingSequence({ ...base, samples: 1 }).grayFrames, 320, 180);
      const blurred = analyzeSmearFrames(synthesizeMovingSequence({ ...base, samples: 4 }).grayFrames, 320, 180);
      expect(sharp.summary.verdict).toBe('strobing');
      expect(sharp.summary.median_smear_ratio!).toBeGreaterThanOrEqual(DefaultSmearStrobingThreshold);
      expect(blurred.summary.verdict).toBe('blurred');
      expect(blurred.summary.median_smear_ratio!).toBeLessThan(DefaultSmearBlurredThreshold);
    }
  });

  it('handles vertical and diagonal fast moves cleanly', () => {
    const verticalBase = {
      width: 240,
      height: 240,
      totalFrames: 12,
      fps: 30,
      startX: 120,
      startY: 40,
      vxPerFrame: 0,
      vyPerFrame: 14,
      boxW: 56,
      boxH: 56,
    };
    const vSharp = analyzeSmearFrames(synthesizeMovingSequence({ ...verticalBase, samples: 1 }).grayFrames, 240, 240);
    const vBlur = analyzeSmearFrames(synthesizeMovingSequence({ ...verticalBase, samples: 4 }).grayFrames, 240, 240);
    expect(vSharp.summary.verdict).toBe('strobing');
    expect(vBlur.summary.verdict).toBe('blurred');
    expect(vBlur.summary.median_smear_ratio!).toBeLessThan(vSharp.summary.median_smear_ratio!);

    const diagBase = {
      width: 280,
      height: 220,
      totalFrames: 12,
      fps: 30,
      startX: 50,
      startY: 45,
      vxPerFrame: 12,
      vyPerFrame: 10,
      radius: 28,
    };
    const dSharp = analyzeSmearFrames(synthesizeMovingCircleSequence({ ...diagBase, samples: 1 }), 280, 220);
    const dBlur = analyzeSmearFrames(synthesizeMovingCircleSequence({ ...diagBase, samples: 4 }), 280, 220);
    expect(dSharp.summary.verdict).toBe('strobing');
    expect(dBlur.summary.verdict).toBe('blurred');
    expect(dBlur.summary.median_smear_ratio!).toBeLessThan(dSharp.summary.median_smear_ratio!);
  });

  it('does not falsely flag blurred diagonal axis-aligned boxes as strobing while keeping horizontal control strict', () => {
    const diagBox = {
      width: 280,
      height: 220,
      totalFrames: 12,
      fps: 30,
      startX: 50,
      startY: 45,
      vxPerFrame: 12,
      vyPerFrame: 12,
      boxW: 52,
      boxH: 52,
    };
    const diag1x = analyzeSmearFrames(synthesizeMovingSequence({ ...diagBox, samples: 1 }).grayFrames, 280, 220);
    const diag4x = analyzeSmearFrames(synthesizeMovingSequence({ ...diagBox, samples: 4 }).grayFrames, 280, 220);
    const diag8x = analyzeSmearFrames(synthesizeMovingSequence({ ...diagBox, samples: 8 }).grayFrames, 280, 220);
    // Directional sector filtering separates true diagonal blur flanks from 45°-coupled axis-aligned edges
    expect(diag1x.passed).toBe(false);
    expect(diag1x.summary.verdict).toBe('strobing');
    expect(diag4x.passed).toBe(true);
    expect(diag4x.summary.verdict).toBe('blurred');
    expect(diag4x.summary.median_smear_ratio!).toBeLessThan(DefaultSmearBlurredThreshold);
    expect(diag8x.passed).toBe(true);
    expect(diag8x.summary.verdict).toBe('blurred');
    expect(diag8x.summary.median_smear_ratio!).toBeLessThan(DefaultSmearBlurredThreshold);

    // Horizontal control still cleanly distinguishes 1x strobing vs 4x blurred
    const horiz = { ...diagBox, vyPerFrame: 0, startY: 110 };
    const hSharp = analyzeSmearFrames(synthesizeMovingSequence({ ...horiz, samples: 1 }).grayFrames, 280, 220);
    const hBlur = analyzeSmearFrames(synthesizeMovingSequence({ ...horiz, samples: 4 }).grayFrames, 280, 220);
    expect(hSharp.summary.verdict).toBe('strobing');
    expect(hBlur.summary.verdict).toBe('blurred');
  });

  it.skipIf(!hasFfmpeg)('probes real H.264 MP4s encoded via encodeRawRgbVideoFromPipe', async () => {
    const dir = tempDir();
    const toolchain = newToolchain(process.env as Record<string, string>);
    const sharpMp4 = path.join(dir, 'sharp.mp4');
    const blurMp4 = path.join(dir, 'blur4x.mp4');
    const reportPath = path.join(dir, 'smear.json');
    const base = {
      width: 320,
      height: 180,
      totalFrames: 16,
      fps: 30,
      startX: 48,
      startY: 90,
      vxPerFrame: 14,
      vyPerFrame: 0,
      boxW: 60,
      boxH: 60,
    };
    const sharpSeq = synthesizeMovingSequence({ ...base, samples: 1 }).rgbFrames;
    const blurSeq = synthesizeMovingSequence({ ...base, samples: 4 }).rgbFrames;

    await encodeRawRgbVideoFromPipe(toolchain, {
      dest: sharpMp4,
      widthPx: base.width,
      heightPx: base.height,
      fps: base.fps,
      totalFrames: base.totalFrames,
      preset: 'ultrafast',
      writeFrames: async (writeRgb) => {
        for (const f of sharpSeq) await writeRgb(f);
      },
    });
    await encodeRawRgbVideoFromPipe(toolchain, {
      dest: blurMp4,
      widthPx: base.width,
      heightPx: base.height,
      fps: base.fps,
      totalFrames: base.totalFrames,
      preset: 'ultrafast',
      writeFrames: async (writeRgb) => {
        for (const f of blurSeq) await writeRgb(f);
      },
    });

    const sharpMedia = toolchain.probe(sharpMp4);
    expect(sharpMedia.video?.codec).toBe('h264');
    expect(sharpMedia.audio).toBeNull();
    expect(toolchain.countFrames(sharpMp4)).toBe(base.totalFrames);

    const sharpReport = await analyzeDirectionalSmear(toolchain, { video: sharpMp4 });
    const blurReport = await analyzeDirectionalSmear(toolchain, { video: blurMp4, outPath: reportPath });

    expect(sharpReport.passed).toBe(false);
    expect(sharpReport.summary.verdict).toBe('strobing');
    expect(sharpReport.summary.median_smear_ratio!).toBeGreaterThanOrEqual(DefaultSmearStrobingThreshold);

    expect(blurReport.passed).toBe(true);
    expect(blurReport.summary.verdict).toBe('blurred');
    expect(blurReport.summary.median_smear_ratio!).toBeLessThan(DefaultSmearBlurredThreshold);
    expect(blurReport.summary.median_smear_ratio!).toBeLessThan(sharpReport.summary.median_smear_ratio!);
    expect(fs.existsSync(reportPath)).toBe(true);
  });
});
