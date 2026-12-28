import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import './blender_cmd';
import { defineOp, findOp, opScopes, removeOp } from './ops/op';
import { Buffer as OutBuffer, run, setenv, tempDir } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

const opNames = [
  'blender_checkpoint_save',
  'blender_checkpoint_list',
  'blender_checkpoint_restore',
  'blender_views',
  'blender_dream_loop_init',
  'blender_dream_loop_eval',
  'blender_lock',
];
async function runJson(args: string[]): Promise<{ code: number; body: any; err: string }> {
  const out = new OutBuffer();
  const err = new OutBuffer();
  const code = await run([...args, '--json'], out, err);
  return { code, body: JSON.parse(out.text), err: err.text };
}

describe('Wave 17A Blender workflow CLI and +0 B compact core', () => {
  it('keeps all six operations CLI-only with byte-identical compact MCP exposure', () => {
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

  it('runs checkpoint save, list, and verified restore without Blender', async () => {
    const root = tempDir();
    const blend = path.join(root, 'scene.blend');
    fs.writeFileSync(blend, 'checkpoint one');
    const saved = await runJson(['blender', 'checkpoint', 'save', blend, '--label', 'initial', '--dir', root]);
    expect(saved.code, saved.err).toBe(0);
    expect(saved.body).toMatchObject({ op: 'blender_checkpoint_save', data: { label: 'initial' } });
    fs.writeFileSync(blend, 'checkpoint two');
    await runJson(['blender', 'checkpoint', 'save', blend, '--dir', root]);
    const listed = await runJson(['blender', 'checkpoint', 'list', '--dir', root]);
    expect(listed.body.data).toHaveLength(2);
    const restored = await runJson([
      'blender',
      'checkpoint',
      'restore',
      saved.body.data.id,
      '--target',
      blend,
      '--dir',
      root,
    ]);
    expect(restored.code, restored.err).toBe(0);
    expect(restored.body.data.verified).toBe(true);
    expect(fs.readFileSync(blend, 'utf8')).toBe('checkpoint one');
  });

  it('returns structured six-view plans when Blender is absent', async () => {
    const root = tempDir();
    const blend = path.join(root, 'scene.blend');
    fs.writeFileSync(blend, 'read only');
    setenv('BLENDER_EXE', path.join(root, 'missing-blender'));
    setenv('PATH', '');
    setenv('HOME', root);
    const result = await runJson(['blender', 'views', blend, '--out', path.join(root, 'views'), '--res', '128']);
    expect(result.code, result.err).toBe(0);
    expect(result.body.data).toMatchObject({
      ok: true,
      available: false,
      plannedViews: ['front', 'back', 'left', 'right', 'top', 'iso-3q'],
      readOnly: true,
    });
    expect(fs.readFileSync(blend, 'utf8')).toBe('read only');
  });

  it('initializes locked dream-loop state through the CLI', async () => {
    const root = tempDir();
    const target = path.join(root, 'concept.png');
    const session = path.join(root, 'session');
    fs.writeFileSync(target, 'concept fixture');
    const result = await runJson([
      'blender',
      'dream-loop',
      'init',
      session,
      '--target',
      target,
      '--max-iters',
      '3',
      '--convergence-score',
      '95',
    ]);
    expect(result.code, result.err).toBe(0);
    expect(result.body.data).toMatchObject({
      targetImage: target,
      maxIterations: 3,
      convergenceScore: 95,
      status: 'active',
    });
    expect(fs.existsSync(path.join(session, 'dream-loop.json'))).toBe(true);
  });

  it('returns structured unavailable JSON for blender lock when Blender is absent', async () => {
    const root = tempDir();
    const blend = path.join(root, 'shot.blend');
    const contract = path.join(root, 'shot.json');
    fs.writeFileSync(blend, 'immutable blend');
    fs.writeFileSync(contract, JSON.stringify({ shot_id: 'S01', frames: 24, fps: 24, resolution: [128, 128] }));
    setenv('BLENDER_EXE', path.join(root, 'missing-blender'));
    setenv('PATH', '');
    setenv('HOME', root);
    const result = await runJson([
      'blender',
      'lock',
      blend,
      '--contract',
      contract,
      '--out',
      path.join(root, 'lock'),
      '--budget-s',
      '60',
    ]);
    expect(result.code, result.err).toBe(0);
    expect(result.body.data).toMatchObject({
      ok: true,
      installed: false,
      available: false,
      planned_crops: ['crop_c.png', 'crop_l.png', 'crop_r.png', 'crop_s.png', 'crop_b.png'],
    });
    expect(fs.readFileSync(blend, 'utf8')).toBe('immutable blend');
  });
});
