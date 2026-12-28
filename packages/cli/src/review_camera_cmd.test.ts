import { Buffer as NodeBuffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { defineOp, findOp, opScopes, removeOp } from './ops/op';
import { Buffer, run, tempDir } from './testutil';
import { describeToolCatalog } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

const opName = 'review_repair_camera';

async function runJson(args: string[]) {
  const stdout = new Buffer();
  const stderr = new Buffer();
  const code = await run([...args, '--json'], stdout, stderr);
  return { code, body: JSON.parse(stdout.text), stderr: stderr.text };
}

describe('review repair-camera CLI registration, +0 B MCP budget, and repair flow', () => {
  it('keeps review_repair_camera CLI-only with exact +0 B compact MCP core delta', () => {
    const op = findOp(opName)!;
    const before = JSON.stringify(describeToolCatalog('orchestrator').exposed);
    try {
      removeOp(opName);
      const after = JSON.stringify(describeToolCatalog('orchestrator').exposed);
      expect(NodeBuffer.byteLength(after) - NodeBuffer.byteLength(before)).toBe(0);
      expect(after).toBe(before);
    } finally {
      defineOp(op);
    }
    const catalog = describeToolCatalog('orchestrator');
    expect(opScopes(op)).toEqual(['cli']);
    expect(CompactCoreOps.has(opName)).toBe(false);
    expect(catalog.exposed.some((tool) => tool.name === opName)).toBe(false);
    expect(catalog.all.some((tool) => tool.name === opName)).toBe(false);
  });

  it('renders --help with flags and real CLI example', async () => {
    const out = new Buffer();
    const err = new Buffer();
    expect(await run(['review', 'repair-camera', '--help'], out, err)).toBe(0);
    expect(out.text).toContain('onset review repair-camera');
    expect(out.text).toContain('--out');
    expect(out.text).toContain('--constraints');
    expect(out.text).toContain('--max-deg-per-s');
    expect(out.text).toContain('--max-accel');
  });

  it('repairs penetration and jump-cut spikes end-to-end and passes review camera-math', async () => {
    const dir = tempDir();
    const inputPath = path.join(dir, 'camera.json');
    const constraintsPath = path.join(dir, 'constraints.json');
    const outPath = path.join(dir, 'repaired.json');

    const samples = Array.from({ length: 12 }, (_, i) => ({
      frame: i,
      timeSec: i / 10,
      position: i >= 4 && i <= 6 ? [0, -0.5, 5] : [0, 1.2, 5],
      target: i === 5 ? [0.6, 1.2, 0] : [0, 1.2, 0],
      fov: 45,
    }));
    fs.writeFileSync(inputPath, JSON.stringify({ samples, mode: 'orbit' }));
    fs.writeFileSync(constraintsPath, JSON.stringify({ floorY: 0, floorClearance: 0.25 }));

    const repaired = await runJson([
      'review',
      'repair-camera',
      inputPath,
      '--out',
      outPath,
      '--constraints',
      constraintsPath,
      '--max-deg-per-s',
      '10',
      '--max-accel',
      '0.05',
    ]);
    expect(repaired.code, repaired.stderr).toBe(0);
    expect(fs.existsSync(outPath)).toBe(true);
    expect(repaired.body.data.metricsAfter.violationCount).toBeLessThan(
      repaired.body.data.metricsBefore.violationCount,
    );
    const written = JSON.parse(fs.readFileSync(outPath, 'utf8')) as {
      samples: Array<{ position: [number, number, number] }>;
    };
    for (const s of written.samples) expect(s.position[1]).toBeGreaterThanOrEqual(0.249);

    const check = await runJson(['review', 'camera-math', outPath, '--max-orbit-deg', '10']);
    expect(check.code, check.stderr).toBe(0);
    expect(check.body.data.summary.sampleCount).toBe(12);
  });
});
