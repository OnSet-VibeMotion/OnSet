import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { encodePngRgb } from '../mediaprobe/png_codec';
import { hasFfmpeg, toolchain as realToolchain } from '../mediaprobe/testutil';
import { Toolchain } from '../mediaprobe/toolchain';
import { runArgusSuite } from './suite';

const temps: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-argus-suite-'));
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function writeJson(dir: string, name: string, data: unknown): string {
  const full = path.join(dir, name);
  fs.writeFileSync(full, JSON.stringify(data, null, 2));
  return full;
}

function validArtifacts(dir: string): void {
  fs.writeFileSync(
    path.join(dir, 'index.html'),
    '<!doctype html><html><body><script src="shot.js"></script></body></html>\n',
  );
  fs.writeFileSync(path.join(dir, 'shot.js'), 'export function render(t) { return t * 2; }\n');
  writeJson(dir, 'plan.json', {
    aspectRatio: '9:16',
    durationSec: 6,
    shots: [
      { id: 's1', startSec: 0, endSec: 3, hook: true, caption: 'Fast opener', visualNotes: 'camera push motion' },
      { id: 's2', startSec: 3, endSec: 6, caption: 'Clean payoff', visualNotes: 'smooth reveal' },
    ],
  });
  writeJson(dir, 'safe-zone.json', {
    platform: 'reels',
    canvas: { width: 1080, height: 1920 },
    boxes: [{ id: 'caption-1', kind: 'caption', x: 100, y: 400, width: 600, height: 120 }],
  });
  writeJson(dir, 'camera.json', {
    mode: 'orbit',
    samples: [
      { frame: 0, timeSec: 0, position: [0, 1, 5], target: [0, 1, 0] },
      { frame: 1, timeSec: 1 / 30, position: [0.05, 1, 5], target: [0, 1, 0] },
      { frame: 2, timeSec: 2 / 30, position: [0.1, 1, 5], target: [0, 1, 0] },
    ],
  });
  writeJson(dir, 'feet.json', {
    yGround: 0,
    frames: [
      { frame: 0, timeSec: 0, left: [0, 0, 0], right: [0.3, 0.2, 0] },
      { frame: 1, timeSec: 1 / 30, left: [0, 0, 0], right: [0.35, 0.2, 0] },
    ],
  });
  writeJson(dir, 'pose-contact.json', {
    frames: [
      {
        frame: 0,
        timeSec: 0,
        joints: {
          Hips: { pos: [0, 0, 0] },
          Chest: { pos: [0, 1, 0] },
          LeftShoulder: { pos: [-0.25, 1, 0] },
          RightShoulder: { pos: [0.25, 1, 0] },
          LeftLowerArm: { pos: [-0.6, 1, 0], quat: [0, 0, 0, 1] },
          LeftHand: { pos: [-0.9, 1, 0], quat: [0, 0, 0, 1] },
          RightLowerArm: { pos: [0.6, 1, 0], quat: [0, 0, 0, 1] },
          RightHand: { pos: [0.9, 1, 0], quat: [0, 0, 0, 1] },
        },
        contacts: [{ actorBone: 'LeftHand', targetId: 'cup', distanceMeters: 0.002, expectedContact: true }],
      },
    ],
  });
  writeJson(dir, 'mechanism-spec.json', {
    title: 'Gearbox',
    aspectRatio: '16:9',
    parts: [{ id: 'case', label: 'Case', role: 'housing', geometryType: 'box' }],
  });
}

function fakeFlickerToolchain(dir: string, frameValues: number[]): Toolchain {
  const script = path.join(dir, 'fake-ffmpeg.cjs');
  fs.writeFileSync(
    script,
    `#!${process.execPath}
const values = ${JSON.stringify(frameValues)};
const chunks = values.map((v) => Buffer.alloc(4 * 3, v));
process.stdout.write(Buffer.concat(chunks), () => process.exit(0));
`,
    { mode: 0o755 },
  );
  let executable = script;
  if (process.platform === 'win32') {
    const wrapper = path.join(dir, 'fake-ffmpeg.cmd');
    fs.writeFileSync(wrapper, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
    executable = wrapper;
  }
  const tc = new Toolchain('/unused', '', {});
  tc.ffmpegPath = () => executable;
  return tc;
}

describe('runArgusSuite', () => {
  it('auto-discovers all 7 pure-CPU critics in preflight mode and skips film-scan', async () => {
    const dir = tempDir();
    validArtifacts(dir);
    // Add a dummy rendered video to verify preflight still skips film-scan
    fs.writeFileSync(path.join(dir, 'final.mp4'), 'not-decoded-in-preflight');

    const report = await runArgusSuite(dir);
    expect(report.ok).toBe(true);
    expect(report.mode).toBe('preflight');
    expect(report.pass).toBe(true);
    expect(report.score).toBe(100);
    expect(report.blockingIssues).toEqual([]);
    expect(report.warnings).toEqual([]);
    expect(report.checksRun.map((c) => c.check)).toEqual([
      'determinism',
      'plan-lint',
      'safe-zone',
      'camera-math',
      'foot-skate',
      'pose-contact',
      'cutaway-route',
    ]);
    expect(report.skippedChecks).toContainEqual({
      check: 'film-scan',
      reason: 'preflight mode skips post-render checks',
    });
    expect(report.elapsedMs).toBeGreaterThanOrEqual(0);
  });

  it('catches blocking issues across critics and fails strict mode on warnings', async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'index.html'), '<script>const x = Math.random();</script>');
    writeJson(dir, 'safe-zone.json', {
      platform: 'reels',
      canvas: { width: 1080, height: 1920 },
      boxes: [{ id: 'bad-cta', kind: 'cta', x: 920, y: 800, width: 150, height: 150 }],
    });
    writeJson(dir, 'feet.json', {
      yGround: 0,
      frames: [
        { frame: 0, timeSec: 0, left: [0, 0, 0], right: [0.3, 0.2, 0] },
        { frame: 1, timeSec: 1 / 30, left: [0.25, 0, 0], right: [0.3, 0.2, 0] },
      ],
    });
    writeJson(dir, 'mechanism-spec.json', {
      title: 'Cycles Part',
      aspectRatio: '16:9',
      requiresCycles: true,
      parts: [{ id: 'core', label: 'Core', role: 'core', geometryType: 'box' }],
    });

    const report = await runArgusSuite(dir, { blenderAvailable: false });
    expect(report.pass).toBe(false);
    expect(report.score).toBeLessThan(100);
    expect(report.blockingIssues.map((i) => i.check)).toEqual(
      expect.arrayContaining(['determinism', 'safe-zone', 'foot-skate']),
    );
    expect(report.warnings).toHaveLength(1);
    expect(report.warnings[0]).toMatchObject({ check: 'cutaway-route', code: 'cutaway_fallback' });

    // Warnings-only shot passes non-strict but fails strict
    const warnOnly = tempDir();
    writeJson(warnOnly, 'mechanism-spec.json', {
      title: 'Cycles Part',
      aspectRatio: '16:9',
      requiresCycles: true,
      parts: [{ id: 'core', label: 'Core', role: 'core', geometryType: 'box' }],
    });
    const nonStrict = await runArgusSuite(warnOnly, { strict: false, blenderAvailable: false });
    expect(nonStrict.pass).toBe(true);
    expect(nonStrict.warnings).toHaveLength(1);

    const strict = await runArgusSuite(warnOnly, { strict: true, blenderAvailable: false });
    expect(strict.pass).toBe(false);
    expect(strict.score).toBe(95);
  });

  it('supports explicit input overrides and reports malformed JSON as blocking without crashing', async () => {
    const dir = tempDir();
    const customCamera = writeJson(dir, 'custom-cam.json', {
      mode: 'pan',
      samples: [
        { frame: 0, timeSec: 0, position: [0, 0, 0], target: [0, 0, 1] },
        { frame: 1, timeSec: 0.1, position: [0, 0, 0], target: [1, 0, 0] },
      ],
    });
    fs.writeFileSync(path.join(dir, 'pose-contact.json'), '{broken json');

    const report = await runArgusSuite(dir, { inputs: { cameraMath: customCamera } });
    expect(report.pass).toBe(false);
    expect(report.blockingIssues.some((i) => i.check === 'camera-math')).toBe(true);
    expect(report.blockingIssues.some((i) => i.check === 'pose-contact' && i.code === 'invalid_input')).toBe(true);
  });

  it('runs film-scan in full mode and flags flicker frames', async () => {
    const dir = tempDir();
    const framesDir = path.join(dir, 'frames');
    fs.mkdirSync(framesDir);
    fs.writeFileSync(path.join(framesDir, '0001.png'), 'stub');

    const tc = fakeFlickerToolchain(dir, [20, 20, 20, 230, 20, 20]);
    const report = await runArgusSuite(dir, {
      mode: 'full',
      filmScan: { toolchain: tc, width: 2, height: 2 },
    });
    expect(report.mode).toBe('full');
    expect(report.pass).toBe(false);
    expect(report.checksRun.map((c) => c.check)).toContain('film-scan');
    expect(report.blockingIssues.some((i) => i.check === 'film-scan' && i.code === 'flicker' && i.frame === 3)).toBe(
      true,
    );
  });

  it('rethrows abort errors in full mode for both top-level and filmScan signals', async () => {
    const dir = tempDir();
    const framesDir = path.join(dir, 'frames');
    fs.mkdirSync(framesDir);
    fs.writeFileSync(path.join(framesDir, '0001.png'), 'stub');
    const tc = fakeFlickerToolchain(dir, [20, 20, 20]);

    const topAbort = new AbortController();
    topAbort.abort();
    await expect(
      runArgusSuite(dir, {
        mode: 'full',
        signal: topAbort.signal,
        filmScan: { toolchain: tc, width: 2, height: 2 },
      }),
    ).rejects.toThrow(/abort/i);

    const scanAbort = new AbortController();
    scanAbort.abort();
    await expect(
      runArgusSuite(dir, {
        mode: 'full',
        filmScan: { toolchain: tc, width: 2, height: 2, signal: scanAbort.signal },
      }),
    ).rejects.toThrow(/abort/i);
  });

  it.skipIf(!hasFfmpeg)('runs real ffmpeg film-scan on PNG frames in full mode', async () => {
    const dir = tempDir();
    const framesDir = path.join(dir, 'frames');
    fs.mkdirSync(framesDir);
    for (let i = 0; i < 6; i++) {
      const rgb = new Uint8Array(4 * 4 * 3).fill(100 + i * 2);
      fs.writeFileSync(
        path.join(framesDir, `frame_${String(i + 1).padStart(4, '0')}.png`),
        encodePngRgb({ width: 4, height: 4, rgb }),
      );
    }
    const report = await runArgusSuite(dir, {
      mode: 'full',
      filmScan: { toolchain: realToolchain(), width: 4, height: 4 },
    });
    expect(report.pass).toBe(true);
    const filmCheck = report.checksRun.find((c) => c.check === 'film-scan');
    expect(filmCheck).toMatchObject({ pass: true, source: 'frames', blockingCount: 0 });
  });
});
