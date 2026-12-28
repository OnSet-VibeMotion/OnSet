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

  it('routes feet-trajectory.json only to foot-skate and not camera-math', () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, 'feet-trajectory.json'),
      JSON.stringify({
        yGround: 0,
        frames: [
          { frame: 0, timeSec: 0, left: [0, 0, 0], right: [0.3, 0.2, 0] },
          { frame: 1, timeSec: 1 / 30, left: [0, 0, 0], right: [0.3, 0.2, 0] },
        ],
      }),
    );
    const report = runPostWriteGate(dir, ['feet-trajectory.json']);
    expect(report.routedChecks).toEqual(['foot-skate']);
    expect(report.pass).toBe(true);
    expect(report.blockingIssues).toEqual([]);
  });

  it('checks all modified files within the same critic category', () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, 'a-camera.json'),
      JSON.stringify({
        mode: 'orbit',
        samples: [
          { frame: 0, timeSec: 0, position: [0, 1, 5], target: [0, 1, 0] },
          { frame: 1, timeSec: 1 / 30, position: [0.02, 1, 5], target: [0, 1, 0] },
        ],
      }),
    );
    fs.writeFileSync(
      path.join(dir, 'b-camera.json'),
      JSON.stringify({
        mode: 'pan',
        samples: [
          { frame: 0, timeSec: 0, position: [0, 0, 0], target: [0, 0, 1] },
          { frame: 1, timeSec: 0.1, position: [0, 0, 0], target: [1, 0, 0] },
        ],
      }),
    );
    const report = runPostWriteGate(dir, ['a-camera.json', 'b-camera.json']);
    expect(report.pass).toBe(false);
    expect(report.checksRun.map((c) => c.source)).toEqual(['a-camera.json', 'b-camera.json']);
    expect(report.blockingIssues.some((i) => i.file === 'b-camera.json' && i.code === 'pan_angular_velocity')).toBe(
      true,
    );
  });

  it('does not fall back to auto-discovery when a modified file does not exist', () => {
    const dir = tempDir();
    // Unrelated broken camera.json must not be executed for a missing modified file
    fs.writeFileSync(path.join(dir, 'camera.json'), '{broken json');
    const report = runPostWriteGate(dir, ['deleted-camera.json']);
    expect(report.routedChecks).toEqual([]);
    expect(report.checksRun).toEqual([]);
    expect(report.missingFiles).toEqual(['deleted-camera.json']);
    expect(report.blockingIssues).toEqual([]);
    expect(report.pass).toBe(true);
  });

  it('handles regex literals, multiline rules, strings, local imports, unreferenced JS, and .htm entries', () => {
    // 1) Regex literal containing /* must not hide Date.now()
    const regexDir = tempDir();
    fs.writeFileSync(path.join(regexDir, 're.js'), 'const re = /[/*]/;\nconst t = Date.now();\n');
    const regexReport = runPostWriteGate(regexDir, ['re.js']);
    expect(regexReport.pass).toBe(false);
    expect(regexReport.blockingIssues.some((i) => i.code === 'clock' && i.line === 2)).toBe(true);

    // 2) String literal mentioning Math.random() must not trigger random rule
    const strDir = tempDir();
    fs.writeFileSync(path.join(strDir, 'help.js'), "export const help = 'Do not use Math.random()';\n");
    const strReport = runPostWriteGate(strDir, ['help.js']);
    expect(strReport.pass).toBe(true);

    // 3) Multiline Math.random\n() must be caught
    const multiDir = tempDir();
    fs.writeFileSync(path.join(multiDir, 'multi.js'), 'const x = Math.random\n();\n');
    const multiReport = runPostWriteGate(multiDir, ['multi.js']);
    expect(multiReport.pass).toBe(false);
    expect(multiReport.blockingIssues.some((i) => i.code === 'random' && i.line === 1)).toBe(true);

    // 4) Standalone JS local import expansion
    const importDir = tempDir();
    fs.mkdirSync(path.join(importDir, 'motion'), { recursive: true });
    fs.writeFileSync(path.join(importDir, 'entry.js'), "import './motion/noise.js';\nexport const ok = 1;\n");
    fs.writeFileSync(path.join(importDir, 'motion', 'noise.js'), 'export const n = () => Math.random();\n');
    const importReport = runPostWriteGate(importDir, ['entry.js']);
    expect(importReport.pass).toBe(false);
    expect(importReport.blockingIssues.some((i) => i.file === 'motion/noise.js' && i.code === 'random')).toBe(true);

    // 5) Explicit unreferenced JS when directory has index.html
    const mixedDir = tempDir();
    fs.writeFileSync(path.join(mixedDir, 'index.html'), '<html><body>ok</body></html>\n');
    fs.writeFileSync(path.join(mixedDir, 'extra.js'), 'const now = Date.now();\n');
    const mixedReport = runPostWriteGate(mixedDir, ['extra.js']);
    expect(mixedReport.pass).toBe(false);
    expect(mixedReport.blockingIssues.some((i) => i.file === 'extra.js' && i.code === 'clock')).toBe(true);

    // 6) .htm entry scanning
    const htmDir = tempDir();
    fs.writeFileSync(path.join(htmDir, 'index.htm'), '<html><body><script>Math.random();</script></body></html>\n');
    const htmReport = runPostWriteGate(htmDir, ['index.htm']);
    expect(htmReport.pass).toBe(false);
    expect(htmReport.blockingIssues.some((i) => i.file === 'index.htm' && i.code === 'random')).toBe(true);
  });
});
