import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  analyzeJoinProfile,
  analyzeJoinProfileFrames,
  DefaultJoinProfileHeight,
  DefaultJoinProfileWidth,
  writeJoinProfileReportJSON,
} from './join-profile';
import { newToolchain } from './toolchain';

const W = DefaultJoinProfileWidth;
const H = DefaultJoinProfileHeight;

function solidFrame(r: number, g: number, b: number): Uint8Array {
  const out = new Uint8Array(W * H * 3);
  for (let i = 0; i < W * H; i++) {
    out[i * 3] = r;
    out[i * 3 + 1] = g;
    out[i * 3 + 2] = b;
  }
  return out;
}

function blendFrames(a: Uint8Array, b: Uint8Array, t: number): Uint8Array {
  const out = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) {
    out[i] = Math.round(a[i]! * (1 - t) + b[i]! * t);
  }
  return out;
}

function withBox(
  base: Uint8Array,
  x0: number,
  y0: number,
  bw: number,
  bh: number,
  r: number,
  g: number,
  b: number,
): Uint8Array {
  const out = new Uint8Array(base);
  for (let y = y0; y < Math.min(H, y0 + bh); y++) {
    for (let x = x0; x < Math.min(W, x0 + bw); x++) {
      const idx = (y * W + x) * 3;
      out[idx] = r;
      out[idx + 1] = g;
      out[idx + 2] = b;
    }
  }
  return out;
}

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const tempDirs: string[] = [];
function mkTmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-join-profile-'));
  tempDirs.push(d);
  return d;
}

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('join-profile pure frame analysis', () => {
  it('identifies a clean hard cut and a soft crossfade while ignoring localized in-shot motion', () => {
    const sceneA = solidFrame(16, 36, 92);
    const sceneB = solidFrame(230, 170, 32);
    const sceneC = solidFrame(24, 156, 108);

    const frames: Uint8Array[] = [];
    // 0..29: Scene A with a small moving white box (in-shot motion burst)
    for (let i = 0; i < 30; i++) {
      const x = i >= 8 && i <= 20 ? 4 + (i - 8) : i < 8 ? 4 : 16;
      frames.push(withBox(sceneA, x, 6, 4, 4, 250, 250, 250));
    }
    // 30..59: Hard cut at frame 30 to Scene B
    for (let i = 0; i < 30; i++) frames.push(sceneB);
    // 60..74: Soft crossfade (15 frames = 500ms at 30fps) from Scene B to Scene C
    for (let i = 1; i <= 15; i++) frames.push(blendFrames(sceneB, sceneC, i / 16));
    // 75..99: Scene C static
    for (let i = 0; i < 25; i++) frames.push(sceneC);

    const report = analyzeJoinProfileFrames(frames, { fps: 30 });
    expect(report.summary.totalFrames).toBe(100);
    expect(report.summary.hardCutCount).toBe(1);
    expect(report.summary.softJoinCount).toBe(1);
    expect(report.summary.inShotMotionBursts).toBeGreaterThanOrEqual(1);

    const hard = report.joins.find((j) => j.kind === 'hard_cut')!;
    expect(hard.startFrame).toBe(30);
    expect(hard.durationMs).toBe(0);
    expect(hard.deltaBeforeAfter).toBeGreaterThan(0.35);

    const soft = report.joins.find((j) => j.kind === 'soft_join')!;
    expect(soft.startFrame).toBeGreaterThanOrEqual(59);
    expect(soft.endFrame).toBeLessThanOrEqual(76);
    expect(soft.durationMs).toBeGreaterThanOrEqual(450);
    expect(soft.durationMs).toBeLessThanOrEqual(600);
    expect(soft.deltaBeforeAfter).toBeGreaterThan(0.35);
  });

  it('rejects a single-frame flash and merges fade-through-black into one soft join', () => {
    const sceneA = solidFrame(30, 50, 120);
    const black = solidFrame(0, 0, 0);
    const white = solidFrame(255, 255, 255);
    const sceneB = solidFrame(220, 90, 40);

    const frames: Uint8Array[] = [];
    for (let i = 0; i < 15; i++) frames.push(sceneA);
    frames.push(white); // 1-frame white flash at frame 15
    for (let i = 0; i < 15; i++) frames.push(sceneA);
    // Fade to black (6f) + 2 black hold frames + fade up to Scene B (6f)
    for (let i = 1; i <= 6; i++) frames.push(blendFrames(sceneA, black, i / 6));
    frames.push(black, black);
    for (let i = 1; i <= 6; i++) frames.push(blendFrames(black, sceneB, i / 6));
    for (let i = 0; i < 15; i++) frames.push(sceneB);

    const report = analyzeJoinProfileFrames(frames, { fps: 30 });
    expect(report.summary.hardCutCount).toBe(0);
    expect(report.summary.softJoinCount).toBe(1);
    expect(report.joins[0]!.kind).toBe('soft_join');
    expect(report.joins[0]!.deltaBeforeAfter).toBeGreaterThan(0.25);
  });

  it('merges consecutive high-delta ramp frames into a single soft_join rather than multiple hard cuts', () => {
    const levels = [0, 0, 64, 128, 192, 255, 255, 255, 255, 255];
    const frames = levels.map((v) => solidFrame(v, v, v));
    const report = analyzeJoinProfileFrames(frames, { fps: 30 });
    expect(report.summary.hardCutCount).toBe(0);
    expect(report.summary.softJoinCount).toBe(1);
    expect(report.joins[0]!.startFrame).toBe(2);
    expect(report.joins[0]!.endFrame).toBe(5);
  });

  it('detects a soft crossfade even after >3s of uninterrupted localized in-shot motion', () => {
    const sceneA = solidFrame(16, 36, 92);
    const sceneB = solidFrame(220, 180, 40);
    const frames: Uint8Array[] = [];
    // 105 frames (>3.5s at 30fps) of uninterrupted 20-pixel localized oscillation
    for (let i = 0; i < 105; i++) {
      const bright = i % 2 === 0 ? 255 : 10;
      frames.push(withBox(sceneA, 2, 2, 5, 4, bright, bright, bright));
    }
    // Followed immediately (no quiet gap) by a 16-frame crossfade to Scene B
    for (let i = 1; i <= 16; i++) {
      const base = blendFrames(sceneA, sceneB, i / 16);
      const bright = (105 + i) % 2 === 0 ? 255 : 10;
      frames.push(withBox(base, 2, 2, 5, 4, bright, bright, bright));
    }
    // Continued localized motion in Scene B
    for (let i = 0; i < 15; i++) {
      const bright = i % 2 === 0 ? 255 : 10;
      frames.push(withBox(sceneB, 2, 2, 5, 4, bright, bright, bright));
    }

    const report = analyzeJoinProfileFrames(frames, { fps: 30 });
    expect(report.summary.hardCutCount).toBe(0);
    expect(report.summary.softJoinCount).toBe(1);
    expect(report.joins[0]!.startFrame).toBeGreaterThanOrEqual(103);
    expect(report.joins[0]!.endFrame).toBeLessThanOrEqual(123);
    expect(report.joins[0]!.deltaBeforeAfter).toBeGreaterThan(0.35);
  });
});

describe('join-profile real FFmpeg integration', () => {
  it.skipIf(!hasFfmpeg())('detects hard cut + crossfade + ignores in-shot motion in synthesized MP4', async () => {
    const dir = mkTmp();
    const mp4 = path.join(dir, 'sample.mp4');
    // Scene 1 (0..1.5s): deep navy with moving small box (in-shot motion)
    // Hard cut at 1.5s -> Scene 2 (1.5..3.0s): bright gold
    // Crossfade (0.5s at 2.5..3.0s of combined stream -> actually xfade between s2 and s3): emerald green
    const filter = [
      'color=c=#102050:s=320x180:r=30:d=1.5[bg1]',
      'color=c=white:s=36x36:r=30:d=1.5[box1]',
      "[bg1][box1]overlay=x='20+t*90':y=65:shortest=1[s1]",
      'color=c=#f0b020:s=320x180:r=30:d=1.5[s2]',
      'color=c=#188858:s=320x180:r=30:d=1.5[s3]',
      '[s2][s3]xfade=transition=fade:duration=0.5:offset=1.0[s23]',
      '[s1][s23]concat=n=2:v=1:a=0,format=yuv420p[v]',
    ].join(';');

    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-filter_complex',
        filter,
        '-map',
        '[v]',
        '-c:v',
        'libx264',
        '-crf',
        '18',
        mp4,
      ],
      { stdio: 'pipe' },
    );

    const outJson = path.join(dir, 'join-profile.json');
    const report = await analyzeJoinProfile(mp4, {
      toolchain: newToolchain(process.env as Record<string, string>),
      outPath: outJson,
    });

    expect(report.summary.width).toBe(32);
    expect(report.summary.height).toBe(18);
    expect(report.summary.hardCutCount).toBe(1);
    expect(report.summary.softJoinCount).toBe(1);
    const hard = report.joins.find((j) => j.kind === 'hard_cut')!;
    const soft = report.joins.find((j) => j.kind === 'soft_join')!;
    expect(hard.startSec).toBeGreaterThanOrEqual(1.4);
    expect(hard.startSec).toBeLessThanOrEqual(1.65);
    expect(soft.startSec).toBeGreaterThanOrEqual(2.35);
    expect(soft.endSec).toBeLessThanOrEqual(3.2);
    expect(soft.durationMs).toBeGreaterThanOrEqual(350);
    expect(report.video_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(fs.existsSync(outJson)).toBe(true);

    const copyPath = path.join(dir, 'nested', 'copy.json');
    writeJoinProfileReportJSON(report, copyPath);
    expect(JSON.parse(fs.readFileSync(copyPath, 'utf8')).summary.totalJoins).toBe(2);
  });
});
