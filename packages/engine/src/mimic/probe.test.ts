import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Toolchain } from '../mediaprobe/toolchain';
import { floor6 } from './cuts';
import { parseStyleDNA } from './dna';
import { cadenceOf, probeVideo, readStyleDNA } from './probe';
import { hasFfmpeg, movingVideo, multiShotVideo, tempDir } from './testutil';

function snapshot(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else files[path.relative(root, file)] = fs.readFileSync(file).toString('base64');
    }
  };
  walk(root);
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));
}

describe('mimic probe invariants', () => {
  it('averages the two middle durations for an even shot count', () => {
    expect(cadenceOf([{ durationSec: 1 }, { durationSec: 5 }]).medianShotSec).toBe(3);
    expect(cadenceOf([{ durationSec: 1 }, { durationSec: 5 }, { durationSec: 9 }]).medianShotSec).toBe(5);
    expect(cadenceOf([]).medianShotSec).toBe(0);
  });

  it('honors pre-cancellation before touching the input or creating an output marker', async () => {
    const root = tempDir();
    const outDir = path.join(root, 'output');
    const controller = new AbortController();
    controller.abort();
    try {
      await expect(
        probeVideo(path.join(root, 'missing.mp4'), { outDir, signal: controller.signal }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(fs.existsSync(outDir)).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects input intersections and foreign nonempty output directories without deleting files', async () => {
    const root = tempDir();
    try {
      const video = path.join(root, 'input.mp4');
      const outDir = path.join(root, 'output');
      fs.writeFileSync(video, 'not decoded before the guard');
      fs.mkdirSync(outDir);
      const userFile = path.join(outDir, 'keep.txt');
      fs.writeFileSync(userFile, 'keep');
      await expect(probeVideo(video, { outDir })).rejects.toThrow('非空');
      expect(fs.readFileSync(userFile, 'utf8')).toBe('keep');

      const nested = path.join(outDir, 'keyframes');
      fs.mkdirSync(nested);
      const nestedVideo = path.join(nested, 'reference.mp4');
      fs.writeFileSync(nestedVideo, 'keep video');
      await expect(probeVideo(nestedVideo, { outDir })).rejects.toThrow('不能包含输入视频');
      expect(fs.readFileSync(nestedVideo, 'utf8')).toBe('keep video');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!hasFfmpeg)('mimic real FFmpeg probe', () => {
  it('passes cancellation into the asynchronous full-frame count before scanning', async () => {
    const root = tempDir();
    const video = path.join(root, 'cancel-count.mp4');
    multiShotVideo(video, ['#e63946'], 6);
    const controller = new AbortController();
    const original = Toolchain.prototype.countFramesAsync;
    const count = vi.spyOn(Toolchain.prototype, 'countFramesAsync').mockImplementation(async function (
      this: Toolchain,
      file,
      signal,
    ) {
      expect(signal).toBe(controller.signal);
      controller.abort();
      return original.call(this, file, signal);
    });
    try {
      await expect(
        probeVideo(video, { outDir: path.join(root, 'probe'), signal: controller.signal }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(count).toHaveBeenCalledOnce();
      expect(fs.existsSync(path.join(root, 'probe', 'style-dna.json'))).toBe(false);
    } finally {
      count.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('rolls back images and both reports when report staging or the final swap fails', async () => {
    const root = tempDir();
    const originalVideo = path.join(root, 'original.mp4');
    const replacementVideo = path.join(root, 'replacement.mp4');
    multiShotVideo(originalVideo, ['#e63946'], 6);
    multiShotVideo(replacementVideo, ['#101820'], 12);
    const outDir = path.join(root, 'probe');
    const rename = fs.renameSync.bind(fs);
    try {
      const original = await probeVideo(originalVideo, { outDir });
      const before = snapshot(outDir);
      let stagedFailure = true;
      const stagedWrite = vi.spyOn(fs, 'renameSync').mockImplementation((source, destination) => {
        if (
          stagedFailure &&
          String(source).includes('.onset-tmp-') &&
          String(destination).includes('.artifact-work-') &&
          String(destination).endsWith('VIDEO.md')
        ) {
          stagedFailure = false;
          throw new Error('injected staged report failure');
        }
        rename(source, destination);
      });
      try {
        await expect(probeVideo(replacementVideo, { outDir })).rejects.toThrow('injected staged report failure');
      } finally {
        stagedWrite.mockRestore();
      }
      expect(stagedFailure).toBe(false);
      expect(snapshot(outDir)).toEqual(before);
      expect(readStyleDNA(outDir)).toEqual(original.dna);

      let commitFailure = true;
      const commit = vi.spyOn(fs, 'renameSync').mockImplementation((source, destination) => {
        if (
          commitFailure &&
          String(source).includes('.artifact-work-') &&
          String(source).endsWith('VIDEO.md') &&
          path.resolve(String(destination)) === path.resolve(original.videoMDPath)
        ) {
          commitFailure = false;
          throw new Error('injected report commit failure');
        }
        rename(source, destination);
      });
      try {
        await expect(probeVideo(replacementVideo, { outDir })).rejects.toThrow('injected report commit failure');
      } finally {
        commit.mockRestore();
      }
      expect(commitFailure).toBe(false);
      expect(snapshot(outDir)).toEqual(before);
      expect(readStyleDNA(outDir)).toEqual(original.dna);
      expect(
        fs
          .readdirSync(outDir)
          .filter((name) => name.startsWith('.artifact-work-') || name.startsWith('.onset-directory-swap-')),
      ).toEqual([]);

      const upgraded = await probeVideo(replacementVideo, { outDir });
      expect(upgraded.dna.source.filename).toBe('replacement.mp4');
      expect(readStyleDNA(outDir)).toEqual(upgraded.dna);
      for (const shot of upgraded.dna.shots) expect(fs.existsSync(path.join(outDir, shot.keyframePath))).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);

  it('detects exact multi-shot frames and emits deterministic DNA, VIDEO.md, and PNG artifacts', async () => {
    const root = tempDir();
    const video = path.join(root, 'three-shots.mp4');
    multiShotVideo(video);
    try {
      const first = await probeVideo(video, { outDir: path.join(root, 'probe-a'), sensitivity: 0.45 });
      expect(first.dna.source).toMatchObject({
        filename: 'three-shots.mp4',
        width: 160,
        height: 90,
        frameCount: 30,
        fpsRational: '10/1',
        hasAudio: false,
      });
      expect(first.dna.source.durationSec).toBe(3);
      expect(first.dna.transitions.cuts.map((cut) => cut.atFrame)).toEqual([10, 20]);
      expect(first.dna.transitions.cuts.map((cut) => cut.atSec)).toEqual([1, 2]);
      expect(first.dna.shots.map((shot) => [shot.startFrame, shot.endFrame])).toEqual([
        [0, 10],
        [10, 20],
        [20, 30],
      ]);
      expect(first.dna.shots.map((shot) => shot.seamInType)).toEqual(['none', 'hard_cut', 'hard_cut']);
      expect(first.dna.source_assets_copied).toBe(false);
      for (const shot of first.dna.shots) {
        expect(fs.statSync(path.join(first.outDir, shot.keyframePath)).size).toBeGreaterThan(0);
        expect(fs.statSync(path.join(first.outDir, shot.burstPath)).size).toBeGreaterThan(0);
        expect(shot.paletteHex.length).toBeGreaterThan(0);
      }
      for (const cut of first.dna.transitions.cuts)
        expect(fs.statSync(path.join(first.outDir, cut.seamSheetPath)).size).toBeGreaterThan(0);
      const markdown = fs.readFileSync(first.videoMDPath, 'utf8');
      expect(markdown).toContain('## Layer 1 — Overview');
      expect(markdown).toContain('## Layer 3 — Shot Table');
      expect(markdown).toContain('bursts/shot-001-burst.png');
      expect(readStyleDNA(first.outDir)).toEqual(first.dna);
      const withUnknown = structuredClone(first.dna) as any;
      withUnknown.unknownPath = '../escape.png';
      withUnknown.shots[0].unknownPath = '/tmp/escape.png';
      expect(parseStyleDNA(withUnknown)).toEqual(first.dna);

      const rational = structuredClone(first.dna);
      const seconds = (frame: number) => floor6((frame * 1001) / 30000);
      rational.source.fpsRational = '30000/1001';
      rational.source.fps = 29.97003;
      rational.source.durationSec = seconds(rational.source.frameCount);
      for (const shot of rational.shots) {
        shot.startSec = seconds(shot.startFrame);
        shot.endSec = seconds(shot.endFrame);
        shot.durationSec = seconds(shot.endFrame - shot.startFrame);
      }
      for (const cut of rational.transitions.cuts) cut.atSec = seconds(cut.atFrame);
      rational.cadence = cadenceOf(rational.shots);
      expect(parseStyleDNA(rational)).toEqual(rational);

      const invalidMutations = [
        (dna: any) => {
          dna.palette.primary = "#ffffff';color:red";
        },
        (dna: any) => {
          dna.motion.recommendedEasing = "x';globalThis.pwned=true;//";
        },
        (dna: any) => {
          dna.shots[0].keyframePath = '../escape.png';
        },
        (dna: any) => {
          dna.source.filename = 'bad\nname.mp4';
        },
        (dna: any) => {
          dna.source.fps = 30;
        },
        (dna: any) => {
          dna.source.durationSec = 1;
        },
        (dna: any) => {
          dna.shots[0].endSec = 2;
        },
        (dna: any) => {
          dna.shots[0].durationSec = 2;
        },
        (dna: any) => {
          dna.transitions.cuts[0].atSec = 0;
        },
        (dna: any) => {
          dna.cadence.medianShotSec = 300;
        },
      ];
      for (const mutate of invalidMutations) {
        const untrusted = structuredClone(first.dna) as any;
        mutate(untrusted);
        expect(() => parseStyleDNA(untrusted)).toThrow();
      }

      const second = await probeVideo(video, { outDir: path.join(root, 'probe-b'), sensitivity: 0.45 });
      expect(fs.readFileSync(second.styleDNAPath, 'utf8')).toBe(fs.readFileSync(first.styleDNAPath, 'utf8'));
      expect(fs.readFileSync(second.videoMDPath, 'utf8')).toBe(markdown);
      const artifacts = [
        ...first.dna.shots.flatMap((shot) => [shot.keyframePath, shot.burstPath, shot.seamSheetPath]),
        ...first.dna.transitions.cuts.map((cut) => cut.seamSheetPath),
      ].filter((file) => file !== '');
      for (const file of artifacts) {
        const a = fs.readFileSync(path.join(first.outDir, file));
        const b = fs.readFileSync(path.join(second.outDir, file));
        expect(a.equals(b), `${file} 必须在重复运行时逐字节一致`).toBe(true);
      }
      const rerun = await probeVideo(video, { outDir: first.outDir, sensitivity: 0.45 });
      expect(rerun.dna).toEqual(first.dna);
      expect(readStyleDNA(first.outDir)).toEqual(first.dna);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);

  it('profiles local movement without inventing a cut and honors max-shots', async () => {
    const root = tempDir();
    const video = path.join(root, 'moving.mp4');
    movingVideo(video);
    try {
      const result = await probeVideo(video, { outDir: path.join(root, 'probe'), maxShots: 1 });
      expect(result.dna.cadence.shotCount).toBe(1);
      expect(result.dna.shots[0]!.motionLevel).not.toBe('static');
      expect(result.dna.shots[0]!.motion.dominantDirection).toBe('right');
      expect(result.dna.transitions.cuts).toEqual([]);
      expect(result.dna.shots[0]!.burstPath).toBe('bursts/shot-001-burst.png');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it.skipIf(process.platform === 'win32')(
    'sanitizes control characters in source filenames before schema validation',
    async () => {
      const root = tempDir();
      const video = path.join(root, 'line\n\tname.mp4');
      multiShotVideo(video, ['#e63946'], 6);
      try {
        const result = await probeVideo(video, { outDir: path.join(root, 'probe') });
        expect(result.dna.source.filename).toBe('line__name.mp4');
        expect(readStyleDNA(result.outDir)).toEqual(result.dna);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
    60_000,
  );
});
