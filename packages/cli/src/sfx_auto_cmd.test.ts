import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { measurePcm16Metrics } from '@onset/engine/baseassets';
import { describe, expect, it, vi } from 'vitest';
import { execute } from './cli';
import { findOp } from './ops/op';
import { writeArtifactSet } from './sfx_auto_cmd';
import { Buffer, hasFfmpeg, tempDir } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';
import './sfx_cmd';

const Frames = [12, 18, 26, 30, 37, 43, 48, 52, 56];

async function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const stdout = new Buffer();
  const stderr = new Buffer();
  const code = await execute(args, stdout, stderr);
  return { code, stdout: stdout.text, stderr: stderr.text };
}

function ffmpeg(...args: string[]): void {
  const result = spawnSync('ffmpeg', args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`FFmpeg fixture failed: ${result.stderr}`);
}

function makeMotionClip(dir: string): string {
  const changes: Array<[number, number, number]> = [
    [12, 17, 220],
    [18, 25, 60],
    [26, 29, 200],
    [30, 36, 60],
    [37, 42, 210],
    [43, 47, 90],
    [48, 51, 190],
    [52, 55, 120],
    [56, 59, 240],
  ];
  const frames: globalThis.Buffer[] = [];
  for (let frame = 0; frame < 60; frame++) {
    const gray = changes.find(([start, end]) => frame >= start && frame <= end)?.[2] ?? 12;
    frames.push(globalThis.Buffer.alloc(160 * 90, gray));
  }
  const raw = path.join(dir, 'frames.gray');
  const video = path.join(dir, 'motion.mp4');
  fs.writeFileSync(raw, globalThis.Buffer.concat(frames));
  ffmpeg(
    '-v',
    'error',
    '-y',
    '-f',
    'rawvideo',
    '-pixel_format',
    'gray',
    '-video_size',
    '160x90',
    '-framerate',
    '30',
    '-i',
    raw,
    '-an',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-crf',
    '12',
    '-pix_fmt',
    'yuv420p',
    video,
  );
  return video;
}

describe('CLI-only automatic foley operations', () => {
  it('registers both commands with cli scope and no compact, catalog, or renderer MCP exposure', () => {
    const catalog = describeToolCatalog('orchestrator').all.map((tool) => tool.name);
    const compact = describeTools('orchestrator').map((tool) => tool.name);
    const renderer = describeTools('renderer').map((tool) => tool.name);
    for (const name of ['sfx_auto', 'sfx_verify_sync']) {
      expect(findOp(name)?.scopes).toEqual(['cli']);
      expect(catalog).not.toContain(name);
      expect(compact).not.toContain(name);
      expect(renderer).not.toContain(name);
      expect(CompactCoreOps.has(name)).toBe(false);
    }
  });

  it('returns structured CLI validation errors', async () => {
    const missing = await runCli(['sfx', 'auto', path.join(tempDir(), 'missing.mp4'), '--json']);
    expect(missing.code).toBe(1);
    expect(JSON.parse(missing.stdout)).toMatchObject({ ok: false });
    expect(JSON.parse(missing.stdout).error).toContain('不存在');
    const file = path.join(tempDir(), 'input.mp4');
    fs.writeFileSync(file, 'not probed');
    const tolerance = await runCli(['sfx', 'verify-sync', file, '--tolerance-ms', '0', '--json']);
    expect(tolerance.code).toBe(1);
    expect(JSON.parse(tolerance.stdout).error).toContain('tolerance_ms');
  });

  it('rejects input, output, analysis, and symlink aliases before changing any file', async () => {
    const dir = tempDir();
    const video = path.join(dir, 'input.mp4');
    const wav = path.join(dir, 'auto.wav');
    const events = path.join(dir, 'events.json');
    fs.writeFileSync(video, 'source');
    fs.writeFileSync(wav, 'wav-original');
    fs.writeFileSync(events, 'events-original');

    const analysisCollision = await runCli([
      'sfx',
      'auto',
      video,
      '--out',
      wav,
      '--events-out',
      events,
      '--analysis-out',
      events,
      '--json',
    ]);
    expect(analysisCollision.code).toBe(1);
    expect(JSON.parse(analysisCollision.stdout).error).toContain('同一路径');
    expect(fs.readFileSync(wav, 'utf8')).toBe('wav-original');
    expect(fs.readFileSync(events, 'utf8')).toBe('events-original');

    const inputCollision = await runCli(['sfx', 'auto', video, '--out', video, '--events-out', events, '--json']);
    expect(inputCollision.code).toBe(1);
    expect(fs.readFileSync(video, 'utf8')).toBe('source');

    const invalidAnalysis = await runCli([
      'sfx',
      'auto',
      video,
      '--out',
      wav,
      '--events-out',
      events,
      '--analysis-out',
      '../invalid-analysis.json',
      '--json',
    ]);
    expect(invalidAnalysis.code).toBe(1);
    expect(JSON.parse(invalidAnalysis.stdout).error).toContain('..');
    expect(fs.readFileSync(wav, 'utf8')).toBe('wav-original');
    expect(fs.readFileSync(events, 'utf8')).toBe('events-original');

    if (process.platform !== 'win32') {
      const real = tempDir();
      const linked = path.join(tempDir(), 'linked');
      fs.symlinkSync(real, linked, 'dir');
      const aliasCollision = await runCli([
        'sfx',
        'auto',
        video,
        '--out',
        path.join(real, 'same.bin'),
        '--events-out',
        path.join(linked, 'same.bin'),
        '--json',
      ]);
      expect(aliasCollision.code).toBe(1);
      expect(JSON.parse(aliasCollision.stdout).error).toContain('同一路径');
    }
  });

  it.runIf(process.platform === 'darwin')('rejects NFC and NFD aliases of the same APFS output', async () => {
    const dir = tempDir();
    const video = path.join(dir, 'input.mp4');
    fs.writeFileSync(video, 'source');
    const nfc = path.join(dir, 'caf\u00e9.wav');
    const nfd = path.join(dir, 'cafe\u0301.wav');
    const result = await runCli(['sfx', 'auto', video, '--out', nfc, '--events-out', nfd, '--json']);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout).error).toContain('同一路径');
    expect(fs.readdirSync(dir)).toEqual(['input.mp4']);
  });

  it('rolls back every artifact when a later commit rename fails', () => {
    const dir = tempDir();
    const targets = ['first.wav', 'events.json', 'analysis.json'].map((name) => path.join(dir, name));
    const originals = ['wav-original', 'events-original', 'analysis-original'];
    const modes = [0o600, 0o640, 0o604];
    for (const [index, target] of targets.entries()) {
      fs.writeFileSync(target, originals[index], { mode: modes[index] });
      fs.chmodSync(target, modes[index]!);
    }
    const originalRename = fs.renameSync;
    let injected = false;
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (!injected && String(from).endsWith('.new') && to === targets[2]) {
        injected = true;
        throw new Error('injected publication failure');
      }
      originalRename(from, to);
    });
    try {
      expect(() =>
        writeArtifactSet(targets.map((target, index) => ({ target, data: `replacement-${index}` }))),
      ).toThrow('injected publication failure');
    } finally {
      spy.mockRestore();
    }
    expect(injected).toBe(true);
    for (const [index, target] of targets.entries()) {
      expect(fs.readFileSync(target, 'utf8')).toBe(originals[index]);
      if (process.platform !== 'win32') expect(fs.statSync(target).mode & 0o777).toBe(modes[index]);
    }
    expect(fs.readdirSync(dir).filter((name) => name.startsWith('.onset-auto-'))).toEqual([]);
  });

  it.skipIf(!hasFfmpeg)(
    'runs auto and verify-sync JSON end-to-end with aligned and +100ms audio',
    async () => {
      const dir = tempDir();
      const video = makeMotionClip(dir);
      const wav = path.join(dir, 'auto.wav');
      const events = path.join(dir, 'sfx-events.json');
      const analysis = path.join(dir, 'motion.json');
      const args = [
        'sfx',
        'auto',
        video,
        '--palette',
        'glass-bell',
        '--out',
        wav,
        '--events-out',
        events,
        '--analysis-out',
        analysis,
        '--json',
      ];
      const first = await runCli(args);
      expect(first.code, first.stderr).toBe(0);
      const auto = JSON.parse(first.stdout) as {
        ok: boolean;
        op: string;
        data: {
          event_count: number;
          sample_rate: number;
          samples_per_frame: number;
          sha256: string;
          integrated_lufs: number;
          true_peak_dbtp: number;
        };
      };
      expect(auto).toMatchObject({ ok: true, op: 'sfx_auto' });
      expect(auto.data).toMatchObject({ event_count: 9, sample_rate: 48_000, samples_per_frame: 1600 });
      expect(auto.data.integrated_lufs).toBeGreaterThan(-100);
      expect(auto.data.true_peak_dbtp).toBeLessThanOrEqual(-1.5);
      expect(crypto.createHash('sha256').update(fs.readFileSync(wav)).digest('hex')).toBe(auto.data.sha256);
      expect(measurePcm16Metrics(fs.readFileSync(wav))).toMatchObject({ sample_rate: 48_000, channels: 2 });
      const document = JSON.parse(fs.readFileSync(events, 'utf8')) as {
        schema: number;
        events: Array<{ frame: number }>;
      };
      expect(document.schema).toBe(1);
      expect(document.events.map((event) => event.frame)).toEqual(Frames);
      expect(JSON.parse(fs.readFileSync(analysis, 'utf8')).source_sha256).toMatch(/^[0-9a-f]{64}$/);
      const second = await runCli(args);
      expect(second.code, second.stderr).toBe(0);
      expect(JSON.parse(second.stdout).data.sha256).toBe(auto.data.sha256);

      const aligned = await runCli(['sfx', 'verify-sync', video, '--audio', wav, '--tolerance-ms', '5', '--json']);
      expect(aligned.code, aligned.stderr).toBe(0);
      const alignedReport = JSON.parse(aligned.stdout);
      expect(alignedReport).toMatchObject({ ok: true, op: 'sfx_verify_sync' });
      expect(alignedReport.data.sync).toMatchObject({ matched_events: 9, unmatched_events: 0, passed: true });
      expect(alignedReport.data.spectral_balance).toHaveLength(6);
      expect(alignedReport.data.matches).toHaveLength(9);

      const shifted = path.join(dir, 'shifted.wav');
      ffmpeg('-v', 'error', '-y', '-i', wav, '-af', 'adelay=100|100', '-c:a', 'pcm_s16le', shifted);
      const late = await runCli(['sfx', 'verify-sync', video, '--audio', shifted, '--json']);
      expect(late.code, late.stderr).toBe(0);
      const report = JSON.parse(late.stdout).data;
      expect(report.sync.matched_events).toBe(9);
      expect(report.sync.mean_offset_ms).toBeCloseTo(100, 0);
      expect(report.sync.max_abs_offset_ms).toBeLessThanOrEqual(101);
      expect(report.sync.passed).toBe(false);
      expect(report.matches.every((match: { offset_ms: number | null }) => match.offset_ms !== null)).toBe(true);
    },
    60_000,
  );
});
