import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ffmpeg, hasFfmpeg, tempDir, toolchain } from '../testutil';
import { applyPhonePost, buildPhonePostFilter, PhonePostPresets } from './phone-post';

describe('phone-post deterministic filtergraph builder', () => {
  it('builds stable, preset-specific tone, grain, vignette, and pixel-format chains', () => {
    for (const preset of PhonePostPresets) {
      const first = buildPhonePostFilter({ preset });
      expect(buildPhonePostFilter({ preset })).toBe(first);
      expect(first).toContain('eq=');
      expect(first.endsWith('format=yuv420p')).toBe(true);
    }
    expect(buildPhonePostFilter({ preset: 'handheld-natural' })).toContain('all_seed=4173');
    expect(buildPhonePostFilter({ preset: 'phone-night' })).toContain('noise=alls=4');
    expect(buildPhonePostFilter({ preset: 'cinema-35mm' })).toContain('vignette=');
    expect(buildPhonePostFilter({ preset: 'clean-neutral' })).toBe(
      'eq=contrast=1:brightness=0:saturation=1:gamma=1,format=yuv420p',
    );
    expect(buildPhonePostFilter({ grain: 0, vignette: false })).not.toContain('noise=');
  });

  it('validates numeric and mutually exclusive encoding controls', () => {
    expect(() => buildPhonePostFilter({ grain: -1 })).toThrow('grain');
    expect(() => buildPhonePostFilter({ crf: 52 })).toThrow('crf');
    expect(() => buildPhonePostFilter({ bitrate: '6M', crf: 20 })).toThrow('不能同时');
    expect(() => buildPhonePostFilter({ bitrate: '0M' })).toThrow('bitrate');
  });
});

describe.skipIf(!hasFfmpeg)('phone-post real FFmpeg smoke test', () => {
  it('applies every preset to a synthetic clip and preserves its audio stream', async () => {
    const root = tempDir();
    const input = path.join(root, 'input.mp4');
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=96x64:rate=8:duration=0.5',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=44100:duration=0.5',
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      input,
    ]);
    for (const preset of PhonePostPresets) {
      const output = path.join(root, `${preset}.mp4`);
      const result = await applyPhonePost(input, output, { preset });
      expect(result.preset).toBe(preset);
      expect(fs.statSync(output).size).toBeGreaterThan(0);
      const media = toolchain().probe(output);
      expect(media.video?.width_px).toBe(96);
      expect(media.video?.height_px).toBe(64);
      expect(media.video?.pixel_format).toBe('yuv420p');
      expect(media.audio?.codec).toBe('aac');
      expect(media.audio?.channels).toBeGreaterThan(0);
    }
  }, 60_000);
});
