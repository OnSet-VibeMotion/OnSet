import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import './blender_cmd';
import { defineOp, findOp, opScopes, removeOp } from './ops/op';
import { Buffer as OutBuffer, run, setenv, tempDir } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

const opNames = ['blender_audit_cameras'];

async function runJson(args: string[]): Promise<{ code: number; body: any; err: string }> {
  const out = new OutBuffer();
  const err = new OutBuffer();
  const code = await run([...args, '--json'], out, err);
  return { code, body: JSON.parse(out.text), err: err.text };
}

describe('camera raycast audit CLI', () => {
  it('stays CLI-only with a +0 B compact MCP core', () => {
    const ops = opNames.map((name) => findOp(name)!);
    expect(ops.every(Boolean)).toBe(true);
    const before = JSON.stringify(describeToolCatalog('orchestrator').exposed);
    try {
      for (const name of opNames) removeOp(name);
      expect(JSON.stringify(describeToolCatalog('orchestrator').exposed)).toBe(before);
    } finally {
      for (const op of ops) defineOp(op);
    }
    expect(opScopes(ops[0]!)).toEqual(['cli']);
    expect(CompactCoreOps.has('blender_audit_cameras')).toBe(false);
    expect(describeTools('renderer').some((tool) => tool.name === 'blender_audit_cameras')).toBe(false);
  });

  it('prints help and returns an empty audit when Blender is absent', async () => {
    const help = new OutBuffer();
    expect(await run(['blender', 'audit-cameras', '--help'], help, new OutBuffer())).toBe(0);
    expect(help.text).toContain('--min-clearance-m');
    expect(help.text).toContain('--ignore-names');
    expect(help.text).toContain('onset blender audit-cameras');

    const root = tempDir();
    const blend = path.join(root, 'shot.blend');
    fs.writeFileSync(blend, 'blend');
    setenv('BLENDER_EXE', path.join(root, 'missing-blender'));
    setenv('PATH', '');
    setenv('HOME', root);
    const result = await runJson([
      'blender',
      'audit-cameras',
      blend,
      '--min-clearance-m',
      '2',
      '--ignore-names',
      'Hero',
    ]);
    expect(result.code, result.err).toBe(0);
    expect(result.body.data).toMatchObject({
      ok: true,
      available: false,
      totalChecked: 0,
      blockedCount: 0,
      findings: [],
    });
  });
});
