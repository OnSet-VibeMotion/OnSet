import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { routeModifiedFiles, runPostWriteGate } from './post-write-gate';

const temps: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-argus-gate-'));
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('routeModifiedFiles & runPostWriteGate', () => {
  it('routes every supported file pattern deterministically to its exact preflight critic', () => {
    const dir = tempDir();
    const plan = routeModifiedFiles(dir, [
      'index.html',
      'shot.js',
      'opening-storyboard.json',
      'hero-camera-trajectory.json',
      'walk-feet.json',
      'actor-pose-contact.json',
      'reels-safe-boxes.json',
      'pump-mechanism-spec.json',
      'README.md',
    ]);
    expect(plan.routedChecks).toEqual([
      'determinism',
      'plan-lint',
      'safe-zone',
      'camera-math',
      'foot-skate',
      'pose-contact',
      'cutaway-route',
    ]);
    expect(plan.unmatchedFiles).toEqual(['README.md']);
  });

  it('executes ONLY the critic for modified files and skips unrelated broken artifacts', () => {
    const dir = tempDir();
    // Broken determinism source that was NOT modified
    fs.writeFileSync(path.join(dir, 'index.html'), '<script>Math.random();</script>');
    // Valid custom camera file that WAS modified
    fs.writeFileSync(
      path.join(dir, 'scene01-camera.json'),
      JSON.stringify({
        mode: 'orbit',
        samples: [
          { frame: 0, timeSec: 0, position: [0, 1, 5], target: [0, 1, 0] },
          { frame: 1, timeSec: 1 / 30, position: [0.04, 1, 5], target: [0, 1, 0] },
        ],
      }),
    );

    const report = runPostWriteGate(dir, ['scene01-camera.json']);
    expect(report.pass).toBe(true);
    expect(report.routedChecks).toEqual(['camera-math']);
    expect(report.checksRun.map((c) => c.check)).toEqual(['camera-math']);
    expect(report.checksRun[0]?.source).toBe('scene01-camera.json');
    expect(report.blockingIssues).toEqual([]);
  });

  it('catches standalone JS determinism violations immediately on post-write', () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, 'shot-motion.js'),
      '// Math.random() in a comment is fine\nconst jitter = Date.now();\n',
    );
    const report = runPostWriteGate(dir, ['shot-motion.js']);
    expect(report.pass).toBe(false);
    expect(report.routedChecks).toEqual(['determinism']);
    expect(report.blockingIssues).toHaveLength(1);
    expect(report.blockingIssues[0]).toMatchObject({ check: 'determinism', code: 'clock', line: 2 });
  });

  it('is a clean millisecond no-op when modified files do not match any critic', () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'notes.md'), '# Notes\n');
    const report = runPostWriteGate(dir, ['notes.md']);
    expect(report.pass).toBe(true);
    expect(report.score).toBe(100);
    expect(report.routedChecks).toEqual([]);
    expect(report.checksRun).toEqual([]);
    expect(report.unmatchedFiles).toEqual(['notes.md']);
  });
});
