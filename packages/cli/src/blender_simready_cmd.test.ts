import fs from 'node:fs';
import path from 'node:path';
import { GlbJsonChunkType, GlbMagic } from '@onset/engine/blender';
import { describe, expect, it } from 'vitest';
import './blender_cmd';
import { defineOp, findOp, opScopes, removeOp } from './ops/op';
import { Buffer as OutBuffer, run, tempDir } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

const opNames = ['blender_simready'];

async function runJson(args: string[]): Promise<{ code: number; body: any; err: string }> {
  const out = new OutBuffer();
  const err = new OutBuffer();
  const code = await run([...args, '--json'], out, err);
  return { code, body: JSON.parse(out.text), err: err.text };
}

function makeValidGlb(): Buffer {
  let jsonBytes = Buffer.from('{"asset":{"version":"2.0"}}', 'utf8');
  const pad = (4 - (jsonBytes.byteLength % 4)) % 4;
  if (pad > 0) jsonBytes = Buffer.concat([jsonBytes, Buffer.alloc(pad, 0x20)]);
  const header = Buffer.alloc(20);
  header.writeUInt32LE(GlbMagic, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + jsonBytes.byteLength, 8);
  header.writeUInt32LE(jsonBytes.byteLength, 12);
  header.writeUInt32LE(GlbJsonChunkType, 16);
  return Buffer.concat([header, jsonBytes]);
}

describe('SimReady catalog CLI', () => {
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
    expect(CompactCoreOps.has('blender_simready')).toBe(false);
    expect(describeTools('renderer').some((tool) => tool.name === 'blender_simready')).toBe(false);
  });

  it('prints help and searches by query, triangles, megabytes, and category', async () => {
    const help = new OutBuffer();
    expect(await run(['blender', 'simready', '--help'], help, new OutBuffer())).toBe(0);
    expect(help.text).toContain('--max-triangles');
    expect(help.text).toContain('--max-mb');
    expect(help.text).toContain('--category');
    expect(help.text).toContain('onset blender simready');

    const listed = await runJson([
      'blender',
      'simready',
      '--query',
      'lamp',
      '--category',
      'lighting',
      '--max-triangles',
      '7000',
      '--max-mb',
      '8',
    ]);
    expect(listed.code, listed.err).toBe(0);
    expect(listed.body.data.warehouseCount).toBe(2595);
    expect(listed.body.data.license).toBe('CC BY 4.0');
    expect(listed.body.data.matches.map((hit: { id: string }) => hit.id)).toEqual(['sr-desk-lamp']);

    const root = tempDir();
    const glb = path.join(root, 'lamp.glb');
    const notes = path.join(root, 'notes');
    fs.mkdirSync(notes);
    fs.writeFileSync(glb, makeValidGlb());
    const verified = await runJson(['blender', 'simready', '--verify', glb, '--attributions', notes]);
    expect(verified.code, verified.err).toBe(0);
    expect(verified.body.data.verification.valid).toBe(true);
    expect(fs.readFileSync(path.join(root, 'notes', 'ATTRIBUTIONS.md'), 'utf8')).toContain('CC BY 4.0');

    const bad = path.join(root, 'bad.glb');
    fs.writeFileSync(bad, 'not-a-glb');
    const invalid = await runJson(['blender', 'simready', '--verify', bad]);
    expect(invalid.code).toBe(1);
    expect(invalid.body.ok).toBe(false);

    const mismatch = await runJson(['blender', 'simready', '--verify', glb, '--expected-sha256', 'a'.repeat(64)]);
    expect(mismatch.code).toBe(1);
    expect(mismatch.body.ok).toBe(false);
    expect(String(mismatch.body.error)).toContain('SHA-256');
  });
});
