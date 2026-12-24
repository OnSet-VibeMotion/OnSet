import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseStyleDNA } from './dna';
import { probeVideo, readStyleDNA } from './probe';
import { hasFfmpeg, movingVideo, multiShotVideo, tempDir } from './testutil';

describe.skipIf(!hasFfmpeg)('mimic real FFmpeg probe', () => {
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
});
