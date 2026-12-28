import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { encodePcm16Int16Wav } from '@onset/engine/foley';
import { decodePngRgb } from '@onset/engine/mediaprobe';
import { describe, expect, it } from 'vitest';
import { execute } from './cli';
import { defineOp, findOp, opScopes, removeOp } from './ops/op';
import { Buffer as OutBuffer, tempDir } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';
import './sfx_cmd';

const SR = 48_000;

async function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const stdout = new OutBuffer();
  const stderr = new OutBuffer();
  const code = await execute(args, stdout, stderr);
  return { code, stdout: stdout.text, stderr: stderr.text };
}

function makeTone(frames: number, hz: number, amp = 0.25): Int16Array {
  const out = new Int16Array(frames);
  for (let i = 0; i < frames; i++) out[i] = Math.round(amp * 32767 * Math.sin((2 * Math.PI * hz * i) / SR));
  return out;
}

describe('Wave 19B SFX audit CLI and +0 B compact MCP core', () => {
  it('keeps sfx_verify_mix and sfx_verify_sync CLI-only and foley_pack cliOnly (+0 B MCP core)', () => {
    const before = JSON.stringify(describeToolCatalog('orchestrator').exposed);
    const beforeAll = JSON.stringify(describeToolCatalog('orchestrator').all);
    const verifyMix = findOp('sfx_verify_mix')!;
    expect(verifyMix).toBeDefined();
    try {
      removeOp('sfx_verify_mix');
      expect(JSON.stringify(describeToolCatalog('orchestrator').exposed)).toBe(before);
      expect(JSON.stringify(describeToolCatalog('orchestrator').all)).toBe(beforeAll);
    } finally {
      defineOp(verifyMix);
    }
    expect(opScopes(verifyMix)).toEqual(['cli']);
    expect(opScopes(findOp('sfx_verify_sync')!)).toEqual(['cli']);
    expect(CompactCoreOps.has('sfx_verify_mix')).toBe(false);
    expect(describeTools('renderer').some((t) => t.name === 'sfx_verify_mix')).toBe(false);

    const renderSchema = describeToolCatalog('orchestrator').all.find((t) => t.name === 'sfx_render_events')!;
    expect(renderSchema.inputSchema.properties).not.toHaveProperty('foley_pack');
  });

  it('runs sfx verify-mix with exact stem sum, --compare-mix, and --sheet PNG output', async () => {
    const root = tempDir();
    const s1 = makeTone(SR, 440, 0.2);
    const s2 = makeTone(SR, 880, 0.1);
    const mix = new Int16Array(SR);
    for (let i = 0; i < SR; i++) mix[i] = s1[i]! + s2[i]!;
    const s1Path = path.join(root, 's1.wav');
    const s2Path = path.join(root, 's2.wav');
    const mixPath = path.join(root, 'mix.wav');
    const copyPath = path.join(root, 'mix-run2.wav');
    const sheetPath = path.join(root, 'sheet.png');
    fs.writeFileSync(s1Path, encodePcm16Int16Wav([s1, s1], SR));
    fs.writeFileSync(s2Path, encodePcm16Int16Wav([s2, s2], SR));
    const mixBuf = encodePcm16Int16Wav([mix, mix], SR);
    fs.writeFileSync(mixPath, mixBuf);
    fs.writeFileSync(copyPath, mixBuf);

    const res = await runCli([
      'sfx',
      'verify-mix',
      mixPath,
      '--stems',
      `${s1Path}=1`,
      '--stems',
      s2Path,
      '--compare-mix',
      copyPath,
      '--sheet',
      sheetPath,
      '--strict',
      '--json',
    ]);
    expect(res.code, res.stderr).toBe(0);
    const parsed = JSON.parse(res.stdout) as { ok: boolean; data: any };
    expect(parsed.ok).toBe(true);
    expect(parsed.data.sum_check.ok).toBe(true);
    expect(parsed.data.double_run.ok).toBe(true);
    expect(parsed.data.sheet.path).toBe(sheetPath);
    const png = decodePngRgb(fs.readFileSync(sheetPath));
    expect(png.width).toBeGreaterThan(200);
    expect(png.height).toBeGreaterThan(100);
  });

  it('swaps matching CC0 foley-pack recording during sfx render-events', async () => {
    const root = tempDir();
    const s1Dir = path.join(root, 'scenes/scene-001');
    const packDir = path.join(root, 'pack');
    fs.mkdirSync(s1Dir, { recursive: true });
    fs.mkdirSync(packDir, { recursive: true });
    fs.writeFileSync(path.join(root, 'frame.md'), '---\ncanvas: {width_px: 320, height_px: 240, fps: 30}\n---\n');
    fs.writeFileSync(
      path.join(s1Dir, 'scene.json'),
      JSON.stringify({
        id: 'scene-001',
        duration_seconds: 1,
        timing: { fps: 30, start_frame: 0, end_frame_exclusive: 30 },
      }),
    );
    fs.writeFileSync(
      path.join(s1Dir, 'sfx-events.json'),
      JSON.stringify({
        schema: 1,
        events: [{ id: 'tap', foley_id: 'cc0-tap', frame: 3, preset: 'paper-tap', pan: -0.2 }],
      }),
    );
    const clip = makeTone(2400, 1000, 0.2);
    const clipBuf = encodePcm16Int16Wav([clip], SR);
    fs.writeFileSync(path.join(packDir, 'tap.wav'), clipBuf);
    const manifestPath = path.join(packDir, 'MANIFEST.json');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        items: [
          {
            id: 'cc0-tap',
            kind: 'sound',
            class: 'CC0',
            file: 'tap.wav',
            what: 'paper tap recording',
            source_url: 'https://example.invalid/cc0-tap',
            licence: 'CC0 1.0',
            licence_quote: 'Public domain',
            verified: '2026-12-28',
            sha256: crypto.createHash('sha256').update(clipBuf).digest('hex'),
            bytes: clipBuf.length,
          },
        ],
      }),
    );
    const res = await runCli(['sfx', 'render-events', '--project-root', root, '--foley-pack', manifestPath, '--json']);
    expect(res.code, res.stderr).toBe(0);
    const data = JSON.parse(res.stdout).data;
    expect(data.foley_pack.replaced_count).toBe(1);
    expect(data.foley_pack.comparison.before.bands).toHaveLength(6);
    expect(data.foley_pack.comparison.after.bands).toHaveLength(6);
    const report = JSON.parse(fs.readFileSync(path.join(root, 'production/audio/foley-report.json'), 'utf8'));
    expect(report.foley_pack.replaced_count).toBe(1);
  });

  it('lists --sheet in sfx verify-sync --help', async () => {
    const res = await runCli(['sfx', 'verify-sync', '--help']);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('--sheet');
  });
});
