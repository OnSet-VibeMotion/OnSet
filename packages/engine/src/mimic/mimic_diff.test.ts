import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mimicDiff } from './mimic_diff';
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
