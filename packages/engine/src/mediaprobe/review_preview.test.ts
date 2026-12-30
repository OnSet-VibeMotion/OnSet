import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { envMap } from '../envutil';
import {
  buildReviewPreviewArgs,
  computeReviewPreviewDimensions,
  defaultReviewPreviewPath,
  exportReviewPreview,
  validateReviewPreviewHeight,
} from './review_preview';
import { ffmpeg, hasFfmpeg } from './testutil';
import { newToolchain } from './toolchain';

const cleanup: string[] = [];
function makeTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-review-preview-'));
  cleanup.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of cleanup) fs.rmSync(dir, { recursive: true, force: true });
});

describe('review_preview helpers', () => {
  it('validates allowed preview heights and computes even aspect-preserving dimensions', () => {
    expect(validateReviewPreviewHeight(undefined)).toBe(540);
    expect(validateReviewPreviewHeight(540)).toBe(540);
    expect(validateReviewPreviewHeight(720)).toBe(720);
    expect(() => validateReviewPreviewHeight(480)).toThrow(/540 或 720/);

    expect(computeReviewPreviewDimensions(1920, 1080, 540)).toEqual({ widthPx: 960, heightPx: 540 });
    expect(computeReviewPreviewDimensions(1920, 1080, 720)).toEqual({ widthPx: 1280, heightPx: 720 });
    expect(computeReviewPreviewDimensions(1080, 1920, 540)).toEqual({ widthPx: 540, heightPx: 960 });
    expect(computeReviewPreviewDimensions(1080, 1920, 720)).toEqual({ widthPx: 720, heightPx: 1280 });
    // Never upscales smaller videos
    expect(computeReviewPreviewDimensions(320, 240, 540)).toEqual({ widthPx: 320, heightPx: 240 });
  });

  it('builds deterministic default path and FFmpeg args with or without audio', () => {
    expect(defaultReviewPreviewPath('/tmp/out/final.mp4')).toBe(path.resolve('/tmp/out/final-preview.mp4'));
    expect(defaultReviewPreviewPath('/tmp/out/final.mp4', '/tmp/review')).toBe(
      path.resolve('/tmp/review/final-preview.mp4'),
    );

    const avArgs = buildReviewPreviewArgs({
      srcVideo: '/tmp/final.mp4',
      widthPx: 960,
      heightPx: 540,
      hasAudio: true,
    });
    expect(avArgs).toEqual(
      expect.arrayContaining(['-c:v', 'libx264', '-crf', '28', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '+faststart']),
    );
    expect(avArgs).toContain('scale=960:540');

    const silentArgs = buildReviewPreviewArgs({
      srcVideo: '/tmp/silent.mp4',
      widthPx: 960,
      heightPx: 540,
      hasAudio: false,
    });
    expect(silentArgs).toContain('-an');
    expect(silentArgs).not.toContain('aac');
  });
});

describe.skipIf(!hasFfmpeg)('review_preview FFmpeg integration', () => {
  it('transcodes a master MP4 to compact yuv420p H.264 preview and refuses overwriting source', async () => {
    const dir = makeTmp();
    const src = path.join(dir, 'master.mp4');
    ffmpeg(
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=1280x720:rate=30:duration=1',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=1',
      '-c:v',
      'libx264',
      '-crf',
      '15',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      src,
    );
    const chain = newToolchain(envMap());
    await expect(exportReviewPreview(chain, src, { outPath: src })).rejects.toThrow(/覆盖源视频/);

    const result = await exportReviewPreview(chain, src, { height: 540 });
    expect(result.path).toBe(path.join(dir, 'master-preview.mp4'));
    expect(result.width_px).toBe(960);
    expect(result.height_px).toBe(540);
    expect(result.codec).toBe('h264');
    expect(result.pixel_format).toBe('yuv420p');
    expect(result.has_audio).toBe(true);
    expect(fs.existsSync(result.path)).toBe(true);
    const probed = chain.probe(result.path);
    expect(probed.video?.width_px).toBe(960);
    expect(probed.video?.height_px).toBe(540);
    expect(probed.video?.pixel_format).toBe('yuv420p');
    expect(probed.audio).not.toBeNull();
    expect(result.preview_bytes).toBeLessThan(result.source_bytes);
  }, 30_000);
});
