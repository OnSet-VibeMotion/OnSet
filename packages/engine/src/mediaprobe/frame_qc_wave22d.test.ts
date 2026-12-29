import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { envMap } from '../envutil';
import {
  buildBumperIgnoredRanges,
  buildHeadTailIgnoredRanges,
  bumperSidecarPath,
  readBumperMetaForVideo,
  removeBumperSidecar,
  subtractFrameRanges,
  writeBumperSidecar,
} from './bumper_meta';
import { runFrameQC } from './frame_qc';
import { buildVideoIssues } from './frame_qc_parse';
import { analyzeEdgeFrame, EdgeFrameBytes, EdgeStripBytes, EdgeStripThickness, EdgeStripWidth } from './frame_qc_types';
import { ffmpeg, hasFfmpeg } from './testutil';
import { newToolchain } from './toolchain';

const cleanup: string[] = [];
function makeTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-frame-qc-w22d-'));
  cleanup.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of cleanup) fs.rmSync(dir, { recursive: true, force: true });
});

function makeEdgeBuf(fill: (edgeIdx: number, x: number, y: number) => number): Buffer {
  const buf = Buffer.alloc(EdgeFrameBytes);
  for (let e = 0; e < 4; e++) {
    const base = e * EdgeStripBytes;
    for (let y = 0; y < EdgeStripThickness; y++) {
      for (let x = 0; x < EdgeStripWidth; x++) {
        buf[base + y * EdgeStripWidth + x] = Math.max(0, Math.min(255, Math.round(fill(e, x, y))));
      }
    }
  }
  return buf;
}

/** 确定性伪随机噪声（避免测试抖动）。 */
function detNoise(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x) - 0.5;
}

describe('bumper metadata & interval exclusion', () => {
  it('writes, validates SHA-256, and removes bumper sidecar metadata', () => {
    const dir = makeTmp();
    const video = path.join(dir, 'final.mp4');
    fs.writeFileSync(video, 'VIDEO-CONTENT');
    const sha = crypto.createHash('sha256').update('VIDEO-CONTENT').digest('hex');

    const meta = writeBumperSidecar(video, {
      video_sha256: sha,
      fps: 30,
      intro_frames: 50,
      outro_frames: 74,
      main_frames: 300,
      total_frames: 424,
    });
    expect(meta).not.toBeNull();
    expect(fs.existsSync(bumperSidecarPath(video))).toBe(true);
    expect(readBumperMetaForVideo(video, sha)?.ranges).toEqual([
      { reason: 'bumper_intro', start_frame: 0, end_frame: 49, start_seconds: 0, end_seconds: 1.667 },
      { reason: 'bumper_outro', start_frame: 350, end_frame: 423, start_seconds: 11.667, end_seconds: 14.133 },
    ]);
    // SHA mismatch invalidates stale sidecar
    expect(readBumperMetaForVideo(video, 'deadbeef')).toBeNull();

    // Disabling bumpers cleans up sidecar
    removeBumperSidecar(video);
    expect(fs.existsSync(bumperSidecarPath(video))).toBe(false);
  });

  it('subtracts bumper and head/tail ranges while keeping mid-video and straddling blacks strict', () => {
    const ignored = [
      ...buildBumperIgnoredRanges({ introFrames: 30, outroFrames: 60, totalFrames: 300, fps: 30 }),
      ...buildHeadTailIgnoredRanges({ ignoreHeadMs: 0, ignoreTailMs: 0, totalFrames: 300, fps: 30 }),
    ];
    expect(subtractFrameRanges(240, 299, ignored)).toEqual([]); // fully inside outro bumper
    expect(subtractFrameRanges(0, 20, ignored)).toEqual([]); // fully inside intro bumper
    expect(subtractFrameRanges(100, 102, ignored)).toEqual([[100, 102]]); // mid-video untouched
    expect(subtractFrameRanges(230, 250, ignored)).toEqual([[230, 239]]); // straddling outro still caught!

    const issues = buildVideoIssues({
      fps: 30,
      totalFrames: 300,
      scenes: [],
      frames: [],
      blacks: [
        { startSeconds: 100 / 30, endSeconds: 103 / 30, durationSeconds: 3 / 30 }, // mid-video -> fail
        { startSeconds: 245 / 30, endSeconds: 299 / 30, durationSeconds: 54 / 30 }, // official outro -> ignored
      ],
      freezes: [],
      edges: [],
      freezeSeconds: 1.2,
      freezeWarnMultiplier: 2,
      freezeFailMultiplier: 4,
      flashDelta: 45,
      flashNeighborTolerance: 35,
      flatRangeThreshold: 4,
      minEdgeFrames: 3,
      ignoredRanges: ignored,
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: 'black', severity: 'fail', start_frame: 100, end_frame: 102 });
  });
});

describe('edge_clip false-positive elimination (warm-paper vs cropped subtitle)', () => {
  it('returns 0 edge_clip on uniform, vignette, smooth gradient, grain, and stray speck warm-paper canvases', () => {
    // 1. Uniform warm paper (#f4efe6 ≈ 232)
    const uniform = makeEdgeBuf(() => 232);
    expect(Object.values(analyzeEdgeFrame(uniform)).every((m) => !m.clipped)).toBe(true);

    // 2. Warm paper with smooth vignette (242 center → 170 corners, range=72, stddev>18)
    const vignette = makeEdgeBuf((_e, x) => {
      const t = Math.abs(x - EdgeStripWidth / 2) / (EdgeStripWidth / 2);
      return 242 - 72 * t * t;
    });
    const vigRes = analyzeEdgeFrame(vignette);
    expect(vigRes.top.range).toBeGreaterThanOrEqual(50);
    expect(Object.values(vigRes).every((m) => !m.clipped)).toBe(true);

    // 3. Full-bleed warm paper with uncorrelated coarse organic grain (±30)
    const grainy = makeEdgeBuf((e, x, y) => 222 + detNoise(e * 10000 + y * 500 + x) * 60);
    const grainRes = analyzeEdgeFrame(grainy);
    expect(grainRes.top.range).toBeGreaterThanOrEqual(50);
    expect(Object.values(grainRes).every((m) => !m.clipped)).toBe(true);

    // 4. Warm paper + vignette + single stray dark fiber speck (maxGrad >= 55)
    const speck = makeEdgeBuf((_e, x, y) => {
      const t = Math.abs(x - EdgeStripWidth / 2) / (EdgeStripWidth / 2);
      if (x === 40 && y === 0) return 150;
      return 240 - 65 * t * t;
    });
    const speckRes = analyzeEdgeFrame(speck);
    expect(speckRes.top.maxGrad).toBeGreaterThanOrEqual(55);
    expect(Object.values(speckRes).every((m) => !m.clipped)).toBe(true);
  });

  it('flags cropped high-contrast subtitle text and solid cards touching an edge', () => {
    // 1. Cropped dark-ink subtitle strokes on warm paper touching bottom edge (spanning 2 rows)
    const subtitle = makeEdgeBuf((e, x, y) => {
      if (e !== 1) return 235;
      const inTextBand = x >= 28 && x < 92 && Math.floor((x - 28) / 4) % 2 === 0 && y >= 2;
      return inTextBand ? 28 : 235;
    });
    const subRes = analyzeEdgeFrame(subtitle);
    expect(subRes.bottom.clipped).toBe(true);
    expect(subRes.top.clipped).toBe(false);

    // 2. Single-row grazing subtitle ascender/descender touching top edge (y=0)
    const grazing = makeEdgeBuf((e, x, y) => {
      if (e !== 0) return 235;
      const inGlyph = x >= 35 && x < 85 && Math.floor((x - 35) / 5) % 2 === 0 && y === 0;
      return inGlyph ? 20 : 235;
    });
    expect(analyzeEdgeFrame(grazing).top.clipped).toBe(true);

    // 3. Solid high-contrast UI card/box clipped at top edge
    const card = makeEdgeBuf((e, x) => {
      if (e !== 0) return 38;
      return x >= 30 && x < 90 ? 235 : 38;
    });
    expect(analyzeEdgeFrame(card).top.clipped).toBe(true);
  });
});

describe.skipIf(!hasFfmpeg)('frame_qc bumper-aware FFmpeg integration', () => {
  it('passes when black outro belongs to official bumper sidecar, but fails without ignore-bumper or on mid-video black', async () => {
    const dir = makeTmp();
    const body = path.join(dir, 'body.mp4');
    const outro = path.join(dir, 'outro.mp4');
    const joined = path.join(dir, 'with-outro.mp4');

    // 1.5s clean dynamic body (45 frames) + 1.0s black official bumper outro (30 frames)
    ffmpeg(
      '-f',
      'lavfi',
      '-i',
      'color=c=0x1e2a3a:s=320x240:r=30:d=1.5',
      '-f',
      'lavfi',
      '-i',
      'color=c=0xffdd66:s=40x40:r=30:d=1.5',
      '-filter_complex',
      "[0:v][1:v]overlay=x='60+mod(n*4,160)':y=100:shortest=1[v]",
      '-map',
      '[v]',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      body,
    );
    ffmpeg('-f', 'lavfi', '-i', 'color=c=black:s=320x240:r=30:d=1.0', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', outro);
    const list = path.join(dir, 'list.txt');
    fs.writeFileSync(list, `file '${body}'\nfile '${outro}'\n`);
    ffmpeg('-f', 'concat', '-safe', '0', '-i', list, '-c:v', 'copy', joined);

    const sha = crypto.createHash('sha256').update(fs.readFileSync(joined)).digest('hex');
    writeBumperSidecar(joined, {
      video_sha256: sha,
      fps: 30,
      intro_frames: 0,
      outro_frames: 30,
      main_frames: 45,
      total_frames: 75,
    });

    const chain = newToolchain(envMap());
    const ignored = await runFrameQC(chain, { video: joined, fps: 30, checkAudio: false });
    expect(ignored.verdict, JSON.stringify(ignored.issues)).toBe('pass');
    expect(ignored.issues.filter((i) => i.kind === 'black')).toEqual([]);
    expect(ignored.ignored_ranges).toEqual([
      expect.objectContaining({ reason: 'bumper_outro', start_frame: 45, end_frame: 74 }),
    ]);

    const strict = await runFrameQC(chain, { video: joined, fps: 30, checkAudio: false, ignoreBumper: false });
    expect(strict.verdict).toBe('fail');
    expect(strict.issues.some((i) => i.kind === 'black')).toBe(true);

    // Without bumper sidecar, --ignore-tail-ms suppresses the outro too
    removeBumperSidecar(joined);
    const tailIgnored = await runFrameQC(chain, {
      video: joined,
      fps: 30,
      checkAudio: false,
      ignoreTailMs: 1050,
    });
    expect(tailIgnored.verdict, JSON.stringify(tailIgnored.issues)).toBe('pass');
  }, 30_000);
});
