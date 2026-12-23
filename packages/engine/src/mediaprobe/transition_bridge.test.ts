import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { envMap } from '../envutil';
import { find } from '../toolpath';
import { newToolchain, type Toolchain } from './toolchain';
import {
  type BridgeTargetSpec,
  buildBridgeFilterGraph,
  spliceClipWithBridges,
  synthesizeTransitionBridge,
  type TransitionBridgePrimitive,
} from './transition_bridge';

function findTool(name: string): string | null {
  try {
    return find(name, envMap());
  } catch {
    return null;
  }
}

const ffmpegBin = findTool('ffmpeg');
const ffprobeBin = findTool('ffprobe');
const missing = !ffmpegBin || !ffprobeBin;

const tmpDirs: string[] = [];
function mkTmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-bridge-'));
  tmpDirs.push(d);
  return d;
}

afterEach(() => {
  while (tmpDirs.length > 0) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function makeMovingClip(dest: string, color: string, barColor: string, durationSec: number, fps = 30): void {
  // Moving vertical bar via cross-version overlay expr so every frame has genuine motion across FFmpeg 6/7/8.
  const fc = `color=c=${color}:s=320x240:r=${fps}:d=${durationSec}[bg];color=c=${barColor}:s=40x200:r=${fps}:d=${durationSec}[bar];[bg][bar]overlay=x='mod(n*10,280)':y=20:shortest=1[out]`;
  const ran = spawnSync(
    ffmpegBin!,
    ['-v', 'error', '-y', '-filter_complex', fc, '-map', '[out]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', dest],
    { encoding: 'utf8' },
  );
  if (ran.status !== 0) throw new Error(`生成动态测试素材失败：${ran.stderr}`);
}

const targetSpec: BridgeTargetSpec = {
  widthPx: 320,
  heightPx: 240,
  fps: 30,
  pixelFormat: 'yuv420p',
};

describe('transition_bridge filtergraphs (anti-cheesy & zero static ghosting)', () => {
  it('builds clean cinema filtergraphs without static PNG ghosting or cheesy gimmicks', () => {
    const whip = buildBridgeFilterGraph({
      fromFrames: 30,
      toFrames: 30,
      halfWindowFrames: 4,
      primitive: 'whip_pan',
      target: targetSpec,
    });
    expect(whip).toContain('xfade=transition=slideleft');
    expect(whip).toContain('gblur=');
    expect(whip).toContain('sigmaV=0.01');
    expect(whip).not.toContain('colorchannelmixer=aa=0.5');
    expect(whip).not.toContain('circleopen');
    expect(whip).not.toContain('pixelize');

    const dof = buildBridgeFilterGraph({
      fromFrames: 30,
      toFrames: 30,
      halfWindowFrames: 5,
      primitive: 'dof_push',
      target: targetSpec,
    });
    expect(dof).toContain('xfade=transition=zoomin');
    expect(dof).toContain('gblur=');
    expect(dof).not.toContain('circleopen');

    const sweep = buildBridgeFilterGraph({
      fromFrames: 30,
      toFrames: 30,
      halfWindowFrames: 5,
      primitive: 'occlusion_sweep',
      target: targetSpec,
    });
    expect(sweep).toContain('xfade=transition=smoothleft');
    expect(sweep).not.toContain('wipeleft');

    const dissolve = buildBridgeFilterGraph({
      fromFrames: 30,
      toFrames: 30,
      halfWindowFrames: 5,
      primitive: 'soft_dissolve',
      target: targetSpec,
    });
    expect(dissolve).toContain('xfade=transition=fade');
    expect(dissolve).not.toContain('colorchannelmixer=aa=0.5');
  });
});

describe.skipIf(missing)('transition_bridge real FFmpeg frame-count invariance & moving transitions', () => {
  const tc = (): Toolchain => newToolchain(envMap());

  it('preserves exact sum(scene.frames) == master.frames across all four cinema primitives', async () => {
    const dir = mkTmp();
    const clipA = path.join(dir, 'a.mp4');
    const clipB = path.join(dir, 'b.mp4');
    makeMovingClip(clipA, '#cc2222', '#ffee55', 1, 30);
    makeMovingClip(clipB, '#1a44aa', '#55ffcc', 1, 30);

    const tool = tc();
    const nA = tool.countFrames(clipA);
    const nB = tool.countFrames(clipB);
    expect(nA).toBe(30);
    expect(nB).toBe(30);

    const primitives: TransitionBridgePrimitive[] = ['whip_pan', 'dof_push', 'occlusion_sweep', 'soft_dissolve'];
    const k = 5;

    for (const primitive of primitives) {
      const bridgePath = path.join(dir, `bridge-${primitive}.mp4`);
      await synthesizeTransitionBridge(tool, {
        fromPath: clipA,
        toPath: clipB,
        fromFrames: nA,
        toFrames: nB,
        halfWindowFrames: k,
        primitive,
        target: targetSpec,
        destPath: bridgePath,
      });
      expect(tool.countFrames(bridgePath), `${primitive} bridge frames`).toBe(2 * k);

      // Verify bridge is a genuine moving progression (frames evolve across the 2k window, NOT frozen static 50/50!).
      const startToMid = tool.frameDifference(bridgePath, 0, (k - 1) / 30);
      const midToEnd = tool.frameDifference(bridgePath, k / 30, (2 * k - 1) / 30);
      const startToEnd = tool.frameDifference(bridgePath, 0, (2 * k - 1) / 30);
      expect(startToEnd, `${primitive} start->end delta`).toBeGreaterThan(25);
      expect(startToMid, `${primitive} start->mid delta`).toBeGreaterThan(2);
      expect(midToEnd, `${primitive} mid->end delta`).toBeGreaterThan(2);

      // Splice [0..k-1] into A's tail and [k..2k-1] into B's head and verify exact frame-count invariance.
      const outA = path.join(dir, `a-${primitive}.mp4`);
      const outB = path.join(dir, `b-${primitive}.mp4`);
      await spliceClipWithBridges(tool, {
        sourcePath: clipA,
        destPath: outA,
        totalFrames: nA,
        target: targetSpec,
        tail: { bridgePath, halfWindowFrames: k },
      });
      await spliceClipWithBridges(tool, {
        sourcePath: clipB,
        destPath: outB,
        totalFrames: nB,
        target: targetSpec,
        head: { bridgePath, halfWindowFrames: k },
      });
      expect(tool.countFrames(outA), `${primitive} spliced A frames`).toBe(nA);
      expect(tool.countFrames(outB), `${primitive} spliced B frames`).toBe(nB);

      // Untouched frames far from boundary remain faithful to original clips.
      expect(tool.frameDifferenceBetween(outA, 0, clipA, 0)).toBeLessThan(3);
      expect(tool.frameDifferenceBetween(outB, (nB - 1) / 30, clipB, (nB - 1) / 30)).toBeLessThan(3);
    }
  });

  it('splices both head and tail bridges cleanly on a middle clip and supports opt-in stylized bridge', async () => {
    const dir = mkTmp();
    const clipA = path.join(dir, 'a.mp4');
    const clipB = path.join(dir, 'b.mp4');
    const clipC = path.join(dir, 'c.mp4');
    makeMovingClip(clipA, '#bb2222', '#ffffff', 1, 30);
    makeMovingClip(clipB, '#22aa44', '#111111', 1, 30);
    makeMovingClip(clipC, '#2244bb', '#ffcc00', 1, 30);

    const tool = tc();
    const b1 = path.join(dir, 'b1.mp4');
    const b2 = path.join(dir, 'b2.mp4');
    await synthesizeTransitionBridge(tool, {
      fromPath: clipA,
      toPath: clipB,
      fromFrames: 30,
      toFrames: 30,
      halfWindowFrames: 4,
      primitive: 'whip_pan',
      target: targetSpec,
      destPath: b1,
    });
    await synthesizeTransitionBridge(tool, {
      fromPath: clipB,
      toPath: clipC,
      fromFrames: 30,
      toFrames: 30,
      halfWindowFrames: 5,
      primitive: 'stylized_pixelize',
      target: targetSpec,
      destPath: b2,
    });

    const outB = path.join(dir, 'b-both.mp4');
    await spliceClipWithBridges(tool, {
      sourcePath: clipB,
      destPath: outB,
      totalFrames: 30,
      target: targetSpec,
      head: { bridgePath: b1, halfWindowFrames: 4 },
      tail: { bridgePath: b2, halfWindowFrames: 5 },
    });
    expect(tool.countFrames(outB)).toBe(30);
    // Middle untouched frame (frame 15) stays identical to original clipB.
    expect(tool.frameDifferenceBetween(outB, 15 / 30, clipB, 15 / 30)).toBeLessThan(3);
  });

  it('normalizes mismatched input timebases (1/15360 vs 1/90000) cleanly before xfade', async () => {
    const dir = mkTmp();
    const clipA = path.join(dir, 'tb-15360.mp4');
    const clipB = path.join(dir, 'tb-90000.mp4');
    for (const [dest, color, timescale] of [
      [clipA, '#cc2222', '15360'],
      [clipB, '#2244cc', '90000'],
    ] as const) {
      const ran = spawnSync(
        ffmpegBin!,
        [
          '-v',
          'error',
          '-y',
          '-f',
          'lavfi',
          '-i',
          `color=c=${color}:s=320x240:r=30:d=1`,
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          '-video_track_timescale',
          timescale,
          dest,
        ],
        { encoding: 'utf8' },
      );
      if (ran.status !== 0) throw new Error(`生成不同时间基测试素材失败：${ran.stderr}`);
    }
    const tool = tc();
    const bridgePath = path.join(dir, 'bridge-tb.mp4');
    await synthesizeTransitionBridge(tool, {
      fromPath: clipA,
      toPath: clipB,
      fromFrames: 30,
      toFrames: 30,
      halfWindowFrames: 5,
      primitive: 'whip_pan',
      target: targetSpec,
      destPath: bridgePath,
    });
    expect(tool.countFrames(bridgePath)).toBe(10);
  });
});
