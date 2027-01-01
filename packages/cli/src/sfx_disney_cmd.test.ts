import fs from 'node:fs';
import path from 'node:path';
import { parsePcm16Wav } from '@onset/engine/foley';
import { describe, expect, it } from 'vitest';
import { defineOp, findOp, opScopes, removeOp } from './ops/op';
import { Buffer as OutBuffer, run, tempDir } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

async function runJson(args: string[]): Promise<{ code: number; body: any; err: string }> {
  const out = new OutBuffer();
  const err = new OutBuffer();
  const code = await run([...args, '--json'], out, err);
  return { code, body: JSON.parse(out.text), err: err.text };
}

describe('sfx disney CLI-only operation', () => {
  it('stays outside the compact MCP core', () => {
    const op = findOp('sfx_disney')!;
    const before = JSON.stringify(describeToolCatalog('orchestrator').exposed);
    try {
      removeOp(op.name);
      const after = JSON.stringify(describeToolCatalog('orchestrator').exposed);
      expect(Buffer.byteLength(after) - Buffer.byteLength(before)).toBe(0);
    } finally {
      defineOp(op);
    }
    expect(op.cli).toEqual(['sfx', 'disney']);
    expect(opScopes(op)).toEqual(['cli']);
    expect(CompactCoreOps.has('sfx_disney')).toBe(false);
    expect(describeToolCatalog('orchestrator').all.some((tool) => tool.name === 'sfx_disney')).toBe(false);
    expect(describeTools('renderer').some((tool) => tool.name === 'sfx_disney')).toBe(false);
  });

  it('writes a deterministic guarded stereo wav with a strict silence vacuum', async () => {
    const root = tempDir();
    const firstPath = path.join(root, 'hit.wav');
    const secondPath = path.join(root, 'hit-again.wav');
    const args = ['--seed', '7', '--vacuum-hold', '0.22', '--tremor-hz', '110', '--duration', '1.2'];
    const first = await runJson(['sfx', 'disney', '--out', firstPath, ...args]);
    const second = await runJson(['sfx', 'disney', '--out', secondPath, ...args]);
    expect(first.code, first.err).toBe(0);
    expect(first.body.op).toBe('sfx_disney');
    expect(first.body.data.sha256).toBe(second.body.data.sha256);
    expect(first.body.data.channels).toBe(2);
    expect(first.body.data.sample_rate).toBe(48000);
    expect(first.body.data.clipped).toBe(false);
    expect(first.body.data.vacuum.hold_seconds).toBeCloseTo(0.22, 5);
    expect(first.body.data.tremor_hz).toBe(110);
    expect(first.body.data.peak_before).toBeGreaterThan(first.body.data.peak_after);
    const parsed = parsePcm16Wav(fs.readFileSync(firstPath));
    const start = first.body.data.vacuum.start_sample as number;
    const end = first.body.data.vacuum.end_sample as number;
    expect(end - start).toBeGreaterThan(48000 * 0.2);
    for (let index = start; index < end; index++) {
      expect(parsed.channel_data[0]![index]).toBe(0);
      expect(parsed.channel_data[1]![index]).toBe(0);
    }
    const clamped = await runJson([
      'sfx',
      'disney',
      '--out',
      path.join(root, 'clamped.wav'),
      '--vacuum-hold',
      '0.05',
      '--tremor-hz',
      '20',
    ]);
    expect(clamped.code, clamped.err).toBe(0);
    expect(clamped.body.data.vacuum.hold_seconds).toBeCloseTo(0.2, 5);
    expect(clamped.body.data.tremor_hz).toBe(60);
  });
});
