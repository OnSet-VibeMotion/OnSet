import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodePngRgb } from '../mediaprobe';
import { mimicDiff } from './mimic_diff';
import { rgbOfHex } from './palette';
import { probeVideo, readStyleDNA } from './probe';
import { ffmpeg, hasFfmpeg, multiShotVideo, tempDir } from './testutil';

const root = tempDir();
const reference = path.join(root, 'reference.mp4');
const probeDir = path.join(root, 'probe');

function variableVideo(file: string, durations: number[]): void {
  const colors = ['#101820', '#e63946', '#f1faee'];
  const args: string[] = [];
  colors.forEach((color, index) =>
    args.push('-f', 'lavfi', '-i', `color=c=${color.replace('#', '0x')}:s=160x90:r=10:d=${durations[index]}`),
  );
  args.push(
    '-filter_complex',
    '[0:v][1:v][2:v]concat=n=3:v=1:a=0,format=yuv420p[v]',
    '-map',
    '[v]',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-crf',
    '18',
    file,
  );
  ffmpeg(args);
}

function solidVideo(file: string, duration: number, size = '160x90', fps = 10): void {
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    `color=c=0x101820:s=${size}:r=${fps}:d=${duration}`,
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-crf',
    '18',
    '-pix_fmt',
    'yuv420p',
    file,
  ]);
}

function sparseShotVideo(file: string): void {
  const args: string[] = [];
  for (const [color, duration] of [
    ['black', 4],
    ['white', 1],
    ['black', 55],
  ] as const)
    args.push('-f', 'lavfi', '-i', `color=c=${color}:s=160x90:r=10:d=${duration}`);
  args.push(
    '-filter_complex',
    '[0:v][1:v][2:v]concat=n=3:v=1:a=0,format=yuv420p[v]',
    '-map',
    '[v]',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-crf',
    '18',
    file,
  );
  ffmpeg(args);
}

beforeAll(async () => {
  if (!hasFfmpeg) return;
  multiShotVideo(reference);
  await probeVideo(reference, { outDir: probeDir, maxShots: 6 });
}, 90_000);

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe.skipIf(!hasFfmpeg)('mimic diff real-FFmpeg clone gate', () => {
  it('passes identical video from a probe, writes JSON, and renders a contact strip', async () => {
    const outDir = path.join(root, 'same-report');
    const result = await mimicDiff(probeDir, reference, { mode: 'clone', outDir });
    expect(result.report.passed).toBe(true);
    expect(result.report.overallScore).toBeGreaterThanOrEqual(95);
    expect(result.report.durationDeltaSec).toBe(0);
    expect(result.report.cutAlignment).toMatchObject({
      medianOffsetMs: 0,
      maxOffsetMs: 0,
      missingCuts: [],
      extraCuts: [],
    });
    expect(result.report.frameSimilarity?.referenceFramesAvailable).toBe(true);
    expect(result.report.frameSimilarity?.rgbScore).toBeGreaterThan(98);
    expect(result.report.shots?.every((shot) => shot.verdict === 'pass')).toBe(true);
    expect(JSON.parse(fs.readFileSync(result.reportPath!, 'utf8')).overallScore).toBe(result.report.overallScore);
    expect(fs.statSync(result.stripPath!).size).toBeGreaterThan(100);
    const strip = decodePngRgb(fs.readFileSync(result.stripPath!));
    expect([strip.width, strip.height]).toEqual([336, 302]);
    ['#101820', '#e63946', '#f1faee'].forEach((hex, row) => {
      const expected = rgbOfHex(hex);
      for (const x of [88, 248]) {
        const offset = ((53 + row * 98) * strip.width + x) * 3;
        expected.forEach((channel, index) =>
          expect(Math.abs(strip.rgb[offset + index]! - channel), `${hex} row ${row}, x ${x}`).toBeLessThan(20),
        );
      }
    });
  }, 90_000);

  it('grades a standalone probe without inventing RGB evidence or a contact strip', async () => {
    const isolated = path.join(root, 'isolated', 'probe');
    fs.mkdirSync(path.dirname(isolated), { recursive: true });
    fs.cpSync(probeDir, isolated, { recursive: true });
    const result = await mimicDiff(isolated, reference, {
      mode: 'clone',
      outDir: path.join(root, 'standalone-report'),
    });
    expect(result.report.passed).toBe(true);
    expect(result.report.frameSimilarity).toMatchObject({
      referenceFramesAvailable: false,
      rgbScore: null,
      paletteScore: 100,
    });
    expect(result.report.shots?.every((shot) => shot.rgbSimilarity === null)).toBe(true);
    expect(result.stripPath).toBeUndefined();
    expect(fs.existsSync(path.join(root, 'standalone-report', 'mimic-diff-strip.png'))).toBe(false);

    fs.writeFileSync(path.join(root, 'isolated', 'reference.mp4'), 'not a video');
    const fallback = await mimicDiff(isolated, reference, { mode: 'clone' });
    expect(fallback.report.passed).toBe(true);
    expect(fallback.report.frameSimilarity).toMatchObject({ referenceFramesAvailable: false, rgbScore: null });
  }, 90_000);

  it('supplements a sparse white shot missed by global palette sampling', async () => {
    const sparse = path.join(root, 'sparse.mp4');
    const isolated = path.join(root, 'sparse-isolated', 'probe');
    sparseShotVideo(sparse);
    const probed = await probeVideo(sparse, { outDir: isolated, maxShots: 6 });
    expect(probed.dna.shots.map((shot) => [shot.startFrame, shot.endFrame])).toEqual([
      [0, 40],
      [40, 50],
      [50, 600],
    ]);
    expect(rgbOfHex(probed.dna.shots[1]!.paletteHex[0]!).every((channel) => channel > 240)).toBe(true);
    const result = await mimicDiff(isolated, sparse, { mode: 'clone' });
    expect(result.report.frameSimilarity?.referenceFramesAvailable).toBe(false);
    expect(result.report.shots?.[1]).toMatchObject({ paletteDistance: 0, visualScore: 100, verdict: 'pass' });
    expect(result.report.passed).toBe(true);
  }, 90_000);

  it('fails shifted cuts with the exact shot and cut_offset_high diagnostic', async () => {
    const shifted = path.join(root, 'shifted.mp4');
    variableVideo(shifted, [0.8, 1.2, 1]);
    const result = await mimicDiff(reference, shifted, { mode: 'clone' });
    expect(result.report.passed).toBe(false);
    expect(result.report.cutAlignment?.medianOffsetMs).toBe(100);
    expect(result.report.cutAlignment?.maxOffsetMs).toBe(200);
    const shot = result.report.shots?.[1];
    expect(shot).toMatchObject({ index: 1, cutOffsetMs: 200, verdict: 'repair' });
    expect(shot?.reasons).toContain('cut_offset_high');
  }, 90_000);

  it('fails wrong colors with frame_mismatch and palette_drift diagnostics', async () => {
    const wrong = path.join(root, 'wrong.mp4');
    multiShotVideo(wrong, ['#f1faee', '#101820', '#e63946']);
    const result = await mimicDiff(reference, wrong, { mode: 'clone' });
    expect(result.report.passed).toBe(false);
    expect(result.report.visualScore).toBeLessThan(60);
    expect(result.report.shots?.some((shot) => shot.reasons.includes('frame_mismatch'))).toBe(true);
    expect(result.report.shots?.some((shot) => shot.reasons.includes('palette_drift'))).toBe(true);
  }, 90_000);

  it('independently rejects excessive duration delta but allows one-frame encoding tolerance', async () => {
    const ten = path.join(root, 'ten.mp4');
    const twenty = path.join(root, 'twenty.mp4');
    solidVideo(ten, 10);
    solidVideo(twenty, 20);
    const mismatch = await mimicDiff(ten, twenty, { mode: 'clone' });
    expect(mismatch.report.overallScore).toBeGreaterThanOrEqual(75);
    expect(mismatch.report.deliveryGates?.failures).toContain('duration_delta_exceeded');
    expect(mismatch.report.passed).toBe(false);

    const short = path.join(root, 'short.mp4');
    const encoding = path.join(root, 'encoding.mp4');
    solidVideo(short, 1);
    solidVideo(encoding, 1.1);
    const tolerated = await mimicDiff(short, encoding, { mode: 'clone' });
    expect(tolerated.report.durationDeltaSec).toBeCloseTo(0.1, 6);
    expect(tolerated.report.deliveryGates).toMatchObject({ durationToleranceSec: 0.1, failures: [] });
    expect(tolerated.report.passed).toBe(true);
  }, 90_000);

  it('independently rejects clone canvas and fps mismatches despite visual similarity', async () => {
    const landscape = path.join(root, 'landscape.mp4');
    const portrait = path.join(root, 'portrait.mp4');
    solidVideo(landscape, 1, '160x90', 10);
    solidVideo(portrait, 1, '90x160', 20);
    const result = await mimicDiff(landscape, portrait, { mode: 'clone' });
    expect(result.report.overallScore).toBeGreaterThanOrEqual(95);
    expect(result.report.deliveryGates).toMatchObject({
      referenceCanvas: { width: 160, height: 90, fps: 10 },
      failures: ['canvas_mismatch', 'fps_mismatch'],
    });
    expect(result.report.passed).toBe(false);
  }, 90_000);
});

describe.skipIf(!hasFfmpeg)('mimic diff real-FFmpeg remix gate', () => {
  it('passes different aligned subject pixels with the same global palette and pacing', async () => {
    const remix = path.join(root, 'new-subject.mp4');
    multiShotVideo(remix, ['#f1faee', '#101820', '#e63946']);
    const clone = await mimicDiff(reference, remix, { mode: 'clone' });
    expect(clone.report.passed).toBe(false);
    const result = await mimicDiff(probeDir, remix, { mode: 'remix' });
    expect(result.report.paletteAdherence?.moodMatch).toBe(true);
    expect(result.report.paletteAdherence?.score).toBeGreaterThan(75);
    expect(result.report.cadenceAdherence?.score).toBeGreaterThan(95);
    expect(result.report.seamCleanliness?.score).toBe(100);
    expect(result.report.passed).toBe(true);
    expect(result.report.frameSimilarity).toBeUndefined();
  }, 90_000);

  it('fails a wrong-mood and wrong-palette candidate', async () => {
    const mood = readStyleDNA(probeDir).palette.mood;
    const wrong = path.join(root, 'wrong-mood.mp4');
    multiShotVideo(wrong, mood === 'dark' ? ['#ffffff', '#ffffff', '#ffffff'] : ['#000000', '#000000', '#000000']);
    const result = await mimicDiff(probeDir, wrong, { mode: 'remix' });
    expect(result.report.paletteAdherence?.moodMatch).toBe(false);
    expect(result.report.paletteAdherence?.score).toBeLessThan(40);
    expect(result.report.passed).toBe(false);
  }, 90_000);
});

describe('mimic diff validation and cancellation', () => {
  it('honors an already-aborted signal before resolving tools or files', async () => {
    await expect(
      mimicDiff('missing-reference', 'missing-candidate', { signal: AbortSignal.abort() }),
    ).rejects.toThrow();
    await expect(mimicDiff('x', 'y', { minScore: 101 })).rejects.toThrow('0..100');
  });
});
