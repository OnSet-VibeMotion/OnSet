import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fingerprint, load as loadScene, withMotionBlur } from '../scene';
import { resolveServedFile } from '../sceneqa';
import {
  accumulateLinearRgb,
  DefaultAutoMadThreshold,
  DefaultShutterAngle,
  downsampleLumaGrid,
  LINEAR_TO_SRGB_LUT,
  LinearFrameAccumulator,
  linearToSrgb,
  linearToSrgbFast,
  lumaGridMad,
  parseMotionBlurMode,
  resolveMotionBlurConfig,
  SRGB_TO_LINEAR_LUT,
  shouldSupersampleFrame,
  shutterSampleTimes,
  srgbToLinear,
  streamMotionBlurFrames,
  validateShutterAngle,
} from './index';

function renderMovingBoxRgb(
  width: number,
  height: number,
  centerX: number,
  centerY: number,
  boxW: number,
  boxH: number,
): Uint8Array {
  const rgb = new Uint8Array(width * height * 3);
  const x0 = Math.round(centerX - boxW / 2);
  const x1 = Math.round(centerX + boxW / 2);
  const y0 = Math.round(centerY - boxH / 2);
  const y1 = Math.round(centerY + boxH / 2);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      if (x >= x0 && x < x1 && y >= y0 && y < y1) {
        rgb[idx] = 240;
        rgb[idx + 1] = 245;
        rgb[idx + 2] = 255;
      } else {
        rgb[idx] = 16;
        rgb[idx + 1] = 20;
        rgb[idx + 2] = 28;
      }
    }
  }
  return rgb;
}

describe('motionblur IEC 61966-2-1 sRGB <-> linear-light LUTs', () => {
  it('matches IEC 61966-2-1 exact EOTF/OETF reference values and 256/256 bit-exact round-trip', () => {
    expect(srgbToLinear(0)).toBe(0);
    expect(srgbToLinear(255)).toBeCloseTo(1, 7);
    // Linear toe: 10/255 = 0.039215686 <= 0.04045 -> c / 12.92
    expect(srgbToLinear(10)).toBeCloseTo(10 / 255 / 12.92, 7);
    // Mid-gray 128/255 in linear light is ~0.21586
    expect(srgbToLinear(128)).toBeCloseTo(((128 / 255 + 0.055) / 1.055) ** 2.4, 7);

    // Every single 8-bit sRGB value must round-trip bit-exactly through both exact and fast LUT paths
    for (let i = 0; i < 256; i++) {
      const lin = SRGB_TO_LINEAR_LUT[i]!;
      expect(linearToSrgb(lin)).toBe(i);
      expect(linearToSrgbFast(lin)).toBe(i);
    }
    expect(LINEAR_TO_SRGB_LUT[0]).toBe(0);
    expect(LINEAR_TO_SRGB_LUT[LINEAR_TO_SRGB_LUT.length - 1]).toBe(255);
  });

  it('clamps out-of-range and non-finite linear inputs safely', () => {
    expect(linearToSrgb(-0.5)).toBe(0);
    expect(linearToSrgb(1.5)).toBe(255);
    expect(linearToSrgb(Number.NaN)).toBe(0);
    expect(linearToSrgb(Number.POSITIVE_INFINITY)).toBe(0);
    expect(linearToSrgbFast(-0.1)).toBe(0);
    expect(linearToSrgbFast(2.0)).toBe(255);
    expect(linearToSrgbFast(Number.NaN)).toBe(0);
  });

  it('accumulates in true linear light rather than darkened gamma-space sRGB', () => {
    const black = new Uint8Array([0, 0, 0]);
    const white = new Uint8Array([255, 255, 255]);
    const mixed = accumulateLinearRgb([black, white]);
    // 50% physical light = linear 0.5 -> sRGB ~188 (NOT naive gamma average 128!)
    expect(mixed[0]).toBe(188);
    expect(mixed[1]).toBe(188);
    expect(mixed[2]).toBe(188);

    const acc = new LinearFrameAccumulator(1, 1);
    acc.addFrame(black, 3);
    acc.addFrame(white, 1);
    const quarter = acc.resolve();
    // 25% physical light = linear 0.25 -> sRGB ~137
    expect(quarter[0]).toBe(137);
    acc.reset();
    acc.addFrame(white, 1);
    expect(acc.resolve()[0]).toBe(255);
  });
});

describe('motionblur shutter-angle temporal window & adaptive velocity gating', () => {
  it('validates mode and shutter angle inputs', () => {
    expect(parseMotionBlurMode('off')).toBe('off');
    expect(parseMotionBlurMode('AUTO')).toBe('auto');
    expect(parseMotionBlurMode('4x')).toBe('4x');
    expect(parseMotionBlurMode('8x')).toBe('8x');
    expect(() => parseMotionBlurMode('2x')).toThrow(/无效的 motion_blur 模式/);

    expect(validateShutterAngle(180)).toBe(180);
    expect(validateShutterAngle(360)).toBe(360);
    expect(() => validateShutterAngle(0)).toThrow(/无效的 shutter_angle/);
    expect(() => validateShutterAngle(361)).toThrow(/无效的 shutter_angle/);
    expect(() => validateShutterAngle(Number.NaN)).toThrow(/无效的 shutter_angle/);

    expect(resolveMotionBlurConfig()).toEqual({
      mode: 'off',
      shutterAngle: DefaultShutterAngle,
      alignment: 'centered',
      samples: 1,
      madThreshold: DefaultAutoMadThreshold,
    });
    expect(resolveMotionBlurConfig({ mode: 'auto' }).samples).toBe(4);
    expect(resolveMotionBlurConfig({ mode: '8x' }).samples).toBe(8);
  });

  it('computes centered and trailing 180-degree shutter sub-frame timestamps with clamping', () => {
    // At 30fps, 180° shutter => exposure = 0.5/30 = 1/60s.
    // Centered on frame 10 (t = 10/30): [10/30 - 0.25/30, 10/30 + 0.25/30], 4 midpoints:
    const centered = shutterSampleTimes(10, 30, 30, { shutterAngle: 180, samples: 4, alignment: 'centered' });
    expect(centered).toHaveLength(4);
    const t10 = 10 / 30;
    const mean = centered.reduce((a, b) => a + b, 0) / centered.length;
    expect(mean).toBeCloseTo(t10, 10);
    expect(centered[0]!).toBeCloseTo(t10 - 0.1875 / 30, 10);
    expect(centered[3]!).toBeCloseTo(t10 + 0.1875 / 30, 10);

    // Trailing on frame 10: [t10 - 0.5/30, t10], all samples <= t10
    const trailing = shutterSampleTimes(10, 30, 30, { shutterAngle: 180, samples: 4, alignment: 'trailing' });
    expect(trailing.every((v) => v <= t10 && v >= t10 - 0.5 / 30)).toBe(true);

    // Edge clamping at frame 0 and last frame
    const first = shutterSampleTimes(0, 30, 10, { shutterAngle: 180, samples: 4, alignment: 'centered' });
    expect(first[0]).toBe(0);
    expect(first[3]).toBeGreaterThan(0);

    const last = shutterSampleTimes(9, 30, 10, { shutterAngle: 180, samples: 4, alignment: 'centered' });
    expect(last[3]).toBeCloseTo(9 / 30, 10);
    expect(last[0]).toBeLessThan(9 / 30);
  });

  it('gates still frames vs fast-moving frames accurately using downscaled luma MAD', () => {
    const w = 160;
    const h = 90;
    const f0 = renderMovingBoxRgb(w, h, 40, 45, 36, 36);
    const f1Same = renderMovingBoxRgb(w, h, 40, 45, 36, 36);
    const f2Fast = renderMovingBoxRgb(w, h, 64, 45, 36, 36);

    const g0 = downsampleLumaGrid(f0, w, h, 80);
    const g1 = downsampleLumaGrid(f1Same, w, h, 80);
    const g2 = downsampleLumaGrid(f2Fast, w, h, 80);

    expect(lumaGridMad(g0.luma, g1.luma)).toBe(0);
    expect(lumaGridMad(g1.luma, g2.luma)).toBeGreaterThan(DefaultAutoMadThreshold);

    const staticDecision = shouldSupersampleFrame(g0.luma, g1.luma, g1.luma);
    expect(staticDecision.triggered).toBe(false);
    expect(staticDecision.mad).toBe(0);

    const fastDecision = shouldSupersampleFrame(g0.luma, g1.luma, g2.luma);
    expect(fastDecision.triggered).toBe(true);
    expect(fastDecision.mad).toBeGreaterThan(DefaultAutoMadThreshold);
  });

  it('streams off / auto / 4x / 8x modes with adaptive capture gating on mixed static+fast scenes', async () => {
    const w = 120;
    const h = 80;
    const fps = 30;
    const totalFrames = 12;
    // Frames 0..4: completely static at x=30. Frames 5..11: fast horizontal move (14 px/frame).
    const positionAt = (tSec: number): number => {
      const f = tSec * fps;
      if (f <= 4) return 30;
      return 30 + (f - 4) * 14;
    };
    const source = {
      captureAt: async (tSec: number) => renderMovingBoxRgb(w, h, positionAt(tSec), 40, 28, 28),
    };

    const runMode = async (mode: 'off' | 'auto' | '4x' | '8x') => {
      const frames: Uint8Array[] = [];
      const stats = await streamMotionBlurFrames({
        widthPx: w,
        heightPx: h,
        fps,
        totalFrames,
        config: resolveMotionBlurConfig({ mode }),
        source,
        writeRgb: async (rgb) => {
          frames.push(new Uint8Array(rgb));
        },
      });
      return { frames, stats };
    };

    const offRes = await runMode('off');
    expect(offRes.stats.blurred_frames).toBe(0);
    expect(offRes.stats.skipped_frames).toBe(totalFrames);
    expect(offRes.stats.total_captures).toBe(totalFrames);

    const autoRes = await runMode('auto');
    expect(autoRes.frames).toHaveLength(totalFrames);
    // Static frames 0..3 stay unblurred (1 sample/frame, exact match with off!)
    expect(autoRes.stats.skipped_frames).toBeGreaterThanOrEqual(4);
    expect(autoRes.stats.blurred_frames).toBeGreaterThanOrEqual(6);
    expect(Buffer.from(autoRes.frames[0]!)).toEqual(Buffer.from(offRes.frames[0]!));
    expect(Buffer.from(autoRes.frames[1]!)).toEqual(Buffer.from(offRes.frames[1]!));
    // Fast-moving frame 7 differs from sharp off frame due to shutter blur
    expect(Buffer.from(autoRes.frames[7]!)).not.toEqual(Buffer.from(offRes.frames[7]!));
    // Total captures in auto is strictly less than unconditional 4x + nominal
    expect(autoRes.stats.total_captures).toBeLessThan(totalFrames * 5);

    const x4Res = await runMode('4x');
    expect(x4Res.stats.blurred_frames).toBe(totalFrames);
    expect(x4Res.stats.skipped_frames).toBe(0);
    expect(x4Res.stats.total_captures).toBe(totalFrames * 4);

    const x8Res = await runMode('8x');
    expect(x8Res.stats.blurred_frames).toBe(totalFrames);
    expect(x8Res.stats.total_captures).toBe(totalFrames * 8);
  });
});

describe('motionblur security & fingerprint integration', () => {
  const temps: string[] = [];
  afterEach(() => {
    for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it('blocks .env and .env.* in scene static server', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-mb-sec-'));
    temps.push(dir);
    fs.writeFileSync(path.join(dir, 'index.html'), '<html></html>');
    fs.writeFileSync(path.join(dir, '.env'), 'SECRET=1\n');
    fs.writeFileSync(path.join(dir, '.env.local'), 'SECRET=2\n');
    fs.mkdirSync(path.join(dir, 'nested'));
    fs.writeFileSync(path.join(dir, 'nested', '.env.production'), 'SECRET=3\n');
    const real = fs.realpathSync(dir);

    expect(resolveServedFile(real, '', '/index.html')).toBe(path.join(real, 'index.html'));
    expect(resolveServedFile(real, '', '/.env')).toBeNull();
    expect(resolveServedFile(real, '', '/.env.local')).toBeNull();
    expect(resolveServedFile(real, '', '/nested/.env.production')).toBeNull();
  });

  it('preserves off fingerprint byte-compatibility while differentiating non-off motion blur configs', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-mb-fp-'));
    temps.push(dir);
    const sceneDir = path.join(dir, 'scenes', 'scene-001');
    fs.mkdirSync(sceneDir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'onset.conf'), 'RENDERER=claude\n');
    fs.writeFileSync(path.join(dir, 'frame.md'), '---\ncanvas:\n  width_px: 1920\n  height_px: 1080\n  fps: 30\n---\n');
    fs.writeFileSync(path.join(sceneDir, 'transcript.srt'), '1\n00:00:00,000 --> 00:00:01,000\nhi\n');
    fs.writeFileSync(
      path.join(sceneDir, 'scene.json'),
      JSON.stringify({
        id: 'scene-001',
        duration_seconds: 1,
        output: 'out.mp4',
        transcript: 'transcript.srt',
        text: 'hi',
      }),
    );
    const s = loadScene(sceneDir);
    const fpDefault = fingerprint(s, 'claude', {});
    const fpOff = fingerprint(withMotionBlur(s, { mode: 'off' }), 'claude', {});
    const fpAuto = fingerprint(withMotionBlur(s, { mode: 'auto', shutterAngle: 180 }), 'claude', {});
    const fp4x = fingerprint(withMotionBlur(s, { mode: '4x', shutterAngle: 180 }), 'claude', {});

    expect(fpOff.fingerprint).toBe(fpDefault.fingerprint);
    expect(fpOff.parts).toEqual(fpDefault.parts);
    expect(fpAuto.fingerprint).not.toBe(fpDefault.fingerprint);
    expect(fp4x.fingerprint).not.toBe(fpAuto.fingerprint);
    expect(fp4x.parts?.motion_blur).toBeTruthy();
  });
});
