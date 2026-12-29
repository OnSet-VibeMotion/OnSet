import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { defineOp, findOp, opScopes, removeOp } from './ops/op';
import { Buffer as OutBuffer, run, setenv, tempDir, writeExecutable } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

const opNames = ['cad_check', 'cad_build', 'cad_to_stage'];

async function runJson(args: string[]): Promise<{ code: number; body: any; out: string; err: string }> {
  const out = new OutBuffer();
  const err = new OutBuffer();
  const code = await run([...args, '--json'], out, err);
  return { code, body: JSON.parse(out.text), out: out.text, err: err.text };
}

function fakeSculta(root: string, mode: 'deterministic' | 'drift' = 'deterministic'): string {
  const executable = path.join(root, 'fake-sculta.cjs');
  writeExecutable(
    executable,
    `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('sculta 0.6.0'); process.exit(0); }
const outIdx = args.indexOf('--out');
const previewIdx = args.indexOf('--preview');
if (outIdx >= 0) {
  const outFile = args[outIdx + 1];
  const isVerify = outFile.includes('.sculta-verify-');
  const bytes = ${JSON.stringify(mode)} === 'drift' && isVerify ? 'glb-drift' : 'glb-deterministic';
  fs.writeFileSync(outFile, bytes);
}
if (previewIdx >= 0) fs.writeFileSync(args[previewIdx + 1], Buffer.from([0x89, 0x50, 0x4e, 0x47]));
process.exit(0);
`,
  );
  return executable;
}

describe('cad CLI-only registration and strict compact MCP +0 B budget', () => {
  it('keeps every cad op out of both MCP profiles with exact +0 B compact schema delta', () => {
    const ops = opNames.map((name) => findOp(name)!);
    const before = JSON.stringify(describeToolCatalog('orchestrator').exposed);
    try {
      for (const name of opNames) removeOp(name);
      const after = JSON.stringify(describeToolCatalog('orchestrator').exposed);
      expect(Buffer.byteLength(after) - Buffer.byteLength(before)).toBe(0);
      expect(after).toBe(before);
    } finally {
      for (const op of ops) defineOp(op);
    }
    for (const op of ops) {
      expect(opScopes(op)).toEqual(['cli']);
      expect(CompactCoreOps.has(op.name)).toBe(false);
      expect(describeToolCatalog('orchestrator').all.some((tool) => tool.name === op.name)).toBe(false);
      expect(describeTools('renderer').some((tool) => tool.name === op.name)).toBe(false);
    }
  });
});

describe('onset cad commands', () => {
  it('cad check returns ok=true with installHint when sculta is missing', async () => {
    setenv('ONSET_SCULTA_BIN', '');
    setenv('PATH', '');
    const res = await runJson(['cad', 'check']);
    expect(res.code).toBe(0);
    expect(res.body.ok).toBe(true);
    expect(res.body.data.installed).toBe(false);
    expect(res.body.data.installHint).toContain('wrong-nebula/sculta');
  });

  it('cad build runs deterministic GLB + preview export using mocked sculta binary', async () => {
    const root = tempDir();
    const scriptPath = path.join(root, 'gear.sculta');
    fs.writeFileSync(scriptPath, 'gear(24)\n');
    const fakeBin = fakeSculta(root, 'deterministic');
    setenv('ONSET_SCULTA_BIN', fakeBin);
    const res = await runJson([
      'cad',
      'build',
      scriptPath,
      '--workdir',
      root,
      '--out',
      'dist/gear.glb',
      '--preview',
      'dist/preview.png',
      '--verify-determinism',
    ]);
    expect(res.code, res.err).toBe(0);
    expect(res.body.ok).toBe(true);
    expect(res.body.data.deterministicVerified).toBe(true);
    expect(res.body.data.sha256).toBe(crypto.createHash('sha256').update('glb-deterministic').digest('hex'));
    expect(fs.existsSync(path.join(root, 'dist', 'preview.png'))).toBe(true);
  });

  it('cad build fails cleanly when double-run determinism detects hash mismatch', async () => {
    const root = tempDir();
    const scriptPath = path.join(root, 'gear.sculta');
    fs.writeFileSync(scriptPath, 'gear(24)\n');
    const fakeBin = fakeSculta(root, 'drift');
    setenv('ONSET_SCULTA_BIN', fakeBin);
    const res = await runJson([
      'cad',
      'build',
      scriptPath,
      '--workdir',
      root,
      '--out',
      'dist/gear.glb',
      '--verify-determinism',
    ]);
    expect(res.code).toBe(1);
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toContain('确定性校验失败');
  });

  it('cad to-stage writes valid threejs and blender JSON plans', async () => {
    const root = tempDir();
    setenv('ONSET_SCULTA_BIN', '');
    setenv('PATH', '');
    const threeOut = path.join(root, 'three-plan.json');
    const r1 = await runJson([
      'cad',
      'to-stage',
      'dist/valve.glb',
      '--target',
      'threejs',
      '--out',
      threeOut,
      '--subject',
      'Precision valve cutaway',
    ]);
    expect(r1.code, r1.err).toBe(0);
    expect(fs.existsSync(threeOut)).toBe(true);
    const p1 = JSON.parse(fs.readFileSync(threeOut, 'utf8'));
    expect(p1.target).toBe('threejs_cinema_pbr');
    expect(p1.detectedDomain).toBe('cutaway');
    expect(p1.fallbackUsed).toBe(true);

    const blenderOut = path.join(root, 'blender-plan.json');
    const r2 = await runJson([
      'cad',
      'to-stage',
      'dist/watch.glb',
      '--target',
      'blender',
      '--out',
      blenderOut,
      '--subject',
      'Machined watch product',
    ]);
    expect(r2.code, r2.err).toBe(0);
    const p2 = JSON.parse(fs.readFileSync(blenderOut, 'utf8'));
    expect(p2.target).toBe('blender_cycles');
    expect(p2.snippet).toContain('CYCLES');
  });
});
