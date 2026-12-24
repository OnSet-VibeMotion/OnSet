import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodePngRgb } from '../mediaprobe/png_codec';
import { extractExactPngs } from '../mediaprobe/rgb_frames';
import type { Toolchain } from '../mediaprobe/toolchain';
import { generateArtifacts } from './burst';
import { prepareProbeOutput } from './output_guard';
import type { MimicShot, MimicTransition } from './types';

vi.mock('../mediaprobe/rgb_frames', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../mediaprobe/rgb_frames')>()),
  extractExactPngs: vi.fn(),
}));

const extractMock = vi.mocked(extractExactPngs);
const toolchain = { env: {} } as Toolchain;

function shot(index: number, paletteHex = ['#101820']): MimicShot {
  const startFrame = index * 10;
  return {
    index,
    startFrame,
    endFrame: startFrame + 10,
    startSec: index,
    endSec: index + 1,
    durationSec: 1,
    paletteHex,
    motionLevel: 'static',
    motion: {
      level: 'static',
      energy: 0,
      entranceWindowSec: 0,
      exitWindowSec: 0,
      dominantDirection: 'static',
      centerOfMassDrift: [0, 0],
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      peakFrame: startFrame + 5,
    },
    seamInType: index === 0 ? 'none' : 'hard_cut',
    keyframePath: '',
    burstPath: '',
    seamSheetPath: '',
  };
}

function redPng(): Buffer {
  const rgb = new Uint8Array(4 * 4 * 3);
  for (let index = 0; index < rgb.length; index += 3) rgb[index] = 255;
  return encodePngRgb({ width: 4, height: 4, rgb });
}

function fakeExtraction(): void {
  extractMock.mockImplementation(async (_t, _video, frames, workDir) => {
    fs.mkdirSync(workDir, { recursive: true });
    return [...new Set(frames)]
      .sort((a, b) => a - b)
      .map((_frame, index) => {
        const file = path.join(workDir, `frame-${String(index + 1).padStart(6, '0')}.png`);
        fs.writeFileSync(file, redPng());
        return file;
      });
  });
}

describe('mimic artifact batching and ownership', () => {
  let root: string;
  let video: string;
  let outDir: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-mimic-'));
    video = path.join(root, 'reference.mp4');
    fs.writeFileSync(video, 'fixture');
    outDir = prepareProbeOutput(video, path.join(root, 'probe'));
    extractMock.mockReset();
    fakeExtraction();
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('decodes once per width, fills missing palettes, and safely replaces owned outputs', async () => {
    const shots = Array.from({ length: 25 }, (_, index) => shot(index, index === 2 || index === 24 ? [] : undefined));
    const transitions: MimicTransition[] = shots.slice(1).map((item) => ({
      atFrame: item.startFrame,
      atSec: item.startSec,
      type: 'hard_cut',
      score: 1,
      seamSheetPath: '',
    }));

    await generateArtifacts(toolchain, video, outDir, shots, transitions, 24);
    expect(extractMock).toHaveBeenCalledTimes(2);
    expect(extractMock.mock.calls.map((call) => call[4])).toEqual([480, 180]);
    expect(extractMock.mock.calls[0]![2]).toContain(shots[24]!.motion.peakFrame);
    expect(shots[2]!.paletteHex).toEqual(['#ff0000']);
    expect(shots[24]!.paletteHex).toEqual(['#ff0000']);
    expect(shots[24]!.keyframePath).toBe('');
    expect(fs.existsSync(path.join(outDir, shots[0]!.keyframePath))).toBe(true);
    expect(fs.existsSync(path.join(outDir, transitions[0]!.seamSheetPath))).toBe(true);

    const stale = path.join(outDir, 'keyframes', 'stale.png');
    fs.writeFileSync(stale, 'stale');
    await generateArtifacts(toolchain, video, outDir, shots, transitions, 24);
    expect(extractMock).toHaveBeenCalledTimes(4);
    expect(fs.existsSync(stale)).toBe(false);
    expect(fs.existsSync(path.join(outDir, shots[0]!.keyframePath))).toBe(true);
  });

  it('refuses to replace a foreign artifact directory without deleting its files', async () => {
    const foreign = path.join(outDir, 'keyframes');
    fs.mkdirSync(foreign);
    const userFile = path.join(foreign, 'user.txt');
    fs.writeFileSync(userFile, 'keep');

    await expect(generateArtifacts(toolchain, video, outDir, [shot(0)], [], 24)).rejects.toThrow('拒绝替换');
    expect(extractMock).not.toHaveBeenCalled();
    expect(fs.readFileSync(userFile, 'utf8')).toBe('keep');
  });

  it('keeps committed artifacts and only warns when backup and staging cleanup fail', async () => {
    const rm = fs.rmSync.bind(fs);
    const cleanup = vi.spyOn(fs, 'rmSync').mockImplementation((target, options) => {
      const name = path.basename(String(target));
      if (name.startsWith('.onset-directory-swap-') || name.startsWith('.artifact-work-')) {
        throw new Error(`injected cleanup failure: ${name}`);
      }
      rm(target, options);
    });
    const warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
    try {
      await expect(generateArtifacts(toolchain, video, outDir, [shot(0)], [], 24)).resolves.toBeUndefined();
      expect(fs.existsSync(path.join(outDir, 'keyframes', 'shot-001.png'))).toBe(true);
      expect(warning).toHaveBeenCalledTimes(2);
      expect(String(warning.mock.calls[0]![0])).toContain('旧产物备份清理未完成');
      expect(String(warning.mock.calls[1]![0])).toContain('暂存目录清理未完成');
      const retained = fs.readdirSync(outDir);
      expect(retained.some((name) => name.startsWith('.onset-directory-swap-'))).toBe(true);
      expect(retained.some((name) => name.startsWith('.artifact-work-'))).toBe(true);
    } finally {
      cleanup.mockRestore();
      warning.mockRestore();
    }
  });

  it('stops after cancellation before the second decode or artifact writes', async () => {
    const controller = new AbortController();
    extractMock.mockImplementation(async (_t, _video, frames, workDir, _width, signal) => {
      fs.mkdirSync(workDir, { recursive: true });
      const files = [...new Set(frames)]
        .sort((a, b) => a - b)
        .map((_frame, index) => {
          const file = path.join(workDir, `frame-${String(index + 1).padStart(6, '0')}.png`);
          fs.writeFileSync(file, redPng());
          return file;
        });
      controller.abort();
      expect(signal).toBe(controller.signal);
      return files;
    });

    await expect(
      generateArtifacts(toolchain, video, outDir, [shot(0), shot(1)], [], 24, controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(extractMock).toHaveBeenCalledOnce();
    for (const name of ['keyframes', 'bursts', 'seams']) expect(fs.existsSync(path.join(outDir, name))).toBe(false);
    expect(fs.readdirSync(outDir).some((name) => name.startsWith('.artifact-work-'))).toBe(false);
  });
});
