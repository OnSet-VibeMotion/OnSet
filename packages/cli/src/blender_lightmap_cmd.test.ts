import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import './blender_cmd';
import { defineOp, findOp, opScopes, removeOp } from './ops/op';
import { Buffer as OutBuffer, run, tempDir } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

const opNames = ['blender_bake_lightmaps'];

async function runJson(args: string[]): Promise<{ code: number; body: any; err: string }> {
  const out = new OutBuffer();
  const err = new OutBuffer();
  const code = await run([...args, '--json'], out, err);
  return { code, body: JSON.parse(out.text), err: err.text };
}

describe('dual lightmap CLI', () => {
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
    expect(CompactCoreOps.has('blender_bake_lightmaps')).toBe(false);
    expect(describeTools('renderer').some((tool) => tool.name === 'blender_bake_lightmaps')).toBe(false);
  });

  it('prints help and writes a dry-run lightmaps.json contract', async () => {
    const help = new OutBuffer();
    expect(await run(['blender', 'bake-lightmaps', '--help'], help, new OutBuffer())).toBe(0);
    expect(help.text).toContain('--dry-run');
    expect(help.text).toContain('--resolution');
    expect(help.text).toContain('onset blender bake-lightmaps');

    const root = tempDir();
    const blend = path.join(root, 'room.blend');
    const out = path.join(root, 'lightmaps');
    fs.writeFileSync(blend, 'blend');
    const result = await runJson([
      'blender',
      'bake-lightmaps',
      blend,
      '--out',
      out,
      '--resolution',
      '256',
      '--dry-run',
    ]);
    expect(result.code, result.err).toBe(0);
    expect(result.body.data.channels).toEqual({ lightMap: 'daylight', lightMapElectric: 'electric' });
    expect(fs.existsSync(path.join(out, 'lightmaps.json'))).toBe(true);
    expect(fs.readFileSync(path.join(out, 'three-lightmap-snippet.js'), 'utf8')).toContain('lightMapElectric');
  });
});
