import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { evaluateBlinkSamples } from '../sceneqa';
import {
  analyzeBlinkFrames,
  analyzeBlinkMap,
  computePreviewDimensions,
  newToolchain,
  readBlinkMapForVideo,
  transcodeHalfResPreview,
} from './index';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const temps: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-blink-'));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function solidFrame(w: number, h: number, r: number, g: number, b: number): Uint8Array {
  const buf = new Uint8Array(w * h * 3);
  for (let i = 0; i < buf.length; i += 3) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
  }
  return buf;
}

describe('blink_map pure frame analyzer', () => {
  const w = 16;
  const h = 16;

  it('passes smooth temporal gradients with zero flicker frames', () => {
    const frames = Array.from({ length: 30 }, (_, i) => {
      const v = 30 + i * 4;
      return solidFrame(w, h, v, v, v);
    });
    const report = analyzeBlinkFrames(frames, w, h, { fps: 30 });
    expect(report.passed).toBe(true);
    expect(report.flickerFrames).toEqual([]);
    expect(report.flickerScore).toBe(0);
    expect(report.maxDelta).toBeCloseTo(4, 1);
  });

  it('distinguishes an intentional single scene cut from flicker', () => {
    const frames = [
      ...Array.from({ length: 12 }, () => solidFrame(w, h, 24, 30, 48)),
      ...Array.from({ length: 12 }, () => solidFrame(w, h, 220, 215, 200)),
    ];
    const report = analyzeBlinkFrames(frames, w, h, { fps: 30 });
    expect(report.passed).toBe(true);
    expect(report.flickerFrames).toEqual([]);
    expect(report.flickerScore).toBe(0);
    expect(report.events).toEqual([]);
  });

  it('flags a single-frame white flash and single-frame black flash', () => {
    const whiteFrames = Array.from({ length: 15 }, (_, i) =>
      i === 7 ? solidFrame(w, h, 250, 250, 250) : solidFrame(w, h, 40, 44, 52),
    );
    const whiteReport = analyzeBlinkFrames(whiteFrames, w, h, { fps: 30 });
    expect(whiteReport.passed).toBe(false);
    expect(whiteReport.flickerFrames).toEqual([7]);
    expect(whiteReport.events[0]?.kind).toBe('single_frame_white_flash');
    expect(whiteReport.flickerScore).toBeGreaterThan(20);

    const blackFrames = Array.from({ length: 15 }, (_, i) =>
      i === 6 ? solidFrame(w, h, 4, 4, 4) : solidFrame(w, h, 180, 180, 180),
    );
    const blackReport = analyzeBlinkFrames(blackFrames, w, h, { fps: 30 });
    expect(blackReport.passed).toBe(false);
    expect(blackReport.flickerFrames).toEqual([6]);
    expect(blackReport.events[0]?.kind).toBe('single_frame_black_flash');
  });

  it('flags high-frequency alternating luminance flicker and single-frame chroma pop', () => {
    const flickerFrames = Array.from({ length: 20 }, (_, i) =>
      i >= 5 && i <= 12
        ? i % 2 === 0
          ? solidFrame(w, h, 220, 220, 220)
          : solidFrame(w, h, 40, 40, 40)
        : solidFrame(w, h, 110, 110, 110),
    );
    const flickerReport = analyzeBlinkFrames(flickerFrames, w, h, { fps: 30 });
    expect(flickerReport.passed).toBe(false);
    expect(flickerReport.events.some((e) => e.kind === 'alternating_flicker')).toBe(true);
    expect(flickerReport.flickerFrames.length).toBeGreaterThanOrEqual(5);
    expect(flickerReport.flickerScore).toBeGreaterThanOrEqual(40);

    // Same Rec.709 luma (~92), abrupt chromatic pop to magenta for 1 frame then snap back
    const chromaPopFrames = Array.from({ length: 12 }, (_, i) =>
      i === 5 ? solidFrame(w, h, 220, 30, 220) : solidFrame(w, h, 40, 118, 40),
    );
    const chromaReport = analyzeBlinkFrames(chromaPopFrames, w, h, { fps: 30 });
    expect(chromaReport.passed).toBe(false);
    expect(chromaReport.flickerFrames).toEqual([5]);
    expect(chromaReport.events[0]?.kind).toBe('temporal_pop');

    // sceneqa bridge emits non-blocking warnings
    const qaEval = evaluateBlinkSamples(
      whiteFramesFrom(w, h).map((rgb, idx) => ({ frame: idx, rgb, width: w, height: h })),
      30,
    );
    expect(qaEval.summary?.passed).toBe(false);
    expect(qaEval.warnings.length).toBeGreaterThan(0);
    expect(qaEval.warnings[0]?.code).toBe('qa.flicker');
    expect(qaEval.warnings[0]?.severity).toBe('warn');
  });
});

function whiteFramesFrom(w: number, h: number): Uint8Array[] {
  return Array.from({ length: 10 }, (_, i) =>
    i === 4 ? solidFrame(w, h, 250, 250, 250) : solidFrame(w, h, 45, 45, 45),
  );
}

describe('blink_map & half-res preview FFmpeg integration', () => {
  it.skipIf(!hasFfmpeg)(
    'passes smooth clip, passes single cut clip, and flags synthetic flashing clip + contact strip',
    async () => {
      const dir = tempDir();
      const env = { ...process.env } as Record<string, string>;
      const tc = newToolchain(env);

      // 1. Smooth video (30 frames @ 30fps, gentle gradient)
      const smoothMp4 = path.join(dir, 'smooth.mp4');
      const r1 = spawnSync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-y',
          '-f',
          'lavfi',
          '-i',
          'color=c=#182438:s=320x180:r=30:d=1',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-pix_fmt',
          'yuv420p',
          smoothMp4,
        ],
        { env },
      );
      expect(r1.status).toBe(0);

      const reportPath = path.join(dir, 'blink-map.json');
      const smoothReport = await analyzeBlinkMap(smoothMp4, { toolchain: tc, outPath: reportPath });
      expect(smoothReport.passed).toBe(true);
      expect(smoothReport.flickerFrames).toEqual([]);
      expect(smoothReport.flickerScore).toBe(0);
      expect(fs.existsSync(reportPath)).toBe(true);

      const loaded = readBlinkMapForVideo(reportPath, smoothMp4);
      expect(loaded.stale).toBe(false);
      expect(loaded.summary?.passed).toBe(true);

      // 2. Single intentional scene cut (0.5s dark -> 0.5s bright)
      const cutMp4 = path.join(dir, 'cut.mp4');
      const rCut = spawnSync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-y',
          '-f',
          'lavfi',
          '-i',
          'color=c=#141a28:s=320x180:r=30:d=0.5',
          '-f',
          'lavfi',
          '-i',
          'color=c=#e6edf5:s=320x180:r=30:d=0.5',
          '-filter_complex',
          '[0:v][1:v]concat=n=2:v=1:a=0[v]',
          '-map',
          '[v]',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-pix_fmt',
          'yuv420p',
          cutMp4,
        ],
        { env },
      );
      expect(rCut.status).toBe(0);
      const cutReport = await analyzeBlinkMap(cutMp4, { toolchain: tc });
      expect(cutReport.passed).toBe(true);
      expect(cutReport.flickerFrames).toEqual([]);

      // 3. Synthetic alternating flashing clip (flicker every frame)
      const flashMp4 = path.join(dir, 'flash.mp4');
      const rFlash = spawnSync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-y',
          '-f',
          'lavfi',
          '-i',
          "color=c=black:s=320x180:r=30:d=1,geq=lum='if(between(N,6,14)*mod(N,2),245,20)':cb=128:cr=128",
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-pix_fmt',
          'yuv420p',
          flashMp4,
        ],
        { env },
      );
      expect(rFlash.status).toBe(0);

      const stripPath = path.join(dir, 'blink-strip.png');
      const flashReport = await analyzeBlinkMap(flashMp4, { toolchain: tc, contactStripPath: stripPath });
      expect(flashReport.passed).toBe(false);
      expect(flashReport.flickerFrames.length).toBeGreaterThan(0);
      expect(flashReport.flickerScore).toBeGreaterThanOrEqual(20);
      expect(flashReport.maxDelta).toBeGreaterThan(100);
      expect(fs.existsSync(stripPath)).toBe(true);
      expect(fs.statSync(stripPath).size).toBeGreaterThan(100);

      // Stale report check against different video
      const staleCheck = readBlinkMapForVideo(reportPath, flashMp4);
      expect(staleCheck.stale).toBe(true);
      expect(staleCheck.summary).toBeNull();

      // 4. Half-res ultrafast transcode verification
      const previewMp4 = path.join(dir, 'smooth.preview.mp4');
      const dims = computePreviewDimensions(320, 180);
      await transcodeHalfResPreview(tc, smoothMp4, previewMp4, {
        widthPx: dims.widthPx,
        heightPx: dims.heightPx,
        fps: 30,
      });
      const probed = tc.probe(previewMp4);
      expect(probed.video?.width_px).toBe(160);
      expect(probed.video?.height_px).toBe(90);
      expect(probed.audio).toBeNull();
    },
  );
});
