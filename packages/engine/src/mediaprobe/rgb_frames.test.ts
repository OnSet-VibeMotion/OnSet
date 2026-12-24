import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { extractExactPngs } from './rgb_frames';
import type { Ran } from './run';
import type { Toolchain } from './toolchain';

const runMock = vi.fn<Toolchain['runAsync']>();
const toolchain = { ffmpegPath: () => '/fake/ffmpeg', runAsync: runMock, env: {} } as unknown as Toolchain;
const ran = (error: string | null = null): Ran => ({
  stdout: Buffer.alloc(0),
  stderr: Buffer.alloc(0),
  error,
  exited: error !== null,
});

describe('exact PNG extraction', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-mediaprobe-'));
    runMock.mockReset();
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('limits output and never accepts a stale PNG from a previous call', async () => {
    runMock.mockImplementation(async (_command, args) => {
      const filter = args[args.indexOf('-vf') + 1]!;
      const selected = [...filter.matchAll(/eq\(n\\,(\d+)\)/g)].map((match) => Number(match[1]));
      const output = args.at(-1)!;
      selected
        .filter((frame) => frame < 2)
        .forEach((_, index) => {
          fs.writeFileSync(output.replace('%06d', String(index + 1).padStart(6, '0')), 'fresh png');
        });
      return ran();
    });
    const video = path.join(root, 'two-frames.mp4');
    fs.writeFileSync(video, 'fixture');
    const work = path.join(root, 'work');

    const first = await extractExactPngs(toolchain, video, [0, 1], work, 64);
    const firstArgs = runMock.mock.calls[0]![1];
    expect(firstArgs[firstArgs.indexOf('-frames:v') + 1]).toBe('2');
    expect(path.dirname(first[0]!)).not.toBe(work);
    await expect(extractExactPngs(toolchain, video, [0, 3], work, 64)).rejects.toThrow('缺少第 3 帧');
    const secondOutput = runMock.mock.calls[1]![1].at(-1)!;
    expect(path.dirname(secondOutput)).not.toBe(path.dirname(first[0]!));
    expect(fs.readFileSync(first[1]!, 'utf8')).toBe('fresh png');
  });

  it('chunks large requests into bounded select expressions without losing frame order', async () => {
    runMock.mockImplementation(async (_command, args) => {
      const filter = args[args.indexOf('-vf') + 1]!;
      const selected = [...filter.matchAll(/eq\(n\\,(\d+)\)/g)].map((match) => Number(match[1]));
      const output = args.at(-1)!;
      selected.forEach((frame, index) => {
        fs.writeFileSync(output.replace('%06d', String(index + 1).padStart(6, '0')), String(frame));
      });
      return ran();
    });
    const requested = Array.from({ length: 1025 }, (_, index) => 1024 - index);
    const files = await extractExactPngs(
      toolchain,
      path.join(root, 'long.mp4'),
      requested,
      path.join(root, 'long'),
      64,
    );

    expect(runMock).toHaveBeenCalledTimes(5);
    for (const call of runMock.mock.calls) {
      const args = call[1];
      const filter = args[args.indexOf('-vf') + 1]!;
      const count = [...filter.matchAll(/eq\(n\\,/g)].length;
      expect(count).toBeLessThanOrEqual(256);
      expect(filter.length).toBeLessThan(8000);
      expect(args[args.indexOf('-frames:v') + 1]).toBe(String(count));
    }
    expect(files.map((file) => fs.readFileSync(file, 'utf8'))).toEqual(
      Array.from({ length: 1025 }, (_, index) => String(index)),
    );
  });

  it('passes AbortSignal to the asynchronous child and rejects after cancellation', async () => {
    runMock.mockImplementation(
      (_command, _args, options) =>
        new Promise<Ran>((resolve) => {
          options?.signal?.addEventListener('abort', () => resolve(ran('signal: killed')), { once: true });
        }),
    );
    const controller = new AbortController();
    const pending = extractExactPngs(
      toolchain,
      path.join(root, 'video.mp4'),
      [0],
      path.join(root, 'cancel'),
      64,
      controller.signal,
    );
    await vi.waitFor(() => expect(runMock).toHaveBeenCalledOnce());
    expect(runMock.mock.calls[0]![2]?.signal).toBe(controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});
