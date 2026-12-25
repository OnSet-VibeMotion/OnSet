import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { encodePngRgb } from '../mediaprobe/png_codec';
import { runFFmpeg } from '../mediaprobe/rgb_frames';
import { hasFfmpeg, toolchain } from '../mediaprobe/testutil';
import { Toolchain } from '../mediaprobe/toolchain';
import { analyzeFlickerFrames, pngDirectory, scanFilmFlicker } from './film-scan';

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

describe('film scan input safety and cancellation', () => {
  function sourceFrame(): { dir: string; frames: string; source: string } {
    const dir = temp();
    const frames = path.join(dir, 'frames');
    fs.mkdirSync(frames);
    const source = path.join(frames, 'frame_001.png');
    fs.writeFileSync(source, 'source-frame');
    return { dir, frames, source };
  }

  function noDecodeToolchain(): Toolchain {
    const value = new Toolchain('/unused', '', {});
    value.ffmpegPath = () => {
      throw new Error('解码不应启动');
    };
    return value;
  }

  function fakeToolchain(dir: string): { value: Toolchain; capture: string } {
    const executable = path.join(dir, 'fake-ffmpeg.cjs');
    const capture = path.join(dir, 'ffmpeg-args.json');
    fs.writeFileSync(
      executable,
      `#!${process.execPath}\nconst fs = require('node:fs');\nconst args = process.argv.slice(2);\nif (args.includes('rawvideo')) {\n  const source = args[args.indexOf('-i') + 1].replace('%06d', '000001');\n  fs.readFileSync(source);\n  process.stdout.write(Buffer.alloc(12), () => process.exit(0));\n} else {\n  fs.writeFileSync(process.env.FAKE_CAPTURE, JSON.stringify(args));\n  const output = args[args.length - 1];\n  fs.writeFileSync(args.includes('-update') ? output : output.replace('%06d', '000001'), 'contact');\n}\n`,
      { mode: 0o755 },
    );
    const value = new Toolchain('/unused', '', { FAKE_CAPTURE: capture });
    value.ffmpegPath = () => executable;
    return { value, capture };
  }

  it('orders PNG frames by UTF-8 bytes rather than locale', () => {
    const dir = temp();
    for (const name of ['a.png', 'ä.png', 'z.png']) fs.writeFileSync(path.join(dir, name), 'frame');
    expect(pngDirectory(dir)).toEqual(['a.png', 'z.png', 'ä.png']);
  });

  it('rejects direct and hard-linked contact-sheet aliases before decoding', async () => {
    for (const kind of ['direct', 'hardlink']) {
      const { dir, frames, source } = sourceFrame();
      const contactSheet = kind === 'direct' ? source : path.join(dir, 'contact.png');
      if (kind === 'hardlink') fs.linkSync(source, contactSheet);
      await expect(
        scanFilmFlicker(frames, { contactSheet, toolchain: noDecodeToolchain(), tempRoot: dir }),
      ).rejects.toThrow('contactSheet 不能覆盖输入源帧');
      expect(fs.readFileSync(source, 'utf8')).toBe('source-frame');
    }
  });

  it.skipIf(process.platform === 'win32')('rejects a symbolic-link contact-sheet alias before decoding', async () => {
    const { dir, frames, source } = sourceFrame();
    const contactSheet = path.join(dir, 'contact.png');
    fs.symlinkSync(source, contactSheet, 'file');
    await expect(
      scanFilmFlicker(frames, { contactSheet, toolchain: noDecodeToolchain(), tempRoot: dir }),
    ).rejects.toThrow('contactSheet 不能覆盖输入源帧');
    expect(fs.readFileSync(source, 'utf8')).toBe('source-frame');
  });

  it.skipIf(process.platform === 'win32')(
    'reads symbolic-link sources through readable temporary hard links',
    async () => {
      const dir = temp();
      const frames = path.join(dir, 'frames');
      fs.mkdirSync(frames);
      const actual = path.join(dir, 'actual.png');
      fs.writeFileSync(actual, 'source-frame');
      fs.symlinkSync('../actual.png', path.join(frames, 'frame_001.png'));
      const { value } = fakeToolchain(dir);
      const result = await scanFilmFlicker(frames, {
        toolchain: value,
        width: 2,
        height: 2,
        tempRoot: dir,
      });
      expect(result).toMatchObject({ ok: true, input_kind: 'png_sequence', frame_count: 1 });
    },
  );

  it.skipIf(process.platform === 'win32')(
    'uses literal single-image output for percent-pattern contact sheets',
    async () => {
      const dir = temp();
      const frames = path.join(dir, 'frames');
      fs.mkdirSync(frames);
      const source = path.join(frames, '000001.png');
      fs.writeFileSync(source, 'source-frame');
      fs.writeFileSync(path.join(frames, '000002.png'), 'second-frame');
      const contactSheet = path.join(frames, '%06d.png');
      const { value, capture } = fakeToolchain(dir);
      const result = await scanFilmFlicker(frames, {
        toolchain: value,
        width: 2,
        height: 2,
        contactSheet,
        tempRoot: dir,
      });
      const args = JSON.parse(fs.readFileSync(capture, 'utf8')) as string[];
      expect(args.slice(args.indexOf('image2') + 1, args.indexOf('image2') + 4)).toEqual(['-update', '1', '-c:v']);
      expect(result.contact_sheet).toBe(contactSheet);
      expect(fs.readFileSync(source, 'utf8')).toBe('source-frame');
      expect(fs.readFileSync(contactSheet, 'utf8')).toBe('contact');
    },
  );

  it.skipIf(process.platform === 'win32')('passes cancellation to asynchronous contact-sheet generation', async () => {
    const dir = temp();
    const input = path.join(dir, 'fixture.mp4');
    const executable = path.join(dir, 'fake-ffmpeg.cjs');
    fs.writeFileSync(input, 'fixture');
    fs.writeFileSync(
      executable,
      `#!${process.execPath}\nconst args = process.argv.slice(2);\nif (args.includes('rawvideo')) process.stdout.write(Buffer.alloc(12), () => process.exit(0));\nelse setTimeout(() => process.exit(0), 250);\n`,
      { mode: 0o755 },
    );
    const controller = new AbortController();
    const value = new Toolchain('/unused', '', {});
    value.ffmpegPath = () => executable;
    const runAsync = value.runAsync.bind(value);
    let seenSignal: AbortSignal | undefined;
    value.runAsync = (command, args, options) => {
      seenSignal = options?.signal;
      const pending = runAsync(command, args, options);
      controller.abort();
      return pending;
    };
    await expect(
      scanFilmFlicker(input, {
        toolchain: value,
        width: 2,
        height: 2,
        contactSheet: path.join(dir, 'contact.png'),
        signal: controller.signal,
        tempRoot: dir,
      }),
    ).rejects.toThrow(/aborted/i);
    expect(seenSignal).toBe(controller.signal);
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

  it.skipIf(process.platform === 'win32' || !hasFfmpeg)(
    'resolves symbolic-link source frames before creating temporary links',
    async () => {
      const dir = temp();
      const frames = path.join(dir, 'frames');
      fs.mkdirSync(frames);
      const actual = path.join(dir, 'actual.png');
      fs.writeFileSync(actual, encodePngRgb({ width: 16, height: 16, rgb: new Uint8Array(16 * 16 * 3).fill(40) }));
      for (const name of ['frame_001.png', 'frame_002.png']) fs.symlinkSync('../actual.png', path.join(frames, name));
      const result = await scanFilmFlicker(frames, {
        toolchain: toolchain(),
        width: 16,
        height: 16,
        tempRoot: dir,
      });
      expect(result).toMatchObject({ ok: true, input_kind: 'png_sequence', frame_count: 2 });
    },
    30_000,
  );

  it.skipIf(!hasFfmpeg)(
    'writes a percent-pattern contact sheet literally without overwriting a source frame',
    async () => {
      const dir = temp();
      const frames = path.join(dir, 'frames');
      fs.mkdirSync(frames);
      for (const [index, value] of [20, 40].entries()) {
        fs.writeFileSync(
          path.join(frames, `${String(index + 1).padStart(6, '0')}.png`),
          encodePngRgb({ width: 16, height: 16, rgb: new Uint8Array(16 * 16 * 3).fill(value) }),
        );
      }
      const source = path.join(frames, '000001.png');
      const before = fs.readFileSync(source);
      const contactSheet = path.join(frames, '%06d.png');
      const result = await scanFilmFlicker(frames, {
        toolchain: toolchain(),
        width: 16,
        height: 16,
        contactSheet,
        tempRoot: dir,
      });
      expect(result).toMatchObject({ ok: true, frame_count: 2, contact_sheet: contactSheet });
      expect(fs.readFileSync(source)).toEqual(before);
      expect(fs.statSync(contactSheet).size).toBeGreaterThan(100);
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
