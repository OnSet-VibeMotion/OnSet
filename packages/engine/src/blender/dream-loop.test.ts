import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Toolchain } from '../mediaprobe/toolchain';
import { compareDreamImages, evaluateDreamIteration, getDreamLoopStatus, initDreamLoop } from './dream-loop';

const dirs: string[] = [];
const hasFfmpeg =
  spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 &&
  spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-dream-loop-'));
  dirs.push(dir);
  return dir;
}
function raw(color: [number, number, number]): Buffer {
  const pixels = Buffer.alloc(64 * 64 * 3);
  for (let i = 0; i < pixels.length; i += 3) {
    pixels[i] = color[0];
    pixels[i + 1] = color[1];
    pixels[i + 2] = color[2];
  }
  return pixels;
}
function image(color: [number, number, number]) {
  return { width: 64, height: 64, rgb: new Uint8Array(raw(color)) };
}
const rawToolchain = {
  ffmpegPath: () => '/mock/ffmpeg',
  runAsync: async (_command: string, args: string[]) => {
    const file = args[args.indexOf('-i') + 1]!;
    return { stdout: fs.readFileSync(file), stderr: Buffer.alloc(0), error: null, exited: false };
  },
} as unknown as Toolchain;
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('deterministic dream-loop image metrics', () => {
  it('gives exact matches 100 and penalizes color and luma differences', () => {
    expect(compareDreamImages(image([20, 40, 60]), image([20, 40, 60]))).toEqual({
      maeRgb: 0,
      lumaDist: 0,
      colorScore: 100,
      score: 100,
    });
    const darker = compareDreamImages(image([180, 180, 180]), image([80, 80, 80]));
    expect(darker.maeRgb).toBe(100);
    expect(darker.lumaDist).toBe(1);
    expect(darker.colorScore).toBe(65);
    expect(darker.score).toBeLessThan(65);
    const palette = compareDreamImages(image([255, 0, 0]), image([0, 255, 255]));
    expect(palette.colorScore).toBeLessThan(70);
    expect(palette.score).toBeLessThan(60);
  });

  it('persists locked target policy, notes, scores, and converged status', async () => {
    const root = tempDir();
    const target = path.join(root, 'target.png');
    const render = path.join(root, 'render.png');
    fs.writeFileSync(target, raw([40, 60, 80]));
    fs.writeFileSync(render, raw([40, 60, 80]));
    const session = path.join(root, 'session');
    const initial = initDreamLoop(session, { targetImage: target });
    expect(initial).toMatchObject({ maxIterations: 5, convergenceScore: 90, status: 'active', iterations: [] });
    const evaluated = await evaluateDreamIteration(session, {
      renderImage: render,
      notes: '  VLM: silhouette matches  ',
      toolchain: rawToolchain,
    });
    expect(evaluated).toMatchObject({
      iteration: 1,
      metrics: { score: 100 },
      improvementDelta: null,
      hints: { converged: true },
      notes: ['VLM: silhouette matches'],
      status: 'converged',
      stopRecommended: true,
    });
    expect(getDreamLoopStatus(session)).toMatchObject({ iterationCount: 1, remainingIterations: 4, latestScore: 100 });
    const persisted = JSON.parse(fs.readFileSync(path.join(session, 'dream-loop.json'), 'utf8'));
    expect(persisted.iterations[0].renderSha256).toMatch(/^[a-f0-9]{64}$/);
    await expect(evaluateDreamIteration(session, { renderImage: render, toolchain: rawToolchain })).rejects.toThrow(
      '已停止',
    );
    expect(() => initDreamLoop(session, { targetImage: target })).toThrow('已初始化');
  });

  it('detects exposure and framing hints, plateaus, and target tampering', async () => {
    const root = tempDir();
    const target = path.join(root, 'target.png');
    const render = path.join(root, 'render.png');
    const targetPixels = raw([120, 120, 120]);
    const renderPixels = raw([20, 20, 20]);
    // Shift the bright centroid left on target and right on render.
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const i = (y * 64 + x) * 3;
        targetPixels[i] = targetPixels[i + 1] = targetPixels[i + 2] = x < 32 ? 220 : 20;
        renderPixels[i] = renderPixels[i + 1] = renderPixels[i + 2] = x < 32 ? 20 : 40;
      }
    }
    fs.writeFileSync(target, targetPixels);
    fs.writeFileSync(render, renderPixels);
    const session = path.join(root, 'session');
    initDreamLoop(session, { targetImage: target, convergenceScore: 100, plateauIterations: 1 });
    const first = await evaluateDreamIteration(session, { renderImage: render, toolchain: rawToolchain });
    expect(first.hints.exposure.length).toBeGreaterThan(0);
    expect(first.hints.lighting.length + first.hints.framing.length).toBeGreaterThan(0);
    expect(first.status).toBe('active');
    const second = await evaluateDreamIteration(session, { renderImage: render, toolchain: rawToolchain });
    expect(second).toMatchObject({ improvementDelta: 0, status: 'plateaued', stopRecommended: true });
    const tampered = path.join(root, 'tampered');
    initDreamLoop(tampered, { targetImage: target });
    fs.writeFileSync(target, raw([1, 2, 3]));
    await expect(evaluateDreamIteration(tampered, { renderImage: render, toolchain: rawToolchain })).rejects.toThrow(
      '发生变化',
    );
  });

  it('validates initialization and stops at max iterations', async () => {
    const root = tempDir();
    const target = path.join(root, 'target.png');
    const render = path.join(root, 'render.png');
    fs.writeFileSync(target, raw([255, 255, 255]));
    fs.writeFileSync(render, raw([0, 0, 0]));
    expect(() => initDreamLoop(path.join(root, 'bad'), { targetImage: target, maxIterations: 0 })).toThrow();
    const session = path.join(root, 'session');
    initDreamLoop(session, { targetImage: target, maxIterations: 1, convergenceScore: 100 });
    const result = await evaluateDreamIteration(session, { renderImage: render, toolchain: rawToolchain });
    expect(result).toMatchObject({ status: 'max_iterations', stopRecommended: true });
    expect(result.hints.exposure.length).toBeGreaterThan(0);
  });
});

describe.skipIf(!hasFfmpeg)('dream-loop real FFmpeg RGB comparison', () => {
  it('decodes actual PNGs, compares deterministically, and records convergence', async () => {
    const root = tempDir();
    const target = path.join(root, 'concept.png');
    const render = path.join(root, 'render.png');
    for (const file of [target, render]) {
      const made = spawnSync(
        'ffmpeg',
        ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x28486c:s=96x48', '-frames:v', '1', file],
        { encoding: 'utf8' },
      );
      expect(made.status, made.stderr).toBe(0);
    }
    const session = path.join(root, 'session');
    initDreamLoop(session, { targetImage: target });
    const first = await evaluateDreamIteration(session, { renderImage: render, notes: 'real FFmpeg' });
    expect(first.metrics).toEqual({ maeRgb: 0, lumaDist: 0, colorScore: 100, score: 100 });
    expect(first.status).toBe('converged');
    expect(fs.statSync(path.join(session, 'dream-loop.json')).size).toBeGreaterThan(100);
  }, 30_000);
});
