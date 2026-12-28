import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { encodeRawRgbaVideoFromPipe, newToolchain } from '../mediaprobe';
import {
  composeWebglBrowserWrapper,
  parseCaptureMode,
  rgbaBottomUpToRgbTopDown,
  startWebglFrameReceiver,
  webglBrowserExtraArgs,
} from './webgl_capture';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const temps: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-webgl-cap-'));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('webgl_capture helpers & safety flags', () => {
  it('parses capture modes and rejects unknown values', () => {
    expect(parseCaptureMode('')).toBe('auto');
    expect(parseCaptureMode('AUTO')).toBe('auto');
    expect(parseCaptureMode('webgl')).toBe('webgl');
    expect(parseCaptureMode('cdp')).toBe('cdp');
    expect(() => parseCaptureMode('vulkan')).toThrow(/capture 模式/);
  });

  it('selects platform-safe GPU/ANGLE flags and never hardcodes Vulkan on macOS or Windows', () => {
    const mac = webglBrowserExtraArgs('darwin', {});
    expect(mac).toContain('--js-flags=--expose-gc');
    expect(mac).toContain('--use-angle=metal');
    expect(mac.join(' ')).not.toContain('vulkan');

    const win = webglBrowserExtraArgs('win32', {});
    expect(win).toContain('--js-flags=--expose-gc');
    expect(win).toContain('--use-angle=d3d11');
    expect(win.join(' ')).not.toContain('vulkan');

    const linuxSw = webglBrowserExtraArgs('linux', { ONSET_WEBGL_SOFTWARE: '1' });
    expect(linuxSw).toContain('--use-gl=angle');
    expect(linuxSw.join(' ')).not.toContain('vulkan');

    const wrapped = composeWebglBrowserWrapper('darwin', {}, (argv) => ['sandbox-exec', ...argv]);
    const out = wrapped(['/bin/chrome', '--ignore-gpu-blocklist']);
    expect(out[0]).toBe('sandbox-exec');
    expect(out.filter((x) => x === '--ignore-gpu-blocklist')).toHaveLength(1);
    expect(out).toContain('--use-angle=metal');
  });

  it('converts bottom-up RGBA to top-down RGB24 accurately', () => {
    // 2x2 RGBA bottom-up: row 0 (bottom) = red, blue; row 1 (top) = green, white
    const rgba = new Uint8Array([255, 0, 0, 255, 0, 0, 255, 128, 0, 255, 0, 255, 255, 255, 255, 255]);
    const rgb = rgbaBottomUpToRgbTopDown(rgba, 2, 2);
    expect([...rgb]).toEqual([
      0,
      255,
      0,
      255,
      255,
      255, // top row
      255,
      0,
      0,
      0,
      0,
      255, // bottom row
    ]);
    expect(() => rgbaBottomUpToRgbTopDown(new Uint8Array(3), 2, 2)).toThrow(/字节长度/);
  });

  it('validates exact byte counts and backpressures loopback Blob POST frames', async () => {
    const received: number[] = [];
    const receiver = await startWebglFrameReceiver({
      expectedBytes: 16,
      allowedOrigin: 'http://127.0.0.1:9999',
      onFrame: (buf) => {
        received.push(buf[0]!);
      },
    });
    try {
      const ok = await fetch(receiver.url, { method: 'POST', body: new Blob([new Uint8Array(16).fill(42)]) });
      expect(ok.status).toBe(200);
      expect(received).toEqual([42]);

      const bad = await fetch(receiver.url, { method: 'POST', body: new Blob([new Uint8Array(8)]) });
      expect(bad.status).toBe(400);
      expect(receiver.firstError?.message).toContain('字节数不匹配');
      expect(receiver.receivedFrames).toBe(1);
    } finally {
      await receiver.close();
    }
  });
});

describe.skipIf(!hasFfmpeg)('encodeRawRgbaVideoFromPipe (BT.709 vflip)', () => {
  it('encodes RGBA frames with vflip and BT.709 tags and fails on short frame counts', async () => {
    const dir = tempDir();
    const outMp4 = path.join(dir, 'webgl.mp4');
    const t = newToolchain(process.env as Record<string, string>);
    const w = 32;
    const h = 16;
    await encodeRawRgbaVideoFromPipe(t, {
      dest: outMp4,
      widthPx: w,
      heightPx: h,
      fps: 10,
      totalFrames: 3,
      preset: 'ultrafast',
      vflip: true,
      writeFrames: async (writeRgba) => {
        for (let f = 0; f < 3; f++) {
          const buf = new Uint8Array(w * h * 4);
          buf.fill(f * 60 + 20);
          await writeRgba(buf);
        }
      },
    });
    const media = t.probe(outMp4);
    expect(media.video?.width_px).toBe(w);
    expect(media.video?.height_px).toBe(h);
    expect(media.video?.color_space).toBe('bt709');
    expect(media.video?.color_primaries).toBe('bt709');
    expect(media.video?.color_transfer).toBe('bt709');
    expect(t.countFrames(outMp4)).toBe(3);

    await expect(
      encodeRawRgbaVideoFromPipe(t, {
        dest: path.join(dir, 'short.mp4'),
        widthPx: w,
        heightPx: h,
        fps: 10,
        totalFrames: 3,
        preset: 'ultrafast',
        writeFrames: async (writeRgba) => {
          await writeRgba(new Uint8Array(w * h * 4));
        },
      }),
    ).rejects.toThrow(/帧数量不匹配/);
  });
});
