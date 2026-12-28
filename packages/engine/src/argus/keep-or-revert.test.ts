import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { recordActivity } from '../activity';
import { saveCheckpoint } from '../blender/checkpoint';
import { newToolchain } from '../mediaprobe';
import { computeShotFingerprint, saveShotFingerprint } from './fingerprint';
import { evaluateKeepOrRevert } from './keep-or-revert';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const temps: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-keep-or-revert-'));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function writePatternPng(
  filePath: string,
  w: number,
  h: number,
  fn: (x: number, y: number) => [number, number, number],
): void {
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fn(x, y);
      const i = (y * w + x) * 3;
      raw[i] = r;
      raw[i + 1] = g;
      raw[i + 2] = b;
    }
  }
  const r = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-s',
      `${w}x${h}`,
      '-i',
      'pipe:0',
      '-c:v',
      'png',
      filePath,
    ],
    { input: raw },
  );
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr.toString()}`);
}

describe.skipIf(!hasFfmpeg)('evaluateKeepOrRevert', () => {
  it('returns noop for identical images and keep for valid localized improvements', async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'index.html'), '<html><body><script>const x = 1;</script></body></html>\n');
    const before = path.join(dir, 'before.png');
    const same = path.join(dir, 'same.png');
    const improved = path.join(dir, 'improved.png');
    const baseFn = (x: number, y: number): [number, number, number] =>
      (x + y) % 8 < 4 ? [180, 180, 190] : [60, 70, 90];
    writePatternPng(before, 64, 64, baseFn);
    writePatternPng(same, 64, 64, baseFn);
    writePatternPng(improved, 64, 64, (x, y) => (x < 16 && y < 16 ? [220, 160, 100] : baseFn(x, y)));

    const t = newToolchain(process.env as Record<string, string>);
    const noopRep = await evaluateKeepOrRevert(dir, { before, after: same, toolchain: t });
    expect(noopRep.verdict).toBe('noop');
    expect(noopRep.reasons[0]?.code).toBe('same_image');

    const keepRep = await evaluateKeepOrRevert(dir, { before, after: improved, toolchain: t });
    expect(keepRep.verdict).toBe('keep');
    expect(keepRep.reasons[0]?.code).toBe('visual_change_accepted');
  });

  it('reverts on excessive dimming or element drop and runs activity rollback / dry-run', async () => {
    const dir = tempDir();
    const htmlPath = path.join(dir, 'index.html');
    const beforeHtml = '<html><body><script>const x = 1;</script></body></html>\n';
    const afterHtml = '<html><body><script>const x = 2;</script></body></html>\n';
    fs.writeFileSync(htmlPath, afterHtml);
    const entry = recordActivity(dir, {
      actor: 'agent',
      action: 'write',
      summary: 'edit shot',
      files: [{ path: 'index.html', status: 'modified', beforeContent: beforeHtml, afterContent: afterHtml }],
    });

    const before = path.join(dir, 'before.png');
    const dimmed = path.join(dir, 'dimmed.png');
    writePatternPng(before, 64, 64, (x, y) => (x % 8 < 4 !== y % 8 < 4 ? [200, 200, 200] : [40, 40, 40]));
    writePatternPng(dimmed, 64, 64, () => [20, 20, 20]); // dimmed + flattened

    const t = newToolchain(process.env as Record<string, string>);
    const dry = await evaluateKeepOrRevert(dir, {
      before,
      after: dimmed,
      revertEntry: entry.id,
      dryRun: true,
      toolchain: t,
    });
    expect(dry.verdict).toBe('revert');
    expect(dry.reasons.some((r) => r.code === 'excessive_dimming')).toBe(true);
    expect(dry.reasons.some((r) => r.code === 'element_drop')).toBe(true);
    expect(dry.rollback).toMatchObject({ kind: 'activity', executed: false, dryRun: true, entryId: entry.id });
    expect(fs.readFileSync(htmlPath, 'utf8')).toBe(afterHtml);

    const reverted = await evaluateKeepOrRevert(dir, {
      before,
      after: dimmed,
      revertEntry: entry.id,
      toolchain: t,
    });
    expect(reverted.verdict).toBe('revert');
    expect(reverted.rollback).toMatchObject({ kind: 'activity', executed: true, entryId: entry.id });
    expect(fs.readFileSync(htmlPath, 'utf8')).toBe(beforeHtml);
  });

  it('reverts on out-of-window fingerprint drift and restores Blender checkpoint', async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'index.html'), '<html><body>ok</body></html>\n');
    const samplesPath = path.join(dir, 'state-samples.json');
    fs.writeFileSync(samplesPath, JSON.stringify({ frames: [0, 1, 2, 3].map((frame) => ({ frame, x: frame })) }));
    saveShotFingerprint(dir, computeShotFingerprint(dir));

    const blendPath = path.join(dir, 'shot.blend');
    fs.writeFileSync(blendPath, 'BLEND-GOOD');
    const cp = saveCheckpoint(blendPath, { workDir: dir, label: 'baseline' });
    fs.writeFileSync(blendPath, 'BLEND-BAD');

    // Drift frame 3 outside allowed window 1:1
    fs.writeFileSync(
      samplesPath,
      JSON.stringify({
        frames: [
          { frame: 0, x: 0 },
          { frame: 1, x: 1 },
          { frame: 2, x: 2 },
          { frame: 3, x: 99 },
        ],
      }),
    );

    const before = path.join(dir, 'before.png');
    const after = path.join(dir, 'after.png');
    writePatternPng(before, 32, 32, (x) => [x * 4, 80, 120]);
    writePatternPng(after, 32, 32, (x, y) => (y < 8 ? [x * 4, 120, 140] : [x * 4, 80, 120]));

    const t = newToolchain(process.env as Record<string, string>);
    const report = await evaluateKeepOrRevert(dir, {
      before,
      after,
      window: { startFrame: 1, endFrame: 1 },
      checkpoint: cp.id,
      checkpointWorkDir: dir,
      toolchain: t,
    });
    expect(report.verdict).toBe('revert');
    expect(report.reasons.some((r) => r.code === 'fingerprint_out_of_window_drift')).toBe(true);
    expect(report.rollback).toMatchObject({ kind: 'blender_checkpoint', executed: true, checkpointId: cp.id });
    expect(fs.readFileSync(blendPath, 'utf8')).toBe('BLEND-GOOD');
  });
});
