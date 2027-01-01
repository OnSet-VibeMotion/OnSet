import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { defineOp, findOp, opScopes, removeOp } from './ops/op';
import { Buffer as OutBuffer, run, tempDir } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

const names = ['story_compile', 'story_validate'];

async function runJson(args: string[]): Promise<{ code: number; body: any; err: string }> {
  const out = new OutBuffer();
  const err = new OutBuffer();
  const code = await run([...args, '--json'], out, err);
  return { code, body: JSON.parse(out.text), err: err.text };
}

const document = {
  schemaVersion: 1,
  fps: 12,
  duration: 1,
  width: 320,
  height: 180,
  characters: [{ id: 'hero', gestures: [{ name: 'nod', t: 0.2, duration: 0.3 }] }],
  layers: [{ id: 'sky', depth: 0.4, parallax: 0.5, color: '#8fb8d6' }],
  audio: [
    { track: 'foley', t: 0.2, duration: 0.2, label: 'step' },
    { track: 'ambience', t: 0, duration: 1, label: 'room' },
  ],
};

describe('story25d CLI-only registration and +0 B compact MCP core', () => {
  it('keeps compile and validate out of both MCP profiles', () => {
    const ops = names.map((name) => findOp(name)!);
    const before = JSON.stringify(describeToolCatalog('orchestrator').exposed);
    try {
      for (const name of names) removeOp(name);
      const after = JSON.stringify(describeToolCatalog('orchestrator').exposed);
      expect(Buffer.byteLength(after) - Buffer.byteLength(before)).toBe(0);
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

  it('compiles a bundle and validates both the document and the directory', async () => {
    const root = tempDir();
    const source = path.join(root, 'story.json');
    const outDir = path.join(root, 'bundle');
    fs.writeFileSync(source, JSON.stringify(document));
    const compiled = await runJson(['story25d', 'compile', source, '--out', outDir, '--blender-bones']);
    expect(compiled.code, compiled.err).toBe(0);
    expect(compiled.body.op).toBe('story_compile');
    expect(compiled.body.data.frameCount).toBe(12);
    expect(fs.readFileSync(path.join(outDir, 'index.html'), 'utf8')).toContain('__timelines');
    expect(fs.existsSync(path.join(outDir, 'blender-bones.json'))).toBe(true);
    const validated = await runJson(['story25d', 'validate', outDir]);
    expect(validated.code, validated.err).toBe(0);
    expect(validated.body.data.ok).toBe(true);
    const sourceCheck = await runJson(['story25d', 'validate', source]);
    expect(sourceCheck.code, sourceCheck.err).toBe(0);
    expect(sourceCheck.body.data.audioTracks).toEqual(['ambience', 'foley']);
    const bad = path.join(root, 'bad.json');
    fs.writeFileSync(bad, JSON.stringify({ ...document, fps: 0 }));
    const rejected = await runJson(['story25d', 'validate', bad]);
    expect(rejected.code).toBe(1);
    expect(rejected.body.ok).toBe(false);
    expect(rejected.body.error).toContain('fps');
  });
});
