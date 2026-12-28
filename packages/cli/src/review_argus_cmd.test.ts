import { Buffer as NodeBuffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { defineOp, findOp, opScopes, removeOp } from './ops/op';
import { Buffer, run, tempDir } from './testutil';
import { describeToolCatalog } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

const opNames = ['review_argus', 'review_fingerprint'];

async function runJson(args: string[]) {
  const stdout = new Buffer();
  const stderr = new Buffer();
  const code = await run([...args, '--json'], stdout, stderr);
  return { code, body: JSON.parse(stdout.text), stderr: stderr.text };
}

describe('Argus & fingerprint CLI registration and +0 B compact MCP budget', () => {
  it('keeps both ops CLI-only and leaves eager compact MCP schema bytes at +0 B', () => {
    const ops = opNames.map((name) => findOp(name)!);
    const before = JSON.stringify(describeToolCatalog('orchestrator').exposed);
    try {
      for (const name of opNames) removeOp(name);
      const after = JSON.stringify(describeToolCatalog('orchestrator').exposed);
      expect(NodeBuffer.byteLength(after) - NodeBuffer.byteLength(before)).toBe(0);
      expect(after).toBe(before);
    } finally {
      for (const op of ops) defineOp(op);
    }
    const catalog = describeToolCatalog('orchestrator');
    for (const op of ops) {
      expect(op).toBeDefined();
      expect(opScopes(op)).toEqual(['cli']);
      expect(CompactCoreOps.has(op.name)).toBe(false);
      expect(catalog.exposed.some((tool) => tool.name === op.name)).toBe(false);
      expect(catalog.all.some((tool) => tool.name === op.name)).toBe(false);
    }
  });

  it('runs `onset review argus` in preflight mode with --strict and --json', async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'index.html'), '<html><body><script>const x = 1;</script></body></html>\n');
    fs.writeFileSync(
      path.join(dir, 'mechanism-spec.json'),
      JSON.stringify({
        title: 'Valve',
        aspectRatio: '16:9',
        requiresCycles: true,
        parts: [{ id: 'body', label: 'Body', role: 'housing', geometryType: 'box' }],
      }),
    );

    const nonStrict = await runJson(['review', 'argus', dir, '--mode', 'preflight']);
    expect(nonStrict.code, nonStrict.stderr).toBe(0);
    expect(nonStrict.body.ok).toBe(true);
    expect(nonStrict.body.data).toMatchObject({
      ok: true,
      mode: 'preflight',
      pass: true,
      blockingIssues: [],
    });
    expect(nonStrict.body.data.warnings).toHaveLength(1);

    const strict = await runJson(['review', 'argus', dir, '--mode', 'preflight', '--strict']);
    expect(strict.code, strict.stderr).toBe(0);
    expect(strict.body.data.pass).toBe(false);
    expect(strict.body.data.score).toBe(95);
  });

  it('runs `onset review fingerprint` with --save, --compare, and --window', async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'index.html'), '<html><body>ok</body></html>\n');
    const samplesPath = path.join(dir, 'state-samples.json');
    const writeSamples = (xs: number[]) =>
      fs.writeFileSync(
        samplesPath,
        JSON.stringify({ frames: xs.map((x, frame) => ({ frame, timeSec: frame / 30, x })) }),
      );

    writeSamples([0, 1, 2, 3, 4]);
    const saved = await runJson(['review', 'fingerprint', dir, '--save']);
    expect(saved.code, saved.stderr).toBe(0);
    expect(saved.body.data.fingerprint.frameCount).toBe(5);
    const baselinePath = saved.body.data.savedPath as string;
    expect(fs.existsSync(baselinePath)).toBe(true);

    // Edit frame 2 inside window 2:2 -> passes
    writeSamples([0, 1, 2.5, 3, 4]);
    const inWindow = await runJson(['review', 'fingerprint', dir, '--compare', baselinePath, '--window', '2:2']);
    expect(inWindow.code, inWindow.stderr).toBe(0);
    expect(inWindow.body.data.comparison).toMatchObject({
      pass: true,
      inWindowChangedFrames: [2],
      outOfWindowDrifts: [],
    });

    // Leak frame 4 outside window 2:2 -> fails comparison
    writeSamples([0, 1, 2.5, 3, 99]);
    const drift = await runJson(['review', 'fingerprint', dir, '--compare', 'auto', '--window', '2:2']);
    expect(drift.code, drift.stderr).toBe(0);
    expect(drift.body.data.comparison.pass).toBe(false);
    expect(drift.body.data.comparison.outOfWindowDrifts.map((d: { frame: number }) => d.frame)).toEqual([4]);

    // Invalid window syntax fails cleanly
    const badWindow = await runJson(['review', 'fingerprint', dir, '--window', '5:2']);
    expect(badWindow.code).toBe(1);
    expect(badWindow.body.ok).toBe(false);
  });

  it('renders argus and fingerprint under `onset review --help`', async () => {
    const stdout = new Buffer();
    const stderr = new Buffer();
    const code = await run(['review', '--help'], stdout, stderr);
    expect(code, stderr.text).toBe(0);
    expect(stdout.text).toContain('argus');
    expect(stdout.text).toContain('fingerprint');
  });
});
