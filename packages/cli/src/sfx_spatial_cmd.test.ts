import fs from 'node:fs';
import path from 'node:path';
import { encodePcm16Int16Wav, readPcm16Wav } from '@onset/engine/foley';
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

function makeMonoWav(frames: number, hz = 880): globalThis.Buffer {
  const ch = new Int16Array(frames);
  for (let i = 0; i < frames; i++) ch[i] = Math.round(0.45 * 32767 * Math.sin((2 * Math.PI * hz * i) / SR));
  return encodePcm16Int16Wav([ch], SR);
}

describe('sfx spatialize CLI command (+0 B Compact MCP Core)', () => {
  it('keeps sfx_spatialize CLI-only (+0 B MCP core)', () => {
    const beforeExposed = JSON.stringify(describeToolCatalog('orchestrator').exposed);
    const beforeAll = JSON.stringify(describeToolCatalog('orchestrator').all);
    const op = findOp('sfx_spatialize')!;
    expect(op).toBeDefined();
    try {
      removeOp('sfx_spatialize');
      expect(JSON.stringify(describeToolCatalog('orchestrator').exposed)).toBe(beforeExposed);
      expect(JSON.stringify(describeToolCatalog('orchestrator').all)).toBe(beforeAll);
    } finally {
      defineOp(op);
    }
    expect(opScopes(op)).toEqual(['cli']);
    expect(CompactCoreOps.has('sfx_spatialize')).toBe(false);
    expect(describeTools('renderer').some((t) => t.name === 'sfx_spatialize')).toBe(false);
  });

  it('spatializes a WAV along camera.json, detects hard cuts, stays deterministic, and rejects path conflicts', async () => {
    const root = tempDir();
    const inWav = path.join(root, 'emitter.wav');
    const camJson = path.join(root, 'camera.json');
    const outA = path.join(root, 'spatial-a.wav');
    const outB = path.join(root, 'spatial-b.wav');
    fs.writeFileSync(inWav, makeMonoWav(SR));
    fs.writeFileSync(
      camJson,
      JSON.stringify({
        fps: 30,
        frames: Array.from({ length: 30 }, (_, i) => ({
          frame: i,
          position: [0, 0, 0],
          yaw_deg: i < 15 ? -50 : 50,
        })),
      }),
    );

    const runA = await runCli([
      'sfx',
      'spatialize',
      inWav,
      '--camera',
      camJson,
      '--source',
      '2.5,0,-1.0',
      '--out',
      outA,
      '--cut-threshold-deg',
      '35',
      '--json',
    ]);
    expect(runA.code, runA.stderr).toBe(0);
    const parsedA = JSON.parse(runA.stdout) as { ok: boolean; data: any };
    expect(parsedA.ok).toBe(true);
    expect(parsedA.data.cuts).toHaveLength(1);
    const decoded = readPcm16Wav(outA);
    expect(decoded.sample_rate).toBe(SR);
    expect(decoded.channels).toBe(2);
    expect(decoded.frames).toBe(SR);

    const runB = await runCli([
      'sfx',
      'spatialize',
      inWav,
      '--camera',
      camJson,
      '--source',
      '2.5,0,-1.0',
      '--out',
      outB,
      '--cut-threshold-deg',
      '35',
      '--json',
    ]);
    expect(runB.code, runB.stderr).toBe(0);
    const parsedB = JSON.parse(runB.stdout) as { data: { wav_sha256: string } };
    expect(parsedB.data.wav_sha256).toBe(parsedA.data.wav_sha256);

    const conflict = await runCli([
      'sfx',
      'spatialize',
      inWav,
      '--camera',
      camJson,
      '--source',
      '0,0,-2',
      '--out',
      inWav,
    ]);
    expect(conflict.code).toBe(1);
    expect(conflict.stderr).toContain('不能指向同一路径');
  });
});
