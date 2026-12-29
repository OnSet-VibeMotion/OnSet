import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import './blender_cmd';
import { defineOp, findOp, opScopes, removeOp } from './ops/op';
import { Buffer as OutBuffer, run, setenv, tempDir } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

const opNames = [
  'blender_ops',
  'blender_lib_list',
  'blender_lib_add',
  'blender_lib_get',
  'blender_lib_remove',
  'blender_contact_qa',
];

async function runJson(args: string[]): Promise<{ code: number; body: any; err: string }> {
  const out = new OutBuffer();
  const err = new OutBuffer();
  const code = await run([...args, '--json'], out, err);
  return { code, body: JSON.parse(out.text), err: err.text };
}

describe('Wave 21B Blender ops, local asset library & contact QA CLI', () => {
  it('keeps all six ops CLI-only with exact +0 B compact MCP core delta', () => {
    const ops = opNames.map((name) => findOp(name)!);
    expect(ops.every(Boolean)).toBe(true);
    const before = JSON.stringify(describeToolCatalog('orchestrator').exposed);
    try {
      for (const name of opNames) removeOp(name);
      expect(JSON.stringify(describeToolCatalog('orchestrator').exposed)).toBe(before);
    } finally {
      for (const op of ops) defineOp(op);
    }
    for (const op of ops) {
      expect(opScopes(op)).toEqual(['cli']);
      expect(CompactCoreOps.has(op.name)).toBe(false);
      expect(describeTools('renderer').some((tool) => tool.name === op.name)).toBe(false);
    }
  });

  it('runs blender ops dry-run and unavailable fallback without Blender', async () => {
    const root = tempDir();
    const opsFile = path.join(root, 'ops.json');
    fs.writeFileSync(
      opsFile,
      JSON.stringify({
        version: 1,
        name: 'demo',
        ops: [
          { op: 'scene.reset' },
          { op: 'mesh.primitive', name: 'Box', primitive: 'cube', size: 1 },
          { op: 'export.glb', path: 'out/box.glb' },
        ],
      }),
    );

    const dry = await runJson(['blender', 'ops', opsFile, '--dry-run']);
    expect(dry.code, dry.err).toBe(0);
    expect(dry.body.data).toMatchObject({ ok: true, dry_run: true, plan: { op_count: 3, valid: true } });

    setenv('BLENDER_EXE', path.join(root, 'missing-blender'));
    setenv('PATH', '');
    setenv('HOME', root);
    const unavail = await runJson(['blender', 'ops', opsFile]);
    expect(unavail.code, unavail.err).toBe(0);
    expect(unavail.body.data).toMatchObject({ ok: true, dry_run: false, installed: false, available: false });
  });

  it('supports blender lib add, list, get, and remove round-trip', async () => {
    const root = tempDir();
    const glb = path.join(root, 'crate.glb');
    const outGlb = path.join(root, 'exported.glb');
    fs.writeFileSync(glb, 'crate-glb-data');

    const added = await runJson([
      'blender',
      'lib',
      'add',
      glb,
      '--name',
      'Wooden Crate',
      '--category',
      'props',
      '--license',
      'CC0-1.0',
      '--tag',
      'wood',
      '--bounds-mm',
      '500,500,500',
      '--poly-count',
      '128',
      '--dir',
      root,
    ]);
    expect(added.code, added.err).toBe(0);
    const id = added.body.data.id as string;
    expect(added.body.data.boundsMm).toEqual({ x: 500, y: 500, z: 500 });

    const listed = await runJson(['blender', 'lib', 'list', '--tag', 'wood', '--dir', root]);
    expect(listed.code, listed.err).toBe(0);
    expect(listed.body.data).toHaveLength(1);
    expect(listed.body.data[0].id).toBe(id);

    const got = await runJson(['blender', 'lib', 'get', id, '--copy-to', outGlb, '--dir', root]);
    expect(got.code, got.err).toBe(0);
    expect(got.body.data.verified).toBe(true);
    expect(fs.readFileSync(outGlb, 'utf8')).toBe('crate-glb-data');

    const removed = await runJson(['blender', 'lib', 'remove', id, '--dir', root]);
    expect(removed.code, removed.err).toBe(0);
    expect(removed.body.data.blobRemoved).toBe(true);
  });

  it('returns structured unavailable JSON for blender contact-qa when Blender is absent', async () => {
    const root = tempDir();
    const blend = path.join(root, 'assembly.blend');
    const spec = path.join(root, 'pairs.json');
    fs.writeFileSync(blend, 'immutable');
    fs.writeFileSync(spec, JSON.stringify({ contactPairs: [{ a: 'A', b: 'B', mode: 'touch', maxGapMm: 0.5 }] }));
    setenv('BLENDER_EXE', path.join(root, 'missing-blender'));
    setenv('PATH', '');
    setenv('HOME', root);

    const res = await runJson([
      'blender',
      'contact-qa',
      blend,
      '--spec',
      spec,
      '--out',
      path.join(root, 'report.json'),
    ]);
    expect(res.code, res.err).toBe(0);
    expect(res.body.data).toMatchObject({ ok: true, installed: false, available: false });
    expect(fs.readFileSync(blend, 'utf8')).toBe('immutable');
  });
});
